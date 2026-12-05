/** Workday career-site passwords. The primary is Settings' ats_password; an optional fallback is tried only after a failed sign-in. */
import type { AnswerRecord } from "@/lib/domain";
import { savedValue } from "@/lib/apply/plan";

export const ATS_PASSWORD_KEY = "ats_password";
export const ATS_PASSWORD_FALLBACK_KEY = "ats_password_fallback";

export const WORKDAY_SIGNIN_FAIL_RE =
  /incorrect (password|email)|invalid (password|email|credentials|login)|password (is )?(incorrect|invalid|does not match)|wrong (email( address)? or )?password|account (might|may) be locked|we don't recognize|didn't match|do not match our records|unable to (sign|log) in|sign[- ]in (failed|unsuccessful)|authentication failed|login failed/i;

export function workdaySignInPasswords(answers: AnswerRecord[]): { primary: string | null; fallback: string | null } {
  const primary = savedValue(answers, ATS_PASSWORD_KEY);
  const raw = savedValue(answers, ATS_PASSWORD_FALLBACK_KEY);
  const fallback = raw && raw !== primary ? raw : null;
  return { primary, fallback };
}

export function isWorkdaySignInFailure(errorText: string): boolean {
  return WORKDAY_SIGNIN_FAIL_RE.test(errorText);
}
