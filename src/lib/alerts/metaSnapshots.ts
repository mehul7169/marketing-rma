import {
  GRAPH_BASE,
  RATE_LIMIT_CODES,
  SKIP_NO_ZERO_CODES,
  formatGraphError,
  mapPool,
  parseSpend,
  type DaySpend,
  type GraphError
} from "@/lib/adspend/metaGraph";
import { getMetaAccessTokenFromEnv } from "@/lib/ingest/meta";
import type { AccountStatusSnapshot } from "@/lib/alerts/adSpend";

const ACCOUNT_FIELDS =
  "name,account_status,disable_reason,currency,balance,amount_spent,spend_cap,is_prepay_account";
const BATCH_SIZE = 50;
const META_POOL = 5;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asBool(v: unknown): boolean | null {
  if (typeof v === "boolean") return v;
  if (v === 1 || v === "1" || v === "true") return true;
  if (v === 0 || v === "0" || v === "false") return false;
  return null;
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseAccountBody(actId: string, json: Record<string, unknown>): AccountStatusSnapshot {
  const err = json.error as GraphError | undefined;
  if (err) {
    const code = err.code ?? null;
    return emptySnap(actId, {
      error: formatGraphError(err, `Meta failed for ${actId}`),
      code,
      isPermission: code != null && SKIP_NO_ZERO_CODES.has(code)
    });
  }
  return {
    actId,
    name: json.name ? String(json.name) : null,
    account_status: asNumber(json.account_status),
    disable_reason: asNumber(json.disable_reason),
    currency: json.currency ? String(json.currency) : null,
    balance: asNumber(json.balance),
    amount_spent: asNumber(json.amount_spent),
    spend_cap: asNumber(json.spend_cap),
    is_prepay_account: asBool(json.is_prepay_account),
    days: [],
    error: null,
    code: null,
    isPermission: false
  };
}

function emptySnap(
  actId: string,
  extra: Partial<AccountStatusSnapshot>
): AccountStatusSnapshot {
  return {
    actId,
    name: null,
    account_status: null,
    disable_reason: null,
    currency: null,
    balance: null,
    amount_spent: null,
    spend_cap: null,
    is_prepay_account: null,
    days: [],
    error: null,
    code: null,
    isPermission: false,
    ...extra
  };
}

function parseInsightsBody(json: Record<string, unknown>): {
  days: DaySpend[];
  error: string | null;
  code: number | null;
  isPermission: boolean;
} {
  const err = json.error as GraphError | undefined;
  if (err) {
    const code = err.code ?? null;
    return {
      days: [],
      error: formatGraphError(err, "insights failed"),
      code,
      isPermission: code != null && SKIP_NO_ZERO_CODES.has(code)
    };
  }
  const rows = (json.data as Array<{ spend?: string; date_start?: string; account_currency?: string }> | undefined) ?? [];
  const days: DaySpend[] = [];
  for (const row of rows) {
    if (!row.date_start) continue;
    days.push({
      dateISO: row.date_start,
      spend: parseSpend(row.spend),
      currency: row.account_currency ?? null
    });
  }
  return { days, error: null, code: null, isPermission: false };
}

type BatchRequest = { method: "GET"; relative_url: string; name: string };

async function postBatch(
  requests: BatchRequest[],
  accessToken: string,
  fetchImpl: typeof fetch
): Promise<Array<{ name: string; json: Record<string, unknown>; code: number }>> {
  const out: Array<{ name: string; json: Record<string, unknown>; code: number }> = [];
  for (let i = 0; i < requests.length; i += BATCH_SIZE) {
    const chunk = requests.slice(i, i + BATCH_SIZE);
    let lastErr: GraphError | null = null;
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await fetchImpl(GRAPH_BASE, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          access_token: accessToken,
          batch: chunk.map(({ method, relative_url }) => ({ method, relative_url }))
        })
      });
      const json = (await res.json()) as unknown;
      if (!Array.isArray(json)) {
        const err = (json as { error?: GraphError }).error ?? null;
        lastErr = err;
        if (err && RATE_LIMIT_CODES.has(err.code ?? -1) && attempt < 4) {
          await sleep(500 * 2 ** (attempt - 1));
          continue;
        }
        throw new Error(formatGraphError(err ?? undefined, "Meta batch failed"));
      }
      for (let j = 0; j < chunk.length; j += 1) {
        const item = json[j] as { code?: number; body?: string };
        let body: Record<string, unknown> = {};
        try {
          body = item.body ? (JSON.parse(item.body) as Record<string, unknown>) : {};
        } catch {
          body = { error: { message: item.body ?? "invalid batch body" } };
        }
        out.push({ name: chunk[j]!.name, json: body, code: item.code ?? 0 });
      }
      lastErr = null;
      break;
    }
    if (lastErr) throw new Error(formatGraphError(lastErr, "Meta batch failed"));
  }
  return out;
}

