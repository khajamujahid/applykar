import { describe, expect, it } from "vitest";
import { CAPTCHA_MISSING, challengeResult, isHumanChallenge, needsCaptchaLabel } from "@/lib/apply/challenge";

describe("human challenge detection", () => {
  it("recognizes iCIMS hCaptcha and SmartRecruiters Cloudflare errors", () => {
    expect(isHumanChallenge("The page has a verification challenge. Applykar will not bypass it.")).toBe(true);
    expect(isHumanChallenge("The career site blocked the application form (Cloudflare or bot check). Open the original job link to apply.")).toBe(true);
    expect(isHumanChallenge(null, "Needs you: captcha. Open the job and finish it yourself. Applykar will not bypass it.")).toBe(true);
    expect(isHumanChallenge(null, null, [CAPTCHA_MISSING])).toBe(true);
    expect(isHumanChallenge("This job posting is closed or was removed by the employer.")).toBe(false);
    expect(needsCaptchaLabel([], "access denied")).toBe(false);
  });

  it("returns a needs-you-captcha result without guessing answers", () => {
    const result = challengeResult("/tmp/proof.png");
    expect(result.status).toBe("skipped");
    expect(result.missing).toEqual([CAPTCHA_MISSING]);
    expect(result.proofNote).toMatch(/Needs you: captcha/);
    expect(result.proofNote).toMatch(/will not bypass/);
  });
});
