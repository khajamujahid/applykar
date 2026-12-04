import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { resumePdfFor } from "@/lib/extension/finish";

export const dynamic = "force-dynamic";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return extensionJson({ error: "Not found" }, 404);
  const file = await resumePdfFor(id);
  if (!file) return extensionJson({ error: "No tailored resume yet" }, 404);
  return new Response(new Uint8Array(file.pdf), {
    headers: { ...extensionCors, "content-type": "application/pdf", "x-filename": file.filename, "access-control-expose-headers": "x-filename", "cache-control": "private, no-store" },
  });
}
