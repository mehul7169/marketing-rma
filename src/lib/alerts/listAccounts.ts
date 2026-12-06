import { TRACKER_TAB } from "@/lib/adspend/detectWriteTab";
import { actId, parseTrackerRows } from "@/lib/adspend/parseTracker";
import { readRange } from "@/lib/adspend/sheets";
import { listActiveAdAccounts } from "@/lib/db/ad_accounts";
import type { AlertAccount } from "@/lib/alerts/adSpend";

/**
 * Deduped by act_<id>: Tracker names (B = id, C = short name) then active ad_accounts.
 * Sheet short name wins when both list the same account.
 */
export async function listAlertAccounts(): Promise<AlertAccount[]> {
  const [trackerValues, dbAccounts] = await Promise.all([
    readRange(TRACKER_TAB, "A:C", "FORMATTED_VALUE"),
    listActiveAdAccounts()
  ]);
  const byAct = new Map<string, AlertAccount>();

  for (const row of parseTrackerRows(trackerValues).synced) {
    const id = actId(row.adAccountId);
    byAct.set(id, {
      actId: id,
      numericId: row.adAccountId,
      clientName: row.clientName.trim(),
      orgId: null
    });
  }

  for (const row of dbAccounts) {
    const raw = row.meta_ad_account_id.trim();
    if (!raw) continue;
    const id = actId(raw);
    const numericId = id.replace(/^act_/, "");
    const existing = byAct.get(id);
    if (existing) {
      if (!existing.clientName && row.client_name.trim()) {
        existing.clientName = row.client_name.trim();
      }
      if (!existing.orgId) existing.orgId = row.org_id || null;
      continue;
    }
    byAct.set(id, {
      actId: id,
      numericId,
      clientName: row.client_name.trim(),
      orgId: row.org_id || null
    });
  }

  return [...byAct.values()].sort((a, b) =>
    a.clientName.localeCompare(b.clientName, "en", { sensitivity: "base" })
  );
}
