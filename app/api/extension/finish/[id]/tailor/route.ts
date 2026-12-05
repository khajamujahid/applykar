import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { ownedApplication, tailorForExtension } from "@/lib/extension/tailor-fill";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/** Tailor & Fill, step 2: run Applykar's resume tailoring for this application's job. Falls back to the original resume if it can't. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return extensionJson({ error: "Not found" }, 404);
  const app = await ownedApplication(owner.email, id);
  if (!app) return extensionJson({ error: "Not found" }, 404);
  return extensionJson(await tailorForExtension({ id: app.id, profileId: app.profileId, jobId: app.jobId }));
}
