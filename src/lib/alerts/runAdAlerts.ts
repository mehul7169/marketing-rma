import { addDaysISO } from "@/lib/utils/date";
import { todayISTDateString } from "@/lib/timezone";
import {
  adAccessKey,
  adLowKey,
  adZeroKey,
  type AlertMessage
} from "@/lib/alerts/types";
import {
  openAlerts,
  pruneOld,
  recordSent,
  resolve,
  shouldSend
} from "@/lib/alerts/store";
import { adAlertsWebhookUrl, sendAlert } from "@/lib/alerts/channels";
import { isQuietHours } from "@/lib/alerts/quietHours";
import { listAlertAccounts } from "@/lib/alerts/listAccounts";
import { fetchAccountSnapshots } from "@/lib/alerts/metaSnapshots";
import {
  buildLowBalanceMessage,
  buildZeroSpendMessage,
  dailyBurn,
  daysLeft,
  inLowBalanceScope,
  lowBalanceLevel,
  remainingBalanceMajor,
  shouldAlertZeroSpend,
  spendOnDate,
  zeroSpendReason,
  type AccountStatusSnapshot,
  type AlertAccount,
  type LowBalanceLine,
  type ZeroSpendLine
} from "@/lib/alerts/adSpend";

export const AD_ALERTS_ZERO_JOB = "ad-alerts-zero";
export const AD_ALERTS_BALANCE_JOB = "ad-alerts-balance";

export type AdAlertRule = "zero" | "balance";

export type AdAlertRunResult = {
  rule: AdAlertRule;
  todayISO: string;
  yesterdayISO: string;
  dryRun: boolean;
  quiet: boolean;
  skipped: string | null;
  accountCount: number;
  message: AlertMessage | null;
  diagnostics: Array<Record<string, unknown>>;
  posted: boolean;
  pruned: number;
};

function displayName(account: AlertAccount, snap: AccountStatusSnapshot): string {
  return (account.clientName || snap.name || account.numericId).trim();
}

function accountName(account: AlertAccount, snap: AccountStatusSnapshot): string {
  return (snap.name || account.clientName || account.numericId).trim();
}

export async function loadSnapshotsForDay(todayISO: string): Promise<{
  accounts: AlertAccount[];
  snapshots: AccountStatusSnapshot[];
  yesterdayISO: string;
}> {
  const yesterdayISO = addDaysISO(todayISO, -1);
  const sinceISO = addDaysISO(todayISO, -8);
  const accounts = await listAlertAccounts();
  const snapshots = await fetchAccountSnapshots(
    accounts.map((a) => a.actId),
    sinceISO,
    todayISO
  );
  return { accounts, snapshots, yesterdayISO };
}

