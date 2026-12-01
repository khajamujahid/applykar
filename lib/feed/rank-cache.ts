import { revalidateTag, unstable_cache } from "next/cache";
import type { JobFilters, ProfileRecord } from "@/lib/domain";

/**
 * Vercel data-cache lifetime for the ranked id list. Stale-while-revalidate: after
 * this interval the next request still gets the cached list while a background
 * recompute fills the cache. Ingest and profile edits call revalidateTag instead
 * of waiting for the hour.
 */
export const FEED_RANK_REVALIDATE_SECONDS = 60 * 60;

export const FEED_RANK_TAG = "feed-rank";

/** Extra card ids fetched so a hidden/stale row in the cached window can be backfilled. */
export const FEED_CARD_BACKFILL = 24;

export type RankedFeed = {
  ids: string[];
  scores: number[];
  fetched: number;
  fetchLimit: number;
  afterFilters: number;
  sqlCount: number;
  sqlCapped: boolean;
  fresh: number;
  computedAt: number;
};

function stableList(values: string[] | undefined): string[] {
  return values?.length ? [...values].sort() : [];
}

/**
 * Fingerprint of the scoring/filter fields on a profile. Used in the cache key so a
 * profile edit busts the ranked list even if tag invalidation is unavailable.
 */
export function profileRankStamp(profile: Pick<
  ProfileRecord,
  | "skills"
  | "targetTitles"
  | "locations"
  | "interests"
  | "seniorityFilters"
  | "yearsExperience"
  | "yoeMax"
  | "salaryMin"
  | "salaryMax"
  | "c2cMinHourly"
  | "usaOnly"
  | "skipW2Only"
  | "includeLeadership"
  | "prefersC2c"
>): string {
  return JSON.stringify([
    stableList(profile.skills),
    stableList(profile.targetTitles),
    stableList(profile.locations),
    stableList(profile.interests),
    stableList(profile.seniorityFilters),
    profile.yearsExperience,
    profile.yoeMax,
    profile.salaryMin,
    profile.salaryMax,
    profile.c2cMinHourly,
    profile.usaOnly,
    profile.skipW2Only,
    profile.includeLeadership,
    profile.prefersC2c,
  ]);
}

/**
 * Cache key for a ranked id list. `filters.limit` is omitted so Show more reuses the
 * same scored window and only fetches more card rows.
 */
export function feedRankCacheKey(profileId: string, stamp: string, filters: JobFilters): string {
  return JSON.stringify({
    v: 3,
    profileId,
    stamp,
    tab: filters.tab ?? "recommended",
    q: filters.q ?? "",
    workplace: stableList(filters.workplace),
    seniority: stableList(filters.seniority),
    sources: stableList(filters.sources),
    postedWithinDays: filters.postedWithinDays ?? null,
    postedWithinHours: filters.postedWithinHours ?? null,
    jobTypes: stableList(filters.jobTypes),
    c2cOnly: Boolean(filters.c2cOnly),
    hasSalary: Boolean(filters.hasSalary),
    yoeMax: filters.yoeMax ?? null,
    includeLeadership: filters.includeLeadership ?? null,
    includeNonUs: filters.includeNonUs ?? null,
    includeW2Only: filters.includeW2Only ?? null,
    savedOnly: Boolean(filters.savedOnly),
    jobFunction: filters.jobFunction ?? "",
    title: filters.title ?? "",
    near: filters.near ?? "",
    radiusMiles: filters.radiusMiles ?? null,
    salaryFloor: filters.salaryFloor ?? null,
    excludeStaffing: Boolean(filters.excludeStaffing),
    sponsorship: filters.sponsorship ?? "",
    industry: filters.industry ?? "",
    companyStage: filters.companyStage ?? "",
    companySize: filters.companySize ?? "",
    includeText: filters.includeText ?? "",
    excludeText: filters.excludeText ?? "",
    excludeCompanies: filters.excludeCompanies ?? "",
  });
}

export function feedRankProfileTag(profileId: string): string {
  return `${FEED_RANK_TAG}-${profileId}`;
}

/**
 * Purge the shared ranked-id data cache. Call this from a Next.js route or
 * server action (the cron ingest route is the ingest path). Returns false when
 * next/cache is unavailable, e.g. mass-ingest in a plain Node process.
 */
export async function invalidateFeedRank(profileId?: string): Promise<boolean> {
  try {
    if (profileId) revalidateTag(feedRankProfileTag(profileId), "max");
    else revalidateTag(FEED_RANK_TAG, "max");
    return true;
  } catch {
    return false;
  }
}

/**
 * Read the ranked id list from Vercel's data cache. On a stale hit the cached
 * list is returned and the 4,000-row score is refreshed in the background, so
 * a page load does not pay the recompute.
 */
export async function withFeedRankCache(key: string, tags: string[], compute: () => Promise<RankedFeed>): Promise<RankedFeed> {
  return unstable_cache(compute, ["feed-rank", key], {
    revalidate: FEED_RANK_REVALIDATE_SECONDS,
    tags: [FEED_RANK_TAG, ...tags],
  })();
}

/** Rebuild a page of cards in ranked order, skipping ids missing from the card fetch (hidden/stale). */
export function mergeRankedCards<T extends { id: string }>(rankedIds: string[], cards: T[], pageSize: number): T[] {
  const byId = new Map(cards.map((card) => [card.id, card]));
  const out: T[] = [];
  for (const id of rankedIds) {
    const card = byId.get(id);
    if (!card) continue;
    out.push(card);
    if (out.length >= pageSize) break;
  }
  return out;
}

export function cardPrefetchIds(rankedIds: string[], pageSize: number, backfill = FEED_CARD_BACKFILL): string[] {
  return rankedIds.slice(0, Math.min(rankedIds.length, pageSize + backfill));
}

export function isRecommendedRankCacheable(filters: JobFilters): boolean {
  const tab = filters.tab ?? "recommended";
  return tab === "recommended" && !filters.savedOnly;
}
