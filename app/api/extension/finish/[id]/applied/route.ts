import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { markAppliedByHand } from "@/lib/extension/finish";

export const dynamic = "force-dynamic";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/** Called after you press Submit yourself: from the confirmation page, or the banner's "Mark as applied" button. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return extensionJson({ error: "Not found" }, 404);
  const body = (await request.json().catch(() => ({}))) as { how?: string; auto?: boolean };
  const how = body.how === "confirmation-page" ? "confirmation page detected" : "Mark as applied button";
  const ok = await markAppliedByHand(id, how, body.auto === true);
  if (!ok) return extensionJson({ error: "Not found" }, 404);
  return extensionJson({ ok: true });
}
