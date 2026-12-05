/**
 * Applykar Mac worker: works the same Neon queue as the GitHub worker, in his real Google Chrome (visible, persistent
 * profile), including Workday and SmartRecruiters. Captchas are never solved: they go to Needs you -> extension queue.
 *
 *   npx tsx scripts/mac-worker.ts          run forever (pm2 keeps it alive)
 *   npx tsx scripts/mac-worker.ts --once   one drain, then exit
 *   npx tsx scripts/mac-worker.ts --dry    check config + what it would claim; claims nothing, writes nothing
 *
 * Per job (lib/apply/pipeline.ts processApplication, shared with the cloud worker): atomic claim (queued -> applying,
 * FOR UPDATE SKIP LOCKED) -> tailored resume PDF in a temp folder -> ATS adapter, else the Gemini form agent
 * (same agentActions as POST /api/agent/map-fields) page by page -> Workday sign-in/create with the saved
 * ats_password -> emailed code via Gmail -> required-field pre-flight -> submit -> confirmation -> full-page proof +
 * answers in Neon, status applied + applied_at -> temp PDF deleted, tabs closed. A captcha stops the job as
 * "Needs manual review" with its URL + cookies saved encrypted (scripts/mac-review.ts reopens it). No solver.
 */
import os from "node:os";
import { config } from "dotenv";

config({ path: process.env.APPLYKAR_ENV || ".env" });
config({ path: ".env.local" });
process.env.APPLY_RUNTIME = "mac";
process.env.APPLY_CONCURRENCY ||= "2";
// Mac state machine defaults: emailed codes polled every 3s for up to 90s.
process.env.MAIL_WAIT_MS ||= "3000";
process.env.MAIL_WAIT_ATTEMPTS ||= "30";
process.env.VERIFY_POLL_MS ||= "3000";
// Speed: plain fill() for text (set APPLY_TYPE_DELAY_MS="30-70" to type key by key), 8s same-site gap.
process.env.APPLY_TYPE_DELAY_MS ??= "";
process.env.APPLY_HOST_GAP_MS ||= "8000";
// Readable per-job steps in pm2 logs, plus a screenshot of where each job ended.
process.env.APPLY_LOG_STEPS ||= "1";
process.env.APPLY_SHOTS_DIR ||= `${os.homedir()}/applykar-worker/logs/shots`;

const REQUIRED = ["DATABASE_URL", "APP_ENCRYPTION_KEY"] as const;
const workerId = `mac:${process.env.MAC_WORKER_ID || os.hostname()}`;
const log = (evt: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), evt, ...extra }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function configProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = REQUIRED.filter((k) => !env[k]).map((k) => `${k} is missing`);
  if (!env.GEMINI_API_KEY && !env.AI_GATEWAY_API_KEY) problems.push("GEMINI_API_KEY is missing (form agent + free-text answers are off)");
  if (!(env.APPLYKAR_URL && env.WORKER_SECRET) && !(env.AUTH_GOOGLE_ID && env.AUTH_GOOGLE_SECRET)) problems.push("APPLYKAR_URL + WORKER_SECRET are missing (emailed verification codes can't be read)");
  return problems;
}

async function dry() {
  const { sql } = await import("drizzle-orm");
  const { getDb } = await import("../lib/db/client");
  const { excludedSourcesForRuntime, excludeSql } = await import("../lib/apply/pipeline");
  const { macOnline } = await import("../lib/apply/heartbeat");
  const { macLaunchOptions, macProfileDir } = await import("../lib/apply/mac-browser");
  const rows = (r: unknown) => ((r && typeof r === "object" && "rows" in r ? (r as { rows: unknown[] }).rows : r) as Record<string, unknown>[]);
  const exclude = excludedSourcesForRuntime();
  const queued = rows(await getDb().execute(sql`
    SELECT j.source::text AS source, count(*)::int AS n FROM applications JOIN jobs j ON j.id = applications.job_id
    WHERE applications.status = 'queued' AND applications.updated_at <= now() ${excludeSql(exclude)} GROUP BY 1 ORDER BY 2 DESC`));
  const today = rows(await getDb().execute(sql`SELECT count(*)::int AS n FROM applications WHERE applied_at >= date_trunc('day', now())`));
  const settings = rows(await getDb().execute(sql`SELECT daily_limit, auto_apply FROM owner_settings LIMIT 1`));
  const hb = rows(await getDb().execute(sql`SELECT to_regclass('public.worker_heartbeats') IS NOT NULL AS ok`));
  log("dry_run", {
    workerId,
    problems: configProblems(),
    excludedSources: exclude,
    claimableNow: queued,
    appliedToday: today[0]?.n ?? 0,
    dailyLimit: settings[0]?.daily_limit ?? 50,
    autoApply: settings[0]?.auto_apply ?? null,
    heartbeatTable: hb[0]?.ok ?? false,
    macAlreadyOnline: await macOnline(),
    chrome: { ...macLaunchOptions(), profileDir: macProfileDir() },
    concurrency: Number(process.env.APPLY_CONCURRENCY),
    submit: process.env.APPLY_SUBMIT !== "0",
  });
}

