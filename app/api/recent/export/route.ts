import { apiProfile, unauthorized } from "@/lib/api-auth";
import { iterateRecent } from "@/lib/recent/query";
import { exportFileName, parseRecentFilters, RECENT_WINDOWS } from "@/lib/recent/windows";
import { streamJobsWorkbook } from "@/lib/recent/xlsx";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** "Get an Excel sheet": every job matching the filters (not just the visible page), streamed as .xlsx. */
export async function GET(request: Request) {
  if (!(await apiProfile())) return unauthorized();
  const filters = parseRecentFilters(new URL(request.url).searchParams);
  const now = new Date();
  const label = RECENT_WINDOWS.find((w) => w.value === filters.window)!.label;
  const filter = [label, filters.q ? `title contains "${filters.q}"` : null, filters.us ? "US only" : "all countries"].filter(Boolean).join("; ");
  const body = streamJobsWorkbook(iterateRecent(filters, { now }), { filter, now, deadlineMs: 270_000 });
  return new Response(body, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${exportFileName(filters, now)}"`,
      "cache-control": "no-store",
    },
  });
}
