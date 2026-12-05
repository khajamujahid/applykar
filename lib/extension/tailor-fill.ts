import { and, eq, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { applications, jobDetails, jobs, profiles } from "@/lib/db/schema";
import { captureJob, type CapturedJobInput } from "@/lib/extension/capture";
import { autoAnswer, sensitiveTier, type AutoContext } from "@/lib/profile/auto-answer";
import { cleanQuestion, matchAnswerKey, matchOption } from "@/lib/profile/answer-catalog";
import type { AnswerRecord } from "@/lib/domain";
import { draftAnswersWithLlm, llmEligible, LLM_SOURCE, persistableAnswer, type LlmQuestion } from "@/lib/profile/llm-answer";
import { parseResumeText } from "@/lib/resume/parse-text";
import type { ResumeData } from "@/lib/resume/types";
import { getAnswers, getProfile, saveAutoAnswers } from "@/lib/services/profiles";
import type { chat } from "@/lib/ai/gateway";

const DONE = ["applied", "assessment", "interview", "offer", "rejected"];

/** "https://jobs.lever.co/linear/abc" -> "Linear"; used only when the page gave no company name. */
export function companyFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const board = /(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|jobvite\.com|bamboohr\.com|recruitee\.com|breezy\.hr|jazz\.co|applytojob\.com)$/.test(host);
    const part = board ? (u.pathname.split("/").filter(Boolean)[0] ?? host.split(".")[0]) : host.replace(/^(jobs|careers|apply|boards|job-boards|www)\./, "").split(".")[0];
    const name = (part ?? "").replace(/[-_]+/g, " ").trim();
    return name ? name.replace(/\b\w/g, (c) => c.toUpperCase()) : "";
  } catch {
    return "";
  }
}

function stripHash(url: string): string {
  return url.trim().replace(/#.*$/, "");
}

export type StartResult =
  | { ok: true; applicationId: string; jobId: string; status: string; reusedJob: boolean; alreadyApplied: false }
  | { ok: true; applicationId: string; jobId: string; status: string; reusedJob: boolean; alreadyApplied: true };

/** Captures the page as a job (or reuses the one already saved for this URL) and makes sure one application row exists for it. */
export async function startTailorFill(profileId: string, input: CapturedJobInput): Promise<StartResult> {
  const url = stripHash(input.url ?? "");
  const company = (input.company ?? "").trim() || companyFromUrl(url) || "Unknown company";
  const title = (input.title ?? "").trim() || "Job posting";
  const description = (input.description ?? "").trim();
  const db = getDb();
  let jobId: string;
  let reusedJob = false;
  const found = (await db.select({ id: jobs.id, desc: jobs.descriptionText }).from(jobs).where(or(eq(jobs.applyUrl, url), eq(jobs.sourceUrl, url))).limit(1))[0];
  if (found) {
    jobId = found.id;
    reusedJob = true;
    if (description.length > Math.max(300, found.desc.length)) {
      await db.update(jobs).set({ descriptionText: description.slice(0, 40_000) }).where(eq(jobs.id, jobId));
      await db.delete(jobDetails).where(eq(jobDetails.jobId, jobId));
    }
  } else {
    const captured = await captureJob(profileId, { ...input, url, title, company, description }, { queue: false });
    jobId = captured.jobId;
    await db.delete(jobDetails).where(eq(jobDetails.jobId, jobId));
  }
  const job = (await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1))[0];
  if (!job) throw new Error("Could not save the job");
  const existing = (await db.select().from(applications).where(and(eq(applications.profileId, profileId), eq(applications.jobId, jobId))).limit(1))[0];
  if (existing && DONE.includes(existing.status)) {
    return { ok: true, applicationId: existing.id, jobId, status: existing.status, reusedJob, alreadyApplied: true };
  }
  const snapshot = {
    title: job.title,
    companyName: job.companyName,
    applyUrl: job.applyUrl,
    sourceUrl: job.sourceUrl,
    locationRaw: job.locationRaw,
    source: job.source,
    submit: false,
  };
  const event = { at: new Date().toISOString(), kind: "tailor_fill", text: "Opened with Tailor & Fill in your browser" };
  const rows = await db
    .insert(applications)
    .values({ profileId, jobId, status: "ready_for_review", jobSnapshot: snapshot, events: [event] })
    .onConflictDoUpdate({
      target: [applications.profileId, applications.jobId],
      set: {
        // A queued/failed/needs-info row moves to "ready" so the apply worker does not also submit it.
        status: sql`CASE WHEN ${applications.status} IN ('queued','needs_info','failed','skipped','withdrawn') THEN 'ready_for_review'::application_status ELSE ${applications.status} END`,
        events: sql`${applications.events} || ${JSON.stringify([event])}::jsonb`,
        updatedAt: new Date(),
      },
    })
    .returning({ id: applications.id, status: applications.status });
  const row = rows[0];
  if (!row) throw new Error("Could not create the application");
  return { ok: true, applicationId: row.id, jobId, status: row.status, reusedJob, alreadyApplied: false };
}

