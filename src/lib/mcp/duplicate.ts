const WINDOW_MS = 60_000;

type Entry = { at: number; result: unknown };

const recent = new Map<string, Entry>();

export function duplicateKey(parts: {
  userId: string;
  tool: string;
  leadId: string;
  payload: unknown;
}): string {
  return `${parts.userId}:${parts.tool}:${parts.leadId}:${stable(parts.payload)}`;
}

function stable(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`)
    .join(",")}}`;
}

export function getDuplicateHit<T>(
  key: string,
  now = Date.now()
): { result: T; originalAt: number } | null {
  const hit = recent.get(key);
  if (!hit) return null;
  if (now - hit.at > WINDOW_MS) {
    recent.delete(key);
    return null;
  }
  return { result: hit.result as T, originalAt: hit.at };
}

export function getDuplicate<T>(key: string, now = Date.now()): T | null {
  return getDuplicateHit<T>(key, now)?.result ?? null;
}

export function rememberDuplicate(key: string, result: unknown, now = Date.now()): void {
  recent.set(key, { at: now, result });
}

export function resetDuplicatesForTests(): void {
  recent.clear();
}
