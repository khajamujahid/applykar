import { companySlug, slugify } from "@/lib/text";
import type { Workplace } from "@/lib/domain";

export function dedupeKey(input: {
  companyName: string;
  title: string;
  locationRaw?: string | null;
  workplace: Workplace;
}): string {
  const company = companySlug(input.companyName) || "company";
  const title = slugify(input.title) || "role";
  const location =
    input.workplace === "remote"
      ? "remote"
      : slugify(input.locationRaw ?? "") || "unspecified";
  return `${company}|${title}|${location}`;
}

const DROP_PARAMS = new Set([
  "gh_jid",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "in_iframe",
  "ss",
  "src",
  "ref",
  "source",
  "board",
  "lever-origin",
  "ashby_jid",
  "lever_source",
  "gh_src",
  "mode",
]);

/** Host + path fingerprint used as a second dedupe key. Tracking params are dropped. */
export function applyUrlKey(url: string | null | undefined): string | null {
  if (!url?.trim()) return null;
  try {
    const parsed = new URL(url.trim());
    for (const name of [...parsed.searchParams.keys()]) {
      if (DROP_PARAMS.has(name.toLowerCase()) || name.toLowerCase().startsWith("utm_")) {
        parsed.searchParams.delete(name);
      }
    }
    parsed.hash = "";
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    let path = parsed.pathname.replace(/\/+$/, "") || "/";
    path = path.replace(/\/apply$/i, "");
    const query = parsed.searchParams.toString();
    return `${parsed.hostname}${path}${query ? `?${query}` : ""}`.toLowerCase();
  } catch {
    const fallback = url.trim().toLowerCase().split("#")[0]?.replace(/\/+$/, "");
    return fallback || null;
  }
}

export type DuplicateCandidate = {
  id: string;
  dedupeKey: string;
  applyUrlKey?: string | null;
  richness: number;
  firstSeenAt: number;
};

function find(parent: Map<string, string>, id: string): string {
  let current = id;
  while (parent.get(current) && parent.get(current) !== current) {
    const next = parent.get(current);
    if (!next) break;
    current = next;
  }
  parent.set(id, current);
  return current;
}

function union(parent: Map<string, string>, left: string, right: string): void {
  const a = find(parent, left);
  const b = find(parent, right);
  if (a !== b) parent.set(a, b);
}

/** The richest active posting in a connected title/location or apply-URL group stays canonical. */
export function markDuplicates(items: DuplicateCandidate[]): Map<string, string | null> {
  const parent = new Map<string, string>();
  for (const item of items) parent.set(item.id, item.id);

  const byKey = new Map<string, string[]>();
  const byUrl = new Map<string, string[]>();
  for (const item of items) {
    const group = byKey.get(item.dedupeKey) ?? [];
    group.push(item.id);
    byKey.set(item.dedupeKey, group);
    const urlKey = item.applyUrlKey?.trim();
    if (!urlKey) continue;
    const urlGroup = byUrl.get(urlKey) ?? [];
    urlGroup.push(item.id);
    byUrl.set(urlKey, urlGroup);
  }
  for (const group of byKey.values()) {
    for (let i = 1; i < group.length; i += 1) union(parent, group[0]!, group[i]!);
  }
  for (const group of byUrl.values()) {
    for (let i = 1; i < group.length; i += 1) union(parent, group[0]!, group[i]!);
  }

  const components = new Map<string, DuplicateCandidate[]>();
  for (const item of items) {
    const root = find(parent, item.id);
    const group = components.get(root) ?? [];
    group.push(item);
    components.set(root, group);
  }

  const result = new Map<string, string | null>();
  for (const group of components.values()) {
    const ranked = [...group].sort((a, b) => {
      if (b.richness !== a.richness) return b.richness - a.richness;
      return a.firstSeenAt - b.firstSeenAt;
    });
    const keeper = ranked[0];
    if (!keeper) continue;
    result.set(keeper.id, null);
    for (const other of ranked.slice(1)) result.set(other.id, keeper.id);
  }
  return result;
}
