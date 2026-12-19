import { commitLeadChange } from "@/lib/db/leads";
import type { ActivitySource } from "@/lib/leads/activitySource";
import { noteForActivitySource } from "@/lib/leads/activitySource";
import type { LifecycleActor } from "@/lib/leads/lifecycle";
import type { LeadRow } from "@/lib/leads/types";
import type { LifecycleResult } from "@/lib/leads/updateLeadLifecycle";

export const FATHOM_SHARE_RE =
  /^https:\/\/(www\.)?fathom\.video\/share\/[A-Za-z0-9_-]{10,80}$/;

export const CALL_RECORDING_TYPES = ["discovery", "follow_up", "closing", "other"] as const;
export type CallRecordingType = (typeof CALL_RECORDING_TYPES)[number];

export const FATHOM_URL_ERROR =
  "Recording URL must be a Fathom share link (https://fathom.video/share/…).";

export function isFathomShareUrl(url: string): boolean {
  return FATHOM_SHARE_RE.test(url.trim());
}

export function isCallRecordingType(value: string): value is CallRecordingType {
  return (CALL_RECORDING_TYPES as readonly string[]).includes(value);
}

/**
 * Latest Fathom link on the lead; every previous link stays in call_recording activities.
 */
export async function applyCallRecording(
  lead: LeadRow,
  input: { fathomUrl: string; callType: CallRecordingType; summary?: string | null },
  actor: LifecycleActor,
  opts: { activitySource?: ActivitySource } = {}
): Promise<LifecycleResult> {
  const url = input.fathomUrl.trim();
  if (!isFathomShareUrl(url)) return { ok: false, error: FATHOM_URL_ERROR };
  const source = opts.activitySource ?? "ui";
  const note = [input.callType, input.summary?.trim(), url].filter(Boolean).join(" — ");
  const updated = await commitLeadChange(lead, { recording_url: url }, [
    {
      type: "call_recording",
      outcome: input.callType,
      note: noteForActivitySource(note, source),
      created_by: actor.userId,
      source
    }
  ]);
  return { ok: true, lead: updated };
}
