import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeLead } from "@/test/fixtures";
import { FATHOM_URL_ERROR, fathomLinkType } from "@/lib/leads/attachCallRecording";

const commitLeadChange = vi.fn();
vi.mock("@/lib/db/leads", () => ({
  commitLeadChange: (...a: unknown[]) => commitLeadChange(...a)
}));

import { applyCallRecording } from "@/lib/leads/attachCallRecording";

const actor = { userId: "u1", email: "c@x.com" };

beforeEach(() => {
  vi.clearAllMocks();
  commitLeadChange.mockImplementation(async (lead, patch) => makeLead({ ...lead, ...patch }));
});

describe("applyCallRecording", () => {
  it("rejects a non-Fathom URL without writing", async () => {
    const lead = makeLead();
    const res = await applyCallRecording(
      lead,
      { fathomUrl: "https://example.com/x", callType: "discovery" },
      actor,
      { activitySource: "mcp" }
    );
    expect(res).toEqual({ ok: false, error: FATHOM_URL_ERROR });
    expect(commitLeadChange).not.toHaveBeenCalled();
  });

  it("updates recording_url and logs call_recording", async () => {
    const lead = makeLead({ recording_url: null });
    const url = "https://fathom.video/share/abcdefghij";
    const res = await applyCallRecording(
      lead,
      { fathomUrl: url, callType: "discovery", summary: "intro" },
      actor,
      { activitySource: "mcp" }
    );
    expect(res.ok).toBe(true);
    const [, patch, activities] = commitLeadChange.mock.calls[0];
    expect(patch).toEqual({ recording_url: url });
    expect(activities[0]).toMatchObject({
      type: "call_recording",
      outcome: "discovery",
      source: "mcp"
    });
    expect(activities[0].note).toContain(url);
    expect(activities[0].note).not.toContain("[via Claude]");
  });

  it("accepts a Fathom /calls/ team link", async () => {
    const lead = makeLead({ recording_url: null });
    const url = "https://www.fathom.video/calls/123456789";
    const res = await applyCallRecording(
      lead,
      { fathomUrl: url, callType: "follow_up" },
      actor,
      { activitySource: "mcp" }
    );
    expect(res.ok).toBe(true);
    const [, patch, activities] = commitLeadChange.mock.calls[0];
    expect(patch.recording_url).toBe(url);
    expect(activities[0].source).toBe("mcp");
    expect(activities[0].note).toContain(url);
    expect(fathomLinkType(url)).toBe("team");
    expect(fathomLinkType("https://fathom.video/share/abcdefghij")).toBe("share");
  });

  it("the second recording overwrites recording_url and keeps history in a new activity", async () => {
    const first = "https://fathom.video/share/firstclipxx";
    const second = "https://www.fathom.video/share/secondclipx";
    const lead = makeLead({ recording_url: first });
    await applyCallRecording(lead, { fathomUrl: second, callType: "closing" }, actor);
    const [, patch, activities] = commitLeadChange.mock.calls[0];
    expect(patch.recording_url).toBe(second);
    expect(activities[0].type).toBe("call_recording");
    expect(activities[0].note).toContain(second);
    expect(activities[0].note).not.toContain(first);
  });
});
