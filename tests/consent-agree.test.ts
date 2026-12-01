import { describe, expect, it } from "vitest";
import { ruleAnswer, agreeAnswer } from "@/lib/profile/rules";
import { planForm, type FormQuestion } from "@/lib/apply/plan";

const saved = (k: string): string | null => ({ legal_name: "Khaja Mujahiddin Mohammed" })[k as "legal_name"] ?? null;
const none = (_k: string): string | null => null;
const ans = (q: string, o: string[] = [], s = saved) => ruleAnswer(q, o, s);
const answers = [{ key: "legal_name", question: "Full legal name", answer: "Khaja Mujahiddin Mohammed" }] as never;
const q = (label: string, options: string[] = [], required = true): FormQuestion => ({ id: label, label, required, kind: options.length ? "choice" : "text", options });

describe("approved auto-agree for plain consents (Dec 2026)", () => {
  it("accepts terms, privacy, CCPA and data consent", () => {
    expect(ans("I have read and agree to the Terms and Conditions", ["I agree", "I do not agree"])).toEqual({ value: "I agree", agree: true });
    expect(ans("I have read and accept the Privacy Policy", ["Yes", "No"])).toEqual({ value: "Yes", agree: true });
    expect(ans("CCPA Notice at Collection", ["I acknowledge"])).toEqual({ value: "I acknowledge", agree: true });
    expect(ans("I consent to the processing of my personal data for recruitment", ["Yes", "No"])).toEqual({ value: "Yes", agree: true });
    expect(ans("Do you consent to this interview being recorded?", ["Yes", "No"])).toEqual({ value: "Yes", agree: true });
  });
  it("ticks a lone consent checkbox (its label is the only option)", () => {
    const t = "By checking this box I certify that the information in this application is accurate and complete.";
    expect(ans(t, [t])).toEqual({ value: t, agree: true });
  });
  it("accepts confidentiality acknowledgments (GE #5) and terms (Abbott #51)", () => {
    expect(ans("I agree that I will not disclose or use any confidential or proprietary information of others", ["Yes", "No"])).toEqual({ value: "Yes", agree: true });
    expect(ans("Legal Agreements", ["I Agree"])).toEqual({ value: "I Agree", agree: true });
  });
  it("e-signature takes his legal name, the signature date today's date, initials his initials", () => {
    expect(ans("Electronic Signature")).toEqual({ value: "Khaja Mujahiddin Mohammed", agree: true });
    const d = new Date();
    const today = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
    expect(ans("Signature Date")).toEqual({ value: today, agree: true });
    expect(ans("Today's Date")).toEqual({ value: today, agree: true });
    expect(agreeAnswer("Please type your initials to sign", [], saved)).toEqual({ value: "KMM", agree: true });
  });
  it("still needs him when there is no saved legal name or no clear agree option", () => {
    expect(ans("Electronic Signature", [], none)).toMatchObject({ leave: true });
    expect(ans("I certify that the above is true", ["Option A", "Option B"])).toMatchObject({ leave: true });
  });
  it("keeps needs-you for background checks, criminal history, demographics and citizenship", () => {
    expect(ans("I authorize a background check if an offer is made", ["I agree"])).toMatchObject({ leave: true });
    expect(ans("I certify that I have never been convicted of a felony", ["Yes", "No"])).not.toEqual(expect.objectContaining({ agree: true }));
    expect(ans("Please provide your electronic signature to authorize the background check")).toMatchObject({ leave: true });
    expect(ans("What is the Country of your birth?")).toMatchObject({ leave: true });
    expect(ans("We are a smoke-free workplace. Are you able to abide by this policy?", ["Yes", "No"])).toMatchObject({ leave: true });
    expect(ans("Can you perform all of the essential functions of this role with or without reasonable accommodations?", ["Yes", "No"], none)).toMatchObject({ leave: true });
  });
  it("planForm accepts required agreements and leaves optional consents unticked", () => {
    const p = planForm([q("I agree to the Terms and Conditions", ["Yes", "No"]), q("I consent to receive SMS text messages about my application", ["Yes", "No"], false), q("Electronic Signature")], answers);
    expect(p.ready).toBe(true);
    expect(p.answers.map((a) => a.value)).toEqual(["Yes", "Khaja Mujahiddin Mohammed"]);
  });
});

describe("auto-apply dry-run gaps", () => {
  it("accepts an 'I agree not to disclose' confidentiality acknowledgment (Included Health)", () => {
    const t = "I acknowledge that all information regarding the company, including its business, products, services, financial data, and trade secrets, disclosed during the interview process is confidential. I agree not to disclose, use, or reproduce this information except to evaluate employment with the company.";
    expect(ruleAnswer(t, ["Yes", "No"], () => null)).toEqual({ value: "Yes", agree: true });
  });
  it("answers 'Current (Most Recent) Job Title / Employer' from the resume", async () => {
    const { autoAnswer } = await import("@/lib/profile/auto-answer");
    const ctx = { resumeText: "x", resume: { workExperience: [{ role: "Senior Data Engineer", company: "Acme", responsibilities: [], startDate: "Jan 2022", endDate: "Present" }] } } as never;
    expect(autoAnswer("Current (Most Recent) Job Title", [], ctx)).toBe("Senior Data Engineer");
    expect(autoAnswer("Current (Most Recent) Employer", [], ctx)).toBe("Acme");
  });
  it("matches 'in which state do you currently reside' to the saved state", async () => {
    const { matchAnswerKey } = await import("@/lib/profile/answer-catalog");
    expect(matchAnswerKey("For hiring purposes, in which state do you currently reside in?", [{ key: "state_region", question: "State", answer: "Connecticut" }] as never)).toBe("state_region");
  });
});
