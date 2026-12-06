import { getCurrentSession } from "@/lib/auth/session";
import { isPlatformAdmin } from "@/lib/auth/isPlatformAdmin";
import { supabaseAdmin } from "@/lib/db/supabaseAdmin";
import { getMembershipRole } from "@/lib/db/memberships";
import { getOrgMetaAdAccountIds } from "@/lib/ad-accounts/getRmaAccountId";
import { openAlerts } from "@/lib/alerts/store";
import { cronFailKey } from "@/lib/alerts/types";
import { clipError, isMetaTokenExpiry } from "@/lib/cron/reportCronResult";
import { addIstCalendarDays, formatIST, todayISTDateString } from "@/lib/timezone";

export type MetaAdsHealth = {
  failing: boolean;
  failingSince: string | null;
  lastError: string | null;
  stale: boolean;
  lastDataDate: string | null;
};

const STALE_AFTER_DAYS = 2;

export function isMetaAdsDataStale(
  lastDataDate: string | null,
  todayISO: string = todayISTDateString()
): boolean {
  if (!lastDataDate) return true;
  return lastDataDate < addIstCalendarDays(todayISO, -STALE_AFTER_DAYS);
}

export async function latestMetaAdsDate(accountIds: string[]): Promise<string | null> {
  if (!supabaseAdmin || accountIds.length === 0) return null;
  const { data, error } = await supabaseAdmin
    .from("meta_ads_daily")
    .select("date")
    .in("ad_account_id", accountIds)
    .order("date", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data?.date ? String(data.date) : null;
}

export async function getMetaAdsHealth(orgId: string): Promise<MetaAdsHealth> {
  const [open, accountIds] = await Promise.all([
    openAlerts("cron_fail"),
    getOrgMetaAdAccountIds(orgId)
  ]);
  const meta =
    open.find((row) => row.key === cronFailKey("meta-ads") || row.entity === "meta-ads") ??
    null;
  const failing = Boolean(meta);
  const failingSince = failing
    ? typeof meta?.payload.failingSince === "string"
      ? meta.payload.failingSince
      : meta?.first_sent_at ?? null
    : null;
  const lastError =
    failing && typeof meta?.payload.lastError === "string" ? meta.payload.lastError : null;
  const lastDataDate = await latestMetaAdsDate(accountIds);
  return {
    failing,
    failingSince,
    lastError,
    stale: isMetaAdsDataStale(lastDataDate),
    lastDataDate
  };
}

export async function currentUserCanSeeOpsBanners(orgId: string): Promise<boolean> {
  const session = await getCurrentSession();
  if (!session) return false;
  const [role, platform] = await Promise.all([
    getMembershipRole(session.userId, orgId),
    isPlatformAdmin()
  ]);
  return role === "admin" || platform;
}

export function metaAdsHealthBannerText(h: MetaAdsHealth): string | null {
  if (!h.failing && !h.stale) return null;
  const since = h.failingSince ? formatIST(h.failingSince, "d MMM") : null;
  if (h.failing) {
    const start = since
      ? `Meta Ads sync has been failing since ${since}.`
      : "Meta Ads sync is failing.";
    if (isMetaTokenExpiry(h.lastError)) {
      return `${start} Meta access token expired / missing permission — reconnect`;
    }
    const err = clipError(h.lastError, 180);
    return err ? `${start} Last error: ${err}` : start;
  }
  const last = h.lastDataDate ?? "unknown";
  return `Meta Ads data is more than 2 days old (last day ${last}). Spend and CPL may be frozen.`;
}
