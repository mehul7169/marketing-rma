import { ORG_PREVIEW_READ_ONLY_MESSAGE } from "@/lib/auth/orgPreviewConstants";
import { listMembershipsForUser } from "@/lib/db/memberships";
import { findOrgIdBySlug } from "@/lib/orgs/getOrgIdBySlug";
import { getOrganizationById } from "@/lib/db/organizations";
import type { McpAuthContext } from "@/lib/mcp/context";

export type McpOrg = {
  orgId: string;
  slug: string;
  name: string;
  writable: boolean;
};

export const MCP_ORG_AMBIGUOUS =
  "You belong to more than one org. Pass org_slug (for example rma).";

export const MCP_ORG_REQUIRED = "Pass org_slug to choose an organization.";

export const MCP_ORG_NOT_FOUND = "Organization not found, or you do not have access.";

export { ORG_PREVIEW_READ_ONLY_MESSAGE as MCP_READ_ONLY_MESSAGE };

export async function resolveMcpOrg(
  ctx: McpAuthContext,
  orgSlug?: string | null
): Promise<McpOrg | { error: string }> {
  const memberships = await listMembershipsForUser(ctx.userId);
  const slug = orgSlug?.trim() || "";

  if (!slug) {
    if (memberships.length === 1) {
      const m = memberships[0];
      return { orgId: m.org_id, slug: m.slug, name: m.name, writable: true };
    }
    if (memberships.length === 0 && ctx.isPlatformAdmin) {
      return { error: MCP_ORG_REQUIRED };
    }
    if (memberships.length > 1) return { error: MCP_ORG_AMBIGUOUS };
    return { error: MCP_ORG_NOT_FOUND };
  }

  const member = memberships.find((m) => m.slug === slug);
  if (member) {
    return { orgId: member.org_id, slug: member.slug, name: member.name, writable: true };
  }

  if (ctx.isPlatformAdmin) {
    const orgId = await findOrgIdBySlug(slug);
    if (!orgId) return { error: MCP_ORG_NOT_FOUND };
    const org = await getOrganizationById(orgId);
    if (!org) return { error: MCP_ORG_NOT_FOUND };
    return { orgId: org.id, slug: org.slug, name: org.name, writable: false };
  }

  return { error: MCP_ORG_NOT_FOUND };
}
