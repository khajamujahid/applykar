import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

/** A Mac worker counts as online when it beat within this many seconds (it beats every 60s). */
export const MAC_FRESH_SECONDS = 180;

function rowsOf<T>(result: unknown): T[] {
  return (result && typeof result === "object" && "rows" in result ? (result as { rows: T[] }).rows : (result as T[])) ?? [];
}

/** Upsert this worker's heartbeat with the application ids it is working on right now. */
export async function beat(id: string, kind: string, claims: string[], info: Record<string, unknown> = {}, host: string | null = null): Promise<void> {
  await getDb().execute(sql`
    INSERT INTO worker_heartbeats (id, kind, host, last_seen, claims, info)
    VALUES (${id}, ${kind}, ${host}, now(), ${sql.param(claims)}::uuid[], ${JSON.stringify(info)}::jsonb)
    ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, host = excluded.host, last_seen = now(), claims = excluded.claims, info = excluded.info`);
}

/** Mark a worker offline right away (clean shutdown), so cloud runs stop deferring to it. */
export async function goOffline(id: string): Promise<void> {
  await getDb().execute(sql`UPDATE worker_heartbeats SET last_seen = now() - interval '1 day', claims = '{}' WHERE id = ${id}`);
}

/** True when a Mac worker beat recently. Errors (table missing) count as offline so cloud behaviour is unchanged. */
export async function macOnline(): Promise<boolean> {
  try {
    const rows = rowsOf<{ n: number }>(await getDb().execute(sql`
      SELECT count(*)::int AS n FROM worker_heartbeats WHERE kind = 'mac' AND last_seen > now() - make_interval(secs => ${MAC_FRESH_SECONDS})`));
    return Number(rows[0]?.n ?? 0) > 0;
  } catch {
    return false;
  }
}

/** SQL fragment: applications a live worker says it is still working on (never failed as "stuck"). */
export function liveClaimsSql() {
  return sql`AND NOT EXISTS (SELECT 1 FROM worker_heartbeats w WHERE w.last_seen > now() - make_interval(secs => ${MAC_FRESH_SECONDS}) AND applications.id = ANY(w.claims))`;
}
