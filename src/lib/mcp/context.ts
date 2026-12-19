import { AsyncLocalStorage } from "node:async_hooks";
import type { ActivitySource } from "@/lib/leads/activitySource";

export type McpTokenScope = "read" | "write";

export type McpAuthContext = {
  tokenId: string;
  tokenPrefix: string;
  userId: string;
  email: string | null;
  scopes: McpTokenScope[];
  isPlatformAdmin: boolean;
  source: ActivitySource;
};

const storage = new AsyncLocalStorage<McpAuthContext>();

export function runWithMcpAuth<T>(ctx: McpAuthContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function getMcpAuth(): McpAuthContext | null {
  return storage.getStore() ?? null;
}

export function requireMcpAuth(): McpAuthContext {
  const ctx = getMcpAuth();
  if (!ctx) throw new Error("Unauthorized");
  return ctx;
}

export function mcpHasWriteScope(ctx: McpAuthContext = requireMcpAuth()): boolean {
  return ctx.scopes.includes("write");
}
