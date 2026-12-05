/**
 * Read sign-in / verification codes and email-confirmation links straight from the connected Gmail (gmail.readonly)
 * while an application waits for one. Only mail that arrived after the code was requested, from the site's own
 * sender domain (or the employer's domain), is used; a code or link is used once. Codes, links and tokens are never
 * logged or returned in errors.
 */
import { extractCode, extractVerifyUrl } from "@/lib/inbox/extract";
import { header, htmlText, plainText, type GmailPart } from "@/lib/inbox/mime";

export type VerifyAts = "amazon" | "workday" | "greenhouse" | "icims" | "lever" | "smartrecruiters" | "ashby" | "generic";

/** Sender domains each career site mails codes from. */
export const ATS_SENDER_DOMAINS: Record<Exclude<VerifyAts, "generic">, RegExp> = {
  amazon: /(?:^|\.)amazon\.(?:jobs|com)$/i,
  workday: /(?:^|\.)(?:myworkday\.com|myworkdayjobs\.com|workday\.com)$/i,
  greenhouse: /(?:^|\.)(?:greenhouse\.io|greenhouse-mail\.io)$/i,
  icims: /(?:^|\.)icims\.com$/i,
  lever: /(?:^|\.)lever\.co$/i,
  smartrecruiters: /(?:^|\.)smartrecruiters\.com$/i,
  ashby: /(?:^|\.)ashbyhq\.com$/i,
};

export const ATS_LABEL: Record<VerifyAts, string> = {
  amazon: "Amazon jobs",
  workday: "Workday",
  greenhouse: "Greenhouse",
  icims: "iCIMS",
  lever: "Lever",
  smartrecruiters: "SmartRecruiters",
  ashby: "Ashby",
  generic: "the employer",
};

export function verifyAts(source: string | null | undefined): VerifyAts {
  const s = (source ?? "").toLowerCase();
  return (Object.keys(ATS_SENDER_DOMAINS) as VerifyAts[]).find((key) => s === key || s.includes(key)) ?? "generic";
}

export type MailItem = { id: string; from: string; subject: string; text: string; receivedAt: Date };

export function senderDomain(from: string): string {
  const address = (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
  return address.includes("@") ? address.split("@").pop()!.replace(/[>\s]/g, "") : "";
}

function employerKey(employer: string): string {
  return employer
    .toLowerCase()
    .replace(/\b(inc|llc|ltd|corp|corporation|company|co|group|holdings|technologies|technology|labs)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");
}

/** Is this email from the site (by sender domain) or from the employer's own domain? */
export function senderMatches(from: string, ats: VerifyAts, employer: string): boolean {
  const domain = senderDomain(from);
  if (!domain) return false;
  if (ats !== "generic" && ATS_SENDER_DOMAINS[ats].test(domain)) return true;
  const key = employerKey(employer);
  // The employer's own domain: its registrable label (acme.com, acme-careers.com), not a look-alike subdomain.
  const labels = domain.split(".");
  const site = (labels.length >= 3 && /^(co|com|org|net)$/.test(labels[labels.length - 2]) ? labels[labels.length - 3] : labels[labels.length - 2] ?? "").replace(/[^a-z0-9]/g, "");
  if (key.length >= 3 && site.startsWith(key)) return true;
  if (ats === "generic" && key.length >= 3) {
    const display = from.replace(/<[^>]*>/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
    return display.includes(key);
  }
  return false;
}

/**
 * Pick the newest usable code/link: arrived at or after `since`, from the right sender, not used before.
 * Mail that mentions the employer wins over other mail from the same site.
 */
export function pickVerification(
  messages: MailItem[],
  want: "code" | "link",
  opts: { ats: VerifyAts; employer: string; since: Date; used?: Set<string> },
): { value: string; id: string } | null {
  const key = employerKey(opts.employer);
  const candidates = messages
    .filter((m) => m.receivedAt.getTime() >= opts.since.getTime() && !opts.used?.has(m.id) && senderMatches(m.from, opts.ats, opts.employer))
    .map((m) => {
      const blob = `${m.subject}\n${m.text}`;
      const value = want === "code" ? extractCode(blob) : extractVerifyUrl(m.text);
      const mentions = key.length >= 3 && blob.toLowerCase().replace(/[^a-z0-9]/g, "").includes(key);
      return { m, value, mentions };
    })
    .filter((c): c is { m: MailItem; value: string; mentions: boolean } => Boolean(c.value))
    .sort((a, b) => Number(b.mentions) - Number(a.mentions) || b.m.receivedAt.getTime() - a.m.receivedAt.getTime());
  const best = candidates[0];
  return best ? { value: best.value, id: best.m.id } : null;
}

type Fetch = typeof fetch;
export type GmailConn = { id: string; refreshToken: string | null };

/** Fetch a fresh access token (never logged). */
export async function gmailAccessToken(refreshToken: string, fetchImpl: Fetch = fetch): Promise<{ token: string; expiresAt: number } | null> {
  const clientId = process.env.AUTH_GOOGLE_ID;
  const clientSecret = process.env.AUTH_GOOGLE_SECRET;
  if (!clientId || !clientSecret) return null;
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
  }).catch(() => null);
  if (!response?.ok) return null;
  const json = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  return json.access_token ? { token: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3000) * 1000 } : null;
}

