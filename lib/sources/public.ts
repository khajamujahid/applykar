import type { NormalizedJob, Salary, Workplace } from "@/lib/domain";
import { asRecord, asString, htmlToText, parseDate } from "@/lib/text";
import { fetchJson } from "@/lib/sources/http";
import type { FetchLike, OptionalAdapter } from "@/lib/sources/types";
import { isTitleRelevant, keepUsJob, withinRetainDays } from "@/lib/feed/relevance";
import { enrichJob, isWorldwideCountryList } from "@/lib/enrich/rules";

function yearly(min: unknown, max: unknown, period: string | null): Salary | null {
  const low = typeof min === "number" ? min : Number(min);
  const high = typeof max === "number" ? max : Number(max);
  const hasLow = Number.isFinite(low) && low > 0;
  const hasHigh = Number.isFinite(high) && high > 0;
  if (!hasLow && !hasHigh) return null;
  const hour = (period ?? "").toLowerCase().includes("hour");
  return { min: hasLow ? Number(low) : null, max: hasHigh ? Number(high) : null, currency: "USD", interval: hour ? "hour" : "year" };
}

function firstHttp(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (!match) return null;
  const url = match[0].replace(/[).,;]+$/, "");
  if (/jobicy\.com|remoteok\.com|himalayas\.app|news\.ycombinator\.com/i.test(url)) return null;
  return url;
}

const THIN_HOSTS = new Set([
  "inc.com",
  "facebook.com",
  "twitter.com",
  "x.com",
  "instagram.com",
  "youtube.com",
  "tiktok.com",
  "crunchbase.com",
  "wikipedia.org",
]);

/** Company homepage, privacy/about pages, LinkedIn profiles, and other non-ATS links. */
export function isThinApplyUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const path = parsed.pathname.replace(/\/+$/, "").toLowerCase();
    if (!path || path === "/") return true;
    if (THIN_HOSTS.has(host) || [...THIN_HOSTS].some((name) => host.endsWith(`.${name}`))) return true;
    if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
      if (path.startsWith("/in/") || path.startsWith("/company/") || path.startsWith("/school/")) return true;
    }
    if (/^\/(privacy|privacy-policy|about|about-us|terms|terms-of-service|tos|cookie-policy|cookies|legal|contact|contact-us)(\/|$)/.test(path) && !/\/jobs?\//.test(path)) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function applyUrlOrListing(found: string | null, listingUrl: string): string {
  if (found && !isThinApplyUrl(found)) return found;
  return listingUrl;
}

function isUsLocation(value: string | null | undefined, restrictions?: unknown): boolean {
  if (Array.isArray(restrictions)) {
    const labels = restrictions.map((item) => String(item).trim()).filter(Boolean);
    if (labels.length > 0) {
      const joined = labels.join(", ");
      if (isWorldwideCountryList(joined)) return false;
      const us = labels.some((label) => /\bunited states\b|\busa\b|\bus only\b|^us$/i.test(label));
      return us && !isWorldwideCountryList(joined);
    }
  }
  const text = (value ?? "").trim();
  if (!text) return false;
  if (isWorldwideCountryList(text)) return false;
  return /\bus only\b|\bunited states\b|\busa\b|\bremote[ -]?us\b|, us\b/i.test(text);
}

function workplaceHint(text: string): Workplace {
  return /\bremote\b/i.test(text) ? "remote" : "unknown";
}

