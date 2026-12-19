import { describe, expect, it } from "vitest";
import { generateApiToken, hashApiToken, isTokenUsable } from "@/lib/mcp/tokens";

describe("api token hashing", () => {
  it("hashes sha256 hex and prefixes rma_", () => {
    const { plain, hash, prefix } = generateApiToken();
    expect(plain.startsWith("rma_")).toBe(true);
    expect(plain.length).toBeGreaterThanOrEqual(36);
    expect(hash).toBe(hashApiToken(plain));
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(prefix).toBe(plain.slice(0, 12));
    expect(hashApiToken(plain)).not.toBe(plain);
  });

  it("rejects revoked and expired tokens", () => {
    const now = Date.parse("2026-12-19T00:00:00.000Z");
    expect(isTokenUsable({ revoked_at: "2026-12-18T00:00:00.000Z", expires_at: null }, now)).toBe(
      false
    );
    expect(isTokenUsable({ revoked_at: null, expires_at: "2026-12-18T00:00:00.000Z" }, now)).toBe(
      false
    );
    expect(isTokenUsable({ revoked_at: null, expires_at: "2026-12-20T00:00:00.000Z" }, now)).toBe(
      true
    );
  });

  it("different tokens hash differently", () => {
    const a = generateApiToken();
    const b = generateApiToken();
    expect(a.plain).not.toBe(b.plain);
    expect(a.hash).not.toBe(b.hash);
  });
});
