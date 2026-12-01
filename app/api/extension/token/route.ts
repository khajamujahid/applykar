import { apiProfile, unauthorized } from "@/lib/api-auth";
import { createExtensionToken } from "@/lib/extension/auth";
import { rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const owner = await apiProfile();
  if (!owner) return unauthorized();
  const limited = await rateLimit(request, "extensionToken", owner.email);
  if (limited) return limited;
  const token = await createExtensionToken(owner.email);
  return Response.json({ token });
}
