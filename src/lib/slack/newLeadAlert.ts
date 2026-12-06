import type { LeadRow } from "@/lib/leads/types";
import { notifySlackNewLead } from "@/lib/slack/messages";
import { sendSlackMessage } from "@/lib/slack/notify";

/** Same org the website `/api/ingest/lead-form` path notifies for. */
export const SLACK_NEW_LEAD_ORG_SLUG = "rma";

export const NEW_LEAD_FRESHNESS_MS = 2 * 60 * 60 * 1000;
export const NEW_LEAD_SLACK_MAX_PER_MINUTE = 10;
export const NEW_LEAD_SLACK_WINDOW_MS = 60_000;
export const NEW_LEAD_SLACK_OVERFLOW_FLUSH_MS = 1_500;
export const NEW_LEAD_SLACK_TIMEOUT_MS = 3_000;

type WindowState = {
  windowStart: number;
  individual: number;
  overflow: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
};

let windowState: WindowState | null = null;

export function isSlackNewLeadOrg(orgSlug: string | null | undefined): boolean {
  return (orgSlug ?? "").trim().toLowerCase() === SLACK_NEW_LEAD_ORG_SLUG;
}

export function isFreshNewLead(
  submittedAt: string | null | undefined,
  now = Date.now()
): boolean {
  if (!submittedAt) return false;
  const t = Date.parse(submittedAt);
  if (Number.isNaN(t)) return false;
  return now - t <= NEW_LEAD_FRESHNESS_MS;
}

export function shouldNotifyQuickformNewLead(opts: {
  orgSlug: string | null | undefined;
  created: boolean;
  submittedAt: string | null | undefined;
  now?: number;
}): boolean {
  if (!opts.created) return false;
  if (!isSlackNewLeadOrg(opts.orgSlug)) return false;
  return isFreshNewLead(opts.submittedAt, opts.now);
}

function clearFlushTimer(state: WindowState | null) {
  if (state?.flushTimer) {
    clearTimeout(state.flushTimer);
    state.flushTimer = null;
  }
}

export function resetNewLeadSlackRateLimitForTests() {
  clearFlushTimer(windowState);
  windowState = null;
}

async function postOverflowSummary(n: number): Promise<void> {
  if (n <= 0) return;
  await sendSlackMessage(`+${n} more new leads`);
}

function rotateWindow(now: number): WindowState {
  const overflow = windowState?.overflow ?? 0;
  clearFlushTimer(windowState);
  windowState = {
    windowStart: now,
    individual: 0,
    overflow: 0,
    flushTimer: null
  };
  if (overflow > 0) void postOverflowSummary(overflow);
  return windowState;
}

function getWindow(now: number): WindowState {
  if (!windowState || now - windowState.windowStart >= NEW_LEAD_SLACK_WINDOW_MS) {
    return rotateWindow(now);
  }
  return windowState;
}

function scheduleOverflowFlush() {
  if (!windowState) return;
  clearFlushTimer(windowState);
  windowState.flushTimer = setTimeout(() => {
    void flushNewLeadSlackOverflow();
  }, NEW_LEAD_SLACK_OVERFLOW_FLUSH_MS);
}

export async function flushNewLeadSlackOverflow(): Promise<void> {
  if (!windowState) return;
  const n = windowState.overflow;
  windowState.overflow = 0;
  clearFlushTimer(windowState);
  await postOverflowSummary(n);
}

export async function dispatchQuickformNewLeadSlack(
  lead: LeadRow,
  now = Date.now()
): Promise<void> {
  const w = getWindow(now);
  if (w.individual < NEW_LEAD_SLACK_MAX_PER_MINUTE) {
    w.individual += 1;
    await notifySlackNewLead(lead);
    return;
  }
  w.overflow += 1;
  scheduleOverflowFlush();
}

function withTimeout(task: Promise<unknown>, ms: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("slack notify timed out")), ms);
    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function scheduleBackground(task: Promise<unknown>) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { waitUntil } = require("@vercel/functions") as {
      waitUntil?: (p: Promise<unknown>) => void;
    };
    if (typeof waitUntil === "function") {
      waitUntil(task);
      return;
    }
  } catch {
    // Local / non-Vercel: keep the promise on the event loop.
  }
  void task;
}

/**
 * After a successful Quickform insert: fire-and-forget Slack.
 * Never throws. Never retries (a timeout must not double-post).
 */
export function scheduleQuickformNewLeadSlack(opts: {
  orgSlug: string | null | undefined;
  created: boolean;
  submittedAt: string | null | undefined;
  lead: LeadRow;
  now?: number;
}): Promise<unknown> | undefined {
  if (!shouldNotifyQuickformNewLead(opts)) return undefined;

  const task = withTimeout(
    dispatchQuickformNewLeadSlack(opts.lead, opts.now),
    NEW_LEAD_SLACK_TIMEOUT_MS
  ).catch((err) => {
    console.error("[quickform-lead] slack notify failed", err);
  });
  scheduleBackground(task);
  return task;
}
