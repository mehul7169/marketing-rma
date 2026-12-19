import { afterEach, describe, expect, it, vi } from "vitest";
import { getMcpAuth, runWithMcpAuth, type McpAuthContext } from "@/lib/mcp/context";
import { duplicateKey, getDuplicate, rememberDuplicate, resetDuplicatesForTests } from "@/lib/mcp/duplicate";
import { consumeRateLimit, MCP_RATE_LIMIT_MESSAGE, resetRateLimitForTests } from "@/lib/mcp/rateLimit";
import { MCP_ORG_AMBIGUOUS, MCP_READ_ONLY_MESSAGE, resolveMcpOrg } from "@/lib/mcp/org";

vi.mock("@/lib/db/memberships", () => ({
  listMembershipsForUser: vi.fn()
}));
vi.mock("@/lib/orgs/getOrgIdBySlug", () => ({
  findOrgIdBySlug: vi.fn()
}));
vi.mock("@/lib/db/organizations", () => ({
  getOrganizationById: vi.fn()
}));

import { listMembershipsForUser } from "@/lib/db/memberships";
import { findOrgIdBySlug } from "@/lib/orgs/getOrgIdBySlug";
import { getOrganizationById } from "@/lib/db/organizations";

const member = {
  org_id: "org-1",
  role: "admin" as const,
  slug: "rma",
  name: "RMA"
};

function ctx(partial: Partial<McpAuthContext> = {}): McpAuthContext {
  return {
    tokenId: "tok",
    tokenPrefix: "rma_abc",
    userId: "u1",
    email: "a@x.com",
    scopes: ["read", "write"],
    isPlatformAdmin: false,
    source: "mcp",
    ...partial
  };
}

afterEach(() => {
  resetRateLimitForTests();
  resetDuplicatesForTests();
  vi.clearAllMocks();
});

describe("rate limit", () => {
  it("allows 60 then blocks", () => {
    const now = 1_000_000;
    for (let i = 0; i < 60; i++) {
      expect(consumeRateLimit("t", now + i).ok).toBe(true);
    }
    const blocked = consumeRateLimit("t", now + 61);
    expect(blocked.ok).toBe(false);
    expect(MCP_RATE_LIMIT_MESSAGE).toMatch(/60 calls/);
  });
});

describe("duplicate guard", () => {
  it("returns the previous result within 60s", () => {
    const key = duplicateKey({
      userId: "u1",
      tool: "book_call",
      leadId: "l1",
      payload: { scheduledFor: "x" }
    });
    rememberDuplicate(key, { ok: true, id: 1 }, 0);
    expect(getDuplicate(key, 30_000)).toEqual({ ok: true, id: 1 });
    expect(getDuplicate(key, 61_000)).toBeNull();
  });
});

describe("org resolution", () => {
  it("uses the only membership when slug is omitted", async () => {
    vi.mocked(listMembershipsForUser).mockResolvedValue([member]);
    await expect(resolveMcpOrg(ctx())).resolves.toMatchObject({
      orgId: "org-1",
      writable: true
    });
  });

  it("errors when membership is ambiguous", async () => {
    vi.mocked(listMembershipsForUser).mockResolvedValue([
      member,
      { ...member, org_id: "org-2", slug: "other" }
    ]);
    await expect(resolveMcpOrg(ctx())).resolves.toEqual({ error: MCP_ORG_AMBIGUOUS });
  });

  it("platform admin outside membership is read-only", async () => {
    vi.mocked(listMembershipsForUser).mockResolvedValue([]);
    vi.mocked(findOrgIdBySlug).mockResolvedValue("org-9");
    vi.mocked(getOrganizationById).mockResolvedValue({
      id: "org-9",
      slug: "client",
      name: "Client",
      created_at: "",
      monthly_target: null
    });
    const res = await resolveMcpOrg(ctx({ isPlatformAdmin: true }), "client");
    expect(res).toMatchObject({ orgId: "org-9", writable: false });
    expect(MCP_READ_ONLY_MESSAGE).toMatch(/Read-only preview/);
  });
});

describe("ALS", () => {
  it("exposes the token user inside runWithMcpAuth", () => {
    const c = ctx();
    runWithMcpAuth(c, () => {
      expect(getMcpAuth()?.userId).toBe("u1");
    });
  });
});
