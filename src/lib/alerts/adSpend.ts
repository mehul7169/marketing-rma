import { formatInr } from "@/lib/format";
import { addDaysISO } from "@/lib/utils/date";
import { formatCalendarDate } from "@/lib/timezone";
import type { AlertMessage } from "@/lib/alerts/types";
import type { DaySpend } from "@/lib/adspend/metaGraph";

/** Meta account money fields (balance, amount_spent, spend_cap) are minor units. */
export const META_MINOR_UNITS = 100;

export const ZERO_PREVIOUS_DAYS = 7;
export const ZERO_ACTIVE_DAYS_REQUIRED = 2;
export const LOW_BALANCE_WARNING_DAYS = 1.5;
export const LOW_BALANCE_URGENT_DAYS = 0.5;

export type AccountStatusSnapshot = {
  actId: string;
  name: string | null;
  account_status: number | null;
  disable_reason: number | null;
  currency: string | null;
  balance: number | null;
  amount_spent: number | null;
  spend_cap: number | null;
  is_prepay_account: boolean | null;
  days: DaySpend[];
  error: string | null;
  code: number | null;
  isPermission: boolean;
};

export type AlertAccount = {
  actId: string;
  numericId: string;
  clientName: string;
  orgId: string | null;
};

const ACCOUNT_STATUS_LABEL: Record<number, string> = {
  1: "Active",
  2: "Disabled",
  3: "Unsettled",
  7: "Pending risk review",
  8: "Pending settlement",
  9: "In grace period",
  100: "Pending closure",
  101: "Closed",
  201: "Active",
  202: "Closed"
};

const DISABLE_REASON_LABEL: Record<number, string> = {
  0: "None",
  1: "Ads integrity policy",
  2: "Ads IP review",
  3: "Payment risk",
  4: "Gray account shut down",
  5: "Ads AFC review",
  6: "Business integrity review",
  7: "Permanently closed",
  8: "Unused reseller account",
  9: "Unused account",
  10: "Umbrella ad account",
  11: "Business Manager integrity policy",
  12: "Misrepresented ad account",
  13: "Deshare legal entity",
  14: "CTX thread review",
  15: "Compromised ad account"
};

export function fromMinorUnits(raw: number | null | undefined): number {
  if (raw == null || !Number.isFinite(raw)) return 0;
  return raw / META_MINOR_UNITS;
}

export function spendOnDate(days: DaySpend[], dateISO: string): number {
  return days.find((d) => d.dateISO === dateISO)?.spend ?? 0;
}

export function previousSevenDates(yesterdayISO: string): string[] {
  const out: string[] = [];
  for (let i = 1; i <= ZERO_PREVIOUS_DAYS; i += 1) {
    out.push(addDaysISO(yesterdayISO, -i));
  }
  return out;
}

export function daysWithSpend(days: DaySpend[], dates: string[]): number {
  return dates.filter((dateISO) => spendOnDate(days, dateISO) > 0).length;
}

export function isAccountActive(status: number | null): boolean {
  return status === 1 || status === 201;
}

export function hasSpendCap(spendCap: number | null | undefined): boolean {
  return spendCap != null && spendCap > 0;
}

export function prepaidBalanceExhausted(snap: AccountStatusSnapshot): boolean {
  if (!snap.is_prepay_account) return false;
  return fromMinorUnits(snap.balance) < 1;
}

export function spendingLimitReached(snap: AccountStatusSnapshot): boolean {
  if (!hasSpendCap(snap.spend_cap) || snap.amount_spent == null || snap.spend_cap == null) {
    return false;
  }
  return snap.amount_spent >= snap.spend_cap;
}

export function zeroSpendReason(snap: AccountStatusSnapshot): string {
  if (!isAccountActive(snap.account_status)) {
    const status =
      snap.account_status == null
        ? "Inactive"
        : ACCOUNT_STATUS_LABEL[snap.account_status] ?? `Status ${snap.account_status}`;
    const reason =
      snap.disable_reason != null && snap.disable_reason !== 0
        ? DISABLE_REASON_LABEL[snap.disable_reason] ?? `reason ${snap.disable_reason}`
        : null;
    return reason ? `${status} — ${reason}` : status;
  }
  if (prepaidBalanceExhausted(snap)) return "Prepaid balance exhausted";
  if (spendingLimitReached(snap)) return "Spending limit reached";
  return "No delivery — check campaigns / payment method";
}

export function shouldAlertZeroSpend(
  snap: AccountStatusSnapshot,
  yesterdayISO: string
): boolean {
  if (snap.isPermission) return false;
  if (snap.error) return false;
  if (spendOnDate(snap.days, yesterdayISO) > 0) return false;
  return daysWithSpend(snap.days, previousSevenDates(yesterdayISO)) >= ZERO_ACTIVE_DAYS_REQUIRED;
}

