/** JA-33: LLM reliability (logging, thinking off, 429 backoff, index dropdowns), sensitive tiers, queue, Workday logic, JD pre-filter. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { backoffMs, chat, redact, setLlmLogger, thinkingOff, type LlmCallLog } from "@/lib/ai/gateway";
import { draftAnswersWithLlm, llmEligible, resolveLlmAnswer, type LlmStats } from "@/lib/profile/llm-answer";
import { autoAnswer, clearanceStatusQuestion, sensitiveTier, type AutoContext } from "@/lib/profile/auto-answer";
import { consentAnswer, triageQuestions } from "@/lib/extension/tailor-fill";
import { rankMissing } from "@/lib/services/missing-report";
import { excludedUrlRe } from "@/lib/apply/pipeline";
import { classifyQueueRow, isWorkdayHost, type QueueRow } from "@/lib/extension/queue";
import { descriptionBlocker, isNonEnglishDescription } from "@/lib/apply/auto-pick";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const WD = require("../extension/workday-logic.js") as { decide: (s: Record<string, unknown>) => { action: string; reason?: string; password?: string; mode?: string }; stepSignature: (h: string, p: string, f: string[]) => string };

const ctx: AutoContext = { resumeText: "Khaja. Senior Python developer, 6 years: Python, SQL, AWS at Optum (Jan 2023 - Present) and Exelon.", resume: null, job: { title: "Python Developer", companyName: "Acme" }, skills: ["Python"] };

const ok = (content: string, model = "gemini-2.5-flash") => new Response(JSON.stringify({ model, choices: [{ message: { content } }] }), { status: 200 });
const err = (status: number, message: string, headers: Record<string, string> = {}) => new Response(JSON.stringify([{ error: { code: status, message, status: status === 429 ? "RESOURCE_EXHAUSTED" : "X" } }]), { status, headers });

describe("gateway reliability", () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
    vi.unstubAllGlobals();
    setLlmLogger((e) => console.log(JSON.stringify(e)));
  });

  it("turns thinking off per model family", () => {
    expect(thinkingOff("gemini", "gemini-2.5-flash")).toEqual({ extra_body: { google: { thinking_config: { thinking_budget: 0 } } } });
    expect(thinkingOff("gemini", "gemini-3.5-flash-lite")).toEqual({ reasoning_effort: "minimal" });
    expect(thinkingOff("gateway", "google/gemini-2.5-flash")).toEqual({ providerOptions: { google: { thinkingConfig: { thinkingBudget: 0 } } } });
  });

  it("backs off exponentially and honours Retry-After", () => {
    expect(backoffMs(1, null, () => 0)).toBe(1000);
    expect(backoffMs(3, null, () => 0)).toBe(4000);
    expect(backoffMs(1, "3", () => 0)).toBe(3000);
    expect(backoffMs(1, "120", () => 0)).toBe(15000);
  });

  it("retries a 429, logs every attempt without secrets, and sends thinking_budget 0", async () => {
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.VERCEL_OIDC_TOKEN;
    process.env.GEMINI_API_KEY = "AIzaTESTKEY000000000000000000000";
    delete process.env.GEMINI_MODEL;
    const bodies: Record<string, unknown>[] = [];
    const replies = [err(429, "Resource exhausted"), ok('{"ok":true}')];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return replies.shift()!; }));
    const logs: LlmCallLog[] = [];
    setLlmLogger((e) => logs.push(e));
    const sleeps: number[] = [];
    const r = await chat([{ role: "user", content: "hi" }], { json: true, timeoutMs: 20_000, purpose: "test" }, { sleep: async (ms) => { sleeps.push(ms); } });
    expect(r.ok).toBe(true);
    expect(logs.map((l) => [l.ok, l.status ?? null, l.attempt])).toEqual([[false, 429, 1], [true, null, 2]]);
    expect(sleeps).toHaveLength(1);
    expect(JSON.stringify(logs)).not.toContain("AIza");
    expect(bodies[0]).toMatchObject({ model: "gemini-2.5-flash", extra_body: { google: { thinking_config: { thinking_budget: 0 } } } });
  });

  it("falls through to the lite model when the main one is retired or still rate-limited", async () => {
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.VERCEL_OIDC_TOKEN;
    process.env.GEMINI_API_KEY = "AIzaTESTKEY000000000000000000000";
    const models: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      models.push(body.model);
      return body.model === "gemini-2.5-flash" ? err(404, "no longer available") : ok('{"ok":true}', body.model);
    }));
    setLlmLogger(() => undefined);
    const r = await chat([{ role: "user", content: "hi" }], { timeoutMs: 20_000 }, { sleep: async () => undefined });
    expect(r.ok && r.model).toBe("gemini-3.5-flash-lite");
    expect(models).toEqual(["gemini-2.5-flash", "gemini-3.5-flash-lite"]);
  });

  it("redacts keys from error text", () => {
    expect(redact("bad key AIzaSyAbcdefghijklmnopqrstuvwxyz123 and Bearer abc.def")).toBe("bad key [key] and Bearer [redacted]");
  });
});

describe("LLM answers", () => {
  const q = { id: "q1", label: "Company size of your current employer", options: ["1-50", "51-500", "500-1000 employees", "1000+ employees"], kind: "choice" as const };

  it("uses the returned option index (no paraphrase drops)", () => {
    expect(resolveLlmAnswer(q, { answer: null, option: 3 })).toBe("1000+ employees");
    expect(resolveLlmAnswer(q, { answer: "3", option: null })).toBe("1000+ employees");
    expect(resolveLlmAnswer(q, { answer: null, option: 9 })).toBeNull();
    expect(resolveLlmAnswer(q, { answer: "1000+ employees", option: null })).toBe("1000+ employees");
  });

  it("sends numbered options, asks for the index, and reports stats", async () => {
    let sent = "";
    let opts: Record<string, unknown> = {};
    const stats: LlmStats[] = [];
    const out = await draftAnswersWithLlm(
      [q, { id: "q2", label: "Seniority level", options: ["Junior", "Mid-level", "Senior"], kind: "choice" }, { id: "q3", label: "Describe a data pipeline you built", options: [], kind: "text" }],
      ctx,
      {
        chat: async (messages, o) => { sent = String(messages[1]!.content); opts = o as Record<string, unknown>; return { ok: true, content: '{"answers":[{"i":0,"option":3},{"i":1,"answer":"Senior-ish","option":null},{"i":2,"answer":"I built Python ETL pipelines on AWS."}]}', toolCalls: [], model: "m" }; },
        onStats: (s) => stats.push(s),
      },
    );
    expect(sent).toContain('"n":3');
    expect(opts).toMatchObject({ json: true, purpose: "form_qa" });
    expect(out).toEqual({ q1: "1000+ employees", q2: "Senior", q3: "I built Python ETL pipelines on AWS." });
    expect(stats[0]).toMatchObject({ askedCount: 3, answeredCount: 3, droppedOptionMismatch: 0, errorCode: null, model: "m" });
  });

  it("records an error code instead of failing silently", async () => {
    const stats: LlmStats[] = [];
    const out = await draftAnswersWithLlm([{ id: "a", label: "Describe a hard bug", options: [], kind: "text" }], ctx, { chat: async () => ({ ok: false, code: "rate_limited", error: "429" }), onStats: (s) => stats.push(s) });
    expect(out).toEqual({});
    expect(stats[0]).toMatchObject({ askedCount: 1, answeredCount: 0, errorCode: "rate_limited" });
  });

  it("never sends clearance, citizenship, consent or ID questions to the LLM", () => {
    for (const label of ["Are you able to obtain a security clearance?", "What is your country of citizenship?", "Are you a U.S. person under ITAR?", "Do you consent to SMS messages?", "Passport number", "Create a password"]) {
      expect(llmEligible({ label, kind: "text" })).toBe(false);
    }
    expect(llmEligible({ label: "What is your seniority level?", kind: "choice" })).toBe(true);
  });
});

describe("sensitive tiers", () => {
  it("splits hard-sensitive from consent", () => {
    expect(sensitiveTier("Social Security Number")).toBe("hard");
    expect(sensitiveTier("Do you hold an active TS/SCI clearance?")).toBe("hard");
    expect(sensitiveTier("Are you a US citizen?")).toBe("hard");
    expect(sensitiveTier("I consent to receive text messages")).toBe("consent");
    expect(sensitiveTier("Have you read our privacy policy?")).toBe("consent");
    expect(sensitiveTier("Years of Python experience")).toBeNull();
  });

  it("answers clearance status from the resume but never guesses eligibility or citizenship", () => {
    expect(clearanceStatusQuestion("Do you currently hold an active security clearance?")).toBe(true);
    expect(clearanceStatusQuestion("Are you able to obtain a security clearance?")).toBe(false);
    expect(autoAnswer("Are you able to obtain a security clearance?", ["Yes", "No"], ctx)).toBeNull();
    expect(autoAnswer("Are you eligible for a clearance as a U.S. citizen?", ["Yes", "No"], ctx)).toBeNull();
    expect(autoAnswer("Do you currently hold an active security clearance?", ["Yes", "No"], ctx)).toBe("No");
  });

  it("fills consent only from his saved answer", () => {
    const saved = [{ key: "sms_consent", question: "Do you consent to receive text messages about your application?", answer: "Yes" }];
    expect(consentAnswer("Do you consent to SMS updates about your application?", ["Yes", "No"], saved as never)).toBe("Yes");
    const r = triageQuestions([{ label: "Do you consent to SMS updates?", options: ["Yes", "No"], required: true }, { label: "Do you consent to a background check?", required: true }], ctx, saved as never);
    expect(r.answers).toEqual([{ label: "Do you consent to SMS updates?", answer: "Yes", source: "saved" }]);
    expect(r.flagged).toEqual([{ label: "Do you consent to a background check?", reason: "consent" }]);
    expect(r.forAi).toHaveLength(0);
  });
});

describe("answer-once report", () => {
  it("ranks recurring missing questions once per application, without markers or hard-sensitive items", () => {
    const rows = [
      { missing: ["GRE Score", "Needs you: captcha", "Do you hold a TS/SCI clearance?"], company: "A" },
      { missing: ["GRE Score", "GRE Score", "Why Acme?"], company: "Acme" },
      { missing: ["Notice period"], company: "B" },
    ];
    const out = rankMissing(rows, [{ key: "q_notice_period", question: "Notice period", answer: "Immediately" }] as never);
    expect(out[0]).toMatchObject({ question: "GRE Score", count: 2, answered: false });
    expect(out.find((m) => m.question === "Notice period")?.answered).toBe(true);
    expect(out.some((m) => /captcha|clearance|why acme/i.test(m.question))).toBe(false);
  });
});

describe("queue + routing", () => {
  const base: QueueRow = { id: "1", status: "needs_info", missing: [], proof_note: null, updated_at: "2026-12-05T12:00:00Z", title: "Software Engineer", company_name: "Acme", source: "greenhouse", external_id: "x", apply_url: "https://boards.greenhouse.io/acme/jobs/1", source_url: null, description: "Build APIs." };

  it("matches excluded sources by host", () => {
    expect(new RegExp(excludedUrlRe(["workday", "smartrecruiters"])!, "i").test("https://acme.wd5.myworkdayjobs.com/x")).toBe(true);
    expect(new RegExp(excludedUrlRe(["workday", "smartrecruiters"])!, "i").test("https://jobs.smartrecruiters.com/Acme/1")).toBe(true);
    expect(new RegExp(excludedUrlRe(["workday"])!, "i").test("https://boards.greenhouse.io/a")).toBe(false);
  });

  it("queues captcha needs-info and blocked Workday jobs, never closed or clearance-only ones", () => {
    expect(classifyQueueRow({ ...base, missing: ["Needs you: captcha"] })?.reason).toBe("captcha");
    expect(classifyQueueRow({ ...base, missing: ["Some question"] })).toBeNull();
    const wd = { ...base, status: "skipped", source: "workday", apply_url: "https://acme.wd1.myworkdayjobs.com/en-US/careers/job/X_R1", proof_note: "Needs you: blocked. The career site refused the automated browser (CloudFront/WAF)." };
    expect(classifyQueueRow(wd)?.reason).toBe("workday");
    expect(classifyQueueRow({ ...wd, proof_note: "Posting closed" })).toBeNull();
    expect(classifyQueueRow({ ...wd, description: "Active TS/SCI clearance required." })).toBeNull();
    expect(classifyQueueRow({ ...base, status: "applied", missing: ["Needs you: captcha"] })).toBeNull();
    expect(isWorkdayHost("https://acme.wd1.myworkdayjobs.com/x")).toBe(true);
    expect(isWorkdayHost("https://myworkdayjobs.com.evil.test/x")).toBe(false);
  });
});

describe("JD pre-filter", () => {
  it("skips closed, clearance, citizen-only and non-English postings", () => {
    const o = { skipClearance: true, skipCitizenOnly: true };
    expect(descriptionBlocker("This position has been filled. Thanks.", o)).toBe("closed");
    expect(descriptionBlocker("Must hold an active Secret clearance.", o)).toBe("clearance");
    expect(descriptionBlocker("Must be a U.S. citizen.", o)).toBe("citizenship");
    expect(descriptionBlocker("You will build Python services with our team and you are great.", o)).toBeNull();
    const de = "Wir suchen eine Person für das Team und die Entwicklung. Sie arbeiten mit der Plattform und den Kunden, das ist die Rolle. Wir bieten und die Vorteile der Firma und das Team und die Zukunft für Sie und Ihre Karriere.";
    expect(isNonEnglishDescription(de)).toBe(true);
    expect(descriptionBlocker(de, o)).toBe("non_english");
  });
});

describe("Workday step engine (pure)", () => {
  it("walks Apply -> Apply Manually -> sign in -> fallback -> pause", () => {
    expect(WD.decide({ adventure: true }).action).toBe("click-adventure");
    expect(WD.decide({ applyManually: true, adventure: true, clickedAdventure: true }).action).toBe("click-apply-manually");
    expect(WD.decide({ password: true, creating: true })).toMatchObject({ action: "login", password: "primary", mode: "create" });
    expect(WD.decide({ password: true, creating: true, errorsText: "An account already exists for this email", auth: { primaryCreate: true } }).action).toBe("switch-to-signin");
    expect(WD.decide({ password: true, auth: { primaryCreate: true, switched: true } })).toMatchObject({ action: "login", password: "primary", mode: "signin" });
    expect(WD.decide({ password: true, errorsText: "Wrong password", auth: { primarySignIn: true, hasFallback: true } })).toMatchObject({ action: "login", password: "fallback" });
    expect(WD.decide({ password: true, auth: { primarySignIn: true, hasFallback: true, fallback: true } })).toMatchObject({ action: "pause", reason: "signin" });
    expect(WD.decide({ verifyText: true }).action).toBe("verify-email");
  });

  it("never clicks Next twice on the same step and stops on errors / empty required fields / captcha", () => {
    const sig = WD.stepSignature("My Information", "/apply", ["formField-legalName", "formField-email"]);
    expect(WD.decide({ nextText: "Save and Continue", idle: true, sig, clicked: {} }).action).toBe("next");
    expect(WD.decide({ nextText: "Save and Continue", idle: true, sig, clicked: { [sig]: 1 } })).toMatchObject({ action: "pause", reason: "same-step" });
    expect(WD.decide({ nextText: "Next", idle: true, errors: true, sig })).toMatchObject({ action: "pause", reason: "errors" });
    expect(WD.decide({ nextText: "Next", idle: true, emptyRequired: true, sig })).toMatchObject({ action: "pause", reason: "required" });
    expect(WD.decide({ nextText: "Next", idle: false, sig }).action).toBe("wait");
    expect(WD.decide({ nextText: "Next", idle: true, captcha: true, sig }).action).toBe("wait");
    expect(WD.decide({ nextText: "Submit", idle: true, autoSubmit: true, sig }).action).toBe("submit");
    expect(WD.decide({ nextText: "Submit", idle: true, autoSubmit: true, submitted: true, sig }).action).toBe("pause");
    expect(WD.decide({ nextText: "Submit", idle: true, autoSubmit: false, sig })).toMatchObject({ action: "pause", reason: "review" });
    expect(WD.decide({ confirm: true }).action).toBe("confirm");
  });
});

describe("array params", () => {
  it("passes source / id lists as one array parameter (not a row)", async () => {
    const { PgDialect } = await import("drizzle-orm/pg-core");
    const { excludeSql } = await import("@/lib/apply/pipeline");
    const q = new PgDialect().sqlToQuery(excludeSql(["workday", "smartrecruiters"]));
    expect(q.sql).toContain("ANY($1::text[])");
    expect(q.params[0]).toEqual(["workday", "smartrecruiters"]);
  });
});
