export const ACTIVITY_SOURCES = ["ui", "mcp", "webhook", "cron", "script"] as const;
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

export const MCP_NOTE_SUFFIX = " [via Claude]";

export function isActivitySource(value: string): value is ActivitySource {
  return (ACTIVITY_SOURCES as readonly string[]).includes(value);
}

/** Append the audit suffix on MCP writes. Empty notes stay empty — the timeline badge is enough. */
export function noteForActivitySource(
  note: string | null | undefined,
  source: ActivitySource
): string | null {
  const trimmed = note?.trim() || "";
  if (!trimmed) return null;
  if (source !== "mcp") return trimmed;
  if (trimmed.endsWith("[via Claude]")) return trimmed;
  return `${trimmed}${MCP_NOTE_SUFFIX}`;
}
