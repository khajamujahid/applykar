import { describe, expect, it } from "vitest";
import { amazonDate, amazonInLane, parseAmazon } from "@/lib/sources/amazon";
import { amazonGate } from "@/lib/apply/amazon-flow";
import { applyTarget, sourceFromUrl, assertApplyHost } from "@/lib/apply/hosts";

const NOW = Date.parse("2026-12-01T16:00:00Z");
const job = (over: Record<string, unknown> = {}) => ({
  id: "uuid-1", id_icims: "10617618", title: "Software Development Engineer, AWS", country_code: "USA", city: "Arlington", state: "VA",
  normalized_location: "Arlington, Virginia, USA", posted_date: "December  1, 2026", job_path: "/en/jobs/10617618/sde-aws",
  url_next_step: "https://account.amazon.jobs/jobs/10617618/apply", description: "Build <b>services</b>.", basic_qualifications: "- 3+ years<br/>- Java",
  preferred_qualifications: "- Python", job_schedule_type: "full-time", ...over,
});

describe("Amazon jobs feed source", () => {
  it("parses a U.S. software posting with its apply link, listing and qualifications", () => {
    const [j] = parseAmazon({ jobs: [job()] }, NOW);
    expect(j).toMatchObject({ source: "amazon", externalId: "10617618", companyName: "Amazon", country: "US", city: "Arlington", region: "VA", applyUrl: "https://account.amazon.jobs/jobs/10617618/apply", sourceUrl: "https://www.amazon.jobs/en/jobs/10617618/sde-aws" });
    expect(j!.descriptionText).toMatch(/Build services/);
    expect(j!.descriptionText).toMatch(/Basic qualifications/);
    expect(j!.postedAt?.toISOString()).toBe("2026-12-01T12:00:00.000Z");
  });
  it("keeps U.S., last 7 days, software/data/AI titles only", () => {
    const out = parseAmazon({ jobs: [
      job({ id_icims: "1", country_code: "IND" }),
      job({ id_icims: "2", posted_date: "November 10, 2026" }),
      job({ id_icims: "3", title: "Area Manager, Fulfillment" }),
      job({ id_icims: "4", title: "Software Dev Engineer Intern" }),
      job({ id_icims: "5", title: "Data Engineer II, Ads" }),
      job({ id_icims: "6", title: "Applied Scientist, AGI" }),
    ] }, NOW);
    expect(out.map((j) => j.externalId)).toEqual(["5", "6"]);
  });
  it("lane and dates", () => {
    expect(amazonInLane("Business Intelligence Engineer")).toBe(true);
    expect(amazonInLane("Sr. Account Manager, AWS")).toBe(false);
    expect(amazonDate("garbage")).toBeNull();
  });
});

describe("Amazon jobs apply target", () => {
  it("routes account.amazon.jobs to the Amazon adapter and allows the host", () => {
    expect(sourceFromUrl("https://account.amazon.jobs/jobs/10617618/apply")).toBe("amazon");
    expect(applyTarget({ source: "amazon", externalId: "amazon:10617618", applyUrl: "https://account.amazon.jobs/jobs/10617618/apply" })).toEqual({ url: "https://account.amazon.jobs/jobs/10617618/apply", source: "amazon" });
    expect(() => assertApplyHost("https://account.amazon.jobs/jobs/1/apply", "amazon")).not.toThrow();
    expect(sourceFromUrl("https://amazon.jobs.evil.com/x")).toBeNull();
  });
});

describe("Amazon jobs sign-in gate", () => {
  const base = { url: "https://passport.amazon.jobs/", text: "", hasEmail: false, hasPassword: false, hasCode: false };
  it("asks for email on the passport page", () => {
    expect(amazonGate({ ...base, text: "Amazon.jobs Log in or create account Email* Continue", hasEmail: true })).toBe("email");
  });
  it("password, one-time code, captcha and create-account", () => {
    expect(amazonGate({ ...base, text: "Enter your password", hasPassword: true })).toBe("password");
    expect(amazonGate({ ...base, text: "We sent a verification code to your email", hasCode: true })).toBe("otp");
    expect(amazonGate({ ...base, text: "Solve this puzzle to protect your account" })).toBe("captcha");
    expect(amazonGate({ ...base, text: "Create your account. Create a password. Confirm password", hasPassword: true })).toBe("create_account");
  });
  it("signed in on account.amazon.jobs; already applied", () => {
    expect(amazonGate({ ...base, url: "https://account.amazon.jobs/en-US/applicant/jobs/1/apply", text: "Upload your resume" })).toBe("signed_in");
    expect(amazonGate({ ...base, url: "https://account.amazon.jobs/en-US/applicant/jobs/1/apply", text: "You have already applied to this job" })).toBe("already_applied");
  });
});
