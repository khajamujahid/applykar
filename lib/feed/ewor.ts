/** EWOR posts the same remote role once per city; collapse to one row per title + company. */
export const EWOR_SQL =
  "(company_name ILIKE 'ewor%' OR apply_url ILIKE '%ewor.com%' OR apply_url ILIKE '%greenhouse.io/ewor%')";

export function isEworListing(companyName: string, applyUrl?: string | null): boolean {
  const name = companyName.toLowerCase();
  const url = (applyUrl ?? "").toLowerCase();
  return name.startsWith("ewor") || /\bewor\b/.test(name) || url.includes("ewor.com") || url.includes("greenhouse.io/ewor");
}

export function eworRoleKey(companyName: string, title: string): string {
  return `${companyName.trim().toLowerCase()}|${title.trim().toLowerCase()}`;
}

/** Keep one posting per EWOR title+company, preferring the richer description. Other jobs pass through. */
export function collapseEworByRole<T extends { companyName: string; title: string; applyUrl?: string | null; descriptionText?: string }>(jobs: T[]): T[] {
  const out: T[] = [];
  const index = new Map<string, number>();
  for (const job of jobs) {
    if (!isEworListing(job.companyName, job.applyUrl)) {
      out.push(job);
      continue;
    }
    const key = eworRoleKey(job.companyName, job.title);
    const prev = index.get(key);
    if (prev == null) {
      index.set(key, out.length);
      out.push(job);
      continue;
    }
    if ((job.descriptionText?.length ?? 0) > (out[prev]?.descriptionText?.length ?? 0)) out[prev] = job;
  }
  return out;
}

/** Idempotent SQL used at ingest and in maintain(): one active canonical row per EWOR title+company. */
export const EWOR_COLLAPSE_SQL = `WITH ranked AS (
    SELECT id, first_value(id) OVER (
      PARTITION BY lower(company_name), lower(title)
      ORDER BY length(description_text) DESC, first_seen_at
    ) AS keep
    FROM jobs
    WHERE stale_at IS NULL AND ${EWOR_SQL}
  )
  UPDATE jobs j SET duplicate_of = NULLIF(r.keep, j.id)
  FROM ranked r
  WHERE r.id = j.id AND j.duplicate_of IS DISTINCT FROM NULLIF(r.keep, j.id)`;
