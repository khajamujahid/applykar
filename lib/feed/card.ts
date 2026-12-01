import type { ApplicationStatus, JobType, ScoredJob, Workplace } from "@/lib/domain";
import { formatSalary } from "@/lib/domain";
import { jobTypeOf } from "@/lib/feed/listing";

/**
 * Fields the feed list actually renders. Score notes, skill tags, breakdown, and
 * description stay off this payload so 80 cards stay small. The detail pane loads
 * the rest from /api/jobs/:id.
 */
export type FeedCard = Pick<
  ScoredJob,
  | "id"
  | "title"
  | "companyName"
  | "source"
  | "locationRaw"
  | "city"
  | "region"
  | "workplace"
  | "salaryLabel"
  | "salaryInterval"
  | "yoeMin"
  | "jobType"
  | "postedAt"
  | "isNew"
  | "score"
  | "saved"
  | "applicationId"
  | "applicationStatus"
  | "applyUrl"
  | "sourceUrl"
>;

export type FeedCardRow = {
  id: string;
  title: string;
  companyName: string;
  source: string;
  locationRaw: string | null;
  city: string | null;
  region: string | null;
  workplace: Workplace | string;
  yoeMin: number | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryInterval: ScoredJob["salaryInterval"];
  applyUrl: string;
  sourceUrl: string | null;
  postedAt: Date | string | null;
  firstSeenAt?: Date | string | null;
  saved: boolean | null;
  applicationId: string | null;
  applicationStatus: ApplicationStatus | null;
};

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : value;
}

export function toFeedCardFromRow(row: FeedCardRow, score = 0): FeedCard {
  const postedAt = iso(row.postedAt);
  const firstSeenAt = iso(row.firstSeenAt);
  const workplace = row.workplace === "remote" || row.workplace === "hybrid" || row.workplace === "onsite" || row.workplace === "unknown" ? row.workplace : "unknown";
  return {
    id: row.id,
    title: row.title,
    companyName: row.companyName,
    source: row.source as FeedCard["source"],
    locationRaw: row.locationRaw,
    city: row.city,
    region: row.region,
    workplace,
    salaryLabel: formatSalary({
      salaryMin: row.salaryMin,
      salaryMax: row.salaryMax,
      salaryInterval: row.salaryInterval,
    }),
    salaryInterval: row.salaryInterval,
    yoeMin: row.yoeMin,
    jobType: jobTypeOf(row.title, "") as JobType,
    postedAt,
    isNew: Date.now() - new Date(postedAt ?? firstSeenAt ?? 0).getTime() < 86_400_000,
    score,
    saved: Boolean(row.saved),
    applicationId: row.applicationId,
    applicationStatus: row.applicationStatus,
    applyUrl: row.applyUrl,
    sourceUrl: row.sourceUrl,
  };
}

export function applyRankedScores(ids: string[], scores: number[], cards: FeedCard[]): FeedCard[] {
  const map = new Map(ids.map((id, i) => [id, scores[i]]));
  return cards.map((card) => {
    const score = map.get(card.id);
    return score == null ? card : { ...card, score };
  });
}
