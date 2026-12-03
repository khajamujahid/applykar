import { describe, expect, it } from "vitest";
import { extractBoards } from "@/lib/discovery/extract";
import { boardEndpoints } from "@/lib/companies";
import { sourceFromUrl } from "@/lib/apply/hosts";
import { gemAdapter, oracleAdapter, parseGem, parseOracle, parseTeamtailorRss, parseUltipro, teamtailorAdapter, ultiproAdapter } from "@/lib/sources/feed-only";
import { boardAdapters } from "@/lib/sources/registry";
import { BOARD_SOURCES, FEED_ONLY_SOURCES, INGEST_SOURCES } from "@/lib/domain";

const asFetch = (fn: (url: string, init?: RequestInit) => Response) => (async (url: string | URL | Request, init?: RequestInit) => fn(String(url), init)) as typeof fetch;

describe("feed-only source discovery", () => {
  it("extracts Gem, UKG Pro, Oracle and Teamtailor boards from URLs", () => {
    const refs = extractBoards(
      [
        "https://jobs.gem.com/11x-ai/am9icG9zdDq8",
        "https://recruiting2.ultipro.com/zil1000zilb/JobBoard/27F398E0-56FA-4801-AE35-0E2A6C88D7FC/?q=&o=postedDateDesc",
        "https://cva.fa.us1.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/10860",
        "https://acme.teamtailor.com/jobs/123-engineer",
        "https://www.teamtailor.com/en/pricing",
      ].join(" "),
    );
    const keys = refs.map((r) => `${r.source}:${r.slug}`);
    expect(keys).toContain("gem:11x-ai");
    expect(keys).toContain("ultipro:recruiting2/ZIL1000ZILB/27f398e0-56fa-4801-ae35-0e2a6c88d7fc");
    expect(keys).toContain("oracle:cva.fa.us1.oraclecloud.com/CX_1");
    expect(keys).toContain("teamtailor:acme");
    expect(keys).not.toContain("teamtailor:www");
  });

  it("builds endpoints for every ingest source and keeps apply limited to fillable sites", () => {
    for (const source of INGEST_SOURCES) expect(boardAdapters[source]).toBeTruthy();
    expect(boardEndpoints("oracle", "cva.fa.us1.oraclecloud.com/CX").careersUrl).toBe("https://cva.fa.us1.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/jobs");
    expect(boardEndpoints("ultipro", "recruiting/ABC1000/0000").apiUrl).toBe("https://recruiting.ultipro.com/ABC1000/JobBoard/0000/JobBoardView/LoadSearchResults");
    for (const s of FEED_ONLY_SOURCES) expect((BOARD_SOURCES as readonly string[]).includes(s)).toBe(false);
    // auto-apply only picks hosts the engine can fill
    expect(sourceFromUrl("https://jobs.gem.com/acme/abc")).toBeNull();
    expect(sourceFromUrl("https://cva.fa.us1.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/1")).toBeNull();
  });
});

describe("feed-only parsers", () => {
  it("parses Gem job posts", () => {
    const jobs = parseGem(
      [{ id: "j1", title: "Senior Software Engineer", absolute_url: "https://jobs.gem.com/acme/j1", content_plain: "Build things", first_published_at: "2026-12-01T10:00:00Z", location: { name: "" }, location_type: "remote", offices: [{ name: "New York, NY" }] }],
      "acme",
      "Acme",
    );
    expect(jobs[0]).toMatchObject({ source: "gem", externalId: "j1", locationRaw: "New York, NY", workplaceHint: "remote", applyUrl: "https://jobs.gem.com/acme/j1" });
    expect(jobs[0].postedAt?.toISOString()).toBe("2026-12-01T10:00:00.000Z");
  });

  it("parses UKG Pro opportunities with US addresses", () => {
    const jobs = parseUltipro(
      { totalCount: 1, opportunities: [{ Id: "o1", Title: "Data Engineer", PostedDate: "2026-12-03T17:00:33Z", BriefDescription: "<p>ETL</p>", JobLocationType: 0, Locations: [{ Address: { City: "Wheat Ridge", State: { Code: "CO" }, Country: { Code: "USA", Name: "United States" } } }] }] },
      "recruiting/JEF1005JCMH/ec261033-b2fc-48f6-b878-870928c18aba",
      "Jefferson",
    );
    expect(jobs[0]).toMatchObject({ city: "Wheat Ridge", region: "CO", country: "US", descriptionText: "ETL" });
    expect(jobs[0].applyUrl).toBe("https://recruiting.ultipro.com/JEF1005JCMH/JobBoard/ec261033-b2fc-48f6-b878-870928c18aba/OpportunityDetail?opportunityId=o1");
  });

  it("parses Oracle requisitions", () => {
    const { jobs, total } = parseOracle(
      { items: [{ TotalJobsCount: 2, requisitionList: [{ Id: "10860", Title: "Python Developer", PostedDate: "2026-12-03", PrimaryLocation: "Austin, TX, United States", PrimaryLocationCountry: "US", secondaryLocations: [], WorkplaceType: "Hybrid" }] }] },
      "cva.fa.us1.oraclecloud.com/CX",
      "CVA",
    );
    expect(total).toBe(2);
    expect(jobs[0]).toMatchObject({ city: "Austin", region: "TX", country: "US", workplaceHint: "hybrid", applyUrl: "https://cva.fa.us1.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX/job/10860" });
  });

  it("parses Teamtailor RSS", () => {
    const xml = `<rss><channel><title>Acme</title><item><title>Backend Engineer</title><description>&lt;p&gt;Go&lt;/p&gt;</description><pubDate>Fri, 20 Nov 2026 15:12:26 +0000</pubDate><link>https://acme.teamtailor.com/jobs/1-backend</link><remoteStatus>fully</remoteStatus><guid>g1</guid><tt:locations><tt:location><tt:city>Boston</tt:city><tt:country>United States</tt:country></tt:location></tt:locations></item></channel></rss>`;
    const jobs = parseTeamtailorRss(xml, "Acme");
    expect(jobs[0]).toMatchObject({ externalId: "g1", title: "Backend Engineer", city: "Boston", country: "US", workplaceHint: "remote", descriptionText: "Go" });
  });

  it("adapters page and treat missing boards as not found", async () => {
    let calls = 0;
    const ultiFetch = asFetch(() => {
      calls += 1;
      const opportunities = Array.from({ length: calls === 1 ? 100 : 5 }, (_, i) => ({ Id: `${calls}-${i}`, Title: "Engineer", Locations: [] }));
      return new Response(JSON.stringify({ totalCount: 105, opportunities }), { status: 200 });
    });
    expect(await ultiproAdapter.fetchJobs({ slug: "recruiting/A/b", name: "A" }, ultiFetch)).toHaveLength(105);
    const oracleFetch = asFetch(() => new Response(JSON.stringify({ items: [{ TotalJobsCount: 1, requisitionList: [{ Id: "1", Title: "Nurse", PrimaryLocationCountry: "US" }] }] })));
    expect(await oracleAdapter.fetchJobs({ slug: "h.fa.us2.oraclecloud.com/CX", name: "H" }, oracleFetch)).toHaveLength(1);
    await expect(gemAdapter.fetchJobs({ slug: "nope", name: "N" }, asFetch(() => new Response("", { status: 404 })))).rejects.toThrow(/not found/i);
    await expect(teamtailorAdapter.fetchJobs({ slug: "nope", name: "N" }, asFetch(() => new Response("", { status: 301, headers: { location: "https://www.teamtailor.com" } })))).rejects.toThrow(/not found/i);
  });
});
