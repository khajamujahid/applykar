/**
 * "Answer once": the questions that block the most recent applications (skipped / needs info), so Khaja can answer
 * each once in Profiles instead of the LLM guessing. Excludes captcha / site markers, company-specific prompts and
 * hard-sensitive items (clearance, citizenship, SSN, passwords…), which stay per-job and are never guessed.
 */
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { cleanQuestion, matchAnswerKey } from "@/lib/profile/answer-catalog";
import { HARD_SENSITIVE_RE, notWorthRemembering } from "@/lib/profile/auto-answer";
import type { AnswerRecord } from "@/lib/domain";

export type MissingRow = { question: string; count: number; key: string | null; answered: boolean };

const MARKER_RE = /^needs you:|captcha|unsupported application site|posting closed|already applied|verification code|confirmation link|^resume$|workday account|icims account|amazon jobs|per-site time limit|finish in (the )?chrome extension|non-english application form/i;

/** Pure: rank missing labels (one count per application) and attach the saved-answer key when there is one. */
export function rankMissing(rows: { missing: string[] | null; company: string | null }[], answers: AnswerRecord[], limit = 15): MissingRow[] {
  const counts = new Map<string, { question: string; count: number }>();
  for (const r of rows) {
    const seen = new Set<string>();
    for (const raw of r.missing ?? []) {
      const q = cleanQuestion(String(raw)).slice(0, 300);
      if (!q || MARKER_RE.test(q) || HARD_SENSITIVE_RE.test(q) || notWorthRemembering(q, r.company)) continue;
      const norm = q.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (seen.has(norm)) continue;
      seen.add(norm);
      const cur = counts.get(norm) ?? { question: q, count: 0 };
      cur.count += 1;
      counts.set(norm, cur);
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.question.localeCompare(b.question))
    .slice(0, limit)
    .map((m) => {
      const key = matchAnswerKey(m.question, answers);
      const answered = Boolean(key && answers.find((a) => a.key === key)?.answer?.trim());
      return { ...m, key, answered };
    });
}

export async function topMissingQuestions(profileId: string, answers: AnswerRecord[], days = 14, limit = 15): Promise<MissingRow[]> {
  const result = await getDb().execute(sql`
    SELECT a.missing, j.company_name AS company
    FROM applications a LEFT JOIN jobs j ON j.id = a.job_id
    WHERE a.profile_id = ${profileId}::uuid AND a.status IN ('skipped', 'needs_info')
      AND a.updated_at >= now() - (${days}::int * interval '1 day')`);
  const rows = ("rows" in result ? result.rows : result) as { missing: string[] | null; company: string | null }[];
  return rankMissing(rows, answers, limit);
}
