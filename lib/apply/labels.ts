/** Strip Breezy-style option text and "A response is required" that get glued onto the question label. */
export function unglueChoiceLabel(label: string, options: string[]): string {
  let question = String(label ?? "")
    .replace(/\s*A response is required\.?$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!question || !options.length) return question;
  const squash = (t: string) => t.replace(/[\s*✱]+/g, "").toLowerCase();
  const glued = squash(options.join(""));
  const sq = squash(question);
  if (glued && (sq === glued || sq.endsWith(glued))) {
    const first = options[0] ?? "";
    const idx = first ? question.search(new RegExp(first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")) : -1;
    if (idx > 0) question = question.slice(0, idx).replace(/[\s*✱]+$/, "").trim();
  }
  return question.replace(/\s*A response is required\.?$/i, "").trim();
}

/** Option text that was mis-read as the question (Breezy year bands, a lone "Yes", etc.). */
export function isOptionUsedAsLabel(label: string, options: string[]): boolean {
  const t = label.replace(/\s+/g, " ").trim();
  if (!t) return true;
  if (options.some((o) => o.replace(/\s+/g, " ").trim().toLowerCase() === t.toLowerCase())) return true;
  return /^\d+\s*[-–]\s*\d+\s*years?$/i.test(t) || /^(none|yes|no|n\/a|prefer not to say)$/i.test(t);
}
