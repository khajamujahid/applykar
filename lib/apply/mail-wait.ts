import { getLatestCode, getVerifyLink } from "@/lib/inbox/store";
import { fileMailWaiter } from "@/lib/apply/file-mail";
import type { VerificationLookup } from "@/lib/apply/browser";
import { gmailVerifier, verificationMissText, verifyAts } from "@/lib/inbox/verify-mail";

/** Ask the site to pull fresh mail (Gmail OAuth / IMAP live on Vercel), falling back to a local sync. */
export async function refreshInbox(): Promise<void> {
  const base = process.env.APPLYKAR_URL;
  const secret = process.env.WORKER_SECRET;
  if (base && secret) {
    await fetch(`${base.replace(/\/$/, "")}/api/worker/inbox-sync`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(45_000),
    }).catch(() => undefined);
    return;
  }
  const { syncGmail } = await import("@/lib/inbox/gmail");
  const { pollImapInbox } = await import("@/lib/inbox/poll");
  await syncGmail({ newerThan: "1d", max: 15 }).catch(() => undefined);
  await pollImapInbox().catch(() => undefined);
}

/**
 * The name an ATS mail uses for the employer: "Security code for your application to LTK" for "LTK USA". Drops the
 * parenthetical and generic suffixes so the mail-matching in verify-mail finds the right message when several
 * applications on the same ATS wait for codes at once.
 */
export function mailEmployer(name: string): string {
  const base = name
    .replace(/\([^)]*\)/g, " ")
    .replace(/[,™®]/g, " ")
    .replace(/\b(usa|us|u\.s\.|inc|llc|ltd|corp|co|operations|international|holdings|an upwork company)\b\.?/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return base.replace(/[^a-z0-9]/gi, "").length >= 3 ? base : name;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Code/link lookup for one application. With a connected Gmail it reads the inbox directly (gmail.readonly): up to
 * ~3 minutes, only mail newer than the request, only from that site's sender domain (or the employer's domain).
 * Without one it falls back to the stored inbox (webhook / IMAP). Codes are never logged.
 */
export function mailWaiter(profileId: string, since: Date, attempts = Number(process.env.MAIL_WAIT_ATTEMPTS || 18), opts: { source?: string; until?: Date } = {}): VerificationLookup {
  const after = new Date(since.getTime() - 60_000);
  const ats = verifyAts(opts.source);
  async function poll<T>(lookup: () => Promise<T | null>): Promise<T | null> {
    for (let i = 0; i < attempts; i += 1) {
      const found = await lookup();
      if (found) return found;
      await refreshInbox();
      const again = await lookup();
      if (again) return again;
      if (opts.until && Date.now() > opts.until.getTime()) break;
      await sleep(Number(process.env.MAIL_WAIT_MS || 5_000));
    }
    return null;
  }
  const files = fileMailWaiter();
  const canQueryInbox = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(profileId);
  const lookup = async <T,>(fn: () => Promise<T | null>): Promise<T | null> => {
    if (!canQueryInbox) return null;
    try {
      return await fn();
    } catch {
      return null;
    }
  };
  let gmail: ReturnType<typeof gmailVerifier> | null = null;
  let gmailChecked = false;
  let usedFallback = false;
  let viaSite = false;
  async function connected() {
    if (!gmailChecked) {
      gmailChecked = true;
      const { getGmailConnections, markSynced } = await import("@/lib/inbox/connections");
      const connections = await getGmailConnections().catch(() => []);
      // A runner without the Google OAuth client (GitHub worker without AUTH_GOOGLE_* secrets) can't refresh Gmail
      // tokens itself: it asks the site (Vercel has the client) to sync, and reads codes from the stored inbox.
      const siteSync = Boolean(process.env.APPLYKAR_URL && process.env.WORKER_SECRET);
      if (connections.length && !(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET) && siteSync) {
        viaSite = true;
      } else if (connections.length) {
        gmail = gmailVerifier({
          connections: connections.map((c) => ({ id: c.id, refreshToken: c.refreshToken })),
          ats,
          startedAt: since,
          until: opts.until,
          onFound: (id) => void markSynced(id, 1).catch(() => undefined),
        });
      }
    }
    return gmail;
  }
  return {
    getCode: async (employer: string) => {
      if (files) return files.getCode(employer);
      const g = await connected();
      if (g) return g.getCode(mailEmployer(employer));
      usedFallback = true;
      return (await poll(() => lookup(async () => (await getLatestCode(profileId, mailEmployer(employer), after)) ?? (await getLatestCode(profileId, employer, after)))))?.code ?? null;
    },
    getLink: async (employer: string) => {
      if (files) return files.getLink(employer);
      const g = await connected();
      if (g) return g.getLink(mailEmployer(employer));
      usedFallback = true;
      return (await poll(() => lookup(async () => (await getVerifyLink(profileId, mailEmployer(employer), after)) ?? (await getVerifyLink(profileId, employer, after)))))?.url ?? null;
    },
    missText: (kind) => verificationMissText(kind, ats, gmail ? (gmail as ReturnType<typeof gmailVerifier>).missReason() : viaSite ? "timeout" : usedFallback ? "no_inbox" : "timeout", Math.round(Number(process.env.VERIFY_WAIT_MS || 180_000) / 60_000)),
  };
}
