import { describe, expect, it } from "vitest";
import { triageQuestions } from "@/lib/extension/tailor-fill";
import type { AutoContext } from "@/lib/profile/auto-answer";

const ctx: AutoContext = {
  resumeText: "Khaja Mohammed. Senior Python developer. 6 years of Python, SQL, AWS, and Django at Optum and Exelon.",
  resume: null,
  job: { title: "Python Developer", companyName: "Acme" },
  skills: ["Python", "SQL"],
};

describe("Tailor & Fill question triage", () => {
  it("flags sensitive questions and never sends them to the AI", () => {
    const r = triageQuestions([{ label: "Social security number", required: true }, { label: "Do you consent to a background check?", required: false }], ctx);
    expect(r.forAi).toHaveLength(0);
    // SSN is hard-sensitive; background-check consent is the consent tier (only a saved answer fills it).
    expect(r.flagged.map((f) => f.reason)).toEqual(["sensitive", "consent"]);
  });

  it("sends only required, non-sensitive free-text questions to the AI", () => {
    const r = triageQuestions([{ label: "Describe a time you mentored a teammate on a hard bug.", required: true }, { label: "Anything else?", required: false }], ctx);
    expect(r.forAi.map((q) => q.label)).toEqual(["Describe a time you mentored a teammate on a hard bug."]);
    expect(r.flagged).toHaveLength(0);
  });

  it("flags a required question the AI may not touch (EEO, pay, visa) as needs-you", () => {
    const r = triageQuestions([{ label: "What is your desired salary?", required: true }, { label: "Gender", options: ["Male", "Female"], kind: "choice", required: false }], ctx);
    expect(r.forAi).toHaveLength(0);
    expect(r.flagged).toEqual([{ label: "What is your desired salary?", reason: "needs_you" }]);
  });
});
