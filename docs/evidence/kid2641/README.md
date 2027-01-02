# KID-2641 — P3 iOS app evidence

**Status:** repo-side iOS project and backend wiring complete; store steps wait
on the founder-owned gate (Apple Developer Program account + Mac with Xcode).
This build host is Linux, so no `xcodebuild`, simulator, TestFlight or App
Store step can run here.

## What landed in code

- `ios/` — Capacitor 9.2.1 iOS Xcode project (`ios/App/App.xcodeproj`, Swift
  Package Manager; no CocoaPods). Bundle id `sunshine.kiddy.app`, display name
  `Sunshine Daycare`, iOS 16.0 deployment target, version 1.0 build 1, plugins
  `App`, `Filesystem`, `PushNotifications`, `Share`, `SplashScreen`,
  `StatusBar` (same plugin set as Android).
- `capacitor.config.ts` — `ios` block: `contentInset: "automatic"` (safe area
  for the non-`viewport-fit=cover` site), `allowsLinkPreview: false`.
- `ios/App/App/AppDelegate.swift` — forwards
  `didRegisterForRemoteNotificationsWithDeviceToken` /
  `didFailToRegisterForRemoteNotificationsWithError` to
  `@capacitor/push-notifications`.
- `ios/App/App/Info.plist` — `ITSAppUsesNonExemptEncryption=false`, photo
  library / camera / microphone usage descriptions, display name.
- `ios/App/App/App.entitlements` — `aps-environment` (development; Xcode swaps
  to `production` for distribution) and `associated-domains`
  `applinks:sunshine.kiddyapp.net`; both wired into the App target build
  configurations (`CODE_SIGN_ENTITLEMENTS`).
- `ios/App/App/PrivacyInfo.xcprivacy` — privacy manifest (no tracking; required
  reason API declarations) added to the Resources build phase.
- Brand assets: opaque 1024×1024 `AppIcon-512@2x.png` (Sunshine badge on
  `#B6E8F7`) and 2732×2732 white `Splash.imageset` with the centered Sunshine
  badge, derived from the Android P1 artwork.
- `lib/ios-app.ts` + `app/api/apple-app-site-association/route.ts` +
  `next.config.mjs` rewrite: `/.well-known/apple-app-site-association` served
  as `application/json` for the Sunshine host only; requires `APPLE_TEAM_ID`
  (10 alphanumerics) or fails closed with 404 `ios_app_not_configured`.
- `tests/unit/kid2641-ios-app.test.ts` — AASA host/route rules + iOS project
  guards (bundle id, entitlements, push forwarding, plist keys, privacy
  manifest, opaque icon size, rewrite).
- Docs: `docs/IOS_APP.md` (build / APNs / TestFlight / App Store runbook + gate),
  `docs/CAPACITOR.md`, `docs/PUSH_NOTIFICATIONS.md`, `docs/DEPLOY_SECRETS.md`.
- Fixed a pre-existing stale guard from KID-2652: the Android version guard in
  `tests/unit/kid2638-capacitor-spike.test.ts` expected 9 / 9.0.0 while
  `android/app/build.gradle` was already 10 / 10.0.0.

## Local verification (2026-01-02)

- `npx vitest run tests/unit/kid2641-ios-app.test.ts tests/unit/kid2638-capacitor-spike.test.ts tests/unit/kid2640-capacitor-push.test.ts tests/unit/kid443-assetlinks.test.ts`
  → **4 files, 32 tests passed**.
- `npx tsc --noEmit` → clean.
- `npx cap add ios` / `npx cap sync ios` → generated the Xcode project, wrote
  `Package.swift` with the 6 iOS plugins and `ios/App/App/capacitor.config.json`
  (both generated files are gitignored).
- App icon PNG IHDR: 1024×1024, colour type 2 (RGB, no alpha). Splash
  images: 2732×2732 RGB.
- PR [#278](https://github.com/ANassef6/kiddy-daycare-mvp/pull/278) merged to
  `staging` at `a33d76d` (2027-01-02T00:22:16Z); staging deploy run
  `53222322784` succeeded.
- Live staging probe: `GET
  https://staging.kiddyapp.net/.well-known/apple-app-site-association` →
  `404 application/json {"error":{"code":"ios_app_not_configured",...}}` — the
  rewrite reaches the route and fails closed without `APPLE_TEAM_ID` (staging
  is a generic host and has no Team ID yet; `/.well-known/assetlinks.json`
  still answers 404 as before).

## Not yet verified (gate / no macOS host)

- Xcode build, simulator/device run, the 13-item TestFlight checklist.
- APNs delivery with real `APNS_*` secrets (Apple account needed).
- Universal Links verification on a production-shaped host (needs
  `APPLE_TEAM_ID` set + Associated Domains installed from an Apple-signed
  build).
- App Store Connect record, TestFlight upload, App Store review submission.

## Gate / next human actions

1. Apple Developer Program account (99 USD/year) — active.
2. Mac with Xcode signed into that account (or an agreed macOS CI runner).
3. Provide the 10-character Apple Team ID (`APPLE_TEAM_ID`) and the APNs key
   (`APNS_KEY_P8`, `APNS_KEY_ID`) via Paperclip Secrets — see docs/IOS_APP.md.
4. Create the App Store Connect record and run the TestFlight checklist; then
   submit for App Store review.
