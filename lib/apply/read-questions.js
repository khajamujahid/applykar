const clean = (value) => String(value ?? "").replace(/SVGs not supported by this browser\.?/gi, " ").replace(/\s+/g, " ").trim();
const isIgnored = (control, text) => {
  const blob = `${text} ${control.id || ""} ${control.getAttribute("name") || ""} ${control.getAttribute("placeholder") || ""} ${control.getAttribute("aria-label") || ""}`;
  return /^(search|textbox|button|display language)$/i.test(text) || /cookie|newsletter|subscribe|display language/i.test(blob);
};

// Required marks drawn by CSS (Ashby's label class "_required_…" with an ::after asterisk, #61-#63).
const starStyled = (node) => !!node && [node, ...node.querySelectorAll("*")].slice(0, 40).some((n) => ["::before", "::after"].some((ps) => /[*✱]/.test(getComputedStyle(n, ps).content || "")));
const WRAP_SEL = "fieldset, [data-field-path], .form-group, .application-question, li.question, [class*='field-entry' i], [class*='fieldEntry' i]";
// The question's own label in the field's wrapper (never an option's label).
const qLabelEl = (control) => {
  const w = control.closest(WRAP_SEL);
  if (!w) return null;
  const isChoice = control.type === "radio" || control.type === "checkbox" || control.tagName === "BUTTON";
  if (!isChoice && w.querySelectorAll("input:not([type='hidden']):not([type='checkbox']):not([type='radio']), select, textarea").length > 1) return null;
  for (const l of w.querySelectorAll("label, legend")) {
    const f = l.getAttribute("for");
    const target = f ? document.getElementById(f) : null;
    if ((target && /^(radio|checkbox)$/.test(target.type || "")) || l.querySelector("input[type='radio'], input[type='checkbox']")) continue;
    if (!/[a-z0-9]/i.test(l.textContent || "")) continue;
    return l;
  }
  return null;
};
const reqMark = (el) => !!el && ((/(^|[\s_-])required/i.test(String(el.className || "")) && !/not-required|optional/i.test(String(el.className || ""))) || /[*✱]/.test(el.textContent || "") || starStyled(el));
const wrapRequired = (control) => reqMark(qLabelEl(control));
let tagN = 0;
const tagQ = (el, prefix) => {
  const key = el.getAttribute("data-applykar-q") || `${prefix}${tagN++}`;
  el.setAttribute("data-applykar-q", key);
  return `[data-applykar-q="${key}"]`;
};

// Pages can hold several forms (search boxes, upload helpers); read the one with the most fields.
const form =
  [...document.querySelectorAll("form")]
    .map((f) => ({ f, n: f.querySelectorAll("input:not([type='hidden']), textarea, select").length }))
    .sort((a, b) => b.n - a.n)[0]?.f || document.body;
const questions = [];
const used = new Set();

const selectorFor = (control) => {
  if (control.id) return `#${CSS.escape(control.id)}`;
  const name = control.getAttribute("name");
  return name ? `[name="${CSS.escape(name)}"]` : "";
};

const groupHeading = (control) => {
  const box = control.closest("li.question, .question, .application-question, fieldset, [role='radiogroup'], [role='group']");
  if (!box) return "";
  const labelledBy = box.getAttribute("aria-labelledby");
  const byId = labelledBy ? document.getElementById(labelledBy.split(" ")[0]) : null;
  const head = byId || box.querySelector("h3, h2, h4, legend, .application-label .text, .application-label");
  if (!head) return "";
  const span = head.querySelector("span:not(.required)");
  return clean((span || head).textContent);
};

