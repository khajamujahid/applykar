import { describe, expect, it } from "vitest";
import { ruleAnswer } from "@/lib/profile/rules";
import { autoAnswer, PERSONAL_ARTIFACT_RE } from "@/lib/profile/auto-answer";
import { matchOption } from "@/lib/profile/answer-catalog";

const saved = (k: string) => ({ github: "https://github.com/khajamujahid", portfolio: "https://portfolio-one-theta-71.vercel.app", willing_to_relocate: "Yes" } as Record<string, string>)[k] ?? null;
const ans = (q: string, o: string[] = []) => ruleAnswer(q, o, saved);
const val = (q: string, o: string[] = []) => { const r = ans(q, o); return r && "value" in r ? matchOption(r.value, o) ?? r.value : r; };

describe("JazzHR / Zigtale answerable gaps (Dec 4)", () => {
  it("attends weekly in-person meetings (hybrid)", () => {
    expect(val("This role is hybrid: mostly remote, with in-person meetings in Lancaster, PA at least once a week at a company-designated location. Can you attend those meetings, with or without a reasonable accommodation?*", ["-- No answer --", "Yes", "No"])).toBe("Yes");
  });
  it("other paid work: Optum now, ends before start when offered", () => {
    expect(val("If you join, would you have any other paid work: another job, contract or freelance clients, or a business you run?*", ["-- No answer --", "No", "Yes, but I'd end it before I start", "Yes, and I'd keep it"])).toBe("Yes, but I'd end it before I start");
  });
  it("accepts a posted salary range that reaches $95k, flags one below it", () => {
    const range = "The base salary range is $100,000–$120,000 a year, depending on experience, plus an equity grant of 1–2% and up to $2,000 a month for your AI models and coding tools. Does that work for you?*";
    expect(val(range, ["Yes, anywhere in the range", "Yes, but only toward the top of the range", "No"])).toBe("Yes, anywhere in the range");
    expect(ans("The base salary is $70,000 a year, plus equity. Does that work for you?*", ["Yes", "No"])).toMatchObject({ leave: true });
  });
  it("start date as a lead-time dropdown is the shortest one", () => {
    expect(val("How soon could you start?*", ["-- No answer --", "Within 2 weeks", "2–4 weeks", "1–2 months"])).toBe("Within 2 weeks");
  });
  it("project links are his GitHub and portfolio", () => {
    const r = ans("Links to one to three things you built with AI (a live app, a repo with its commit history, or a short demo video), one per line.*");
    expect(r).toMatchObject({ value: "https://github.com/khajamujahid\nhttps://portfolio-one-theta-71.vercel.app" });
  });
  it("moves to the area when the form offers it", () => {
    expect(val("Do you live in or near Lancaster, PA, including the York, Harrisburg or Reading areas?*", ["Yes", "No, but I'd move to the area before starting", "No"])).toBe("No, but I'd move to the area before starting");
  });
  it("age and country-of-role questions", () => {
    expect(val("Are you at least 17 years old?", ["Yes", "No"])).toBe("Yes");
    expect(val("Are you authorized to lawfully work in the country where this role is located?", ["Yes", "No"])).toBe("Yes");
  });
  it("never writes a made-up answer for his own agent files or hands-on app tests", () => {
    for (const q of [
      "Paste 10–30 lines from the instructions you give your coding agents on a personal project (CLAUDE.md, AGENTS.md, Cursor rules or similar)",
      "Open app.zigtale.com on your phone. What's the one detail you'd fix first? Say which phone and browser you used.",
      "Pick one. What did the AI do, what did you do, and what was the worst thing you had to fix?",
    ]) {
      expect(PERSONAL_ARTIFACT_RE.test(q)).toBe(true);
      expect(autoAnswer(q, [], { resumeText: "", resume: null })).toBeNull();
    }
  });
});

describe("frequency ladders", () => {
  it("does not guess how often he uses AI coding agents", () => {
    const opts = ["Every day", "Most days", "About once a week", "Less than once a week"];
    expect(autoAnswer("When you're actively building software, how often do you use AI coding agents (such as Claude Code, Codex or Cursor)?", opts, { resumeText: "Built RAG LLM agentic workflows with Claude", resume: null }, "choice")).toBeNull();
  });
});
