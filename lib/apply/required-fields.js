// Runs in the page (loaded as a Function body, like read-questions.js, so bundler helpers never leak in).
// Returns labels of visible required controls that are still empty: text, select, react-select combobox, radio group, checkbox.
const out = [];
const seenRadio = new Set();
const clean = (t) => String(t || "").replace(/\s+/g, " ").trim();
const shown = (el) => {
  if (el.closest("[hidden], [aria-hidden='true']") && !el.closest("[class*='select']")) return false;
  const st = getComputedStyle(el);
  if (st.display === "none" || st.visibility === "hidden") return false;
  const r = el.getBoundingClientRect();
  // react-select required dummies are opacity 0 but laid out; real hidden inputs are 0x0.
  return r.width > 0 && r.height > 0;
};
const labelOf = (el) => {
  const fromLabels = el.labels && el.labels.length ? clean(el.labels[0].textContent) : "";
  if (fromLabels) return fromLabels;
  const by = el.getAttribute("aria-labelledby");
  if (by) {
    const t = clean(by.split(/\s+/).map((id) => (document.getElementById(id) || {}).textContent || "").join(" "));
    if (t) return t;
  }
  if (el.getAttribute("aria-label")) return clean(el.getAttribute("aria-label"));
  const fs = el.closest("fieldset") && el.closest("fieldset").querySelector("legend");
  if (fs && clean(fs.textContent)) return clean(fs.textContent);
  let node = el.parentElement;
  for (let i = 0; node && i < 6; i++, node = node.parentElement) {
    const lab = node.querySelector("label, legend, [class*='label' i]");
    if (lab && /[a-z0-9]/i.test(lab.textContent || "")) return clean(lab.textContent);
  }
  node = el.parentElement;
  for (let i = 0; node && i < 4; i++, node = node.parentElement) {
    const line = String(node.innerText || "").split("\n").map(clean).find((t) => /[a-z]{3}/i.test(t));
    if (line) return line;
  }
  return clean(el.getAttribute("name") || el.id || el.getAttribute("placeholder"));
};
const OPTION_RE = /^(yes|no|n\/a|none|other|i agree|agree|i accept|accept|confirm|i confirm)\*?$/i;
// A lone "Yes" / "I agree" control: report the question text above it.
const aboveIfOption = (el, own) => {
  if (!OPTION_RE.test(own)) return own;
  let node = el.parentElement;
  for (let i = 0; node && i < 6; i++, node = node.parentElement) {
    const line = String(node.innerText || "").split("\n").map(clean).find((t) => /[a-z]{3}/i.test(t) && !OPTION_RE.test(t));
    if (line) return line;
  }
  return own;
};
// A radio group's question, not one option's "Yes".
const groupLabel = (el) => {
  let node = el.parentElement;
  for (let i = 0; node && i < 7; i++, node = node.parentElement) {
    if (el.name && node.querySelectorAll(`input[name="${CSS.escape(el.name)}"]`).length > 1) {
      const fs = node.closest("fieldset") && node.closest("fieldset").querySelector("legend");
      if (fs && /[a-z]{3}/i.test(fs.textContent || "")) return clean(fs.textContent);
      const line = String(node.innerText || "").split("\n").map(clean).find((t) => /[a-z]{3}/i.test(t) && !/^(yes|no|n\/a|none|other)$/i.test(t));
      if (line) return line;
    }
  }
  return aboveIfOption(el, labelOf(el));
};
for (const el of Array.from(document.querySelectorAll("input, select, textarea"))) {
  const required = el.required || el.getAttribute("aria-required") === "true";
  if (!required || el.disabled) continue;
  const type = String(el.type || "").toLowerCase();
  if (["hidden", "submit", "button", "file", "password", "search"].includes(type)) continue;
  if (/captcha|recaptcha|g-recaptcha|h-captcha/i.test(`${el.name} ${el.id} ${el.className}`)) continue;
  if (el.getAttribute("role") === "combobox") {
    let node = el.parentElement;
    let chosen = false, dummy = false, box = el;
    for (let i = 0; node && i < 6 && !chosen && !dummy; i++, node = node.parentElement) {
      box = node;
      const v = node.querySelector("[class*='single-value' i], [class*='singleValue' i], [class*='multi-value' i], [class*='multiValue' i]");
      if (v && clean(v.textContent)) chosen = true;
      else if (node.querySelector("input[required]:not([role='combobox'])")) dummy = true;
    }
    if (chosen || dummy || clean(el.value)) continue; // react-select's own required dummy reports it
    if (!shown(box)) continue;
    out.push(labelOf(el));
    continue;
  }
  if (!shown(el)) continue;
  if (type === "radio") {
    const key = el.name || labelOf(el);
    if (seenRadio.has(key)) continue;
    seenRadio.add(key);
    const group = el.name ? Array.from(document.getElementsByName(el.name)) : [el];
    if (!group.some((r) => r.checked)) out.push(groupLabel(el));
    continue;
  }
  if (type === "checkbox") {
    if (!el.checked) {
      const group = el.name ? Array.from(document.querySelectorAll(`input[type='checkbox'][name="${CSS.escape(el.name)}"]`)) : [el];
      if (!group.some((c) => c.checked)) {
        out.push(aboveIfOption(el, labelOf(el)));
      }
    }
    continue;
  }
  if (el.tagName === "SELECT") {
    const opt = el.selectedOptions[0];
    if (!el.value || !opt || (/^(select|choose|please select|--)/i.test(clean(opt.textContent)) && !clean(opt.value))) out.push(labelOf(el));
    continue;
  }
  if (!clean(el.value)) {
    let combo = null;
    for (let n = el.parentElement, i = 0; n && i < 4 && !combo; i++, n = n.parentElement) combo = n.querySelector("[role='combobox']");
    out.push(combo ? labelOf(combo) : labelOf(el));
  }
}
return Array.from(new Set(out.map((l) => l.slice(0, 120)).filter(Boolean)));
