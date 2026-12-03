import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { RecentFilters } from "@/lib/recent/windows";

export type RecentRow = { id: string; company: string; title: string; url: string; postedAt: Date; /** Exact (microsecond) timestamp text, used as the paging cursor. */ at: string };
export type RecentCursor = { at: string; id: string };

/** Counting stops here; "200,000+" is plenty for a header and keeps the count query cheap. */
export const RECENT_COUNT_CAP = 200_000;

function words(q: string): string[] {
  return q
    .replace(/[%_\\]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6);
}

/**
 * Whole-feed rows, newest first: live jobs (last 7 days, still open, not duplicates) plus the slim archive of rows
 * that aged out of `jobs`. A job is in one table or the other (archiving moves it), so no de-duplication is needed.
 */
function source(filters: Pick<RecentFilters, "hours" | "q" | "us">, now: Date, cursor?: RecentCursor | null): SQL {
  const since = new Date(now.getTime() - filters.hours * 3_600_000);
  const titleLike = words(filters.q).map((w) => sql` AND title ILIKE ${`%${w}%`}`);
  const after = (at: SQL, id: SQL) => (cursor ? sql` AND (${at}, ${id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``);
  const live = sql`SELECT id, company_name AS company, title, apply_url AS url, posted_at
    FROM jobs
    WHERE posted_at >= ${since} AND posted_at <= ${now} AND stale_at IS NULL AND duplicate_of IS NULL
      ${filters.us ? sql` AND us_scope <> 'non_us'` : sql``}
      ${sql.join(titleLike, sql``)}
      ${after(sql`posted_at`, sql`id`)}`;
  const archived = sql`SELECT id, company, title, url, posted_at
    FROM job_archive
    WHERE posted_at >= ${since} AND posted_at <= ${now}
      ${filters.us ? sql` AND us` : sql``}
      ${sql.join(titleLike, sql``)}
      ${after(sql`posted_at`, sql`id`)}`;
  return sql`(${live}) UNION ALL (${archived})`;
}

type Raw = { id: string; company: string; title: string; url: string; posted_at: string | Date; at: string };

const toRow = (r: Raw): RecentRow => ({ id: r.id, company: r.company, title: r.title, url: r.url, postedAt: new Date(r.posted_at), at: r.at });

export async function listRecent(filters: RecentFilters, opts: { limit: number; cursor?: RecentCursor | null; now?: Date }): Promise<RecentRow[]> {
  const now = opts.now ?? new Date();
  const res = await getDb().execute(sql`SELECT id, company, title, url, posted_at, posted_at::text AS at FROM (${source(filters, now, opts.cursor)}) r ORDER BY posted_at DESC, id DESC LIMIT ${opts.limit}`);
  return (res.rows as Raw[]).map(toRow);
}

export async function countRecent(filters: RecentFilters, now: Date = new Date()): Promise<{ total: number; capped: boolean }> {
  const res = await getDb().execute(sql`SELECT count(*)::int AS n FROM (SELECT 1 FROM (${source(filters, now)}) r LIMIT ${RECENT_COUNT_CAP + 1}) c`);
  const n = Number((res.rows[0] as { n: number | string }).n);
  return n > RECENT_COUNT_CAP ? { total: RECENT_COUNT_CAP, capped: true } : { total: n, capped: false };
}

/** Oldest posting we hold; the page warns when the chosen window reaches back further than the history does. */
export async function historySince(): Promise<Date | null> {
  const res = await getDb().execute(sql`SELECT least((SELECT min(posted_at) FROM job_archive), (SELECT min(posted_at) FROM jobs WHERE posted_at IS NOT NULL)) AS d`);
  const d = (res.rows[0] as { d: string | Date | null } | undefined)?.d;
  return d ? new Date(d) : null;
}

/** Every matching row, keyset-paged so memory stays flat however many there are. */
export async function* iterateRecent(filters: RecentFilters, opts: { chunk?: number; now?: Date; max?: number } = {}): AsyncGenerator<RecentRow[]> {
  const chunk = opts.chunk ?? 5_000;
  const now = opts.now ?? new Date();
  let cursor: RecentCursor | null = null;
  let sent = 0;
  while (opts.max === undefined || sent < opts.max) {
    const limit = opts.max === undefined ? chunk : Math.min(chunk, opts.max - sent);
    const rows: RecentRow[] = await listRecent(filters, { limit, cursor, now });
    if (!rows.length) return;
    sent += rows.length;
    yield rows;
    if (rows.length < limit) return;
    const last: RecentRow = rows[rows.length - 1]!;
    cursor = { at: last.at, id: last.id };
  }
}