/** The application when it belongs to the owner's profiles, else null. */
export async function ownedApplication(ownerEmail: string, applicationId: string) {
  const row = (await getDb().select().from(applications).where(eq(applications.id, applicationId)).limit(1))[0];
  if (!row) return null;
  const profile = await getProfile(row.profileId, ownerEmail);
  return profile ? row : null;
}

export type TailorOutcome = { tailored: boolean; score: number | null; fallback: "original" | "none" | null; reason: string | null };

/** Applykar's own resume tailoring for this application's job. Never throws: the form can still be filled with the original resume. */
export async function tailorForExtension(app: { id: string; profileId: string; jobId: string }): Promise<TailorOutcome> {
  try {
    const { tailorForApplication } = await import("@/lib/apply/pipeline");
    const { launchChromium } = await import("@/lib/resume/pdf");
    const browser = await launchChromium();
    try {
      const result = await tailorForApplication(app, browser);
      if (result) return { tailored: true, score: result.score, fallback: null, reason: null };
      return { tailored: false, score: null, fallback: await originalAvailable(app.profileId), reason: "Add a structured resume to this profile first (Profiles > Resume)." };
    } finally {
      await browser.close().catch(() => undefined);
    }
  } catch (error) {
    return { tailored: false, score: null, fallback: await originalAvailable(app.profileId), reason: error instanceof Error ? error.message.slice(0, 160) : "Tailoring failed" };
  }
}

async function originalAvailable(profileId: string): Promise<"original" | "none"> {
  const row = (await getDb().select({ file: profiles.resumeFile }).from(profiles).where(eq(profiles.id, profileId)).limit(1))[0];
  return row?.file?.length ? "original" : "none";
}

export type FormQuestionInput = { label: string; options?: string[]; kind?: "text" | "choice"; required?: boolean };
export type AnswerOutcome = {
  answers: { label: string; answer: string; source: "resume" | "ai" | "saved" }[];
  /** Questions only Khaja can answer (sensitive, personal, or nothing in his resume supports it). */
  flagged: { label: string; reason: "sensitive" | "consent" | "needs_you" }[];
  ai: "ok" | "unavailable" | "not_needed";
};

export function cleanQuestions(input: unknown): FormQuestionInput[] {
  if (!Array.isArray(input)) return [];
  const out: FormQuestionInput[] = [];
  for (const raw of input.slice(0, 60)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const label = cleanQuestion(String(r.label ?? "")).slice(0, 300);
    if (!label || out.some((q) => q.label === label)) continue;
    const options = Array.isArray(r.options) ? r.options.map((o) => String(o).trim().slice(0, 200)).filter(Boolean).slice(0, 60) : [];
    out.push({ label, options, kind: options.length ? "choice" : "text", required: Boolean(r.required) });
  }
  return out;
}

/** A consent-tier question answered from his saved answer for the matching catalog key (sms_consent, privacy_consent, …). */
export function consentAnswer(label: string, options: string[], saved: AnswerRecord[]): string | null {
  const key = matchAnswerKey(label, saved);
  const value = key ? saved.find((a) => a.key === key)?.answer?.trim() : "";
  if (!value) return null;
  return options.length ? matchOption(value, options) : value;
}

/**
 * Splits the unanswered questions three ways: answered from the resume rules, left for the AI (required, nothing sensitive),
 * and flagged for Khaja (sensitive, or required with nothing in his resume to support an answer). Pure; no network or DB.
 */
