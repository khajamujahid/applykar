/* Applykar finish-mode autofill. Fills text, select, radio, checkbox, custom dropdowns and the resume upload from the
 * answers Applykar stored for one application. It never touches a captcha, a bot check, a password field, or a submit button. */
(function () {
  if (globalThis.ApplykarFill) return;

  var SKIP_LABEL = /captcha|recaptcha|hcaptcha|turnstile|prove you are|type ['"]?real|password|passcode|verification code|honeypot|leave (this )?(field )?blank/i;
  var CONSENT_RE = /\b(agree|consent|acknowledge|certify|accept|i have read|terms|privacy)\b/i;

  function norm(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/\(required\)|\brequired\b|\(optional\)|\boptional\b/g, " ")
      .replace(/[*:?✱]/g, " ")
      .replace(/[^a-z0-9+#/ ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^(please (enter|provide|state) )?(what is |what s )?(your |the )?(legal |current |primary )?/, "")
      .trim();
  }

  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none") return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function textOf(node) {
    return node ? (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim() : "";
  }

  function byIds(ids) {
    return String(ids || "").split(/\s+/).map(function (id) { return textOf(document.getElementById(id)); }).filter(Boolean).join(" ");
  }

  function labelText(node) {
    if (!node) return "";
    var clone = node.cloneNode(true);
    Array.prototype.forEach.call(clone.querySelectorAll("input, select, textarea, button, option, script, style"), function (n) { n.remove(); });
    return (clone.textContent || "").replace(/\s+/g, " ").trim();
  }

  function cleanName(s) {
    return String(s || "").replace(/\[[^\]]*\]/g, " ").replace(/[-_.]+/g, " ").replace(/\b(resumator|value|field|input|question|questions|answer|application|form|text)\b/gi, " ").replace(/\d+/g, " ").replace(/\s+/g, " ").trim();
  }

  /** Candidate label texts for a control, as tiers: explicit labels first, then placeholder, then the wrapper's label, then the field name. */
  function labelTiers(el) {
    var t1 = [], t2 = [], t3 = [], t4 = [];
    var add = function (arr, t) { t = (t || "").replace(/\s+/g, " ").trim(); if (t && arr.indexOf(t) < 0) arr.push(t); };
    if (el.getAttribute("aria-labelledby")) add(t1, byIds(el.getAttribute("aria-labelledby")));
    if (el.labels) Array.prototype.forEach.call(el.labels, function (l) { add(t1, labelText(l)); });
    if (el.id) {
      try { Array.prototype.forEach.call(document.querySelectorAll('label[for="' + CSS.escape(el.id) + '"]'), function (l) { add(t1, labelText(l)); }); } catch (e) {}
    }
    add(t1, el.getAttribute("aria-label"));
    add(t2, el.getAttribute("placeholder"));
    add(t2, el.getAttribute("data-label"));
    var wrap = el.closest("[class*='field'], [class*='Field'], .form-group, .form-field, .application-question, [data-qa], [role='group'], fieldset, li, .field");
    if (wrap && wrap.querySelectorAll("input:not([type=hidden]), textarea, select").length <= 3) {
      var lab = wrap.querySelector("label, legend, [class*='label'], [class*='Label']");
      if (lab && !lab.contains(el)) add(t3, labelText(lab));
    }
    add(t4, cleanName(el.getAttribute("name")));
    add(t4, cleanName(el.id));
    return [t1, t2, t3, t4].filter(function (t) { return t.length; });
  }

  function labelsFor(el) { return labelTiers(el).reduce(function (a, t) { return a.concat(t); }, []); }

  function groupQuestion(el) {
    var fs = el.closest("fieldset");
    if (fs) { var lg = fs.querySelector("legend"); if (lg && textOf(lg).length > 3) return labelText(lg); }
    var grp = el.closest("[role='radiogroup'], [role='group']");
    if (grp) {
      var t = byIds(grp.getAttribute("aria-labelledby")) || grp.getAttribute("aria-label");
      if (t) return t;
    }
    // Walk up until an ancestor holds a question label that comes before this control.
    var node = el.parentElement;
    for (var depth = 0; node && depth < 7; depth++, node = node.parentElement) {
      var cands = node.querySelectorAll("legend, label, [class*='label' i], [class*='question' i] > :first-child, h2, h3, h4, p, span, div");
      for (var i = 0; i < cands.length; i++) {
        var c = cands[i];
        if (c.contains(el) || c.querySelector("input, select, textarea, button")) continue;
        if (c.closest("label") && c.closest("label").querySelector("input[type=radio], input[type=checkbox]")) continue;
        if (!(c.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        var text = labelText(c);
        if (text.length > 3 && text.length < 500 && c.children.length < 4) return text;
      }
    }
    return "";
  }

  function similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 100;
    var short = a.length < b.length ? a : b, long = a.length < b.length ? b : a;
    var ratio = short.length / long.length;
    if (short.length >= 4 && long.indexOf(short) === 0 && (long.charAt(short.length) === " " || long.length === short.length) && ratio >= 0.3) return 70 + Math.round(20 * ratio);
    if (short.length >= 25 && long.indexOf(short) === 0 && ratio >= 0.6) return 70 + Math.round(20 * ratio);
    if (short.length >= 4 && ratio >= 0.75 && (long.indexOf(short) >= 0)) return 70 + Math.round(20 * ratio);
    var ta = a.split(" "), tb = b.split(" ");
    var set = {}; ta.forEach(function (t) { set[t] = 1; });
    var inter = 0; tb.forEach(function (t) { if (set[t]) inter++; });
    var j = inter / (ta.length + tb.length - inter);
    return j >= (ta.length >= 8 && tb.length >= 8 ? 0.6 : 0.75) ? Math.round(80 * j) : 0;
  }

  var ALIASES = [
    [/(require|need).{0,40}sponsor|sponsor.{0,40}(require|need)/, "sponsorship"],
    [/(legally )?(authori[sz]ed|eligible|permitted|right) to work/, "work_authorization"],
    [/(willing|open) to relocate|relocat(e|ion)\b.*\?/, "willing_to_relocate"],
    [/security clearance|active clearance/, "security_clearance"],
  ];

  function Matcher(packet) {
    var entries = [];
    (packet.answers || []).forEach(function (a) { entries.push({ q: norm(a.question), a: String(a.answer), p: 2, raw: a.question }); });
    (packet.profileAnswers || []).forEach(function (a) {
      entries.push({ q: norm(a.question), a: String(a.answer), p: 1, raw: a.question, k: a.key });
      entries.push({ q: norm(String(a.key || "").replace(/_/g, " ")), a: String(a.answer), p: 1, raw: a.question });
    });
    var basics = {};
    function pick(re) {
      var hit = entries.filter(function (e) { return re.test(e.q); }).sort(function (x, y) { return y.p - x.p; })[0];
      return hit ? hit.a : "";
    }
    basics.first = pick(/^(legal )?first name/);
    basics.last = pick(/^(legal )?(last|family) name|^surname/);
    basics.email = pick(/^e ?mail/);
    basics.phone = pick(/^(mobile |cell )?(phone|telephone|mobile)/);
    basics.city = pick(/^city/);
    basics.state = pick(/^state/);
    basics.zip = pick(/^(zip|postal)/);
    basics.address = pick(/^(street )?address/);
    var full = pick(/^(full )?(legal )?name$/) || pick(/^full (legal )?name/);
    if (full) {
      var parts = full.trim().split(/\s+/);
      if (!basics.first) basics.first = parts[0];
      if (!basics.last) basics.last = parts.slice(1).join(" ");
    }
    basics.full = full;
    this.basics = basics;
    // tiers: [[texts], [texts]...] best tier first; a plain array of strings is one tier.
    this.find = function (tiers) {
      if (tiers.length && typeof tiers[0] === "string") tiers = [tiers];
      for (var ti = 0; ti < tiers.length; ti++) {
        var best = null;
        tiers[ti].forEach(function (t) {
          var n = norm(t);
          if (!n || n.length < 2) return;
          entries.forEach(function (e) {
            var s = similarity(n, e.q);
            if (!s) return;
            s = s * 10 + e.p;
            if (!best || s > best.s) best = { s: s, e: e };
          });
        });
        if (best && best.s >= 700) return best.e.a;
      }
      // Same question worded differently: map common ones onto the profile's standard answers.
      var flat = tiers.reduce(function (a, t) { return a.concat(t); }, []).slice(0, 2).join(" ").toLowerCase();
      for (var ai = 0; ai < ALIASES.length; ai++) {
        if (!ALIASES[ai][0].test(flat)) continue;
        var hit = entries.filter(function (e) { return e.k === ALIASES[ai][1] && e.a; })[0];
        if (hit) return hit.a;
      }
      return null;
    };
    this.cover = packet.coverLetter || "";
    /** Teach the matcher an answer for a form question (used for the AI answers fetched after the first pass). */
    this.add = function (question, answer) {
      var q = norm(question);
      if (!q || answer == null || String(answer) === "") return;
      entries.push({ q: q, a: String(answer), p: 3, raw: question });
    };
  }

  function nativeSet(el, value) {
    var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    var setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  function yesNo(v) {
    var n = norm(v);
    if (/^(yes|y|true|i agree|agree|i do|i am|i have|i consent)\b/.test(n)) return "yes";
    if (/^(no|n|false|i do not|i am not|i don t|i have not|decline)\b/.test(n)) return "no";
    return null;
  }

  function optionMatches(optionText, answer) {
    var o = norm(optionText), a = norm(answer);
    if (!o || !a) return 0;
    if (o === a) return 100;
    var yn = yesNo(answer), oyn = yesNo(optionText);
    if (yn && oyn && yn === oyn && o.split(" ").length <= 4) return 90;
    if (o.indexOf(a) === 0 || a.indexOf(o) === 0) return 80;
    if (a.length > 2 && o.indexOf(a) >= 0) return 60;
    return 0;
  }

  function bestOption(options, answer, textFn) {
    var best = null, bs = 0;
    options.forEach(function (o) {
      var s = optionMatches(textFn(o), answer);
      if (s > bs) { bs = s; best = o; }
    });
    return bs >= 60 ? best : null;
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function fillSelect(el, answer) {
    var opts = Array.prototype.filter.call(el.options, function (o) { return o.value !== "" || /./.test(o.text); });
    var hit = bestOption(opts, answer, function (o) { return o.text; }) || bestOption(opts, answer, function (o) { return o.value; });
    if (!hit) return false;
    nativeSet(el, hit.value);
    return true;
  }

  function openOptions(el) {
    var listId = el.getAttribute("aria-controls") || el.getAttribute("aria-owns");
    var scope = (listId && document.getElementById(listId)) || document;
    return Array.prototype.filter.call(scope.querySelectorAll("[role='option'], [role='listbox'] li, [class*='option' i]"), visible).filter(function (o) { return o.tagName !== "BUTTON" || !/submit|apply/i.test(textOf(o)); });
  }

  function press(el, type) {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
  }

  async function fillCombobox(el, answer) {
    // Custom dropdown: open it, then click the option whose text matches. Never clicks anything else.
    var typeable = el.tagName === "INPUT" && (el.type === "text" || el.type === "search" || !el.type);
    el.focus();
    press(el, "mousedown"); press(el, "mouseup"); el.click();
    await sleep(250);
    if (typeable) { nativeSet(el, answer); }
    var options = [];
    for (var tries = 0; tries < 6; tries++) {
      options = openOptions(el);
      if (options.length) break;
      if (tries === 2) el.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      await sleep(250);
    }
    var hit = bestOption(options, answer, textOf);
    if (hit) { press(hit, "mousedown"); press(hit, "mouseup"); hit.click(); await sleep(150); return true; }
    if (typeable) nativeSet(el, "");
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return false;
  }

  function fillRadioGroup(radios, answer) {
    var hit = bestOption(radios, answer, function (r) { return labelsFor(r).slice(0, 2).join(" ") || r.value; });
    if (!hit) hit = bestOption(radios, answer, function (r) { return r.value; });
    if (!hit) return false;
    if (!hit.checked) hit.click();
    return true;
  }

  function setFile(input, file) {
    var dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function b64ToFile(b64, name) {
    var bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], name, { type: "application/pdf" });
  }

  function isCoverField(texts) { return /cover letter|covering letter|letter of interest|why .*(role|position|company|us)|anything else|additional information/i.test(texts.join(" ")); }
  function isResumeField(texts, input) {
    return /resume|résumé|\bcv\b|curriculum/i.test(texts.join(" ") + " " + (input.getAttribute("accept") || "") + " " + (input.name || ""));
  }

  /** One pass over the page. Returns { filled: n, blank: [labels] }. */
  async function pass(packet, ctx) {
    var m = ctx.matcher;
    var filled = 0, blank = [];
    var seenRadio = {};
    var controls = Array.prototype.slice.call(document.querySelectorAll("input, textarea, select, [role='combobox']"));
    for (var i = 0; i < controls.length; i++) {
      var el = controls[i];
      if (el.dataset.applykarDone) continue;
      var type = (el.type || "").toLowerCase();
      if (["hidden", "submit", "image", "reset", "password"].indexOf(type) >= 0) continue;
      if (type === "button" && el.getAttribute("role") !== "combobox") continue;
      if (el.disabled || el.readOnly) continue;
      if (/g-recaptcha-response|h-captcha-response|cf-turnstile/i.test(el.name + " " + el.id + " " + (el.className || ""))) continue;
      if (el.closest("[class*='captcha' i], [id*='captcha' i], .g-recaptcha, .h-captcha, .cf-turnstile, iframe")) continue;
      if (type !== "file" && type !== "radio" && type !== "checkbox" && !visible(el) && el.getAttribute("role") !== "combobox") continue;
      var tiers = labelTiers(el);
      var texts = tiers.reduce(function (a, t) { return a.concat(t); }, []);
      if (SKIP_LABEL.test(texts.join(" "))) continue;
      try {
        if (type === "file") {
          if (el.files && el.files.length) { el.dataset.applykarDone = "1"; continue; }
          if (isResumeField(texts, el) && ctx.resume) {
            if (!visible(el)) {
              // Some forms (JazzHR) hide the file input until "Attach resume" is clicked.
              var holder = el.closest("#resumator-resume, .form-group, [class*='resume' i]") || document;
              var opener = Array.prototype.find.call(holder.querySelectorAll("a, button"), function (x) { return /^(attach|upload)\b/i.test(textOf(x)) && x.type !== "submit"; });
              if (opener) { opener.click(); await sleep(300); }
            }
            setFile(el, ctx.resume());
            el.dataset.applykarDone = "1"; filled++;
          }
          continue;
        }
        if (type === "radio") {
          var key = el.name || groupQuestion(el);
          if (seenRadio[key]) continue;
          seenRadio[key] = 1;
          var group = el.name ? Array.prototype.slice.call(document.querySelectorAll('input[type=radio][name="' + CSS.escape(el.name) + '"]')) : [el];
          if (group.some(function (r) { return r.checked; })) continue;
          var q = groupQuestion(el);
          var rt = labelTiers(el).slice(-1)[0] || [];
          var ans = m.find([q ? [q] : [], rt]);
          if (ans == null) { if (q && (visible(el) || group.some(visible))) blank.push(q.slice(0, 60)); continue; }
          if (fillRadioGroup(group, ans)) { group.forEach(function (r) { r.dataset.applykarDone = "1"; }); filled++; } else blank.push(q);
          continue;
        }
        if (type === "checkbox") {
          if (el.checked) continue;
          var label = texts.join(" ");
          var cans = m.find(tiers);
          var want = cans != null ? yesNo(cans) === "yes" : false;
          if (cans == null && CONSENT_RE.test(label) && /privacy|terms|consent|acknowledge|certif|agree/i.test(label)) want = true;
          if (want) { el.click(); el.dataset.applykarDone = "1"; filled++; }
          continue;
        }
        // Text-like, select, combobox
        var current = el.tagName === "SELECT" ? (el.selectedIndex > 0 || (el.value && el.options[el.selectedIndex] && !/select|choose|^--/i.test(el.options[el.selectedIndex].text)) ? el.value : "") : el.value;
        if (current && el.getAttribute("role") !== "combobox") { el.dataset.applykarDone = "1"; continue; }
        var answer = null;
        if (answer == null && /^(today s )?date( signed)?$/.test(norm(texts[0] || ""))) {
          var d = new Date();
          answer = ("0" + (d.getMonth() + 1)).slice(-2) + "/" + ("0" + d.getDate()).slice(-2) + "/" + d.getFullYear();
        }
        var firstLabel = norm(texts[0] || "");
        if (answer == null && /^(first|given) name$/.test(firstLabel)) answer = m.basics.first;
        if (answer == null && /^(last|family) name$|^surname$/.test(firstLabel)) answer = m.basics.last;
        if (answer == null) answer = m.find(tiers);
        if (answer == null && el.tagName === "TEXTAREA" && /cover letter|covering letter|letter of interest/i.test(texts.join(" "))) answer = m.cover;
        if (answer == null) {
          var b = m.basics;
          var ac = (el.getAttribute("autocomplete") || "").toLowerCase();
          if (type === "email" || ac === "email") answer = b.email;
          else if (type === "tel" || ac === "tel") answer = b.phone;
          else if (ac === "given-name") answer = b.first;
          else if (ac === "family-name") answer = b.last;
        }
        if (answer == null || answer === "") { if (visible(el)) blank.push(texts[0] || el.name || "field"); continue; }
        if (el.tagName === "SELECT") { if (fillSelect(el, answer)) { el.dataset.applykarDone = "1"; filled++; } else blank.push(texts[0]); }
        else if (el.getAttribute("role") === "combobox" || el.getAttribute("aria-haspopup") === "listbox") { if (await fillCombobox(el, answer)) { el.dataset.applykarDone = "1"; filled++; } }
        else { nativeSet(el, answer); el.dataset.applykarDone = "1"; filled++; }
      } catch (e) { /* leave this field for the person */ }
    }
    // Yes/No button groups (Ashby): a question wrapper holding two or more plain buttons.
    var wrappers = Array.prototype.slice.call(document.querySelectorAll("[class*='yesno' i], [class*='ButtonGroup' i], [role='group']"));
    wrappers.forEach(function (w) {
      if (w.dataset.applykarDone) return;
      var btns = Array.prototype.filter.call(w.querySelectorAll("button"), function (x) { return x.type !== "submit" && visible(x) && textOf(x).length <= 40; });
      if (btns.length < 2 || btns.length > 6) return;
      var q = groupQuestion(w.firstElementChild || w) || byIds(w.getAttribute("aria-labelledby")) || (w.parentElement ? textOf(w.parentElement.querySelector("label, legend")) : "");
      if (!q || SKIP_LABEL.test(q)) return;
      var ans = m.find([q]);
      if (ans == null) return;
      var hit = bestOption(btns, ans, textOf);
      if (hit) { hit.click(); w.dataset.applykarDone = "1"; filled++; }
    });
    return { filled: filled, blank: blank.filter(Boolean).filter(function (v, i, a) { return a.indexOf(v) === i; }) };
  }

  function isRequiredControl(el, rawLabel) {
    if (el.required || el.getAttribute("aria-required") === "true") return true;
    return /\*|\(required\)|\brequired\b/i.test(rawLabel || "");
  }

  function questionOf(el) {
    if ((el.type || "").toLowerCase() === "radio") return groupQuestion(el) || labelsFor(el)[0] || "";
    return labelsFor(el)[0] || "";
  }

  function optionLabel(o) { return (o.text || "").replace(/\s+/g, " ").trim(); }

  /** Visible, still-empty questions that no saved answer covers: { label, options, kind, required, els }. Reads the page only. */
  function collectUnanswered(m) {
    var out = [], seenRadio = {}, seen = {};
    var controls = Array.prototype.slice.call(document.querySelectorAll("input, textarea, select, [role='combobox']"));
    controls.forEach(function (el) {
      var type = (el.type || "").toLowerCase();
      if (["hidden", "submit", "image", "reset", "password", "file", "checkbox", "email", "tel", "button"].indexOf(type) >= 0) return;
      if (el.disabled || el.readOnly) return;
      if (/g-recaptcha-response|h-captcha-response|cf-turnstile/i.test(el.name + " " + el.id + " " + (el.className || ""))) return;
      if (el.closest("[class*='captcha' i], [id*='captcha' i], .g-recaptcha, .h-captcha, .cf-turnstile, iframe, #applykar-root")) return;
      if (type !== "radio" && !visible(el)) return;
      var tiers = labelTiers(el);
      var texts = tiers.reduce(function (a, t) { return a.concat(t); }, []);
      if (SKIP_LABEL.test(texts.join(" "))) return;
      if (type === "radio") {
        var key = el.name || groupQuestion(el);
        if (!key || seenRadio[key]) return;
        seenRadio[key] = 1;
        var group = el.name ? Array.prototype.slice.call(document.querySelectorAll('input[type=radio][name="' + CSS.escape(el.name) + '"]')) : [el];
        if (group.some(function (r) { return r.checked; }) || !group.some(visible)) return;
        var q = groupQuestion(el);
        if (!q || SKIP_LABEL.test(q)) return;
        if (m.find([[q], labelTiers(el).slice(-1)[0] || []]) != null) return;
        var opts = group.map(function (r) { return labelsFor(r).slice(0, 2).join(" ") || r.value; }).filter(Boolean);
        if (seen[q]) return;
        seen[q] = 1;
        out.push({ label: q.slice(0, 300), options: opts, kind: "choice", required: group.some(function (r) { return isRequiredControl(r, q); }), els: group });
        return;
      }
      var label = texts[0] || "";
      if (!label || seen[label]) return;
      var options = [];
      if (el.tagName === "SELECT") {
        var sel = el.selectedIndex > 0 && el.value ? el.options[el.selectedIndex] : null;
        if (sel && !/select|choose|^--/i.test(sel.text)) return;
        options = Array.prototype.filter.call(el.options, function (o) { return o.value !== "" && !/^(select|choose|please|--)/i.test(optionLabel(o)); }).map(optionLabel);
        if (!options.length) return;
      } else {
        if (el.value && el.getAttribute("role") !== "combobox") return;
        if (el.getAttribute("role") === "combobox" || el.getAttribute("aria-haspopup") === "listbox") return;
      }
      if (m.find(tiers) != null) return;
      seen[label] = 1;
      out.push({ label: label.slice(0, 300), options: options, kind: options.length ? "choice" : "text", required: isRequiredControl(el, label), els: [el] });
    });
    return out;
  }

  var CONFIRM_RE = /thank you for (applying|your (application|interest))|application (has been )?(successfully )?(submitted|received|sent)|we('ve| have) received your application|successfully (submitted|applied)|your application (was|has been) (submitted|received)/i;
  function looksSubmitted() {
    var text = (document.body && document.body.innerText) || "";
    if (!CONFIRM_RE.test(text.slice(0, 6000))) return false;
    var fields = Array.prototype.filter.call(document.querySelectorAll("input[type=email], input[type=file]"), visible);
    return fields.length === 0;
  }

  globalThis.ApplykarFill = { Matcher: Matcher, pass: pass, b64ToFile: b64ToFile, looksSubmitted: looksSubmitted, norm: norm, similarity: similarity, collectUnanswered: collectUnanswered, isRequiredControl: isRequiredControl, questionOf: questionOf, visible: visible, textOf: textOf, nativeSet: nativeSet, fillSelect: fillSelect, fillCombobox: fillCombobox, setFile: setFile };
})();
