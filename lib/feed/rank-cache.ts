import type { JobFilters, ProfileRecord, ScoredJob } from "@/lib/domain";

/** Ranked-id cache TTL: long enough to make warm /feed cheap, short enough after ingest. */
export const FEED_RANK_TTL_MS = 5 * 60 * 1000;

export const FEED_RANK_TAG = "feed-rank";

/** Extra card ids fetched so a hidden/stale row in the cached window can be backfilled. */
export const FEED_CARD_BACKFILL = 24;

const MEMORY_CAP = 24;

export type RankedFeed = {
  ids: string[];
  fetched: number;
  fetchLimit: number;
  afterFilters: number;
  sqlCount: number;
  sqlCapped: boolean;
  fresh: number;
  computedAt: number;
};

type Entry = { value: RankedFeed; expiresAt: number };

const memory = new Map<string, Entry>();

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

export function getCachedRank(key: string, now = Date.now()): RankedFeed | null {
  const entry = memory.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= now) {
    memory.delete(key);
    return null;
  }
  return entry.value;
}

export function setCachedRank(key: string, value: RankedFeed, now = Date.now(), ttlMs = FEED_RANK_TTL_MS): void {
  if (memory.size >= MEMORY_CAP) {
    const first = memory.keys().next().value;
    if (first) memory.delete(first);
  }
  memory.set(key, { value, expiresAt: now + ttlMs });
}

export function clearFeedRankMemory(profileId?: string): void {
  if (!profileId) {
    memory.clear();
    return;
  }
  for (const key of memory.keys()) {
    if (key.includes(`"profileId":"${profileId}"`)) memory.delete(key);
  }
}

/** Drop in-process entries and (when running inside Next) the shared data cache. */
export function invalidateFeedRank(profileId?: string): void {
  clearFeedRankMemory(profileId);
  void revalidateFeedRankTag(profileId);
}

async function revalidateFeedRankTag(profileId?: string): Promise<void> {
  try {
    const { revalidateTag } = await import("next/cache");
    if (profileId) revalidateTag(`${FEED_RANK_TAG}-${profileId}`, "max");
    else revalidateTag(FEED_RANK_TAG, "max");
  } catch {
    // mass-ingest and unit tests are not a Next request; the 5-minute TTL covers ingest.
  }
}

/**
 * Memory first (same isolate, no serialization), then Next's data cache so warm
 * instances can share a ranked list for ~5 minutes.
 */
export async function withFeedRankCache(key: string, tags: string[], compute: () => Promise<RankedFeed>): Promise<RankedFeed> {
  const hit = getCachedRank(key);
  if (hit) return hit;
  let value: RankedFeed;
  try {
    const { unstable_cache } = await import("next/cache");
    value = await unstable_cache(compute, ["feed-rank", key], { revalidate: 300, tags: [FEED_RANK_TAG, ...tags] })();
  } catch {
    value = await compute();
  }
  setCachedRank(key, value);
  return value;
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

/** Kept so tests can assert scoring notes still attach to a hydrated card. */
export function attachCachedOrder<T extends Pick<ScoredJob, "id">>(rankedIds: string[], cards: T[]): T[] {
  return mergeRankedCards(rankedIds, cards, cards.length);
}
