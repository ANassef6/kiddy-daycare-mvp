/// <reference types="@capacitor/splash-screen" />
import type { CapacitorConfig } from "@capacitor/cli";

// KID-2639 (P1): the Capacitor shell replaces the Play TWA in place under the
// same applicationId (sunshine.kiddy.app). KID-2641 (P3) adds the iOS app
// under the same bundle id. It loads the live server-rendered
// site and starts at /login (the daycare sign-in screen; / is the public
// marketing site). Staging and production share the Sunshine origin
// (sunshine.kiddyapp.net); CAPACITOR_SERVER_URL overrides it at build time.
const serverOrigin = (
  process.env.CAPACITOR_SERVER_URL || "https://sunshine.kiddyapp.net"
).replace(/\/+$/, "");
const serverUrl = new URL("/login", `${serverOrigin}/`).toString();
const serverHostname = new URL(serverOrigin).hostname;

const config: CapacitorConfig = {
  appId: "sunshine.kiddy.app",
  appName: "Sunshine Daycare",
  webDir: "capacitor-shell",
  server: {
    url: serverUrl,
    androidScheme: "https",
    errorPath: "offline.html",
    allowNavigation: [serverHostname],
  },
  android: {
    backgroundColor: "#FFFFFF",
    // KID-2639: production builds must not expose WebView debugging.
    webContentsDebuggingEnabled: false,
    // The web app targets Chrome 111+ (package.json browserslist); an older
    // Android System WebView is sent to errorPath (offline.html) instead of
    // rendering a broken page.
    minWebViewVersion: 111,
    initialFocus: true,
  },
  // KID-2641 (P3): WKWebView fills the SwiftUI window (App.swift ignores the
  // safe area), so "automatic" content inset keeps the site inside the notch /
  // home-indicator safe areas — the web app's viewport meta is not
  // viewport-fit=cover, same reason SystemBars pads Android.
  ios: {
    backgroundColor: "#FFFFFF",
    contentInset: "automatic",
    // App Store review (Guideline 4.2): no browser-like long-press previews
    // inside the shell.
    allowsLinkPreview: false,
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
    PushNotifications: {
      // KID-2640: show foreground pushes as a banner + sound so a parent with
      // the app open still sees the notification (background pushes are shown
      // by the OS from the FCM/APNs notification payload).
      presentationOptions: ["badge", "sound", "alert", "banner", "list"],
    },
  },
};

export default config;
