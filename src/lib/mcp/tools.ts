import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listLeadActivities } from "@/lib/db/lead_activities";
import { listRemindersForLead } from "@/lib/db/lead_reminders";
import { listHomeLeads } from "@/lib/db/homeDashboard";
import { countLeads, listLeads } from "@/lib/db/leads";
import { listMembershipsForOrg } from "@/lib/db/memberships";
import { getOrganizationById } from "@/lib/db/organizations";
import { getSetterActivityReport } from "@/lib/db/setterActivity";
import { supabaseAdmin } from "@/lib/db/supabaseAdmin";
import {
  classifyOpenDeal,
  computeDealMetrics,
  type DealOpenGroupId
} from "@/lib/deals/dealGroups";
import {
  DEAL_FOLLOW_UP_OUTCOMES,
  DEAL_STAGES,
  LOST_REASONS,
  LOST_REASON_REQUIRED_DETAIL,
  isLostReason,
  parseDealStageInput,
  type DealStage,
  type LostReason
} from "@/lib/deals/dealLifecycle";
import { listFiltersForDeals } from "@/lib/deals/dealListParams";
import { formatInr } from "@/lib/format";
import { countKpis, wonRevenue } from "@/lib/home/metrics";
import { rangeToFromTo, type HomeRangeId } from "@/lib/home/range";
import { CALL_RECORDING_TYPES, fathomLinkTypeFromText } from "@/lib/leads/attachCallRecording";
import { showRateForScheduledCalls } from "@/lib/leads/lifecycleDefinitions";
import { LOG_CALL_OUTCOMES } from "@/lib/leads/lifecycle";
import { DEAD_REASON_CODES, CANCEL_BOOKING_REASONS } from "@/lib/leads/types";
import { listFiltersForView } from "@/lib/leads/workQueueParams";
import { getMcpAuth, requireMcpAuth } from "@/lib/mcp/context";
import { parseToolDateTime, toIstIso } from "@/lib/mcp/iso";
import { parseListPage, pageMeta, paginateInMemory } from "@/lib/mcp/paginate";
import {
  compactLead,
  dealDashboardUrl,
  leadDashboardUrl,
  mcpError,
  mcpResult,
  mcpWriteResult,
  serializeBookingHistory
} from "@/lib/mcp/response";
import { runPostCallUpdate } from "@/lib/mcp/postCallUpdate";
import {
  mcpDealWrite,
  mcpLifecycleWrite,
  mcpNoteWrite,
  mcpReadLead,
  mcpReadOrg,
  mcpRecordingWrite,
  McpToolError
} from "@/lib/mcp/writes";
import {
  addIstCalendarDays,
  todayISTDateString,
  toISTDateString
} from "@/lib/timezone";

const orgSlug = z
  .string()
  .min(1)
  .optional()
  .describe("Org slug. Required if you belong to more than one org.");

const leadId = z
  .string()
  .uuid()
  .describe("Lead UUID from search_leads / get_lead. Never pass a name here.");

const note = z.string().optional().describe("Short note for the timeline.");

function pct(num: number, den: number): number | null {
  if (den <= 0) return null;
  return Math.round((num / den) * 1000) / 10;
}

async function emailsById(ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0 || !supabaseAdmin) return map;
  const { data, error } = await supabaseAdmin
    .from("profiles")
    .select("id,email")
    .in("id", unique);
  if (error) throw error;
  for (const row of data ?? []) {
    const r = row as { id: string; email: string | null };
    if (r.email) map.set(r.id, r.email);
  }
  return map;
}

function wrap<A>(tool: string, fn: (args: A) => Promise<ReturnType<typeof mcpResult>>) {
  return async (args: A) => {
    const started = Date.now();
    let success = true;
    let error: string | undefined;
    try {
      return await fn(args);
    } catch (e) {
      success = false;
      error = e instanceof Error ? e.message : String(e);
      if (!(e instanceof McpToolError)) console.error("[mcp tool]", e);
      return mcpError(error);
    } finally {
      const ctx = getMcpAuth();
      const lead =
        args && typeof args === "object" && "lead_id" in args
          ? String((args as { lead_id?: string }).lead_id ?? "")
          : "";
      console.log(
        JSON.stringify({
          mcp: true,
          tool,
          user: ctx?.userId,
          token: ctx?.tokenPrefix,
          lead_id: lead || undefined,
          success,
          error,
          ms: Date.now() - started
        })
      );
    }
  };
}

function mapCancelReason(raw: string): (typeof CANCEL_BOOKING_REASONS)[number] {
  if (raw === "duplicate") return "duplicate_booking";
  if ((CANCEL_BOOKING_REASONS as readonly string[]).includes(raw)) {
    return raw as (typeof CANCEL_BOOKING_REASONS)[number];
  }
  throw new McpToolError("Pick a cancel reason.");
}

