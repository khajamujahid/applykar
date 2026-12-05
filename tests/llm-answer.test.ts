import { describe, expect, it, vi } from "vitest";
import { planForm, type FormQuestion } from "@/lib/apply/plan";
import { defaultAnswers } from "@/lib/profile/defaults";
import { autoAnswer, isNonEnglishForm, type AutoContext } from "@/lib/profile/auto-answer";
import { acceptLlmAnswer, draftAnswersWithLlm, fillMissingWithLlm, llmEligible, persistableAnswer, type LlmQuestion } from "@/lib/profile/llm-answer";
import { excludedSourcesForRuntime, proofNoteFor } from "@/lib/apply/pipeline";
import type { ChatResult } from "@/lib/ai/gateway";

const ctx: AutoContext = {
  resumeText: "Khaja Mujahiddin. AI Software Engineer at Optum (Jul 2025 - Present). Python, AWS, Kafka. Software Engineer at McKesson (Feb 2017 - Jun 2019).",
  job: { title: "Backend Engineer", companyName: "WHOOP" },
  resume: {
    workExperience: [
      { role: "AI Software Engineer", company: "Optum", startDate: "Jul 2025", endDate: "Present", responsibilities: ["Built Python and Kafka data pipelines on AWS that served 2M members"], technologies: ["Python"] },
      { role: "Software Engineer", company: "McKesson", startDate: "Feb 2017", endDate: "Jun 2022", responsibilities: ["Delivered backend services in Python for pharmacy systems"], technologies: ["Python"] },
    ],
    education: [],
    skillCategories: [{ name: "Core", skills: ["Python", "AWS", "Kafka"] }],
  } as never,
};
const ok = (content: string): ChatResult => ({ ok: true, content, toolCalls: [], model: "test" });

describe("llm eligibility", () => {
  it("skips EEO, DOB, salary, visa, attestations and contact fields", () => {
    for (const label of ["Gender", "Are you a protected veteran?", "Date of birth", "Desired salary", "Will you require visa sponsorship?", "I certify that the above is true", "Race / ethnicity", "Phone", "LinkedIn profile", "Upload resume"]) {
      expect(llmEligible({ label, kind: label.startsWith("Upload") ? "file" : "text" })).toBe(false);
    }
  });
  it("allows real screening questions", () => {
    expect(llmEligible({ label: "Describe your experience building data pipelines", kind: "text" })).toBe(true);
    expect(llmEligible({ label: "What makes you interested in this team?", kind: "text" })).toBe(true);
  });
});

describe("draftAnswersWithLlm", () => {
  it("makes one batched call and keeps only valid answers", async () => {
    const chat = vi.fn(async () => ok(JSON.stringify({ answers: [{ i: 0, answer: "I built Python and Kafka pipelines on AWS at Optum." }, { i: 1, answer: "Expert" }, { i: 2, answer: "Intermediate" }] })));
    const qs: LlmQuestion[] = [
      { id: "a", label: "Describe a data pipeline you built", options: [], kind: "text" },
      { id: "b", label: "Kafka level", options: ["Beginner", "Intermediate", "Advanced"], kind: "choice" },
      { id: "c", label: "Python level", options: ["Beginner", "Intermediate", "Advanced"], kind: "choice" },
      { id: "d", label: "Gender", options: ["Male", "Female"], kind: "choice" },
    ];
    const out = await draftAnswersWithLlm(qs, { ...ctx, jobDescription: "Kafka, Python" }, { chat });
    expect(chat).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify((chat.mock.calls[0] as unknown[])[0]);
    expect(sent).not.toContain("Gender");
    expect(out).toEqual({ a: "I built Python and Kafka pipelines on AWS at Optum.", c: "Intermediate" });
  });
  it("falls back quietly on gateway errors and bad JSON", async () => {
    const q: LlmQuestion[] = [{ id: "q", label: "Describe a project you are proud of", options: [], kind: "text" }];
    expect(await draftAnswersWithLlm(q, ctx, { chat: async () => ({ ok: false, code: "billing", error: "no credit" }) })).toEqual({});
    expect(await draftAnswersWithLlm(q, ctx, { chat: async () => ok("not json") })).toEqual({});
    expect(await draftAnswersWithLlm(q, ctx, { chat: async () => { throw new Error("boom"); } })).toEqual({});
  });
  it("rejects null-ish text and off-list options", () => {
    expect(acceptLlmAnswer({ id: "x", label: "x", options: [], kind: "text" }, "N/A")).toBeNull();
    expect(acceptLlmAnswer({ id: "x", label: "x", options: ["Yes", "No"], kind: "choice" }, "yes")).toBe("Yes");
    expect(acceptLlmAnswer({ id: "x", label: "x", options: ["Yes", "No"], kind: "choice" }, "Maybe later")).toBeNull();
  });
});

