import { getLeadById } from "@/lib/db/leads";
import { applyDeal, type DealResult } from "@/lib/deals/updateDeal";
import type { DealAction, DealPayload } from "@/lib/deals/dealLifecycle";
import { applyCallRecording } from "@/lib/leads/attachCallRecording";
import type { CallRecordingType } from "@/lib/leads/attachCallRecording";
import type { LifecycleAction, LifecyclePayload } from "@/lib/leads/lifecycle";
import type { LeadRow } from "@/lib/leads/types";
import {
  applyLeadLifecycle,
  applyLeadNote,
  type LifecycleResult
} from "@/lib/leads/updateLeadLifecycle";
import { mcpHasWriteScope, requireMcpAuth, type McpAuthContext } from "@/lib/mcp/context";
import { duplicateKey, getDuplicate, rememberDuplicate } from "@/lib/mcp/duplicate";
import {
  MCP_READ_ONLY_MESSAGE,
  resolveMcpOrg,
  type McpOrg
} from "@/lib/mcp/org";
import { compactLead } from "@/lib/mcp/response";

export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpToolError";
  }
}

export async function resolveWritableOrg(
  ctx: McpAuthContext,
  orgSlug?: string | null
): Promise<McpOrg> {
  const org = await resolveMcpOrg(ctx, orgSlug);
  if ("error" in org) throw new McpToolError(org.error);
  return org;
}

export async function loadLeadInOrg(leadId: string, orgId: string): Promise<LeadRow> {
  const lead = await getLeadById(leadId, orgId);
  if (!lead) throw new McpToolError("Lead not found");
  return lead;
}

function actorOf(ctx: McpAuthContext) {
  return { userId: ctx.userId, email: ctx.email };
}

function requireWrite(ctx: McpAuthContext, org: McpOrg) {
  if (!mcpHasWriteScope(ctx)) {
    throw new McpToolError("This token is read-only. Create a read+write token to make changes.");
  }
  if (!org.writable) throw new McpToolError(MCP_READ_ONLY_MESSAGE);
}

function asWriteResult(res: LifecycleResult | DealResult, previous: LeadRow | null = null) {
  if (!res.ok) throw new McpToolError(res.error);
  return {
    ok: true as const,
    lead: res.lead,
    state: compactLead(res.lead),
    previous
  };
}

export async function mcpLifecycleWrite(
  tool: string,
  leadId: string,
  action: LifecycleAction,
  payload: LifecyclePayload,
  orgSlug?: string | null
) {
  const ctx = requireMcpAuth();
  const org = await resolveWritableOrg(ctx, orgSlug);
  requireWrite(ctx, org);
  const key = duplicateKey({ userId: ctx.userId, tool, leadId, payload: { action, payload } });
  const cached = getDuplicate<ReturnType<typeof asWriteResult>>(key);
  if (cached) return { ...cached, duplicate: true };
  const lead = await loadLeadInOrg(leadId, org.orgId);
  const res = await applyLeadLifecycle(lead, action, payload, actorOf(ctx), {
    activitySource: "mcp"
  });
  const out = asWriteResult(res, lead);
  rememberDuplicate(key, out);
  return { ...out, duplicate: false };
}

export async function mcpDealWrite(
  tool: string,
  leadId: string,
  action: DealAction,
  payload: DealPayload,
  orgSlug?: string | null
) {
  const ctx = requireMcpAuth();
  const org = await resolveWritableOrg(ctx, orgSlug);
  requireWrite(ctx, org);
  const key = duplicateKey({ userId: ctx.userId, tool, leadId, payload: { action, payload } });
  const cached = getDuplicate<ReturnType<typeof asWriteResult>>(key);
  if (cached) return { ...cached, duplicate: true };
  const lead = await loadLeadInOrg(leadId, org.orgId);
  const res = await applyDeal(lead, action, payload, actorOf(ctx), { activitySource: "mcp" });
  const out = asWriteResult(res, lead);
  rememberDuplicate(key, out);
  return { ...out, duplicate: false };
}

export async function mcpNoteWrite(
  tool: string,
  leadId: string,
  note: string,
  orgSlug?: string | null
) {
  const ctx = requireMcpAuth();
  const org = await resolveWritableOrg(ctx, orgSlug);
  requireWrite(ctx, org);
  const key = duplicateKey({ userId: ctx.userId, tool, leadId, payload: { note } });
  const cached = getDuplicate<ReturnType<typeof asWriteResult>>(key);
  if (cached) return { ...cached, duplicate: true };
  const lead = await loadLeadInOrg(leadId, org.orgId);
  const res = await applyLeadNote(lead, note, actorOf(ctx), { activitySource: "mcp" });
  const out = asWriteResult(res, lead);
  rememberDuplicate(key, out);
  return { ...out, duplicate: false };
}

export async function mcpRecordingWrite(
  tool: string,
  leadId: string,
  input: { fathomUrl: string; callType: CallRecordingType; summary?: string | null },
  orgSlug?: string | null
) {
  const ctx = requireMcpAuth();
  const org = await resolveWritableOrg(ctx, orgSlug);
  requireWrite(ctx, org);
  const key = duplicateKey({ userId: ctx.userId, tool, leadId, payload: input });
  const cached = getDuplicate<ReturnType<typeof asWriteResult>>(key);
  if (cached) return { ...cached, duplicate: true };
  const lead = await loadLeadInOrg(leadId, org.orgId);
  const res = await applyCallRecording(lead, input, actorOf(ctx), { activitySource: "mcp" });
  const out = asWriteResult(res, lead);
  rememberDuplicate(key, out);
  return { ...out, duplicate: false };
}

export async function mcpReadLead(leadId: string, orgSlug?: string | null): Promise<LeadRow> {
  const ctx = requireMcpAuth();
  const org = await resolveWritableOrg(ctx, orgSlug);
  return loadLeadInOrg(leadId, org.orgId);
}

export async function mcpReadOrg(orgSlug?: string | null): Promise<McpOrg> {
  const ctx = requireMcpAuth();
  return resolveWritableOrg(ctx, orgSlug);
}