async function trackReplies() {
  const base = process.env.APPLYKAR_URL;
  const secret = process.env.WORKER_SECRET;
  if (!base || !secret) return;
  const r = await fetch(`${base.replace(/\/$/, "")}/api/worker/inbox-sync`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ track: true }),
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  if (r?.status !== 200) log("mail_track", { status: r?.status ?? null });
}

async function run(once: boolean) {
  const problems = configProblems();
  if (problems.some((p) => /DATABASE_URL|APP_ENCRYPTION_KEY/.test(p))) {
    log("config_error", { problems });
    process.exit(1);
  }
  if (problems.length) log("config_warning", { problems });
  const { chromium } = await import("playwright");
  const { drainQueue, inFlight } = await import("../lib/apply/pipeline");
  const { beat, goOffline } = await import("../lib/apply/heartbeat");
  const { macBrowser } = await import("../lib/apply/mac-browser");
  const { getDb } = await import("../lib/db/client");
  const { sql } = await import("drizzle-orm");
  const chrome = macBrowser(chromium as never);
  const info = () => ({ pid: process.pid, concurrency: Number(process.env.APPLY_CONCURRENCY), version: 1 });
  const heartbeat = () => beat(workerId, "mac", [...inFlight], info(), os.hostname()).catch((e: unknown) => log("heartbeat_error", { error: String((e as { cause?: { message?: string } })?.cause?.message ?? (e as Error)?.message ?? e).slice(0, 200) }));
  await heartbeat();
  const timer = setInterval(heartbeat, 60_000);
  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log("stopping", { signal, inFlight: [...inFlight] });
    clearInterval(timer);
    // Jobs cut off mid-form go back to the queue instead of waiting 10 minutes to be marked failed.
    if (inFlight.size) {
      await getDb().execute(sql`
        UPDATE applications SET status = 'queued', updated_at = now(),
          events = coalesce(events, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now(), 'kind', 'requeued', 'text', 'Mac worker stopped mid-form; re-queued'))
        WHERE status = 'applying' AND id = ANY(${sql.param([...inFlight])}::uuid[])`).catch(() => undefined);
    }
    await goOffline(workerId).catch(() => undefined);
    await chrome.shutdown();
    process.exit(0);
  };
  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("SIGTERM", () => void stop("SIGTERM"));
  log("started", { workerId, ...info() });
  // Cheap queue check every ~10s; the heavier chores (auto-queue top-up, Gmail reply tracking) every 5 minutes.
  const idleMs = Number(process.env.MAC_IDLE_MS || 10_000);
  const choresMs = Number(process.env.MAC_CHORES_MS || 5 * 60_000);
  let lastChores = 0;
  for (;;) {
    let processed = 0;
    const chores = Date.now() - lastChores >= choresMs;
    try {
      const t = Date.now();
      processed = await drainQueue(chrome.launch, { budgetMs: 20 * 60_000, concurrency: Number(process.env.APPLY_CONCURRENCY), laneJitterMs: [0, 400], autoQueue: chores });
      if (processed) log("drain", { processed, secs: Math.round((Date.now() - t) / 1000) });
      if (chores) {
        lastChores = Date.now();
        await trackReplies();
      }
    } catch (error) {
      log("drain_error", { error: error instanceof Error ? error.message.slice(0, 300) : String(error) });
    }
    await heartbeat();
    if (once) break;
    await sleep(processed ? 1_000 : idleMs);
  }
  await stop("once");
}

const argv = process.argv.slice(2);
if (process.env.VITEST === undefined) {
  (argv.includes("--dry") ? dry().then(() => process.exit(0)) : run(argv.includes("--once"))).catch((error: unknown) => {
    log("fatal", { error: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  });
}
