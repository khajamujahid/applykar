async function settings() {
  return chrome.storage.local.get(["baseUrl", "token"]);
}

async function api(path, options) {
  const stored = await settings();
  if (!stored.baseUrl || !stored.token) return { error: "Pair the extension from Applykar settings." };
  const response = await fetch(stored.baseUrl.replace(/\/$/, "") + path, {
    method: options?.method || "GET",
    headers: {
      authorization: "Bearer " + stored.token,
      "content-type": "application/json",
    },
    body: options?.body ? JSON.stringify(options.body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) return { error: payload.error || "Applykar refused the request." };
  return payload;
}

async function finishSession(tabId) {
  const key = "finish:" + tabId;
  const got = await chrome.storage.session.get(key);
  return got[key] || null;
}

async function finishGet(tabId) {
  const session = await finishSession(tabId);
  if (!session) return { error: "No application attached to this tab." };
  const out = await finishPacketFor(session);
  return out.error ? out : { ...out, session: { tailorFill: Boolean(session.tailorFill) } };
}

async function finishPacketFor(session) {
  const packet = await api("/api/extension/finish/" + session.appId);
  if (packet.error) return packet;
  let resumeB64 = null;
  if (packet.resume && packet.resume.available) {
    const stored = await settings();
    const response = await fetch(stored.baseUrl.replace(/\/$/, "") + "/api/extension/finish/" + session.appId + "/resume", {
      headers: { authorization: "Bearer " + stored.token },
    });
    if (response.ok) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      resumeB64 = btoa(bin);
    }
  }
  return { packet, resumeB64 };
}

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(["finish:" + tabId, "wd:" + tabId]));

// ---- Tailor & Fill -------------------------------------------------------------------------------------------
// Reads the job on the page, saves it in Applykar, tailors the resume, then lets finish.js fill (and optionally submit) the form.

let keepAliveTimer = null;
let activeFlows = 0;
function keepAlive(on) {
  activeFlows += on ? 1 : -1;
  if (activeFlows > 0 && !keepAliveTimer) keepAliveTimer = setInterval(() => chrome.runtime.getPlatformInfo(() => undefined), 20000);
  if (activeFlows <= 0 && keepAliveTimer) { clearInterval(keepAliveTimer); keepAliveTimer = null; activeFlows = 0; }
}

function progress(tabId, stage, title, sub, extra) {
  return chrome.tabs.sendMessage(tabId, { type: "tf-progress", stage, title, sub: sub || "", ...(extra || {}) }, { frameId: 0 }).catch(() => undefined);
}

const PAGE_FILES = ["page-logic.js", "content.js", "workday-logic.js", "workday.js"];
const FRAME_FILES = ["autofill.js", "submit.js", "agent.js", "finish.js"];

/** Pages that were open before the extension was installed or updated have no content scripts yet; add them. */
async function ensureScripts(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: FRAME_FILES });
    await chrome.scripting.executeScript({ target: { tabId }, files: PAGE_FILES });
  } catch (error) { /* chrome:// pages and the Web Store cannot be scripted */ }
}

async function askTab(tabId, message) {
  const once = () => chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => null);
  let reply = await once();
  if (!reply) { await ensureScripts(tabId); await new Promise((r) => setTimeout(r, 400)); reply = await once(); }
  return reply;
}

const HANDS_OFF = /(^|\.)(linkedin|indeed)\.com$/i;

