/** Time windows and URL params for the Recent jobs page. Client-safe: no database imports. */
export const RECENT_WINDOWS = [
  { value: "5h", hours: 5, label: "Last 5 hours" },
  { value: "24h", hours: 24, label: "Last 24 hours" },
  { value: "5d", hours: 120, label: "Last 5 days" },
  { value: "10d", hours: 240, label: "Last 10 days" },
  { value: "30d", hours: 720, label: "Last 30 days" },
] as const;

export type RecentWindow = (typeof RECENT_WINDOWS)[number]["value"];
export const DEFAULT_RECENT_WINDOW: RecentWindow = "24h";
export const RECENT_PAGE_SIZE = 50;
/** Excel allows 1,048,576 rows per sheet; one is the header. */
export const EXCEL_MAX_ROWS = 1_048_575;

export type RecentFilters = { window: RecentWindow; hours: number; q: string; us: boolean };

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

function pick(params: Params, key: string): string {
  if (params instanceof URLSearchParams) return params.get(key) ?? "";
  const value = params[key];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export function parseRecentFilters(params: Params): RecentFilters {
  const raw = pick(params, "w");
  const found = RECENT_WINDOWS.find((w) => w.value === raw) ?? RECENT_WINDOWS.find((w) => w.value === DEFAULT_RECENT_WINDOW)!;
  const q = pick(params, "q").replace(/\s+/g, " ").trim().slice(0, 80);
  // US-only is on unless explicitly switched off with us=0.
  return { window: found.value, hours: found.hours, q, us: pick(params, "us") !== "0" };
}

export function recentQuery(filters: Pick<RecentFilters, "window" | "q" | "us">): string {
  const params = new URLSearchParams();
  params.set("w", filters.window);
  if (filters.q) params.set("q", filters.q);
  if (!filters.us) params.set("us", "0");
  return params.toString();
}

/** applykar-jobs-<filter>-<YYYY-MM-DD>.xlsx; the date is the owner's (ET) calendar day. */
export function exportFileName(filters: Pick<RecentFilters, "window" | "q" | "us">, now: Date = new Date(), tz = "America/New_York"): string {
  const day = now.toLocaleDateString("en-CA", { timeZone: tz });
  const slug = filters.q
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  const parts = ["applykar-jobs", filters.window, ...(slug ? [slug] : []), ...(filters.us ? [] : ["all-countries"]), day];
  return `${parts.join("-")}.xlsx`;
}
