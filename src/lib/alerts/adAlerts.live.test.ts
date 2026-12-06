import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { describe, expect, it } from "vitest";

loadEnv({ path: resolve(process.cwd(), ".env.local") });
loadEnv({ path: resolve(process.cwd(), ".env") });

const hasLive =
  process.env.LIVE_DB === "1" &&
  Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY &&
      process.env.META_ACCESS_TOKEN
  );

/** Sheets JSON is loaded reliably via `npx tsx scripts/ad-alerts.ts --dry-run`, not vitest. */
const runVitestDry =
  hasLive && process.env.AD_ALERTS_LIVE_DRY === "1";

describe.skipIf(!runVitestDry)("ad alerts live dry-run", () => {
  it("prints every account status, balance, 7-day burn, and rule result", async () => {
    const { fromMinorUnits, remainingBalanceMajor } = await import("@/lib/alerts/adSpend");
    const { printAdAlertDryRun, runAdAlerts } = await import("@/lib/alerts/runAdAlerts");
    const zero = await runAdAlerts({
      rule: "zero",
      dryRun: true,
      skipQuietCheck: true
    });
    const balance = await runAdAlerts({
      rule: "balance",
      dryRun: true,
      skipQuietCheck: true
    });
    console.log("ZERO\n" + printAdAlertDryRun(zero));
    console.log("BALANCE\n" + printAdAlertDryRun(balance));
    expect(zero.dryRun).toBe(true);
    expect(balance.dryRun).toBe(true);
    expect(zero.posted).toBe(false);
    expect(balance.posted).toBe(false);
    expect(zero.accountCount).toBeGreaterThan(0);

    const sample = balance.diagnostics.find(
      (d) => typeof d.remaining === "number" && (d.remaining as number) > 0
    );
    if (sample) {
      console.log(
        JSON.stringify(
          {
            balanceCheck: {
              actId: sample.actId,
              remainingMajor: sample.remaining,
              note: "Meta balance/amount_spent/spend_cap ÷100 (minor units). Insights spend is major units."
            }
          },
          null,
          2
        )
      );
      expect(fromMinorUnits(100)).toBe(1);
      expect(typeof remainingBalanceMajor).toBe("function");
    }
  }, 120_000);
});

const canPost =
  hasLive &&
  process.env.POST_AD_ALERT === "1" &&
  Boolean(process.env.SLACK_AD_ALERTS_WEBHOOK_URL);

describe.skipIf(!canPost)("ad alerts one-off Slack post", () => {
  it("posts one test message to the ad-alerts channel without writing alerts", async () => {
    const { sendAlert } = await import("@/lib/alerts/channels");
    await sendAlert({
      text: "🧪 Test: ad spend alerts channel is wired. This is not a real spend alert.",
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "🧪 *Test:* ad spend alerts channel is wired. This is not a real spend alert."
          }
        }
      ]
    });
    console.log(JSON.stringify({ posted: true, recorded: false }));
  });
});
