"use server";

import { isPlatformAdmin } from "@/lib/auth/isPlatformAdmin";
import { getCurrentSession } from "@/lib/auth/session";
import {
  createApiToken,
  listAllApiTokens,
  listApiTokensForUser,
  revokeApiToken,
  type ApiTokenListItem
} from "@/lib/mcp/tokens";
import { fromZonedTime } from "date-fns-tz/fromZonedTime";
import { IST_TIMEZONE } from "@/lib/timezone";

export type TokenListPayload = {
  mine: ApiTokenListItem[];
  all: ApiTokenListItem[] | null;
};

async function requireUser() {
  const session = await getCurrentSession();
  if (!session) throw new Error("Unauthorized");
  return session;
}

export async function loadApiTokens(): Promise<TokenListPayload> {
  const session = await requireUser();
  const admin = await isPlatformAdmin();
  const [mine, all] = await Promise.all([
    listApiTokensForUser(session.userId),
    admin ? listAllApiTokens() : Promise.resolve(null)
  ]);
  return { mine, all };
}

export async function createApiTokenAction(input: {
  name: string;
  write: boolean;
  expiresOn?: string | null;
}): Promise<
  { ok: true; plain: string; token: ApiTokenListItem } | { ok: false; error: string }
> {
  try {
    const session = await requireUser();
    const expiresAt = input.expiresOn?.trim()
      ? fromZonedTime(`${input.expiresOn.trim()}T23:59:59.999`, IST_TIMEZONE).toISOString()
      : null;
    const { plain, token } = await createApiToken({
      userId: session.userId,
      name: input.name,
      scopes: input.write ? ["read", "write"] : ["read"],
      expiresAt
    });
    return { ok: true, plain, token };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not create token" };
  }
}

export async function revokeApiTokenAction(
  tokenId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const session = await requireUser();
    return await revokeApiToken(tokenId, session.userId);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not revoke token" };
  }
}
