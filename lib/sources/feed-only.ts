/**
 * Feed-only career-site sources (jobs show in the feed; Applykar does not auto-fill these sites yet).
 * All four publish public, unauthenticated job lists that the employer's own career page loads:
 *   gem         api.gem.com/job_board/v0/{slug}/job_posts/          slug = "acme"
 *   ultipro     UKG Pro Recruiting  LoadSearchResults (POST JSON)    slug = "recruiting2/TENANT/board-guid"
 *   oracle      Oracle Recruiting Cloud  recruitingCEJobRequisitions slug = "host.fa.us2.oraclecloud.com/CX_1"
 *   teamtailor  {slug}.teamtailor.com/jobs.rss                       slug = "acme"
 */
import type { NormalizedJob, Workplace } from "@/lib/domain";
import { isTitleRelevant } from "@/lib/feed/relevance";
import { asRecord, asString, decodeHtml, htmlToText, parseDate } from "@/lib/text";
import { fetchJson, NotFoundError } from "@/lib/sources/http";
import type { BoardAdapter, FetchLike } from "@/lib/sources/types";
import { USER_AGENT } from "@/lib/sources/types";
import { request as httpsRequest } from "node:https";

/** UKG's edge drops undici's TLS fingerprint ("fetch failed"), like Workday; post with node:https instead. */
function httpsPostJson(url: string, body: unknown, attempt = 0): Promise<unknown> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      { method: "POST", timeout: 30_000, headers: { "content-type": "application/json", accept: "application/json", "user-agent": USER_AGENT, "content-length": Buffer.byteLength(payload) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const status = res.statusCode ?? 0;
          if (status === 404) return reject(new NotFoundError());
          if ((status === 429 || status >= 500) && attempt < 3) {
            setTimeout(() => httpsPostJson(url, body, attempt + 1).then(resolve, reject), 2000 * 2 ** attempt);
            return;
          }
          if (status < 200 || status >= 300) return reject(new Error(`Request failed with ${status}`));
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Request timed out")));
    req.on("error", reject);
    req.end(payload);
  });
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function workplaceFrom(text: string | null | undefined): Workplace {
  const v = (text ?? "").toLowerCase();
  if (/hybrid/.test(v)) return "hybrid";
  if (/remote/.test(v)) return "remote";
  if (/on-?site|in[_ ]office|onsite/.test(v)) return "onsite";
  return "unknown";
}

function job(partial: Partial<NormalizedJob> & Pick<NormalizedJob, "source" | "externalId" | "title" | "companyName" | "applyUrl">): NormalizedJob {
  return {
    descriptionText: "",
    locationRaw: null,
    city: null,
    region: null,
    country: null,
    workplaceHint: "unknown",
    sourceUrl: null,
    postedAt: null,
    salary: null,
    raw: {},
    ...partial,
  };
}

async function mapPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, async () => {
      while (index < items.length) await fn(items[index++]);
    }),
  );
}

// ---------- Gem ----------
export function gemEndpoints(slug: string) {
  return { apiUrl: `https://api.gem.com/job_board/v0/${encodeURIComponent(slug)}/job_posts/`, careersUrl: `https://jobs.gem.com/${encodeURIComponent(slug)}` };
}

export function parseGem(payload: unknown, slug: string, companyName: string): NormalizedJob[] {
  return list(payload).flatMap((item) => {
    const row = asRecord(item);
    const id = asString(row?.id);
    const title = asString(row?.title);
    if (!row || !id || !title) return [];
    const offices = list(row.offices).map((o) => asString(asRecord(o)?.name)).filter(Boolean) as string[];
    const location = asString(asRecord(row.location)?.name) || offices.join("; ") || null;
    const type = asString(row.location_type);
    return [
      job({
        source: "gem",
        externalId: id,
        title,
        companyName,
        descriptionText: (asString(row.content_plain) ?? htmlToText(String(row.content ?? ""))).slice(0, 20_000),
        locationRaw: location,
        workplaceHint: type === "remote" ? "remote" : type === "hybrid" ? "hybrid" : type === "in_office" ? (/remote/i.test(location ?? "") ? "unknown" : "onsite") : workplaceFrom(location),
        applyUrl: asString(row.absolute_url) ?? `https://jobs.gem.com/${slug}/${id}`,
        postedAt: parseDate(row.first_published_at) ?? parseDate(row.created_at),
        raw: {},
      }),
    ];
  });
}

export const gemAdapter: BoardAdapter = {
  source: "gem",
  async fetchJobs(company, fetchImpl: FetchLike = fetch) {
    return parseGem(await fetchJson(gemEndpoints(company.slug).apiUrl, fetchImpl), company.slug, company.name);
  },
};

