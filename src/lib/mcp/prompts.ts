import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerMcpPrompts(server: McpServer): void {
  server.registerPrompt(
    "daily_sales_plan",
    {
      title: "Daily sales plan",
      description:
        "Build a prioritised setter/closer plan for today from the work queue, upcoming calls, and your deals.",
      argsSchema: z.object({
        org_slug: z.string().optional().describe("Org slug if you belong to more than one org")
      })
    },
    ({ org_slug }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              "Build today's sales plan.",
              org_slug ? `Use org_slug=${org_slug} on every tool.` : "",
              "1. Call list_work_queue with view=new.",
              "2. Call list_work_queue with view=follow_ups_due.",
              "3. Call list_upcoming_calls (default today + tomorrow).",
              "4. Call list_deals with group=overdue and owner=me, then again with group=today and owner=me.",
              "Produce a short prioritised plan: who to dial first, which follow-ups are overdue, which calls to prep, which deals need a next step. Do not write anything yet — plan only."
            ]
              .filter(Boolean)
              .join("\n")
          }
        }
      ]
    })
  );

  server.registerPrompt(
    "post_call_debrief",
    {
      title: "Post-call debrief",
      description:
        "Read the lead (and Fathom URL if given), draft a summary + next step, and wait for confirmation before post_call_update.",
      argsSchema: z.object({
        lead_id: z.string().describe("Lead UUID"),
        fathom_url: z.string().optional().describe("Fathom share URL"),
        org_slug: z.string().optional()
      })
    },
    ({ lead_id, fathom_url, org_slug }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              `Debrief the call for lead_id=${lead_id}.`,
              org_slug ? `Use org_slug=${org_slug}.` : "",
              "1. Call get_lead.",
              fathom_url
                ? `2. The Fathom share link is ${fathom_url}. There is no in-app transcript tool — if you have a Fathom connector, use it; otherwise draft from get_lead and this URL.`
                : "2. No Fathom URL was provided. Draft from get_lead only.",
              "3. Draft: showed yes/no, 3-line summary, suggested next_step + next_step_at (ISO), deal stage, and whether to mark won/lost.",
              "4. Show the draft and ask the user to confirm. Only then call post_call_update. Never write before they confirm."
            ]
              .filter(Boolean)
              .join("\n")
          }
        }
      ]
    })
  );

  server.registerPrompt(
    "pipeline_review",
    {
      title: "Pipeline review",
      description:
        "Highlight leaks: never-called leads, low show rate, deals without next steps, overdue follow-ups.",
      argsSchema: z.object({
        org_slug: z.string().optional()
      })
    },
    ({ org_slug }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: [
              "Run a pipeline review.",
              org_slug ? `Use org_slug=${org_slug}.` : "",
              "1. Call get_pipeline_summary with range=7d.",
              "2. Call list_deals with group=needs_next_step.",
              "3. Call list_deals with group=overdue.",
              "4. Call list_work_queue with view=new (never contacted).",
              "Highlight leaks: never-called leads, show rate, deals with no next step, overdue follow-ups. Do not write unless the user asks."
            ]
              .filter(Boolean)
              .join("\n")
          }
        }
      ]
    })
  );
}
