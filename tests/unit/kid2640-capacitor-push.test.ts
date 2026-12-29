// KID-2640: Capacitor native push wiring source guards.
//
// Pinned here so a refactor cannot silently drop the pieces the native push
// acceptance depends on:
//   * @capacitor/push-notifications dependency + config presentation options
//   * Android POST_NOTIFICATIONS permission (Android 13+ runtime prompt)
//   * google-services.json stays ignored and is materialized from a secret
//   * NativePushRegistration is mounted globally, registers on app surfaces,
//     posts the token to /api/push/device and opens notification deep links
//     only through resolveCapacitorDeepLink (same origin)
//   * Settings card switches to native permission state inside the shell

import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

describe("KID-2640 Capacitor push-notifications wiring", () => {
  it("declares the push plugin and presentation options", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.["@capacitor/push-notifications"]).toBeTruthy();
    const config = read("capacitor.config.ts");
    expect(config).toContain("PushNotifications:");
    expect(config).toContain("presentationOptions");
    expect(config).toContain('"banner"');
  });

  it("lets Android ask for POST_NOTIFICATIONS and keeps google-services.json out of git", () => {
    const manifest = read("android/app/src/main/AndroidManifest.xml");
    expect(manifest).toContain("android.permission.POST_NOTIFICATIONS");
    expect(manifest).toContain('android:name=".MainActivity"');
    const rootIgnore = read(".gitignore");
    expect(rootIgnore).toMatch(/^google-services\.json$/m);
    const androidIgnore = read("android/.gitignore");
    expect(androidIgnore).toMatch(/^google-services\.json$/m);
    const gradle = read("android/app/build.gradle");
    expect(gradle).toContain("google-services.json");
    expect(gradle).toContain("com.google.gms.google-services");
  });

  it("mounts NativePushRegistration in the root layout with real listener + sync logic", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toContain('import NativePushRegistration from "@/components/NativePushRegistration"');
    expect(layout).toContain("<NativePushRegistration />");

    const component = read("components/NativePushRegistration.tsx");
    expect(component).toContain("@capacitor/push-notifications");
    expect(component).toMatch(/addListener\(\s*"registration"/);
    expect(component).toMatch(/addListener\(\s*"registrationError"/);
    expect(component).toMatch(/addListener\(\s*"pushNotificationActionPerformed"/);
    expect(component).toMatch(/addListener\(\s*"appStateChange"/);
    expect(component).toContain("syncNativePushToken");
    expect(component).toContain("resolveCapacitorDeepLink");
    expect(component).toContain("isAppSurface");
    expect(component).toContain('"/portal"');
  });

  it("posts the native token to /api/push/device and detects the native platform", () => {
    const client = read("lib/native-push-client.ts");
    expect(client).toContain("isNativePlatform");
    expect(client).toContain('fetch("/api/push/device"');
    expect(client).toContain("enableNativePush");
    const route = read("app/api/push/device/route.ts");
    expect(route).toContain("export async function POST");
    expect(route).toContain("export async function DELETE");
    expect(route).toContain("registerPushDevice");
    expect(route).toContain("removePushDevice");
    expect(route).toContain("rate_limited");
  });

  it("switches the settings card to native state and skips the web service worker in the shell", () => {
    const card = read("components/PushNotificationsCard.tsx");
    expect(card).toContain("nativePushPlatform");
    expect(card).toContain("nativePushPermission");
    expect(card).toContain("enableNative");
    const sw = read("components/ServiceWorkerRegister.tsx");
    expect(sw).toContain("nativePushPlatform()");
  });

  it("materializes google-services.json only for sunshine.kiddy.app", () => {
    const script = read("scripts/materialize-google-services.mjs");
    expect(script).toContain('EXPECTED_PACKAGE = "sunshine.kiddy.app"');
    expect(script).toContain("GOOGLE_SERVICES_JSON_BASE64");
    expect(script).toContain("android\", \"app\", \"google-services.json");
  });
});
