export type AtsName = "greenhouse" | "lever" | "workday" | "icims" | "unknown";
export type MailKind = "verification" | "confirmation" | "interview" | "rejection" | "other";

export type InboundEmail = {
  to: string;
  from: string;
  subject: string;
  text: string;
  html?: string;
  messageId?: string | null;
  receivedAt?: Date | null;
};

export type ExtractedMail = {
  ats: AtsName;
  kind: MailKind;
  employer: string | null;
  code: string | null;
  verifyUrl: string | null;
};

const CONFIRMATION =
  /thank you for applying|application (?:was|has been) (?:submitted|received)|we received your application|successfully submitted your application|your application has been received/i;

export function detectAts(from: string, text: string): AtsName {
  const blob = `${from}\n${text}`.toLowerCase();
  if (blob.includes("greenhouse.io") || blob.includes("greenhouse-mail")) return "greenhouse";
  if (blob.includes("lever.co")) return "lever";
  if (blob.includes("myworkday.com") || blob.includes("workday.com")) return "workday";
  if (blob.includes("icims.com")) return "icims";
  return "unknown";
}

// Greenhouse: "Copy and paste this code into the security code field on your application: AbC12xYz"
const GREENHOUSE_CODE = /security code field[^:\n]*:\s*([A-Za-z0-9]{6,10})\b/i;
// "483920 is your verification code" / "123456 is your Amazon.jobs one-time passcode"
const CODE_FIRST = /(?<![\w$#.\/-])(\d{4,8})\s+is\s+your\s+(?:[\w.-]+\s+){0,3}?(?:verification|security|one[- ]?time|sign[- ]?in|login|access|confirmation)?\s*(?:pass)?code\b/i;
// Words that introduce a code. The code itself is the first standalone 4-8 digit number (or "123 456") shortly after.
const CODE_KEY =
  /(?:verification|security|one[- ]?time|confirmation|access|sign[- ]?in|log[- ]?in|authentication|auth|validation|otp)\s*(?:pass)?code|passcode|one[- ]time password|\bOTP\b|\bPIN\b|(?:enter|use)\s+(?:this|the following|the)\s+code|your code|code below|code is/gi;
const NUMBER = /(?<![\w$#.\/:@-])(\d{3}[ -]\d{3}|\d{4,8})(?![\w\/@-]|[.,]\d)/g;
// Alphanumeric codes: only when explicitly given after "code:"/"code is", and mixing letters and digits.
const ALNUM_CODE = /(?:verification code|security code|access code|one[- ]time code|passcode|your code)\s*(?:is:?|:)\s*([A-Za-z0-9]{6,10})\b/i;

function codeNear(text: string, from: number): string | null {
  const window = text.slice(from, from + 160);
  const found: string[] = [];
  for (const match of window.matchAll(NUMBER)) {
    const tail = window.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 16);
    if (/^\s*(?:minutes?|mins?|hours?|hrs?|seconds?|secs?|days?)\b/i.test(tail)) continue;
    const head = window.slice(Math.max(0, (match.index ?? 0) - 14), match.index ?? 0);
    if (/(?:job|req(?:uisition)?|reference|ref|order|id|#)\s*(?:id|no\.?|number)?\s*[:#]?\s*$/i.test(head)) continue;
    found.push(match[1].replace(/[ -]/g, ""));
  }
  // Prefer a 6-digit code (the common case) over a stray 4-digit number such as a year.
  return found.find((code) => code.length === 6) ?? found.find((code) => !/^(?:19|20)\d\d$/.test(code)) ?? null;
}

/** The one-time code in an email (Amazon, Workday, Greenhouse, iCIMS, Lever, SmartRecruiters, generic). */
export function extractCode(text: string): string | null {
  const flat = text.replace(/\u00a0/g, " ");
  const greenhouse = GREENHOUSE_CODE.exec(flat);
  if (greenhouse?.[1]) return greenhouse[1];
  const first = CODE_FIRST.exec(flat);
  if (first?.[1]) return first[1];
  for (const key of flat.matchAll(CODE_KEY)) {
    const code = codeNear(flat, (key.index ?? 0) + key[0].length);
    if (code) return code;
  }
  const alnum = ALNUM_CODE.exec(flat);
  if (alnum?.[1] && /\d/.test(alnum[1]) && /[A-Za-z]/.test(alnum[1])) return alnum[1];
  return null;
}

const LINK_SKIP = /unsubscribe|privacy|terms|preferences|\/help|support\.|facebook|linkedin|twitter|instagram|youtube|\.(?:png|jpe?g|gif|svg)(?:\?|$)|mailto:|policies|legal/i;
const ATS_LINK = /greenhouse|lever\.co|myworkday|workday\.com|icims|smartrecruiters|amazon\.jobs|ashbyhq/i;

/** The verify / confirm / activate link in an email (never an unsubscribe, privacy or job link). */
export function extractVerifyUrl(text: string): string | null {
  const links = text.replace(/&amp;/g, "&").match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  let best: { url: string; score: number } | null = null;
  for (const raw of links) {
    const url = raw.replace(/[),.;\]]+$/, "");
    if (LINK_SKIP.test(url)) continue;
    const lowered = url.toLowerCase();
    let score = 0;
    if (/verif|confirm|activat|validat|one-time|otp|magic|email-?link|reset-?link/.test(lowered)) score += 3;
    if (/[?&](?:token|code|key|t|otp|ticket)=|\/(?:token|activate|verify)\/[\w-]{12,}/.test(lowered)) score += 2;
    if (ATS_LINK.test(lowered)) score += 1;
    if (score < 2) continue;
    if (!best || score > best.score) best = { url, score };
  }
  return best?.url ?? null;
}

export function extractEmployer(subject: string, text: string): string | null {
  const blob = `${subject}\n${text}`;
  const patterns = [
    /applying to .+?\bat\s+([A-Za-z0-9][A-Za-z0-9&.'’ -]{1,60})/i,
    /application to the .+?\brole at\s+([A-Za-z0-9][A-Za-z0-9&.'’ -]{1,60})/i,
    /applying to\s+([A-Za-z0-9][A-Za-z0-9&.'’ -]{1,60})/i,
    /candidate account(?:\s+for|\s+at)\s+([A-Za-z0-9][A-Za-z0-9&.'’ -]{1,60})/i,
    /your application to\s+([A-Za-z0-9][A-Za-z0-9&.'’ -]{1,60})/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(blob);
    const employer = cleanEmployer(match?.[1] ?? "");
    if (employer) return employer;
  }
  return null;
}

function cleanEmployer(value: string): string | null {
  const cleaned = value.replace(/\s+(role|position|job|team)$/i, "").replace(/[.\s]+$/, "").trim();
  if (cleaned.length < 2) return null;
  if (/^(the|your|this|email|account)$/i.test(cleaned)) return null;
  return cleaned;
}

export function extractApplicationMail(input: { from: string; subject: string; text: string; html?: string }): ExtractedMail {
  const text = `${input.subject}\n${input.text}\n${stripHtml(input.html ?? "")}`;
  const code = extractCode(text);
  const verifyUrl = extractVerifyUrl(`${input.text}\n${input.html ?? ""}`);
  const confirmation = CONFIRMATION.test(text);
  const rejection = /unfortunately|not moving forward|other candidates|not be proceeding|regret to inform|application was not selected|we won't be moving forward/i.test(text);
  const interview = /invite you to (?:an )?interview|schedule (?:an )?interview|phone screen|interview invitation/i.test(text);
  const kind: MailKind = rejection ? "rejection" : interview ? "interview" : code || (verifyUrl && !confirmation) ? "verification" : confirmation ? "confirmation" : "other";
  return {
    ats: detectAts(input.from, text),
    kind,
    employer: extractEmployer(input.subject, input.text),
    code,
    verifyUrl,
  };
}

export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseRawEmail(raw: string): InboundEmail {
  const splitAt = raw.search(/\r?\n\r?\n/);
  const headerBlock = splitAt >= 0 ? raw.slice(0, splitAt) : raw;
  const body = splitAt >= 0 ? raw.slice(splitAt).replace(/^\r?\n\r?\n/, "") : "";
  const headers = unfoldHeaders(headerBlock);
  return {
    from: headers.get("from") ?? "",
    to: headers.get("to") ?? "",
    subject: headers.get("subject") ?? "",
    messageId: headers.get("message-id"),
    text: body.trim(),
  };
}

function unfoldHeaders(block: string): Map<string, string> {
  const lines = block.replace(/\r\n/g, "\n").split("\n");
  const folded: string[] = [];
  for (const line of lines) {
    if (/^\s/.test(line) && folded.length) folded[folded.length - 1] += ` ${line.trim()}`;
    else folded.push(line);
  }
  const headers = new Map<string, string>();
  for (const line of folded) {
    const index = line.indexOf(":");
    if (index < 0) continue;
    headers.set(line.slice(0, index).trim().toLowerCase(), line.slice(index + 1).trim());
  }
  return headers;
}

export function normalizeWebhookPayload(body: unknown): InboundEmail | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  const mail = record.mail && typeof record.mail === "object" ? (record.mail as Record<string, unknown>) : record;
  const to = stringField(mail.to) ?? stringField(mail.recipient);
  const from = stringField(mail.from) ?? stringField(mail.sender);
  if (!to || !from) return null;
  return {
    to,
    from,
    subject: stringField(mail.subject) ?? "",
    text: stringField(mail.text) ?? stringField(mail.textBody) ?? stringField(mail.plain) ?? "",
    html: stringField(mail.html) ?? undefined,
    messageId: stringField(mail.messageId) ?? stringField(mail.message_id),
    receivedAt: parseDate(mail.receivedAt ?? mail.date),
  };
}

function stringField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function applicationAddress(name: string, domain = process.env.INBOX_DOMAIN): string | null {
  const host = domain?.trim().replace(/^@/, "");
  if (!host) return null;
  const local = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .replace(/\.{2,}/g, ".");
  return `${local || "profile"}@${host}`;
}
