import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { getLeadById } from "@/lib/db/leads";
import { supabaseAdmin } from "@/lib/db/supabaseAdmin";
import { findOrgIdBySlug } from "@/lib/orgs/getOrgIdBySlug";
import { buildSlackNewLeadMessage } from "@/lib/slack/messages";
import { POST } from "@/app/api/ingest/quickform-lead/route";

const hasLive =
  process.env.LIVE_DB === "1" &&
  Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY &&
      process.env.QUICKFORM_INGEST_SECRET &&
      process.env.SLACK_WEBHOOK_URL
  );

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

describe.skipIf(!hasLive)("POST /api/ingest/quickform-lead live Slack", () => {
  let createdId: string | null = null;
  let orgId = "";

  afterAll(async () => {
    if (createdId && orgId) await deleteLead(createdId, orgId);
  });

  it(
    "posts one new-lead Slack message for a fabricated RMA Quickform lead, then deletes it",
    async () => {
      orgId = await rmaOrgId();
      expect(orgId).toBeTruthy();

      const stamp = Date.now();
      const email = `qf-slack-alert-${stamp}@quickform.invalid`;
      const phone = `+9199${String(stamp).slice(-8)}`;
      const createdTime = new Date().toISOString();

      const res = await POST(
        new NextRequest("http://localhost/api/ingest/quickform-lead", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-ingest-secret": process.env.QUICKFORM_INGEST_SECRET ?? ""
          },
          body: JSON.stringify({
            org_slug: "rma",
            fields: {
              email,
              full_name: "QF Slack Test",
              phone_number: phone,
              platform: "ig",
              created_time: createdTime,
              campaign_name: "Slack alert test",
              ad_name: "Fabricated ad",
              "what_describes_you_best?": "Founder",
              "what_is_your_current_monthly_revenue?": "5–10L",
              "what_is_your_investment_capacity?": "2L+"
            }
          })
        })
      );

      expect(res.status).toBe(200);
      const json = (await res.json()) as { ok?: boolean; action?: string; id?: string };
      expect(json.ok).toBe(true);
      expect(json.action).toBe("created");
      expect(json.id).toBeTruthy();
      createdId = json.id ?? null;

      const lead = await getLeadById(createdId!, orgId);
      expect(lead).toBeTruthy();
      const msg = buildSlackNewLeadMessage(lead!);
      console.log("QUICKFORM_SLACK_TEST_MESSAGE\n" + JSON.stringify(msg, null, 2));

      expect(msg.text).toContain("New Lead");
      const payload = JSON.stringify(msg.blocks);
      expect(payload).toContain("Quickform — Instagram");
      expect(payload).toContain("QF Slack Test");
      expect(payload).toContain("Slack alert test");
      expect(payload).toContain(`https://tracking.runmoreads.in/leads?lead=${createdId}`);

      // Fire-and-forget Slack (3s timeout). Let the webhook complete before we delete.
      await new Promise((r) => setTimeout(r, 2500));

      await deleteLead(createdId!, orgId);
      createdId = null;
      expect(await getLeadById(json.id!, orgId)).toBeNull();
    },
    15_000
  );
});
