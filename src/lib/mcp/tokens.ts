import { createHash, randomBytes } from "node:crypto";
import { supabaseAdmin } from "@/lib/db/supabaseAdmin";
import { isPlatformAdminForUserId } from "@/lib/auth/isPlatformAdmin";
import type { McpTokenScope } from "@/lib/mcp/context";

export type ApiTokenRow = {
  id: string;
  user_id: string;
  name: string;
  token_hash: string;
  token_prefix: string;
  scopes: McpTokenScope[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
};

export type ApiTokenListItem = Omit<ApiTokenRow, "token_hash"> & {
  email?: string | null;
};

const LAST_USED_THROTTLE_MS = 60_000;

function requireDb() {
  if (!supabaseAdmin) throw new Error("Supabase is not configured.");
  return supabaseAdmin;
}

export function hashApiToken(plain: string): string {
  return createHash("sha256").update(plain, "utf8").digest("hex");
}

export function isTokenUsable(
  row: Pick<ApiTokenRow, "revoked_at" | "expires_at">,
  now = Date.now()
): boolean {
  if (row.revoked_at) return false;
  if (row.expires_at && Date.parse(row.expires_at) <= now) return false;
  return true;
}

export function generateApiToken(): { plain: string; hash: string; prefix: string } {
  const plain = `rma_${randomBytes(24).toString("base64url")}`;
  return { plain, hash: hashApiToken(plain), prefix: plain.slice(0, 12) };
}

function asScopes(raw: unknown): McpTokenScope[] {
  if (!Array.isArray(raw)) return ["read"];
  const out: McpTokenScope[] = [];
  for (const v of raw) {
    if (v === "read" || v === "write") out.push(v);
  }
  return out.includes("read") ? out : ["read", ...out];
}

function asToken(row: Record<string, unknown>): ApiTokenRow {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    name: String(row.name ?? ""),
    token_hash: String(row.token_hash ?? ""),
    token_prefix: String(row.token_prefix ?? ""),
    scopes: asScopes(row.scopes),
    created_at: String(row.created_at ?? ""),
    last_used_at: (row.last_used_at as string | null) ?? null,
    expires_at: (row.expires_at as string | null) ?? null,
    revoked_at: (row.revoked_at as string | null) ?? null
  };
}

const TOKEN_SELECT =
  "id,user_id,name,token_hash,token_prefix,scopes,created_at,last_used_at,expires_at,revoked_at";

export async function createApiToken(input: {
  userId: string;
  name: string;
  scopes: McpTokenScope[];
  expiresAt?: string | null;
}): Promise<{ token: ApiTokenListItem; plain: string }> {
  const db = requireDb();
  const name = input.name.trim();
  if (!name) throw new Error("Name is required");
  const generated = generateApiToken();
  const scopes: McpTokenScope[] = input.scopes.includes("write")
    ? ["read", "write"]
    : ["read"];
  const { data, error } = await db
    .from("api_tokens")
    .insert({
      user_id: input.userId,
      name,
      token_hash: generated.hash,
      token_prefix: generated.prefix,
      scopes,
      expires_at: input.expiresAt ?? null
    })
    .select(TOKEN_SELECT)
    .single();
  if (error) throw error;
  const row = asToken(data as Record<string, unknown>);
  const { token_hash: _, ...safe } = row;
  return { token: safe, plain: generated.plain };
}

export async function listApiTokensForUser(userId: string): Promise<ApiTokenListItem[]> {
  const db = requireDb();
  const { data, error } = await db
    .from("api_tokens")
    .select(TOKEN_SELECT)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []).map((r) => {
    const row = asToken(r as Record<string, unknown>);
    const { token_hash: _, ...safe } = row;
    return safe;
  });
}

export async function listAllApiTokens(): Promise<ApiTokenListItem[]> {
  const db = requireDb();
  const { data, error } = await db
    .from("api_tokens")
    .select(TOKEN_SELECT)
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (error) throw error;
  const rows = (data ?? []).map((r) => asToken(r as Record<string, unknown>));
  const userIds = Array.from(new Set(rows.map((r) => r.user_id)));
  const emails = new Map<string, string>();
  if (userIds.length > 0) {
    const { data: profiles, error: pErr } = await db
      .from("profiles")
      .select("id,email")
      .in("id", userIds);
    if (pErr) throw pErr;
    for (const p of profiles ?? []) {
      const row = p as { id: string; email: string | null };
      if (row.email) emails.set(row.id, row.email);
    }
  }
  return rows.map(({ token_hash: _, ...safe }) => ({
    ...safe,
    email: emails.get(safe.user_id) ?? null
  }));
}

export async function revokeApiToken(
  tokenId: string,
  actorUserId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const db = requireDb();
  const { data, error } = await db
    .from("api_tokens")
    .select("id,user_id,revoked_at")
    .eq("id", tokenId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return { ok: false, error: "Token not found" };
  const row = data as { id: string; user_id: string; revoked_at: string | null };
  if (row.revoked_at) return { ok: true };
  if (row.user_id !== actorUserId) {
    const admin = await isPlatformAdminForUserId(actorUserId);
    if (!admin) return { ok: false, error: "Token not found" };
  }
  const { error: upErr } = await db
    .from("api_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", tokenId);
  if (upErr) throw upErr;
  return { ok: true };
}

export type VerifiedApiToken = {
  row: ApiTokenRow;
  email: string | null;
  isPlatformAdmin: boolean;
};

export async function verifyApiToken(plain: string): Promise<VerifiedApiToken | null> {
  if (!plain.startsWith("rma_")) return null;
  const db = requireDb();
  const hash = hashApiToken(plain);
  const { data, error } = await db
    .from("api_tokens")
    .select(TOKEN_SELECT)
    .eq("token_hash", hash)
    .maybeSingle();
  if (error || !data) return null;
  const row = asToken(data as Record<string, unknown>);
  if (!isTokenUsable(row)) return null;

  const { data: profile, error: pErr } = await db
    .from("profiles")
    .select("id,email,is_platform_admin")
    .eq("id", row.user_id)
    .maybeSingle();
  if (pErr || !profile) return null;
  const p = profile as { email: string | null; is_platform_admin: boolean | null };

  const last = row.last_used_at ? Date.parse(row.last_used_at) : 0;
  if (!row.last_used_at || Date.now() - last >= LAST_USED_THROTTLE_MS) {
    const { error: touchErr } = await db
      .from("api_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", row.id);
    if (touchErr) {
      console.error("[mcp] last_used_at update failed", row.id, touchErr);
    }
  }

  return {
    row,
    email: p.email ?? null,
    isPlatformAdmin: p.is_platform_admin === true
  };
}
