import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, notInArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { extensionTokens } from "@/lib/db/schema";

/** L-4: pairing tokens last 90 days; the owner keeps at most 5 (oldest are dropped). */
export const TOKEN_TTL_DAYS = 90;
const MAX_TOKENS = 5;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createExtensionToken(label: string): Promise<string> {
  const token = randomBytes(24).toString("base64url");
  const db = getDb();
  await db.insert(extensionTokens).values({ tokenHash: hashToken(token), label, expiresAt: new Date(Date.now() + TOKEN_TTL_DAYS * 86_400_000) });
  const keep = await db.select({ id: extensionTokens.id }).from(extensionTokens).orderBy(desc(extensionTokens.createdAt)).limit(MAX_TOKENS);
  if (keep.length) await db.delete(extensionTokens).where(notInArray(extensionTokens.id, keep.map((k) => k.id)));
  return token;
}

/** Signs every paired extension out (Settings > Revoke). */
export async function revokeExtensionTokens(): Promise<number> {
  const rows = await getDb().delete(extensionTokens).returning({ id: extensionTokens.id });
  return rows.length;
}

export async function extensionTokenIsValid(token: string | null): Promise<boolean> {
  if (!token) return false;
  const digest = hashToken(token);
  const rows = await getDb().select().from(extensionTokens).where(eq(extensionTokens.tokenHash, digest)).limit(1);
  const row = rows[0];
  if (!row?.tokenHash || row.tokenHash.length !== digest.length) return false;
  if (!timingSafeEqual(Buffer.from(row.tokenHash), Buffer.from(digest))) return false;
  // Tokens from before expiry existed count from their creation date.
  const expires = row.expiresAt ?? new Date((row.createdAt?.getTime() ?? 0) + TOKEN_TTL_DAYS * 86_400_000);
  if (expires.getTime() < Date.now()) return false;
  await getDb().update(extensionTokens).set({ lastUsedAt: new Date() }).where(and(eq(extensionTokens.id, row.id))).catch(() => undefined);
  return true;
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice(7).trim() : null;
}
