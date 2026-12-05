/* Workday engine for Applykar-started tabs on *.myworkdayjobs.com / *.myworkdaysite.com (top frame only).
 * Apply -> Apply Manually -> sign in (saved password, fallback once) or create the account -> verify-email link from his
 * inbox -> on each step: wait for finish.js to fill, stop on errors / empty required fields, click Next once per step.
 * Never touches a captcha. Never clicks Next twice on the same step. Submit only with auto-submit on, once. */
(function () {
  if (window.__applykarWorkday || window !== window.top) return;
  if (!/(^|\.)(myworkdayjobs|myworkdaysite)\.com$/i.test(location.hostname)) return;
  window.__applykarWorkday = true;
  var L = globalThis.ApplykarWorkdayLogic;
  var st = null, busyUntil = 0, lastPause = "", verifyTries = 0, verifyBusy = false, loginBusy = false, confirmedSent = false;

  function send(m) { return chrome.runtime.sendMessage(m).catch(function () { return null; }); }
  function vis(el) { if (!el) return false; var r = el.getBoundingClientRect(); var cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; }
  function q(sel) { var list = document.querySelectorAll(sel); for (var i = 0; i < list.length; i++) if (vis(list[i])) return list[i]; return null; }
  function scope() { var d = q("[role='dialog'], [aria-modal='true']"); return d && d.querySelector("[data-automation-id='password']") ? d : document; }
  function aid(id, root) { var list = (root || document).querySelectorAll("[data-automation-id='" + id + "']"); for (var i = 0; i < list.length; i++) if (vis(list[i])) return list[i]; return null; }
  function setValue(el, value) {
    var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    el.focus(); setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); el.dispatchEvent(new Event("blur", { bubbles: true }));
  }
  function banner(title, sub, tone) { send({ type: "finish-banner", state: { title: title, sub: sub || "", warn: tone === "warn", error: tone === "error", step: 2 } }); }
  function save() { return send({ type: "wd-state-set", state: st }); }
  function errorsText() {
    var nodes = document.querySelectorAll("[data-automation-id='errorMessage'], [data-automation-id='errorBanner'], [data-automation-id='errorList'], [data-automation-id='formError']");
    var out = []; for (var i = 0; i < nodes.length; i++) if (vis(nodes[i])) out.push(nodes[i].innerText || ""); return out.join(" ").trim();
  }
  function nextButton() {
    return aid("pageFooterNextButton") || aid("bottom-navigation-next-button") ||
      Array.prototype.filter.call(document.querySelectorAll("button"), function (b) { return vis(b) && /^(next|save and continue|continue|submit)$/i.test((b.innerText || "").trim()); })[0] || null;
  }
  function captchaPresent() { var S = globalThis.ApplykarSubmit; if (!S) return false; var c = S.captcha(); return Boolean(c.widget && !c.solved); }
  function snapshot() {
    var root = scope();
    var fields = Array.prototype.map.call(document.querySelectorAll("[data-automation-id^='formField-']"), function (n) { return n.getAttribute("data-automation-id"); });
    var heading = (q("[data-automation-id='pageHeader'] h2, h2, h3") || {}).innerText || "";
    var next = nextButton();
    var fin = globalThis.ApplykarFinishState ? globalThis.ApplykarFinishState() : null;
    var S = globalThis.ApplykarSubmit;
    var empties = next && S ? S.incomplete(document) : [];
    var text = (document.body && document.body.innerText || "").slice(0, 6000);
    var errs = errorsText();
    return {
      confirm: L.CONFIRM_RE.test(text) && !next,
      adventure: Boolean(aid("adventureButton")),
      applyManually: Boolean(aid("applyManually")),
      signInWithEmail: Boolean(aid("SignInWithEmailButton")),
      password: Boolean(aid("password", root)),
      creating: Boolean(aid("verifyPassword", root)),
      verifyText: L.VERIFY_RE.test(text),
      errorsText: errs, errors: Boolean(errs) && !aid("password", root),
      nextText: next ? (next.innerText || "").trim() : "",
      emptyRequired: empties.length > 0, empties: empties,
      captcha: captchaPresent(),
      sig: L.stepSignature(heading, location.pathname, fields),
      clicked: st.clicked || {}, auth: st.auth || {},
      idle: Boolean(fin && fin.started && !fin.ticking && Date.now() - fin.lastFillAt > 3000),
      autoSubmit: Boolean(fin ? fin.autoSubmitOn && !fin.autoStopped : false),
      submitted: Boolean(st.submitted), clickedAdventure: Boolean(st.clickedAdventure), clickedManual: Boolean(st.clickedManual),
      _next: next,
    };
  }

  async function login(which, mode) {
    loginBusy = true;
    try {
      var creds = await send({ type: "wd-login" });
      if (!creds || creds.error || !creds.password) { st.auth.primaryCreate = st.auth.primarySignIn = st.auth.fallback = true; await save(); banner("Sign in to Workday yourself.", (creds && creds.error) || "No saved Workday password.", "warn"); return; }
      st.auth.hasFallback = Boolean(creds.fallback);
      var pw = which === "fallback" ? creds.fallback : creds.password;
      if (mode === "create") st.auth.primaryCreate = true; else if (which === "fallback") st.auth.fallback = true; else st.auth.primarySignIn = true;
      st.authAt = st.authAt || Date.now();
      await save();
      var root = scope();
      var email = aid("email", root), pass = aid("password", root), verify = aid("verifyPassword", root);
      if (email && !email.value) setValue(email, creds.email);
      if (pass) setValue(pass, pw);
      if (verify) setValue(verify, pw);
      var consent = aid("createAccountCheckbox", root);
      if (consent && consent.getAttribute("aria-checked") !== "true" && !consent.checked) consent.click();
      banner(mode === "create" ? "Creating your Workday account…" : which === "fallback" ? "Signing in to Workday (second saved password)…" : "Signing in to Workday…", "Using the career-site password saved in Applykar Settings.");
      var submit = aid("createAccountSubmitButton", root) || aid("signInSubmitButton", root) ||
        Array.prototype.filter.call(root.querySelectorAll("button, [role='button']"), function (b) { return vis(b) && (verify ? /^create account$/i : /^sign in$/i).test((b.innerText || "").trim()); }).pop();
      var clickFilter = submit && submit.parentElement && submit.parentElement.querySelector("[data-automation-id='click_filter']");
      (clickFilter || submit) && (clickFilter || submit).click();
      busyUntil = Date.now() + 5000;
    } finally { loginBusy = false; }
  }

  async function verifyEmail() {
    if (verifyBusy) return;
    if (verifyTries >= 4) { pause("verify", "Open the Workday verification email, click its link, then press Start Queue again (or finish here)."); return; }
    verifyBusy = true; verifyTries++;
    banner("Waiting for Workday's verification email…", "Reading your connected inbox for the link (try " + verifyTries + " of 4).");
    var r = await send({ type: "wd-verify", since: st.authAt || Date.now() - 600000 });
    verifyBusy = false;
    if (r && r.link) { st.verified = true; await save(); location.href = r.link; }
  }

  function pause(reason, text) {
    if (lastPause === reason + "|" + location.pathname) return;
    lastPause = reason + "|" + location.pathname;
    banner("Waiting for you on Workday.", text, "warn");
  }

  async function step() {
    if (!st || loginBusy || Date.now() < busyUntil) return;
    var snap = snapshot();
    var d = L.decide(snap);
    var S = globalThis.ApplykarSubmit;
    if (d.action !== "pause") lastPause = "";
    switch (d.action) {
      case "confirm":
        if (!confirmedSent) { confirmedSent = true; send({ type: "finish-applied", how: "confirmation-page", auto: Boolean(st.submitted) }); }
        return;
      case "click-adventure": st.clickedAdventure = true; await save(); aid("adventureButton").click(); busyUntil = Date.now() + 3000; return;
      case "click-apply-manually": st.clickedManual = true; await save(); aid("applyManually").click(); busyUntil = Date.now() + 3000; return;
      case "click-signin-email": aid("SignInWithEmailButton").click(); busyUntil = Date.now() + 2500; return;
      case "switch-to-signin": {
        st.auth.switched = true; await save();
        var link = aid("signInLink") || Array.prototype.filter.call(document.querySelectorAll("a, button"), function (b) { return vis(b) && /^sign in$/i.test((b.innerText || "").trim()); })[0];
        if (link) link.click();
        busyUntil = Date.now() + 2500; return;
      }
      case "login": await login(d.password, d.mode); return;
      case "verify-email": await verifyEmail(); return;
      case "pause":
        if (d.reason === "errors") pause("errors", "Workday shows an error on this step. Fix it and press Next yourself; I won't click Next again here.");
        else if (d.reason === "required") { snap.empties.forEach(function (f) { S && S.highlight(f.el); }); pause("required", "Fill the highlighted fields, then press Next. " + snap.empties.slice(0, 3).map(function (f) { return f.label; }).join(", ")); }
        else if (d.reason === "same-step") pause("same-step", "I pressed Next once and Workday stayed on this step. Check it and press Next yourself.");
        else if (d.reason === "signin") pause("signin", "Workday didn't accept the saved password(s). Sign in or create the account yourself; I'll continue after.");
        else if (d.reason === "review") pause("review", "Review your application and press Submit (auto-submit is off).");
        else if (d.reason === "submitted-no-confirm") pause("submitted", "I pressed Submit once. If Workday shows an error, fix it and press Submit yourself.");
        return;
      case "next":
        st.clicked = st.clicked || {}; st.clicked[snap.sig] = 1; await save();
        banner("Workday: going to the next step…", snap.nextText);
        snap._next.click(); busyUntil = Date.now() + 3500; return;
      case "submit":
        st.submitted = true; await save();
        banner("Submitting on Workday…", "Everything required is filled.");
        snap._next.click(); busyUntil = Date.now() + 6000; return;
      default: return;
    }
  }

  async function boot() {
    var r = await send({ type: "finish-active" });
    if (!r || !r.active) return;
    var got = await send({ type: "wd-state-get" });
    st = (got && got.state) || { clicked: {}, auth: {} };
    st.clicked = st.clicked || {}; st.auth = st.auth || {};
    setInterval(function () { step().catch(function () {}); }, 1500);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
