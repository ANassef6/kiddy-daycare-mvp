// KID-443 defect 2: /.well-known/assetlinks.json for the Sunshine TWA. QA +
// the KID-440 hand-off recorded it as NOT published on
// sunshine.kiddyapp.net — the TWA could never reach verified immersive mode
// on devices.
//
// Pinned here:
//   - lib/twa.ts resolves the statement set per REQUEST HOST through the
//     same per-origin tenancy rule as every tenant surface: the known
//     `sunshine` subdomain gets the net.kiddyapp.sunshine statement, apex /
//     legacy / preview / unknown subdomains stay fail-closed (no statement);
//   - the fingerprint is the release cert digest in the assetlinks-required
//     shape (colon-separated uppercase hex octets), public by design,
//     matching the QA-recorded hex digest 8ce12814…01bd (derived, never
//     hand-copied). KID-2444: the previous base64 rendering is rejected by
//     the Digital Asset Links API as a malformed fingerprint; pin the hex
//     shape so it cannot regress;
//   - the serving path is wired as code: next.config rewrites
//     /.well-known/assetlinks.json → /api/assetlinks, whose route is
//     application/json and never renders one tenant's statement for another
//     host.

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
  KIDDY_CAPACITOR_SPIKE_CERT_SHA256,
  KIDDY_PLAY_SIGNING_CERT_SHA256,
  KIDDY_RELEASE_CERT_SHA256,
  TWA_RELATION,
  assetLinksForHost,
} from "@/lib/twa";
import { GET as AssetlinksRouteGET } from "@/app/api/assetlinks/route";
import { queryRun } from "@/lib/db";
import { seedFixture } from "../helpers";

const APEX = "daycare.test";

beforeEach(async () => {
  process.env.PUBLIC_APEX_DOMAIN = APEX;
  mockHeaders = {};
  await seedFixture();
});

afterEach(() => {
  delete process.env.PUBLIC_APEX_DOMAIN;
});

