import { describe, expect, it } from "vitest";
import { noteForActivitySource } from "@/lib/leads/activitySource";

describe("noteForActivitySource", () => {
  it("leaves UI notes unchanged", () => {
    expect(noteForActivitySource("hello", "ui")).toBe("hello");
    expect(noteForActivitySource("  ", "ui")).toBeNull();
  });

  it("suffixes MCP notes without doubling", () => {
    expect(noteForActivitySource("hello", "mcp")).toBe("hello [via Claude]");
    expect(noteForActivitySource("hello [via Claude]", "mcp")).toBe("hello [via Claude]");
  });

  it("does not invent a note when empty", () => {
    expect(noteForActivitySource(null, "mcp")).toBeNull();
  });
});