async function tailorFill(tabId) {
  keepAlive(true);
  try {
    const stored = await settings();
    if (!stored.baseUrl || !stored.token) { await progress(tabId, "reading", "Pair the extension first.", "Open the Applykar popup and paste the pairing token.", { error: true }); return { error: "Not paired" }; }
    const tab = await chrome.tabs.get(tabId);
    let host = "";
    try { host = new URL(tab.url).hostname; } catch (e) { /* ignore */ }
    if (!/^https?:/.test(tab.url || "")) return { error: "Open a job page first." };
    if (HANDS_OFF.test(host)) {
      await progress(tabId, "reading", "Applykar doesn't fill LinkedIn or Indeed.", "Open the employer's own application link, then run Tailor & Fill there.", { error: true });
      return { error: "Hands-off site" };
    }
    await ensureScripts(tabId);
    await progress(tabId, "reading", "Reading job…", tab.title || "");
    const job = await askTab(tabId, { type: "tf-read" });
    if (!job || job.error) {
      await progress(tabId, "reading", "Couldn't read this page.", "Reload it and try again.", { error: true });
      return { error: "Could not read the page" };
    }
    const started = await api("/api/extension/tailor-fill", { method: "POST", body: job.job });
    if (started.error) { await progress(tabId, "reading", "Applykar couldn't save this job.", started.error, { error: true }); return started; }
    if (started.alreadyApplied) {
      await progress(tabId, "reading", "Already applied to this job.", "It is marked " + String(started.status).replace(/_/g, " ") + " in Applykar, so I stopped.", { warn: true });
      return { ok: true, alreadyApplied: true };
    }
    await chrome.storage.session.set({ ["finish:" + tabId]: { appId: started.applicationId, at: Date.now(), tailorFill: true } });
    await progress(tabId, "tailoring", "Tailoring your resume…", job.job.title + " · " + job.job.company);
    const tailored = await api("/api/extension/finish/" + started.applicationId + "/tailor", { method: "POST" });
    let note = "Resume tailored";
    if (tailored.error) note = "Tailoring unavailable (" + tailored.error + "). Using your original resume";
    else if (!tailored.tailored) note = tailored.fallback === "original" ? "Couldn't tailor it. Using your original resume" : "No resume on file to upload";
    else if (tailored.score != null) note = "Resume tailored (match " + tailored.score + "%)";
    await progress(tabId, "filling", "Filling the application…", note);
    // A posting with an Apply link: open the form. A page that already has the form: fill it where it is.
    const opened = await askTab(tabId, { type: "tf-apply" });
    if (opened && opened.mode === "link" && opened.href) {
      await progress(tabId, "opening", "Opening the application form…", note);
      await chrome.tabs.update(tabId, { url: opened.href });
    } else {
      chrome.tabs.sendMessage(tabId, { type: "tf-run" }).catch(() => undefined);
    }
    return { ok: true, applicationId: started.applicationId, opened: opened ? opened.mode : "none" };
  } catch (error) {
    await progress(tabId, "reading", "Tailor & Fill stopped.", error && error.message ? error.message : "Something went wrong.", { error: true });
    return { error: "Failed" };
  } finally {
    keepAlive(false);
  }
}

