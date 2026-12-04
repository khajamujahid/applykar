import type { BrowserContextOptions, Page } from "playwright-core";


export const APPLY_HEADERS: Record<string, string> = {
  "Accept-Language": "en-US,en;q=0.9",
};

/** Ordinary browser: no anti-detection flags, no user-agent or fingerprint changes. */
export const APPLY_LAUNCH_ARGS = ["--disable-dev-shm-usage"];

export function applyContextOptions(overrides: BrowserContextOptions = {}): BrowserContextOptions {
  return {
    viewport: { width: 1280, height: 1600 },
    locale: "en-US",
    timezoneId: "America/New_York",
    extraHTTPHeaders: APPLY_HEADERS,
    ...overrides,
  };
}

/** Kept for callers; intentionally does nothing. Applykar runs an ordinary, undisguised browser. */
export async function stealthPage(_page: Page): Promise<void> {}

/** Public listing plus the OneClick UI route (and smartr.me alias) for a SmartRecruiters job URL. */
export function smartRecruitersUrls(url: string): string[] {
  const m = /^https:\/\/(?:jobs\.smartrecruiters\.com|www\.smartr\.me)\/(?:oneclick-ui\/company\/)?([^/?#]+)(?:\/publication)?\/([^/?#]+)/i.exec(url);
  if (!m) return [url];
  const company = m[1]!;
  const id = m[2]!;
  return [
    `https://jobs.smartrecruiters.com/${company}/${id}`,
    `https://jobs.smartrecruiters.com/oneclick-ui/company/${company}/publication/${id}`,
    `https://www.smartr.me/oneclick-ui/company/${company}/publication/${id}`,
  ].filter((item, i, all) => all.indexOf(item) === i);
}