for (const label of form.querySelectorAll("label")) {
  // Lever-style labels wrap helper text (e.g. location dropdown messages); prefer the explicit label element.
  const own = label.querySelector(".application-label");
  let text = clean((own || label).textContent);
  if (!text || text.length > 600 || /^(attach|enter manually|search|textbox|button)$/i.test(text)) continue;
  const forId = label.getAttribute("for");
  let control = forId ? document.getElementById(forId) : null;
  if (!control) {
    const scope = label.closest("li, .application-question, .application-field, .form-group, .field, [class*='field']") || label.parentElement;
    control = scope ? scope.querySelector("input:not([type='hidden']), textarea, select") : null;
  }
  if (!control) {
    let node = label.nextElementSibling;
    for (let i = 0; i < 4 && node && !control; i += 1) {
      if (node.matches && node.matches("input:not([type='hidden']), textarea, select")) control = node;
      else control = node.querySelector ? node.querySelector("input:not([type='hidden']), textarea, select") : null;
      node = node.nextElementSibling;
    }
  }
  if (!control && label.parentElement) {
    control = label.parentElement.querySelector("input:not([type='hidden']), textarea, select");
  }
  if (!control || used.has(control) || isIgnored(control, text)) continue;
  // A label that wraps its <select> (JazzHR) would otherwise read "GenderDecline to answerFemaleMale".
  if (control.tagName === "SELECT" && label.contains(control)) text = clean(text.replace(clean(control.textContent), "")) || text;
  if ((control.getAttribute("tabindex") === "-1" && control.tagName !== "SELECT") || /^(hp_|honeypot)/i.test(control.name || control.id || "")) continue;
  const type = (control.getAttribute("type") || control.tagName).toLowerCase();
  if (type === "hidden" || type === "radio" || type === "checkbox" || type === "submit" || type === "button") continue;
  const id = selectorFor(control);
  if (!id) continue;
  used.add(control);
  const options =
    control.tagName === "SELECT"
      ? [...control.querySelectorAll("option")]
          .map((option) => clean(option.textContent))
          .filter((option) => option.length > 0 && !/^select/i.test(option))
      : [];
  const required = control.hasAttribute("required") || /[*✱]/.test(text) || wrapRequired(control);
  const kind = type === "file" || (text.length <= 80 && control.tagName !== "TEXTAREA" && /resume|curriculum vitae|\bcv\b/i.test(text)) ? "file" : "text";
  questions.push({ id, label: text, required, kind, options });
}

// Workable-style fields put the question in a sibling span ("*Phone"); take the first short text line above the control.
const nearbyHeading = (control) => {
  let node = control.parentElement;
  for (let i = 0; i < 6 && node && node !== form; i += 1, node = node.parentElement) {
    if (node.querySelectorAll("input:not([type='hidden']), textarea, select").length > 3) break;
    const lines = String(node.innerText || "").split("\n").map(clean).filter((t) => /[a-z]{2}/i.test(t) && !/^\d+\s*[-–]\s*\d+\s*years?$/i.test(t) && !/A response is required/i.test(t));
    const line = lines.find((t) => t.length <= 240);
    if (line) return line;
  }
  return "";
};
const HUMAN = { phone: "Phone", city: "City", postcode: "ZIP / Postal code", zip: "ZIP / Postal code", country: "Country", state: "State" };
const humanName = (control) => HUMAN[String(control.getAttribute("name") || "").toLowerCase()] || "";

// Rippling's location autocomplete has aria-label="textbox" and the real label via aria-labelledby (#49).
const GENERIC_ARIA = /^(textbox|text box|input|combobox|search)$/i;
const ownLabelledBy = (control) => {
  const ids = control.getAttribute("aria-labelledby");
  if (!ids) return "";
  return clean(ids.split(/\s+/).map((i) => (document.getElementById(i) || {}).textContent || "").join(" "));
};
// Fields with no <label> (Lever custom cards, aria-only inputs): use the question block heading or aria-label.
for (const control of form.querySelectorAll("input, textarea, select")) {
  if (used.has(control)) continue;
  const type = (control.getAttribute("type") || control.tagName).toLowerCase();
  if (["hidden", "radio", "checkbox", "submit", "button", "search"].includes(type)) continue;
  if (control.offsetParent === null && type !== "file") continue;
  // Inputs with no id or name (Ashby's location autocomplete): tag them so they can be found again.
  const id = selectorFor(control) || tagQ(control, "t");
  if ((control.getAttribute("tabindex") === "-1" && control.tagName !== "SELECT") || /^(hp_|honeypot)/i.test(control.name || control.id || "")) continue;
  // Split date boxes (Rippling MM / DD / YYYY): name them after the question, e.g. "Target start date? (month)".
  const part = (control.getAttribute("data-input") || control.getAttribute("aria-label") || "").toLowerCase();
  const datePart = /^(month|day|year)$/.test(part) && /-(month|day|year)$/.test(control.id || "") ? part : "";
  let text = datePart
    ? `${nearbyHeading(control.parentElement?.parentElement?.parentElement || control) || "Date"} (${datePart})`
    : ownLabelledBy(control) || groupHeading(control) || clean((qLabelEl(control) || {}).textContent || "") || clean((GENERIC_ARIA.test(control.getAttribute("aria-label") || "") ? "" : control.getAttribute("aria-label")) || control.getAttribute("placeholder") || "") || nearbyHeading(control) || humanName(control);
  // Long certification statements (Breezy OTTO's signature acknowledgement) are still questions: keep, cut to 600.
  if (!text || isIgnored(control, text) || /^select\.?\.?\.?$/i.test(text) || /drop or select/i.test(text)) continue;
  used.add(control);
  if (text.length > 600) text = text.slice(0, 600);
  const options =
    control.tagName === "SELECT"
      ? [...control.querySelectorAll("option")].map((option) => clean(option.textContent)).filter((option) => option.length > 0 && !/^select/i.test(option))
      : [];
  const required = control.hasAttribute("required") || control.getAttribute("aria-required") === "true" || /[*✱]/.test(text) || wrapRequired(control);
  const kind = type === "file" || (text.length <= 80 && control.tagName !== "TEXTAREA" && /resume|curriculum vitae|\bcv\b/i.test(text)) ? "file" : "text";
  questions.push({ id, label: text, required, kind, options });
}

