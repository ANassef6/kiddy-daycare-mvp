"use client";

import { useEffect } from "react";
import { resolveCapacitorDeepLink } from "@/lib/capacitor-deep-link";

// KID-2638 (P0 Capacitor spike): native-shell glue that only runs inside the
// Capacitor WebView. The web build is unchanged — on a normal browser
// Capacitor.isNativePlatform() is false and no native plugin is imported.
// Handles: splash hide once the app has hydrated, Android back button
// navigation (history back, then minimize at the root), and App Link deep
// links through the appUrlOpen event / cold-start launch URL.
export default function NativeShell() {
  useEffect(() => {
    let disposed = false;
    const cleanups: Array<() => void | Promise<void>> = [];

    (async () => {
      const { Capacitor } = await import("@capacitor/core");
      if (disposed || !Capacitor.isNativePlatform()) return;

      const [{ App }, { SplashScreen }] = await Promise.all([
        import("@capacitor/app"),
        import("@capacitor/splash-screen"),
      ]);
      if (disposed) return;

      try {
        await SplashScreen.hide();
      } catch (err) {
        console.warn("Capacitor SplashScreen.hide failed", err);
      }

      const openDeepLink = (rawUrl: string | null | undefined) => {
        const target = resolveCapacitorDeepLink(rawUrl, window.location.origin);
        if (!target) return;
        if (target !== window.location.href) {
          window.location.assign(target);
        }
      };

      try {
        const launch = await App.getLaunchUrl();
        if (launch?.url) openDeepLink(launch.url);
      } catch (err) {
        console.warn("Capacitor App.getLaunchUrl failed", err);
      }

      try {
        const urlListener = await App.addListener("appUrlOpen", (event) => {
          openDeepLink(event.url);
        });
        cleanups.push(() => urlListener.remove());
      } catch (err) {
        console.warn("Capacitor App.addListener(appUrlOpen) failed", err);
      }

      try {
        const backListener = await App.addListener("backButton", ({ canGoBack }) => {
          if (canGoBack) {
            window.history.back();
            return;
          }
          App.minimizeApp().catch((err) => console.warn("Capacitor App.minimizeApp failed", err));
        });
        cleanups.push(() => backListener.remove());
      } catch (err) {
        console.warn("Capacitor App.addListener(backButton) failed", err);
      }
    })();

    return () => {
      disposed = true;
      for (const cleanup of cleanups) {
        Promise.resolve(cleanup()).catch(() => undefined);
      }
    };
  }, []);

  return null;
}