describe("KID-443: assetlinks resolves per request host (same tenancy rule as the surfaces)", () => {
  // Production layout (docs/evidence/kid437): the live Sunshine daycare's
  // stored subdomain is the `sunshine` label — the fixture's random demo slug
  // is renamed to the production value for the host-shape assertions below.
  beforeEach(async () => {
    await queryRun("UPDATE institute SET subdomain = 'sunshine' WHERE id = (SELECT id FROM institute ORDER BY created_at LIMIT 1)");
  });
  it("the sunshine tenant subdomain publishes the sunshine.kiddy.app statement first, then the legacy packages", () => {
    const statements = assetLinksForHost(`sunshine.${APEX}`);
    expect(statements!.map((s) => s.target.package_name)).toEqual([
      "sunshine.kiddy.app", // KID-459: board naming rule <daycare>.kiddy.app — the Play app record package
      "net.kiddyapp.sunshine", // KID-440/443/446/454/456 test TWA/APK lineage
      "com.kiddy.app", // KID-251 control build still installed on QA devices
      "sunshine.kiddy.app.spike", // KID-2638 Capacitor P0 spike (debug key); removed in P1
    ]);
    for (const s of statements!) {
      expect(s.relation).toEqual([TWA_RELATION]);
      expect(s.target.namespace).toBe("android_app");
      expect(s.target.sha256_cert_fingerprints).toContain(KIDDY_RELEASE_CERT_SHA256);
    }
  });

  it("KID-470: only the Play package carries the Play App Signing fingerprint alongside the release cert", () => {
    const statements = assetLinksForHost(`sunshine.${APEX}`);
    expect(statements!.length).toBe(4);
    const byPackage = new Map(
      statements!.map((s) => [s.target.package_name, s.target.sha256_cert_fingerprints]),
    );
    // sunshine.kiddy.app is signed by Play App Signing on its distributed
    // builds, so it must verify against BOTH signs of identity.
    expect(byPackage.get("sunshine.kiddy.app")).toEqual([
      KIDDY_RELEASE_CERT_SHA256,
      KIDDY_PLAY_SIGNING_CERT_SHA256,
    ]);
    // The legacy packages keep ONLY the release/upload certificate.
    expect(byPackage.get("net.kiddyapp.sunshine")).toEqual([KIDDY_RELEASE_CERT_SHA256]);
    expect(byPackage.get("com.kiddy.app")).toEqual([KIDDY_RELEASE_CERT_SHA256]);
    // KID-2638: the side-by-side Capacitor spike debug build verifies against
    // its own debug certificate alongside the shared release cert.
    expect(byPackage.get("sunshine.kiddy.app.spike")).toEqual([
      KIDDY_RELEASE_CERT_SHA256,
      KIDDY_CAPACITOR_SPIKE_CERT_SHA256,
    ]);
    expect(KIDDY_CAPACITOR_SPIKE_CERT_SHA256).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
    expect(KIDDY_CAPACITOR_SPIKE_CERT_SHA256.split(":")).toHaveLength(32);
  });

  it("generic hosts (apex/legacy/previews/subdomain-less) publish nothing — fail closed", () => {
    for (const host of [APEX, `www.${APEX}`, `a.b.${APEX}`, "kiddy-one.vercel.app", "localhost:3000", "", null]) {
      expect(assetLinksForHost(host as string)).toBeNull();
    }
  });

  it("an unknown / non-tenant subdomain publishes nothing either", () => {
    expect(assetLinksForHost(`mapletree.${APEX}`)).toBeNull();
    expect(assetLinksForHost(`admin.${APEX}`)).toBeNull(); // reserved label
  });

  it("the release fingerprint is the QA-recorded release digest in colon-separated hex", () => {
    // KID-2444: Digital Asset Links only accepts colon-separated uppercase hex
    // (32 octets). The old base64 rendering made the DA API reject the whole
    // file and Chrome opened an unverified Custom Tab instead of a TWA.
    expect(KIDDY_RELEASE_CERT_SHA256).toBe(
      "8C:E1:28:14:12:5F:D3:5D:B0:F6:62:DC:56:D6:F3:D5:E5:A3:F7:14:BC:2C:26:56:48:3F:30:26:3D:50:01:BD",
    );
    expect(KIDDY_RELEASE_CERT_SHA256).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
    expect(KIDDY_RELEASE_CERT_SHA256.split(":")).toHaveLength(32);
  });

  it("the Play fingerprint is the Android-Publisher-reported Play App Signing digest in colon-separated hex", () => {
    // KID-470: the Android Publisher API reported the Play-signed versionCode 5
    // APK certificate as this digest (the Play App Signing key, not the upload key).
    expect(KIDDY_PLAY_SIGNING_CERT_SHA256).toBe(
      "AF:88:F9:A0:80:C2:16:AF:64:B7:BC:CA:B6:64:8D:88:AB:7B:53:5E:A0:01:53:7E:AF:70:F4:71:E0:B7:EB:D7",
    );
    expect(KIDDY_PLAY_SIGNING_CERT_SHA256).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/);
    expect(KIDDY_PLAY_SIGNING_CERT_SHA256.split(":")).toHaveLength(32);
  });

  it("the route serves JSON, serves only the request host's own statements, no-store on its failure paths", async () => {
    const src = fs.readFileSync(path.join(process.cwd(), "app/api/assetlinks/route.ts"), "utf8");
    expect(src).toContain("assetLinksForHost");
    expect(src).toContain("NextResponse.json");
    expect(src).toContain("Cache-Control");
    // regression: it must never publish a package when the host has no TWA
    mockHeaders = { host: APEX };
    const res = await AssetlinksRouteGET();
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await res.json();
    expect(body?.error?.code).toBe("no_twa_app");
  });

  it("the well-known path is routed as code (next.config rewrites → the api route)", () => {
    const cfg = fs.readFileSync(path.join(process.cwd(), "next.config.mjs"), "utf8");
    expect(cfg).toContain('"/.well-known/assetlinks.json"');
    expect(cfg).toContain('"/api/assetlinks"');
  });
});
