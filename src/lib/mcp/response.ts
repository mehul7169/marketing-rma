import { dealStageLabel, formatDealStatusLine } from "@/lib/deals/dealLifecycle";
import { formatInr } from "@/lib/format";
import { fathomLinkType } from "@/lib/leads/attachCallRecording";
import { pipelineStageLabel, pipelineStageOf } from "@/lib/leads/lifecycleDefinitions";
import type { BookingHistoryEntry, LeadRow } from "@/lib/leads/types";
import { toIstIso } from "@/lib/mcp/iso";

export const DASHBOARD_ORIGIN =
  process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") || "https://tracking.runmoreads.in";

export const DUPLICATE_SUMMARY = "Already done a moment ago — returned the previous result.";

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

export function serializeBookingHistory(entries: BookingHistoryEntry[] | null | undefined) {
  return (entries ?? []).map((e) => ({
    ...e,
    changed_at: toIstIso(e.changed_at),
    previous_scheduled_for: toIstIso(e.previous_scheduled_for),
    new_scheduled_for: toIstIso(e.new_scheduled_for),
    cancelled_at: e.cancelled_at ? toIstIso(e.cancelled_at) : undefined,
    previous_call_booked_at: e.previous_call_booked_at
      ? toIstIso(e.previous_call_booked_at)
      : e.previous_call_booked_at
  }));
}

export function compactLead(lead: LeadRow) {
  const stage = pipelineStageOf(lead);
  const isDeal = lead.call_showed === true;
  const storedStage = lead.post_call_status;
  return {
    id: lead.id,
    name: lead.name,
    phone: lead.phone,
    email: lead.email,
    stage,
    stage_label: pipelineStageLabel(stage),
    dead: lead.is_dead,
    form_qualified: lead.form_qualified,
    qualified: lead.qualified,
    next_follow_up_at: toIstIso(lead.next_action_at),
    booking: {
      scheduled_for: toIstIso(lead.call_scheduled_for),
      booked_at: toIstIso(lead.call_booked_at)
    },
    deal: {
      status: dealStatus(lead),
      stage: isDeal ? storedStage ?? "showed_up" : null,
      stage_label: isDeal ? dealStageLabel(storedStage) : null,
      value_inr: lead.deal_value,
      value_label: lead.deal_value == null ? null : formatInr(lead.deal_value),
      next_step: lead.next_step,
      next_step_at: toIstIso(lead.next_action_at),
      owner_id: lead.owner_id,
      line: formatDealStatusLine(lead) || null
    },
    recording_url: lead.recording_url,
    recording_link_type: lead.recording_url ? fathomLinkType(lead.recording_url) : null,
    dashboard_url: isDeal ? dealDashboardUrl(lead.id) : leadDashboardUrl(lead.id)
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

export function mcpWriteResult(
  res: { state: unknown; duplicate: boolean; originalAt?: number },
  extra: Record<string, unknown>,
  freshSummary: string
) {
  return mcpResult(
    {
      ...extra,
      state: res.state,
      duplicate: res.duplicate,
      ...(res.duplicate ? { original_at: toIstIso(new Date(res.originalAt ?? Date.now())) } : {})
    },
    res.duplicate ? DUPLICATE_SUMMARY : freshSummary
  );
}
