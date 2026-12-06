import type { LeadRow } from "@/lib/leads/types";
import {
  getCustomFieldString,
  WEBSITE_CANONICAL_CUSTOM_FIELD_KEYS
} from "@/lib/leads/customFields";
import { formatISTDateTime } from "@/lib/timezone";
import { sendSlackMessage } from "@/lib/slack/notify";

const LEAD_BASE_URL = "https://tracking.runmoreads.in/leads";

/** Slack Block Kit allows at most 10 `fields` per section. */
const SLACK_SECTION_FIELD_LIMIT = 10;

const QUALIFICATION_FIELDS: Array<{ key: string; label: string }> = [
  { key: WEBSITE_CANONICAL_CUSTOM_FIELD_KEYS[0], label: "What describes you best" },
  { key: WEBSITE_CANONICAL_CUSTOM_FIELD_KEYS[2], label: "Monthly revenue" },
  { key: WEBSITE_CANONICAL_CUSTOM_FIELD_KEYS[3], label: "Investment capacity" },
  { key: WEBSITE_CANONICAL_CUSTOM_FIELD_KEYS[1], label: "Biggest goal" }
];

function leadLink(lead: LeadRow): string {
  return `${LEAD_BASE_URL}?lead=${encodeURIComponent(lead.id)}`;
}

function field(label: string, value: string | null | undefined): { type: "mrkdwn"; text: string } {
  return { type: "mrkdwn", text: `*${label}:*\n${value?.trim() || "—"}` };
}

function optionalField(
  label: string,
  value: string | null | undefined
): { type: "mrkdwn"; text: string } | null {
  const v = value?.trim();
  return v ? field(label, v) : null;
}

function linkBlock(url: string): { type: "section"; text: { type: "mrkdwn"; text: string } } {
  return {
    type: "section",
    text: { type: "mrkdwn", text: `<${url}|View lead →>` }
  };
}

export function newLeadSourceLabel(leadSource: string | null | undefined): string {
  const s = (leadSource ?? "").trim().toLowerCase();
  if (s === "quickform_ig" || s === "quickform_instagram") {
    return "Quickform — Instagram";
  }
  if (s === "quickform_fb" || s === "quickform_facebook") {
    return "Quickform — Facebook";
  }
  if (s.startsWith("quickform")) return "Quickform";
  return "Website";
}

function qualificationFields(lead: LeadRow): Array<{ type: "mrkdwn"; text: string }> {
  const out: Array<{ type: "mrkdwn"; text: string }> = [];
  for (const { key, label } of QUALIFICATION_FIELDS) {
    const value = getCustomFieldString(lead.custom_fields, key);
    if (!value) continue;
    out.push(field(label, value));
    if (out.length >= 3) break;
  }
  return out;
}

export function buildSlackNewLeadMessage(lead: LeadRow): {
  text: string;
  blocks: unknown[];
} {
  const qualified =
    lead.form_qualified === true
      ? "✅ Form Qualified"
      : lead.form_qualified === false
        ? "❌ Form Not Qualified"
        : "Not yet decided";
  const header = `New Lead — ${qualified}`;
  const url = leadLink(lead);
  const created = formatISTDateTime(lead.form_filled_at ?? lead.created_at);

  const fields = [
    field("Name", lead.name),
    field("Email", lead.email),
    field("Phone", lead.phone),
    field("Source", newLeadSourceLabel(lead.lead_source)),
    optionalField("Campaign", lead.utm_campaign),
    optionalField("Ad", lead.utm_content),
    ...qualificationFields(lead),
    field("Created", created)
  ]
    .filter((f): f is { type: "mrkdwn"; text: string } => f != null)
    .slice(0, SLACK_SECTION_FIELD_LIMIT);

  return {
    text: header,
    blocks: [
      { type: "header", text: { type: "plain_text", text: header, emoji: true } },
      { type: "section", fields },
      linkBlock(url)
    ]
  };
}

export async function notifySlackNewLead(lead: LeadRow) {
  // Sent at intake, so this is the form's verdict, not a setter decision.
  const { text, blocks } = buildSlackNewLeadMessage(lead);
  await sendSlackMessage(text, blocks);
}

export async function notifySlackCallBooked(lead: LeadRow) {
  const header = "📅 Call Booked";
  const url = leadLink(lead);

  await sendSlackMessage(header, [
    { type: "header", text: { type: "plain_text", text: header, emoji: true } },
    {
      type: "section",
      fields: [
        field("Name", lead.name),
        field("Email", lead.email),
        field("Phone", lead.phone),
        field("Scheduled for", formatISTDateTime(lead.call_scheduled_for))
      ]
    },
    linkBlock(url)
  ]);
}

export async function notifySlackNoBookingYet(lead: LeadRow, delayMinutes: number) {
  const header = "⚠️ Qualified Lead — No Booking Yet";
  const url = leadLink(lead);

  await sendSlackMessage(header, [
    { type: "header", text: { type: "plain_text", text: header, emoji: true } },
    {
      type: "section",
      fields: [
        field("Name", lead.name),
        field("Email", lead.email),
        field("Phone", lead.phone),
        field("Form filled", formatISTDateTime(lead.form_filled_at))
      ]
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `It's been ${delayMinutes}+ minutes since they filled the form and no call has been booked.`
      }
    },
    linkBlock(url)
  ]);
}
