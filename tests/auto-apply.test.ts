import { describe, expect, it } from "vitest";
import { parseResumeText, validateTailored } from "@/lib/resume/parse-text";
import { autoAnswer, skillYears, totalYears } from "@/lib/profile/auto-answer";
import { normalizeAddressAnswers, splitUsAddress } from "@/lib/profile/address";
import { planForm } from "@/lib/apply/plan";
import { tailorResume } from "@/lib/resume/tailor";
import { renderResumeHtml } from "@/lib/resume/render";
import { CONFIRM_RE } from "@/lib/apply/browser";

const TEXT = `Jane Tester
Austin, Texas, United States | jane@example.com | (512) 555-0100 | github.com/janetester |
linkedin.com/in/jane-tester | jane.dev
PROFESSIONAL SUMMARY
Software Engineer with 7+ years building backend services with Python, Kafka and AWS.
WORK EXPERIENCE
Senior Software Engineer Mar 2022 - Present
Acme Health
• Built Python/FastAPI microservices on AWS with Kafka streaming, cutting latency by
30% for claims workflows
• Led a team of 3 engineers and ran code reviews
Software Engineer Jan 2018 - Feb 2022
Widget Co (Client: Big Bank)
• Developed React and TypeScript dashboards backed by PostgreSQL
• Wrote Java Spring Boot APIs with Kafka consumers
SKILLS
Languages: Python, Java, TypeScript, SQL
Cloud/DevOps: AWS (Lambda, S3), Docker, Kubernetes
AI/ML: LLMs (GPT-4, Claude), RAG, LangChain
EDUCATION
State University
Master of Science (M.S.), Computer Science Aug 2015 - May 2017
PROJECTS
Search Tool (Python, pgvector)
• Built a semantic search API with pgvector, cutting retrieval latency from 2s
to 1s
CERTIFICATIONS & ACHIEVEMENTS
• AWS Solutions Architect - Amazon
`;

const resume = parseResumeText(TEXT)!;
const ctx = { resumeText: TEXT, resume };

describe("resume text parser", () => {
  it("keeps facts verbatim", () => {
    expect(resume.personalInformation).toMatchObject({ firstName: "Jane", lastName: "Tester", email: "jane@example.com", city: "Austin" });
    expect(resume.workExperience.map((w) => [w.role, w.company, w.startDate, w.endDate])).toEqual([
      ["Senior Software Engineer", "Acme Health", "Mar 2022", "Present"],
      ["Software Engineer", "Widget Co (Client: Big Bank)", "Jan 2018", "Feb 2022"],
    ]);
    expect(resume.workExperience[0].responsibilities[0]).toContain("cutting latency by 30% for claims workflows");
    expect(resume.education[0]).toMatchObject({ university: "State University", degree: "Master of Science (M.S.)", major: "Computer Science", endDate: "May 2017" });
    expect(resume.skillCategories.map((c) => c.name)).toEqual(["Languages", "Cloud/DevOps", "AI/ML"]);
    expect(resume.skillCategories[1].skills).toContain("AWS (Lambda, S3)");
    expect(resume.projects).toHaveLength(1);
    expect(resume.projects[0].details[0]).toContain("from 2s to 1s");
    expect(resume.certifications[0]).toEqual({ name: "AWS Solutions Architect", issuingOrganization: "Amazon" });
  });
  it("returns null for non-resumes", () => expect(parseResumeText("hello world")).toBeNull());
});

describe("tailoring validator", () => {
  it("accepts a tailored resume for several JDs and keeps titles/companies/dates", async () => {
    for (const description of ["Kafka streaming AWS Python backend", "React TypeScript frontend dashboards", "LLM RAG LangChain AI engineer"]) {
      const t = await tailorResume(resume, { title: "Engineer", companyName: "X", description }, { useAi: false });
      expect(validateTailored(resume, t.data)).toBeNull();
      const html = renderResumeHtml(t.data).replace(/<span class="ini">([^<]*)<\/span>/g, "$1");
      expect(html).toContain("Carlito");
      expect(html.indexOf("Work Experience")).toBeLessThan(html.indexOf("Skills"));
    }
  });
  it("rejects a changed company, date or contact", () => {
    const bad = structuredClone(resume);
    bad.workExperience[0].company = "Other Inc";
    expect(validateTailored(resume, bad)).toMatch(/changed/);
    const bad2 = structuredClone(resume);
    bad2.workExperience[1].endDate = "Mar 2022";
    expect(validateTailored(resume, bad2)).toMatch(/changed/);
    const bad3 = structuredClone(resume);
    bad3.personalInformation.email = "x@y.com";
    expect(validateTailored(resume, bad3)).toMatch(/contact/);
  });
});

