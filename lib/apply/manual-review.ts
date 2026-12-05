import { eq } from "drizzle-orm";
import type { Page } from "playwright-core";
import { decryptSecret, encryptSecret, isEncrypted } from "@/lib/crypto";
import { getDb } from "@/lib/db/client";
import { applications } from "@/lib/db/schema";

/** Missing marker for a Mac-worker captcha job: he reopens it with the "Resume manual review" command. */
export const MANUAL_REVIEW_MISSING = "Needs manual review: captcha";

export type CaptchaKind = "recaptcha" | "hcaptcha" | "turnstile";
export type ManualReview = {
  url: string;
  kind: CaptchaKind | null;
  at: string;
  cookies: { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: "Strict" | "Lax" | "None" }[];
};

const SELECTORS: Record<CaptchaKind, string> = {
  recaptcha: ".g-recaptcha, iframe[src*='recaptcha/api2'], iframe[src*='recaptcha/enterprise'], iframe[title*='reCAPTCHA' i]",
  hcaptcha: ".h-captcha, iframe[src*='hcaptcha.com']",
  turnstile: ".cf-turnstile, iframe[src*='challenges.cloudflare.com']",
};

/** Which visible captcha widget the page shows (reCAPTCHA, hCaptcha, Turnstile), or null. Detection only. */
export async function detectCaptcha(page: Page): Promise<CaptchaKind | null> {
  for (const kind of Object.keys(SELECTORS) as CaptchaKind[]) {
    const found = await page
      .locator(SELECTORS[kind])
      .first()
      .isVisible({ timeout: 500 })
      .catch(() => false);
    if (found) return kind;
  }
  return null;
}

/** Encrypted snapshot (current URL + this site's cookies) so the form can be reopened later. Null without a key. */
export async function captureManualReview(page: Page, kind: CaptchaKind | null): Promise<string | null> {
  if (!process.env.APP_ENCRYPTION_KEY) return null; // never store session cookies in plain text
  const url = page.url();
  const cookies = (await page.context().cookies([url]).catch(() => [])) as ManualReview["cookies"];
  const data: ManualReview = { url, kind, at: new Date().toISOString(), cookies };
  const sealed = encryptSecret(JSON.stringify(data));
  return isEncrypted(sealed) ? sealed : null;
}

export function openManualReview(stored: string | null | undefined): ManualReview | null {
  if (!stored) return null;
  try {
    return JSON.parse(decryptSecret(stored)) as ManualReview;
  } catch {
    return null;
  }
}

/**
 * Captcha step of the Mac state machine: detect a captcha, and if there is one save the URL + cookies (encrypted) on
 * the application for a manual finish. It never solves, bypasses or injects anything. Returns the kind found, or null.
 */
export async function handleCaptcha(page: Page, applicationId: string): Promise<CaptchaKind | null> {
  const kind = await detectCaptcha(page);
  if (!kind) return null;
  const sealed = await captureManualReview(page, kind);
  if (sealed) await getDb().update(applications).set({ manualReview: sealed }).where(eq(applications.id, applicationId));
  return kind;
}
