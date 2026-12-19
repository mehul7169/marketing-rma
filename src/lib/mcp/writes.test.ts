import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeLead } from "@/test/fixtures";
import { LIFECYCLE_ERRORS } from "@/lib/leads/lifecycle";
import { runWithMcpAuth, type McpAuthContext } from "@/lib/mcp/context";
import { resetDuplicatesForTests } from "@/lib/mcp/duplicate";
import { MCP_READ_ONLY_MESSAGE } from "@/lib/mcp/org";
import { McpToolError } from "@/lib/mcp/writes";

const applyLeadLifecycle = vi.fn();
const applyDeal = vi.fn();
const applyLeadNote = vi.fn();
const applyCallRecording = vi.fn();
const getLeadById = vi.fn();
const resolveMcpOrg = vi.fn();

vi.mock("@/lib/leads/updateLeadLifecycle", async () => {
  const actual = await vi.importActual<typeof import("@/lib/leads/updateLeadLifecycle")>(
    "@/lib/leads/updateLeadLifecycle"
  );
  return {
    ...actual,
    applyLeadLifecycle: (...a: unknown[]) => applyLeadLifecycle(...a),
    applyLeadNote: (...a: unknown[]) => applyLeadNote(...a)
  };
});
vi.mock("@/lib/deals/updateDeal", () => ({
  applyDeal: (...a: unknown[]) => applyDeal(...a)
}));
vi.mock("@/lib/leads/attachCallRecording", async () => {
  const actual = await vi.importActual<typeof import("@/lib/leads/attachCallRecording")>(
    "@/lib/leads/attachCallRecording"
  );
  return {
    ...actual,
    applyCallRecording: (...a: unknown[]) => applyCallRecording(...a)
  };
});
vi.mock("@/lib/db/leads", () => ({
  getLeadById: (...a: unknown[]) => getLeadById(...a)
}));
vi.mock("@/lib/mcp/org", async () => {
  const actual = await vi.importActual<typeof import("@/lib/mcp/org")>("@/lib/mcp/org");
  return {
    ...actual,
    resolveMcpOrg: (...a: unknown[]) => resolveMcpOrg(...a)
  };
});

import { mcpLifecycleWrite } from "@/lib/mcp/writes";

const auth: McpAuthContext = {
  tokenId: "tok",
  tokenPrefix: "rma_abc",
  userId: "u1",
  email: "setter@x.com",
  scopes: ["read", "write"],
  isPlatformAdmin: false,
  source: "mcp"
};

const org = { orgId: "org-1", slug: "rma", name: "RMA", writable: true };

beforeEach(() => {
  vi.clearAllMocks();
  resetDuplicatesForTests();
  resolveMcpOrg.mockResolvedValue(org);
  getLeadById.mockResolvedValue(makeLead({ id: "l1", first_contacted_at: null }));
});

describe("mcpLifecycleWrite", () => {
  it("calls applyLeadLifecycle with source mcp and the token user", async () => {
    const lead = makeLead({ id: "l1", first_contacted_at: "2026-01-01T00:00:00.000Z" });
    getLeadById.mockResolvedValue(lead);
    applyLeadLifecycle.mockResolvedValue({ ok: true, lead });
    await runWithMcpAuth(auth, () =>
      mcpLifecycleWrite("book_call", "l1", "book_call", {
        scheduledFor: "2026-10-29T10:00:00.000Z"
      })
    );
    expect(applyLeadLifecycle).toHaveBeenCalledWith(
      lead,
      "book_call",
      { scheduledFor: "2026-10-29T10:00:00.000Z" },
      { userId: "u1", email: "setter@x.com" },
      { activitySource: "mcp" }
    );
  });

  it("passes guardrail messages through unchanged", async () => {
    applyLeadLifecycle.mockResolvedValue({
      ok: false,
      error: LIFECYCLE_ERRORS.bookBeforeContact
    });
    await expect(
      runWithMcpAuth(auth, () =>
        mcpLifecycleWrite("book_call", "l1", "book_call", {
          scheduledFor: "2026-10-29T10:00:00.000Z"
        })
      )
    ).rejects.toBeInstanceOf(McpToolError);
    await expect(
      runWithMcpAuth(auth, () =>
        mcpLifecycleWrite("book_call", "l1", "book_call", {
          scheduledFor: "2026-10-29T10:00:00.000Z"
        })
      )
    ).rejects.toThrow(LIFECYCLE_ERRORS.bookBeforeContact);
  });

  it("blocks read-scope tokens", async () => {
    await expect(
      runWithMcpAuth({ ...auth, scopes: ["read"] }, () =>
        mcpLifecycleWrite("qualify_lead", "l1", "qualify", {})
      )
    ).rejects.toThrow(/read-only/i);
    expect(applyLeadLifecycle).not.toHaveBeenCalled();
  });

  it("blocks platform-admin preview writes", async () => {
    resolveMcpOrg.mockResolvedValue({ ...org, writable: false });
    await expect(
      runWithMcpAuth(auth, () => mcpLifecycleWrite("qualify_lead", "l1", "qualify", {}))
    ).rejects.toThrow(MCP_READ_ONLY_MESSAGE);
    expect(applyLeadLifecycle).not.toHaveBeenCalled();
  });

  it("returns the previous result for an identical write within 60s", async () => {
    const lead = makeLead({ id: "l1", first_contacted_at: "x" });
    getLeadById.mockResolvedValue(lead);
    applyLeadLifecycle.mockResolvedValue({ ok: true, lead });
    const first = await runWithMcpAuth(auth, () =>
      mcpLifecycleWrite("qualify_lead", "l1", "qualify", { note: "n" })
    );
    const second = await runWithMcpAuth(auth, () =>
      mcpLifecycleWrite("qualify_lead", "l1", "qualify", { note: "n" })
    );
    expect(applyLeadLifecycle).toHaveBeenCalledTimes(1);
    expect(second.duplicate).toBe(true);
    expect(second.originalAt).toEqual(expect.any(Number));
    expect(second.state.id).toBe(first.state.id);
  });
});