export async function planZeroSpendAlerts(opts: {
  todayISO: string;
  accounts: AlertAccount[];
  snapshots: AccountStatusSnapshot[];
  yesterdayISO: string;
  now?: Date;
}): Promise<{
  lines: ZeroSpendLine[];
  recovered: string[];
  recoverKeys: string[];
  accessProblems: string[];
  includeAccess: boolean;
  diagnostics: Array<Record<string, unknown>>;
}> {
  const now = opts.now ?? new Date();
  const byAct = new Map(opts.snapshots.map((s) => [s.actId, s]));
  const lines: ZeroSpendLine[] = [];
  const accessProblems: string[] = [];
  const diagnostics: Array<Record<string, unknown>> = [];

  for (const account of opts.accounts) {
    const snap = byAct.get(account.actId);
    if (!snap) continue;
    const ySpend = spendOnDate(snap.days, opts.yesterdayISO);
    const tSpend = spendOnDate(snap.days, opts.todayISO);
    const wouldZero = shouldAlertZeroSpend(snap, opts.yesterdayISO);
    diagnostics.push({
      actId: account.actId,
      client: displayName(account, snap),
      status: snap.account_status,
      balanceMinor: snap.balance,
      yesterdaySpend: ySpend,
      todaySpend: tSpend,
      permission: snap.isPermission,
      error: snap.error,
      wouldZero,
      reason: wouldZero ? zeroSpendReason(snap) : null
    });
    if (snap.isPermission || (snap.code != null && (snap.code === 200 || snap.code === 190))) {
      accessProblems.push(displayName(account, snap));
      continue;
    }
    if (!wouldZero) continue;
    const key = adZeroKey(account.actId, opts.yesterdayISO);
    if (!(await shouldSend(key, { minIntervalHours: 24, now }))) continue;
    lines.push({
      actId: account.actId,
      numericId: account.numericId,
      clientName: account.clientName,
      accountName: accountName(account, snap),
      reason: zeroSpendReason(snap)
    });
  }

  const openZero = await openAlerts("ad_zero_spend");
  const recovered: string[] = [];
  const recoverKeys: string[] = [];
  for (const row of openZero) {
    const actId = row.entity ?? row.key.split(":")[1];
    if (!actId) continue;
    const snap = byAct.get(actId);
    const account = opts.accounts.find((a) => a.actId === actId);
    if (!snap) continue;
    const ySpend = spendOnDate(snap.days, opts.yesterdayISO);
    const tSpend = spendOnDate(snap.days, opts.todayISO);
    if (ySpend > 0 || tSpend > 0) {
      recovered.push(displayName(account ?? { actId, numericId: actId.replace(/^act_/, ""), clientName: "", orgId: null }, snap));
      recoverKeys.push(row.key);
    }
  }

  const accessKey = adAccessKey(opts.todayISO);
  const includeAccess =
    accessProblems.length > 0 &&
    (await shouldSend(accessKey, { minIntervalHours: 24, now }));

  return {
    lines,
    recovered,
    recoverKeys,
    accessProblems: includeAccess ? accessProblems : [],
    includeAccess,
    diagnostics
  };
}

export async function planLowBalanceAlerts(opts: {
  todayISO: string;
  accounts: AlertAccount[];
  snapshots: AccountStatusSnapshot[];
  now?: Date;
}): Promise<{ lines: LowBalanceLine[]; diagnostics: Array<Record<string, unknown>> }> {
  const now = opts.now ?? new Date();
  const byAct = new Map(opts.snapshots.map((s) => [s.actId, s]));
  const lines: LowBalanceLine[] = [];
  const diagnostics: Array<Record<string, unknown>> = [];

  for (const account of opts.accounts) {
    const snap = byAct.get(account.actId);
    if (!snap) continue;
    const remaining = remainingBalanceMajor(snap);
    const burn = dailyBurn(snap.days, opts.todayISO);
    const left = remaining == null ? null : daysLeft(remaining, burn);
    const inScope = inLowBalanceScope(snap);
    const level = left == null ? null : lowBalanceLevel(left);
    diagnostics.push({
      actId: account.actId,
      client: displayName(account, snap),
      inScope,
      remaining,
      burn,
      daysLeft: left,
      level,
      isPrepay: snap.is_prepay_account,
      spendCapMinor: snap.spend_cap,
      error: snap.error
    });
    if (!inScope || remaining == null || left == null || !level) continue;
    const key = adLowKey(account.actId, opts.todayISO, level);
    if (!(await shouldSend(key, { minIntervalHours: 24, now }))) continue;
    lines.push({
      actId: account.actId,
      numericId: account.numericId,
      clientName: account.clientName,
      accountName: accountName(account, snap),
      remaining,
      burn,
      daysLeft: left,
      level,
      currency: snap.currency
    });
  }

  lines.sort((a, b) => {
    if (a.level !== b.level) return a.level === "urgent" ? -1 : 1;
    return a.daysLeft - b.daysLeft;
  });
  return { lines, diagnostics };
}

