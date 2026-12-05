import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { ownedApplication } from "@/lib/extension/tailor-fill";
import { isWorkdayHost } from "@/lib/extension/queue";
import { getDb } from "@/lib/db/client";
import { jobs } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getAnswers } from "@/lib/services/profiles";
import { workdaySignInPasswords } from "@/lib/apply/workday-auth";

export const dynamic = "force-dynamic";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/**
 * The saved Workday career-site login for one of the owner's applications, only when the tab the extension is on AND
 * the application's own job link are both on *.myworkdayjobs.com / *.myworkdaysite.com. Never cached, never logged.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return extensionJson({ error: "Not found" }, 404);
  const app = await ownedApplication(owner.email, id);
  if (!app) return extensionJson({ error: "Not found" }, 404);
  const body = (await request.json().catch(() => ({}))) as { url?: unknown };
  const tabUrl = typeof body.url === "string" ? body.url : "";
  const job = (await getDb().select({ applyUrl: jobs.applyUrl, sourceUrl: jobs.sourceUrl, source: jobs.source }).from(jobs).where(eq(jobs.id, app.jobId)).limit(1))[0];
  const jobIsWorkday = Boolean(job && (job.source === "workday" || isWorkdayHost(job.applyUrl ?? "") || isWorkdayHost(job.sourceUrl ?? "")));
  if (!isWorkdayHost(tabUrl) || !jobIsWorkday) return extensionJson({ error: "Only for this application's Workday page." }, 403);
  const { primary, fallback } = workdaySignInPasswords(await getAnswers(app.profileId));
  if (!primary) return extensionJson({ error: "No Workday password saved in Settings." }, 404);
  return Response.json({ email: owner.email, password: primary, fallback }, { headers: { ...extensionCors, "cache-control": "no-store" } });
}
