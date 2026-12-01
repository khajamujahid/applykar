import { syncGmail } from "@/lib/inbox/gmail";
import { pollImapInbox } from "@/lib/inbox/poll";
import { invalidateFeedRank } from "@/lib/feed/rank-cache";
import { ingestBatch } from "@/lib/ingest/run";
import { pruneRateLimits } from "@/lib/rate-limit";
import { safeEqual } from "@/lib/secret";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!secret || !token || !safeEqual(token, secret)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const only = new URL(request.url).searchParams.get("only");
  if (only === "revalidate-feed") {
    const ok = await invalidateFeedRank();
    return Response.json({ revalidated: ok });
  }
  const pruned = await pruneRateLimits().catch(() => -1);
  const stats = await ingestBatch({ limitCompanies: 8, includeOptional: true });
  // ingestBatch also invalidates when rows change; always tag-bust here so a
  // Next.js request is the one that calls revalidateTag, including no-op runs.
  await invalidateFeedRank();
  let mail = "skipped";
  try {
    const gmail = await syncGmail();
    const imap = await pollImapInbox();
    mail = `gmail ${gmail.imported}, imap ${imap.imported}`;
  } catch {
    mail = "mail sync failed";
  }
  return Response.json({ ...stats, mail, rateLimitsPruned: pruned });
}
