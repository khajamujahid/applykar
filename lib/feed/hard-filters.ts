import { eq, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import { LEADERSHIP, type JobFilters, type ProfileRecord, type Seniority } from "@/lib/domain";
import { jobs } from "@/lib/db/schema";

const LEADERSHIP_VALUES = [...LEADERSHIP] as Seniority[];

/** Mirror of matchesProfileLocation, expressed in SQL so countFeed and the list agree. */
export function locationMatchSql(locations: string[]): SQL | undefined {
  const terms = locations.map((location) => location.trim()).filter(Boolean);
  if (!terms.length) return undefined;
  const parts = terms.map((term) => {
    const value = term.toLowerCase();
    if (value === "remote") return sql`${jobs.workplace} = 'remote'`;
    if (value === "united states" || value === "usa" || value === "us") return sql`${jobs.usScope} <> 'non_us'`;
    const like = `%${term.replace(/[%_]/g, "")}%`;
    return sql`(${jobs.locationRaw} ILIKE ${like} OR ${jobs.city} ILIKE ${like} OR ${jobs.region} ILIKE ${like})`;
  });
  return or(...parts);
}

/**
 * Hard filters that used to run only in memory after the fetch (leadership, YoE, seniority,
 * c2c, salary, profile location). Applied to both the list and countFeed so the advertised
 * total matches the cards that can actually be shown.
 */
export function hardFilterWhere(
  profile: Pick<ProfileRecord, "includeLeadership" | "seniorityFilters" | "yoeMax" | "locations">,
  filters: JobFilters = {},
): SQL[] {
  const where: SQL[] = [];
  if (!(filters.includeLeadership ?? profile.includeLeadership)) {
    where.push(notInArray(jobs.seniority, LEADERSHIP_VALUES));
  }
  if (profile.seniorityFilters.length) where.push(inArray(jobs.seniority, profile.seniorityFilters));
  if (filters.seniority?.length) where.push(inArray(jobs.seniority, filters.seniority));
  const yoeMax = filters.yoeMax ?? profile.yoeMax ?? undefined;
  if (yoeMax != null && yoeMax > 0) {
    where.push(sql`(${jobs.yoeMin} IS NULL OR ${jobs.yoeMin} <= ${yoeMax})`);
  }
  if (filters.c2cOnly) where.push(eq(jobs.c2cFriendly, true));
  if (filters.hasSalary) where.push(sql`${jobs.salaryMin} IS NOT NULL`);
  const location = locationMatchSql(profile.locations);
  if (location) where.push(location);
  return where;
}

