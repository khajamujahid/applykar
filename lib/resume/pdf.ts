/** HTML -> PDF with Chromium (same engine Tsenta's PDFs come from). Works with local Playwright or a serverless Chromium. */
import type { Browser } from "playwright-core";
import { APPLY_LAUNCH_ARGS } from "@/lib/apply/session";
import type { ResumeData } from "@/lib/resume/types";
import { renderResumeHtml } from "@/lib/resume/render";

/** Put Liberation Sans into the fontconfig dir serverless Chromium reads (/tmp/fonts). */
async function installFonts(): Promise<void> {
  const { mkdir, writeFile, access } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const dir = process.env.FONTCONFIG_PATH || "/tmp/fonts";
  await mkdir(dir, { recursive: true });
  const { LIBERATION_SANS } = await import("@/lib/resume/fonts");
  for (const [name, b64] of Object.entries(LIBERATION_SANS)) {
    const file = join(dir, name);
    if (await access(file).then(() => true, () => false)) continue;
    await writeFile(file, Buffer.from(b64, "base64"));
  }
}

// One unpack of the serverless Chromium binary per process: concurrent executablePath() calls in the same warm
// instance raced on writing /tmp/chromium and made launch fail with "spawn ETXTBSY".
let executablePathP: Promise<string> | null = null;

export async function launchChromium(): Promise<Browser> {
  const { chromium } = await import("playwright-core");
  if (process.env.VERCEL) {
    const serverless = (await import("@sparticuz/chromium")).default;
    executablePathP ??= Promise.all([serverless.executablePath(), installFonts()]).then(([path]) => path);
    const executablePath = await executablePathP.catch((error) => {
      executablePathP = null;
      throw error;
    });
    // The binary can still be busy for a moment right after it is written; retry briefly instead of failing the run.
    for (let attempt = 1; ; attempt++) {
      try {
        return await chromium.launch({ args: [...serverless.args, ...APPLY_LAUNCH_ARGS], executablePath, headless: true });
      } catch (error) {
        if (attempt >= 4 || !/ETXTBSY|EBUSY/.test(String(error))) throw error;
        await new Promise((r) => setTimeout(r, 250 * attempt));
      }
    }
  }
  return chromium.launch({ headless: true, args: APPLY_LAUNCH_ARGS });
}

/**
 * Keep the contact block on one line: no wrapping, and step the font down from 9pt (min 6pt) until it fits the
 * text width. If it still cannot fit, fall back to the normal wrapped line.
 */
export async function fitContactLine(page: import("playwright-core").Page): Promise<void> {
  await page
    .evaluate(() => {
      const el = document.querySelector<HTMLElement>(".contact");
      if (!el) return;
      // Measure at the printed text width (Letter minus 0.5in margins), not the screen viewport.
      const prevWidth = document.body.style.width;
      document.body.style.width = "7.5in";
      el.style.whiteSpace = "nowrap";
      el.style.padding = "0";
      let size = 9;
      while (el.scrollWidth > el.clientWidth + 0.5 && size > 6) {
        size -= 0.25;
        el.style.fontSize = `${size}pt`;
      }
      if (el.scrollWidth > el.clientWidth + 0.5) {
        el.style.whiteSpace = "";
        el.style.fontSize = "";
        el.style.padding = "";
      }
      document.body.style.width = prevWidth;
    })
    .catch(() => undefined);
}

export async function resumePdf(resume: ResumeData, browser?: Browser): Promise<Buffer> {
  const own = browser ? null : await launchChromium();
  const page = await (browser ?? own!).newPage();
  try {
    await page.setContent(renderResumeHtml(resume), { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    await fitContactLine(page);
    return Buffer.from(await page.pdf({ format: "Letter", preferCSSPageSize: true, printBackground: true }));
  } finally {
    await page.close();
    await own?.close();
  }
}
