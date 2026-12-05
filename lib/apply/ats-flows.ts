import os from "node:os";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "playwright";
import { planForm, savedValue, type FormQuestion } from "@/lib/apply/plan";
import { isWorkdaySignInFailure, workdaySignInPasswords } from "@/lib/apply/workday-auth";
import { ruleAnswer } from "@/lib/profile/rules";
import { matchOption } from "@/lib/profile/answer-catalog";
import { hasVerificationChallenge, lastChallenge, nonEnglishResult, planWithLlm, verificationMissed, type ApplyRequest, type ApplyResult } from "@/lib/apply/browser";
import { isNonEnglishForm } from "@/lib/profile/auto-answer";
import { acceptLlmAnswer, llmEligible, type LlmDraft } from "@/lib/profile/llm-answer";
import { blockedResult, challengeResult } from "@/lib/apply/challenge";
import { parseResumeText } from "@/lib/resume/parse-text";

/** Proof screenshots are off by default (they cost seconds per step); APPLY_PROOF=1 turns them back on for debugging. */
async function shot(page: Page, source: string): Promise<string | null> {
  if (process.env.APPLY_PROOF !== "1") return null;
  const dir = path.join(os.tmpdir(), "applykar", "proofs");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${source}.png`);
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

const clean = (text: string) => text.replace(/[*✱]/g, "").replace(/\s+/g, " ").trim();

async function dismissWorkdayNotices(page: Page) {
  const selectors = [
    "#onetrust-accept-btn-handler",
    "#onetrust-reject-all-handler",
    ".onetrust-close-btn-handler",
    "[data-automation-id='legalNoticeAcceptButton']",
    "[data-automation-id='cookieAcceptButton']",
    "[data-automation-id='wd-popup-close']",
  ];
  for (const sel of selectors) {
    const btn = page.locator(sel).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(400);
    }
  }
  const named = page.getByRole("button", { name: /accept all cookies|accept cookies|accept all|^accept$|^agree$|^i agree$|^got it$|^allow all$|^ok$|^close$|^decline$/i }).first();
  if (await named.isVisible().catch(() => false)) await named.click({ force: true }).catch(() => undefined);
}

async function checkByLabel(scope: { locator: Page["locator"] }, checkbox: Locator) {
  const clickLabel = async () => {
    const id = await checkbox.getAttribute("id").catch(() => null);
    if (id) {
      const label = scope.locator(`label[for="${id}"]`).first();
      if ((await label.count()) > 0) {
        await label.click({ force: true }).catch(() => undefined);
        return;
      }
    }
    await checkbox
      .evaluate((el: HTMLInputElement) => {
        const label = el.closest("label") || (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null);
        if (label instanceof HTMLElement) label.click();
        else {
          el.checked = true;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }
      })
      .catch(() => undefined);
  };
  if ((await checkbox.count()) === 0) return;
  if (await checkbox.isVisible().catch(() => false)) {
    const ok = await checkbox.check({ force: true }).then(() => true).catch(() => false);
    if (!ok) await clickLabel();
    return;
  }
  await clickLabel();
}


async function workdayAuthFields(page: Page, email: string, password: string) {
  const dialog = page.getByRole("dialog").or(page.locator("[aria-modal='true']")).first();
  const scope = (await dialog.isVisible().catch(() => false)) ? dialog : page;
  await scope.locator("[data-automation-id='email']").first().fill(email);
  await scope.locator("[data-automation-id='password']").first().fill(password);
  const verify = scope.locator("[data-automation-id='verifyPassword']").first();
  if (await verify.isVisible().catch(() => false)) await verify.fill(password);
  const consent = scope.locator("[data-automation-id='createAccountCheckbox']").first();
  if (await consent.isVisible().catch(() => false)) await consent.check({ force: true });
  // Prefer the form's own submit (the page header also has a "Sign In" button that opens a dialog).
  const own = scope.locator("[data-automation-id='createAccountSubmitButton'], [data-automation-id='signInSubmitButton']").filter({ visible: true }).first();
  const submit = (await own.count()) > 0
    ? own
    : (await verify.isVisible().catch(() => false))
      ? scope.getByRole("button", { name: /^create account$/i }).first()
      : scope.getByRole("button", { name: /^sign in$/i }).last();
  await submit.click({ force: true });
  await page.locator("[data-automation-id='pageFooterNextButton'], [data-automation-id='bottom-navigation-next-button']").first().waitFor({ timeout: 12_000 }).catch(() => undefined);
  await page.waitForTimeout(1500);
}

type WorkdayField = { container: Locator; automationId: string; label: string; required: boolean };

async function workdayFields(page: Page): Promise<WorkdayField[]> {
  const containers = page.locator("[data-automation-id^='formField-']");
  const count = await containers.count();
  const fields: WorkdayField[] = [];
  for (let i = 0; i < count; i += 1) {
    const container = containers.nth(i);
    if (!(await container.isVisible().catch(() => false))) continue;
    const automationId = (await container.getAttribute("data-automation-id")) ?? "";
    const legend = container.locator("legend").first();
    const labelText =
      ((await legend.count()) > 0 ? await legend.innerText().catch(() => "") : await container.locator("label").first().innerText().catch(() => "")) || "";
    const required = /\*/.test(labelText) || (await container.locator("[aria-required='true'], [required]").count()) > 0;
    fields.push({ container, automationId, label: clean(labelText), required });
  }
  return fields;
}

function workdayValue(field: WorkdayField, request: ApplyRequest): string | null {
  const id = field.automationId.replace("formField-", "");
  if (/extension/i.test(id) || /extension/i.test(field.label)) return null;
  // Work Experience / Education entries are filled from the resume by fillWorkdayHistory.
  if (/^(jobTitle|companyName|location|roleDescription|currentlyWorkHere|startDate|endDate|school|schoolName|degree|fieldOfStudy|gradeAverage|firstYearAttended|lastYearAttended)$/.test(id)) return null;
  const answers = request.answers;
  const name = (savedValue(answers, "legal_name") || request.applicant?.name || "").trim().split(/\s+/);
  if (/^legalName$|^name$/i.test(id)) return null; // child first/last fields own these inputs
  if (/firstName/i.test(id) && !/preferred|middle|last/i.test(id)) return name[0] || null;
  if (/lastName/i.test(id) && !/preferred|first/i.test(id)) return name.length > 1 ? name.slice(1).join(" ") : null;
  switch (id) {
    case "legalName--firstName":
      return name[0] || null;
    case "legalName--lastName":
      return name.length > 1 ? name.slice(1).join(" ") : null;
    case "emailAddress":
    case "email":
      return request.applicant?.email || savedValue(answers, "email");
    case "phoneNumber":
      return savedValue(answers, "phone")?.replace(/^\+?1[\s-]?/, "").replace(/\D/g, "") || null;
    case "phoneType":
      return savedValue(answers, "phone_type") ?? "Mobile";
    case "countryPhoneCode":
    case "country":
    {
      const country = savedValue(answers, "country") ?? (/united states|u\.s\.|usa/i.test(savedValue(answers, "work_authorization") ?? "") ? "United States" : null);
      return country && /^(united states|usa|us|u\.s\.a?\.?)$/i.test(country.trim()) ? "United States of America" : country;
    }
    case "addressLine1":
      return savedValue(answers, "address_line1");
    case "city":
      return savedValue(answers, "city");
    case "addressLine2":
      return savedValue(answers, "address_line2");
    case "legalName--middleName":
      return null;
    case "preferredName--firstName":
      return savedValue(answers, "preferred_name");
    case "countryRegion":
      return savedValue(answers, "state_region");
    case "postalCode":
      return savedValue(answers, "postal_code");
    case "phoneExtension":
    case "phoneNumber--extension":
      return null;
    case "source":
    case "howDidYouHearAboutUs":
    case "referral":
    case "socialNetwork":
      return savedValue(answers, "referral_source");
    case "candidateIsPreviousWorker":
      return savedValue(answers, "previous_worker");
    default: {
      if (/\bgender\b|\bsex\b/i.test(field.label)) return savedValue(answers, "eeo_gender") ?? "Prefer not to say";
      if (/\brace\b|ethnic/i.test(field.label)) return savedValue(answers, "eeo_race") ?? "Prefer not to say";
      if (/veteran/i.test(field.label) || (/military/i.test(field.label) && !/government|civil service|employ/i.test(field.label))) return savedValue(answers, "eeo_veteran") ?? "Prefer not to say";
      if (/disabilit/i.test(field.label)) return savedValue(answers, "eeo_disability"); // never defaulted (#43)
      // Signature / self-ID "Date" boxes take today's date, never a drafted answer.
      if (/^(date|today'?s date|signature date|date signed)\*?$/i.test(field.label.trim())) {
        const now = new Date();
        return `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}/${now.getFullYear()}`;
      }
      // Workday reads these as Yes/No dropdowns without exposing options here: he is an adult.
      if (/\b(under|younger than|less than) (the age of )?18\b|\bif you are a minor\b/i.test(field.label)) return "No";
      if (/(at least|over|older than) (the age of )?18\b|18 (years|yrs)( of age| old)? or older|\b18\+/i.test(field.label)) return "Yes";
      const planned = planForm([{ id, label: field.label, required: field.required, kind: "text", options: [] }], answers, request.applicant, request.autoAnswer);
      if (/salary|compensation|desired pay|expected pay/i.test(field.label) && !/hour|hourly|per hour/i.test(field.label)) {
        const raw = planned.answers[0]?.value ?? savedValue(answers, "salary_expectation") ?? "";
        const match = raw.match(/\$?\s*(\d{2,3}(?:,\d{3})+|\d{4,6})/);
        if (match) return match[1].replace(/,/g, "");
      }
      if (planned.answers[0]?.value) {
        const value = planned.answers[0].value;
        if (/salary|compensation|desired pay|expected pay/i.test(field.label) && !/hour|hourly|per hour/i.test(field.label)) {
          const match = value.match(/\$?\s*(\d{2,3}(?:,\d{3})+|\d{4,6})/);
          if (match) return match[1].replace(/,/g, "");
        }
        // Date boxes only: "In the past three years from today's date, have you…?" is a Yes/No question (#7 NGC).
        if (field.label.length < 90 && !/\?/.test(field.label) && !/^(yes|no)$/i.test(value) && !/birth|dob|of birth|government|civilian|military|federal|previous|prior/i.test(field.label) && /date/i.test(field.label) && /start|available|begin|signature|signed|today/i.test(field.label) && !/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
          const now = new Date();
          return `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}/${now.getFullYear()}`;
        }
        return value;
      }
      if (/hear about|referral|^source$/i.test(field.label)) return savedValue(answers, "referral_source");
      // #43: the CC-305 checkboxes are ticked by fillWorkdaySelfId; re-"filling" them here toggled the box off again.
      if (/please check one of the boxes/i.test(field.label)) return null;
      if (/self-identif/i.test(field.label)) return savedValue(answers, "eeo_disability");
      // #11: "Government Civilian Start Date" and other past-employment dates are never today.
      if (!/birth|dob|of birth|government|civilian|military|federal|previous|prior|employment (start|end)|separation/i.test(field.label) && (/^(date|today'?s date|signature date|date signed)$/i.test(field.label) || /earliest date you can start|date you can start|available (start )?date|start date/i.test(field.label))) {
        const now = new Date();
        const mm = String(now.getMonth() + 1).padStart(2, "0");
        const dd = String(now.getDate()).padStart(2, "0");
        return `${mm}/${dd}/${now.getFullYear()}`;
      }
      return null;
    }
  }
}

/** What an unanswered Workday field looks like to the LLM: a text box, or a choice with its option texts (read once). */
async function workdayFieldShape(page: Page, field: WorkdayField): Promise<{ kind: "text" | "choice"; options: string[] } | null> {
  const c = field.container;
  const labels = async () => (await c.locator("label").allInnerTexts().catch(() => [] as string[])).map((t) => t.trim()).filter((t) => t && t !== field.label);
  if ((await c.locator("input[type='radio']").count().catch(() => 0)) > 0 || (await c.locator("input[type='checkbox']").count().catch(() => 0)) > 1) {
    const options = await labels();
    return options.length ? { kind: "choice", options } : null;
  }
  const select = c.locator("select").first();
  if ((await select.count().catch(() => 0)) > 0) {
    const options = (await select.locator("option").allInnerTexts().catch(() => [] as string[])).map((t) => t.trim()).filter((t) => t && !/^select/i.test(t));
    return options.length ? { kind: "choice", options } : null;
  }
  const button = c.locator("button[aria-haspopup='listbox']").first();
  if ((await button.count().catch(() => 0)) > 0) {
    await button.click({ timeout: 5_000 }).catch(() => undefined);
    const listId = (await button.getAttribute("aria-controls").catch(() => "")) || "";
    const options = page.locator(listId ? `[id="${listId}"] [role='option']` : "[role='listbox']:visible [role='option'], [role='option']:visible");
    await options.first().waitFor({ timeout: 3_000 }).catch(() => undefined);
    for (let i = 0; i < 12 && (await options.count().catch(() => 0)) <= 1; i++) await page.waitForTimeout(250);
    const texts = (await options.allInnerTexts().catch(() => [] as string[])).map((t) => t.trim()).filter((t) => t && !/^select/i.test(t));
    await page.keyboard.press("Escape").catch(() => undefined);
    return texts.length && texts.length <= 60 ? { kind: "choice", options: texts } : null;
  }
  if ((await c.locator("input[type='checkbox']").count().catch(() => 0)) === 1) return null;
  const box = (await c.locator("input:not([type='hidden']):not([type='checkbox']):not([type='radio']), textarea").count().catch(() => 0)) > 0;
  return box ? { kind: "text", options: [] } : null;
}

async function fillWorkdayField(page: Page, field: WorkdayField, value: string): Promise<boolean> {
  const c = field.container;
  const boxes = c.locator("input[type='checkbox']");
  const boxCount = await boxes.count();
  if (boxCount > 1) {
    const labels = (await c.locator("label").allInnerTexts().catch(() => [] as string[])).map((t) => t.trim()).filter(Boolean);
    const pick = matchOption(value, labels);
    if (!pick) return false;
    const option = c.locator("label").filter({ hasText: pick }).first();
    if ((await option.count()) === 0) return false;
    await option.click({ force: true });
    return true;
  }
  if (boxCount === 1 && /^(yes|y|true|i agree|agree|accept|acknowledge|consent)/i.test(value.trim())) {
    const checkbox = boxes.first();
    await checkbox.check({ force: true }).catch(() => undefined);
    if (!(await checkbox.isChecked().catch(() => false))) {
      await c.locator("label").first().click({ force: true }).catch(() => undefined);
    }
    return await checkbox.isChecked();
  }
  const radio = c.locator("input[type='radio']");
  if ((await radio.count()) > 0) {
    const labels = (await c.locator("label").allInnerTexts().catch(() => [] as string[])).map((t) => t.trim()).filter(Boolean);
    const pick = matchOption(value, labels);
    if (!pick) return false;
    const option = c.locator("label").filter({ hasText: pick }).first();
    if ((await option.count()) === 0) return false;
    await option.click({ force: true });
    return true;
  }
  const select = c.locator("select").first();
  if ((await select.count()) > 0) {
    const options = (await select.locator("option").allInnerTexts().catch(() => [] as string[])).map((t) => t.trim()).filter((t) => t && !/^select/i.test(t));
    const pick = matchOption(value, options);
    if (!pick) return false;
    await select.selectOption({ label: pick }).catch(() => undefined);
    const shown = ((await select.inputValue().catch(() => "")) || (await select.locator("option:checked").innerText().catch(() => "")) || "").trim();
    return shown.length > 0 && !/select one|^select$/i.test(shown);
  }
  const button = c.locator("button[aria-haspopup='listbox']").first();
  if ((await button.count()) > 0) {
    await button.click();
    const listId = (await button.getAttribute("aria-controls").catch(() => "")) || "";
    const optionSel = listId ? `[id="${listId}"] [role='option']` : "[role='listbox']:visible [role='option'], [role='option']:visible";
    const options = page.locator(optionSel);
    await options.first().waitFor({ timeout: 3000 }).catch(() => undefined);
    // Lists load lazily on some tenants (only "Select One" at first).
    for (let i = 0; i < 16 && (await options.count().catch(() => 0)) <= 1; i++) await page.waitForTimeout(250);
    const texts = (await options.allInnerTexts().catch(() => [] as string[])).map((t) => t.trim()).filter((t) => t && !/^select/i.test(t));
    if (process.env.APPLY_DEBUG) console.log("wd dropdown", JSON.stringify(value).slice(0, 60), JSON.stringify(texts.slice(0, 8)), JSON.stringify(field.label.slice(-60)));
    const synonyms = /company website|corporate website|job board|jobboard|internet|career site/i.test(value)
      ? ["Corporate Website", "Company Website", "Job Board", "Indeed", "Other Website", "Internet", "Career Site"]
      : [];
    // #32: letter-only lists ("A","B","C") whose meaning is in the question text, e.g. "(C) None of the above".
    const letter = texts.length && texts.every((t) => /^[A-Z]$/i.test(t)) ? new RegExp(`\\(([A-Z])\\)\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").exec(field.label)?.[1] : undefined;
    const pick = (letter && texts.find((t) => t.toUpperCase() === letter.toUpperCase())) ?? matchOption(value, texts) ?? synonyms.find((s) => texts.some((t) => t.toLowerCase() === s.toLowerCase())) ?? value;
    // Exact text first: a substring match for "No" also hit "Yes, and I do not have an NDA" (NGC).
    const esc = String(pick).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exact = options.filter({ hasText: new RegExp(`^\\s*${esc}\\s*$`, letter ? "" : "i") });
    const option = (letter || (await exact.count().catch(() => 0)) > 0 ? exact : options.filter({ hasText: pick })).first();
    if (process.env.APPLY_DEBUG) console.log("wd pick", JSON.stringify(pick), await option.isVisible().catch(() => "err"));
    if (!(await option.isVisible({ timeout: 3000 }).catch(() => false))) {
      await page.keyboard.press("Escape");
      return false;
    }
    const clicked = await option.click({ timeout: 5_000 }).then(() => true).catch(() => option.click({ force: true, timeout: 3_000 }).then(() => true).catch(() => false));
    if (!clicked) {
      // Never leave a list open: the next field's click would time out behind it.
      await page.keyboard.press("Escape").catch(() => undefined);
      return false;
    }
    await page.waitForTimeout(300);
    const shown = ((await button.innerText().catch(() => "")) || "").trim();
    return shown.length > 0 && !/select one|^select$/i.test(shown) && (shown.toLowerCase().includes(String(pick).toLowerCase()) || Boolean(matchOption(String(pick), [shown])));
  }
  const multi = c.locator("[data-automation-id='multiselectInputContainer'] input, input[data-uxi-widget-type='selectinput']").first();
  if ((await multi.count()) > 0 && /hear about|source|referr/i.test(field.label)) {
    // Hierarchical prompt ("How did you hear about us?"): open it and walk down to a leaf.
    await multi.click({ force: true }).catch(() => undefined);
    const PREFS = ["company website", "corporate website", "careers website", "career site", "job board", "linkedin", "indeed", "internet", "online", "website", "other"];
    for (let depth = 0; depth < 3; depth += 1) {
      const opts = page.locator("[data-automation-id='promptOption']:visible, [data-automation-id='promptLeafNode']:visible");
      await opts.first().waitFor({ timeout: 3_000 }).catch(() => undefined);
      const texts = (await opts.allInnerTexts().catch(() => [] as string[])).map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
      if (!texts.length) break;
      const direct = matchOption(value, texts);
      const pref = PREFS.map((p) => texts.find((t) => t.toLowerCase().includes(p))).find(Boolean);
      const pick = direct ?? pref ?? texts[0];
      await opts.nth(texts.indexOf(pick)).click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(700);
      if ((await c.locator("[data-automation-id='selectedItem']").count()) > 0) break;
    }
    await page.keyboard.press("Escape").catch(() => undefined);
    return (await c.locator("[data-automation-id='selectedItem']").count()) > 0;
  }
  if ((await multi.count()) > 0) {
    await multi.fill(value);
    await multi.press("Enter");
    const option = page.locator(`[data-automation-id='promptOption']:has-text("${value}"), [role='option']:has-text("${value}")`).first();
    if (!(await option.isVisible({ timeout: 4000 }).catch(() => false))) return false;
    await option.click();
    return true;
  }
  const input = c.locator("input:not([type='hidden']):not([type='checkbox']):not([type='radio']), textarea").first();
  if ((await input.count()) === 0) return false;
  // Segmented Workday dates (MM / DD / YYYY inputs) report the whole value as "current value is 12/1/2026".
  const dateShown = async () => {
    const m = /current value is (\d{1,2})\/(\d{1,2})\/(\d{4})/i.exec((await c.innerText().catch(() => "")) || "");
    return m ? `${m[1]!.padStart(2, "0")}/${m[2]!.padStart(2, "0")}/${m[3]}` : "";
  };
  // #43: already showing this date (the CC-305 step fills it first): retyping into the month box broke the year (1900).
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(value) && (await dateShown()) === value) return true;
  await input.click({ force: true }).catch(() => undefined);
  await input.press("Control+A").catch(() => undefined);
  await input.press("Backspace").catch(() => undefined);
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
    // Type digits only. Workday's date mask inserts slashes; typing them too produced years like 3826.
    await input.type(value.replace(/\D/g, ""), { delay: 80 }).catch(() => undefined);
    await input.evaluate((el: HTMLInputElement) => el.blur()).catch(() => undefined);
    await page.waitForTimeout(300);
    const shown = ((await input.inputValue().catch(() => "")) || "").replace(/\D/g, "");
    if (shown === value.replace(/\D/g, "") || (await dateShown()) === value) return true;
    const calendar = c.locator("button[aria-label*='calendar' i], button[aria-label*='date' i], [data-automation-id*='datePicker'] button, button").last();
    if ((await calendar.count()) > 0) {
      await calendar.click({ force: true }).catch(() => undefined);
      const today = page.getByRole("button", { name: /^today$/i }).or(page.locator("[data-automation-id*='today' i], [aria-current='date']")).first();
      if (await today.isVisible({ timeout: 2000 }).catch(() => false)) {
        await today.click({ force: true }).catch(() => undefined);
        await page.waitForTimeout(300);
      } else {
        await page.keyboard.press("Escape").catch(() => undefined);
      }
    }
  } else {
    await input.fill(value).catch(() => undefined);
  }
  const again = await input.inputValue().catch(() => "");
  return again === value || Boolean(value && again.replace(/\D/g, "") === value.replace(/\D/g, ""));
}

