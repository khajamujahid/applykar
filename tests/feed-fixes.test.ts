import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyUrlKey, dedupeKey, markDuplicates } from "@/lib/dedupe";
import { detectUsScope, detectWorkplace, parseSalary } from "@/lib/enrich/rules";
import { collapseEworByRole, isEworListing } from "@/lib/feed/ewor";
import { displayCompanyName, isWorkdaySlugName, workdayCompanyDisplayName } from "@/lib/sources/workday-name";
import { isTitleRelevant, keepUsJob, titleRelevantPredicate } from "@/lib/feed/relevance";
import { hardFilterWhere } from "@/lib/feed/hard-filters";
import { FEED_PAGE_SIZE, FEED_SCORE_WINDOW, feedFetchLimit, feedPageSize, nextFeedLimit, shouldShowMore, visibleFeedTotal } from "@/lib/feed/pagination";
import { applyRankedScores, toFeedCardFromRow } from "@/lib/feed/card";
import {
  FEED_CARD_BACKFILL,
  FEED_RANK_REVALIDATE_SECONDS,
  FEED_RANK_TAG,
  cardPrefetchIds,
  feedRankCacheKey,
  feedRankProfileTag,
  isRecommendedRankCacheable,
  mergeRankedCards,
  profileRankStamp,
  type RankedFeed,
} from "@/lib/feed/rank-cache";
import { salaryAdjustment, scoreJob } from "@/lib/fit/score";
import { defaultProfile } from "@/lib/profile/defaults";
import type { ProfileRecord, ScoredJob, Seniority } from "@/lib/domain";
import { isThinApplyUrl, parseHimalayas, parseHnComments, parseJobicy, parseRemoteOk } from "@/lib/sources/public";
import { workdayDetailCap, workdayDetailConcurrency, workdayJobDetailUrl } from "@/lib/sources/more";

const profile: ProfileRecord = {
  ...defaultProfile(),
  id: "profile-1",
  email: "khaja@applykar.local",
  skills: ["python", "sql"],
  targetTitles: ["software engineer", "data engineer"],
  locations: ["Remote", "United States"],
  yearsExperience: 6,
  onboardingComplete: true,
};

function job(overrides: Partial<ScoredJob> = {}): ScoredJob {
  return {
    jobType: "full_time",
    isNew: false,
    id: "job-1",
    title: "Senior Data Engineer",
    companyName: "Acme",
    source: "greenhouse",
    locationRaw: "Remote, United States",
    city: null,
    region: null,
    workplace: "remote",
    seniority: "senior",
    yoeMin: 4,
    salaryLabel: "$110k",
    salaryMin: 110000,
    salaryMax: 120000,
    salaryInterval: "year",
    w2Only: false,
    c2cFriendly: false,
    noSponsorship: false,
    usScope: "us",
    applyUrl: "https://example.com/apply",
    sourceUrl: null,
    postedAt: null,
    skillTags: ["python", "sql"],
    score: 0,
    scoreNotes: [],
    breakdown: { skills: 0, experience: 0, title: 0, location: 0 },
    why: "",
    saved: false,
    hidden: false,
    applicationId: null,
    applicationStatus: null,
    description: null,
    ...overrides,
  };
}

describe("F7 parseSalary", () => {
  it("still parses yearly and hourly pay", () => {
    expect(parseSalary("$140,000 - $180,000 a year")).toMatchObject({ min: 140000, max: 180000, interval: "year" });
    expect(parseSalary("$140k–$180k")).toMatchObject({ min: 140000, max: 180000, interval: "year" });
    expect(parseSalary("$65 - $80 per hour")).toMatchObject({ min: 65, max: 80, interval: "hour" });
    expect(parseSalary("USD 160000")).toMatchObject({ min: 160000, interval: "year" });
  });

  it("does not treat years of experience or sign-on bonuses as salary", () => {
    expect(parseSalary("3-5 years of experience")).toMatchObject({ min: null, max: null });
    expect(parseSalary("4 to 7 years")).toMatchObject({ min: null, max: null });
    expect(parseSalary("$1000 sign on bonus")).toMatchObject({ min: null, max: null });
    expect(parseSalary("Salary: $0 - $0")).toMatchObject({ min: null, max: null });
  });

  it("rescales or drops mixed-unit yearly ranges like 140-155000", () => {
    expect(parseSalary("140-155000")).toMatchObject({ min: 140000, max: 155000, interval: "year" });
    expect(parseSalary("$140 - $155,000 a year")).toMatchObject({ min: 140000, max: 155000, interval: "year" });
    expect(parseSalary("5-20000 years")).toMatchObject({ min: null, max: null });
  });
});

