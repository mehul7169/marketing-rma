"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { addLeadNoteAction } from "@/app/leads/actions";
import {
  loadLeadDrawer,
  type LeadDrawerPayload
} from "@/app/leads/drawer/loadDrawer";
import { useOrgPreview } from "@/components/admin/OrgPreviewContext";
import { CancelBookingButton } from "@/components/leads/CancelBookingPopover";
import CopyValue from "@/components/CopyValue";
import CustomFieldsPanel from "@/components/leads/CustomFieldsPanel";
import LeadFollowUps from "@/components/leads/LeadFollowUps";
import PostCallSection from "@/components/leads/PostCallSection";
import {
  FollowUpDate,
  LeadStatusBadges,
  postCallStatusLabel
} from "@/components/leads/StageBadge";
import { useLeadDrawerParam } from "@/components/leads/useLeadDrawerParam";
import { toastError } from "@/components/ui/Toast";
import { motion, useReducedMotion } from "motion/react";
import { MOTION_OFF, transitionBase } from "@/lib/motion";
import { formatCurrencyNullable } from "@/lib/format";
import { leadErrorToast } from "@/lib/leads/leadErrorToast";
import ViaClaudeBadge from "@/components/leads/ViaClaudeBadge";
import { activityTypeLabel } from "@/lib/leads/activityLabels";
import { displayLeadEmail } from "@/lib/leads/contactNormalize";
import type { BookingHistoryEntry, LeadRow } from "@/lib/leads/types";
import { formatISTDateTime } from "@/lib/timezone";

function fmtWhen(iso: string | null | undefined): string {
  return formatISTDateTime(iso);
}

const NOTE_WRAP = "break-words [overflow-wrap:anywhere]";
const CACHE_MAX = 12;
const drawerCache = new Map<string, LeadDrawerPayload>();

export function resetLeadDrawerCache() {
  drawerCache.clear();
}

function putCache(id: string, data: LeadDrawerPayload) {
  drawerCache.delete(id);
  drawerCache.set(id, data);
  while (drawerCache.size > CACHE_MAX) {
    const oldest = drawerCache.keys().next().value;
    if (oldest) drawerCache.delete(oldest);
  }
}

function ActivitySkeleton() {
  return (
    <div
      className="space-y-2"
      data-testid="lead-drawer-activity-skeleton"
      aria-busy
    >
      <div className="h-12 skeleton-shimmer rounded bg-surface-2" />
      <div className="h-12 skeleton-shimmer rounded bg-surface-2" />
      <div className="h-12 skeleton-shimmer rounded bg-surface-2" />
    </div>
  );
}

function Field({
  label,
  value,
  copyable,
  copyValue,
  copyKind
}: {
  label: string;
  value: string | null | undefined;
  copyable?: boolean;
  copyValue?: string | null;
  copyKind?: "email" | "phone";
}) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      <div className={`mt-0.5 inline-flex min-w-0 items-center gap-1 text-sm text-fg ${NOTE_WRAP}`}>
        <span className={NOTE_WRAP}>{value || "—"}</span>
        {copyable ? (
          <CopyValue
            value={copyValue ?? value}
            kind={copyKind}
            label={copyKind ? undefined : `Copy ${label.toLowerCase()}`}
          />
        ) : null}
      </div>
    </div>
  );
}

function BookingHistoryList({ entries }: { entries: BookingHistoryEntry[] }) {
  if (entries.length === 0) {
    return <p className="text-sm text-muted">No booking history.</p>;
  }
  const ordered = [...entries].reverse();
  return (
    <ul className="space-y-2">
      {ordered.map((e, i) => (
        <li key={`${e.cancelled_at ?? e.changed_at}-${i}`} className="text-xs text-fg">
          {e.cancelled_at ? (
            <div>
              Cancelled{e.reason ? ` · ${e.reason}` : ""} · was{" "}
              {fmtWhen(e.previous_scheduled_for)}
            </div>
          ) : (
            <div>
              {fmtWhen(e.previous_scheduled_for)} → {fmtWhen(e.new_scheduled_for)}
            </div>
          )}
          <div className="text-muted">
            {e.by || e.changed_by || "—"} · {fmtWhen(e.cancelled_at ?? e.changed_at)}
            {e.source === "cal_com" ? " · Cal.com" : " · manual"}
          </div>
        </li>
      ))}
    </ul>
  );
}

