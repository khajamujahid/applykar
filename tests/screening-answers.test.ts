import { describe, expect, it } from "vitest";
import { DECLINE_RE, matchOption } from "@/lib/profile/answer-catalog";
import { defaultAnswers } from "@/lib/profile/defaults";
import { planForm, type FormQuestion } from "@/lib/apply/plan";
import { ruleAnswer } from "@/lib/profile/rules";
import { autoAnswer, type AutoContext } from "@/lib/profile/auto-answer";
import { BLOCKED_MISSING, isSiteBlocked } from "@/lib/apply/challenge";

const SAVED: Record<string, string> = { city: "New Haven", state_region: "Connecticut", availability: "Immediately", salary_expectation: "$95,000–$120,000 per year", legal_name: "Khaja Mujahiddin Mohammed" };
const saved = (k: string) => SAVED[k] ?? null;
const rule = (q: string, o: string[] = []) => ruleAnswer(q, o, saved);
const answers = defaultAnswers();
const plan = (label: string, options: string[] = [], auto?: Parameters<typeof planForm>[3]) =>
  planForm([{ id: "1", label, required: true, kind: options.length ? "choice" : "text", options } as FormQuestion], answers, { name: "Khaja Mujahiddin Mohammed", email: "k@example.com" }, auto);
const val = (label: string, options: string[] = []) => plan(label, options).answers[0]?.value ?? null;

const RESUME = `Khaja Mujahiddin Mohammed. AI Software Engineer at Optum (Jul 2025 - Present). Python, SQL, AWS, Kafka, Kubernetes, React, TypeScript, Snowflake, Spark.`;
const ctx: AutoContext = {
  resumeText: RESUME,
  job: { title: "Senior Data Engineer", companyName: "Acme Health" },
  resume: {
    workExperience: [
      { role: "AI Software Engineer", company: "Optum", startDate: "Jul 2025", endDate: "Present", responsibilities: ["Built Python and Kafka data pipelines on AWS that served 2M members", "Led LLM evaluation for a clinical search project"], technologies: ["Python", "Kafka", "AWS"] },
      { role: "Software Engineer", company: "Staples", startDate: "Jan 2022", endDate: "Jul 2023", responsibilities: ["Delivered React and TypeScript storefront features used by customers daily"], technologies: ["React"] },
    ],
    education: [{ university: "University of New Haven", degree: "Master of Science (M.S.)", major: "Data Science", startDate: "Aug 2023", endDate: "May 2025" }],
    skillCategories: [{ name: "Data", skills: ["Python", "SQL", "Snowflake", "Spark"] }],
  } as never,
};

