/**
 * Renders a resume as HTML matching Khaja's resume template (resume-format-template.pdf, measured with pdfminer):
 * US Letter, 0.5in margins all round, Carlito (embedded). Name 18.5pt bold centred; one contact line 9pt centred,
 * " | " separated, links underlined; section headings 11pt bold small caps with a 0.75pt rule; body 10.5pt on 13.5pt
 * leading; job title bold left + dates right, company italic on the next line; "•" bullets with a hanging indent.
 * Order: Professional Summary, Work Experience, Skills, Education, Projects, Certifications & Achievements.
 */
import type { ResumeData } from "@/lib/resume/types";
import { CARLITO } from "@/lib/resume/fonts-carlito";

const esc = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function bare(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
}

function phone(value: string): string {
  const digits = value.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : value;
}

function dates(start?: string, end?: string): string {
  if (!start && !end) return "";
  if (!start) return esc(end ?? "");
  return `${esc(start)} - ${esc(end || "Present")}`;
}

export type RenderOptions = { highlight?: string[]; screen?: boolean };

function highlighter(words: string[] | undefined): (html: string) => string {
  const list = (words ?? []).filter((w) => w.length >= 2).sort((a, b) => b.length - a.length);
  if (!list.length) return (html) => html;
  const pattern = new RegExp(
    `(?<![A-Za-z0-9])(${list.map((w) => esc(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![A-Za-z0-9])`,
    "gi",
  );
  return (html) => html.replace(pattern, "<mark>$1</mark>");
}