export function remainingBalanceMajor(snap: AccountStatusSnapshot): number | null {
  const parts: number[] = [];
  if (snap.is_prepay_account && snap.balance != null) {
    parts.push(fromMinorUnits(snap.balance));
  }
  if (hasSpendCap(snap.spend_cap) && snap.amount_spent != null && snap.spend_cap != null) {
    parts.push(fromMinorUnits(snap.spend_cap - snap.amount_spent));
  }
  if (!parts.length) return null;
  return Math.max(0, Math.min(...parts));
}

export function inLowBalanceScope(snap: AccountStatusSnapshot): boolean {
  if (snap.isPermission || snap.error) return false;
  const remaining = remainingBalanceMajor(snap);
  if (remaining == null || remaining <= 0) return false;
  if (snap.is_prepay_account && snap.balance != null && fromMinorUnits(snap.balance) > 0) {
    return true;
  }
  return hasSpendCap(snap.spend_cap);
}

/** Average of the last 7 days (looking back from `asOfISO`) that had spend > 0. */
export function dailyBurn(days: DaySpend[], asOfISO: string): number {
  const window: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    window.push(addDaysISO(asOfISO, -i));
  }
  const spent = window
    .map((dateISO) => spendOnDate(days, dateISO))
    .filter((n) => n > 0);
  if (!spent.length) return 0;
  return spent.reduce((a, b) => a + b, 0) / spent.length;
}

export function daysLeft(remaining: number, burn: number): number | null {
  if (burn <= 0) return null;
  return remaining / burn;
}

export type LowBalanceLevel = "warning" | "urgent";

export function lowBalanceLevel(days: number): LowBalanceLevel | null {
  if (days < LOW_BALANCE_URGENT_DAYS) return "urgent";
  if (days < LOW_BALANCE_WARNING_DAYS) return "warning";
  return null;
}

export function adsManagerUrl(numericId: string): string {
  return `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${encodeURIComponent(numericId)}`;
}

export function formatDaysLeft(n: number): string {
  if (n < 0.05) return "0";
  return String(Math.round(n * 10) / 10);
}

export function formatSpendAmount(amount: number, currency: string | null): string {
  if (!currency || currency === "INR") return formatInr(amount);
  return `${amount.toLocaleString("en-IN", { maximumFractionDigits: 0 })} ${currency}`;
}

export type ZeroSpendLine = {
  actId: string;
  numericId: string;
  clientName: string;
  accountName: string;
  reason: string;
};

export type LowBalanceLine = {
  actId: string;
  numericId: string;
  clientName: string;
  accountName: string;
  remaining: number;
  burn: number;
  daysLeft: number;
  level: LowBalanceLevel;
  currency: string | null;
};

function accountLine(clientName: string, accountName: string, numericId: string, rest: string) {
  const name = accountName.trim() || numericId;
  const client = clientName.trim() || name;
  return `${client} · <${adsManagerUrl(numericId)}|${name}> · ${rest}`;
}

export function buildZeroSpendMessage(opts: {
  yesterdayISO: string;
  lines: ZeroSpendLine[];
  recovered: string[];
  accessProblems: string[];
}): AlertMessage | null {
  const parts: string[] = [];
  const header = `⚠️ ₹0 spend yesterday (${formatCalendarDate(opts.yesterdayISO, "EEE d MMM")})`;
  if (opts.lines.length) {
    parts.push(opts.lines.map((l) => accountLine(l.clientName, l.accountName, l.numericId, l.reason)).join("\n"));
  }
  if (opts.recovered.length) {
    parts.push(opts.recovered.map((name) => `✅ Back running: ${name}`).join("\n"));
  }
  if (opts.accessProblems.length) {
    parts.push(`Access problems: ${opts.accessProblems.join(", ")}`);
  }
  if (!parts.length) return null;
  const body = parts.join("\n\n");
  return {
    text: header,
    blocks: [
      { type: "header", text: { type: "plain_text", text: header, emoji: true } },
      { type: "section", text: { type: "mrkdwn", text: body } }
    ]
  };
}

export function buildLowBalanceMessage(lines: LowBalanceLine[]): AlertMessage | null {
  if (!lines.length) return null;
  const header = "🔔 Low balance";
  const body = lines
    .map((l) => {
      const rest = `${formatSpendAmount(l.remaining, l.currency)} left ≈ ${formatDaysLeft(l.daysLeft)} days at ${formatSpendAmount(l.burn, l.currency)}/day`;
      const line = accountLine(l.clientName, l.accountName, l.numericId, rest);
      return l.level === "urgent" ? `🚨 ${line}` : line;
    })
    .join("\n");
  return {
    text: header,
    blocks: [
      { type: "header", text: { type: "plain_text", text: header, emoji: true } },
      { type: "section", text: { type: "mrkdwn", text: body } }
    ]
  };
}
