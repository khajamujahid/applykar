import { workerAuthorized } from "@/lib/api-auth";
import { after } from "next/server";
import { drainQueue } from "@/lib/apply/pipeline";
import { launchChromium } from "@/lib/resume/pdf";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Worker / cron entry: process queued applications for up to ~4 minutes. */
export async function POST(request: Request) {
  if (!workerAuthorized(request)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const origin = new URL(request.url).origin;
  // Optional targeted run: {"ids": [applicationId, ...]} works exactly those queued applications through the same
  // pipeline (no top-up of the queue, no hand-off). Used to run a small batch on demand.
  const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
  const ids = Array.isArray(body?.ids) ? body.ids.filter((v): v is string => typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v)).slice(0, 20) : null;
  after(async () => {
    await drainQueue(launchChromium, ids?.length ? { origin, ids } : { origin });
  });
  return Response.json({ started: true, ...(ids?.length ? { ids: ids.length } : {}) });
}

/**
 * Vercel Cron entry (GET with the CRON_SECRET bearer): starts the daily background auto-apply run. The run tops up
 * the queue with new matches when Background auto-apply is ON and hands off to fresh runs until the queue is empty
 * or the daily limit is reached. With auto-apply OFF it only works jobs he queued himself.
 */
export async function GET(request: Request) {
  return POST(request);
}
