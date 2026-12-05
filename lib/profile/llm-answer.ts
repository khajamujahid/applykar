/**
 * LLM fallback for required screening questions the rules and the resume-based drafter could not answer.
 * One batched AI Gateway call per form. Answers come only from the resume text and the job description; anything
 * the model cannot support comes back null and stays "missing". Sensitive / legal / personal items are never sent.
 * Any gateway error (not configured, no credit, timeout, bad JSON) returns [] so the apply flow behaves as before.
 */
import { chat, type ChatResult } from "@/lib/ai/gateway";
import { cleanQuestion, matchOption } from "@/lib/profile/answer-catalog";
import { HARD_SENSITIVE_RE, CONSENT_RE, PERSONAL_ARTIFACT_RE, WHY_COMPANY_RE, type AutoContext } from "@/lib/profile/auto-answer";
import type { ApplyPlan, FormQuestion, PlannedAnswer } from "@/lib/apply/plan";
import { CAPTCHA_MISSING } from "@/lib/apply/challenge";

export const LLM_SOURCE = "auto_llm";

export type LlmQuestion = { id: string; label: string; options: string[]; kind: "text" | "choice" };
export type LlmDraft = { label: string; answer: string };
/** Answers keyed by FormQuestion.id; questions the model could not support are left out. */
export type LlmAnswerer = (unanswered: LlmQuestion[]) => Promise<Record<string, string>>;
export type LlmContext = AutoContext & { jobDescription?: string };

/** Never asked of the model: EEO/self-ID, age/DOB, pay, visa/authorization, clearance, legal history, attestations. */
const LLM_SKIP_RE =
  /\b(gender|sex|pronouns?|race|racial|ethnic\w*|hispanic|latin[oax]|veterans?|military|disab\w*|lgbt\w*|sexual orientation|transgender|eeo\w*|equal (employment|opportunity)|self[- ]identif\w*|date of birth|dob|birth ?date|birthday|age|how old|salary|compensation|pay (rate|range|expectations?)|hourly rate|desired (pay|rate)|wages?|visa|sponsor\w*|work authori[sz]\w*|authori[sz]ed to work|legally (eligible|authori[sz]ed)|citizen\w*|immigration|green card|clearance|convict\w*|criminal|felon\w*|arrest\w*|drug (test|screen)\w*|password|acknowledg\w*|i (agree|understand|confirm|certify|accept)|terms (and|&) conditions|truthful|accurate and complete|relocat\w*|notice period|non-?compete|how did you (hear|find|learn)|referr\w*|religio\w*|marital|pregnan\w*)\b/i;
/** Contact / identity fields come from the profile, not the model. */
const PERSONAL_FIELD_RE =
  /^\s*((first|last|middle|full|legal|preferred|given|family)\s+)?(name|e-?mail|phone|mobile|telephone|address|street|city|state|province|zip|postal|country|location|linkedin|github|website|portfolio|url|surname)\b/i;

export function llmEligible(question: Pick<FormQuestion, "label" | "kind">): boolean {
  const label = cleanQuestion(question.label);
  if (!label || label.length < 3 || question.kind === "file" || /password/i.test(label)) return false;
  return !(HARD_SENSITIVE_RE.test(label) || CONSENT_RE.test(label) || PERSONAL_ARTIFACT_RE.test(label) || LLM_SKIP_RE.test(label) || PERSONAL_FIELD_RE.test(label) || /captcha|human|robot/i.test(label));
}

const SYSTEM = [
  "You fill in job-application screening questions for one candidate.",
  "Use ONLY facts stated in the RESUME and the JOB DESCRIPTION provided. Never invent employers, job titles, degrees, certifications, clearances, visa or work-authorization status, citizenship, salaries, dates, numbers or tools that are not in the resume.",
  "You SHOULD infer non-sensitive professional dropdowns from the resume's roles, dates and skills: years-of-experience bands, seniority / level (e.g. Mid-level, Senior), primary domain or track, company size or industry of past employers, and familiarity with tools the resume names. Pick the closest truthful option.",
  "If the resume does not support an answer, return null for that question.",
  "Free-text answers: 2-4 sentences, first person, plain professional English, no greetings or sign-offs.",
  'Questions with "options" list numbered choices: answer with the option NUMBER in "option" (an integer) or null. Never retype option text.',
  'Reply with JSON only: {"answers":[{"i":<question index>,"answer":<string or null>,"option":<integer or null>}]}',
].join(" ");

