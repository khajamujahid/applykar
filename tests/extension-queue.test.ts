/** Extension 0.5.0 Queue Mode + Workday engine, in real Chromium against local fixtures with a mocked Applykar API.
 *  Nothing real is contacted: *.example.test and acme.wd1.myworkdayjobs.com are answered by route mocks. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type BrowserContext, type Page, type Worker } from "playwright-core";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const chrome: any;

const ext = path.resolve(__dirname, "../extension");
const APP = "https://applykar.test";
const WD_ID = "aaaaaaaa-2222-3333-4444-555555555555";
const CAP_ID = "bbbbbbbb-2222-3333-4444-555555555555";
const STUCK_ID = "cccccccc-2222-3333-4444-555555555555";
const WD_URL = "https://acme.wd1.myworkdayjobs.com/en-US/careers/job/Remote/Software-Engineer_R1";
const PDF = Buffer.from("%PDF-1.4\n" + "x".repeat(2200) + "\n%%EOF");

let calls: { applied: { id: string; body: unknown }[]; login: unknown[]; tailor: string[] };
let queueItems: unknown[];

const CAPTCHA_FORM = `<!doctype html><html><head><title>Apply - Beta</title></head><body><h1>Apply for Data Engineer</h1>
<form id="f"><label for="fn">First name *</label><input id="fn" name="first_name" required />
<label for="em">Email *</label><input id="em" name="email" type="email" required />
<div class="g-recaptcha" data-sitekey="k" style="width:300px;height:78px;border:1px solid #ccc"></div><textarea name="g-recaptcha-response" id="g-recaptcha-response" style="display:none"></textarea>
<button type="submit">Submit Application</button></form>
<script>window.__submits=0;document.getElementById("f").addEventListener("submit",function(e){e.preventDefault();window.__submits++;document.body.innerHTML="<h2>Thank you for applying</h2>";});</script></body></html>`;

/** A tiny Workday look-alike: SPA steps re-rendered in place, data-automation-id selectors like the real site. */
const WORKDAY = `<!doctype html><html><head><title>Software Engineer - Acme Careers</title></head><body><div id="root"></div>
<script>
var stuck = location.search.indexOf("stuck=1") >= 0;
window.__next = {}; window.__submits = 0; window.__logins = [];
var root = document.getElementById("root");
function btn(id, text) { return '<button type="button" data-automation-id="' + id + '">' + text + '</button>'; }
function render(state, err) {
  window.__state = state;
  var e = err ? '<div data-automation-id="errorMessage">' + err + '</div>' : '';
  if (state === "posting") root.innerHTML = '<h2>Software Engineer</h2><p>Build Python services.</p>' + btn("adventureButton", "Apply");
  if (state === "choose") root.innerHTML = '<h2>Start Your Application</h2>' + btn("applyManually", "Apply Manually");
  if (state === "create") root.innerHTML = '<h2>Create Account</h2>' + e + '<label>Email Address *<input data-automation-id="email" type="email"></label><label>Password *<input data-automation-id="password" type="password"></label><label>Verify New Password *<input data-automation-id="verifyPassword" type="password"></label><input type="checkbox" data-automation-id="createAccountCheckbox"> I agree' + btn("createAccountSubmitButton", "Create Account") + (err ? '<a href="#" data-automation-id="signInLink">Sign In</a>' : '');
  if (state === "signin") root.innerHTML = '<h2>Sign In</h2>' + e + '<label>Email Address *<input data-automation-id="email" type="email"></label><label>Password *<input data-automation-id="password" type="password"></label>' + btn("signInSubmitButton", "Sign In");
  if (state === "info") root.innerHTML = '<h2>My Information</h2>' + e + '<div data-automation-id="formField-email"><label for="e1">Email *</label><input id="e1" required></div>' + btn("pageFooterNextButton", "Save and Continue");
  if (state === "questions") root.innerHTML = '<h2>Application Questions</h2>' + e + '<div data-automation-id="formField-q1"><label for="q1">Are you legally authorized to work in the United States? *</label><select id="q1" required><option value="">Select One</option><option>Yes</option><option>No</option></select></div>' + btn("pageFooterNextButton", "Next");
  if (state === "review") root.innerHTML = '<h2>Review</h2><p>Email and answers look good.</p>' + btn("pageFooterNextButton", "Submit");
  if (state === "done") root.innerHTML = '<h2>Application Submitted</h2><p>Thank you for applying.</p>';
}
root.addEventListener("click", function (ev) {
  var t = ev.target.closest("[data-automation-id]"); if (!t) return;
  var id = t.getAttribute("data-automation-id"), s = window.__state;
  if (id === "adventureButton") render("choose");
  if (id === "applyManually") render("create");
  if (id === "signInLink") { ev.preventDefault(); render("signin"); }
  if (id === "createAccountSubmitButton") { window.__logins.push("create:" + root.querySelector("[data-automation-id=password]").value); render("create", "An account already exists for this email address."); }
  if (id === "signInSubmitButton") {
    var pw = root.querySelector("[data-automation-id=password]").value; window.__logins.push("signin:" + pw);
    if (pw === "fallback-pw") render("info"); else render("signin", "Wrong email or password.");
  }
  if (id === "pageFooterNextButton") {
    window.__next[s] = (window.__next[s] || 0) + 1;
    if (s === "info") { if (stuck) return render("info", "Something went wrong. Please try again."); return root.querySelector("#e1").value ? render("questions") : render("info", "Error: Email is required"); }
    if (s === "questions") return root.querySelector("#q1").value ? render("review") : render("questions", "Error: answer the question");
    if (s === "review") { window.__submits++; render("done"); }
  }
});
render("posting");
</script></body></html>`;

