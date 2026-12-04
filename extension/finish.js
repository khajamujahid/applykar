/* Finish mode. Applykar's "Finish application" link opens the employer form with #applykar=<application id>.
 * This script remembers that for the tab, loads the stored answers, fills the form, and shows a banner.
 * It never solves or touches a captcha and never presses Submit. */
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

  var ui = null;
  function banner(state) {
    if (!isTop) return;
    if (!ui) {
      var host = document.createElement("div");
      host.id = "applykar-finish-banner";
      host.style.cssText = "all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;";
      var root = host.attachShadow({ mode: "open" });
      root.innerHTML =
        '<style>.b{font:13px/1.4 system-ui,sans-serif;background:#2f2496;color:#fff;border-radius:10px;padding:10px 12px;max-width:340px;box-shadow:0 6px 24px rgba(0,0,0,.25)}' +
        '.b strong{display:block;font-size:13.5px}.s{opacity:.85;font-size:12px;margin-top:3px}.r{display:flex;gap:8px;margin-top:8px}' +
        'button{font:inherit;border:0;border-radius:6px;padding:5px 9px;cursor:pointer;background:#fff;color:#2f2496;font-weight:600}button.g{background:transparent;color:#fff;border:1px solid #ffffff88;font-weight:400}</style>' +
        '<div class="b"><strong id="t"></strong><div class="s" id="s"></div><div class="r"><button id="m" type="button">Mark as applied</button><button id="h" class="g" type="button">Hide</button></div></div>';
      document.documentElement.appendChild(host);
      root.getElementById("h").onclick = function () { host.remove(); ui = null; };
      root.getElementById("m").onclick = function () {
        chrome.runtime.sendMessage({ type: "finish-applied", how: "button" }, function (r) {
          if (r && r.ok) banner({ title: "Marked as applied in Applykar.", sub: "You can close this tab.", done: true });
          else banner({ title: "Could not mark it applied.", sub: (r && r.error) || "Use the Mark as applied button on the Applykar page.", error: true });
        });
      };
      ui = { host: host, root: root };
    }
    ui.root.getElementById("t").textContent = state.title;
    ui.root.getElementById("s").textContent = state.sub || "";
    ui.root.getElementById("m").hidden = Boolean(state.done);
    ui.host.style.display = "";
  }

  var filledTotal = 0, blankSet = {}, packet = null, matcher = null, started = false, applied = false;

  function report() {
    var blanks = Object.keys(blankSet);
    var sub = "Filled " + filledTotal + " field" + (filledTotal === 1 ? "" : "s") + ". The captcha and Submit are yours.";
    if (blanks.length) sub += " Left blank: " + blanks.slice(0, 3).join(", ") + (blanks.length > 3 ? " +" + (blanks.length - 3) : "") + ".";
    banner({ title: "Filled by Applykar — tick the captcha and press Submit.", sub: sub });
  }

  function resumeFile() {
    return globalThis.ApplykarFill.b64ToFile(packet.resumeB64, packet.resume.filename || "Resume.pdf");
  }

  async function run() {
    if (started) return;
    started = true;
    var info = await chrome.runtime.sendMessage({ type: "finish-get" });
    if (!info || info.error || !info.packet) { started = false; return; }
    packet = info.packet;
    if (info.resumeB64) packet.resumeB64 = info.resumeB64;
    matcher = new globalThis.ApplykarFill.Matcher(packet);
    try { var st = document.createElement("style"); st.textContent = "#applykar-root{display:none!important}"; document.documentElement.appendChild(st); } catch (e) {}
    if (isTop) banner({ title: "Applykar is filling this form…", sub: packet.title + " · " + packet.company });
    var ctx = { matcher: matcher, resume: packet.resumeB64 ? resumeFile : null };
    var passes = 0;
    var tick = async function () {
      passes++;
      var r = await globalThis.ApplykarFill.pass(packet, ctx);
      filledTotal += r.filled;
      r.blank.forEach(function (b) { blankSet[b] = 1; });
      if (r.filled > 0 && !isTop) chrome.runtime.sendMessage({ type: "finish-filled", n: r.filled });
      if (isTop) report();
    };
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
    setTimeout(tick, 2500);
    setTimeout(tick, 6000);
  }

  function confirmed() {
    if (applied || (filledTotal === 0 && !isTop)) return;
    applied = true;
    chrome.runtime.sendMessage({ type: "finish-applied", how: "confirmation-page" }, function (r) {
      if (isTop) banner(r && r.ok ? { title: "Submitted. Marked as applied in Applykar.", sub: "You can close this tab.", done: true } : { title: "Looks submitted.", sub: "Press Mark as applied to record it." });
    });
  }

  chrome.runtime.onMessage.addListener(function (msg) {
    if (!isTop || !msg) return;
    if (msg.type === "finish-filled-from-frame") { filledTotal += msg.n; report(); }
    if (msg.type === "finish-done") banner({ title: "Submitted. Marked as applied in Applykar.", sub: "You can close this tab.", done: true });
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
