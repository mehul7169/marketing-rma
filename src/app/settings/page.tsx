import { getCurrentSession } from "@/lib/auth/session";
import { redirect } from "next/navigation";
import { loadApiTokens } from "@/app/settings/actions";
import ApiTokensPanel from "@/components/settings/ApiTokensPanel";

export default async function SettingsPage() {
  const session = await getCurrentSession();
  if (!session) redirect("/login");
  const tokens = await loadApiTokens();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-fg">API tokens</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Tokens let Claude connect as a custom connector at{" "}
          <code className="font-mono text-xs">https://tracking.runmoreads.in/api/mcp</code>.
          Use Authorization type <span className="font-medium text-fg">Bearer token</span>.
          Writes are attributed to you.
        </p>
      </div>
      <ApiTokensPanel initial={tokens} />
    </div>
  );
}
