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


describe("KID-2638: Capacitor shell configuration guards", () => {
  const root = process.cwd();
  const config = fs.readFileSync(path.join(root, "capacitor.config.ts"), "utf8");
  const manifest = fs.readFileSync(
    path.join(root, "android/app/src/main/AndroidManifest.xml"),
    "utf8",
  );
  const buildGradle = fs.readFileSync(path.join(root, "android/app/build.gradle"), "utf8");

  it("loads the Sunshine staging /login screen through server.url with the side-by-side spike appId", () => {
    expect(config).toContain('appId: "sunshine.kiddy.app.spike"');
    expect(config).toContain('"https://sunshine.kiddyapp.net"');
    expect(config).toContain("CAPACITOR_SERVER_URL");
    expect(config).toContain('new URL("/login"');
    expect(config).toContain("allowNavigation: [serverHostname]");
    expect(buildGradle).toContain('applicationId "sunshine.kiddy.app.spike"');
  });

  it("declares Android App Links for the Sunshine host with autoVerify", () => {
    expect(manifest).toContain('android:autoVerify="true"');
    expect(manifest).toContain('android:scheme="https"');
    expect(manifest).toContain('android:host="sunshine.kiddyapp.net"');
    expect(manifest).toContain('android.permission.INTERNET');
  });

  it("configures splash, status bar and safe-area insets natively", () => {
    expect(config).toContain("SplashScreen:");
    expect(config).toContain('insetsHandling: "native"');
    expect(config).toContain("overlaysWebView: false");
  });
});
