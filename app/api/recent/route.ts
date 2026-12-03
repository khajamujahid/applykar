import { apiProfile, unauthorized } from "@/lib/api-auth";
import { countRecent, listRecent } from "@/lib/recent/query";
import { parseRecentFilters, RECENT_PAGE_SIZE } from "@/lib/recent/windows";

export const dynamic = "force-dynamic";

/** One page of Recent jobs as JSON (infinite scroll / "Load more"). Signed-in owner only. */
export async function GET(request: Request) {
  if (!(await apiProfile())) return unauthorized();
  const url = new URL(request.url);
  const filters = parseRecentFilters(url.searchParams);
  const at = url.searchParams.get("at");
  const id = url.searchParams.get("id");
  const cursor = at && id && /^[0-9a-f-]{36}$/i.test(id) && !Number.isNaN(Date.parse(at)) ? { at, id } : null;
  const now = new Date();
  const rows = await listRecent(filters, { limit: RECENT_PAGE_SIZE + 1, cursor, now });
  const hasMore = rows.length > RECENT_PAGE_SIZE;
  const page = rows.slice(0, RECENT_PAGE_SIZE);
  const total = cursor ? undefined : await countRecent(filters, now);
  const last = page[page.length - 1];
  return Response.json({
    rows: page.map((r) => ({ id: r.id, company: r.company, title: r.title, url: r.url, postedAt: r.postedAt.toISOString() })),
    next: hasMore && last ? { at: last.at, id: last.id } : null,
    ...(total ? { total: total.total, capped: total.capped } : {}),
  });
}