async function fieldHasValue(field: WorkdayField): Promise<boolean> {
  const c = field.container;
  // Upload fields: done once Workday lists the uploaded file.
  if ((await c.locator("input[type='file']").count()) > 0 || /upload/i.test(field.label)) {
    if ((await c.locator("[data-automation-id*='file-upload-successful'], [data-automation-id='file-upload-item']").count()) > 0) return true;
    return /\.(pdf|docx?)\b/i.test(await c.innerText().catch(() => ""));
  }
  if ((await c.locator("input[type='checkbox']").count()) > 0) return (await c.locator("input[type='checkbox']:checked").count()) > 0;
  if ((await c.locator("input[type='radio']").count()) > 0) return (await c.locator("input[type='radio']:checked").count()) > 0;
  if ((await c.locator("[data-automation-id='selectedItem']").count()) > 0) return true;
  const button = c.locator("button[aria-haspopup='listbox']").first();
  if ((await button.count()) > 0) {
    const text = ((await button.innerText().catch(() => "")) || "").trim();
    return text.length > 0 && !/select one|^select$/i.test(text);
  }
  const input = c.locator("input:not([type='hidden']):not([type='checkbox']), textarea").first();
  if ((await input.count()) > 0) {
    const value = ((await input.inputValue().catch(() => "")) || "").trim();
    if (!value || /^m+$|^y+$|^d+$|^MM\/?YYYY$/i.test(value) || /^current value is MM/i.test(value)) return false;
    return true;
  }
  return false;
}

