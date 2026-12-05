/**
 * ATS classification: URL patterns first, then DOM signatures (embedded ATS iframes, Workday automation ids, ATS
 * script/asset hosts, "Powered by" footers). Used to pick the deterministic adapter and to follow an embedded form
 * (e.g. a Greenhouse iframe on a company careers page) to its own host.
 */
import type { Page } from "playwright";
import { sourceFromUrl, type ApplySource } from "@/lib/apply/hosts";

export type AtsDetection = { source: ApplySource | null; via: "url" | "dom" | "none"; embedUrl?: string; signature?: string };

const DOM_SIGNATURES: { source: ApplySource; re: RegExp }[] = [
  { source: "greenhouse", re: /boards\.greenhouse\.io|job-boards\.greenhouse\.io|grnhse_app|greenhouse\.io\/embed/i },
  { source: "lever", re: /jobs\.lever\.co|lever-jobs-embed|"lever-application/i },
  { source: "ashby", re: /jobs\.ashbyhq\.com|ashby_embed|ashbyhq\.com\/embed/i },
  { source: "workday", re: /myworkdayjobs\.com|data-automation-id="(jobPostingHeader|applyManually|legalNameSection)/i },
  { source: "smartrecruiters", re: /jobs\.smartrecruiters\.com|smartrecruiters\.com\/oneclick/i },
  { source: "icims", re: /\.icims\.com/i },
  { source: "breezy", re: /\.breezy\.hr/i },
  { source: "rippling", re: /ats\.rippling\.com/i },
  { source: "workable", re: /apply\.workable\.com|workable\.com\/api/i },
  { source: "bamboohr", re: /\.bamboohr\.com\/(careers|jobs)/i },
  { source: "recruitee", re: /\.recruitee\.com/i },
  { source: "jazzhr", re: /\.applytojob\.com|resumator/i },
];

/** Pure classifier over a URL plus the page HTML and its frame URLs. */
export function classifyAts(url: string, html = "", frameUrls: string[] = []): AtsDetection {
  const byUrl = sourceFromUrl(url);
  if (byUrl) return { source: byUrl, via: "url" };
  for (const frame of frameUrls) {
    const s = sourceFromUrl(frame);
    if (s) return { source: s, via: "dom", embedUrl: frame, signature: "iframe" };
  }
  for (const sig of DOM_SIGNATURES) {
    const m = sig.re.exec(html);
    if (m) return { source: sig.source, via: "dom", signature: m[0].slice(0, 60) };
  }
  return { source: null, via: "none" };
}

export async function detectAts(page: Page): Promise<AtsDetection> {
  const html = await page.content().catch(() => "");
  const frames = page.frames().map((f) => f.url()).filter((u) => /^https:/.test(u) && u !== page.url());
  return classifyAts(page.url(), html.slice(0, 400_000), frames);
}
