import { describe, expect, it } from "vitest";
import { paginateInMemory, parseListPage } from "@/lib/mcp/paginate";

describe("list pagination", () => {
  it("defaults to 25, caps at 100, and uses a numeric cursor as offset", () => {
    expect(parseListPage()).toEqual({ limit: 25, offset: 0 });
    expect(parseListPage(200, "10")).toEqual({ limit: 100, offset: 10 });
    expect(parseListPage(3, "nope")).toEqual({ limit: 3, offset: 0 });
  });

  it("returns total and next_cursor", () => {
    const items = Array.from({ length: 30 }, (_, i) => i);
    const first = paginateInMemory(items, 25);
    expect(first.items).toHaveLength(25);
    expect(first.total).toBe(30);
    expect(first.next_cursor).toBe("25");
    const second = paginateInMemory(items, 25, first.next_cursor ?? undefined);
    expect(second.items).toEqual([25, 26, 27, 28, 29]);
    expect(second.next_cursor).toBeNull();
  });
});