function monthYear(value?: string): { month: string; year: string } | null {
  if (!value || /present|current|now/i.test(value)) return null;
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const year = value.match(/(19|20)\d{2}/)?.[0];
  if (!year) return null;
  const named = months.findIndex((m) => value.toLowerCase().includes(m));
  const numeric = value.match(/\b(0?[1-9]|1[0-2])[/-](19|20)\d{2}\b/)?.[1] ?? value.match(/(19|20)\d{2}-(0?[1-9]|1[0-2])\b/)?.[2];
  const month = named >= 0 ? String(named + 1) : numeric ?? "1";
  return { month: month.padStart(2, "0"), year };
}

async function typeWorkdayDate(group: Locator, id: string, when: { month: string; year: string }) {
  const box = group.locator(`[data-automation-id='formField-${id}']`).first();
  if ((await box.count()) === 0) return;
  // Workday prefills dates when it parses the uploaded resume; typing again into a filled segment garbles it ("2201").
  const current = ((await box.innerText().catch(() => "")) || "").replace(/\s+/g, " ");
  if (/current value is MM\/?Y/i.test(current)) {
    /* placeholder, not a value */
  } else {
    const m = current.match(/current value is (\d{1,2}\/)?(\d{4})/);
    if (m && m[2] === when.year && (!m[1] || Number(m[1].slice(0, -1)) === Number(when.month))) return;
  }
  const month = box.locator("[data-automation-id='dateSectionMonth-input']").first();
  const year = box.locator("[data-automation-id='dateSectionYear-input']").first();
  // Clear whatever Workday prefilled before typing, then check the segment and retry once.
  const typeSegment = async (seg: Locator, value: string) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      await seg.click({ force: true }).catch(() => undefined);
      await seg.press("Control+A").catch(() => undefined);
      for (let i = 0; i < 4; i++) await seg.press("Backspace").catch(() => undefined);
      await seg.type(value, { delay: 60 }).catch(() => undefined);
      await seg.press("Tab").catch(() => undefined);
      const now = ((await seg.inputValue().catch(() => "")) || (await seg.getAttribute("aria-valuenow").catch(() => "")) || "").replace(/\D/g, "");
      if (!now || Number(now) === Number(value)) return;
    }
  };
  // Segmented month/year first. Never type "MM/YYYY" into a year-only box (education "To" then fails 1900-2100).
  if ((await month.count()) > 0) await typeSegment(month, when.month);
  if ((await year.count()) > 0) return typeSegment(year, when.year);
  const combined = box.locator("input:not([type='hidden']):not([type='checkbox'])").first();
  if ((await combined.count()) === 0) return;
  const meta = `${(await combined.getAttribute("placeholder").catch(() => "")) || ""} ${(await combined.getAttribute("aria-label").catch(() => "")) || ""} ${current}`;
  const shown = ((await combined.inputValue().catch(() => "")) || "").trim();
  const yearOnly = /first year|last year|year attended|dateSectionYear|^yyyy$/i.test(meta) || !/MM\s*\/\s*YYYY|month/i.test(meta);
  if (shown && shown !== "MM/YYYY" && !/^m+\/?y+$/i.test(shown) && (yearOnly ? shown === when.year : shown.includes(when.year))) return;
  if (yearOnly) return typeSegment(combined, when.year);
  await combined.click({ force: true }).catch(() => undefined);
  await combined.fill("").catch(() => undefined);
  await combined.type(`${when.month}/${when.year}`, { delay: 60 }).catch(() => undefined);
  await combined.press("Tab").catch(() => undefined);
}