describe("F8 detectUsScope", () => {
  it("does not treat DE/UT as US states when a foreign country is present", () => {
    expect(detectUsScope({ location: "Berlin, DE | Germany (REMOTE) | Stuttgart, DE" })).toBe("non_us");
    expect(detectUsScope({ location: "Leusden, UT 3833LB, Netherlands" })).toBe("non_us");
    expect(detectUsScope({ location: "Czechia" })).toBe("non_us");
    expect(detectUsScope({ location: "Romania" })).toBe("non_us");
  });

  it("still recognizes real US locations", () => {
    expect(detectUsScope({ location: "Austin, TX" })).toBe("us");
    expect(detectUsScope({ location: "Los Angeles, CA" })).toBe("us");
    expect(detectUsScope({ location: "Wilmington, DE" })).toBe("us");
    expect(detectUsScope({ location: "New York, NY | London, UK" })).toBe("us");
    expect(detectUsScope({ location: "Remote" })).toBe("unknown");
    expect(detectUsScope({ location: "Bogota" })).toBe("non_us");
    expect(detectUsScope({ location: "Remote, Bogota" })).toBe("non_us");
    expect(detectUsScope({ location: "Argentina, Australia, Brazil, Canada, Germany, India, United Kingdom, United States" })).toBe("non_us");
    expect(detectUsScope({ location: "United States", country: "US" })).toBe("us");
    expect(detectUsScope({ location: "Washington, DC" })).toBe("us");
  });

  it("checks country and Canadian province names before USPS abbreviations like DC", () => {
    expect(detectUsScope({ location: "Bogota D.C. / DC / Colombia" })).toBe("non_us");
    expect(detectUsScope({ location: "Bogotá, Colombia" })).toBe("non_us");
    expect(detectUsScope({ location: "Montréal, QC" })).toBe("non_us");
    expect(detectUsScope({ location: "Montreal, QC" })).toBe("non_us");
    expect(detectUsScope({ location: "Toronto, ON" })).toBe("non_us");
    expect(detectUsScope({ location: "Vancouver, BC" })).toBe("non_us");
    expect(detectUsScope({ location: "Calgary, AB" })).toBe("non_us");
    expect(detectUsScope({ location: "Athens, Greece / REMOTE" })).toBe("non_us");
    expect(detectUsScope({ location: "REMOTE (Brazil)" })).toBe("non_us");
    expect(detectUsScope({ location: "REMOTE worldwide" })).toBe("non_us");
    expect(detectUsScope({ location: "100% Remote (Global)" })).toBe("non_us");
    expect(detectUsScope({ location: "REMOTE (most countries)" })).toBe("non_us");
    expect(detectUsScope({ location: "REMOTE, ALMOST ANYWHERE" })).toBe("non_us");
    expect(detectUsScope({ location: "REMOTE (Canada)" })).toBe("non_us");
    expect(detectUsScope({ location: "Europe" })).toBe("non_us");
    expect(detectUsScope({ location: "REMOTE worldwide", country: "US" })).toBe("non_us");
    expect(detectUsScope({ location: "REMOTE", country: "US", description: "We're hiring in Greece, remote." })).toBe("non_us");
    expect(detectUsScope({ location: "US Remote" })).toBe("us");
    expect(detectUsScope({ location: "US-Based / Remote" })).toBe("us");
    expect(detectUsScope({ location: "HYBRID (NC) / REMOTE" })).toBe("us");
    expect(detectUsScope({ location: "Fully Remote (US-only)", description: "We also have contractors in Canada and Europe." })).toBe("us");
    expect(detectUsScope({ location: "Birmingham | CO-Bogot&aacute;, AL" })).toBe("non_us");
  });

  it("lets explicit United States or a US city+state win over foreign city-name matches", () => {
    expect(detectUsScope({ location: "Ontario, CA" })).toBe("us");
    expect(detectUsScope({ location: "Ontario, California, United States" })).toBe("us");
    expect(detectUsScope({ location: "Ontario, CA / Ontario, California, United States" })).toBe("us");
    expect(detectUsScope({ location: "Vancouver, WA, United States" })).toBe("us");
    expect(detectUsScope({ location: "Vancouver, WA" })).toBe("us");
    expect(detectUsScope({ location: "Los Angeles, CA" })).toBe("us");
    expect(detectUsScope({ location: "Washington, DC" })).toBe("us");
  });

  it("keeps mixed US+Canada eligible and tags clear US HN locations as us", () => {
    expect(detectUsScope({ location: "REMOTE (US, Canada)" })).toBe("us");
    expect(detectUsScope({ location: "REMOTE (US/Canada)" })).toBe("us");
    expect(detectUsScope({ location: "REMOTE (US, UK)" })).toBe("us");
    expect(detectUsScope({ location: "REMOTE (UK)" })).toBe("non_us");
    expect(detectUsScope({ location: "Remote (EU time zone)" })).toBe("non_us");
    expect(detectUsScope({ location: "REMOTE (multiple countries)" })).toBe("non_us");
    expect(detectUsScope({ location: "Remote" })).toBe("unknown");
    expect(detectUsScope({ location: "US/Canada only" })).toBe("us");
    expect(detectUsScope({ location: "Remote (United States | Canada)" })).toBe("us");
    expect(detectUsScope({ location: "Fully Remote (US-only)" })).toBe("us");
    expect(detectUsScope({
      location: "Fully Remote (US-only)",
      description: "We also have contractors in Canada and Europe.",
    })).toBe("us");
    expect(detectUsScope({
      location: "Northern Virginia / Washington DC Metro Area - HYBRID & ONSITE roles available - USA only. Candidates MUST be based in the United States",
    })).toBe("us");
    expect(detectUsScope({ location: "Seattle, On-Site" })).toBe("us");
  });

  it("treats trailing CO after a Colombian city+region as Colombia, and QC/ON/BC/AB + CA/CAN as Canada", () => {
    expect(detectUsScope({ location: "Bogotá, CUN, CO" })).toBe("non_us");
    expect(detectUsScope({ location: "Bogota, CUN, CO" })).toBe("non_us");
    expect(detectUsScope({ location: "VILLE DE QUEBEC, QC, CAN" })).toBe("non_us");
    expect(detectUsScope({ location: "Blainville, QC, CA" })).toBe("non_us");
    expect(detectUsScope({ location: "Montréal, QC" })).toBe("non_us");
    expect(detectUsScope({ location: "Denver, CO" })).toBe("us");
    expect(detectUsScope({ location: "Quebec City, CA" })).toBe("non_us");
    expect(detectUsScope({ location: "Grande Prairie, AB , CA" })).toBe("non_us");
    expect(detectUsScope({ location: "Chicago, IL, United States" })).toBe("us");
    expect(detectUsScope({ location: "Geneva, IL, United States" })).toBe("us");
    expect(detectUsScope({ location: "Notre Dame, IN, United States" })).toBe("us");
    expect(detectUsScope({ location: "Ontario, CA, United States" })).toBe("us");
    expect(detectUsScope({ location: "Brazil, IN, United States", city: "Brazil", region: "IN", country: "us" })).toBe("us");
    expect(detectUsScope({ location: "Peru, IL, United States", city: "Peru", region: "IL", country: "us" })).toBe("us");
    expect(detectUsScope({ location: "Mexico, MO, United States", city: "Mexico", region: "MO", country: "us" })).toBe("us");
    expect(detectUsScope({ location: "Lake Wales, FL, United States", city: "Lake Wales", region: "FL", country: "us" })).toBe("us");
    expect(detectUsScope({ location: "North Wales, PA, United States", city: "North Wales", region: "PA", country: "us" })).toBe("us");
    expect(detectUsScope({ location: "Las Cruces, New Mexico, United States", city: "Las Cruces", region: "New Mexico", country: "United States" })).toBe("us");
    expect(detectUsScope({ location: "Geneva, New York" })).toBe("us");
    expect(detectUsScope({ location: "Geneva, NY" })).toBe("us");
    expect(detectUsScope({ location: "Amsterdam, New York" })).toBe("us");
    expect(detectUsScope({ location: "Hamburg, New York" })).toBe("us");
    expect(detectUsScope({ location: "Hamburg, NY" })).toBe("us");
    expect(detectUsScope({ location: "3201 New Mexico Campus (Washington, DC)" })).toBe("us");
  });
});

