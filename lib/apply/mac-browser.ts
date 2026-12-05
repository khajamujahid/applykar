import os from "node:os";
import path from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { applyContextOptions } from "@/lib/apply/session";

/**
 * Mac worker browser: his real installed Google Chrome (channel "chrome"), visible (headless false), with a persistent
 * profile so Workday sign-ins survive restarts. Ordinary browser: no stealth patches, no fingerprint changes.
 *
 * The pipeline expects a Browser (newContext per application, newPage for resume PDFs). This adapts one persistent
 * context to that shape: every "context" is a set of tabs in the same Chrome window, and closing it closes only its
 * own tabs. Resume PDFs need headless Chrome (page.pdf), so they render in a separate headless browser.
 */
export function macProfileDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.CHROME_PROFILE_DIR || path.join(os.homedir(), "applykar-worker", "chrome-profile");
}

export function macLaunchOptions(env: NodeJS.ProcessEnv = process.env) {
  const base = applyContextOptions();
  return {
    channel: env.CHROME_CHANNEL || "chrome",
    headless: env.MAC_HEADLESS === "1",
    viewport: base.viewport,
    locale: base.locale,
    timezoneId: base.timezoneId,
    acceptDownloads: true,
  };
}

type Launcher = {
  launchPersistentContext: (dir: string, options: Record<string, unknown>) => Promise<BrowserContext>;
  launch: (options: Record<string, unknown>) => Promise<Browser>;
};

/** One shared Chrome for the whole process; `close()` on the returned object is a no-op (use shutdown()). */
export function macBrowser(chromium: Launcher, env: NodeJS.ProcessEnv = process.env) {
  let ctxP: Promise<BrowserContext> | null = null;
  let pdfP: Promise<Browser> | null = null;
  const persistent = () =>
    (ctxP ??= chromium.launchPersistentContext(macProfileDir(env), macLaunchOptions(env)).then((ctx) => {
      if (env.APPLY_LOG_STEPS === "1") console.log(JSON.stringify({ at: new Date().toISOString(), evt: "chrome_opened", profile: macProfileDir(env) }));
      ctx.on("close", () => {
        ctxP = null;
      });
      return ctx;
    }).catch((error: unknown) => {
      ctxP = null;
      throw error;
    }));
  const pdfBrowser = () =>
    (pdfP ??= chromium.launch({ channel: env.CHROME_CHANNEL || "chrome", headless: true }).catch(() => chromium.launch({ headless: true })).catch((error: unknown) => {
      pdfP = null;
      throw error;
    }));

  const browser = {
    async newContext() {
      const ctx = await persistent();
      const mine = new Set<Page>();
      return {
        async newPage() {
          const page = await ctx.newPage();
          mine.add(page);
          return page;
        },
        pages: () => [...mine],
        async close() {
          await Promise.all([...mine].map((p) => p.close().catch(() => undefined)));
          mine.clear();
        },
      };
    },
    async newPage() {
      return (await pdfBrowser()).newPage();
    },
    isConnected: () => true,
    async close() {},
  };
  return {
    launch: async () => {
      await persistent();
      return browser as unknown as Browser;
    },
    async shutdown() {
      const [ctx, pdf] = await Promise.all([ctxP?.catch(() => null), pdfP?.catch(() => null)]);
      await ctx?.close().catch(() => undefined);
      await pdf?.close().catch(() => undefined);
    },
  };
}
