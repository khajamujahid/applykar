/* Finish mode and Tailor & Fill. Applykar opens (or the popup starts) an application for this tab; this script loads the
 * stored answers, fills the form, asks Applykar for answers to anything it could not fill, and shows a banner.
 * Auto-submit (on by default): once the form is complete it presses the employer's own Submit button.
 * It never solves, clicks or bypasses a captcha: with one on the page it waits until you have completed it. */
(function () {
  if (window.__applykarFinish) return;
  window.__applykarFinish = true;
  var isTop = window === window.top;

  var m = /[#&]applykar=([0-9a-f-]{36})/i.exec(location.hash || "");
  if (m && isTop) {
    chrome.runtime.sendMessage({ type: "finish-start", appId: m[1] }, function () { boot(); });
    // Keep the employer URL clean.
    try { history.replaceState(null, "", location.pathname + location.search + location.hash.replace(/[#&]applykar=[0-9a-f-]{36}/i, "")); } catch (e) {}
  }

  var STEPS = ["Reading job", "Tailoring resume", "Filling", "Done"];
  var ui = null;
  var lastBanner = null;
  function stepLine(at, tone) {
    if (at == null || at < 0) return "";
    return STEPS.map(function (s, i) {
      var mark = i < at || at >= STEPS.length - 1 && i <= at ? "✓" : i === at ? (tone === "error" ? "✗" : "●") : "○";
      return mark + " " + s;
    }).join("   ");
  }

  function banner(state) {
    if (!isTop) { try { chrome.runtime.sendMessage({ type: "finish-banner", state: state }); } catch (e) {} return; }
    lastBanner = state;
    if (!ui) {
      var host = document.createElement("div");
      host.id = "applykar-finish-banner";
      host.style.cssText = "all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;";
      var root = host.attachShadow({ mode: "open" });
      root.innerHTML =
        '<style>.b{font:13px/1.4 system-ui,sans-serif;background:#2f2496;color:#fff;border-radius:10px;padding:10px 12px;max-width:360px;box-shadow:0 6px 24px rgba(0,0,0,.25)}' +
        '.b strong{display:block;font-size:13.5px}.s{opacity:.85;font-size:12px;margin-top:3px}.p{font-size:11.5px;margin-top:5px;opacity:.95;white-space:pre-wrap}.r{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}' +
        'button{font:inherit;border:0;border-radius:6px;padding:5px 9px;cursor:pointer;background:#fff;color:#2f2496;font-weight:600}button.g{background:transparent;color:#fff;border:1px solid #ffffff88;font-weight:400}.b.e{background:#a31d2b}.b.w{background:#7a4b00}.b.ok{background:#16603a}</style>' +
        '<div class="b" id="box"><strong id="t"></strong><div class="s" id="s"></div><div class="p" id="p"></div><div class="r"><button id="m" type="button">Mark as applied</button><button id="c" class="g" type="button" hidden>Stop auto-submit</button><button id="h" class="g" type="button">Hide</button></div></div>';
      document.documentElement.appendChild(host);
      root.getElementById("h").onclick = function () { host.remove(); ui = null; };
      root.getElementById("c").onclick = function () { chrome.runtime.sendMessage({ type: "finish-cancel" }); stopAuto("Auto-submit stopped for this page. Press Submit yourself."); };
      root.getElementById("m").onclick = function () {
        chrome.runtime.sendMessage({ type: "finish-applied", how: "button" }, function (r) {
          if (r && r.ok) banner({ title: "Marked as applied in Applykar.", sub: "You can close this tab.", done: true, step: 3 });
          else banner({ title: "Could not mark it applied.", sub: (r && r.error) || "Use the Mark as applied button on the Applykar page.", error: true });
        });
      };
      ui = { host: host, root: root };
    }
    ui.root.getElementById("t").textContent = state.title;
    ui.root.getElementById("s").textContent = state.sub || "";
    ui.root.getElementById("p").textContent = state.step != null ? stepLine(state.step, state.error ? "error" : "") : "";
    ui.root.getElementById("m").hidden = Boolean(state.done);
    ui.root.getElementById("c").hidden = !state.cancel;
    ui.root.getElementById("box").className = "b" + (state.error ? " e" : state.warn ? " w" : state.done ? " ok" : "");
    ui.host.style.display = "";
  }

  var filledTotal = 0, blankSet = {}, packet = null, matcher = null, started = false, applied = false, session = null;
  var autoSubmitOn = true, autoStopped = false, submitClicks = 0, lastFillAt = Date.now(), ticking = false, aiRounds = 0, aiUnavailable = false, asked = {}, countdown = null, clickedAt = 0;
  var flaggedLabels = [];
  // Read-only view for workday.js (same isolated world): has this frame finished filling for now?
  globalThis.ApplykarFinishState = function () { return { started: started, applied: applied, ticking: ticking, lastFillAt: lastFillAt, autoSubmitOn: autoSubmitOn, autoStopped: autoStopped, submitClicks: submitClicks }; };

  try {
    chrome.storage.local.get(["autoSubmit"], function (s) { autoSubmitOn = !s || s.autoSubmit !== false; });
    chrome.storage.onChanged.addListener(function (ch) { if (ch.autoSubmit) autoSubmitOn = ch.autoSubmit.newValue !== false; });
  } catch (e) {}

  function tf() { return Boolean(session && session.tailorFill); }

  function report() {
    var blanks = Object.keys(blankSet);
    var sub = "Filled " + filledTotal + " field" + (filledTotal === 1 ? "" : "s") + ".";
    if (blanks.length) sub += " Left blank: " + blanks.slice(0, 3).join(", ") + (blanks.length > 3 ? " +" + (blanks.length - 3) : "") + ".";
    if (autoSubmitOn && !autoStopped) banner({ title: "Filled by Applykar. I'll press Submit when the form is complete.", sub: sub + (aiUnavailable ? " AI answers are off (no key on the server yet)." : ""), step: tf() ? 2 : null, cancel: true });
    else banner({ title: "Filled by Applykar. Tick the captcha and press Submit.", sub: sub, step: tf() ? 3 : null });
  }

  function resumeFile() {
    return globalThis.ApplykarFill.b64ToFile(packet.resumeB64, packet.resume.filename || "Resume.pdf");
  }

  function strip(q) { return { label: q.label, options: q.options, kind: q.kind, required: q.required }; }

  /** One AI/rules round for visible questions no saved answer covers. Degrades quietly if the server has no AI key. */
  async function answerRound() {
    if (aiRounds >= 3 || !matcher) return false;
    var qs = globalThis.ApplykarFill.collectUnanswered(matcher).filter(function (q) { return !asked[q.label]; });
    if (!qs.length) return false;
    aiRounds++;
    qs.forEach(function (q) { asked[q.label] = 1; });
    if (isTop) banner({ title: "Answering " + qs.length + " more question" + (qs.length === 1 ? "" : "s") + "…", sub: packet.title + " · " + packet.company, step: tf() ? 2 : null });
    var resp = await chrome.runtime.sendMessage({ type: "finish-answers", questions: qs.map(strip) }).catch(function () { return null; });
    var key = globalThis.ApplykarFill.norm;
    var find = function (label) { return qs.filter(function (q) { var a = key(q.label), b = key(label); return a === b || (a && b && (a.indexOf(b) === 0 || b.indexOf(a) === 0)); })[0]; };
    if (!resp || resp.error) {
      aiUnavailable = true;
      qs.forEach(function (q) { if (q.required) q.els.forEach(function (el) { el.setAttribute("data-applykar-flag", "1"); }); });
      return false;
    }
    if (resp.ai === "unavailable") aiUnavailable = true;
    var added = 0;
    (resp.answers || []).forEach(function (a) { var q = find(a.label); if (q) { matcher.add(q.label, a.answer); added++; } });
    (resp.flagged || []).forEach(function (f) {
      var q = find(f.label);
      if (q) q.els.forEach(function (el) { el.setAttribute("data-applykar-flag", "1"); });
      flaggedLabels.push(f.label);
    });
    return added > 0;
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      var r = await globalThis.ApplykarFill.pass(packet, { matcher: matcher, resume: packet.resumeB64 ? resumeFile : null });
      var gained = r.filled;
      r.blank.forEach(function (b) { blankSet[b] = 1; });
      if (await answerRound()) {
        var r2 = await globalThis.ApplykarFill.pass(packet, { matcher: matcher, resume: packet.resumeB64 ? resumeFile : null });
        gained += r2.filled;
        r2.blank.forEach(function (b) { blankSet[b] = 1; });
      }
      // Fields that got filled drop out of the blank list.
      Object.keys(blankSet).forEach(function (b) { /* kept as seen; the submit check reads the live DOM */ });
      filledTotal += gained;
      if (gained > 0) { lastFillAt = Date.now(); if (!isTop) chrome.runtime.sendMessage({ type: "finish-filled", n: gained }); }
      if (isTop && !countdown && !submitState) report();
    } finally { ticking = false; }
  }

  var submitState = null; // the last auto-submit status shown by this frame

  function stopAuto(text, quiet) {
    autoStopped = true;
    if (countdown) { clearTimeout(countdown); countdown = null; }
    if (globalThis.ApplykarSubmit) globalThis.ApplykarSubmit.clearHighlights();
    submitState = "stopped";
    if (!quiet) banner({ title: "Filled by Applykar.", sub: text, step: tf() ? 3 : null });
  }

  function listLabels(fields) {
    var names = fields.map(function (f) { return f.label; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
    return names.slice(0, 4).join(", ") + (names.length > 4 ? " +" + (names.length - 4) + " more" : "");
  }

  function showSubmit(ev) {
    var S = globalThis.ApplykarSubmit;
    S.clearHighlights();
    if (ev.state === "fields") {
      ev.fields.forEach(function (f) { S.highlight(f.el); });
      var needs = ev.fields.some(function (f) { return f.why === "needs you"; });
      submitState = "fields";
      banner({ title: needs ? "Waiting for you: answer the highlighted questions." : "Waiting for you: fill the highlighted fields.", sub: listLabels(ev.fields) + ". I'll press Submit once they're done.", warn: true, step: tf() ? 2 : null, cancel: true });
    } else if (ev.state === "captcha") {
      if (submitState !== "captcha") { try { chrome.runtime.sendMessage({ type: "needs-click", title: packet ? packet.title + " · " + packet.company : "" }); } catch (e) {} }
      submitState = "captcha";
      banner({ title: "Waiting for you: complete the captcha.", sub: "I never touch the captcha. As soon as it is done I'll press Submit.", warn: true, step: tf() ? 2 : null, cancel: true });
    } else if (ev.state === "manual") {
      submitState = "manual";
      banner({ title: "Your turn: press Submit yourself.", sub: "This form has " + ev.reasons.join(" and ") + ", so I won't auto-submit.", warn: true, step: tf() ? 3 : null });
    } else if (ev.state === "no-submit") {
      submitState = "no-submit";
      banner({ title: "Filled. Press Submit yourself.", sub: (ev.fields.length ? "Still empty: " + listLabels(ev.fields) + ". " : "") + "I couldn't find a single Submit button (multi-step form?).", warn: true, step: tf() ? 3 : null });
      ev.fields.forEach(function (f) { S.highlight(f.el); });
    } else if (ev.state === "disabled") {
      submitState = "disabled";
      banner({ title: "Waiting: the Submit button is still disabled.", sub: "The form isn't ready yet; I'll press it once it is.", warn: true, step: tf() ? 2 : null, cancel: true });
    }
  }

  // ---- hands agent (map-fields) + emailed codes ----
  var agentRounds = 0, agentBusy = false, agentLastAt = 0, agentSeen = {}, agentPrev = { rejected: [], failed: [] };
  var WORKDAY = /\.(myworkdayjobs|myworkdaysite)\.com$/i.test(location.hostname);
  function agentStep(ev) {
    var A = globalThis.ApplykarAgent;
    if (!A || !isTop && !document.querySelector("form") || agentBusy || agentRounds >= 10 || Date.now() - agentLastAt < 4000 || aiUnavailable) return false;
    var snap = A.snapshot();
    if (!snap.nodes.length) return false;
    var empty = (ev.fields || []).map(function (f) { return f.label; });
    var key = A.fingerprint(snap) + "#" + empty.join("|");
    agentSeen[key] = (agentSeen[key] || 0) + 1;
    if (agentSeen[key] > 2) return false; // same page, same empties: stop looping and hand it to you
    agentBusy = true; agentRounds++; agentLastAt = Date.now();
    if (isTop) banner({ title: "Working through the form…", sub: "Applykar's agent is filling step " + (snap.steps[0] || agentRounds) + ". I never touch captchas or the final Submit.", step: tf() ? 2 : null, cancel: true });
    chrome.runtime.sendMessage({ type: "agent-map", body: { url: snap.url, title: snap.title, headings: snap.headings, steps: snap.steps, errors: snap.errors, fields: snap.nodes, empty: empty, final: ev.state === "fields" || ev.state === "captcha", resume: Boolean(packet && packet.resumeB64), rejected: agentPrev.rejected, failed: agentPrev.failed } }).then(async function (r) {
      if (!r || r.error) { if (r && r.ai === "unavailable") aiUnavailable = true; return; }
      var actions = (r.actions || []).filter(function (a) { return !(WORKDAY && a.action === "click"); }); // workday.js owns Workday's Next
      var out = await A.execute(actions, packet && packet.resumeB64 ? resumeFile() : null);
      agentPrev = { rejected: r.refused || [], failed: out.failed };
      if (out.ran) lastFillAt = Date.now();
      (r.needs_info || []).forEach(function (q) { flaggedLabels.push(q); });
    }).catch(function () {}).finally(function () { agentBusy = false; setTimeout(tick, 800); });
    return true;
  }

  var otpBusy = false, otpDone = 0;
  function otpStep() {
    var A = globalThis.ApplykarAgent;
    if (!A || otpBusy || otpDone >= 2) return false;
    var field = A.otpField();
    if (!field || !field.input) return false;
    otpBusy = true; otpDone++;
    if (isTop) banner({ title: "Waiting for the emailed code…", sub: "Applykar reads it from your connected Gmail and types it in (up to 3 minutes).", step: tf() ? 2 : null, cancel: true });
    chrome.runtime.sendMessage({ type: "otp-wait", since: Date.now() - 120000 }).then(function (r) {
      if (r && r.code) { A.typeCode(field, r.code); lastFillAt = Date.now(); if (isTop) banner({ title: "Code entered.", sub: "Continuing the application…", step: tf() ? 2 : null }); }
      else if (isTop) banner({ title: "No code arrived.", sub: (r && r.reason) || "Type the emailed code yourself, then I'll continue.", warn: true, step: tf() ? 2 : null });
    }).catch(function () {}).finally(function () { otpBusy = false; });
    return true;
  }

  function autoStep() {
    if (applied || autoStopped || !autoSubmitOn || !started || ticking || countdown) return;
    var S = globalThis.ApplykarSubmit;
    if (!S) return;
    if (clickedAt && Date.now() - clickedAt < 9000) return;
    if (Date.now() - lastFillAt < 2500) return;
    if (otpStep()) return;
    var ev = S.evaluate();
    if (ev.state !== "captcha" && submitState === "captcha") { try { chrome.runtime.sendMessage({ type: "clear-click" }); } catch (e) {} }
    if (ev.state === "no-form") { agentStep(ev); return; }
    if (ev.state !== "ready") {
      // Multi-step form or fields the rules could not fill: let the hands agent try before asking you.
      if ((ev.state === "no-submit" || (ev.state === "fields" && !ev.fields.some(function (f) { return f.why === "needs you"; }))) && agentStep(ev)) return;
      showSubmit(ev);
      return;
    }
    if (submitClicks >= 2) { stopAuto("I pressed Submit twice and the page did not confirm. Check the form and press Submit yourself."); return; }
    S.clearHighlights();
    submitState = "countdown";
    var n = 3;
    var tickDown = function () {
      if (!autoSubmitOn || autoStopped || applied) { countdown = null; return; }
      if (n > 0) {
        banner({ title: "Pressing Submit in " + n + "…", sub: "Everything required is filled. Stop me if you want to review first.", step: tf() ? 2 : null, cancel: true });
        n--; countdown = setTimeout(tickDown, 1000); return;
      }
      countdown = null;
      var fresh = S.evaluate();
      if (fresh.state !== "ready") { submitState = null; return; }
      submitClicks++; clickedAt = Date.now();
      submitState = "clicked";
      banner({ title: "Submitted. Waiting for the confirmation page…", sub: "Applykar pressed the employer's Submit button.", step: tf() ? 2 : null });
      fresh.submit.click();
    };
    tickDown();
  }

  async function run() {
    if (started) return;
    started = true;
    var info = await chrome.runtime.sendMessage({ type: "finish-get" });
    if (!info || info.error || !info.packet) { started = false; return; }
    packet = info.packet;
    session = info.session || null;
    if (info.resumeB64) packet.resumeB64 = info.resumeB64;
    matcher = new globalThis.ApplykarFill.Matcher(packet);
    try { var st = document.createElement("style"); st.textContent = "#applykar-root{display:none!important}"; document.documentElement.appendChild(st); } catch (e) {}
    if (isTop) banner({ title: "Applykar is filling this form…", sub: packet.title + " · " + packet.company + (packet.resume && packet.resume.available ? (packet.resume.tailored ? " · tailored resume" : " · original resume") : ""), step: tf() ? 2 : null });
    await tick();
    // Late-rendering fields (single-page apps, multi-step forms).
    var timer = null, last = Date.now();
    var obs = new MutationObserver(function () {
      clearTimeout(timer);
      timer = setTimeout(function () { if (Date.now() - last > 600) { last = Date.now(); tick(); } }, 700);
      if (!applied && globalThis.ApplykarFill.looksSubmitted()) confirmed();
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    setInterval(function () { if (!applied && globalThis.ApplykarFill.looksSubmitted()) confirmed(); }, 2500);
    setInterval(autoStep, 1000);
    setTimeout(tick, 2500);
    setTimeout(tick, 6000);
  }

  function confirmed() {
    if (applied || (filledTotal === 0 && !isTop)) return;
    applied = true;
    if (countdown) { clearTimeout(countdown); countdown = null; }
    if (globalThis.ApplykarSubmit) globalThis.ApplykarSubmit.clearHighlights();
    var auto = submitClicks > 0;
    chrome.runtime.sendMessage({ type: "finish-applied", how: "confirmation-page", auto: auto }, function (r) {
      if (isTop) banner(r && r.ok ? { title: "Done. Submitted and marked as applied in Applykar.", sub: "You can close this tab.", done: true, step: tf() ? 3 : null } : { title: "Looks submitted.", sub: "Press Mark as applied to record it.", step: tf() ? 3 : null });
    });
  }

  chrome.runtime.onMessage.addListener(function (msg) {
    if (!msg) return;
    if (msg.type === "tf-run") { if (!started) boot(); return; }
    if (msg.type === "tf-cancel") { if (!isTop) stopAuto("", true); return; }
    if (msg.type === "show-captcha") { if (globalThis.ApplykarAgent) globalThis.ApplykarAgent.showCaptcha(); return; }
    if (!isTop) return;
    if (msg.type === "finish-filled-from-frame") { filledTotal += msg.n; report(); }
    if (msg.type === "finish-done") banner({ title: "Done. Submitted and marked as applied in Applykar.", sub: "You can close this tab.", done: true, step: tf() ? 3 : null });
    if (msg.type === "finish-banner" && msg.state) banner(msg.state);
    if (msg.type === "tf-progress") {
      var map = { reading: 0, tailoring: 1, filling: 2, opening: 2 };
      banner({ title: msg.title, sub: msg.sub || "", step: map[msg.stage] != null ? map[msg.stage] : (msg.error ? 0 : null), error: Boolean(msg.error), warn: Boolean(msg.warn) });
    }
  });

  function boot() {
    chrome.runtime.sendMessage({ type: "finish-active" }, function (r) {
      if (chrome.runtime.lastError || !r || !r.active) return;
      run();
    });
  }
  if (!(m && isTop)) boot();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { if (!started && !(m && isTop)) boot(); });
})();
