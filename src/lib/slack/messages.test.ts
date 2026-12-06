import { describe, expect, it } from "vitest";
import { makeLead } from "@/test/fixtures";
import {
  buildSlackNewLeadMessage,
  newLeadSourceLabel
} from "@/lib/slack/messages";
import { formatISTDateTime } from "@/lib/timezone";

function fieldTexts(blocks: unknown[]): string[] {
  const section = (blocks as Array<{ fields?: Array<{ text: string }> }>).find(
    (b) => Array.isArray(b.fields)
  );
  return (section?.fields ?? []).map((f) => f.text);
}

describe("newLeadSourceLabel", () => {
  it("labels Quickform platforms and everything else as Website", () => {
    expect(newLeadSourceLabel("quickform_ig")).toBe("Quickform — Instagram");
    expect(newLeadSourceLabel("quickform_instagram")).toBe("Quickform — Instagram");
    expect(newLeadSourceLabel("quickform_fb")).toBe("Quickform — Facebook");
    expect(newLeadSourceLabel("quickform_facebook")).toBe("Quickform — Facebook");
    expect(newLeadSourceLabel("quickform")).toBe("Quickform");
    expect(newLeadSourceLabel("facebook")).toBe("Website");
    expect(newLeadSourceLabel(null)).toBe("Website");
  });
});

describe("buildSlackNewLeadMessage", () => {
  it("keeps the website layout: name/email/phone, source label, created IST, lead link", () => {
    const filled = "2026-12-06T10:00:00.000Z";
    const lead = makeLead({
      id: "lead-site",
      name: "Site Lead",
      email: "site@example.com",
      phone: "+919111111111",
      lead_source: "facebook",
      form_filled_at: filled,
      form_qualified: true,
      custom_fields: {
        "what_describes_you_best?": "Founder",
        "what_is_your_biggest_goal_right_now?": "Scale"
      }
    });
    const msg = buildSlackNewLeadMessage(lead);
    const fields = fieldTexts(msg.blocks);
    expect(msg.text).toBe("New Lead — ✅ Form Qualified");
    expect(fields).toEqual(
      expect.arrayContaining([
        "*Name:*\nSite Lead",
        "*Email:*\nsite@example.com",
        "*Phone:*\n+919111111111",
        "*Source:*\nWebsite",
        "*What describes you best:*\nFounder",
        "*Biggest goal:*\nScale",
        `*Created:*\n${formatISTDateTime(filled)}`
      ])
    );
    expect(JSON.stringify(msg.blocks)).toContain(
      "https://tracking.runmoreads.in/leads?lead=lead-site"
    );
    expect(JSON.stringify(msg.blocks)).not.toContain("*Campaign:*");
    expect(JSON.stringify(msg.blocks)).not.toContain("*Ad:*");
  });

  it("labels Quickform IG, shows campaign/ad, and only the 2–3 qualification answers", () => {
    const lead = makeLead({
      id: "lead-qf",
      name: "IG Lead",
      email: "ig@example.com",
      phone: "+919222222222",
      lead_source: "quickform_ig",
      utm_campaign: "London 1",
      utm_content: "Lead ad A",
      custom_fields: {
        "what_describes_you_best?": "Agency owner",
        "what_is_your_current_monthly_revenue?": "10–20L",
        "what_is_your_investment_capacity?": "3L+",
        "what_is_your_biggest_goal_right_now?": "Hire a setter",
        extra_sheet_column: "must not appear"
      }
    });
    const msg = buildSlackNewLeadMessage(lead);
    const joined = fieldTexts(msg.blocks).join("\n");
    expect(joined).toContain("Quickform — Instagram");
    expect(joined).toContain("*Campaign:*\nLondon 1");
    expect(joined).toContain("*Ad:*\nLead ad A");
    expect(joined).toContain("*What describes you best:*\nAgency owner");
    expect(joined).toContain("*Monthly revenue:*\n10–20L");
    expect(joined).toContain("*Investment capacity:*\n3L+");
    expect(joined).not.toContain("Hire a setter");
    expect(joined).not.toContain("extra_sheet_column");
    expect(joined).not.toContain("must not appear");
    expect(JSON.stringify(msg.blocks)).toContain(
      "https://tracking.runmoreads.in/leads?lead=lead-qf"
    );
  });
});
