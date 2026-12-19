import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeLead } from "@/test/fixtures";
import { DEAL_ERRORS } from "@/lib/deals/dealLifecycle";
import { runWithMcpAuth, type McpAuthContext } from "@/lib/mcp/context";
import { resetDuplicatesForTests } from "@/lib/mcp/duplicate";
import { McpToolError } from "@/lib/mcp/writes";

const mcpLifecycleWrite = vi.fn();
const mcpDealWrite = vi.fn();
const mcpRecordingWrite = vi.fn();
const mcpReadLead = vi.fn();

vi.mock("@/lib/mcp/writes", async () => {
  const actual = await vi.importActual<typeof import("@/lib/mcp/writes")>("@/lib/mcp/writes");
  return {
    ...actual,
    mcpLifecycleWrite: (...a: unknown[]) => mcpLifecycleWrite(...a),
    mcpDealWrite: (...a: unknown[]) => mcpDealWrite(...a),
    mcpRecordingWrite: (...a: unknown[]) => mcpRecordingWrite(...a),
    mcpReadLead: (...a: unknown[]) => mcpReadLead(...a)
  };
});

import { runPostCallUpdate } from "@/lib/mcp/postCallUpdate";
import { compactLead } from "@/lib/mcp/response";

const auth: McpAuthContext = {
  tokenId: "tok",
  tokenPrefix: "rma_abc",
  userId: "u1",
  email: "closer@x.com",
  scopes: ["read", "write"],
  isPlatformAdmin: false,
  source: "mcp"
};

function showedLead() {
  return makeLead({
    id: "l1",
    name: "Ada",
    call_booked_at: "2026-01-01T00:00:00.000Z",
    call_showed: true,
    call_showed_at: "2026-01-02T00:00:00.000Z"
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetDuplicatesForTests();
  const lead = showedLead();
  mcpLifecycleWrite.mockResolvedValue({ state: compactLead(lead), duplicate: false, lead, ok: true });
  mcpDealWrite.mockResolvedValue({ state: compactLead(lead), duplicate: false, lead, ok: true });
  mcpRecordingWrite.mockResolvedValue({ state: compactLead(lead), duplicate: false, lead, ok: true });
  mcpReadLead.mockResolvedValue(lead);
});

describe("runPostCallUpdate", () => {
  it("no-show path ignores everything else", async () => {
    await runWithMcpAuth(auth, () =>
      runPostCallUpdate({
        lead_id: "l1",
        showed: false,
        outcome: "won",
        deal_value: 100,
        fathom_url: "https://fathom.video/share/abcdefghij"
      })
    );
    expect(mcpLifecycleWrite).toHaveBeenCalledTimes(1);
    expect(mcpLifecycleWrite.mock.calls[0][2]).toBe("mark_no_show");
    expect(mcpDealWrite).not.toHaveBeenCalled();
  });

  it("won path marks showed then won", async () => {
    const booked = makeLead({
      id: "l1",
      name: "Ada",
      call_booked_at: "2026-01-01T00:00:00.000Z",
      call_scheduled_for: "2026-01-01T00:00:00.000Z",
      call_showed: null
    });
    mcpReadLead.mockResolvedValueOnce(booked).mockResolvedValue(showedLead());
    const res = await runWithMcpAuth(auth, () =>
      runPostCallUpdate({ lead_id: "l1", showed: true, outcome: "won", deal_value: 50_000 })
    );
    expect(res.showed).toBe("marked");
    expect(res.succeeded).toEqual(["mark_showed", "mark_deal_won"]);
    expect(mcpDealWrite.mock.calls[0][2]).toBe("mark_won");
  });

  it("skips mark_showed when the lead is already showed", async () => {
    const res = await runWithMcpAuth(auth, () =>
      runPostCallUpdate({ lead_id: "l1", showed: true, outcome: "won", deal_value: 50_000 })
    );
    expect(res.showed).toBe("already_marked");
    expect(res.succeeded).toEqual(["mark_deal_won"]);
    expect(mcpLifecycleWrite).not.toHaveBeenCalled();
  });

  it("lost without a reason is rejected after show", async () => {
    await expect(
      runWithMcpAuth(auth, () =>
        runPostCallUpdate({ lead_id: "l1", showed: true, outcome: "lost" })
      )
    ).rejects.toBeInstanceOf(McpToolError);
    await expect(
      runWithMcpAuth(auth, () =>
        runPostCallUpdate({ lead_id: "l1", showed: true, outcome: "lost" })
      )
    ).rejects.toThrow(/lost reason/i);
    expect(mcpLifecycleWrite).not.toHaveBeenCalled();
    expect(mcpDealWrite).not.toHaveBeenCalled();
  });

  it("follow-up path missing next_step is rejected", async () => {
    await expect(
      runWithMcpAuth(auth, () => runPostCallUpdate({ lead_id: "l1", showed: true }))
    ).rejects.toThrow(DEAL_ERRORS.nextStepRequired);
  });

  it("reports which steps succeeded when a later step fails", async () => {
    mcpDealWrite.mockRejectedValue(new McpToolError("Owner must be a member of this org."));
    await expect(
      runWithMcpAuth(auth, () =>
        runPostCallUpdate({
          lead_id: "l1",
          showed: true,
          next_step: "Call",
          next_step_at: "2099-01-01T10:00:00+05:30"
        })
      )
    ).rejects.toThrow(/Succeeded: none/);
  });
});
