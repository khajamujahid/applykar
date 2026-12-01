// Runs in the page (loaded as a Function body, like read-questions.js, so bundler helpers never leak in).
// Labels of visible required controls that are still empty. "Required" = required / aria-required attribute, or an
// asterisk / "(required)" on the field's label or question. Covers text, select, react-select and autocomplete
// comboboxes, radio groups, checkbox groups ("select all that apply"), single checkboxes and file inputs.
const out = [];
const debug = arguments[0] === true;
const why = [];
const flag = (label, el, rule) => { out.push(label); if (debug) why.push(`${clean(label).slice(0, 40)} <- ${el.tagName} type=${el.type} name=${el.name} id=${el.id} val=${JSON.stringify(String(el.value || '').slice(0, 30))} ${rule}`); };
const clean = (t) => String(t || "").replace(/SVGs not supported by this browser\.?/gi, " ").replace(/\s+/g, " ").trim();
const visible = (el) => {
  if (!el || !el.getBoundingClientRect) return false;
  const st = getComputedStyle(el);
  if (st.display === "none" || st.visibility === "hidden") return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};
// react-select required dummies sit inside aria-hidden wrappers but are laid out; custom checkboxes hide the input.
const shown = (el) => {
  if (el.closest("[hidden]")) return false;
  if (visible(el)) return true;
  const lab = el.labels && el.labels[0];
  if ((el.type === "checkbox" || el.type === "radio") && (visible(lab) || visible(el.parentElement))) return true;
  return false;
};
const OPTION_RE = /^(yes|no|n\/a|none|none of these|none of the above|other|i agree|agree|i accept|accept|confirm|i confirm)\*?$/i;
const starText = (t) => /[*✱]/.test(t) || /\(required\)|\brequired$/i.test(clean(t));
const firstLine = (node) => String((node && node.innerText) || "").split("\n").map(clean).find((t) => /[a-z0-9]/i.test(t)) || "";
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
    const lab = node.querySelector("label, legend, h3, h4, [class*='label' i]");
    if (lab && /[a-z0-9]/i.test(lab.textContent || "")) return clean(lab.textContent);
  }
  node = el.parentElement;
  for (let i = 0; node && i < 4; i++, node = node.parentElement) {
    const line = String(node.innerText || "").split("\n").map(clean).find((t) => /[a-z]{3}/i.test(t));
    if (line) return line;
  }
  return clean(el.getAttribute("name") || el.id || el.getAttribute("placeholder"));
};
// The control's own label only (never a neighbour's), for deciding whether it is required.
const ownLabel = (el) => {
  const fromLabels = el.labels && el.labels.length ? clean(el.labels[0].textContent) : "";
  if (fromLabels) return fromLabels;
  const by = el.getAttribute("aria-labelledby");
  if (by) return clean(by.split(/\s+/).map((id) => (document.getElementById(id) || {}).textContent || "").join(" "));
  return clean(el.getAttribute("aria-label") || "");
};
const wrapOf = (el) => el.closest(".form-group, [data-field-path], [class*='field' i], [class*='question' i], [data-automation-id^='formField'], fieldset, [role='group'], [role='radiogroup']");
// CSS-drawn required marks (Ashby: label class "_required_…" with an ::after asterisk, #61-#63).
const styledStar = (node) => !!node && [node, ...node.querySelectorAll("*")].slice(0, 40).some((n) => ["::before", "::after"].some((ps) => /[*✱]/.test(getComputedStyle(n, ps).content || "")));
const qLabel = (w) => {
  if (!w) return null;
  for (const l of w.querySelectorAll("label, legend")) {
    const f = l.getAttribute("for");
    const target = f ? document.getElementById(f) : null;
    if ((target && /^(radio|checkbox)$/.test(target.type || "")) || l.querySelector("input[type='radio'], input[type='checkbox']")) continue;
    if (/[a-z0-9]/i.test(l.textContent || "")) return l;
  }
  return null;
};
const reqMark = (el) => !!el && ((/(^|[\s_-])required/i.test(String(el.className || "")) && !/not-required|optional/i.test(String(el.className || ""))) || starText(el.textContent || "") || styledStar(el));
const markedRequired = (el) => {
  if (el.required || el.getAttribute("aria-required") === "true") return true;
  if (el.closest("[aria-required='true']")) return true;
  if (starText(ownLabel(el))) return true;
  const w = wrapOf(el);
  // Only the field's own wrapper: a block that holds other fields would borrow their asterisk.
  if (!w || w.querySelectorAll("input:not([type='hidden']):not([type='checkbox']):not([type='radio']), select, textarea").length > 1) return false;
  return starText(firstLine(w)) || reqMark(qLabel(w));
};
const boxes = (node, type) => Array.from(node.querySelectorAll(`input[type='${type}']`));
// The question for a group of options: legend, or the first line above the options that is not itself an option.
const groupQuestion = (container, members) => {
  const fs = container.closest("fieldset");
  const legend = fs && fs.querySelector("legend");
  if (legend && /[a-z]{3}/i.test(legend.textContent || "")) return clean(legend.textContent);
  const optionTexts = new Set(members.map((m) => clean((m.labels && m.labels[0] && m.labels[0].textContent) || (m.parentElement && m.parentElement.textContent) || "")));
  let node = container;
  for (let i = 0; node && i < 4; i++, node = node.parentElement) {
    const line = String(node.innerText || "").split("\n").map(clean).find((t) => /[a-z]{3}/i.test(t) && !OPTION_RE.test(t) && !optionTexts.has(t));
    if (line) return line;
  }
  return labelOf(members[0]);
};
const aboveIfOption = (el, own) => {
  if (!OPTION_RE.test(own)) return own;
  let node = el.parentElement;
  for (let i = 0; node && i < 6; i++, node = node.parentElement) {
    const line = String(node.innerText || "").split("\n").map(clean).find((t) => /[a-z]{3}/i.test(t) && !OPTION_RE.test(t));
    if (line) return line;
  }
  return own;
};

