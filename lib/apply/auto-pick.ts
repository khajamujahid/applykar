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
import type { JobSource, JobType, ScoredJob } from "@/lib/domain";
import { applyTarget } from "@/lib/apply/hosts";
import { searchJobs } from "@/lib/services/jobs";
import { getAnswers, getProfile } from "@/lib/services/profiles";
import { EXTENSION_ONLY_SOURCES, fullDescription, getSettings, queueApply } from "@/lib/apply/pipeline";

/** Roles in his lane (software / data / AI engineering). Titles outside it are never auto-applied. */
const LANE = /\b(software|developer|full[- ]?stack|back[- ]?end|front[- ]?end|python|machine learning|ml|ai|mlops|llm|gen ?ai|data (engineer|engineering|scientist|science|platform|infrastructure)|analytics engineer|platform engineer(ing)?|cloud (engineer|platform|devops|infrastructure)|devops|sre|site reliability|forward[- ]deployed|etl|integration engineer|applications? engineer|api)\b/i;
const OUT_OF_LANE = /\b(sales|account (executive|manager)|marketing|controller|accountant|recruit(er|ing)|nurse|mechanical|electrical|civil|hardware|manufacturing|field service|technician|financial|finance|legal|counsel|hr\b|customer success|support specialist|product designer|copywriter|(project|program|product) manager|journalist|reporter|writer|strategist|growth|billing|logistics|supply chain|material flow|body shop|smart factory|physical design|soc\b|asic|rtl\b|fpga|silicon|power engineer|network engineer|ot security|security operations|salesforce|business analyst|solutions analyst|incident response|data center|ground systems|military|aircraft|analyst relations|people analyst|revenue analyst|grc)\b/i;
export function inLane(title: string): boolean {
  return LANE.test(title) && !OUT_OF_LANE.test(title);
}

/** Postings that explicitly require a clearance: TS/SCI, Top Secret, Secret clearance, DoD clearance, active clearance, ITAR. */
const CLEARANCE_RE = /\bts\s*\/\s*sci\b|\btop[- ]secret\b|\bsecret (security )?clearance\b|\b(dod|department of defense)\b[^.\n]{0,30}\bclearance\b|\b(active|current|valid|existing)\b[^.\n]{0,25}\b(security )?clearance\b|\bclearance (is )?required\b|\b(must|should) (have|hold|possess|obtain)\b[^.\n]{0,30}\bclearance\b|\bitar\b/i;
const OPTIONAL_RE = /\b(preferred|a plus|nice to have|desirable|desired|bonus|not required|no clearance|clearance not|ability to obtain)\b/i;
export function requiresClearance(text: string): boolean {
  // A sentence that only prefers a clearance ("Active Secret clearance preferred") is not a requirement.
  return text.split(/[.\n;]+/).some((s) => CLEARANCE_RE.test(s) && !OPTIONAL_RE.test(s));
}

/** Postings limited to U.S. citizens. Ordinary "authorized to work in the U.S." wording is not matched. */
const CITIZEN_ONLY_RE = /u\.?s\.?\s+citizens?\s+only|must be a u\.?s\.?\s+citizen|u\.?s\.?\s+citizenship\s+(is\s+)?required|\bitar\b/i;
export function requiresCitizenship(text: string): boolean {
  return CITIZEN_ONLY_RE.test(text);
}

/** True when the saved U.S. citizen answer is No (he is a Green Card holder), so citizens-only jobs are skipped. */
export function isNotCitizen(savedAnswer: string | null | undefined): boolean {
  return /^\s*no\b/i.test(savedAnswer ?? "");
}

/** True when the saved clearance answer is No / None and the resume mentions no clearance (never guessed, never filled). */
export function lacksClearance(savedAnswer: string | null | undefined, resumeText: string): boolean {
  return /^\s*(no|none)\b/i.test(savedAnswer ?? "") && !/\bclearance\b|\bts\s*\/\s*sci\b|\btop secret\b/i.test(resumeText);
}

/** Non-English job description: foreign function words clearly outnumber English ones. */
export function isNonEnglishDescription(text: string): boolean {
  const sample = ` ${text.slice(0, 4000).toLowerCase()} `;
  const count = (re: RegExp) => (sample.match(re) ?? []).length;
  const english = count(/\s(the|and|you|with|for|our|will|are|your)\s/g);
  const foreign = count(/\s(und|der|die|das|wir|het|een|wij|les|des|nous|vous|para|con|los|las|una|que|per|della|sie|ihre)\s/g);
  return foreign >= 12 && foreign > english * 1.5;
}

const CLOSED_JD_RE = /no longer accepting applications|this (job|position|posting) (is )?(no longer available|has (been )?(closed|filled|expired))|position has been filled|job (posting )?(has )?expired/i;

/**
 * Why a full job description can't be finished by the bot (checked before queueing), or null. Clearance / citizenship
 * follow his saved answers; closed and non-English postings are always skipped.
 */
