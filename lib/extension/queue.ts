/**
 * Queue Mode for the Chrome extension: the jobs only Khaja's own browser can finish.
 *  - "captcha": Needs info because the site showed a captcha (he ticks it; Applykar never solves it);
 *  - "workday" / "smartrecruiters": WAF-blocked or routed off the cloud worker ("finish in Chrome extension").
 * Newest first. Never closed postings, never already-applied, never clearance / citizenship-only postings.
 */
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { applyTarget, sourceFromUrl } from "@/lib/apply/hosts";
import { requiresCitizenship, requiresClearance } from "@/lib/apply/auto-pick";

export type QueueReason = "captcha" | "workday" | "smartrecruiters";
export type QueueItem = { id: string; title: string; company: string; ats: string; formUrl: string; reason: QueueReason; updatedAt: string };

export type QueueRow = {
  id: string; status: string; missing: string[] | null; proof_note: string | null; updated_at: string | Date;
  title: string | null; company_name: string | null; source: string | null; external_id: string | null; apply_url: string | null; source_url: string | null; description: string | null;
};

const CLOSED_RE = /posting closed|no longer (accepting|available)|job (is )?closed|position (has been )?filled|404|not found/i;
const BLOCKED_RE = /needs you: blocked|cloudfront|waf|refused the automated browser|finish in chrome extension|form did not load|did not load/i;

/** Pure: which rows belong in the extension queue, and why. */
export function classifyQueueRow(row: QueueRow): QueueItem | null {
  if (!["needs_info", "skipped", "failed"].includes(row.status)) return null;
  const missing = row.missing ?? [];
  const note = `${row.proof_note ?? ""} ${missing.join(" ")}`;
  if (CLOSED_RE.test(note)) return null;
  const text = `${row.title ?? ""} ${row.description ?? ""}`;
  if (requiresClearance(text) || requiresCitizenship(text)) return null;
  const target = row.apply_url ? applyTarget({ source: row.source ?? "", externalId: row.external_id ?? "", applyUrl: row.apply_url } as never) : null;
  const formUrl = target?.url || row.apply_url || row.source_url || "";
  if (!/^https:\/\//i.test(formUrl)) return null;
  const ats = target?.source ?? sourceFromUrl(formUrl) ?? row.source ?? "other";
  let reason: QueueReason | null = null;
  if (ats === "workday" || ats === "smartrecruiters") {
    // Missing password used to stop Workday too; it is saved now, so those count as well.
    if (BLOCKED_RE.test(note) || /workday account password/i.test(note) || row.status === "needs_info") reason = ats;
  } else if (row.status === "needs_info" && missing.some((m) => /^needs you: captcha/i.test(m))) {
    reason = "captcha";
  }
  if (!reason) return null;
  return { id: row.id, title: row.title ?? "", company: row.company_name ?? "", ats, formUrl, reason, updatedAt: new Date(row.updated_at).toISOString() };
}

export async function extensionQueue(profileIds: string[], limit = 50, days = 30): Promise<QueueItem[]> {
  if (!profileIds.length) return [];
  const result = await getDb().execute(sql`
    SELECT a.id, a.status, a.missing, a.proof_note, a.updated_at, j.title, j.company_name, j.source, j.external_id, j.apply_url, j.source_url,
           left(coalesce(d.description, j.description_text, ''), 20000) AS description
    FROM applications a
    JOIN jobs j ON j.id = a.job_id
    LEFT JOIN job_details d ON d.job_id = j.id
    WHERE a.profile_id = ANY(${sql.param(profileIds)}::uuid[])
      AND a.status IN ('needs_info', 'skipped', 'failed')
      AND a.updated_at >= now() - (${days}::int * interval '1 day')
    ORDER BY a.updated_at DESC
    LIMIT 400`);
  const rows = ("rows" in result ? result.rows : result) as QueueRow[];
  const out: QueueItem[] = [];
  for (const r of rows) {
    const item = classifyQueueRow(r);
    if (item) out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}

const WORKDAY_HOST_RE = /(^|\.)(myworkdayjobs|myworkdaysite)\.com$/i;
export function isWorkdayHost(url: string): boolean {
  try {
    return WORKDAY_HOST_RE.test(new URL(url).hostname);
  } catch {
    return false;
  }
}