let ctx: BrowserContext;
let sw: Worker;
let available = true;

function packet(id: string) {
  const wd = id !== CAP_ID;
  return {
    id, title: wd ? "Software Engineer" : "Data Engineer", company: wd ? "Acme" : "Beta", status: "skipped", ats: wd ? "workday" : "greenhouse",
    formUrl: wd ? WD_URL : "https://jobs.example.test/captcha/1", answers: [],
    profileAnswers: [
      { key: "first_name", question: "First name", answer: "Khaja" },
      { key: "email", question: "Email", answer: "khaja@example.com" },
      { key: "work_authorization", question: "Are you legally authorized to work in the United States?", answer: "Yes" },
    ],
    missing: [], resume: { available: true, tailored: true, filename: "Khaja_Resume.pdf" }, coverLetter: "Dear Hiring Team",
  };
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "applykar-q-"));
  ctx = await chromium.launchPersistentContext(dir, { channel: "chromium", headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 15_000 }));
  await sw.evaluate(() => chrome.storage.local.set({ baseUrl: "https://applykar.test", token: "test-token", autoSubmit: true }));
  await ctx.route("https://jobs.example.test/**", (route) => route.fulfill({ contentType: "text/html", body: CAPTCHA_FORM }));
  await ctx.route("https://acme.wd1.myworkdayjobs.com/**", (route) => route.fulfill({ contentType: "text/html", body: WORKDAY }));
  await ctx.route(`${APP}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, OPTIONS" };
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(body) });
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (req.headers().authorization !== "Bearer test-token") return json({ error: "Unauthorized" }, 401);
    if (url.pathname === "/api/extension/queue") return json({ items: queueItems, count: queueItems.length });
    const m = /\/api\/extension\/finish\/([0-9a-f-]{36})(\/[a-z-]+)?$/.exec(url.pathname);
    if (!m) return json({});
    const [, id, sub] = m;
    if (sub === "/tailor") { calls.tailor.push(id); return json({ tailored: true, score: 88, fallback: null, reason: null }); }
    if (sub === "/answers") return json({ answers: [], flagged: [], ai: "ok" });
    if (sub === "/applied") { calls.applied.push({ id, body: JSON.parse(req.postData() ?? "{}") }); return json({ ok: true }); }
    if (sub === "/resume") return route.fulfill({ contentType: "application/pdf", headers: cors, body: PDF });
    if (sub === "/ats-login") { calls.login.push(JSON.parse(req.postData() ?? "{}")); return json({ email: "khaja@example.com", password: "primary-pw", fallback: "fallback-pw" }); }
    if (sub === "/verify-link") return json({ link: null });
    return json(packet(id));
  });
}

beforeAll(async () => {
  try { await setup(); } catch { available = false; }
}, 60_000);
afterAll(async () => { await ctx?.close(); });

async function startQueue(): Promise<Page> {
  const pageP = ctx.waitForEvent("page");
  const r = await sw.evaluate(() => (globalThis as unknown as { queueStart: () => Promise<unknown> }).queueStart());
  expect(r).toMatchObject({ ok: true });
  return pageP;
}

describe("Queue Mode + Workday engine", () => {
  const it2 = (name: string, fn: () => Promise<void>) => it(name, async (t) => { if (!available) return t.skip(); calls = { applied: [], login: [], tailor: [] }; await fn(); }, 120_000);

  it2("Workday: Apply -> Apply Manually -> account exists -> sign in (fallback after a rejected primary) -> Next per step -> Submit -> applied; then the captcha job waits for the user", async () => {
    queueItems = [
      { id: WD_ID, title: "Software Engineer", company: "Acme", ats: "workday", formUrl: WD_URL, reason: "workday", updatedAt: "2026-12-05T12:00:00Z" },
      { id: CAP_ID, title: "Data Engineer", company: "Beta", ats: "greenhouse", formUrl: "https://jobs.example.test/captcha/1", reason: "captcha", updatedAt: "2026-12-05T11:00:00Z" },
    ];
    const page = await startQueue();
    await page.waitForFunction(() => (window as unknown as { __state?: string }).__state === "done", undefined, { timeout: 90_000 });
    const wd = await page.evaluate(() => ({ next: (window as unknown as { __next: Record<string, number> }).__next, submits: (window as unknown as { __submits: number }).__submits, logins: (window as unknown as { __logins: string[] }).__logins }));
    expect(wd.logins).toEqual(["create:primary-pw", "signin:primary-pw", "signin:fallback-pw"]);
    expect(wd.next).toEqual({ info: 1, questions: 1, review: 1 });
    expect(wd.submits).toBe(1);
    expect(calls.login.length).toBeGreaterThan(0);
    expect((calls.login[0] as { url: string }).url).toContain("myworkdayjobs.com");
    await expect.poll(() => calls.applied.filter((a) => a.id === WD_ID).length, { timeout: 15_000 }).toBeGreaterThan(0);
    // Next job: the captcha form. Nothing is submitted until the (simulated) user completes the captcha.
    await page.waitForURL(/jobs\.example\.test\/captcha/, { timeout: 30_000 });
    await expect.poll(async () => page.evaluate(() => (document.getElementById("applykar-finish-banner")?.shadowRoot?.getElementById("box") as HTMLElement | null)?.innerText ?? ""), { timeout: 30_000 }).toContain("complete the captcha");
    await page.waitForTimeout(3000);
    expect(await page.evaluate(() => (window as unknown as { __submits: number }).__submits)).toBe(0);
    await page.evaluate(() => { (document.getElementById("g-recaptcha-response") as HTMLTextAreaElement).value = "user-solved-token"; });
    await page.waitForFunction(() => document.body.innerText.includes("Thank you for applying"), undefined, { timeout: 20_000 });
    await expect.poll(() => calls.applied.filter((a) => a.id === CAP_ID).length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(calls.tailor).toEqual([WD_ID, CAP_ID]);
    await expect.poll(async () => (await sw.evaluate(() => chrome.storage.local.get("queue"))).queue.active, { timeout: 10_000 }).toBe(false);
    await page.close();
  });

  it2("Workday step-loop guard: a step that keeps erroring gets exactly one Next click, then waits for the user", async () => {
    queueItems = [{ id: STUCK_ID, title: "Software Engineer", company: "Acme", ats: "workday", formUrl: WD_URL + "?stuck=1", reason: "workday", updatedAt: "2026-12-05T12:00:00Z" }];
    const page = await startQueue();
    await page.waitForFunction(() => (window as unknown as { __next: Record<string, number> }).__next?.info === 1, undefined, { timeout: 90_000 });
    await page.waitForTimeout(9000);
    expect(await page.evaluate(() => (window as unknown as { __next: Record<string, number> }).__next)).toEqual({ info: 1 });
    expect(calls.applied).toHaveLength(0);
    await sw.evaluate(() => (globalThis as unknown as { queueStop: () => Promise<void> }).queueStop());
    await page.close();
  });
});
