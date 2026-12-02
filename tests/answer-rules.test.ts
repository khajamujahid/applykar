import { describe, expect, it } from "vitest";
import { defaultAnswers } from "@/lib/profile/defaults";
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
  it("signs, dates and accepts approved agreements; leaves background checks for him", () => {
    expect(plan("Electronic Signature").answers[0]?.value).toBe("Khaja Mujahiddin Mohammed");
    expect(plan("Today's Date (signature date)").answers[0]?.value).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(plan("I consent to be contacted via text messages for this job.", ["Yes", "No"]).answers[0]?.value).toBe("Yes");
    expect(ans("I consent to a background check and drug screening if an offer is made.", ["Yes", "No"])).toMatchObject({ leave: true });
    expect(ans("I agree that I will not disclose or use, while interviewing with or employed by GE Aerospace, any confidential or proprietary information of others", ["Yes", "No"])).toEqual({ value: "Yes", agree: true });
  });
  it("answers the inverted under-18 question as an adult", () => {
    expect(plan("If you are under 18 years of age, can you provide required proof of your eligibility to work?", ["Yes", "No", "I am 18 or older"]).answers[0]?.value).toBe("I am 18 or older");
  });
  it("is not authorized outside the U.S. and does not relocate abroad", () => {
    expect(ans("Are you legally authorized to work in Canada?", ["Yes", "No"])).toEqual({ value: "No" });
    expect(ans("Will you now or in the future require visa sponsorship to work in the United Kingdom?", ["Yes", "No"])).toMatchObject({ leave: true });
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
    expect(ans("This role requires being on site. Will you be able to commute to the Ft. Meade, Maryland area?", ["Yes", "No"])).toEqual({ value: "Yes" });
    expect(ans("Which available location(s) on the posting are you open to relocating to? Type city and states below (e.g. Palmdale, CA).")).toEqual({ value: "Open to relocate anywhere in the US" });
    expect(ans("If located in the US, in what city and state do you reside?")).toEqual({ value: "New Haven, Connecticut" });
    expect(ans("Current Location", ["Canada - Ontario", "US - California", "US - Connecticut"])).toEqual({ value: "US - Connecticut" });
    expect(ans("What is your current location", ["Bangalore", "Delhi / Gurgaon", "Mumbai", "Other"])).toEqual({ value: "Other" });
    expect((ans("Date Available") as { value: string }).value).toMatch(/^\d\d\/\d\d\/\d{4}$/);
  });
  it("maps citizenship and referral options", () => {
    expect(ans("Are you a U.S. citizen or permanent resident?", ["U.S. Citizen", "Lawful Permanent Resident", "Other"])).toEqual({ value: "Lawful Permanent Resident" });
    expect(ans("How did you hear about us?", ["Career Page", "Referral", "LinkedIn"])).toEqual({ value: "LinkedIn" });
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

describe("ATS phase 2 answers", () => {
  it("test scores, terminations, referrals, visa type, conflicts, HCP, clearance", () => {
    expect(ans("SAT Score")).toEqual({ value: "N/A" });
    expect(ans("GPA (Doctorate)")).toEqual({ value: "N/A" });
    expect(ans("SpaceX & SpaceXAI/SI Employment History")).toEqual({ value: "No" });
    expect(ans("Have you ever been terminated from employment or asked to resign by an employer?", ["Yes", "No"])).toEqual({ value: "No" });
    expect(ans("Please provide the date you can start.")).toEqual({ value: "Immediately" });
    expect(ans("Were you referred by an AEVEX employee?", ["Yes", "No"])).toEqual({ value: "No" });
    expect(ans("If yes, please enter visa type")).toEqual({ value: "N/A" });
    expect(ans("If hired, would you have any ongoing outside employment, consulting, or business activities that could conflict with this role?")).toEqual({ value: "No" });
    expect(ans("Are you: (A) A physician (B) a Massachusetts-licensed prescriber or (C) None of the above.", ["(A) Physician", "(B) Prescriber", "(C) None of the above"])).toEqual({ value: "(C) None of the above" });
    expect(ans("Which type of active U.S. clearance do you hold?", ["None", "Secret", "Top Secret"])).toEqual({ value: "None" });
    expect(ans("If you are authorized to work in the United States, what is your current work authorization status?", ["US Citizen", "Green Card / Permanent Resident", "H-1B"])).toEqual({ value: "Green Card / Permanent Resident" });
    expect(ans("This is a hybrid role in Pittsburgh, PA. Please confirm how you will be able to meet this requirement.")).toEqual({ value: "Yes - I am open to relocating and can meet the hybrid/onsite schedule." });
    expect(ans("What is your preferred work location?", ["Austin, TX", "Remote", "Dallas, TX"])).toEqual({ value: "Remote" });
  });
  it("accepts plain legal agreements; leaves birth country for him", () => {
    expect(ans("I hereby declare that the information provided is true and accurate", ["I agree"])).toEqual({ value: "I agree", agree: true });
    expect(ans("Legal Agreements", ["I Agree", "I Do Not Agree"])).toEqual({ value: "I Agree", agree: true });
    expect(ans("CCPA Notification", ["I acknowledge"])).toEqual({ value: "I acknowledge", agree: true });
    expect(ans("I acknowledge that Berkshire Grey is an Equal Opportunity Employer", ["Yes", "No"])).toEqual({ value: "Yes", agree: true });
    expect(ans("What is the Country of your birth?")).toMatchObject({ leave: true });
    const p = plan("By clicking Submit I certify that all statements made in this application are true and complete.", ["By clicking Submit I certify that all statements made in this application are true and complete."]);
    expect(p.ready).toBe(true);
    expect(p.needsYou).toEqual([]);
  });
});

describe("answer rules (re-test round 2)", () => {
  // Full label as the Greenhouse form serves it (HTML-escaped), incl. "discharged or released from active duty".
  const vevraa = "&lt;p&gt; If you believe you belong to any of the categories of protected veterans listed below, please indicate by making the appropriate selection. As a government contractor subject to the Vietnam Era Veterans&#39; Readjustment Assistance Act (VEVRAA), we request this information in order to measure the effectiveness of the outreach and positive recruitment efforts we undertake pursuant to VEVRAA. Classification of protected categories is as follows: &lt;/p&gt; &lt;p&gt;A &quot;disabled veteran&quot; is one of the following: a veteran of the U.S. military, ground, naval or air service who is entitled to compensation (or who but for the receipt of military retired pay would be entitled to compensation) under laws administered by the Secretary of Veterans Affairs; or a person who was discharged or released from active duty because of a service-connected disability.&lt;/p&gt; &lt;p&gt;A &quot;recently separated veteran&quot; means any veteran during the three-year period beginning on the date of such veteran&#39;s discharge or release from active duty in the U.S. military, ground, naval, or air service.&lt;/p&gt; &lt;p&gt;An &quot;active duty wartime or campaign badge veteran&quot; means a veteran who served on active duty in the U.S. military, ground, naval or air service during a war, or in a campaign or expedition for which a campaign badge has been authorized under the laws administered by the Department of Defense.&lt;/p&gt; &lt;p&gt;An &quot;Armed forces service medal veteran&quot; means a veteran who, while serving on active duty in the U.S. military, ground, naval or air service, participated in a United States military operation for which an Armed Forces service medal was awarded pursuant to Executive Order 12985.&lt;/p&gt;";
  it("R2-B1: VEVRAA self-ID is not read as an ACT score; uses the saved decline", () => {
    expect(ans(vevraa)).toBeNull();
    const p = planForm([{ id: "1", label: vevraa, required: true, kind: "text", options: [] } as FormQuestion], [
      { key: "eeo_veteran", question: "Veteran status", answer: "Prefer not to say" },
    ]);
    expect(p.answers[0]?.value).toBe("Prefer not to say");
    expect(ans("What was your ACT score?")).toEqual({ value: "N/A" });
    expect(ans("Please list your sat score")).toEqual({ value: "N/A" });
  });
  it("R2-B2: the referring employee's name is a name field, not No", () => {
    expect(ans("If you heard about us through a referral, please state the Brex employee's name.")).toEqual({ value: "N/A" });
    expect(plan("If you heard about us through a referral, please state the Brex employee's name.").answers[0]?.value).toBe("N/A");
    expect(ans("Were you referred by a current employee?", ["Yes", "No"])).toEqual({ value: "No" });
  });
  it("R3-B1..3: 'Preferred' is not 'referred'; preferred name uses the saved answer", () => {
    for (const q of ["Preferred Name", "Preferred First Name", "What is your preferred first name?"]) expect(ans(q)).toBeNull();
    const p = planForm([{ id: "1", label: "Preferred Name", required: true, kind: "text", options: [] } as FormQuestion], [
      { key: "preferred_name", question: "Preferred name", answer: "Khaja" },
    ]);
    expect(p.answers[0]?.value).toBe("Khaja");
  });
  it("R2-B1: the full VEVRAA label is not a terminated/discharged question", () => {
    expect(ans(vevraa, ["I am a protected veteran", "I am not a protected veteran", "I don't wish to answer"])).toBeNull();
    expect(ans("Have you ever been discharged or terminated from employment?", ["Yes", "No"])).toEqual({ value: "No" });
  });
});

describe("answer rules (round 5)", () => {
  it("(c) travel percentage: lowest band", () => {
    expect(ans("What percentage of time are you willing to spend on travel?", ["None", "0-25%", "25%-50%", "50%-75%", "75% or greater"])).toEqual({ value: "0-25%" });
    expect(ans("Travel required", ["Up to 50%", "Up to 10%", "Up to 25%"])).toEqual({ value: "Up to 10%" });
    expect(ans("What percentage of travel are you comfortable with?")).toEqual({ value: "Up to 25%" });
    expect(ans("Are you willing to travel?", ["Yes", "No"])).toBeNull();
  });
  it("(a) under-18 and at-least-18 questions answer as an adult", () => {
    expect(ans("If you are under 18 years age, can you provide the required proof of your eligibility of work?", ["Yes", "No"])).toEqual({ value: "No" });
    expect(ans("If you are under 18 years of age, can you provide required proof of your eligibility to work?", ["Yes", "No", "Not applicable - I am 18 or older"])).toEqual({ value: "Not applicable - I am 18 or older" });
    expect(plan("Are you at least 18 years of age?", ["Yes", "No"]).answers[0]?.value).toBe("Yes");
  });
});

describe("(e) autoAnswer leaves consent questions blank", () => {
  it("returns null for SMS, privacy, recording, CCPA and background consent", async () => {
    const { autoAnswer } = await import("@/lib/profile/auto-answer");
    const ctx = { resumeText: "Software Engineer\nPython SQL", resume: null } as never;
    for (const q of [
      "I consent to receive SMS text messages about my application",
      "I have read and agree to the Privacy Policy",
      "Do you consent to this interview being recorded?",
      "CCPA notice: I acknowledge the California Consumer Privacy Act disclosure",
      "Do you authorize a background check?",
    ]) expect(autoAnswer(q, ["Yes", "No"], ctx)).toBeNull();
  });
});

describe("ATS re-test round 6", () => {
  const saved = (map: Record<string, string>) => (key: string) => map[key] ?? null;
  it("#37 never defaults essential-functions / accommodation questions", () => {
    const q = "Can you perform all of the essential functions of this role with or without reasonable accommodations?";
    expect(ruleAnswer(q, ["Yes", "No"], saved({}))).toMatchObject({ leave: true });
    expect(ruleAnswer(q, ["Yes", "No"], saved({ essential_functions: "Yes" }))).toEqual({ value: "Yes" });
  });
  it("#38 school question takes the saved school", () => {
    expect(ruleAnswer("Please indicate the school in which you received your highest level of education.", [], saved({ school: "Test University" }))).toEqual({ value: "Test University" });
  });
  it("#40 background consent is left with its own reason", () => {
    expect(ruleAnswer("Do you consent to a background check as part of the screening process?", ["Yes", "No"], saved({}))).toEqual({ leave: true, reason: "background check consent" });
  });
  it("#42 policy acknowledgments are left for him", () => {
    expect(ruleAnswer("We are a smoke-free and drug-free workplace. Are you able to abide by these policies?", ["Yes", "No"], saved({}))).toMatchObject({ leave: true });
    expect(ruleAnswer("Our appearance policy limits visible piercings and tattoos. Are you able to abide by these policies?", ["Yes", "No"], saved({}))).toMatchObject({ leave: true });
  });
});

describe("ATS re-test round 6 (Workday HCP)", () => {
  it("#32 answers None of the above to HCP tracking", () => {
    const q = "State and federal law require Abbott to track and report certain payments and transfers of value provided to certain health care professionals (HCPs) in connection with recruiting. Are you: (A) A physician (B) a Massachusetts-licensed prescriber or (C) None of the above.";
    expect(ruleAnswer(q, [], () => null)).toEqual({ value: "None of the above" });
    expect(ruleAnswer(q, ["(A) Physician", "(B) Prescriber", "(C) None of the above"], () => null)).toEqual({ value: "(C) None of the above" });
  });
});

describe("ATS final re-test (#52/#53)", () => {
  it("#52 high school or equivalent is Yes", () => {
    expect(ruleAnswer("Do you have a high school diploma or equivalent?", ["Yes", "No"], () => null)).toEqual({ value: "Yes" });
    expect(ruleAnswer("What is the highest level of education you have completed?", ["High school or equivalent", "Bachelor's"], () => null)).toBeNull();
  });
  it("#53 full-time willingness is Yes", () => {
    expect(ruleAnswer("Are you willing to work on Full time role?", ["Yes", "No"], () => null)).toEqual({ value: "Yes" });
  });
});

describe("Workday GE/NGC (#6/#11)", () => {
  it("#6 U.S. Person confirm prompt is Yes", () => {
    const q = "Many of our roles require access to U.S. export-controlled information. Therefore, employment may be contingent upon the ability to prove that you meet the status of a U.S. Person as one of the following: U.S. lawful permanent resident, U.S. Citizen. please confirm YES if you currently meet one of these statuses.";
    expect(ruleAnswer(q, [], () => null)).toEqual({ value: "Yes" });
    expect(ruleAnswer(q, ["Yes", "No"], () => null)).toEqual({ value: "Yes" });
  });
  it("#11 government civilian start date is skipped", () => {
    expect(ruleAnswer("Government Civilian Start Date", [], () => null)).toEqual({ skip: true });
  });
});

describe("NGC competitor question mentioning today's date (#7)", () => {
  it("answers No instead of a date or signature leave", async () => {
    const { ruleAnswer } = await import("../lib/profile/rules");
    const q = "1. In the past three years from today’s date, have you been employed by a private sector organization/company & personally participated in a bid, proposal, capture, or competition for any program(s) in which Northrop Grumman may be/has been a competitor?";
    expect(ruleAnswer(q, ["Yes", "No"], () => null)).toEqual({ value: "No" });
  });
});

describe("Round 8: education from resume, relative experience, military transition (#57/#60)", () => {
  const answers = defaultAnswers() as never;
  it("highest education comes from the resume draft, not the saved default", () => {
    const q: FormQuestion[] = [{ id: "o", label: "What is the highest level of education you have completed?", required: true, kind: "choice", options: ["High school or equivalent", "Bachelor's", "Master's"] }];
    expect(planForm(q, answers, undefined, () => "Bachelor's").answers[0]?.value).toBe("Bachelor's");
  });
  it("'years of relative experience' is not the related-to-employee question", () => {
    const q: FormQuestion[] = [{ id: "y", label: "How many years of relative experience do you have pertaining to this position?", required: true, kind: "text", options: [] }];
    expect(planForm(q, answers, { name: "A T", email: "a@b.c", yearsExperience: 6 }, () => "6").answers[0]?.value).toBe("6");
  });
  it("transitioning out of the military is No", () => {
    expect(ruleAnswer("Are you transitioning out of the military? If so, when are you able to start a new position?", [], () => null)).toEqual({ value: "No" });
  });
});