export function descriptionBlocker(text: string, opts: { skipClearance: boolean; skipCitizenOnly: boolean }): string | null {
  if (!text.trim()) return null;
  if (CLOSED_JD_RE.test(text.slice(0, 3000))) return "closed";
  if (opts.skipClearance && requiresClearance(text)) return "clearance";
  if (opts.skipCitizenOnly && requiresCitizenship(text)) return "citizenship";
  if (isNonEnglishDescription(text)) return "non_english";
  return null;
}

/** Per-ATS and per-company outcomes of past attempts, used to put captcha-light sites first (never to solve captchas). */
export type OutcomeStats = { ats: Record<string, { n: number; captcha: number; applied: number }>; company: Record<string, { n: number; captcha: number }> };

/** Captcha rate with a mild prior (so one captcha on a new site is not a verdict). */
export function captchaRate(s: { n: number; captcha: number } | undefined): number {
  return ((s?.captcha ?? 0) + 0.25) / ((s?.n ?? 0) + 1);
}

/** ATSes that rarely show a captcha on a first try; they get a small head start before any history exists. */
const CAPTCHA_LIGHT = new Set(["greenhouse", "ashby", "workable", "smartrecruiters", "bamboohr", "recruitee", "breezy", "jazzhr", "rippling"]);

/**
 * Ranking score for picking: the match score, nudged toward sites that finish without a captcha: up to -30 for an ATS
 * whose past attempts mostly hit captchas, up to -20 for a company that already showed one, and a small head start
 * for captcha-light ATSes and ones that have submitted before.
 */
export function adjustedScore(score: number, ats: string | null, company: string, stats: OutcomeStats): number {
  const a = ats ? stats.ats[ats] : undefined;
  const c = stats.company[company.toLowerCase()];
  let adj = score - 30 * captchaRate(a) - (c && c.captcha > 0 ? 20 * Math.min(1, c.captcha / Math.max(1, c.n)) : 0);
  if (ats && CAPTCHA_LIGHT.has(ats)) adj += 3;
  if (a && a.applied > 0) adj += Math.min(6, a.applied * 2);
  return adj;
}

export const AUTO_MIN_SCORE = Number(process.env.AUTO_MIN_SCORE || 55);

/** Job types he takes: full-time always; contract when he prefers C2C (his profile does). */
export function allowedJobTypes(prefersC2c: boolean): JobType[] {
  return prefersC2c ? ["full_time", "contract"] : ["full_time"];
}

/** Pure filter over ranked jobs (unit-tested): no existing application, allowed type, guards, score floor. */
export function pickJobs(
  ranked: (Pick<ScoredJob, "id" | "score" | "jobType" | "w2Only" | "usScope" | "applicationStatus"> & { title?: string; clearanceRequired?: boolean; citizenOnly?: boolean })[],
  opts: { types: JobType[]; skipClearance?: boolean; skipCitizenOnly?: boolean; skipW2Only: boolean; usaOnly: boolean; minScore: number; limit: number; supported: (id: string) => boolean },
): string[] {
  const out: string[] = [];
  for (const j of ranked) {
    if (out.length >= opts.limit) break;
    if (j.applicationStatus) continue;
    if (!opts.types.includes(j.jobType)) continue;
    if (opts.skipW2Only && j.w2Only) continue;
    if (opts.skipClearance && j.clearanceRequired) continue;
    if (opts.skipCitizenOnly && j.citizenOnly) continue;
    if (opts.usaOnly && j.usScope === "non_us") continue;
    if (j.score < opts.minScore) continue;
    if (j.title !== undefined && !inLane(j.title)) continue;
    if (!opts.supported(j.id)) continue;
    out.push(j.id);
  }
  return out;
}

function byIdTitle(list: { id: string; title: string }[], id: string): string {
  return list.find((j) => j.id === id)?.title ?? "";
}

async function countSince(where: ReturnType<typeof sql>): Promise<number> {
  const rows = await getDb().execute(sql`SELECT count(*)::int AS n FROM applications WHERE ${where}`);
  const list = ("rows" in rows ? rows.rows : rows) as { n: number }[];
  return Number(list[0]?.n ?? 0);
}

/** Outcomes of every finished attempt so far, grouped by ATS and company. */
export async function loadOutcomeStats(profileId: string): Promise<OutcomeStats> {
  const rows = await getDb().execute(sql`
    SELECT j.source, j.external_id, j.apply_url, j.company_name, a.status, a.missing
    FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.profile_id = ${profileId}::uuid AND a.status NOT IN ('queued', 'applying')`);
  const list = ("rows" in rows ? rows.rows : rows) as { source: string; external_id: string; apply_url: string; company_name: string; status: string; missing: string[] | null }[];
  const stats: OutcomeStats = { ats: {}, company: {} };
  for (const r of list) {
    const ats = applyTarget({ source: r.source, externalId: r.external_id, applyUrl: r.apply_url } as never)?.source ?? r.source;
    const captcha = (r.missing ?? []).some((m) => /^needs you: captcha/i.test(m));
    const a = (stats.ats[ats] ??= { n: 0, captcha: 0, applied: 0 });
    a.n += 1; if (captcha) a.captcha += 1; if (r.status === "applied") a.applied += 1;
    const c = (stats.company[r.company_name.toLowerCase()] ??= { n: 0, captcha: 0 });
    c.n += 1; if (captcha) c.captcha += 1;
  }
  return stats;
}

