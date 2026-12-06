import { afterEach, describe, expect, it, vi } from "vitest";

const sendAlert = vi.fn();
const shouldSend = vi.fn();
const recordSent = vi.fn();
const resolve = vi.fn();
const openAlerts = vi.fn();
const pruneOld = vi.fn();
const listAlertAccounts = vi.fn();
const fetchAccountSnapshots = vi.fn();

vi.mock("@/lib/alerts/channels", () => ({
  adAlertsWebhookUrl: () => process.env.SLACK_AD_ALERTS_WEBHOOK_URL?.trim() || null,
  sendAlert: (...a: unknown[]) => sendAlert(...a)
}));
vi.mock("@/lib/alerts/store", () => ({
  shouldSend: (...a: unknown[]) => shouldSend(...a),
  recordSent: (...a: unknown[]) => recordSent(...a),
  resolve: (...a: unknown[]) => resolve(...a),
  openAlerts: (...a: unknown[]) => openAlerts(...a),
  pruneOld: (...a: unknown[]) => pruneOld(...a)
}));
vi.mock("@/lib/alerts/listAccounts", () => ({
  listAlertAccounts: (...a: unknown[]) => listAlertAccounts(...a)
}));
vi.mock("@/lib/alerts/metaSnapshots", () => ({
  fetchAccountSnapshots: (...a: unknown[]) => fetchAccountSnapshots(...a)
}));

import { runAdAlerts } from "@/lib/alerts/runAdAlerts";
import { addDaysISO } from "@/lib/utils/date";

const today = "2026-11-26";
const yesterday = addDaysISO(today, -1);

function account() {
  return { actId: "act_1", numericId: "1", clientName: "Vaidehi", orgId: "org-1" };
}

afterEach(() => {
  delete process.env.SLACK_AD_ALERTS_WEBHOOK_URL;
  sendAlert.mockReset();
  shouldSend.mockReset().mockResolvedValue(true);
  recordSent.mockReset();
  resolve.mockReset();
  openAlerts.mockReset().mockResolvedValue([]);
  pruneOld.mockReset().mockResolvedValue(0);
  listAlertAccounts.mockReset();
  fetchAccountSnapshots.mockReset();
});

describe("runAdAlerts missing webhook / quiet / slack fail", () => {
  it("skips when the webhook is unset and does not fetch Meta", async () => {
    const result = await runAdAlerts({
      rule: "zero",
      todayISO: today,
      now: new Date("2026-11-26T03:30:00.000Z"),
      skipQuietCheck: true
    });
    expect(result.skipped).toBe("no webhook configured");
    expect(listAlertAccounts).not.toHaveBeenCalled();
    expect(recordSent).not.toHaveBeenCalled();
  });

  it("does not record when Slack throws", async () => {
    process.env.SLACK_AD_ALERTS_WEBHOOK_URL = "https://example.invalid/hook";
    sendAlert.mockRejectedValue(new Error("slack 500"));
    listAlertAccounts.mockResolvedValue([account()]);
    fetchAccountSnapshots.mockResolvedValue([
      {
        actId: "act_1",
        name: "Vaidehi Ads",
        account_status: 1,
        disable_reason: 0,
        currency: "INR",
        balance: 0,
        amount_spent: 0,
        spend_cap: 0,
        is_prepay_account: true,
        days: [
          { dateISO: yesterday, spend: 0, currency: "INR" },
          { dateISO: addDaysISO(yesterday, -1), spend: 10, currency: "INR" },
          { dateISO: addDaysISO(yesterday, -2), spend: 12, currency: "INR" }
        ],
        error: null,
        code: null,
        isPermission: false
      }
    ]);
    await expect(
      runAdAlerts({
        rule: "zero",
        todayISO: today,
        now: new Date("2026-11-26T03:30:00.000Z"),
        skipQuietCheck: true
      })
    ).rejects.toThrow("slack 500");
    expect(recordSent).not.toHaveBeenCalled();
  });
});
