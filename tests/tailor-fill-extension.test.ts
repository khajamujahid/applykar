/** Loads the real extension in Chromium and drives Tailor & Fill against local fixture pages with a mocked Applykar API.
 *  No real employer is contacted: every https://*.example.test request is answered by route mocks. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type BrowserContext, type Page, type Worker } from "playwright-core";
import { cleanQuestions, companyFromUrl } from "@/lib/extension/tailor-fill";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const chrome: any;

const ext = path.resolve(__dirname, "../extension");
const APP = "https://applykar.test";
const APP_ID = "11111111-2222-3333-4444-555555555555";
const PDF = Buffer.from("%PDF-1.4\n" + "x".repeat(2200) + "\n%%EOF");

type Calls = { start: unknown[]; tailor: number; answers: unknown[]; applied: unknown[]; submits: number };
let calls: Calls;
let answerReply: Record<string, unknown>;
let startReply: Record<string, unknown>;

const FORM = (variant: string) => `<!doctype html><html><head><title>Apply - Acme</title></head><body>
<h1>Apply for Senior Python Developer</h1>
<form id="f">
  <label for="fn">First name *</label><input id="fn" name="first_name" required />
  <label for="ln">Last name *</label><input id="ln" name="last_name" required />
  <label for="em">Email *</label><input id="em" name="email" type="email" required />
  <label for="ph">Phone</label><input id="ph" name="phone" />
  <label for="rs">Resume/CV *</label><input id="rs" name="resume" type="file" required />
  <label for="wa">Are you legally authorized to work in the United States? *</label>
  <select id="wa" name="wa" required><option value="">Select...</option><option>Yes</option><option>No</option></select>
  <label for="why">What excites you about building data pipelines? *</label><textarea id="why" name="why" required></textarea>
  ${variant.includes("flag") ? '<label for="ssn">Social security number *</label><input id="ssn" name="ssn" required />' : ""}
  ${variant.includes("pw") ? '<label for="pw">Create a password</label><input id="pw" type="password" />' : ""}
  ${variant.includes("captcha") ? '<div class="g-recaptcha" data-sitekey="k" style="width:300px;height:78px;border:1px solid #ccc"></div><textarea name="g-recaptcha-response" id="g-recaptcha-response" style="display:none"></textarea>' : ""}
  <button type="submit" id="go">Submit Application</button>
</form>
<script>
  window.__submits = 0;
  document.getElementById("f").addEventListener("submit", function (e) {
    e.preventDefault(); window.__submits++;
    document.body.innerHTML = "<h2>Thank you for applying</h2><p>We have received your application.</p>";
  });
</script></body></html>`;

const POSTING = `<!doctype html><html><head><title>Senior Python Developer at Acme</title></head><body><main>
<h1>Senior Python Developer</h1><p class="company-name">Acme</p>
<p>Responsibilities: build data pipelines in Python and SQL. Qualifications: 5 years of experience.</p>
<a href="/apply/1">Apply</a></main></body></html>`;

let ctx: BrowserContext;
let sw: Worker;
let available = true;

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "applykar-pw-"));
  ctx = await chromium.launchPersistentContext(dir, { channel: "chromium", headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 15_000 }));
  await sw.evaluate(() => chrome.storage.local.set({ baseUrl: "https://applykar.test", token: "test-token", autoSubmit: true }));
  await ctx.route("https://jobs.example.test/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/posting")) return route.fulfill({ contentType: "text/html", body: POSTING });
    if (url.pathname.startsWith("/apply")) return route.fulfill({ contentType: "text/html", body: FORM(url.search) });
    if (url.pathname.startsWith("/direct")) return route.fulfill({ contentType: "text/html", body: FORM(url.search).replace("<h1>Apply for Senior Python Developer</h1>", "<h1>Senior Python Developer</h1><p>Responsibilities: build data pipelines. Qualifications: Python.</p>") });
    if (url.pathname.startsWith("/frame")) return route.fulfill({ contentType: "text/html", body: '<!doctype html><title>Senior Python Developer at Acme</title><h1>Senior Python Developer</h1><p>Responsibilities: Python and SQL data pipelines. Qualifications: 5 years.</p><iframe src="/apply/1" style="width:900px;height:1000px;border:0"></iframe>' });
    return route.fulfill({ status: 404, body: "no" });
  });
  await ctx.route(`${APP}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const json = (body: unknown) => route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type" }, body: JSON.stringify(body) });
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, OPTIONS" } });
    if (url.pathname === "/api/extension/tailor-fill") { calls.start.push(JSON.parse(req.postData() ?? "{}")); return json(startReply); }
    if (url.pathname.endsWith("/tailor")) { calls.tailor++; return json({ tailored: true, score: 91, fallback: null, reason: null }); }
    if (url.pathname.endsWith("/answers")) { calls.answers.push(JSON.parse(req.postData() ?? "{}")); return json(answerReply); }
    if (url.pathname.endsWith("/applied")) { calls.applied.push(JSON.parse(req.postData() ?? "{}")); return json({ ok: true }); }
    if (url.pathname.endsWith("/resume")) return route.fulfill({ contentType: "application/pdf", headers: { "access-control-allow-origin": "*" }, body: PDF });
    if (url.pathname.startsWith("/api/extension/finish/")) {
      return json({
        id: APP_ID, title: "Senior Python Developer", company: "Acme", status: "ready_for_review", ats: "other", formUrl: "https://jobs.example.test/apply/1",
        answers: [],
        profileAnswers: [
          { key: "first_name", question: "First name", answer: "Khaja" },
          { key: "last_name", question: "Last name", answer: "Mohammed" },
          { key: "email", question: "Email", answer: "khaja@example.com" },
          { key: "phone", question: "Phone", answer: "5551234567" },
          { key: "work_authorization", question: "Are you legally authorized to work in the United States?", answer: "Yes" },
        ],
        missing: [], resume: { available: true, tailored: true, filename: "Khaja_Resume.pdf" }, coverLetter: "Dear Hiring Team",
      });
    }
    return json({});
  });
}

async function tabState(page: Page) {
  return page.evaluate(() => ({ submits: (window as unknown as { __submits?: number }).__submits ?? -1, text: document.body.innerText }));
}

async function banner(page: Page) {
  return page.evaluate(() => (document.getElementById("applykar-finish-banner")?.shadowRoot?.getElementById("box") as HTMLElement | null)?.innerText ?? "");
}

async function runTailorFill(page: Page) {
  const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u })).map((t: { id: number }) => t.id)[0], page.url().split("?")[0] + "*");
  await sw.evaluate((id) => (globalThis as unknown as { tailorFill: (id: number) => Promise<unknown> }).tailorFill(id as number), tabId);
}

beforeAll(async () => {
  try { await setup(); } catch { available = false; }
}, 60_000);
afterAll(async () => { await ctx?.close(); });

function reset() {
  calls = { start: [], tailor: 0, answers: [], applied: [], submits: 0 };
  startReply = { ok: true, applicationId: APP_ID, jobId: "j1", status: "ready_for_review", reusedJob: false, alreadyApplied: false };
  answerReply = { answers: [{ label: "What excites you about building data pipelines?", answer: "I enjoy building reliable Python and SQL pipelines.", source: "ai" }], flagged: [], ai: "ok" };
}

describe("server helpers", () => {
  it("derives a company name from the URL when the page has none", () => {
    expect(companyFromUrl("https://jobs.lever.co/linear/abc")).toBe("Linear");
    expect(companyFromUrl("https://boards.greenhouse.io/stripe/jobs/1")).toBe("Stripe");
    expect(companyFromUrl("https://careers.acme-corp.com/apply")).toBe("Acme Corp");
  });
  it("cleans the question list the extension sends", () => {
    const qs = cleanQuestions([{ label: "Why us? *", options: ["Yes", "No"], required: true }, { label: "Why us? *" }, { label: "" }, null]);
    expect(qs).toHaveLength(1);
    expect(qs[0]).toMatchObject({ kind: "choice", required: true, options: ["Yes", "No"] });
  });
});

describe("Tailor & Fill in the extension", () => {
  const it2 = (name: string, fn: () => Promise<void>) => it(name, async (ctxTest) => { if (!available) return ctxTest.skip(); reset(); await fn(); }, 60_000);

  it2("posting -> Apply link -> tailors, fills, answers the AI question, and presses Submit by itself", async () => {
    const page = await ctx.newPage();
    await page.goto("https://jobs.example.test/posting/1");
    await runTailorFill(page);
    await page.waitForURL(/\/apply\/1/, { timeout: 15_000 });
    await page.waitForFunction(() => document.body.innerText.includes("Thank you for applying"), undefined, { timeout: 30_000 });
    expect(calls.start).toHaveLength(1);
    expect(calls.start[0]).toMatchObject({ title: "Senior Python Developer", company: "Acme" });
    expect(calls.tailor).toBe(1);
    expect(calls.answers.length).toBeGreaterThanOrEqual(1);
    await expect.poll(() => calls.applied.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(calls.applied[0]).toMatchObject({ how: "confirmation-page", auto: true });
    await page.close();
  });

  it2("captcha on the page: waits, never touches it, and submits only after the token appears", async () => {
    const page = await ctx.newPage();
    await page.goto("https://jobs.example.test/direct/1?captcha=1");
    await runTailorFill(page);
    await expect.poll(async () => (await banner(page)).includes("complete the captcha"), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(3500);
    expect((await tabState(page)).submits).toBe(0);
    await page.evaluate(() => { (document.getElementById("g-recaptcha-response") as HTMLTextAreaElement).value = "user-solved-token"; });
    await page.waitForFunction(() => document.body.innerText.includes("Thank you for applying"), undefined, { timeout: 20_000 });
    await page.close();
  });

  it2("a sensitive/needs-you question blocks auto-submit and is highlighted", async () => {
    answerReply = { answers: [{ label: "What excites you about building data pipelines?", answer: "Pipelines.", source: "ai" }], flagged: [{ label: "Social security number", reason: "sensitive" }], ai: "ok" };
    const page = await ctx.newPage();
    await page.goto("https://jobs.example.test/direct/1?flag=1");
    await runTailorFill(page);
    await expect.poll(async () => (await banner(page)).includes("Waiting for you"), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(3500);
    expect((await tabState(page)).submits).toBe(0);
    expect(await page.evaluate(() => (document.getElementById("ssn") as HTMLElement).style.outline)).toContain("solid");
    await page.close();
  });

  it2("a password field means you press Submit", async () => {
    const page = await ctx.newPage();
    await page.goto("https://jobs.example.test/direct/1?pw=1");
    await runTailorFill(page);
    await expect.poll(async () => (await banner(page)).includes("press Submit yourself"), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(3500);
    expect((await tabState(page)).submits).toBe(0);
    await page.close();
  });

  it2("AI unavailable: unanswered required question stays empty and nothing is submitted", async () => {
    answerReply = { answers: [], flagged: [{ label: "What excites you about building data pipelines?", reason: "needs_you" }], ai: "unavailable" };
    const page = await ctx.newPage();
    await page.goto("https://jobs.example.test/direct/1");
    await runTailorFill(page);
    await expect.poll(async () => (await banner(page)).includes("Waiting for you"), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(3500);
    expect((await tabState(page)).submits).toBe(0);
    await page.close();
  });

  it2("auto-submit off: fills but never clicks Submit", async () => {
    await sw.evaluate(() => chrome.storage.local.set({ autoSubmit: false }));
    try {
      const page = await ctx.newPage();
      await page.goto("https://jobs.example.test/direct/1");
      await runTailorFill(page);
      await expect.poll(async () => (await banner(page)).includes("press Submit"), { timeout: 30_000 }).toBe(true);
      await page.waitForTimeout(4000);
      expect((await tabState(page)).submits).toBe(0);
      expect(await page.inputValue("#fn")).toBe("Khaja");
      await page.close();
    } finally {
      await sw.evaluate(() => chrome.storage.local.set({ autoSubmit: true }));
    }
  });

  it2("form inside an iframe: fills and submits in the frame, banner shows on the top page", async () => {
    const page = await ctx.newPage();
    await page.goto("https://jobs.example.test/frame/1");
    await runTailorFill(page);
    const frame = page.frames().find((f) => f.url().includes("/apply/1"))!;
    await frame.waitForFunction(() => document.body.innerText.includes("Thank you for applying"), undefined, { timeout: 30_000 });
    await expect.poll(() => calls.applied.length, { timeout: 10_000 }).toBeGreaterThan(0);
    await expect.poll(async () => (await banner(page)).includes("Done"), { timeout: 10_000 }).toBe(true);
    await page.close();
  });

  it2("already applied: stops without filling", async () => {
    startReply = { ok: true, applicationId: APP_ID, jobId: "j1", status: "applied", reusedJob: true, alreadyApplied: true };
    const page = await ctx.newPage();
    await page.goto("https://jobs.example.test/direct/1");
    await runTailorFill(page);
    await expect.poll(async () => (await banner(page)).includes("Already applied"), { timeout: 15_000 }).toBe(true);
    expect(calls.tailor).toBe(0);
    expect(await page.inputValue("#fn")).toBe("");
    await page.close();
  });
});