export function parseRemoteOk(payload: unknown): NormalizedJob[] {
  if (!Array.isArray(payload)) return [];
  const parsed: NormalizedJob[] = [];
  for (const entry of payload) {
    const job = asRecord(entry);
    if (!job || job.legal || !asString(job.position)) continue;
    const title = asString(job.position)!;
    const externalId = asString(job.id) ?? asString(job.slug);
    const companyName = asString(job.company);
    const listingUrl = asString(job.url) ?? asString(job.apply_url);
    if (!externalId || !companyName || !listingUrl) continue;
    const location = asString(job.location);
    if (!isUsLocation(location)) continue;
    const description = htmlToText(asString(job.description) ?? "");
    const applyUrl = firstHttp(description) ?? listingUrl;
    parsed.push({
      source: "remoteok",
      externalId,
      title,
      companyName,
      descriptionText: description,
      locationRaw: location,
      city: null,
      region: null,
      country: "US",
      workplaceHint: workplaceHint(`${title} ${location ?? ""}`),
      applyUrl,
      sourceUrl: listingUrl,
      postedAt: parseDate(job.date) ?? parseDate(job.epoch),
      salary: yearly(job.salary_min, job.salary_max, "year"),
      raw: { id: externalId },
    });
  }
  return parsed;
}

export function parseJobicy(payload: unknown): NormalizedJob[] {
  const jobs = asRecord(payload)?.jobs;
  if (!Array.isArray(jobs)) return [];
  const parsed: NormalizedJob[] = [];
  for (const entry of jobs) {
    const job = asRecord(entry);
    if (!job) continue;
    const title = asString(job.jobTitle);
    const externalId = asString(job.id) ?? (typeof job.id === "number" ? String(job.id) : null);
    const companyName = asString(job.companyName);
    const listingUrl = asString(job.url);
    if (!title || !externalId || !companyName || !listingUrl) continue;
    const expiry = parseDate(job.expiryDate);
    if (expiry && expiry.getTime() < Date.now()) continue;
    const postedAt = parseDate(job.pubDate);
    if (!withinRetainDays(postedAt)) continue;
    const description = htmlToText(asString(job.jobDescription) ?? asString(job.jobExcerpt) ?? "");
    const location = asString(job.jobGeo);
    parsed.push({
      source: "jobicy",
      externalId,
      title,
      companyName,
      descriptionText: description,
      locationRaw: location,
      city: null,
      region: null,
      country: "US",
      workplaceHint: workplaceHint(`${title} ${location ?? ""} ${description.slice(0, 400)}`),
      applyUrl: applyUrlOrListing(firstHttp(asString(job.jobDescription) ?? ""), listingUrl),
      sourceUrl: listingUrl,
      postedAt,
      salary: yearly(job.salaryMin, job.salaryMax, asString(job.salaryPeriod)),
      raw: { id: externalId },
    });
  }
  return parsed;
}

export function parseHimalayas(payload: unknown): NormalizedJob[] {
  const jobs = asRecord(payload)?.jobs;
  if (!Array.isArray(jobs)) return [];
  const parsed: NormalizedJob[] = [];
  for (const entry of jobs) {
    const job = asRecord(entry);
    if (!job) continue;
    const title = asString(job.title);
    const listingUrl = asString(job.guid) ?? asString(job.applicationLink);
    const companyName = asString(job.companyName);
    if (!title || !listingUrl || !companyName) continue;
    const expiry = parseDate(job.expiryDate);
    if (expiry && expiry.getTime() < Date.now()) continue;
    const postedAt = parseDate(job.pubDate);
    if (!withinRetainDays(postedAt)) continue;
    if (!isUsLocation(null, job.locationRestrictions) && !isUsLocation(htmlToText(asString(job.excerpt) ?? ""))) continue;
    const description = htmlToText(asString(job.description) ?? asString(job.excerpt) ?? "");
    const restrictions = Array.isArray(job.locationRestrictions) ? job.locationRestrictions.map(String).join(", ") : null;
    const applyUrl = asString(job.applicationLink) ?? firstHttp(description) ?? listingUrl;
    parsed.push({
      source: "himalayas",
      externalId: listingUrl,
      title,
      companyName,
      descriptionText: description,
      locationRaw: restrictions,
      city: null,
      region: null,
      country: "US",
      workplaceHint: workplaceHint(`${title} ${restrictions ?? ""}`),
      applyUrl,
      sourceUrl: listingUrl,
      postedAt,
      salary: yearly(job.minSalary, job.maxSalary, asString(job.salaryPeriod)),
      raw: { id: listingUrl },
    });
  }
  return parsed.filter((job) => {
    const enriched = enrichJob({
      title: job.title,
      descriptionText: job.descriptionText,
      locationRaw: job.locationRaw,
      city: job.city,
      region: job.region,
      country: job.country,
      workplaceHint: job.workplaceHint,
      salary: job.salary,
    });
    return keepUsJob({
      usScope: enriched.usScope,
      workplace: enriched.workplace,
      locationRaw: job.locationRaw,
      title: job.title,
      descriptionText: job.descriptionText,
    });
  });
}

