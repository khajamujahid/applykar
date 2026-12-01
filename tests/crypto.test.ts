import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, isEncrypted } from "@/lib/crypto";

const saved = process.env.APP_ENCRYPTION_KEY;
afterEach(() => {
  if (saved === undefined) delete process.env.APP_ENCRYPTION_KEY;
  else process.env.APP_ENCRYPTION_KEY = saved;
});

describe("secret encryption", () => {
  it("round-trips with AES-256-GCM and a v1 prefix", () => {
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const enc = encryptSecret("refresh-token-123");
    expect(isEncrypted(enc)).toBe(true);
    expect(enc).not.toContain("refresh-token-123");
    expect(decryptSecret(enc)).toBe("refresh-token-123");
    expect(encryptSecret("same")).not.toBe(encryptSecret("same")); // random IV
  });
  it("reads legacy plaintext as-is and passes null/empty through", () => {
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    expect(decryptSecret("old-plain-password")).toBe("old-plain-password");
    expect(decryptSecret(null)).toBeNull();
    expect(encryptSecret("")).toBe("");
  });
  it("rejects tampering and a wrong key", () => {
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const enc = encryptSecret("secret");
    const bad = enc.slice(0, -4) + (enc.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(() => decryptSecret(bad)).toThrow();
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    expect(() => decryptSecret(enc)).toThrow();
  });
  it("does not double-encrypt", () => {
    process.env.APP_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const enc = encryptSecret("x");
    expect(encryptSecret(enc)).toBe(enc);
  });
});
