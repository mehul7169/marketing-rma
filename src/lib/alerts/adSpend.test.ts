import { describe, expect, it } from "vitest";
import { addDaysISO } from "@/lib/utils/date";
import {
  buildLowBalanceMessage,
  buildZeroSpendMessage,
  dailyBurn,
  daysLeft,
  fromMinorUnits,
  inLowBalanceScope,
  lowBalanceLevel,
  remainingBalanceMajor,
  shouldAlertZeroSpend,
  zeroSpendReason,
  type AccountStatusSnapshot,
  type LowBalanceLine
} from "@/lib/alerts/adSpend";
import { isQuietHours } from "@/lib/alerts/quietHours";

function snap(over: Partial<AccountStatusSnapshot> = {}): AccountStatusSnapshot {
  return {
    actId: "act_1",
    name: "Vaidehi Ads",
    account_status: 1,
    disable_reason: 0,
    currency: "INR",
    balance: 50_000,
    amount_spent: 10_000,
    spend_cap: 0,
    is_prepay_account: true,
    days: [],
    error: null,
    code: null,
    isPermission: false,
    ...over
  };
}

const yesterday = "2026-11-25";

function spendDays(pairs: Array<[string, number]>) {
  return pairs.map(([dateISO, spend]) => ({ dateISO, spend, currency: "INR" as string | null }));
}

describe("zero-spend vs never-active", () => {
  it("alerts when yesterday is 0 and at least 2 of the previous 7 days spent", () => {
    const days = spendDays([
      [yesterday, 0],
      [addDaysISO(yesterday, -1), 100],
      [addDaysISO(yesterday, -3), 80]
    ]);
    expect(shouldAlertZeroSpend(snap({ days }), yesterday)).toBe(true);
  });

  it("does not alert a never-active account (0 or 1 spending day in the prior 7)", () => {
    expect(
      shouldAlertZeroSpend(
        snap({ days: spendDays([[yesterday, 0], [addDaysISO(yesterday, -2), 50]]) }),
        yesterday
      )
    ).toBe(false);
    expect(shouldAlertZeroSpend(snap({ days: spendDays([[yesterday, 0]]) }), yesterday)).toBe(
      false
    );
  });

  it("does not treat permission errors as zero spend", () => {
    expect(
      shouldAlertZeroSpend(
        snap({
          isPermission: true,
          code: 190,
          error: "(#190)",
          days: spendDays([
            [yesterday, 0],
            [addDaysISO(yesterday, -1), 10],
            [addDaysISO(yesterday, -2), 10]
          ])
        }),
        yesterday
      )
    ).toBe(false);
  });
});

describe("zero-spend reason mapping", () => {
  it("maps inactive status, prepaid empty, cap, then generic", () => {
    expect(
      zeroSpendReason(snap({ account_status: 2, disable_reason: 3 }))
    ).toBe("Disabled — Payment risk");
    expect(zeroSpendReason(snap({ is_prepay_account: true, balance: 40 }))).toBe(
      "Prepaid balance exhausted"
    );
    expect(
      zeroSpendReason(
        snap({ is_prepay_account: false, spend_cap: 10_000, amount_spent: 10_000 })
      )
    ).toBe("Spending limit reached");
    expect(
      zeroSpendReason(snap({ is_prepay_account: false, spend_cap: 0, account_status: 1 }))
    ).toBe("No delivery — check campaigns / payment method");
  });
});

