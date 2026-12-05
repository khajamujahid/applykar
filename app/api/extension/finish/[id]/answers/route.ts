import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { answerQuestions, cleanQuestions, ownedApplication } from "@/lib/extension/tailor-fill";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

/** Answers for the form questions the extension had no saved answer for (resume rules, then the AI pass). */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return extensionJson({ error: "Not found" }, 404);
  const app = await ownedApplication(owner.email, id);
  if (!app) return extensionJson({ error: "Not found" }, 404);
  const body = (await request.json().catch(() => ({}))) as { questions?: unknown };
  const questions = cleanQuestions(body.questions);
  if (!questions.length) return extensionJson({ answers: [], flagged: [], ai: "not_needed" });
  try {
    return extensionJson(await answerQuestions({ id: app.id, profileId: app.profileId, jobId: app.jobId }, owner.email, questions));
  } catch (error) {
    return extensionJson({ error: error instanceof Error ? error.message : "Could not answer these" }, 500);
  }
}
