import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { finishPacket } from "@/lib/extension/finish";

export const dynamic = "force-dynamic";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/** Stored answers, resume info and cover letter for one application. Needs the owner's pairing token. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return extensionJson({ error: "Not found" }, 404);
  const packet = await finishPacket(id);
  if (!packet) return extensionJson({ error: "Not found" }, 404);
  return extensionJson(packet);
}
