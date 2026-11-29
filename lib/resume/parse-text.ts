/**
 * Plain resume text (from the uploaded PDF/DOCX) -> structured ResumeData, so every application can be tailored.
 * Copies facts verbatim (companies, titles, dates, degrees); never invents anything. Returns null when the text
 * does not look like a resume with at least one dated job.
 */
import type { ResumeData } from "@/lib/resume/types";

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const DATE = `(?:${MONTH}\\s+\\d{4}|\\d{1,2}/\\d{4}|\\d{4})`;
const RANGE = new RegExp(`(${DATE})\\s*(?:-|–|—|to)\\s*(${DATE}|present|current|now)\\s*$`, "i");
const HEAD: [keyof Sections, RegExp][] = [
  ["summary", /^(professional\s+)?(summary|profile|objective|about me)$/i],
  ["work", /^(work|professional)?\s*experience$|^employment( history)?$|^work history$/i],
  ["skills", /^(technical\s+)?skills( & tools)?$|^core competencies$/i],
  ["education", /^education$/i],
  ["projects", /^(personal\s+|selected\s+)?projects$/i],
  ["certs", /^certifications?(\s*(&|and)\s*achievements)?$|^licenses/i],
];
type Sections = { header: string[]; summary: string[]; work: string[]; skills: string[]; education: string[]; projects: string[]; certs: string[] };

const BULLET = /^\s*[•●▪◦\-*–]\s+/;

/** Joins wrapped lines back onto the bullet they continue. */
function bullets(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (BULLET.test(line) || !out.length) out.push(line.replace(BULLET, "").trim());
    else out[out.length - 1] = `${out[out.length - 1]}${/-$/.test(out[out.length - 1]) ? "" : " "}${line.trim()}`;
  }
  return out.filter(Boolean);
}