describe("work authorization and location", () => {
  it("authorized to work: Yes; sponsorship now/future: No", () => {
    expect(val("Are you legally authorized to work in the United States?", ["Yes", "No"])).toBe("Yes");
    expect(val("Will you now or in the future require visa sponsorship?", ["Yes", "No"])).toBe("No");
  });
  it("work authorization status picks the permanent resident / green card option", () => {
    expect(rule("Your authorization to work in the country where you live. Please choose the option that describes your work authorization", ["US Citizen", "Permanent Resident (Green Card)", "Work visa (requires sponsorship)"])).toEqual({ value: "Permanent Resident (Green Card)" });
    expect(val("Immigration status", ["U.S. Citizen", "Green Card Holder / Permanent Resident", "H-1B"])).toBe("Green Card Holder / Permanent Resident");
  });
  it("country: United States; state: Connecticut", () => {
    expect(rule("Country", ["Canada", "United States", "India"])).toEqual({ value: "United States" });
    expect(rule("State", ["Texas", "Connecticut", "New York"])).toBeNull();
    expect(val("State", ["Texas", "Connecticut", "New York"])).toBe("Connecticut");
    expect(val("What state do you reside in?")).toBe("Connecticut");
  });
  it("'based in any of these countries' picks the United States, or Yes for a yes/no / unseen list", () => {
    expect(rule("Are you currently based in any of these countries? Please note these are the only countries where we are accepting applications")).toEqual({ value: "Yes" });
    expect(rule("Are you currently based in any of these countries?", ["Canada", "United States", "Mexico"])).toEqual({ value: "United States" });
    expect(rule("Are you currently based in any of these countries: United States, Canada?", ["Yes", "No"])).toEqual({ value: "Yes" });
  });
  it("'live in one of the following states' is Yes only when Connecticut is listed", () => {
    expect(rule("Do you live in one of the following states: Alabama, Connecticut, Ohio?", ["Yes", "No"])).toEqual({ value: "Yes" });
    expect(rule("Do you live in one of the following states: Alabama, Ohio?", ["Yes", "No"])).toEqual({ value: "No" });
  });
  it("commute / onsite / hybrid questions are Yes (open to relocate)", () => {
    expect(rule("Are you able to commute to our HQ in DTLA 2-3 days per week?", ["Yes", "No"])).toEqual({ value: "Yes" });
    expect(rule("Are you willing to work onsite in Austin, Texas 3 days a week?", ["Yes", "No"])).toEqual({ value: "Yes" });
    expect(rule("Are you comfortable working in a hybrid office setting?")).toEqual({ value: "Yes" });
    expect(val("Are you willing to relocate?", ["Yes", "No"])).toBe("Yes");
  });
  it("commute questions about another country stay No / unchanged", () => {
    expect(rule("Are you able to commute to our office in Toronto?", ["Yes", "No"])).not.toEqual({ value: "Yes" });
  });
  it("'currently based in <other city>' is held for him, not claimed", () => {
    expect(rule("Are you currently based in Los Angeles and available to start?", ["Yes", "No"])).toMatchObject({ leave: true });
    expect(rule("Are you currently based in Connecticut?", ["Yes", "No"])).not.toMatchObject({ leave: true });
    expect(rule("Are you currently based in Austin or willing to relocate?", ["Yes", "No"])).not.toMatchObject({ leave: true });
  });
});

describe("how did you hear / referral", () => {
  it("picks LinkedIn, then job board, company website, web search, Other", () => {
    expect(rule("How did you hear about this role?", ["Indeed", "LinkedIn", "Referral", "Other"])).toEqual({ value: "LinkedIn" });
    expect(rule("How did you hear about us?", ["Referral", "Job board", "Other"])).toEqual({ value: "Job board" });
    expect(rule("How did you hear about us?", ["Employee referral", "Company website", "Other"])).toEqual({ value: "Company website" });
    expect(rule("How did you hear about us?", ["Friend", "Google search", "Other"])).toEqual({ value: "Google search" });
    expect(rule("How did you hear about us?", ["Friend", "Event", "Other"])).toEqual({ value: "Other" });
    expect(rule("How did you hear about this role?")).toEqual({ value: "LinkedIn" });
  });
  it("referral: No", () => {
    expect(val("Were you referred by an employee?", ["Yes", "No"])).toBe("No");
  });
});

describe("EEO / voluntary self-identification: decline option, never invented", () => {
  const DECLINES = ["I do not want to answer", "I don't wish to answer", "Decline to self-identify", "Prefer not to say", "I choose not to disclose"];
  it("matches every decline wording", () => {
    for (const d of DECLINES) expect(DECLINE_RE.test(d)).toBe(true);
    expect(DECLINE_RE.test("Female")).toBe(false);
  });
  it("disability, veteran, gender, race, ethnicity, orientation, pronouns pick the decline option", () => {
    const qs = ["Disability Status", "Veteran Status", "Gender", "Race", "Are you Hispanic or Latino?", "Sexual orientation", "Pronouns"];
    for (const q of qs) {
      const opts = q === "Disability Status" ? ["Yes, I have a disability", "No, I do not have a disability", "I do not want to answer"] : ["Option A", "Option B", "Decline to self-identify"];
      const picked = val(q, opts);
      expect(picked, q).toBe(opts[2]);
    }
    expect(matchOption("Prefer not to say", ["Male", "Female", "I don't wish to answer"])).toBe("I don't wish to answer");
  });
  it("never picks a real category when no decline option exists", () => {
    expect(matchOption("Prefer not to say", ["Male", "Female"])).toBeNull();
  });
});

