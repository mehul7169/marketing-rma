/**
 * After each cron_runs write: alert Slack when a job starts failing, at most
 * once per 24h while it stays down, then one recovery message.
 * Daily jobs (daily-summary, deals-digest, adspend-sheet, ad-alerts-zero) alert
 * on the first failure; everything else waits for 3 consecutive errors.
 * Debounce lives in public.alerts via shouldSend / recordSent / resolve.
 */

import type { CronRunLog } from "@/lib/db/cron_runs";
import { cronFailKey, type AlertRow } from "@/lib/alerts/types";
import { getAlert, recordSent, resolve, shouldSend } from "@/lib/alerts/store";
import { postSlackWebhook } from "@/lib/slack/notify";
import { formatIST } from "@/lib/timezone";

export const DAILY_CRON_JOBS = new Set([
  "daily-summary",
  "deals-digest",
  "adspend-sheet",
  "ad-alerts-zero"
]);
export const HOURLY_FAIL_STREAK = 3;
export const ALERT_COOLDOWN_HOURS = 24;
const APP_BASE = "https://tracking.runmoreads.in";
const ERROR_CLIP = 300;
const RUNS_PAGE = 200;
const RUNS_MAX_PAGES = 25;

export type CronRunSnapshot = {
  status: "success" | "error";
  error: string | null;
  ran_at: string;
};

export type CronAlertAction = "none" | "failure" | "recovery";

export type CronAlertDecision = {
  action: CronAlertAction;
  text: string | null;
  streak: number;
  failingSince: string | null;
  lastError: string | null;
};

export type CronAlertDeps = {
  now: Date;
  listRuns: (job: string) => Promise<CronRunSnapshot[]>;
  shouldSend: (key: string, minIntervalHours: number) => Promise<boolean>;
  getOpen: (key: string) => Promise<AlertRow | null>;
  recordSent: typeof recordSent;
  resolve: (key: string) => Promise<AlertRow[]>;
  post: (text: string) => Promise<void>;
};

const SETTINGS_PATH: Record<string, string> = {
  "meta-ads": "/meta-ads",
  ga4: "/website",
  wistia: "/website"
};

export function failureThreshold(job: string): number {
  return DAILY_CRON_JOBS.has(job) ? 1 : HOURLY_FAIL_STREAK;
}

export function isMetaTokenExpiry(error: string | null | undefined): boolean {
  if (!error) return false;
  return (
    error.includes("Error validating access token") ||
    error.includes("Session has expired") ||
    error.includes("(#200)")
  );
}