function firstLine(text: string): string {
  return htmlToText(text).split("\n").map((line) => line.trim()).find(Boolean) ?? "";
}

export function parseHnComments(payload: unknown, storyId: string): NormalizedJob[] {
  const hits = Array.isArray(payload) ? payload : Array.isArray(asRecord(payload)?.hits) ? (asRecord(payload)?.hits as unknown[]) : [];
  const parsed: NormalizedJob[] = [];
  for (const entry of hits) {
    const comment = asRecord(entry);
    if (!comment) continue;
    const id = asString(comment.objectID) ?? asString(comment.id);
    const parent = asString(comment.parent_id) ?? (typeof comment.parent_id === "number" ? String(comment.parent_id) : null);
    const raw = asString(comment.comment_text) ?? asString(comment.text) ?? "";
    if (!id || !raw) continue;
    if (parent && parent !== storyId) continue;
    const text = htmlToText(raw);
    const header = firstLine(raw);
    if (!header || header.length < 8) continue;
    if (/^\s*update\b/i.test(header) || /no longer taking applications/i.test(header) || /no longer taking applications/i.test(text.slice(0, 400))) continue;
    const parts = header.split(/\s*[|·]\s*/).map((part) => part.trim()).filter(Boolean);
    const companyName = (parts[0] ?? header).replace(/\s*\(.*\)\s*$/, "").slice(0, 200) || "HN company";
    const title = parts[1] ?? (isTitleRelevant(header) ? header : "Software Engineer");
    const location = parts.find((part, index) => index > 0 && /remote|united states|\busa\b|\bus\b|, ?[A-Z]{2}\b/i.test(part)) ?? parts[2] ?? null;
    const blob = `${header}\n${text}`;
    if (!/\b(remote|united states|\busa\b|\bus\b|new york|california|texas|washington|illinois|massachusetts|colorado|connecticut)\b/i.test(blob)) {
      continue;
    }
    const applyUrl = firstHttp(raw) ?? `https://news.ycombinator.com/item?id=${id}`;
    parsed.push({
      source: "hnhiring",
      externalId: `${storyId}:${id}`,
      title: title.slice(0, 300),
      companyName,
      descriptionText: text.slice(0, 4000),
      locationRaw: location && location.length > 160 ? location.slice(0, 160) : location,
      city: null,
      region: null,
      country: null,
      workplaceHint: workplaceHint(blob),
      applyUrl,
      sourceUrl: `https://news.ycombinator.com/item?id=${id}`,
      postedAt: parseDate(comment.created_at) ?? parseDate(comment.created_at_i),
      salary: null,
      raw: { id },
    });
  }
  return parsed;
}

function keepNormalized(job: NormalizedJob, retainDays = 7): boolean {
  const enriched = enrichJob({
    title: job.title,
    descriptionText: job.descriptionText,
    locationRaw: job.locationRaw,
    city: job.city,
    region: job.region,
    country: job.country,
    workplaceHint: job.workplaceHint,
    salary: job.salary,
  });
  return (
    keepUsJob({
      usScope: enriched.usScope,
      workplace: enriched.workplace,
      locationRaw: job.locationRaw,
      title: job.title,
      descriptionText: job.descriptionText,
    }) && withinRetainDays(job.postedAt, retainDays)
  );
}