export function renderResumeHtml(resume: ResumeData, options: RenderOptions = {}): string {
  const mark = highlighter(options.highlight);
  const text = (value: string) => mark(esc(value));
  const p = resume.personalInformation;
  const hidden = new Set((resume.hiddenSections ?? []).map((s) => s.toLowerCase()));
  const name = [p.firstName, p.lastName].filter(Boolean).join(" ");
  const location = [p.city, p.state, p.country].filter(Boolean).join(", ");
  const contact: string[] = [];
  if (location) contact.push(esc(location));
  if (p.email) contact.push(`<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>`);
  if (p.phone) contact.push(`<a href="tel:${esc(p.phone)}">${esc(phone(p.phone))}</a>`);
  for (const url of [p.githubUrl, p.linkedinUrl, p.website]) if (url) contact.push(`<a href="${esc(url)}">${esc(bare(url))}</a>`);

  const sections: string[] = [];
  const summary = (p.summary ?? "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (summary.length && !hidden.has("summary"))
    sections.push(section("Professional Summary", summary.map((line) => `<p class="item">${text(line)}</p>`).join("")));
  if (resume.workExperience.length && !hidden.has("experience"))
    sections.push(
      section(
        "Work Experience",
        resume.workExperience
          .map(
            (w) =>
              `<div class="entry"><div class="row"><b>${esc(w.role)}</b><span>${dates(w.startDate, w.endDate)}</span></div><div class="co"><i>${esc(w.company)}</i></div>` +
              bullets(w.responsibilities, text) +
              `</div>`,
          )
          .join(""),
      ),
    );
  if (resume.skillCategories.length && !hidden.has("skills"))
    sections.push(
      section(
        "Skills",
        [...resume.skillCategories]
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
          .map((c) => `<p class="skill"><b>${esc(c.name)}:</b> ${text(c.skills.join(", "))}</p>`)
          .join(""),
      ),
    );
  if (resume.education.length && !hidden.has("education"))
    sections.push(
      section(
        "Education",
        resume.education
          .map(
            (e) =>
              `<div class="entry"><div><b>${esc(e.university)}</b></div>` +
              `<div class="row"><i>${esc(e.degree)}${e.major ? `, ${esc(e.major)}` : ""}</i><i>${dates(e.startDate, e.endDate)}</i></div></div>`,
          )
          .join(""),
      ),
    );
  if (resume.projects.length && !hidden.has("projects"))
    sections.push(
      section(
        "Projects",
        resume.projects
          .map((pr) => {
            const link = pr.githubUrl || pr.liveUrl;
            const title = pr.liveUrl ? `<a href="${esc(pr.liveUrl)}"><b>${esc(pr.title)}</b></a>` : `<b>${esc(pr.title)}</b>`;
            const head = link ? `<span>${title} | <a href="${esc(link)}">${esc(bare(link))}</a></span>` : `<span>${title}</span>`;
            return `<div class="entry"><div class="row">${head}<span>${dates(pr.startDate, pr.endDate)}</span></div>${bullets(pr.details, text)}</div>`;
          })
          .join(""),
      ),
    );
  if (resume.certifications.length && !hidden.has("certifications"))
    sections.push(
      section(
        "Certifications & Achievements",
        bullets(
          resume.certifications.map((c) => (c.issuingOrganization ? `${c.name} - ${c.issuingOrganization}` : c.name)),
          esc,
        ),
      ),
    );

  return `<!doctype html><html><head><meta charset="utf-8"><title>Resume - ${esc(name)}</title><style>${FONT_FACES}${CSS}${
    options.screen ? SCREEN_CSS : ""
  }</style></head><body><main class="page">
<header><h1>${esc(name)}</h1><div class="contact">${contact
    .map((item, i) => `<span class="ci">${item}${i < contact.length - 1 ? '<span class="sep"> |</span>' : ""}</span>`)
    .join(" ")}</div></header>
${sections.join("\n")}
</main></body></html>`;
}

function section(title: string, body: string): string {
  return `<section class="${title === "Education" ? "edu" : title.startsWith("Certifications") ? "certs" : title === "Projects" ? "proj" : ""}"><h2>${smallCapsTitle(title)}</h2>${body}</section>`;
}

function bullets(items: string[], text: (value: string) => string): string {
  const list = items.map((item) => item.trim()).filter(Boolean);
  return list.length ? `<ul>${list.map((item) => `<li>${text(item)}</li>`).join("")}</ul>` : "";
}

/**
 * Chromium's synthesized small caps leave a gap after a wide capital ("W"), so PDF text extraction reads
 * "W ork Experience". Tightening only the spacing after each word's first letter keeps the template look and gives
 * ATS parsers clean words.
 */
function smallCapsTitle(title: string): string {
  return title
    .split(" ")
    .map((word) => (word.length > 1 ? `<span class="ini">${esc(word[0]!)}</span>${esc(word.slice(1))}` : esc(word)))
    .join(" ");
}

const FONT_FACES = ["Regular", "Bold", "Italic"]
  .map((style) => `@font-face{font-family:"Carlito";src:url(data:font/ttf;base64,${CARLITO[style]}) format("truetype");font-weight:${style === "Bold" ? 700 : 400};font-style:${style === "Italic" ? "italic" : "normal"};}`)
  .join("");

const CSS = `
@page { size: Letter; margin: 0.5in; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: "Carlito", Calibri, sans-serif; font-size: 10.5pt; line-height: 13.5pt; color: #000; background: #fff; }
a { color: #000; text-decoration: underline; text-decoration-thickness: 0.7pt; text-underline-offset: 1.5pt; }
header { text-align: center; margin-bottom: -4.6pt; }
h1 { font-size: 18.5pt; line-height: 16pt; font-weight: 700; margin-bottom: 6.1pt; }
.contact { font-size: 9pt; line-height: 13.5pt; padding: 0 30pt; }
.contact .ci { white-space: nowrap; }
section { margin-top: 10.5pt; }
h2 { font-size: 11pt; line-height: 12pt; font-weight: 700; font-variant: small-caps; font-kerning: none; padding-bottom: 3pt; border-bottom: 0.75pt solid #000; margin-bottom: 7pt; }
h2 .ini { letter-spacing: -0.4pt; }
p.skill { margin-bottom: 2pt; }
.entry + .entry { margin-top: 5pt; }
h2 + .entry { margin-top: -0.8pt; }
h2 { break-after: avoid; }
section.edu .entry, section.proj .entry, li { break-inside: avoid; }
.row, .co { break-after: avoid; }
.entry ul { margin-top: -0.3pt; }
section.certs li { margin-bottom: 0; }
.row { display: flex; justify-content: space-between; gap: 12pt; }
.row > :last-child { white-space: nowrap; }
ul { list-style: none; }
li { position: relative; padding-left: 12.7pt; margin-bottom: 2.2pt; }
li::before { content: "\\2022"; position: absolute; left: 5pt; top: 0; font-family: "Liberation Sans", Arial, sans-serif; font-weight: 700; }
mark { background: transparent; color: inherit; }
`;

/** In-app preview: page-like card and visible keyword highlights. */
const SCREEN_CSS = `
body { background: transparent; }
.page { width: 8.5in; min-height: 11in; padding: 0.5in; margin: 0 auto; background: #fff; }
mark { background: #ede9fe; color: #3b1fa8; border-radius: 2px; padding: 0 1px; }
`;