// ---------- UKG Pro (UltiPro) Recruiting ----------
export function ultiproEndpoints(slug: string) {
  const [host, tenant, board] = slug.split("/");
  const careersUrl = `https://${host}.ultipro.com/${tenant}/JobBoard/${board}`;
  return { apiUrl: `${careersUrl}/JobBoardView/LoadSearchResults`, careersUrl };
}

export function parseUltipro(payload: unknown, slug: string, companyName: string): NormalizedJob[] {
  const { careersUrl } = ultiproEndpoints(slug);
  return list(asRecord(payload)?.opportunities).flatMap((item) => {
    const row = asRecord(item);
    const id = asString(row?.Id);
    const title = asString(row?.Title);
    if (!row || !id || !title) return [];
    const locs = list(row.Locations).map((l) => asRecord(asRecord(l)?.Address)).filter(Boolean) as Record<string, unknown>[];
    const first = locs[0];
    const city = asString(first?.City);
    const region = asString(asRecord(first?.State)?.Code);
    const countryCode = asString(asRecord(first?.Country)?.Code);
    const country = countryCode === "USA" ? "US" : countryCode;
    const parts = locs.map((a) => [asString(a.City), asString(asRecord(a.State)?.Code), asString(asRecord(a.Country)?.Name)].filter(Boolean).join(", ")).filter(Boolean);
    const remote = Number(row.JobLocationType) === 2;
    return [
      job({
        source: "ultipro",
        externalId: id,
        title,
        companyName,
        descriptionText: htmlToText(String(row.BriefDescription ?? "")).slice(0, 20_000),
        locationRaw: parts.join("; ") || (remote ? "Remote" : null),
        city,
        region,
        country,
        workplaceHint: remote ? "remote" : "unknown",
        applyUrl: `${careersUrl}/OpportunityDetail?opportunityId=${id}`,
        postedAt: parseDate(row.PostedDate),
        raw: {},
      }),
    ];
  });
}

export const ultiproAdapter: BoardAdapter = {
  source: "ultipro",
  async fetchJobs(company, fetchImpl: FetchLike = fetch) {
    const { apiUrl } = ultiproEndpoints(company.slug);
    const out: NormalizedJob[] = [];
    for (let skip = 0; skip < 1000; skip += 100) {
      const body = { opportunitySearch: { Top: 100, Skip: skip, QueryString: "", OrderBy: [{ Value: "postedDateDesc", PropertyName: "PostedDate", Ascending: false }], Filters: [] } };
      const payload =
        fetchImpl === fetch
          ? await httpsPostJson(apiUrl, body)
          : await fetchJson(apiUrl, fetchImpl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const page = parseUltipro(payload, company.slug, company.name);
      out.push(...page);
      const total = Number(asRecord(payload)?.totalCount ?? 0);
      if (page.length < 100 || out.length >= total) break;
    }
    return out;
  },
};

// ---------- Oracle Recruiting Cloud (Candidate Experience) ----------
export function oracleEndpoints(slug: string) {
  const [host, site] = slug.split("/");
  return {
    apiUrl: `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations&finder=findReqs;siteNumber=${site},limit=200,offset=0,sortBy=POSTING_DATES_DESC`,
    careersUrl: `https://${host}/hcmUI/CandidateExperience/en/sites/${site}/jobs`,
  };
}

const US_COUNTRY = /^(US|USA|United States)$/i;

export function parseOracle(payload: unknown, slug: string, companyName: string): { jobs: NormalizedJob[]; total: number } {
  const [host, site] = slug.split("/");
  const item = asRecord(list(asRecord(payload)?.items)[0]);
  const total = Number(item?.TotalJobsCount ?? 0);
  const jobs = list(item?.requisitionList).flatMap((entry) => {
    const row = asRecord(entry);
    const id = asString(row?.Id);
    const title = asString(row?.Title);
    if (!row || !id || !title) return [];
    const primary = asString(row.PrimaryLocation);
    const secondary = list(row.secondaryLocations).map((s) => asString(asRecord(s)?.Name)).filter(Boolean) as string[];
    const countryCode = asString(row.PrimaryLocationCountry);
    const parts = (primary ?? "").split(",").map((p) => p.trim());
    const isUs = countryCode ? US_COUNTRY.test(countryCode) : false;
    return [
      job({
        source: "oracle",
        externalId: id,
        title,
        companyName,
        descriptionText: htmlToText(String(row.ShortDescriptionStr ?? "")).slice(0, 20_000),
        locationRaw: [primary, ...secondary].filter(Boolean).join("; ") || null,
        city: isUs && parts.length >= 3 ? parts[0] : null,
        region: isUs && parts.length >= 3 ? parts[1] : null,
        country: countryCode === "US" ? "US" : countryCode,
        workplaceHint: workplaceFrom(asString(row.WorkplaceType) ?? asString(row.WorkplaceTypeCode)),
        applyUrl: `https://${host}/hcmUI/CandidateExperience/en/sites/${site}/job/${id}`,
        postedAt: parseDate(row.PostedDate),
        raw: {},
      }),
    ];
  });
  return { jobs, total };
}

export const oracleAdapter: BoardAdapter = {
  source: "oracle",
  async fetchJobs(company, fetchImpl: FetchLike = fetch) {
    const base = oracleEndpoints(company.slug).apiUrl;
    const [host, site] = company.slug.split("/");
    const out: NormalizedJob[] = [];
    for (let offset = 0; offset < Number(process.env.ORACLE_MAX_JOBS || 2000); offset += 200) {
      const { jobs, total } = parseOracle(await fetchJson(base.replace("offset=0", `offset=${offset}`), fetchImpl), company.slug, company.name);
      out.push(...jobs);
      if (jobs.length < 200 || out.length >= total) break;
    }
    // full description only for in-lane titles (one small request each, capped)
    const relevant = out.filter((j) => isTitleRelevant(j.title) && j.descriptionText.length < 40).slice(0, Number(process.env.ORACLE_DETAIL_CAP || 40));
    await mapPool(relevant, 3, async (j) => {
      try {
        const detail = await fetchJson(
          `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${encodeURIComponent(j.externalId)}%22,siteNumber=${site}`,
          fetchImpl,
        );
        const row = asRecord(list(asRecord(detail)?.items)[0]);
        const text = [row?.ExternalDescriptionStr, row?.ExternalResponsibilitiesStr, row?.ExternalQualificationsStr].map((v) => htmlToText(String(v ?? ""))).filter(Boolean).join("\n\n");
        if (text) j.descriptionText = text.slice(0, 20_000);
      } catch {
        /* keep the short description */
      }
    });
    return out;
  },
};

// ---------- Teamtailor (public RSS) ----------
export function teamtailorEndpoints(slug: string) {
  return { apiUrl: `https://${slug}.teamtailor.com/jobs.rss`, careersUrl: `https://${slug}.teamtailor.com/jobs` };
}

const tag = (xml: string, name: string) => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? decodeHtml(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, "")).trim() : null;
};