/**
 * Queue the next batch for background auto-apply. Returns what it picked (dry: picks without queueing).
 * Does nothing unless Background auto-apply is ON (or `force` for a dry run).
 */
export async function autoQueue(options: { dry?: boolean; force?: boolean; limit?: number; /** Only these ATSs (e.g. a test cohort). */ sources?: string[] } = {}): Promise<{ on: boolean; picked: { id: string; title: string; companyName: string; score: number; jobType: string }[]; reason?: string }> {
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
  const filters = { jobTypes: types, postedWithinDays: settings?.sevenDaysOnly === false ? undefined : 7, limit: 200, ...(options.sources ? { sources: options.sources as JobSource[] } : {}) };
  // Recommended (title-relevant, ranked). Outside a Next.js request (worker / plain Node) its data cache is missing,
  // so fall back to Newest, which scores the same way without the cache; the lane check below keeps titles relevant.
  // Newest scores only what it fetches, so it looks much deeper (200 newest left ~1 pickable job after the guards).
  const result = await searchJobs(profileId, { ...filters, tab: "recommended" }).catch(() => searchJobs(profileId, { ...filters, limit: 2000, tab: "newest" }));
  const ids = result.jobs.map((j) => j.id);
  const rows = ids.length ? await getDb().select({ id: jobs.id, source: jobs.source, externalId: jobs.externalId, applyUrl: jobs.applyUrl, w2Only: jobs.w2Only, usScope: jobs.usScope, description: jobs.descriptionText }).from(jobs).where(inArray(jobs.id, ids)) : [];
  // Workday / SmartRecruiters block cloud IPs: on Vercel / GitHub Actions they're left for the extension's Queue Mode.
  const cloud = Boolean(process.env.VERCEL || process.env.GITHUB_ACTIONS);
  const extensionOnly = new Set<string>(EXTENSION_ONLY_SOURCES);
  const supported = new Set(rows.filter((r) => { const t = applyTarget(r); return t && !(cloud && extensionOnly.has(t.source)) && (!options.sources || options.sources.includes(t.source)); }).map((r) => r.id));
  const meta = new Map(rows.map((r) => [r.id, r]));
  // Captcha-light sites first: rank by the score adjusted with what past runs learned about each ATS and company.
  const stats = await loadOutcomeStats(profileId).catch(() => ({ ats: {}, company: {} }) as OutcomeStats);
  const rank = (j: { id: string; score: number; companyName: string }) => {
    const r = meta.get(j.id);
    return adjustedScore(j.score, r ? (applyTarget(r)?.source ?? null) : null, j.companyName, stats);
  };
  const savedAnswers = (await getAnswers(profileId).catch(() => [])) as { key: string; answer: string }[];
  const savedAnswer = (key: string) => savedAnswers.find((a) => a.key === key)?.answer;
  const skipClearance = lacksClearance(savedAnswer("security_clearance"), profile.resumeText ?? "");
  const skipCitizenOnly = isNotCitizen(savedAnswer("us_citizen"));
  const ranked = [...result.jobs].sort((x, y) => rank(y) - rank(x)).map((j) => ({ ...j, w2Only: Boolean(meta.get(j.id)?.w2Only), clearanceRequired: requiresClearance(`${j.title} ${meta.get(j.id)?.description ?? ""}`), citizenOnly: requiresCitizenship(`${j.title} ${meta.get(j.id)?.description ?? ""}`), usScope: (meta.get(j.id)?.usScope ?? "unknown") as ScoredJob["usScope"] }));
  const candidates = pickJobs(ranked, { types, skipClearance, skipCitizenOnly, skipW2Only: profile.skipW2Only, usaOnly: profile.usaOnly, minScore: AUTO_MIN_SCORE, limit: room * 3, supported: (id) => supported.has(id) });
  // Full-description check before queueing (the excerpt misses most clearance / citizenship / closed wording).
  const picks: string[] = [];
  const seen = new Set<string>();
  for (const id of candidates) {
    if (picks.length >= room) break;
    const text = await fullDescription(id).catch(() => meta.get(id)?.description ?? "");
    if (descriptionBlocker(`${byIdTitle(result.jobs, id)} ${text}`, { skipClearance, skipCitizenOnly })) continue;
    // The same title at the same company (multi-location duplicates) is applied to once.
    const j = result.jobs.find((x) => x.id === id);
    const dupKey = j ? `${j.companyName}|${j.title}`.toLowerCase() : id;
    if (seen.has(dupKey)) continue;
    seen.add(dupKey);
    picks.push(id);
  }
  const byId = new Map(result.jobs.map((j) => [j.id, j]));
  if (!options.dry) for (const id of picks) await queueApply(profileId, id);
  return { on: true, picked: picks.map((id) => { const j = byId.get(id)!; return { id, title: j.title, companyName: j.companyName, score: j.score, jobType: j.jobType }; }) };
}