// A click on the page's Apply button can open the form in a new tab: carry the session over to it.
chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.openerTabId == null) return;
  const parent = await finishSession(tab.openerTabId);
  if (parent && parent.tailorFill) await chrome.storage.session.set({ ["finish:" + tab.id]: { ...parent, at: Date.now() } });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab && sender.tab.id;
  if (message.type === "finish-start" && tabId != null) {
    chrome.storage.session.set({ ["finish:" + tabId]: { appId: message.appId, at: Date.now() } }).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "finish-active" && tabId != null) {
    finishSession(tabId).then((s) => sendResponse({ active: Boolean(s) }));
    return true;
  }
  if (message.type === "finish-get" && tabId != null) {
    finishGet(tabId).then(sendResponse);
    return true;
  }
  if (message.type === "finish-filled" && tabId != null) {
    chrome.tabs.sendMessage(tabId, { type: "finish-filled-from-frame", n: message.n }, { frameId: 0 }).catch(() => undefined);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === "tf-start") {
    const target = message.tabId != null ? message.tabId : tabId;
    if (target == null) { sendResponse({ error: "No tab" }); return false; }
    tailorFill(target);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === "finish-answers" && tabId != null) {
    finishSession(tabId).then(async (s) => {
      if (!s) return sendResponse({ error: "No application attached to this tab." });
      sendResponse(await api("/api/extension/finish/" + s.appId + "/answers", { method: "POST", body: { questions: message.questions } }));
    });
    return true;
  }
  if (message.type === "finish-banner" && tabId != null) {
    chrome.tabs.sendMessage(tabId, { type: "finish-banner", state: message.state }, { frameId: 0 }).catch(() => undefined);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === "finish-cancel" && tabId != null) {
    chrome.tabs.sendMessage(tabId, { type: "tf-cancel" }).catch(() => undefined);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === "finish-applied" && tabId != null) {
    finishSession(tabId).then(async (s) => {
      if (!s) return sendResponse({ error: "No application attached to this tab." });
      const result = await api("/api/extension/finish/" + s.appId + "/applied", { method: "POST", body: { how: message.how, auto: message.auto === true } });
      if (!result.error) chrome.tabs.sendMessage(tabId, { type: "finish-done" }, { frameId: 0 }).catch(() => undefined);
      if (!result.error) { clearClick(tabId); captureProof(tabId, s.appId); }
      sendResponse(result);
      if (!result.error) queueOnApplied(s.appId);
    });
    return true;
  }
  if (message.type === "wd-state-get" && tabId != null) {
    chrome.storage.session.get("wd:" + tabId).then((got) => sendResponse({ state: got["wd:" + tabId] || null }));
    return true;
  }
  if (message.type === "wd-state-set" && tabId != null) {
    chrome.storage.session.set({ ["wd:" + tabId]: message.state || null }).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === "wd-login" && tabId != null) {
    // The saved Workday login, only for this tab's own application and only on a Workday host (checked server-side too).
    finishSession(tabId).then(async (s) => {
      if (!s) return sendResponse({ error: "No application attached to this tab." });
      if (!/^https:\/\/[^/]*\.(myworkdayjobs|myworkdaysite)\.com\//i.test((sender.tab && sender.tab.url) || "")) return sendResponse({ error: "Not a Workday page." });
      sendResponse(await api("/api/extension/finish/" + s.appId + "/ats-login", { method: "POST", body: { url: sender.tab.url } }));
    });
    return true;
  }
  if (message.type === "wd-verify" && tabId != null) {
    finishSession(tabId).then(async (s) => {
      if (!s) return sendResponse({ error: "No application attached to this tab." });
      sendResponse(await api("/api/extension/finish/" + s.appId + "/verify-link", { method: "POST", body: { since: message.since } }));
    });
    return true;
  }
  if (message.type === "agent-map" && tabId != null) {
    // Hands agent: pruned fields -> Applykar (Gemini + guards) -> allowed actions back to the page.
    finishSession(tabId).then(async (s) => {
      sendResponse(await api("/api/agent/map-fields", { method: "POST", body: { ...(message.body || {}), applicationId: s ? s.appId : undefined } }));
    });
    return true;
  }
  if (message.type === "otp-wait" && tabId != null) {
    // Emailed code: ask Applykar (which reads his connected Gmail) every ~5s for up to ~3 minutes.
    finishSession(tabId).then(async (s) => {
      if (!s) return sendResponse({ error: "No application attached to this tab." });
      keepAlive(true);
      try {
        const stop = Date.now() + 180000;
        let last = null;
        while (Date.now() < stop) {
          last = await api("/api/extension/finish/" + s.appId + "/otp", { method: "POST", body: { since: message.since } });
          if (last && last.code) return sendResponse({ code: last.code });
          await new Promise((r) => setTimeout(r, 5000));
        }
        sendResponse({ code: null, reason: last && last.reason });
      } finally { keepAlive(false); }
    });
    return true;
  }
  if (message.type === "needs-click" && tabId != null) { needsClick(tabId, message.title || ""); sendResponse({ ok: true }); return false; }
  if (message.type === "clear-click" && tabId != null) { clearClick(tabId); sendResponse({ ok: true }); return false; }
  if (message.type === "queue-start") { queueStart().then(sendResponse); return true; }
  if (message.type === "queue-skip") { queueNext("skipped").then(() => sendResponse({ ok: true })); return true; }
  if (message.type === "queue-stop") { queueStop().then(() => sendResponse({ ok: true })); return true; }
  if (message.type === "queue-status") { queueState().then((q) => sendResponse({ queue: q })); return true; }
  if (message.type === "queue-peek") { api("/api/extension/queue").then((d) => sendResponse(d.error ? d : { count: d.count || 0 })); return true; }
  if (message.type === "capture") {
    api("/api/extension/capture", { method: "POST", body: message.job }).then(sendResponse);
    return true;
  }
  if (message.type === "answers") {
    api("/api/extension/me").then((payload) => sendResponse({ answers: payload.answers || null, error: payload.error }));
    return true;
  }
  return false;
});

// ---- Queue Mode ------------------------------------------------------------------------------------------------
// Opens each queued job (captcha Needs-info, Workday / SmartRecruiters) in one tab: tailor, fill, wait for you to tick the
// captcha or for auto-submit, see the confirmation, mark it applied, then open the next one. Never touches a captcha.

async function queueState() {
  const got = await chrome.storage.local.get("queue");
  return got.queue || null;
}

async function setQueue(q) {
  await chrome.storage.local.set({ queue: q });
}