/** "Master of Science (M.S.), Data Science" -> "MS"; used when a tenant lists degrees as abbreviations. */
export function workdayDegreeAbbr(degree: string): string | null {
  const d = degree.toLowerCase();
  if (/\bmba\b|business administration/.test(d) && /master|mba/.test(d)) return "MBA";
  if (/ph\.?\s?d|doctor of philosophy/.test(d)) return "PHD";
  if (/\bj\.?d\b|juris/.test(d)) return "JD";
  if (/master of science|\bm\.?\s?s\.?(\b|\))|\bmsc\b/.test(d)) return "MS";
  if (/master of arts|\bm\.?\s?a\.?(\b|\))/.test(d)) return "MA";
  if (/bachelor of science|\bb\.?\s?s\.?(\b|\))|\bbsc\b/.test(d)) return "BS";
  if (/bachelor of arts|\bb\.?\s?a\.?(\b|\))/.test(d)) return "BA";
  if (/associate of science/.test(d)) return "AS";
  if (/associate of arts/.test(d)) return "AA";
  return null;
}

async function fillGroupText(group: Locator, id: string, value: string | undefined) {
  if (!value) return;
  const input = group.locator(`[data-automation-id='formField-${id}'] input, [data-automation-id='formField-${id}'] textarea`).first();
  if ((await input.count()) === 0) return;
  if (((await input.inputValue().catch(() => "")) || "").trim()) return;
  await input.fill(value).catch(() => undefined);
}

/**
 * My Experience: add Work Experience and Education entries from the resume (titles, companies and dates verbatim)
 * when the site did not already parse them from the uploaded file.
 */
async function fillWorkdayHistory(page: Page, request: ApplyRequest) {
  const resume = parseResumeText(request.resumeText ?? "");
  if (!resume) return;
  // Workday markup: <div role=group aria-labelledby="Work-Experience-section"> with entries
  // <div role=group aria-labelledby="Work-Experience-1-panel"> and an "Add" / "Add Another" button.
  const sectionOf = (key: string) => page.locator(`[role='group'][aria-labelledby='${key}-section']`).first();
  const groups = (key: string) => page.locator(`[role='group'][aria-labelledby^='${key}-'][aria-labelledby$='-panel']`);
  const addIn = async (key: string) => {
    const add = sectionOf(key)
      .locator("button[data-automation-id='add-button'], button[data-automation-id='addMore']")
      .or(sectionOf(key).getByRole("button", { name: /^(add|add another|add work experience|add education)/i }))
      .last();
    if (!(await add.isVisible().catch(() => false))) return false;
    const before = await groups(key).count();
    await add.click({ force: true }).catch(() => undefined);
    await groups(key).nth(before).waitFor({ timeout: 5_000 }).catch(() => undefined);
    return (await groups(key).count()) > before;
  };

  const groupEmpty = async (group: Locator, ids: string[]) => {
    for (const id of ids) {
      const input = group.locator(`[data-automation-id='formField-${id}'] input, [data-automation-id='formField-${id}'] textarea`).first();
      if ((await input.count()) > 0 && (((await input.inputValue().catch(() => "")) || "").trim())) return false;
    }
    return true;
  };

  // Work experience: fill a blank default entry or add one per resume role (max 4).
  if ((await sectionOf("Work-Experience").count()) > 0) {
    let slot = 0;
    for (const role of resume.workExperience.slice(0, 4)) {
      while ((await groups("Work-Experience").count()) <= slot) {
        if (!(await addIn("Work-Experience"))) break;
      }
      if ((await groups("Work-Experience").count()) <= slot) break;
      const group = groups("Work-Experience").nth(slot);
      if (!(await groupEmpty(group, ["jobTitle", "companyName"]))) {
        slot += 1;
        continue;
      }
      await fillGroupText(group, "jobTitle", role.role);
      await fillGroupText(group, "companyName", role.company.replace(/\s*\(client:.*\)$/i, "") || role.company);
      // Required on some tenants (Interpublic); the resume rarely has a per-role city, so fall back to where he lives.
      const home = [savedValue(request.answers, "city"), savedValue(request.answers, "state_region")].filter(Boolean).join(", ") || savedValue(request.answers, "location");
      await fillGroupText(group, "location", role.location || home || undefined);
      const start = monthYear(role.startDate);
      if (start) await typeWorkdayDate(group, "startDate", start);
      const end = monthYear(role.endDate);
      if (end) await typeWorkdayDate(group, "endDate", end);
      else {
        const current = group.locator("[data-automation-id='formField-currentlyWorkHere'] input[type='checkbox']").first();
        if ((await current.count()) > 0) await current.check({ force: true }).catch(() => undefined);
      }
      await fillGroupText(group, "roleDescription", role.responsibilities.slice(0, 4).map((b) => `• ${b}`).join("\n"));
      slot += 1;
    }
  }

  // Education: fill an empty default entry or add one per degree (max 2).
  if ((await sectionOf("Education").count()) > 0) {
    for (const [index, edu] of resume.education.slice(0, 2).entries()) {
      if ((await groups("Education").count()) <= index && !(await addIn("Education"))) break;
      const group = groups("Education").nth(index);
      const degreeBox = group.locator("[data-automation-id='formField-degree']").first();
      if ((await degreeBox.count()) > 0) {
        const want = /master|m\.?s\b|mba/i.test(edu.degree) ? "Master" : /bachelor|b\.?s\b|b\.?tech|b\.?e\b/i.test(edu.degree) ? "Bachelor" : /doctor|ph\.?d/i.test(edu.degree) ? "Doctor" : edu.degree;
        const button = degreeBox.locator("button[aria-haspopup='listbox']").first();
        if ((await button.count()) > 0) {
          await button.click({ force: true }).catch(() => undefined);
          const listId = (await button.getAttribute("aria-controls").catch(() => "")) || "";
          const options = page.locator(listId ? `[id="${listId}"] [role='option']` : "[role='listbox']:visible [role='option'], [role='option']:visible");
          if (process.env.APPLY_DEBUG) console.log("degree listId", listId, await page.locator("[role='listbox']").count());
          await options.first().waitFor({ timeout: 3_000 }).catch(() => undefined);
          // Some tenants load the degree list lazily: only the placeholder is there at first.
          for (let i = 0; i < 16 && (await options.count().catch(() => 0)) <= 1; i++) await page.waitForTimeout(250);
          const texts = (await options.allInnerTexts().catch(() => [] as string[])).map((t) => t.replace(/\s+/g, " ").trim());
          const exact = edu.degree.replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim().toLowerCase();
          const honours = /honou?rs/i.test(edu.degree);
          const candidates = texts.filter((t) => t.toLowerCase().includes(want.toLowerCase()) && (honours || !/honou?rs/i.test(t)));
          // Tenants with abbreviation lists (Interpublic: "BS", "MS", "MBA"…).
          const abbr = workdayDegreeAbbr(edu.degree);
          const abbrPick = abbr ? texts.find((t) => t.replace(/[^a-z]/gi, "").toUpperCase() === abbr) : undefined;
          const pick = texts.find((t) => t.toLowerCase() === exact) ?? candidates.find((t) => t.toLowerCase().includes(exact)) ?? candidates.sort((a, b) => a.length - b.length)[0] ?? abbrPick ?? (texts.length === 1 && /^other$/i.test(texts[0]) ? texts[0] : undefined);
          if (process.env.APPLY_DEBUG) console.log("degree pick", pick, texts.slice(0, 40), await options.count());
          if (pick) await options.nth(texts.indexOf(pick)).click({ force: true }).catch(() => undefined);
          else await page.keyboard.press("Escape").catch(() => undefined);
          await page.waitForTimeout(600);
        }
      }
      const school = group.locator("[data-automation-id='formField-school'] input, [data-automation-id='formField-schoolName'] input").first();
      const schoolBox = group.locator("[data-automation-id='formField-school'], [data-automation-id='formField-schoolName']").first();
      // Typeahead picks sometimes don't stick (GE); check "1 item selected" and try once more.
      const schoolSet = async () => /[1-9] items? selected/i.test((await schoolBox.innerText().catch(() => "")) || "") || Boolean(((await school.inputValue().catch(() => "")) || "").trim() && !(await schoolBox.locator("[data-automation-id='multiSelectContainer']").count()));
      if (process.env.APPLY_DEBUG) console.log("school state", await school.count(), await schoolSet(), JSON.stringify(((await schoolBox.innerText().catch(() => "")) || "").slice(0, 80)), JSON.stringify(await school.inputValue().catch(() => "?")));
      // #64: a school left on the Workday account from an earlier application is replaced with the resume's school.
      const univLow = edu.university.toLowerCase().replace(/\s+/g, " ").trim();
      if (univLow && (await schoolSet())) {
        const shownSchool = (((await schoolBox.locator("[data-automation-id='selectedItem']").allInnerTexts().catch(() => [] as string[])).join(" ")) || (await school.inputValue().catch(() => "")) || "").toLowerCase().replace(/\s+/g, " ").trim();
        if (shownSchool && !shownSchool.includes(univLow) && !/^(other|not listed)/.test(shownSchool)) {
          if (process.env.APPLY_DEBUG) console.log("school replace", JSON.stringify(shownSchool));
          const del = schoolBox.locator("[data-automation-id='DELETE_charm'], [data-automation-id='selectedItem'] [role='button'], [data-automation-id='selectedItem'] button");
          for (let i = 0; i < 3 && (await del.count().catch(() => 0)) > 0; i++) await del.first().click({ force: true }).catch(() => undefined);
          await school.fill("").catch(() => undefined);
          await page.waitForTimeout(400);
        }
      }
      for (let attempt = 0; attempt < 2 && (await school.count()) > 0 && !(await schoolSet()); attempt++) {
        await school.fill("").catch(() => undefined);
        await school.click({ force: true }).catch(() => undefined);
        await school.pressSequentially(edu.university, { delay: 30 }).catch(() => undefined);
        await school.press("Enter").catch(() => undefined);
        await page.waitForTimeout(1_500);
        const options = page.locator("[data-automation-id='promptOption']:visible");
        await options.first().waitFor({ timeout: 4_000 }).catch(() => undefined);
        const texts = (await options.allInnerTexts().catch(() => [] as string[])).map((t) => t.trim());
        if (process.env.APPLY_DEBUG) console.log("school options", texts.slice(0, 10), await page.locator("[data-automation-id='promptOption'], [role='option']").count());
        // Only the resume's own school (fuzzy matching picked another "… University"), else Workday's "Other".
        let pick = texts.find((t) => t.toLowerCase().replace(/\s+/g, " ").trim() === univLow) ?? texts.find((t) => t.toLowerCase().includes(univLow)) ?? texts.find((t) => /^other|^not listed/i.test(t));
        if (pick) await options.nth(texts.indexOf(pick)).click({ force: true }).catch(() => undefined);
        else {
          // School not in the tenant's list: Workday asks for "Other".
          let more: string[] = [];
          for (const fallback of ["Other", "Not Listed", "Not Applicable"]) {
            await school.fill("").catch(() => undefined);
            await school.pressSequentially(fallback, { delay: 30 }).catch(() => undefined);
            await school.press("Enter").catch(() => undefined);
            await page.waitForTimeout(1_500);
            more = (await options.allInnerTexts().catch(() => [] as string[])).map((t) => t.trim()).filter((t) => !/^no items/i.test(t));
            pick = more.find((t) => t.toLowerCase().startsWith(fallback.toLowerCase())) ?? more.find((t) => /other|not listed/i.test(t));
            if (pick) break;
          }
          if (process.env.APPLY_DEBUG) console.log("school other options", more.slice(0, 10));
          if (!pick) (request as { schoolNotListed?: string }).schoolNotListed = edu.university;
          if (pick) await options.nth(more.indexOf(pick)).click({ force: true }).catch(() => undefined);
        }
        await page.waitForTimeout(800);
        await page.keyboard.press("Escape").catch(() => undefined);
        await page.waitForTimeout(400);
      }
      const study = group.locator("[data-automation-id='formField-fieldOfStudy'] input").first();
      if (edu.major && (await study.count()) > 0 && !((await study.inputValue().catch(() => "")) || "").trim()) {
        await study.fill(edu.major).catch(() => undefined);
        await study.press("Enter").catch(() => undefined);
        const options = page.locator("[data-automation-id='promptOption']:visible");
        await options.first().waitFor({ timeout: 4_000 }).catch(() => undefined);
        const texts = (await options.allInnerTexts().catch(() => [] as string[])).map((t) => t.trim());
        const pick = matchOption(edu.major, texts) ?? texts[0];
        if (pick) await options.nth(texts.indexOf(pick)).click({ force: true }).catch(() => undefined);
        await page.keyboard.press("Escape").catch(() => undefined);
      }
      const first = monthYear(edu.startDate);
      const last = monthYear(edu.endDate);
      if (first) {
        await typeWorkdayDate(group, "firstYearAttended", first);
        await typeWorkdayDate(group, "startDate", first);
        await typeWorkdayDate(group, "fromDate", first);
      }
      if (last) {
        await typeWorkdayDate(group, "lastYearAttended", last);
        await typeWorkdayDate(group, "endDate", last);
        await typeWorkdayDate(group, "toDate", last);
      }
    }
  }
}

