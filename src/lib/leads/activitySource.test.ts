import { describe, expect, it } from "vitest";
import { noteForActivitySource } from "@/lib/leads/activitySource";

describe("noteForActivitySource", () => {
  it("leaves UI notes unchanged", () => {
    expect(noteForActivitySource("hello", "ui")).toBe("hello");
    expect(noteForActivitySource("  ", "ui")).toBeNull();
  });

  it("does not suffix MCP notes — the via Claude badge is source=mcp", () => {
    expect(noteForActivitySource("hello", "mcp")).toBe("hello");
  });

  it("does not invent a note when empty", () => {
    expect(noteForActivitySource(null, "mcp")).toBeNull();
  });
});
