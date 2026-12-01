import { describe, expect, it } from "vitest";
import { workdayDegreeAbbr } from "@/lib/apply/ats-flows";

describe("(b) Workday degree abbreviations", () => {
  it("maps resume degrees to tenant abbreviations", () => {
    expect(workdayDegreeAbbr("Master of Science (M.S.), Data Science")).toBe("MS");
    expect(workdayDegreeAbbr("Bachelor of Science (B.S.), Computer Science")).toBe("BS");
    expect(workdayDegreeAbbr("Bachelor of Arts, Economics")).toBe("BA");
    expect(workdayDegreeAbbr("Master of Business Administration (MBA)")).toBe("MBA");
    expect(workdayDegreeAbbr("Ph.D. in Physics")).toBe("PHD");
    expect(workdayDegreeAbbr("High School Diploma")).toBeNull();
  });
});
