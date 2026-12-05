import { assertPublicUrl } from "@/lib/url-safety";
/**
 * Background apply pipeline (Tsenta-style): queue -> tailor resume to the JD -> open the ATS form -> fill saved answers +
 * upload the tailored PDF -> submit only when Background auto-apply is ON (otherwise stop before submit) -> proof.
 * Runs inside a Vercel function (instant, serverless Chromium) and in the GitHub worker (backup / cron).
 */
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Browser } from "playwright-core";
import { getDb } from "@/lib/db/client";
import { applications, jobDetails, jobs, companies, ownerSettings, profiles, tailoredResumes, applyRuns } from "@/lib/db/schema";
import type { ApplicationStatus } from "@/lib/domain";
import { fetchJobDescription } from "@/lib/jobs/details";
import { applyTarget } from "@/lib/apply/hosts";
import { CAPTCHA_MISSING, isHumanChallenge, isSiteBlocked } from "@/lib/apply/challenge";
import { applyContextOptions, stealthPage } from "@/lib/apply/session";
import { liveClaimsSql, macOnline } from "@/lib/apply/heartbeat";
import { handleCaptcha, MANUAL_REVIEW_MISSING } from "@/lib/apply/manual-review";
import { mailWaiter } from "@/lib/apply/mail-wait";
import { OWNER_NAME } from "@/lib/profile/defaults";
import { getAnswers, getProfile, rememberQuestions, saveAutoAnswers } from "@/lib/services/profiles";
import { autoAnswer, NON_ENGLISH_MISSING, totalYears, type AutoContext } from "@/lib/profile/auto-answer";
import { draftAnswersWithLlm, LLM_SOURCE, persistableAnswer, type LlmStats } from "@/lib/profile/llm-answer";
import { chat } from "@/lib/ai/gateway";
import { parseResumeText, validateTailored } from "@/lib/resume/parse-text";
import { tailorResume } from "@/lib/resume/tailor";
import { resumePdf } from "@/lib/resume/pdf";
import type { ResumeData } from "@/lib/resume/types";

export type AppEvent = { at: string; kind: string; text: string };

const now = () => new Date().toISOString();

/** Readable one-line step log for long-running workers (the Mac worker sets APPLY_LOG_STEPS=1; pm2 shows it). */
export function stepLog(id: string, kind: string, text: string, extra: Record<string, unknown> = {}) {
  if (process.env.APPLY_LOG_STEPS !== "1") return;
  console.log(JSON.stringify({ at: now(), evt: kind, app: id.slice(0, 8), text: text.replace(/\s+/g, " ").slice(0, 300), ...extra }));
}

async function addEvent(id: string, kind: string, text: string, patch: Partial<typeof applications.$inferInsert> = {}) {
  const event: AppEvent = { at: now(), kind, text };
  stepLog(id, kind, text, patch.status ? { status: patch.status } : {});
  await getDb()
    .update(applications)
    .set({ ...patch, events: sql`${applications.events} || ${JSON.stringify([event])}::jsonb`, updatedAt: new Date() })
    .where(eq(applications.id, id));
}

/** One application event per AI call: counts, error code, latency, model. No prompts, answers or keys. */
export function llmStatsText(st: LlmStats): string {
  return `AI call: asked ${st.askedCount}, answered ${st.answeredCount}, dropped ${st.droppedOptionMismatch} (option mismatch), null ${st.nullCount}${st.errorCode ? `, error ${st.errorCode}` : ""}, ${st.latencyMs} ms${st.model ? `, ${st.model}` : ""}`;
}

export async function getSettings() {
  const rows = await getDb().select().from(ownerSettings).where(eq(ownerSettings.id, "owner")).limit(1);
  return rows[0] ?? null;
}

/** Full description (cached). Falls back to the stored excerpt. */
export async function fullDescription(jobId: string): Promise<string> {
  const db = getDb();
  const cached = await db.select().from(jobDetails).where(eq(jobDetails.jobId, jobId)).limit(1);
  if (cached[0]) return cached[0].description;
  const rows = await db
    .select({ source: jobs.source, externalId: jobs.externalId, slug: companies.slug, applyUrl: jobs.applyUrl, sourceUrl: jobs.sourceUrl, excerpt: jobs.descriptionText })
    .from(jobs)
    .innerJoin(companies, eq(companies.id, jobs.companyId))
    .where(eq(jobs.id, jobId))
    .limit(1);
  const row = rows[0];
  if (!row) return "";
  const text = await fetchJobDescription({ source: row.source, externalId: row.externalId, companySlug: row.slug, applyUrl: row.applyUrl, sourceUrl: row.sourceUrl });
  if (text.length > 200) {
    await db.insert(jobDetails).values({ jobId, description: text.slice(0, 40_000) }).onConflictDoNothing();
    return text;
  }
  return row.excerpt ?? "";
}

/** Queue an application instantly (status Queued). Returns the application id. */
/**
 * Queue an application instantly (status Queued). `submit: true` records that the owner explicitly asked to apply
 * (Apply button, "Save answers & submit", "Submit now"), so it is submitted even when Background auto-apply is off.
 * Re-queues from Needs info / Ready / Failed / Withdrawn, and from Applying when that run died (>10 min old).
 */
