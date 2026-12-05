import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Frame, Page } from "playwright";
import type { AnswerRecord } from "@/lib/domain";
import { DECLINE_RE, matchOption, workAuthOption } from "@/lib/profile/answer-catalog";
import { planForm, type Applicant, type ApplyPlan, type AutoAnswerer, type FormQuestion } from "@/lib/apply/plan";
import { fillMissingWithLlm, type LlmAnswerer, type LlmDraft } from "@/lib/profile/llm-answer";
import { uploadResume, uploadResumeForCertifications } from "@/lib/apply/resume-upload";
import { isNonEnglishForm, NON_ENGLISH_MISSING } from "@/lib/profile/auto-answer";
import { assertApplyHost, type ApplySource } from "@/lib/apply/hosts";
import { blockedResult, challengeResult, isTypedHumanCheck } from "@/lib/apply/challenge";
import { unglueChoiceLabel } from "@/lib/apply/labels";
import { smartRecruitersUrls } from "@/lib/apply/session";

/** Text a career site shows only after a successful submit. Applied is set only when this appears. */
export const CONFIRM_RE =
  /application (has been |was )?(successfully )?(submitted|received|complete)|thank(s| you) for (applying|your application|submitting)|we('ve| have)? received your application|successfully (submitted|applied)|your application (is|was) (in|sent)|application sent/i;

export type VerificationLookup = {
  getCode(employer: string): Promise<string | null>;
  getLink(employer: string): Promise<string | null>;
  /** Needs-you text for a code/link that never came (no secrets). */
  missText?(kind: "code" | "link"): string;
};

/** Skipped (not failed) when an emailed code/link never arrives, so background auto-apply moves on. */
export function verificationMissed(request: ApplyRequest, kind: "code" | "link", screenshotPath: string | null): ApplyResult {
  const reason = request.verification?.missText?.(kind) ?? `Email ${kind === "code" ? "verification code" : "confirmation link"} (Needs you: connect your application Gmail on the Inbox page so Applykar can read it)`;
  return { status: "skipped", missing: [reason], proofNote: reason, screenshotPath };
}

export type ApplyRequest = {
  url: string;
  source: ApplySource;
  employer: string;
  /** Job title (used for a generated cover letter when one is required). */
  jobTitle?: string | null;
  /** Set by the ATS flow once the resume file is accepted on the page (filename). */
  uploadedResume?: string;
  answers: AnswerRecord[];
  resumeText: string;
  resumeFilename?: string | null;
  resumeFilePath?: string | null;
  submit: boolean;
  applicant?: Applicant;
  verification?: VerificationLookup;
  /** Resume-based answers for new questions (see lib/profile/auto-answer). */
  autoAnswer?: AutoAnswerer;
  /** One batched LLM call per form for required questions still unanswered (lib/profile/llm-answer). */
  llmAnswer?: LlmAnswerer;
  /** Called with the LLM answers that were accepted into the form (saved as "auto_llm"). */
  onLlmAccepted?: (answers: LlmDraft[]) => void;
  /** Tier 2 LLM DOM agent (multi-step forms, controls the adapters could not fill). Off when false or APPLY_AGENT=0. */
  agent?: boolean;
  /** Job description excerpt for the agent. */
  jobDescription?: string;
  onAgentEvent?: (text: string) => void;
};

/** Non-English forms are skipped (he applies in English only); planned answers stay unasked. */
const CAPTCHA_MISSING_TEXT = "Needs you: captcha";
export function agentAllowed(request: ApplyRequest): boolean {
  return request.agent !== false && process.env.APPLY_AGENT !== "0" && Boolean(request.llmAnswer || process.env.GEMINI_API_KEY || process.env.AI_GATEWAY_API_KEY);
}

export function nonEnglishResult(): ApplyResult {
  return { status: "skipped", missing: [NON_ENGLISH_MISSING], proofNote: "Skipped: the application form is not in English (Dutch/German/French/Spanish labels). Open the original job link if you want to apply.", screenshotPath: null };
}

/** planForm + the LLM fallback for what is still missing. */
export async function planWithLlm(questions: FormQuestion[], request: ApplyRequest): Promise<ApplyPlan> {
  const plan = planForm(questions, request.answers, request.applicant, request.autoAnswer);
  if (!plan.ready && request.llmAnswer) {
    const accepted = await fillMissingWithLlm(plan, questions, request.llmAnswer).catch(() => [] as LlmDraft[]);
    if (accepted.length) request.onLlmAccepted?.(accepted);
  }
  return plan;
}

export type ApplyResult = {
  status: "applied" | "skipped" | "failed" | "ready" | "blocked";
  /** Answers that were filled into the form (label -> value). */
  answers?: { question: string; answer: string }[];
  missing: string[];
  proofNote: string | null;
  screenshotPath: string | null;
  error?: string;
  /** Questions answered from the resume during this run (to save as "Auto from resume"). */
  auto?: { key: string | null; question: string; answer: string }[];
  /** Full-page confirmation screenshot (JPEG/PNG bytes) captured after a confirmed submit. */
  proofImage?: Buffer | null;
  /** LLM form-agent step log (no answers or secrets). */
  agent?: string[];
};


/** Visible + HTML text across frames, so WAF pages in widgets still classify as blocked. */
async function pageText(page: Page): Promise<string> {
  const parts = [await page.title().catch(() => ""), await page.content().catch(() => "")];
  for (const frame of page.frames()) {
    parts.push(await frame.locator("body").innerText().catch(() => ""));
  }
  return parts.join("\n");
}

const BLOCKED_PAGE_RE =
  /403 error|request could not be satisfied|attention required|cf-error|access denied|sorry, you have been blocked|verification required|slide right to secure|unusual activity from your (device|network)|datadome|just a moment\.\.\.|performing security verification|checking your browser before|security check\s+support id/i;

/**
 * True only when a captcha the person must interact with is actually shown on screen
 * (a reCAPTCHA/hCaptcha checkbox, an image puzzle, a Turnstile "verify you are human" box).
 * Invisible / score-only captchas (reCAPTCHA v3 / Enterprise score, invisible v2, hCaptcha invisible)
 * keep hidden helper frames on the page (visibility:hidden enclave/bframe, off-screen frames):
 * those are NOT a challenge, so the form is submitted normally and only flagged if a puzzle pops up.
 */
export let lastChallenge = "";

/** The frame's <iframe> element (and every ancestor frame) is visible, on screen and big enough to click. */
async function frameShown(frame: Frame, minW = 80, minH = 50): Promise<{ w: number; h: number } | null> {
  let size: { w: number; h: number } | null = null;
  for (let f: Frame | null = frame; f && f.parentFrame(); f = f.parentFrame()) {
    const el = await f.frameElement().catch(() => null);
    if (!el) return null;
    if (!(await el.isVisible().catch(() => false))) return null;
    const shown = await el
      .evaluate((node) => {
        const r = (node as HTMLElement).getBoundingClientRect();
        for (let n: HTMLElement | null = node as HTMLElement; n; n = n.parentElement) {
          const s = getComputedStyle(n);
          if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) < 0.1) return null;
        }
        const doc = (node as HTMLElement).ownerDocument;
        const pageH = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0, window.innerHeight);
        const pageW = Math.max(doc.documentElement.scrollWidth, window.innerWidth);
        const top = r.top + window.scrollY;
        const left = r.left + window.scrollX;
        // Parked off-page (reCAPTCHA keeps its idle bframe at top:-10000px) => not shown.
        if (top + r.height <= 0 || left + r.width <= 0 || top >= pageH || left >= pageW) return null;
        return { w: r.width, h: r.height };
      })
      .catch(() => null);
    if (!shown) return null;
    if (!size) size = shown;
  }
  if (!size || size.w < minW || size.h < minH) return null;
  return size;
}

const CHALLENGE_TEXT_RE =
  /click the \w+ matching|complete the security check|verify you are (a )?human|confirm you are human|i am not a robot|i'm not a robot|place the correct animal|fits the grid pattern|please solve|select all images|slide right to secure/i;

export async function hasVerificationChallenge(page: Page): Promise<boolean> {
  lastChallenge = "";
  for (const frame of page.frames()) {
    const url = frame.url();
    // Hidden helpers only. An invisible captcha's *challenge* frame keeps "size=invisible" in its URL, so that alone never skips a puzzle.
    if (/hcaptcha-enclave|frame=checkbox-invisible/i.test(url)) continue;
    if (/size=invisible/i.test(url) && !/bframe|frame=challenge/i.test(url)) continue;
    const isMain = frame === page.mainFrame();
    const captchaFrame = /challenges\.cloudflare\.com|hcaptcha\.com|recaptcha\/(api2|enterprise)\/(anchor|bframe)/i.test(url);
    if (captchaFrame) {
      const isCheckbox = /anchor|frame=checkbox|turnstile|challenges\.cloudflare/i.test(url);
      const isPuzzle = /bframe|frame=challenge/i.test(url);
      if (!isCheckbox && !isPuzzle) continue;
      const size = await frameShown(frame, 80, isCheckbox ? 50 : 150);
      if (process.env.APPLY_DEBUG_CHALLENGE === "1") {
        const el = await frame.frameElement().catch(() => null);
        const dbg = el ? await el.evaluate((n) => { const r = (n as HTMLElement).getBoundingClientRect(); const st: string[] = []; for (let x: HTMLElement | null = n as HTMLElement; x; x = x.parentElement) { const c = getComputedStyle(x); st.push(`${x.tagName}:${c.visibility}/${c.display}/${c.opacity}`); } return { r: [r.x, r.y, r.width, r.height], st: st.slice(0, 5), sy: window.scrollY }; }).catch((e) => String(e)) : "no element";
        console.log("challenge-debug", url.slice(0, 90), JSON.stringify(size), JSON.stringify(dbg), el ? await el.isVisible().catch(() => "err") : "");
      }
      if (!size) continue;
      lastChallenge = `${(url.match(/hcaptcha|recaptcha|turnstile|cloudflare/i)?.[0] ?? "captcha").toLowerCase()} ${isPuzzle ? "puzzle" : "checkbox"} ${Math.round(size.w)}x${Math.round(size.h)}`;
      return true;
    }
    // Challenge wording only counts when it is in visible text of a frame that is itself shown.
    const text = await frame.locator("body").innerText({ timeout: 1_500 }).catch(() => "");
    if (!CHALLENGE_TEXT_RE.test(text)) continue;
    if (!isMain && !(await frameShown(frame))) continue;
    const line = await frame
      .getByText(CHALLENGE_TEXT_RE)
      .first()
      .isVisible()
      .catch(() => false);
    if (line) {
      lastChallenge = "challenge text";
      return true;
    }
  }
  return false;
}

