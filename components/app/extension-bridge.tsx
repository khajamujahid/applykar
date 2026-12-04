"use client";

import { useEffect } from "react";
import { createExtensionTokenAction } from "@/app/actions";

/** When the Applykar extension is installed but not paired yet, pair it once automatically (the token goes only to the extension on this same origin). */
export function ExtensionBridge() {
  useEffect(() => {
    let tries = 0;
    let busy = false;
    const timer = window.setInterval(async () => {
      tries++;
      const root = document.documentElement;
      if (tries > 12) window.clearInterval(timer);
      if (!root.dataset.applykarExt || root.dataset.applykarPaired !== "0" || busy) return;
      busy = true;
      try {
        const token = await createExtensionTokenAction();
        window.postMessage({ type: "applykar-pair", token }, window.location.origin);
        window.clearInterval(timer);
      } catch {
        busy = false;
      }
    }, 800);
    return () => window.clearInterval(timer);
  }, []);
  return null;
}
