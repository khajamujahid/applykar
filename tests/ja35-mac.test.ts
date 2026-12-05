import { describe, expect, test, vi } from "vitest";
import { excludedSourcesForRuntime } from "@/lib/apply/pipeline";
import { macBrowser, macLaunchOptions, macProfileDir } from "@/lib/apply/mac-browser";
import { configProblems } from "../scripts/mac-worker";

describe("mac worker", () => {
  test("mac runtime claims Workday and SmartRecruiters; GitHub still excludes them", () => {
    expect(excludedSourcesForRuntime({ APPLY_RUNTIME: "mac", GITHUB_ACTIONS: "true" } as never)).toEqual([]);
    expect(excludedSourcesForRuntime({ GITHUB_ACTIONS: "true" } as never)).toEqual(["workday", "smartrecruiters"]);
  });

  test("real Chrome, visible, persistent profile under ~/applykar-worker", () => {
    const o = macLaunchOptions({} as never);
    expect(o.channel).toBe("chrome");
    expect(o.headless).toBe(false);
    expect(macProfileDir({ HOME: "/Users/k" } as never)).toMatch(/applykar-worker\/chrome-profile$/);
    expect(macProfileDir({ CHROME_PROFILE_DIR: "/x/p" } as never)).toBe("/x/p");
  });

  test("adapter: one persistent Chrome, contexts close only their own tabs, PDFs in headless", async () => {
    const closed: string[] = [];
    const page = (name: string) => ({ name, close: vi.fn(async () => void closed.push(name)) });
    let n = 0;
    const ctx = { newPage: vi.fn(async () => page(`tab${++n}`)), on: vi.fn(), close: vi.fn(async () => undefined) };
    const headless = { newPage: vi.fn(async () => page("pdf")), close: vi.fn(async () => undefined) };
    const chromium = { launchPersistentContext: vi.fn(async () => ctx), launch: vi.fn(async () => headless) };
    const chrome = macBrowser(chromium as never, {} as never);
    const b = await chrome.launch();
    await chrome.launch();
    expect(chromium.launchPersistentContext).toHaveBeenCalledTimes(1);
    const [dir, opts] = chromium.launchPersistentContext.mock.calls[0] as unknown as [string, { channel: string; headless: boolean }];
    expect(dir).toMatch(/chrome-profile$/);
    expect(opts).toMatchObject({ channel: "chrome", headless: false });
    const c1 = await b.newContext();
    const c2 = await b.newContext();
    await c1.newPage();
    await c2.newPage();
    await c1.close();
    expect(closed).toEqual(["tab1"]);
    await b.close(); // no-op: the shared Chrome stays open between drains
    expect(ctx.close).not.toHaveBeenCalled();
    await b.newPage();
    expect(chromium.launch).toHaveBeenCalledWith({ channel: "chrome", headless: true });
    await chrome.shutdown();
    expect(ctx.close).toHaveBeenCalled();
    expect(headless.close).toHaveBeenCalled();
  });

  test("config check names what is missing without values", () => {
    expect(configProblems({} as never)).toEqual(expect.arrayContaining(["DATABASE_URL is missing", "APP_ENCRYPTION_KEY is missing"]));
    expect(configProblems({ DATABASE_URL: "x", APP_ENCRYPTION_KEY: "y", GEMINI_API_KEY: "z", APPLYKAR_URL: "u", WORKER_SECRET: "s" } as never)).toEqual([]);
  });
});

describe("mac state machine pieces", () => {
  test("typing delay parses ranges and is off by default", async () => {
    const { typingDelayMs } = await import("@/lib/apply/browser");
    expect(typingDelayMs("")).toBe(0);
    expect(typingDelayMs("50")).toBe(50);
    expect(typingDelayMs("30-70", () => 0)).toBe(30);
    expect(typingDelayMs("30-70", () => 0.999)).toBe(70);
  });

  test("handleCaptcha only detects; manual review state is encrypted and round-trips", async () => {
    const { chromium } = await import("playwright");
    const { detectCaptcha, captureManualReview, openManualReview } = await import("@/lib/apply/manual-review");
    const prev = process.env.APP_ENCRYPTION_KEY;
    process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    const browser = await chromium.launch({ headless: true });
    try {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await page.route("https://jobs.example.com/**", (r) => r.fulfill({ contentType: "text/html", body: "<form><div class='g-recaptcha' style='width:304px;height:78px'></div><textarea id='g-recaptcha-response'></textarea></form>" }));
      await page.goto("https://jobs.example.com/apply");
      await ctx.addCookies([{ name: "sess", value: "abc", url: "https://jobs.example.com" }]);
      expect(await detectCaptcha(page)).toBe("recaptcha");
      // Nothing is written into the captcha response field.
      expect(await page.locator("#g-recaptcha-response").inputValue()).toBe("");
      const sealed = await captureManualReview(page, "recaptcha");
      expect(sealed).toMatch(/^v1:/);
      expect(sealed).not.toContain("abc");
      const back = openManualReview(sealed);
      expect(back?.url).toBe("https://jobs.example.com/apply");
      expect(back?.cookies.map((c) => c.name)).toEqual(["sess"]);
      await page.setContent("<p>no captcha</p>");
      expect(await detectCaptcha(page)).toBeNull();
      delete process.env.APP_ENCRYPTION_KEY;
      expect(await captureManualReview(page, null)).toBeNull();
    } finally {
      await browser.close();
      if (prev === undefined) delete process.env.APP_ENCRYPTION_KEY;
      else process.env.APP_ENCRYPTION_KEY = prev;
    }
  });
});

test("Leidos Workday sign-in error counts as a sign-in failure", async () => {
  const { isWorkdaySignInFailure } = await import("@/lib/apply/workday-auth");
  expect(isWorkdaySignInFailure("You may have entered the wrong email address or password or your account might be locked.")).toBe(true);
  expect(isWorkdaySignInFailure("Please enter your email")).toBe(false);
});
