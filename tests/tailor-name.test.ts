import { describe, expect, it } from "vitest";
import { withOwnerName } from "@/lib/apply/pipeline";
import type { ResumeData } from "@/lib/resume/types";

const base = (first: string, last: string) => ({ personalInformation: { firstName: first, lastName: last } }) as unknown as ResumeData;

describe("resume header name", () => {
  it("extends a shorter form of the owner name", () => {
    const r = withOwnerName(base("Khaja", "Mujahiddin"), "Khaja Mujahiddin Mohammed");
    expect([r.personalInformation.firstName, r.personalInformation.lastName].join(" ")).toBe("Khaja Mujahiddin Mohammed");
  });
  it("leaves a different or full name alone", () => {
    expect(withOwnerName(base("Applykar", "Tester"), "Khaja Mujahiddin Mohammed").personalInformation.lastName).toBe("Tester");
    expect(withOwnerName(base("Khaja", "Mujahiddin Mohammed"), "Khaja Mujahiddin Mohammed").personalInformation.lastName).toBe("Mujahiddin Mohammed");
  });
});
