import type { Enrichment, Salary, Seniority, UsScope, Workplace } from "@/lib/domain";
import { extractSkillTags } from "@/lib/enrich/skills";

const SENIORITY_RANK: Seniority[] = [
  "intern",
  "junior",
  "mid",
  "senior",
  "staff",
  "principal",
  "director",
  "vp",
  "cxo",
];

const SENIORITY_PATTERNS: { seniority: Seniority; pattern: RegExp }[] = [
  { seniority: "intern", pattern: /\bintern(ship)?\b/i },
  { seniority: "junior", pattern: /\b(junior|jr\.?|entry[- ]level|new grad|associate)\b/i },
  { seniority: "senior", pattern: /\b(senior|sr\.?|lead)\b/i },
  { seniority: "staff", pattern: /\bstaff\b/i },
  { seniority: "principal", pattern: /\bprincipal\b/i },
  { seniority: "director", pattern: /\bdirector\b/i },
  { seniority: "vp", pattern: /\b(vp|vice president|head of)\b/i },
  { seniority: "cxo", pattern: /\b(chief|ceo|cto|cfo|cpo|cio|ciso|coo)\b/i },
];

const US_STATE_NAMES =
  "alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming|district of columbia";

const NON_US_PLACES =
  "united kingdom|england|scotland|wales|london|germany|deutschland|france|paris|india|bangalore|canada|toronto|vancouver|australia|sydney|singapore|japan|tokyo|netherlands|amsterdam|ireland|dublin|brazil|mexico|spain|madrid|italy|sweden|stockholm|norway|denmark|finland|poland|portugal|israel|china|beijing|korea|seoul|taiwan|switzerland|geneva|zurich|europe|european union|uae|dubai|emea|apac|latam|latin america|berlin|munich|amsterdam|bengaluru|hyderabad|pune|czechia|czech republic|czech|malaysia|romania|pakistan|ukraine|hungary|austria|belgium|greece|turkey|thailand|vietnam|philippines|indonesia|argentina|chile|colombia|peru|nigeria|kenya|south africa|egypt|saudi arabia|hong kong|new zealand|united arab emirates|bucharest|prague|kuala lumpur|islamabad|lahore|karachi|warsaw|krakow|lisbon|barcelona|frankfurt|hamburg|stuttgart|leusden|utrecht|tel aviv|montreal|ottawa|melbourne|brisbane|auckland|mexico city|sao paulo|cork|munich|bogota|bogotá|medellin|cali|worldwide|world[- ]wide";

const ISO_NON_US = new Set([
  "gb",
  "uk",
  "fr",
  "de",
  "in",
  "ca",
  "jp",
  "ch",
  "nl",
  "au",
  "sg",
  "br",
  "mx",
  "es",
  "ie",
  "se",
  "no",
  "dk",
  "fi",
  "pl",
  "pt",
  "il",
  "ae",
  "cn",
  "kr",
  "tw",
  "it",
  "be",
  "at",
  "nz",
  "za",
  "eu",
  "cz",
  "my",
  "ro",
  "pk",
  "ua",
  "hu",
  "th",
  "vn",
  "ph",
  "id",
  "ar",
  "cl",
  "co",
  "pe",
  "ng",
  "ke",
  "eg",
  "sa",
  "hk",
  "tr",
  "gr",
]);

export function detectSeniority(title: string): Seniority {
  let best: Seniority = "unknown";
  let bestRank = -1;
  for (const rule of SENIORITY_PATTERNS) {
    if (!rule.pattern.test(title)) continue;
    const rank = SENIORITY_RANK.indexOf(rule.seniority);
    if (rank > bestRank) {
      best = rule.seniority;
      bestRank = rank;
    }
  }
  if (best !== "unknown") return best;
  if (/\b(engineer|developer|designer|analyst|scientist)\s+(iii|3)\b/i.test(title)) return "senior";
  if (/\b(engineer|developer|designer|analyst|scientist)\s+(ii|2)\b/i.test(title)) return "mid";
  if (/\b(engineer|developer|designer|analyst|scientist)\s+(i|1)\b/i.test(title)) return "junior";
  return "unknown";
}

