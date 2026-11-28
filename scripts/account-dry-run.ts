/**
 * Local dry-run of one application form. Never submits.
 * Reads the test email and career-site password from files (do not print them).
 *
 *   npx tsx scripts/account-dry-run.ts --source workday --url URL --employer Acme --out /workspace/applykar-proofs/accounts/workday-acme.png
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { applyOnPage } from "../lib/apply/browser";
import { fileMailWaiter } from "../lib/apply/file-mail";
import { sourceFromUrl, type ApplySource } from "../lib/apply/hosts";
import { defaultAnswers } from "../lib/profile/defaults";

function arg(name: string, fallback = ""): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

async function secret(file: string, env: string): Promise<string> {
  if (process.env[env]) return process.env[env]!;
  return (await readFile(file, "utf8")).trim();
}


/** A real one-page PDF so Workday and other boards accept the test resume. */
function testResumePdf(): Buffer {
  const lines = [
    "Applykar Tester",
    "Software Engineer",
    "100 Test Street, Berlin, CT 06037  |  202-555-0100",
    "This is a test resume and will not be submitted.",
    "",
    "EXPERIENCE",
    "Software Engineer, Applykar Test Co., 2020 to 2026",
    "Built and tested job-application flows for career sites.",
    "",
    "EDUCATION",
    "B.S. Computer Science, Test University, 2020",
  ];
  const escape = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const cmds = ["BT", `/F1 16 Tf 72 720 Td (${escape(lines[0]!)}) Tj`, "/F1 11 Tf"];
  for (const line of lines.slice(1)) cmds.push(`0 -16 Td (${escape(line)}) Tj`);
  cmds.push("ET");
  const stream = Buffer.from(`${cmds.join("\n")}\n`, "latin1");
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"),
    Buffer.concat([Buffer.from(`<< /Length ${stream.length} >>\nstream\n`), stream, Buffer.from("\nendstream")]),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
  ];
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")];
  const offsets = [0];
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(chunks.reduce((n, c) => n + c.length, 0));
    chunks.push(Buffer.from(`${i + 1} 0 obj\n`), objects[i]!, Buffer.from("\nendobj\n"));
  }
  const xref = chunks.reduce((n, c) => n + c.length, 0);
  const xrefLines = ["xref", `0 ${objects.length + 1}`, "0000000000 65535 f "];
  for (const offset of offsets.slice(1)) xrefLines.push(`${String(offset).padStart(10, "0")} 00000 n `);
  chunks.push(
    Buffer.from(`${xrefLines.join("\n")}\n`),
    Buffer.from(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`),
  );
  return Buffer.concat(chunks);
}

async function main() {
  const url = arg("url");
  const source = (arg("source") || sourceFromUrl(url) || "") as ApplySource;
  const employer = arg("employer") || "Test employer";
  const out = arg("out") || path.join("/workspace/applykar-proofs/accounts", `${source}.png`);
  if (!url || !source) throw new Error("Need --url and a known --source");

  const email = await secret("/workspace/applykar-secrets/TEST_ATS_EMAIL", "TEST_ATS_EMAIL");
  const password = await secret("/workspace/applykar-secrets/TEST_ATS_PASSWORD", "TEST_ATS_PASSWORD");
  if (!email || !password) throw new Error("Test email or password file is missing");

  const answers = defaultAnswers().map((row) => {
    if (row.key === "email") return { ...row, answer: email };
    if (row.key === "phone") return { ...row, answer: "2025550100" };
    if (row.key === "full_name" || row.key === "legal_name" || row.key === "preferred_name") return { ...row, answer: "Applykar Tester" };
    if (row.key === "address" || row.key === "address_line1" || row.key === "street") return { ...row, answer: row.answer.trim() || "100 Test Street" };
    if (row.key === "zip" || row.key === "postal_code" || row.key === "zip_code") return { ...row, answer: row.answer.trim() || "06037" };
    return row;
  });
  if (!answers.some((row) => row.key === "ats_password")) {
    answers.push({ key: "ats_password", question: "Career-site account password", answer: password });
  } else {
    for (const row of answers) if (row.key === "ats_password") row.answer = password;
  }

  process.env.APPLYKAR_MAIL_DIR ??= "/tmp/applykar-mail";
  await mkdir(process.env.APPLYKAR_MAIL_DIR, { recursive: true });
  await mkdir(path.dirname(out), { recursive: true });
  const resumeDir = path.join("/tmp/applykar-mail", "resume");
  await mkdir(resumeDir, { recursive: true });
  const resumeFilePath = path.join(resumeDir, "applykar-tester.pdf");
  await writeFile(resumeFilePath, testResumePdf());

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1600 } });
  const result = await applyOnPage(page, {
    url,
    source,
    employer,
    answers,
    resumeText: "Applykar Tester\nSoftware engineer. This is a test application and will not be submitted.",
    resumeFilename: "applykar-tester.pdf",
    resumeFilePath,
    applicant: { name: "Applykar Tester", email },
    submit: false,
    verification: fileMailWaiter(),
  });
  if (result.status === "applied") throw new Error(`Dry run submitted ${url}`);
  const { copyFile, access } = await import("node:fs/promises");
  const { constants } = await import("node:fs");
  const exists = async (file: string) => access(file, constants.F_OK).then(() => true).catch(() => false);
  if (result.screenshotPath && result.screenshotPath !== out && (await exists(result.screenshotPath))) {
    await copyFile(result.screenshotPath, out).catch(() => undefined);
  }
  if (!(await exists(out)) && !page.isClosed()) {
    await page.screenshot({ path: out, fullPage: false, timeout: 5_000 }).catch(() => undefined);
  }
  if (!(await exists(out))) {
    console.error(`Proof image was not saved to ${out}`);
  }
  const report = {
    source,
    employer,
    url,
    status: result.status,
    missing: result.missing,
    error: result.error ?? null,
    proofNote: result.proofNote,
    filled: (result.answers ?? []).map((item) => item.question),
    proof: out,
    emailDomain: email.split("@")[1],
  };
  console.log(JSON.stringify(report, null, 2));
  await writeFile(out.replace(/\.png$/i, ".json"), JSON.stringify(report, null, 2));
  void browser.close().catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  process.exit(0);
}


main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
