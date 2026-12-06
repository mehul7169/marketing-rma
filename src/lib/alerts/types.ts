export type AlertSeverity = "info" | "warning" | "urgent" | "resolved";
export type AlertChannel = "slack" | "whatsapp";

export type AlertKind =
  | "cron_fail"
  | "ad_zero_spend"
  | "ad_low_balance"
  | "ad_access";

export type AlertRow = {
  id: string;
  key: string;
  kind: string;
  entity: string | null;
  severity: AlertSeverity;
  org_id: string | null;
  payload: Record<string, unknown>;
  channel: AlertChannel;
  first_sent_at: string;
  last_sent_at: string;
  send_count: number;
  resolved_at: string | null;
  created_at: string;
};

export type RecordSentInput = {
  key: string;
  kind: string;
  entity?: string | null;
  severity?: AlertSeverity;
  orgId?: string | null;
  payload?: Record<string, unknown>;
  channel?: AlertChannel;
};

export type AlertMessage = {
  text: string;
  blocks?: unknown[];
};

export function cronFailKey(job: string): string {
  return `cron_fail:${job}`;
}

export function adZeroKey(actId: string, dateISO: string): string {
  return `ad_zero:${actId}:${dateISO}`;
}

export function adLowKey(
  actId: string,
  dateISO: string,
  level: "warning" | "urgent"
): string {
  return `ad_low:${actId}:${dateISO}:${level}`;
}

export function adAccessKey(dateISO: string): string {
  return `ad_access:${dateISO}`;
}
