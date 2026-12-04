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
  if (message.type === "finish-applied" && tabId != null) {
    finishSession(tabId).then(async (s) => {
      if (!s) return sendResponse({ error: "No application attached to this tab." });
      const result = await api("/api/extension/finish/" + s.appId + "/applied", { method: "POST", body: { how: message.how } });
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