/** Voluntary Self-Identification of Disability (form CC-305): name, today's date, and the saved disability answer.
 * Never defaulted: with no saved answer the box is left for him (#43). */
async function fillWorkdaySelfId(page: Page, request: ApplyRequest) {
  const body = (await page.locator("body").innerText().catch(() => "")) || "";
  if (!/self-identification of disability|please check one of the boxes below/i.test(body)) return;
  const saved = (savedValue(request.answers, "eeo_disability") ?? "").trim().toLowerCase();
  const want = !saved ? null : /^yes/.test(saved) ? /^\s*yes/i : /^no\b/.test(saved) ? /^\s*no\b/i : /not want to answer|wish to answer|prefer not|decline/i.test(saved) ? /not want to answer|wish to answer|prefer not|decline/i : null;
  if (want) {
    const boxes = page.locator("input[type='checkbox']");
    // The boxes render after the long CC-305 text; counting too early found none (#43 flaky).
    await boxes.first().waitFor({ state: "attached", timeout: 8_000 }).catch(() => undefined);
    const count = await boxes.count().catch(() => 0);
    if (process.env.APPLY_DEBUG) console.log("selfid boxes", count, saved);
    for (let i = 0; i < count; i++) {
      const box = boxes.nth(i);
      // The box's own label: label[for], else the nearest wrapper that holds only this checkbox.
      const label = (await box.evaluate((el) => {
        const id = el.getAttribute("id");
        const lab = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
        if (lab?.textContent?.trim()) return lab.textContent.trim();
        let node: Element | null = el.parentElement;
        let best = "";
        for (let k = 0; node && k < 6; k++, node = node.parentElement) {
          if (node.querySelectorAll("input[type='checkbox']").length > 1) break;
          best = node.textContent?.trim() ?? best;
        }
        return best;
      }).catch(() => "")).trim();
      if (process.env.APPLY_DEBUG) console.log("selfid box", i, JSON.stringify(label.slice(0, 60)));
      if (want.test(label)) {
        // Workday's React checkbox can ignore a forced check(); fall back to clicking it, then its label, and verify.
        const attempts = [
          () => box.check({ force: true, timeout: 3_000 }),
          () => box.click({ force: true, timeout: 3_000 }),
          () => box.evaluate((el) => { const id = el.getAttribute("id"); (document.querySelector(`label[for="${CSS.escape(id || "")}"]`) as HTMLElement | null)?.click(); }),
          () => box.evaluate((el) => (el.parentElement as HTMLElement | null)?.click()),
        ];
        for (const attempt of attempts) {
          if (await box.isChecked().catch(() => false)) break;
          await attempt().catch(() => undefined);
          await page.waitForTimeout(300);
        }
        if (process.env.APPLY_DEBUG) console.log("selfid checked", await box.isChecked().catch(() => "err"));
        break;
      }
    }
  }
  const legal = (savedValue(request.answers, "legal_name") || request.applicant?.name || "").trim();
  const nameInput = page.locator("[data-automation-id='formField-name'] input, [data-automation-id='formField-employeeName'] input").first();
  if (legal && (await nameInput.count()) > 0 && !(await nameInput.inputValue().catch(() => ""))) await nameInput.fill(legal).catch(() => undefined);
  const date = page.locator("[data-automation-id^='formField-date'], [data-automation-id='formField-dateSignedOn']").first();
  if ((await date.count()) > 0) {
    const now = new Date();
    const parts: [string, string][] = [["dateSectionMonth-input", String(now.getMonth() + 1).padStart(2, "0")], ["dateSectionDay-input", String(now.getDate()).padStart(2, "0")], ["dateSectionYear-input", String(now.getFullYear())]];
    const filled = ((await date.innerText().catch(() => "")) || "").match(/current value is \d/);
    if (!filled) for (const [aid, value] of parts) {
      const seg = date.locator(`[data-automation-id='${aid}']`).first();
      if ((await seg.count()) === 0) continue;
      await seg.click({ force: true }).catch(() => undefined);
      await seg.type(value, { delay: 60 }).catch(() => undefined);
    }
  }
}

async function uploadWorkdayResume(page: Page, request: ApplyRequest) {
  const file = page.locator("input[type='file']").first();
  if ((await file.count()) === 0 || !request.resumeFilePath) return;
  const done = page.locator("[data-automation-id*='file-upload-successful'], [data-automation-id='file-upload-item']");
  // Already on the step (Back/retry): don't upload a second copy.
  if ((await done.count()) === 0) {
    const ok = await file.setInputFiles(request.resumeFilePath).then(() => true).catch(() => false);
    if (!ok) return;
    await done.or(page.getByText(/successfully uploaded/i)).first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    // Workday parses the uploaded resume into Work Experience / Education; let it finish before we fill them.
    await page.waitForTimeout(3_000);
  }
  (request as { uploadedResume?: string }).uploadedResume = path.basename(request.resumeFilePath);
}

/** Add the "Needs you" reason for items Applykar leaves for him on purpose (policies, consent, legal). */
function withReason(label: string, request: ApplyRequest): string {
  const rule = ruleAnswer(label, [], (key) => savedValue(request.answers, key));
  return rule && "leave" in rule ? `${label} (Needs you: ${rule.reason ?? "for you to answer"})` : label;
}

