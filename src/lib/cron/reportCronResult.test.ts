import { describe, expect, it, vi } from "vitest";
import type { CronRunLog } from "@/lib/db/cron_runs";
import type { AlertRow, RecordSentInput } from "@/lib/alerts/types";
import { cronFailKey } from "@/lib/alerts/types";
import { shouldSendFromRow } from "@/lib/alerts/store";
import {
  ALERT_COOLDOWN_HOURS,
  buildCronFailureAlert,
  clipError,
  decideCronAlert,
  isMetaTokenExpiry,
  reportCronResult,
  type CronAlertDeps,
  type CronRunSnapshot
} from "@/lib/cron/reportCronResult";

const TOKEN =
  "Error validating access token: Session has expired on Tuesday, 11th October 2026 02:30:00";
const T0 = new Date("2026-10-11T02:30:00.000Z"); // 08:00 IST

function hour(n: number): Date {
  return new Date(T0.getTime() + n * 60 * 60 * 1000);
}

function memoryDeps() {
  const runs: CronRunSnapshot[] = [];
  const table = new Map<string, AlertRow>();
  const posts: string[] = [];
  let now = T0;
  let failPost = false;

  const deps = (): CronAlertDeps => ({
    now,
    listRuns: async () => runs.slice(),
    shouldSend: async (key, hours) => shouldSendFromRow(table.get(key) ?? null, hours, now),
    getOpen: async (key) => {
      const row = table.get(key);
      if (!row || row.resolved_at) return null;
      return row;
    },
    recordSent: async (input: RecordSentInput) => {
      const existing = table.get(input.key);
      const iso = now.toISOString();
      const row: AlertRow = {
        id: existing?.id ?? `id-${input.key}`,
        key: input.key,
        kind: input.kind,
        entity: input.entity ?? null,
        severity: input.severity ?? "warning",
        org_id: input.orgId ?? null,
        payload: input.payload ?? {},
        channel: input.channel ?? "slack",
        first_sent_at: existing?.first_sent_at ?? iso,
        last_sent_at: iso,
        send_count: (existing?.send_count ?? 0) + 1,
        resolved_at: null,
        created_at: existing?.created_at ?? iso
      };
      table.set(input.key, row);
      return row;
    },
    resolve: async (key) => {
      const row = table.get(key);
      if (!row || row.resolved_at) return [];
      const next = { ...row, resolved_at: now.toISOString() };
      table.set(key, next);
      return [next];
    },
    post: async (text) => {
      if (failPost) throw new Error("slack down");
      posts.push(text);
    }
  });

  async function fail(at: Date, error = TOKEN) {
    now = at;
    runs.unshift({ status: "error", error, ran_at: at.toISOString() });
    return reportCronResult("meta-ads", { status: "error", error }, deps());
  }
  async function succeed(at: Date) {
    now = at;
    runs.unshift({ status: "success", error: null, ran_at: at.toISOString() });
    return reportCronResult("meta-ads", { status: "success", error: null }, deps());
  }
  return {
    fail,
    succeed,
    posts,
    table,
    setFailPost: (v: boolean) => {
      failPost = v;
    }
  };
}

describe("isMetaTokenExpiry / clipError", () => {
  it("detects Graph API session expiry and (#200)", () => {
    expect(isMetaTokenExpiry(TOKEN)).toBe(true);
    expect(isMetaTokenExpiry("(#200) Requires permission")).toBe(true);
    expect(isMetaTokenExpiry("timeout")).toBe(false);
    expect(clipError("a".repeat(400))).toHaveLength(300);
  });
});

describe("buildCronFailureAlert", () => {
  it("uses the token copy and links Meta Ads", () => {
    const text = buildCronFailureAlert({
      job: "meta-ads",
      streak: 3,
      failingSince: T0.toISOString(),
      lastError: TOKEN
    });
    expect(text).toContain("⚠️ meta-ads has failed 3 times in a row since 08:00 IST.");
    expect(text).toContain("Meta access token expired / missing permission — reconnect");
    expect(text).toContain("https://tracking.runmoreads.in/meta-ads");
    expect(text).not.toContain("hooks.slack.com");
  });

  it("clips a generic last error to 300 chars", () => {
    const text = buildCronFailureAlert({
      job: "ga4",
      streak: 3,
      failingSince: T0.toISOString(),
      lastError: "boom " + "x".repeat(400)
    });
    expect(text).toContain("Last error:");
    const last = text.split("Last error: ")[1]?.split("\n")[0] ?? "";
    expect(last.length).toBeLessThanOrEqual(300);
  });
});

