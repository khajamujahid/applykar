/**
 * Resume upload for hosted application forms, including React dropzones (Rippling, Ashby, …) that upload
 * asynchronously to a presigned bucket and parse the resume. Picks the real resume input, uploads, and waits for the
 * site to confirm (2xx upload + no spinner, or the filename / a remove button in the field) instead of a flat sleep.
 * A rejection or an upload that never confirms is reported as an error so the form is never submitted without it.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Page, Response } from "playwright";

export type FileInputInfo = { id: string; name: string; accept: string; aria: string; testids: string; container: string };

const RESUME_RE = /r[ée]sum[ée]|\bcv\b|curriculum/i;
const OTHER_FILE_RE = /cover[ _-]?letter|portfolio|photo|avatar|headshot|picture|autofill|transcript|writing sample|certific/i;
export const UPLOAD_URL_RE = /upload|\/files?\b|attachment|s3[.-]|amazonaws\.com|storage\.googleapis\.com|blob\.core\.windows\.net|\/media\b/i;
export const UPLOAD_ERROR_RE = /invalid file|file type|too large|exceeds|failed to upload|upload failed|could not upload|rejected|unsupported|not supported|not allowed/i;
const NOISE_RE = /datadog|sentry|analytics|segment\.io|rum\?|google-analytics|hotjar|parse_?resume/i;
const MAX_BYTES = 2 * 1024 * 1024;

/** Higher = more likely the resume field. Negative = not a resume field (cover letter, photo, autofill picker, …). */
export function scoreFileInput(info: FileInputInfo): number {
  if (info.accept && !/pdf|\.doc|application\/|\*/i.test(info.accept)) return -10;
  const own = `${info.id} ${info.name} ${info.aria} ${info.testids}`;
  if (OTHER_FILE_RE.test(own)) return -5;
  if (RESUME_RE.test(own)) return 10;
  const near = info.container;
  const resumeNear = RESUME_RE.test(near);
  const otherNear = OTHER_FILE_RE.test(near);
  if (resumeNear && !otherNear) return 6;
  if (resumeNear) return 3;
  if (otherNear) return -2;
  return 1;
}

/** Index of the resume input; an excluded input only when nothing better exists (-1 = none). */
export function pickResumeInput(inputs: FileInputInfo[]): number {
  let best = -1;
  let bestScore = -Infinity;
  inputs.forEach((info, n) => {
    const s = scoreFileInput(info);
    if (s > bestScore) { best = n; bestScore = s; }
  });
  if (best < 0 || bestScore <= -10) return -1;
  return best;
}

/** %PDF- header, under 2 MB, clean ASCII filename. Returns an error message or null. */
export function checkResumeFile(buf: Buffer, filename: string): string | null {
  if (/\.pdf$/i.test(filename) && buf.subarray(0, 5).toString("latin1") !== "%PDF-") return "The tailored resume is not a valid PDF (no %PDF- header).";
  if (buf.length > MAX_BYTES) return `The tailored resume is ${(buf.length / 1024 / 1024).toFixed(1)} MB (over the 2 MB upload limit).`;
  return null;
}

export function cleanResumeName(filename: string): string {
  const ext = (path.extname(filename) || ".pdf").toLowerCase();
  const stem = path.basename(filename, path.extname(filename)).normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return `${stem || "Resume"}${ext}`;
}

function mimeFor(name: string): string {
  if (/\.pdf$/i.test(name)) return "application/pdf";
  if (/\.docx$/i.test(name)) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (/\.doc$/i.test(name)) return "application/msword";
  return "text/plain";
}

/** Reads every file input with its test ids and the text of its field container (up to 4 ancestors). */
async function describeInputs(page: Page): Promise<FileInputInfo[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLInputElement>("input[type='file']")).map((i) => {
      const testids: string[] = [i.getAttribute("data-testid") ?? ""];
      let el: Element | null = i;
      let container = "";
      for (let k = 0; k < 4 && el; k += 1) {
        el = el.parentElement;
        if (!el) break;
        testids.push(el.getAttribute("data-testid") ?? "");
        const text = ((el as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim();
        // Stop before the container swallows the whole form (other fields' labels).
        if (k > 0 && el.querySelectorAll("input[type='file']").length > 1) break;
        container = text.slice(0, 300);
      }
      return { id: i.id, name: i.name, accept: i.accept, aria: i.getAttribute("aria-label") ?? "", testids: testids.filter(Boolean).join(" "), container };
    }),
  );
}

export type UploadOutcome = { ok: true; filename: string; parsed: boolean } | { ok: false; error: string };

