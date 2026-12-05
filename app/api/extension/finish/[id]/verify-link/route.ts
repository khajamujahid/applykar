import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { ownedApplication } from "@/lib/extension/tailor-fill";
import { isWorkdayHost } from "@/lib/extension/queue";
import { getDb } from "@/lib/db/client";
import { jobs } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { mailWaiter } from "@/lib/apply/mail-wait";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/** Workday "verify your email" link from his connected inbox (mail newer than `since`), only a Workday-host link. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return extensionJson({ error: "Not found" }, 404);
  const app = await ownedApplication(owner.email, id);
  if (!app) return extensionJson({ error: "Not found" }, 404);
  const body = (await request.json().catch(() => ({}))) as { since?: unknown };
  const sinceMs = typeof body.since === "number" && body.since > Date.now() - 30 * 60_000 ? body.since : Date.now() - 10 * 60_000;
  const job = (await getDb().select({ companyName: jobs.companyName }).from(jobs).where(eq(jobs.id, app.jobId)).limit(1))[0];
  const waiter = mailWaiter(app.profileId, new Date(sinceMs), 2, { source: "workday", until: new Date(Date.now() + 40_000) });
  const link = await waiter.getLink(job?.companyName ?? "").catch(() => null);
  if (!link || !isWorkdayHost(link)) return extensionJson({ link: null });
  return Response.json({ link }, { headers: { ...extensionCors, "cache-control": "no-store" } });
}
