import type { ApplyResult } from "@/lib/apply/browser";

/** Shown on the application and used as the needs-info missing item. */
export const CAPTCHA_MISSING = "Needs you: captcha";
export const BLOCKED_MISSING = "Needs you: blocked";

const CHALLENGE_RE =
  /verification challenge|hcaptcha|\brecaptcha\b|turnstile|bot check|\bcaptcha\b|will not bypass|attention required|sorry, you have been blocked|place the correct animal|fits the grid pattern|prove you are (a )?(real )?person|type ['"]?real['"]? (below|here)/i;

const BLOCKED_RE =
  /status:\s*blocked|cloudfront or waf|refused the automated browser|403 error|request could not be satisfied|cf-error|access denied|verification required|slide right to secure|unusual activity from your (device|network)|datadome|just a moment\.\.\.|performing security verification|checking your browser before|security check\s+support id/i;

/** Typed anti-bot fields such as "type Real below to prove you are a person". Never auto-fill these. */
export function isTypedHumanCheck(text: string): boolean {
  return /prove you are (a )?(real )?person|type ['"]?real['"]? (below|here)|to prove you are a real person/i.test(text);
}

export function isSiteBlocked(error?: string | null, proofNote?: string | null, missing: string[] = [], status?: string | null): boolean {
  if (status === "blocked") return true;
  if (missing.some((item) => item === BLOCKED_MISSING || /^needs you: blocked/i.test(item))) return true;
  return BLOCKED_RE.test(`${error ?? ""} ${proofNote ?? ""}`);
}

export function isHumanChallenge(error?: string | null, proofNote?: string | null, missing: string[] = []): boolean {
  if (isSiteBlocked(error, proofNote, missing)) return false;
  if (missing.some((item) => item === CAPTCHA_MISSING || /^needs you: captcha/i.test(item))) return true;
  if (isTypedHumanCheck(`${error ?? ""} ${proofNote ?? ""} ${missing.join(" ")}`)) return true;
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

export function blockedResult(screenshotPath: string | null, error?: string): ApplyResult {
  return {
    status: "blocked",
    missing: [BLOCKED_MISSING],
    proofNote: "Needs you: blocked. The career site refused the automated browser (CloudFront/WAF). Open the original job link to apply. Applykar will not bypass it.",
    screenshotPath,
    error: error ?? "The career site blocked the application form (CloudFront or WAF). Status: blocked. Open the original job link to apply.",
  };
}