export async function queueApply(profileId: string, jobId: string, options: { submit?: boolean } = {}): Promise<{ id: string; status: ApplicationStatus }> {
  const db = getDb();
  const existing = await db.select().from(applications).where(and(eq(applications.profileId, profileId), eq(applications.jobId, jobId))).limit(1);
  const current = existing[0];
  const staleApplying = current?.status === "applying" && Date.now() - new Date(current.updatedAt).getTime() > 10 * 60_000;
  if (current && ["applied", "assessment", "interview", "offer", "rejected"].includes(current.status)) return { id: current.id, status: current.status };
  if (current && current.status === "applying" && !staleApplying) return { id: current.id, status: current.status };
  const job = (await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1))[0];
  if (!job) throw new Error("Job not found");
  const snapshot = {
    title: job.title,
    companyName: job.companyName,
    applyUrl: job.applyUrl,
    sourceUrl: job.sourceUrl,
    locationRaw: job.locationRaw,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    salaryInterval: job.salaryInterval,
    postedAt: job.postedAt?.toISOString() ?? null,
    source: job.source,
    submit: Boolean(options.submit || (current?.jobSnapshot as { submit?: boolean } | null)?.submit),
  };
  const event: AppEvent = { at: now(), kind: "queued", text: "Queued for background apply" };
  const rows = await db
    .insert(applications)
    .values({ profileId, jobId, status: "queued", jobSnapshot: snapshot, events: [event] })
    .onConflictDoUpdate({
      target: [applications.profileId, applications.jobId],
      set: { status: "queued", jobSnapshot: snapshot, events: sql`${applications.events} || ${JSON.stringify([event])}::jsonb`, updatedAt: new Date() },
    })
    .returning({ id: applications.id });
  return { id: rows[0]!.id, status: "queued" };
}

/** Atomically move up to `limit` queued applications to Applying. */
/** Applications stuck in "applying" (the function was cut off) are failed, not retried, so a bad page can't loop and burn quota. */
export async function failStuckApplications(): Promise<void> {
  await getDb().execute(sql`
    UPDATE applications
    SET status = 'failed', updated_at = now(),
        proof_note = coalesce(nullif(proof_note, ''), 'Timed out while filling the form (the run was cut off before it finished).'),
        events = coalesce(events, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now(), 'kind', 'failed', 'text', 'Timed out while filling the form. Use Retry on this application or open the original job link.'))
    WHERE status = 'applying' AND updated_at < now() - interval '10 minutes' ${liveClaimsSql()}`);
}

/** What a finished row shows as its note: the flow's own note, else its error, so a failed row is never blank. */
export function proofNoteFor(result: { proofNote?: string | null; error?: string | null; status?: string }): string | null {
  const note = (result.proofNote || result.error || "").trim();
  if (note) return note.slice(0, 2000);
  return result.status === "failed" ? "The form could not be completed (no error detail from the career site)." : null;
}

/** ATSs whose flows run longer than Vercel's 300s function limit: on Vercel they stay queued for the GitHub apply worker. */
export const WORKER_ONLY_SOURCES = ["workday", "icims", "amazon"] as const;
/**
 * ATSs whose CloudFront/WAF rejects datacenter IPs (GitHub Actions, Vercel): left for the Chrome extension's Queue Mode
 * on his own browser. Only a local run (his machine) still claims them.
 */
export const EXTENSION_ONLY_SOURCES = ["workday", "smartrecruiters"] as const;
export const EXTENSION_MISSING = "Needs you: finish in Chrome extension";

const SOURCE_URL_RE: Record<string, string> = {
  workday: "myworkdayjobs\\.com|myworkdaysite\\.com",
  icims: "icims\\.com",
  amazon: "amazon\\.jobs",
  smartrecruiters: "smartrecruiters\\.com",
};

export function excludedSourcesForRuntime(env: NodeJS.ProcessEnv = process.env): string[] {
  // The Mac worker runs his real Chrome on his home connection: it takes Workday / SmartRecruiters too.
  if (env.APPLY_RUNTIME === "mac") return [];
  if (env.VERCEL) return [...new Set([...WORKER_ONLY_SOURCES, ...EXTENSION_ONLY_SOURCES])];
  if (env.GITHUB_ACTIONS) return [...EXTENSION_ONLY_SOURCES];
  return [];
}

/** Apply-URL regex for the excluded sources (by host), or null when none have a known host. */
export function excludedUrlRe(excludeSources: string[]): string | null {
  const parts = excludeSources.map((s) => SOURCE_URL_RE[s]).filter(Boolean);
  return parts.length ? `(${parts.join("|")})` : null;
}

/** SQL filter on applications (alias-free) that drops jobs from the excluded ATSs, by job source or apply URL host. */
export function excludeSql(excludeSources: string[]) {
  if (!excludeSources.length) return sql``;
  const re = excludedUrlRe(excludeSources);
  return re
    ? sql`AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = applications.job_id AND (j.source::text = ANY(${sql.param(excludeSources)}::text[]) OR j.apply_url ~* ${re}))`
    : sql`AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = applications.job_id AND j.source::text = ANY(${sql.param(excludeSources)}::text[]))`;
}

/**
 * On a datacenter runtime, queued Workday / SmartRecruiters applications go to Needs info with an "Open in Chrome
 * extension" marker (Queue Mode picks them up) instead of burning worker minutes on a guaranteed WAF block.
 */
export async function routeExtensionOnly(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (!env.VERCEL && !env.GITHUB_ACTIONS) return 0;
  // A Mac worker is online: leave Workday / SmartRecruiters queued for it instead of sending them to the extension.
  if (await macOnline()) return 0;
  const sources = [...EXTENSION_ONLY_SOURCES];
  const re = excludedUrlRe(sources)!;
  const note = "Workday / SmartRecruiters block automated browsers on cloud servers. Finish it with the Applykar Chrome extension (Start Queue).";
  const result = await getDb().execute(sql`
    UPDATE applications SET status = 'needs_info', updated_at = now(),
      missing = ARRAY[${EXTENSION_MISSING}::text],
      proof_note = ${note},
      events = coalesce(events, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now(), 'kind', 'extension_queue', 'text', ${note}::text))
    WHERE status = 'queued' AND EXISTS (SELECT 1 FROM jobs j WHERE j.id = applications.job_id AND (j.source::text = ANY(${sql.param(sources)}::text[]) OR j.apply_url ~* ${re}))
    RETURNING id`);
  const rows = ("rows" in result ? result.rows : result) as unknown[];
  return rows.length;
}

