import { NextRequest, NextResponse } from "next/server";
import {
  AD_ALERTS_BALANCE_JOB,
  printAdAlertDryRun,
  runAdAlerts
} from "@/lib/alerts/runAdAlerts";
import { logCronRun } from "@/lib/db/cron_runs";
import { assertCronSecret } from "@/lib/utils/cronAuth";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * 09:00 / 12:00 / 15:00 / 18:00 / 21:00 IST low-balance
 * (vercel.json "30 3,6,9,12,15 * * *" UTC).
 * `?dry_run=1` inspects without posting or writing alerts.
 */
export async function GET(req: NextRequest) {
  try {
    assertCronSecret(req);
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dryRun = req.nextUrl.searchParams.get("dry_run") === "1";
  const dateISO = req.nextUrl.searchParams.get("date")?.trim() || undefined;

  try {
    const result = await runAdAlerts({ rule: "balance", todayISO: dateISO, dryRun });
    if (dryRun) {
      return NextResponse.json({ ok: true, dryRun: true, result, text: printAdAlertDryRun(result) });
    }
    if (result.skipped) {
      await logCronRun({
        job: AD_ALERTS_BALANCE_JOB,
        status: "success",
        rows_upserted: 0,
        error: `skipped: ${result.skipped}`
      });
      return NextResponse.json({ ok: true, skipped: result.skipped });
    }
    await logCronRun({
      job: AD_ALERTS_BALANCE_JOB,
      status: "success",
      rows_upserted: result.message ? 1 : 0,
      error: null
    });
    return NextResponse.json({ ok: true, posted: result.posted });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!dryRun) {
      await logCronRun({
        job: AD_ALERTS_BALANCE_JOB,
        status: "error",
        rows_upserted: null,
        error: msg
      });
    }
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
