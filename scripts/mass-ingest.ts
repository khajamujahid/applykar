/**
 * High-volume ingestion for GitHub Actions.
 * Seeds companies from data/boards.tsv.gz (+ optional data/boards-extra.tsv.gz), then refreshes the
 * least-recently-synced boards in parallel until the time budget runs out.
 * Stores US jobs only, compactly (short description, no raw payload), marks closed jobs stale,
 * prunes old stale rows, and keeps the database under the storage budget.
 */
import { config } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import pg from "pg";
import type { IngestSource, JobSource, NormalizedJob } from "../lib/domain";
import { INGEST_SOURCES } from "../lib/domain";
import { boardEndpoints } from "../lib/companies";
import { enabledOptionalAdapters, getBoardAdapter } from "../lib/sources/registry";
import { NotFoundError } from "../lib/sources/http";
import { enrichJob } from "../lib/enrich/rules";
import { dedupeKey } from "../lib/dedupe";
import { EWOR_COLLAPSE_SQL, collapseEworByRole, isEworListing } from "../lib/feed/ewor";
import { displayCompanyName } from "../lib/sources/workday-name";
import { isTitleRelevant, keepUsJob, titleRelevantPredicate } from "../lib/feed/relevance";
import { employerSlug } from "../lib/sources/optional";
import { sha256 } from "../lib/secret";
import { extractBoards } from "../lib/discovery/extract";
import { probeBoard } from "../lib/discovery/probe";

config({ path: ".env.local" });
config({ path: ".env" });

const MAX_MINUTES = Number(process.env.INGEST_MAX_MINUTES || 40);
const CONCURRENCY = Number(process.env.INGEST_CONCURRENCY || 24);
// Non-tech rows are only listed (title, company, link), so keep their stored description short; the US check and enrichment
// still read the full text before it is cut. Leaves room for the board expansion + job_archive in the 1 GB free branch.
const DESC_CHARS = Number(process.env.INGEST_DESC_CHARS || 240);
const DESC_CHARS_RELEVANT = Number(process.env.INGEST_DESC_CHARS_RELEVANT || 2000);
// Storage guard (Neon free branch = 1 GB). Deleted rows free space for reuse but never shrink the file, so the budget is
// counted in live job rows; the physical size is only an emergency brake.
const MAX_JOBS = Number(process.env.INGEST_MAX_JOBS || 600_000);
const HARD_MB = Number(process.env.INGEST_HARD_MB || 950);
const RETAIN_DAYS = Number(process.env.INGEST_RETAIN_DAYS || 7); // Khaja only wants postings from the last 7 days
const MIN_RETAIN_DAYS = Math.min(3, RETAIN_DAYS);
let retainDays = RETAIN_DAYS; // tightened (down to 3 days) when the row budget is still exceeded after compaction
const STALE_PRUNE_DAYS = Number(process.env.INGEST_STALE_PRUNE_DAYS || 3);
const started = Date.now();
// DB_WS=1: Neon serverless driver over websockets (boxes where Postgres TCP is blocked); same Pool API.
const pool: pg.Pool =
  process.env.DB_WS === "1"
    ? (() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const neon = require("@neondatabase/serverless");
        neon.neonConfig.webSocketConstructor = WebSocket;
        return new neon.Pool({ connectionString: process.env.DATABASE_URL, max: 6 });
      })()
    : new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 6 });

/** Boards on other ATS that postings link to (e.g. "apply at jobs.lever.co/acme"); handed to the daily discovery job. */
const linkedBoards = new Map<string, { source: string; slug: string }>();

type Company = { id: string; name: string; slug: string; source: JobSource; first_sync?: boolean };

function readBoards(): { source: string; slug: string; name: string }[] {
  const rows: { source: string; slug: string; name: string }[] = [];
  for (const file of ["data/boards.tsv.gz", "data/boards-extra.tsv.gz"]) {
    if (!existsSync(file)) continue;
    for (const line of gunzipSync(readFileSync(file)).toString("utf8").split("\n")) {
      const [source, slug, name] = line.split("\t");
      if (source && slug && (INGEST_SOURCES as readonly string[]).includes(source)) rows.push({ source, slug, name: name || slug });
    }
  }
  return rows;
}

