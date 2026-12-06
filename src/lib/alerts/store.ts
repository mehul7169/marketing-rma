import { supabaseAdmin } from "@/lib/db/supabaseAdmin";
import type { AlertRow, RecordSentInput } from "@/lib/alerts/types";

export const ALERT_PRUNE_AFTER_DAYS = 90;

function requireDb() {
  if (!supabaseAdmin) throw new Error("Supabase is not configured.");
  return supabaseAdmin;
}

function asAlert(row: Record<string, unknown>): AlertRow {
  const payload = row.payload;
  return {
    id: String(row.id),
    key: String(row.key),
    kind: String(row.kind),
    entity: row.entity == null ? null : String(row.entity),
    severity: (row.severity as AlertRow["severity"]) ?? "warning",
    org_id: row.org_id == null ? null : String(row.org_id),
    payload:
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? (payload as Record<string, unknown>)
        : {},
    channel: row.channel === "whatsapp" ? "whatsapp" : "slack",
    first_sent_at: String(row.first_sent_at ?? row.created_at ?? ""),
    last_sent_at: String(row.last_sent_at ?? ""),
    send_count: Number(row.send_count ?? 1),
    resolved_at: row.resolved_at == null ? null : String(row.resolved_at),
    created_at: String(row.created_at ?? "")
  };
}

export function shouldSendFromRow(
  row: AlertRow | null,
  minIntervalHours: number,
  now: Date = new Date()
): boolean {
  if (!row) return true;
  if (row.resolved_at) return true;
  const last = Date.parse(row.last_sent_at);
  if (!Number.isFinite(last)) return true;
  return now.getTime() - last >= minIntervalHours * 60 * 60 * 1000;
}

export async function getAlert(key: string): Promise<AlertRow | null> {
  const db = requireDb();
  const { data, error } = await db.from("alerts").select("*").eq("key", key).maybeSingle();
  if (error) throw error;
  return data ? asAlert(data as Record<string, unknown>) : null;
}

export async function shouldSend(
  key: string,
  opts: { minIntervalHours: number; now?: Date }
): Promise<boolean> {
  const row = await getAlert(key);
  return shouldSendFromRow(row, opts.minIntervalHours, opts.now);
}

export async function recordSent(input: RecordSentInput): Promise<AlertRow> {
  const db = requireDb();
  const now = new Date().toISOString();
  const existing = await getAlert(input.key);
  const payload = input.payload ?? {};
  const severity = input.severity ?? "warning";
  const channel = input.channel ?? "slack";
  const entity = input.entity ?? null;
  const org_id = input.orgId ?? null;

  if (!existing) {
    const { data, error } = await db
      .from("alerts")
      .insert({
        key: input.key,
        kind: input.kind,
        entity,
        severity,
        org_id,
        payload,
        channel,
        first_sent_at: now,
        last_sent_at: now,
        send_count: 1,
        resolved_at: null
      })
      .select("*")
      .single();
    if (error) throw error;
    return asAlert(data as Record<string, unknown>);
  }

  const { data, error } = await db
    .from("alerts")
    .update({
      kind: input.kind,
      entity,
      severity,
      org_id,
      payload,
      channel,
      last_sent_at: now,
      send_count: existing.send_count + 1,
      resolved_at: null
    })
    .eq("key", input.key)
    .select("*")
    .single();
  if (error) throw error;
  return asAlert(data as Record<string, unknown>);
}

function isPrefixQuery(keyOrPrefix: string): boolean {
  return keyOrPrefix.endsWith(":") || keyOrPrefix.endsWith("*");
}

export async function resolve(keyOrPrefix: string): Promise<AlertRow[]> {
  const db = requireDb();
  const now = new Date().toISOString();
  let query = db
    .from("alerts")
    .update({ resolved_at: now })
    .is("resolved_at", null);
  if (isPrefixQuery(keyOrPrefix)) {
    const prefix = keyOrPrefix.replace(/\*$/, "");
    query = query.like("key", `${prefix}%`);
  } else {
    query = query.eq("key", keyOrPrefix);
  }
  const { data, error } = await query.select("*");
  if (error) throw error;
  return (data ?? []).map((row) => asAlert(row as Record<string, unknown>));
}

export async function openAlerts(kind: string): Promise<AlertRow[]> {
  const db = requireDb();
  const { data, error } = await db
    .from("alerts")
    .select("*")
    .eq("kind", kind)
    .is("resolved_at", null)
    .order("last_sent_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((row) => asAlert(row as Record<string, unknown>));
}

export async function pruneOld(now: Date = new Date()): Promise<number> {
  const db = requireDb();
  const cutoff = new Date(
    now.getTime() - ALERT_PRUNE_AFTER_DAYS * 24 * 60 * 60 * 1000
  ).toISOString();
  const { data, error } = await db
    .from("alerts")
    .delete()
    .lt("created_at", cutoff)
    .select("id");
  if (error) throw error;
  return (data ?? []).length;
}
