const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;

type Bucket = { timestamps: number[] };

const buckets = new Map<string, Bucket>();

/** 60 calls per minute per token. In-memory per isolate. */
export function consumeRateLimit(
  tokenId: string,
  now = Date.now()
): { ok: true } | { ok: false; retryAfterSec: number } {
  const bucket = buckets.get(tokenId) ?? { timestamps: [] };
  const cutoff = now - WINDOW_MS;
  bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
  if (bucket.timestamps.length >= MAX_PER_WINDOW) {
    const oldest = bucket.timestamps[0] ?? now;
    buckets.set(tokenId, bucket);
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((oldest + WINDOW_MS - now) / 1000)) };
  }
  bucket.timestamps.push(now);
  buckets.set(tokenId, bucket);
  return { ok: true };
}

export function resetRateLimitForTests(): void {
  buckets.clear();
}

export const MCP_RATE_LIMIT_MESSAGE =
  "Rate limit exceeded: 60 calls per minute per token.";
