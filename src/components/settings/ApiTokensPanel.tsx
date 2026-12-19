"use client";

import { useState } from "react";
import {
  createApiTokenAction,
  revokeApiTokenAction,
  type TokenListPayload
} from "@/app/settings/actions";
import Button from "@/components/ui/Button";
import { formatISTDateTime } from "@/lib/timezone";
import type { ApiTokenListItem } from "@/lib/mcp/tokens";

function scopesLabel(scopes: string[]): string {
  return scopes.includes("write") ? "read + write" : "read";
}

function TokenTable({
  rows,
  showOwner,
  onRevoke,
  pendingId
}: {
  rows: ApiTokenListItem[];
  showOwner?: boolean;
  onRevoke: (id: string) => void;
  pendingId: string | null;
}) {
  if (rows.length === 0) {
    return <p className="text-sm text-muted">No active tokens.</p>;
  }
  return (
    <div className="overflow-x-auto rounded border border-subtle">
      <table className="min-w-full divide-y divide-subtle text-sm">
        <thead className="bg-surface-2 text-left text-xs uppercase tracking-wide text-muted">
          <tr>
            <th className="px-4 py-3 font-medium">Name</th>
            <th className="px-4 py-3 font-medium">Prefix</th>
            {showOwner ? <th className="px-4 py-3 font-medium">Owner</th> : null}
            <th className="px-4 py-3 font-medium">Scopes</th>
            <th className="px-4 py-3 font-medium">Last used</th>
            <th className="px-4 py-3 font-medium">Expires</th>
            <th className="px-4 py-3 font-medium" />
          </tr>
        </thead>
        <tbody className="divide-y divide-subtle bg-surface">
          {rows.map((t) => (
            <tr key={t.id}>
              <td className="px-4 py-3 text-fg">{t.name}</td>
              <td className="px-4 py-3 font-mono text-muted">{t.token_prefix}…</td>
              {showOwner ? (
                <td className="px-4 py-3 text-muted">{t.email ?? "—"}</td>
              ) : null}
              <td className="px-4 py-3 text-muted">{scopesLabel(t.scopes)}</td>
              <td className="px-4 py-3 text-muted">{formatISTDateTime(t.last_used_at)}</td>
              <td className="px-4 py-3 text-muted">{formatISTDateTime(t.expires_at)}</td>
              <td className="px-4 py-3 text-right">
                <Button
                  variant="danger"
                  size="sm"
                  disabled={pendingId === t.id}
                  onClick={() => onRevoke(t.id)}
                >
                  Revoke
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ApiTokensPanel({ initial }: { initial: TokenListPayload }) {
  const [mine, setMine] = useState(initial.mine);
  const [all, setAll] = useState(initial.all);
  const [name, setName] = useState("");
  const [write, setWrite] = useState(true);
  const [expiresOn, setExpiresOn] = useState("");
  const [plain, setPlain] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPlain(null);
    setPending(true);
    try {
      const res = await createApiTokenAction({
        name,
        write,
        expiresOn: expiresOn || null
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setPlain(res.plain);
      setName("");
      setMine((rows) => [res.token, ...rows]);
      setAll((rows) => (rows ? [res.token, ...rows] : rows));
    } finally {
      setPending(false);
    }
  }

  async function onRevoke(id: string) {
    setPendingId(id);
    setError(null);
    try {
      const res = await revokeApiTokenAction(id);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setMine((rows) => rows.filter((t) => t.id !== id));
      setAll((rows) => (rows ? rows.filter((t) => t.id !== id) : rows));
    } finally {
      setPendingId(null);
    }
  }

  return (
    <div className="space-y-8">
      <form
        onSubmit={(e) => void onCreate(e)}
        className="max-w-lg space-y-3 rounded border border-subtle bg-surface-2 p-4"
      >
        <h2 className="text-sm font-medium text-fg">Create a token</h2>
        <label className="flex flex-col gap-1 text-xs text-muted">
          Name
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="rounded border border-subtle bg-surface px-3 py-2 text-sm text-fg"
            placeholder="Claude — setter"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-fg">
          <input
            type="checkbox"
            checked={write}
            onChange={(e) => setWrite(e.target.checked)}
          />
          Allow writes (read + write). Uncheck for read-only.
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted">
          Expires on (optional, IST)
          <input
            type="date"
            value={expiresOn}
            onChange={(e) => setExpiresOn(e.target.value)}
            className="rounded border border-subtle bg-surface px-3 py-2 text-sm text-fg"
          />
        </label>
        {error ? <p className="text-sm text-danger">{error}</p> : null}
        <Button type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create token"}
        </Button>
        {plain ? (
          <div className="space-y-1 rounded border border-accent-soft bg-accent-soft p-3">
            <p className="text-xs text-muted">Copy this now. It is shown only once.</p>
            <p className="break-all font-mono text-sm text-fg" data-testid="mcp-token-once">
              {plain}
            </p>
          </div>
        ) : null}
      </form>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-fg">Your tokens</h2>
        <TokenTable rows={mine} onRevoke={(id) => void onRevoke(id)} pendingId={pendingId} />
      </section>

      {all ? (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-fg">All tokens</h2>
          <p className="text-xs text-muted">Platform admin — revoke any connector.</p>
          <TokenTable
            rows={all}
            showOwner
            onRevoke={(id) => void onRevoke(id)}
            pendingId={pendingId}
          />
        </section>
      ) : null}
    </div>
  );
}
