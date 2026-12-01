/**
 * Amazon jobs (amazon.jobs) from its public search JSON. U.S. postings only, posted in the last 7 days, software /
 * data / AI titles. The apply link is Amazon's own candidate site (account.amazon.jobs), filled by lib/apply/amazon-flow.
 */
import type { NormalizedJob } from "@/lib/domain";
import { asRecord, asString, htmlToText } from "@/lib/text";
import { fetchJson } from "@/lib/sources/http";
import type { FetchLike, OptionalAdapter } from "@/lib/sources/types";

export const AMAZON_QUERIES = [
  "software development engineer",
  "software engineer",
  "data engineer",
  "data scientist",
  "machine learning engineer",
  "applied scientist",
  "business intelligence engineer",
  "data analyst",
  "ai engineer",
  "solutions architect",
];

/** Software / data / AI roles (same lane as the auto-apply picker); no interns, no hardware or sales roles. */
const LANE = /\b(software|developer|engineer|data|machine learning|ml|ai|scientist|analyst|architect|devops|sre|cloud)\b/i;
const OUT = /\b(intern|internship|co-?op|sales|account (executive|manager)|recruit|technician|mechanical|electrical|hardware|manufacturing|facilities|warehouse|fulfillment|operations manager|area manager|hr\b|finance|legal)\b/i;
export const amazonInLane = (title: string) => LANE.test(title) && !OUT.test(title);

const DAY = 86_400_000;

/** "December  1, 2026" (Eastern calendar date) -> Date at noon UTC, so day math is stable. */
export function amazonDate(value: string | null): Date | null {
  if (!value) return null;
  const parsed = Date.parse(`${value.replace(/\s+/g, " ").trim()} 12:00 UTC`);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

export function parseAmazon(payload: unknown, now = Date.now()): NormalizedJob[] {
  const jobs = asRecord(payload)?.jobs;
  if (!Array.isArray(jobs)) return [];
  const out: NormalizedJob[] = [];
  for (const entry of jobs) {
    const job = asRecord(entry);
    if (!job) continue;
    const title = asString(job.title);
    const externalId = asString(job.id_icims) ?? asString(job.id);
    const path = asString(job.job_path);
    if (!title || !externalId || !path) continue;
    if (asString(job.country_code) !== "USA") continue;
    if (!amazonInLane(title)) continue;
    const postedAt = amazonDate(asString(job.posted_date));
    if (!postedAt || now - postedAt.getTime() > 8 * DAY) continue;
    const listing = `https://www.amazon.jobs${path}`;
    const apply = asString(job.url_next_step) ?? `https://account.amazon.jobs/jobs/${externalId}/apply`;
    const location = asString(job.normalized_location) ?? asString(job.location);
    const description = htmlToText(
      [asString(job.description), asString(job.basic_qualifications) && `Basic qualifications:<br/>${asString(job.basic_qualifications)}`, asString(job.preferred_qualifications) && `Preferred qualifications:<br/>${asString(job.preferred_qualifications)}`]
        .filter(Boolean)
        .join("<br/><br/>"),
    );
    out.push({
      source: "amazon",
      externalId,
      title: htmlToText(title),
      companyName: "Amazon",
      descriptionText: description,
      locationRaw: location,
      city: asString(job.city),
      region: asString(job.state),
      country: "US",
      workplaceHint: /\bremote\b/i.test(`${title} ${location ?? ""}`) ? "remote" : "onsite",
      applyUrl: /^https:\/\/account\.amazon\.jobs\//.test(apply) ? apply : `https://account.amazon.jobs/jobs/${externalId}/apply`,
      sourceUrl: listing,
      postedAt,
      salary: null,
      raw: { id: externalId, schedule: asString(job.job_schedule_type), category: asString(job.job_category), company: asString(job.company_name) },
    });
  }
  return out;
}

export const amazonAdapter: OptionalAdapter = {
  source: "amazon",
  enabled: () => process.env.AMAZON_JOBS_DISABLED !== "1",
  async fetchJobs(fetchImpl: FetchLike = fetch) {
    const seen = new Map<string, NormalizedJob>();
    for (const query of AMAZON_QUERIES) {
      for (let offset = 0; offset < 300; offset += 100) {
        const url = new URL("https://www.amazon.jobs/en/search.json");
        url.searchParams.set("base_query", query);
        url.searchParams.set("country", "USA");
        url.searchParams.set("sort", "recent");
        url.searchParams.set("result_limit", "100");
        url.searchParams.set("offset", String(offset));
        const payload = await fetchJson(url.toString(), fetchImpl);
        const page = asRecord(payload)?.jobs;
        for (const job of parseAmazon(payload)) seen.set(job.externalId, job);
        // Results are newest first: stop paging once a page has nothing from the last week.
        const last = Array.isArray(page) ? amazonDate(asString(asRecord(page[page.length - 1])?.posted_date)) : null;
        if (!Array.isArray(page) || page.length < 100 || !last || Date.now() - last.getTime() > 8 * DAY) break;
      }
    }
    return [...seen.values()];
  },
};