async function seed(): Promise<number> {
  const boards = readBoards();
  const { rows } = await pool.query<{ n: string }>("SELECT count(*) n FROM companies");
  if (Number(rows[0].n) >= boards.length && !process.argv.includes("--seed")) return 0;
  let inserted = 0;
  for (let i = 0; i < boards.length; i += 2000) {
    const group = boards.slice(i, i + 2000).map((b) => {
      const urls = boardEndpoints(b.source as IngestSource, b.slug);
      return { name: b.name, slug: b.slug, source: b.source, careers_url: urls.careersUrl, api_url: urls.apiUrl };
    });
    const result = await pool.query(
      `INSERT INTO companies (name, slug, source, careers_url, api_url, enabled)
       SELECT name, slug, source::job_source, careers_url, api_url, true FROM json_to_recordset($1::json)
         AS x(name text, slug text, source text, careers_url text, api_url text)
       ON CONFLICT (source, slug) DO NOTHING`,
      [JSON.stringify(group)],
    );
    inserted += result.rowCount ?? 0;
  }
  return inserted;
}

function keepUs(job: NormalizedJob, scope: string, workplace: string): boolean {
  return keepUsJob({
    usScope: scope,
    workplace,
    locationRaw: job.locationRaw,
    city: job.city,
    region: job.region,
    title: job.title,
    descriptionText: job.descriptionText,
  });
}

async function upsert(company: Company, normalized: NormalizedJob[]): Promise<{ added: number; us: number }> {
  const rows = [];
  const seen = new Set<string>();
  const incoming =
    isEworListing(company.name) || normalized.some((job) => isEworListing(job.companyName, job.applyUrl))
      ? collapseEworByRole(normalized)
      : normalized;
  for (const job of incoming) {
    if (linkedBoards.size < 50_000)
      for (const ref of extractBoards(`${job.applyUrl ?? ""} ${job.descriptionText.slice(0, 50_000)}`))
        if (ref.source !== company.source || ref.slug.toLowerCase() !== company.slug.toLowerCase()) linkedBoards.set(`${ref.source}\t${ref.slug.toLowerCase()}`, ref);
    const description = job.descriptionText.slice(0, 20_000);
    const descCap = isTitleRelevant(job.title) ? DESC_CHARS_RELEVANT : DESC_CHARS;
    const enriched = enrichJob({
      title: job.title,
      descriptionText: description,
      locationRaw: job.locationRaw,
      city: job.city,
      region: job.region,
      country: job.country,
      workplaceHint: job.workplaceHint,
      salary: job.salary,
    });
    if (!keepUs(job, enriched.usScope, enriched.workplace)) continue;
    const keepDays = job.source === "hnhiring" ? 40 : retainDays;
    if (job.postedAt && Date.now() - job.postedAt.getTime() > keepDays * 86_400_000) continue; // too old to keep
    const externalId = `${company.slug}:${job.externalId}`;
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    rows.push({
      company_id: company.id,
      source: job.source,
      external_id: externalId,
      title: job.title.slice(0, 300),
      company_name: displayCompanyName(job.source || company.source, company.slug, job.companyName || company.name).slice(0, 200),
      description_text: description.slice(0, descCap),
      location_raw: job.locationRaw?.slice(0, 300) ?? null,
      city: job.city,
      region: job.region,
      country: job.country,
      workplace: enriched.workplace,
      seniority: enriched.seniority,
      us_scope: enriched.usScope,
      yoe_min: enriched.yoeMin,
      salary_min: enriched.salary.min == null ? null : Math.round(enriched.salary.min),
      salary_max: enriched.salary.max == null ? null : Math.round(enriched.salary.max),
      salary_currency: enriched.salary.currency,
      salary_interval: enriched.salary.interval,
      w2_only: enriched.w2Only,
      c2c_friendly: enriched.c2cFriendly,
      no_sponsorship: enriched.noSponsorship,
      skill_tags: enriched.skillTags.slice(0, 12),
      apply_url: job.applyUrl,
      source_url: job.sourceUrl === job.applyUrl ? null : job.sourceUrl,
      // Null dates are backfilled from first_seen_at after insert so late polls do not look brand new.
      posted_at: job.postedAt?.toISOString() ?? null,
      // hash on the old 500-char cut for non-tech rows so shortening DESC_CHARS does not rewrite every stored row at once
      content_hash: sha256(`${job.title}|${job.locationRaw ?? ""}|${job.applyUrl}|${description.slice(0, descCap === DESC_CHARS ? 500 : descCap)}|${enriched.salary.min ?? ""}`).slice(0, 16),
      dedupe_key: dedupeKey({ companyName: displayCompanyName(job.source || company.source, company.slug, job.companyName || company.name), title: job.title, locationRaw: job.locationRaw, workplace: enriched.workplace }),
    });
  }
  let added = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const result = await pool.query<{ inserted: boolean }>(
      `INSERT INTO jobs (company_id, source, external_id, title, company_name, description_text, location_raw, city, region, country,
          workplace, seniority, us_scope, yoe_min, salary_min, salary_max, salary_currency, salary_interval, w2_only, c2c_friendly,
          no_sponsorship, skill_tags, apply_url, source_url, posted_at, content_hash, dedupe_key, last_seen_at, stale_at, title_relevant)
       SELECT company_id, source, external_id, title, company_name, description_text, location_raw, city, region, country,
          workplace, seniority, us_scope, yoe_min, salary_min, salary_max, salary_currency, salary_interval, w2_only, c2c_friendly,
          no_sponsorship, skill_tags, apply_url, source_url, posted_at, content_hash, dedupe_key, now(), NULL,
          ${titleRelevantPredicate("title")}
       FROM json_populate_recordset(NULL::jobs, $1::json)
       ON CONFLICT (source, external_id) DO UPDATE SET
          title = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.title ELSE jobs.title END,
          company_name = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.company_name ELSE jobs.company_name END,
          description_text = CASE WHEN excluded.description_text <> '' AND (jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL OR length(excluded.description_text) > length(jobs.description_text)) THEN excluded.description_text ELSE jobs.description_text END,
          location_raw = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.location_raw ELSE jobs.location_raw END,
          workplace = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.workplace ELSE jobs.workplace END,
          seniority = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.seniority ELSE jobs.seniority END,
          us_scope = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.us_scope ELSE jobs.us_scope END,
          salary_min = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.salary_min ELSE jobs.salary_min END,
          salary_max = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.salary_max ELSE jobs.salary_max END,
          skill_tags = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.skill_tags ELSE jobs.skill_tags END,
          apply_url = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.apply_url ELSE jobs.apply_url END,
          posted_at = COALESCE(jobs.posted_at, excluded.posted_at, jobs.first_seen_at),
          content_hash = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.content_hash ELSE jobs.content_hash END,
          dedupe_key = CASE WHEN jobs.content_hash IS DISTINCT FROM excluded.content_hash OR jobs.stale_at IS NOT NULL THEN excluded.dedupe_key ELSE jobs.dedupe_key END,
          last_seen_at = now(), stale_at = NULL,
          title_relevant = ${titleRelevantPredicate("excluded.title")}
       RETURNING (xmax = 0) AS inserted`,
      [JSON.stringify(rows.slice(i, i + 500))],
    );
    added += result.rows.filter((row) => row.inserted).length;
  }
  await pool.query(`UPDATE jobs SET posted_at = first_seen_at WHERE company_id = $1 AND posted_at IS NULL`, [company.id]);
  await pool.query(
    `UPDATE jobs SET stale_at = now() WHERE company_id = $1 AND stale_at IS NULL AND NOT (external_id = ANY($2::text[]))`,
    [company.id, [...seen]],
  );
  if (isEworListing(company.name) || incoming.some((job) => isEworListing(job.companyName, job.applyUrl))) {
    await pool.query(EWOR_COLLAPSE_SQL);
  }
  await pool.query(
    `UPDATE companies SET last_synced_at = now(), last_error = NULL, fail_count = 0, open_jobs = $2, us_jobs = $3 WHERE id = $1`,
    [company.id, normalized.length, rows.length],
  );
  return { added, us: rows.length };
}