function LeadDrawerBody({
  data,
  onReload
}: {
  data: LeadDrawerPayload;
  onReload: () => void;
}) {
  const preview = useOrgPreview();
  const { lead, activities, reminders } = data;
  const [note, setNote] = useState("");
  const [savingNote, setSavingNote] = useState(false);
  const liveRef = useRef(true);
  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
    };
  }, []);

  async function addNote() {
    if (preview.active) return;
    const trimmed = note.trim();
    if (!trimmed) return;
    setSavingNote(true);
    try {
      const res = await addLeadNoteAction(lead.id, trimmed);
      if (!res.ok) {
        toastError(leadErrorToast(lead, res.error));
        return;
      }
      if (liveRef.current) {
        setNote("");
        onReload();
      }
    } catch (e) {
      toastError(
        leadErrorToast(lead, e instanceof Error ? e.message : "Save failed")
      );
    } finally {
      if (liveRef.current) setSavingNote(false);
    }
  }

  return (
    <div className="space-y-8 pb-8">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h2 className={`text-lg font-semibold text-fg ${NOTE_WRAP}`}>
            {lead.name || lead.email}
          </h2>
          <LeadStatusBadges lead={lead} />
        </div>
        <p className="mt-1 text-xs text-muted">
          Last updated {fmtWhen(lead.updated_at)}
        </p>
      </div>

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-fg">Activity</h3>
        <ul
          className="max-h-72 space-y-2 overflow-y-auto overflow-x-hidden"
          data-testid="lead-drawer-activity"
        >
          {activities.length === 0 ? (
            <li className="text-sm text-muted">No activities yet.</li>
          ) : (
            activities.map((a) => (
              <li
                key={a.id}
                className="rounded border border-subtle px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted">
                  <span className="font-medium text-fg">
                    {activityTypeLabel(a.type)}
                  </span>
                  {a.outcome ? <span>{a.outcome}</span> : null}
                  <span>{fmtWhen(a.created_at)}</span>
                  {a.actor_email ? <span>by {a.actor_email}</span> : null}
                  {a.source === "mcp" ? <ViaClaudeBadge /> : null}
                </div>
                {a.note ? (
                  <p
                    className={`mt-1 text-sm text-fg ${NOTE_WRAP}`}
                    data-testid="lead-drawer-note-text"
                  >
                    {a.note}
                  </p>
                ) : null}
              </li>
            ))
          )}
        </ul>
        <fieldset disabled={preview.active} className="space-y-2 disabled:opacity-70">
          <label className="block text-xs text-muted">
            Add note
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              className={`mt-1 w-full rounded border border-subtle px-3 py-2 text-sm text-fg ${NOTE_WRAP}`}
            />
          </label>
          <button
            type="button"
            disabled={savingNote || !note.trim()}
            onClick={() => void addNote()}
            className="btn-brand disabled:opacity-60"
          >
            {savingNote ? "Saving…" : "Add note"}
          </button>
        </fieldset>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-fg">Booking history</h3>
        <BookingHistoryList entries={lead.booking_history ?? []} />
      </section>

      {lead.call_showed === true ? (
        <section className="space-y-3">
          <h3 className="text-sm font-medium text-fg">Post-call</h3>
          <PostCallSection lead={lead} onLeadPatched={() => onReload()} />
        </section>
      ) : null}

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-fg">Follow-ups</h3>
        <LeadFollowUps
          leadId={lead.id}
          leadName={lead.name || lead.email}
          reminders={reminders}
          onChanged={onReload}
        />
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-fg">Locked fields</h3>
        <div className="grid grid-cols-2 gap-4">
          <Field
            label="Email"
            value={
              displayLeadEmail(lead.email) === "No email"
                ? "No email (phone-only lead)"
                : lead.email
            }
            copyable={displayLeadEmail(lead.email) !== "No email"}
            copyValue={lead.email}
            copyKind="email"
          />
          <Field
            label="Phone"
            value={lead.phone}
            copyable
            copyValue={lead.phone}
            copyKind="phone"
          />
          <Field label="Source" value={lead.lead_source} />
          <Field label="Ad set ID" value={lead.ad_set_id} />
          <Field label="UTM source" value={lead.utm_source} />
          <Field label="UTM medium" value={lead.utm_medium} />
          <Field label="UTM campaign" value={lead.utm_campaign} />
          <Field label="UTM content" value={lead.utm_content} />
          <Field label="UTM term" value={lead.utm_term} />
          <Field label="Created" value={fmtWhen(lead.created_at)} />
          <Field label="Form filled" value={fmtWhen(lead.form_filled_at)} />
          <Field label="First contacted" value={fmtWhen(lead.first_contacted_at)} />
          <Field label="Call booked" value={fmtWhen(lead.call_booked_at)} />
          <div>
            <div className="text-xs text-muted">Call scheduled</div>
            <div className="mt-0.5 inline-flex min-w-0 items-center gap-1 text-sm text-fg">
              <span>{fmtWhen(lead.call_scheduled_for)}</span>
              {!preview.active ? (
                <CancelBookingButton
                  lead={lead}
                  onLeadPatched={() => onReload()}
                />
              ) : null}
            </div>
          </div>
          <Field
            label="Booking source"
            value={
              lead.booking_source === "manual"
                ? "Manual"
                : lead.booking_source === "cal_com"
                  ? "Cal.com"
                  : null
            }
          />
          <Field label="Cal.com booking" value={lead.cal_com_booking_id} />
          <Field label="Pipeline stage" value={lead.pipeline_stage ?? lead.stage} />
          <Field
            label="Form Qualified"
            value={
              lead.form_qualified === null
                ? null
                : lead.form_qualified
                  ? "Yes"
                  : "No"
            }
          />
          <Field label="Setter" value={lead.qualified_by} />
          <Field
            label="Deal value"
            value={formatCurrencyNullable(lead.deal_value)}
          />
          <Field
            label="Post-call status"
            value={
              lead.post_call_status
                ? postCallStatusLabel(lead.post_call_status)
                : null
            }
          />
          <div>
            <div className="text-xs text-muted">Follow-up date</div>
            <div className="mt-0.5 text-sm">
              <FollowUpDate at={lead.next_action_at} />
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-sm font-medium text-fg">Form details</h3>
        <CustomFieldsPanel customFields={lead.custom_fields} />
      </section>
    </div>
  );
}