export function parseResumeText(text: string): ResumeData | null {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim());
  const sections: Sections = { header: [], summary: [], work: [], skills: [], education: [], projects: [], certs: [] };
  let current: keyof Sections = "header";
  for (const line of lines) {
    const head = HEAD.find(([, re]) => re.test(line.trim()));
    if (head && line.trim().length < 50) {
      current = head[0];
      continue;
    }
    sections[current].push(line);
  }
  const headerText = sections.header.join(" | ");
  const name = (sections.header[0] ?? "").trim();
  const nameParts = name.split(/\s+/);
  const email = headerText.match(/[\w.+-]+@[\w-]+\.[\w.]+/)?.[0];
  const phone = headerText.match(/\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/)?.[0];
  const linkedin = headerText.match(/linkedin\.com\/in\/[\w-]+/i)?.[0];
  const github = headerText.match(/github\.com\/[\w-]+/i)?.[0];
  const site = headerText.split("|").map((s) => s.trim()).find((s) => /\.(vercel\.app|com|io|dev|me)\b/i.test(s) && !/@|linkedin|github/i.test(s));
  const loc = headerText.split("|").map((s) => s.trim()).find((s) => /,/.test(s) && !/@|\d{3}/.test(s));
  const [city, state, country] = (loc ?? "").split(",").map((s) => s.trim());

  // Work: "<Role> <Start - End>" then "<Company>" then bullets.
  const work: ResumeData["workExperience"] = [];
  for (const line of sections.work) {
    const range = line.match(RANGE);
    if (range && !BULLET.test(line)) {
      work.push({ role: line.slice(0, range.index).trim(), company: "", startDate: range[1], endDate: range[2], responsibilities: [] });
      continue;
    }
    const job = work[work.length - 1];
    if (!job) continue;
    if (!job.company && !BULLET.test(line)) {
      job.company = line.trim();
      continue;
    }
    job.responsibilities.push(line);
  }
  for (const job of work) job.responsibilities = bullets(job.responsibilities);
  if (!work.length || work.some((w) => !w.company || !w.role)) return null;

  const skillCategories = bullets(
    sections.skills.reduce<string[]>((acc, l) => {
      if (/^[A-Za-z/&\- ]{2,30}:/.test(l.trim())) acc.push(`• ${l.trim()}`);
      else acc.push(l);
      return acc;
    }, []),
  )
    .map((entry, order) => {
      const [label, rest] = entry.includes(":") ? [entry.slice(0, entry.indexOf(":")), entry.slice(entry.indexOf(":") + 1)] : ["Skills", entry];
      const skills = rest.split(/,(?![^()]*\))|;/).map((s) => s.trim()).filter(Boolean);
      return { name: label.trim(), order, skills };
    })
    .filter((c) => c.skills.length);

  const education: ResumeData["education"] = [];
  let school = "";
  for (const line of sections.education) {
    const range = line.match(RANGE);
    if (range || /\b(master|bachelor|b\.?tech|b\.?s\.?|m\.?s\.?|ph\.?d|degree|associate)\b/i.test(line)) {
      const body = (range ? line.slice(0, range.index) : line).trim();
      const [degree, major] = body.split(/,\s*/);
      education.push({ university: school, degree: degree.trim(), major: major?.trim(), startDate: range?.[1], endDate: range?.[2] });
    } else school = line.trim();
  }

  const projects: ResumeData["projects"] = [];
  for (const line of sections.projects) {
    const last = projects[projects.length - 1];
    const titleLike = !BULLET.test(line) && (!last || (/\([^)]*\)\s*$/.test(line) && line.trim().length < 120));
    if (!titleLike && last && !BULLET.test(line)) {
      if (last.details.length) last.details[last.details.length - 1] += ` ${line.trim()}`;
      else last.title += ` ${line.trim()}`;
      continue;
    }
    if (titleLike) {
      const tech = line.match(/\(([^)]+)\)\s*$/)?.[1];
      projects.push({ title: line.trim(), details: [], technologies: tech ? tech.split(",").map((s) => s.trim()) : undefined });
    } else if (last) last.details.push(line.replace(BULLET, "").trim());
  }

  const certifications = bullets(sections.certs).map((c) => {
    const [n, org] = c.split(/\s+-\s+(?=[^-]+$)/);
    return { name: n.trim(), issuingOrganization: org?.trim() };
  });

  return {
    personalInformation: {
      firstName: nameParts[0] ?? "",
      lastName: nameParts.slice(1).join(" "),
      title: work[0]?.role,
      email,
      phone,
      city,
      state,
      country,
      linkedinUrl: linkedin ? `https://${linkedin}` : undefined,
      githubUrl: github ? `https://${github}` : undefined,
      website: site ? (site.startsWith("http") ? site : `https://${site}`) : undefined,
      summary: sections.summary.join(" ").replace(/\s+/g, " ").trim() || undefined,
    },
    education,
    skillCategories,
    workExperience: work,
    projects,
    certifications,
  };
}

/** Checks a (tailored) resume before it is uploaded: every section still present, no placeholders, facts unchanged. */
export function validateTailored(base: ResumeData, tailored: ResumeData): string | null {
  if (!tailored.personalInformation?.firstName) return "name missing";
  const contact = (r: ResumeData) => {
    const p = r.personalInformation;
    return [p.firstName, p.lastName, p.email, p.phone, p.city, p.state, p.country, p.linkedinUrl, p.githubUrl, p.website].join("|");
  };
  if (contact(base) !== contact(tailored)) return "contact info changed";
  if (tailored.workExperience.length !== base.workExperience.length) return "work history changed";
  const facts = (r: ResumeData) => r.workExperience.map((w) => `${w.company}|${w.role}|${w.startDate}|${w.endDate}`).sort().join("\n");
  if (facts(base) !== facts(tailored)) return "employers/titles/dates changed";
  const edu = (r: ResumeData) => r.education.map((e) => `${e.university}|${e.degree}|${e.endDate}`).sort().join("\n");
  if (edu(base) !== edu(tailored)) return "education changed";
  if (tailored.workExperience.some((w) => !w.responsibilities.length)) return "empty job";
  if (!tailored.skillCategories.length) return "skills missing";
  const all = JSON.stringify(tailored);
  if (/\{\{|\[(insert|your|company name)|lorem ipsum|TODO|XX+%/i.test(all)) return "placeholder text";
  return null;
}
