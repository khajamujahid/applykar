/**
 * Post-submission email tracking: classify replies (rules first, Gemini for job mail the rules can't place), match
 * them to an application by sender domain / company / role in the subject, and move the status forward only:
 * Applied -> Assessment -> Interview, and Rejected from any of those. Never touches queued / needs-info rows.
 */
import { sql } from "drizzle-orm";
import { chat as defaultChat, type ChatResult } from "@/lib/ai/gateway";
import { getDb } from "@/lib/db/client";

export type TrackKind = "confirmation" | "assessment" | "interview" | "rejection" | "other";
export type TrackMail = { from: string; subject: string; text: string };

const REJECT_RE = /unfortunately|not (be )?moving forward|move forward with other|other candidates|not be proceeding|regret to inform|not selected|decided to pursue other|position has been filled|we won'?t be moving forward|will not be moving forward/i;
const ASSESS_RE = /hackerrank|codesignal|codility|coderbyte|testgorilla|hirevue|karat|assessment|coding (challenge|exercise|test)|take[- ]home|online test|skills test/i;
const INTERVIEW_RE = /invite you to (an? )?interview|schedule (an? |your )?(interview|call|chat)|phone screen|interview invitation|next round|meet with (our|the) (team|hiring manager)|availability for (an? )?(interview|call)|calendly\.com|goodtime\.io/i;
const CONFIRM_RE = /thank you for applying|application (was|has been) (submitted|received)|we received your application|successfully submitted|your application has been received|thanks for (your )?appl/i;
const JOBISH_RE = /application|applied|applying|candidate|position|role|interview|assessment|recruit|hiring|opportunity|unfortunately/i;

export function ruleKind(mail: TrackMail): TrackKind {
  const blob = `${mail.subject}\n${mail.text}`.slice(0, 8000);
  if (REJECT_RE.test(blob)) return "rejection";
  if (INTERVIEW_RE.test(blob)) return "interview";
  if (ASSESS_RE.test(blob) && !/verification code|security code/i.test(blob)) return "assessment";
  if (CONFIRM_RE.test(blob)) return "confirmation";
  return "other";
}

type ChatFn = (...args: Parameters<typeof defaultChat>) => Promise<ChatResult>;

/** Gemini classification for job mail; falls back to the rules on any error. */
export async function classifyMail(mail: TrackMail, deps: { chat?: ChatFn } = {}): Promise<{ kind: TrackKind; company: string | null; role: string | null; via: "rules" | "ai" }> {
  const rule = ruleKind(mail);
  if (!JOBISH_RE.test(`${mail.subject}\n${mail.text.slice(0, 3000)}`)) return { kind: rule, company: null, role: null, via: "rules" };
  const chat = deps.chat ?? defaultChat;
  const system = 'Classify an email a job applicant received about one of his applications. kind: "confirmation" (application received), "assessment" (online test / coding challenge / HireVue invite), "interview" (interview or call scheduling), "rejection" (not moving forward), or "other" (newsletters, job alerts, marketing, verification codes). Also extract the hiring company and role if stated. Reply JSON only: {"kind":"...","company":string|null,"role":string|null}';
  const user = `FROM: ${mail.from}\nSUBJECT: ${mail.subject}\n\n${mail.text.slice(0, 4000)}`;
  const r = await chat([{ role: "system", content: system }, { role: "user", content: user }], { json: true, timeoutMs: 15_000, purpose: "mail_track" }).catch(() => null);
  if (!r || !r.ok) return { kind: rule, company: null, role: null, via: "rules" };
  try {
    const j = JSON.parse(r.content.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "")) as { kind?: string; company?: unknown; role?: unknown };
    const kind = (["confirmation", "assessment", "interview", "rejection", "other"].includes(String(j.kind)) ? j.kind : rule) as TrackKind;
    return { kind, company: typeof j.company === "string" ? j.company.slice(0, 80) : null, role: typeof j.role === "string" ? j.role.slice(0, 120) : null, via: "ai" };
  } catch {
    return { kind: rule, company: null, role: null, via: "rules" };
  }
}

