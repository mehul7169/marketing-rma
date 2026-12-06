#!/usr/bin/env node
/**
 * Ad spend alerts (zero spend / low balance).
 *
 *   npx tsx scripts/ad-alerts.ts --rule=zero|balance [--date=YYYY-MM-DD] [--dry-run]
 *
 * Loads .env.local then .env before importing app modules.
 * Dry run never writes to alerts and never posts.
 */

import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";

loadEnv({ path: resolve(process.cwd(), ".env.local") });
loadEnv({ path: resolve(process.cwd(), ".env") });

type Cli = {
  rule: "zero" | "balance";
  dateISO: string | null;
  dryRun: boolean;
};

function parseArgs(argv: string[]): Cli {
  let rule: "zero" | "balance" | null = null;
  let dateISO: string | null = null;
  let dryRun = false;
  for (const arg of argv) {
    if (arg === "--dry-run" || arg === "--dry_run") dryRun = true;
    else if (arg.startsWith("--rule=")) {
      const v = arg.slice("--rule=".length).trim();
      if (v === "zero" || v === "balance") rule = v;
    } else if (arg.startsWith("--date=")) {
      dateISO = arg.slice("--date=".length).trim() || null;
    }
  }
  if (!rule) {
    throw new Error("Usage: npx tsx scripts/ad-alerts.ts --rule=zero|balance [--date=YYYY-MM-DD] [--dry-run]");
  }
  return { rule, dateISO, dryRun };
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  const { printAdAlertDryRun, runAdAlerts } = await import("../src/lib/alerts/runAdAlerts");
  const result = await runAdAlerts({
    rule: cli.rule,
    todayISO: cli.dateISO ?? undefined,
    dryRun: cli.dryRun
  });
  console.log(printAdAlertDryRun(result));
  if (result.skipped) process.exit(0);
  if (!cli.dryRun && result.message && !result.posted) process.exit(1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
