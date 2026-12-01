import { latestBulkRun } from "@/lib/apply/bulk";
import { apiProfile, unauthorized } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

export async function GET() {
  const owner = await apiProfile();
  if (!owner) return unauthorized();
  return Response.json({ run: await latestBulkRun(owner.profile.id) });
}