type RawAnswer = { i: number; answer: string | null; option: number | null };

export function parseAnswers(content: string): RawAnswer[] {
  const text = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    const body = JSON.parse(text) as { answers?: unknown };
    if (!Array.isArray(body.answers)) return [];
    return body.answers
      .filter((a): a is { i: number; answer?: unknown; option?: unknown } => typeof a === "object" && a !== null && typeof (a as { i?: unknown }).i === "number")
      .map((a) => {
        const opt = typeof a.option === "number" ? a.option : typeof a.option === "string" && /^\d+$/.test(a.option.trim()) ? Number(a.option) : null;
        return { i: a.i, answer: typeof a.answer === "string" ? a.answer : typeof a.answer === "number" ? String(a.answer) : null, option: opt };
      });
  } catch {
    return [];
  }
}

/** Validates one model answer against its question: exact option for choices, a real sentence for text. */
export function acceptLlmAnswer(question: LlmQuestion, answer: string | null | undefined): string | null {
  const value = (answer ?? "").trim();
  if (!value || /^(null|none|n\/?a|unknown|not (specified|stated|mentioned|applicable)|i don'?t know)\.?$/i.test(value)) return null;
  if (question.options.length) {
    const exact = question.options.find((o) => o.trim().toLowerCase() === value.toLowerCase());
    if (exact) return exact;
    const near = matchOption(value, question.options);
    return near && question.options.includes(near) ? near : null;
  }
  if (value.length < 2) return null;
  return value.slice(0, 1500);
}

/** Choice questions: the returned index wins (no paraphrase drops); a bare number in "answer" counts too; else text match. */
export function resolveLlmAnswer(question: LlmQuestion, raw: Pick<RawAnswer, "answer" | "option">): string | null {
  if (question.options.length) {
    const idx = raw.option ?? (raw.answer != null && /^\s*\d{1,2}\s*$/.test(raw.answer) && !question.options.some((o) => o.trim() === raw.answer!.trim()) ? Number(raw.answer) : null);
    if (idx != null) return Number.isInteger(idx) && idx >= 0 && idx < question.options.length ? question.options[idx]! : null;
  }
  return acceptLlmAnswer(question, raw.answer);
}

/** Per-call stats (no prompt, answer or key text). */
export type LlmStats = { askedCount: number; answeredCount: number; droppedOptionMismatch: number; nullCount: number; errorCode: string | null; latencyMs: number; model: string | null };

/** One batched gateway call for the given questions. Returns accepted answers keyed by question id; {} on any failure. */
export async function draftAnswersWithLlm(
  questions: LlmQuestion[],
  ctx: LlmContext,
  deps: { chat: (...args: Parameters<typeof chat>) => Promise<ChatResult>; onStats?: (stats: LlmStats) => void } = { chat },
): Promise<Record<string, string>> {
  const list = questions.filter((q) => llmEligible(q)).slice(0, 25);
  if (!list.length || !ctx.resumeText.trim()) return {};
  const payload = {
    job: { title: ctx.job?.title ?? "", company: ctx.job?.companyName ?? "" },
    questions: list.map((q, i) => ({ i, question: cleanQuestion(q.label), ...(q.options.length ? { options: q.options.slice(0, 40).map((text, n) => ({ n, text })) } : {}) })),
  };
  const user = `RESUME:\n${ctx.resumeText.slice(0, 12_000)}\n\nJOB DESCRIPTION:\n${(ctx.jobDescription ?? "").slice(0, 6_000) || "(not available)"}\n\nQUESTIONS (JSON):\n${JSON.stringify(payload)}`;
  const started = Date.now();
  const stats: LlmStats = { askedCount: list.length, answeredCount: 0, droppedOptionMismatch: 0, nullCount: 0, errorCode: null, latencyMs: 0, model: null };
  const finish = (out: Record<string, string>) => {
    stats.latencyMs = Date.now() - started;
    stats.answeredCount = Object.keys(out).length;
    console.log(JSON.stringify({ evt: "llm_form_qa", ...stats }));
    try { deps.onStats?.(stats); } catch { /* logging must never break the apply */ }
    return out;
  };
  try {
    const result = await deps.chat([{ role: "system", content: SYSTEM }, { role: "user", content: user }], { json: true, timeoutMs: 25_000, purpose: "form_qa" });
    if (!result.ok) {
      stats.errorCode = result.code;
      return finish({});
    }
    stats.model = result.model;
    const parsed = parseAnswers(result.content);
    if (!parsed.length && result.content.trim()) stats.errorCode = "bad_json";
    const out: Record<string, string> = {};
    for (const a of parsed) {
      const q = list[a.i];
      if (!q || q.id in out) continue;
      if (a.answer == null && a.option == null) { stats.nullCount += 1; continue; }
      const value = resolveLlmAnswer(q, a);
      if (value) out[q.id] = value;
      else if (q.options.length) stats.droppedOptionMismatch += 1;
      else stats.nullCount += 1;
    }
    return finish(out);
  } catch {
    stats.errorCode = "exception";
    return finish({});
  }
}

/**
 * After planForm: ask the model about required questions still missing (not left for him on purpose), put accepted
 * answers into the plan and take them off `missing`. Mutates `plan`; returns the accepted answers.
 */
export async function fillMissingWithLlm(plan: ApplyPlan, questions: FormQuestion[], llm?: LlmAnswerer): Promise<LlmDraft[]> {
  if (!llm || !plan.missing.length) return [];
  const missing = new Set(plan.missing.filter((m) => m !== CAPTCHA_MISSING));
  const leftForYou = new Set((plan.needsYou ?? []).map((n) => n.question));
  const planned = new Set(plan.answers.map((a) => a.id));
  const targets: FormQuestion[] = [];
  for (const q of questions) {
    const label = cleanQuestion(q.label);
    if (!q.required || !missing.has(label) || leftForYou.has(label) || planned.has(q.id) || !llmEligible(q)) continue;
    if (targets.some((t) => cleanQuestion(t.label) === label)) continue;
    targets.push(q);
  }
  if (!targets.length) return [];
  const asked: LlmQuestion[] = targets.map((q) => ({ id: q.id, label: cleanQuestion(q.label), options: q.options, kind: q.kind === "choice" ? "choice" : "text" }));
  const drafts = await llm(asked).catch(() => ({}) as Record<string, string>);
  const accepted: LlmDraft[] = [];
  for (const [id, raw] of Object.entries(drafts ?? {})) {
    const idx = asked.findIndex((a) => a.id === id);
    if (idx < 0) continue;
    const value = acceptLlmAnswer(asked[idx]!, raw);
    if (!value) continue;
    const q = targets[idx]!;
    const answer: PlannedAnswer = { id: q.id, label: asked[idx]!.label, value, kind: q.kind === "choice" ? "choice" : "text" };
    plan.answers.push(answer);
    const at = plan.missing.indexOf(answer.label);
    if (at >= 0) plan.missing.splice(at, 1);
    accepted.push({ label: answer.label, answer: value });
  }
  plan.ready = plan.missing.length === 0;
  return accepted;
}

/**
 * Job/company-specific answers ("Why WHOOP?", cover letters, anything naming the employer or longer than 240 chars)
 * are used on the current form only, never saved to Profiles for reuse on other jobs.
 */
export function persistableAnswer(item: { label: string; answer: string }, companyName?: string | null): boolean {
  const label = cleanQuestion(item.label);
  if (item.answer.length > 240) return false;
  if (/why (this|our|us|the)\b|cover letter|what attracted you|letter of interest/i.test(label) || WHY_COMPANY_RE.test(label.replace(/\*/g, "").trim())) return false;
  const company = (companyName ?? "").trim();
  if (company.length > 1) {
    const esc = company.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(esc, "i").test(item.answer) || new RegExp(esc, "i").test(label)) return false;
  }
  return true;
}
