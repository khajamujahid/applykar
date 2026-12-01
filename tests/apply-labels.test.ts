import { describe, expect, it } from "vitest";
import { isOptionUsedAsLabel, unglueChoiceLabel } from "@/lib/apply/labels";
import { CAPTCHA_MISSING, isHumanChallenge, isSiteBlocked, isTypedHumanCheck } from "@/lib/apply/challenge";
import { planForm } from "@/lib/apply/plan";
import { sourceFromUrl } from "@/lib/apply/hosts";
import { smartRecruitersUrls } from "@/lib/apply/session";

describe("Breezy label extraction", () => {
  it("strips options and a required hint glued onto the question", () => {
    const options = ["None", "0-25%", "25%-50%", "50%-75%", "75% or greater"];
    const raw = "What percentage of time are you willing to spend on travel?None0-25%25%-50%50%-75%75% or greaterA response is required";
    expect(unglueChoiceLabel(raw, options)).toBe("What percentage of time are you willing to spend on travel?");
  });

  it("does not treat a year-band option as the question", () => {
    expect(isOptionUsedAsLabel("0-1 year", ["0-1 year", "1-3 years", "3-5 years", "5+ years"])).toBe(true);
    expect(isOptionUsedAsLabel("How many years of experience do you have?", ["0-1 year", "1-3 years"])).toBe(false);
  });
});

describe("typed human checks and blocked pages", () => {
  it("detects type-Real fields and never plans an answer for them", () => {
    expect(isTypedHumanCheck("To prove you are a real person, please type Real below")).toBe(true);
    const plan = planForm(
      [
        { id: "#real", label: "To prove you are a real person, please type Real below", required: true, kind: "text", options: [] },
        { id: "#email", label: "Email", required: true, kind: "text", options: [] },
      ],
      [],
      { name: "Applykar Tester", email: "tester@example.com" },
      () => "Real",
    );
    expect(plan.answers.some((a) => a.id === "#real" || /real/i.test(a.value))).toBe(false);
    expect(plan.missing).toContain(CAPTCHA_MISSING);
    expect(isHumanChallenge(null, null, plan.missing)).toBe(true);
  });

  it("reports CloudFront refusals as blocked, not captcha", () => {
    const error = "The career site blocked the application form (CloudFront or WAF). Status: blocked. Open the original job link to apply.";
    expect(isSiteBlocked(error)).toBe(true);
    expect(isHumanChallenge(error)).toBe(false);
  });

  it("fills today's date on a signature-date field", () => {
    const plan = planForm(
      [{ id: "#today", label: "Today’s date (MM/DD/YYYY)", required: true, kind: "text", options: [] }],
      [],
    );
    const now = new Date();
    const expected = `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}/${now.getFullYear()}`;
    expect(plan.answers[0]?.value).toBe(expected);
    expect(plan.ready).toBe(true);
  });
});

describe("new ATS hosts", () => {
  it("recognizes Taleo, SuccessFactors, and SmartRecruiters OneClick URLs", () => {
    expect(sourceFromUrl("https://phf.tbe.taleo.net/phf02/ats/careers/v2/applyRequisition?cws=41&org=COSTCO&rid=11026")).toBe("taleo");
    expect(sourceFromUrl("https://career41.sapsf.com/career?career_job_req_id=12973&company=teradynein")).toBe("successfactors");
    expect(sourceFromUrl("https://career55.sapsf.eu/career?company=nemetschek")).toBe("successfactors");
    const urls = smartRecruitersUrls("https://jobs.smartrecruiters.com/aecom2/744000163533149");
    expect(urls).toContain("https://jobs.smartrecruiters.com/oneclick-ui/company/aecom2/publication/744000163533149");
  });
});