export async function claimQueued(limit: number, onlyId?: string, excludeSources: string[] = []): Promise<{ id: string; profileId: string; jobId: string }[]> {
  const result = await getDb().execute(sql`
    UPDATE applications SET status = 'applying', updated_at = now()
    WHERE id IN (
      SELECT id FROM applications WHERE status = 'queued' AND updated_at <= now() ${onlyId ? sql`AND id = ${onlyId}::uuid` : sql``} ${excludeSql(excludeSources)}
      ORDER BY updated_at ASC LIMIT ${limit} FOR UPDATE SKIP LOCKED
    )
    RETURNING id, profile_id, job_id`);
  const rows = ("rows" in result ? result.rows : result) as { id: string; profile_id: string; job_id: string }[];
  return rows.map((r) => ({ id: r.id, profileId: r.profile_id, jobId: r.job_id }));
}

function ownerEmail(settingsEmail: string | null | undefined): string {
  const allowed = (process.env.ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim()).filter((e) => e.includes("@"));
  return settingsEmail || allowed[0] || "";
}

/** Tailor + store the resume for one application. Returns the PDF (or null when the profile has no structured resume). */
/**
 * The resume header shows the name exactly as the base resume has it (reference: "Khaja Mujahiddin"). It used to be
 * extended to the full legal name; that made the generated PDFs differ from Khaja's template, so it is now a no-op.
 */
export function withOwnerName(base: ResumeData, _ownerName = OWNER_NAME): ResumeData {
  return base;
}

function resumeFilename(base: ResumeData | null): string {
  const p = base?.personalInformation;
  return `${[p?.firstName, p?.lastName].filter(Boolean).join("_").replace(/[^\w-]+/g, "") || "Resume"}_Resume.pdf`;
}

/**
 * Tailor + validate + render + save, shared by "Tailor now" and the apply path so both produce the same checked file.
 * When the resume and job are unchanged since the last saved tailored PDF, that exact PDF is reused, so the bytes
 * uploaded to the ATS are the bytes shown under Tailored resume.
 */
async function tailoredPdf(
  app: { id: string; profileId: string; jobId: string },
  base: ResumeData,
  browser?: Browser,
): Promise<{ pdf: Buffer; score: number; reused: boolean } | { problem: string }> {
  const db = getDb();
  const job = (await db.select().from(jobs).where(eq(jobs.id, app.jobId)).limit(1))[0];
  if (!job) return { problem: "job not found" };
  const description = await fullDescription(app.jobId);
  const inputHash = createHash("sha256").update(JSON.stringify([base, job.title, job.companyName, description, job.skillTags ?? []])).digest("hex");
  const previous = await latestTailored(app.id);
  if (previous?.pdf && previous.inputHash === inputHash && !validateTailored(base, previous.data as ResumeData)) {
    return { pdf: Buffer.from(previous.pdf), score: previous.matchScore ?? 0, reused: true };
  }
  const tailored = await tailorResume(base, { title: job.title, companyName: job.companyName, description, skillTags: job.skillTags });
  const problem = validateTailored(base, tailored.data);
  if (problem) return { problem };
  const pdf = await resumePdf(tailored.data, browser);
  if (!(pdf.length > 2000 && pdf.subarray(0, 5).toString() === "%PDF-")) return { problem: "bad PDF" };
  await saveTailored({
    profileId: app.profileId,
    jobId: app.jobId,
    applicationId: app.id,
    data: tailored.data,
    changes: tailored.changes,
    keywords: tailored.matched,
    matchScore: tailored.matchScore,
    engine: tailored.engine,
    pdf,
    inputHash,
  });
  return { pdf, score: tailored.matchScore, reused: false };
}

export async function tailorForApplication(
  app: { id: string; profileId: string; jobId: string },
  browser?: Browser,
): Promise<{ pdf: Buffer; filename: string; score: number } | null> {
  const db = getDb();
  const profileRow = (await db.select({ resumeData: profiles.resumeData, resumeText: profiles.resumeText }).from(profiles).where(eq(profiles.id, app.profileId)).limit(1))[0];
  const stored = profileRow?.resumeData as ResumeData | null;
  const parsed = stored?.personalInformation ? stored : parseResumeText(profileRow?.resumeText ?? "");
  if (!parsed?.personalInformation) return null;
  const base = withOwnerName(parsed);
  const result = await tailoredPdf(app, base, browser);
  if ("problem" in result) throw new Error(`Tailored resume rejected: ${result.problem}`);
  return { pdf: result.pdf, filename: resumeFilename(base), score: result.score };
}

/** One tailored resume per application: replace the previous one instead of piling up copies. */
async function saveTailored(values: typeof tailoredResumes.$inferInsert) {
  const db = getDb();
  if (values.applicationId) await db.delete(tailoredResumes).where(eq(tailoredResumes.applicationId, values.applicationId));
  await db.insert(tailoredResumes).values(values);
}

