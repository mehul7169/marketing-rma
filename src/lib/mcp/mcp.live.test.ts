import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import { listLeadActivities } from "@/lib/db/lead_activities";
import { insertLead } from "@/lib/db/leads";
import { supabaseAdmin } from "@/lib/db/supabaseAdmin";
import { runWithMcpAuth, type McpAuthContext } from "@/lib/mcp/context";
import { createApiToken, revokeApiToken } from "@/lib/mcp/tokens";
import { mcpDealWrite, mcpLifecycleWrite, mcpRecordingWrite } from "@/lib/mcp/writes";
import { handleMcpRequest } from "@/lib/mcp/server";
import { findOrgIdBySlug } from "@/lib/orgs/getOrgIdBySlug";

const hasDb =
  process.env.LIVE_DB === "1" &&
  Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

async function rmaOrgId(): Promise<string> {
  return (
    (await findOrgIdBySlug("rma")) ??
    (await findOrgIdBySlug("rma-marketing")) ??
    ""
  );
}

async function deleteLead(leadId: string, orgId: string) {
  await supabaseAdmin!.from("lead_activities").delete().eq("lead_id", leadId).eq("org_id", orgId);
  await supabaseAdmin!.from("leads").delete().eq("id", leadId).eq("org_id", orgId);
}

describe.skipIf(!hasDb)("MCP live (fake RMA lead)", () => {
  let leadId: string | null = null;
  let orgId = "";
  let tokenId: string | null = null;
  let plain: string | null = null;
  let auth: McpAuthContext | null = null;

  afterAll(async () => {
    if (leadId && orgId) await deleteLead(leadId, orgId);
    if (tokenId) await revokeApiToken(tokenId, auth?.userId ?? "");
  });

  it(
    "search → log_call_attempt(qualified) → mark_showed → recording → follow-up → won, source=mcp",
    async () => {
    orgId = await rmaOrgId();
    expect(orgId).toBeTruthy();
    const { data: profile, error } = await supabaseAdmin!
      .from("profiles")
      .select("id, email")
      .eq("email", process.env.TEST_ADMIN_EMAIL ?? "test-admin@runmoreads.in")
      .single();
    if (error) throw error;
    const created = await createApiToken({
      userId: profile!.id as string,
      name: "mcp-live-test",
      scopes: ["read", "write"]
    });
    tokenId = created.token.id;
    plain = created.plain;
    auth = {
      tokenId: created.token.id,
      tokenPrefix: created.token.token_prefix,
      userId: profile!.id as string,
      email: profile!.email as string,
      scopes: ["read", "write"],
      isPlatformAdmin: false,
      source: "mcp"
    };

    const stamp = Date.now();
    const email = `mcp-live-${stamp}@manual.invalid`;
    const lead = await insertLead({
      org_id: orgId,
      email,
      name: "MCP live test",
      phone: "9990000111",
      form_qualified: true
    });
    leadId = lead.id;

    const unauth = await handleMcpRequest(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
      })
    );
    expect(unauth.status).toBe(401);
    expect(plain).toMatch(/^rma_/);

    const scheduled = new Date(Date.now() + 86400000).toISOString();
    await runWithMcpAuth(auth, async () => {
      const logged = await mcpLifecycleWrite(
        "log_call_attempt",
        lead.id,
        "log_call_attempt",
        { outcome: "qualified", scheduledFor: scheduled }
      );
      expect(logged.lead.qualified).toBe(true);
      expect(logged.lead.call_booked_at).toBeTruthy();

      const showed = await mcpLifecycleWrite("mark_showed", lead.id, "mark_showed", {});
      expect(showed.lead.call_showed).toBe(true);
      expect(showed.lead.owner_id).toBe(auth!.userId);

      const rec = await mcpRecordingWrite(
        "attach_call_recording",
        lead.id,
        {
          fathomUrl: "https://fathom.video/share/abcdefghij",
          callType: "discovery",
          summary: "intro"
        }
      );
      expect(rec.lead.recording_url).toBe("https://fathom.video/share/abcdefghij");

      await mcpDealWrite(
        "log_deal_follow_up",
        lead.id,
        "log_follow_up",
        {
          outcome: "spoke",
          next_step: "Send proposal",
          next_action_at: new Date(Date.now() + 2 * 86400000).toISOString(),
          confirmPast: true
        }
      );
      const won = await mcpDealWrite("mark_deal_won", lead.id, "mark_won", { value: 10000 });
      expect(won.lead.deal_closed).toBe(true);
      expect(won.lead.deal_value).toBe(10000);
    });

    const activities = await listLeadActivities(lead.id, orgId);
    expect(activities.length).toBeGreaterThan(0);
    expect(activities.every((a) => a.source === "mcp" || a.type === "lead_created")).toBe(true);
    expect(activities.filter((a) => a.source === "mcp").every((a) => a.created_by === auth!.userId)).toBe(
      true
    );
    expect(activities.some((a) => a.type === "call_recording")).toBe(true);
    },
    30_000
  );
});