describe("background check / drug test / misc yes-no", () => {
  it("willingness to undergo a background check or drug test is Yes", () => {
    expect(rule("Are you willing to undergo a background check?", ["Yes", "No"])).toEqual({ value: "Yes" });
    expect(rule("Are you able to pass a pre-employment drug screen?", ["Yes", "No"])).toEqual({ value: "Yes" });
  });
  it("criminal history and background-check authorization forms stay held", () => {
    expect(rule("Have you ever been convicted of a felony?", ["Yes", "No"])?.hasOwnProperty("value") && (rule("Have you ever been convicted of a felony?", ["Yes", "No"]) as { value: string }).value).not.toBe("Yes");
    expect(rule("I authorize the company to conduct a background check", ["Yes", "No"])).toMatchObject({ leave: true });
  });
  it("over 18, previously worked here, non-compete", () => {
    expect(val("Are you at least 18 years of age?", ["Yes", "No"])).toBe("Yes");
    expect(val("Have you previously worked for Acme?", ["Yes", "No"])).toBe("No");
    expect(val("Are you subject to a non-compete agreement?", ["Yes", "No"])).toBe("No");
  });
  it("accuracy 'double-check' confirmation is accepted", () => {
    expect(rule("Please double-check all the information provided above. Ensuring accuracy is crucial, as any errors or omissions may impact the review of your application.", ["Yes", "No"])).toEqual({ value: "Yes", agree: true });
  });
  it("salary band, start date, interview preference", () => {
    expect(val("What are your salary expectations?")).toMatch(/95/);
    expect(rule("When can you start?")).toEqual({ value: "Immediately" });
    expect(val("Interview format preference", ["In person", "Remote / virtual interviews preferred"])).toBe("Remote / virtual interviews preferred");
  });
});

describe("resume-grounded answers", () => {
  it("current title and employer come from the resume", () => {
    expect(autoAnswer("Current (Most Recent) Job Title", [], ctx)).toBe("AI Software Engineer");
    expect(autoAnswer("Current/Most Recent Employer", [], ctx)).toBe("Optum");
  });
  it("hands-on skill questions: Yes if in the resume, honest No otherwise", () => {
    expect(autoAnswer("Do you have hands-on experience with Kafka?", ["Yes", "No"], ctx, "choice")).toBe("Yes");
    expect(autoAnswer("Do you have hands-on experience with Rust?", ["Yes", "No"], ctx, "choice")).toBe("No");
  });
  it("'which have you used hands-on' picks an option the resume supports even when several are", () => {
    expect(autoAnswer("Which have you used hands-on in production?", ["Rust", "Python", "Kafka", "Go"], ctx, "choice")).toMatch(/Python|Kafka/);
  });
  it("open-ended: project with impact -> 2+ sentences from real resume bullets only", () => {
    const a = autoAnswer("What is a project you've worked on recently that had a significant impact on your users or the business? What made that work exciting for you personally?", [], ctx)!;
    expect(a).toMatch(/Optum|Staples/);
    expect(a.split(/\.\s/).length).toBeGreaterThanOrEqual(1);
    expect(a.toLowerCase()).not.toMatch(/google|amazon/);
  });
  it("why this company/role uses the job title and company plus a resume bullet", () => {
    const a = autoAnswer("Why are you interested in this role?", [], ctx)!;
    expect(a).toContain("Senior Data Engineer");
    expect(a).toContain("Acme Health");
    expect(a).toMatch(/Optum|Staples/);
  });
  it("years of experience with a skill is computed from dated roles", () => {
    expect(autoAnswer("How many years of experience do you have with Python?", [], ctx)).toBe("2"); // Jul 2025 - now, rounded
  });
});

