/**
 * Answers a new/unknown application question from the candidate's own resume (no AI needed, no invention):
 *  - "years of experience with X"  -> months of the roles whose bullets mention X (else the resume's stated total);
 *  - "do you have experience with X" / yes-no skill questions -> Yes only when X appears in the resume;
 *  - "which ones?" lists -> the options/tools from the question that appear in the resume;
 *  - free-text "tell me about a time..." -> drafted from the best-matching real resume bullets;
 *  - dropdowns -> the closest option to the drafted answer.
 * Legally/personally sensitive items with no saved answer (SSN, signatures/attestations, ID numbers, bank details)
 * return null so the application stops and asks.
 */
import type { ResumeData } from "@/lib/resume/types";
import { matchOption } from "@/lib/profile/answer-catalog";
import { SKILL_DICTIONARY } from "@/lib/enrich/skills";

export const AUTO_SOURCE = "auto_resume";

export type AutoContext = {
  resumeText: string;
  resume: ResumeData | null;
  job?: { title: string; companyName: string } | null;
  /** The active profile's saved skills (in addition to the resume's own skills section). */
  skills?: string[];
};

/**
 * Hard-sensitive: never guessed by rules, the resume drafter or the LLM. Only a saved answer he typed himself can fill
 * these (ID numbers, bank details, signatures/attestations, passwords, clearance, citizenship / nationality, export control).
 */
export const HARD_SENSITIVE_RE =
  /social security|\bssn\b|\bsin number|tax id|\bitin\b|\btin\b|signature|\be-?sign\b|sign (here|below)|attest|under penalty|perjury|certify that|driver'?s licen[cs]e (number|no)|passport|bank (account|details|info)|routing (number|no)|account number|credit card|national id|alien (registration )?number|a-?number|password|passcode|security clearance|\bclearance\b|ts\s*\/\s*sci|top secret|polygraph|citizen(ship)?\b|nationality|country of (birth|citizenship)|\bitar\b|export (control|regulations?|administration)|\bu\.?s\.? person\b/i;

/**
 * Consent tier: answered only from his explicit saved answers in Settings/Profiles (sms_consent, privacy_consent,
 * background_check_consent, essential_functions) or the approved plain-agreement rules; never guessed by the LLM.
 */
export const CONSENT_RE =
  /\bconsent\b|\bsms\b|text messag|privacy (policy|notice|statement|act)|\bccpa\b|california (consumer )?privacy|\b(call|interview|session)s? (may be |will be )?record|record(ed|ing) (of )?(this|the|our|your) (call|interview|conversation)|background (check|screen|investigation)|essential functions|reasonable accommodation|disabilit/i;

/** Either tier (kept for callers that only need "not for the drafter / LLM"). */
export const SENSITIVE_RE = new RegExp(`${HARD_SENSITIVE_RE.source}|${CONSENT_RE.source}`, "i");

export type SensitiveTier = "hard" | "consent" | null;
export function sensitiveTier(label: string): SensitiveTier {
  if (HARD_SENSITIVE_RE.test(label)) return "hard";
  if (CONSENT_RE.test(label)) return "consent";
  return null;
}

export const PERSONAL_ARTIFACT_RE =
  /paste .{0,40}\b(lines|instructions|prompt|file|config)|claude\.md|agents\.md|cursor rules|system prompt|instructions you give (your )?(coding )?(agents?|ai)|(open|visit|try|use|test) [\w.-]+\.(com|io|app|ai|co)\b.{0,80}\b(phone|browser|device)|which (phone|browser|device)|what did the ai do|worst thing you had to fix|(attach|upload|include) (a |your )?(screenshot|recording|video|file)|record (a|your) (video|loom|screen)/i;

