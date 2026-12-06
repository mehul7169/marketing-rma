import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { makeLead } from "@/test/fixtures";
import type { LeadRow } from "@/lib/leads/types";

const getLeadByPhone = vi.fn();
const upsertLeadByOrgEmail = vi.fn();
const updateLead = vi.fn();
const findOrgIdBySlug = vi.fn();
const sendSlackMessage = vi.fn();
const insertLeadActivity = vi.fn();

vi.mock("@/lib/db/leads", () => ({
  getLeadByPhone: (...a: unknown[]) => getLeadByPhone(...a),
  upsertLeadByOrgEmail: (...a: unknown[]) => upsertLeadByOrgEmail(...a),
  updateLead: (...a: unknown[]) => updateLead(...a),
  sheetFieldsForLeadUpdate: (
    existing: LeadRow,
    sheet: { name?: string | null }
  ) => ({ name: sheet.name ?? existing.name })
}));
vi.mock("@/lib/db/lead_activities", () => ({
  insertLeadActivity: (...a: unknown[]) => insertLeadActivity(...a)
}));
vi.mock("@/lib/orgs/getOrgIdBySlug", () => ({
  findOrgIdBySlug: (...a: unknown[]) => findOrgIdBySlug(...a)
}));
vi.mock("@/lib/utils/ingestAuth", () => ({
  assertQuickformIngestSecret: () => undefined
}));
vi.mock("@/lib/slack/notify", () => ({
  sendSlackMessage: (...a: unknown[]) => sendSlackMessage(...a),
  postSlackWebhook: vi.fn()
}));

import { POST } from "@/app/api/ingest/quickform-lead/route";
import {
  flushNewLeadSlackOverflow,
  resetNewLeadSlackRateLimitForTests
} from "@/lib/slack/newLeadAlert";

function post(body: Record<string, unknown>) {
  return POST(
    new NextRequest("http://localhost/api/ingest/quickform-lead", {
      method: "POST",
      body: JSON.stringify(body)
    })
  );
}

function body(opts?: {
  orgSlug?: string;
  email?: string;
  phone?: string;
  createdTime?: string;
  extraFields?: Record<string, unknown>;
}) {
  const fields: Record<string, unknown> = {
    email: opts?.email ?? "ada@example.com",
    full_name: "Ada Lovelace",
    phone_number: opts?.phone ?? "+919876543210",
    platform: "ig",
    created_time: opts?.createdTime ?? new Date().toISOString(),
    campaign_name: "London 1",
    ad_name: "Lead ad",
    "what_describes_you_best?": "Founder",
    "what_is_your_current_monthly_revenue?": "5–10L",
    "what_is_your_investment_capacity?": "2L+",
    ...(opts?.extraFields ?? {})
  };
  if (opts && "email" in (opts as object) && opts.email === undefined) {
    delete fields.email;
  }
  return {
    org_slug: opts?.orgSlug ?? "rma",
    fields
  };
}

describe("POST /api/ingest/quickform-lead Slack new-lead", () => {
  beforeEach(() => {
    resetNewLeadSlackRateLimitForTests();
    getLeadByPhone.mockReset().mockResolvedValue(null);
    findOrgIdBySlug.mockReset().mockImplementation(async (slug: string) => `org-${slug}`);
    insertLeadActivity.mockReset().mockResolvedValue(undefined);
    sendSlackMessage.mockReset().mockResolvedValue(undefined);
    updateLead
      .mockReset()
      .mockImplementation(async (lead: LeadRow, patch: Partial<LeadRow>) => ({
        ...lead,
        ...patch
      }));
    upsertLeadByOrgEmail.mockReset().mockImplementation(
      async (_orgId: string, email: string, sheet: Record<string, unknown>) => ({
        action: "created" as const,
        lead: makeLead({
          id: `lead-${email}`,
          email,
          name: (sheet.name as string) ?? "Ada Lovelace",
          phone: (sheet.phone as string) ?? "+919876543210",
          lead_source: (sheet.lead_source as string) ?? "quickform_ig",
          utm_campaign: (sheet.utm_campaign as string) ?? null,
          utm_content: (sheet.utm_content as string) ?? null,
          form_filled_at: (sheet.form_filled_at as string) ?? new Date().toISOString(),
          custom_fields: (sheet.custom_fields as Record<string, unknown>) ?? {},
          created_at: new Date().toISOString()
        })
      })
    );
  });

  afterEach(() => {
    resetNewLeadSlackRateLimitForTests();
  });

  it("new RMA quickform lead → one Slack call", async () => {
    const res = await post(body());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, action: "created" });
    await vi.waitFor(() => expect(sendSlackMessage).toHaveBeenCalledTimes(1));
    const [text, blocks] = sendSlackMessage.mock.calls[0]!;
    expect(text).toContain("New Lead");
    const payload = JSON.stringify(blocks);
    expect(payload).toContain("Quickform — Instagram");
    expect(payload).toContain("Ada Lovelace");
    expect(payload).toContain("https://tracking.runmoreads.in/leads?lead=");
  });

  it("duplicate/update → none", async () => {
    upsertLeadByOrgEmail.mockResolvedValue({
      action: "updated",
      lead: makeLead({ id: "existing", email: "ada@example.com" })
    });
    const res = await post(body());
    expect(res.status).toBe(200);
    expect((await res.json()).action).toBe("updated");
    await Promise.resolve();
    expect(sendSlackMessage).not.toHaveBeenCalled();
  });

  it("phone match update → none", async () => {
    getLeadByPhone.mockResolvedValue(makeLead({ id: "by-phone", phone: "+919876543210" }));
    const res = await post(body({ email: undefined }));
    expect(res.status).toBe(200);
    expect((await res.json()).action).toBe("updated");
    await Promise.resolve();
    expect(sendSlackMessage).not.toHaveBeenCalled();
  });

  it("non-RMA org → none", async () => {
    const res = await post(body({ orgSlug: "experto-labs" }));
    expect(res.status).toBe(200);
    expect((await res.json()).action).toBe("created");
    await Promise.resolve();
    expect(sendSlackMessage).not.toHaveBeenCalled();
  });

  it("created_time 3 hours old → none", async () => {
    const stale = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
    const res = await post(body({ createdTime: stale }));
    expect(res.status).toBe(200);
    expect((await res.json()).action).toBe("created");
    await Promise.resolve();
    expect(sendSlackMessage).not.toHaveBeenCalled();
  });

  it("15 leads in a minute → 10 messages + 1 summary", async () => {
    for (let i = 0; i < 15; i++) {
      const res = await post(body({ email: `lead-${i}@example.com` }));
      expect(res.status).toBe(200);
    }
    await vi.waitFor(() => expect(sendSlackMessage).toHaveBeenCalledTimes(10));
    await flushNewLeadSlackOverflow();
    expect(sendSlackMessage).toHaveBeenCalledTimes(11);
    expect(sendSlackMessage.mock.calls[10]![0]).toBe("+5 more new leads");
  });

  it("Slack throws → ingest still returns success", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    sendSlackMessage.mockRejectedValue(new Error("webhook 500"));
    const res = await post(body({ email: "throw@example.com" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, action: "created" });
    await vi.waitFor(() => expect(sendSlackMessage).toHaveBeenCalled());
  });
});