async function fillWorkdayStep(page: Page, request: ApplyRequest): Promise<string[]> {
  await dismissWorkdayNotices(page).catch(() => undefined);
  await uploadWorkdayResume(page, request).catch(() => undefined);
  await fillWorkdayHistory(page, request).catch(() => undefined);
  await fillWorkdaySelfId(page, request).catch(() => undefined);
  const fields = await workdayFields(page);
  const isSelect = (field: WorkdayField) => /country|countryRegion|source|howDidYouHear|phoneType|countryPhoneCode|suffix/i.test(field.automationId);
  fields.sort((a, b) => Number(isSelect(b)) - Number(isSelect(a)));
  const apply = async (field: WorkdayField): Promise<boolean> => {
    const value = workdayValue(field, request);
    if (process.env.APPLY_DEBUG) console.log("wd field", JSON.stringify(field.label.slice(0, 50)), JSON.stringify(value));
    if (value) return fillWorkdayField(page, field, value).catch((e) => { if (process.env.APPLY_DEBUG) console.log("wd fill err", String(e).slice(0, 200)); return false; });
    return fieldHasValue(field);
  };
  for (const field of fields) await apply(field);
  // Country/state changes re-render address fields; refill anything that did not stick.
  await page.waitForTimeout(800);
  const missing: string[] = [];
  const unanswered: { field: WorkdayField; missingLabel: string }[] = [];
  for (const field of await workdayFields(page)) {
    const value = workdayValue(field, request);
    if (value) {
      if (await fillWorkdayField(page, field, value).catch(() => false)) continue;
      const shown = ((await field.container.locator("button[aria-haspopup='listbox']").first().innerText().catch(() => "")) || (await field.container.locator("input:not([type='hidden']):not([type='checkbox']), textarea").first().inputValue().catch(() => "")) || "").trim();
      if (shown && (shown.toLowerCase() === value.toLowerCase() || shown.replace(/\D/g, "") === value.replace(/\D/g, "") || Boolean(matchOption(value, [shown])))) continue;
      if (field.required) missing.push(withReason(field.label || field.automationId, request));
      continue;
    }
    if (await fieldHasValue(field)) continue;
    if (field.required) {
      const missingLabel = withReason(field.label || field.automationId, request);
      missing.push(missingLabel);
      unanswered.push({ field, missingLabel });
    }
  }
  // One batched LLM pass for required fields nothing else could answer: free-text boxes plus dropdowns, selects and
  // radio groups (options read once, answers validated with matchOption before filling).
  if (request.llmAnswer && unanswered.length) {
    const targets: { u: (typeof unanswered)[number]; kind: "text" | "choice"; options: string[] }[] = [];
    for (const u of unanswered) {
      if (/\(Needs you:/.test(u.missingLabel) || !llmEligible({ label: u.field.label, kind: "text" })) continue;
      const shape = await workdayFieldShape(page, u.field).catch(() => null);
      if (shape) targets.push({ u, ...shape });
    }
    if (targets.length) {
      const asked = targets.map((t, i) => ({ id: `wd${i}`, label: t.u.field.label, kind: t.kind, options: t.options }));
      const got = await request.llmAnswer(asked).catch(() => ({}) as Record<string, string>);
      const accepted: LlmDraft[] = [];
      for (const [i, t] of targets.entries()) {
        const value = acceptLlmAnswer(asked[i]!, got[`wd${i}`]);
        if (!value || !(await fillWorkdayField(page, t.u.field, value).catch(() => false))) continue;
        const at = missing.indexOf(t.u.missingLabel);
        if (at >= 0) missing.splice(at, 1);
        accepted.push({ label: t.u.field.label, answer: value });
      }
      if (accepted.length) request.onLlmAccepted?.(accepted);
    }
  }
  // One entry per question (Workday can expose a checkbox and its wrapper as two fields); keep the one with a reason.
  const base = (m: string) => m.replace(/\s*\(Needs you:.*\)$/, "").trim().toLowerCase();
  for (let i = missing.length - 1; i >= 0; i--) {
    const j = missing.findIndex((m, k) => k !== i && base(m) === base(missing[i]));
    const mine = /\(Needs you:/.test(missing[i]), theirs = j >= 0 && /\(Needs you:/.test(missing[j]);
    if (j >= 0 && (!mine || (theirs && j < i))) missing.splice(i, 1);
  }
  const notListed = (request as { schoolNotListed?: string }).schoolNotListed;
  for (let i = 0; i < missing.length; i++) {
    if (notListed && /school or university|^school\b|error-school/i.test(missing[i]) && !/Needs you/.test(missing[i])) missing[i] = `School or University (Needs you: "${notListed}" is not in this employer's school list and it has no "Other")`;
  }
  const noDisability = !savedValue(request.answers, "eeo_disability");
  for (let i = 0; i < missing.length; i++) {
    if (noDisability && /please check one of the boxes|self-identif|disabilit/i.test(missing[i])) missing[i] = "Disability self-identification (Needs you: no saved disability answer; Applykar will not pick one for you)";
  }
  return request.uploadedResume ? missing.filter((label) => label.length > 80 || !/upload a file|resume|curriculum|\bcv\b/i.test(label)) : missing;
}

/**
 * Workday job links without the location segment (`/job/{Title}_{Req}`) render the "page doesn't exist" shell even
 * when the posting is live. Look the requisition up through the public CXS search and use its externalPath.
 */
export async function resolveWorkdayUrl(url: string, page?: Page): Promise<string> {
  const m = /^https:\/\/([a-z0-9-]+\.wd\d{1,3}\.myworkdayjobs\.com)\/(?:([a-z]{2}-[A-Z]{2})\/)?([A-Za-z0-9_-]+)\/job\/([^/?#]+)\/?(?:[?#].*)?$/.exec(url);
  if (!m) return url;
  const [, host, locale, site, slug] = m;
  const req = /_((?:JR|R|REQ)?[-\d]{4,}[A-Za-z0-9-]*)$/i.exec(slug!)?.[1] ?? slug!.split("_").pop()!;
  const tenant = host!.split(".")[0]!;
  const api = `https://${host}/wday/cxs/${tenant}/${site}/jobs`;
  const body = JSON.stringify({ appliedFacets: {}, limit: 5, offset: 0, searchText: req });
  try {
    // Workday rate-limits non-browser clients (HTTP 429), so ask from inside the Workday page when we have one.
    const data = (page
      ? await page.evaluate(
          async ([u, b]) => {
            const r = await fetch(u, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: b });
            return r.ok ? r.json() : null;
          },
          [api, body] as const,
        )
      : await fetch(api, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body, signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? r.json() : null))) as { jobPostings?: { externalPath?: string }[] } | null;
    const hit = (data?.jobPostings ?? []).find((j) => j.externalPath && j.externalPath.toLowerCase().includes(req.toLowerCase()));
    if (!hit?.externalPath) return url;
    return `https://${host}/${locale ? `${locale}/` : ""}${site}${hit.externalPath}`;
  } catch {
    return url;
  }
}

export async function applyWorkday(page: Page, request: ApplyRequest): Promise<ApplyResult> {
  // Multi-step account flows render slowly; the 6s fast-fill default is too short here.
  page.setDefaultTimeout(20_000);
  await page.goto(request.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await dismissWorkdayNotices(page).catch(() => undefined);
  const apply = page.locator("[data-automation-id='adventureButton']").first();
  let found = await apply.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
  if (!found) {
    // Link without the location segment: look up the real path (CXS externalPath) before calling it closed.
    const resolved = await resolveWorkdayUrl(request.url, page);
    if (resolved !== request.url) {
      request = { ...request, url: resolved };
      await page.goto(resolved, { waitUntil: "domcontentloaded", timeout: 60_000 });
      found = await apply.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false);
    }
  }
  if (!found) {
    const text = (await page.locator("body").innerText().catch(() => "")).slice(0, 3000);
    const closed = /doesn'?t exist|no longer (available|accepting|open)|job (posting )?(is )?(closed|filled|removed)|page not found/i.test(text);
    // A Cloudflare / WAF check page in front of the posting is a block (Skipped), not a broken form (Failed).
    if (!closed && /just a moment|security check|performing security verification|checking your browser|access denied|request could not be satisfied|attention required|verify you are human/i.test(`${await page.title().catch(() => "")} ${text}`)) {
      return blockedResult(null, "The career site blocked the application form (Cloudflare check page). Status: blocked. Open the original job link to apply.");
    }
    return { status: "failed", missing: [], proofNote: null, screenshotPath: null, error: closed ? "This job posting is closed or was removed by the employer." : "The Workday page has no Apply button (the posting may be closed). Open the original job link." };
  }
  // Cookie banners (Interpublic/Omnicom) can intercept a normal click even after the Apply button is visible.
  await dismissWorkdayNotices(page).catch(() => undefined);
  await apply.click({ force: true });
  await dismissWorkdayNotices(page).catch(() => undefined);
  const manual = page.locator("[data-automation-id='applyManually']").first();
  // Short timeout and no throw: some tenants re-render here, and the waits below handle whichever step shows next.
  if (await manual.isVisible({ timeout: 8000 }).catch(() => false)) await manual.click({ timeout: 8000 }).catch(() => manual.click({ force: true, timeout: 4000 }).catch(() => undefined));
  // Serverless Chromium renders slower: wait for whichever comes first (account wall, sign-in, or the first form step).
  await page
    .locator(
      "[data-automation-id='createAccountSubmitButton'], [data-automation-id='createAccountLink'], [data-automation-id='SignInWithEmailButton'], [data-automation-id='email'], [data-automation-id='pageFooterNextButton'], [data-automation-id='bottom-navigation-next-button']",
    )
    .first()
    .waitFor({ timeout: 30_000 })
    .catch(() => undefined);
  await page.waitForTimeout(1500);

  // Account wall: some tenants require "Create Account" before the form.
  const createAccount = page.locator("[data-automation-id='createAccountSubmitButton'], [data-automation-id='createAccountLink'], [data-automation-id='SignInWithEmailButton']").first();
  const signInEmail = page.locator("[data-automation-id='email']").first();
  if ((await createAccount.count()) > 0 || (await signInEmail.isVisible().catch(() => false))) {
    const { primary: password, fallback } = workdaySignInPasswords(request.answers);
    // Create or sign in even when submit is off; only the final application submit is held back.
    if (!password) {
      const screenshotPath = await shot(page, "workday");
      return {
        status: "skipped",
        missing: ["Workday account password (saved answer ats_password)"],
        proofNote: "Workday requires an account for this employer. Set the career-site password in Settings.",
        screenshotPath,
      };
    }
    const withEmail = page.locator("[data-automation-id='SignInWithEmailButton']").first();
    if (await withEmail.isVisible().catch(() => false)) {
      await withEmail.click();
      await page.waitForTimeout(2000);
    }
    const creating = await page.locator("[data-automation-id='verifyPassword']").first().isVisible().catch(() => false);
    if (creating) {
      const link = page.locator("[data-automation-id='createAccountLink']").first();
      if (await link.isVisible().catch(() => false)) await link.click();
    }
    await workdayAuthFields(page, request.applicant?.email ?? "", password);
    if (process.env.APPLY_DEBUG) console.log("workday after create:", (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 1500));
    const accountErrors = ((await page.locator("[data-automation-id='errorMessage'], [data-automation-id='errorBanner'], [data-automation-id='errorList']").allInnerTexts().catch(() => [])) as string[]).join(" ");
    const stillOnAccount = await page.locator("[data-automation-id='password']").first().isVisible().catch(() => false)
      && !(await page.locator("[data-automation-id='pageFooterNextButton'], [data-automation-id='bottom-navigation-next-button']").first().isVisible().catch(() => false));
    if (stillOnAccount || /email address is already|already (?:registered|exists|in use)|an account already exists/i.test(accountErrors)) {
      const dialog = page.getByRole("dialog").or(page.locator("[aria-modal='true']")).first();
      if (!(await dialog.isVisible().catch(() => false))) {
        const signIn = page.locator("a[data-automation-id='signInLink']").or(page.getByRole("link", { name: /^sign in$/i })).first();
        if ((await page.locator("[data-automation-id='password']").count()) === 0 && (await signIn.isVisible().catch(() => false))) {
          await signIn.click({ force: true });
          await page.waitForTimeout(2000);
        }
      }
      await workdayAuthFields(page, request.applicant?.email ?? "", password);
    }
    // If sign-in was rejected, try the fallback password once. New-account creation always uses the primary only.
    const creatingNow = await page.locator("[data-automation-id='verifyPassword']").first().isVisible().catch(() => false);
    const errorsAfter = ((await page.locator("[data-automation-id='errorMessage'], [data-automation-id='errorBanner'], [data-automation-id='errorList']").allInnerTexts().catch(() => [])) as string[]).join(" ");
    const stillAfter = await page.locator("[data-automation-id='password']").first().isVisible().catch(() => false)
      && !(await page.locator("[data-automation-id='pageFooterNextButton'], [data-automation-id='bottom-navigation-next-button']").first().isVisible().catch(() => false));
    if (fallback && !creatingNow && (stillAfter || isWorkdaySignInFailure(errorsAfter))) {
      await workdayAuthFields(page, request.applicant?.email ?? "", fallback);
    }
    // Sign-in still rejected ("wrong email address or password"): there may be no account on this tenant yet, so try
    // Create Account once. If that also fails, stop with a clear reason (never keep retrying: it can lock the account).
    const authErrors = async () => ((await page.locator("[data-automation-id='errorMessage'], [data-automation-id='errorBanner'], [data-automation-id='errorList'], [role='alert']").allInnerTexts().catch(() => [])) as string[]).join(" ");
    const onPassword = async () => (await page.locator("[data-automation-id='password']").first().isVisible().catch(() => false))
      && !(await page.locator("[data-automation-id='pageFooterNextButton'], [data-automation-id='bottom-navigation-next-button']").first().isVisible().catch(() => false));
    if ((await onPassword()) && isWorkdaySignInFailure(await authErrors())) {
      const create = page.locator("[data-automation-id='createAccountLink']").or(page.getByRole("button", { name: /^create account$/i })).or(page.getByRole("link", { name: /^create account$/i })).first();
      if (!creatingNow && (await create.isVisible().catch(() => false))) {
        await create.click({ force: true }).catch(() => undefined);
        await page.locator("[data-automation-id='verifyPassword']").first().waitFor({ timeout: 8_000 }).catch(() => undefined);
        if (await page.locator("[data-automation-id='verifyPassword']").first().isVisible().catch(() => false)) {
          await workdayAuthFields(page, request.applicant?.email ?? "", password);
        }
      }
      if (await onPassword()) {
        const host = (() => { try { return new URL(page.url()).hostname; } catch { return "this Workday site"; } })();
        const why = (await authErrors()).replace(/\s+/g, " ").trim().slice(0, 160);
        return {
          status: "skipped",
          missing: [`Workday sign-in failed on ${host}: wrong password or locked account`],
          proofNote: `Workday would not sign in on ${host}${why ? ` ("${why}")` : ""}. Use "Forgot your password?" there, then save that password as ats_password in Settings, and press Retry.`,
          screenshotPath: await shot(page, "workday"),
        };
      }
    }
    if (/verify your (?:email|account)|verification email|resend account verification/i.test(await page.locator("body").innerText())) {
      const started = Date.now();
      const maxMs = Number(process.env.WORKDAY_VERIFY_WAIT_MS || 180_000);
      let resent = false;
      while (Date.now() - started < maxMs) {
        const verifyUrl = request.verification ? await request.verification.getLink(request.employer) : null;
        if (verifyUrl) {
          await page.goto(verifyUrl, { waitUntil: "domcontentloaded" });
          await page.goto(request.url, { waitUntil: "domcontentloaded" });
          return applyWorkday(page, { ...request, answers: request.answers });
        }
        if (!resent) {
          const resend = page.getByRole("button", { name: /resend/i }).or(page.getByRole("link", { name: /resend/i })).first();
          if (await resend.isVisible().catch(() => false)) {
            await resend.click({ force: true }).catch(() => undefined);
            resent = true;
          }
        }
        // getLink already polls; if there is no waiter, pause here and look again.
        if (!request.verification) await page.waitForTimeout(15_000);
        else break;
      }
      return verificationMissed(request, "link", await shot(page, "workday"));
    }
  }

  for (let step = 0; step < 10; step += 1) {
    const ready = await page
      .locator("[data-automation-id='pageFooterNextButton'], [data-automation-id='bottom-navigation-next-button']")
      .first()
      .waitFor({ timeout: 30_000 })
      .then(() => true)
      .catch(() => false);
    if (!ready) {
      return { status: "failed", missing: [], proofNote: null, screenshotPath: await shot(page, "workday"), error: "The Workday application form did not load (no Next button). Open the original job link to apply." };
    }
    await page.locator("[data-automation-id^='formField-']").first().waitFor({ timeout: 25_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    const missing = await fillWorkdayStep(page, request);
    for (const field of await workdayFields(page)) {
      if (field.required && !(await fieldHasValue(field)) && !missing.includes(field.label || field.automationId)) {
        missing.push(field.label || field.automationId);
      }
    }
    const next = page.locator("[data-automation-id='pageFooterNextButton'], [data-automation-id='bottom-navigation-next-button']").first();
    const label = ((await next.innerText().catch(() => "")) || "").trim();
    const isSubmit = /submit/i.test(label) && !/next/i.test(label);
    if (missing.length) {
      const screenshotPath = await shot(page, "workday");
      return {
        status: "skipped",
        missing,
        proofNote: `Filled known answers on step ${step + 1}. Did not continue. Unanswered: ${missing.join("; ")}`,
        screenshotPath,
      };
    }
    if (isSubmit && !request.submit) {
      const screenshotPath = await shot(page, "workday");
      return { status: "ready", missing: [], proofNote: `All Workday steps filled through review. Stopped before submit.`, screenshotPath };
    }
    await next.click();
    await page.waitForTimeout(3500);
    const errorNodes = page.locator("[data-automation-id='errorMessage'], [data-automation-id='errorBanner'], [data-automation-id='errorList'], [data-automation-id='formError']");
    let errors = (await errorNodes.allInnerTexts().catch(() => [])).map(clean).filter(Boolean);
    if (!errors.length && (await page.getByText(/errors found/i).first().isVisible().catch(() => false))) {
      const items = await page.locator("li, [data-automation-id='errorList'] li").allInnerTexts().catch(() => []);
      const useful = items.map(clean).filter((t) => /required|invalid|error|must have a value|not a valid/i.test(t));
      errors = useful.length ? useful : ["Errors Found"];
    }
    if (errors.length) {
      const notListed = (request as { schoolNotListed?: string }).schoolNotListed;
      if (notListed) errors = errors.map((e) => (/school or university|school/i.test(e) ? `School or University (Needs you: "${notListed}" is not in this employer's school list and it has no "Other")` : e));
      return { status: "skipped", missing: errors, proofNote: "Workday rejected the step.", screenshotPath: await shot(page, "workday") };
    }
    if (isSubmit) {
      const body = await page.locator("body").innerText();
      const screenshotPath = await shot(page, "workday");
      if (/application submitted|thank you|successfully submitted/i.test(body)) return { status: "applied", missing: [], proofNote: body.slice(0, 500), screenshotPath };
      return { status: "failed", missing: [], proofNote: body.slice(0, 500), screenshotPath, error: "No confirmation after Workday submit." };
    }
  }
  return { status: "failed", missing: [], proofNote: null, screenshotPath: await shot(page, "workday"), error: "Workday flow had too many steps." };
}

/* ----------------------------------------------------------------------------------------------
 * iCIMS (careers-<tenant>.icims.com). Flow: posting → "Apply for this job online" → email login →
 * candidate profile → questions → submit. Email-first login; a verification code may be emailed.
 * -------------------------------------------------------------------------------------------- */

async function icimsFrame(page: Page) {
  const frame = page.frames().find((item) => /icims\.com/.test(item.url()) && item !== page.mainFrame());
  return frame ?? page.mainFrame();
}

export async function applyIcims(page: Page, request: ApplyRequest): Promise<ApplyResult> {
  // Multi-step account flows render slowly; the 6s fast-fill default is too short here.
  page.setDefaultTimeout(20_000);
  const url = new URL(request.url);
  const match = /\/jobs\/(\d+)\//.exec(url.pathname);
  const loginUrl = match ? `${url.origin}/jobs/${match[1]}/login` : request.url;
  await page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(3000);
  let frame = await icimsFrame(page);
  const email = frame.locator("input[type='email'], input[name*='email' i], #email").first();
  if (await email.isVisible({ timeout: 8000 }).catch(() => false)) {
    await email.fill(request.applicant?.email ?? "");
    const consent = frame.locator("input[type='checkbox'][name*='accept' i], input[type='checkbox'][id*='privacy' i]").first();
    const consentPresent = (await consent.count()) > 0;
    const consentLabel = consentPresent
      ? ((await frame.locator(`label[for="${(await consent.getAttribute("id")) ?? ""}"]`).first().innerText().catch(() => "")) || (await consent.evaluate((el) => el.closest("label")?.textContent || el.getAttribute("aria-label") || "").catch(() => "")) || "")
      : "";
    const consentRequired = consentPresent && (/\*|required|i (have )?read|i accept|privacy policy|terms/i.test(consentLabel) || (await consent.getAttribute("aria-required").catch(() => "")) === "true" || (await consent.evaluate((el: HTMLInputElement) => el.required).catch(() => false)));
    // Sign in / create the account even when submit is off; only the final application submit is held back.
    // He approved accepting required privacy-policy consents (Dec 2026); an optional one stays unticked.
    if (consentRequired) await checkByLabel(frame, consent);
    const next = frame
      .getByRole("button", { name: /^(next|continue|submit|sign in|create account)$/i })
      .or(frame.locator("#enterEmailSubmitButton, button[type='submit'], input[type='submit']"))
      .first();
    if ((await next.count()) === 0) {
      return { status: "failed", missing: [], proofNote: null, screenshotPath: await shot(page, "icims"), error: "iCIMS login Next button was not found." };
    }
    await next.click({ force: true });
    await page.waitForTimeout(5000);
    if (await hasVerificationChallenge(page)) {
      return challengeResult(await shot(page, "icims"), `The form shows a captcha before submit (iCIMS: ${lastChallenge}). Applykar will not bypass it.`);
    }
    // Wait for the next login/profile step so we don't treat the email wall as a finished form.
    frame = await icimsFrame(page);
    await frame
      .locator("input[type='password'], input[name*='code' i], input[autocomplete='one-time-code'], input[name*='first' i], input[name*='Last' i], #firstName, #lastname")
      .first()
      .waitFor({ timeout: 20_000 })
      .catch(() => undefined);
    frame = await icimsFrame(page);
    const code = frame.locator("input[name*='code' i], input[autocomplete='one-time-code']").first();
    if (await code.isVisible().catch(() => false)) {
      const value = request.verification ? await request.verification.getCode(request.employer) : null;
      if (!value) return verificationMissed(request, "code", await shot(page, "icims"));
      await code.fill(value);
      await frame.locator("button[type='submit'], input[type='submit']").first().click();
      await page.waitForTimeout(4000);
    }
    const password = frame.locator("input[type='password']").first();
    if (await password.isVisible().catch(() => false)) {
      const saved = savedValue(request.answers, "ats_password");
      if (!saved) return { status: "skipped", missing: ["iCIMS account password (saved answer ats_password)"], proofNote: null, screenshotPath: await shot(page, "icims") };
      await password.fill(saved);
      await frame.locator("button[type='submit'], input[type='submit']").first().click();
      await page.waitForTimeout(4000);
    }
  }
  // Profile and question pages: fill known answers, stop on unknown required ones.
  for (let step = 0; step < 8; step += 1) {
    if (await hasVerificationChallenge(page)) {
      return challengeResult(await shot(page, "icims"), `The form shows a captcha before submit (iCIMS: ${lastChallenge}). Applykar will not bypass it.`);
    }
    frame = await icimsFrame(page);
    const questions = (await frame
      .locator("label")
      .evaluateAll((labels) =>
        labels
          .map((label) => {
            const target = (label as HTMLLabelElement).htmlFor;
            const control = target ? document.getElementById(target) : null;
            if (!control || (control as HTMLInputElement).type === "hidden") return null;
            const text = (label.textContent || "").trim();
            const required = /\*/.test(text) || control.getAttribute("aria-required") === "true" || (control as HTMLInputElement).required;
            const options = control.tagName === "SELECT" ? [...(control as HTMLSelectElement).options].map((o) => o.text.trim()).filter(Boolean) : [];
            const kind = (control as HTMLInputElement).type === "file" ? "file" : "text";
            return { id: `#${CSS.escape(target)}`, label: text, required, kind, options };
          })
          .filter(Boolean),
      )
      .catch(() => [])) as unknown as FormQuestion[];
    if (isNonEnglishForm((questions as FormQuestion[]).filter((q) => q.kind !== "file").map((q) => q.label))) return nonEnglishResult();
    const plan = await planWithLlm(questions as FormQuestion[], request);
    for (const answer of plan.answers) {
      const control = frame.locator(answer.id).first();
      const tag = await control.evaluate((node: Element) => node.tagName.toLowerCase()).catch(() => "");
      if (tag === "select") await control.selectOption({ label: answer.value }).catch(() => undefined);
      else if (tag) await control.fill(answer.value).catch(() => undefined);
    }
    if (await hasVerificationChallenge(page)) {
      return challengeResult(await shot(page, "icims"), `The form shows a captcha before submit (iCIMS: ${lastChallenge}). Applykar will not bypass it.`);
    }
    const stillOnEmailWall = await frame.locator("input[type='email']").first().isVisible().catch(() => false)
      && (await frame.getByRole("button", { name: /^(next|continue)$/i }).count()) > 0
      && questions.length <= 2;
    if (stillOnEmailWall) {
      await frame.getByRole("button", { name: /^(next|continue)$/i }).first().click({ force: true }).catch(() => undefined);
      await page.waitForTimeout(4000);
      if (await hasVerificationChallenge(page)) {
        return challengeResult(await shot(page, "icims"), `The form shows a captcha before submit (iCIMS: ${lastChallenge}). Applykar will not bypass it.`);
      }
      continue;
    }
    const submitButton = frame.locator("input[type='submit'], button[type='submit'], button").filter({ hasText: /next|continue|submit|save/i }).last();
    const label = ((await submitButton.innerText().catch(() => "")) || (await submitButton.getAttribute("value").catch(() => "")) || "").trim();
    const isSubmit = /submit|apply now|send application/i.test(label) && !/next|continue|save/i.test(label);
    if (!plan.ready) {
      return {
        status: "skipped",
        missing: plan.missing,
        proofNote: `Unanswered: ${plan.missing.join("; ")}`,
        screenshotPath: await shot(page, "icims"),
      };
    }
    if (isSubmit && !request.submit) {
      return {
        status: "ready",
        missing: [],
        proofNote: "iCIMS form filled. Stopped before submit.",
        screenshotPath: await shot(page, "icims"),
      };
    }
    if ((await submitButton.count()) === 0) {
      return {
        status: plan.ready ? "ready" : "skipped",
        missing: plan.missing,
        proofNote: plan.ready ? "iCIMS step filled. Submit is off." : `Unanswered: ${plan.missing.join("; ")}`,
        screenshotPath: await shot(page, "icims"),
      };
    }
    await submitButton.click({ force: true });
    await page.waitForTimeout(4000);
    const body = await page.locator("body").innerText();
    if (/thank you for applying|application (?:has been )?(?:submitted|received)|successfully applied/i.test(body)) {
      return { status: "applied", missing: [], proofNote: body.slice(0, 500), screenshotPath: await shot(page, "icims") };
    }
  }
  return { status: "failed", missing: [], proofNote: null, screenshotPath: await shot(page, "icims"), error: "iCIMS flow had too many steps." };
}