/** "Why WHOOP?", "Why Acme Health?": a short why-this-company prompt. */
export const WHY_COMPANY_RE = /^why\s+(?!not\b)[a-z0-9 .&'’-]{2,40}\??$/i;

function todayMdy(now = new Date()): string {
  return `${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}/${now.getFullYear()}`;
}

export const NON_ENGLISH_MISSING = "Non-English application form";
const NON_ENGLISH_RE =
  /(^|[^\p{L}])(volledige naam|voornaam|achternaam|telefoon(nummer)?|woonplaats|motivatie(brief)?|sollicit\p{L}*|geboortedatum|vorname|nachname|telefonnummer|anschreiben|lebenslauf|wohnort|bewerbung\p{L}*|geburtsdatum|straße|anrede|prénom|nom de famille|téléphone|courriel|lettre de motivation|code postal|date de naissance|apellidos?|nombre( completo)?|teléfono|correo( electrónico)?|ciudad|carta de presentación|fecha de nacimiento|sobrenome|telefone|currículo|cognome|telefono|indirizzo)($|[^\p{L}])/iu;

/** One label in Dutch/German/French/Spanish/Portuguese/Italian (form-field vocabulary). */
const FOREIGN_WORD_RE = /(?<![\p{L}])(je|jouw|wij|jij|heb|hebt|woon|welke|graag|verwerkt|eerder|ontvangen|overeenkomsten?|wettelijke|werklocatie|voorkeur|akkoord|privacybeleid|het|een|voor|niet|ihre|sie|und|nicht|bitte|vous|votre|êtes|avez|usted|tiene|está|para)(?![\p{L}])/giu;

export function isNonEnglishLabel(label: string): boolean {
  if (NON_ENGLISH_RE.test(label)) return true;
  return (label.match(FOREIGN_WORD_RE) ?? []).length >= 2;
}

/**
 * Questions not worth saving as blank "fill once" answers: company-specific prompts (Why <Company>?, anything naming
 * the employer), plain Date boxes, non-English labels, commercial-experience (answered from the resume), and status markers.
 */
export function notWorthRemembering(label: string, companyName?: string | null): boolean {
  const q = label.replace(/\*/g, "").replace(/\s+/g, " ").trim();
  if (!q) return true;
  if (/needs you:|^non-english application form$|^resume$|^posting closed$/i.test(q)) return true;
  if (WHY_COMPANY_RE.test(q) || /^why (this|our|us|the) (company|team|organization)\b/i.test(q)) return true;
  if (/^(date|today'?s date|current date)\s*:?$/i.test(q)) return true;
  if (/commercial\s+(?:(?:software|dev|development|engineering|programming)\s+)*experience/i.test(q)) return true;
  if (isNonEnglishLabel(q)) return true;
  const company = (companyName ?? "").trim();
  if (company.length > 2 && q.toLowerCase().includes(company.toLowerCase())) return true;
  return false;
}

/** True when most of the form's labels are Dutch/German/French/Spanish/Portuguese/Italian (he applies in English only). */
export function isNonEnglishForm(labels: string[]): boolean {
  const list = labels.map((l) => l.trim()).filter((l) => l.length > 1);
  if (list.length < 2) return false;
  const hits = list.filter((l) => NON_ENGLISH_RE.test(l)).length;
  return hits >= 2 && hits / list.length >= 0.4;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function toMonth(value: string | undefined, now = new Date()): number | null {
  if (!value) return null;
  if (/present|current|now/i.test(value)) return now.getFullYear() * 12 + now.getMonth();
  const m = value.toLowerCase().match(/([a-z]{3})[a-z]*\.?\s+(\d{4})/);
  if (m && MONTHS.includes(m[1])) return Number(m[2]) * 12 + MONTHS.indexOf(m[1]);
  const y = value.match(/(\d{4})/);
  return y ? Number(y[1]) * 12 : null;
}

const low = (s: string) => s.toLowerCase();
function mentions(haystack: string, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (t.length < 1) return false;
  const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}($|[^a-z0-9])`, "i").test(haystack);
}

/**
 * Other spellings, and skills that imply the asked one, so "Node.js" finds a resume's "NodeJS"/"Express" and
 * "JavaScript"/"HTML"/"CSS" find "TypeScript"/"React". Keys are lowercase question terms.
 */
const SKILL_ALIASES: Record<string, string[]> = {
  "machine learning": ["ml", "mlops", "tensorflow", "pytorch", "scikit-learn", "sagemaker", "ml pipelines", "model deployment"],
  ml: ["machine learning", "mlops", "tensorflow", "pytorch", "scikit-learn", "sagemaker"],
  "node.js": ["node", "nodejs", "node js", "express", "express.js", "expressjs", "nestjs", "nest.js"],
  node: ["node.js", "nodejs", "express", "nestjs"],
  javascript: ["js", "ecmascript", "es6", "typescript", "react", "react.js", "reactjs", "angular", "vue", "vue.js", "next.js", "nextjs", "node.js", "nodejs", "jquery"],
  typescript: ["ts"],
  html: ["html5", "jsx", "react", "angular", "vue", "next.js"],
  css: ["css3", "sass", "scss", "less", "tailwind", "tailwindcss", "bootstrap", "styled-components", "react", "angular", "vue", "next.js"],
  react: ["reactjs", "react.js", "next.js", "react native"],
  "next.js": ["nextjs"],
  postgresql: ["postgres", "psql"],
  kubernetes: ["k8s", "eks", "aks", "gke"],
  go: ["golang"],
  "spring boot": ["springboot"],
  "c#": ["csharp", ".net"],
  aws: ["amazon web services"],
  gcp: ["google cloud"],
};

/** True when the resume (or profile skills) has the skill under its name or one of its aliases. */
export function hasSkill(corpus: string, term: string): boolean {
  if (mentions(corpus, term)) return true;
  return (SKILL_ALIASES[term.trim().toLowerCase()] ?? []).some((a) => mentions(corpus, a));
}

/** Resume text plus the resume's skills section, role technologies and the profile's saved skills. */
function skillCorpus(ctx: AutoContext): string {
  const r = ctx.resume;
  const extra = [
    ...(r?.skillCategories ?? []).flatMap((c) => c.skills),
    ...(r?.workExperience ?? []).flatMap((w) => w.technologies ?? []),
    ...(ctx.skills ?? []),
  ];
  const base = extra.length ? `${ctx.resumeText}\n${extra.join(", ")}` : ctx.resumeText;
  // "ML pipelines / TensorFlow / SageMaker" on the resume is machine learning experience in plain words too.
  return /\bML\b|mlops|tensorflow|pytorch|scikit-learn|sagemaker/i.test(base) ? `${base}\nmachine learning, machine learning models, model training, model deployment, machine learning workflows` : base;
}

/** His certifications: the parsed list, else the lines under a CERTIFICATIONS heading in the resume text. */
export function resumeCertifications(ctx: AutoContext): string[] {
  const parsed = (ctx.resume?.certifications ?? []).map((c) => c.name).filter(Boolean) as string[];
  if (parsed.length) return parsed;
  const m = /\n\s*CERTIFICATIONS?[^\n]*\n([\s\S]*?)(\n\s*[A-Z][A-Z &]{3,}\n|$)/.exec(ctx.resumeText);
  return m ? m[1]!.split("\n").map((l) => l.replace(/^[\s•*\-–]+/, "").replace(/\s+-\s+[A-Za-z]+$/, "").trim()).filter((l) => l.length > 3) : [];
}

/** Total years: the resume's own "N+ years" claim if present, else the sum of dated roles. */
export function totalYears(ctx: AutoContext): number | null {
  const stated = ctx.resumeText.match(/(\d{1,2})\+?\s*(?:years|yrs)/i);
  if (stated) return Number(stated[1]);
  const months = (ctx.resume?.workExperience ?? []).reduce((sum, w) => {
    const a = toMonth(w.startDate);
    const b = toMonth(w.endDate ?? "present");
    return a != null && b != null && b >= a ? sum + (b - a + 1) : sum;
  }, 0);
  return months ? Math.max(1, Math.floor(months / 12)) : null;
}

/** Years using one skill: months of roles whose text mentions it (rounded, min 1 if it is only in skills). */
export function skillYears(skill: string, ctx: AutoContext): number {
  let months = 0;
  for (const w of ctx.resume?.workExperience ?? []) {
    const text = [w.role, ...w.responsibilities, ...(w.technologies ?? [])].join(" ");
    if (!hasSkill(text, skill)) continue;
    const a = toMonth(w.startDate);
    const b = toMonth(w.endDate ?? "present");
    if (a != null && b != null && b >= a) months += b - a + 1;
  }
  if (months) return Math.max(1, Math.round(months / 12));
  return hasSkill(skillCorpus(ctx), skill) ? 1 : 0;
}

/** Years in roles whose title contains the asked role (e.g. "data analyst"). */
export function roleYears(role: string, ctx: AutoContext): number {
  const words = role.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  let months = 0;
  for (const w of ctx.resume?.workExperience ?? []) {
    if (!words.every((t) => w.role.toLowerCase().includes(t))) continue;
    const a = toMonth(w.startDate);
    const b = toMonth(w.endDate ?? "present");
    if (a != null && b != null && b >= a) months += b - a + 1;
  }
  return Math.round(months / 12);
}

/** Skill-like terms in the question: dictionary words + capitalised tech tokens + "X, Y or Z" lists. */
function questionTerms(question: string): string[] {
  const terms = new Set<string>();
  for (const s of SKILL_DICTIONARY as readonly string[]) if (s.length > 1 && mentions(question, s)) terms.add(s);
  const list = question.match(/(?:in|with|using|like|such as|e\.g\.?)\s+([A-Za-z0-9+#./ ,-]+?(?:,| or | and )[A-Za-z0-9+#./ ,-]+?)(?:[?.]|$|\s+if\b)/i);
  if (list) for (const t of list[1].split(/,|\bor\b|\band\b|\//i)) if (t.trim().length > 1 && t.trim().length < 30) terms.add(t.trim());
  for (const t of question.match(/\b[A-Z][A-Za-z0-9+#.]*(?:\.js)?\b/g) ?? []) if (!/^(Do|Does|Are|Is|Have|Has|What|Which|How|If|Please|Tell|Describe|Our|We|You|Your|I|In|The|A|An|When|Why|Where|Can|Will|Would|Total|Years?|Experience|Professional|Work|Industry|Relevant|Full|Time|Overall|How|Many|Please|Select)$/.test(t)) terms.add(t);
  return [...terms];
}

const AI_TOOLS = ["GPT-4", "ChatGPT", "Claude", "Claude Code", "Gemini", "LLaMA", "GitHub Copilot", "Cursor", "Codex", "LangChain", "LangGraph", "Bedrock", "SageMaker", "Hugging Face", "OpenAI"];

function bestBullets(question: string, ctx: AutoContext, n = 2): { text: string; company: string; role: string }[] {
  const words = new Set(low(question).replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 3));
  const scored: { text: string; company: string; role: string; score: number }[] = [];
  for (const w of ctx.resume?.workExperience ?? [])
    for (const b of w.responsibilities) {
      const score = b.toLowerCase().split(/[^a-z0-9]+/).filter((t) => words.has(t)).length;
      scored.push({ text: b, company: w.company, role: w.role, score });
    }
  return scored.sort((a, b) => b.score - a.score).slice(0, n);
}

function sentence(bullet: string): string {
  const t = bullet.trim().replace(/\.$/, "");
  return t.charAt(0).toLowerCase() + t.slice(1);
}

/** Drafts an answer, or null when the resume cannot honestly answer it (or it is sensitive). */
function yesNoStart(q: string): boolean {
  return /^(do|does|are|is|have|has|did|can|will|would)\b/i.test(q);
}

/** Common spellings of skills so "Springboot" / "ReactJS" find the resume's "Spring Boot" / "React". */
function normalizeSkills(q: string): string {
  return q
    .replace(/\bspring ?boot\b/gi, "Spring Boot")
    .replace(/\breact ?\.?js\b/gi, "React")
    .replace(/\bnode ?\.?js\b/gi, "Node.js")
    .replace(/\bnext ?\.?js\b/gi, "Next.js")
    .replace(/\bpostgres\b(?!ql)/gi, "PostgreSQL")
    .replace(/\bk8s\b/gi, "Kubernetes")
    .replace(/\bgolang\b/gi, "Go")
    .replace(/\bhands-?on\b/gi, "hands-on");
}

/** Pick the band for N years. Overlapping bands (2-6, 5-9): the one with the highest lower bound that still contains N. */
export function pickYearsBand(years: number, options: string[]): string | null {
  let best: { o: string; lo: number } | null = null;
  for (const o of options) {
    const nums = (o.match(/\d+/g) ?? []).map(Number);
    let ok = false;
    if (!nums.length) ok = years === 0 && /\bnone\b|no experience|\b0\b|less than (1|one)|never/i.test(o) && !/new grad|student/i.test(o);
    else if (/\+|more|over|above|or greater/i.test(o)) ok = years >= nums[0]!;
    else if (/less|under|below|fewer/i.test(o)) ok = years < nums[0]!;
    else ok = nums.length > 1 ? years >= nums[0]! && years <= nums[1]! : years === nums[0];
    const lo = nums[0] ?? -1;
    if (ok && (!best || lo > best.lo)) best = { o, lo };
  }
  return best?.o ?? null;
}

/** Discipline dropdown fallback: Data Science -> Computer Science -> Information / Engineering / Mathematics / Statistics -> Other. */
export function disciplineFallback(options: string[]): string | null {
  const find = (re: RegExp) => options.find((o) => re.test(o.trim()));
  return find(/data science/i) ?? find(/computer science/i) ?? find(/information|engineering|mathematic|statistic/i) ?? find(/^other\b/i) ?? null;
}

/** "Do you have / hold an active security clearance?" (status), not "can you obtain one" or anything about citizenship. */
export function clearanceStatusQuestion(q: string): boolean {
  if (!/clearance/i.test(q) || /obtain|eligib|able to|willing|ability|sponsor|citizen|nationality|passport|password|ssn|social security/i.test(q)) return false;
  return /\b(do|does|are|if) you (currently )?(have|hold|possess)|\b(active|current|existing)\b[^?]{0,30}clearance|clearance (level|status)|^(security )?clearance\b/i.test(q);
}

export function autoAnswer(label: string, options: string[], ctx: AutoContext, kind: "text" | "choice" = "text"): string | null {
  const q = normalizeSkills(label.trim());
  if (!q) return null;
  // Clearance *status* ("Do you hold an active clearance?") is a fact from the resume (none stated -> None). Eligibility
  // ("able to obtain", "willing") and citizenship are hard-sensitive and never guessed.
  const clearanceStatus = clearanceStatusQuestion(q);
  if (SENSITIVE_RE.test(q) && !clearanceStatus) return null;
  // Things only he can supply: his own agent instruction files, a screenshot, a hands-on test of the company's app, or a
  // first-hand account of using an AI tool on a personal project. Resume bullets would be a made-up answer, so he answers.
  if (PERSONAL_ARTIFACT_RE.test(q)) return null;
  const pick = (value: string | null) => (value == null ? null : options.length ? matchOption(value, options) : value);
  const bare = q.replace(/\*/g, "").replace(/\s+/g, " ").trim();
  // A plain "Date" box (no signature wording; those are SENSITIVE above): today's date.
  if (!options.length && /^(date|today'?s date|current date)\s*:?$/i.test(bare)) return todayMdy();
  // "Commercial (software/dev/engineering) experience": answered from the resume's total years.
  if (/commercial\s+(?:(?:software|dev|development|engineering|programming)\s+)*experience/i.test(q)) {
    const years = totalYears(ctx);
    if (years == null) return null;
    if (/how many|number of years/i.test(q) || (/years of/i.test(q) && !yesNoStart(q))) return options.length ? pickYearsBand(years, options) ?? pick(String(years)) : String(years);
    const min = /(\d+)\+?\s*(?:or more\s*)?years?/i.exec(q);
    const yes = years >= (min ? Number(min[1]) : 1);
    if (options.length || yesNoStart(q)) return pick(yes ? "Yes" : "No");
    return yes ? `Yes, ${years}+ years of commercial software engineering experience.` : null;
  }
  // Greenhouse education block: Discipline / field of study and start/end month + year, from the resume's latest degree.
  {
    const edu = ctx.resume?.education?.[0];
    if (edu && /^(discipline|field of study|major)\*?$/i.test(q.replace(/\*/g, "").trim())) {
      const major = (edu.major || "").trim();
      if (major) {
        if (!options.length) return major;
        return options.find((o) => o.toLowerCase().includes(major.toLowerCase())) ?? matchOption(major, options) ?? disciplineFallback(options);
      }
    }
    // A Discipline dropdown (LeoLabs) with no usable major on the resume: the closest field he can honestly claim.
    if (!edu?.major?.trim() && options.length && /^(discipline|field of study|major)\*?$/i.test(q.replace(/\*/g, "").trim())) return disciplineFallback(options);
    const when = /^(start|end) date (month|year)\*?$/i.exec(q.replace(/\*/g, "").trim());
    if (edu && when) {
      const raw = when[1]!.toLowerCase() === "start" ? edu.startDate : edu.endDate;
      const m = /([A-Za-z]{3,9})\.?\s+(\d{4})|(\d{1,2})\/(\d{4})|(\d{4})/.exec(raw ?? "");
      if (m) {
        const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
        const monthIdx = m[1] ? MONTHS.findIndex((x) => x.toLowerCase().startsWith(m[1]!.toLowerCase().slice(0, 3))) : m[3] ? Number(m[3]) - 1 : -1;
        const year = m[2] ?? m[4] ?? m[5] ?? "";
        if (when[2]!.toLowerCase() === "year") return options.length ? matchOption(year, options) : year;
        if (monthIdx >= 0) return options.length ? (options.find((o) => o.toLowerCase().startsWith(MONTHS[monthIdx]!.toLowerCase().slice(0, 3))) ?? options.find((o) => Number(o) === monthIdx + 1) ?? null) : MONTHS[monthIdx]!;
      }
    }
  }
  // "Alma Mater": the school of his latest degree, from the resume.
  if (!options.length && /^(alma mater|university|school|college|institution)( name| attended)?:?$/i.test(bare)) {
    const school = ctx.resume?.education?.[0]?.university?.trim();
    return school || null;
  }
  const corpus = skillCorpus(ctx);
  const terms = questionTerms(q);
  // Report each skill with the resume's own casing ("React", not "react"); an alias hit reports the asked name.
  const found = [...new Set(terms.filter((t) => hasSkill(corpus, t)).map((t) => {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return corpus.match(new RegExp(`(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`, "i"))?.[0] ?? t;
  }))];

  // "Do you hold / have certification with AWS or GCP?": answer only from his real certifications (never from skills).
  if (/certifi(ed|cation)|certificates?\b/i.test(q) && !/certify|attest/i.test(q) && /\b(do|does|have|hold|are) you\b|\bif so\b|which cert|any cert/i.test(q)) {
    const certs = resumeCertifications(ctx);
    const vendors = q.match(/\b(aws|amazon|gcp|google cloud|azure|microsoft|oracle|oci|salesforce|kubernetes|cka|ckad|pmp|cissp|comptia|security\+|databricks|snowflake|terraform|hashicorp|scrum|itil|cisco|ccna)\b/gi) ?? [];
    const asked = [...new Set(vendors.map((v) => v.toLowerCase()))];
    const alias = (v: string) => (v === "gcp" || v === "google cloud" ? /\b(gcp|google cloud)\b/i : v === "aws" || v === "amazon" ? /\b(aws|amazon web services)\b/i : v === "oci" || v === "oracle" ? /\b(oci|oracle)\b/i : v === "azure" || v === "microsoft" ? /\b(azure|microsoft)\b/i : new RegExp(`\\b${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"));
    const held = asked.length ? certs.filter((c) => asked.some((v) => alias(v).test(c))) : certs;
    const yes = held.length > 0;
    if (options.length) {
      if (options.every((o) => /^(yes|no)/i.test(o.trim()) || !o.trim())) return pick(yes ? "Yes" : "No");
      if (!yes) return options.find((o) => /^(none|no\b|n\/?a|not applicable)/i.test(o.trim())) ?? null;
      return options.find((o) => held.some((c) => mentions(c, o.trim()) || mentions(o, c))) ?? null;
    }
    if (yes) return yesNoStart(q) ? `Yes - ${held.join(", ")}` : held.join(", ");
    if (asked.length && certs.length) return `No ${asked.map((v) => v.toUpperCase()).join("/")} certification. I hold: ${certs.join(", ")}.`;
    return yesNoStart(q) ? "No" : "None";
  }
  const current = ctx.resume?.workExperience?.[0];
  // Worked here before? Yes only when the named company is one of his resume employers.
  if (/(currently|previously|ever|before)[^?]{0,25}\b(worked|employed|been employed)\s+(at|for|by|with)\b|previously (been )?(employed|worked)/i.test(q)) {
    const companies = (ctx.resume?.workExperience ?? []).map((w) => w.company.toLowerCase().split(/[\s,(]/)[0]!).filter((c) => c.length > 2);
    const hit = companies.some((c) => low(q).includes(c));
    return pick(hit ? "Yes" : "No");
  }
  // B15: a startup / small-team story is only drafted if the resume itself shows startup work.
  if (/start-?up|small (engineering )?team|early[- ]stage/i.test(q) && !options.length && !/start-?up|early[- ]stage|founding/i.test(corpus)) return null;
  if (/reason(s)? for leaving|why (are|did) you (leav|look)/i.test(q) && !options.length) return "Looking for a role where I can take on new challenges and keep growing while contributing my experience.";
  if (/^references?\b/i.test(q) && !options.length) return "Available upon request.";
  // "What is your most proficient programming language?": the language his resume mentions most.
  if (/(most|best|strongest|primary|main|preferred|favou?rite)\b[^?]{0,30}\b(programming|coding|scripting)?\s*language/i.test(q) && !/spoken|native|english|fluent/i.test(q)) {
    const langs = ["Python", "Java", "SQL", "JavaScript", "TypeScript", "Scala", "C#", "C++", "Go", "R", "Rust", "Ruby", "PHP", "Kotlin", "Swift"];
    const count = (l: string) => (corpus.match(new RegExp(`(^|[^A-Za-z+#])${l.replace(/[+#]/g, "\\$&")}([^A-Za-z+#]|$)`, "g")) ?? []).length;
    const ranked = langs.map((l) => ({ l, n: count(l) })).filter((x) => x.n > 0 && x.l !== "SQL").sort((a, b) => b.n - a.n);
    const top = ranked[0]?.l;
    if (!top) return null;
    return options.length ? matchOption(top, options) : top;
  }
  // "What job(s) are you applying for?": the role in front of us.
  if (/what (full[- ]?time |part[- ]?time )?(job|role|position)s?(\(s\))? (are|is) you (applying|interested)|which (job|role|position)s?\b.{0,20}applying for|position (you are )?applying for/i.test(q) && !options.length && ctx.job?.title) return ctx.job.title;
  // A typed cover letter: a short note built from the same resume-grounded "why this role" answer (nothing invented).
  if (/^cover letter\b|^letter of interest\b|^cover note\b/i.test(q) && !options.length && !/upload|attach|file/i.test(q)) {
    const why = autoAnswer("Why are you interested in this role?", [], ctx, kind);
    return why ? `Dear Hiring Team,\n\n${why}\n\nThank you for your time and consideration.`.slice(0, 1500) : null;
  }
  if ((/what attracted you|what (brought|drew|led) you (to|here)|what (about|made) (this|the|our) (role|position|job|opportunity|company)\b.{0,30}(interest|appeal|attract|excite)|interested you|what makes you (a |an )?(good|great|strong|right|ideal|perfect) (fit|match|candidate)|looking for in (your|a|an) (next|new)|what makes .{2,30} special|why (do you want|are you interested|would you like|are you applying|did you apply)|why (this|our|us|the)\b|why .{0,30}(role|position|company|team|join)|what (interests|excites|draws) you|interest in (this|the|our|working)/i.test(q) || WHY_COMPANY_RE.test(bare)) && !options.length) {
    const ex = bestBullets(`${q} ${ctx.job?.title ?? ""}`, ctx, 1)[0];
    const skills = found.slice(0, 3).join(", ");
    const title = ctx.job?.title?.trim();
    const company = ctx.job?.companyName?.trim();
    const what = title && company ? `the ${title} role at ${company}` : title ? `the ${title} role` : company ? `the opportunity at ${company}` : "this role";
    return `I'm interested in ${what} because it lines up closely with my background${skills ? ` in ${skills}` : ""}${ex ? `: as ${/^[aeiou]/i.test(ex.role) ? "an" : "a"} ${ex.role} at ${ex.company}, I ${sentence(ex.text)}` : ""}. I'm excited to bring that experience to the team and keep growing with it.`.slice(0, 1200);
  }
  // "Current (Most Recent) Job Title": drop the parenthetical before matching.
  const qp = q.replace(/\s*\([^)]*\)/g, "");
  if (/(current|previous|most recent|present) (or (current|previous) )?(employer|company)/i.test(qp) && !/reason|why|leav/i.test(q)) return current?.company ? pick(current.company) : null;
  if (/(current|previous|most recent|present) (or (current|previous) )?(job )?(title|position|role)/i.test(qp)) return current?.role ? pick(current.role) : null;
  if (/\breferr?(ed|al)?\b.*\byou\b|\bwho referred\b|referred by|employee referral/i.test(q)) return options.length ? pick("No") : yesNoStart(q) ? "No" : /name|who/i.test(q) ? "N/A" : null;
  // "Have you completed the following level of education: Bachelors?": Yes when the resume shows that level or higher.
  {
    const lvl = /(?:completed|have|hold|earned|obtained)\b.{0,40}\b(?:level of education|degree)\b[^a-z]{0,5}(?:in |of |:)?\s*(high school|associate|bachelor|master|doctor|ph\.?d)/i.exec(q) ?? /\b(high school|associate|bachelor|master|doctor|ph\.?d)('?s)?( degree)?\b.{0,30}\b(completed|or (higher|above|equivalent))/i.exec(q) ?? /\bcompleted\s+(?:a |an |the )?(high school|associate|bachelor|master|doctor|ph\.?d)/i.exec(q);
    // No leading verb needed: "Completed Bachelors", "Completed Bachelor's", "Bachelor's degree completed".
    if (lvl && (yesNoStart(q) || /^completed\b|\bcompleted[\s?*:.]*$/i.test(q.trim()))) {
      const rank = (t: string) => (/doctor|ph\.?d/i.test(t) ? 4 : /master|m\.?s\b|mba/i.test(t) ? 3 : /bachelor|b\.?s\b|b\.?tech|b\.?e\b/i.test(t) ? 2 : /associate/i.test(t) ? 1 : /high school/i.test(t) ? 0 : -1);
      const have = Math.max(-1, ...(ctx.resume?.education ?? []).map((e) => rank(e.degree || "")));
      if (have >= 0) return pick(have >= rank(lvl[1]!) ? "Yes" : "No");
    }
  }
  // Degree dropdowns: the highest degree on the resume, matched to the site's wording.
  if (/^degree\b|highest (level of )?(completed )?(education|degree)|best describes your highest|degree (level|type|obtained|earned)|education level|most recent degree|degree (you|that you) (have )?(obtained|earned|completed|received)/i.test(q)) {
    const degrees = (ctx.resume?.education ?? []).map((e) => e.degree || "");
    const level = degrees.some((d) => /doctor|ph\.?d/i.test(d)) ? "doctor|ph\\.?d" : degrees.some((d) => /master|m\.?s\b|mba/i.test(d)) ? "master|m\\.?s\\b|mba" : degrees.some((d) => /bachelor|b\.?s\b|b\.?tech|b\.?e\b/i.test(d)) ? "bachelor|b\\.?s\\b" : "";
    if (!level) return null;
    if (!options.length) {
      // Typed into a dropdown whose options load on open ("Degree"): the plain wording filters to the right option.
      if (/^degree\b|degree (level|type)/i.test(q) && !/major|field|discipline|name/i.test(q)) {
        if (level.startsWith("master")) return "Master's Degree";
        if (level.startsWith("bachelor")) return "Bachelor's Degree";
      }
      return degrees[0] ?? null;
    }
    const hits = options.filter((o) => new RegExp(level, "i").test(o));
    const mba = degrees.some((d) => /mba|business admin/i.test(d));
    // Prefer the plain "Master's Degree" / "Bachelor's Degree" wording over MBA, M.D., J.D. and "of Science in ..." lists.
    return (
      hits.find((o) => /^(master|bachelor|doctor(ate)?)('?s)?( degree)?$|^master of science/i.test(o.trim())) ??
      hits.find((o) => mba || !/business admin|m\.?b\.?a|medicine|m\.?d\.?\b|juris|j\.?d\.?\b|engineer'?s/i.test(o)) ??
      hits[0] ??
      null
    );
  }
  // English proficiency: he works in English in the U.S.; the highest level offered.
  if (/english (level|proficiency|fluency)|level of english|how (well|fluent).*english|rate your .*english/i.test(q)) {
    if (!options.length) return "Fluent (professional working proficiency)";
    return options.find((o) => /native|bilingual|c2|fluent|full professional/i.test(o)) ?? options[options.length - 1] ?? null;
  }
  // Travel willingness: open to what the role needs.
  if (/willing(ness)? to travel|how often .*travel|travel (requirement|percentage)|ability to travel/i.test(q) && options.length) {
    return options.find((o) => /as (much as )?(needed|required)|whatever|any amount/i.test(o)) ?? options.find((o) => /^yes/i.test(o.trim())) ?? options.find((o) => !/never|prefer not|^no\b|none|0%/i.test(o)) ?? null;
  }
  // Security clearance: only claim one the resume states.
  if (clearanceStatus && !/clearance/i.test(corpus)) {
    const none = options.find((o) => /^(none|n\/?a|not applicable|no( clearance)?|i do not have)/i.test(o.trim()));
    if (options.length) return none ?? (options.some((o) => /^no$/i.test(o.trim())) ? pick("No") : null);
    return yesNoStart(q) ? "No" : "None";
  }
  // Applies to minors only; he is an adult, so "not applicable" when offered, else Yes.
  if (/under (the age of )?18/i.test(q)) {
    const na = options.find((o) => /n\/?a\b|not applicable|over 18|i am 18/i.test(o));
    return na ?? pick("Yes");
  }
  if (/date available|available start|start date|earliest.*(start|date)|when can you (start|begin)/i.test(q)) return pick("Immediately");
  // "Do you have 3+ years of X?" -> Yes/No against the computed years (not a number).
  const minYears = q.match(/^(do|does|have|are)\b.*?(\d+)\+?\s*(?:or more\s*)?years?/i);
  if (minYears) {
    const skill = found[0];
    const years = skill ? skillYears(skill, ctx) : totalYears(ctx);
    if (years == null) return null;
    return pick(years >= Number(minYears[2]) ? "Yes" : "No");
  }
  if (/how many years|years of (experience|exp)|years.*experience/i.test(q)) {
    const skill = found[0];
    // "… as a data analyst": years in roles with that title (0 when he never held it), not total years.
    const role = !skill ? /\bas an? ([a-z][a-z /-]{2,40}?)(?:\?|\(|$|,| not\b| excluding\b)/i.exec(q)?.[1]?.trim() : undefined;
    const years = skill ? skillYears(skill, ctx) : role ? roleYears(role, ctx) : totalYears(ctx);
    if (years == null) return null;
    if (options.length) return pickYearsBand(years, options) ?? pick(String(years));
    return String(years);
  }
  if (/percent|%/i.test(q) && /ai|generated|copilot/i.test(q)) return pick(options.length ? "25%" : "25");
  const aiQ = /\bai\b|llm|copilot|chatgpt|generative/i.test(q) && /tool|use|workflow/i.test(q);
  if (aiQ) {
    const tools = AI_TOOLS.filter((t) => mentions(corpus, t));
    // B25: level ladders ("I haven't used AI tools" … "I design, build, or lead AI-driven solutions").
    if (options.length > 2 && !options.every((o) => /^(yes|no)\b/i.test(o.trim()))) {
      // Frequency ladders ("Every day" ... "Less than once a week") are first-hand habits the resume cannot show: he answers.
      if (options.some((o) => /\b(every ?day|daily|most days|once a (week|month)|weekly|monthly|times a (week|month|day))\b/i.test(o))) return null;
      const builds = /\b(rag|llm|agentic|genai|generative ai|langchain|langgraph)\b/i.test(corpus);
      if (builds) return options.find((o) => /\b(design|build|lead|architect)\b/i.test(o)) ?? options[options.length - 1] ?? null;
      return tools.length ? options.find((o) => /regular|daily|frequent/i.test(o)) ?? null : null;
    }
    if (options.length) return pick(tools.length ? "Yes" : "No");
    const short = tools.length ? `Yes - ${tools.slice(0, 6).join(", ")} (LLMs, RAG and agentic workflows in day-to-day engineering work)` : "Yes";
    // Open-ended AI prompts ("tell us about... how did you validate...") get a real example from the resume.
    if (q.length > 90 && /tell|describe|explain|how/i.test(q)) {
      const ex = bestBullets(`${q} llm rag genai agent evaluation guardrails`, ctx, 1)[0];
      if (ex) return `${short.replace(/^Yes - /, "I use ")}. For example, as ${/^[aeiou]/i.test(ex.role) ? "an" : "a"} ${ex.role} at ${ex.company}, I ${sentence(ex.text)}.`.slice(0, 1200);
    }
    return short;
  }
  // "…? Please provide details / Can you provide examples": a short story from real bullets, not a bare Yes/No.
  if (!options.length && /provide (some |more )?(details|examples?)|please (describe|explain|elaborate)|give (an |some )?examples?|share (an |some )?examples?/i.test(q)) {
    const picks = bestBullets(q, ctx, 2);
    if (picks.length) {
      const [a, b] = picks;
      const lead = `Yes. As ${/^[aeiou]/i.test(a!.role) ? "an" : "a"} ${a!.role} at ${a!.company}, I ${sentence(a!.text)}.`;
      const more = b ? ` ${b.company === a!.company ? "I also" : `At ${b.company}, I`} ${sentence(b.text)}.` : "";
      return `${lead}${more}`.slice(0, 1200);
    }
  }
  const whichQ = /which (one|ones)|if so,? which|what (tools|frameworks|languages|technologies)|list/i.test(q);
  const yesNoQ = /^(do|does|are|is|have|has|can|will|would)\b/i.test(q) || options.some((o) => /^(yes|no)$/i.test(o.trim()));
  if (terms.length && (whichQ || yesNoQ)) {
    if (options.length) {
      if (options.every((o) => /^(yes|no)/i.test(o.trim()) || !o.trim())) return pick(found.length ? "Yes" : "No");
      const opt = options.find((o) => mentions(corpus, o.trim())) ?? null;
      if (!opt && whichQ) return options.find((o) => /^(none|n\/?a|not applicable|i have not|other)/i.test(o.trim())) ?? null;
      return opt ?? pick(found.length ? "Yes" : "No");
    }
    if (whichQ && !yesNoStart(q)) return found.length ? found.join(", ") : null;
    if (whichQ) return found.length ? `Yes - ${found.join(", ")}` : "No";
    return found.length ? `Yes - ${found.join(", ")}` : "No";
  }
  if (yesNoQ && !terms.length) {
    // Yes/no about a topic: Yes only when real resume lines cover it, else an honest No.
    const best = bestBullets(q, ctx, 1)[0];
    const overlap = best ? low(best.text).split(/[^a-z0-9]+/).filter((t) => t.length > 4 && low(q).includes(t)).length : 0;
    if (options.length && !options.every((o) => /^(yes|no)/i.test(o.trim()) || !o.trim())) return null;
    return pick(overlap >= 2 ? "Yes" : "No");
  }
  if (options.length) {
    // Unknown dropdown: the option that the resume supports most, never a guess between unrelated choices.
    const supported = options.filter((o) => o.trim().length > 2 && mentions(corpus, o.trim()));
    if (supported.length === 1) return supported[0]!;
    // Several options on the resume ("Which have you used hands-on in production?"): the one with the most years.
    if (supported.length > 1 && !yesNoQ) return [...supported].sort((a, b) => skillYears(b.trim(), ctx) - skillYears(a.trim(), ctx))[0]!;
    // "Select all that apply" with nothing on the resume: the explicit none option when there is one.
    if (!supported.length && /select all|all that apply|any of the following|which of (these|the following)|^which .{0,60}(have you used|do you use|have you worked with)/i.test(q)) return options.find((o) => /^(none|n\/?a|not applicable|i do not have)/i.test(o.trim())) ?? null;
    if (yesNoQ && kind === "choice") return null;
    return null;
  }
  // #16: certifications -> the resume's own list, else None.
  if (/certification|certificates?\b|licen[cs]es? (do you|held)/i.test(q) && !/certify/i.test(q)) {
    const certs = (ctx.resume?.certifications ?? []).map((c) => c.name).filter(Boolean);
    if (options.length) return certs.length ? options.find((o) => certs.some((c) => mentions(c, o.trim()) || mentions(o, c))) ?? null : options.find((o) => /^(none|n\/?a|not applicable)/i.test(o.trim())) ?? null;
    return certs.length ? certs.join(", ") : "None";
  }
  // #23: "highlight 2-3 relevant projects" style prompts get bullets from the resume.
  if (!options.length && /bullet ?points?|highlight .{0,40}(projects|experience)|most relevant (work|projects|experience)/i.test(q)) {
    const picks = bestBullets(`${q} ${ctx.job?.title ?? ""}`, ctx, 3);
    if (picks.length) return picks.map((p) => `- ${p.text.replace(/\.$/, "")} (${p.role}, ${p.company})`).join("\n").slice(0, 1200);
  }
  // Free text from resume bullets only for open-ended prompts (never for short factual fields).
  if (q.length > 25 && /\b(tell|describe|explain|why|how|example|share|walk|summar|what (experience|project|have you|did you|was your)|experience (with|in|using)|what (is|was|are|were) (a|an|the|your)\b.{0,60}\b(project|accomplish|achiev|challeng|proud|impact|strength|contribution)|what made|areas .{0,40}(relevant|strongest)|most relevant (for|to) (this|the)|proud|exciting|excited|accomplish|achievement|significant impact|biggest|most (challenging|rewarding)|tell us|about yourself|additional information|anything else)/i.test(q)) {
    const picks = bestBullets(q, ctx, 2);
    if (!picks.length) return null;
    const [a, b] = picks;
    const lead = `As ${/^[aeiou]/i.test(a.role) ? "an" : "a"} ${a.role} at ${a.company}, I ${sentence(a.text)}.`;
    const more = b ? ` ${b.company === a.company ? "I also" : `Before that, at ${b.company}, I`} ${sentence(b.text)}.` : "";
    return `${lead}${more}`.slice(0, 1200);
  }
  return null;
}
