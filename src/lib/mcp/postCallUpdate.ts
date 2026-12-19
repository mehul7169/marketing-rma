import {
  LOST_REASON_REQUIRED_DETAIL,
  parseDealStageInput,
  type LostReason
} from "@/lib/deals/dealLifecycle";
import { parseToolDateTime } from "@/lib/mcp/iso";
import { compactLead } from "@/lib/mcp/response";
import {
  mcpDealWrite,
  mcpLifecycleWrite,
  mcpReadLead,
  mcpRecordingWrite,
  McpToolError
} from "@/lib/mcp/writes";
import type { DealStage } from "@/lib/deals/dealLifecycle";

export type PostCallUpdateInput = {
  lead_id: string;
  showed: boolean;
  fathom_url?: string;
  summary?: string;
  qualified?: boolean;
  deal_stage?: DealStage | "showed_up" | "proposal_sent" | null;
  next_step?: string;
  next_step_at?: string;
  deal_value?: number;
  outcome?: "won" | "lost";
  lost_reason?: LostReason;
  org_slug?: string;
};

export type PostCallShowedStatus = "marked" | "already_marked" | "no_show";

function mapStage(
  raw: PostCallUpdateInput["deal_stage"]
): DealStage | null | undefined {
  if (raw === undefined) return undefined;
  const parsed = parseDealStageInput(raw);
  return parsed;
}

export async function runPostCallUpdate(args: PostCallUpdateInput) {
  const succeeded: string[] = [];
  let showed: PostCallShowedStatus;
  if (args.showed === false) {
    const res = await mcpLifecycleWrite(
      "post_call_update:mark_no_show",
      args.lead_id,
      "mark_no_show",
      { note: args.summary },
      args.org_slug
    );
    return {
      state: res.state,
      succeeded: ["mark_no_show"],
      showed: "no_show" as const,
      duplicate: res.duplicate,
      originalAt: res.originalAt,
      summary: `No-show: ${res.state.name || args.lead_id}.`
    };
  }

  try {
    const before = await mcpReadLead(args.lead_id, args.org_slug);
    if (before.call_showed === true) {
      showed = "already_marked";
    } else {
      await mcpLifecycleWrite(
        "post_call_update:mark_showed",
        args.lead_id,
        "mark_showed",
        { note: args.summary },
        args.org_slug
      );
      succeeded.push("mark_showed");
      showed = "marked";
    }
    if (args.fathom_url) {
      await mcpRecordingWrite(
        "post_call_update:attach_call_recording",
        args.lead_id,
        { fathomUrl: args.fathom_url, callType: "discovery", summary: args.summary },
        args.org_slug
      );
      succeeded.push("attach_call_recording");
    }
    if (args.qualified === true) {
      await mcpLifecycleWrite(
        "post_call_update:qualify",
        args.lead_id,
        "qualify",
        { note: args.summary },
        args.org_slug
      );
      succeeded.push("qualify_lead");
    } else if (args.qualified === false) {
      await mcpLifecycleWrite(
        "post_call_update:disqualify",
        args.lead_id,
        "disqualify",
        { note: args.summary },
        args.org_slug
      );
      succeeded.push("disqualify_lead");
    }
    if (args.outcome === "won") {
      await mcpDealWrite(
        "post_call_update:won",
        args.lead_id,
        "mark_won",
        { value: args.deal_value },
        args.org_slug
      );
      succeeded.push("mark_deal_won");
    } else if (args.outcome === "lost") {
      if (!args.lost_reason) {
        throw new McpToolError(
          `${LOST_REASON_REQUIRED_DETAIL} Succeeded: ${succeeded.join(", ") || "none"}.`
        );
      }
      await mcpDealWrite(
        "post_call_update:lost",
        args.lead_id,
        "mark_lost",
        { lostReason: args.lost_reason, note: args.summary },
        args.org_slug
      );
      succeeded.push("mark_deal_lost");
    } else {
      if (!args.next_step || !args.next_step_at) {
        throw new McpToolError(
          `Set the next step (what and when). Succeeded: ${succeeded.join(", ") || "none"}.`
        );
      }
      await mcpDealWrite(
        "post_call_update:follow_up",
        args.lead_id,
        "log_follow_up",
        {
          outcome: "spoke",
          note: args.summary,
          next_step: args.next_step,
          next_action_at: parseToolDateTime(args.next_step_at),
          stage: mapStage(args.deal_stage) ?? undefined,
          confirmPast: true
        },
        args.org_slug
      );
      succeeded.push("log_deal_follow_up");
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    throw new McpToolError(
      `${message}${/Succeeded:/.test(message) ? "" : ` Succeeded: ${succeeded.join(", ") || "none"}.`}`
    );
  }

  const lead = await mcpReadLead(args.lead_id, args.org_slug);
  const state = compactLead(lead);
  return {
    state,
    succeeded,
    showed,
    duplicate: false,
    originalAt: undefined as number | undefined,
    summary: `Post-call update for ${state.name || args.lead_id}: ${
      showed === "already_marked" ? "already_marked" : succeeded.join(" → ")
    }.`
  };
}