// Yes/No (or scale) button groups: <button aria-pressed> options with a hidden checkbox (Ashby, #61).
for (const box of form.querySelectorAll("*")) {
  const buttons = [...box.children].filter((c) => c.tagName === "BUTTON" && c.hasAttribute("aria-pressed"));
  if (buttons.length < 2) continue;
  box.querySelectorAll("input[type='checkbox'], input[type='radio']").forEach((c) => used.add(c));
  const options = buttons.map((b) => clean(b.textContent)).filter(Boolean);
  const labelEl = qLabelEl(buttons[0]);
  const text = clean((labelEl || {}).textContent || "") || nearbyHeading(box);
  if (!text) continue;
  questions.push({ id: tagQ(box, "y"), label: text.slice(0, 600), required: reqMark(labelEl), kind: "choice", options });
}

const groups = new Map();
for (const control of form.querySelectorAll("input[type='radio'], input[type='checkbox']")) {
  if (!control.name || used.has(control)) continue;
  const list = groups.get(control.name) || [];
  list.push(control);
  groups.set(control.name, list);
}
// Workable multi-select lists give every checkbox its own name; fold lone checkboxes that share a list
// container into one question so each item is not read as a separate required question.
{
  const lone = [...groups.entries()].filter(([, list]) => list.length === 1 && list[0].type === "checkbox");
  const byBox = new Map();
  for (const [name, list] of lone) {
    // JazzHR gives each Yes/No checkbox its own name; its question block is the .form-group (not the whole form).
    const jazz = list[0].classList.contains("resumator-questionnaire-checkbox") ? list[0].closest(".form-group") : null;
    const boxEl = jazz || list[0].closest("fieldset, [role='group'], [role='listbox'], ul, ol") || list[0].parentElement?.parentElement?.parentElement;
    if (!boxEl) continue;
    const arr = byBox.get(boxEl) || [];
    arr.push(name);
    byBox.set(boxEl, arr);
  }
  for (const [boxEl, names] of byBox) {
    if (names.length < 2) continue;
    const first = names[0];
    const all = names.flatMap((n) => groups.get(n));
    for (const n of names) groups.delete(n);
    groups.set(first, all);
    all.forEach((c) => c.setAttribute("data-applykar-group", first));
  }
}
for (const [name, controls] of groups) {
  const options = controls
    .map((control) => {
      const optionLabel = (control.id ? form.querySelector(`label[for="${CSS.escape(control.id)}"]`) : null) || control.closest("label");
      const sibling = control.nextElementSibling && !control.nextElementSibling.querySelector("input") ? clean(control.nextElementSibling.textContent) : "";
      // Rippling-style radios: no <label>, the option text sits in a wrapper that holds only this one control.
      let own = "";
      if (!optionLabel && !control.getAttribute("aria-label") && !sibling) {
        for (let up = control.parentElement, d = 0; up && d < 4 && up.querySelectorAll("input[type='radio'], input[type='checkbox']").length === 1; up = up.parentElement, d += 1) {
          const t = clean(up.textContent);
          if (t && t.length < 200) own = t;
        }
      }
      return clean(optionLabel ? optionLabel.textContent : control.getAttribute("aria-label") || sibling || own || control.value);
    })
    .filter((option) => option.length > 0);
  let question = "";
  let headingEl = null;
  let node = controls[0] ? controls[0].parentElement : null;
  // Stop climbing once the block holds a control that belongs to another question (JazzHR's veteran radios
  // otherwise borrow "First Name*" from the top of the form).
  const foreign = (el) => [...el.querySelectorAll("input:not([type='hidden']), textarea, select")].some((c) => used.has(c));
  for (let depth = 0; depth < 8 && node && !question && !foreign(node); depth += 1) {
    const labels = [...node.querySelectorAll("label")];
    const heading = labels.find((label) => {
      const targetId = label.getAttribute("for");
      const target = targetId ? document.getElementById(targetId) : null;
      const targetType = target ? target.getAttribute("type") : null;
      // A label that wraps one option (Lever "Yes"/"No") is an answer, not the question.
      if (!target && label.querySelector("input[type='radio'], input[type='checkbox']") && (controls.length > 1 || options.includes(clean(label.textContent)))) return false;
      return !target || (targetType !== "radio" && targetType !== "checkbox");
    });
    question = clean(heading ? heading.textContent : "");
    headingEl = heading || null;
    node = node.parentElement;
  }
  // A lone consent checkbox is its own question: its label is the statement being agreed to.
  if (controls.length === 1 && options.length === 1 && options[0].length > 25) {
    const box1 = controls[0].closest(".application-question, fieldset, [role='group']");
    const own1 = box1 ? groupHeading(controls[0]) : "";
    if (!own1 || own1 === options[0] || !box1.contains(headingEl)) question = options[0];
  }
  // If the nearest label belongs to a different question block, use this block's own heading instead.
  const box = controls[0] ? controls[0].closest(".application-question, fieldset, [role='radiogroup'], [role='group']") : null;
  if (box && (!headingEl || !box.contains(headingEl))) {
    const own = groupHeading(controls[0]);
    if (own) question = own;
  }
  // A "question" that is just the options glued together (Breezy gender "MaleFemale…") or the first option
  // (Breezy veteran / "0-1 year" bands) is not the question.
  const squash = (t) => t.replace(/[\s*✱]+/g, "").toLowerCase();
  const requiredHint = (t) => t.replace(/\s*A response is required\.?$/i, "").trim();
  const isOptionLabel = (t) => options.includes(t) || /^\d+\s*[-–]\s*\d+\s*years?$/i.test(t) || /^(none|yes|no|n\/a|prefer not to say)$/i.test(t);
  question = requiredHint(question);
  if (question && controls.length > 1 && (squash(question) === squash(options.join("")) || squash(question).startsWith(squash(options[0] || "~")))) question = "";
  if (isOptionLabel(question)) question = "";
  // Recruitee puts only the required "*" in the <label>; the question text sits in a sibling (#25/#27).
  if (!/[a-z0-9]/i.test(question)) question = "";
  const usefulLine = (t) => {
    const line = requiredHint(t);
    if (!line || line === "*" || line.length > 240) return "";
    if (isOptionLabel(line) || squash(line) === squash(options.join(""))) return "";
    if (options.length && squash(line).endsWith(squash(options.join(""))) && line.search(new RegExp((options[0] || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")) > 0) {
      return clean(line.slice(0, line.search(new RegExp((options[0] || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"))));
    }
    return /[a-z]{2}/i.test(line) ? line : "";
  };
  // Workable/Breezy-style groups have no question <label>: use the first useful text line above the options.
  if (!question || isOptionLabel(question) || options.includes(question)) {
    let up = controls[0] ? controls[0].parentElement : null;
    for (let depth = 0; depth < 8 && up && up !== form && !foreign(up); depth += 1, up = up.parentElement) {
      const lines = String(up.innerText || "").split("\n").map(clean);
      const line = lines.map(usefulLine).find(Boolean);
      if (line) { question = line; break; }
    }
  }
  // "GenderMaleFemaleI don't wish to answer" or "...None0-25%...A response is required": cut glued options off the end.
  question = requiredHint(question);
  if (question && options.length > 1 && squash(question).endsWith(squash(options.join(""))) && question.search(new RegExp((options[0] || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")) > 0) {
    question = clean(question.slice(0, question.search(new RegExp((options[0] || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"))));
  }
  if (!question) question = clean(name.replace(/^resumator-|-value$|^eeoc?\./g, "").replace(/\[\]$/, "").replace(/[_-]+/g, " ")).replace(/^eeoc? /i, "");
  if (!question || options.length === 0) continue;
  const required = controls.some((control) => control.required) || /[*✱]/.test(question) || wrapRequired(controls[0]);
  const merged = controls.length > 1 && controls.some((c) => c.getAttribute("name") !== name);
  questions.push({ id: merged ? `[data-applykar-group="${CSS.escape(name)}"]` : `[name="${CSS.escape(name)}"]`, label: question, required, kind: "choice", options });
}
// #54/#55: custom dropdowns (div role=combobox, listbox buttons) and ARIA radio groups with no native inputs (Rippling
// custom questions). The question text sits in a block above the control and its asterisk is often CSS ::after.
const cssStar = (node) => [node, ...node.querySelectorAll("*")].slice(0, 40).some((n) => ["::before", "::after"].some((ps) => /[*✱]/.test(getComputedStyle(n, ps).content || "")));
const PLACEHOLDER = /^(select|select one|select an option|select\.\.\.|choose|choose one|choose an option|please select|search|--+)$/i;
const questionAbove = (el) => {
  for (let n = el, i = 0; n && n !== form && n !== document.body && i < 7; i += 1, n = n.parentElement) {
    let sib = n.previousElementSibling;
    for (let j = 0; sib && j < 2; j += 1, sib = sib.previousElementSibling) {
      if (sib.querySelector("input:not([type='hidden']), textarea, select, [role='combobox'], [role='radiogroup']")) break;
      const text = String(sib.innerText || "").split("\n").map(clean).find((t) => /[a-z]{3}/i.test(t) && !PLACEHOLDER.test(t));
      if (text) return { text, star: /[*✱]/.test(sib.innerText || "") || cssStar(sib) };
    }
  }
  return { text: "", star: false };
};
let customN = 0;
const tag = (el, prefix) => {
  const key = el.getAttribute("data-applykar-q") || `${prefix}${customN++}`;
  el.setAttribute("data-applykar-q", key);
  return `[data-applykar-q="${key}"]`;
};
const shownEl = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none"; };
for (const el of form.querySelectorAll("[role='combobox']:not(input):not(select):not(textarea), button[aria-haspopup='listbox']")) {
  if (used.has(el) || !shownEl(el)) continue;
  // Styled pickers over a hidden <select> (BambooHR) are read through the <select>.
  let near = el.parentElement, hasSelect = false;
  // Also skip adornments next to a text box (phone country-code pickers): the box is the question.
  for (let i = 0; near && i < 3 && !hasSelect; i += 1, near = near.parentElement) hasSelect = Boolean(near.querySelector("select, input:not([type='hidden']):not([type='checkbox']):not([type='radio']), textarea"));
  if (hasSelect || el.querySelector("input")) continue;
  const above = questionAbove(el);
  const aria = clean(el.getAttribute("aria-label") || "");
  const text = ownLabelledBy(el) || above.text || (PLACEHOLDER.test(aria) ? "" : aria);
  if (!text || isIgnored(el, text)) continue;
  used.add(el);
  const required = el.getAttribute("aria-required") === "true" || Boolean(el.closest("[aria-required='true']")) || /[*✱]/.test(text) || above.star || wrapRequired(el);
  questions.push({ id: tag(el, "c"), label: text.slice(0, 600), required, kind: "text", options: [] });
}
for (const group of form.querySelectorAll("[role='radiogroup']")) {
  if (used.has(group) || !shownEl(group) || group.querySelector("input[type='radio'], input[type='checkbox']")) continue;
  const items = [...group.querySelectorAll("[role='radio']")];
  if (items.length < 2) continue;
  const options = items.map((i) => clean(i.getAttribute("aria-label") || i.innerText)).filter(Boolean);
  const above = questionAbove(group);
  const text = ownLabelledBy(group) || clean(group.getAttribute("aria-label") || "") || above.text;
  if (!text) continue;
  used.add(group);
  const required = group.getAttribute("aria-required") === "true" || /[*✱]/.test(text) || above.star;
  questions.push({ id: tag(group, "r"), label: text.slice(0, 600), required, kind: "choice", options });
}
return questions;