describe("F12 workplace and keepUs", () => {
  it("prefers remote in the title", () => {
    expect(detectWorkplace("onsite", "Remote Software Engineer\nOn-site in Austin")).toBe("remote");
  });

  it("drops unknown-scope jobs with an empty location unless they are remote or US-described", () => {
    expect(keepUsJob({ usScope: "unknown", workplace: "unknown", locationRaw: null, title: "Cook" })).toBe(false);
    expect(keepUsJob({ usScope: "unknown", workplace: "remote", locationRaw: null, title: "Engineer" })).toBe(true);
    expect(keepUsJob({ usScope: "us", workplace: "onsite", locationRaw: "Austin, TX", title: "Engineer" })).toBe(true);
    expect(keepUsJob({ usScope: "unknown", workplace: "remote", locationRaw: "Berlin, Germany", title: "Engineer" })).toBe(false);
    expect(keepUsJob({ usScope: "unknown", workplace: "remote", locationRaw: "Lima, Peru", title: "Sr. Data Scientist" })).toBe(false);
    expect(keepUsJob({ usScope: "unknown", workplace: "remote", locationRaw: null, title: "Senior Data Engineer - Canada only" })).toBe(false);
    expect(keepUsJob({ usScope: "unknown", workplace: "remote", locationRaw: "Bogota", title: "Sr. Data Scientist" })).toBe(false);
    expect(keepUsJob({ usScope: "us", workplace: "remote", locationRaw: "Argentina, Australia, Brazil, Canada, Germany, India, United Kingdom, United States", title: "Rockstar Fullstack Developer" })).toBe(false);
    expect(keepUsJob({ usScope: "unknown", workplace: "remote", locationRaw: "Montréal, QC", title: "Senior Software Engineer" })).toBe(false);
    expect(keepUsJob({ usScope: "unknown", workplace: "remote", locationRaw: "Montreal, QC", title: "Senior Software Engineer", descriptionText: "Alveole" })).toBe(false);
    expect(keepUsJob({ usScope: "us", workplace: "remote", locationRaw: "Athens, Greece / REMOTE", title: "Engineer" })).toBe(false);
    expect(keepUsJob({ usScope: "us", workplace: "remote", locationRaw: "REMOTE (Brazil)", title: "Engineer" })).toBe(false);
    expect(keepUsJob({ usScope: "us", workplace: "remote", locationRaw: "REMOTE worldwide", title: "Engineer" })).toBe(false);
    expect(keepUsJob({ usScope: "non_us", workplace: "remote", locationRaw: "Ontario, California, United States", title: "Warehouse" })).toBe(true);
    expect(keepUsJob({ usScope: "non_us", workplace: "onsite", locationRaw: "Vancouver, WA, United States", title: "Manager" })).toBe(true);
    expect(keepUsJob({ usScope: "non_us", workplace: "remote", locationRaw: "REMOTE (US, Canada)", title: "Engineer" })).toBe(true);
    expect(keepUsJob({ usScope: "unknown", workplace: "remote", locationRaw: "Montréal, QC", title: "Senior Software Engineer" })).toBe(false);
    expect(keepUsJob({ usScope: "us", workplace: "unknown", locationRaw: "Bogotá, CUN, CO", title: "Auxiliar de Producción" })).toBe(false);
    expect(keepUsJob({ usScope: "us", workplace: "unknown", locationRaw: "Blainville, QC, CA", title: "Payroll Specialist" })).toBe(false);
  });
});