export function parseYoe(text: string): number | null {
  const mins: number[] = [];
  const collect = (value: string) => {
    const parsed = Number.parseInt(value, 10);
    if (parsed > 0 && parsed <= 20) mins.push(parsed);
  };
  let remaining = text;
  for (const match of text.matchAll(/(\d+)\s*(?:-|–|—|to)\s*(\d+)\s*(?:years|yrs)\b/gi)) {
    const value = match[1];
    if (value) collect(value);
    remaining = remaining.replace(match[0], " ");
  }
  for (const match of remaining.matchAll(/(\d+)\s*(?:\+|plus)\s*(?:years|yrs)\b/gi)) {
    const value = match[1];
    if (value) collect(value);
  }
  for (const match of remaining.matchAll(/(?:at least|minimum(?: of)?|min\.?)\s*(\d+)\s*(?:years|yrs)\b/gi)) {
    const value = match[1];
    if (value) collect(value);
  }
  // "2 years of AGM experience", "3 yrs of hands-on Python experience"
  for (const match of remaining.matchAll(/(\d+)\s*(?:years|yrs)\s+of\s+(?:[\w/+.-]+\s+){1,4}experience\b/gi)) {
    const value = match[1];
    if (value) collect(value);
  }
  for (const match of remaining.matchAll(/(\d+)\s*(?:years|yrs)\s+(?:of\s+)?(?:relevant\s+)?(?:professional\s+)?experience\b/gi)) {
    const value = match[1];
    if (value) collect(value);
  }
  if (mins.length === 0) return null;
  return Math.max(...mins);
}

function amount(raw: string, kilo: boolean): number {
  const value = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(value)) return Number.NaN;
  return kilo ? value * 1000 : value;
}

function salaryWindow(text: string, index: number, length: number): string {
  return text.slice(Math.max(0, index - 28), Math.min(text.length, index + length + 28));
}

function isHourlySlice(slice: string): boolean {
  return /(?:per\s*hour|\/\s*hr|\/\s*hour|an hour|hourly)/i.test(slice);
}

function acceptSalary(min: number, max: number, hour: boolean, slice: string, kilo: boolean): Salary {
  const empty: Salary = { min: null, max: null, currency: null, interval: null };
  if (!Number.isFinite(min) || !Number.isFinite(max)) return empty;
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  if (/sign[- ]on|signing bonus|relocation bonus/i.test(slice)) return empty;
  if (low === 0 && high === 0) return empty;
  if (hour) {
    if (low < 10 || high > 500) return empty;
    return { min: low, max: high, currency: "USD", interval: "hour" };
  }
  const hasCurrency = /\$|usd|dollars/i.test(slice);
  if (!kilo && !hasCurrency && high < 15_000) return empty;
  if (high < 10_000) return empty;
  if (high > 1_000_000) return empty;
  // Mixed units like "140-155000" (low in thousands, high in dollars).
  if (low < 1_000 && high >= 10_000) {
    const rescaled = low * 1000;
    if (high / low >= 20 && rescaled / high >= 0.5 && rescaled / high <= 2) {
      return { min: rescaled, max: high, currency: "USD", interval: "year" };
    }
    return empty;
  }
  return { min: low, max: high, currency: "USD", interval: "year" };
}

