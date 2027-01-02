import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { resolveCapacitorDeepLink } from "@/lib/capacitor-deep-link";

describe("KID-2638: Capacitor deep-link resolution", () => {
  const origin = "https://sunshine.kiddyapp.net";

  it("accepts same-origin App Links and preserves path, query and hash", () => {
    expect(resolveCapacitorDeepLink(`${origin}/child/newsfeed#post-abc`, origin)).toBe(
      `${origin}/child/newsfeed#post-abc`,
    );
    expect(resolveCapacitorDeepLink(`${origin}/child/messages?thread=t1`, origin)).toBe(
      `${origin}/child/messages?thread=t1`,
    );
    expect(resolveCapacitorDeepLink(`${origin}/`, origin)).toBe(`${origin}/`);
  });

  it("rejects foreign origins, malformed URLs and empty input", () => {
    expect(resolveCapacitorDeepLink("https://evil.example/phish", origin)).toBeNull();
    expect(resolveCapacitorDeepLink("http://sunshine.kiddyapp.net/child", origin)).toBeNull();
    expect(resolveCapacitorDeepLink("javascript:alert(1)", origin)).toBeNull();
    expect(resolveCapacitorDeepLink("not a url", origin)).toBeNull();
    expect(resolveCapacitorDeepLink("", origin)).toBeNull();
    expect(resolveCapacitorDeepLink(null, origin)).toBeNull();
    expect(resolveCapacitorDeepLink(undefined, origin)).toBeNull();
  });
});

describe("KID-2639: Capacitor Android v1 configuration guards", () => {
  const root = process.cwd();
  const config = fs.readFileSync(path.join(root, "capacitor.config.ts"), "utf8");
  const manifest = fs.readFileSync(
    path.join(root, "android/app/src/main/AndroidManifest.xml"),
    "utf8",
  );
  const buildGradle = fs.readFileSync(path.join(root, "android/app/build.gradle"), "utf8");
  const mainActivity = fs.readFileSync(
    path.join(root, "android/app/src/main/java/sunshine/kiddy/app/MainActivity.java"),
    "utf8",
  );
  const twa = fs.readFileSync(path.join(root, "lib/twa.ts"), "utf8");
  const offline = fs.readFileSync(path.join(root, "capacitor-shell/offline.html"), "utf8");

  it("replaces the TWA in place as sunshine.kiddy.app with the /login launch URL", () => {
    expect(config).toContain('appId: "sunshine.kiddy.app"');
    expect(config).toContain('appName: "Sunshine Daycare"');
    expect(config).toContain('"https://sunshine.kiddyapp.net"');
    expect(config).toContain("CAPACITOR_SERVER_URL");
    expect(config).toContain('new URL("/login"');
    expect(config).toContain("allowNavigation: [serverHostname]");
    expect(buildGradle).toContain('applicationId "sunshine.kiddy.app"');
    expect(buildGradle).toContain('namespace = "sunshine.kiddy.app"');
    expect(buildGradle).not.toContain("sunshine.kiddy.app.spike");
  });

  it("uses a release-signed upload-key build with no WebView debugging and a WebView floor", () => {
    // KID-2640 bumped the native-push build to 9 / 9.0.0; KID-2652 (portal
    // export share sheet) bumped it to 10 / 10.0.0.
    expect(buildGradle).toContain("versionCode 10");
    expect(buildGradle).toContain('versionName "10.0.0"');
    expect(buildGradle).toContain("signingConfigs");
    expect(buildGradle).toContain("KIDDY_UPLOAD_STORE_FILE");
    expect(buildGradle).toContain("KIDDY_UPLOAD_KEY_PASSWORD");
    expect(buildGradle).not.toMatch(/storePassword\s+["']/);
    expect(config).toContain("webContentsDebuggingEnabled: false");
    expect(config).toContain("minWebViewVersion: 111");
  });

  it("removes the spike package and debug fingerprint from the assetlinks registry", () => {
    expect(twa).not.toContain("sunshine.kiddy.app.spike");
    expect(twa).not.toContain("KIDDY_CAPACITOR_SPIKE_CERT_SHA256");
    expect(twa).toContain('"sunshine.kiddy.app": [KIDDY_PLAY_SIGNING_CERT_SHA256]');
  });

  it("declares Android App Links for the Sunshine host with autoVerify", () => {
    expect(manifest).toContain('android:autoVerify="true"');
    expect(manifest).toContain('android:scheme="https"');
    expect(manifest).toContain('android:host="sunshine.kiddyapp.net"');
    expect(manifest).toContain('android:pathPrefix="/"');
    expect(manifest).toContain('android:name=".MainActivity"');
    expect(manifest).toContain('android.permission.INTERNET');
  });

  it("recovers from a killed WebView renderer instead of crashing the app", () => {
    expect(mainActivity).toContain("package sunshine.kiddy.app;");
    expect(mainActivity).toContain("WebViewListener");
    expect(mainActivity).toContain("onRenderProcessGone");
    expect(mainActivity).toContain("STATE_RECOVERY_URL");
    expect(mainActivity).toContain("recreate");
    expect(mainActivity).toContain("return true;");
  });

  it("configures splash, status bar and safe-area insets natively", () => {
    expect(config).toContain("SplashScreen:");
    expect(config).toContain('insetsHandling: "native"');
    expect(config).toContain("overlaysWebView: false");
    expect(offline).toContain("https://sunshine.kiddyapp.net/login");
    expect(offline).not.toContain("https://sunshine.kiddyapp.net/'");
  });
});