describe("F9 apply URL dedupe", () => {
  it("collapses the same apply URL even when titles differ slightly", () => {
    expect(applyUrlKey("https://boards.greenhouse.io/acme/jobs/123?gh_jid=123")).toBe(
      applyUrlKey("https://www.boards.greenhouse.io/acme/jobs/123"),
    );
    expect(applyUrlKey("https://news.ycombinator.com/item?id=50500910")).not.toBe(
      applyUrlKey("https://news.ycombinator.com/item?id=50487397"),
    );
    expect(applyUrlKey("https://news.ycombinator.com/item?id=50500910")).toContain("id=50500910");
    expect(applyUrlKey("https://jobs.ashbyhq.com/acme?ashby_jid=abc")).toContain("ashby_jid=abc");
    const mapping = markDuplicates([
      { id: "a", dedupeKey: "acme|engineer|nyc", applyUrlKey: applyUrlKey("https://jobs.example/1"), richness: 10, firstSeenAt: 1 },
      { id: "b", dedupeKey: "acme|software-engineer|new-york", applyUrlKey: applyUrlKey("https://jobs.example/1"), richness: 50, firstSeenAt: 2 },
    ]);
    expect(mapping.get("b")).toBeNull();
    expect(mapping.get("a")).toBe("b");
    expect(dedupeKey({ companyName: "Acme", title: "Engineer", locationRaw: "NYC", workplace: "onsite" })).toContain("acme");
  });
});

describe("F10 ranking", () => {
  it("scores an in-band remote role above a clearly over-max onsite role", () => {
    const fit = scoreJob(job(), profile).score;
    const rich = scoreJob(
      job({
        title: "Principal Machine Learning Engineer",
        locationRaw: "San Jose, CA",
        workplace: "onsite",
        salaryMin: 212000,
        salaryMax: 357000,
        skillTags: ["python"],
      }),
      profile,
    ).score;
    expect(salaryAdjustment(job(), profile)).toBeGreaterThan(0);
    expect(salaryAdjustment(job({ salaryMin: 212000, salaryMax: 357000, salaryInterval: "year" }), profile)).toBeLessThan(0);
    expect(fit).toBeGreaterThan(rich);
  });
});

describe("title relevance", () => {
  it("keeps software/data titles and drops noise", () => {
    expect(isTitleRelevant("Senior Data Engineer")).toBe(true);
    expect(isTitleRelevant("Software Engineer")).toBe(true);
    expect(isTitleRelevant("CNC Programmer")).toBe(false);
    expect(isTitleRelevant("Software Engineering Intern")).toBe(false);
    expect(isTitleRelevant("Python Engineer")).toBe(true);
    expect(isTitleRelevant("Backend Engineer")).toBe(true);
    expect(isTitleRelevant("Machine Learning Engineer")).toBe(true);
    expect(isTitleRelevant("Analytics Engineer")).toBe(true);
    expect(isTitleRelevant("2028 Investment Banking Summer Analyst")).toBe(false);
    expect(isTitleRelevant("Mechanical Engineer")).toBe(false);
    expect(isTitleRelevant("Solution Engineer")).toBe(false);
    expect(isTitleRelevant("Financial Analyst")).toBe(false);
    expect(isTitleRelevant("Sales Engineer")).toBe(false);
    expect(isTitleRelevant("Test Analyst")).toBe(false);
    expect(isTitleRelevant("Technical Sourcer - Data Science/Machine Learning")).toBe(false);
    expect(isTitleRelevant("Technical Recruiter")).toBe(false);
    expect(isTitleRelevant("Talent Acquisition Partner, Engineering")).toBe(false);
    expect(isTitleRelevant("Senior Data Scientist")).toBe(true);
  });
});

describe("BUG-14 feed pagination", () => {
  it("defaults to 80 cards, over-fetches a 4,000 scoring window, and keeps Show more until the total runs out", () => {
    expect(feedPageSize(undefined)).toBe(FEED_PAGE_SIZE);
    expect(feedPageSize(80)).toBe(80);
    expect(feedPageSize(120)).toBe(120);
    expect(feedPageSize(10_000)).toBe(10_000);
    expect(feedFetchLimit(80, "recommended")).toBe(FEED_SCORE_WINDOW);
    expect(feedFetchLimit(4000, "recommended")).toBe(4080);
    expect(nextFeedLimit(undefined)).toBe(160);
    expect(nextFeedLimit(80)).toBe(160);
    expect(nextFeedLimit(120)).toBe(200);
    // A single hard-filter drop must not hide Show more or shrink the page below a full fetch.
    expect(shouldShowMore(79, 80, 6713)).toBe(true);
    expect(shouldShowMore(80, 80, 6713)).toBe(true);
    expect(shouldShowMore(99, 120, 6713)).toBe(true);
    expect(shouldShowMore(160, 160, 6713)).toBe(true);
    expect(shouldShowMore(6713, 6720, 6713)).toBe(false);
    expect(shouldShowMore(10000, 10000, 10000, true)).toBe(false);
  });
});

