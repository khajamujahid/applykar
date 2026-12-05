import { afterEach, describe, expect, it, vi } from "vitest";
import { autoAnswer, disciplineFallback } from "@/lib/profile/auto-answer";
import { agreeAnswer, ruleAnswer } from "@/lib/profile/rules";
import { matchAnswerKey, matchOption } from "@/lib/profile/answer-catalog";
import { lacksClearance, pickJobs, requiresClearance } from "@/lib/apply/auto-pick";
import { uploadResumeForCertifications } from "@/lib/apply/resume-upload";
import { parseResumeText } from "@/lib/resume/parse-text";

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
const saved = (k: string) => ({ legal_name: "Khaja Mujahiddin Mohammed" } as Record<string, string>)[k] ?? null;

describe("Applicant Initials", () => {
  it("answers with the first letter of each legal-name token", () => {
    expect(ruleAnswer("Applicant Initials:", [], saved)).toEqual({ value: "KMM" });
    expect(ruleAnswer("Initials", [], saved)).toEqual({ value: "KMM" });
    expect(ruleAnswer("Please enter your initials*", [], saved)).toEqual({ value: "KMM" });
  });
  it("does not fire on full signature attestations", () => {
    // The plain-initials rule stays out; the existing approved-agreement path (agree: true) still owns attestations.
    const r = ruleAnswer("By typing your initials you attest that all information above is true", [], saved);
    expect(r).not.toEqual({ value: "KMM" });
  });
});

describe("Completed Bachelors (no leading verb)", () => {
  it("answers Yes for the Master's holder on every wording", () => {
    for (const q of ["Have you completed the following level of education: Bachelors", "Completed Bachelors", "Completed Bachelor's", "Bachelor's degree completed", "Completed Bachelors*"]) {
      expect(autoAnswer(q, ["Yes", "No"], ctx as never, "choice"), q).toBe("Yes");
    }
  });
  it("maps Yes to a Breezy Y / N dropdown", () => {
    expect(matchOption("Yes", ["Y", "N"])).toBe("Y");
    expect(matchOption("No", ["Y", "N"])).toBe("N");
  });
  it("completed a Doctorate he does not hold is No", () => {
    expect(autoAnswer("Completed Doctorate", ["Yes", "No"], ctx as never, "choice")).toBe("No");
  });
});

describe("Discipline fallback", () => {
  it("Data Science, then Computer Science, then related fields, then Other", () => {
    expect(disciplineFallback(["Biology", "Computer Science", "Data Science", "Other"])).toBe("Data Science");
    expect(disciplineFallback(["Biology", "Computer Science", "Other"])).toBe("Computer Science");
    expect(disciplineFallback(["Biology", "Applied Mathematics", "Other"])).toBe("Applied Mathematics");
    expect(disciplineFallback(["Biology", "Other"])).toBe("Other");
    expect(disciplineFallback(["Biology", "Chemistry"])).toBeNull();
  });
});

describe("Recruitee privacy consent and Breezy state / location", () => {
  it("agrees to the lone privacy-policy checkbox", () => {
    expect(agreeAnswer("Legal Agreements", ["I agree to the company privacy policy"], saved)).toMatchObject({ value: "I agree to the company privacy policy", agree: true });
    expect(matchOption("I agree to the company privacy policy", ["I agree to the company privacy policy"])).toBe("I agree to the company privacy policy");
  });
  it("state list without Connecticut -> Other; with Connecticut -> Connecticut", () => {
    expect(ruleAnswer("Which state do you currently live in?", ["DC", "VA", "TX", "GA", "FL", "MD", "Other"], saved)).toEqual({ value: "Other" });
    expect(ruleAnswer("Which state do you currently live in?", ["NY", "CT", "Other"], saved)).toEqual({ value: "CT" });
  });
  it("applying-for location picks the state nearest Connecticut", () => {
    expect(ruleAnswer("Which location are you applying for", ["VA, US", "TX, US", "FL, US", "DC, US", "MD, US"], saved)).toEqual({ value: "MD, US" });
  });
  it("authorized without sponsorship maps to work authorization, not the sponsorship No", () => {
    expect(matchAnswerKey("Are you legally authorized to work in the U.S. without current or future visa sponsorship?")).toBe("work_authorization");
    expect(matchAnswerKey("Will you now or in the future require sponsorship?")).toBe("sponsorship");
  });
});