export async function runAdAlerts(opts: {
  rule: AdAlertRule;
  todayISO?: string;
  dryRun?: boolean;
  now?: Date;
  skipQuietCheck?: boolean;
}): Promise<AdAlertRunResult> {
  const now = opts.now ?? new Date();
  const todayISO = opts.todayISO ?? todayISTDateString();
  const yesterdayISO = addDaysISO(todayISO, -1);
  const dryRun = Boolean(opts.dryRun);
  const quiet = opts.skipQuietCheck ? false : isQuietHours(now);

  const base = {
    rule: opts.rule,
    todayISO,
    yesterdayISO,
    dryRun,
    quiet,
    skipped: null as string | null,
    accountCount: 0,
    message: null as AlertMessage | null,
    diagnostics: [] as Array<Record<string, unknown>>,
    posted: false,
    pruned: 0
  };

  if (quiet && !dryRun) {
    return { ...base, skipped: "quiet hours" };
  }
  if (!dryRun && !adAlertsWebhookUrl()) {
    return { ...base, skipped: "no webhook configured" };
  }

  const loaded = await loadSnapshotsForDay(todayISO);
  base.accountCount = loaded.accounts.length;

  if (opts.rule === "zero") {
    const plan = await planZeroSpendAlerts({
      todayISO,
      accounts: loaded.accounts,
      snapshots: loaded.snapshots,
      yesterdayISO: loaded.yesterdayISO,
      now
    });
    const message = buildZeroSpendMessage({
      yesterdayISO: loaded.yesterdayISO,
      lines: plan.lines,
      recovered: plan.recovered,
      accessProblems: plan.includeAccess ? plan.accessProblems : []
    });
    base.diagnostics = plan.diagnostics;
    base.message = message;

    if (!dryRun && message) {
      await sendAlert(message);
      base.posted = true;
      for (const line of plan.lines) {
        await recordSent({
          key: adZeroKey(line.actId, loaded.yesterdayISO),
          kind: "ad_zero_spend",
          entity: line.actId,
          severity: "warning",
          payload: { reason: line.reason, client: line.clientName }
        });
      }
      for (const key of plan.recoverKeys) {
        await resolve(key);
      }
      if (plan.includeAccess) {
        await recordSent({
          key: adAccessKey(todayISO),
          kind: "ad_access",
          entity: null,
          severity: "warning",
          payload: { accounts: plan.accessProblems }
        });
      }
    }
    if (!dryRun) {
      base.pruned = await pruneOld(now);
    }
    return base;
  }

  const plan = await planLowBalanceAlerts({
    todayISO,
    accounts: loaded.accounts,
    snapshots: loaded.snapshots,
    now
  });
  const message = buildLowBalanceMessage(plan.lines);
  base.diagnostics = plan.diagnostics;
  base.message = message;
  if (!dryRun && message) {
    await sendAlert(message);
    base.posted = true;
    for (const line of plan.lines) {
      await recordSent({
        key: adLowKey(line.actId, todayISO, line.level),
        kind: "ad_low_balance",
        entity: line.actId,
        severity: line.level,
        payload: {
          remaining: line.remaining,
          burn: line.burn,
          daysLeft: line.daysLeft,
          client: line.clientName
        }
      });
    }
  }
  return base;
}

export function printAdAlertDryRun(result: AdAlertRunResult): string {
  const lines = [
    `rule=${result.rule} today=${result.todayISO} yesterday=${result.yesterdayISO} accounts=${result.accountCount} dryRun=${result.dryRun}`,
    result.skipped ? `skipped: ${result.skipped}` : result.message ? "would post:" : "nothing to post"
  ];
  if (result.message) {
    lines.push(result.message.text);
    const section = (result.message.blocks as Array<{ text?: { text?: string } }> | undefined)?.find(
      (b) => b.text?.text && !b.text.text.startsWith("⚠️") && !b.text.text.startsWith("🔔")
    );
    if (section?.text?.text) lines.push(section.text.text);
  }
  lines.push("--- diagnostics ---");
  for (const d of result.diagnostics) {
    lines.push(JSON.stringify(d));
  }
  return lines.join("\n");
}
