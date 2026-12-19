import { describe, expect, it } from "vitest";
import { makeLead } from "@/test/fixtures";
import { parseToolDateTime, toIstIso } from "@/lib/mcp/iso";
import { compactLead, serializeBookingHistory } from "@/lib/mcp/response";

describe("compactLead timestamps", () => {
  it("round-trips 16:00 IST in top-level booking fields and booking_history", () => {
    const utc = parseToolDateTime("2026-12-19T16:00:00");
    expect(toIstIso(utc)).toBe("2026-12-19T16:00:00+05:30");
    const lead = makeLead({
      call_booked_at: utc,
      call_scheduled_for: utc,
      next_action_at: utc,
      post_call_status: "contract_shared",
      call_showed: true,
      booking_history: [
        {
          changed_at: utc,
          previous_scheduled_for: null,
          new_scheduled_for: utc,
          source: "mcp",
          changed_by: "claude"
        }
      ]
    });
    const compact = compactLead(lead);
    expect(compact.booking.scheduled_for).toBe("2026-12-19T16:00:00+05:30");
    expect(compact.booking.booked_at).toBe("2026-12-19T16:00:00+05:30");
    expect(compact.next_follow_up_at).toBe("2026-12-19T16:00:00+05:30");
    expect(compact.deal.stage).toBe("contract_shared");
    expect(compact.deal.stage_label).toBe("Proposal sent");
    const history = serializeBookingHistory(lead.booking_history);
    expect(history[0].new_scheduled_for).toBe("2026-12-19T16:00:00+05:30");
    expect(history[0].changed_at).toBe("2026-12-19T16:00:00+05:30");
    expect(history[0].source).toBe("mcp");
  });
});
