import { requireWritableOrgId } from "@/lib/auth/getCurrentOrgId";
import { commitLeadChange, getLeadById, type LeadActivityInput } from "@/lib/db/leads";
import type { ActivitySource } from "@/lib/leads/activitySource";
import { noteForActivitySource } from "@/lib/leads/activitySource";
import { rememberCustomFieldKeys } from "@/lib/leads/customFieldKeysCache";
import {
  planLifecycle,
  type LifecycleAction,
  type LifecycleActor,
  type LifecyclePayload,
  type LifecycleSource,
  type PlannedActivity
} from "@/lib/leads/lifecycle";
import type { LeadRow } from "@/lib/leads/types";

export type LifecycleResult = { ok: true; lead: LeadRow } | { ok: false; error: string };

export type WriteSourceOpts = {
  activitySource?: ActivitySource;
};

export function activitiesForCommit(
  activities: PlannedActivity[],
  actor: LifecycleActor,
  activitySource: ActivitySource = "ui"
): LeadActivityInput[] {
  return activities.map((a) => ({
    ...a,
    created_by: actor.userId,
    source: activitySource,
    note: noteForActivitySource(a.note, activitySource)
  }));
}

/**
 * The single write path for lead lifecycle changes from the app:
 * org check → validate → update lead + insert activity (one transaction).
 */
export async function updateLeadLifecycle(
  leadId: string,
  action: LifecycleAction,
  payload: LifecyclePayload,
  actor: LifecycleActor
): Promise<LifecycleResult> {
  const orgId = await requireWritableOrgId();
  const lead = await getLeadById(leadId, orgId);
  if (!lead) return { ok: false, error: "Lead not found" };
  return applyLeadLifecycle(lead, action, payload, actor);
}

/** Same path for callers that already resolved the org and lead (ingestion, MCP). */
export async function applyLeadLifecycle(
  lead: LeadRow,
  action: LifecycleAction,
  payload: LifecyclePayload,
  actor: LifecycleActor,
  opts: { source?: LifecycleSource; activitySource?: ActivitySource } = {}
): Promise<LifecycleResult> {
  const plan = planLifecycle(lead, action, payload, actor, {
    source: opts.source,
    activitySource: opts.activitySource ?? "ui"
  });
  if (!plan.ok) return plan;
  const updated = await commitLeadChange(
    lead,
    plan.patch,
    activitiesForCommit(plan.activities, actor, opts.activitySource ?? "ui")
  );
  return { ok: true, lead: updated };
}

/** Plain field edits allowed outside the lifecycle (notes, deal value, custom fields). */
export type LeadFieldsPatch = {
  notes?: string | null;
  deal_value?: number | null;
  /** Shallow-merged into existing custom_fields. */
  custom_fields?: Record<string, unknown>;
};

/** Field edits, logged as one field_edited activity listing the changed keys. */
export async function updateLeadFields(
  leadId: string,
  input: LeadFieldsPatch,
  actor: LifecycleActor
): Promise<LifecycleResult> {
  const orgId = await requireWritableOrgId();
  const lead = await getLeadById(leadId, orgId);
  if (!lead) return { ok: false, error: "Lead not found" };
  return applyLeadFields(lead, input, actor);
}

/** Same path when the caller already resolved org + lead (MCP). */
export async function applyLeadFields(
  lead: LeadRow,
  input: LeadFieldsPatch,
  actor: LifecycleActor,
  opts: WriteSourceOpts = {}
): Promise<LifecycleResult> {
  const patch: Partial<LeadRow> = {};
  if (input.notes !== undefined) patch.notes = input.notes?.trim() || null;
  if (input.deal_value !== undefined) patch.deal_value = input.deal_value;
  if (input.custom_fields !== undefined) {
    patch.custom_fields = { ...(lead.custom_fields ?? {}), ...input.custom_fields };
  }

  const before = lead as unknown as Record<string, unknown>;
  const changed = Object.keys(patch).filter((key) => {
    const value = (patch as Record<string, unknown>)[key];
    return JSON.stringify(value) !== JSON.stringify(before[key] ?? null);
  });
  if (changed.length === 0) return { ok: true, lead };

  const customKeys =
    "custom_fields" in patch && changed.includes("custom_fields")
      ? Object.keys(input.custom_fields ?? {}).map((k) => `custom_fields.${k}`)
      : [];
  const keys = [...changed.filter((k) => k !== "custom_fields"), ...customKeys];
  const source = opts.activitySource ?? "ui";

  const updated = await commitLeadChange(lead, patch, [
    {
      type: "field_edited",
      outcome: null,
      note: noteForActivitySource(keys.join(", "), source),
      created_by: actor.userId,
      source
    }
  ]);
  if (input.custom_fields) {
    rememberCustomFieldKeys(lead.org_id, Object.keys(input.custom_fields));
  }
  return { ok: true, lead: updated };
}

/** Timeline note. Same apply_lead_change path as the drawer. */
export async function applyLeadNote(
  lead: LeadRow,
  note: string,
  actor: LifecycleActor,
  opts: WriteSourceOpts = {}
): Promise<LifecycleResult> {
  const trimmed = note.trim();
  if (!trimmed) return { ok: false, error: "Note is required" };
  const source = opts.activitySource ?? "ui";
  const now = new Date().toISOString();
  const updated = await commitLeadChange(
    lead,
    { last_action: `Note — ${trimmed.slice(0, 80)}`, last_action_at: now },
    [
      {
        type: "note",
        note: noteForActivitySource(trimmed, source),
        created_by: actor.userId,
        source
      }
    ]
  );
  return { ok: true, lead: updated };
}
