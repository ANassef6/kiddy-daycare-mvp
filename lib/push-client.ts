"use client";

// KID-2618: browser-side push helpers shared by the settings card and the
// service-worker registrar. A device can keep a PushManager subscription while
// the server has no matching push_subscription row (for example after a host
// moved between deployments, or after a VAPID key change). These helpers
// detect key mismatches and re-register an existing subscription so push works
// again without asking the parent to toggle notifications off and on.

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

export function bufferToBase64Url(input: ArrayBuffer | null | undefined): string {
  if (!input) return "";
  const bytes = new Uint8Array(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** true when the existing browser subscription was created with the current
 *  server VAPID public key. Unknown browser shapes are treated as matching so
 *  a re-subscribe is only forced when we can prove the keys differ. */
export function pushKeyMatches(subscription: PushSubscription, publicKey: string): boolean {
  const expected = String(publicKey ?? "").trim().replace(/=+$/g, "");
  if (!expected) return false;
  const existing = subscription.options?.applicationServerKey;
  if (!existing) return true;
  return bufferToBase64Url(existing) === expected;
}

/** POST the browser's current subscription so the server has a push row for
 *  this device. Returns true when the server accepted it. */
export async function syncPushSubscription(subscription: PushSubscription): Promise<boolean> {
  try {
    const json = subscription.toJSON() as {
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
    };
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(json),
    });
    return res.ok;
  } catch (err) {
    console.error("KID-2618 push subscription sync failed:", err);
    return false;
  }
}
