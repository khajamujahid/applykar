import { describe, expect, it } from "vitest";
import { withOwnerName } from "@/lib/apply/pipeline";
import type { ResumeData } from "@/lib/resume/types";

const base = (first: string, last: string) => ({ personalInformation: { firstName: first, lastName: last } }) as unknown as ResumeData;

describe("resume header name", () => {
  it("keeps the name exactly as the base resume has it (reference: Khaja Mujahiddin)", () => {
    const r = withOwnerName(base("Khaja", "Mujahiddin"), "Khaja Mujahiddin Mohammed");
    expect([r.personalInformation.firstName, r.personalInformation.lastName].join(" ")).toBe("Khaja Mujahiddin");
    expect(withOwnerName(base("Applykar", "Tester"), "Khaja Mujahiddin Mohammed").personalInformation.lastName).toBe("Tester");
  });
});
