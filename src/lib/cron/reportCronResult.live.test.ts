import "dotenv/config";
import { describe, expect, it } from "vitest";
import { postSlackWebhook } from "@/lib/slack/notify";
import { cronAlertWebhookUrl, inspectCronFailure } from "@/lib/cron/reportCronResult";

const JOBS = [
  "meta-ads",
  "ga4",
  "wistia",
  "slack-follow-up",
  "daily-summary",
  "deals-digest",
  "adspend-sheet",
  "ad-alerts-zero",
  "ad-alerts-balance"
];

const hasDb =
  process.env.LIVE_DB === "1" &&
  Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);

describe.skipIf(!hasDb)("cron alert live dry-run", () => {
  it("reports which jobs are in a failing streak without posting", async () => {
    const jobs = [];
    for (const job of JOBS) {
      const inspect = await inspectCronFailure(job);
      jobs.push({
        job,
        latest: inspect.latest?.status ?? null,
        streak: inspect.streak,
        failingSince: inspect.failingSince,
        action: inspect.action,
        wouldSend: inspect.wouldSend
      });
    }
    const failing = jobs.filter((j) => j.action === "failure" || j.wouldSend);
    console.log(JSON.stringify({ posted: false, jobs, failing }, null, 2));
    expect(jobs.some((j) => j.job === "meta-ads")).toBe(true);
    expect(JSON.stringify(jobs)).not.toContain("hooks.slack.com");
  }, 30_000);
});

const canPost =
  hasDb &&
  process.env.POST_CRON_ALERT === "1" &&
  Boolean(cronAlertWebhookUrl());

describe.skipIf(!canPost)("cron alert one-off Slack post", () => {
  it("posts one test message to the daily-summary channel without writing alerts", async () => {
    const url = cronAlertWebhookUrl();
    expect(url).toBeTruthy();
    const text =
      "🧪 Test: cron-failure alerts channel is wired. This is not a real job failure.";
    await postSlackWebhook(url!, text, [
      { type: "section", text: { type: "mrkdwn", text } }
    ]);
    console.log(JSON.stringify({ posted: true, recorded: false }));
  });
});