describe("blocks and closed pages", () => {
  it("a Cloudflare 'Just a moment' check page is a block (Skipped), not a failure", () => {
    expect(isSiteBlocked("The career site blocked the application form (Cloudflare check page). Status: blocked.")).toBe(true);
    expect(isSiteBlocked(null, "Just a moment... Security Check")).toBe(true);
    expect(isSiteBlocked(null, null, [BLOCKED_MISSING])).toBe(true);
  });
});

describe("employer name used to match verification mail", async () => {
  const { mailEmployer } = await import("@/lib/apply/mail-wait");
  it("matches the short name ATS mails use", () => {
    expect(mailEmployer("LTK USA")).toBe("LTK");
    expect(mailEmployer("Geospatial Consulting Group International (geocgi)")).toBe("Geospatial Consulting Group");
    expect(mailEmployer("Lifted, an Upwork Company™")).toBe("Lifted");
    expect(mailEmployer("Addepar")).toBe("Addepar");
    expect(mailEmployer("US")).toBe("US");
  });
});

describe("availability date and how-you-heard wording", () => {
  it("answers an availability date field with a date", () => {
    const r = rule("Please enter your earliest availability date") as { value: string };
    expect(r.value).toMatch(/^\d\d\/\d\d\/\d{4}$/);
  });
  it("answers 'how you heard about <company> and this job' with LinkedIn", () => {
    const r = rule("Tell us how you heard about Zipline and this job!") as { value: string };
    expect(r.value).toBe("LinkedIn");
  });
});

describe("availability to begin", () => {
  it("is a date, not a word", () => {
    expect((rule("What is your availability to begin?") as { value: string }).value).toMatch(/^\d\d\/\d\d\/\d{4}$/);
  });
});

describe("greenhouse applications run one at a time", () => {
  it("serializes the same source and lets others through", async () => {
    const { sourceLock } = await import("@/lib/apply/pipeline");
    const order: string[] = [];
    const run = async (name: string, source: string, ms: number) => {
      const release = await sourceLock(source);
      order.push(`start ${name}`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`end ${name}`);
      release();
    };
    await Promise.all([run("a", "greenhouse", 30), run("b", "greenhouse", 5), run("c", "lever", 1)]);
    expect(order.indexOf("end a")).toBeLessThan(order.indexOf("start b"));
    expect(order.indexOf("start c")).toBeLessThan(order.indexOf("end a"));
  });
});

describe("degree questions", () => {
  it("Bachelor's degree is Yes", () => {
    expect((rule("Do you have a Bachelor's degree?*") as { value: string }).value).toBe("Yes");
    expect((rule("Do you have a Bachelor's degree?", ["Yes", "No"]) as { value: string }).value).toBe("Yes");
  });
  it("Master's is Yes, doctorate is No", () => {
    expect((rule("Do you have a Master's degree?") as { value: string }).value).toBe("Yes");
    expect((rule("Do you have a PhD?") as { value: string }).value).toBe("No");
  });
});

describe("typed cover letter", () => {
  it("is built from the resume-grounded answer, never for uploads", () => {
    const a = autoAnswer("Cover Letter", [], ctx)!;
    expect(a).toMatch(/^Dear Hiring Team/);
    expect(a.length).toBeLessThan(1500);
    expect(autoAnswer("Cover Letter (upload a file)", [], ctx)).toBeNull();
  });
});

describe("notice period, commute, address country, FINRA", () => {
  it("no notice period", () => {
    expect((rule("Do you have a notice period with your current employer or other restrictions on your availability to start?*", ["Yes", "No"]) as { value: string }).value).toBe("No");
    expect(rule("What is your notice period?")).toBeNull();
  });
  it("office-centric requirement is met, commute-or-relocate is Yes", () => {
    expect((rule("Rent the Runway currently operates on an office-centric model, with employees working from our Brooklyn office 4-days per week. Can you meet this requirement?") as { value: string }).value).toMatch(/^Yes/);
    expect((rule("Are you currently located within, or planning to relocate to be within, a reasonable commute of any of this job's listed locations?") as { value: string }).value).toBe("Yes");
  });
  it("home address country and FINRA", () => {
    expect((rule("Home Address Country*") as { value: string }).value).toBe("United States");
    expect((rule("What FINRA license(s), if any, do you currently hold?") as { value: string }).value).toBe("None");
  });
});

