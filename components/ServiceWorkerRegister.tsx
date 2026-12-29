"use client";

import { useEffect } from "react";
import { pushKeyMatches, syncPushSubscription } from "@/lib/push-client";
import { nativePushPlatform } from "@/lib/native-push-client";

// KID-480: registers public/sw.js on the parent shell once the page is idle.
// Unsupported browsers (and Safari on iOS before 16.4) simply never register —
// a silent degradation, never a console noise or broken UI.
// KID-2618: when the browser already holds a matching push subscription, sync
// it to the server once per session so a missing push_subscription row (host
// move between deployments, cleared server data) heals without the parent
// having to toggle notifications off and on.
export default function ServiceWorkerRegister() {
  useEffect(() => {
    // KID-2640: native push replaces web-push inside the Capacitor shell.
    if (nativePushPlatform()) return;
    if (!("serviceWorker" in navigator)) return;
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
          if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
          if (!("PushManager" in window)) return;
          const sub = await reg.pushManager.getSubscription();
          if (!sub) return;
          const marker = `kiddy:push-synced:${sub.endpoint.slice(-24)}`;
          try {
            if (window.sessionStorage.getItem(marker) === "1") return;
          } catch {
            // Private mode: fall through and attempt one sync.
          }
          const keyRes = await fetch("/api/push/public-key", { cache: "no-store" });
          const keyData = (await keyRes.json()) as { publicKey?: unknown };
          const publicKey = typeof keyData.publicKey === "string" ? keyData.publicKey : "";
          if (!publicKey || !pushKeyMatches(sub, publicKey)) return;
          const ok = await syncPushSubscription(sub);
          if (ok) {
            try {
              window.sessionStorage.setItem(marker, "1");
            } catch {
              // Private mode: syncing again next load is harmless.
            }
          }
        } catch (err) {
          console.error("KID-480 service worker registration failed:", err);
        }
      })();
    }, 1500);
    return () => window.clearTimeout(t);
  }, []);
  return null;
}