export async function fetchAccountSnapshots(
  actIds: string[],
  sinceISO: string,
  untilISO: string,
  overrides?: { accessToken?: string; fetchImpl?: typeof fetch }
): Promise<AccountStatusSnapshot[]> {
  if (actIds.length === 0) return [];
  const accessToken = overrides?.accessToken ?? getMetaAccessTokenFromEnv();
  const fetchImpl = overrides?.fetchImpl ?? fetch;
  const timeRange = encodeURIComponent(JSON.stringify({ since: sinceISO, until: untilISO }));

  const requests: BatchRequest[] = [];
  for (const id of actIds) {
    requests.push({
      method: "GET",
      relative_url: `${id}?fields=${ACCOUNT_FIELDS}`,
      name: `acct:${id}`
    });
    requests.push({
      method: "GET",
      relative_url: `${id}/insights?level=account&fields=spend,account_currency&time_increment=1&time_range=${timeRange}`,
      name: `ins:${id}`
    });
  }

  try {
    const items = await postBatch(requests, accessToken, fetchImpl);
    const byAct = new Map<string, AccountStatusSnapshot>();
    for (const id of actIds) byAct.set(id, emptySnap(id, {}));
    for (const item of items) {
      const [kind, id] = item.name.split(":");
      if (!id) continue;
      if (kind === "acct") {
        byAct.set(id, parseAccountBody(id, item.json));
      } else if (kind === "ins") {
        const ins = parseInsightsBody(item.json);
        const prev = byAct.get(id) ?? emptySnap(id, {});
        if (ins.isPermission || ins.error) {
          byAct.set(id, {
            ...prev,
            days: [],
            error: prev.error ?? ins.error,
            code: prev.code ?? ins.code,
            isPermission: prev.isPermission || ins.isPermission
          });
        } else {
          byAct.set(id, { ...prev, days: ins.days });
        }
      }
    }
    return actIds.map((id) => byAct.get(id) ?? emptySnap(id, {}));
  } catch (e) {
    console.warn("Meta batch failed, falling back to pooled GETs", e);
    return mapPool(actIds, META_POOL, async (id) => {
      const acctUrl = new URL(`${GRAPH_BASE}/${id}`);
      acctUrl.searchParams.set("fields", ACCOUNT_FIELDS);
      acctUrl.searchParams.set("access_token", accessToken);
      const insUrl = new URL(`${GRAPH_BASE}/${id}/insights`);
      insUrl.searchParams.set("level", "account");
      insUrl.searchParams.set("fields", "spend,account_currency");
      insUrl.searchParams.set("time_increment", "1");
      insUrl.searchParams.set(
        "time_range",
        JSON.stringify({ since: sinceISO, until: untilISO })
      );
      insUrl.searchParams.set("access_token", accessToken);
      const [acctRes, insRes] = await Promise.all([
        fetchImpl(acctUrl.toString()),
        fetchImpl(insUrl.toString())
      ]);
      const acctJson = (await acctRes.json()) as Record<string, unknown>;
      const insJson = (await insRes.json()) as Record<string, unknown>;
      const snap = parseAccountBody(id, acctJson);
      if (snap.isPermission || snap.error) return snap;
      const ins = parseInsightsBody(insJson);
      if (ins.isPermission || ins.error) {
        return {
          ...snap,
          error: ins.error,
          code: ins.code,
          isPermission: ins.isPermission
        };
      }
      return { ...snap, days: ins.days };
    });
  }
}