describe("BUG-15 feed count matches showable cards", () => {
  const defaultProfile = { includeLeadership: false, seniorityFilters: [] as Seniority[], yoeMax: null as number | null, locations: [] as string[] };

  it("pushes leadership (and other hard filters) into SQL unless leadership is included", () => {
    expect(hardFilterWhere(defaultProfile).length).toBe(1);
    expect(hardFilterWhere({ ...defaultProfile, includeLeadership: true }).length).toBe(0);
    expect(hardFilterWhere(defaultProfile, { includeLeadership: true }).length).toBe(0);
    expect(hardFilterWhere({ ...defaultProfile, yoeMax: 8, locations: ["Remote"] }).length).toBe(3);
    expect(hardFilterWhere(defaultProfile, { c2cOnly: true, hasSalary: true, seniority: ["senior"] }).length).toBe(4);
  });

  it("reconciles the advertised total to the post-filter length once the SQL fetch is exhausted", () => {
    // Default Past-week: countFeed advertised 6,645 but passesHardFilters dropped ~254, so ?n=6725 stuck at 6,391 with Show more still visible.
    const end = visibleFeedTotal({ sqlCount: 6645, fetched: 6645, fetchLimit: 6805, afterFilters: 6391 });
    expect(end).toEqual({ total: 6391, capped: false });
    expect(shouldShowMore(6391, 6725, end.total, end.capped)).toBe(false);
    expect(shouldShowMore(6391, 6391, end.total, end.capped)).toBe(false);

    // Mid-feed: SQL already includes hard filters, fetch is limited, keep the SQL count and Show more.
    const mid = visibleFeedTotal({ sqlCount: 6391, fetched: 4000, fetchLimit: 4000, afterFilters: 4000 });
    expect(mid).toEqual({ total: 6391, capped: false });
    expect(shouldShowMore(80, 80, mid.total, mid.capped)).toBe(true);
    expect(shouldShowMore(160, 160, mid.total, mid.capped)).toBe(true);

    // Modest keyword filter that already exhausted in SQL.
    const keyword = visibleFeedTotal({ sqlCount: 306, fetched: 306, fetchLimit: 4000, afterFilters: 306 });
    expect(keyword.total).toBe(306);
    expect(shouldShowMore(306, 400, keyword.total)).toBe(false);

    // Residual in-memory listing filters after a complete fetch.
    const listing = visibleFeedTotal({ sqlCount: 200, fetched: 200, fetchLimit: 280, afterFilters: 180 });
    expect(listing.total).toBe(180);
    expect(shouldShowMore(180, 200, listing.total)).toBe(false);
  });
});

describe("feed rank cache and two-phase card merge", () => {
  const sample = (ids: string[], scores = ids.map((_, i) => 90 - i)): RankedFeed => ({
    ids,
    scores,
    fetched: ids.length,
    fetchLimit: 4000,
    afterFilters: ids.length,
    sqlCount: 6391,
    sqlCapped: false,
    fresh: 3,
    computedAt: 1,
  });

  it("keeps the same ranked-id key when only the page limit changes (Show more)", () => {
    const stamp = profileRankStamp(profile);
    const first = feedRankCacheKey(profile.id, stamp, { tab: "recommended" });
    const more = feedRankCacheKey(profile.id, stamp, { tab: "recommended", limit: 160 });
    const end = feedRankCacheKey(profile.id, stamp, { tab: "recommended", limit: 6725 });
    expect(first).toBe(more);
    expect(first).toBe(end);
    expect(isRecommendedRankCacheable({ tab: "recommended" })).toBe(true);
    expect(isRecommendedRankCacheable({ tab: "newest" })).toBe(false);
    expect(isRecommendedRankCacheable({ savedOnly: true })).toBe(false);
  });

  it("busts the key when profile skills or a listing filter change, not when array order changes", () => {
    const a = feedRankCacheKey(profile.id, profileRankStamp(profile), { workplace: ["remote", "hybrid"] });
    const b = feedRankCacheKey(profile.id, profileRankStamp(profile), { workplace: ["hybrid", "remote"] });
    expect(a).toBe(b);
    const shifted = feedRankCacheKey(profile.id, profileRankStamp({ ...profile, skills: [...profile.skills, "Rust"] }), { workplace: ["remote", "hybrid"] });
    expect(shifted).not.toBe(a);
    const filtered = feedRankCacheKey(profile.id, profileRankStamp(profile), { workplace: ["remote"] });
    expect(filtered).not.toBe(a);
  });

  it("relies on the Vercel data cache for about an hour and tags ingest plus the profile", () => {
    expect(FEED_RANK_REVALIDATE_SECONDS).toBe(60 * 60);
    expect(FEED_RANK_TAG).toBe("feed-rank");
    expect(feedRankProfileTag("profile-1")).toBe("feed-rank-profile-1");
  });

  it("hydrates a page of cards in ranked order, skips missing (hidden) ids, and backfills", () => {
    const ids = ["top", "hidden", "kept", "later", "tail"];
    const cards = [{ id: "kept", title: "Python Engineer" }, { id: "later", title: "Data Engineer" }, { id: "top", title: "ML Engineer" }];
    expect(mergeRankedCards(ids, cards, 2)).toEqual([
      { id: "top", title: "ML Engineer" },
      { id: "kept", title: "Python Engineer" },
    ]);
    expect(mergeRankedCards(ids, cards, 3).map((c) => c.id)).toEqual(["top", "kept", "later"]);
    expect(cardPrefetchIds(ids, 2, 2)).toEqual(["top", "hidden", "kept", "later"]);
    expect(cardPrefetchIds(ids, 2).length).toBe(Math.min(ids.length, 2 + FEED_CARD_BACKFILL));
    // Mid-feed count is unchanged when the SQL window is not exhausted.
    const mid = visibleFeedTotal({ sqlCount: 6391, fetched: 4000, fetchLimit: 4000, afterFilters: 4000 });
    expect(mid).toEqual({ total: 6391, capped: false });
    expect(shouldShowMore(80, 80, mid.total, mid.capped)).toBe(true);
    expect(shouldShowMore(160, 160, mid.total, mid.capped)).toBe(true);
  });

  it("attaches cached scores to slim cards without skill tags or score notes", () => {
    const ranked = sample(["top", "kept"], [88, 71]);
    const row = {
      id: "top",
      title: "Senior Python Engineer",
      companyName: "Ada",
      source: "greenhouse" as const,
      locationRaw: "Remote, US",
      city: null,
      region: null,
      workplace: "remote" as const,
      yoeMin: 5,
      salaryMin: 160000,
      salaryMax: 200000,
      salaryInterval: "year" as const,
      applyUrl: "https://boards.greenhouse.io/ada/jobs/1",
      sourceUrl: null,
      postedAt: new Date(),
      firstSeenAt: new Date(),
      saved: false,
      applicationId: null,
      applicationStatus: null,
    };
    const card = toFeedCardFromRow(row);
    expect(card.score).toBe(0);
    expect(card.jobType).toBe("full_time");
    expect("skillTags" in card).toBe(false);
    expect("scoreNotes" in card).toBe(false);
    expect("why" in card).toBe(false);
    expect("description" in card).toBe(false);
    expect(applyRankedScores(ranked.ids, ranked.scores, [card])[0]?.score).toBe(88);
  });
});

