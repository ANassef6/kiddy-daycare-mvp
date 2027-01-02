// KID-2641 (P3 iOS): Capacitor iOS project, Universal Links (AASA) and push
// wiring guards.
//
// The iOS app is the same remote-URL Capacitor shell as Android, under the
// same identity `sunshine.kiddy.app`. The Apple Team ID is not committed —
// the AASA route fails closed (404) until the deployment provides
// APPLE_TEAM_ID, and the Xcode project stays unsigned until the founder's
// Apple Developer account provides the signing team.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

let mockHeaders: Record<string, string> = {};
vi.mock("next/headers", () => ({
  headers: () => ({
    get: (key: string) => mockHeaders[key.toLowerCase()] ?? null,
  }),
}));

import {
  IOS_BUNDLE_ID,
  appleAppSiteAssociationForHost,
  appleTeamIdFromEnv,
} from "@/lib/ios-app";
import { GET as AasaRouteGET } from "@/app/api/apple-app-site-association/route";

const APEX = "daycare.test";
const TEAM_ID = "AB12CD34EF";

beforeEach(() => {
  process.env.PUBLIC_APEX_DOMAIN = APEX;
  delete process.env.APPLE_TEAM_ID;
  mockHeaders = {};
});

afterEach(() => {
  delete process.env.PUBLIC_APEX_DOMAIN;
  delete process.env.APPLE_TEAM_ID;
});

describe("KID-2641: Apple App Site Association resolves per request host", () => {
  it("publishes the Sunshine iOS appID for the sunshine subdomain", () => {
    const payload = appleAppSiteAssociationForHost(`sunshine.${APEX}`, TEAM_ID);
    expect(payload).not.toBeNull();
    expect(payload!.applinks.details).toHaveLength(1);
    expect(payload!.applinks.details[0].appIDs).toEqual([`${TEAM_ID}.${IOS_BUNDLE_ID}`]);
    expect(payload!.applinks.details[0].components[0]["/"]).toBe("/*");
    expect(IOS_BUNDLE_ID).toBe("sunshine.kiddy.app");
  });

  it("normalizes a lowercase Team ID and rejects missing or malformed values", () => {
    expect(appleTeamIdFromEnv({ APPLE_TEAM_ID: " ab12cd34ef " })).toBe(TEAM_ID);
    expect(appleTeamIdFromEnv({ APPLE_TEAM_ID: "" })).toBeNull();
    expect(appleTeamIdFromEnv({})).toBeNull();
    expect(appleTeamIdFromEnv({ APPLE_TEAM_ID: "SHORT" })).toBeNull();
    expect(appleTeamIdFromEnv({ APPLE_TEAM_ID: "AB12-CD34-EF" })).toBeNull();
    expect(appleTeamIdFromEnv({ APPLE_TEAM_ID: "AB12CD34EF99" })).toBeNull();
    expect(appleAppSiteAssociationForHost(`sunshine.${APEX}`, null)).toBeNull();
    expect(appleAppSiteAssociationForHost(`sunshine.${APEX}`, "bad")).toBeNull();
  });

  it("generic and unknown hosts publish nothing — fail closed", () => {
    for (const host of [
      APEX,
      `www.${APEX}`,
      `a.b.${APEX}`,
      `mapletree.${APEX}`,
      `admin.${APEX}`,
      "kiddy-one.vercel.app",
      "localhost:3000",
      "",
      null,
    ]) {
      expect(appleAppSiteAssociationForHost(host as string, TEAM_ID)).toBeNull();
    }
  });

  it("serves JSON only for the configured Sunshine host; unconfigured deploys fail closed", async () => {
    // APPLE_TEAM_ID missing → 404 ios_app_not_configured (never a partial appID).
    mockHeaders = { host: `sunshine.${APEX}` };
    let res = await AasaRouteGET();
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect((await res.json()).error.code).toBe("ios_app_not_configured");

    // Team ID set, generic host → 404 no_ios_app.
    process.env.APPLE_TEAM_ID = TEAM_ID;
    mockHeaders = { host: APEX };
    res = await AasaRouteGET();
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("no_ios_app");

    // Team ID set + Sunshine host → the AASA payload.
    mockHeaders = { host: `sunshine.${APEX}` };
    res = await AasaRouteGET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toContain("max-age=3600");
    const body = await res.json();
    expect(body.applinks.details[0].appIDs).toEqual([`${TEAM_ID}.${IOS_BUNDLE_ID}`]);
  });

  it("the well-known path is routed as code (next.config rewrites → the api route)", () => {
    const cfg = fs.readFileSync(path.join(process.cwd(), "next.config.mjs"), "utf8");
    expect(cfg).toContain('"/.well-known/apple-app-site-association"');
    expect(cfg).toContain('"/api/apple-app-site-association"');
  });
});