const readInPage = new Function(readFileSync(fileURLToPath(new URL("./read-questions.js", import.meta.url)), "utf8")) as () => FormQuestion[];
const requiredInPage = new Function(readFileSync(fileURLToPath(new URL("./required-fields.js", import.meta.url)), "utf8")) as () => string[];

export async function readQuestions(page: Page, _source: ApplySource): Promise<FormQuestion[]> {
  const questions = await page.evaluate(readInPage);
  // Custom dropdowns (#54/#55): open each one to learn its options, so answers are matched like a <select>.
  for (const q of questions) {
    if (!q.id.startsWith('[data-applykar-q="c') || q.options.length) continue;
    q.options = await customOptions(page, page.locator(q.id).first());
  }
  return questions.map((question) =>
    question.kind === "choice" && question.options.length
      ? { ...question, label: unglueChoiceLabel(question.label, question.options) || question.label }
      : question,
  );
}

const PLACEHOLDER_RE = /^(select|select one|select an option|select\.\.\.|choose|choose one|choose an option|please select|search|start typing\.*|type here\.*|--+)$/i;

/** Open a custom dropdown, read its option texts, and close it again. */
async function customOptions(page: Page, control: ReturnType<Page["locator"]>): Promise<string[]> {
  await control.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => undefined);
  await control.click({ timeout: 3_000 }).catch(() => undefined);
  const listId = await control.evaluate((node: Element) => node.getAttribute("aria-controls") || node.getAttribute("aria-owns") || "").catch(() => "");
  const items = page.locator(listId ? `[id="${listId}"] [role='option']` : "[role='option']:visible");
  await items.first().waitFor({ timeout: 2_500 }).catch(() => undefined);
  const texts = (await items.allInnerTexts().catch(() => [] as string[])).map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => t && !PLACEHOLDER_RE.test(t));
  await page.keyboard.press("Escape").catch(() => undefined);
  return texts.slice(0, 200);
}

async function isDropdown(page: Page, id: string): Promise<boolean> {
  if (GENERATED_ID.test(id)) return false;
  return controlLocator(page, id)
    .evaluate((node: Element) => node.tagName !== "SELECT" && (node.getAttribute("role") === "combobox" || node.getAttribute("aria-haspopup") === "listbox"), undefined, { timeout: 1_000 })
    .catch(() => false);
}

/**
 * A dropdown showing something other than the planned answer. Custom dropdowns whose options were read up front must
 * show the exact option; search pickers (react-select) show the site's own wording, so only a decline that turned
 * into a real demographic value (#56 "She/her/hers") counts there.
 */
function choiceMismatch(shown: string, answer: { id: string; value: string }): boolean {
  if (!shown) return false;
  if (answer.id.startsWith('[data-applykar-q="c')) return !sameChoice(shown, answer.value);
  return DECLINE_RE.test(answer.value) && !DECLINE_RE.test(shown);
}

function sameChoice(shown: string, value: string): boolean {
  const low = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
  // Any decline wording counts as the same answer ("Prefer not to say" vs "Choose not to disclose").
  if (shown && DECLINE_RE.test(shown) && DECLINE_RE.test(value)) return true;
  const head = low(value.split(",")[0] ?? "");
  // Location pickers rewrite "Austin, Texas, United States" as "Austin, TX": the city is enough.
  return Boolean(shown) && (low(shown) === low(value) || (low(value).length >= 3 && low(shown).includes(low(value))) || (value.includes(",") && head.length >= 3 && low(shown).includes(head)));
}

/** The value a custom dropdown shows ("" while it still shows a placeholder such as "Select"). */
async function shownChoice(control: ReturnType<Page["locator"]>): Promise<string> {
  const text = await control
    .evaluate((node: Element) => {
      const el = node as HTMLInputElement;
      if (el.tagName === "INPUT") {
        let n: Element | null = el.parentElement;
        for (let i = 0; n && i < 5; i += 1, n = n.parentElement) {
          const v = n.querySelector("[class*='single-value' i], [class*='singleValue' i], [class*='selected-value' i], [data-testid*='selected' i]");
          if (v && (v.textContent || "").trim()) return v.textContent || "";
        }
        return el.value || "";
      }
      return (el as HTMLElement).innerText || el.getAttribute("aria-label") || "";
    })
    .catch(() => "");
  const t = text.replace(/\s+/g, " ").trim();
  return PLACEHOLDER_RE.test(t) ? "" : t;
}

function cssEscape(value: string): string {
  return value.replace(/([^a-zA-Z0-9_-])/g, "\\$1");
}