const HOT_MINUTES = Number(process.env.INGEST_HOT_MINUTES || 50);

/**
 * Freshness first: boards that are hiring in the US (us_jobs > 0) are re-polled every run once they are
 * older than HOT_MINUTES, newest-stale first. Only then does the run spend time on the long tail.
 */
async function claim(limit: number, coldAllowed = true): Promise<Company[]> {
  const hot = await pool.query<Company>(
    `UPDATE companies SET last_synced_at = now()
     WHERE id IN (
       SELECT id FROM companies
       WHERE enabled AND us_jobs > 0 AND source = ANY($2::job_source[])
         AND last_synced_at < now() - ($3 || ' minutes')::interval
       ORDER BY last_synced_at
       LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, name, slug, source, (open_jobs IS NULL) AS first_sync`,
    // a quarter of every batch goes to never-synced / least-recently-synced boards, so newly discovered boards
    // start polling within the hour even when the hot tier alone could fill the run
    [coldAllowed ? Math.ceil(limit * 0.75) : limit, INGEST_SOURCES, String(HOT_MINUTES)],
  );
  if (!coldAllowed) return hot.rows;
  limit -= hot.rows.length;
  // never-synced boards first (never-tried, then least recently tried, so boards that keep failing rotate to the back
  // instead of pinning the head of the queue); once those are done the slot goes back to the hot tier.
  // Boards without US jobs are not re-fetched here: the watch pass re-checks them with a cheap job-count probe.
  const { rows } = await pool.query<Company>(
    `UPDATE companies SET last_synced_at = now()
     WHERE id IN (
       SELECT id FROM companies
       WHERE enabled AND open_jobs IS NULL AND source = ANY($2::job_source[])
       ORDER BY last_synced_at NULLS FIRST, created_at
       LIMIT $1 FOR UPDATE SKIP LOCKED)
     RETURNING id, name, slug, source, (open_jobs IS NULL) AS first_sync`,
    [limit, INGEST_SOURCES],
  );
  if (rows.length < limit && hot.rows.length > 0) {
    const more = await pool.query<Company>(
      `UPDATE companies SET last_synced_at = now()
       WHERE id IN (
         SELECT id FROM companies
         WHERE enabled AND us_jobs > 0 AND source = ANY($2::job_source[]) AND last_synced_at < now() - ($3 || ' minutes')::interval
         ORDER BY last_synced_at
         LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING id, name, slug, source, false AS first_sync`,
      [limit - rows.length, INGEST_SOURCES, String(HOT_MINUTES)],
    );
    rows.push(...more.rows);
  }
  return [...hot.rows, ...rows];
}

