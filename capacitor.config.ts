/// <reference types="@capacitor/splash-screen" />
import type { CapacitorConfig } from "@capacitor/cli";

// KID-2638 (P0 spike): the Capacitor shell loads the live server-rendered site.
// It starts at /login (the daycare sign-in screen; / is the public marketing
// site — founder device smoke 2026-12-28 loaded the marketing page). Defaults
// to the Sunshine staging origin; P1 production builds override this through
// CAPACITOR_SERVER_URL at build time.
const serverOrigin = (
  process.env.CAPACITOR_SERVER_URL || "https://sunshine.kiddyapp.net"
).replace(/\/+$/, "");
const serverUrl = new URL("/login", `${serverOrigin}/`).toString();
const serverHostname = new URL(serverOrigin).hostname;

const config: CapacitorConfig = {
  appId: "sunshine.kiddy.app.spike",
  appName: "Sunshine Spike",
  webDir: "capacitor-shell",
  server: {
    url: serverUrl,
    androidScheme: "https",
    errorPath: "offline.html",
    allowNavigation: [serverHostname],
  },
  android: {
    backgroundColor: "#FFFFFF",
    webContentsDebuggingEnabled: true,
    initialFocus: true,
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 2500,
      launchAutoHide: true,
      launchFadeOutDuration: 250,
      backgroundColor: "#FFFFFFFF",
      androidScaleType: "CENTER_CROP",
      showSpinner: false,
      splashFullScreen: true,
      splashImmersive: false,
    },
    StatusBar: {
      // KID-2638: keep the status-bar plugin in lockstep with SystemBars for
      // Android < 15 (Android 15+ ignores backgroundColor/overlaysWebView).
      overlaysWebView: false,
      style: "LIGHT",
      backgroundColor: "#FFFFFF",
    },
    SystemBars: {
      // KID-2638: WebView is padded below the status bar by the built-in
      // SystemBars plugin (the web app's viewport meta is not viewport-fit=cover),
      // so content never sits under the status bar / display cutout.
      insetsHandling: "native",
      style: "LIGHT",
    },
  },
};

export default config;
