import { expect, test } from "vitest";
import { workAuthOption } from "@/lib/profile/answer-catalog";
import { pickComboOption } from "@/lib/apply/browser";
const opts = ["I am authorized to work for any employer in the US (No sponsorship required now or in the future)","I am a TN Visa holder","I’m currently authorized to work, but will require sponsorship in the future (e.g., F-1 OPT/STEM, J-1, CPT)","I currently require sponsorship to work in the U.S. (e.g., H-1B transfer, E-3, O-1)","I am not authorized to work in the U.S. (new visa needed)"];
test("workable sponsorship", () => {
  const q = "Do you now, or will you in the future, require employer sponsorship to work or continue working in the United States?";
  expect(workAuthOption("No", q, opts)).toBe(opts[0]);
  expect(pickComboOption("No", opts, q)).toBe(0);
  expect(workAuthOption("Yes", q, opts)).toBeNull();
  expect(workAuthOption("No", "How many days per week?", opts)).toBeNull();
  expect(workAuthOption("Yes", "Are you legally authorized to work in the US?", opts)).toBe(opts[0]);
  expect(workAuthOption("No", q, ["Yes", "No"])).toBeNull();
});
