import { getLatestCode, getVerifyLink } from "@/lib/inbox/store";
import { fileMailWaiter } from "@/lib/apply/file-mail";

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait up to ~4 minutes for a code/link from this employer that arrived after the apply started. */
export function mailWaiter(profileId: string, since: Date, attempts = Number(process.env.MAIL_WAIT_ATTEMPTS || 16)) {
  const after = new Date(since.getTime() - 60_000);
  async function poll<T>(lookup: () => Promise<T | null>): Promise<T | null> {
    for (let i = 0; i < attempts; i += 1) {
      const found = await lookup();
      if (found) return found;
      await refreshInbox();
      const again = await lookup();
      if (again) return again;
      await sleep(Number(process.env.MAIL_WAIT_MS || 15_000));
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
  return {
    getCode: async (employer: string) =>
      (files ? await files.getCode(employer) : null) ?? (await poll(() => lookup(() => getLatestCode(profileId, employer, after))))?.code ?? null,
    getLink: async (employer: string) =>
      (files ? await files.getLink(employer) : null) ?? (await poll(() => lookup(() => getVerifyLink(profileId, employer, after))))?.url ?? null,
  };
}
