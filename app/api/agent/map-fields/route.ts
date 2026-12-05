import { eq } from "drizzle-orm";
import { rateLimit } from "@/lib/rate-limit";
import { extensionCors, extensionJson, extensionProfile } from "@/lib/extension/http";
import { ownedApplication } from "@/lib/extension/tailor-fill";
import { getDb } from "@/lib/db/client";
import { jobs } from "@/lib/db/schema";
import { getAnswers, getProfile } from "@/lib/services/profiles";
import { OWNER_NAME } from "@/lib/profile/defaults";
import { agentActions, type AgentNode } from "@/lib/apply/form-agent";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: extensionCors });
}

function cleanNodes(input: unknown): AgentNode[] {
  if (!Array.isArray(input)) return [];
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : undefined);
  return input.slice(0, 140).flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const r = raw as Record<string, unknown>;
    const id = String(r.id ?? "");
    if (!/^\d{1,4}$/.test(id)) return [];
    return [{
      id,
      tag: str(r.tag, 20) ?? "input",
      type: str(r.type, 20),
      role: str(r.role, 20),
      label: str(r.label, 200),
      question: str(r.question, 200),
      options: Array.isArray(r.options) ? r.options.slice(0, 40).map((o) => String(o).slice(0, 80)) : undefined,
      value: r.type === "password" ? undefined : str(r.value, 120),
      checked: typeof r.checked === "boolean" ? r.checked : undefined,
      text: str(r.text, 80),
      required: r.required === true || undefined,
      invalid: r.invalid === true || undefined,
    }];
  });
}

/**
 * The extension's "hands" call: it sends the pruned interactive fields of the page it is on (no page HTML), Gemini
 * returns structured actions, the same guards as the worker agent filter them, and the extension executes the allowed
 * ones in his browser. Never returns final-submit clicks, sign-in clicks, or guesses for protected questions.
 */
export async function POST(request: Request) {
  const limited = await rateLimit(request, "extension");
  if (limited) return extensionJson({ error: "Too many requests. Try again shortly." }, 429);
  const owner = await extensionProfile(request);
  if (!owner) return extensionJson({ error: "Unauthorized" }, 401);
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const nodes = cleanNodes(body.fields);
  if (!nodes.length) return extensionJson({ error: "No fields" }, 400);
  let profileId = owner.id;
  let employer = typeof body.company === "string" ? body.company.slice(0, 80) : "";
  let jobDescription = "";
  if (typeof body.applicationId === "string" && /^[0-9a-f-]{36}$/i.test(body.applicationId)) {
    const app = await ownedApplication(owner.email, body.applicationId);
    if (!app) return extensionJson({ error: "Not found" }, 404);
    profileId = app.profileId;
    const job = (await getDb().select({ companyName: jobs.companyName, description: jobs.descriptionText }).from(jobs).where(eq(jobs.id, app.jobId)).limit(1))[0];
    employer = job?.companyName ?? employer;
    jobDescription = job?.description ?? "";
  }
  const [profile, answers] = await Promise.all([getProfile(profileId, owner.email), getAnswers(profileId)]);
  const strs = (v: unknown) => (Array.isArray(v) ? v.slice(0, 20).map((x) => String(x).slice(0, 160)) : []);
  const out = await agentActions(
    { url: String(body.url ?? "").slice(0, 300), title: String(body.title ?? "").slice(0, 120), headings: strs(body.headings), steps: strs(body.steps), errors: strs(body.errors), nodes },
    { empty: strs(body.empty), flow: typeof body.flow === "string" ? body.flow.slice(0, 200) : body.final === true ? null : "More pages", previous: { rejected: strs(body.rejected), failed: strs(body.failed) } },
    { answers, applicant: { name: OWNER_NAME, email: owner.email, yearsExperience: profile?.yearsExperience ?? null }, resumeFilePath: body.resume === true ? "extension" : null, resumeText: profile?.resumeText ?? "", employer },
    { jobDescription },
  );
  if (!out.ok) return extensionJson({ error: `AI unavailable (${out.code})`, ai: "unavailable" }, 503);
  return Response.json(
    { actions: out.allowed, refused: out.refused, needs_info: out.reply.needsInfo, done: out.reply.done, note: out.reply.note },
    { headers: { ...extensionCors, "cache-control": "no-store" } },
  );
}