export function parseTeamtailorRss(xml: string, companyName: string): NormalizedJob[] {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
  return items.flatMap((item) => {
    const title = tag(item, "title");
    const link = tag(item, "link");
    const id = tag(item, "guid") ?? link;
    if (!title || !link || !id) return [];
    const locs = (item.match(/<tt:location>[\s\S]*?<\/tt:location>/g) ?? []).map((l) => ({ city: tag(l, "tt:city"), country: tag(l, "tt:country") }));
    const remote = tag(item, "remoteStatus");
    const first = locs[0];
    return [
      job({
        source: "teamtailor",
        externalId: id,
        title,
        companyName,
        descriptionText: htmlToText(tag(item, "description") ?? "").slice(0, 20_000),
        locationRaw: locs.map((l) => [l.city, l.country].filter(Boolean).join(", ")).filter(Boolean).join("; ") || (remote === "fully" ? "Remote" : null),
        city: first?.city ?? null,
        country: first?.country === "United States" ? "US" : first?.country ?? null,
        workplaceHint: remote === "fully" ? "remote" : remote === "hybrid" ? "hybrid" : remote === "none" ? "onsite" : "unknown",
        applyUrl: link,
        postedAt: parseDate(tag(item, "pubDate")),
        raw: {},
      }),
    ];
  });
}

export const teamtailorAdapter: BoardAdapter = {
  source: "teamtailor",
  async fetchJobs(company, fetchImpl: FetchLike = fetch) {
    const res = await fetchImpl(teamtailorEndpoints(company.slug).apiUrl, { headers: { "user-agent": USER_AGENT, accept: "application/rss+xml" }, signal: AbortSignal.timeout(30_000), redirect: "manual" });
    if (res.status === 404 || (res.status >= 300 && res.status < 400)) throw new NotFoundError();
    if (!res.ok) throw new Error(`Request failed with ${res.status}`);
    const xml = await res.text();
    if (!/<rss/i.test(xml)) throw new NotFoundError();
    const channel = tag(xml.split("<item>")[0], "title");
    return parseTeamtailorRss(xml, channel || company.name);
  },
};
