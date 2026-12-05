import { and, eq, sql } from "drizzle-orm";
import { applyTarget } from "@/lib/apply/hosts";
import { latestTailored } from "@/lib/apply/pipeline";
import { getDb } from "@/lib/db/client";
import { applications, jobs, profiles } from "@/lib/db/schema";
import { SECRET_ANSWER_KEYS } from "@/lib/profile/answer-catalog";
import { getAnswers } from "@/lib/services/profiles";
import { getApplied } from "@/lib/services/applied";
import { updateApplicationStatus } from "@/lib/services/applications";

const SECRET_Q = /password|passcode|one[- ]time|verification code|ssn|social security/i;

export function coverLetterText(input: { name: string; title: string; company: string; skillOverlap: string[] }): string {
  const skills = input.skillOverlap.length
    ? `The posting overlaps with skills I already use: ${input.skillOverlap.slice(0, 8).join(", ")}.`
    : "I can speak to the parts of the posting that match the experience on my resume.";
  return [
    "Dear Hiring Team,",
    "",
    `I am applying for the ${input.title} role at ${input.company}. ${skills} I am authorized to work in the United States without sponsorship and I am available to start immediately.`,
    "",
    "My resume is attached. Thank you for your time and consideration.",
    "",
    "Sincerely,",
    input.name,
  ].join("\n");
}

async function jobFor(applicationId: string) {
  const rows = await getDb()
    .select({ job: jobs, profileId: applications.profileId, jobId: applications.jobId })
    .from(applications)
    .leftJoin(jobs, eq(jobs.id, applications.jobId))
    .where(eq(applications.id, applicationId))
    .limit(1);
  return rows[0] ?? null;
}

/** Everything the extension (or the Answer sheet) needs to finish one application by hand. */
export async function finishPacket(applicationId: string) {
  const base = await jobFor(applicationId);
  if (!base) return null;
  const app = await getApplied(base.profileId, applicationId);
  if (!app) return null;
  const job = base.job;
  const target = job ? applyTarget({ source: job.source, externalId: job.externalId ?? "", applyUrl: job.applyUrl }) : null;
  const formUrl = target?.url || app.sourceUrl || app.applyUrl;
  const tailored = await latestTailored(applicationId);
  const profileAnswers = (await getAnswers(base.profileId))
    .filter((a) => !SECRET_ANSWER_KEYS.has(a.key) && a.answer?.trim())
    .map((a) => ({ key: a.key, question: a.question, answer: a.answer }));
  const personal = (tailored?.data as { personalInformation?: { firstName?: string; lastName?: string } } | undefined)?.personalInformation;
  const name = [personal?.firstName, personal?.lastName].filter(Boolean).join(" ") || "Khaja Mujahiddin";
  const skillOverlap = (job?.skillTags ?? []) as string[];
  return {
    id: app.id,
    title: app.title,
    company: app.companyName,
    status: app.status,
    ats: app.ats,
    formUrl,
    answers: app.answers.filter((a) => a.question && a.answer && !SECRET_Q.test(a.question)),
    profileAnswers,
    missing: app.missing,
    resume: tailored?.pdf
      ? { available: true, tailored: true, filename: `${name.replace(/\s+/g, "_")}_Resume.pdf` }
      : await originalResume(base.profileId).then((o) => (o ? { available: true, tailored: false, filename: o.filename } : { available: false, tailored: false, filename: null })),
    coverLetter: app.answers.find((a) => /^cover letter$/i.test(a.question) && a.answer?.trim())?.answer ?? coverLetterText({ name, title: app.title, company: app.companyName, skillOverlap }),
  };
}

/** The uploaded original resume (read only, never changed) when it is a PDF; used only when tailoring did not produce one. */
async function originalResume(profileId: string): Promise<{ pdf: Buffer; filename: string } | null> {
  const row = (await getDb().select({ file: profiles.resumeFile, name: profiles.resumeFilename }).from(profiles).where(eq(profiles.id, profileId)).limit(1))[0];
  if (!row?.file?.length) return null;
  const pdf = Buffer.from(row.file);
  if (pdf.subarray(0, 5).toString() !== "%PDF-") return null;
  return { pdf, filename: (row.name || "Resume.pdf").replace(/[^A-Za-z0-9_.-]+/g, "_") };
}

export async function resumePdfFor(applicationId: string): Promise<{ pdf: Buffer; filename: string } | null> {
  const tailored = await latestTailored(applicationId);
  if (!tailored?.pdf) {
    const base = await jobFor(applicationId);
    return base ? originalResume(base.profileId) : null;
  }
  const p = (tailored.data as { personalInformation?: { firstName?: string; lastName?: string } }).personalInformation;
  const name = [p?.firstName, p?.lastName].filter(Boolean).join("_") || "Resume";
  return { pdf: Buffer.from(tailored.pdf), filename: `${name.replace(/[^A-Za-z0-9_.-]+/g, "_")}_Resume.pdf` };
}

/** Owner confirms (or the extension saw the confirmation page) that the form was submitted. */
export async function markAppliedByHand(applicationId: string, how: string, auto = false) {
  const base = await jobFor(applicationId);
  if (!base) return false;
  await updateApplicationStatus(base.profileId, applicationId, "applied", { note: auto ? `Submitted by Applykar Tailor & Fill (${how}).` : `Submitted by you (${how}).` });
  const event = { at: new Date().toISOString(), kind: "applied_by_hand", text: auto ? `Marked applied: Applykar pressed Submit after filling the form and the confirmation page appeared (${how}).` : `Marked applied: you submitted it after Applykar filled the form (${how}).` };
  await getDb()
    .update(applications)
    .set({ missing: [], events: sql`${applications.events} || ${JSON.stringify([event])}::jsonb` })
    .where(and(eq(applications.id, applicationId)));
  return true;
}
