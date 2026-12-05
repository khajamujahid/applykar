/**
 * Resume manual review (Mac): reopen a captcha job where the worker stopped, in his real Chrome, and wait for him.
 *
 *   npx tsx scripts/mac-review.ts               list jobs waiting for manual review
 *   npx tsx scripts/mac-review.ts --id 1a2b3c4d  reopen one (id or its first 8 characters)
 *
 * It restores the saved URL + cookies (decrypted with APP_ENCRYPTION_KEY), opens a visible Chrome window, and waits up
 * to 30 minutes while he ticks the captcha and presses Submit. When the page shows a confirmation it saves a full-page
 * screenshot and marks the application Applied. It never touches the captcha itself.
 */
import os from "node:os";
import path from "node:path";
import { config } from "dotenv";

config({ path: process.env.APPLYKAR_ENV || ".env" });
config({ path: ".env.local" });

const WAIT_MS = Number(process.env.REVIEW_WAIT_MS || 30 * 60_000);

async function main() {
  const { sql, eq } = await import("drizzle-orm");
  const { getDb } = await import("../lib/db/client");
  const { applications } = await import("../lib/db/schema");
  const { openManualReview } = await import("../lib/apply/manual-review");
  const rowsOf = (r: unknown) => ((r && typeof r === "object" && "rows" in r ? (r as { rows: unknown[] }).rows : r) as Record<string, string>[]);
  const argv = process.argv.slice(2);
  const idArg = argv[argv.indexOf("--id") + 1];
  if (!argv.includes("--id") || !idArg) {
    const list = rowsOf(await getDb().execute(sql`
      SELECT a.id, j.company_name, j.title, a.updated_at FROM applications a JOIN jobs j ON j.id = a.job_id
      WHERE a.status = 'needs_info' AND a.manual_review IS NOT NULL ORDER BY a.updated_at DESC LIMIT 50`));
    if (!list.length) console.log("Nothing waiting for manual review.");
    for (const r of list) console.log(`${r.id.slice(0, 8)}  ${r.company_name} | ${r.title}`);
    if (list.length) console.log(`\nReopen one: npx tsx scripts/mac-review.ts --id ${list[0]!.id.slice(0, 8)}`);
    return;
  }
  const found = rowsOf(await getDb().execute(sql`SELECT id FROM applications WHERE id::text LIKE ${idArg.toLowerCase() + "%"} AND manual_review IS NOT NULL LIMIT 2`));
  if (found.length !== 1) throw new Error(found.length ? "That id matches more than one application; use more characters." : "No saved manual review for that id.");
  const id = found[0]!.id;
  const row = (await getDb().select({ manualReview: applications.manualReview, missing: applications.missing }).from(applications).where(eq(applications.id, id)).limit(1))[0]!;
  const saved = openManualReview(row.manualReview);
  if (!saved) throw new Error("Could not read the saved session (APP_ENCRYPTION_KEY must match the one used when it was saved).");

  const { chromium } = await import("playwright");
  const { CONFIRM_RE, APP_ID_RE } = await import("../lib/apply/browser");
  // The worker keeps its own Chrome profile open, so review uses a separate profile with the saved cookies.
  const dir = process.env.REVIEW_PROFILE_DIR || path.join(os.homedir(), "applykar-worker", "review-profile");
  const ctx = await chromium.launchPersistentContext(dir, { channel: process.env.CHROME_CHANNEL || "chrome", headless: false, viewport: null });
  try {
    if (saved.cookies.length) await ctx.addCookies(saved.cookies).catch(() => undefined);
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(saved.url, { waitUntil: "domcontentloaded" }).catch(() => undefined);
    await page.bringToFront().catch(() => undefined);
    console.log(`Opened ${saved.url}\nTick the ${saved.kind ?? "captcha"}, check the answers, and press Submit. Waiting up to ${Math.round(WAIT_MS / 60_000)} min (close the window to stop).`);
    const until = Date.now() + WAIT_MS;
    let closed = false;
    page.on("close", () => (closed = true));
    while (!closed && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2_000));
      const text = await page.locator("body").innerText({ timeout: 2_000 }).catch(() => "");
      if (CONFIRM_RE.test(text) || APP_ID_RE.test(text)) {
        const shot = await page.screenshot({ fullPage: true, type: "jpeg", quality: 60 }).catch(() => null);
        const proof = shot && shot.length <= 1_200_000 ? shot : await page.screenshot({ type: "jpeg", quality: 60 }).catch(() => null);
        const event = { at: new Date().toISOString(), kind: "applied", text: "Submitted by you after manual review on the Mac (captcha). The career site confirmed it." };
        await getDb()
          .update(applications)
          .set({ status: "applied", appliedAt: new Date(), updatedAt: new Date(), missing: [], manualReview: null, proofPng: proof ?? undefined, events: sql`coalesce(${applications.events}, '[]'::jsonb) || ${JSON.stringify([event])}::jsonb` })
          .where(eq(applications.id, id));
        console.log("Confirmed. Marked Applied with a proof screenshot.");
        return;
      }
    }
    console.log(closed ? "Window closed; the job stays in manual review." : "Timed out; the job stays in manual review.");
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