describe("public source parsers", () => {
  // Fixtures carry fixed late-November 2026 dates; pin the clock so the 7-day retention window doesn't age them out.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  });
  afterAll(() => {
    vi.useRealTimers();
  });
  it("parses RemoteOK, keeps US listings, and attributes the RemoteOK URL", () => {
    const [parsed] = parseRemoteOk([
      { legal: "link back" },
      {
        id: "1",
        position: "Python Engineer",
        company: "Ada",
        location: "US Only",
        url: "https://remoteOK.com/remote-jobs/1",
        apply_url: "https://remoteOK.com/remote-jobs/1",
        description: "<p>Build APIs. Apply at https://boards.greenhouse.io/ada/jobs/99</p>",
        date: "2026-11-30T00:00:00Z",
        salary_min: 0,
        salary_max: 0,
      },
      { id: "2", position: "Engineer", company: "EuCo", location: "Europe", url: "https://remoteOK.com/remote-jobs/2", date: "2026-11-30T00:00:00Z" },
    ]);
    expect(parsed?.source).toBe("remoteok");
    expect(parsed?.sourceUrl).toContain("remoteOK.com");
    expect(parsed?.applyUrl).toContain("greenhouse.io");
  });

  it("parses Jobicy and Himalayas and drops expired rows", () => {
    const [jobicy] = parseJobicy({
      jobs: [
        {
          id: 10,
          jobTitle: "Backend Engineer",
          companyName: "Oura",
          url: "https://jobicy.com/jobs/10",
          jobGeo: "USA",
          jobDescription: "<p>Python role</p>",
          pubDate: "2026-11-28T00:00:00Z",
          expiryDate: "2026-12-30T00:00:00Z",
          salaryMin: 100000,
          salaryMax: 120000,
          salaryPeriod: "yearly",
        },
        {
          id: 11,
          jobTitle: "Old Role",
          companyName: "Oura",
          url: "https://jobicy.com/jobs/11",
          jobGeo: "USA",
          pubDate: "2026-11-01T00:00:00Z",
          expiryDate: "2026-11-02T00:00:00Z",
        },
      ],
    });
    expect(jobicy?.source).toBe("jobicy");
    expect(jobicy?.title).toBe("Backend Engineer");

    const [himalaya] = parseHimalayas({
      jobs: [
        {
          title: "Data Engineer",
          companyName: "VanEck",
          guid: "https://himalayas.app/jobs/1",
          applicationLink: "https://himalayas.app/jobs/1",
          locationRestrictions: ["United States"],
          description: "<p>SQL</p>",
          pubDate: 1796098185,
          expiryDate: 1896098185,
        },
        {
          title: "Sales Lead",
          companyName: "EU Co",
          guid: "https://himalayas.app/jobs/2",
          locationRestrictions: ["Germany"],
          pubDate: 1796098185,
          expiryDate: 1896098185,
        },
      ],
    });
    expect(himalaya?.source).toBe("himalayas");
    expect(himalaya?.title).toBe("Data Engineer");
  });

  it("parses HN Who's Hiring comments", () => {
    const [parsed] = parseHnComments(
      [
        {
          objectID: "99",
          parent_id: "50338728",
          created_at: "2026-11-03T00:00:00Z",
          comment_text: "Acme (Remote US) | Senior Python Engineer | Remote<br/>We're hiring. https://boards.greenhouse.io/acme/jobs/1",
        },
        {
          objectID: "100",
          parent_id: "99",
          created_at: "2026-11-03T00:00:00Z",
          comment_text: "Are you still accepting applications?",
        },
      ],
      "50338728",
    );
    expect(parsed?.source).toBe("hnhiring");
    expect(parsed?.companyName).toContain("Acme");
    expect(parsed?.applyUrl).toContain("greenhouse.io");
    expect(parsed?.sourceUrl).toContain("news.ycombinator.com/item?id=99");
    expect(parseHnComments([
      { objectID: "100", parent_id: "99", created_at: "2026-11-03T00:00:00Z", comment_text: "Are you still accepting applications?" },
    ], "50338728")).toHaveLength(0);
  });

  it("uses the Jobicy listing URL when the apply link is a bare domain", () => {
    const [jobicy] = parseJobicy({
      jobs: [
        {
          id: 12,
          jobTitle: "Python Engineer",
          companyName: "MagicSchool AI",
          url: "https://jobicy.com/jobs/12-python-engineer",
          jobGeo: "USA",
          jobDescription: "<p>Apply at https://www.magicschool.ai</p>",
          pubDate: "2026-11-28T00:00:00Z",
          expiryDate: "2026-12-30T00:00:00Z",
        },
      ],
    });
    expect(jobicy?.applyUrl).toBe("https://jobicy.com/jobs/12-python-engineer");
    expect(jobicy?.sourceUrl).toBe("https://jobicy.com/jobs/12-python-engineer");
  });

  it("falls back to the Jobicy listing URL for privacy, about, LinkedIn, and Inc.com pages", () => {
    expect(isThinApplyUrl("https://www.magicschool.ai")).toBe(true);
    expect(isThinApplyUrl("https://example.com/privacy")).toBe(true);
    expect(isThinApplyUrl("https://example.com/about-us")).toBe(true);
    expect(isThinApplyUrl("https://www.linkedin.com/in/jane-doe")).toBe(true);
    expect(isThinApplyUrl("https://www.inc.com/magazine/story")).toBe(true);
    expect(isThinApplyUrl("https://boards.greenhouse.io/acme/jobs/123")).toBe(false);
    const [privacy] = parseJobicy({
      jobs: [
        {
          id: 13,
          jobTitle: "Python Engineer",
          companyName: "Ada",
          url: "https://jobicy.com/jobs/13-python-engineer",
          jobGeo: "USA",
          jobDescription: "<p>Apply at https://ada.com/privacy</p>",
          pubDate: "2026-11-28T00:00:00Z",
        },
      ],
    });
    expect(privacy?.applyUrl).toBe("https://jobicy.com/jobs/13-python-engineer");
  });

  it("drops Himalayas jobs whose location list is worldwide rather than US-only", () => {
    const kept = parseHimalayas({
      jobs: [
        {
          title: "Rockstar Fullstack Developer",
          companyName: "Manara",
          guid: "https://himalayas.app/jobs/manara-1",
          applicationLink: "https://himalayas.app/jobs/manara-1",
          pubDate: "2026-11-28T00:00:00Z",
          expiryDate: "2026-12-30T00:00:00Z",
          excerpt: "<p>Remote</p>",
          locationRestrictions: ["Argentina", "Australia", "Brazil", "Canada", "Germany", "India", "United Kingdom", "United States"],
        },
        {
          title: "Sr. Data Scientist",
          companyName: "Truelogic",
          guid: "https://himalayas.app/jobs/truelogic-1",
          applicationLink: "https://himalayas.app/jobs/truelogic-1",
          pubDate: "2026-11-28T00:00:00Z",
          expiryDate: "2026-12-30T00:00:00Z",
          excerpt: "<p>Remote, Bogota</p>",
          locationRestrictions: ["Colombia"],
        },
        {
          title: "Senior Data Engineer",
          companyName: "Acme",
          guid: "https://himalayas.app/jobs/acme-1",
          applicationLink: "https://himalayas.app/jobs/acme-1",
          pubDate: "2026-11-28T00:00:00Z",
          expiryDate: "2026-12-30T00:00:00Z",
          excerpt: "<p>US remote</p>",
          locationRestrictions: ["United States"],
        },
      ],
    });
    expect(kept.map((job) => job.companyName)).toEqual(["Acme"]);
  });

  it("does not force HN jobs to country=US", () => {
    const [us] = parseHnComments(
      [{ objectID: "99", parent_id: "50338728", created_at: "2026-11-03T00:00:00Z", comment_text: "Acme | Senior Python Engineer | REMOTE (US & US Citizen)<br/>Hiring. https://example.com/a" }],
      "50338728",
    );
    expect(us?.country).toBeNull();
    expect(us?.locationRaw).toMatch(/REMOTE/i);
  });

  it("drops HN comments that are only an UPDATE / no longer taking applications notice", () => {
    expect(
      parseHnComments(
        [
          {
            objectID: "101",
            parent_id: "50338728",
            created_at: "2026-11-13T00:00:00Z",
            comment_text: "UPDATE (Nov 13): We're no longer taking applications. https://example.com/job",
          },
        ],
        "50338728",
      ),
    ).toHaveLength(0);
  });

  it("builds Workday CXS detail URLs without a doubled /job segment", () => {
    expect(
      workdayJobDetailUrl(
        "sandvik.wd3.myworkdayjobs.com",
        "sandvik",
        "sandvik-jobs",
        "https://sandvik.wd3.myworkdayjobs.com/sandvik-jobs/job/USA-NC-Charlotte/Application-Engineer_R0099544-2",
      ),
    ).toBe(
      "https://sandvik.wd3.myworkdayjobs.com/wday/cxs/sandvik/sandvik-jobs/job/USA-NC-Charlotte/Application-Engineer_R0099544-2",
    );
  });

  it("titleRelevantPredicate matches isTitleRelevant POSIX filters", () => {
    const sql = titleRelevantPredicate("title");
    expect(sql).toContain("!~* '\\y(intern|internship|co-?op)\\y'");
    expect(sql).toContain("~* '\\y(software|developer|fullstack");
    expect(sql).toContain("investment banking");
    expect(sql).toContain("sourcer");
    expect(sql).not.toContain("description");
  });
});