let workablePausedUntil = 0;

function classifyError(error: unknown): "not_found" | "transient" | "other" {
  if (error instanceof NotFoundError) return "not_found";
  const message = error instanceof Error ? error.message : String(error);
  if (/Board was not found|Request failed with 404\b|Request failed with 410\b/i.test(message)) return "not_found";
  if (/429|408|401|403|5\d\d|fetch failed|timed out|timeout|ECONNRESET|EAI_AGAIN|ENOTFOUND|aborted|socket|ETIMEDOUT/i.test(message)) {
    return "transient";
  }
  return "other";
}

async function processCompany(company: Company, stats: Record<string, number>) {
  if (company.source === "workable" && Date.now() < workablePausedUntil) {
    await pool.query(`UPDATE companies SET last_synced_at = last_synced_at - interval '40 minutes' WHERE id = $1`, [company.id]);
    return;
  }
  try {
    const normalized = await getBoardAdapter(company.source as IngestSource).fetchJobs({ slug: company.slug, name: company.name });
    const result = await upsert(company, normalized);
    stats.ok += 1;
    stats.added += result.added;
    stats.us += result.us;
  } catch (error) {
    const kind = classifyError(error);
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 200);
    if (company.source === "workable" && /429/.test(message)) {
      workablePausedUntil = Date.now() + 10 * 60_000;
    }
    await pool.query(
      `UPDATE companies SET last_error = $2, fail_count = fail_count + 1, enabled = CASE WHEN $3 THEN false ELSE enabled END WHERE id = $1`,
      [company.id, message, kind === "not_found"],
    );
    stats.failed += 1;
  }
}

async function liveJobs(): Promise<number> {
  const { rows } = await pool.query<{ n: string }>("SELECT n_live_tup AS n FROM pg_stat_user_tables WHERE relname = 'jobs'");
  return Number(rows[0]?.n ?? 0);
}

const LINKED = `AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id)
    AND NOT EXISTS (SELECT 1 FROM job_states s WHERE s.job_id = j.id)
    AND NOT EXISTS (SELECT 1 FROM bulk_items b WHERE b.job_id = j.id)`;

async function reenableTransientBoards(): Promise<void> {
  const r429 = await pool.query(
    `UPDATE companies SET enabled = true, fail_count = 0
     WHERE NOT enabled AND last_error ILIKE '%429%'`,
  );
  const probed = await pool.query(
    `UPDATE companies SET enabled = true, fail_count = GREATEST(fail_count - 2, 0)
     WHERE id IN (
       SELECT id FROM companies
       WHERE NOT enabled
         AND (last_error IS NULL OR (last_error NOT ILIKE '%not found%' AND last_error NOT ILIKE '%failed with 404%' AND last_error NOT ILIKE '%failed with 410%'))
       ORDER BY last_synced_at NULLS FIRST
       LIMIT 300
     )`,
  );
  if ((r429.rowCount ?? 0) + (probed.rowCount ?? 0) > 0) {
    console.log(`re-enabled boards 429=${r429.rowCount ?? 0} transient=${probed.rowCount ?? 0}`);
  }
}

// Recent jobs page: rows leaving `jobs` are copied (id, company, title, url, posted_at, us) into job_archive in the
// same statement, so a posting is in exactly one table. Closed/duplicate rows are not archived. 30 days max.
const ARCHIVE_DAYS = Number(process.env.INGEST_ARCHIVE_DAYS || 30);
const ARCHIVE_MAX_ROWS = Number(process.env.INGEST_ARCHIVE_MAX_ROWS || 900_000); // ~0.3 KB/row => ~270 MB of the 1 GB free branch

