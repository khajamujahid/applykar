import { eq } from "drizzle-orm";
import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { ownedApplication } from "@/lib/extension/tailor-fill";
import { getDb } from "@/lib/db/client";
import { jobs } from "@/lib/db/schema";
import { mailWaiter } from "@/lib/apply/mail-wait";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/**
 * One quick look (about 10s) for an emailed code / link for this application, newer than `since`. The extension polls
 * this every ~5s for up to ~3 minutes while the page shows a code box, then types the code itself.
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
  const body = (await request.json().catch(() => ({}))) as { since?: unknown; kind?: unknown; host?: unknown };
  const sinceMs = typeof body.since === "number" && body.since > Date.now() - 30 * 60_000 ? body.since : Date.now() - 10 * 60_000;
  const job = (await getDb().select({ companyName: jobs.companyName, source: jobs.source }).from(jobs).where(eq(jobs.id, app.jobId)).limit(1))[0];
  const waiter = mailWaiter(app.profileId, new Date(sinceMs), 1, { source: job?.source, until: new Date(Date.now() + 10_000) });
  const employer = job?.companyName ?? "";
  if (body.kind === "link") {
    const link = await waiter.getLink(employer).catch(() => null);
    return Response.json({ link: link ?? null }, { headers: { ...extensionCors, "cache-control": "no-store" } });
  }
  const code = await waiter.getCode(employer).catch(() => null);
  return Response.json({ code: code ?? null, reason: code ? null : waiter.missText?.("code") ?? null }, { headers: { ...extensionCors, "cache-control": "no-store" } });
}