describe("EWOR city-variant collapse", () => {
  it("keeps one row per title and company and recognizes EWOR boards", () => {
    expect(isEworListing("EWOR GmbH", "https://ewor.com/o/ai-co-founder-ann-arbor")).toBe(true);
    expect(isEworListing("Acme", "https://job-boards.eu.greenhouse.io/ewor/jobs/1")).toBe(true);
    expect(isEworListing("Acme", "https://boards.greenhouse.io/acme/jobs/1")).toBe(false);
    const collapsed = collapseEworByRole([
      { companyName: "EWOR GmbH", title: "AI Co-Founder / CEO (100 % remote)", applyUrl: "https://ewor.com/o/ann-arbor", descriptionText: "short" },
      { companyName: "EWOR GmbH", title: "AI Co-Founder / CEO (100 % remote)", applyUrl: "https://ewor.com/o/columbus", descriptionText: "a longer description" },
      { companyName: "EWOR GmbH", title: "CTO (100 % remote)", applyUrl: "https://ewor.com/o/cto-nyc", descriptionText: "cto" },
      { companyName: "Other Co", title: "AI Co-Founder / CEO (100 % remote)", applyUrl: "https://example.com/1", descriptionText: "other" },
    ]);
    expect(collapsed).toHaveLength(3);
    expect(collapsed.filter((job) => job.companyName === "EWOR GmbH")).toHaveLength(2);
    expect(collapsed.find((job) => job.title.startsWith("AI Co-Founder"))?.descriptionText).toBe("a longer description");
  });
});

