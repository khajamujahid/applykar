import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright-core";
import { guardAction, parseAgentReply, otpNode, runFormAgent, type AgentNode, type AgentSnapshot } from "@/lib/apply/form-agent";
import { classifyAts } from "@/lib/apply/detect";
import { matchScore, nextStatus, ruleKind } from "@/lib/inbox/track";
import { TRANSIENT_RE, retryBackoffMinutes, hostGate } from "@/lib/apply/pipeline";
import type { AnswerRecord } from "@/lib/domain";
import type { ApplyRequest } from "@/lib/apply/browser";

const answers = [
  { key: "work_authorization", question: "Are you legally authorized to work in the US?", answer: "Yes" },
  { key: "phone", question: "Phone", answer: "555-0100" },
] as unknown as AnswerRecord[];
const req = { answers, applicant: { name: "Khaja Mujahiddin Mohammed", email: "k@example.com" }, resumeFilePath: "/tmp/r.pdf" } as Pick<ApplyRequest, "answers" | "applicant" | "resumeFilePath">;
const node = (n: Partial<AgentNode>): AgentNode => ({ id: "1", tag: "input", ...n });

describe("form agent guards", () => {
  it("never presses the final submit, sign-in or account buttons", () => {
    expect(guardAction({ action: "click", node: "1" }, node({ tag: "button", text: "Submit application" }), req).ok).toBe(false);
    expect(guardAction({ action: "click", node: "1" }, node({ tag: "button", text: "Sign in" }), req).ok).toBe(false);
    expect(guardAction({ action: "click", node: "1" }, node({ tag: "button", text: "Create account" }), req).ok).toBe(false);
    expect(guardAction({ action: "click", node: "1" }, node({ tag: "button", text: "Next" }), req).ok).toBe(true);
    expect(guardAction({ action: "click", node: "1" }, node({ tag: "button", text: "Apply" }), req, { finalPage: true }).ok).toBe(false);
  });
  it("never guesses citizenship, clearance or criminal history", () => {
    expect(guardAction({ action: "type", node: "1", value: "Yes" }, node({ label: "Are you a U.S. citizen?" }), req).ok).toBe(false);
    expect(guardAction({ action: "select", node: "1", value: "None" }, node({ tag: "select", label: "Active security clearance", options: ["None", "Secret"] }), req).ok).toBe(false);
    expect(guardAction({ action: "check", node: "1" }, node({ type: "radio", label: "No", question: "Have you ever been convicted of a felony?" }), req).ok).toBe(false);
  });
  it("allows saved answers verbatim and refuses a different value", () => {
    expect(guardAction({ action: "check", node: "1" }, node({ type: "radio", label: "Yes", question: "Are you legally authorized to work in the US?" }), req).ok).toBe(true);
    expect(guardAction({ action: "check", node: "1" }, node({ type: "radio", label: "No", question: "Are you legally authorized to work in the US?" }), req).ok).toBe(false);
  });
  it("allows AI answers only for AI-answerable questions", () => {
    expect(guardAction({ action: "type", node: "1", value: "Distributed systems" }, node({ label: "What area of engineering interests you most?" }), req).ok).toBe(true);
    expect(guardAction({ action: "type", node: "1", value: "$100k" }, node({ label: "Desired salary" }), req).ok).toBe(false);
    expect(guardAction({ action: "type", node: "1", value: "x" }, node({ type: "password", label: "Password" }), req).ok).toBe(false);
  });
  it("parses node_id / select_dropdown style replies", () => {
    const r = parseAgentReply('{"actions":[{"action":"select_dropdown","node_id":42,"value":"No"},{"action":"click","node":"7"},{"action":"hack","node":"1"}],"needs_info":["Citizenship"],"done":false}');
    expect(r.actions).toEqual([{ action: "select", node: "42", value: "No" }, { action: "click", node: "7" }]);
    expect(r.needsInfo).toEqual(["Citizenship"]);
  });
  it("finds a generic emailed-code box", () => {
    const s = { url: "", title: "", headings: [], errors: [], steps: [], text: "We sent a verification code to your email", nodes: [node({ id: "3", type: "text", label: "Code" })] } as AgentSnapshot;
    expect(otpNode(s)?.id).toBe("3");
  });
});

describe("extension agent snapshot stays in sync", () => {
  it("agent.js embeds lib/apply/ax-snapshot.js verbatim", () => {
    const agent = fs.readFileSync("extension/agent.js", "utf8");
    const body = fs.readFileSync("lib/apply/ax-snapshot.js", "utf8");
    expect(agent.split("// SNAPSHOT-BEGIN\n")[1]!.split("// SNAPSHOT-END")[0]).toBe(body);
  });
});