function mapDealStage(raw: string | undefined | null): DealStage | null | undefined {
  if (raw === undefined) return undefined;
  const parsed = parseDealStageInput(raw);
  if (parsed === undefined) throw new McpToolError("Pick a valid deal stage.");
  return parsed;
}

async function ownerIdFrom(orgId: string, owner: string): Promise<string> {
  const ctx = requireMcpAuth();
  if (owner === "me") return ctx.userId;
  const members = await listMembershipsForOrg(orgId);
  const match = members.find(
    (m) => m.status === "active" && m.email.toLowerCase() === owner.trim().toLowerCase()
  );
  if (!match?.user_id) throw new McpToolError("Owner must be a member of this org.");
  return match.user_id;
}

export function registerMcpTools(server: McpServer): void {
  server.registerTool(
    "search_leads",
    {
      title: "Search leads",
      description:
        "Find a lead by name, email or phone (partial match) before any write. If several people match, list them and ask the user which one — never guess. Returns id, stage, dead flag, form qualified, deal status.",
      inputSchema: z.object({
        query: z.string().min(1).describe("Name, email or phone"),
        limit: z.number().int().min(1).max(25).optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    wrap("search_leads", async ({ query, limit, org_slug }) => {
      const org = await mcpReadOrg(org_slug);
      const rows = await listLeads({
        orgId: org.orgId,
        search: query,
        dead: "show",
        sort: "newest",
        limit: limit ?? 10
      });
      const leads = rows.map((l) => ({
        id: l.id,
        name: l.name,
        phone: l.phone,
        email: l.email,
        stage: compactLead(l).stage,
        dead: l.is_dead,
        form_qualified: l.form_qualified,
        deal_status: compactLead(l).deal.status,
        created_at: toIstIso(l.created_at),
        dashboard_url: leadDashboardUrl(l.id)
      }));
      const summary =
        leads.length === 0
          ? "No matching leads."
          : leads.length === 1
            ? `1 match: ${leads[0].name || leads[0].email}.`
            : `${leads.length} matches. Ask the user which one.`;
      return mcpResult({ leads }, summary);
    })
  );

  server.registerTool(
    "get_lead",
    {
      title: "Get lead",
      description:
        "Full context for one lead: contact, UTMs, form answers, stage, qualification, booking, next_follow_up_at (from next_action_at), reminders (legacy lead_reminders), deal, Fathom links, and the activity timeline (newest first).",
      inputSchema: z.object({ lead_id: leadId, org_slug: orgSlug }),
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    wrap("get_lead", async ({ lead_id, org_slug }) => {
      const lead = await mcpReadLead(lead_id, org_slug);
      const [activities, reminders] = await Promise.all([
        listLeadActivities(lead.id, lead.org_id, { limit: 80 }),
        listRemindersForLead(lead.id, lead.org_id)
      ]);
      const emails = await emailsById(activities.map((a) => a.created_by ?? ""));
      return mcpResult(
        {
          lead: {
            ...compactLead(lead),
            source: lead.lead_source,
            utm: {
              source: lead.utm_source,
              medium: lead.utm_medium,
              campaign: lead.utm_campaign,
              content: lead.utm_content,
              term: lead.utm_term
            },
            form_answers: lead.custom_fields,
            notes: lead.notes,
            booking_history: serializeBookingHistory(lead.booking_history),
            next_follow_up_at: toIstIso(lead.next_action_at),
            reminders: reminders.map((r) => ({
              id: r.id,
              text: r.text,
              due_at: toIstIso(r.due_at),
              resolved: r.resolved
            })),
            recordings: activities
              .filter((a) => a.type === "call_recording")
              .map((a) => ({
                at: toIstIso(a.created_at),
                url: a.note,
                call_type: a.outcome,
                source: a.source,
                link_type: fathomLinkTypeFromText(a.note)
              })),
            activity: activities.map((a) => ({
              type: a.type,
              outcome: a.outcome,
              note: a.note,
              at: toIstIso(a.created_at),
              actor: a.created_by ? emails.get(a.created_by) ?? null : null,
              source: a.source
            }))
          }
        },
        `${lead.name || lead.email} · ${compactLead(lead).stage}`
      );
    })
  );

  server.registerTool(
    "list_work_queue",
    {
      title: "Work queue",
      description:
        "The setter's queue using the same Work Queue definitions and default exclusions (hide dead, hide form-unqualified, drop showed deals). Views: new (never contacted), follow_ups_due, needs_qualification (booked, not qualified), meetings_today, meetings_tomorrow, all.",
      inputSchema: z.object({
        view: z.enum([
          "new",
          "follow_ups_due",
          "needs_qualification",
          "meetings_today",
          "meetings_tomorrow",
          "all"
        ]),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.string().optional().describe("Opaque offset from the previous next_cursor"),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    wrap("list_work_queue", async ({ view, limit, cursor, org_slug }) => {
      const org = await mcpReadOrg(org_slug);
      const { limit: size, offset } = parseListPage(limit, cursor);
      const today = todayISTDateString();
      const tomorrow = addIstCalendarDays(today, 1);
      const postFilter = view === "meetings_today" || view === "meetings_tomorrow";
      let filters = listFiltersForView({
        orgId: org.orgId,
        tabId:
          view === "follow_ups_due"
            ? "follow_ups_due"
            : view.startsWith("meetings")
              ? "meetings_booked"
              : "all",
        filterId: view === "new" ? "new" : null,
        search: "",
        showFormUnqualified: false,
        sort: "newest"
      });
      if (view === "needs_qualification") {
        filters = { ...filters, needsQualification: true };
      }
      if (postFilter) {
        let rows = await listLeads({ ...filters, limit: 500 });
        const day = view === "meetings_today" ? today : tomorrow;
        rows = rows.filter(
          (l) => l.call_scheduled_for && toISTDateString(l.call_scheduled_for) === day
        );
        const page = paginateInMemory(rows, size, cursor);
        return mcpResult(
          {
            leads: page.items.map(compactLead),
            total: page.total,
            next_cursor: page.next_cursor
          },
          `${page.total} in ${view.replace(/_/g, " ")}`
        );
      }
      const [rows, total] = await Promise.all([
        listLeads({ ...filters, limit: size, offset }),
        countLeads(filters)
      ]);
      return mcpResult(
        { leads: rows.map(compactLead), ...pageMeta(total, offset, rows.length) },
        `${total} in ${view.replace(/_/g, " ")}`
      );
    })
  );

  server.registerTool(
    "list_upcoming_calls",
    {
      title: "Upcoming calls",
      description:
        "Booked calls in a date range for call prep (default today + tomorrow IST), with qualification and form answers.",
      inputSchema: z.object({
        from: z.string().optional().describe("IST calendar day YYYY-MM-DD"),
        to: z.string().optional().describe("IST calendar day YYYY-MM-DD"),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.string().optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    wrap("list_upcoming_calls", async ({ from, to, limit, cursor, org_slug }) => {
      const org = await mcpReadOrg(org_slug);
      const today = todayISTDateString();
      const fromDay = from || today;
      const toDay = to || addIstCalendarDays(today, 1);
      const filters = listFiltersForView({
        orgId: org.orgId,
        tabId: "meetings_booked",
        filterId: null,
        search: "",
        showFormUnqualified: true,
        sort: "newest"
      });
      const rows = (await listLeads({ ...filters, limit: 500 })).filter((l) => {
        if (!l.call_scheduled_for) return false;
        const day = toISTDateString(l.call_scheduled_for);
        return day >= fromDay && day <= toDay;
      });
      rows.sort(
        (a, b) =>
          Date.parse(a.call_scheduled_for ?? "") - Date.parse(b.call_scheduled_for ?? "")
      );
      const page = paginateInMemory(rows, limit, cursor);
      return mcpResult(
        {
          calls: page.items.map(compactLead),
          total: page.total,
          next_cursor: page.next_cursor
        },
        `${page.total} booked call${page.total === 1 ? "" : "s"} ${fromDay}–${toDay}`
      );
    })
  );

  server.registerTool(
    "list_deals",
    {
      title: "Deal pipeline",
      description:
        "The Deals tab (summaries). Open lists exclude dead showed leads. status: open / won / lost. group: overdue / today / tomorrow / this_week / later / needs_next_step. owner: me / anyone / a member email. Paginated: limit (default 25, max 100) and cursor. Full detail via get_deal.",
      inputSchema: z.object({
        status: z.enum(["open", "won", "lost"]).optional(),
        group: z
          .enum(["overdue", "today", "tomorrow", "this_week", "later", "needs_next_step"])
          .optional(),
        owner: z.string().optional().describe("me, anyone, or a member email"),
        limit: z.number().int().min(1).max(100).optional(),
        cursor: z.string().optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    wrap("list_deals", async ({ status, group, owner, limit, cursor, org_slug }) => {
      const ctx = requireMcpAuth();
      const org = await mcpReadOrg(org_slug);
      const tab = status ?? "open";
      let ownerParam: string | "me" | null = null;
      if (owner && owner !== "anyone") {
        ownerParam = owner === "me" ? "me" : await ownerIdFrom(org.orgId, owner);
      }
      const metric =
        group === "overdue" || group === "today" || group === "needs_next_step"
          ? group
          : null;
      const filters = listFiltersForDeals({
        orgId: org.orgId,
        actorUserId: ctx.userId,
        view: {
          tabId: tab,
          owner: ownerParam,
          stages: [],
          search: "",
          sort: tab === "open" ? "due" : "closed_newest",
          metric,
          fromISO: null,
          toISO: null,
          customFilter: null
        }
      });
      const postFilter = group === "tomorrow" || group === "this_week" || group === "later";
      if (postFilter) {
        let rows = await listLeads(filters);
        rows = rows.filter((l) => classifyOpenDeal(l) === (group as DealOpenGroupId));
        const page = paginateInMemory(rows, limit, cursor);
        return mcpResult(
          { deals: page.items.map(compactLead), total: page.total, next_cursor: page.next_cursor },
          `${page.total} ${tab} deals · ${group.replace(/_/g, " ")}`
        );
      }
      const { limit: size, offset } = parseListPage(limit, cursor);
      const [rows, total] = await Promise.all([
        listLeads({ ...filters, limit: size, offset }),
        countLeads(filters)
      ]);
      return mcpResult(
        { deals: rows.map(compactLead), ...pageMeta(total, offset, rows.length) },
        `${total} ${tab} deals${group ? ` · ${group.replace(/_/g, " ")}` : ""}`
      );
    })
  );

  server.registerTool(
    "get_deal",
    {
      title: "Get deal",
      description:
        "Deal view for a showed lead: stage, owner, value, next step, last touch, every follow-up, and all call recordings.",
      inputSchema: z.object({ lead_id: leadId, org_slug: orgSlug }),
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    wrap("get_deal", async ({ lead_id, org_slug }) => {
      const lead = await mcpReadLead(lead_id, org_slug);
      if (lead.call_showed !== true) {
        throw new McpToolError("This lead has not shown up, so it is not a deal.");
      }
      const activities = await listLeadActivities(lead.id, lead.org_id, { limit: 80 });
      const emails = await emailsById([
        lead.owner_id ?? "",
        ...activities.map((a) => a.created_by ?? "")
      ]);
      return mcpResult(
        {
          deal: {
            ...compactLead(lead),
            owner_email: lead.owner_id ? emails.get(lead.owner_id) ?? null : null,
            last_touch: toIstIso(lead.last_action_at),
            last_action: lead.last_action,
            follow_ups: activities
              .filter((a) => a.type === "deal_follow_up")
              .map((a) => ({
                at: toIstIso(a.created_at),
                outcome: a.outcome,
                note: a.note,
                actor: a.created_by ? emails.get(a.created_by) ?? null : null
              })),
            recordings: activities
              .filter((a) => a.type === "call_recording")
              .map((a) => ({
                at: toIstIso(a.created_at),
                note: a.note,
                call_type: a.outcome,
                link_type: fathomLinkTypeFromText(a.note)
              })),
            dashboard_url: dealDashboardUrl(lead.id)
          }
        },
        compactLead(lead).deal.line || `${lead.name || lead.email} deal`
      );
    })
  );

  server.registerTool(
    "get_pipeline_summary",
    {
      title: "Pipeline summary",
      description:
        "Manager view from the shared Home definitions: leads, contacted, qualified, calls booked, showups, qualified showups, won, revenue, conversion rates, monthly goal ring, plus overdue follow-ups and deals with no next step. range: today / 7d / 30d / month / custom.",
      inputSchema: z.object({
        range: z.enum(["today", "7d", "30d", "month", "custom"]),
        from: z.string().optional().describe("Required when range=custom (YYYY-MM-DD IST)"),
        to: z.string().optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    wrap("get_pipeline_summary", async ({ range, from, to, org_slug }) => {
      const org = await mcpReadOrg(org_slug);
      const today = todayISTDateString();
      let fromISO: string;
      let toISO: string;
      if (range === "custom") {
        if (!from || !to) throw new McpToolError("custom range needs from and to (YYYY-MM-DD).");
        fromISO = from;
        toISO = to;
      } else {
        const mapped: HomeRangeId = range;
        ({ fromISO, toISO } = rangeToFromTo(mapped, today));
      }
      const [homeLeads, orgRow, openDeals] = await Promise.all([
        listHomeLeads(org.orgId),
        getOrganizationById(org.orgId),
        listLeads(
          listFiltersForDeals({
            orgId: org.orgId,
            actorUserId: null,
            view: {
              tabId: "open",
              owner: null,
              stages: [],
              search: "",
              sort: "due",
              metric: null,
              fromISO: null,
              toISO: null,
              customFilter: null
            }
          })
        )
      ]);
      const counts = countKpis(homeLeads, fromISO, toISO);
      const show = showRateForScheduledCalls(homeLeads, fromISO, toISO);
      const won = wonRevenue(homeLeads, fromISO, toISO);
      const metrics = computeDealMetrics(openDeals, []);
      const monthStart = `${today.slice(0, 7)}-01`;
      const monthWon = wonRevenue(homeLeads, monthStart, today);
      const target = orgRow?.monthly_target?.value ?? null;
      return mcpResult(
        {
          range: { from: fromISO, to: toISO },
          counts,
          revenue_inr: won.revenue,
          revenue_label: formatInr(won.revenue),
          rates: {
            contacted_of_leads: pct(counts.contacted, counts.leads),
            qualified_of_contacted: pct(counts.qualified, counts.contacted),
            booked_of_leads: pct(counts.calls_booked, counts.leads),
            show_of_booked: pct(show.showed, show.marked),
            won_of_qualified_showups: pct(counts.deals_closed, counts.qualified_showups)
          },
          show_rate: {
            showed: show.showed,
            no_show: show.noShow,
            unmarked_past_calls: show.unmarkedPast,
            rate: pct(show.showed, show.marked)
          },
          goal:
            target == null
              ? null
              : {
                  month: today.slice(0, 7),
                  target_inr: target,
                  won_inr: monthWon.revenue,
                  target_label: formatInr(target),
                  won_label: formatInr(monthWon.revenue)
                },
          leaks: {
            overdue_follow_ups: metrics.overdue,
            deals_without_next_step: metrics.needsNextStep
          }
        },
        `${counts.leads} leads · ${counts.calls_booked} booked · ${counts.showups} showed · ${counts.deals_closed} won ${formatInr(won.revenue)}`
      );
    })
  );

  server.registerTool(
    "get_setter_activity",
    {
      title: "Setter activity",
      description:
        "Dials, connects (booked on the call), no-answer, unqualified and follow-ups per setter for an IST day. Same function as Insights → Calling Activity.",
      inputSchema: z.object({
        date: z.string().optional().describe("IST day YYYY-MM-DD, default today"),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: true, idempotentHint: true }
    },
    wrap("get_setter_activity", async ({ date, org_slug }) => {
      const org = await mcpReadOrg(org_slug);
      const day = date || todayISTDateString();
      const report = await getSetterActivityReport(org.orgId, day, day);
      return mcpResult(
        {
          date: day,
          org: report.orgTotals,
          setters: report.users.map((u) => ({
            user_id: u.userId,
            label: u.label,
            dials: u.dials,
            booked: u.callsBooked,
            no_answer: u.noAnswer,
            unqualified: u.unqualified,
            follow_ups: u.followUp
          }))
        },
        `${report.orgTotals.dials} dials · ${report.orgTotals.callsBooked} booked on ${day}`
      );
    })
  );

  // --- setter writes ---
  server.registerTool(
    "log_call_attempt",
    {
      title: "Log call attempt",
      description:
        "Log a setter dial. outcome: no_answer automatically schedules the next touchpoint per the cadence (and the 3rd no-answer marks the lead dead); follow_up_needed (requires follow_up_at); qualified (qualify + book — pass scheduled_for); not_qualified. Response includes next_follow_up_at.",
      inputSchema: z.object({
        lead_id: leadId,
        outcome: z.enum(LOG_CALL_OUTCOMES),
        note,
        follow_up_at: z.string().optional().describe("ISO datetime, required for follow_up_needed"),
        scheduled_for: z
          .string()
          .optional()
          .describe("ISO datetime for the booked call when outcome is qualified"),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: false }
    },
    wrap("log_call_attempt", async ({ lead_id, outcome, note: n, follow_up_at, scheduled_for, org_slug }) => {
      const res = await mcpLifecycleWrite(
        "log_call_attempt",
        lead_id,
        "log_call_attempt",
        {
          outcome,
          note: n,
          followUpAt: follow_up_at ? parseToolDateTime(follow_up_at) : null,
          scheduledFor: scheduled_for ? parseToolDateTime(scheduled_for) : null
        },
        org_slug
      );
      return mcpWriteResult(
        res,
        { next_follow_up_at: res.state.next_follow_up_at },
        `Logged ${outcome} for ${res.state.name || lead_id}.`
      );
    })
  );

  server.registerTool(
    "qualify_lead",
    {
      title: "Qualify lead",
      description: "Mark the setter decision as qualified. Does not book a call — use book_call or log_call_attempt(qualified) for that.",
      inputSchema: z.object({ lead_id: leadId, note, org_slug: orgSlug }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("qualify_lead", async ({ lead_id, note: n, org_slug }) => {
      const res = await mcpLifecycleWrite("qualify_lead", lead_id, "qualify", { note: n }, org_slug);
      return mcpWriteResult(res, {}, `Qualified ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "disqualify_lead",
    {
      title: "Disqualify lead",
      description: "Setter decided not qualified: marks the lead dead with reason not_qualified.",
      inputSchema: z.object({
        lead_id: leadId,
        reason: z.string().optional(),
        note,
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }
    },
    wrap("disqualify_lead", async ({ lead_id, note: n, org_slug }) => {
      const res = await mcpLifecycleWrite(
        "disqualify_lead",
        lead_id,
        "disqualify",
        { note: n },
        org_slug
      );
      return mcpWriteResult(res, {}, `Disqualified ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "book_call",
    {
      title: "Book call",
      description:
        "Book a call on a contacted lead. Guardrail: log a call attempt first (same as the UI: 'Log a call attempt before booking a call').",
      inputSchema: z.object({
        lead_id: leadId,
        scheduled_for: z.string().describe("ISO datetime"),
        note,
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("book_call", async ({ lead_id, scheduled_for, note: n, org_slug }) => {
      const res = await mcpLifecycleWrite(
        "book_call",
        lead_id,
        "book_call",
        { scheduledFor: parseToolDateTime(scheduled_for), note: n },
        org_slug
      );
      return mcpWriteResult(res, {}, `Booked ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "reschedule_call",
    {
      title: "Reschedule call",
      description: "Move an already-booked call to a new time. Dashboard-only; does not call cal.com.",
      inputSchema: z.object({
        lead_id: leadId,
        scheduled_for: z.string().describe("ISO datetime"),
        note,
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("reschedule_call", async ({ lead_id, scheduled_for, note: n, org_slug }) => {
      const res = await mcpLifecycleWrite(
        "reschedule_call",
        lead_id,
        "reschedule_call",
        { scheduledFor: parseToolDateTime(scheduled_for), note: n },
        org_slug
      );
      return mcpWriteResult(res, {}, `Rescheduled ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "cancel_booking",
    {
      title: "Cancel booking",
      description:
        "Cancel a booked call on the dashboard only (no cal.com). Reasons: not_qualified, unreachable (needs follow_up_at), logged_by_mistake, duplicate, lead_cancelled, other (needs a note).",
      inputSchema: z.object({
        lead_id: leadId,
        reason: z.enum([
          "not_qualified",
          "unreachable",
          "logged_by_mistake",
          "duplicate",
          "duplicate_booking",
          "lead_cancelled",
          "other"
        ]),
        note,
        follow_up_at: z.string().optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }
    },
    wrap("cancel_booking", async ({ lead_id, reason, note: n, follow_up_at, org_slug }) => {
      const res = await mcpLifecycleWrite(
        "cancel_booking",
        lead_id,
        "cancel_booking",
        {
          reason: mapCancelReason(reason),
          note: n,
          followUpAt: follow_up_at ? parseToolDateTime(follow_up_at) : null
        },
        org_slug
      );
      return mcpWriteResult(res, {}, `Cancelled booking for ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "set_follow_up",
    {
      title: "Set follow-up",
      description: "Set the next_action_at follow-up time on a pre-call lead.",
      inputSchema: z.object({
        lead_id: leadId,
        at: z.string().describe("ISO datetime"),
        note,
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("set_follow_up", async ({ lead_id, at, note: n, org_slug }) => {
      const res = await mcpLifecycleWrite(
        "set_follow_up",
        lead_id,
        "set_follow_up",
        { followUpAt: parseToolDateTime(at), note: n },
        org_slug
      );
      return mcpWriteResult(res, {}, `Follow-up set for ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "add_note",
    {
      title: "Add note",
      description: "Add a timeline note without changing stage or deal fields.",
      inputSchema: z.object({
        lead_id: leadId,
        note: z.string().min(1),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: false }
    },
    wrap("add_note", async ({ lead_id, note: n, org_slug }) => {
      const res = await mcpNoteWrite("add_note", lead_id, n, org_slug);
      return mcpWriteResult(res, {}, `Noted on ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "revive_lead",
    {
      title: "Revive lead",
      description: "Bring a dead lead back to the queue.",
      inputSchema: z.object({ lead_id: leadId, note, org_slug: orgSlug }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("revive_lead", async ({ lead_id, note: n, org_slug }) => {
      const res = await mcpLifecycleWrite("revive_lead", lead_id, "revive", { note: n }, org_slug);
      return mcpWriteResult(res, {}, `Revived ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "mark_dead",
    {
      title: "Mark dead",
      description: "Mark a lead dead. Optional reason: not_qualified, no_show, no_answer, not_interested, other.",
      inputSchema: z.object({
        lead_id: leadId,
        reason: z.enum(DEAD_REASON_CODES).optional(),
        note,
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }
    },
    wrap("mark_dead", async ({ lead_id, reason, note: n, org_slug }) => {
      const res = await mcpLifecycleWrite(
        "mark_dead",
        lead_id,
        "mark_dead",
        { deadReason: reason, note: n },
        org_slug
      );
      return mcpWriteResult(res, {}, `Marked ${res.state.name || lead_id} dead.`);
    })
  );

  server.registerTool(
    "mark_showed",
    {
      title: "Mark showed",
      description:
        "Call happened — the lead showed up. Hard block if not booked. Creates/opens the deal and sets you as owner when none is set.",
      inputSchema: z.object({ lead_id: leadId, note, org_slug: orgSlug }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("mark_showed", async ({ lead_id, note: n, org_slug }) => {
      const res = await mcpLifecycleWrite(
        "mark_showed",
        lead_id,
        "mark_showed",
        { note: n },
        org_slug
      );
      return mcpWriteResult(res, {}, `Showed: ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "mark_no_show",
    {
      title: "Mark no-show",
      description: "Booked call, lead did not show. Marks the lead dead with reason no_show.",
      inputSchema: z.object({ lead_id: leadId, note, org_slug: orgSlug }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }
    },
    wrap("mark_no_show", async ({ lead_id, note: n, org_slug }) => {
      const res = await mcpLifecycleWrite(
        "mark_no_show",
        lead_id,
        "mark_no_show",
        { note: n },
        org_slug
      );
      return mcpWriteResult(res, {}, `No-show: ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "post_call_update",
    {
      title: "Post-call update",
      description:
        "What a closer does right after a call, in one step. showed=false runs mark_no_show and ignores the rest. showed=true: mark_showed, optional Fathom URL, optional qualify/disqualify, then won / lost (reason required) / or a deal follow-up (next_step + next_step_at required). Stops on the first failed step and reports what succeeded.",
      inputSchema: z.object({
        lead_id: leadId,
        showed: z.boolean(),
        fathom_url: z.string().optional(),
        summary: z.string().optional(),
        qualified: z.boolean().optional(),
        deal_stage: z
          .enum(["showed_up", "follow_up_call_booked", "awaiting_lead_response", "proposal_sent", "contract_shared", "awaiting_payment"])
          .optional(),
        next_step: z.string().optional(),
        next_step_at: z.string().optional(),
        deal_value: z.number().optional(),
        outcome: z.enum(["won", "lost"]).optional(),
        lost_reason: z.enum(LOST_REASONS).optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: false }
    },
    wrap("post_call_update", async (args) => {
      const res = await runPostCallUpdate(args);
      return mcpWriteResult(
        res,
        { succeeded: res.succeeded, showed: res.showed },
        res.summary
      );
    })
  );

  server.registerTool(
    "log_deal_follow_up",
    {
      title: "Log deal follow-up",
      description:
        "Core deal rule: log what happened and set the next step + when. outcome: spoke / no_answer / sent_proposal / payment_link_sent / rescheduled_call / other. next_step and next_step_at are required.",
      inputSchema: z.object({
        lead_id: leadId,
        outcome: z.enum(DEAL_FOLLOW_UP_OUTCOMES),
        note,
        next_step: z.string().min(1),
        next_step_at: z.string(),
        stage: z
          .enum(["showed_up", ...DEAL_STAGES, "proposal_sent"])
          .optional(),
        confirm_past: z.boolean().optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: false }
    },
    wrap("log_deal_follow_up", async ({ lead_id, outcome, note: n, next_step, next_step_at, stage, confirm_past, org_slug }) => {
      const res = await mcpDealWrite(
        "log_deal_follow_up",
        lead_id,
        "log_follow_up",
        {
          outcome,
          note: n,
          next_step,
          next_action_at: parseToolDateTime(next_step_at),
          stage: mapDealStage(stage) ?? undefined,
          confirmPast: confirm_past === true
        },
        org_slug
      );
      return mcpWriteResult(res, {}, `Follow-up logged for ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "set_next_step",
    {
      title: "Set next step",
      description: "Set what to do next and when on an open deal, without logging a follow-up outcome.",
      inputSchema: z.object({
        lead_id: leadId,
        next_step: z.string().min(1),
        next_step_at: z.string(),
        confirm_past: z.boolean().optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("set_next_step", async ({ lead_id, next_step, next_step_at, confirm_past, org_slug }) => {
      const res = await mcpDealWrite(
        "set_next_step",
        lead_id,
        "set_next_step",
        {
          next_step,
          next_action_at: parseToolDateTime(next_step_at),
          confirmPast: confirm_past === true
        },
        org_slug
      );
      return mcpWriteResult(res, {}, `Next step set for ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "change_deal_stage",
    {
      title: "Change deal stage",
      description:
        "Move an open deal: showed_up, follow_up_call_booked, awaiting_lead_response, proposal_sent (contract_shared), awaiting_payment.",
      inputSchema: z.object({
        lead_id: leadId,
        stage: z.enum(["showed_up", ...DEAL_STAGES, "proposal_sent"]),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("change_deal_stage", async ({ lead_id, stage, org_slug }) => {
      const res = await mcpDealWrite(
        "change_deal_stage",
        lead_id,
        "change_stage",
        { stage: mapDealStage(stage) ?? null },
        org_slug
      );
      return mcpWriteResult(res, {}, `Stage updated for ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "assign_deal_owner",
    {
      title: "Assign deal owner",
      description: "Assign the closer. owner is a member email or 'me'. Must already be an org member.",
      inputSchema: z.object({
        lead_id: leadId,
        owner: z.string().min(1).describe("Member email or me"),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("assign_deal_owner", async ({ lead_id, owner, org_slug }) => {
      const org = await mcpReadOrg(org_slug);
      const ownerId = await ownerIdFrom(org.orgId, owner);
      const res = await mcpDealWrite(
        "assign_deal_owner",
        lead_id,
        "assign_owner",
        { ownerId },
        org_slug
      );
      return mcpWriteResult(res, {}, `Owner set on ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "set_deal_value",
    {
      title: "Set deal value",
      description: "Set the deal value in INR (major units, not paise).",
      inputSchema: z.object({
        lead_id: leadId,
        value_inr: z.number().nonnegative(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("set_deal_value", async ({ lead_id, value_inr, org_slug }) => {
      const res = await mcpDealWrite(
        "set_deal_value",
        lead_id,
        "set_value",
        { value: value_inr },
        org_slug
      );
      return mcpWriteResult(res, {}, `Value ${formatInr(value_inr)} on ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "mark_deal_won",
    {
      title: "Mark deal won",
      description: "Close the deal as won. Pass the value in INR. Optional closed_on ISO datetime.",
      inputSchema: z.object({
        lead_id: leadId,
        value_inr: z.number().nonnegative(),
        closed_on: z.string().optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("mark_deal_won", async ({ lead_id, value_inr, closed_on, org_slug }) => {
      const res = await mcpDealWrite(
        "mark_deal_won",
        lead_id,
        "mark_won",
        { value: value_inr, closedAt: closed_on ? parseToolDateTime(closed_on) : undefined },
        org_slug
      );
      return mcpWriteResult(res, {}, `Won ${res.state.name || lead_id} · ${formatInr(value_inr)}.`);
    })
  );

  server.registerTool(
    "mark_deal_lost",
    {
      title: "Mark deal lost",
      description:
        "Close the deal as lost. reason: price / timing / not_a_fit / ghosted / chose_someone_else / other.",
      inputSchema: z.object({
        lead_id: leadId,
        reason: z.string().optional().describe(LOST_REASON_REQUIRED_DETAIL),
        note,
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }
    },
    wrap("mark_deal_lost", async ({ lead_id, reason, note: n, org_slug }) => {
      if (!isLostReason(reason)) throw new McpToolError(LOST_REASON_REQUIRED_DETAIL);
      const res = await mcpDealWrite(
        "mark_deal_lost",
        lead_id,
        "mark_lost",
        { lostReason: reason as LostReason, note: n },
        org_slug
      );
      return mcpWriteResult(res, {}, `Lost ${res.state.name || lead_id} (${reason}).`);
    })
  );

  server.registerTool(
    "reopen_deal",
    {
      title: "Reopen deal",
      description: "Reopen a won or lost deal. Requires a note plus next_step and next_step_at.",
      inputSchema: z.object({
        lead_id: leadId,
        note: z.string().min(1),
        next_step: z.string().min(1),
        next_step_at: z.string(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("reopen_deal", async ({ lead_id, note: n, next_step, next_step_at, org_slug }) => {
      const res = await mcpDealWrite(
        "reopen_deal",
        lead_id,
        "reopen",
        { note: n, next_step, next_action_at: parseToolDateTime(next_step_at), confirmPast: true },
        org_slug
      );
      return mcpWriteResult(res, {}, `Reopened ${res.state.name || lead_id}.`);
    })
  );

  server.registerTool(
    "attach_call_recording",
    {
      title: "Attach Fathom recording",
      description:
        "Save a Fathom recording URL on the lead (latest URL) and keep the full per-call history as activity rows. Accepts https://fathom.video/share/<token> (public) and https://fathom.video/calls/<id> (team-only; needs a Fathom login). www. variants work. call_type: discovery / follow_up / closing / other. Response includes link_type: share | team.",
      inputSchema: z.object({
        lead_id: leadId,
        fathom_url: z.string().url(),
        call_type: z.enum(CALL_RECORDING_TYPES),
        summary: z.string().optional(),
        org_slug: orgSlug
      }),
      annotations: { readOnlyHint: false, idempotentHint: true }
    },
    wrap("attach_call_recording", async ({ lead_id, fathom_url, call_type, summary, org_slug }) => {
      const res = await mcpRecordingWrite(
        "attach_call_recording",
        lead_id,
        { fathomUrl: fathom_url, callType: call_type, summary },
        org_slug
      );
      return mcpWriteResult(
        res,
        { link_type: fathomLinkTypeFromText(fathom_url) },
        `Recording attached for ${res.state.name || lead_id}.`
      );
    })
  );
}