describe("decideCronAlert daily vs hourly", () => {
  it("alerts a daily job on the first failure", () => {
    const run: CronRunSnapshot = {
      status: "error",
      error: "Missing webhook",
      ran_at: T0.toISOString()
    };
    const d = decideCronAlert({
      job: "daily-summary",
      result: run,
      runsNewestFirst: [run],
      openAlert: null
    });
    expect(d.action).toBe("failure");
    expect(d.text).toContain("daily-summary has failed since 08:00 IST");
  });

  it("alerts adspend-sheet and ad-alerts-zero on the first failure", () => {
    const run: CronRunSnapshot = {
      status: "error",
      error: "All ad accounts failed",
      ran_at: T0.toISOString()
    };
    expect(
      decideCronAlert({
        job: "adspend-sheet",
        result: run,
        runsNewestFirst: [run],
        openAlert: null
      }).action
    ).toBe("failure");
    expect(
      decideCronAlert({
        job: "ad-alerts-zero",
        result: run,
        runsNewestFirst: [run],
        openAlert: null
      }).action
    ).toBe("failure");
  });
});

describe("reportCronResult meta-ads streak", () => {
  it("alerts once on the 3rd failure, stays quiet for 20 more inside 24h, then recovers", async () => {
    const { fail, succeed, posts, table } = memoryDeps();
    await fail(hour(0));
    await fail(hour(1));
    expect(posts).toHaveLength(0);

    const third = await fail(hour(2));
    expect(third.action).toBe("failure");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toContain("has failed 3 times in a row since 08:00 IST");
    expect(posts[0]).toContain("Meta access token expired");
    const row = table.get(cronFailKey("meta-ads"));
    expect(row?.payload.failingSince).toBe(T0.toISOString());
    expect(row?.send_count).toBe(1);

    for (let i = 3; i <= 22; i += 1) {
      const d = await fail(hour(i));
      expect(d.action).toBe("none");
    }
    expect(posts).toHaveLength(1);
    expect(hour(22).getTime() - hour(2).getTime()).toBeLessThan(ALERT_COOLDOWN_HOURS * 3600000);

    const recovered = await succeed(hour(23));
    expect(recovered.action).toBe("recovery");
    expect(posts).toHaveLength(2);
    expect(posts[1]).toContain("✅ meta-ads recovered (was failing since");
    expect(table.get(cronFailKey("meta-ads"))?.resolved_at).toBeTruthy();
  });

  it("re-alerts after 24h while still failing and increments send_count", async () => {
    const { fail, posts, table } = memoryDeps();
    await fail(hour(0));
    await fail(hour(1));
    await fail(hour(2));
    expect(posts).toHaveLength(1);
    await fail(hour(2 + 25));
    expect(posts).toHaveLength(2);
    expect(posts[1]).toContain("⚠️ meta-ads has failed");
    expect(table.get(cronFailKey("meta-ads"))?.send_count).toBe(2);
  });

  it("does not record when Slack fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { fail, posts, table, setFailPost } = memoryDeps();
    await fail(hour(0));
    await fail(hour(1));
    setFailPost(true);
    const third = await fail(hour(2));
    expect(third.action).toBe("none");
    expect(posts).toHaveLength(0);
    expect(table.get(cronFailKey("meta-ads"))).toBeUndefined();
  });
});

describe("decideCronAlert cooldown uses stored last_alert_at", () => {
  it("does not treat a lone success as recovery without an open alert", () => {
    const result: Pick<CronRunLog, "status" | "error"> = { status: "success", error: null };
    const d = decideCronAlert({
      job: "meta-ads",
      result,
      runsNewestFirst: [],
      openAlert: null
    });
    expect(d.action).toBe("none");
  });
});
