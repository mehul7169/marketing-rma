export const ACTIVITY_SOURCES = ["ui", "mcp", "webhook", "cron", "script"] as const;
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

export function isActivitySource(value: string): value is ActivitySource {
  return (ACTIVITY_SOURCES as readonly string[]).includes(value);
}

/** Trim notes. The via-Claude badge is `source === "mcp"`, not note text. */
export function noteForActivitySource(
  note: string | null | undefined,
  _source: ActivitySource
): string | null {
  const trimmed = note?.trim() || "";
  return trimmed || null;
}
