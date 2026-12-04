import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { coverLetterText } from "@/lib/extension/finish";
import { finishHref } from "@/components/app/bits";

const require = createRequire(import.meta.url);

describe("finish with the extension", () => {
  it("adds the application id to the employer URL as a hash (never sent to the employer)", () => {
    expect(finishHref("https://x.applytojob.com/apply/abc/Job", "11111111-1111-1111-1111-111111111111")).toBe("https://x.applytojob.com/apply/abc/Job#applykar=11111111-1111-1111-1111-111111111111");
    expect(finishHref("https://x.com/a#old", "id")).toBe("https://x.com/a#applykar=id");
    expect(finishHref("https://x.com/a")).toBe("https://x.com/a");
  });

  it("writes a short cover letter from facts only", () => {
    const text = coverLetterText({ name: "Khaja Mujahiddin", title: "Software Engineer", company: "Veros", skillOverlap: ["Python", "AWS"] });
    expect(text).toContain("Software Engineer role at Veros");
    expect(text).toContain("Python, AWS");
    expect(text.endsWith("Khaja Mujahiddin")).toBe(true);
  });

  it("matches form labels to stored answers without crossing similar questions", () => {
    (globalThis as unknown as { document: object }).document = {};
    (globalThis as unknown as { getComputedStyle: () => void }).getComputedStyle = () => undefined;
    require("../extension/autofill.js");
    const fill = (globalThis as unknown as { ApplykarFill: { Matcher: new (p: unknown) => { find: (t: string[][]) => string | null } } }).ApplykarFill;
    const m = new fill.Matcher({
      answers: [
        { question: "Address", answer: "14 vine st 2" },
        { question: "Email", answer: "a@b.co" },
        { question: "Will you now or in the future require visa sponsorship?", answer: "No" },
      ],
      profileAnswers: [{ key: "sponsorship", question: "Will you now or in the future require visa sponsorship?", answer: "No" }],
    });
    expect(m.find([["Address"]])).toBe("14 vine st 2");
    expect(m.find([["Email Address *"]])).toBe("a@b.co");
    expect(m.find([["Email address"]])).toBe("a@b.co");
    expect(m.find([["Will you require sponsorship to work in the US?"]])).toBe("No");
    expect(m.find([["Date of birth"]])).toBeNull();
    expect(m.find([["City"]])).toBeNull();
  });
});
