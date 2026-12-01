import { eq, inArray } from "drizzle-orm";
import { apiProfile, unauthorized } from "@/lib/api-auth";
import { getDb } from "@/lib/db/client";
import { jobs } from "@/lib/db/schema";
import { hideJob } from "@/lib/services/jobs";
import { safeFetch } from "@/lib/url-safety";

export const dynamic = "force-dynamic";

const MAX_IDS = 24;

async function applyUrlGone(url: string): Promise<boolean> {
  try {
    const head = await safeFetch(url, { method: "HEAD", headers: { "user-agent": "Applykar/1.0" } });
    if (head.status === 404 || head.status === 410) return true;
    if (head.status === 405 || head.status === 501 || head.status === 400) {
      const get = await safeFetch(url, { method: "GET", headers: { "user-agent": "Applykar/1.0" } });
      return get.status === 404 || get.status === 410;
    }
    return false;
  } catch {
    return false;
  }
}

/** Light 404/410 check: mark those postings closed (stale + hidden) and drop them from the feed. */
export async function POST(request: Request) {
  const session = await apiProfile();
  if (!session) return unauthorized();
  const body = (await request.json().catch(() => ({}))) as { jobIds?: unknown };
  const jobIds = Array.isArray(body.jobIds)
    ? [...new Set(body.jobIds.filter((id): id is string => typeof id === "string" && id.length > 0))].slice(0, MAX_IDS)
    : [];
  if (!jobIds.length) return Response.json({ closed: [] as string[] });

  const rows = await getDb()
    .select({ id: jobs.id, applyUrl: jobs.applyUrl, sourceUrl: jobs.sourceUrl, staleAt: jobs.staleAt })
    .from(jobs)
    .where(inArray(jobs.id, jobIds));

  const closed: string[] = [];
  const queue = [...rows];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const row = queue.shift();
      if (!row) return;
      const gone = row.staleAt ? true : await applyUrlGone(row.applyUrl);
      if (!gone) continue;
      if (!row.staleAt) {
        await getDb().update(jobs).set({ staleAt: new Date() }).where(eq(jobs.id, row.id));
      }
      await hideJob(session.profile.id, row.id, true);
      closed.push(row.id);
    }
  });
  await Promise.all(workers);
  return Response.json({ closed });
}
