"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { resolveCapacitorDeepLink } from "@/lib/capacitor-deep-link";
import { nativePushPlatform, syncNativePushToken } from "@/lib/native-push-client";

// KID-2640: first-launch native push registration for the Capacitor shell.
//
// Runs only inside the native app (no-op on the web): asks for notification
// permission once the user is on an authenticated surface, registers with
// @capacitor/push-notifications, and POSTs the FCM/APNs token to
// /api/push/device. Android users coming from the old TWA have dead web-push
// subscriptions, so this re-registers every install on first launch and again
// whenever the OS refreshes the token or the app resumes.
//
// Also handles notification taps: the backend sends a same-origin relative
// `url` in `data`; the app resolves it against the shell origin and only
// navigates when resolveCapacitorDeepLink accepts it.

const ASKED_KEY = "kiddy:nativePushAsked";

function isAppSurface(pathname: string | null): boolean {
  const path = pathname ?? "";
  return (
    path === "/child" ||
    path.startsWith("/child/") ||
    path === "/portal" ||
    path.startsWith("/portal/") ||
    path === "/platform" ||
    path.startsWith("/platform/")
  );
}

export default function NativePushRegistration() {
  const pathname = usePathname();
  const appSurfaceRef = useRef(false);
  appSurfaceRef.current = isAppSurface(pathname);
  const registerRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    let disposed = false;
    const cleanups: Array<() => void | Promise<void>> = [];
    let platform = nativePushPlatform();
    if (!platform) return;

    let currentToken = "";
    let appVersion = "";
    let registered = false;
    let asked = false;
    try {
      asked = window.sessionStorage.getItem(ASKED_KEY) === "1";
    } catch {
      // Private mode: ask once per mount.
    }

    const syncToken = async () => {
      if (disposed || !currentToken || !platform) return;
      await syncNativePushToken(currentToken, platform, appVersion);
    };

    const register = async () => {
      if (disposed || !platform) return;
      try {
        const [{ PushNotifications }] = await Promise.all([
          import("@capacitor/push-notifications"),
        ]);
        if (disposed) return;
        let status = await PushNotifications.checkPermissions();
        if (status.receive !== "granted") {
          if (asked) return;
          asked = true;
          try {
            window.sessionStorage.setItem(ASKED_KEY, "1");
          } catch {
            // Private mode: no persistence, still attempt the prompt.
          }
          status = await PushNotifications.requestPermissions();
        }
        if (status.receive !== "granted") return;
        if (!registered) {
          registered = true;
          await PushNotifications.register();
        } else {
          // Permission was granted later (system settings); re-sync the token
          // we already captured, if any.
          await syncToken();
        }
      } catch (err) {
        console.warn("KID-2640 native push registration failed:", err);
      }
    };

    registerRef.current = register;

    (async () => {
      try {
        const [{ PushNotifications }, { App }] = await Promise.all([
          import("@capacitor/push-notifications"),
          import("@capacitor/app"),
        ]);
        if (disposed) return;

        const detected = nativePushPlatform();
        if (!detected) return;
        platform = detected;

        try {
          const info = await App.getInfo();
          appVersion = String(info?.version ?? "");
        } catch {
          // Version is diagnostic only.
        }

        const tokenListener = await PushNotifications.addListener("registration", (token) => {
          const value = String(token?.value ?? "");
          if (!value) return;
          currentToken = value;
          void syncToken();
        });
        cleanups.push(() => tokenListener.remove());

        const errorListener = await PushNotifications.addListener(
          "registrationError",
          (error) => {
            console.warn("KID-2640 native push registration error:", error);
          }
        );
        cleanups.push(() => errorListener.remove());

        const actionListener = await PushNotifications.addListener(
          "pushNotificationActionPerformed",
          (action) => {
            const data = action?.notification?.data as Record<string, unknown> | undefined;
            const rawUrl = typeof data?.url === "string" ? data.url : "";
            if (!rawUrl) return;
            try {
              const absolute = new URL(rawUrl, window.location.origin).toString();
              const target = resolveCapacitorDeepLink(absolute, window.location.origin);
              if (target && target !== window.location.href) {
                window.location.assign(target);
              }
            } catch (err) {
              console.warn("KID-2640 notification deep link ignored:", err);
            }
          }
        );
        cleanups.push(() => actionListener.remove());

        const resumeListener = await App.addListener("appStateChange", ({ isActive }) => {
          if (isActive && appSurfaceRef.current) void register();
        });
        cleanups.push(() => resumeListener.remove());

        if (appSurfaceRef.current) void register();
      } catch (err) {
        console.warn("KID-2640 native push setup failed:", err);
      }
    })();

    return () => {
      disposed = true;
      registerRef.current = null;
      for (const cleanup of cleanups) {
        Promise.resolve(cleanup()).catch(() => undefined);
      }
    };
  }, []);

  useEffect(() => {
    if (isAppSurface(pathname)) {
      void registerRef.current?.();
    }
  }, [pathname]);

  return null;
}