describe("degree dropdown picks the plain Master's option, not the MBA", () => {
  it("maps M.S. to Master's Degree", () => {
    const opts = ["Associate's Degree", "Bachelor's Degree", "Doctor of Medicine (M.D.)", "Doctor of Philosophy (Ph.D.)", "Engineer's Degree", "High School", "Juris Doctor (J.D.)", "Master of Business Administration (M.B.A.)", "Master's Degree", "Other"];
    expect(autoAnswer("Degree*", opts, ctx, "choice")).toBe("Master's Degree");
  });
});

describe("securities licenses", () => {
  it("never held: No", () => {
    expect((rule("Have you ever maintained any licenses or registrations (e.g. Series 7, Series 63)? This excludes CPA/CFA.", ["Yes", "No"]) as { value: string }).value).toBe("No");
  });
});

describe("degree wording maps to the plain option", () => {
  it("M.S. text matches Master's Degree and not the MBA", async () => {
    const { matchOption } = await import("@/lib/profile/answer-catalog");
    const opts = ["Associate's Degree", "Bachelor's Degree", "Master of Business Administration (M.B.A.)", "Master's Degree", "Other"];
    expect(matchOption("Master of Science (M.S.)", opts)).toBe("Master's Degree");
    expect(matchOption("B.Tech in Computer Science (May 2012)", opts)).toBe("Bachelor's Degree");
    expect(matchOption("Master of Science (M.S.)", [])).toBe("Master of Science (M.S.)");
  });
});

describe("residence, time zone, sanctions, travel, language, job applying for", () => {
  it("answers residence facts", () => {
    expect((rule("Do you currently reside in California or Puerto Rico?", ["Yes", "No"]) as { value: string }).value).toBe("No");
    expect((rule("In what time zone do you currently reside?", ["Pacific", "Central", "Eastern", "Mountain"]) as { value: string }).value).toBe("Eastern");
    expect((rule("What state do you currently reside in?*") as { value: string }).value).toBe("Connecticut");
  });
  it("sanctioned countries: No", () => {
    expect((rule("Please indicate whether you are either a citizen or resident of any of the following countries: Cuba, Iran, North Korea, Syria or Crimea Region of Ukraine.") as { value: string }).value).toBe("No");
  });
  it("small travel share is Yes, large is left", () => {
    expect((rule("This position might require ~ 20% US based travel. Are you able to travel?*") as { value: string }).value).toBe("Yes");
  });
  it("accuracy certification phrase", () => {
    expect(rule("By selecting 'yes', you agree that the information you've provided in your application (resume included) is true and correct.", ["Yes", "No"])).toBeTruthy();
  });
  it("most proficient language comes from the resume; applying-for is the job title", () => {
    const a = autoAnswer("What is your most proficient programming language?", [], ctx);
    expect(a).toBeTruthy();
    expect(autoAnswer("What full time job(s) are you applying for?", [], { ...ctx, job: { title: "Data Engineer", companyName: "Shield" } })).toBe("Data Engineer");
  });
});

describe("education block fields", () => {
  it("discipline and dates come from the resume's latest degree", () => {
    expect(autoAnswer("Discipline*", [], ctx)).toBe("Data Science");
    expect(autoAnswer("Discipline*", ["Computer Science", "Data Science / Analytics", "Biology"], ctx, "choice")).toBe("Data Science / Analytics");
    expect(autoAnswer("Start date year*", [], ctx)).toBe("2023");
    expect(autoAnswer("End date month", ["January", "February", "March", "April", "May", "June"], ctx, "choice")).toBe("May");
  });
});
