import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import { listLeadActivities } from "@/lib/db/lead_activities";
import { countLeads, getLeadById, insertLead } from "@/lib/db/leads";
import { listHomeLeads } from "@/lib/db/homeDashboard";
import { supabaseAdmin } from "@/lib/db/supabaseAdmin";
import { listFiltersForDeals, parseDealSearchParams } from "@/lib/deals/dealListParams";
import { countKpis } from "@/lib/home/metrics";
import { rangeToFromTo } from "@/lib/home/range";
import { futureCallTooSoonError } from "@/lib/leads/lifecycle";
import { showRateForScheduledCalls } from "@/lib/leads/lifecycleDefinitions";
import { runWithMcpAuth, type McpAuthContext } from "@/lib/mcp/context";
import { toIstIso } from "@/lib/mcp/iso";
import { runPostCallUpdate } from "@/lib/mcp/postCallUpdate";
import { compactLead, serializeBookingHistory } from "@/lib/mcp/response";
import { createApiToken, revokeApiToken } from "@/lib/mcp/tokens";
import { mcpLifecycleWrite } from "@/lib/mcp/writes";
import { handleMcpRequest } from "@/lib/mcp/server";
import { findOrgIdBySlug } from "@/lib/orgs/getOrgIdBySlug";
import { todayISTDateString } from "@/lib/timezone";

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

function everyIsoIsIst(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === "string") {
    if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return true;
    return value.endsWith("+05:30");
  }
  if (Array.isArray(value)) return value.every(everyIsoIsIst);
  if (typeof value === "object") return Object.values(value as Record<string, unknown>).every(everyIsoIsIst);
  return true;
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

  it("reports old vs new show rate and open-deal counts", async () => {
    orgId = await rmaOrgId();
    expect(orgId).toBeTruthy();
    const today = todayISTDateString();
    const seven = rangeToFromTo("7d", today);
    const thirty = rangeToFromTo("30d", today);
    const homeLeads = await listHomeLeads(orgId);
    const old7 = countKpis(homeLeads, seven.fromISO, seven.toISO);
    const old30 = countKpis(homeLeads, thirty.fromISO, thirty.toISO);
    const new7 = showRateForScheduledCalls(homeLeads, seven.fromISO, seven.toISO);
    const new30 = showRateForScheduledCalls(homeLeads, thirty.fromISO, thirty.toISO);
    const openIncludingDead = await countLeads({
      orgId,
      showedOnly: true,
      dealStatus: "open"
    });
    const openHideDead = await countLeads({
      orgId,
      showedOnly: true,
      dealStatus: "open",
      dead: "hide"
    });
    const needsOld = await countLeads({
      orgId,
      showedOnly: true,
      dealStatus: "open",
      dealMetric: "needs_next_step"
    });
    const needsNew = await countLeads({
      orgId,
      showedOnly: true,
      dealStatus: "open",
      dead: "hide",
      dealMetric: "needs_next_step"
    });
    const openFilters = listFiltersForDeals({
      orgId,
      actorUserId: null,
      view: parseDealSearchParams({})
    });
    expect(openFilters.dead).toBe("hide");
    const pct = (n: number, d: number) => (d <= 0 ? null : Math.round((n / d) * 1000) / 10);
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify(
        {
          show_rate: {
            "7d": {
              old: { showed: old7.showups, booked: old7.calls_booked, rate: pct(old7.showups, old7.calls_booked) },
              new: {
                showed: new7.showed,
                no_show: new7.noShow,
                unmarked_past: new7.unmarkedPast,
                rate: pct(new7.showed, new7.marked)
              }
            },
            "30d": {
              old: { showed: old30.showups, booked: old30.calls_booked, rate: pct(old30.showups, old30.calls_booked) },
              new: {
                showed: new30.showed,
                no_show: new30.noShow,
                unmarked_past: new30.unmarkedPast,
                rate: pct(new30.showed, new30.marked)
              }
            }
          },
          open_deals: { including_dead: openIncludingDead, excluding_dead: openHideDead },
          needs_next_step: { including_dead: needsOld, excluding_dead: needsNew }
        },
        null,
        2
      )
    );
    expect(openHideDead).toBeLessThanOrEqual(openIncludingDead);
    expect(needsNew).toBeLessThanOrEqual(needsOld);
  });

  it(
    "book 3d out → mark_showed blocked → reschedule 1h ago → post_call_update won with /calls/ URL",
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

      const inThreeDays = new Date(Date.now() + 3 * 86400000).toISOString();
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const fathomCalls = "https://fathom.video/calls/987654321";

      await runWithMcpAuth(auth, async () => {
        const logged = await mcpLifecycleWrite(
          "log_call_attempt",
          lead.id,
          "log_call_attempt",
          { outcome: "qualified", scheduledFor: inThreeDays }
        );
        expect(logged.lead.qualified).toBe(true);
        expect(logged.lead.call_booked_at).toBeTruthy();
        expect(logged.lead.booking_history.at(-1)?.source).toBe("mcp");

        await expect(
          mcpLifecycleWrite("mark_showed", lead.id, "mark_showed", {})
        ).rejects.toThrow(futureCallTooSoonError(inThreeDays));

        await mcpLifecycleWrite(
          "reschedule_call",
          lead.id,
          "reschedule_call",
          { scheduledFor: oneHourAgo }
        );

        const post = await runPostCallUpdate({
          lead_id: lead.id,
          showed: true,
          fathom_url: fathomCalls,
          outcome: "won",
          deal_value: 10000
        });
        expect(post.showed).toBe("marked");
        expect(post.state.recording_link_type).toBe("team");
        expect(post.state.deal.status).toBe("won");
      });

      const fresh = await getLeadById(lead.id, orgId);
      expect(fresh).toBeTruthy();
      expect(fresh!.recording_url).toBe(fathomCalls);
      expect(fresh!.booking_history.every((e) => e.source === "mcp")).toBe(true);
      const compact = compactLead(fresh!);
      expect(compact.booking.scheduled_for?.endsWith("+05:30")).toBe(true);
      expect(everyIsoIsIst(compact)).toBe(true);
      expect(everyIsoIsIst(serializeBookingHistory(fresh!.booking_history))).toBe(true);

      const activities = await listLeadActivities(lead.id, orgId);
      const showedActs = activities.filter((a) => a.type === "show_outcome" && a.outcome === "showed");
      expect(showedActs).toHaveLength(1);
      expect(activities.filter((a) => a.source === "mcp").every((a) => a.created_by === auth!.userId)).toBe(
        true
      );
      expect(activities.some((a) => a.type === "call_recording")).toBe(true);
      expect(toIstIso(fresh!.call_scheduled_for)).toMatch(/\+05:30$/);
    },
    30_000
  );
});
