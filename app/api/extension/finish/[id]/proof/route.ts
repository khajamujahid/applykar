import { and, eq, sql } from "drizzle-orm";
import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { ownedApplication } from "@/lib/extension/tailor-fill";
import { getDb } from "@/lib/db/client";
import { applications } from "@/lib/db/schema";

export const dynamic = "force-dynamic";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/** Confirmation screenshot from the extension (chrome.tabs.captureVisibleTab, JPEG data URL, max ~1.5 MB). Stored in Neon. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return extensionJson({ error: "Not found" }, 404);
  const app = await ownedApplication(owner.email, id);
  if (!app) return extensionJson({ error: "Not found" }, 404);
  const body = (await request.json().catch(() => ({}))) as { image?: unknown };
  const m = typeof body.image === "string" ? /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(body.image) : null;
  if (!m) return extensionJson({ error: "Bad image" }, 400);
  const bytes = Buffer.from(m[2]!, "base64");
  if (bytes.length < 1000 || bytes.length > 1_600_000) return extensionJson({ error: "Image size" }, 400);
  const event = JSON.stringify([{ at: new Date().toISOString(), kind: "proof", text: "Confirmation screenshot saved by the Chrome extension" }]);
  await getDb()
    .update(applications)
    .set({ proofPng: bytes, events: sql`${applications.events} || ${event}::jsonb`, updatedAt: new Date() })
    .where(and(eq(applications.id, id), eq(applications.profileId, app.profileId)));
  return extensionJson({ ok: true });
}