describe("certification file upload", () => {
  it("only attaches the resume to a required certifications file box", async () => {
    const calls: unknown[] = [];
    const mk = (heading: string, required: boolean, has = false) => ({
      evaluate: async () => ({ heading, required, has }),
      setInputFiles: async (p: unknown) => void calls.push(p),
    });
    const inputs = [mk("Upload your resume*", true), mk("If you hold any certifications, please list them and upload a copy.*", true), mk("Optional certifications", false)];
    const page = { locator: () => ({ count: async () => inputs.length, nth: (n: number) => inputs[n] }) };
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const p = `${os.tmpdir()}/ja30-resume.pdf`;
    await fs.writeFile(p, "%PDF-1.4\n1 0 obj<<>>endobj\n");
    expect(await uploadResumeForCertifications(page as never, p)).toBe(1);
    expect(calls).toHaveLength(1);
  });
});

describe("clearance skip", () => {
  it("detects explicit clearance requirements", () => {
    for (const t of ["Must hold an active TS/SCI clearance", "Top Secret clearance required", "Active Secret clearance", "Subject to ITAR restrictions", "must have a security clearance"]) expect(requiresClearance(t), t).toBe(true);
    expect(requiresClearance("Active Secret clearance preferred. US Citizens only.")).toBe(false);
    expect(requiresClearance("We build secret sauce for pizza and clear the backlog")).toBe(false);
    expect(requiresClearance("Senior Backend Engineer, Python and AWS")).toBe(false);
  });
  it("applies only when the saved answer is No / None and the resume mentions no clearance", () => {
    expect(lacksClearance("No active clearance", "Python, AWS")).toBe(true);
    expect(lacksClearance("None", "Python, AWS")).toBe(true);
    expect(lacksClearance("Yes, Secret", "Python")).toBe(false);
    expect(lacksClearance("No", "Held a Secret clearance at Acme")).toBe(false);
    expect(lacksClearance(null, "Python")).toBe(false);
  });
  it("pickJobs drops clearance jobs only when skipClearance is on", () => {
    const base = { score: 90, jobType: "full_time" as const, w2Only: false, usScope: "us" as const, applicationStatus: null };
    const ranked = [{ ...base, id: "a", clearanceRequired: true }, { ...base, id: "b" }];
    const opts = { types: ["full_time" as const], skipW2Only: false, usaOnly: false, minScore: 0, limit: 5, supported: () => true };
    expect(pickJobs(ranked as never, { ...opts, skipClearance: true })).toEqual(["b"]);
    expect(pickJobs(ranked as never, opts)).toEqual(["a", "b"]);
  });
});

describe("Gemini $0 fallback", () => {
  const env = { ...process.env };
  afterEach(() => {
    vi.resetModules();
    process.env = { ...env };
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const ok = (model: string) => new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }], model }), { status: 200 });

  it("is not used without GEMINI_API_KEY", async () => {
    delete process.env.GEMINI_API_KEY;
    process.env.AI_GATEWAY_API_KEY = "gw-test";
    const fetchMock = vi.fn(async (_u: string | URL | Request) => new Response(JSON.stringify({ error: { message: "add a credit card", type: "customer_verification_required" } }), { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const { chat } = await import("@/lib/ai/gateway");
    const r = await chat([{ role: "user", content: "x" }]);
    expect(r).toMatchObject({ ok: false });
    expect(fetchMock.mock.calls.every((c) => String(c[0]).includes("ai-gateway.vercel.sh"))).toBe(true);
  });
  it("falls back to Gemini's OpenAI-compatible endpoint when GEMINI_API_KEY is set", async () => {
    process.env.GEMINI_API_KEY = "gem-test";
    delete process.env.GEMINI_MODEL;
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.VERCEL_OIDC_TOKEN;
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => ok("gemini-2.5-flash"));
    vi.stubGlobal("fetch", fetchMock);
    const { chat } = await import("@/lib/ai/gateway");
    const r = await chat([{ role: "user", content: "x" }], { json: true });
    expect(r).toMatchObject({ ok: true, content: "hi", model: "gemini-2.5-flash" });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.model).toBe("gemini-2.5-flash");
    expect(body.response_format).toEqual({ type: "json_object" });
    expect((init as RequestInit).headers).toMatchObject({ authorization: "Bearer gem-test" });
  });
  it("uses GEMINI_MODEL and keeps the gateway primary", async () => {
    process.env.GEMINI_API_KEY = "gem-test";
    process.env.GEMINI_MODEL = "gemini-2.5-flash-lite";
    process.env.AI_GATEWAY_API_KEY = "gw-test";
    const fetchMock = vi.fn(async (url: string | URL | Request) => (String(url).includes("ai-gateway") ? ok("google/gemini-2.5-flash") : ok("gemini-2.5-flash-lite")));
    vi.stubGlobal("fetch", fetchMock);
    const { chat } = await import("@/lib/ai/gateway");
    const r = await chat([{ role: "user", content: "x" }]);
    expect(r).toMatchObject({ ok: true, model: "google/gemini-2.5-flash" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
