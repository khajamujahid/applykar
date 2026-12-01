import { describe, expect, it } from "vitest";
import { planForm, type FormQuestion } from "@/lib/apply/plan";
import { pickYearsBand } from "@/lib/profile/auto-answer";
import { matchOption } from "@/lib/profile/answer-catalog";
import { ruleAnswer } from "@/lib/profile/rules";

const saved = (k: string) => ({ city: "New Haven", state_region: "Connecticut", availability: "Immediately", salary_expectation: "$95,000–$120,000 per year" })[k] ?? null;
const ans = (q: string, o: string[] = []) => ruleAnswer(q, o, saved);
const plan = (label: string, options: string[] = []) =>
  planForm([{ id: "1", label, required: true, kind: options.length ? "choice" : "text", options } as FormQuestion], [
    { key: "legal_name", question: "Full legal name", answer: "Khaja Mujahiddin Mohammed" },
    { key: "sms_consent", question: "SMS", answer: "Yes" },
    { key: "age_18", question: "18+", answer: "Yes" },
  ]);

describe("answer rules (tester bugs)", () => {
  it("leaves signatures, consent and confidentiality attestations for him", () => {
    expect(plan("Electronic Signature").missing).toHaveLength(1);
    expect(plan("Today's Date (signature date)").missing).toHaveLength(1);
    expect(plan("I consent to be contacted via text messages for this job.").missing).toHaveLength(1);
    expect(ans("I consent to a background check and drug screening if an offer is made.", ["Yes", "No"])).toEqual({ leave: true });
    expect(ans("I agree that I will not disclose or use, while interviewing with or employed by GE Aerospace, any confidential or proprietary information of others", ["Yes", "No"])).toEqual({ leave: true });
  });
  it("answers the inverted under-18 question as an adult", () => {
    expect(plan("If you are under 18 years of age, can you provide required proof of your eligibility to work?", ["Yes", "No", "I am 18 or older"]).answers[0]?.value).toBe("I am 18 or older");
  });
  it("is not authorized outside the U.S. and does not relocate abroad", () => {
    expect(ans("Are you legally authorized to work in Canada?", ["Yes", "No"])).toEqual({ value: "No" });
    expect(ans("Will you now or in the future require visa sponsorship to work in the United Kingdom?", ["Yes", "No"])).toEqual({ leave: true });
    expect(ans("Are you currently based in Canada, or willing to relocate to Canada?", ["Yes", "No"])).toEqual({ value: "No" });
  });
  it("government, competitor and export-control questions", () => {
    expect(ans("2. Are you currently employed or have you been employed in the past five years by a state or local government entity?", ["Yes", "No"])).toEqual({ value: "No" });
    expect(ans("3. In the past five years, have you worked for the U.S. Government in a SETA, A&AS, Special Government Employee, or similar capacity?", ["Yes, and I have an NDA", "Yes, and I do not have an NDA in this capacity", "No"])).toEqual({ value: "No" });
    expect(ans("Government Civilian Start Date")).toEqual({ skip: true });
    expect(ans("1. In the past three years, have you personally participated in a bid, proposal, capture, or competition for any program(s) in which Northrop Grumman may be/has been a competitor?", ["Yes", "No"])).toEqual({ value: "No" });
    expect(ans("For purposes of complying with Federal Export Control laws, please select one of the following:", ["U.S. Citizen", "U.S. Permanent Resident", "Asylee", "Other"])).toEqual({ value: "U.S. Permanent Resident" });
    expect(ans("Many of our roles require access to U.S. export-controlled information. Please confirm YES if you currently meet one of these statuses.", ["Yes", "No"])).toEqual({ value: "Yes" });
  });
  it("relocation, commute and place answers", () => {
    expect(ans("This role requires working onsite in Pleasanton, CA five days per week. Are you currently located within reasonable commuting distance of Pleasanton, or are you willing to relocate before your start date?", ["Yes", "No"])).toEqual({ value: "Yes" });
    expect(ans("This role requires being on site. Will you be able to commute to the Ft. Meade, Maryland area?", ["Yes", "No"])).toEqual({ leave: true });
    expect(ans("Which available location(s) on the posting are you open to relocating to? Type city and states below (e.g. Palmdale, CA).")).toEqual({ value: "Open to relocate anywhere in the US" });
    expect(ans("If located in the US, in what city and state do you reside?")).toEqual({ value: "New Haven, Connecticut" });
    expect(ans("Current Location", ["Canada - Ontario", "US - California", "US - Connecticut"])).toEqual({ value: "US - Connecticut" });
    expect(ans("What is your current location", ["Bangalore", "Delhi / Gurgaon", "Mumbai", "Other"])).toEqual({ value: "Other" });
    expect(ans("Date Available")).toEqual({ value: "Immediately" });
  });
  it("maps citizenship and referral options", () => {
    expect(ans("Are you a U.S. citizen or permanent resident?", ["U.S. Citizen", "Lawful Permanent Resident", "Other"])).toEqual({ value: "Lawful Permanent Resident" });
    expect(ans("How did you hear about us?", ["Career Page", "Referral", "LinkedIn"])).toEqual({ value: "Career Page" });
    expect(matchOption("No", ["I have not previously been employed at Affirm", "I have been employed at Affirm as a full-time employee"])).toBe("I have not previously been employed at Affirm");
  });
  it("picks the tightest overlapping years band", () => {
    expect(pickYearsBand(6, ["0-3 Years", "2-6 Years", "5-9 Years", "8-13 Years"])).toBe("5-9 Years");
    expect(pickYearsBand(0, ["None - I am a new grad.", "0 - 2 years", "2 - 6 years"])).toBe("0 - 2 years");
  });
});

describe("single-figure fields (Breezy salary)", () => {
  it("uses the first figure of a range", async () => {
    const { singleFigure } = await import("@/lib/apply/browser");
    expect(singleFigure("$95,000–$120,000 per year (or C2C at $65/hr+)")).toBe("95000");
    expect(singleFigure("120k")).toBe("120000");
  });
});
