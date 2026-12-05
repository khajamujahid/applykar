import { and, eq } from "drizzle-orm";
import { apiProfile, unauthorized } from "@/lib/api-auth";
import { getDb } from "@/lib/db/client";
import { applications, jobs } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

/** Confirmation screenshot of the submitted application; `?format=json` returns every question and answer submitted. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const owner = await apiProfile();
  if (!owner) return unauthorized();
  const { id } = await params;
  const where = and(eq(applications.id, id), eq(applications.profileId, owner.profile.id));
  if (new URL(request.url).searchParams.get("format") === "json") {
    const rows = await getDb()
      .select({ status: applications.status, appliedAt: applications.appliedAt, answers: applications.answers, proofNote: applications.proofNote, title: jobs.title, company: jobs.companyName, applyUrl: jobs.applyUrl })
      .from(applications)
      .leftJoin(jobs, eq(jobs.id, applications.jobId))
      .where(where)
      .limit(1);
    const row = rows[0];
    if (!row) return new Response("Not found", { status: 404 });
    return Response.json({ id, ...row, confirmation: row.proofNote?.slice(0, 500) ?? null, proofNote: undefined }, { headers: { "cache-control": "private, no-store" } });
  }
  const rows = await getDb().select({ png: applications.proofPng }).from(applications).where(where).limit(1);
  const png = rows[0]?.png;
  if (!png) return new Response("No proof yet", { status: 404 });
  const bytes = new Uint8Array(png);
  const type = bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : "image/png";
  return new Response(bytes, { headers: { "content-type": type, "cache-control": "private, max-age=300" } });
}
