import type { ApplyResult } from "@/lib/apply/browser";

/** Shown on the application and used as the needs-info missing item. */
export const CAPTCHA_MISSING = "Needs you: captcha";

const CHALLENGE_RE =
  /verification challenge|hcaptcha|\brecaptcha\b|turnstile|cloudflare or bot check|bot check|\bcaptcha\b|will not bypass|attention required|sorry, you have been blocked|request could not be satisfied/i;

export function isHumanChallenge(error?: string | null, proofNote?: string | null, missing: string[] = []): boolean {
  if (missing.some((item) => item === CAPTCHA_MISSING || /^needs you: captcha/i.test(item))) return true;
  return CHALLENGE_RE.test(`${error ?? ""} ${proofNote ?? ""}`);
}

export function needsCaptchaLabel(missing: string[] = [], error?: string | null, proofNote?: string | null): boolean {
  return isHumanChallenge(error, proofNote, missing);
}

export function challengeResult(screenshotPath: string | null, error?: string, answers?: ApplyResult["answers"]): ApplyResult {
  return {
    status: "skipped",
    missing: [CAPTCHA_MISSING],
    proofNote: "Needs you: captcha. Open the job and finish it yourself. Applykar will not bypass it.",
    screenshotPath,
    answers,
    error: error ?? "The page has a verification challenge. Applykar will not bypass it.",
  };
}
