import { describe, expect, it } from "vitest";
import { parseToolDateTime, toIstIso } from "@/lib/mcp/iso";

describe("parseToolDateTime", () => {
  it("treats naive ISO as IST", () => {
    const utc = parseToolDateTime("2026-12-19T16:00:00");
    expect(utc).toBe("2026-12-19T10:30:00.000Z");
  });

  it("keeps an explicit offset", () => {
    expect(parseToolDateTime("2026-12-19T16:00:00+05:30")).toBe("2026-12-19T10:30:00.000Z");
  });
});

describe("toIstIso", () => {
  it("renders +05:30", () => {
    expect(toIstIso("2026-12-19T10:30:00.000Z")).toBe("2026-12-19T16:00:00+05:30");
  });

  it("round-trips a 16:00 IST booking through parse + serialize", () => {
    const utc = parseToolDateTime("2026-12-19T16:00:00");
    expect(utc).toBe("2026-12-19T10:30:00.000Z");
    expect(toIstIso(utc)).toBe("2026-12-19T16:00:00+05:30");
  });
});
