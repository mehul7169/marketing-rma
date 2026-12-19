import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { runWithMcpAuth } from "@/lib/mcp/context";
import {
  authContextFromInfo,
  contextFromBearer,
  extractBearer,
  verifyMcpBearer
} from "@/lib/mcp/auth";
import { MCP_RATE_LIMIT_MESSAGE } from "@/lib/mcp/rateLimit";
import { registerMcpPrompts } from "@/lib/mcp/prompts";
import { registerMcpTools } from "@/lib/mcp/tools";

const mcp = createMcpHandler(
  (server) => {
    registerMcpTools(server);
    registerMcpPrompts(server);
  },
  {
    serverInfo: { name: "rma-tracking", version: "1.0.0" },
    verboseLogs: false
  }
);

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS"
};

function jsonRpcError(status: number, message: string, id: unknown = null): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id }), {
    status,
    headers: { "Content-Type": "application/json", ...CORS }
  });
}

/** Attach ALS so tools can read the token user without touching the service role from the client. */
async function withAls(req: Request): Promise<Response> {
  const ctx =
    authContextFromInfo(req.auth) ?? (await contextFromBearer(extractBearer(req)));
  if (!ctx) return jsonRpcError(401, "Unauthorized: missing or invalid Bearer token.");
  return runWithMcpAuth(ctx, () => mcp(req));
}

/**
 * Streamable HTTP. Auth is a static Bearer today; withMcpAuth is the hook
 * for OAuth later (protected resource metadata + token verifier).
 */
const authed = withMcpAuth(withAls, verifyMcpBearer, { required: true });

export async function handleMcpRequest(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS });
  }
  try {
    return await authed(req);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message === MCP_RATE_LIMIT_MESSAGE) {
      return jsonRpcError(429, MCP_RATE_LIMIT_MESSAGE);
    }
    console.error("[mcp]", e);
    return jsonRpcError(500, message);
  }
}
