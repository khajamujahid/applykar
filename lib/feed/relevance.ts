import { detectUsScope } from "@/lib/enrich/rules";

/** Title patterns that match Khaja's software / data / cloud search. Used in SQL and ingest. */

/** Postgres POSIX regex (case-insensitive via ~*). \y is a word boundary. */
export const TITLE_RELEVANT_POSTGRES =
  "\\y(software|developer|engineer|engineering|fullstack|full[- ]stack|front[- ]end|frontend|backend|back[- ]end|python|data(?:[- ](?:engineer|analyst|scientist|warehouse|platform|analytics|architect))?|analyst|scientist|machine[- ]learning|\\yml\\y|artificial intelligence|\\yai\\y|cloud|devops|sre|platform|infrastructure|site reliability|etl|spark|kafka|sql|postgres|aws|gcp|azure|kubernetes|dbt|snowflake|databricks|golang|typescript|node\\.?js)\\y";

export const TITLE_NOISE_POSTGRES =
  "\\y(cnc|machinist|machine shop|shop technician|hvac|cdl|truck driver|registered nurse|\\yrn\\y|cna|sales associate|account executive|cashier|warehouse associate|barber|cook|server)\\y";

const TITLE_RELEVANT =
  /\b(software|developer|engineer|engineering|fullstack|full[ -]stack|front[ -]?end|backend|back[ -]end|python|data(?:[ -](?:engineer|analyst|scientist|warehouse|platform|analytics|architect))?|analyst|scientist|machine[ -]learning|\bml\b|artificial intelligence|\bai\b|cloud|devops|sre|platform|infrastructure|site reliability|etl|spark|kafka|sql|postgres|aws|gcp|azure|kubernetes|dbt|snowflake|databricks|golang|typescript|node\.?js)\b/i;

const TITLE_NOISE =
  /\b(cnc|machinist|machine shop|shop technician|hvac|cdl|truck driver|registered nurse|\brn\b|cna|sales associate|account executive|cashier|warehouse associate|barber|cook|server)\b/i;

const TITLE_INTERN = /\b(intern|internship|co-?op)\b/i;

export function isTitleRelevant(title: string): boolean {
  const value = title.trim();
  if (!value) return false;
  if (TITLE_INTERN.test(value)) return false;
  if (TITLE_NOISE.test(value) && !/\b(software|data|python|backend|machine learning)\b/i.test(value)) return false;
  return TITLE_RELEVANT.test(value);
}

export function keepUsJob(input: {
  usScope: string;
  workplace: string;
  locationRaw?: string | null;
  title?: string;
  descriptionText?: string;
}): boolean {
  if (input.usScope === "us") return true;
  if (input.usScope === "non_us") return false;
  const inferred = detectUsScope({
    location: input.locationRaw,
    description: input.title ?? "",
  });
  if (inferred === "non_us") return false;
  if (input.workplace === "remote") return true;
  if (input.locationRaw?.trim()) return false;
  const blob = `${input.title ?? ""} ${input.descriptionText ?? ""}`;
  return /\b(united states|u\.s\.a\.|u\.s\.|usa)\b/i.test(blob);
}

export function withinRetainDays(postedAt: Date | null, days = 7, now = Date.now()): boolean {
  if (!postedAt) return true;
  return now - postedAt.getTime() <= days * 86_400_000;
}

/** Postgres intern/co-op titles (POSIX), matching isTitleRelevant(). */
export const TITLE_INTERN_POSTGRES = "\\y(intern|internship|co-?op)\\y";

/** SQL boolean on a title column, matching isTitleRelevant(). */
export function titleRelevantPredicate(column = "title"): string {
  return `(${column} !~* '${TITLE_INTERN_POSTGRES}' AND (${column} !~* '${TITLE_NOISE_POSTGRES}' OR ${column} ~* '\\y(software|data|python|backend|machine[- ]learning)\\y') AND ${column} ~* '${TITLE_RELEVANT_POSTGRES}')`;
}

export const TITLE_RELEVANT_PREDICATE_SQL = titleRelevantPredicate("title");
