import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM for secrets at rest (Gmail OAuth tokens, IMAP password, career-site password).
 * Stored form: "v1:" + base64(iv[12] | tag[16] | ciphertext). Key: APP_ENCRYPTION_KEY (32 bytes, base64).
 * Values without the prefix are legacy plaintext and are returned as-is, so old rows keep working and get
 * encrypted the next time they are saved.
 */
const PREFIX = "v1:";

function key(): Buffer | null {
  const raw = process.env.APP_ENCRYPTION_KEY?.trim();
  if (!raw) return null;
  const buf = Buffer.from(raw, "base64");
  if (buf.length !== 32) throw new Error("APP_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
  return buf;
}

export function isEncrypted(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(PREFIX);
}

export function encryptSecret(plain: string): string;
export function encryptSecret(plain: string | null | undefined): string | null;
export function encryptSecret(plain: string | null | undefined): string | null {
  if (plain == null || plain === "" || isEncrypted(plain)) return plain ?? null;
  const k = key();
  if (!k) {
    // Never write a plaintext secret in production; dev/test without a key keeps working.
    if (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production") throw new Error("APP_ENCRYPTION_KEY is not set");
    return plain;
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function decryptSecret(stored: string): string;
export function decryptSecret(stored: string | null | undefined): string | null;
export function decryptSecret(stored: string | null | undefined): string | null {
  if (stored == null || !isEncrypted(stored)) return stored ?? null; // legacy plaintext
  const k = key();
  if (!k) throw new Error("APP_ENCRYPTION_KEY is not set; cannot read an encrypted secret");
  const raw = Buffer.from(stored.slice(PREFIX.length), "base64");
  const decipher = createDecipheriv("aes-256-gcm", k, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}