describe("KID-2641: Capacitor iOS project guards", () => {
  const root = process.cwd();
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

  it("adds the iOS platform under the same Sunshine identity, loading the live site", () => {
    const pbxproj = read("ios/App/App.xcodeproj/project.pbxproj");
    expect(pbxproj).toContain("PRODUCT_BUNDLE_IDENTIFIER = sunshine.kiddy.app;");
    expect(pbxproj).toContain("IPHONEOS_DEPLOYMENT_TARGET = 16.0;");
    expect(pbxproj).toContain("CODE_SIGN_STYLE = Automatic;");
    expect(pbxproj).toContain("CODE_SIGN_ENTITLEMENTS = App/App.entitlements;");
    expect(pbxproj).toContain("PrivacyInfo.xcprivacy in Resources");

    const pkg = JSON.parse(read("package.json"));
    expect(pkg.dependencies["@capacitor/ios"]).toBeTruthy();

    const pkgSwift = read("ios/App/CapApp-SPM/Package.swift");
    for (const plugin of [
      "CapacitorApp",
      "CapacitorFilesystem",
      "CapacitorPushNotifications",
      "CapacitorShare",
      "CapacitorSplashScreen",
      "CapacitorStatusBar",
    ]) {
      expect(pkgSwift).toContain(plugin);
    }

    const config = read("capacitor.config.ts");
    expect(config).toContain('appId: "sunshine.kiddy.app"');
    expect(config).toContain("ios: {");
    expect(config).toContain('contentInset: "automatic"');
    expect(config).toContain("allowsLinkPreview: false");

    const gitignore = read("ios/.gitignore");
    expect(gitignore).toContain("App/App/public");
    expect(gitignore).toContain("App/App/capacitor.config.json");
  });

  it("wires Universal Links: associated-domains entitlement + AASA host rule", () => {
    const entitlements = read("ios/App/App/App.entitlements");
    expect(entitlements).toContain("<key>com.apple.developer.associated-domains</key>");
    expect(entitlements).toContain("<string>applinks:sunshine.kiddyapp.net</string>");
    const appSwift = read("ios/App/App/App.swift");
    expect(appSwift).toContain("onContinueUserActivity(NSUserActivityTypeBrowsingWeb)");
  });

  it("wires APNs: aps-environment, AppDelegate forwarding, foreground presentation options", () => {
    const entitlements = read("ios/App/App/App.entitlements");
    expect(entitlements).toContain("<key>aps-environment</key>");
    expect(entitlements).toContain("<string>development</string>");

    const delegate = read("ios/App/App/AppDelegate.swift");
    expect(delegate).toContain("didRegisterForRemoteNotificationsWithDeviceToken");
    expect(delegate).toContain(".capacitorDidRegisterForRemoteNotifications");
    expect(delegate).toContain("didFailToRegisterForRemoteNotificationsWithError");
    expect(delegate).toContain(".capacitorDidFailToRegisterForRemoteNotifications");

    const config = read("capacitor.config.ts");
    expect(config).toContain('presentationOptions: ["badge", "sound", "alert", "banner", "list"]');
  });

  it("declares the iOS usage descriptions, display name and export-compliance flag", () => {
    const plist = read("ios/App/App/Info.plist");
    expect(plist).toContain("<string>Sunshine Daycare</string>");
    expect(plist).toContain("<key>NSPhotoLibraryUsageDescription</key>");
    expect(plist).toContain("<key>NSCameraUsageDescription</key>");
    expect(plist).toContain("<key>NSMicrophoneUsageDescription</key>");
    expect(plist).toContain("<key>ITSAppUsesNonExemptEncryption</key>");
  });

  it("ships the privacy manifest and brand assets (opaque 1024px app icon, branded splash)", () => {
    const privacy = read("ios/App/App/PrivacyInfo.xcprivacy");
    expect(privacy).toContain("<key>NSPrivacyTracking</key>");
    expect(privacy).toContain("<false/>");
    expect(privacy).toContain("NSPrivacyAccessedAPICategoryUserDefaults");

    const icon = fs.readFileSync(
      path.join(root, "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png")
    );
    // PNG IHDR: width/height at bytes 16..23, color type at byte 25 (2 = RGB, no alpha; App Store requires opaque icons).
    expect(icon.readUInt32BE(16)).toBe(1024);
    expect(icon.readUInt32BE(20)).toBe(1024);
    expect(icon[25]).toBe(2);

    const splash = fs.readFileSync(
      path.join(root, "ios/App/App/Assets.xcassets/Splash.imageset/splash-2732x2732.png")
    );
    expect(splash.readUInt32BE(16)).toBe(2732);
    expect(splash.readUInt32BE(20)).toBe(2732);
  });
});
