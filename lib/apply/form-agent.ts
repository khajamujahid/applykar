/**
 * Tier 2 of the apply engine: an LLM DOM agent for multi-step forms and controls the deterministic adapters could not
 * fill. Each step: deterministic fill of the new page (saved answers + rules + resume + batched LLM answers), resume
 * upload, then a pruned accessibility snapshot of the interactive controls goes to Gemini with the candidate memory; the
 * model returns structured actions (type / select / check / click / upload), which are guarded and executed, and the
 * loop waits for the DOM to change. It stops on the final Submit page (the pipeline submits after its pre-flight
 * check), on a captcha (left for him), on hard-sensitive questions (needs info), or on a validation loop.
 *
 * Never: stealth, fingerprint changes, captcha solving, clicking the final Submit, signing in or creating accounts,
 * guessing citizenship / clearance / criminal history / IDs / signatures / consents.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { chat as defaultChat, type ChatResult } from "@/lib/ai/gateway";
import { cleanQuestion } from "@/lib/profile/answer-catalog";
import { CONSENT_RE, HARD_SENSITIVE_RE } from "@/lib/profile/auto-answer";
import { llmEligible } from "@/lib/profile/llm-answer";
import { answerFor, type ApplyPlan } from "@/lib/apply/plan";
import type { ApplyRequest } from "@/lib/apply/browser";

export type AgentNode = {
  id: string;
  tag: string;
  type?: string;
  role?: string;
  label?: string;
  question?: string;
  options?: string[];
  value?: string;
  checked?: boolean;
  text?: string;
  required?: boolean;
  invalid?: boolean;
};
export type AgentSnapshot = { url: string; title: string; headings: string[]; errors: string[]; steps: string[]; nodes: AgentNode[]; text: string };
export type AgentAction = { action: "type" | "select" | "check" | "click" | "upload"; node: string; value?: string };
export type AgentReply = { actions: AgentAction[]; needsInfo: string[]; done: boolean; note: string };
export type AgentOutcome = {
  status: "ready" | "needs_info" | "captcha" | "stuck" | "verification_missed";
  steps: number;
  missing: string[];
  reason: string;
  filled: { question: string; answer: string }[];
  log: string[];
  verificationKind?: "code" | "link";
};

let snapshotInPage: (() => AgentSnapshot) | null = null;

export async function snapshot(page: Page): Promise<AgentSnapshot> {
  snapshotInPage ??= new Function(readFileSync(fileURLToPath(new URL("./ax-snapshot.js", import.meta.url)), "utf8")) as () => AgentSnapshot;
  return page.evaluate(snapshotInPage as unknown as () => AgentSnapshot);
}

/** Same page state = same url, same controls with the same values, same errors. */
export function fingerprint(s: AgentSnapshot): string {
  const body = JSON.stringify([s.url.replace(/#.*$/, ""), s.steps, s.errors, s.nodes.map((n) => [n.label, n.question, n.value, n.checked, n.text])]);
  return createHash("sha1").update(body).digest("hex").slice(0, 16);
}

export function actionSignature(actions: AgentAction[]): string {
  return actions.map((a) => `${a.action}:${a.node}:${(a.value ?? "").slice(0, 40)}`).join("|");
}

/** Final-submit controls are clicked only by the pipeline after its pre-flight check, never by the agent. */
export const FINAL_SUBMIT_RE = /^(submit|send|apply|finish|complete)\b.*(application|now)?$|submit|send application|complete application|apply now$/i;
/** Controls the agent never touches. */
const FORBIDDEN_CLICK_RE = /sign ?in|log ?in|create (an )?account|register|sign ?up|forgot|withdraw|delete|remove|sign ?out|log ?out|linkedin|indeed|google|facebook|apple|cancel|back to (jobs|search)|share|save (for later|job)|refer a friend|cookie|privacy|terms/i;
const NAV_RE = /^(next|continue|next step|save (and|&) continue|continue to (next|step).*|proceed|review|review application|go to review|apply|apply now|apply for this (job|position)|start application|i'?m interested|add( another)?|add (education|experience|work experience))\b/i;

const asked = (n: AgentNode) => cleanQuestion(n.question || n.label || n.text || "");

/** Hard-sensitive or consent items: only a saved answer he typed can fill them; otherwise the application needs him. */
export function isProtectedLabel(label: string): boolean {
  return HARD_SENSITIVE_RE.test(label) || CONSENT_RE.test(label) || /criminal|convict|felon|arrest|disciplinary|terminated|fired/i.test(label);
}

/** A value the saved answers / identity give for this label (exact source of truth for protected items). */
export function knownValue(label: string, request: Pick<ApplyRequest, "answers" | "applicant">): string | null {
  return answerFor(cleanQuestion(label), request.answers, request.applicant).value;
}

function sameAnswer(a: string, b: string): boolean {
  const n = (v: string) => v.toLowerCase().replace(/[^a-z0-9$]+/g, " ").trim();
  const x = n(a);
  const y = n(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const yn = (v: string) => (/^(yes|y|true|i agree|i do|i am|i have)\b/.test(v) ? "yes" : /^(no|n|false|i do not|i am not|i have not|i don t)\b/.test(v) ? "no" : null);
  if (yn(x) && yn(y)) return yn(x) === yn(y);
  return Math.min(x.length, y.length) > 3 && (x.startsWith(y) || y.startsWith(x));
}

/**
 * Whether an action may run. Free-text / choice values are allowed only for questions the LLM may answer (llmEligible),
 * or when they equal the saved answer for that label. Protected labels need the saved answer. Clicks never hit the
 * final submit, sign-in, account or external buttons.
 */
export function guardAction(a: AgentAction, node: AgentNode | undefined, request: Pick<ApplyRequest, "answers" | "applicant" | "resumeFilePath">, opts: { finalPage?: boolean } = {}): { ok: true } | { ok: false; reason: string } {
  if (!node) return { ok: false, reason: `no node ${a.node}` };
  const label = asked(node);
  if (a.action === "click") {
    const text = cleanQuestion(node.text || node.label || "");
    // On the final page "Apply" / "Finish" is the submit button: only the pipeline presses it, after pre-flight.
    if (opts.finalPage && /^(apply|finish|complete|done)\b|submit|send/i.test(text)) return { ok: false, reason: `final submit "${text.slice(0, 40)}" is pressed by the pipeline after pre-flight` };
    if (node.type === "file") return { ok: false, reason: "file input (use upload)" };
    if (/^(radio|checkbox)$/.test(node.type ?? "") || /^(radio|checkbox|switch)$/.test(node.role ?? "")) return guardAction({ ...a, action: "check" }, node, request);
    if (FORBIDDEN_CLICK_RE.test(text)) return { ok: false, reason: `forbidden button "${text.slice(0, 40)}"` };
    if (FINAL_SUBMIT_RE.test(text) && !NAV_RE.test(text)) return { ok: false, reason: `final submit "${text.slice(0, 40)}" is pressed by the pipeline after pre-flight` };
    if (!NAV_RE.test(text) && !/^(yes|no)$/i.test(text) && !node.role?.includes("combobox")) return { ok: false, reason: `not a step button "${text.slice(0, 40)}"` };
    if (/^(yes|no)$/i.test(text)) return guardAction({ action: "check", node: a.node, value: text }, { ...node, label: text }, request);
    return { ok: true };
  }
  if (a.action === "upload") {
    if (node.type !== "file") return { ok: false, reason: "not a file input" };
    if (!request.resumeFilePath) return { ok: false, reason: "no resume file" };
    if (!/resume|cv|curriculum|attach|upload|file/i.test(label) && label) return { ok: false, reason: `file box is not for the resume ("${label.slice(0, 40)}")` };
    return { ok: true };
  }
  if (/password/i.test(`${node.type} ${label}`)) return { ok: false, reason: "password field" };
  // For radios/checkboxes the value is the option, the question is the group.
  const value = a.action === "check" ? cleanQuestion(node.label || a.value || "") : (a.value ?? "").trim();
  if (a.action !== "check" && !value) return { ok: false, reason: "empty value" };
  if (value.length > 1500) return { ok: false, reason: "value too long" };
  const known = knownValue(label, request);
  if (known && sameAnswer(known, value)) return { ok: true };
  if (isProtectedLabel(label) || isProtectedLabel(node.label ?? "")) return { ok: false, reason: `protected question "${label.slice(0, 60)}" (needs your saved answer)` };
  if (known && !sameAnswer(known, value)) return { ok: false, reason: `differs from your saved answer for "${label.slice(0, 50)}"` };
  const kind = a.action === "type" && !node.options?.length ? "text" : "choice";
  if (!llmEligible({ label, kind })) return { ok: false, reason: `not an AI-answerable question "${label.slice(0, 60)}"` };
  return { ok: true };
}

export function parseAgentReply(content: string): AgentReply {
  const text = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    const body = JSON.parse(text) as { actions?: unknown; needs_info?: unknown; done?: unknown; note?: unknown };
    const actions = Array.isArray(body.actions)
      ? body.actions
          .filter((a): a is Record<string, unknown> => typeof a === "object" && a !== null)
          .map((a) => {
            const raw = String(a.action ?? "").toLowerCase().replace("select_dropdown", "select").replace("fill", "type");
            const action = (["type", "select", "check", "click", "upload"].includes(raw) ? raw : "") as AgentAction["action"];
            const node = String(a.node ?? a.node_id ?? a.id ?? "");
            const value = a.value ?? a.text;
            return { action, node, ...(value != null ? { value: String(value) } : {}) };
          })
          .filter((a) => a.action && /^\d+$/.test(a.node))
          .slice(0, 15)
      : [];
    const needsInfo = Array.isArray(body.needs_info) ? body.needs_info.map(String).filter(Boolean).slice(0, 10) : [];
    return { actions, needsInfo, done: body.done === true, note: String(body.note ?? "").slice(0, 200) };
  } catch {
    return { actions: [], needsInfo: [], done: false, note: "bad_json" };
  }
}

const SYSTEM = [
  "You operate a job application web form for one candidate, one step at a time.",
  "You get the page's interactive controls (id, tag, type, role, label, question, options, value, checked, required, invalid), page errors, the candidate's facts, KNOWN ANSWERS and the resume.",
  "Goal: every required control that is empty gets a truthful value, then press the step button (Next / Continue / Review) to reach the final review/submit page.",
  "Rules: use only the candidate facts, KNOWN ANSWERS and resume. Never invent employers, dates, degrees, numbers or tools. KNOWN ANSWERS are exact: use them verbatim for their questions.",
  "Never answer citizenship, nationality, security clearance, export control, criminal history, ID numbers, signatures, consents or EEO items unless a KNOWN ANSWER covers it: list those questions in needs_info instead.",
  "Never press the final Submit / Send application button: when only the final submit remains, reply done:true with no actions. Never sign in, create accounts, or click captchas.",
  "Fix every control listed in errors or marked invalid first. Do not repeat an action that already failed.",
  "If the page shows a job posting with no form yet, click its Apply / Apply for this job / I'm interested button. If the posting is closed or the page is not a job application, reply done:false with no actions and say so in note.",
  "Actions: type {node,value} for text inputs, textareas and comboboxes; select {node,value} for <select> with the exact option text; check {node} on the radio/checkbox option to choose; click {node} for Next/Continue/Add/Apply buttons; upload {node} for the resume file input.",
  'Reply JSON only: {"actions":[{"action":"type","node":"12","value":"..."}],"needs_info":["question text"],"done":false,"note":"short reason"}',
].join(" ");

type ChatFn = (...args: Parameters<typeof defaultChat>) => Promise<ChatResult>;

function candidateFacts(request: ApplyRequest) {
  const facts: Record<string, string> = {};
  if (request.applicant?.name) facts.name = request.applicant.name;
  if (request.applicant?.email) facts.email = request.applicant.email;
  if (request.applicant?.yearsExperience != null) facts.years_experience = String(request.applicant.yearsExperience);
  for (const a of request.answers) {
    const v = a.answer?.trim();
    if (!v || v.length > 300 || /password/i.test(`${a.key} ${a.question}`)) continue;
    if (isProtectedLabel(`${a.key} ${a.question}`)) continue;
    facts[a.question || a.key] = v;
    if (Object.keys(facts).length > 80) break;
  }
  return facts;
}

/** Saved answers for this page's protected / known questions (exact values the model must reuse). */
function knownAnswers(nodes: AgentNode[], request: ApplyRequest) {
  const out: Record<string, string> = {};
  for (const n of nodes) {
    const label = asked(n);
    if (!label || out[label]) continue;
    const v = knownValue(label, request);
    if (v && !/password/i.test(label)) out[label] = v;
  }
  return out;
}


/**
 * One Gemini round over a pruned snapshot: the structured actions it proposes plus the guard verdict for each.
 * Shared by the worker agent and the extension's POST /api/agent/map-fields (the extension executes them in his browser).
 */
export async function agentActions(
  snap: Pick<AgentSnapshot, "url" | "title" | "headings" | "steps" | "errors" | "nodes">,
  state: { empty: string[]; flow: string | null; previous?: { rejected: string[]; failed: string[] } },
  request: Pick<ApplyRequest, "answers" | "applicant" | "resumeFilePath" | "resumeText" | "employer">,
  deps: { chat?: ChatFn; jobDescription?: string } = {},
): Promise<{ ok: true; reply: AgentReply; allowed: AgentAction[]; refused: string[] } | { ok: false; code: string }> {
  const chat = deps.chat ?? defaultChat;
  const payload = {
    page: { url: snap.url, title: snap.title, headings: snap.headings, steps: snap.steps, errors: snap.errors },
    empty_required: state.empty,
    flow: state.flow,
    controls: snap.nodes.slice(0, 140).map((n) => ({ ...n, label: n.label?.slice(0, 120) })),
    previous: state.previous ?? { rejected: [], failed: [] },
  };
  const user = [
    `JOB: ${request.employer}`,
    `CANDIDATE FACTS (JSON): ${JSON.stringify(candidateFacts(request as ApplyRequest))}`,
    `KNOWN ANSWERS (JSON, exact): ${JSON.stringify(knownAnswers(snap.nodes, request as ApplyRequest))}`,
    `RESUME:\n${request.resumeText.slice(0, 7_000)}`,
    deps.jobDescription ? `JOB DESCRIPTION:\n${deps.jobDescription.slice(0, 2_500)}` : "",
    `PAGE (JSON): ${JSON.stringify(payload).slice(0, 24_000)}`,
  ].filter(Boolean).join("\n\n");
  const r = await chat([{ role: "system", content: SYSTEM }, { role: "user", content: user }], { json: true, timeoutMs: 25_000, purpose: "form_agent" }).catch(() => null);
  if (!r || !r.ok) return { ok: false, code: r && !r.ok ? r.code : "error" };
  const reply = parseAgentReply(r.content);
  const byId = new Map(snap.nodes.map((n) => [n.id, n]));
  const allowed: AgentAction[] = [];
  const refused: string[] = [];
  for (const a of reply.actions) {
    const gate = guardAction(a, byId.get(a.node), request, { finalPage: !state.flow });
    if (gate.ok) allowed.push(a);
    else refused.push(`${a.action} ${a.node}: ${gate.reason}`);
  }
  return { ok: true, reply, allowed, refused };
}

async function act(page: Page, a: AgentAction, node: AgentNode, request: ApplyRequest): Promise<string | null> {
  const sel = `[data-ak="${a.node}"]`;
  const loc = page.locator(sel).first();
  const { fillControl } = await import("@/lib/apply/browser");
  try {
    if (a.action === "type" || a.action === "select") {
      await fillControl(page, sel, a.value ?? "", asked(node));
      return null;
    }
    if (a.action === "check") {
      const ok = await loc.check({ force: true, timeout: 4_000 }).then(() => true).catch(() => false);
      if (!ok) await loc.click({ force: true, timeout: 4_000 });
      return null;
    }
    if (a.action === "upload") {
      await loc.setInputFiles(request.resumeFilePath!, { timeout: 8_000 });
      await page.waitForTimeout(2_500);
      return null;
    }
    await loc.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => undefined);
    await loc.click({ timeout: 5_000 }).catch(() => loc.click({ force: true, timeout: 3_000 }));
    return null;
  } catch (error) {
    return error instanceof Error ? error.message.split("\n")[0]!.slice(0, 120) : "action failed";
  }
}

/** Wait (up to `ms`) until the page state differs from `before`. */
async function waitForChange(page: Page, before: string, ms = 6_000): Promise<AgentSnapshot | null> {
  const start = Date.now();
  let snap: AgentSnapshot | null = null;
  while (Date.now() - start < ms) {
    await page.waitForTimeout(500).catch(() => undefined);
    if (page.isClosed()) return null;
    snap = await snapshot(page).catch(() => null);
    if (snap && fingerprint(snap) !== before) {
      await page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
      await page.waitForTimeout(600).catch(() => undefined);
      return snapshot(page).catch(() => snap);
    }
  }
  return snap;
}

const OTP_LABEL_RE = /verification code|security code|one[- ]?time (pass)?code|\botp\b|passcode|confirmation code|enter (the )?(6|six|8|eight)[- ]digit|code (we|that was) (sent|emailed)|enter (the )?code/i;
const OTP_PAGE_RE = /(sent|emailed) (a |an )?(\d+[- ]digit |verification |security |one[- ]time )?(code|passcode)|enter the code|verify your email|check your (email|inbox)/i;
const LINK_PAGE_RE = /(click|follow|use) the (link|button) (we|in the email)|sent (you )?(a|an) (verification|confirmation|activation) (link|email)|verify your email address|confirm your email/i;

/** An emailed-code box on the page (generic, beyond the Greenhouse-specific selectors). */
export function otpNode(s: AgentSnapshot): AgentNode | null {
  const inputs = s.nodes.filter((n) => (n.tag === "input" && (!n.type || /^(text|tel|number)$/.test(n.type))) && !n.value);
  const byLabel = inputs.find((n) => OTP_LABEL_RE.test(n.label ?? ""));
  if (byLabel) return byLabel;
  if (OTP_PAGE_RE.test(s.text) && inputs.length === 1 && !/name|email|phone|city|zip|address/i.test(inputs[0]!.label ?? "")) return inputs[0]!;
  return null;
}

export function waitsForLink(s: AgentSnapshot): boolean {
  return LINK_PAGE_RE.test(s.text) && !s.nodes.some((n) => n.tag === "input" && n.type !== "hidden" && n.type !== "checkbox");
}

export type AgentDeps = {
  chat?: ChatFn;
  maxSteps?: number;
  /** Page 1 was already filled by the deterministic adapter (skip its deterministic pass). */
  startFilled?: boolean;
  /** Plan of the page already filled (its needsYou / missing are respected). */
  plan?: ApplyPlan;
  onEvent?: (text: string) => void;
  jobDescription?: string;
};

export async function runFormAgent(page: Page, request: ApplyRequest, deps: AgentDeps = {}): Promise<AgentOutcome> {
  const browser = await import("@/lib/apply/browser");
  const chat = deps.chat ?? defaultChat;
  const maxSteps = deps.maxSteps ?? Number(process.env.APPLY_AGENT_STEPS || 8);
  const log: string[] = [];
  const filled: AgentOutcome["filled"] = [];
  const note = (t: string) => {
    log.push(t);
    try { deps.onEvent?.(t); } catch { /* logging never breaks the apply */ }
  };
  const seen = new Map<string, number>();
  let unchanged = 0;
  let lastFp = "";
  let lastRejected: string[] = [];
  let lastFailed: string[] = [];
  let deterministicDone = Boolean(deps.startFilled);
  let codeTries = 0;
  const result = (status: AgentOutcome["status"], reason: string, missing: string[] = [], extra: Partial<AgentOutcome> = {}): AgentOutcome => {
    note(`Agent stop: ${status} (${reason})`);
    return { status, steps: step, missing, reason, filled, log, ...extra };
  };
  let step = 0;
  for (step = 1; step <= maxSteps; step += 1) {
    if (page.isClosed()) return result("stuck", "the page closed");
    if (await browser.hasVerificationChallenge(page)) return result("captcha", `captcha on step ${step}`);
    let snap = await snapshot(page).catch(() => null);
    if (!snap) return result("stuck", "could not read the page");
    if (!snap.nodes.length) {
      if (/server error|something went wrong|service unavailable|bad gateway|try again later/i.test(snap.text)) return result("stuck", "the career site showed a server error (temporary)");
      return result("stuck", "no form controls on the page");
    }
    const fp = fingerprint(snap);
    if (fp !== lastFp) {
      if (lastFp) deterministicDone = false;
      unchanged = 0;
    }
    // 1. Emailed code / confirmation link (Gmail reader polls every ~5s for up to ~3 min).
    const otp = otpNode(snap);
    if (otp && request.verification && codeTries < 2) {
      codeTries += 1;
      note(`Step ${step}: the site asks for an emailed code; waiting for it in Gmail`);
      const code = await request.verification.getCode(request.employer);
      if (!code) return result("verification_missed", "no code arrived", [], { verificationKind: "code" });
      await page.locator(`[data-ak="${otp.id}"]`).first().fill(code).catch(() => undefined);
      const go = snap.nodes.find((n) => (n.tag === "button" || n.role === "button" || n.type === "submit") && /verify|continue|submit|confirm|next/i.test(n.text ?? ""));
      if (go) await page.locator(`[data-ak="${go.id}"]`).first().click({ timeout: 5_000 }).catch(() => undefined);
      note(`Step ${step}: entered the emailed code`);
      lastFp = fp;
      await waitForChange(page, fp, 8_000);
      continue;
    }
    if (waitsForLink(snap) && request.verification && codeTries < 2) {
      codeTries += 1;
      note(`Step ${step}: the site asks to confirm an emailed link; waiting for it in Gmail`);
      const link = await request.verification.getLink(request.employer);
      if (!link) return result("verification_missed", "no link arrived", [], { verificationKind: "link" });
      const tab = await page.context().newPage();
      await tab.goto(link, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
      await tab.waitForTimeout(2_000).catch(() => undefined);
      await tab.close().catch(() => undefined);
      await page.reload({ waitUntil: "domcontentloaded" }).catch(() => undefined);
      note(`Step ${step}: opened the emailed confirmation link`);
      lastFp = fp;
      continue;
    }
    // 2. Deterministic fill of a new page (Tier 1 on every step, not just the first page).
    let plan: ApplyPlan | undefined = deps.plan;
    if (!deterministicDone) {
      const questions = (await browser.readQuestions(page, request.source).catch(() => [])).filter((q) => !browser.isNotApplicationField(q.label));
      plan = await browser.planWithLlm(questions, request);
      await browser.fillPlanned(page, plan);
      const shown = await browser.shownAnswers(page, plan).catch(() => []);
      for (const s of shown) if (!filled.some((f) => f.question === s.question)) filled.push(s);
      deterministicDone = true;
      note(`Step ${step}: filled ${shown.length} answer${shown.length === 1 ? "" : "s"} from your saved answers on ${snap.steps[0] ?? "this page"}`);
      snap = (await snapshot(page).catch(() => null)) ?? snap;
    }
    // Resume into an empty resume box on this page.
    const fileBox = snap.nodes.find((n) => n.type === "file" && !n.value && /resume|cv|curriculum/i.test(n.label ?? "resume"));
    if (fileBox && request.resumeFilePath && !request.uploadedResume) {
      const up = await import("@/lib/apply/resume-upload").then((m) => m.uploadResume(page, request.resumeFilePath!)).catch(() => null);
      if (up && up.ok) {
        request.uploadedResume = up.filename;
        filled.push({ question: "Resume", answer: up.filename });
        note(`Step ${step}: uploaded the resume`);
        snap = (await snapshot(page).catch(() => null)) ?? snap;
      }
    }
    // 3. Hard-sensitive required items left for him: stop with needs info (never guessed).
    const protectedMissing = [
      ...(plan?.missing ?? []).filter((m) => isProtectedLabel(m) && !knownValue(m, request)),
      ...(plan?.needsYou ?? []).map((n) => n.question).filter((q) => plan?.missing.includes(q)),
    ];
    if (protectedMissing.length) return result("needs_info", "questions only you can answer", [...new Set(protectedMissing)]);
    const empty = await browser.emptyRequiredFields(page).catch(() => [] as string[]);
    const flow = await browser.flowPosition(page, request.source);
    if (!empty.length && !flow.issue) return result("ready", `final page reached on step ${step}`);
    const fpNow = fingerprint(snap);
    const signature = `${fpNow}#${empty.join("|")}`;
    seen.set(signature, (seen.get(signature) ?? 0) + 1);
    if ((seen.get(signature) ?? 0) > 2) {
      const errors = await browser.formErrors(page).catch(() => "");
      return result("stuck", `validation loop${errors ? `: ${errors}` : ""}`, empty.length ? empty : [flow.issue ?? "Form did not advance"]);
    }
    // 4. Nothing required is empty and a Next button exists: press it without asking the model.
    if (!empty.length && flow.issue && unchanged === 0) {
      const next = snap.nodes.find((n) => (n.tag === "button" || n.role === "button" || n.type === "submit" || n.type === "button" || n.tag === "a") && /^(next|continue|next step|save (and|&) continue|continue to (next|step).*|proceed|review)\b/i.test(cleanQuestion(n.text ?? "")));
      if (next) {
        note(`Step ${step}: pressed "${cleanQuestion(next.text ?? "Next")}"`);
        await page.locator(`[data-ak="${next.id}"]`).first().click({ timeout: 5_000 }).catch(() => undefined);
        lastFp = fpNow;
        const after = await waitForChange(page, fpNow, 8_000);
        if (!after || fingerprint(after) === fpNow) unchanged += 1;
        continue;
      }
    }
    // 5. Ask Gemini for actions on the pruned snapshot.
    const planned = await agentActions(snap, { empty, flow: flow.issue, previous: { rejected: lastRejected, failed: lastFailed } }, request, { chat, jobDescription: deps.jobDescription });
    if (!planned.ok) return result("stuck", `AI unavailable (${planned.code})`, empty.length ? empty : [flow.issue ?? "Form did not advance"]);
    const parsed = planned.reply;
    const needs = parsed.needsInfo.filter((q) => empty.some((e) => cleanQuestion(e).toLowerCase().includes(cleanQuestion(q).toLowerCase().slice(0, 30)) || cleanQuestion(q).toLowerCase().includes(cleanQuestion(e).toLowerCase().slice(0, 30))));
    if (needs.length && !parsed.actions.length) return result("needs_info", "the AI left questions for you", needs);
    if (parsed.done && !parsed.actions.length) {
      if (!empty.length && !flow.issue) return result("ready", "final page reached");
      return result("stuck", `AI says done but ${empty.length ? `${empty.length} required field(s) are empty` : flow.issue}`, empty.length ? empty : [flow.issue ?? "Form did not advance"]);
    }
    if (!parsed.actions.length) return result("stuck", `AI returned no actions (${parsed.note || "no note"})`, empty.length ? empty : [flow.issue ?? "Form did not advance"]);
    const byId = new Map(snap.nodes.map((n) => [n.id, n]));
    lastRejected = [];
    lastFailed = [];
    let ran = 0;
    // Fill first, step buttons last.
    const ordered = [...parsed.actions.filter((a) => a.action !== "click"), ...parsed.actions.filter((a) => a.action === "click")];
    for (const a of ordered) {
      const node = byId.get(a.node);
      const gate = guardAction(a, node, request, { finalPage: !flow.issue });
      if (!gate.ok) {
        lastRejected.push(`${a.action} ${a.node}: ${gate.reason}`);
        continue;
      }
      const err = await act(page, a, node!, request);
      if (err) {
        lastFailed.push(`${a.action} ${a.node}: ${err}`);
        continue;
      }
      ran += 1;
      if (a.action === "upload") request.uploadedResume = request.resumeFilePath?.split("/").pop() ?? "resume";
      if (a.action !== "click") {
        const q = asked(node!);
        const v = a.action === "check" ? cleanQuestion(node!.label ?? "") : a.action === "upload" ? "Resume" : a.value ?? "";
        if (q) filled.push({ question: q, answer: v });
      }
      if (a.action === "click") break; // a step button changes the page; re-read before anything else
    }
    note(`Step ${step}: AI ran ${ran} action${ran === 1 ? "" : "s"}${lastRejected.length ? `, refused ${lastRejected.length} (${lastRejected.slice(0, 2).join("; ")})` : ""}${lastFailed.length ? `, ${lastFailed.length} failed` : ""}`);
    if (!ran) {
      if (needs.length) return result("needs_info", "the AI left questions for you", needs);
      return result("stuck", `no allowed actions (${lastRejected.concat(lastFailed).slice(0, 2).join("; ")})`, empty.length ? empty : [flow.issue ?? "Form did not advance"]);
    }
    lastFp = fpNow;
    const after = await waitForChange(page, fpNow, 6_000);
    if (!after || fingerprint(after) === fpNow) unchanged += 1;
    else unchanged = 0;
    if (unchanged >= 2) {
      const errors = await browser.formErrors(page).catch(() => "");
      return result("stuck", `the page did not change after two rounds${errors ? `: ${errors}` : ""}`, empty.length ? empty : [flow.issue ?? "Form did not advance"]);
    }
  }
  const empty = await browser.emptyRequiredFields(page).catch(() => [] as string[]);
  const flow = await browser.flowPosition(page, request.source);
  if (!empty.length && !flow.issue) return result("ready", "final page reached");
  return result("stuck", `step limit (${maxSteps}) reached`, empty.length ? empty : [flow.issue ?? "Form did not advance"]);
}
