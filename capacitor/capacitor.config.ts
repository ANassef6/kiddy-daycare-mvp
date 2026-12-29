import type { CapacitorConfig } from "@capacitor/cli";

// KID-2634 P0 spike — remote-URL webview shell (not a static export).
// Points at the staging canonical origin (docs/STAGING.md); the Sunshine
// production switch is a P1 decision (KID-2635).
const config: CapacitorConfig = {
  appId: "net.kiddyapp.sunshine.cap",
  appName: "Sunshine Spike",
  webDir: "www",
  server: {
    url: "https://staging.kiddyapp.net",
    androidScheme: "https",
  },
  android: {
    // Keep the hardware back button working inside the remote site.
    allowMixedContent: false,
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 2000,
      backgroundColor: "#0ea5e9",
      androidSplashResourceName: "splash",
      showSpinner: false,
    },
  },
};

export default config;