async function deleteExpired(where: string, params: string[]): Promise<void> {
  await pool.query(
    `WITH del AS (
       DELETE FROM jobs j WHERE ${where}
       RETURNING j.id, j.company_name, j.title, j.apply_url, j.posted_at, j.first_seen_at, j.us_scope, j.stale_at, j.duplicate_of
     )
     INSERT INTO job_archive (id, company, title, url, posted_at, us)
     SELECT id, company_name, title, apply_url, COALESCE(posted_at, first_seen_at), us_scope <> 'non_us'
     FROM del
     WHERE stale_at IS NULL AND duplicate_of IS NULL
       AND COALESCE(posted_at, first_seen_at) > now() - ${ARCHIVE_DAYS} * interval '1 day'
     ON CONFLICT (id) DO NOTHING`,
    params,
  );
}

async function trimArchive(): Promise<void> {
  await pool.query(`DELETE FROM job_archive WHERE posted_at < now() - ${ARCHIVE_DAYS} * interval '1 day'`);
  // Row budget (deleted rows are reused but never shrink the file): drop the oldest rows beyond it.
  await pool.query(
    `DELETE FROM job_archive WHERE id IN (
       SELECT id FROM job_archive ORDER BY posted_at DESC, id DESC
       OFFSET ${ARCHIVE_MAX_ROWS}
     )`,
  );
}

async function maintain(force = false) {
  await pool.query(`UPDATE jobs SET posted_at = first_seen_at WHERE posted_at IS NULL`);
  // Per-source retain: HN comments stay 40 days; other sources follow retainDays (default 7).
  const JOBGETHER = `(company_name ILIKE 'jobgether%' OR apply_url ILIKE '%jobgether%' OR apply_url ILIKE '%lever.co/jobgether%')`;
  await deleteExpired(
    `COALESCE(posted_at, first_seen_at) < now() - (CASE WHEN j.source = 'hnhiring' THEN 40 ELSE $1 END) * interval '1 day'
       AND NOT ${JOBGETHER}
       ${LINKED}`,
    [String(retainDays)],
  );
  await trimArchive();
  await pool.query(
    `DELETE FROM jobs j
     WHERE j.source = 'hnhiring' AND (j.title ~* 'no longer taking applications' OR j.company_name ~* 'no longer taking applications' OR j.company_name ~* '^update\\b')
       ${LINKED}`,
  );
  await pool.query(
    `DELETE FROM jobs j WHERE stale_at < now() - ($1 || ' days')::interval ${LINKED}`,
    [String(STALE_PRUNE_DAYS)],
  );
  await pool.query(`WITH ranked AS (
      SELECT id, first_value(id) OVER (PARTITION BY dedupe_key ORDER BY length(description_text) DESC, first_seen_at) AS keep
      FROM jobs WHERE stale_at IS NULL)
    UPDATE jobs j SET duplicate_of = NULLIF(r.keep, j.id)
    FROM ranked r WHERE r.id = j.id AND j.duplicate_of IS DISTINCT FROM NULLIF(r.keep, j.id)`);
  // Unmark HN rows collapsed by the old split_part(apply_url, '?', 1) key, then rebuild URL groups
  // while keeping listing query params (id, gh_jid, jobId, …) and using external_id for HN.
  await pool.query(`UPDATE jobs SET duplicate_of = NULL WHERE source = 'hnhiring' AND stale_at IS NULL AND duplicate_of IS NOT NULL`);
  await pool.query(`WITH normalized AS (
      SELECT id,
        CASE
          WHEN source = 'hnhiring' THEN 'hn:' || lower(external_id)
          ELSE lower(regexp_replace(regexp_replace(split_part(split_part(apply_url, '?', 1), '#', 1), '/apply$', ''), '/$', ''))
            || COALESCE((
              SELECT '?' || string_agg(lower(m[1]) || '=' || lower(m[2]), '&' ORDER BY lower(m[1]), lower(m[2]))
              FROM regexp_matches(
                split_part(apply_url, '#', 1),
                '[?&](id|gh_jid|job_?id|jobid|jid|ashby_jid|requisition_?id|req_?id|posting_?id)=([^&]*)',
                'gi'
              ) AS m
              WHERE position('/' || lower(m[2]) || '/' in lower(split_part(split_part(apply_url, '?', 1), '#', 1)) || '/') = 0
            ), '')
        END AS url_key,
        length(description_text) AS richness,
        first_seen_at
      FROM jobs
      WHERE stale_at IS NULL AND apply_url IS NOT NULL AND apply_url <> ''
    ), ranked AS (
      SELECT id, first_value(id) OVER (PARTITION BY url_key ORDER BY richness DESC, first_seen_at) AS keep
      FROM normalized
      WHERE url_key <> ''
    )
    UPDATE jobs j SET duplicate_of = r.keep
    FROM ranked r
    WHERE r.id = j.id AND r.keep <> j.id AND j.duplicate_of IS NULL`);
  await reenableTransientBoards();
  // EWOR: one row per role, ignoring the city-variant spam.
  await pool.query(EWOR_COLLAPSE_SQL);
  // F11: stale jobs on boards that were recrawled but the posting was not seen for 7+ days.
  await pool.query(`UPDATE jobs j SET stale_at = now()
    FROM companies c
    WHERE j.company_id = c.id
      AND j.stale_at IS NULL
      AND j.last_seen_at < now() - interval '7 days'
      AND c.last_synced_at > j.last_seen_at + interval '1 hour'`);
  await pool.query(`UPDATE jobs SET stale_at = now()
    WHERE stale_at IS NULL AND source IN ('himalayas', 'jobicy') AND us_scope = 'non_us'`);
  // Jobgether leftovers: mark stale even when job_states/bulk_items would block a DELETE.
  await pool.query(
    `UPDATE jobs SET stale_at = now()
     WHERE stale_at IS NULL
       AND ${JOBGETHER}
       AND COALESCE(posted_at, first_seen_at) < now() - $1 * interval '1 day'`,
    [String(retainDays)],
  );
  await pool.query(`DELETE FROM companies c
    WHERE c.source = 'hnhiring'
      AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.company_id = c.id)`);

  const { rows } = await pool.query<{ mb: string }>("SELECT pg_database_size(current_database()) / 1048576 AS mb");
  const mb = Number(rows[0].mb);
  if (force || (await liveJobs()) > MAX_JOBS || mb > HARD_MB) {
    console.log(`storage: ${mb}MB on disk, compacting to jobs posted within ${retainDays} days`);
    await deleteExpired(
      `(stale_at IS NOT NULL OR (COALESCE(posted_at, first_seen_at) < now() - (CASE WHEN j.source = 'hnhiring' THEN 40 ELSE $1 END) * interval '1 day' AND NOT ${JOBGETHER})) ${LINKED}`,
      [String(retainDays)],
    );
    await pool.query("VACUUM (ANALYZE) jobs").catch(() => undefined);
  }
  return mb;
}

