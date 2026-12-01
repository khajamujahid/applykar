import { describe, expect, it } from "vitest";
import { allowedJobTypes, pickJobs } from "@/lib/apply/auto-pick";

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