describe("Workday company display names", () => {
  it("maps bah.wd1/BAH_Jobs to Booz Allen Hamilton and avoids tenant slugs", () => {
    expect(isWorkdaySlugName("bah.wd1/BAH_Jobs")).toBe(true);
    expect(isWorkdaySlugName("Booz Allen Hamilton")).toBe(false);
    expect(workdayCompanyDisplayName("bah.wd1/BAH_Jobs", "bah.wd1/BAH_Jobs")).toBe("Booz Allen Hamilton");
    expect(workdayCompanyDisplayName("bah.wd1/BAH_Jobs", "Bah")).toBe("Booz Allen Hamilton");
    expect(displayCompanyName("workday", "bah.wd1/BAH_Jobs", "bah.wd1/BAH_Jobs")).toBe("Booz Allen Hamilton");
    expect(workdayCompanyDisplayName("nvidia.wd5/NVIDIAExternalCareerSite", "nvidia.wd5/NVIDIAExternalCareerSite")).toBe("Nvidia");
    expect(workdayCompanyDisplayName("acme.wd1/ACME_Jobs", "Acme Corp")).toBe("Acme Corp");
    expect(workdayCompanyDisplayName("aep.wd1/AEPCareerSite", "aep.wd1/AEPCareerSite")).toBe("American Electric Power");
    expect(workdayCompanyDisplayName("acg.wd1/Careers", "acg.wd1/Careers")).toBe("Auto Club Group");
    expect(workdayCompanyDisplayName("amn.wd1/AMN_Careers", "amn.wd1/AMN_Careers")).toBe("AMN Healthcare");
    expect(isWorkdaySlugName(workdayCompanyDisplayName("aep.wd1/AEPCareerSite"))).toBe(false);
    expect(isWorkdaySlugName(workdayCompanyDisplayName("xyz.wd1/Careers", "xyz.wd1/Careers"))).toBe(false);
    expect(workdayCompanyDisplayName("xyz.wd1/Careers", "xyz.wd1/Careers")).toBe("XYZ");
  });
});

describe("Workday detail cap", () => {
  it("covers large boards like NVIDIA within a 400-job budget", () => {
    expect(workdayDetailCap(0)).toBe(0);
    expect(workdayDetailCap(105)).toBe(105);
    expect(workdayDetailCap(150)).toBe(150);
    expect(workdayDetailCap(222)).toBe(222);
    expect(workdayDetailCap(500)).toBe(400);
    expect(workdayDetailCap(222, 150)).toBe(150);
    expect(workdayDetailConcurrency(150)).toBe(3);
    expect(workdayDetailConcurrency(222)).toBe(5);
  });
});
