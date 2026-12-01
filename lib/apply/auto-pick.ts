/**
 * Background auto-apply job picker. When Background auto-apply is ON, each worker run queues the best new matches for
 * the active profile, up to the batch size and the daily limit. The guards come from his settings:
 *  - USA only and skip W2-only (searchJobs applies the profile's usaOnly / skipW2Only);
 *  - full-time and contract/C2C roles only (no part-time or internships);
 *  - posted in the last 7 days when "7 days only" is on;
 *  - only career sites the engine can fill, and never a job that already has an application (any status).
 * Captchas are never bypassed and required fields are never left empty: those jobs end as Skipped (pipeline).
 */
import { inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { jobs } from "@/lib/db/schema";
import type { JobType, ScoredJob } from "@/lib/domain";
import { applyTarget } from "@/lib/apply/hosts";
import { searchJobs } from "@/lib/services/jobs";
import { getProfile } from "@/lib/services/profiles";
import { getSettings, queueApply } from "@/lib/apply/pipeline";

/** Roles in his lane (software / data / AI engineering). Titles outside it are never auto-applied. */
const LANE = /\b(software|developer|engineer|engineering|full[- ]?stack|back[- ]?end|front[- ]?end|data|python|sql|machine learning|ml|ai|scientist|analyst|platform|cloud|devops|sre|etl)\b/i;
const OUT_OF_LANE = /\b(sales|account (executive|manager)|marketing|controller|accountant|recruit(er|ing)|nurse|mechanical|electrical|civil|hardware|manufacturing|field service|technician|financial|finance|legal|counsel|hr\b|customer success|support specialist|product designer|copywriter)\b/i;
export function inLane(title: string): boolean {
  return LANE.test(title) && !OUT_OF_LANE.test(title);
}

export const AUTO_MIN_SCORE = Number(process.env.AUTO_MIN_SCORE || 55);

/** Job types he takes: full-time always; contract when he prefers C2C (his profile does). */
export function allowedJobTypes(prefersC2c: boolean): JobType[] {
  return prefersC2c ? ["full_time", "contract"] : ["full_time"];
}

/** Pure filter over ranked jobs (unit-tested): no existing application, allowed type, guards, score floor. */
export function pickJobs(
  ranked: (Pick<ScoredJob, "id" | "score" | "jobType" | "w2Only" | "usScope" | "applicationStatus"> & { title?: string })[],
  opts: { types: JobType[]; skipW2Only: boolean; usaOnly: boolean; minScore: number; limit: number; supported: (id: string) => boolean },
): string[] {
  const out: string[] = [];
  for (const j of ranked) {
    if (out.length >= opts.limit) break;
    if (j.applicationStatus) continue;
    if (!opts.types.includes(j.jobType)) continue;
    if (opts.skipW2Only && j.w2Only) continue;
    if (opts.usaOnly && j.usScope === "non_us") continue;
    if (j.score < opts.minScore) continue;
    if (j.title !== undefined && !inLane(j.title)) continue;
    if (!opts.supported(j.id)) continue;
    out.push(j.id);
  }
  return out;
}

async function countSince(where: ReturnType<typeof sql>): Promise<number> {
  const rows = await getDb().execute(sql`SELECT count(*)::int AS n FROM applications WHERE ${where}`);
  const list = ("rows" in rows ? rows.rows : rows) as { n: number }[];
  return Number(list[0]?.n ?? 0);
}

/**
 * Queue the next batch for background auto-apply. Returns what it picked (dry: picks without queueing).
 * Does nothing unless Background auto-apply is ON (or `force` for a dry run).
 */
export async function autoQueue(options: { dry?: boolean; force?: boolean; limit?: number } = {}): Promise<{ on: boolean; picked: { id: string; title: string; companyName: string; score: number; jobType: string }[]; reason?: string }> {
  const settings = await getSettings();
  if (!settings?.autoApply && !options.force) return { on: false, picked: [], reason: "Background auto-apply is off" };
  const profileId = settings?.activeProfileId;
  if (!profileId) return { on: true, picked: [], reason: "No active profile" };
  const profile = await getProfile(profileId, settings?.email ?? undefined);
  if (!profile) return { on: true, picked: [], reason: "Active profile not found" };
  // Daily limit counts everything started today (submitted, in flight or skipped), so a bad day can't loop forever.
  const startedToday = await countSince(sql`profile_id = ${profileId}::uuid AND created_at >= date_trunc('day', now())`);
  const inFlight = await countSince(sql`profile_id = ${profileId}::uuid AND status IN ('queued', 'applying')`);
  const room = Math.max(0, Math.min(options.limit ?? settings?.batchSize ?? 20, (settings?.dailyLimit ?? 50) - startedToday) - inFlight);
  if (!room) return { on: true, picked: [], reason: inFlight ? "Previous batch still running" : "Daily limit reached" };
  const types = allowedJobTypes(profile.prefersC2c);
  const filters = { jobTypes: types, postedWithinDays: settings?.sevenDaysOnly === false ? undefined : 7, limit: 200 };
  // Recommended (title-relevant, ranked). Outside a Next.js request (worker / plain Node) its data cache is missing,
  // so fall back to Newest, which scores the same way without the cache; the lane check below keeps titles relevant.
  const result = await searchJobs(profileId, { ...filters, tab: "recommended" }).catch(() => searchJobs(profileId, { ...filters, tab: "newest" }));
  const ids = result.jobs.map((j) => j.id);
  const rows = ids.length ? await getDb().select({ id: jobs.id, source: jobs.source, externalId: jobs.externalId, applyUrl: jobs.applyUrl, w2Only: jobs.w2Only, usScope: jobs.usScope }).from(jobs).where(inArray(jobs.id, ids)) : [];
  const supported = new Set(rows.filter((r) => applyTarget(r)).map((r) => r.id));
  const meta = new Map(rows.map((r) => [r.id, r]));
  const ranked = [...result.jobs].sort((x, y) => y.score - x.score).map((j) => ({ ...j, w2Only: Boolean(meta.get(j.id)?.w2Only), usScope: (meta.get(j.id)?.usScope ?? "unknown") as ScoredJob["usScope"] }));
  const picks = pickJobs(ranked, { types, skipW2Only: profile.skipW2Only, usaOnly: profile.usaOnly, minScore: AUTO_MIN_SCORE, limit: room, supported: (id) => supported.has(id) });
  const byId = new Map(result.jobs.map((j) => [j.id, j]));
  if (!options.dry) for (const id of picks) await queueApply(profileId, id);
  return { on: true, picked: picks.map((id) => { const j = byId.get(id)!; return { id, title: j.title, companyName: j.companyName, score: j.score, jobType: j.jobType }; }) };
}
