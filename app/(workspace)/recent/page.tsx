import { RecentScreen } from "@/components/app/recent-screen";
import { currentProfile } from "@/lib/current";
import { countRecent, historySince, listRecent } from "@/lib/recent/query";
import { parseRecentFilters, RECENT_PAGE_SIZE } from "@/lib/recent/windows";

export const dynamic = "force-dynamic";

export default async function RecentPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await currentProfile();
  const filters = parseRecentFilters(await searchParams);
  const now = new Date();
  const [rows, total, since] = await Promise.all([listRecent(filters, { limit: RECENT_PAGE_SIZE + 1, now }), countRecent(filters, now), historySince()]);
  const page = rows.slice(0, RECENT_PAGE_SIZE);
  const last = page[page.length - 1];
  return (
    <RecentScreen
      key={`${filters.window}|${filters.q}|${filters.us}`}
      filters={{ window: filters.window, q: filters.q, us: filters.us }}
      initialRows={page.map((r) => ({ id: r.id, company: r.company, title: r.title, url: r.url, postedAt: r.postedAt.toISOString() }))}
      initialNext={rows.length > RECENT_PAGE_SIZE && last ? { at: last.at, id: last.id } : null}
      total={total.total}
      capped={total.capped}
      historySince={since ? since.toISOString() : null}
      historyShort={Boolean(since) && now.getTime() - since!.getTime() < (filters.hours - 6) * 3_600_000}
    />
  );
}
