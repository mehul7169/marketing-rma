import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const logCronRun = vi.fn();
const runAdAlerts = vi.fn();

vi.mock("@/lib/db/cron_runs", () => ({
  logCronRun: (...a: unknown[]) => logCronRun(...a)
}));
vi.mock("@/lib/alerts/runAdAlerts", () => ({
  AD_ALERTS_ZERO_JOB: "ad-alerts-zero",
  printAdAlertDryRun: () => "dry",
  runAdAlerts: (...a: unknown[]) => runAdAlerts(...a)
}));
vi.mock("@/lib/utils/cronAuth", () => ({
  assertCronSecret: () => undefined
}));

import { GET } from "@/app/api/cron/ad-alerts-zero/route";

function req(path: string) {
  return new NextRequest(`http://localhost${path}`, {
    headers: { authorization: "Bearer secret" }
  });
}

describe("GET /api/cron/ad-alerts-zero", () => {
  beforeEach(() => {
    logCronRun.mockReset();
    runAdAlerts.mockReset();
  });

  it("logs skipped: no webhook configured as success", async () => {
    runAdAlerts.mockResolvedValue({
      skipped: "no webhook configured",
      posted: false,
      message: null,
      pruned: 0
    });
    const res = await GET(req("/api/cron/ad-alerts-zero"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, skipped: "no webhook configured" });
    expect(logCronRun).toHaveBeenCalledWith({
      job: "ad-alerts-zero",
      status: "success",
      rows_upserted: 0,
      error: "skipped: no webhook configured"
    });
  });
});
