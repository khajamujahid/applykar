import { and, eq } from "drizzle-orm";
import { apiProfile, unauthorized } from "@/lib/api-auth";
import { getDb } from "@/lib/db/client";
import { applications } from "@/lib/db/schema";
import { finishPacket } from "@/lib/extension/finish";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const owner = await apiProfile();
  if (!owner) return unauthorized();
  const { id } = await params;
  const app = await getDb().select({ id: applications.id }).from(applications).where(and(eq(applications.id, id), eq(applications.profileId, owner.profile.id))).limit(1);
  if (!app[0]) return new Response("Not found", { status: 404 });
  const packet = await finishPacket(id);
  if (!packet) return new Response("Not found", { status: 404 });
  return new Response(packet.coverLetter, {
    headers: { "content-type": "text/plain; charset=utf-8", "content-disposition": 'attachment; filename="Cover_Letter.txt"', "cache-control": "private, no-store" },
  });
}