describe("ATS detection", () => {
  it("URL first, then iframe, then DOM signature", () => {
    expect(classifyAts("https://jobs.lever.co/acme/1")).toMatchObject({ source: "lever", via: "url" });
    expect(classifyAts("https://acme.com/careers", "", ["https://job-boards.greenhouse.io/embed/job_app?for=acme"])).toMatchObject({ source: "greenhouse", via: "dom" });
    expect(classifyAts("https://acme.com/careers", '<div data-automation-id="jobPostingHeader">')).toMatchObject({ source: "workday", via: "dom" });
    expect(classifyAts("https://acme.com/careers", "<p>hi</p>").source).toBeNull();
  });
});

describe("email tracking", () => {
  it("classifies by rules", () => {
    expect(ruleKind({ from: "a@b.com", subject: "Your application", text: "Unfortunately we will not be moving forward" })).toBe("rejection");
    expect(ruleKind({ from: "a@b.com", subject: "Next steps", text: "Please complete this HackerRank assessment" })).toBe("assessment");
    expect(ruleKind({ from: "a@b.com", subject: "Interview", text: "We'd like to schedule an interview" })).toBe("interview");
  });
  it("moves forward only", () => {
    expect(nextStatus("applied", "assessment")).toBe("assessment");
    expect(nextStatus("interview", "assessment")).toBeNull();
    expect(nextStatus("interview", "rejection")).toBe("rejected");
    expect(nextStatus("applied", "confirmation")).toBeNull();
  });
  it("matches by sender domain and company", () => {
    const mail = { from: "Talent <no-reply@acmerobotics.com>", subject: "Software Engineer at Acme Robotics", text: "Thanks" };
    expect(matchScore(mail, { companyName: "Acme Robotics", title: "Software Engineer" })).toBeGreaterThanOrEqual(5);
    expect(matchScore(mail, { companyName: "Globex", title: "Data Engineer" })).toBe(0);
  });
});

describe("retry + rate limit", () => {
  it("retries only transient errors, twice with backoff", () => {
    expect(TRANSIENT_RE.test("page.goto: net::ERR_CONNECTION_RESET")).toBe(true);
    expect(TRANSIENT_RE.test("Stopped after 150s on the lever form (per-site time limit)")).toBe(true);
    expect(TRANSIENT_RE.test("The site did not accept the form: Email is required")).toBe(false);
    expect([retryBackoffMinutes(0), retryBackoffMinutes(1), retryBackoffMinutes(2)]).toEqual([5, 20, null]);
  });
  it("spaces starts on the same host", async () => {
    const t = Date.now();
    const r1 = await hostGate("x.test", 300);
    r1();
    const r2 = await hostGate("x.test", 300);
    r2();
    expect(Date.now() - t).toBeGreaterThanOrEqual(280);
  });
});

describe("form agent on a real multi-step form", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
  afterAll(async () => { await browser?.close(); });
  it("fills step 1 from saved answers, asks the AI on step 2, stops at the final Submit", async () => {
    const page = await browser.newPage();
    await page.setContent(`<form onsubmit="return false">
      <div id="s1"><label for="fn">First name *</label><input id="fn" required>
        <label for="em">Email *</label><input id="em" type="email" required>
        <button type="button" onclick="if(fn.value&&em.value){s1.style.display='none';s2.style.display='block'}">Next</button></div>
      <div id="s2" style="display:none"><label for="area">Which engineering area interests you most? *</label><input id="area" required>
        <button type="submit" id="go">Submit application</button></div></form>`);
    const calls: string[] = [];
    const chat = async (msgs: { content: string | null }[]) => {
      const user = String(msgs[1]!.content);
      calls.push(user);
      const id = /"id":"(\d+)","tag":"input","label":"Which engineering/.exec(user)?.[1];
      return { ok: true as const, content: JSON.stringify({ actions: id ? [{ action: "type", node: id, value: "Backend systems" }, { action: "click", node: "999" }] : [], done: false }), toolCalls: [], model: "test" };
    };
    const request = { url: "https://jobs.lever.co/x/1", source: "lever", employer: "Acme", answers, resumeText: "Python engineer", submit: true, applicant: { name: "Khaja Mohammed", email: "k@example.com" } } as unknown as ApplyRequest;
    const out = await runFormAgent(page as never, request, { chat: chat as never, maxSteps: 6 });
    expect(out.status).toBe("ready");
    expect(await page.inputValue("#fn")).toBe("Khaja");
    expect(await page.inputValue("#area")).toBe("Backend systems");
    expect(calls.length).toBeGreaterThanOrEqual(1);
    expect(await page.evaluate(() => document.querySelector("#s2")!.getAttribute("style"))).toContain("block");
    await page.close();
  }, 60_000);
});