async function ingestOptionalSources(stats: Record<string, number>): Promise<void> {
  for (const adapter of enabledOptionalAdapters()) {
    try {
      const normalized = await adapter.fetchJobs();
      const groups = new Map<string, typeof normalized>();
      for (const job of normalized) {
        const list = groups.get(job.companyName) ?? [];
        list.push(job);
        groups.set(job.companyName, list);
      }
      for (const [name, group] of groups) {
        const slug = employerSlug(name);
        const inserted = await pool.query<{ id: string; name: string; slug: string; source: string }>(
          `INSERT INTO companies (name, slug, source, careers_url, enabled)
           VALUES ($1, $2, $3::job_source, $4, true)
           ON CONFLICT (source, slug) DO UPDATE SET name = excluded.name, last_synced_at = now()
           RETURNING id, name, slug, source`,
          [name.slice(0, 200), slug, adapter.source, group[0]?.applyUrl ?? null],
        );
        const company = inserted.rows[0];
        if (!company) continue;
        const result = await upsert({ id: company.id, name: company.name, slug: company.slug, source: company.source as Company["source"], first_sync: false }, group);
        stats.ok += 1;
        stats.added += result.added;
        stats.us += result.us;
      }
      console.log(`optional source ${adapter.source} jobs=${normalized.length} companies=${groups.size}`);
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 200);
      console.log(`optional source ${adapter.source} failed: ${message}`);
      stats.failed += 1;
    }
  }
}

process.on("beforeExit", (code) => {
  if (!finished) console.log(`ingest exited before finishing (code ${code}); a request never settled`);
});
let finished = false;

// ---------- watch pass: boards with no US jobs ----------
// Most boards are empty or hire outside the US. Re-fetching all of them every cycle would not fit a 400k-board list, so
// they are re-checked with the same cheap probe discovery uses (job count only, one small request, no DB write when
// nothing changed). A board whose count changed gets the full fetch + US filter; a vanished board is disabled.
const WATCH_MINUTES = Number(process.env.INGEST_WATCH_MINUTES || 7);
const WATCH_CONCURRENCY = Number(process.env.INGEST_WATCH_CONCURRENCY || 64);