export async function latestTailored(applicationId: string) {
  const rows = await getDb()
    .select()
    .from(tailoredResumes)
    .where(eq(tailoredResumes.applicationId, applicationId))
    .orderBy(desc(tailoredResumes.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/** Resume to upload: tailored (validated) PDF -> original uploaded file -> the parsed resume rendered untailored. */
async function resumeForApplication(app: { id: string; profileId: string; jobId: string }, browser: Browser, parsed: ResumeData | null) {
  const db = getDb();
  const row = (await db.select({ resumeFile: profiles.resumeFile, resumeFilename: profiles.resumeFilename }).from(profiles).where(eq(profiles.id, app.profileId)).limit(1))[0];
  const base = parsed ? withOwnerName(parsed) : null;
  const filename = resumeFilename(base);
  if (base) {
    try {
      const result = await tailoredPdf(app, base, browser);
      if (!("problem" in result)) return { pdf: result.pdf, filename, note: `Tailored resume ${result.reused ? "reused (job and resume unchanged)" : "ready"} (match ${result.score}%)` };
      await addEvent(app.id, "tailor_fallback", `Tailored resume rejected (${result.problem}); using your original resume`);
    } catch (error) {
      await addEvent(app.id, "tailor_fallback", `Tailoring failed (${error instanceof Error ? error.message.slice(0, 80) : "error"}); using your original resume`);
    }
  }
  if (row?.resumeFile?.length) return { pdf: Buffer.from(row.resumeFile), filename: row.resumeFilename || filename, note: "Using your uploaded resume" };
  if (base) return { pdf: await resumePdf(base, browser), filename, note: "Using your resume (not tailored)" };
  return null;
}

/** Skip ad/analytics trackers while filling forms; images, media and fonts load normally. */
export async function trimPage(page: import("playwright-core").Page) {
  // A missing control should cost seconds, not Playwright's 30s default per action.
  page.setDefaultTimeout(6_000);
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = req.url();
    if (/hcaptcha|recaptcha|turnstile|challenges\.cloudflare/i.test(url)) return route.continue();
    if (/google-analytics|googletagmanager|doubleclick|facebook\.net|hotjar|segment\.(io|com)|fullstory|clarity\.ms|linkedin\.com\/px|bat\.bing|intercom|drift\.com|optimizely|newrelic|nr-data/i.test(url)) return route.abort();
    return route.continue();
  });
}

/** Run one claimed application end to end. Never throws. */
const sourceLocks = new Map<string, Promise<void>>();
/** Serialize applications that share an emailed-code sender within this process. Returns the release function. */
export async function sourceLock(source: string): Promise<() => void> {
  if (source !== "greenhouse") return () => undefined;
  const previous = sourceLocks.get(source) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => { release = resolve; });
  sourceLocks.set(source, previous.then(() => mine));
  await previous;
  return release;
}


/** Errors worth one more try later (network, navigation, browser crash, slow site), not form/answer problems. */
export const TRANSIENT_RE = /timed? ?out|timeout|net::ERR|navigation failed|target (page, context or browser )?(has been )?closed|browser has been closed|execution context was destroyed|ECONNRESET|socket hang up|\b50[234]\b|per-site time limit|could not read the page|server error \(temporary\)/i;
/** Backoff before retry n (0-based), minutes; null = no more retries. */
export function retryBackoffMinutes(n: number): number | null {
  return [5, 20][n] ?? null;
}

async function eventCount(id: string, kind: string): Promise<number> {
  const rows = await getDb().execute(sql`SELECT count(*)::int AS n FROM applications, jsonb_array_elements(events) e WHERE id = ${id}::uuid AND e->>'kind' = ${kind}`);
  const list = ("rows" in rows ? rows.rows : rows) as { n: number }[];
  return Number(list[0]?.n ?? 0);
}

/** Back to Queued, not claimable until `minutes` from now (claimQueued only takes rows with updated_at <= now()). */
async function requeueLater(id: string, minutes: number, kind: string, text: string) {
  await getDb().execute(sql`
    UPDATE applications SET status = 'queued', updated_at = now() + make_interval(mins => ${minutes}),
      events = coalesce(events, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now(), 'kind', ${kind}::text, 'text', ${text}::text))
    WHERE id = ${id}::uuid`);
}

/** Transient failure: re-queue with backoff (5 min, then 20 min); after that it stays Failed. */
export async function retryTransient(id: string, error: string): Promise<boolean> {
  if (!TRANSIENT_RE.test(error)) return false;
  const n = await eventCount(id, "retry_transient");
  const minutes = retryBackoffMinutes(n);
  if (minutes == null) return false;
  await requeueLater(id, minutes, "retry_transient", `Temporary problem (${error.slice(0, 120)}); retry ${n + 1} of 2 in ${minutes} min`);
  return true;
}

/**
 * Per-domain rate limit: one application at a time per ATS host in this process, at least APPLY_HOST_GAP_MS (15s)
 * between starts on the same host, and at most APPLY_HOST_HOURLY (20) starts per host per hour across runs.
 */
const hostState = new Map<string, { busy: boolean; last: number }>();
export async function hostGate(host: string, gapMs = Number(process.env.APPLY_HOST_GAP_MS || 15_000)): Promise<() => void> {
  for (;;) {
    const st = hostState.get(host) ?? { busy: false, last: 0 };
    const wait = st.busy ? 1_000 : st.last + gapMs - Date.now();
    if (wait <= 0) {
      hostState.set(host, { busy: true, last: Date.now() });
      return () => hostState.set(host, { busy: false, last: Date.now() });
    }
    await new Promise((r) => setTimeout(r, Math.min(wait, 2_000)));
  }
}

