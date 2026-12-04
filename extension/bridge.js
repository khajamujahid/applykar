/* Runs only on Applykar's own pages. Lets the site see that the extension is installed/paired and hands it a pairing token. */
(function () {
  var root = document.documentElement;
  var VERSION = chrome.runtime.getManifest().version;
  function flag() {
    chrome.storage.local.get(["token"], function (s) {
      root.dataset.applykarExt = VERSION;
      root.dataset.applykarPaired = s && s.token ? "1" : "0";
    });
  }
  flag();
  chrome.storage.onChanged.addListener(flag);
  window.addEventListener("message", function (event) {
    if (event.source !== window || event.origin !== location.origin) return;
    var d = event.data;
    if (!d || d.type !== "applykar-pair" || typeof d.token !== "string" || d.token.length < 20) return;
    chrome.storage.local.set({ baseUrl: location.origin, token: d.token }, flag);
  });
})();
