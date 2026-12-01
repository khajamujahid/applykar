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
  after(async () => {
    await drainQueue(launchChromium, { origin });
  });
  return Response.json({ started: true });
}

/**
 * Vercel Cron entry (GET with the CRON_SECRET bearer): starts the daily background auto-apply run. The run tops up
 * the queue with new matches when Background auto-apply is ON and hands off to fresh runs until the queue is empty
 * or the daily limit is reached. With auto-apply OFF it only works jobs he queued himself.
 */
export async function GET(request: Request) {
  return POST(request);
}