export async function uploadResume(page: Page, filePath: string, options: { debug?: boolean } = {}): Promise<UploadOutcome | null> {
  const log = (m: string) => options.debug && console.log(`resume-upload: ${m}`);
  const inputs = await describeInputs(page).catch(() => [] as FileInputInfo[]);
  const index = pickResumeInput(inputs);
  log(`inputs ${JSON.stringify(inputs.map((i) => ({ ...i, container: i.container.slice(0, 80) })))} -> ${index}`);
  if (index < 0) return null;
  const buf = await readFile(filePath);
  const name = cleanResumeName(path.basename(filePath));
  const bad = checkResumeFile(buf, name);
  if (bad) return { ok: false, error: bad };
  const payload = { name, mimeType: mimeFor(name), buffer: buf };

  const file = page.locator("input[type='file']").nth(index);
  // The field container: nearest ancestor holding only this file input (dropzone + its messages).
  const container = file.locator("xpath=ancestor::*[position()<=4][count(.//input[@type='file'])=1][last()]").first();
  const fieldText = async () => ((await container.innerText({ timeout: 1_000 }).catch(() => "")) || "").replace(/\s+/g, " ").trim();
  const before = await fieldText();
  let started = 0;
  let okUpload = 0;
  let failedUpload = "";
  let parsed = false;
  const onResponse = (r: Response) => {
    const method = r.request().method();
    if (method !== "POST" && method !== "PUT") return;
    const url = r.url();
    if (/parse_?resume|resume_?pars/i.test(url)) parsed = r.ok();
    if (!UPLOAD_URL_RE.test(url) || NOISE_RE.test(url)) return;
    log(`${method} ${r.status()} ${url.slice(0, 120)}`);
    if (r.ok()) okUpload += 1;
    else failedUpload = `The career site rejected the resume upload (HTTP ${r.status()}).`;
  };
  const onRequest = (req: { method(): string; url(): string }) => {
    if ((req.method() === "POST" || req.method() === "PUT") && UPLOAD_URL_RE.test(req.url()) && !NOISE_RE.test(req.url())) started += 1;
  };
  page.on("response", onResponse);
  page.on("request", onRequest);
  try {
    const set = await file.setInputFiles(payload).then(() => true).catch(() => false);
    const t0 = Date.now();
    while (Date.now() - t0 < 1_500 && !started && (await fieldText()) === before) await page.waitForTimeout(150);
    if (!set || (!started && (await fieldText()) === before && !(await file.evaluate((i: HTMLInputElement) => (i.files?.length ?? 0) > 0).catch(() => false)))) {
      // React dropzones that ignore a bare setInputFiles: open the picker from the drop area.
      log("no upload/DOM change after setInputFiles; trying the file chooser");
      const [chooser] = await Promise.all([page.waitForEvent("filechooser", { timeout: 4_000 }).catch(() => null), container.click({ timeout: 3_000 }).catch(() => undefined)]);
      if (chooser) await chooser.setFiles(payload).catch(() => undefined);
    }
    const stem = name.replace(/\.[^.]+$/, "").slice(0, 12).toLowerCase();
    const deadline = Date.now() + 12_000;
    let confirmed = false;
    while (Date.now() < deadline) {
      const text = await fieldText();
      const err = text.match(new RegExp(`[^.]{0,60}(${UPLOAD_ERROR_RE.source})[^.]{0,80}`, "i"))?.[0]?.trim();
      if (err && !before.includes(err)) return { ok: false, error: `Resume upload rejected by the site: ${err}` };
      if (failedUpload) return { ok: false, error: failedUpload };
      const spinner = (await container.locator("[role='progressbar'], [aria-busy='true'], [class*='spinner' i], [class*='loading' i]").filter({ visible: true }).count().catch(() => 0)) > 0;
      const shown = text !== before && (text.toLowerCase().includes(stem) || /uploaded|remove|delete|replace/i.test(text));
      if ((okUpload && okUpload >= started && !spinner) || (shown && !spinner && okUpload >= started)) { confirmed = true; break; }
      // Plain inputs submitted with the form (no async upload): the file sits in the input.
      if (!started && Date.now() > deadline - 10_500 && (await file.evaluate((i: HTMLInputElement) => (i.files?.length ?? 0) > 0).catch(() => false))) { confirmed = true; break; }
      await page.waitForTimeout(250);
    }
    if (!confirmed) return { ok: false, error: started ? "The resume upload did not finish within 12s (the site never confirmed it)." : "The resume file was not accepted by the form (no upload and the field stayed empty)." };
    // Resume parsing (Rippling) rewrites the form after upload; give it a moment to land.
    if (parsed || /pars/i.test(before)) {
      const t = Date.now();
      while (!parsed && Date.now() - t < 6_000) await page.waitForTimeout(250);
      await page.waitForTimeout(800);
    }
    return { ok: true, filename: name, parsed };
  } finally {
    page.off("response", onResponse);
    page.off("request", onRequest);
  }
}

/** The question heading above a file input (nearest question block's first heading / label text). */
export const CERT_QUESTION_RE = /certif|licen[cs]e/i;

/**
 * "If you hold any certifications, please list them and upload a copy" (Breezy): a required file question. We hold no
 * certificate files, but the resume lists them, so the resume itself is attached; never any other document.
 * Returns the number of such inputs filled.
 */
export async function uploadResumeForCertifications(page: Page, filePath: string): Promise<number> {
  const buf = await readFile(filePath);
  const name = cleanResumeName(path.basename(filePath));
  if (checkResumeFile(buf, name)) return 0;
  const count = await page.locator("input[type='file']").count().catch(() => 0);
  let done = 0;
  for (let n = 0; n < count; n += 1) {
    const file = page.locator("input[type='file']").nth(n);
    const info = await file
      .evaluate((i: HTMLInputElement) => {
        const block = i.closest("li, fieldset, .form-group, [class*='question']") ?? i.parentElement;
        const head = block?.querySelector("h3, h4, legend, label");
        return { heading: ((head as HTMLElement | null)?.innerText ?? "").replace(/\s+/g, " ").trim(), required: i.required || /\*/.test((head as HTMLElement | null)?.innerText ?? ""), has: (i.files?.length ?? 0) > 0 };
      })
      .catch(() => null);
    if (!info || info.has || !info.required || !CERT_QUESTION_RE.test(info.heading) || RESUME_RE.test(info.heading)) continue;
    if (await file.setInputFiles({ name, mimeType: mimeFor(name), buffer: buf }).then(() => true).catch(() => false)) done += 1;
  }
  return done;
}
