import { rateLimit } from "@/lib/rate-limit";
import { getProfile } from "@/lib/services/profiles";
import { extensionCors, extensionJson, extensionProfile, switchExtensionProfile } from "@/lib/extension/http";

export const dynamic = "force-dynamic";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

export async function POST(request: Request) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const profile = await extensionProfile(request);
  if (!profile) return extensionJson({ error: "Unauthorized" }, 401);
  const body = (await request.json()) as { profileId?: string };
  if (!body.profileId) return extensionJson({ error: "Profile id is required" }, 400);
  // L-3: only switch to a profile that belongs to the signed-in owner.
  if (body.profileId !== profile.id && !(await getProfile(body.profileId, profile.email).catch(() => null))) {
    return extensionJson({ error: "Profile not found" }, 404);
  }
  return extensionJson(await switchExtensionProfile(body.profileId));
}
