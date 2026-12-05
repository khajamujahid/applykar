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
