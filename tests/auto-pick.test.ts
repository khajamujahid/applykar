import { describe, expect, it } from "vitest";
import { adjustedScore, allowedJobTypes, captchaRate, pickJobs, type OutcomeStats } from "@/lib/apply/auto-pick";

const job = (id: string, over: Record<string, unknown> = {}) => ({ id, score: 80, jobType: "full_time" as const, w2Only: false, usScope: "us" as never, applicationStatus: null, ...over }) as never;
const opts = { types: allowedJobTypes(true), skipW2Only: true, usaOnly: true, minScore: 55, limit: 10, supported: () => true };

describe("background auto-apply picker", () => {
  it("takes full-time and contract (C2C) roles, not part-time or internships", () => {
    expect(allowedJobTypes(true)).toEqual(["full_time", "contract"]);
    expect(allowedJobTypes(false)).toEqual(["full_time"]);
    expect(pickJobs([job("a"), job("b", { jobType: "contract" }), job("c", { jobType: "part_time" }), job("d", { jobType: "internship" })], opts)).toEqual(["a", "b"]);
  });
  it("skips W2-only, non-US, low scores, unsupported sites and jobs that already have an application", () => {
    const ranked = [
      job("w2", { w2Only: true }),
      job("uk", { usScope: "non_us" }),
      job("low", { score: 40 }),
      job("unsupported"),
      job("done", { applicationStatus: "skipped" }),
      job("ok"),
    ];
    expect(pickJobs(ranked, { ...opts, supported: (id) => id !== "unsupported" })).toEqual(["ok"]);
  });
  it("stops at the batch/daily room", () => {
    expect(pickJobs([job("a"), job("b"), job("c")], { ...opts, limit: 2 })).toEqual(["a", "b"]);
    expect(pickJobs([job("a")], { ...opts, limit: 0 })).toEqual([]);
  });
});

describe("auto-apply lane", () => {
  it("keeps software/data/AI titles and drops sales, marketing, finance", async () => {
    const { inLane } = await import("@/lib/apply/auto-pick");
    for (const t of ["Senior Software Engineer", "Data Engineer", "Python Developer", "AI Engineer", "Staff, Data Scientist", "Full Stack Developer", "Forward Deployed Engineer", "MLOps Engineer", "Senior Cloud Platform Engineer"]) expect(inLane(t)).toBe(true);
    for (const t of ["Corporate Controller", "Content and Brand Marketing Manager", "Founding Account Executive", "Sales Engineer", "Financial Analyst", "Network Engineer Tier 2", "Physical Design Engineer, STA", "People Analyst", "Senior Ground Systems Engineer – Fluids", "Data Journalist"]) expect(inLane(t)).toBe(false);
  });
  it("pickJobs applies the lane when titles are given", () => {
    expect(pickJobs([job("a", { title: "Corporate Controller" }), job("b", { title: "Backend Engineer" })], opts)).toEqual(["b"]);
  });
});

describe("captcha-aware ranking", () => {
  const stats: OutcomeStats = {
    ats: { lever: { n: 8, captcha: 6, applied: 0 }, greenhouse: { n: 10, captcha: 0, applied: 4 }, workday: { n: 3, captcha: 0, applied: 0 } },
    company: { jobgether: { n: 3, captcha: 3 } },
  };
  it("a captcha-heavy ATS ranks below a captcha-free one with a lower match score", () => {
    expect(adjustedScore(82, "greenhouse", "Acme", stats)).toBeGreaterThan(adjustedScore(88, "lever", "Acme", stats));
  });
  it("a company that already showed a captcha is deprioritized", () => {
    expect(adjustedScore(80, "greenhouse", "Jobgether", stats)).toBeLessThan(adjustedScore(80, "greenhouse", "Other", stats));
  });
  it("an ATS with no history gets only the small light-ATS head start", () => {
    expect(captchaRate(undefined)).toBeLessThan(0.3);
    expect(adjustedScore(80, "ashby", "X", { ats: {}, company: {} })).toBeGreaterThan(adjustedScore(80, "workday", "X", { ats: {}, company: {} }));
  });
  it("is stable for jobs with the same site", () => {
    expect(adjustedScore(90, "greenhouse", "A", stats)).toBeGreaterThan(adjustedScore(80, "greenhouse", "B", stats));
  });
});
