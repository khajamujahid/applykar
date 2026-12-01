/** Default number of feed cards per page (and per Show more click). */
export const FEED_PAGE_SIZE = 80;

/** Recommended scores this many newest title_relevant rows (index walk, no description_text). */
export const FEED_SCORE_WINDOW = 4_000;

/** Hard cap, aligned with the capped feed count. */
export const FEED_LIMIT_CAP = 10_000;

export function feedPageSize(limit?: number): number {
  if (limit == null || !Number.isFinite(limit) || limit <= 0) return FEED_PAGE_SIZE;
  return Math.min(FEED_LIMIT_CAP, Math.max(1, Math.floor(limit)));
}

/** Fetch more than the page so hard filters can still fill 80, and Recommended can score ~4,000. */
export function feedFetchLimit(pageSize: number, tab = "recommended"): number {
  const overFetch = pageSize + FEED_PAGE_SIZE;
  if (tab === "recommended") return Math.min(FEED_LIMIT_CAP, Math.max(FEED_SCORE_WINDOW, overFetch));
  return Math.min(FEED_LIMIT_CAP, Math.max(overFetch, pageSize * 2));
}

export function nextFeedLimit(limit?: number): number {
  return Math.min(FEED_LIMIT_CAP, (limit ?? FEED_PAGE_SIZE) + FEED_PAGE_SIZE);
}

/** Keep Show more until the visible list has exhausted the feed total. */
export function shouldShowMore(
  shown: number,
  requested: number | undefined,
  total: number,
  totalCapped = false,
): boolean {
  if (shown <= 0) return false;
  if (shown < total) return true;
  return totalCapped && shown < FEED_LIMIT_CAP;
}

/**
 * When the SQL fetch is exhausted, prefer the in-memory post-filter length (listing filters,
 * any residual hard filters) so the advertised total matches cards that can actually be shown.
 * If the fetch was limited, keep the SQL count (which must already include SQL hard filters).
 */
export function visibleFeedTotal(input: {
  sqlCount: number;
  sqlCapped?: boolean;
  fetched: number;
  fetchLimit: number;
  afterFilters: number;
}): { total: number; capped: boolean } {
  const capped = Boolean(input.sqlCapped);
  if (!capped && input.fetched < input.fetchLimit) {
    return { total: input.afterFilters, capped: false };
  }
  return { total: input.sqlCount, capped };
}