describe("paise conversion and days left", () => {
  it("divides Meta money fields by 100", () => {
    expect(fromMinorUnits(23762)).toBe(237.62);
    expect(fromMinorUnits(150_000)).toBe(1500);
  });

  it("uses prepaid remaining and spend-cap remaining, whichever is tighter", () => {
    expect(
      remainingBalanceMajor(
        snap({ is_prepay_account: true, balance: 20_000, spend_cap: 0 })
      )
    ).toBe(200);
    expect(
      remainingBalanceMajor(
        snap({
          is_prepay_account: false,
          spend_cap: 100_000,
          amount_spent: 40_000
        })
      )
    ).toBe(600);
  });

  it("averages only days with spend > 0", () => {
    const days = spendDays([
      ["2026-11-25", 100],
      ["2026-11-24", 0],
      ["2026-11-23", 50]
    ]);
    expect(dailyBurn(days, "2026-11-25")).toBe(75);
    expect(daysLeft(150, 75)).toBe(2);
  });

  it("classifies warning vs urgent", () => {
    expect(lowBalanceLevel(1.4)).toBe("warning");
    expect(lowBalanceLevel(0.4)).toBe("urgent");
    expect(lowBalanceLevel(1.5)).toBeNull();
  });

  it("scopes prepaid-with-balance and spend-cap accounts", () => {
    expect(inLowBalanceScope(snap({ is_prepay_account: true, balance: 500 }))).toBe(true);
    expect(inLowBalanceScope(snap({ is_prepay_account: true, balance: 0 }))).toBe(false);
    expect(
      inLowBalanceScope(
        snap({ is_prepay_account: false, spend_cap: 50_000, amount_spent: 10_000 })
      )
    ).toBe(true);
  });
});

describe("single-message batching", () => {
  it("builds one zero-spend message with every account line", () => {
    const msg = buildZeroSpendMessage({
      yesterdayISO: "2026-11-26",
      lines: [
        {
          actId: "act_1",
          numericId: "1",
          clientName: "Vaidehi",
          accountName: "Vaidehi Ads",
          reason: "Prepaid balance exhausted"
        },
        {
          actId: "act_2",
          numericId: "2",
          clientName: "Faraz",
          accountName: "Faraz Ads",
          reason: "No delivery — check campaigns / payment method"
        }
      ],
      recovered: ["Karan"],
      accessProblems: ["Shantanu"]
    });
    expect(msg?.text).toContain("₹0 spend yesterday (Thu 26 Nov)");
    const body = JSON.stringify(msg?.blocks);
    expect(body).toContain("Vaidehi");
    expect(body).toContain("Faraz");
    expect(body).toContain("✅ Back running: Karan");
    expect(body).toContain("Access problems: Shantanu");
    expect(body).toContain("adsmanager.facebook.com/adsmanager/manage/campaigns?act=1");
  });

  it("prefixes urgent low-balance lines and keeps one message", () => {
    const lines: LowBalanceLine[] = [
      {
        actId: "act_1",
        numericId: "1",
        clientName: "Vaidehi",
        accountName: "Vaidehi Ads",
        remaining: 400,
        burn: 1000,
        daysLeft: 0.4,
        level: "urgent",
        currency: "INR"
      },
      {
        actId: "act_2",
        numericId: "2",
        clientName: "Faraz",
        accountName: "Faraz Ads",
        remaining: 1200,
        burn: 1000,
        daysLeft: 1.2,
        level: "warning",
        currency: "INR"
      }
    ];
    const msg = buildLowBalanceMessage(lines);
    expect(msg?.text).toBe("🔔 Low balance");
    const body = JSON.stringify(msg?.blocks);
    expect(body).toContain("🚨");
    expect(body).toContain("Vaidehi");
    expect(body).toContain("Faraz");
    expect(body.match(/"type":"header"/g)?.length).toBe(1);
  });
});

describe("quiet hours", () => {
  it("is quiet from 22:00 IST up to but not including 08:00 IST", () => {
    expect(isQuietHours(new Date("2026-12-06T16:30:00.000Z"))).toBe(true); // 22:00 IST
    expect(isQuietHours(new Date("2026-12-06T17:30:00.000Z"))).toBe(true); // 23:00 IST
    expect(isQuietHours(new Date("2026-12-07T02:29:00.000Z"))).toBe(true); // 07:59 IST
    expect(isQuietHours(new Date("2026-12-07T02:30:00.000Z"))).toBe(false); // 08:00 IST
    expect(isQuietHours(new Date("2026-12-07T03:30:00.000Z"))).toBe(false); // 09:00 IST
  });
});
