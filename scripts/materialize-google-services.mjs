#!/usr/bin/env node
// KID-2640: materialize android/app/google-services.json for the Capacitor
// Android build from a secret env value. The file is gitignored and never
// committed.
//
// Usage (run before `npx cap sync android` / `./gradlew bundleRelease`):
//   GOOGLE_SERVICES_JSON_BASE64="$(base64 -w0 google-services.json)" \
//     node scripts/materialize-google-services.mjs
// or
//   GOOGLE_SERVICES_JSON="$(cat google-services.json)" \
//     node scripts/materialize-google-services.mjs
//
// The script verifies the Android package id is sunshine.kiddy.app so a file
// from the wrong Firebase app cannot be baked into a release build.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXPECTED_PACKAGE = "sunshine.kiddy.app";
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const target = path.join(root, "android", "app", "google-services.json");

function readRaw() {
  const raw = String(process.env.GOOGLE_SERVICES_JSON ?? "").trim();
  if (raw) return raw;
  const b64 = String(process.env.GOOGLE_SERVICES_JSON_BASE64 ?? "").trim();
  if (b64) return Buffer.from(b64.replace(/\s+/g, ""), "base64").toString("utf8");
  return "";
}

const raw = readRaw();
if (!raw) {
  console.error(
    "KID-2640: set GOOGLE_SERVICES_JSON or GOOGLE_SERVICES_JSON_BASE64 to the Firebase google-services.json contents."
  );
  process.exit(1);
}

let parsed;
try {
  parsed = JSON.parse(raw);
} catch (err) {
  console.error("KID-2640: google-services.json is not valid JSON:", err.message);
  process.exit(1);
}

const packageNames = (Array.isArray(parsed.client) ? parsed.client : [])
  .map((client) => client?.client_info?.android_client_info?.package_name)
  .filter((name) => typeof name === "string" && name.length > 0);

if (packageNames.length === 0) {
  console.error("KID-2640: google-services.json has no Android client package_name.");
  process.exit(1);
}
if (!packageNames.includes(EXPECTED_PACKAGE)) {
  console.error(
    `KID-2640: google-services.json targets ${packageNames.join(", ")} — expected ${EXPECTED_PACKAGE}.`
  );
  process.exit(1);
}
if (!parsed.project_info?.project_id || !parsed.project_info?.project_number) {
  console.error("KID-2640: google-services.json is missing project_info.project_id/project_number.");
  process.exit(1);
}

fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, JSON.stringify(parsed, null, 2));
console.log(`KID-2640: wrote ${path.relative(root, target)} (project ${parsed.project_info.project_id})`);