export function parseSalary(text: string): Salary {
  const empty: Salary = { min: null, max: null, currency: null, interval: null };
  if (!text.trim()) return empty;
  const range =
    /(?:\$|usd\s*)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:-|–|—|to)\s*(?:\$|usd\s*)?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?/i;
  const single =
    /(?:\$|usd\s*)\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?|(\d[\d,]*(?:\.\d+)?)\s*(k)\b|(\d{5,7})\s*(?:usd|a year|per year)/i;
  const matchedRange = range.exec(text);

  if (matchedRange?.[1] && matchedRange[3]) {
    const after = text.slice(matchedRange.index + matchedRange[0].length);
    if (/^\s*(?:years|yrs|year)\b/i.test(after)) return empty;
    const slice = salaryWindow(text, matchedRange.index, matchedRange[0].length);
    const hour = isHourlySlice(slice);
    const kilo = Boolean(matchedRange[2] || matchedRange[4]);
    const min = amount(matchedRange[1], Boolean(matchedRange[2]) && !hour);
    const max = amount(matchedRange[3], Boolean(matchedRange[4]) && !hour);
    return acceptSalary(min, max, hour, slice, kilo);
  }

  const matched = single.exec(text);
  if (!matched) return empty;
  const raw = matched[1] ?? matched[3] ?? matched[5];
  const kilo = Boolean(matched[2] || matched[4]);
  if (!raw) return empty;
  const after = text.slice(matched.index + matched[0].length);
  if (/^\s*(?:years|yrs|year)\b/i.test(after) && !kilo) return empty;
  const slice = salaryWindow(text, matched.index, matched[0].length);
  const hour = isHourlySlice(slice);
  const value = amount(raw, kilo && !hour);
  return acceptSalary(value, value, hour, slice, kilo);
}

export function detectWorkplace(hint: Workplace, text: string): Workplace {
  const title = text.split("\n")[0] ?? "";
  if (/\bremote\b/i.test(title)) return "remote";
  if (hint !== "unknown") return hint;
  if (/\bhybrid\b/i.test(text)) return "hybrid";
  if (/\bremote\b/i.test(text)) return "remote";
  if (/\bon-?site\b|\bin[- ]office\b|\bin person\b/i.test(text)) return "onsite";
  return "unknown";
}

const SAFE_US_STATE_ABBREV =
  "AK|AZ|AR|CT|DC|FL|HI|IA|IL|KS|KY|LA|MA|MI|MN|MO|MS|NC|ND|NE|NH|NJ|NM|NV|NY|OH|OK|RI|SC|SD|TN|TX|VT|WI|WV|WY";

const AMBIGUOUS_US_STATE_ABBREV = "AL|CA|CO|DE|GA|ID|IN|MD|ME|MT|OR|PA|UT|VA|WA";

/** ISO country codes that are not also USPS state abbreviations. */
const SAFE_FOREIGN_ISO = new Set([
  "gb",
  "uk",
  "fr",
  "jp",
  "ch",
  "nl",
  "au",
  "sg",
  "br",
  "mx",
  "es",
  "ie",
  "se",
  "no",
  "dk",
  "fi",
  "pl",
  "pt",
  "ae",
  "cn",
  "kr",
  "tw",
  "it",
  "be",
  "at",
  "nz",
  "za",
  "eu",
  "cz",
  "my",
  "ro",
  "pk",
  "ua",
  "hu",
  "th",
  "vn",
  "ph",
  "cl",
  "pe",
  "ng",
  "ke",
  "eg",
  "sa",
  "hk",
  "tr",
  "gr",
  "ru",
  "bg",
  "hr",
  "sk",
  "si",
  "lt",
  "lv",
  "ee",
]);


const HTML_ENTITIES: Record<string, string> = {
  aacute: "a",
  eacute: "e",
  iacute: "i",
  oacute: "o",
  uacute: "u",
  agrave: "a",
  egrave: "e",
  igrave: "i",
  ograve: "o",
  ugrave: "u",
  acirc: "a",
  ecirc: "e",
  icirc: "i",
  ocirc: "o",
  ucirc: "u",
  auml: "a",
  euml: "e",
  iuml: "i",
  ouml: "o",
  uuml: "u",
  ntilde: "n",
  ccedil: "c",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&([a-z]+);/gi, (match, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? match)
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCharCode(parseInt(n, 16)));
}

