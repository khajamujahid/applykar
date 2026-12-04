import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { applications, jobs } from "@/lib/db/schema";
import type { ApplicationStatus } from "@/lib/domain";
import type { AppEvent } from "@/lib/apply/pipeline";
import { applyTarget } from "@/lib/apply/hosts";

export type AppliedRow = {
  id: string;
  jobId: string;
  status: ApplicationStatus;
  title: string;
  companyName: string;
  applyUrl: string;
  sourceUrl: string | null;
  /** The employer's application form (what Finish application opens). */
  formUrl: string;
  locationRaw: string | null;
  /** Career site the application went through (Greenhouse, Workday, …). */
  ats: string | null;
  missing: string[];
  hasProof: boolean;
  hasTailored: boolean;
  appliedAt: string | null;
  updatedAt: string;
  createdAt: string;
};

const ATS_LABEL: Record<string, string> = {
  greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday", icims: "iCIMS", smartrecruiters: "SmartRecruiters",
  workable: "Workable", bamboohr: "BambooHR", breezy: "Breezy", jazzhr: "JazzHR", recruitee: "Recruitee", rippling: "Rippling",
  taleo: "Taleo", successfactors: "SuccessFactors", amazon: "Amazon jobs",
};

function atsName(source: string | null, externalId: string | null, applyUrl: string): string | null {
  const target = source ? applyTarget({ source, externalId: externalId ?? "", applyUrl }) : null;
  const key = target?.source ?? source;
  return key ? (ATS_LABEL[key] ?? key) : null;
}

function formUrlFor(source: string | null, externalId: string | null, applyUrl: string, sourceUrl: string | null): string {
  const target = source ? applyTarget({ source, externalId: externalId ?? "", applyUrl }) : null;
  return target?.url || sourceUrl || applyUrl;
}

type Snapshot = { title?: string; companyName?: string; applyUrl?: string; sourceUrl?: string | null; locationRaw?: string | null };

const columns = {
  id: applications.id,
  jobId: applications.jobId,
  status: applications.status,
  missing: applications.missing,
  hasProof: sql<boolean>`${applications.proofPng} IS NOT NULL`,
  hasTailored: sql<boolean>`EXISTS (SELECT 1 FROM tailored_resumes t WHERE t.application_id = ${applications.id})`,
  appliedAt: applications.appliedAt,
  updatedAt: applications.updatedAt,
  createdAt: applications.createdAt,
  snapshot: applications.jobSnapshot,
  title: jobs.title,
  companyName: jobs.companyName,
  applyUrl: jobs.applyUrl,
  sourceUrl: jobs.sourceUrl,
  locationRaw: jobs.locationRaw,
  jobSource: jobs.source,
  jobExternalId: jobs.externalId,
};

function toRow(r: { [K in keyof typeof columns]: unknown }): AppliedRow {
  const snap = (r.snapshot ?? {}) as Snapshot;
  return {
    id: r.id as string,
    jobId: r.jobId as string,
    status: r.status as ApplicationStatus,
    title: (r.title as string) ?? snap.title ?? "Job",
    companyName: (r.companyName as string) ?? snap.companyName ?? "",
    applyUrl: (r.applyUrl as string) ?? snap.applyUrl ?? "",
    sourceUrl: (r.sourceUrl as string | null) ?? snap.sourceUrl ?? null,
    locationRaw: (r.locationRaw as string | null) ?? snap.locationRaw ?? null,
    formUrl: formUrlFor(r.jobSource as string | null, r.jobExternalId as string | null, ((r.applyUrl as string) ?? snap.applyUrl ?? "") as string, ((r.sourceUrl as string | null) ?? snap.sourceUrl ?? null)),
    ats: atsName(r.jobSource as string | null, r.jobExternalId as string | null, ((r.applyUrl as string) ?? snap.applyUrl ?? "") as string),
    missing: (r.missing as string[]) ?? [],
    hasProof: Boolean(r.hasProof),
    hasTailored: Boolean(r.hasTailored),
    appliedAt: r.appliedAt ? (r.appliedAt as Date).toISOString() : null,
    updatedAt: (r.updatedAt as Date).toISOString(),
    createdAt: (r.createdAt as Date).toISOString(),
  };
}

/** All applications for a profile; `query` filters by company name or job title (case-insensitive, in SQL). */
export async function listApplied(profileId: string, query?: string): Promise<AppliedRow[]> {
  const q = query?.trim().slice(0, 100);
  const like = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const rows = await getDb()
    .select(columns)
    .from(applications)
    .leftJoin(jobs, eq(jobs.id, applications.jobId))
    .where(
      like
        ? and(
            eq(applications.profileId, profileId),
            sql`(coalesce(${jobs.companyName}, ${applications.jobSnapshot}->>'companyName', '') ILIKE ${like} OR coalesce(${jobs.title}, ${applications.jobSnapshot}->>'title', '') ILIKE ${like})`,
          )
        : eq(applications.profileId, profileId),
    )
    .orderBy(desc(applications.updatedAt))
    .limit(500);
  return rows.map(toRow);
}

export async function getApplied(profileId: string, id: string) {
  const rows = await getDb()
    .select({ ...columns, events: applications.events, answers: applications.answers, proofNote: applications.proofNote, descriptionText: jobs.descriptionText, salaryLabelMin: jobs.salaryMin, salaryLabelMax: jobs.salaryMax })
    .from(applications)
    .leftJoin(jobs, eq(jobs.id, applications.jobId))
    .where(and(eq(applications.id, id), eq(applications.profileId, profileId)))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return {
    ...toRow(r),
    events: (r.events ?? []) as AppEvent[],
    answers: (r.answers ?? []) as { question: string; answer: string }[],
    proofNote: r.proofNote,
  };
}
