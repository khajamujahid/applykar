// Pruned interactive snapshot of the visible page for the LLM form agent (runs in the page; plain JS, no imports).
// Tags each control with data-ak="<n>" and returns { url, title, headings, errors, steps, nodes }.
// Strips scripts/SVG/styling: only inputs, selects, textareas, buttons and ARIA widgets with their labels.
const clean = (v) => String(v ?? "").replace(/SVGs not supported by this browser\.?/gi, " ").replace(/\s+/g, " ").trim();
const cut = (v, n) => { const t = clean(v); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const visible = (el) => {
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) {
    // Custom-styled radios/checkboxes hide the native input; keep it when its label is shown.
    const lab = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : el.closest("label");
    if (!(lab && /^(radio|checkbox|file)$/.test(el.type || ""))) return false;
    const lr = lab.getBoundingClientRect();
    if (lr.width < 2 || lr.height < 2) return false;
  }
  const st = getComputedStyle(el);
  if (st.visibility === "hidden" || st.display === "none") return false;
  if (el.closest("[aria-hidden='true']") && !/^(radio|checkbox|file)$/.test(el.type || "")) return false;
  return true;
};
const byId = (ids) => (ids || "").split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ");
const labelOf = (el) => {
  const parts = [];
  if (el.getAttribute("aria-label")) parts.push(el.getAttribute("aria-label"));
  if (el.getAttribute("aria-labelledby")) parts.push(byId(el.getAttribute("aria-labelledby")));
  if (el.id) { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) parts.push(l.textContent); }
  if (!parts.length) { const l = el.closest("label"); if (l) parts.push(l.textContent); }
  if (!parts.length && el.placeholder) parts.push(el.placeholder);
  if (!parts.length && el.name) parts.push(el.name.replace(/[_\-[\]]+/g, " "));
  return cut(parts.join(" "), 160);
};
const questionOf = (el) => {
  // The group question for radios/checkboxes (fieldset legend, role=radiogroup label, nearest heading-like text).
  const fs = el.closest("fieldset");
  if (fs) { const lg = fs.querySelector("legend"); if (lg) return cut(lg.textContent, 200); }
  const g = el.closest("[role='radiogroup'], [role='group']");
  if (g) { const t = g.getAttribute("aria-label") || byId(g.getAttribute("aria-labelledby")); if (clean(t)) return cut(t, 200); }
  let p = el.parentElement;
  for (let i = 0; p && i < 5; i += 1, p = p.parentElement) {
    const lab = p.querySelector(":scope > label, :scope > legend, :scope > p, :scope > div > label, :scope > span");
    if (lab && !lab.contains(el) && clean(lab.textContent).length > 3) return cut(lab.textContent, 200);
  }
  return "";
};
const required = (el) => el.required || el.getAttribute("aria-required") === "true" || !!el.closest("[aria-required='true']") || /[*✱]|\(required\)/i.test(labelOf(el) + " " + questionOf(el));
const SEL = "input:not([type='hidden']), textarea, select, button, a[role='button'], [role='button'], [role='combobox'], [role='radio'], [role='checkbox'], [role='switch'], a[href]";
let n = 0;
const nodes = [];
for (const el of document.querySelectorAll(SEL)) {
  if (nodes.length >= 140) break;
  if (el.disabled || !visible(el)) continue;
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute("type") || "").toLowerCase();
  const role = el.getAttribute("role") || "";
  const text = cut(el.innerText || el.value || "", 80);
  if (tag === "a" && !role) {
    // Links only when they look like a step control (Apply / Next / Continue).
    if (!/^(apply|apply now|apply for this (job|position)|next|continue|start application|i'?m interested)$/i.test(text)) continue;
  }
  if ((tag === "button" || role === "button" || type === "submit" || type === "button") && !text && !el.getAttribute("aria-label")) continue;
  if (/^(search|q)$/i.test(el.name || "") || /cookie|newsletter|subscribe/i.test(labelOf(el))) continue;
  const id = el.getAttribute("data-ak") || String(n++);
  el.setAttribute("data-ak", id);
  const node = { id, tag, type: type || undefined, role: role || undefined, label: labelOf(el) || undefined };
  if (/^(radio|checkbox)$/.test(type) || /^(radio|checkbox|switch)$/.test(role)) {
    node.question = questionOf(el) || undefined;
    node.checked = el.checked || el.getAttribute("aria-checked") === "true";
  } else if (tag === "select") {
    node.options = [...el.options].map((o) => cut(o.textContent, 60)).filter(Boolean).slice(0, 40);
    node.value = cut(el.options[el.selectedIndex]?.textContent || "", 60);
  } else if (tag === "input" || tag === "textarea" || role === "combobox") {
    node.value = type === "password" ? (el.value ? "(set)" : "") : type === "file" ? (el.files && el.files.length ? el.files[0].name : "") : cut(el.value || el.innerText || "", 80);
    if (!node.label) node.label = questionOf(el) || undefined;
  } else {
    node.text = text || cut(el.getAttribute("aria-label"), 80);
  }
  if (tag !== "button" && role !== "button" && tag !== "a" && required(el)) node.required = true;
  if (el.getAttribute("aria-invalid") === "true") node.invalid = true;
  nodes.push(node);
}
const errors = new Set();
document.querySelectorAll("[role='alert'], [aria-live='assertive'], .error, .error-message, [class*='error' i], [class*='invalid' i]").forEach((el) => {
  const t = clean(el.innerText || "");
  if (t && t.length < 160 && el.offsetParent) errors.add(t);
});
const body = clean(document.body ? document.body.innerText : "");
const headings = [...document.querySelectorAll("h1, h2, h3, legend, [role='heading']")].map((h) => cut(h.textContent, 80)).filter(Boolean).slice(0, 8);
const steps = (body.match(/\b(?:page|step)\s+\d+\s+of\s+\d+\b/gi) || []).slice(0, 2);
return { url: location.href, title: cut(document.title, 100), headings, errors: [...errors].slice(0, 6), steps, nodes, text: body.slice(0, 1200) };