// Radio and checkbox groups.
const done = new Set();
for (const type of ["radio", "checkbox"]) {
  for (const el of boxes(document, type)) {
    if (done.has(el) || el.disabled || !shown(el)) continue;
    // The hidden box behind a Yes/No button group is checked through its buttons (below).
    if (el.parentElement && el.parentElement.querySelector(":scope > button[aria-pressed]")) continue;
    let members = el.name ? Array.from(document.getElementsByName(el.name)).filter((m) => m.type === type) : [el];
    let container = null;
    if (members.length <= 1) {
      // Lists that give every option its own name (Workable, Breezy): the nearest block holding several options.
      let node = el.parentElement;
      for (let i = 0; node && i < 5; i++, node = node.parentElement) {
        const inner = boxes(node, type);
        if (inner.length > 1) { members = inner; container = node; break; }
        if (node.querySelector("input:not([type='checkbox']):not([type='radio']):not([type='hidden']), textarea, select")) break;
      }
    }
    members.forEach((m) => done.add(m));
    if (!container) {
      container = members.length > 1 ? members[0].parentElement : el.parentElement;
      while (container && members.some((m) => !container.contains(m))) container = container.parentElement;
      container = container || el.parentElement;
    }
    const question = members.length > 1 ? groupQuestion(container, members) : aboveIfOption(el, labelOf(el));
    const required = members.length > 1
      ? members.some((m) => m.required || m.getAttribute("aria-required") === "true") || Boolean(container.closest("[aria-required='true']")) || starText(question) || reqMark(qLabel(members[0].closest("fieldset, [data-field-path]")))
      : markedRequired(el);
    if (!required) continue;
    if (members.some((m) => m.checked || (m.closest("[role='checkbox'], [role='radio']") || {}).getAttribute?.("aria-checked") === "true")) continue;
    flag(question, el, 'group');
  }
}
// Question text in the block above a control (Rippling custom questions); its asterisk may be CSS ::after.
const PLACEHOLDER = /^(select|select one|select an option|select\.\.\.|choose|choose one|choose an option|please select|search|start typing\.*|type here\.*|--+)$/i;
const cssStar = (node) => [node, ...node.querySelectorAll("*")].slice(0, 40).some((n) => ["::before", "::after"].some((ps) => /[*✱]/.test(getComputedStyle(n, ps).content || "")));
const questionAbove = (el) => {
  for (let n = el, i = 0; n && n !== document.body && i < 7; i++, n = n.parentElement) {
    let sib = n.previousElementSibling;
    for (let j = 0; sib && j < 2; j++, sib = sib.previousElementSibling) {
      if (sib.querySelector("input:not([type='hidden']), textarea, select, [role='combobox'], [role='radiogroup']")) break;
      const text = String(sib.innerText || "").split("\n").map(clean).find((t) => /[a-z]{3}/i.test(t) && !PLACEHOLDER.test(t));
      if (text) return { text, star: starText(sib.innerText || "") || cssStar(sib) };
    }
  }
  return { text: "", star: false };
};
// Custom ARIA checkbox/radio groups without native inputs.
for (const group of Array.from(document.querySelectorAll("[role='radiogroup'], [role='group']"))) {
  if (!visible(group) || group.querySelector("input[type='radio'], input[type='checkbox']")) continue;
  const items = Array.from(group.querySelectorAll("[role='radio'], [role='checkbox']"));
  if (!items.length) continue;
  const above = questionAbove(group);
  const q = clean(group.getAttribute("aria-label") || (group.getAttribute("aria-labelledby") && (document.getElementById(group.getAttribute("aria-labelledby")) || {}).textContent) || above.text || firstLine(group));
  const req = group.getAttribute("aria-required") === "true" || Boolean(group.closest("[aria-required='true']")) || starText(q) || above.star;
  if (req && !items.some((i) => i.getAttribute("aria-checked") === "true")) flag(q, group, 'aria-group');
}
// Yes/No (or scale) button groups: <button aria-pressed> options (Ashby, #61). Empty until one is pressed.
for (const box of Array.from(document.querySelectorAll("body *"))) {
  const buttons = Array.from(box.children).filter((c) => c.tagName === "BUTTON" && c.hasAttribute("aria-pressed"));
  if (buttons.length < 2 || !visible(box)) continue;
  const w = box.closest("[data-field-path], fieldset, .form-group, [class*='field' i], [class*='question' i]") || box.parentElement;
  const lab = qLabel(w);
  const q = clean((lab && lab.textContent) || firstLine(w));
  if (!(reqMark(lab) || starText(q))) continue;
  if (!buttons.some((b) => b.getAttribute("aria-pressed") === "true")) flag(q, box, 'button-group');
}
// Custom dropdowns that are not inputs (div role=combobox, listbox buttons): empty while they show a placeholder.
for (const el of Array.from(document.querySelectorAll("[role='combobox']:not(input):not(select):not(textarea), button[aria-haspopup='listbox']"))) {
  if (!visible(el) || el.querySelector("input")) continue;
  let near = el.parentElement, hasSelect = false;
  for (let i = 0; near && i < 3 && !hasSelect; i++, near = near.parentElement) hasSelect = Boolean(near.querySelector("select, input:not([type='hidden']):not([type='checkbox']):not([type='radio']), textarea"));
  if (hasSelect) continue; // a styled picker over a <select>: the <select> is checked below
  const above = questionAbove(el);
  const aria = clean(el.getAttribute("aria-label") || "");
  const q = ownLabel(el) && !PLACEHOLDER.test(ownLabel(el)) ? ownLabel(el) : above.text || (PLACEHOLDER.test(aria) ? "" : aria) || labelOf(el);
  const req = el.getAttribute("aria-required") === "true" || Boolean(el.closest("[aria-required='true']")) || starText(q) || above.star;
  if (!req) continue;
  const shownText = clean(el.innerText || "");
  if (!shownText || PLACEHOLDER.test(shownText)) flag(q, el, 'custom-dropdown');
}