export function triageQuestions(questions: FormQuestionInput[], ctx: AutoContext, saved: AnswerRecord[] = []) {
  const answers: AnswerOutcome["answers"] = [];
  const flagged: AnswerOutcome["flagged"] = [];
  const forAi: LlmQuestion[] = [];
  for (const q of questions) {
    const kind = q.kind ?? "text";
    const options = q.options ?? [];
    const tier = sensitiveTier(q.label);
    if (tier === "hard") {
      flagged.push({ label: q.label, reason: "sensitive" });
      continue;
    }
    if (tier === "consent") {
      // Consent tier: only his explicit saved answer (Settings / Profiles), never the resume drafter or the AI.
      const value = consentAnswer(q.label, options, saved);
      if (value) answers.push({ label: q.label, answer: value, source: "saved" });
      else flagged.push({ label: q.label, reason: "consent" });
      continue;
    }
    const value = autoAnswer(q.label, options, ctx, kind);
    if (value) {
      answers.push({ label: q.label, answer: value, source: "resume" });
      continue;
    }
    if (q.required && llmEligible({ label: q.label, kind })) forAi.push({ id: q.label, label: q.label, options, kind });
    else if (q.required) flagged.push({ label: q.label, reason: "needs_you" });
  }
  return { answers, flagged, forAi };
}

/**
 * Answers the questions the extension could not fill from saved answers: resume rules first, then one AI call
 * (gateway.ts) for what is left. Any AI failure degrades to "unavailable" and the questions stay flagged.
 */
export async function answerQuestions(
  app: { id: string; profileId: string; jobId: string },
  ownerEmail: string,
  questions: FormQuestionInput[],
  deps: { chat?: typeof chat } = {},
): Promise<AnswerOutcome> {
  const db = getDb();
  const [profile, job] = await Promise.all([getProfile(app.profileId, ownerEmail), db.select().from(jobs).where(eq(jobs.id, app.jobId)).limit(1).then((r) => r[0] ?? null)]);
  const resumeText = profile?.resumeText ?? "";
  const row = (await db.select({ resumeData: profiles.resumeData }).from(profiles).where(eq(profiles.id, app.profileId)).limit(1))[0];
  const stored = row?.resumeData as ResumeData | null;
  const base = stored?.personalInformation ? stored : parseResumeText(resumeText);
  const ctx: AutoContext = { resumeText, resume: base, job: job ? { title: job.title, companyName: job.companyName } : null, skills: profile?.skills ?? [] };
  const saved = (await getAnswers(app.profileId).catch(() => [])) as AnswerRecord[];
  const { answers, flagged, forAi } = triageQuestions(questions, ctx, saved);
  let ai: AnswerOutcome["ai"] = "not_needed";
  if (forAi.length) {
    let failed = false;
    const gateway = deps.chat ?? (await import("@/lib/ai/gateway")).chat;
    const description = job ? (await import("@/lib/apply/pipeline").then((m) => m.fullDescription(job.id)).catch(() => job.descriptionText)).slice(0, 4000) : "";
    const drafted = await draftAnswersWithLlm(forAi, { ...ctx, jobDescription: description }, {
      chat: async (...args) => {
        const result = await gateway(...args);
        if (!result.ok) failed = true;
        return result;
      },
    });
    ai = failed ? "unavailable" : "ok";
    for (const q of forAi) {
      const v = drafted[q.id];
      if (v) answers.push({ label: q.label, answer: v, source: "ai" });
      else flagged.push({ label: q.label, reason: "needs_you" });
    }
    const keep = answers.filter((a) => a.source === "ai" && persistableAnswer({ label: a.label, answer: a.answer }, job?.companyName));
    if (keep.length) await saveAutoAnswers(app.profileId, keep.map((a) => ({ label: a.label, answer: a.answer, source: LLM_SOURCE })), LLM_SOURCE).catch(() => 0);
  }
  // Keep this application's own answers sheet in step with what the page was filled with.
  if (answers.length || flagged.length) {
    const current = (((await db.select({ a: applications.answers }).from(applications).where(eq(applications.id, app.id)).limit(1))[0]?.a ?? []) as { question: string; answer: string }[]).filter(
      (e) => !answers.some((a) => a.label === e.question),
    );
    await db
      .update(applications)
      .set({ answers: [...current, ...answers.map((a) => ({ question: a.label, answer: a.answer }))], missing: flagged.map((f) => f.label).slice(0, 20), updatedAt: new Date() })
      .where(eq(applications.id, app.id));
  }
  return { answers, flagged, ai };
}
