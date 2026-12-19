import { formatDealStatusLine } from "@/lib/deals/dealLifecycle";
import { formatInr } from "@/lib/format";
import { pipelineStageOf } from "@/lib/leads/lifecycleDefinitions";
import type { LeadRow } from "@/lib/leads/types";
import { toIstIso } from "@/lib/mcp/iso";

export const DASHBOARD_ORIGIN =
  process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || "https://tracking.runmoreads.in";

export function leadDashboardUrl(leadId: string): string {
  return `${DASHBOARD_ORIGIN}/leads?lead=${leadId}`;
}

export function dealDashboardUrl(leadId: string): string {
  return `${DASHBOARD_ORIGIN}/deals?deal=${leadId}`;
}

export function dealStatus(lead: LeadRow): "none" | "open" | "won" | "lost" {
  if (lead.call_showed !== true) return "none";
  if (lead.deal_closed === true) return "won";
  if (lead.deal_closed === false) return "lost";
  return "open";
}

export function compactLead(lead: LeadRow) {
  return {
    id: lead.id,
    name: lead.name,
    phone: lead.phone,
    email: lead.email,
    stage: pipelineStageOf(lead),
    dead: lead.is_dead,
    form_qualified: lead.form_qualified,
    qualified: lead.qualified,
    booking: {
      scheduled_for: toIstIso(lead.call_scheduled_for),
      booked_at: toIstIso(lead.call_booked_at)
    },
    deal: {
      status: dealStatus(lead),
      stage: lead.post_call_status,
      value_inr: lead.deal_value,
      value_label: lead.deal_value == null ? null : formatInr(lead.deal_value),
      next_step: lead.next_step,
      next_step_at: toIstIso(lead.next_action_at),
      owner_id: lead.owner_id,
      line: formatDealStatusLine(lead) || null
    },
    recording_url: lead.recording_url,
    dashboard_url: lead.call_showed === true ? dealDashboardUrl(lead.id) : leadDashboardUrl(lead.id)
  };
}

export function mcpResult(data: Record<string, unknown>, summary: string) {
  const body = { ...data, summary };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(body) }]
  };
}

export function mcpError(message: string) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }]
  };
}
