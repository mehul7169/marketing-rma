import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeLead } from "@/test/fixtures";

const sendSlackMessage = vi.fn();

vi.mock("@/lib/slack/notify", () => ({
  sendSlackMessage: (...a: unknown[]) => sendSlackMessage(...a),
  postSlackWebhook: vi.fn()
}));

import {
  dispatchQuickformNewLeadSlack,
  flushNewLeadSlackOverflow,
  resetNewLeadSlackRateLimitForTests,
  scheduleQuickformNewLeadSlack,
  shouldNotifyQuickformNewLead
} from "@/lib/slack/newLeadAlert";

describe("shouldNotifyQuickformNewLead", () => {
  const now = Date.parse("2026-12-07T00:00:00.000Z");

  it("allows a fresh RMA create", () => {
    expect(
      shouldNotifyQuickformNewLead({
        orgSlug: "rma",
        created: true,
        submittedAt: new Date(now - 30 * 60 * 1000).toISOString(),
        now
      })
    ).toBe(true);
  });

  it("skips updates, other orgs, and submissions older than 2 hours", () => {
    const fresh = new Date(now - 10 * 60 * 1000).toISOString();
    const stale = new Date(now - 3 * 60 * 60 * 1000).toISOString();
    expect(
      shouldNotifyQuickformNewLead({
        orgSlug: "rma",
        created: false,
        submittedAt: fresh,
        now
      })
    ).toBe(false);
    expect(
      shouldNotifyQuickformNewLead({
        orgSlug: "experto-labs",
        created: true,
        submittedAt: fresh,
        now
      })
    ).toBe(false);
    expect(
      shouldNotifyQuickformNewLead({
        orgSlug: "rma",
        created: true,
        submittedAt: stale,
        now
      })
    ).toBe(false);
  });
});

describe("dispatchQuickformNewLeadSlack rate cap", () => {
  beforeEach(() => {
    resetNewLeadSlackRateLimitForTests();
    sendSlackMessage.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetNewLeadSlackRateLimitForTests();
  });

  it("15 leads in a minute → 10 messages + 1 summary", async () => {
    const now = Date.parse("2026-12-07T01:00:00.000Z");
    for (let i = 0; i < 15; i++) {
      await dispatchQuickformNewLeadSlack(
        makeLead({ id: `lead-${i}`, email: `l${i}@x.com` }),
        now
      );
    }
    expect(sendSlackMessage).toHaveBeenCalledTimes(10);
    await flushNewLeadSlackOverflow();
    expect(sendSlackMessage).toHaveBeenCalledTimes(11);
    expect(sendSlackMessage.mock.calls[10]![0]).toBe("+5 more new leads");
  });
});

describe("scheduleQuickformNewLeadSlack", () => {
  beforeEach(() => {
    resetNewLeadSlackRateLimitForTests();
    sendSlackMessage.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    resetNewLeadSlackRateLimitForTests();
  });

  it("swallows Slack errors so ingest is not rejected", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    sendSlackMessage.mockRejectedValue(new Error("slack down"));
    const task = scheduleQuickformNewLeadSlack({
      orgSlug: "rma",
      created: true,
      submittedAt: new Date().toISOString(),
      lead: makeLead()
    });
    await expect(task).resolves.toBeUndefined();
  });

  it("does not schedule when the lead is not eligible", () => {
    expect(
      scheduleQuickformNewLeadSlack({
        orgSlug: "shah-nishant",
        created: true,
        submittedAt: new Date().toISOString(),
        lead: makeLead()
      })
    ).toBeUndefined();
    expect(sendSlackMessage).not.toHaveBeenCalled();
  });
});
