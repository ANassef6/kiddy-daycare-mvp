/*
 * KID-480: Kiddy service worker — web push for the PWA/TWA parent surface.
 *
 * Kept dependency-free and failure-tolerant on purpose: a malformed payload,
 * a missing key or an unsupported browser must never break the page (the tab
 * still works without the worker; only background pushes degrade).
 *
 * Registration: components/ServiceWorkerRegister mounts on the parent shell
 * and registers this file with scope "/" when the browser supports it.
 */
const ICON = "/brand-icon.svg";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (err) {
    console.error("KID-480 push payload parse failed:", err);
  }
  const title = data.title || "Kiddy";
  const options = {
    body: data.body || "",
    icon: data.icon || ICON,
    // bad/sound: Android plays the default notification sound automatically;
    // the icon/badge reuse the existing tenant brand asset.
    tag: data.tag || undefined,
    data: { url: data.url || "/child" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawUrl = (event.notification.data && event.notification.data.url) || "/child";
  // KID-2609: resolve the deep link against our origin (a relative path with
  // a query or #anchor is normal) and never let a push leave the app origin.
  let target;
  try {
    target = new URL(rawUrl, self.location.origin);
  } catch (err) {
    console.error("KID-480 notificationclick url parse failed:", err);
    target = new URL("/child", self.location.origin);
  }
  if (target.origin !== self.location.origin) {
    target = new URL("/child", self.location.origin);
  }
  event.waitUntil(
    (async () => {
      const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const sameOrigin = all.filter((client) => {
        try {
          return new URL(client.url).origin === target.origin;
        } catch (err) {
          console.error("KID-480 notificationclick match failed:", err);
          return false;
        }
      });
      for (const client of sameOrigin) {
        if (client.url === target.href) {
          if ("focus" in client) return client.focus();
        }
      }
      for (const client of sameOrigin) {
        if ("focus" in client) {
          try {
            // KID-2609: navigate to the absolute target (query + #anchor
            // preserved) so mobile browsers that reopened from the
            // notification drawer still land on the entity, not the list.
            const navigated =
              "navigate" in client ? await client.navigate(target.href) : null;
            if (navigated && "focus" in navigated) return navigated.focus();
            return client.focus();
          } catch (err) {
            console.error("KID-480 notificationclick navigate failed:", err);
          }
        }
      }
      return self.clients.openWindow(target.href);
    })()
  );
});