async function queueStart() {
  const data = await api("/api/extension/queue");
  if (data.error) return data;
  const items = (data.items || []).filter((i) => i && i.id && /^https:\/\//i.test(i.formUrl || ""));
  if (!items.length) return { ok: true, count: 0 };
  const tab = await chrome.tabs.create({ url: "about:blank", active: true });
  await setQueue({ active: true, items, index: -1, tabId: tab.id, applied: [], skipped: [], current: null, advancedFor: null, startedAt: Date.now() });
  queueNext(null);
  return { ok: true, count: items.length };
}

async function queueStop() {
  const q = await queueState();
  if (!q) return;
  q.active = false;
  await setQueue(q);
  if (q.tabId != null) progress(q.tabId, "reading", "Queue stopped.", "Applied " + q.applied.length + ", skipped " + q.skipped.length + ".", { warn: true });
}

async function queueOnApplied(appId) {
  const q = await queueState();
  if (!q || !q.active || q.current !== appId || q.advancedFor === appId) return;
  q.advancedFor = appId;
  await setQueue(q);
  setTimeout(() => queueNext("applied"), 2500);
}

async function queueTab(q) {
  if (q.tabId != null) {
    try { await chrome.tabs.get(q.tabId); return q.tabId; } catch (e) { /* closed */ }
  }
  const tab = await chrome.tabs.create({ url: "about:blank", active: true });
  return tab.id;
}

async function queueNext(outcome) {
  const q = await queueState();
  if (!q || !q.active) return;
  if (q.index >= 0 && q.items[q.index] && outcome) (outcome === "applied" ? q.applied : q.skipped).push(q.items[q.index].id);
  q.index += 1;
  if (q.index >= q.items.length) {
    q.active = false;
    await setQueue(q);
    if (q.tabId != null) progress(q.tabId, "reading", "Queue finished.", "Applied " + q.applied.length + ", skipped " + q.skipped.length + ".", {});
    return;
  }
  const item = q.items[q.index];
  q.current = item.id;
  q.advancedFor = null;
  q.tabId = await queueTab(q);
  await setQueue(q);
  const tabId = q.tabId;
  const label = "Queue " + (q.index + 1) + "/" + q.items.length + " · " + item.title + " · " + item.company;
  keepAlive(true);
  try {
    await chrome.storage.session.remove("wd:" + tabId);
    await chrome.storage.session.set({ ["finish:" + tabId]: { appId: item.id, at: Date.now(), tailorFill: true, queue: true } });
    // Tailor before the form loads, so the fill uploads the tailored PDF.
    const tailored = await api("/api/extension/finish/" + item.id + "/tailor", { method: "POST" });
    const fresh = await queueState();
    if (!fresh || !fresh.active || fresh.current !== item.id) return;
    const loadedP = waitForLoad(tabId, 30000);
    await chrome.tabs.update(tabId, { url: item.formUrl, active: true });
    await loadedP;
    const note = tailored.error ? "Original resume (tailoring unavailable)" : tailored.tailored ? "Resume tailored" + (tailored.score != null ? " (match " + tailored.score + "%)" : "") : "Original resume";
    await progress(tabId, "filling", label, note + (item.reason === "captcha" ? ". Tick the captcha when it appears; I never touch it." : item.ats === "workday" ? ". Workday: I'll sign in and click Next for you." : ""));
    const opened = await askTab(tabId, { type: "tf-apply" });
    if (opened && opened.mode === "link" && opened.href && item.ats !== "workday") await chrome.tabs.update(tabId, { url: opened.href });
    else chrome.tabs.sendMessage(tabId, { type: "tf-run" }).catch(() => undefined);
  } finally {
    keepAlive(false);
  }
}

function waitForLoad(tabId, ms) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; chrome.tabs.onUpdated.removeListener(listener); clearTimeout(timer); resolve(v); };
    const listener = (id, info) => { if (id === tabId && info.status === "complete") finish(true); };
    const timer = setTimeout(() => finish(true), ms);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

// ---- "Needs your click" badge + notification, and confirmation proof (0.6.0) ------------------------------------

const waitingTabs = new Set();
function updateBadge() {
  const n = waitingTabs.size;
  chrome.action.setBadgeBackgroundColor({ color: "#f5a524" }).catch(() => undefined);
  chrome.action.setBadgeText({ text: n ? String(n) : "" }).catch(() => undefined);
}

async function needsClick(tabId, title) {
  if (waitingTabs.has(tabId)) return;
  waitingTabs.add(tabId);
  updateBadge();
  const n = waitingTabs.size;
  try {
    chrome.notifications.create("click:" + tabId, {
      type: "basic",
      iconUrl: "icon128.png",
      title: n + " application" + (n > 1 ? "s need" : " needs") + " your click",
      message: (title ? title + ": " : "") + "tick the captcha and Applykar submits it.",
      priority: 2,
    });
  } catch (e) { /* notifications off */ }
}

function clearClick(tabId) {
  if (!waitingTabs.delete(tabId)) return;
  updateBadge();
  chrome.notifications.clear("click:" + tabId).catch(() => undefined);
}

async function focusCaptcha(tabId) {
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    chrome.tabs.sendMessage(tabId, { type: "show-captcha" }).catch(() => undefined);
  } catch (e) { clearClick(tabId); }
}

chrome.notifications.onClicked.addListener((id) => {
  if (id.startsWith("click:")) focusCaptcha(Number(id.slice(6)));
});
chrome.action.onClicked.addListener(() => undefined);
chrome.tabs.onRemoved.addListener((tabId) => clearClick(tabId));

/** Screenshot of the confirmation screen (visible tab, JPEG) stored on the application row as proof. */
async function captureProof(tabId, appId) {
  try {
    await new Promise((r) => setTimeout(r, 1200));
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active) return;
    const image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 60 });
    if (image && image.length < 2100000) await api("/api/extension/finish/" + appId + "/proof", { method: "POST", body: { image } });
  } catch (e) { /* proof is best effort */ }
}