export const remoteOkAdapter: OptionalAdapter = {
  source: "remoteok",
  enabled: () => process.env.REMOTEOK_DISABLED !== "1",
  async fetchJobs(fetchImpl: FetchLike = fetch) {
    const payload = await fetchJson("https://remoteok.com/api", fetchImpl);
    return parseRemoteOk(payload).filter(keepNormalized);
  },
};

export const jobicyAdapter: OptionalAdapter = {
  source: "jobicy",
  enabled: () => process.env.JOBICY_DISABLED !== "1",
  async fetchJobs(fetchImpl: FetchLike = fetch) {
    const all: NormalizedJob[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 8; page += 1) {
      const url = new URL("https://jobicy.com/api/jobs");
      url.searchParams.set("geo", "usa");
      url.searchParams.set("count", "50");
      if (cursor) url.searchParams.set("cursor", cursor);
      const payload = asRecord(await fetchJson(url.toString(), fetchImpl));
      if (!payload) break;
      all.push(...parseJobicy(payload));
      const next = asString(payload.nextCursor);
      if (!payload.hasMore || !next || next === cursor) break;
      cursor = next;
    }
    return all.filter(keepNormalized);
  },
};

export const himalayasAdapter: OptionalAdapter = {
  source: "himalayas",
  enabled: () => process.env.HIMALAYAS_DISABLED !== "1",
  async fetchJobs(fetchImpl: FetchLike = fetch) {
    const all: NormalizedJob[] = [];
    let cursor: string | null = null;
    let oldestInWindow = true;
    for (let page = 0; page < 20 && oldestInWindow; page += 1) {
      const url = new URL("https://himalayas.app/jobs/api");
      url.searchParams.set("limit", "50");
      if (cursor) url.searchParams.set("cursor", cursor);
      const payload = asRecord(await fetchJson(url.toString(), fetchImpl));
      if (!payload) break;
      const batch = parseHimalayas(payload);
      all.push(...batch);
      const jobs = Array.isArray(payload.jobs) ? payload.jobs : [];
      if (jobs.length === 0) break;
      const last = asRecord(jobs[jobs.length - 1]);
      const lastPosted = last ? parseDate(last.pubDate) : null;
      if (lastPosted && !withinRetainDays(lastPosted)) oldestInWindow = false;
      const next = asString(payload.nextCursor);
      if (!next || next === cursor) break;
      cursor = next;
    }
    return all.filter(keepNormalized);
  },
};

export const hnHiringAdapter: OptionalAdapter = {
  source: "hnhiring",
  enabled: () => process.env.HNHIRING_DISABLED !== "1",
  async fetchJobs(fetchImpl: FetchLike = fetch) {
    const search = asRecord(
      await fetchJson(
        "https://hn.algolia.com/api/v1/search_by_date?query=" +
          encodeURIComponent("Ask HN: Who is hiring?") +
          "&tags=story,author_whoishiring&hitsPerPage=1",
        fetchImpl,
      ),
    );
    const hits = Array.isArray(search?.hits) ? search.hits : [];
    const story = asRecord(hits[0]);
    const storyId = asString(story?.objectID);
    if (!storyId) return [];
    const comments: unknown[] = [];
    for (let page = 0; page < 6; page += 1) {
      const payload = asRecord(
        await fetchJson(`https://hn.algolia.com/api/v1/search?tags=comment,story_${encodeURIComponent(storyId)}&hitsPerPage=100&page=${page}`, fetchImpl),
      );
      const batch = Array.isArray(payload?.hits) ? payload.hits : [];
      comments.push(...batch);
      const pages = typeof payload?.nbPages === "number" ? payload.nbPages : 1;
      if (page + 1 >= pages || batch.length === 0) break;
    }
    return parseHnComments(comments, storyId).filter((job) => keepNormalized(job, 40));
  },
};

export const publicAdapters: OptionalAdapter[] = [remoteOkAdapter, jobicyAdapter, himalayasAdapter, hnHiringAdapter];
