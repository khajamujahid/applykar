import { getProfile } from "@/lib/services/profiles";
import { rateLimit } from "@/lib/rate-limit";
import { startTailorFill } from "@/lib/extension/tailor-fill";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";

export const dynamic = "force-dynamic";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/** Tailor & Fill, step 1: save (or reuse) the job for this page and open its application. */
export async function POST(request: Request) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const profile = await extensionProfile(request);
  if (!profile) return extensionJson({ error: "Unauthorized" }, 401);
  const body = (await request.json().catch(() => ({}))) as { url?: string; title?: string; company?: string; location?: string; description?: string; profileId?: string };
  try {
    const profileId = body.profileId && body.profileId !== profile.id ? ((await getProfile(body.profileId, profile.email))?.id ?? profile.id) : profile.id;
    const url = (body.url ?? "").trim();
    if (!url) return extensionJson({ error: "The page URL is required." }, 400);
    const result = await startTailorFill(profileId, { url, title: body.title ?? "", company: body.company ?? "", location: body.location, description: body.description });
    return extensionJson(result);
  } catch (error) {
    return extensionJson({ error: error instanceof Error ? error.message : "Could not read this job" }, 400);
  }
}
