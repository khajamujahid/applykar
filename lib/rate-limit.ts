import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

/** Limits per route group (requests per window). Neon-backed fixed window; fails open if the DB is unreachable. */
export const LIMITS = {
  aiChat: { limit: 20, windowSec: 60 },
  apply: { limit: 10, windowSec: 60 },
  extension: { limit: 60, windowSec: 60 },
  extensionToken: { limit: 5, windowSec: 3600 },
  mcp: { limit: 60, windowSec: 60 },
  auth: { limit: 30, windowSec: 60 },
} as const;
export type LimitName = keyof typeof LIMITS;

export function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return fwd || request.headers.get("x-real-ip")?.trim() || "unknown";
}

export async function hit(key: string, limit: number, windowSec: number): Promise<{ ok: boolean; remaining: number; retryAfter: number }> {
  try {
    // Never let a slow or waking database stall the request: give up after 3s and fail open.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("rate limit timeout")), 3_000); });
    const query = getDb().execute(sql`
      INSERT INTO rate_limits (key, window_start, count) VALUES (${key}, now(), 1)
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ${windowSec}) THEN 1 ELSE rate_limits.count + 1 END,
        window_start = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ${windowSec}) THEN now() ELSE rate_limits.window_start END
      RETURNING count, ceil(extract(epoch FROM (window_start + make_interval(secs => ${windowSec}) - now())))::int AS retry`);
    const rows = await Promise.race([query, timeout]).finally(() => clearTimeout(timer));
    const row = (Array.isArray(rows) ? rows[0] : (rows as { rows: unknown[] }).rows[0]) as { count: number; retry: number } | undefined;
    const count = Number(row?.count ?? 0);
    return { ok: count <= limit, remaining: Math.max(0, limit - count), retryAfter: Math.max(1, Number(row?.retry ?? windowSec)) };
  } catch {
    return { ok: true, remaining: limit, retryAfter: 0 };
  }
}

/** Returns a 429 Response when over the limit, else null. Keyed by route group + IP (+ identity when known). */
export async function rateLimit(request: Request, name: LimitName, identity?: string | null): Promise<Response | null> {
  const { limit, windowSec } = LIMITS[name];
  const key = `${name}:${identity ? `id:${identity}` : `ip:${clientIp(request)}`}`;
  const result = await hit(key, limit, windowSec);
  if (result.ok) return null;
  return Response.json(
    { error: "Too many requests. Try again shortly." },
    { status: 429, headers: { "retry-after": String(result.retryAfter), "x-ratelimit-limit": String(limit) } },
  );
}

/** Deletes windows older than a day (the longest limit window is 1h). Run from the daily cron; returns rows removed. */
export async function pruneRateLimits(): Promise<number> {
  const res = await getDb().execute(sql`DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'`);
  return Number((res as { rowCount?: number }).rowCount ?? 0);
}