/** Recent mail (after `since`) from the connected Gmail, newest first. */
export async function listGmailSince(token: string, since: Date, fetchImpl: Fetch = fetch, max = 15): Promise<MailItem[] | null> {
  // Gmail's after: is in whole seconds; widen by a minute and filter exactly on internalDate below.
  const q = encodeURIComponent(`after:${Math.floor(since.getTime() / 1000) - 60} -in:sent -in:drafts`);
  const auth = { headers: { authorization: `Bearer ${token}` } };
  const list = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${max}&q=${q}`, auth).catch(() => null);
  if (!list?.ok) return null;
  const ids = ((await list.json().catch(() => ({}))) as { messages?: { id: string }[] }).messages ?? [];
  const out: MailItem[] = [];
  for (const { id } of ids) {
    const detail = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, auth).catch(() => null);
    if (!detail?.ok) continue;
    const json = (await detail.json().catch(() => ({}))) as { payload?: GmailPart; internalDate?: string };
    if (!json.payload) continue;
    const plain = plainText(json.payload);
    const html = htmlText(json.payload);
    out.push({
      id,
      from: header(json.payload, "from"),
      subject: header(json.payload, "subject"),
      // Links often live only in the HTML part; keep both.
      text: `${plain}\n${html}`.trim(),
      receivedAt: new Date(Number(json.internalDate ?? 0)),
    });
  }
  return out.sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
}

export type MissReason = "no_inbox" | "reconnect" | "timeout";

/**
 * Waits for a code/link in the connected Gmail inboxes. One instance per application, so a code is used only once.
 * `startedAt` bounds "newer than the request": each lookup uses mail from max(startedAt, call time - grace).
 */
export function gmailVerifier(opts: {
  connections: GmailConn[];
  ats: VerifyAts;
  startedAt: Date;
  timeoutMs?: number;
  intervalMs?: number;
  graceMs?: number;
  until?: Date;
  fetchImpl?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  onFound?: (connectionId: string) => void;
}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = opts.timeoutMs ?? Number(process.env.VERIFY_WAIT_MS || 180_000);
  const intervalMs = opts.intervalMs ?? Number(process.env.VERIFY_POLL_MS || 10_000);
  const graceMs = opts.graceMs ?? 90_000;
  const used = new Set<string>();
  const tokens = new Map<string, { token: string; expiresAt: number }>();
  let miss: MissReason | null = null;

  async function token(conn: GmailConn): Promise<string | null> {
    const cached = tokens.get(conn.id);
    if (cached && cached.expiresAt - 60_000 > now()) return cached.token;
    if (!conn.refreshToken) return null;
    const fresh = await gmailAccessToken(conn.refreshToken, fetchImpl);
    if (fresh) tokens.set(conn.id, fresh);
    return fresh?.token ?? null;
  }

  async function wait(want: "code" | "link", employer: string): Promise<string | null> {
    if (!opts.connections.length) {
      miss = "no_inbox";
      return null;
    }
    const callAt = now();
    const since = new Date(Math.max(opts.startedAt.getTime(), callAt - graceMs));
    const stopAt = Math.min(callAt + timeoutMs, opts.until?.getTime() ?? Infinity);
    let anyOk = false;
    for (;;) {
      for (const conn of opts.connections) {
        const access = await token(conn);
        if (!access) continue;
        const mail = await listGmailSince(access, since, fetchImpl);
        if (!mail) continue;
        anyOk = true;
        const hit = pickVerification(mail, want, { ats: opts.ats, employer, since, used });
        if (hit) {
          used.add(hit.id);
          miss = null;
          opts.onFound?.(conn.id);
          return hit.value;
        }
      }
      if (!anyOk) {
        miss = "reconnect";
        return null;
      }
      if (now() + intervalMs > stopAt) break;
      await sleep(intervalMs);
    }
    miss = "timeout";
    return null;
  }

  return {
    getCode: (employer: string) => wait("code", employer),
    getLink: (employer: string) => wait("link", employer),
    /** Why the last lookup came back empty (no secrets). */
    missReason: (): MissReason | null => miss,
  };
}

/** The Needs-you reason when a code/link never came (shown in the app; never includes the code). */
export function verificationMissText(kind: "code" | "link", ats: VerifyAts, reason: MissReason | null | undefined, minutes = 3): string {
  const what = kind === "code" ? `${ATS_LABEL[ats]} verification code` : `${ATS_LABEL[ats]} email confirmation link`;
  if (reason === "no_inbox") return `${what} (Needs you: connect your application Gmail on the Inbox page so Applykar can read it)`;
  // Without the OAuth client the refresh can't run (e.g. the GitHub worker), so the Gmail itself is fine.
  if (reason === "reconnect" && !(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET)) return `${what} (Needs setup: this apply runner has no Google OAuth client (AUTH_GOOGLE_ID / AUTH_GOOGLE_SECRET) to read Gmail codes)`;
  if (reason === "reconnect") return `${what} (Needs you: the connected Gmail needs to be reconnected on the Inbox page)`;
  return `${what} (Needs you: none arrived in the connected Gmail within ${minutes} minutes)`;
}
