import { describe, expect, it } from "vitest";
import { makeLead } from "@/test/fixtures";
import { needsNextStep } from "@/lib/deals/dealGroups";
import {
  listFiltersForDeals,
  parseDealSearchParams,
  parseDealTab
} from "@/lib/deals/dealListParams";

describe("open deals exclude dead", () => {
  it("parses Dead, no outcome as its own tab", () => {
    expect(parseDealTab("dead_no_outcome")).toBe("dead_no_outcome");
    expect(parseDealTab("open")).toBe("open");
  });

  it("hides dead on the Open tab and isolates them on Dead, no outcome", () => {
    const open = listFiltersForDeals({
      orgId: "org",
      actorUserId: null,
      view: parseDealSearchParams({})
    });
    expect(open.dead).toBe("hide");
    expect(open.dealStatus).toBe("open");
    expect(open.showedOnly).toBe(true);

    const dead = listFiltersForDeals({
      orgId: "org",
      actorUserId: null,
      view: parseDealSearchParams({ tab: "dead_no_outcome" })
    });
    expect(dead.dead).toBe("only");
    expect(dead.dealStatus).toBe("open");
    expect(dead.showedOnly).toBe(true);
  });

  it("does not count a dead showed lead as needs-next-step in the open list", () => {
    const deadShowed = makeLead({
      call_showed: true,
      is_dead: true,
      deal_closed: null,
      next_step: null,
      next_action_at: null
    });
    expect(needsNextStep(deadShowed)).toBe(true);
    const filters = listFiltersForDeals({
      orgId: "org",
      actorUserId: null,
      view: parseDealSearchParams({ metric: "needs_next_step" })
    });
    expect(filters.dead).toBe("hide");
    expect(filters.dealMetric).toBe("needs_next_step");
  });
});
