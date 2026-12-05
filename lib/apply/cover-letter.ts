import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";

/** Short, factual cover letter (no invented claims): role, company, years, work authorization, availability. */
export function coverLetterText(input: { name: string; email?: string | null; title?: string | null; company: string; years?: number | null }): string {
  const role = input.title?.trim() ? `the ${input.title.trim()} role` : "this role";
  const years = input.years && input.years > 0 ? `${input.years}+ years of` : "hands-on";
  return [
    "Dear Hiring Team,",
    "",
    `I am applying for ${role} at ${input.company}. I bring ${years} software engineering experience in Python, cloud platforms, APIs, and data/AI systems, as detailed in my attached resume.`,
    "",
    "I am a U.S. permanent resident (Green Card holder), authorized to work in the United States without sponsorship, and available to start immediately. I am open to relocation and hybrid or onsite work.",
    "",
    "Thank you for your time and consideration. I would welcome the chance to discuss how I can contribute to your team.",
    "",
    "Sincerely,",
    input.name,
    input.email ?? "",
  ].join("\n");
}

const esc = (s: string) => s.replace(/[^\x20-\x7e]/g, "-").replace(/([\\()])/g, "\\$1");

/** Minimal one-page Letter PDF (Helvetica 11pt, word-wrapped). No browser needed, so it works in headful Chrome too. */
export function textToPdf(text: string): Buffer {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    if (!para.trim()) { lines.push(""); continue; }
    let cur = "";
    for (const w of para.split(/\s+/)) {
      if ((cur + " " + w).trim().length > 90) { lines.push(cur); cur = w; } else cur = (cur + " " + w).trim();
    }
    if (cur) lines.push(cur);
  }
  const body = ["BT", "/F1 11 Tf", "14 TL", "72 720 Td", ...lines.map((l) => `(${esc(l)}) Tj T*`), "ET"].join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(body)} >>\nstream\n${body}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** Attach a generated cover letter PDF to an empty *required* "Cover letter" file box. Returns the filename or null. */
export async function uploadRequiredCoverLetter(page: Page, input: Parameters<typeof coverLetterText>[0]): Promise<string | null> {
  // Find the "Cover letter*" label, then the nearest ancestor that holds a file input (and not the résumé's).
  const found = await page.evaluate(() => {
    const labels = [...document.querySelectorAll("label, legend, span, div, p, h3, h4")].filter((el) => /^\s*cover\s*letter\s*(\*|\(required\))?\s*$/i.test((el as HTMLElement).innerText || ""));
    for (const lab of labels) {
      const text = ((lab as HTMLElement).innerText || "").trim();
      let node: Element | null = lab;
      for (let d = 0; d < 6 && node; d++, node = node.parentElement) {
        const boxes = node.querySelectorAll("input[type=file]");
        if (!boxes.length) continue;
        if (boxes.length > 1 || /r[ée]sum[ée]|\bcv\b/i.test(((node as HTMLElement).innerText || "").replace(/cover\s*letter/gi, ""))) break;
        const box = boxes[0] as HTMLInputElement;
        const wrapper = ((node as HTMLElement).innerText || "").replace(/\s+/g, " ");
        const required = /\*|\(required\)/.test(text) || box.required || box.getAttribute("aria-required") === "true";
        // Already attached: the wrapper shows a filename (Rippling clears input.files after reading it).
        const attached = (box.files?.length ?? 0) > 0 || /\w\.(pdf|docx?)\b/i.test(wrapper);
        if (attached) return null;
        if (!required) break;
        box.setAttribute("data-applykar-cover", "1");
        return true;
      }
    }
    return null;
  }).catch(() => null);
  if (!found) return null;
  const dir = path.join(os.tmpdir(), "applykar", "cover");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `Cover_Letter_${input.name.replace(/[^\w]+/g, "_")}.pdf`);
  await writeFile(file, textToPdf(coverLetterText(input)));
  const ok = await page.locator("input[type=file][data-applykar-cover='1']").first().setInputFiles(file, { timeout: 8_000 }).then(() => true).catch(() => false);
  return ok ? path.basename(file) : null;
}