export async function hostStartsLastHour(host: string): Promise<number> {
  const rows = await getDb().execute(sql`
    SELECT count(*)::int AS n FROM applications a JOIN jobs j ON j.id = a.job_id, jsonb_array_elements(a.events) e
    WHERE e->>'kind' = 'applying' AND (e->>'at')::timestamptz > now() - interval '1 hour' AND j.apply_url ILIKE ${`%://${host}/%`}`);
  const list = ("rows" in rows ? rows.rows : rows) as { n: number }[];
  return Number(list[0]?.n ?? 0);
}

/** Another application of this profile to the same posting (same apply URL, or same company + title) already went in. */
async function alreadyApplied(appId: string, profileId: string, job: { applyUrl: string; companyName: string; title: string }): Promise<boolean> {
  const rows = await getDb().execute(sql`
    SELECT 1 FROM applications a JOIN jobs j ON j.id = a.job_id
    WHERE a.profile_id = ${profileId}::uuid AND a.id <> ${appId}::uuid AND a.status IN ('applied', 'assessment', 'interview', 'rejected')
      AND (j.apply_url = ${job.applyUrl} OR (lower(j.company_name) = lower(${job.companyName}) AND lower(j.title) = lower(${job.title})))
    LIMIT 1`);
  return (("rows" in rows ? rows.rows : rows) as unknown[]).length > 0;
}

export async function processApplication(
  app: { id: string; profileId: string; jobId: string },
  launch: () => Promise<Browser>,
  shared?: Browser,
): Promise<ApplicationStatus> {
  let browser: Browser | null = null;
  let releaseHost: (() => void) | null = null;
  const t0 = Date.now();
  const secs = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
  try {
    const settings = await getSettings();
    const appRow = (await getDb().select({ jobSnapshot: applications.jobSnapshot }).from(applications).where(eq(applications.id, app.id)).limit(1))[0];
    const asked = Boolean((appRow?.jobSnapshot as { submit?: boolean } | null)?.submit);
    let submit = (Boolean(settings?.autoApply) || asked) && process.env.APPLY_SUBMIT !== "0";
    // Background auto-apply never leaves a job waiting on him: a captcha, a block or a question it can't answer
    // (beyond the approved auto-agree consents) marks the job Skipped and the queue moves on. Jobs he queued himself
    // still stop as Needs info so he can finish them.
    const auto = Boolean(settings?.autoApply) && !asked;
    const needsYou = async (message: string, fields: Parameters<typeof addEvent>[3] = {}): Promise<ApplicationStatus> => {
      if (!auto) {
        await addEvent(app.id, "needs_info", message, { ...fields, status: "needs_info" });
        return "needs_info";
      }
      await addEvent(app.id, "skipped", `Skipped by background auto-apply: ${message.replace(/^Needs you:\s*/i, "")} It is not waiting on you.`, { ...fields, status: "skipped" });
      return "skipped";
    };
    if (submit && (await appliedToday()) >= (settings?.dailyLimit ?? 50)) {
      submit = false;
      await addEvent(app.id, "limit", "Daily apply limit reached; the form is filled and held for review instead of submitted");
    }
    // Idempotency: only the worker that atomically claimed this row (status Applying) may run it.
    const own = (await getDb().select({ status: applications.status }).from(applications).where(eq(applications.id, app.id)).limit(1))[0];
    if (own?.status !== "applying") return (own?.status ?? "failed") as ApplicationStatus;
    const job = (await getDb().select().from(jobs).where(eq(jobs.id, app.jobId)).limit(1))[0];
    const target = job ? applyTarget(job) : null;
    const source = target?.source ?? null;
    stepLog(app.id, "claimed", `${job?.companyName ?? "?"} | ${job?.title ?? "?"} (${target?.source ?? job?.source ?? "?"}) ${target?.url ?? job?.applyUrl ?? ""}`);
    if (!job || !target || !source) {
      return needsYou("This career site is not supported for background apply yet. Open the original job link to apply.", { missing: ["Unsupported application site"] });
    }
    if (await alreadyApplied(app.id, app.profileId, job)) {
      await addEvent(app.id, "skipped", "Skipped: you already applied to this posting (same link or same company and title).", { status: "skipped", missing: ["Already applied"] });
      return "skipped";
    }
    const host = new URL(target.url).hostname.toLowerCase();
    const hourly = Number(process.env.APPLY_HOST_HOURLY || 20);
    if ((await hostStartsLastHour(host).catch(() => 0)) >= hourly) {
      await requeueLater(app.id, 30, "rate_limited", `Paused: ${hourly} applications on ${host} in the last hour; retrying in 30 min so the site is not hammered`);
      return "queued";
    }
    releaseHost = await hostGate(host);
    // L-1: never point the server's Chromium at a private/internal address.
    if (!(await assertPublicUrl(target.url).then(() => true).catch(() => false))) {
      await addEvent(app.id, "failed", "The application link is not a public web address, so Applykar will not open it.", { status: "failed", missing: ["Blocked non-public URL"] });
      return "failed";
    }
    const email = ownerEmail(settings?.email);
    const [profile, answers] = await Promise.all([getProfile(app.profileId, email), getAnswers(app.profileId)]);
    const profileRow = (await getDb().select({ resumeData: profiles.resumeData }).from(profiles).where(eq(profiles.id, app.profileId)).limit(1))[0];
    const resumeText = profile?.resumeText ?? "";
    const base = (profileRow?.resumeData as ResumeData | null)?.personalInformation ? (profileRow!.resumeData as ResumeData) : parseResumeText(resumeText);
    const ctx: AutoContext = { resumeText, resume: base, job: { title: job.title, companyName: job.companyName }, skills: profile?.skills ?? [] };
    browser = shared ?? (await launch());
    const context = await browser.newContext(applyContextOptions());
    try {
      // Tailor the resume while the application form loads (both in the same browser).
      const page = await context.newPage();
      await stealthPage(page as never);
      await trimPage(page as never);
      const resumeP = resumeForApplication(app, browser, base);
      await addEvent(app.id, "applying", submit ? "Submitting: tailoring your resume and filling the form" : "Filling the form (Background auto-apply is off; it will stop before submit)");
      const resume = await resumeP;
      let resumeFilePath: string | null = null;
      if (resume) {
        const dir = path.join(os.tmpdir(), "applykar", app.id);
        await mkdir(dir, { recursive: true });
        resumeFilePath = path.join(dir, resume.filename.replace(/[^\w.-]+/g, "_"));
        await writeFile(resumeFilePath, resume.pdf);
        await addEvent(app.id, "tailored", `${resume.note} (${secs()})`);
      }
      const drafts: { label: string; answer: string }[] = [];
      const llmDrafts: { label: string; answer: string }[] = [];
      stepLog(app.id, "opening", `${target.url} (submit ${submit ? "on" : "off"})`);
      const { applyOnPage } = await import("@/lib/apply/browser");
      const request: import("@/lib/apply/browser").ApplyRequest = {
        url: target.url,
        source,
        employer: job.companyName,
        jobTitle: job.title,
        answers,
        resumeText,
        resumeFilename: profile?.resumeFilename ?? null,
        resumeFilePath,
        applicant: { name: OWNER_NAME, email, yearsExperience: totalYears(ctx) ?? profile?.yearsExperience ?? null },
        submit,
        verification: mailWaiter(app.profileId, new Date(), undefined, { source, until: new Date(Date.now() + atsDeadlineMs(source) - 20_000) }),
        autoAnswer: (label, options, kind) => {
          const value = autoAnswer(label, options, ctx, kind);
          if (value) drafts.push({ label, answer: value });
          return value;
        },
        // After the rule/resume answers: one batched AI call for what is still missing. Any gateway error -> [] (old behaviour).
        llmAnswer: async (unanswered) => {
          const description = (await fullDescription(app.jobId).catch(() => "")).slice(0, 4000);
          return draftAnswersWithLlm(unanswered, { ...ctx, jobDescription: description }, {
            chat,
            onStats: (st) => {
              void addEvent(app.id, "llm", llmStatsText(st)).catch(() => undefined);
            },
          });
        },
        onLlmAccepted: (accepted) => {
          llmDrafts.push(...accepted);
        },
        agent: true,
        jobDescription: (await fullDescription(app.jobId).catch(() => "")).slice(0, 3000),
        onAgentEvent: (text) => {
          void addEvent(app.id, "agent", text.slice(0, 300)).catch(() => undefined);
        },
      };
      const deadline = atsDeadlineMs(source);
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Greenhouse mails a security code per application from one sender: run those one at a time so codes never cross.
      const releaseLock = await sourceLock(source);
      const result = await Promise.race([
        (async () => {
          const first = await applyOnPage(page as never, request);
          // Greenhouse sometimes rejects an emailed code that was right (an intermittent site-side error): one more go with a fresh code.
          if (source === "greenhouse" && first.status === "failed" && /incorrect security code/i.test(first.error ?? "") && !page.isClosed()) {
            await addEvent(app.id, "retry", "The site rejected the security code; trying once more with a fresh code").catch(() => undefined);
            await page.waitForTimeout(6_000 + Math.floor(Math.random() * 4_000)).catch(() => undefined);
            request.verification = mailWaiter(app.profileId, new Date(), undefined, { source, until: new Date(Date.now() + 70_000) });
            return applyOnPage(page as never, request);
          }
          return first;
        })(),
        new Promise<Awaited<ReturnType<typeof applyOnPage>>>((resolve) => {
          timer = setTimeout(() => {
            void page.close().catch(() => undefined);
            resolve({ status: "failed", error: `Stopped after ${Math.round(deadline / 1000)}s on the ${source} form (per-site time limit)`, missing: [], proofNote: null, screenshotPath: null, answers: [] });
          }, deadline);
        }),
      ]).finally(() => { clearTimeout(timer); releaseLock(); });
      const uploaded = (result.answers ?? []).some((a) => a.question === "Resume") || Boolean((request as { uploadedResume?: string }).uploadedResume);
      if (resume && uploaded) await addEvent(app.id, "resume_uploaded", `Uploaded your ${resume.note.startsWith("Tailored") ? "tailored " : ""}resume (${resume.filename}, ${Math.round(resume.pdf.length / 1024)} KB, sha256 ${createHash("sha256").update(resume.pdf).digest("hex").slice(0, 12)})`).catch(() => undefined);
      // Job/company-specific answers ("Why <Company>?", cover letters, long essays) fill this form only.
      const keep = (d: { label: string; answer: string }) => persistableAnswer(d, job.companyName);
      if (drafts.filter(keep).length) {
        const n = await saveAutoAnswers(app.profileId, drafts.filter(keep)).catch(() => 0);
        if (n) await addEvent(app.id, "auto_answers", `Answered ${n} new question${n > 1 ? "s" : ""} from your resume (saved as "Auto from resume" in Profiles)`).catch(() => undefined);
      }
      if (llmDrafts.length) {
        const n = await saveAutoAnswers(app.profileId, llmDrafts.filter(keep).map((d) => ({ ...d, source: LLM_SOURCE as typeof LLM_SOURCE })), LLM_SOURCE).catch(() => 0);
        await addEvent(app.id, "auto_llm", `AI drafted ${llmDrafts.length} answer${llmDrafts.length > 1 ? "s" : ""} from your resume and the job description${n ? ` (${n} saved to Profiles)` : ""}`).catch(() => undefined);
      }
      const common = { answers: result.answers ?? [], proofPng: result.proofImage ?? null, proofNote: proofNoteFor(result) };
      if (result.status === "applied") {
        await addEvent(app.id, "applied", `Submitted. The career site confirmed the application (${secs()})`, { ...common, status: "applied", appliedAt: new Date(), missing: [] });
        return "applied";
      }
      if (result.status === "ready") {
        await addEvent(app.id, "ready", `Form filled with your answers and tailored resume. Stopped before submit because ${process.env.APPLY_SUBMIT === "0" ? "submitting is turned off on this server" : "Background auto-apply is off"} (${secs()}). Use Submit now.`, {
          ...common,
          status: "ready_for_review",
          missing: [],
        });
        return "ready_for_review";
      }
      if (isSiteBlocked(result.error, result.proofNote, result.missing, result.status)) {
        return needsYou(`Needs you: blocked. The career site refused the automated browser (CloudFront/WAF). Open the original job link to apply (${secs()}).`, {
          ...common,
          missing: ["Needs you: blocked"],
          proofNote: result.proofNote ?? "Needs you: blocked. Open the original job link to apply. Applykar will not bypass it.",
        });
      }
      if (isHumanChallenge(result.error, result.proofNote, result.missing) && process.env.APPLY_RUNTIME === "mac") {
        // Mac worker, standalone: save where the form stopped (URL + cookies, encrypted) for "Resume manual review".
        const kind = await handleCaptcha(page as never, app.id).catch(() => null);
        const saved = Boolean((await getDb().select({ m: applications.manualReview }).from(applications).where(eq(applications.id, app.id)).limit(1))[0]?.m);
        await addEvent(app.id, "needs_manual_review", `Needs manual review: ${kind ?? "captcha"}. Applykar will not solve it. ${saved ? "On your Mac run: bash ~/applykar-worker/mac-worker/review.sh " + app.id.slice(0, 8) : "Open the job link and finish it."} (${secs()})`, {
          ...common,
          status: "needs_info",
          missing: [MANUAL_REVIEW_MISSING],
          proofNote: result.proofNote ?? "Needs manual review: captcha. Applykar will not solve it.",
        });
        return "needs_info";
      }
      if (isHumanChallenge(result.error, result.proofNote, result.missing)) {
        const where = result.error?.match(/captcha (before submit|after Submit was clicked) \(([^)]*)\)/);
        // Counted separately from Skipped: the answers and tailored resume are saved on the application, and the
        // Applications page offers "Finish application" (the job's apply page) so he only ticks the captcha and submits.
        await addEvent(app.id, "needs_captcha", `Needs you: captcha${where ? ` (${where[1]}: ${where[2]})` : ""}. Your answers and tailored resume are saved. Press "Finish application", tick the captcha and submit. Applykar will not bypass it (${secs()}).`, {
          ...common,
          status: "needs_info",
          missing: [CAPTCHA_MISSING],
          proofNote: result.proofNote ?? "Needs you: captcha. Open the job and finish it yourself. Applykar will not bypass it.",
        });
        return "needs_info";
      }
      if (result.missing.includes(NON_ENGLISH_MISSING)) {
        await addEvent(app.id, "skipped", `Skipped: the application form is not in English (${secs()}).`, { ...common, status: "skipped", missing: [NON_ENGLISH_MISSING] });
        return "skipped";
      }
      if (result.status === "skipped" && result.missing.length) {
        const saved = await rememberQuestions(app.profileId, result.missing, job.companyName).catch(() => 0);
        if (saved) await addEvent(app.id, "saved_questions", `Added ${saved} new question${saved > 1 ? "s" : ""} to your saved answers (Profiles) to fill once`).catch(() => undefined);
        return needsYou(`Needs ${result.missing.length} answer${result.missing.length > 1 ? "s" : ""} your resume can't answer.`, { ...common, missing: result.missing.slice(0, 20) });
      }
      if (/closed or was removed/i.test(result.error ?? "")) {
        // The employer closed it: take it out of the feed so it is never picked again, and move on (not a failure).
        await getDb().update(jobs).set({ staleAt: new Date() }).where(and(eq(jobs.id, job.id), isNull(jobs.staleAt))).catch(() => undefined);
        await addEvent(app.id, "skipped", `Skipped: this job posting is closed or was removed by the employer, so it was taken out of your feed (${secs()}).`, { ...common, status: "skipped", missing: ["Posting closed"] });
        return "skipped";
      }
      if (await retryTransient(app.id, result.error ?? "").catch(() => false)) return "queued";
      await addEvent(app.id, "failed", `${(result.error ?? "The form could not be completed").slice(0, 200)} (${secs()})`, { ...common, status: "failed", missing: result.missing.slice(0, 20) });
      return "failed";
    } finally {
      // Mac worker: keep a picture of where each job ended (logs/shots) so "it didn't work" can be checked.
      const shots = process.env.APPLY_SHOTS_DIR;
      const last = shots ? (context as unknown as { pages?: () => import("playwright-core").Page[] }).pages?.()?.[0] : undefined;
      if (shots && last) {
        const file = path.join(shots, `${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}-${app.id.slice(0, 8)}.jpg`);
        await mkdir(shots, { recursive: true }).catch(() => undefined);
        if (await last.screenshot({ path: file, type: "jpeg", quality: 50, timeout: 5_000 }).then(() => true).catch(() => false)) stepLog(app.id, "screenshot", file);
      }
      await context.close().catch(() => undefined);
      // The tailored resume PDF is only needed while the form is open.
      await rm(path.join(os.tmpdir(), "applykar", app.id), { recursive: true, force: true }).catch(() => undefined);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Apply failed";
    if (await retryTransient(app.id, message).catch(() => false)) return "queued";
    await addEvent(app.id, "failed", message.slice(0, 200), { status: "failed", proofNote: message.slice(0, 2000) || "Apply failed" }).catch(() => undefined);
    return "failed";
  } finally {
    releaseHost?.();
    if (!shared) await browser?.close().catch(() => undefined);
  }
}

/**
 * Hard time limit per application by ATS, so one slow or stuck form can't eat a whole queue run.
 * Simple hosted forms finish in 5-25s; multi-page or account-based ATSs get longer. Greenhouse/Workday include
 * room for an emailed verification code (mail-wait polls up to ~4 minutes).
 */
export function atsDeadlineMs(source: string): number {
  const override = Number(process.env.APPLY_DEADLINE_MS || 0);
  if (override > 0) return override;
  const limits: Record<string, number> = {
    lever: 110_000,
    ashby: 110_000,
    breezy: 90_000,
    jazzhr: 90_000,
    recruitee: 90_000,
    workable: 75_000,
    bamboohr: 75_000,
    rippling: 90_000,
    smartrecruiters: 90_000,
    greenhouse: 200_000,
    icims: 240_000,
    workday: 420_000,
    taleo: 120_000,
    successfactors: 120_000,
    // Room for a ~3 minute wait on an emailed sign-in code.
    amazon: 270_000,
  };
  // Headroom for the Tier 2 form agent (a few Gemini steps) on the hosted-form ATSs.
  const agentRoom = process.env.APPLY_AGENT === "0" || ["workday", "icims", "amazon"].includes(source) ? 0 : 60_000;
  return (limits[source] ?? 90_000) + agentRoom;
}

/** How many times this application was re-queued because the browser would not start. */
async function browserRetries(id: string): Promise<number> {
  const rows = await getDb().execute(sql`SELECT count(*)::int AS n FROM applications, jsonb_array_elements(events) e WHERE id = ${id}::uuid AND e->>'kind' = 'browser_retry'`);
  const list = ("rows" in rows ? rows.rows : rows) as { n: number }[];
  return Number(list[0]?.n ?? 0);
}

/** Applications submitted today (for the daily limit). */
export async function appliedToday(): Promise<number> {
  const rows = await getDb().execute(sql`SELECT count(*)::int AS n FROM applications WHERE applied_at >= date_trunc('day', now())`);
  const list = ("rows" in rows ? rows.rows : rows) as { n: number }[];
  return Number(list[0]?.n ?? 0);
}

/** Application ids this process is working on right now (the Mac worker reports them in its heartbeat). */
export const inFlight = new Set<string>();

/** Work the queue for up to `budgetMs` with N parallel tabs in one browser; if jobs remain, hand off to a fresh run. */
export async function drainQueue(
  launch: () => Promise<Browser>,
  options: { ids?: string[]; budgetMs?: number; origin?: string; concurrency?: number; laneJitterMs?: [number, number]; autoQueue?: boolean } = {},
): Promise<number> {
  const started = Date.now();
  const budget = options.budgetMs ?? 230_000;
  const lanes = Math.max(1, Math.min(8, options.concurrency ?? Number(process.env.APPLY_CONCURRENCY || 3)));
  const exclude = excludedSourcesForRuntime();
  await routeExtensionOnly().catch(() => 0);
  let processed = 0;
  let requeued = 0;
  let launchMs: number | null = null;
  let runError: string | null = null;
  let browserBroken = false;
  await failStuckApplications().catch(() => undefined);
  // Background auto-apply: top up the queue with new matches before working it (no-op when it is off).
  if (!options.ids && options.autoQueue !== false) {
    const { autoQueue } = await import("@/lib/apply/auto-pick");
    await autoQueue().catch((error: unknown) => console.error("autoQueue", error instanceof Error ? error.message : error));
  }
  // While his Mac worker is online it is the only one that applies (his real Chrome + home connection); the cloud
  // runs only top up the queue. APPLY_DEFER_TO_MAC=0 turns this off.
  if ((process.env.VERCEL || process.env.GITHUB_ACTIONS) && process.env.APPLY_DEFER_TO_MAC !== "0" && (await macOnline())) {
    console.log(JSON.stringify({ evt: "defer_to_mac", ids: options.ids?.length ?? null }));
    return 0;
  }
  const ids = options.ids ? [...options.ids] : null;
  const allIds = options.ids ? [...options.ids] : null;
  // One browser for all lanes; memoise the promise so parallel lanes never launch (and unpack) Chromium twice.
  let browserP: Promise<Browser> | null = null;
  const shared = () =>
    (browserP ??= (async () => {
      const t = Date.now();
      const b = await launch();
      launchMs = Date.now() - t;
      return b;
    })());
  const lane = async () => {
    while (Date.now() - started < budget && !browserBroken) {
      if (options.laneJitterMs) {
        const [lo, hi] = options.laneJitterMs;
        await new Promise((resolve) => setTimeout(resolve, lo + Math.random() * (hi - lo)));
      }
      let claimed: { id: string; profileId: string; jobId: string } | undefined;
      if (ids) {
        const nextId = ids.shift();
        if (nextId === undefined) return;
        [claimed] = await claimQueued(1, nextId, exclude);
        if (!claimed) continue;
      } else {
        [claimed] = await claimQueued(1, undefined, exclude);
        if (!claimed) return;
      }
      const browser = await shared().catch(async (error: unknown) => {
        const message = error instanceof Error ? error.message.slice(0, 80) : "error";
        runError = `browser launch: ${message}`;
        browserBroken = true;
        // Put the job straight back in the queue for the next run (handed off below) instead of failing it,
        // unless the browser already failed to start for it twice.
        if (await browserRetries(claimed!.id) < 2) {
          await addEvent(claimed!.id, "browser_retry", `Browser did not start (${message}); re-queued for the next run`, { status: "queued" }).catch(() => undefined);
          requeued += 1;
        } else {
          await addEvent(claimed!.id, "failed", `Could not start the browser (${message}). Use Retry.`, { status: "failed" }).catch(() => undefined);
        }
        return null;
      });
      if (!browser) return;
      inFlight.add(claimed.id);
      try {
        await processApplication(claimed, launch, browser);
      } finally {
        inFlight.delete(claimed.id);
      }
      processed += 1;
    }
  };
  try {
    await Promise.all(Array.from({ length: lanes }, () => lane()));
  } finally {
    if (browserP) await (await (browserP as Promise<Browser>).catch(() => null))?.close().catch(() => undefined);
  }
  const runtime = process.env.VERCEL ? "vercel" : process.env.GITHUB_ACTIONS ? "actions" : process.env.APPLY_RUNTIME === "mac" ? "mac" : "local";
  if (processed || requeued || runError) {
    await getDb()
      .insert(applyRuns)
      .values({ runtime, launchMs, durationMs: Date.now() - started, processed, requeued, error: runError })
      .catch(() => undefined);
  }
  // Next batch (within the daily limit) so the hand-off below keeps going without anyone pressing a button.
  if (!options.ids && !browserBroken && options.autoQueue !== false) {
    const { autoQueue } = await import("@/lib/apply/auto-pick");
    await autoQueue().catch(() => undefined);
  }
  const secret = process.env.WORKER_SECRET || process.env.CRON_SECRET;
  if (allIds) {
    // A targeted batch hands the rest of its own ids to a fresh run (never tops the queue up with other jobs).
    const left = allIds.length ? await getDb().execute(sql`SELECT id FROM applications WHERE status = 'queued' AND updated_at <= now() AND id = ANY(${sql.param(allIds)}::uuid[]) ${excludeSql(exclude)}`) : { rows: [] };
    const leftIds = (("rows" in left ? left.rows : left) as { id: string }[]).map((r) => r.id);
    if (leftIds.length && secret && options.origin) {
      await fetch(`${options.origin}/api/apply/run`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify({ ids: leftIds }), signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
    }
    return processed;
  }
  const remaining = await getDb().execute(sql`SELECT 1 FROM applications WHERE status = 'queued' AND updated_at <= now() ${excludeSql(exclude)} LIMIT 1`);
  const rows = "rows" in remaining ? remaining.rows : remaining;
  if ((rows as unknown[]).length && secret && options.origin) {
    await fetch(`${options.origin}/api/apply/run`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
  }
  return processed;
}
