import { expect, test } from "vitest";
import { matchAnswerKey } from "@/lib/profile/answer-catalog";

test("'able to work ... without additional sponsorship' is work authorization (Yes), not sponsorship (No)", () => {
  const q = "Are you now and in the future able to work in the United States without additional sponsorship?";
  expect(matchAnswerKey(q)).toBe("work_authorization");
  // An earlier inverted custom answer for the same question must not win.
  expect(matchAnswerKey(q, [{ key: "q_are_you_now", question: q, answer: "No" } as never])).toBe("work_authorization");
  expect(matchAnswerKey("Will you now or in the future require visa sponsorship?")).toBe("sponsorship");
});

test("'located in DFW ... no relocation' is not the relocation answer", () => {
  expect(matchAnswerKey("Are you located in the Dallas Fort Worth area? This role has a hybrid schedule. No relocation is provided.")).not.toBe("willing_to_relocate");
  expect(matchAnswerKey("Are you willing to relocate?")).toBe("willing_to_relocate");
});


test("salary figures", async () => {
  const { salaryRange, singleFigure } = await import("@/lib/apply/browser");
  expect(salaryRange("$95,000–$120,000 per year (or C2C at $65/hr+)")).toBe("$95,000 - $120,000");
  expect(salaryRange("$95k-$120k")).toBe("$95,000 - $120,000");
  expect(singleFigure("$95,000–$120,000 per year")).toBe("95000");
});

test("cover letter PDF is a valid one-page PDF with the role", async () => {
  const { coverLetterText, textToPdf } = await import("@/lib/apply/cover-letter");
  const t = coverLetterText({ name: "A B", email: "a@b.c", title: "AI Engineer", company: "Mod Op", years: 5 });
  expect(t).toContain("AI Engineer role at Mod Op");
  const pdf = textToPdf(t).toString("latin1");
  expect(pdf.startsWith("%PDF-1.4")).toBe(true);
  expect(pdf).toContain("%%EOF");
});

test("DFW location question is not answered Yes", async () => {
  const { ruleAnswer } = await import("@/lib/profile/rules");
  const r = ruleAnswer("Are you located in the Dallas Fort Worth area? This role has a hybrid schedule. No relocation is provided.", ["yes", "no"], () => null);
  expect(r).toEqual({ value: "no" });
});

test("ML pipelines / SageMaker on the resume answers machine-learning yes/no questions Yes", async () => {
  const { autoAnswer } = await import("@/lib/profile/auto-answer");
  const ctx = { resumeText: "AI Software Engineer, Optum\n• Owned design and deployment of distributed ML pipeline components\nSkills: SageMaker, TensorFlow, scikit-learn", resume: null };
  expect(autoAnswer("Understanding of machine learning workflows, model training, and deployment in cloud environments?", ["Yes", "No"], ctx, "choice")).toBe("Yes");
  expect(autoAnswer("5. Do you have hands-on experience developing and deploying Machine Learning models?", ["Yes", "No"], ctx, "choice")).toBe("Yes");
});

test("certification questions use only real certifications", async () => {
  const { autoAnswer } = await import("@/lib/profile/auto-answer");
  const ctx = { resumeText: "SKILLS\nAWS, GCP, Azure\nCERTIFICATIONS & ACHIEVEMENTS\n• Oracle Cloud Infrastructure Multicloud Architect - Oracle\n• OCI AI & Data Platform - Oracle\n", resume: null };
  expect(autoAnswer("Do you have certification with GCP or AWS? If so, which certification?", [], ctx)).toMatch(/^No AWS\/GCP certification|^No GCP\/AWS certification/);
  expect(autoAnswer("Do you currently hold an AWS Certified Solutions Architect – Professional certification?", ["Yes", "No"], ctx, "choice")).toBe("No");
  expect(autoAnswer("Do you hold an Oracle Cloud certification?", ["Yes", "No"], ctx, "choice")).toBe("Yes");
});

test("place suggestion picks the city in his state", async () => {
  const { pickPlaceOption } = await import("@/lib/apply/browser");
  expect(pickPlaceOption("New Haven, Connecticut, United States", ["New Haven, IN, USA", "New Haven, CT, USA", "Ansonia, CT, USA"])).toBe(1);
  expect(pickPlaceOption("New Haven, Connecticut, United States", ["Ansonia, CT, USA"])).toBe(-1);
});

test("SMS opt-in radio picks No", async () => {
  const { ruleAnswer } = await import("@/lib/profile/rules");
  expect(ruleAnswer("Check Yes or No to indicate your agreement to receive text message updates from Mod Op regarding your job application.", ["Yes - I consent to receiving text messages", "No - I do not consent to receiving text messages"], () => null)).toEqual({ value: "No - I do not consent to receiving text messages" });
  expect(ruleAnswer("Check Yes or No to indicate your agreement to receive text message updates.", ["Yes - I consent to receiving text messages", "No - I do not consent to receiving text messages"], (k) => (k === "sms_consent" ? "Yes" : null))).toEqual({ value: "Yes - I consent to receiving text messages" });
});

test("salary labels and posted-base yes/no", async () => {
  const { isSalaryExpectation } = await import("@/lib/apply/browser");
  const { ruleAnswer } = await import("@/lib/profile/rules");
  expect(isSalaryExpectation("What is your desired salary range? A numerical answer is required")).toBe(true);
  expect(isSalaryExpectation("Desired hourly rate")).toBe(false);
  const none = () => null;
  expect(ruleAnswer("The base salary is $110,000. Does that work for you?", ["Yes", "No"], none)).toEqual({ value: "Yes" });
  expect(ruleAnswer("The base salary is $95,000. Does that work for you?", ["Yes", "No"], none)).toEqual({ value: "Yes" });
  expect(ruleAnswer("The base salary is $80,000. Does that work for you?", ["Yes", "No"], none)).toMatchObject({ leave: true });
});