describe("fillMissingWithLlm", () => {
  it("fills missing required questions and marks the plan ready", async () => {
    const questions: FormQuestion[] = [{ id: "q1", label: "Describe your approach to code review*", required: true, kind: "text", options: [] }];
    const plan = planForm(questions, defaultAnswers(), { name: "Khaja Mujahiddin Mohammed", email: "k@example.com" });
    expect(plan.ready).toBe(false);
    const accepted = await fillMissingWithLlm(plan, questions, async (qs) => Object.fromEntries(qs.map((q) => [q.id, "I review for correctness and tests."])));
    expect(accepted).toHaveLength(1);
    expect(plan.ready).toBe(true);
    expect(plan.answers.find((a) => a.id === "q1")?.value).toBe("I review for correctness and tests.");
  });
  it("never sends sensitive missing items and survives a throwing answerer", async () => {
    const questions: FormQuestion[] = [{ id: "q1", label: "Social Security Number", required: true, kind: "text", options: [] }];
    const plan = planForm(questions, [], undefined);
    const llm = vi.fn(async () => { throw new Error("x"); });
    expect(await fillMissingWithLlm(plan, questions, llm)).toEqual([]);
    expect(llm).not.toHaveBeenCalled();
    expect(plan.ready).toBe(false);
  });
});

describe("new deterministic rules", () => {
  it("plain Date -> today MM/DD/YYYY", () => {
    expect(autoAnswer("Date*", [], ctx)).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(autoAnswer("Signature date", [], ctx)).toBeNull();
  });
  it("Why <Company>? -> why-this-role answer", () => {
    const a = autoAnswer("Why WHOOP?", [], ctx);
    expect(a).toContain("WHOOP");
    expect(a).toMatch(/^I'm interested in/);
  });
  it("commercial experience -> Yes / years from the resume", () => {
    expect(autoAnswer("Do you have commercial software development experience?", ["Yes", "No"], ctx)).toBe("Yes");
    expect(autoAnswer("Do you have 5+ years of commercial engineering experience?", ["Yes", "No"], ctx)).toBe("Yes");
    expect(Number(autoAnswer("How many years of commercial experience do you have?", [], ctx))).toBeGreaterThanOrEqual(5);
  });
  it("non-English forms are detected", () => {
    expect(isNonEnglishForm(["Volledige naam", "E-mail", "Telefoon", "CV"])).toBe(true);
    expect(isNonEnglishForm(["Vorname", "Nachname", "E-Mail", "Lebenslauf"])).toBe(true);
    expect(isNonEnglishForm(["First name", "Last name", "Email", "Phone", "Why WHOOP?"])).toBe(false);
  });
});

describe("persistableAnswer", () => {
  it("keeps generic answers, drops company-specific or long ones", () => {
    expect(persistableAnswer({ label: "Describe your approach to code review", answer: "I review for correctness and tests." }, "WHOOP")).toBe(true);
    expect(persistableAnswer({ label: "Why WHOOP?", answer: "Short." }, "WHOOP")).toBe(false);
    expect(persistableAnswer({ label: "Why this role?", answer: "Short." }, "WHOOP")).toBe(false);
    expect(persistableAnswer({ label: "Tell us about yourself", answer: "I like WHOOP." }, "WHOOP")).toBe(false);
    expect(persistableAnswer({ label: "Tell us about yourself", answer: "x".repeat(241) }, "WHOOP")).toBe(false);
  });
});

describe("pipeline helpers", () => {
  it("failed rows always get a proofNote", () => {
    expect(proofNoteFor({ status: "failed", proofNote: null, error: "Stopped after 300s" })).toBe("Stopped after 300s");
    expect(proofNoteFor({ status: "failed", proofNote: null })).toMatch(/could not be completed/);
    expect(proofNoteFor({ status: "applied", proofNote: "Thanks" })).toBe("Thanks");
  });
  it("Vercel leaves Workday/iCIMS/Amazon for the GitHub worker; Workday/SmartRecruiters stay off both clouds (extension)", () => {
    expect(excludedSourcesForRuntime({ VERCEL: "1" } as unknown as NodeJS.ProcessEnv)).toEqual(["workday", "icims", "amazon", "smartrecruiters"]);
    expect(excludedSourcesForRuntime({ GITHUB_ACTIONS: "true" } as unknown as NodeJS.ProcessEnv)).toEqual(["workday", "smartrecruiters"]);
    expect(excludedSourcesForRuntime({} as unknown as NodeJS.ProcessEnv)).toEqual([]);
  });
});