for (const el of Array.from(document.querySelectorAll("input, select, textarea"))) {
  const type = String(el.type || "").toLowerCase();
  if (["hidden", "submit", "button", "password", "search", "image", "radio", "checkbox", "reset"].includes(type)) continue;
  if (el.disabled || el.readOnly && type !== "text") continue;
  if (/captcha|recaptcha|g-recaptcha|h-captcha/i.test(`${el.name} ${el.id} ${el.className}`)) continue;
  if (/^(hp_|honeypot)/i.test(el.name || el.id || "") || el.getAttribute("autocomplete") === "off" && el.tabIndex === -1 && !el.required) continue;
  if (!markedRequired(el)) continue;
  const label = labelOf(el);
  if (type === "file") {
    if (!visible(el) && !visible(el.parentElement)) continue;
    const nearby = clean((el.closest("div, fieldset, label") || {}).innerText || "");
    if ((el.files && el.files.length) || /\.(pdf|docx?|txt)\b|uploaded|attached|selected file|remove file/i.test(nearby)) continue;
    flag(label || "Resume", el, 'file');
    continue;
  }
  const combo = el.getAttribute("role") === "combobox" || el.hasAttribute("aria-autocomplete") || el.getAttribute("aria-haspopup") === "listbox";
  if (combo) {
    // Custom select / autocomplete: filled when a nearby ancestor shows a chosen value.
    let node = el.parentElement;
    let chosen = false, dummy = false, box = el;
    for (let i = 0; node && i < 6 && !chosen && !dummy; i++, node = node.parentElement) {
      box = node;
      const v = node.querySelector("[class*='single-value' i], [class*='singleValue' i], [class*='multi-value' i], [class*='multiValue' i], [class*='selected-value' i]");
      if (v && clean(v.textContent) && !PLACEHOLDER.test(clean(v.textContent)) && !/^(select|choose)/i.test(clean(v.textContent))) chosen = true;
      else if (node.querySelector("input[required]:not([role='combobox']):not([type='checkbox']):not([type='radio'])")) dummy = true;
    }
    if (chosen || dummy) continue; // react-select's own required dummy reports it
    if (clean(el.value) && !/^(select|choose)/i.test(clean(el.value))) continue;
    if (!visible(box) && !visible(el)) continue;
    flag(label, el, 'combo');
    continue;
  }
  if (!shown(el)) {
    // react-select required dummy: opacity 0 but laid out.
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0 && el.required)) continue;
  }
  if (el.tagName === "SELECT") {
    const opt = el.selectedOptions[0];
    const t = clean(opt && opt.textContent);
    if (!el.value || !opt || /^(select|choose|please select|select one|--)/i.test(t) && !clean(opt.value)) flag(label, el, 'select');
    continue;
  }
  const v = clean(el.value);
  if (!v || /^(select|choose|please select|select one)(\s|\.|$)/i.test(v)) {
    // react-select's hidden required dummy (opacity 0, tabindex -1): name it after its combobox.
    let comboNear = null;
    const dummyInput = el.tabIndex === -1 || getComputedStyle(el).opacity === "0";
    for (let n = el.parentElement, i = 0; dummyInput && n && i < 4 && !comboNear; i++, n = n.parentElement) comboNear = n.querySelector("[role='combobox']");
    flag(comboNear ? labelOf(comboNear) : label, el, 'text');
  }
}
if (debug) console.log(why.join('\n'));
return Array.from(new Set(out.map((l) => clean(l).slice(0, 120)).filter(Boolean)));
