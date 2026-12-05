import { describe, expect, it } from "vitest";
import { isWorkdaySignInFailure, workdaySignInPasswords } from "@/lib/apply/workday-auth";

describe("workdaySignInPasswords", () => {
  it("returns the primary and a different fallback", () => {
    const { primary, fallback } = workdaySignInPasswords([
      { key: "ats_password", question: "pw", answer: "PrimaryPass1!" },
      { key: "ats_password_fallback", question: "pw2", answer: "FallbackPass2!" },
    ]);
    expect(primary).toBe("PrimaryPass1!");
    expect(fallback).toBe("FallbackPass2!");
  });

  it("omits a fallback that matches the primary", () => {
    const { primary, fallback } = workdaySignInPasswords([
      { key: "ats_password", question: "pw", answer: "SamePass1!" },
      { key: "ats_password_fallback", question: "pw2", answer: "SamePass1!" },
    ]);
    expect(primary).toBe("SamePass1!");
    expect(fallback).toBeNull();
  });

  it("returns nulls when neither password is saved", () => {
    expect(workdaySignInPasswords([])).toEqual({ primary: null, fallback: null });
  });
});

describe("isWorkdaySignInFailure", () => {
  it("detects common invalid-password banners", () => {
    expect(isWorkdaySignInFailure("The password is incorrect.")).toBe(true);
    expect(isWorkdaySignInFailure("Invalid credentials")).toBe(true);
    expect(isWorkdaySignInFailure("An account already exists for this email")).toBe(false);
  });
});