/** Strip combining marks so Montréal / Bogotá match unaccented place lists. */
function fold(text: string): string {
  return decodeEntities(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

const CANADIAN_PROVINCE_NAMES =
  "ontario|quebec|alberta|manitoba|saskatchewan|nova scotia|new brunswick|newfoundland|prince edward|northwest territories|yukon|nunavut|british columbia";

const CANADIAN_PROVINCE_ABBREV = "ON|QC|BC|AB|MB|SK|NS|NB|NL|PE|NT|YT|NU";

function hasWorldwide(text: string): boolean {
  const value = fold(text);
  return /\b(worldwide|world[- ]wide|anywhere in the world|almost anywhere|most countries|any country)\b/i.test(value)
    || /\bremote\b[^.|]{0,24}\bglobal\b/i.test(value);
}

function hasCanadianProvince(text: string): boolean {
  const value = fold(text);
  if (new RegExp(`\\b(${CANADIAN_PROVINCE_NAMES})\\b`, "i").test(value)) return true;
  return new RegExp(`(?:^|,\\s*|\\s|\\/|\\|)\\s*(${CANADIAN_PROVINCE_ABBREV})\\b`, "i").test(value);
}

function hasExplicitUsCountry(text: string): boolean {
  return /\b(united states(?: of america)?|u\.s\.a\.|u\.s\.|usa)\b/i.test(text);
}

function hasUsStateName(text: string): boolean {
  return new RegExp(`\\b(${US_STATE_NAMES})\\b`, "i").test(fold(text));
}

function hasNonUsSignal(text: string): boolean {
  return new RegExp(`\\b(${NON_US_PLACES})\\b`, "i").test(fold(text)) || hasCanadianProvince(text) || hasWorldwide(text);
}

function hasSafeForeignIso(text: string): boolean {
  const matches = text.match(/(?:,\s*|\s|\/|\|)([A-Za-z]{2})\b/g) ?? [];
  return matches.some((raw) => SAFE_FOREIGN_ISO.has(raw.replace(/[^A-Za-z]/g, "").toLowerCase()));
}

function hasSafeUsStateAbbrev(text: string): boolean {
  return new RegExp(`(?:^|\\(|,\\s*|\\s|\\/|\\|)\\s*(${SAFE_US_STATE_ABBREV})\\b`).test(text);
}

function hasAmbiguousUsStateAbbrev(text: string): boolean {
  return new RegExp(`(?:^|\\(|,\\s*|\\s|\\/|\\|)\\s*(${AMBIGUOUS_US_STATE_ABBREV})\\b`).test(text);
}

function segmentUs(segment: string): "us" | "non_us" | "unknown" {
  const value = segment.trim();
  if (!value) return "unknown";
  // Country / non-US place names (Colombia, Canada, Greece, worldwide, QC/ON/BC/AB, …)
  // must win over USPS abbreviations like DC in "Bogota D.C. / DC / Colombia".
  const foreign = hasNonUsSignal(value) || hasSafeForeignIso(value);
  if (foreign) return "non_us";
  if (
    hasExplicitUsCountry(value) ||
    hasUsStateName(value) ||
    hasSafeUsStateAbbrev(value) ||
    /\bremote\b[^.|]{0,24}\b(us|usa|united states)\b/i.test(value) ||
    /(?:^|,\s*|\s|-|\/|\()\s*\bUS\b/.test(value) ||
    /\bUS[- ]based\b/i.test(value)
  ) {
    return "us";
  }
  if (hasAmbiguousUsStateAbbrev(value)) return "us";
  return "unknown";
}

/** True when a location is a worldwide country list (US mentioned among several other countries). */
export function isWorldwideCountryList(text: string | null | undefined): boolean {
  if (!text?.trim()) return false;
  const parts = decodeEntities(text)
    .split(/\s*[,|;]\s*/)
    .map((part) => part.trim())
    .filter((part) => part && !/^remote(?:\s+only)?$/i.test(part));
  let us = 0;
  let foreign = 0;
  for (const part of parts) {
    if (hasExplicitUsCountry(part) || /^(us|usa)$/i.test(part)) {
      us += 1;
      continue;
    }
    if (hasNonUsSignal(part) || hasSafeForeignIso(part) || ISO_NON_US.has(part.toLowerCase())) foreign += 1;
  }
  return foreign >= 2 && (us >= 1 || foreign >= 3);
}

export function detectUsScope(input: {
  location?: string | null;
  city?: string | null;
  region?: string | null;
  country?: string | null;
  description?: string | null;
}): UsScope {
  const rawPlace = decodeEntities([input.location, input.city, input.region].filter(Boolean).join(", "));
  // Long HN comment bodies sometimes land in locationRaw; only the location-like prefix counts.
  const place = rawPlace.length > 200 ? rawPlace.slice(0, 200) : rawPlace;
  if (isWorldwideCountryList(place)) return "non_us";

  const country = (input.country ?? "").trim().toLowerCase();
  const segments = place ? place.split(/\s*[|;]\s*/) : [];
  const labels = segments.map(segmentUs);
  if (labels.includes("us")) return "us";
  if (labels.includes("non_us")) return "non_us";
  if (ISO_NON_US.has(country) || hasNonUsSignal(country)) return "non_us";

  const description = (input.description ?? "").slice(0, 400);
  if (
    /\b(must be (?:located|based) in the (?:us|usa|united states)|united states only|us only|remote within the united states)\b/i.test(
      description,
    )
  ) {
    return "us";
  }
  if ((hasNonUsSignal(description) || hasSafeForeignIso(description)) && !hasExplicitUsCountry(description) && !hasUsStateName(description)) {
    return "non_us";
  }
  if (country === "us" || country === "usa" || country === "united states" || country === "united states of america") {
    return "us";
  }
  return "unknown";
}

export function detectW2Only(text: string): boolean {
  return /\bw-?2 only\b|\bno c2c\b|\bno corp(?:orate)?[- ]to[- ]corp\b|\bno 1099\b|\bw-?2 employees only\b|\bdirect hire only\b/i.test(
    text,
  );
}

export function detectC2cFriendly(text: string): boolean {
  if (/\bno c2c\b|\bno corp(?:orate)?[- ]to[- ]corp\b|\bno 1099\b/i.test(text)) return false;
  return /\bc2c\b|\bcorp(?:orate)?[- ]to[- ]corp\b|\b1099\b|\bcontract(?:or)?[- ]to[- ]hire\b/i.test(text);
}

export function detectNoSponsorship(text: string): boolean {
  if (/\b(visa sponsorship(?: is)? available|will sponsor|sponsorship available|we sponsor)\b/i.test(text)) {
    return false;
  }
  return /\bno (?:visa )?sponsorship\b|\bnot (?:able to |currently )?sponsor\b|\bwithout (?:visa )?sponsorship\b|\bdo not sponsor\b|\bunable to sponsor\b|\bmust be authorized to work\b|\bus citizen(?:ship)? (?:only|required)\b/i.test(
    text,
  );
}

export function enrichJob(input: {
  title: string;
  descriptionText: string;
  locationRaw?: string | null;
  city?: string | null;
  region?: string | null;
  country?: string | null;
  workplaceHint?: Workplace;
  salary?: Salary | null;
  extraSkills?: string[];
}): Enrichment {
  const blob = `${input.title}\n${input.locationRaw ?? ""}\n${input.descriptionText}`;
  const salary = input.salary?.min != null || input.salary?.max != null ? input.salary : parseSalary(blob);
  return {
    seniority: detectSeniority(input.title),
    yoeMin: parseYoe(input.descriptionText),
    workplace: detectWorkplace(input.workplaceHint ?? "unknown", blob),
    usScope: detectUsScope({
      location: input.locationRaw,
      city: input.city,
      region: input.region,
      country: input.country,
      description: input.descriptionText,
    }),
    salary: salary ?? { min: null, max: null, currency: null, interval: null },
    w2Only: detectW2Only(blob),
    c2cFriendly: detectC2cFriendly(blob),
    noSponsorship: detectNoSponsorship(blob),
    skillTags: extractSkillTags(blob, input.extraSkills ?? []),
  };
}
