/** Known Workday tenants whose slug is not a usable company name. */
export const WORKDAY_TENANT_DISPLAY_NAMES: Record<string, string> = {
  bah: "Booz Allen Hamilton",
  aep: "American Electric Power",
  acg: "Auto Club Group",
  amn: "AMN Healthcare",
};

/** True when a stored name is a Workday tenant/site slug like "bah.wd1/BAH_Jobs". */
export function isWorkdaySlugName(name: string | null | undefined): boolean {
  const value = (name ?? "").trim();
  if (!value) return false;
  return /^[a-z0-9-]+\.wd\d+(\/[\w.-]+)?$/i.test(value);
}

function titleCase(value: string): string {
  return value.replace(/\b\w/g, (char) => char.toUpperCase());
}

/** Generic label when the tenant is unmapped: never a tenant.wdN/site slug. */
function fallbackTenantName(tenant: string): string {
  const cleaned = tenant.replace(/[-_]+/g, " ").trim();
  if (!cleaned) return "Workday";
  if (cleaned.length <= 3) return cleaned.toUpperCase();
  return titleCase(cleaned);
}

/**
 * Prefer a human company name over a Workday tenant slug.
 * Known tenants are mapped (bah → Booz Allen Hamilton); otherwise the tenant
 * or site is title-cased after stripping CareerSite / _Jobs suffixes.
 */
export function workdayCompanyDisplayName(slug: string, rawName?: string | null): string {
  const [hostPart, ...siteParts] = slug.split("/");
  const tenant = (hostPart.split(".")[0] ?? "").toLowerCase();
  const mapped = WORKDAY_TENANT_DISPLAY_NAMES[tenant];
  if (mapped) return mapped;
  const raw = (rawName ?? "").trim();
  if (raw && !isWorkdaySlugName(raw)) return raw;
  const siteName = (siteParts.join("/").split("/").pop() ?? "")
    .replace(/(_Jobs|_Careers|ExternalCareerSite|CareerSite|Careers)$/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
  if (siteName && siteName.toLowerCase() !== tenant) return titleCase(siteName);
  return fallbackTenantName(tenant);
}

export function displayCompanyName(source: string, slug: string, rawName?: string | null): string {
  const raw = (rawName ?? "").trim();
  if (source === "workday" || isWorkdaySlugName(raw) || isWorkdaySlugName(slug)) {
    return workdayCompanyDisplayName(slug || raw, raw);
  }
  return raw;
}
