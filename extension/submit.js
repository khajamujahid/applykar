/* Auto-submit checks for Applykar. Read-only helpers plus one click on the employer's own Submit button.
 * It never solves, clicks or bypasses a captcha: with a captcha on the page it only waits until the person has completed it
 * (the widget's response token becomes non-empty). Password, "type X" and bot-check fields always mean "you press Submit". */
(function () {
  if (globalThis.ApplykarSubmit) return;

  var TOKEN_FIELDS = 'textarea[name="g-recaptcha-response"], textarea[name="h-captcha-response"], textarea[name="cf-turnstile-response"], input[name="cf-turnstile-response"], input[name="h-captcha-response"], input[name="g-recaptcha-response"], textarea#g-recaptcha-response, textarea[id^="g-recaptcha-response"], textarea[id^="h-captcha-response"]';
  var CAPTCHA_FRAME = /recaptcha\/(api2|enterprise)\/(anchor|bframe)|hcaptcha\.com|challenges\.cloudflare\.com|turnstile/i;
  var BOT_CHECK = /type ['"“]?(real|human|the (word|characters|letters|code)|yes)|prove (that )?(you are|you're) (a )?human|are you (a )?(human|robot)|human verification|not a robot|security (question|check)|what is \d+\s*[+\-x×*]\s*\d+|enter the (code|characters|text) (shown|above|below)/i;
  var SUBMIT_TEXT = /^(submit( my)?( the)?( job)?( application)?|apply( now)?|send( my)?( application)?|complete( my)?( application)?|finish( application)?|submit & apply|apply for this job)\s*[→>»]?$/i;
  var NOT_SUBMIT = /next|continue|back|save|cancel|search|sign ?in|log ?in|upload|attach|autofill|linkedin|indeed|google|seek|use my|add another|remove|delete|preview/i;

  function F() { return globalThis.ApplykarFill; }
  function vis(el) { return F().visible(el); }
  function norm(s) { return F().norm(s); }

  function inApplykarUi(el) { return Boolean(el.closest("#applykar-root, #applykar-finish-banner")); }

  /** { widget: a captcha the person must complete is on screen, solved: a response token is already filled, invisible: only an invisible/score captcha } */
  function captcha() {
    var tokens = Array.prototype.slice.call(document.querySelectorAll(TOKEN_FIELDS));
    var solved = tokens.some(function (t) { return String(t.value || "").trim().length > 0; });
    var widget = false;
    Array.prototype.forEach.call(document.querySelectorAll(".g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]"), function (w) {
      if (/invisible/i.test(w.getAttribute("data-size") || "")) return;
      if (w.closest(".grecaptcha-badge")) return;
      if (vis(w) || w.offsetParent !== null) widget = true;
    });
    Array.prototype.forEach.call(document.querySelectorAll("iframe"), function (f) {
      var src = f.getAttribute("src") || "";
      if (!CAPTCHA_FRAME.test(src) || /size=invisible/i.test(src)) return;
      if (f.closest(".grecaptcha-badge")) return;
      var r = f.getBoundingClientRect();
      if (r.width > 20 && r.height > 20 && vis(f)) widget = true;
    });
    return { widget: widget, solved: solved, invisible: !widget && (tokens.length > 0 || Boolean(document.querySelector(".grecaptcha-badge"))) };
  }

  /** Reasons a person must press Submit themselves: a password field, a "type X" / human check input. */
  function manualReasons(scope) {
    var out = [];
    Array.prototype.forEach.call(scope.querySelectorAll("input, textarea"), function (el) {
      if (el.closest("[class*='captcha' i], .g-recaptcha, .h-captcha, .cf-turnstile") || inApplykarUi(el)) return;
      if (/g-recaptcha-response|h-captcha-response|cf-turnstile/i.test((el.name || "") + " " + (el.id || ""))) return;
      var type = (el.type || "").toLowerCase();
      if (!vis(el) || ["hidden", "submit", "button", "checkbox", "radio", "file"].indexOf(type) >= 0) return;
      if (type === "password") { out.push("a password field"); return; }
      var text = F().questionOf(el) + " " + (el.getAttribute("placeholder") || "") + " " + (el.getAttribute("aria-label") || "");
      if (BOT_CHECK.test(text)) out.push("a human-check question");
    });
    return out.filter(function (v, i, a) { return a.indexOf(v) === i; });
  }

  function groupFilled(el) {
    var name = el.name;
    var group = name ? Array.prototype.slice.call(document.querySelectorAll('input[type=radio][name="' + CSS.escape(name) + '"]')) : [el];
    return group.some(function (r) { return r.checked; });
  }

  function isEmpty(el) {
    var type = (el.type || "").toLowerCase();
    if (type === "checkbox") return !el.checked;
    if (type === "radio") return !groupFilled(el);
    if (type === "file") return !(el.files && el.files.length);
    if (el.tagName === "SELECT") {
      if (el.selectedIndex < 0) return true;
      var o = el.options[el.selectedIndex];
      return !el.value || /^(select|choose|please select|--)/i.test((o && o.text || "").trim());
    }
    var role = el.getAttribute("role");
    if (role === "combobox" || el.getAttribute("aria-haspopup") === "listbox") {
      if (String(el.value || "").trim()) return false;
      var wrap = el.closest("[class*='select' i], [class*='combobox' i], [class*='dropdown' i], [class*='field' i]");
      var chosen = wrap && wrap.querySelector("[class*='singleValue' i], [class*='single-value' i], [class*='selected' i], [class*='multiValue' i]");
      return !(chosen && F().textOf(chosen));
    }
    return !String(el.value || "").trim();
  }

  function clearHighlights() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-applykar-hl]"), function (n) {
      n.style.outline = n.getAttribute("data-applykar-hl") === "-" ? "" : n.getAttribute("data-applykar-hl");
      n.removeAttribute("data-applykar-hl");
    });
  }

  function highlight(el) {
    var target = (el.type === "radio" || el.type === "checkbox") ? (el.closest("fieldset, [role='group'], [role='radiogroup'], label") || el.parentElement || el) : el;
    if (!target.hasAttribute("data-applykar-hl")) target.setAttribute("data-applykar-hl", target.style.outline || "-");
    target.style.outline = "2px solid #e5484d";
    target.style.outlineOffset = "2px";
  }

  function scopeFor(submit) {
    return (submit && submit.closest("form")) || document;
  }

  /** Visible required controls that are empty, plus controls the AI/rules flagged as needs-you (data-applykar-flag), plus invalid ones. */
  function incomplete(scope) {
    var out = [], seenRadio = {};
    Array.prototype.forEach.call(scope.querySelectorAll("input, textarea, select, [role='combobox']"), function (el) {
      var type = (el.type || "").toLowerCase();
      if (["hidden", "submit", "image", "reset", "button"].indexOf(type) >= 0 && el.getAttribute("role") !== "combobox") return;
      if (el.disabled || inApplykarUi(el)) return;
      if (/g-recaptcha-response|h-captcha-response|cf-turnstile/i.test((el.name || "") + " " + (el.id || "") + " " + (el.className || ""))) return;
      if (el.closest("[class*='captcha' i], [id*='captcha' i], .g-recaptcha, .h-captcha, .cf-turnstile")) return;
      if (type === "file" ? !(vis(el) || (el.parentElement && vis(el.parentElement))) : (type !== "radio" && !vis(el))) return;
      if (type === "radio") { var k = el.name || F().questionOf(el); if (seenRadio[k]) return; seenRadio[k] = 1; }
      var label = F().questionOf(el) || el.name || "a required field";
      var required = F().isRequiredControl(el, label);
      var flagged = el.getAttribute("data-applykar-flag") === "1" || (type === "radio" && el.name && Array.prototype.some.call(document.querySelectorAll('input[type=radio][name="' + CSS.escape(el.name) + '"]'), function (r) { return r.getAttribute("data-applykar-flag") === "1"; }));
      var invalid = el.getAttribute("aria-invalid") === "true";
      var clean = label.replace(/\s*\*+\s*$/, "").slice(0, 80);
      if ((required || flagged) && isEmpty(el)) out.push({ el: el, label: clean, why: flagged ? "needs you" : "required" });
      else if (invalid) out.push({ el: el, label: clean, why: "invalid" });
    });
    return out;
  }

  function submitButton(scopeHint) {
    var cands = Array.prototype.filter.call(document.querySelectorAll("button, input[type=submit], input[type=button], [role=button], a[role=button]"), function (b) {
      if (inApplykarUi(b) || !vis(b)) return false;
      var text = (b.tagName === "INPUT" ? b.value : F().textOf(b)).trim();
      if (!text || text.length > 40 || NOT_SUBMIT.test(text)) return false;
      return SUBMIT_TEXT.test(text) || (b.type === "submit" && /^(submit|apply|send)\b/i.test(text));
    });
    if (!cands.length) return null;
    var inForm = cands.filter(function (b) { return b.closest("form") && (!scopeHint || b.closest("form").contains(scopeHint)); });
    var pool = inForm.length ? inForm : cands;
    // Prefer an explicit type=submit, then the last one on the page (the form's own button sits below the fields).
    return pool.filter(function (b) { return b.type === "submit"; })[0] || pool[pool.length - 1];
  }

  /**
   * state: "no-form" | "no-submit" | "manual" | "fields" | "captcha" | "disabled" | "ready".
   * Never "ready" while required/flagged fields are empty, a password or human check is present, or a visible captcha has no token.
   */
  function evaluate() {
    var anchor = document.querySelector("[data-applykar-done]");
    if (!anchor) return { state: "no-form", fields: [], reasons: [] };
    var submit = submitButton(anchor);
    var scope = scopeFor(submit);
    var manual = manualReasons(scope);
    var fields = incomplete(scope);
    var cap = captcha();
    if (!submit) return { state: "no-submit", submit: null, fields: fields, reasons: ["I can't find the Submit button"], captcha: cap };
    if (manual.length) return { state: "manual", submit: submit, fields: fields, reasons: manual, captcha: cap };
    if (fields.length) return { state: "fields", submit: submit, fields: fields, reasons: [], captcha: cap };
    if (cap.widget && !cap.solved) return { state: "captcha", submit: submit, fields: [], reasons: [], captcha: cap };
    if (submit.disabled || submit.getAttribute("aria-disabled") === "true") return { state: "disabled", submit: submit, fields: [], reasons: [], captcha: cap };
    return { state: "ready", submit: submit, fields: [], reasons: [], captcha: cap };
  }

  globalThis.ApplykarSubmit = { evaluate: evaluate, captcha: captcha, highlight: highlight, clearHighlights: clearHighlights, submitButton: submitButton, incomplete: incomplete, manualReasons: manualReasons };
})();