export default function LeadDrawerHost({
  onLeadPatched
}: {
  onLeadPatched?: (lead: LeadRow) => void;
} = {}) {
  const { leadId, close } = useLeadDrawerParam();
  const reduced = useReducedMotion();
  const skipMotion = MOTION_OFF || reduced;
  const [payload, setPayload] = useState<LeadDrawerPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const onPatchedRef = useRef(onLeadPatched);
  onPatchedRef.current = onLeadPatched;

  const load = useCallback(async (id: string) => {
    const seq = ++seqRef.current;
    setError(null);
    const res = await loadLeadDrawer(id);
    if (seq !== seqRef.current) return;
    if (!res.ok) {
      if (!drawerCache.get(id)) setPayload(null);
      setError(res.error);
    } else {
      putCache(id, res.data);
      setPayload(res.data);
      onPatchedRef.current?.(res.data.lead);
    }
  }, []);

  useEffect(() => {
    if (!leadId) {
      setError(null);
      return;
    }
    const cached = drawerCache.get(leadId);
    if (cached) {
      setPayload(cached);
      setError(null);
      void load(leadId);
      return;
    }
    void load(leadId);
  }, [leadId, load]);

  useEffect(() => {
    if (!leadId) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (document.querySelector("[data-action-popover]")) return;
      close();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close, leadId]);

  if (!leadId) return null;

  const shown =
    payload?.lead.id === leadId ? payload : drawerCache.get(leadId) ?? null;

  function onBackdrop(e: MouseEvent) {
    const t = e.target as HTMLElement;
    if (t.closest("[data-action-popover]")) return;
    close();
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <motion.button
        type="button"
        data-testid="lead-drawer-backdrop"
        aria-label="Close lead"
        className="absolute inset-0 bg-overlay"
        onClick={onBackdrop}
        initial={skipMotion ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={transitionBase}
      />
      <aside
        role="dialog"
        aria-modal="true"
        data-testid="lead-drawer"
        className="relative z-10 flex h-full w-full min-w-0 max-w-xl flex-col overflow-x-hidden border-l border-subtle bg-surface shadow-card"
      >
        <div className="flex items-center justify-between border-b border-subtle px-4 py-3">
          <span className="min-w-0 truncate text-sm font-medium text-fg">
            {shown?.lead.name || shown?.lead.email || "Lead"}
          </span>
          <button
            type="button"
            data-testid="lead-drawer-close"
            onClick={close}
            className="rounded px-2 py-1 text-sm text-muted hover:bg-surface-2"
          >
            Close
          </button>
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <motion.div
            className="h-full min-w-0 w-full overflow-y-auto overflow-x-hidden px-4 py-4"
            initial={skipMotion ? false : { x: "100%" }}
            animate={{ x: 0 }}
            transition={transitionBase}
          >
            {error && !shown ? (
              <p className="text-sm text-danger">{error}</p>
            ) : shown && shown.lead.id === leadId ? (
              <LeadDrawerBody
                data={shown}
                onReload={() => void load(shown.lead.id)}
              />
            ) : (
              <div className="space-y-3">
                <div className="h-6 w-40 skeleton-shimmer rounded bg-surface-2" />
                <h3 className="text-sm font-medium text-fg">Activity</h3>
                <ActivitySkeleton />
              </div>
            )}
          </motion.div>
        </div>
      </aside>
    </div>
  );
}
