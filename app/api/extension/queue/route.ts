import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { extensionQueue } from "@/lib/extension/queue";
import { listProfiles } from "@/lib/services/profiles";

export const dynamic = "force-dynamic";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/** Queue Mode: captcha Needs-info jobs plus Workday / SmartRecruiters jobs the cloud worker can't finish. Owner's profiles only. */
export async function GET(request: Request) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const profiles = await listProfiles(owner.email);
  const items = await extensionQueue(profiles.map((p) => p.id));
  return extensionJson({ items, count: items.length });
}