function controlLocator(page: Page, id: string) {
  const sel = id.startsWith("#") || id.startsWith("[") || id.includes(" ") ? id : `#${cssEscape(id)}`;
  // Some UI kits (BambooHR Fabric) reuse the field id on a wrapper; prefer the actual form control.
  if (/^#[^\s,>+~]+$/.test(sel)) return page.locator(`:is(input, textarea, select)${sel}`).or(page.locator(sel)).first();
  return page.locator(sel).first();
}

const GENERATED_ID = /FabricTextField-\d+|fab-select\d+|^#:r[0-9a-z]+:|^#mui-\d+/;

const PHONE_CODE_OPTION = /\+\d{1,4}$/;
const NONE_OPTION = /^(none( of the above)?|n\/?a|not applicable|i have not|i haven'?t)\.?$/i;

/**
 * Index of the option to click in an open picker, or -1. Drops phone-country-code entries ("Norway+47") that other
 * widgets keep in the DOM, picks only in short lists, and maps a "No" answer to "None of the Above" when there is no No.
 */
export function pickComboOption(value: string, texts: string[], label = ""): number {
  const keep = texts.map((t, i) => ({ t, i })).filter(({ t }) => t && (/phone|country|dial|code/i.test(label) || !PHONE_CODE_OPTION.test(t)));
  if (!keep.length || keep.length > 25) return -1;
  const list = keep.map((k) => k.t);
  const auth = workAuthOption(value, label, list);
  if (auth) return keep[list.indexOf(auth)]!.i;
  const pick = matchOption(value, list);
  if (pick && list.includes(pick) && !(/^no\b/i.test(value.trim()) && !/^no\b/i.test(pick) && !NONE_OPTION.test(pick))) return keep[list.indexOf(pick)]!.i;
  if (/^no\.?$/i.test(value.trim())) {
    const none = keep.find((k) => NONE_OPTION.test(k.t));
    if (none) return none.i;
  }
  // An approved auto-agree answer ("I agree") on a plain Yes/No picker is "Yes".
  if (/^(i )?(agree|accept|consent|acknowledge)\b/i.test(value.trim())) {
    const yes = keep.find((k) => /^yes\b/i.test(k.t));
    if (yes && keep.length <= 3) return yes.i;
  }
  return -1;
}

export async function fillControl(page: Page, id: string, value: string, label?: string): Promise<void> {
  if (label && GENERATED_ID.test(id)) {
    // Generated ids change on re-render (BambooHR); go straight to the field by its label.
    const byLabel = page.getByLabel(label.replace(/\s*\*$/, ""), { exact: false }).first();
    const tag = await byLabel.evaluate((node: Element) => node.tagName.toLowerCase(), undefined, { timeout: 1_500 }).catch(() => "");
    if (tag === "input" || tag === "textarea") {
      await byLabel.fill(value, { timeout: 2_000 }).catch(() => undefined);
      if ((await byLabel.inputValue({ timeout: 1_000 }).catch(() => "")) === value) return;
    }
  }
  let control = controlLocator(page, id);
  let tag = await control.evaluate((node: Element) => node.tagName.toLowerCase(), undefined, { timeout: 1_000 }).catch(() => "");
  if (!tag && label) {
    // The id changed on re-render (generated ids): fall back to the field's label.
    const want = label.replace(/[\s*✱]+$/, "").trim();
    const forId = await page
      .evaluate((text) => {
        for (const l of Array.from(document.querySelectorAll("label[for]"))) {
          if ((l.textContent || "").replace(/[\s*✱]+$/, "").replace(/\s+/g, " ").trim() === text) return l.getAttribute("for");
        }
        return null;
      }, want)
      .catch(() => null);
    control = forId ? controlLocator(page, `#${forId}`) : page.getByLabel(want, { exact: false }).first();
    tag = await control.evaluate((node: Element) => node.tagName.toLowerCase(), undefined, { timeout: 1_000 }).catch(() => "");
  }
  if (!tag) return;
  if (tag === "select") {
    const options = await control.evaluate((node: Element) => [...(node as HTMLSelectElement).options].map((o) => o.text.trim()).filter(Boolean)).catch(() => [] as string[]);
    const real = options.filter((o) => !/^[\s\-–—]*(select|choose|please select)\b/i.test(o) && !/^[\s\-–—]+$/.test(o));
    const pick = real.length ? (workAuthOption(value, label ?? "", real) ?? matchOption(value, real)) : null;
    if (process.env.APPLY_DEBUG) console.log(`  select ${id} options=${options.length} real=${real.length} pick=${pick}`);
    if (pick && (await control.selectOption({ label: pick }, { timeout: 2_000 }).then(() => true).catch(() => false))) {
      const toggle = control.locator("xpath=ancestor::*[.//button[@aria-haspopup='listbox']][1]//button[@aria-haspopup='listbox']").first();
      if (!(await toggle.count().catch(() => 0))) return;
      const shown = await toggle.innerText({ timeout: 1_000 }).catch(() => "");
      if (shown.toLowerCase().includes(pick.toLowerCase())) return;
    }
    // Styled pickers (BambooHR Fabric) keep a hidden <select> filled lazily: open the visible toggle and click the option.
    const toggle = control.locator("xpath=ancestor::*[.//button[@aria-haspopup='listbox']][1]//button[@aria-haspopup='listbox']").first();
    if (!(await toggle.count().catch(() => 0))) return;
    // Already showing the answer (e.g. Country preset to United States): re-picking would re-render the form.
    const showing = `${(await toggle.getAttribute("aria-label").catch(() => "")) ?? ""} ${await toggle.innerText({ timeout: 1_000 }).catch(() => "")}`.toLowerCase();
    if (showing.includes(value.toLowerCase())) return;
    await toggle.click({ timeout: 3_000 }).catch(() => undefined);
    const menuId = await toggle.getAttribute("data-menu-id").catch(() => null);
    const optionSel = menuId ? `[id="${menuId}"] [role='option'], [id="${menuId}"] [role='menuitem']` : "[role='option']:visible, [role='menuitem']:visible";
    const items = page.locator(optionSel);
    await items.first().waitFor({ timeout: 3_000 }).catch(() => undefined);
    const texts = (await items.allInnerTexts().catch(() => [] as string[])).map((t) => t.replace(/\s+/g, " ").trim());
    const best = matchOption(value, texts);
    if (process.env.APPLY_DEBUG) console.log(`  toggle menu=${menuId} items=${texts.length} best=${best}`);
    if (best && texts.includes(best)) {
      const item = items.nth(texts.indexOf(best));
      await item.scrollIntoViewIfNeeded({ timeout: 2_000 }).catch(() => undefined);
      await item.click({ timeout: 3_000 }).catch(() => undefined);
      if (process.env.APPLY_DEBUG) console.log(`  toggle now: ${await toggle.getAttribute("aria-label").catch(() => "")}`);
    }
    else await page.keyboard.press("Escape").catch(() => undefined);
    return;
  }
  const combo = await control.evaluate((node: Element) => node.getAttribute("role") === "combobox" || node.hasAttribute("aria-autocomplete") || node.getAttribute("aria-haspopup") === "listbox").catch(() => false);
  if (combo) {
    const isInput = tag === "input";
    // Already showing the answer: leave it. Not for a location search box: typed text (or Rippling's resume parse) is
    // not a picked place, and the form stays invalid until a suggestion ("New Haven, CT, USA") is chosen.
    const placeSearch = isInput && /location|city|address|where .{0,20}(live|located|based)/i.test(label ?? "");
    if (!placeSearch && sameChoice(await shownChoice(control), value)) return;
    if (placeSearch && (await pickPlace(page, control, value))) return;
    // React-select style pickers: open, then choose the matching option from the list.
    await control.click({ timeout: 3_000 }).catch(() => undefined);
    // Only this picker's open list (pages keep other hidden lists, e.g. phone country codes, in the DOM).
    const listId = await control.evaluate((node: Element) => node.getAttribute("aria-controls") || node.getAttribute("aria-owns") || "").catch(() => "");
    const optionSel = listId ? `[id="${listId}"] [role='option']` : "[role='option']:visible";
    const options = page.locator(optionSel);
    await options.first().waitFor({ timeout: 2_500 }).catch(() => undefined);
    const texts = (await options.allInnerTexts().catch(() => [] as string[])).map((t) => t.replace(/\s+/g, " ").trim());
    // Short lists: pick directly (ignoring a phone-code picker's hidden list that leaks in). Long lists are filtered by typing.
    const at = pickComboOption(value, texts, label);
    if (process.env.APPLY_DEBUG) console.log(`  combo ${label}: value=${JSON.stringify(value)} listId=${listId} options=${texts.length} pick=${JSON.stringify(at >= 0 ? texts[at] : null)}`);
    if (at >= 0) {
      await options.nth(at).click({ timeout: 3_000 }).catch(() => undefined);
      return;
    }
    // Read-only pickers (Workable) can't be typed into: Enter would pick whatever is highlighted. Close it instead.
    const readOnly = isInput && (await control.evaluate((node: Element) => (node as HTMLInputElement).readOnly).catch(() => false));
    if (!isInput || readOnly) {
      // Custom div/button dropdown with no matching option: close it, never pick something else.
      await page.keyboard.press("Escape").catch(() => undefined);
      return;
    }
    await control.fill(value).catch(() => undefined);
    const typed = page.locator(optionSel).first();
    // Serverless Chromium + a remote suggestions API (Greenhouse location) can take several seconds: wait longer.
    let listed = await typed.waitFor({ timeout: 6_000 }).then(() => true).catch(() => false);
    // Location autocompletes (Rippling) find nothing for "Austin, Texas, United States": search the city alone.
    if (!listed && value.includes(",")) {
      await control.fill(value.split(",")[0]!.trim()).catch(() => undefined);
      listed = await typed.waitFor({ timeout: 6_000 }).then(() => true).catch(() => false);
    }
    // Some widgets only search on real key presses: clear and type the city key by key.
    if (!listed) {
      const city = value.split(",")[0]!.trim();
      await control.fill("").catch(() => undefined);
      await control.pressSequentially(city, { delay: 70 }).catch(() => undefined);
      listed = await typed.waitFor({ timeout: 8_000 }).then(() => true).catch(() => false);
    }
    if (listed) {
      const after = (await page.locator(optionSel).allInnerTexts().catch(() => [] as string[])).map((t) => t.replace(/\s+/g, " ").trim());
      const best = matchOption(value, after);
      // #56: only a real match. Rippling's pronoun search kept its full list and the first item ("She/her/hers") got picked.
      if (best && after.includes(best)) await page.locator(optionSel).nth(after.indexOf(best!)).click({ timeout: 3_000 }).catch(() => undefined);
      else {
        await page.keyboard.press("Escape").catch(() => undefined);
        await control.fill("").catch(() => undefined);
      }
    } else await control.press("Enter").catch(() => undefined);
    return;
  }
  const dbg = (m: string) => process.env.APPLY_DEBUG && console.log(`  ${id} ${m}`);
  // Hidden duplicate ids (Taleo renders a second, display:none #firstName etc.): use a visible twin, or skip at once
  // instead of waiting out Playwright's fill timeout.
  if (!(await control.isVisible().catch(() => false))) {
    const twin = page.locator(`:is(input, textarea)#${cssEscape(id.replace(/^#/, ""))}`).filter({ visible: true }).first();
    if (!id.includes(" ") && !id.startsWith("[") && (await twin.count().catch(() => 0)) > 0) control = twin;
    else {
      const byLabel = label ? page.getByLabel(label.replace(/\s*\*$/, ""), { exact: false }).filter({ visible: true }).first() : null;
      if (byLabel && (await byLabel.count().catch(() => 0)) > 0 && (await byLabel.fill(value, { timeout: 2_000 }).then(() => true).catch(() => false))) return;
      dbg("hidden; skipped");
      return;
    }
  }
  value = await fieldValue(control, value, label);
  const t1 = Date.now();
  // Mac worker (APPLY_TYPE_DELAY_MS="30-70"): type short text key by key so sites that only react to key events see it.
  const typeDelay = typingDelayMs();
  if (typeDelay && value.length <= 300 && (await typeInto(control, value, typeDelay))) {
    dbg(`typed ${Date.now() - t1}ms`);
    return;
  }
  await control.fill(value).catch((e) => dbg(`fill err ${String(e).slice(0, 200)}`));
  dbg(`fill ${Date.now() - t1}ms`);
  const current = await control.inputValue({ timeout: 2_000 }).catch(() => "");
  if (!sameValue(current, value) && label) {
    // Generated ids (BambooHR "FabricTextField-91") change on re-render; find the field by its label instead.
    const byLabel = page.getByLabel(label.replace(/\s*\*$/, ""), { exact: false }).first();
    if (await byLabel.fill(value, { timeout: 2_000 }).then(() => true).catch(() => false)) {
      if (sameValue(await byLabel.inputValue({ timeout: 1_000 }).catch(() => ""), value)) { dbg("filled by label"); return; }
    }
  }
  if (!sameValue(await control.inputValue({ timeout: 2_000 }).catch(() => ""), value)) {
    dbg(`value mismatch "${current}"`);
    await control.fill("").catch(() => undefined);
    // #41: masked inputs ignore fill(""); select all and delete so typing never appends to a stale value.
    await control.press("ControlOrMeta+a").catch(() => undefined);
    await control.press("Backspace").catch(() => undefined);
    // Type only if this control really has focus. On hidden duplicates (Taleo keeps a second #firstName etc.) focus
    // silently fails and keystrokes would land in whatever field is focused, e.g. "email" + name + phone digits.
    const clicked = await control.click({ timeout: 2_000 }).then(() => true).catch(() => false);
    const focused = clicked && (await control.evaluate((el: Element) => el === document.activeElement).catch(() => false));
    if (focused) await control.pressSequentially(value, { delay: 0, timeout: 4_000 }).catch(() => undefined);
    else {
      dbg("not focusable; skipped typing");
      if (process.env.APPLY_DEBUG) dbg(`html ${(await control.evaluate((el: Element) => (el.parentElement?.parentElement?.outerHTML ?? el.outerHTML).slice(0, 900)).catch(() => ""))}`);
    }
  }
}

/** Per-key typing delay from APPLY_TYPE_DELAY_MS ("30-70" = random in that range, "50" = fixed); 0 when unset. */
export function typingDelayMs(spec = process.env.APPLY_TYPE_DELAY_MS ?? "", rand = Math.random): number {
  const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(spec);
  if (!m) return 0;
  const lo = Number(m[1]);
  const hi = m[2] ? Math.max(lo, Number(m[2])) : lo;
  return Math.round(lo + rand() * (hi - lo));
}

async function typeInto(control: ReturnType<Page["locator"]>, value: string, delay: number): Promise<boolean> {
  const editable = await control.evaluate((el: Element) => (el instanceof HTMLInputElement && !["file", "checkbox", "radio", "hidden"].includes(el.type)) || el instanceof HTMLTextAreaElement).catch(() => false);
  if (!editable) return false;
  await control.fill("").catch(() => undefined);
  const clicked = await control.click({ timeout: 2_000 }).then(() => true).catch(() => false);
  if (!clicked || !(await control.evaluate((el: Element) => el === document.activeElement).catch(() => false))) return false;
  await control.pressSequentially(value, { delay, timeout: value.length * (delay + 30) + 5_000 }).catch(() => undefined);
  return sameValue(await control.inputValue({ timeout: 2_000 }).catch(() => ""), value);
}

const US_STATES: Record<string, string> = { alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY" };

/** Best place suggestion for "New Haven, Connecticut, United States": starts with the city and names the state. */
export function pickPlaceOption(value: string, options: string[]): number {
  const [city = "", state = ""] = value.split(",").map((p) => p.trim());
  const abbr = US_STATES[state.toLowerCase()] ?? (state.length === 2 ? state.toUpperCase() : "");
  const starts = options.map((o, i) => [o, i] as const).filter(([o]) => o.toLowerCase().startsWith(city.toLowerCase()) && city.length > 1);
  const withState = starts.find(([o]) => (state && o.toLowerCase().includes(state.toLowerCase())) || (abbr && new RegExp(`\\b${abbr}\\b`).test(o)));
  return withState ? withState[1] : !state && starts[0] ? starts[0][1] : -1;
}

/** Location search boxes (Rippling, Greenhouse): type the city key by key and click the matching place suggestion. */
async function pickPlace(page: Page, control: ReturnType<Page["locator"]>, value: string): Promise<boolean> {
  const city = value.split(",")[0]!.trim();
  if (!city) return false;
  await control.click({ timeout: 3_000 }).catch(() => undefined);
  await control.fill("").catch(() => undefined);
  await control.pressSequentially(city, { delay: 40 }).catch(() => undefined);
  const opts = page.locator("[role='option']:visible");
  const ok = await opts.filter({ hasText: city }).first().waitFor({ timeout: 8_000 }).then(() => true).catch(() => false);
  if (!ok) return false;
  const texts = (await opts.allInnerTexts().catch(() => [] as string[])).map((t) => t.replace(/\s+/g, " ").trim());
  const at = pickPlaceOption(value, texts);
  if (at < 0) return false;
  return opts.nth(at).click({ timeout: 3_000 }).then(() => true).catch(() => false);
}

/** "$95,000–$120,000 per year (or $65/hr)" -> "95000": the first figure, for fields that only take one number. */
export function singleFigure(value: string): string | null {
  const m = value.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*(k)?\b/i);
  if (!m) return null;
  return String(Math.round(Number(m[1]) * (m[2] ? 1000 : 1)));
}

/** "$95,000–$120,000 per year (or C2C at $65/hr+)" -> "$95,000 - $120,000" (first two annual figures), else null. */
export function salaryRange(value: string): string | null {
  const nums = [...value.replace(/,/g, "").matchAll(/(\d+(?:\.\d+)?)\s*(k)?\b/gi)].map((m) => Math.round(Number(m[1]) * (m[2] ? 1000 : 1))).filter((n) => n >= 10_000);
  const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
  return nums.length >= 2 ? `${usd(nums[0]!)} - ${usd(nums[1]!)}` : null;
}

/** Annual salary-expectation question (not hourly rate, not a yes/no about a posted figure). */
export function isSalaryExpectation(label: string): boolean {
  return /(desired|expected|expectation|target|minimum|requested)\b.{0,40}(compensation|salary|pay)|(salary|compensation|pay) (expectation|requirement|range)|salary\b/i.test(label) && !/hour|\/hr|rate per|explain|describe|why|comment|\$\s?\d/i.test(label);
}

/** Reshape a saved answer for the input it goes into: one figure for numeric fields, ISO dates for date inputs. */
async function fieldValue(control: import("playwright-core").Locator, value: string, label?: string): Promise<string> {
  const numericOnly = Boolean(label && /numer(ical|ic) (answer|value|response)|numbers? only|digits only|whole number/i.test(label));
  // Salary (profile $95k-$120k): numeric fields get "95000", free text gets "$95,000 - $120,000".
  if (label && isSalaryExpectation(label) && /\d/.test(value)) {
    const kind = await control.evaluate((node: Element) => {
      const el = node as HTMLInputElement;
      return `${(el.getAttribute("type") || "").toLowerCase()} ${(el.getAttribute("inputmode") || "").toLowerCase()} ${el.getAttribute("pattern") || ""}`;
    }).catch(() => "");
    const numericInput = numericOnly || /^number\b|numeric|decimal|\\d|\[0-9/.test(kind);
    const out = numericInput ? singleFigure(value) : salaryRange(value) ?? value;
    if (out) return out;
  }
  // #41: a desired hourly pay box gets one figure; "$65 per hour or higher (C2C)" typed into a digit mask becomes "652".
  if (label && /hourly (rate|compensation|pay)|rate per hour|pay rate/i.test(label) && !/explain|describe|why|comment/i.test(label) && /\d/.test(value) && /[a-z]/i.test(value.replace(/\b(k|usd)\b/gi, ""))) {
    const one = singleFigure(value);
    if (one) return one;
  }
  // "A numerical answer is required": one plain number.
  if (numericOnly && /\d/.test(value) && /[^\d]/.test(value.trim())) {
    const one = singleFigure(value);
    if (one) return one;
  }
  const info = await control
    .evaluate((node: Element) => {
      const el = node as HTMLInputElement;
      return { intl: Boolean(el.closest(".PhoneInput, [class*='PhoneInput'], .iti, .intl-tel-input, [class*='phone-input' i], [class*='PhoneNumber' i]")) || /phone/i.test(`${el.name || ""} ${el.id || ""}`) && Boolean(el.parentElement?.parentElement?.querySelector("select, [class*='country' i], [class*='flag' i]")), type: (el.getAttribute("type") || "").toLowerCase(), mode: (el.getAttribute("inputmode") || "").toLowerCase(), pattern: el.getAttribute("pattern") || "", name: `${el.name || ""} ${el.id || ""}` };
    })
    .catch(() => null);
  if (!info) return value;
  // #39: international phone widgets read a bare 10-digit number as "+20 …" (Egypt). Give the US code explicitly.
  if (info.intl && (info.type === "tel" || /phone/i.test(info.name)) && !value.trim().startsWith("+")) {
    const d = value.replace(/\D/g, "");
    if (d.length === 10) return `+1 ${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`;
    if (d.length === 11 && d.startsWith("1")) return `+1 ${d.slice(1, 4)} ${d.slice(4, 7)} ${d.slice(7)}`;
  }
  if (info.type === "date") {
    const d = /immediate|asap|now/i.test(value) ? new Date(Date.now() + 14 * 86_400_000) : /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.test(value) ? new Date(value) : null;
    if (d && !Number.isNaN(d.getTime())) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  const numeric = info.type === "number" || /numeric|decimal/.test(info.mode) || /^\[?\\?d|^\[0-9/.test(info.pattern) || /salary|compensation|cSalary/i.test(info.name);
  if (numeric && (value.match(/\d[\d,.]*/g) ?? []).length > 1) return singleFigure(value) ?? value;
  return value;
}

/** Field shows our value, allowing site formatting (phone "347-736-5812" for "3477365812", spacing, case). */
export function sameValue(current: string, value: string): boolean {
  if (current === value) return true;
  const digits = (v: string) => v.replace(/\D/g, "");
  if (/^[\d\s()+.-]{7,}$/.test(value) && digits(value).length >= 7) {
    const a = digits(current), b = digits(value);
    return a === b || a === `1${b}` || b === `1${a}`;
  }
  return current.replace(/\s+/g, " ").trim().toLowerCase() === value.replace(/\s+/g, " ").trim().toLowerCase();
}

export const ACCOUNT_MISSING = "Needs you: account sign-in";

/** "Email this job to a friend/colleague" style widgets that sit on listing pages. Never fill these. */
export function isNotApplicationField(label: string): boolean {
  return /(friend|colleague)[’']?s?\s+(e-?mail|name|address)|your friend|e-?mail (a |this )?(job )?to (a )?(friend|colleague)|send (this )?job to/i.test(label);
}

export function closedPage(text: string): boolean {
  return /couldn'?t find anything here|no longer (available|accepting|open)|job you are looking for (is|was|has)|(posting|job|position) (has been |was )?(closed|filled|removed)|page not found|\b404\b|cannot be viewed at this time|(has either been |been )deleted or is no longer available/i.test(text);
}

/** Visible password prompt = account wall. Clicks a guest option when offered. */
async function accountWall(page: Page): Promise<"none" | "guest" | "login"> {
  const pw = page.locator("input[type='password']:visible");
  if ((await pw.count().catch(() => 0)) === 0) return "none";
  const guestRe = /continue as (a )?guest|apply as (a )?guest|guest (apply|application)|apply without (an )?account/i;
  const guest = page.getByRole("checkbox", { name: guestRe }).or(page.getByRole("radio", { name: guestRe })).or(page.getByRole("button", { name: guestRe })).or(page.getByRole("link", { name: guestRe })).or(page.locator("input[type='button'], input[type='submit'], label").filter({ hasText: guestRe })).first();
  let target = guest;
  if ((await guest.count().catch(() => 0)) === 0) {
    const byValue = page.locator("input[type='button'][value*='guest' i], input[type='submit'][value*='guest' i], input[type='radio'][value*='guest' i]").first();
    if ((await byValue.count().catch(() => 0)) === 0) return "login";
    target = byValue;
  }
  await target.click({ timeout: 5_000 }).catch(() => undefined);
  await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(1_500).catch(() => undefined);
  // A guest radio may need a Continue/Next click.
  if ((await page.locator("input[type='password']:visible").count().catch(() => 0)) > 0) {
    const next = page.getByRole("button", { name: /^(continue|next|get started)$/i }).first();
    if (await next.count().catch(() => 0)) {
      await next.click({ timeout: 5_000 }).catch(() => undefined);
      await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
      await page.waitForTimeout(1_500).catch(() => undefined);
    }
  }
  // Still asking for a new password? Taleo keeps the password fields optional on guest; only fail if nothing changed.
  return "guest";
}

/** Labels of visible required controls that are still empty. Covers react-select comboboxes via their required dummy input. */
/** Whether this is the final page of the application. Taleo is never final before its last "Page N of N". */
export async function flowPosition(page: Page, source: string): Promise<{ issue: string | null }> {
  const text = (await Promise.all(page.frames().map((f) => f.locator("body").innerText().catch(() => "")))).join("\n");
  const steps = [...text.matchAll(/\b(?:page|step)\s+(\d+)\s+of\s+(\d+)\b/gi)].map((m) => [Number(m[1]), Number(m[2])] as const).filter(([a, b]) => b > 1 && a >= 1 && a <= b);
  const behind = steps.find(([a, b]) => a < b);
  if (source === "taleo" && (behind || !steps.length)) {
    return { issue: behind ? `Taleo steps ${behind[0] + 1}-${behind[1]} (Needs you: Applykar fills step ${behind[0]} only)` : "Taleo later steps (Needs you: Applykar cannot confirm this is the final step)" };
  }
  const next = page.locator("button:visible, input[type='submit']:visible, input[type='button']:visible, a[role='button']:visible, [role='button']:visible").filter({ hasText: /^\s*(next|continue|next step|save (and|&) continue|continue to (next|step).*|proceed)\s*(›|»|→|>)?\s*$/i });
  const nextValue = page.locator("input[type='submit']:visible, input[type='button']:visible").and(page.locator("[value='Next' i], [value='Continue' i], [value='Save and Continue' i]"));
  const hasNext = (await next.count().catch(() => 0)) + (await nextValue.count().catch(() => 0)) > 0;
  const submit = await findSubmitButton(page).catch(() => null);
  if (hasNext && !(submit && SUBMIT_TEXT.test(((await submit.innerText().catch(() => "")) || (await submit.inputValue().catch(() => "")) || "").replace(/\s+/g, " ").trim()))) {
    return { issue: "More pages after this one (Needs you: Applykar filled this page only; the form shows Next/Continue, not Submit)" };
  }
  if (behind) return { issue: `Steps ${behind[0] + 1}-${behind[1]} not filled (Needs you: Applykar filled step ${behind[0]} of ${behind[1]})` };
  if (!submit) return { issue: "No Submit button on this page (Needs you: Applykar cannot confirm this is the final page)" };
  return { issue: null };
}

export async function emptyRequiredFields(page: Page): Promise<string[]> {
  if (process.env.APPLY_DEBUG) page.on("console", (m) => { if (m.text().includes(" <- ")) console.log(`[required] ${m.text()}`); });
  return page.evaluate(requiredInPage as unknown as (debug: boolean) => string[], Boolean(process.env.APPLY_DEBUG));
}

export async function applyOnPage(page: Page, request: ApplyRequest, options?: { skipNavigation?: boolean }): Promise<ApplyResult> {
  assertApplyHost(request.url, request.source);
  if (request.source === "amazon" && !options?.skipNavigation) {
    const { applyAmazon } = await import("@/lib/apply/amazon-flow");
    return applyAmazon(page, request);
  }
  if (request.source === "workday" || request.source === "icims") {
    const flows = await import("@/lib/apply/ats-flows");
    return request.source === "workday" ? flows.applyWorkday(page, request) : flows.applyIcims(page, request);
  }
  const T0 = Date.now();
  const mark = (m: string) => process.env.APPLY_DEBUG && console.log(`@${Date.now() - T0}ms ${m}`);
  if (!options?.skipNavigation) {
    const targets = request.source === "smartrecruiters" ? smartRecruitersUrls(request.url) : [request.url];
    let opened = false;
    for (const target of targets) {
      const resp = await page.goto(target, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => null);
      const body = await pageText(page);
      const blocked = (resp && resp.status() === 403) || BLOCKED_PAGE_RE.test(body);
      if (blocked) continue;
      opened = true;
      break;
    }
    if (!opened && request.source === "smartrecruiters") {
      return blockedResult(null, "The career site blocked the application form (CloudFront or WAF). Status: blocked. Open the original job link to apply.");
    }
    await page.locator("form label, form input").first().waitFor({ timeout: 12_000 }).catch(() => undefined);
    // React boards (Greenhouse, Ashby) re-render after hydration and wipe anything typed earlier.
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
    await page.waitForTimeout(300).catch(() => undefined);
    // SmartRecruiters / Workable / BambooHR often show a posting first; open the apply form.
    const preview = (await readQuestions(page, request.source)).filter((q) => !isNotApplicationField(q.label));
    const hasIdentity = preview.some((question) => /email|first name|full name|^name\b/i.test(question.label));
    if (!hasIdentity) {
      const clickables = page.locator("a, button, [role='button'], input[type='button'], input[type='submit']");
      const specific = clickables.filter({ hasText: /interested|get started|continue as (a )?guest|apply as (a )?guest|apply now|apply for this job|apply for this position|apply to (this )?(position|job|role)|start application|^apply$/i }).first();
      // Bare "Apply" buttons with padded text (SuccessFactors) only when no specific apply control exists.
      const apply = (await specific.count().catch(() => 0)) ? specific : clickables.filter({ hasText: /^\s*apply\s*$/i }).filter({ visible: true }).first();
      if (await apply.count()) {
        // Stay in this tab so Cloudflare / session cookies from the posting page are kept.
        await page.evaluate(() => document.querySelectorAll("a[target]").forEach((a) => a.setAttribute("target", "_self")));
        await apply.click({ force: true }).catch(() => undefined);
        // Done as soon as an identity field shows up (some boards change URL, some open the form in place).
        await page
          .locator("input[type='email'], input[name*='email' i], input[id*='email' i], input[name*='first' i], input[id*='firstName' i], input[type='password']")
          .first()
          .waitFor({ state: "visible", timeout: 20_000 })
          .catch(() => undefined);
        await page.waitForTimeout(500).catch(() => undefined);
      }
    }
  }
  // ATS fingerprint by DOM: a company page that embeds a supported ATS form in an iframe is followed to the form's host.
  if (!options?.skipNavigation) {
    const { detectAts } = await import("@/lib/apply/detect");
    const det = await detectAts(page).catch(() => null);
    if (det?.via === "dom") request.onAgentEvent?.(`ATS detected by page signature: ${det.source} (${det.signature})`);
    if (det?.embedUrl && det.source === request.source) {
      try {
        assertApplyHost(det.embedUrl, request.source);
        await page.goto(det.embedUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
        await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
      } catch { /* stay on the page */ }
    }
  }
  mark("form ready");
  // Account walls (Taleo register step, SuccessFactors sign-in): take guest apply when offered, else stop fast.
  const wall = await accountWall(page);
  if (wall === "login") {
    return {
      status: "skipped",
      missing: [ACCOUNT_MISSING],
      proofNote: "Needs you: account. The career site wants you to sign in or create an account before applying, and offers no guest option. Applykar does not create accounts for you. Open the job link to apply.",
      screenshotPath: null,
      error: "The career site requires an account sign-in before the application form.",
    };
  }
  // On the guest path the account password boxes stay on the page but are not needed.
  const questions = (await readQuestions(page, request.source)).filter((q) => !isNotApplicationField(q.label) && !(wall === "guest" && /password/i.test(q.label)));
  if (questions.length > 0 && (request.source === "successfactors" || request.source === "taleo") && !questions.some((q) => /e-?mail|first name|full name|last name|^name\b|your name/i.test(q.label))) {
    const text = await pageText(page);
    if (closedPage(text)) return { status: "failed", missing: [], proofNote: null, screenshotPath: null, error: "This job posting is closed or was removed by the employer." };
    return { status: "failed", missing: [], proofNote: null, screenshotPath: null, error: `No application form was found (the page only had: ${questions.slice(0, 3).map((q) => q.label.slice(0, 40)).join("; ")}).` };
  }
  mark(`read ${questions.length} questions`);
  if (questions.some((q) => isTypedHumanCheck(q.label))) {
    return challengeResult(null, "The form asks you to type a phrase to prove you are a person. Applykar will not auto-fill or bypass it.");
  }
  if (questions.length === 0) {
    const text = await pageText(page);
    const blocked = BLOCKED_PAGE_RE.test(text);
    const closed = closedPage(text);
    if (closed) return { status: "failed", missing: [], proofNote: null, screenshotPath: null, error: "This job posting is closed or was removed by the employer." };
    if (blocked) return blockedResult(null, "The career site blocked the application form (CloudFront or WAF). Status: blocked. Open the original job link to apply.");
    // Custom portals: let the DOM agent find the form (Apply / Start application) and walk it.
    if (agentAllowed(request)) {
      const { runFormAgent } = await import("@/lib/apply/form-agent");
      const out = await runFormAgent(page, request, { startFilled: false, maxSteps: 6, onEvent: request.onAgentEvent, jobDescription: request.jobDescription });
      if (out.status === "captcha") return { ...challengeResult(null, "The form shows a captcha. Applykar will not bypass it.", out.filled), agent: out.log };
      if (out.status === "verification_missed") return { ...verificationMissed(request, out.verificationKind ?? "code", null), agent: out.log };
      if (out.status === "ready" && out.filled.length >= 2) {
        if (!request.submit) return { status: "ready", missing: [], proofNote: "Form filled by the form agent. Submit is off.", screenshotPath: null, answers: out.filled, agent: out.log };
        return submitAndConfirm(page, request, out.filled, async () => undefined, null, out.log);
      }
      if (out.status === "needs_info") return { status: "skipped", missing: out.missing, proofNote: `Needs you: ${out.missing.join("; ")}`, screenshotPath: null, answers: out.filled, agent: out.log };
      return { status: "failed", missing: [], proofNote: null, screenshotPath: null, error: `No application form was found (form agent: ${out.reason}).`, agent: out.log };
    }
    return { status: "failed", missing: [], proofNote: null, screenshotPath: null, error: closed ? "This job posting is closed or was removed by the employer." : "No application form was found." };
  }
  if (isNonEnglishForm(questions.filter((q) => q.kind !== "file").map((q) => q.label))) return nonEnglishResult();
  const plan = await planWithLlm(questions, request);
  const shotDir = path.join(os.tmpdir(), "applykar", "proofs");
  await mkdir(shotDir, { recursive: true });
  const shotFile = path.join(shotDir, `${Date.now()}-${request.source}.png`);
  const screenshotPath = process.env.APPLY_PROOF === "1" ? shotFile : null;
  // Keep the last good buffer in memory (and on disk) so a late tab close (BambooHR) does not lose the proof.
  // Prefer a viewport shot: fullPage often hangs or times out on long BambooHR forms.
  let proof: Buffer | null = null;
  const snap = async () => {
    if (process.env.APPLY_PROOF !== "1" || page.isClosed()) return;
    const save = async (buf: Buffer | null | undefined) => {
      if (!buf?.length) return false;
      proof = buf;
      await writeFile(shotFile, buf);
      return true;
    };
    try {
      if (await save(await page.screenshot({ fullPage: false, timeout: 5_000 }))) return;
    } catch { /* try the next strategy */ }
    try {
      if (await save(await page.screenshot({ fullPage: true, timeout: 5_000 }))) return;
    } catch { /* try the next strategy */ }
    try {
      await save(await page.locator("form, body").first().screenshot({ timeout: 3_000 }));
    } catch {
      /* the site may have closed the tab */
    }
  };
  await snap();
  const shoot = async () => {
    await snap();
  };
  // Resume upload with a real completion check (lib/apply/resume-upload). A rejected / unconfirmed upload fails the
  // application with the site's message instead of submitting without a resume.
  let resumeDone: string | null = null;
  const uploadResumeStep = async (): Promise<ApplyResult | null> => {
    if (!request.resumeFilePath) return null;
    const outcome = await uploadResume(page, request.resumeFilePath, { debug: Boolean(process.env.APPLY_DEBUG) }).catch((e: unknown) => ({ ok: false as const, error: `Resume upload error: ${e instanceof Error ? e.message.slice(0, 160) : "unknown"}` }));
    if (!outcome) return null;
    if (!outcome.ok) {
      await shoot();
      return { status: "failed", missing: ["Resume"], proofNote: outcome.error, screenshotPath, error: outcome.error };
    }
    resumeDone = outcome.filename;
    request.uploadedResume = outcome.filename;
    return null;
  };
  // Rippling parses the uploaded resume and rewrites name/email/phone: upload first, then type our answers over it.
  if (request.source === "rippling" && request.resumeFilePath && (await page.locator("input[type='file']").count().catch(() => 0)) > 0) {
    const up = await uploadResumeStep();
    if (up) return up;
  }
  await fillPlanned(page, plan, snap, mark);
  await snap();
  mark("filled");
  const filled = await shownAnswers(page, plan);
  if (request.resumeFilePath && !resumeDone && (await page.locator("input[type='file']").count()) > 0) {
    const up = await uploadResumeStep();
    if (up) return up;
    if (resumeDone) filled.push({ question: "Resume", answer: resumeDone });
    // A required "list your certifications and upload a copy" file box: attach the resume that lists them.
    if (resumeDone && /certifications?\b/i.test(request.resumeText)) {
      const n = await uploadResumeForCertifications(page, request.resumeFilePath).catch(() => 0);
      if (n) filled.push({ question: "Certifications (resume attached)", answer: resumeDone });
    }
  } else if (!resumeDone && !request.resumeFilePath && plan.resume && request.resumeText.trim()) {
    const directory = path.join(os.tmpdir(), "applykar", "resumes");
    await mkdir(directory, { recursive: true });
    const filename = request.resumeFilename?.replace(/[^\w.-]+/g, "-") || "resume.txt";
    const resumePath = path.join(directory, filename.endsWith(".txt") || filename.endsWith(".pdf") || filename.endsWith(".docx") ? filename : `${filename}.txt`);
    if (resumePath.endsWith(".txt")) await writeFile(resumePath, request.resumeText);
    const file = page.locator("input[type='file']").first();
    if ((await file.count()) > 0 && resumePath.endsWith(".txt")) await file.setInputFiles(resumePath);
  }
  if (resumeDone && !filled.some((f) => f.question === "Resume")) filled.push({ question: "Resume", answer: resumeDone });
  // A required "Cover letter" file box (Rippling keeps Apply disabled without it): attach a short generated letter.
  if (request.applicant?.name) {
    const { uploadRequiredCoverLetter } = await import("@/lib/apply/cover-letter");
    const cover = await uploadRequiredCoverLetter(page, { name: request.applicant.name, email: request.applicant.email, title: request.jobTitle, company: request.employer, years: request.applicant.yearsExperience }).catch(() => null);
    if (cover) filled.push({ question: "Cover letter", answer: cover });
  }
  mark("resume");
  // Tier 2: LLM DOM agent for multi-step forms and controls the adapters could not fill (never for hard-sensitive items).
  let agentLog: string[] | undefined;
  if (agentAllowed(request)) {
    const empty0 = await emptyRequiredFields(page).catch(() => [] as string[]);
    const flow0 = await flowPosition(page, request.source);
    const { isProtectedLabel, knownValue, runFormAgent } = await import("@/lib/apply/form-agent");
    const hard = [...plan.missing.filter((m) => isProtectedLabel(m) && !knownValue(m, request)), ...(plan.needsYou ?? []).map((n) => n.question).filter((q) => plan.missing.includes(q))];
    const multi = Boolean(flow0.issue) && !/No Submit button/i.test(flow0.issue ?? "");
    if (!hard.length && !plan.missing.includes(CAPTCHA_MISSING_TEXT) && (multi || empty0.length)) {
      const out = await runFormAgent(page, request, { startFilled: true, plan, onEvent: request.onAgentEvent, jobDescription: request.jobDescription });
      agentLog = out.log;
      for (const f of out.filled) if (!filled.some((x) => x.question === f.question)) filled.push(f);
      if (out.status === "captcha") {
        await shoot();
        return { ...challengeResult(screenshotPath, `The form shows a captcha (${lastChallenge || "agent"}). Applykar will not bypass it.`, filled), agent: agentLog };
      }
      if (out.status === "verification_missed") return { ...verificationMissed(request, out.verificationKind ?? "code", screenshotPath), agent: agentLog };
      if (out.status === "ready") {
        plan.missing = [];
        plan.ready = true;
      } else {
        plan.missing = [...new Set(out.missing.length ? out.missing : plan.missing)];
        plan.ready = false;
        if (out.status === "stuck") plan.missing.push(`Form agent stopped: ${out.reason}`.slice(0, 200));
      }
    }
  }
  // Never report ready while a required control (text, select, combobox, radio group, checkbox) is still empty.
  const emptyRequired = await emptyRequiredFields(page).catch(() => [] as string[]);
  const already = new Set(plan.missing.map((m) => m.toLowerCase().replace(/[\s*:]+$/g, "").trim()));
  for (const label of emptyRequired) {
    const key = label.toLowerCase().replace(/[\s*:]+$/g, "").trim();
    if (already.has(key) || [...already].some((m) => m && (m.includes(key) || key.includes(m)))) continue;
    already.add(key);
    plan.missing.push(label);
  }
  if (emptyRequired.length && plan.ready) plan.ready = false;
  // Final-page check: ready only on the last page of the flow (a Submit is visible and no Next/Continue).
  const flow = await flowPosition(page, request.source);
  if (flow.issue) {
    plan.missing.push(flow.issue);
    plan.ready = false;
  }
  if (!plan.ready || !request.submit) {
    await shoot();
    const note = !plan.ready
      ? `Filled known answers. Did not submit. Unanswered: ${plan.missing.join("; ")}${plan.needsYou?.length ? `. Needs you: ${plan.needsYou.map((n) => `${n.question.slice(0, 80)} (${n.reason})`).join("; ")}` : ""}`
      : `Form filled from saved answers. Submit is off.${plan.needsYou?.length ? ` Left for you: ${plan.needsYou.map((n) => `${n.question.slice(0, 80)} (${n.reason})`).join("; ")}` : ""}`;
    return { status: plan.ready ? "ready" : "skipped", missing: plan.missing, proofNote: note, screenshotPath, answers: filled, agent: agentLog };
  }
  return submitAndConfirm(page, request, filled, shoot, screenshotPath, agentLog);
}

/** Text that proves the application went through: a thank-you message or an application/reference id. */
export const APP_ID_RE = /\b(application|reference|confirmation|candidate)\s*(id|number|no\.?|#)\s*[:#]?\s*[A-Z0-9][A-Z0-9-]{3,}/i;
export function confirmed(text: string): boolean {
  return CONFIRM_RE.test(text) || APP_ID_RE.test(text);
}

/** Full-page JPEG of the confirmation screen (viewport when the page is very long). Never throws. */
export async function confirmationShot(page: Page): Promise<Buffer | null> {
  if (page.isClosed()) return null;
  try {
    const full = await page.screenshot({ fullPage: true, type: "jpeg", quality: 60, timeout: 10_000 });
    if (full.length <= 1_200_000) return full;
  } catch { /* fall back to the viewport */ }
  return page.screenshot({ fullPage: false, type: "jpeg", quality: 60, timeout: 6_000 }).catch(() => null);
}

/** Pre-flight passed: captcha check, Submit, emailed code/link, confirmation + proof. */
export async function submitAndConfirm(
  page: Page,
  request: ApplyRequest,
  filled: { question: string; answer: string }[],
  shoot: () => Promise<void>,
  screenshotPath: string | null,
  agentLog?: string[],
): Promise<ApplyResult> {
  if (await hasVerificationChallenge(page)) {
    await shoot();
    return challengeResult(screenshotPath, `The form shows a captcha before submit (${lastChallenge}). Applykar will not bypass it.`, filled);
  }
  await dismissOverlays(page);
  const submitBtn = await findSubmitButton(page);
  if (!submitBtn) {
    await shoot();
    return { status: "failed", missing: [], proofNote: null, screenshotPath, error: "Could not find the form's submit button.", answers: filled };
  }
  await submitBtn.scrollIntoViewIfNeeded({ timeout: 3_000 }).catch(() => undefined);
  if (process.env.APPLY_TRIAL === "1") {
    // Test mode: prove the button is clickable without submitting.
    const ok = await submitBtn.click({ trial: true, timeout: 5_000 }).then(() => true).catch((e: Error) => e.message.split("\n")[0]);
    return { status: ok === true ? "ready" : "failed", missing: [], proofNote: `trial click: ${ok === true ? "clickable" : ok}`, screenshotPath, answers: filled };
  }
  // A submit button the site keeps disabled (Rippling: aria-disabled until every required answer is valid) can't be
  // clicked; say what is still empty instead of timing out (which used to be retried as a "temporary problem").
  const disabled = async () => submitBtn.evaluate((el) => (el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true" || el.getAttribute("data-disabled") === "true").catch(() => false);
  if (await disabled()) {
    await page.waitForTimeout(3_000);
    if (await disabled()) {
      await shoot();
      const empty = await emptyRequiredFields(page).catch(() => [] as string[]);
      const errs = await formErrors(page).catch(() => "");
      const missing = empty.length ? empty.slice(0, 10) : [`Submit button stays disabled${errs ? `: ${errs.slice(0, 160)}` : " (a required answer is missing or invalid)"}`];
      return { status: "skipped", missing, proofNote: `Filled known answers. Did not submit: the site keeps the Submit button disabled. Unanswered: ${missing.join("; ")}`, screenshotPath, answers: filled };
    }
  }
  await submitBtn.click({ timeout: 8_000 }).catch(async () => {
    // A late cookie bar or sticky footer can cover the button: clear overlays and retry once.
    await dismissOverlays(page);
    await submitBtn.click({ timeout: 8_000 });
  });
  await waitForOutcome(page, submitBtn);
  // Greenhouse emails an 8-character security code into split boxes (security-input-0..7).
  const splitCode = page.locator("input[id^='security-input-']");
  if ((await splitCode.count()) > 0 && request.verification) {
    const code = await request.verification.getCode(request.employer);
    if (!code) {
      await shoot();
      return verificationMissed(request, "code", screenshotPath);
    }
    const submitCode = async () => {
      await page.locator("button[type='submit'], input[type='submit'], button:has-text('Submit application')").first().click();
      await page.waitForFunction((re) => new RegExp(re, "i").test(document.body?.innerText ?? ""), CONFIRM_RE.source, { timeout: 15_000 }).catch(() => undefined);
    };
    await typeSplitCode(page, splitCode, code);
    await submitCode();
    // A box that dropped a character gives "Incorrect security code" although the code is right: retype it once, key by key.
    if (!CONFIRM_RE.test(await page.locator("body").innerText().catch(() => "")) && (await splitCode.count()) > 0 && /incorrect security code/i.test(await page.locator("body").innerText().catch(() => ""))) {
      await typeSplitCode(page, splitCode, code, true);
      await submitCode();
    }
  }
  const codeField = page.locator("input[name='code'], #verification_code, input[autocomplete='one-time-code']").first();
  if ((await codeField.count()) > 0 && request.verification) {
    let code: string | null = null;
    code = await request.verification.getCode(request.employer);
    if (!code) {
      await shoot();
      return verificationMissed(request, "code", screenshotPath);
    }
    await codeField.fill(code);
    await page.locator("button[type='submit'], input[type='submit']").first().click();
    await page.waitForFunction((re) => new RegExp(re, "i").test(document.body?.innerText ?? ""), CONFIRM_RE.source, { timeout: 15_000 }).catch(() => undefined);
  }
  // Generic emailed code / confirmation link after submit (any ATS): Gmail reader polls ~5s for up to ~3 min.
  if (request.verification && !confirmed(await page.locator("body").innerText().catch(() => ""))) {
    const { snapshot, otpNode, waitsForLink } = await import("@/lib/apply/form-agent");
    const snap = await snapshot(page).catch(() => null);
    const otp = snap ? otpNode(snap) : null;
    if (snap && otp) {
      const code = await request.verification.getCode(request.employer);
      if (!code) {
        await shoot();
        return { ...verificationMissed(request, "code", screenshotPath), agent: agentLog };
      }
      await page.locator(`[data-ak="${otp.id}"]`).first().fill(code).catch(() => undefined);
      const go = snap.nodes.find((n) => (n.tag === "button" || n.role === "button" || n.type === "submit") && /verify|continue|submit|confirm|next/i.test(n.text ?? ""));
      if (go) await page.locator(`[data-ak="${go.id}"]`).first().click({ timeout: 5_000 }).catch(() => undefined);
      await page.waitForFunction((re) => new RegExp(re, "i").test(document.body?.innerText ?? ""), CONFIRM_RE.source, { timeout: 15_000 }).catch(() => undefined);
    } else if (snap && waitsForLink(snap)) {
      const link = await request.verification.getLink(request.employer);
      if (!link) {
        await shoot();
        return { ...verificationMissed(request, "link", screenshotPath), agent: agentLog };
      }
      const tab = await page.context().newPage();
      await tab.goto(link, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => undefined);
      await tab.waitForTimeout(2_000).catch(() => undefined);
      const tabText = await tab.locator("body").innerText().catch(() => "");
      await tab.close().catch(() => undefined);
      if (confirmed(tabText)) {
        return { status: "applied", missing: [], proofNote: tabText.slice(0, 500), screenshotPath, answers: filled, proofImage: await confirmationShot(page), agent: agentLog };
      }
    }
  }
  const after = await page.locator("body").innerText();
  await shoot();
  if (confirmed(after)) {
    return { status: "applied", missing: [], proofNote: after.slice(0, 500), screenshotPath, answers: filled, proofImage: await confirmationShot(page), agent: agentLog };
  }
  if (await hasVerificationChallenge(page)) {
    return challengeResult(screenshotPath, `The site showed a captcha after Submit was clicked (${lastChallenge}). Applykar will not bypass it.`, filled);
  }
  const problems = await formErrors(page);
  return {
    status: "failed",
    missing: [],
    proofNote: after.slice(0, 500),
    screenshotPath,
    error: problems ? `The site did not accept the form: ${problems}` : "No confirmation appeared after submit.",
    answers: filled,
    agent: agentLog,
  };
}

/** Types / picks every planned answer, then a second pass for anything a re-render cleared. Mutates plan on mismatches. */
export async function fillPlanned(page: Page, plan: ApplyPlan, snap: () => Promise<void> = async () => undefined, mark: (m: string) => unknown = () => undefined): Promise<void> {
  // Country first: changing it re-renders (and clears) the state/province picker on many forms.
  const isCountry = (label: string) => /^\s*country\b(?!.*(citizen|code))/i.test(label);
  const ordered = [...plan.answers.filter((a) => isCountry(a.label)), ...plan.answers.filter((a) => !isCountry(a.label))];
  for (const answer of ordered) {
    mark(`answer ${answer.kind} ${answer.label.slice(0, 30)}`);
    if (process.env.APPLY_DEBUG && answer.kind === "choice") console.log(`  choice ${answer.label.slice(0, 40)} -> ${JSON.stringify(answer.value.slice(0, 60))} id=${answer.id}`);
    if (answer.kind === "choice" && answer.id.startsWith('[data-applykar-q="y')) {
      // Yes/No button group (Ashby): click the matching button and check it reports pressed.
      const buttons = page.locator(`${answer.id} > button[aria-pressed]`);
      const n = await buttons.count().catch(() => 0);
      for (let i = 0; i < n; i += 1) {
        const b = buttons.nth(i);
        const t = ((await b.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
        if (t.toLowerCase() !== answer.value.toLowerCase()) continue;
        if ((await b.getAttribute("aria-pressed").catch(() => null)) !== "true") await b.click({ timeout: 5_000 }).catch(() => b.click({ force: true, timeout: 3_000 }).catch(() => undefined));
        break;
      }
      await snap();
      continue;
    }
    if (answer.kind === "choice" && answer.id.startsWith('[data-applykar-q="r')) {
      // ARIA radio group without native inputs (Rippling "Strong No / No / Yes / Strong Yes").
      const radios = page.locator(`${answer.id} [role='radio']`);
      const n = await radios.count().catch(() => 0);
      for (let i = 0; i < n; i += 1) {
        const r = radios.nth(i);
        const t = ((await r.getAttribute("aria-label").catch(() => null)) || (await r.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
        if (t.toLowerCase() !== answer.value.toLowerCase()) continue;
        await r.click({ timeout: 5_000 }).catch(() => r.click({ force: true, timeout: 3_000 }).catch(() => undefined));
        break;
      }
      await snap();
      continue;
    }
    if (answer.kind === "choice") {
      const inputs = page.locator(answer.id);
      const count = await inputs.count();
      for (let index = 0; index < count; index += 1) {
        const input = inputs.nth(index);
        // One round-trip per option (a missing <label for> must not wait for the default timeout).
        const optionLabel = await input
          .evaluate((node: Element) => {
            const el = node as HTMLInputElement;
            const forLabel = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent : null;
            // Lever/Recruitee wrap the radio in its label (no id); fall back to the wrapping label, then the value.
            // Breezy: <input type=checkbox><span>Yes</span> with no label and value "on".
            const sibling = el.nextElementSibling && !el.nextElementSibling.querySelector("input") ? el.nextElementSibling.textContent : null;
            if (forLabel || el.closest("label") || sibling) return forLabel || el.closest("label")?.textContent || sibling || "";
            // Rippling: no <label>; the option text sits in a wrapper holding only this control (read-questions.js does the same).
            let own = "";
            let wrap: Element | null = null;
            for (let up = el.parentElement, d = 0; up && d < 4 && up.querySelectorAll("input[type='radio'], input[type='checkbox']").length === 1; up = up.parentElement, d += 1) {
              const t = (up.textContent || "").trim();
              if (t && t.length < 200) { own = t; wrap = up; }
            }
            if (wrap) wrap.setAttribute("data-applykar-opt", "1");
            return own || el.value || "";
          }, undefined, { timeout: 1_500 })
          .catch(() => "");
        const forLabel = optionLabel;
        const wrapped = "";
        const optionText = (forLabel || wrapped).replace(/SVGs not supported by this browser\.?/gi, " ").replace(/\s+/g, " ").trim();
        if (optionText.toLowerCase() === answer.value.toLowerCase()) {
          // Workable: the native box is opacity 0 inside a role=checkbox div; React only listens to that div (#47).
          const aria = input.locator("xpath=ancestor::*[@role='checkbox' or @role='radio'][1]");
          if (await aria.count().catch(() => 0)) {
            if ((await aria.getAttribute("aria-checked").catch(() => null)) !== "true") await aria.click({ timeout: 5_000 }).catch(() => aria.click({ force: true, timeout: 3_000 }).catch(() => undefined));
            if ((await aria.getAttribute("aria-checked").catch(() => null)) === "true") break;
          }
          const ok = await input.check({ force: true, timeout: 5_000 }).then(() => true).catch(() => false);
          // Custom-styled boxes (Ashby) sometimes reject a direct check; click the visible label instead.
          if (!ok) await input.evaluate((node: Element) => (node.closest("label") as HTMLElement | null)?.click()).catch(() => undefined);
          // Rippling: the native radio is aria-hidden; click the option's own wrapper (its text) instead.
          if (!(await input.isChecked({ timeout: 1_000 }).catch(() => true))) {
            const wrap = input.locator("xpath=ancestor::*[@data-applykar-opt='1'][1]");
            if (await wrap.count().catch(() => 0)) await wrap.click({ timeout: 3_000 }).catch(() => wrap.click({ force: true, timeout: 2_000 }).catch(() => undefined));
          }
          // Recruitee: the native box is hidden and labelled by a sibling div (aria-labelledby); only that div toggles it.
          if (!(await input.isChecked({ timeout: 1_000 }).catch(() => true))) {
            const labelledBy = await input.getAttribute("aria-labelledby", { timeout: 1_000 }).catch(() => null);
            const target = labelledBy ? page.locator(`[id="${labelledBy.split(/\s+/)[0]!.replace(/"/g, "")}"]`).first() : null;
            if (target && (await target.count().catch(() => 0))) await target.click({ position: { x: 8, y: 8 }, timeout: 3_000 }).catch(() => target.click({ force: true, timeout: 2_000 }).catch(() => undefined));
          }
          break;
        }
      }
      await snap();
      continue;
    }
    const tf = Date.now();
    await fillControl(page, answer.id, answer.value, answer.label);
    if (process.env.APPLY_DEBUG) console.log(`fill ${answer.label.slice(0, 40)} ${Date.now() - tf}ms`);
    await snap();
  }
  mark("second pass");
  // Second pass: anything a late re-render cleared gets typed again.
  const mismatched: string[] = [];
  await page.waitForTimeout(400).catch(() => undefined);
  for (const answer of plan.answers) {
    if (answer.kind === "choice") continue;
    // #56: a dropdown must show the planned answer; a different value (e.g. "She/her/hers") is not ours.
    if (await isDropdown(page, answer.id)) {
      const shown = await shownChoice(controlLocator(page, answer.id));
      if (choiceMismatch(shown, answer)) mismatched.push(`${answer.label} (site shows "${shown.slice(0, 30)}", not "${answer.value.slice(0, 30)}")`);
      continue;
    }
    const control = GENERATED_ID.test(answer.id) ? page.getByLabel(answer.label.replace(/\s*\*$/, ""), { exact: false }).first() : controlLocator(page, answer.id);
    const tag = await control.evaluate((node: Element) => node.tagName.toLowerCase(), undefined, { timeout: 1_500 }).catch(() => "");
    if (!tag || tag === "select") continue;
    if (await control.evaluate((node: Element) => node.getAttribute("role") === "combobox").catch(() => false)) continue;
    const current = await control.inputValue().catch(() => answer.value);
    if (!current.trim()) await fillControl(page, answer.id, answer.value, answer.label);
    // A value the site rewrote into something else (Breezy salary "95000120000265") is not "ready".
    const shown = await control.inputValue().catch(() => answer.value);
    const digits = (v: string) => v.replace(/\D/g, "");
    const smashed = shown.trim() && !sameValue(shown, answer.value) && (answer.value.match(/\d[\d,.]*/g) ?? []).length > 1 && digits(shown) === digits(answer.value);
    if (smashed) mismatched.push(`${answer.label} (site shows "${shown.slice(0, 30)}")`);
  }
  if (mismatched.length) {
    plan.missing.push(...mismatched);
    plan.ready = false;
  }
}

/** The planned answers the page really shows (hidden or unfillable fields are not "filled"). */
export async function shownAnswers(page: Page, plan: ApplyPlan): Promise<{ question: string; answer: string }[]> {
  // Count only what the page really shows: hidden or unfillable text fields are not "filled".
  const filled: { question: string; answer: string }[] = [];
  for (const answer of plan.answers) {
    if (answer.kind === "choice" && answer.id.startsWith('[data-applykar-q="y')) {
      if ((await page.locator(`${answer.id} > button[aria-pressed='true']`).count().catch(() => 0)) === 0) continue;
    } else if (answer.kind === "choice" && answer.id.startsWith('[data-applykar-q="r')) {
      if ((await page.locator(`${answer.id} [role='radio'][aria-checked='true']`).count().catch(() => 0)) === 0) continue;
    } else if (answer.kind !== "choice" && (await isDropdown(page, answer.id))) {
      // Only what the dropdown really shows (#56: the log said "Prefer not to say" while the site showed another value).
      const shown = await shownChoice(controlLocator(page, answer.id));
      if (!shown || choiceMismatch(shown, answer)) continue;
    } else if (answer.kind !== "choice") {
      const control = GENERATED_ID.test(answer.id) ? page.getByLabel(answer.label.replace(/\s*\*$/, ""), { exact: false }).first() : controlLocator(page, answer.id);
      const visibleTwin = page.locator(`:is(input, textarea)#${cssEscape(answer.id.replace(/^#/, ""))}`).filter({ visible: true }).first();
      const shown = await (await visibleTwin.count().catch(() => 0) ? visibleTwin : control).inputValue({ timeout: 1_000 }).catch(() => null);
      if (shown !== null ? !shown.trim() : !(await control.isVisible().catch(() => false))) continue;
    }
    filled.push({ question: answer.label, answer: answer.value });
  }
  return filled;
}

/** Put an emailed security code into the split boxes and read it back; `slow` types key by key from the first box. */
async function typeSplitCode(page: Page, boxes: ReturnType<Page["locator"]>, code: string, slow = false) {
  const count = await boxes.count();
  const readBack = async () => {
    let value = "";
    for (let index = 0; index < count; index += 1) value += (await boxes.nth(index).inputValue().catch(() => "")) || "";
    return value;
  };
  if (!slow) {
    for (let index = 0; index < count && index < code.length; index += 1) await boxes.nth(index).fill(code[index]);
    if ((await readBack()) === code.slice(0, count)) return;
  }
  for (let index = 0; index < count; index += 1) await boxes.nth(index).fill("").catch(() => undefined);
  await boxes.first().click().catch(() => undefined);
  for (const ch of code.slice(0, count)) await page.keyboard.type(ch, { delay: 60 });
  await page.waitForTimeout(250);
}

/**
 * After Submit: poll until the site confirms, asks for a code, shows a captcha, or the button is idle
 * again with an error on the page. Uploads + invisible captcha checks can keep the button busy for a while.
 */
async function waitForOutcome(page: Page, submitBtn: ReturnType<Page["locator"]>) {
  const start = Date.now();
  const ERR = /is required|required field|too long|too short|is invalid|not valid|please (enter|select|provide|fill|complete|upload)|something went wrong|try again/i;
  while (Date.now() - start < 60_000) {
    await page.waitForTimeout(700);
    const text = await page.locator("body").innerText({ timeout: 2_000 }).catch(() => "");
    if (CONFIRM_RE.test(text)) return;
    if ((await page.locator("input[id^='security-input-'], input[name='code'], #verification_code").count().catch(() => 0)) > 0) return;
    if (page.isClosed()) return;
    if (Date.now() - start > 3_000 && (await hasVerificationChallenge(page))) return;
    const busy = await submitBtn
      .evaluate((el) => (el as HTMLButtonElement).disabled || el.getAttribute("aria-busy") === "true" || el.getAttribute("aria-disabled") === "true" || !!el.querySelector("[class*='spin' i], [class*='load' i], [role='progressbar']"))
      .catch(() => false);
    if (!busy && Date.now() - start > 6_000 && ERR.test(text)) return;
    if (!busy && Date.now() - start > 25_000) return;
  }
}

export const SUBMIT_TEXT = /^(submit( your)?( application)?|send( application)?|apply( now)?|complete application|finish)$/i;

/** The visible submit control: a text-matched button first, else a visible type=submit. */
export async function findSubmitButton(page: Page) {
  // JazzHR's submit is <a class="btn" id="resumator-submit-resume">Submit Application</a>.
  const buttons = page.locator("button:visible, input[type='submit']:visible, [role='button']:visible, a.btn:visible, a[id*='submit' i]:visible, a[class*='button' i]:visible");
  const count = Math.min(await buttons.count(), 80);
  let typed: number | null = null;
  for (let i = count - 1; i >= 0; i -= 1) {
    const info = await buttons
      .nth(i)
      .evaluate((el) => ({ text: ((el as HTMLInputElement).value || el.textContent || "").replace(/\s+/g, " ").trim(), type: el.getAttribute("type") }))
      .catch(() => null);
    if (!info) continue;
    if (SUBMIT_TEXT.test(info.text)) return buttons.nth(i);
    if (info.type === "submit" && typed === null && !/search|subscribe|sign in|log ?in|allow|reject|accept|cookie/i.test(info.text)) typed = i;
  }
  return typed === null ? null : buttons.nth(typed);
}

/** Close cookie bars and similar overlays that sit on top of the submit button. */
export async function dismissOverlays(page: Page) {
  const choice = page.locator("button:visible, a[role='button']:visible").filter({ hasText: /^(decline all|reject all|accept all|accept( cookies)?|got it|i agree|ok)$/i });
  const n = Math.min(await choice.count().catch(() => 0), 3);
  for (let i = 0; i < n; i += 1) await choice.first().click({ timeout: 1_500 }).catch(() => undefined);
}

/** Short text describing visible validation errors after a rejected submit. */
export async function formErrors(page: Page): Promise<string> {
  const text = await page
    .evaluate(() => {
      const out = new Set<string>();
      const nodes = document.querySelectorAll("[aria-invalid='true'], [role='alert'], .error, .error-message, [class*='error' i], [class*='invalid' i]");
      nodes.forEach((el) => {
        const node = el as HTMLElement;
        if (!node.offsetParent) return;
        if (node.matches("input, select, textarea")) {
          const id = node.id;
          const label = (id && document.querySelector(`label[for='${id}']`)?.textContent) || node.getAttribute("aria-label") || node.getAttribute("name") || "";
          if (label.trim()) out.add(`${label.replace(/\s+/g, " ").trim().slice(0, 60)} needs a value`);
          return;
        }
        const t = (node.innerText || "").replace(/\s+/g, " ").trim();
        if (t && t.length < 140) out.add(t);
      });
      const lines = (document.body?.innerText ?? "").split("\n").map((l) => l.trim());
      for (const l of lines) if (l.length < 120 && /is required|too long|too short|is invalid|not valid|please (enter|select|provide|make|fill|complete|upload)/i.test(l)) out.add(l);
      return [...out].slice(0, 4).join("; ");
    })
    .catch(() => "");
  return text;
}