describe("resume-based auto answers", () => {
  it("computes years", () => {
    expect(totalYears(ctx)).toBe(7);
    expect(skillYears("Kafka", ctx)).toBeGreaterThanOrEqual(8);
    expect(skillYears("Rust", ctx)).toBe(0);
  });
  it("answers skill and list questions truthfully", () => {
    expect(autoAnswer("Do you have experience working in react, Vue or Angular? if so, which one?", [], ctx)).toBe("Yes - React");
    expect(autoAnswer("Do you have experience with Rust?", ["Yes", "No"], ctx)).toBe("No");
    expect(autoAnswer("How many years of experience do you have with Kafka?", ["0-2 years", "3-5 years", "6+ years"], ctx)).toBe("6+ years");
    expect(autoAnswer("Do you currently use AI tools in your workflows? If so which ones?", [], ctx)).toMatch(/^Yes - .*GPT-4.*Claude/);
    expect(autoAnswer("Date Available", [], ctx)).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
  });
  it("drafts free text only from real bullets", () => {
    const a = autoAnswer("Tell me about a time you led a team and handled code reviews. What was the outcome?", [], ctx)!;
    expect(a).toContain("Acme Health");
    expect(a).toMatch(/led a team of 3 engineers/i);
  });
  it("never answers sensitive questions", () => {
    for (const q of ["Social Security Number", "Signature", "I attest under penalty of perjury", "Driver's license number"]) expect(autoAnswer(q, [], ctx)).toBeNull();
  });
  it("plugs into planForm for required unknowns only", () => {
    const plan = planForm(
      [
        { id: "a", label: "Do you have experience with Python?", required: true, kind: "choice", options: ["Yes", "No"] },
        { id: "b", label: "Social Security Number", required: true, kind: "text", options: [] },
      ],
      [],
      { name: "Jane Tester", email: "jane@example.com" },
      (label, options, kind) => autoAnswer(label, options, ctx, kind),
    );
    expect(plan.answers.map((p) => p.value)).toEqual(["Yes"]);
    expect(plan.auto).toHaveLength(1);
    expect(plan.missing).toEqual(["Social Security Number"]);
  });
});

describe("address + confirmation", () => {
  it("splits a typed full address", () => {
    expect(splitUsAddress("14 vine st - 2, new haven, CT 06519")).toEqual({ street: "14 vine st - 2", city: "New Haven", state: "Connecticut", zip: "06519" });
    const out = normalizeAddressAnswers([{ key: "address_line1", question: "Street address", answer: "1 Main St, Austin, TX 78701" }]);
    expect(out.find((a) => a.key === "postal_code")?.answer).toBe("78701");
    expect(out.find((a) => a.key === "address_line1")?.answer).toBe("1 Main St");
  });
  it("recognises confirmation pages only", () => {
    for (const t of ["Application submitted!", "Thank you for applying to Acme", "Thanks for your application", "Your application was successfully submitted"]) expect(CONFIRM_RE.test(t)).toBe(true);
    for (const t of ["Submit application", "Please fix the errors below", "Apply for this job"]) expect(CONFIRM_RE.test(t)).toBe(false);
  });
});

describe("yes/no topic questions", () => {
  it("answers N+ years and unknown topics honestly", () => {
    expect(autoAnswer("Do you have 3+ years of experience with Python?", [], ctx)).toBe("Yes");
    expect(autoAnswer("Do you have 10+ years of experience with Python?", ["Yes", "No"], ctx)).toBe("No");
    expect(autoAnswer("Do you have familiarity with public health or infectious disease data?", [], ctx)).toBe("No");
    expect(autoAnswer("Have you worked on claims workflows with low latency?", [], ctx)).toBe("Yes");
  });
});

describe("minor-only questions", () => {
  it("prefers not applicable", () => {
    expect(autoAnswer("If you are under 18 years of age, can you provide required proof of your eligibility to work?", ["Yes", "No", "N/A - I am over 18"], ctx)).toBe("N/A - I am over 18");
  });
});

describe("factual fields", () => {
  it("uses the latest role and never pastes bullets into short fields", () => {
    const work = ctx.resume!.workExperience[0]!;
    expect(autoAnswer("Who is your current or previous employer?", [], ctx)).toBe(work.company);
    expect(autoAnswer("What is your current or previous job title?", [], ctx)).toBe(work.role);
    expect(autoAnswer("Did someone from Acme refer you for this position?", [], ctx)).toBe("No");
    expect(autoAnswer("What is your favorite internal team codename at our company?", [], ctx)).toBeNull();
  });
});

import { sameValue } from "@/lib/apply/browser";
describe("sameValue", () => {
  it("accepts site formatting of phone numbers", () => {
    expect(sameValue("347-736-5812", "3477365812")).toBe(true);
    expect(sameValue("+1 347 736 5812", "3477365812")).toBe(true);
    expect(sameValue("34773658123477365812", "3477365812")).toBe(false);
    expect(sameValue("New Haven ", "new haven")).toBe(true);
    expect(sameValue("Boston", "New Haven")).toBe(false);
  });
});

describe("degree", () => {
  it("matches the resume degree to the options", () => {
    const top = ctx.resume!.education[0]!.degree;
    const want = /master/i.test(top) ? "Master's Degree" : "Bachelor's Degree";
    expect(autoAnswer("Degree", ["High School", "Bachelor's Degree", "Master's Degree", "Doctorate"], ctx)).toBe(want);
  });
});

describe("clearance", () => {
  it("never claims a clearance the resume lacks", () => {
    expect(autoAnswer("If you have a clearance, what agency is it affiliated with?", ["DoD", "DOE", "None / Not applicable"], ctx)).toBe("None / Not applicable");
    expect(autoAnswer("Do you have an active security clearance?", [], ctx)).toBe("No");
  });
});
