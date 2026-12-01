import type { BrowserContextOptions, Page } from "playwright-core";

/** Desktop Chrome UA (not HeadlessChrome) so CloudFront/WAF checks are less likely to 403 the first byte. */
export const APPLY_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export const APPLY_HEADERS: Record<string, string> = {
  "Accept-Language": "en-US,en;q=0.9",
};

export const APPLY_LAUNCH_ARGS = ["--disable-blink-features=AutomationControlled", "--disable-dev-shm-usage"];

export function applyContextOptions(overrides: BrowserContextOptions = {}): BrowserContextOptions {
  return {
    viewport: { width: 1280, height: 1600 },
    userAgent: APPLY_UA,
    locale: "en-US",
    timezoneId: "America/New_York",
    extraHTTPHeaders: APPLY_HEADERS,
    ...overrides,
  };
}

/** Hide the webdriver flag. Never used to bypass a captcha or WAF challenge page. */
export async function stealthPage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });
}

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
