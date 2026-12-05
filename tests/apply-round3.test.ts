import { describe, expect, it } from "vitest";
import { pickComboOption } from "@/lib/apply/browser";
import { isNonEnglishLabel, notWorthRemembering } from "@/lib/profile/auto-answer";

const PHONE = ["Afghanistan+93", "Norway+47", "United States+1"];

describe("pickComboOption", () => {
  it("ignores leaked phone-code options and picks Yes/No", () => {
    expect(pickComboOption("Yes", [...PHONE, "Yes", "No"], "Receive texts?")).toBe(PHONE.length);
    expect(pickComboOption("No", [...PHONE, "Yes", "No"], "Receive texts?")).toBe(PHONE.length + 1);
  });
  it("maps No to None of the Above (never Norway)", () => {
    const opts = [...PHONE, "Adeedo", "Champions Group", "Sierra Air", "None of the Above"];
    expect(pickComboOption("No", opts, "Have you ever been employed with any brands affiliated with Champions Group?")).toBe(opts.length - 1);
  });
  it("maps an approved I agree to Yes on a Yes/No picker", () => {
    expect(pickComboOption("I agree", [...PHONE, "Yes", "No"], "Receive texts?")).toBe(PHONE.length);
  });
  it("returns -1 for long lists and no match", () => {
    expect(pickComboOption("Maybe", ["Yes", "No"])).toBe(-1);
    expect(pickComboOption("Yes", Array.from({ length: 30 }, (_, i) => `Option ${i}`))).toBe(-1);
  });
  it("keeps phone codes when the field is the phone country", () => {
    expect(pickComboOption("United States+1", PHONE, "Phone country code")).toBe(2);
  });
});

describe("rememberQuestions guard", () => {
  it("skips company-specific, Date, non-English and status markers", () => {
    for (const l of ["Why WHOOP?", "Date", "Volledige naam", "Woon je in Nederland?", "Needs you: captcha", "Non-English application form", "What makes Joko special according to you?"]) {
      expect(notWorthRemembering(l, l.includes("Joko") ? "Joko" : "WHOOP")).toBe(true);
    }
  });
  it("keeps real reusable questions", () => {
    for (const l of ["Alma Mater", "Which programming or scripting languages are you proficient?", "Applicant Initials:", "Which timezone do you work in?"]) {
      expect(notWorthRemembering(l, "Acme")).toBe(false);
    }
    expect(isNonEnglishLabel("What are you looking for in your next role?")).toBe(false);
  });
});