export function clipError(error: string | null | undefined, max = ERROR_CLIP): string {
  const t = (error ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  return t.length <= max ? t : t.slice(0, max);
}

export function failureStreak(runsNewestFirst: CronRunSnapshot[]): {
  count: number;
  failingSince: string | null;
  lastError: string | null;
} {
  let count = 0;
  let lastError: string | null = null;
  let failingSince: string | null = null;
  for (const run of runsNewestFirst) {
    if (run.status !== "error") break;
    count += 1;
    if (!lastError && run.error) lastError = run.error;
    failingSince = run.ran_at;
  }
  return { count, failingSince, lastError };
}

export function cronSettingsUrl(job: string): string | null {
  const path = SETTINGS_PATH[job];
  return path ? `${APP_BASE}${path}` : null;
}

export function buildCronFailureAlert(opts: {
  job: string;
  streak: number;
  failingSince: string;
  lastError: string | null;
}): string {
  const when = formatIST(opts.failingSince, "HH:mm");
  const times =
    opts.streak === 1
      ? `${opts.job} has failed since ${when} IST`
      : `${opts.job} has failed ${opts.streak} times in a row since ${when} IST`;
  const token = isMetaTokenExpiry(opts.lastError)
    ? " Meta access token expired / missing permission — reconnect"
    : opts.lastError
      ? ` Last error: ${clipError(opts.lastError)}`
      : "";
  let text = `⚠️ ${times}.${token}`;
  const href = cronSettingsUrl(opts.job);
  if (href) {
    const label = opts.job === "meta-ads" ? "Open Meta Ads" : "Open settings";
    text += `\n<${href}|${label}>`;
  }
  return text;
}

export function buildCronRecoveryAlert(job: string, failingSince?: string | null): string {
  if (!failingSince) return `✅ ${job} recovered`;
  return `✅ ${job} recovered (was failing since ${formatIST(failingSince, "d MMM HH:mm")} IST)`;
}

export function decideCronAlert(opts: {
  job: string;
  result: Pick<CronRunLog, "status" | "error">;
  runsNewestFirst: CronRunSnapshot[];
  openAlert: AlertRow | null;
}): CronAlertDecision {
  if (opts.result.status === "success") {
    if (!opts.openAlert || opts.openAlert.resolved_at) {
      return { action: "none", text: null, streak: 0, failingSince: null, lastError: null };
    }
    const failingSince =
      typeof opts.openAlert.payload.failingSince === "string"
        ? opts.openAlert.payload.failingSince
        : opts.openAlert.first_sent_at;
    return {
      action: "recovery",
      text: buildCronRecoveryAlert(opts.job, failingSince),
      streak: 0,
      failingSince,
      lastError: null
    };
  }

  const streak = failureStreak(opts.runsNewestFirst);
  const threshold = failureThreshold(opts.job);
  if (streak.count < threshold || !streak.failingSince) {
    return {
      action: "none",
      text: null,
      streak: streak.count,
      failingSince: streak.failingSince,
      lastError: streak.lastError
    };
  }

  const storedSince =
    typeof opts.openAlert?.payload.failingSince === "string"
      ? opts.openAlert.payload.failingSince
      : null;
  const failingSince = storedSince ?? streak.failingSince;
  const lastError = streak.lastError ?? opts.result.error;

  return {
    action: "failure",
    text: buildCronFailureAlert({
      job: opts.job,
      streak: streak.count,
      failingSince,
      lastError
    }),
    streak: streak.count,
    failingSince,
    lastError
  };
}

export async function listCronRunsNewestFirst(job: string): Promise<CronRunSnapshot[]> {
  const { supabaseAdmin } = await import("@/lib/db/supabaseAdmin");
  if (!supabaseAdmin) return [];
  const out: CronRunSnapshot[] = [];
  let offset = 0;
  for (;;) {
    const { data, error } = await supabaseAdmin
      .from("cron_runs")
      .select("status, error, ran_at")
      .eq("job", job)
      .order("ran_at", { ascending: false })
      .range(offset, offset + RUNS_PAGE - 1);
    if (error) throw error;
    const page = (data ?? []).map((row) => {
      const r = row as { status: string; error: string | null; ran_at: string };
      return {
        status: r.status === "error" ? ("error" as const) : ("success" as const),
        error: r.error ?? null,
        ran_at: String(r.ran_at)
      };
    });
    out.push(...page);
    if (page.length < RUNS_PAGE) break;
    if (out.some((r) => r.status === "success")) break;
    offset += RUNS_PAGE;
    if (offset >= RUNS_PAGE * RUNS_MAX_PAGES) break;
  }
  return out;
}

export function cronAlertWebhookUrl(): string | null {
  return process.env.SLACK_DAILY_SUMMARY_WEBHOOK_URL?.trim() || null;
}

async function postCronAlert(text: string): Promise<void> {
  const url = cronAlertWebhookUrl();
  if (!url) {
    throw new Error("SLACK_DAILY_SUMMARY_WEBHOOK_URL is not set");
  }
  await postSlackWebhook(url, text, [
    { type: "section", text: { type: "mrkdwn", text } }
  ]);
}

export function defaultCronAlertDeps(now: Date = new Date()): CronAlertDeps {
  return {
    now,
    listRuns: listCronRunsNewestFirst,
    shouldSend: (key, hours) => shouldSend(key, { minIntervalHours: hours, now }),
    getOpen: async (key) => {
      const row = await getAlert(key);
      if (!row || row.resolved_at) return null;
      return row;
    },
    recordSent,
    resolve,
    post: postCronAlert
  };
}

/** Inspect a job from cron_runs without posting or writing alert state. */
export async function inspectCronFailure(
  job: string,
  now: Date = new Date()
): Promise<CronAlertDecision & { latest: CronRunSnapshot | null; wouldSend: boolean }> {
  const deps = defaultCronAlertDeps(now);
  const [runs, open] = await Promise.all([
    listCronRunsNewestFirst(job),
    deps.getOpen(cronFailKey(job))
  ]);
  const latest = runs[0] ?? null;
  const result: Pick<CronRunLog, "status" | "error"> = latest
    ? { status: latest.status, error: latest.error }
    : { status: "success", error: null };
  const decision = decideCronAlert({
    job,
    result,
    runsNewestFirst: runs,
    openAlert: open
  });
  const wouldSend =
    decision.action === "failure"
      ? await deps.shouldSend(cronFailKey(job), ALERT_COOLDOWN_HOURS)
      : decision.action === "recovery";
  return { ...decision, latest, wouldSend };
}

/**
 * Call after writing cron_runs. Never throws — a Slack/table miss must not
 * fail the ingest.
 */
export async function reportCronResult(
  job: string,
  result: Pick<CronRunLog, "status" | "error">,
  deps: CronAlertDeps = defaultCronAlertDeps()
): Promise<CronAlertDecision> {
  try {
    const key = cronFailKey(job);
    const [runs, open] = await Promise.all([
      result.status === "error" ? deps.listRuns(job) : Promise.resolve([]),
      deps.getOpen(key)
    ]);
    const decision = decideCronAlert({
      job,
      result,
      runsNewestFirst: runs,
      openAlert: open
    });
    if (decision.action === "none" || !decision.text) return decision;

    if (decision.action === "failure") {
      const okToSend = await deps.shouldSend(key, ALERT_COOLDOWN_HOURS);
      if (!okToSend) {
        return { ...decision, action: "none", text: null };
      }
    }

    await deps.post(decision.text);

    if (decision.action === "recovery") {
      await deps.resolve(key);
    } else if (decision.failingSince) {
      await deps.recordSent({
        key,
        kind: "cron_fail",
        entity: job,
        severity: "warning",
        payload: {
          failingSince: decision.failingSince,
          lastError: clipError(decision.lastError)
        }
      });
    }
    return decision;
  } catch (e) {
    console.error("reportCronResult failed", e);
    return {
      action: "none",
      text: null,
      streak: 0,
      failingSince: null,
      lastError: result.error ?? null
    };
  }
}
