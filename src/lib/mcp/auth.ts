import type { AuthInfo } from "@modelcontextprotocol/server";
import { mcpHasWriteScope, type McpAuthContext } from "@/lib/mcp/context";
import {
  MCP_RATE_LIMIT_MESSAGE,
  consumeRateLimit
} from "@/lib/mcp/rateLimit";
import { verifyApiToken } from "@/lib/mcp/tokens";

export function extractBearer(req: Request): string | null {
  const header = req.headers.get("authorization") ?? req.headers.get("Authorization");
  if (!header) return null;
  const match = /^Bearer\s+(\S+)/i.exec(header.trim());
  return match?.[1] ?? null;
}

export async function contextFromBearer(plain: string | null): Promise<McpAuthContext | null> {
  if (!plain) return null;
  const verified = await verifyApiToken(plain);
  if (!verified) return null;
  return {
    tokenId: verified.row.id,
    tokenPrefix: verified.row.token_prefix,
    userId: verified.row.user_id,
    email: verified.email,
    scopes: verified.row.scopes,
    isPlatformAdmin: verified.isPlatformAdmin,
    source: "mcp"
  };
}

/**
 * Static Bearer for Claude custom connectors. Swap this for OAuth later
 * (mcp-handler `withMcpAuth` + protected resource metadata).
 */
export async function verifyMcpBearer(
  _req: Request,
  bearerToken?: string
): Promise<AuthInfo | undefined> {
  const ctx = await contextFromBearer(bearerToken ?? null);
  if (!ctx) return undefined;
  const rate = consumeRateLimit(ctx.tokenId);
  if (!rate.ok) {
    const err = new Error(MCP_RATE_LIMIT_MESSAGE) as Error & { status: number };
    err.status = 429;
    throw err;
  }
  return {
    token: bearerToken ?? "",
    clientId: ctx.tokenId,
    scopes: ctx.scopes,
    extra: ctx,
    expiresAt: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 365
  };
}

export function authContextFromInfo(info: AuthInfo | undefined): McpAuthContext | null {
  const extra = info?.extra;
  if (!extra || typeof extra !== "object") return null;
  const e = extra as Partial<McpAuthContext>;
  if (!e.tokenId || !e.userId || !Array.isArray(e.scopes)) return null;
  return {
    tokenId: e.tokenId,
    tokenPrefix: e.tokenPrefix ?? "",
    userId: e.userId,
    email: e.email ?? null,
    scopes: e.scopes,
    isPlatformAdmin: e.isPlatformAdmin === true,
    source: "mcp"
  };
}

export function assertWriteScope(ctx: McpAuthContext): void {
  if (!mcpHasWriteScope(ctx)) {
    throw new Error("This token is read-only. Create a read+write token to make changes.");
  }
}
