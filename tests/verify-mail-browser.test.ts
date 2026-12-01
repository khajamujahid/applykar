/**
 * Integration: the Amazon jobs sign-in code step in a real browser (pages served by Playwright routes, never the
 * real site) with the code read from a mocked Gmail API. Nothing is submitted (submit: false).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser } from "playwright";
import { applyAmazon } from "@/lib/apply/amazon-flow";
import type { ApplyRequest } from "@/lib/apply/browser";
import { gmailVerifier, verificationMissText } from "@/lib/inbox/verify-mail";
import { mockGmail } from "./helpers/mock-gmail";

let browser: Browser | null = null;
beforeAll(async () => {
  process.env.AUTH_GOOGLE_ID ||= "test-client";
  process.env.AUTH_GOOGLE_SECRET ||= "test-secret";
  browser = await chromium.launch({ headless: true }).catch(() => null);
}, 60_000);
afterAll(async () => browser?.close());

const OTP_PAGE = (msg = "") => `<html><body><h1>Verify it's you</h1><p>We've sent a verification code to your email. ${msg}</p>
<form action="https://passport.amazon.jobs/check" method="get"><input name="code" autocomplete="one-time-code"><button type="submit">Continue</button></form></body></html>`;
const APP_PAGE = `<html><body><h1>Contact information</h1><form><label for="fn">First name</label><input id="fn" name="firstName" required>
<label for="ln">Last name</label><input id="ln" name="lastName" required><button type="submit">Submit application</button></form></body></html>`;

async function run(codeArrives: boolean) {
  const page = await browser!.newPage();
  const seen: string[] = [];
  await page.route("https://passport.amazon.jobs/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/check") {
      const code = url.searchParams.get("code") ?? "";
      seen.push(code);
      if (code === "482913") return route.fulfill({ contentType: "text/html", body: `<script>location.replace("https://account.amazon.jobs/jobs/1/apply")</script>` });
      return route.fulfill({ contentType: "text/html", body: OTP_PAGE("That code is incorrect.") });
    }
    return route.fulfill({ contentType: "text/html", body: OTP_PAGE() });
  });
  await page.route("https://account.amazon.jobs/**", (route) => route.fulfill({ contentType: "text/html", body: APP_PAGE }));
  const T0 = Date.now();
  let t = T0;
  const store = [{ id: "old", from: "no-reply@amazon.jobs", subject: "Your verification code", text: "Your verification code is 111111", at: T0 - 10 * 60_000 }];
  if (codeArrives) store.push({ id: "new", from: "Amazon.jobs <no-reply@amazon.jobs>", subject: "Your Amazon.jobs verification code", text: "Enter the following one-time passcode (OTP): 482913", at: T0 + 15_000 });
  const verifier = gmailVerifier({ connections: [{ id: "g", refreshToken: "r" }], ats: "amazon", startedAt: new Date(T0), fetchImpl: mockGmail(store).fetchImpl, now: () => t, sleep: async (ms) => void (t += ms) });
  const request = {
    url: "https://passport.amazon.jobs/verify?job=1",
    source: "amazon",
    employer: "Amazon",
    answers: [],
    resumeText: "",
    resumeFilename: null,
    applicant: { name: "Test Applicant", email: "applicant@example.com" },
    submit: false,
    verification: { getCode: verifier.getCode, getLink: verifier.getLink, missText: (kind: "code" | "link") => verificationMissText(kind, "amazon", verifier.missReason()) },
  } as unknown as ApplyRequest;
  const result = await applyAmazon(page, request);
  const url = page.url();
  await page.close();
  return { result, seen, url };
}

describe("Amazon sign-in code from the connected Gmail (browser + mocked Gmail API)", () => {
  it("enters the emailed code (not the old one), signs in and fills the application without submitting", async (ctx) => {
    if (!browser) return ctx.skip();
    const { result, seen, url } = await run(true);
    expect(seen).toEqual(["482913"]);
    expect(url).toContain("account.amazon.jobs/jobs/1/apply");
    expect(result.status).not.toBe("applied");
    expect(result.missing.join(" ")).not.toMatch(/verification code|sign-in/i);
  }, 120_000);

  it("skips with the reason when no code arrives in ~3 minutes", async (ctx) => {
    if (!browser) return ctx.skip();
    const { result, seen } = await run(false);
    expect(seen).toEqual([]);
    expect(result.status).toBe("skipped");
    expect(result.missing).toEqual(["Amazon jobs verification code (Needs you: none arrived in the connected Gmail within 3 minutes)"]);
  }, 120_000);
});
