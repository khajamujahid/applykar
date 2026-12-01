import { describe, expect, it } from "vitest";
import { CAPTCHA_MISSING, challengeResult, isHumanChallenge, isSiteBlocked, needsCaptchaLabel } from "@/lib/apply/challenge";

describe("human challenge detection", () => {
  it("recognizes iCIMS hCaptcha and typed human checks, but not a CloudFront block", () => {
    expect(isHumanChallenge("The page has a verification challenge. Applykar will not bypass it.")).toBe(true);
    expect(isHumanChallenge("Place the correct animal icon that fits the grid pattern")).toBe(true);
    expect(isHumanChallenge(null, "Needs you: captcha. Open the job and finish it yourself. Applykar will not bypass it.")).toBe(true);
    expect(isHumanChallenge(null, null, [CAPTCHA_MISSING])).toBe(true);
    expect(isHumanChallenge("This job posting is closed or was removed by the employer.")).toBe(false);
    expect(needsCaptchaLabel([], "access denied")).toBe(false);
    expect(isHumanChallenge("The career site blocked the application form (CloudFront or WAF). Status: blocked. Open the original job link to apply.")).toBe(false);
    const datadome = "Verification Required\nSlide right to secure your access\nWe detected unusual activity from your device or network.";
    expect(isSiteBlocked(datadome)).toBe(true);
    expect(isHumanChallenge(datadome)).toBe(false);
  });

  it("returns a needs-you-captcha result without guessing answers", () => {
    const result = challengeResult("/tmp/proof.png");
    expect(result.status).toBe("skipped");
    expect(result.missing).toEqual([CAPTCHA_MISSING]);
    expect(result.proofNote).toMatch(/Needs you: captcha/);
    expect(result.proofNote).toMatch(/will not bypass/);
  });
});
