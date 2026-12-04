import type { AnswerRecord } from "@/lib/domain";
import { cleanQuestion, matchAnswerKey, matchOption } from "@/lib/profile/answer-catalog";
import { ruleAnswer } from "@/lib/profile/rules";
import { CAPTCHA_MISSING, isTypedHumanCheck } from "@/lib/apply/challenge";

export type FormQuestion = {
  id: string;
  label: string;
  required: boolean;
  kind: "text" | "file" | "choice";
  options: string[];
};

export type Applicant = {
  name: string;
  email: string;
  yearsExperience?: number | null;
};

export type PlannedAnswer = {
  id: string;
  label: string;
  value: string;
  kind: "text" | "choice";
};

export { savedValue };

export type ApplyPlan = {
  ready: boolean;
  answers: PlannedAnswer[];
  missing: string[];
  resume: boolean;
  /** Required items left for the owner on purpose, with why (signature, consent, legal certification, …). */
  needsYou?: { question: string; reason: string }[];
  /** Answers drafted from the resume for questions with no saved answer (saved back as "Auto from resume"). */
  auto: { key: string | null; question: string; answer: string }[];
};

/** Drafts an answer for an unknown question (resume-based); null = cannot answer honestly. */
export type AutoAnswerer = (label: string, options: string[], kind: "text" | "choice") => string | null;

function savedValue(answers: AnswerRecord[], key: string): string | null {
  const found = answers.find((answer) => answer.key === key);
  const value = found?.answer.trim() ?? "";
  return value.length ? value : null;
}

function identityValue(label: string, applicant: Applicant | undefined, answers: AnswerRecord[]): string | null {
  const savedName = savedValue(answers, "legal_name");
  const name = (savedName || applicant?.name || "").trim();
  const parts = name.split(/\s+/).filter(Boolean);
  if (/preferred|nick/i.test(label)) return null;
  if (/first name|given name/i.test(label)) return parts[0] ?? null;
  if (/last name|family name|surname/i.test(label)) return parts.length > 1 ? parts.slice(1).join(" ") : null;
  if (/^(full )?name$|^your name$|^candidate name$/i.test(label)) return name || null;
  if (/e-?mail/i.test(label) && !/consent|opt/i.test(label)) return applicant?.email.trim() || savedValue(answers, "email");
  return null;
}

/** Value for one label: identity fields, then the matching saved answer (catalog key or custom question). */
export function answerFor(label: string, answers: AnswerRecord[], applicant?: Applicant): { key: string | null; value: string | null } {
  const identity = identityValue(label, applicant, answers);
  if (identity) return { key: null, value: identity };
  const key = matchAnswerKey(label, answers);
  if (!key) return { key: null, value: null };
  let value = savedValue(answers, key);
  if (!value && key === "years_experience" && applicant?.yearsExperience != null) value = String(applicant.yearsExperience);
  if (!value && key === "location") value = savedValue(answers, "city");
  return { key, value };
}