type Watched = Company & { open_jobs: number | null };

async function watchPass(stats: Record<string, number>, deadline: number): Promise<void> {
  const w = { probed: 0, changed: 0, gone: 0, transient: 0 };
  const pausedUntil: Record<string, number> = {};
  while (Date.now() < deadline) {
    const { rows } = await pool.query<Watched>(
      `UPDATE companies SET last_synced_at = now()
       WHERE id IN (
         SELECT id FROM companies
         WHERE enabled AND open_jobs IS NOT NULL AND COALESCE(us_jobs, 0) = 0 AND source = ANY($2::job_source[])
         ORDER BY last_synced_at NULLS FIRST
         LIMIT $1 FOR UPDATE SKIP LOCKED)
       RETURNING id, name, slug, source, open_jobs, false AS first_sync`,
      [WATCH_CONCURRENCY * 30, INGEST_SOURCES],
    );
    if (!rows.length) break;
    // interleave ATS so no single API gets all the parallel requests
    const groups = new Map<string, Watched[]>();
    for (const row of rows) groups.set(row.source, [...(groups.get(row.source) ?? []), row]);
    const queue: Watched[] = [];
    for (let i = 0; queue.length < rows.length; i++) for (const g of groups.values()) if (g[i]) queue.push(g[i]);
    const gone: string[] = [];
    const retry: string[] = [];
    let index = 0;
    await Promise.all(
      Array.from({ length: WATCH_CONCURRENCY }, async () => {
        while (index < queue.length) {
          const board = queue[index++];
          if (Date.now() > deadline || (pausedUntil[board.source] ?? 0) > Date.now()) {
            retry.push(board.id);
            continue;
          }
          const probe = await Promise.race([
            probeBoard(board.source as IngestSource, board.slug),
            new Promise<{ ok: false; jobs: 0; retry: true }>((resolve) => setTimeout(() => resolve({ ok: false, jobs: 0, retry: true }), 30_000)),
          ]);
          w.probed++;
          if (probe.retry) {
            w.transient++;
            retry.push(board.id);
            if (board.source === "workable") pausedUntil.workable = Date.now() + 10 * 60_000;
          } else if (!probe.ok) {
            if ("gone" in probe && probe.gone) gone.push(board.id); // only a real 404/410; 403s and redirects are left alone
          } else if (probe.jobs === -1 && Math.random() > 0.125) {
            // count unknown (iCIMS pages): full re-fetch about every 8th sweep instead of every time
          } else if (probe.jobs !== 0 && probe.jobs !== board.open_jobs) {
            if (Date.now() > deadline) {
              retry.push(board.id);
              continue;
            }
            w.changed++;
            await processCompany(board, stats);
            // remember the probe's own count (Workday/SmartRecruiters probes report totals the full fetch caps), so the
            // next sweep only re-fetches when the board really changed; boards that turned out to hire in the US
            // (us_jobs > 0) move to the hot tier and keep their fetched count
            if (probe.jobs > 0) await pool.query(`UPDATE companies SET open_jobs = $2 WHERE id = $1 AND COALESCE(us_jobs, 0) = 0`, [board.id, probe.jobs]);
          }
        }
      }),
    );
    // not-found boards: same rule as a 404 in the full fetch (re-enabled later only for transient errors)
    if (gone.length) {
      w.gone += gone.length;
      await pool.query(`UPDATE companies SET enabled = false, last_error = 'Board was not found', fail_count = fail_count + 1 WHERE id = ANY($1::uuid[])`, [gone]);
    }
    // boards we did not get to (deadline, rate limit) go back to the front of the rotation
    if (retry.length) await pool.query(`UPDATE companies SET last_synced_at = last_synced_at - interval '1 day' WHERE id = ANY($1::uuid[])`, [retry]);
  }
  console.log(`watch pass probed=${w.probed} changed=${w.changed} disabled=${w.gone} transient=${w.transient}`);
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.log("DATABASE_URL is not set; skipping.");
    return;
  }
  const seeded = await seed();
  console.log(`seeded ${seeded} new boards`);
  const stats = { ok: 0, failed: 0, added: 0, us: 0 };
  // full fetches (hot US boards + new boards) get the run minus the watch window; the watch pass then sweeps no-US boards
  const watchMs = Math.min(WATCH_MINUTES, MAX_MINUTES / 2) * 60_000;
  const budgetMs = MAX_MINUTES * 60_000 - watchMs;
  let checks = 0;
  let coldAllowed = true;
  let compacted = false;
  while (Date.now() - started < budgetMs) {
    if (++checks % 5 === 1) {
      const size = await pool.query<{ mb: string }>("SELECT pg_database_size(current_database()) / 1048576 AS mb");
      const live = await liveJobs();
      if (live > MAX_JOBS || Number(size.rows[0].mb) > HARD_MB) {
        if (!compacted) {
          console.log(`storage: ${live} live jobs / ${size.rows[0].mb}MB over budget; compacting`);
          await maintain(true);
          compacted = true;
        } else if (retainDays > MIN_RETAIN_DAYS) {
          retainDays = Math.max(MIN_RETAIN_DAYS, retainDays - 2);
          console.log(`still over budget; keeping only jobs posted within ${retainDays} days`);
          await maintain(true);
        } else if (coldAllowed) {
          console.log("still over budget; refreshing hiring boards only (no new boards this run)");
          coldAllowed = false;
        }
      }
    }
    const batch = await claim(CONCURRENCY * 4, coldAllowed);
    if (batch.length === 0) break;
    let index = 0;
    await Promise.all(
      Array.from({ length: CONCURRENCY }, async () => {
        while (index < batch.length && Date.now() - started < budgetMs + 120_000) {
          const company = batch[index++];
          // Hard per-board deadline: a socket that dies without an error event would otherwise leave a promise that
          // never settles, and Node exits silently (code 0) once nothing else keeps the event loop alive.
          let timer: NodeJS.Timeout | undefined;
          await Promise.race([
            processCompany(company, stats),
            new Promise<void>((resolve) => {
              timer = setTimeout(() => {
                stats.failed++;
                resolve();
              }, 120_000);
            }),
          ]);
          clearTimeout(timer);
        }
      }),
    );
    console.log(`progress ok=${stats.ok} failed=${stats.failed} usJobs=${stats.us} new=${stats.added} t=${Math.round((Date.now() - started) / 1000)}s`);
  }
  await watchPass(stats, Date.now() + watchMs);
  if (linkedBoards.size) {
    const result = await pool
      .query(
        `INSERT INTO board_discovery (source, slug, via)
         SELECT x.source::job_source, x.slug, 'postings' FROM json_to_recordset($1::json) AS x(source text, slug text)
         WHERE NOT EXISTS (SELECT 1 FROM companies c WHERE c.source::text = x.source AND lower(c.slug) = lower(x.slug))
         ON CONFLICT (source, slug) DO NOTHING`,
        [JSON.stringify([...linkedBoards.values()])],
      )
      .catch((error: unknown) => (console.log("linked boards not queued:", String(error).slice(0, 200)), null));
    console.log(`linked boards seen=${linkedBoards.size} queued=${result?.rowCount ?? 0}`);
  }
  await ingestOptionalSources(stats);
  const mb = await maintain();
  await pool.query("VACUUM (ANALYZE) jobs").catch(() => undefined);
  await pool.query("VACUUM (ANALYZE) companies").catch(() => undefined);
  const { rows } = await pool.query(
    `SELECT (SELECT count(*) FROM companies) AS boards, (SELECT count(*) FROM companies WHERE enabled) AS live_boards,
            (SELECT count(*) FROM companies WHERE us_jobs > 0) AS hiring_us,
            (SELECT count(DISTINCT company_id) FROM jobs WHERE stale_at IS NULL) AS companies_with_jobs,
            (SELECT count(*) FROM jobs WHERE stale_at IS NULL AND duplicate_of IS NULL) AS active_jobs`,
  );
  console.log(JSON.stringify({ ...stats, dbMb: mb, ...rows[0] }));
  await revalidateFeedRankViaCron();
  finished = true;
  await pool.end();
}


/** Ask the Next.js ingest route to revalidateTag the feed rank cache. Never logs the secret. */
async function revalidateFeedRankViaCron(): Promise<void> {
  const base = (process.env.APPLYKAR_URL || process.env.AUTH_URL || "").replace(/\/$/, "");
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.log("feed rank revalidate skipped (no origin or cron secret)");
    return;
  }
  const res = await fetch(`${base}/api/cron/ingest?only=revalidate-feed`, {
    headers: { authorization: `Bearer ${secret}` },
    cache: "no-store",
  }).catch((error: unknown) => {
    console.log("feed rank revalidate failed:", error instanceof Error ? error.message : "request failed");
    return null;
  });
  if (res) console.log(`feed rank revalidate status=${res.status}`);
}

main().catch(async (error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  await pool.end().catch(() => undefined);
  process.exit(1);
});
