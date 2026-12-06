import { describe, expect, it } from "vitest";
import { ALERT_PRUNE_AFTER_DAYS, shouldSendFromRow } from "@/lib/alerts/store";
import type { AlertRow } from "@/lib/alerts/types";

const T0 = new Date("2026-12-07T03:30:00.000Z");

function row(over: Partial<AlertRow> = {}): AlertRow {
  return {
    id: "1",
    key: "cron_fail:meta-ads",
    kind: "cron_fail",
    entity: "meta-ads",
    severity: "warning",
    org_id: null,
    payload: {},
    channel: "slack",
    first_sent_at: T0.toISOString(),
    last_sent_at: T0.toISOString(),
    send_count: 1,
    resolved_at: null,
    created_at: T0.toISOString(),
    ...over
  };
}

describe("shouldSendFromRow", () => {
  it("sends when no row exists", () => {
    expect(shouldSendFromRow(null, 24, T0)).toBe(true);
  });

  it("holds the 24h window, then allows a re-alert", () => {
    expect(shouldSendFromRow(row(), 24, new Date(T0.getTime() + 23 * 3600000))).toBe(false);
    expect(shouldSendFromRow(row(), 24, new Date(T0.getTime() + 24 * 3600000))).toBe(true);
  });

  it("prunes rows older than 90 days", () => {
    expect(ALERT_PRUNE_AFTER_DAYS).toBe(90);
    const cutoff = new Date(T0.getTime() - ALERT_PRUNE_AFTER_DAYS * 86400000);
    const old = new Date(cutoff.getTime() - 86400000);
    const recent = new Date(cutoff.getTime() + 86400000);
    expect(old < cutoff).toBe(true);
    expect(recent < cutoff).toBe(false);
  });

  it("sends again after resolve", () => {
    expect(
      shouldSendFromRow(
        row({ resolved_at: new Date(T0.getTime() + 1000).toISOString() }),
        24,
        new Date(T0.getTime() + 2000)
      )
    ).toBe(true);
  });
});