/** "12/13/2026", "2026-12-13", "Immediately", "2 weeks" -> a Date (start-date style answers). */
function parseDateish(value: string | null | undefined): Date | null {
  if (!value) return null;
  const v = value.trim();
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(v);
  if (m) return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const weeks = /(\d+)\s*weeks?/i.exec(v);
  // "Immediately" means today (B16), not two weeks out.
  // When a form insists on a date, "Immediately" becomes two weeks out (text fields keep "Immediately").
  if (weeks || /immediate|asap|now/i.test(v)) return new Date(Date.now() + (weeks ? Number(weeks[1]) * 7 : 14) * 86_400_000);
  const parsed = Date.parse(v);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

/** "years … with/using/in X" or "years … as a <role>": a specific skill or role, not total experience. */
const SKILL_YEARS_RE = /years?\b.{0,60}\b(with|using|in|of|as an?|writing|developing|building)\s+(?!(total|overall|professional|relevant|related|work|industry|full[- ]time)\b(\s+experience)?\s*\??$)[a-z0-9+#./ ]{2,}/i;
const PREV_EMPLOYER_RE = /(currently|previously|ever|before)[^?]{0,25}\b(worked|employed|been employed)\s+(at|for|by|with)\b|previously (been )?(employed|worked)/i;

/** Maps form labels to saved answers. Required unknowns are flagged and block submit. */
export function planForm(questions: FormQuestion[], answers: AnswerRecord[], applicant?: Applicant, auto?: AutoAnswerer): ApplyPlan {
  const planned: PlannedAnswer[] = [];
  const missing: string[] = [];
  const drafted: ApplyPlan["auto"] = [];
  const needsYou: NonNullable<ApplyPlan["needsYou"]> = [];
  let resume = false;

  for (const question of questions) {
    const label = cleanQuestion(question.label);
    if (isTypedHumanCheck(label) || isTypedHumanCheck(question.label)) {
      missing.push(CAPTCHA_MISSING);
      continue;
    }
    // Calendar "today's date" fields (not legal signature boxes) take today's date.
    // Not questions that merely mention it ("In the past three years from today's date, have you…?", NGC #7).
    if (label.length < 80 && !/\?/.test(label) && /today['’]?s date|^date \(mm\/dd\/yyyy\)/i.test(label) && !/birth|start date|available|end date|graduation|signature/i.test(label)) {
      const now = new Date();
      const value = `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}/${now.getFullYear()}`;
      planned.push({ id: question.id, label, value, kind: "text" });
      continue;
    }
    // A long essay prompt that merely mentions "your resume" (Zigtale) is a question, not the resume upload.
    if (question.kind === "file" || (label.length <= 80 && question.kind !== "choice" && /resume|curriculum vitae|\bcv\b/i.test(label))) {
      resume = true;
      continue;
    }
    // One box of a split date: answer the whole question, then take that part.
    const part = /^(.*)\s\((month|day|year)\)$/i.exec(label);
    if (part) {
      const base = part[1];
      const saved = answerFor(base, answers, applicant).value ?? (auto ? auto(base, [], "text") : null);
      const date = parseDateish(saved);
      if (date) {
        const value = part[2].toLowerCase() === "month" ? String(date.getMonth() + 1).padStart(2, "0") : part[2].toLowerCase() === "day" ? String(date.getDate()).padStart(2, "0") : String(date.getFullYear());
        planned.push({ id: question.id, label, value, kind: "text" });
        continue;
      }
    }
    // Fixed rules first (consent/signature left for him, other countries, government, export control, …).
    const rule = ruleAnswer(label, question.options, (key) => savedValue(answers, key));
    if (rule) {
      if ("skip" in rule) continue;
      // Approved auto-agree items: accept the required ones; optional consents (marketing texts, …) stay unticked.
      if ("value" in rule && rule.agree && !question.required) continue;
      const value = "value" in rule ? matchOption(rule.value, question.options) : null;
      if (value) planned.push({ id: question.id, label, value, kind: question.kind === "choice" ? "choice" : "text" });
      else {
        if (question.required) missing.push(label || "Unlabeled required question");
        // Consent / legal items are always reported, even when the site does not mark them required (#17, #40).
        if ("leave" in rule) needsYou.push({ question: label, reason: rule.reason ?? "personal or legal item for you to answer" });
      }
      continue;
    }
    const found = answerFor(label, answers, applicant);
    // Skill/role-specific years and previous-employer questions are answered from the resume, not the generic saved value.
    // #57/#60: the highest degree comes from the active profile's resume, not the saved default.
    const resumeFirst = auto && (found.key === "education_highest" ? true : found.key === "years_experience" ? SKILL_YEARS_RE.test(label) : PREV_EMPLOYER_RE.test(label) || (found.key?.startsWith("q_") === true && /which (one|ones)|if so,? which/i.test(label)));
    const fromResume = resumeFirst ? auto!(label, question.options, question.kind === "choice" ? "choice" : "text") : null;
    const raw = fromResume ?? found.value;
    let matched = raw ? matchOption(raw, question.options) : null;
    if (!matched && question.required && auto) {
      const draft = auto(label, question.options, question.kind === "choice" ? "choice" : "text");
      matched = draft ? matchOption(draft, question.options) : null;
      if (matched) drafted.push({ key: found.key, question: label, answer: matched });
    }
    if (!matched) {
      if (question.required) missing.push(label || "Unlabeled required question");
      continue;
    }
    planned.push({
      id: question.id,
      label,
      value: matched,
      kind: question.kind === "choice" ? "choice" : "text",
    });
  }

  return { ready: missing.length === 0, answers: planned, missing, resume, auto: drafted, needsYou };
}