const ORDER: Record<string, number> = { applied: 1, assessment: 2, interview: 3, rejected: 4 };
const TARGET: Record<TrackKind, string | null> = { confirmation: "applied", assessment: "assessment", interview: "interview", rejection: "rejected", other: null };

/** Forward-only transition (rejected may follow anything after applied). */
export function nextStatus(current: string, kind: TrackKind): string | null {
  const target = TARGET[kind];
  if (!target || !(current in ORDER)) return null;
  if (target === current) return null;
  return ORDER[target]! > ORDER[current]! ? target : null;
}

const norm = (v: string) => v.toLowerCase().replace(/\b(inc|llc|ltd|corp|co|the|technologies|technology|labs|group)\b/g, "").replace(/[^a-z0-9]/g, "");

export function senderDomain(from: string): string {
  const m = /@([a-z0-9.-]+)/i.exec(from);
  return (m?.[1] ?? "").toLowerCase();
}

/** Score an application against the mail: sender domain, company name, role title. */
export function matchScore(mail: TrackMail & { company?: string | null; role?: string | null }, app: { companyName: string; title: string; slug?: string | null }): number {
  const company = norm(app.companyName);
  if (company.length < 3) return 0;
  const domain = senderDomain(mail.from).replace(/\.(com|io|ai|co|org|net|us)$/g, "").replace(/[^a-z0-9]/g, "");
  const blob = norm(`${mail.subject} ${mail.text.slice(0, 4000)}`);
  let score = 0;
  if (domain && (domain.includes(company) || (app.slug && domain.includes(norm(app.slug))))) score += 3;
  if (mail.company && norm(mail.company) === company) score += 3;
  else if (blob.includes(company)) score += 2;
  const title = norm(app.title);
  if (title.length > 5 && (norm(mail.subject).includes(title) || (mail.role && norm(mail.role) === title))) score += 2;
  return score;
}

/** Classify, match and update. Returns the application moved (if any). */
export async function trackMail(profileId: string, mail: TrackMail, deps: { chat?: ChatFn } = {}): Promise<{ applicationId: string | null; kind: TrackKind; status: string | null }> {
  const cls = await classifyMail(mail, deps);
  if (cls.kind === "other") return { applicationId: null, kind: cls.kind, status: null };
  const rows = await getDb().execute(sql`
    SELECT a.id, a.status::text AS status, j.company_name, j.title, c.slug
    FROM applications a JOIN jobs j ON j.id = a.job_id LEFT JOIN companies c ON c.id = j.company_id
    WHERE a.profile_id = ${profileId}::uuid AND a.status IN ('applied', 'assessment', 'interview')
      AND coalesce(a.applied_at, a.updated_at) > now() - interval '120 days'
    ORDER BY coalesce(a.applied_at, a.updated_at) DESC LIMIT 400`);
  const list = ("rows" in rows ? rows.rows : rows) as { id: string; status: string; company_name: string; title: string; slug: string | null }[];
  let best: { id: string; status: string; score: number } | null = null;
  for (const r of list) {
    const score = matchScore({ ...mail, company: cls.company, role: cls.role }, { companyName: r.company_name, title: r.title, slug: r.slug });
    if (score >= 2 && (!best || score > best.score)) best = { id: r.id, status: r.status, score };
  }
  if (!best) return { applicationId: null, kind: cls.kind, status: null };
  const status = nextStatus(best.status, cls.kind);
  const text = `Email (${cls.via === "ai" ? "AI" : "rules"}: ${cls.kind}) from ${mail.from.slice(0, 80)}: "${mail.subject.slice(0, 120)}"${status ? ` -> ${status}` : ""}`;
  await getDb().execute(sql`
    UPDATE applications SET ${status ? sql`status = ${status}::application_status,` : sql``} updated_at = now(),
      events = coalesce(events, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now(), 'kind', 'email_tracked', 'text', ${text}::text))
    WHERE id = ${best.id}::uuid`);
  return { applicationId: best.id, kind: cls.kind, status };
}
