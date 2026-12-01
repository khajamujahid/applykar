import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { closedPage, emptyRequiredFields, isNotApplicationField } from "@/lib/apply/browser";

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ headless: true }); });
afterAll(async () => { await browser?.close(); });

describe("ATS re-test round 6", () => {
  it("#36 lists empty required selects, react-select dummies, radios and checkboxes", async () => {
    const page = await browser.newPage();
    await page.setContent(`<form>
      <label for="fn">First Name*</label><input id="fn" aria-required="true" value="A" />
      <div class="select__container"><label for="gpa">GPA (Undergraduate)*</label>
        <div class="select__control"><div class="select__value-container"><div class="select__placeholder">Select...</div>
        <div class="select__input-container"><input id="gpa" role="combobox" aria-required="true" style="width:4px" /></div></div></div>
        <input required tabindex="-1" value="" style="opacity:0;width:600px;height:20px" />
      </div>
      <div class="select__container"><label for="deg">Degree*</label>
        <div class="select__control"><div class="select__value-container"><div class="select__single-value">Bachelor's</div>
        <div class="select__input-container"><input id="deg" role="combobox" aria-required="true" style="width:4px" /></div></div></div>
        <input required tabindex="-1" value="x" style="opacity:0;width:600px;height:20px" />
      </div>
      <label for="src">Source*</label><select id="src" required><option value="">Select</option><option value="a">A</option></select>
      <fieldset><legend>Are you a US citizen?*</legend><input type="radio" name="c" value="y" required style="width:1px;height:1px" />Yes<input type="radio" name="c" value="n" style="width:1px;height:1px" />No</fieldset>
      <label><input type="checkbox" id="cert" required /> I certify the above</label>
      <input type="hidden" required />
    </form>`);
    const empty = await emptyRequiredFields(page);
    expect(empty).toEqual(expect.arrayContaining(["GPA (Undergraduate)*", "Source*", "Are you a US citizen?*", "I certify the above"]));
    expect(empty.some((l) => /first name|degree/i.test(l))).toBe(false);
    await page.close();
  });
  it("#44 ignores email-a-friend widgets", () => {
    expect(isNotApplicationField("Your friend’s email address:")).toBe(true);
    expect(isNotApplicationField("Email this job to a colleague")).toBe(true);
    expect(isNotApplicationField("Were you referred by a friend?")).toBe(false);
    expect(isNotApplicationField("Email address")).toBe(false);
  });
  it("#45 SuccessFactors not-viewable page is closed", () => {
    expect(closedPage("This job cannot be viewed at this time. It has either been deleted or is no longer available for application.")).toBe(true);
    expect(closedPage("Apply now for Software Engineer")).toBe(false);
  });
});
