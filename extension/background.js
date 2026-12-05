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

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove("finish:" + tabId));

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

const PAGE_FILES = ["page-logic.js", "content.js"];
const FRAME_FILES = ["autofill.js", "submit.js", "finish.js"];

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
      sendResponse(result);
    });
    return true;
  }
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
