/**
 * Amazon jobs apply flow (account.amazon.jobs). Applying needs his Amazon jobs candidate account:
 *  - sign-in page (passport.amazon.jobs): his application email, then his saved career-site password (Settings);
 *  - a one-time sign-in code: read from his connected Gmail (only mail from amazon.jobs/amazon.com that arrived after
 *    the code was sent, ~3 min) and entered; none => Skipped with the reason;
 *  - captcha, "create account", or no saved password => Skipped with the reason (never bypassed, never an account
 *    created for him);
 *  - signed in: each step is filled by the generic engine (saved answers, resume answers, the tailored resume upload)
 *    and Continue is pressed until the final page; nothing is submitted while a required field is empty, and only
 *    when submitting is on.
 */
import type { Page } from "playwright";
import { savedValue } from "@/lib/apply/plan";
import { applyOnPage, hasVerificationChallenge, verificationMissed, type ApplyRequest, type ApplyResult } from "@/lib/apply/browser";
import { challengeResult } from "@/lib/apply/challenge";

export type AmazonGate = "signed_in" | "email" | "password" | "otp" | "create_account" | "captcha" | "already_applied" | "closed" | "unknown";

/** What the Amazon jobs page is asking for (pure; unit-tested). */
export function amazonGate(page: { url: string; text: string; hasEmail: boolean; hasPassword: boolean; hasCode: boolean }): AmazonGate {
  const t = page.text.replace(/\s+/g, " ");
  const host = (() => { try { return new URL(page.url).hostname; } catch { return ""; } })();
  if (/captcha|solve (this|the) puzzle|verify (that )?you are (a )?human|type the characters|enter the characters/i.test(t)) return "captcha";
  if (page.hasCode || /verification code|one[- ]time (pass)?code|enter (the|your) code|we('ve| have)? sent (a|you a) code|security code|\botp\b|passcode/i.test(t)) return "otp";
  if (/already applied|you('ve| have) applied|application (was )?submitted/i.test(t) && !/passport\./.test(host)) return "already_applied";
  if (/no longer (accepting|available)|job (is )?(closed|not found)|this job has expired/i.test(t)) return "closed";
  if (page.hasPassword && /create (a |your )?password|confirm password|create (your |an )?account|sign up/i.test(t)) return "create_account";
  if (page.hasPassword) return "password";
  if (/create (your |an )?account|new to amazon\.?jobs|let's create|set up your account/i.test(t) && !page.hasEmail) return "create_account";
  if (/passport\.amazon\.jobs$/.test(host) || (page.hasEmail && /log in or create account|sign in/i.test(t))) return page.hasEmail ? "email" : "unknown";
  if (/(^|\.)account\.amazon\.jobs$/.test(host)) return "signed_in";
  return "unknown";
}

const skipped = (reason: string, error?: string): ApplyResult => ({ status: "skipped", missing: [reason], proofNote: reason, screenshotPath: null, error });

async function readGate(page: Page): Promise<AmazonGate> {
  await page.waitForLoadState("domcontentloaded", { timeout: 20_000 }).catch(() => undefined);
  const text = await page.locator("body").innerText({ timeout: 5_000 }).catch(() => "");
  const hasEmail = await page.locator("input[type='email']:visible, input[name='email']:visible").count().catch(() => 0);
  const hasPassword = await page.locator("input[type='password']:visible").count().catch(() => 0);
  const hasCode = await page.locator("input[autocomplete='one-time-code']:visible, input[name*='otp' i]:visible, input[name*='code' i]:visible").count().catch(() => 0);
  return amazonGate({ url: page.url(), text, hasEmail: hasEmail > 0, hasPassword: hasPassword > 0, hasCode: hasCode > 0 });
}

async function clickContinue(page: Page, names = /^(continue|next|sign in|log in|save (and|&) continue|save and next)$/i): Promise<boolean> {
  const btn = page.getByRole("button", { name: names }).first();
  if (!(await btn.count().catch(() => 0))) return false;
  await btn.click({ timeout: 8_000 }).catch(() => undefined);
  await page.waitForTimeout(4_000);
  return true;
}

/** Type an emailed code into a single field or one-digit-per-box fields (the code is never logged). */
async function fillCode(page: Page, code: string): Promise<void> {
  const boxes = page.locator("input[maxlength='1']:visible");
  const n = await boxes.count().catch(() => 0);
  if (n >= code.length && n <= 10) {
    for (let i = 0; i < code.length; i += 1) await boxes.nth(i).fill(code[i]);
    return;
  }
  await page
    .locator("input[autocomplete='one-time-code']:visible, input[name*='otp' i]:visible, input[name*='code' i]:visible, input[inputmode='numeric']:visible")
    .first()
    .fill(code);
}

/** Sign in (if needed) and fill every step. */
export async function applyAmazon(page: Page, request: ApplyRequest): Promise<ApplyResult> {
  page.setDefaultTimeout(15_000);
  await page.goto(request.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForTimeout(6_000);
  // Cookie banner: decline advertising cookies (no effect on the application).
  await page.getByRole("button", { name: /^reject all$/i }).first().click({ timeout: 3_000 }).catch(() => undefined);

  let codesEntered = 0;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (await hasVerificationChallenge(page)) return challengeResult(null, "Amazon jobs showed a captcha. Applykar will not bypass it.");
    const gate = await readGate(page);
    if (gate === "signed_in") break;
    if (gate === "captcha") return challengeResult(null, "Amazon jobs showed a captcha. Applykar will not bypass it.");
    if (gate === "otp") {
      if (codesEntered >= 2) return skipped("Amazon jobs sign-in code (Needs you: Amazon did not accept the emailed code)");
      if (!request.verification) return verificationMissed(request, "code", null);
      const code = await request.verification.getCode(request.employer || "Amazon");
      if (!code) return verificationMissed(request, "code", null);
      await fillCode(page, code);
      codesEntered += 1;
      if (!(await clickContinue(page, /^(continue|verify|submit|sign in|next|confirm)$/i))) await page.locator("button[type='submit']").first().click({ timeout: 8_000 }).catch(() => undefined);
      await page.waitForTimeout(4_000);
      continue;
    }
    if (gate === "create_account") return skipped("Amazon jobs account (Needs you: no Amazon jobs account for your application email; create it once yourself at amazon.jobs. Applykar never creates accounts for you)");
    if (gate === "already_applied") return skipped("Already applied to this Amazon job");
    if (gate === "closed") return { status: "failed", missing: [], proofNote: null, screenshotPath: null, error: "This Amazon job is closed." };
    if (gate === "email") {
      const email = request.applicant?.email?.trim();
      if (!email) return skipped("Amazon jobs sign-in email (Needs you: no application email saved)");
      await page.locator("input[type='email']:visible, input[name='email']:visible").first().fill(email);
      if (!(await clickContinue(page))) await page.locator("#preLoginContinueButton, button[type='submit']").first().click({ timeout: 8_000 }).catch(() => undefined);
      await page.waitForTimeout(3_000);
      continue;
    }
    if (gate === "password") {
      const password = savedValue(request.answers, "ats_password");
      if (!password) return skipped("Amazon jobs password (Needs you: save your Amazon jobs password once in Settings > Career-site account password)");
      await page.locator("input[type='password']:visible").first().fill(password);
      if (!(await clickContinue(page))) await page.locator("button[type='submit']").first().click({ timeout: 8_000 }).catch(() => undefined);
      await page.waitForTimeout(4_000);
      if (/incorrect|wrong password|invalid (email or )?password|doesn't match/i.test(await page.locator("body").innerText().catch(() => ""))) {
        return skipped("Amazon jobs password (Needs you: Amazon rejected the saved password; update it in Settings)");
      }
      continue;
    }
    return skipped("Amazon jobs sign-in (Needs you: the sign-in page was not recognized)");
  }
  if ((await readGate(page)) !== "signed_in") return skipped("Amazon jobs sign-in (Needs you: could not finish signing in)");

  // Signed in: fill each step with the generic engine; press Continue while the step is complete but not final.
  let last: ApplyResult | null = null;
  for (let step = 0; step < 10; step += 1) {
    const result = await applyOnPage(page as never, request, { skipNavigation: true });
    last = result;
    if (result.status !== "skipped") return result;
    const onlyMorePages = result.missing.length > 0 && result.missing.every((m) => /More pages after this one|Steps \d+-\d+ not filled/i.test(m));
    if (!onlyMorePages) return result;
    const before = page.url() + (await page.locator("h1, h2").first().innerText().catch(() => ""));
    if (!(await clickContinue(page))) return result;
    const after = page.url() + (await page.locator("h1, h2").first().innerText().catch(() => ""));
    if (before === after && /required|please (enter|select|complete)/i.test(await page.locator("body").innerText().catch(() => ""))) {
      return { ...result, missing: ["Amazon jobs step was rejected (Needs you: a required field Applykar could not fill)"] };
    }
  }
  return last ?? skipped("Amazon jobs application (Needs you: too many steps)");
}
