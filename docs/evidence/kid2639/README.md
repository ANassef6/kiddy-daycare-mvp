# KID-2639 — P1 Android v1 to Play: replace the TWA in place

Date: 2026-12-29. Author: Cody. Parent: KID-2633. Plan: approved Capacitor
plan (revision 3d7f468a). P0: KID-2638 (GO, closed).

## Status: Play internal + early-access (alpha) tracks shipped (v8 / 8.0.0) — founder accepted 2026-12-29

The Capacitor app now uses the Play TWA's package `sunshine.kiddy.app` with a
new release-signed AAB (versionCode 8 / 8.0.0) uploaded to the **internal**
track and the **alpha** (closed / early-access) track. The upload key is the
existing release keystore (cert `8C:E1:…:01:BD`), so the Play app record and
signing certificate are unchanged. The live assetlinks registry has the spike
removal deployed (3 packages).

Early-access testers on the `alpha` track previously had v6 (`6.0.0`); the
`alpha` track now carries release `8 (8.0.0)` (status `completed`) with the
same en-US/ar release notes as `internal`, so those testers receive the new
native app in place (Play API edit committed 2026-12-29).

**Founder accepted the device check on 2026-12-29:** the in-place Play update
on the founder's device replaced the TWA and the flows passed (checklist
below). Push is P2 / KID-2640 by founder decision (not in this build); the
public rollout waits for P2.

## Deliverable — Play internal track

| Item | Value |
| --- | --- |
| package / applicationId | `sunshine.kiddy.app` (same as TWA; in-place update) |
| versionCode / versionName | `8` / `8.0.0` |
| AAB SHA-256 | `3a44231ca3d8c43eb851cf12bb36148a12550d1cb1913d6364abccab51e1bab4` |
| AAB size | 3,147,119 bytes |
| Play tracks | internal + alpha (early access), both release `8 (8.0.0)`, status `completed` (`play-tracks.json`) |
| Play bundle record | versionCode 8, sha256 `3a4423…bab4` (`play-bundles.json`) |
| signing cert | release/upload keystore `CN=Kiddy Release`, SHA-256 `8C:E1:28:14:12:5F:D3:5D:B0:F6:62:DC:56:D6:F3:D5:E5:A3:F7:14:BC:2C:26:56:48:3F:30:26:3D:50:01:BD` (`aab-cert.txt`) |
| launcher label | `Sunshine Daycare` |
| server.url | `https://sunshine.kiddyapp.net/login` |
| min / target SDK | 26 / 37 (compile 37) |
| minWebViewVersion | 111 |
| webContentsDebuggingEnabled | false |
| Play listing | en-US + ar short/full descriptions refreshed (`play-listings.json`); 3 phone screenshots per locale unchanged |

## Code and deploy

- **PR #259** (`kid2639-android-v1`) merged into `staging` as `46310ca`
  (verify + audit checks pass; run `52481019595`).
- Staging Worker `kiddy-web-staging` deployed from `46310ca`:
  **Current Version ID `f27bbebb-3348-4589-840d-0f21a1d93e3e`** (workflow run
  `52481607520`, verify + deploy steps success).
- `https://sunshine.kiddyapp.net/login` returns 200.
- Live `https://sunshine.kiddyapp.net/.well-known/assetlinks.json` (sha256
  `da2362442eaaf24c7b41c5251adf434b90472b3610e904036534e95a9a4480ae`,
  `live-assetlinks.json`) now publishes **3** packages — `sunshine.kiddy.app`
  (release + Play App Signing fingerprints), `net.kiddyapp.sunshine`,
  `com.kiddy.app`. The P0 `sunshine.kiddy.app.spike` package + debug cert are
  **removed**.
- Google Digital Asset Links `assetlinks:check` for both `sunshine.kiddy.app`
  fingerprints → `linked: true` (`da-check.json`).

### Changes shipped

1. `capacitor.config.ts` — `appId: sunshine.kiddy.app`, `appName: Sunshine
   Daycare`, `webContentsDebuggingEnabled: false`, `minWebViewVersion: 111`,
   `server.url` still `<CAPACITOR_SERVER_URL or sunshine.kiddyapp.net>/login`.
2. `android/app/build.gradle` — namespace/applicationId `sunshine.kiddy.app`,
   versionCode 8 / 8.0.0, release signing from env vars
   (`KIDDY_UPLOAD_STORE_FILE`, `KIDDY_UPLOAD_STORE_PASSWORD`,
   `KIDDY_UPLOAD_KEY_ALIAS`, `KIDDY_UPLOAD_KEY_PASSWORD`; no secrets in repo).
3. `MainActivity` moved to package `sunshine.kiddy.app`; adds a
   `WebViewListener.onRenderProcessGone` handler that captures the last URL,
   detaches/destroys the dead WebView and recreates the activity, restoring the
   URL (instead of Capacitor's default `false` → app process crash).
4. `lib/twa.ts` + `tests/unit/kid443-assetlinks.test.ts` — spike package and
   debug fingerprint removed; release + Play App Signing fingerprints kept.
5. `capacitor-shell/offline.html` — retry goes to `/login` (not marketing `/`).
6. `android/app/src/main/res/values/strings.xml`, manifest comments — label and
   App Links comment updated to the production package.
7. `docs/CAPACITOR.md`, `docs/TWA_ASSETLINKS.md` — P1 build/signing/Play
   recipe and registry state.
8. `tests/unit/kid2638-capacitor-spike.test.ts` — guards updated for the
   production appId, release signing env, WebView floor, renderer recovery and
   registry cleanup.

## Verification

- `npx tsc --noEmit` clean.
- `npx vitest run tests/unit/kid443-assetlinks.test.ts
  tests/unit/kid2638-capacitor-spike.test.ts` → 16/16 pass.
- Release AAB and release APK built from the merged tree with the upload key;
  `keytool -printcert -jarfile` and `apksigner verify --print-certs` report
  SHA-256 `8ce12814…01bd`.
- Release APK badging (`apk-badging.txt`): package `sunshine.kiddy.app`,
  versionCode 8 / 8.0.0, label `Sunshine Daycare`, minSdk 26, targetSdk 37,
  `INTERNET` permission, App Links host `sunshine.kiddyapp.net`.
- Bundled `assets/capacitor.config.json` inside the AAB
  (`aab-capacitor-config.json`) carries `appId sunshine.kiddy.app`,
  `server.url https://sunshine.kiddyapp.net/login`,
  `webContentsDebuggingEnabled false`, `minWebViewVersion 111`.
- Play API upload + track commit succeeded (`play-tracks.json`,
  `play-bundles.json`); listing updates saved (`play-listings.json`).
- Assetlinks live registry verified after staging deploy; DA check
  `linked: true` for both certs.

## P0 carry-over checklist

| P0 item | P1 result |
| --- | --- |
| Switch appId to `sunshine.kiddy.app`; remove spike registry/debug config | Done in code, rebuilt, uploaded; live registry has 3 packages |
| Turn `webContentsDebuggingEnabled` off | Done (`false` in config + bundled AAB config) |
| P1 AAB signed with Play upload key | Done — release keystore cert `8C:E1:…:01:BD`; Play accepted versionCode 8 |
| Renderer-crash recovery (`onRenderProcessGone`) | Implemented in `MainActivity` + unit guard; not crash-injected on-device on this host (no `/dev/kvm`) |
| Android 15/16 edge-to-edge QA | `EdgeToEdge.enable(this)` + SystemBars native insets in config; runtime API 36 QA still needs a device (host has only API 33 image, no KVM) |
| WebView floor | `minWebViewVersion: 111`; older WebView goes to `offline.html` |
| `server.url` / production URL | Same production host `sunshine.kiddyapp.net`; override via `CAPACITOR_SERVER_URL`; `/login` launch; `allowNavigation` restricted to host |
| Push / manual check-in notifications | Out of P1; P2 / KID-2640. Internal track only; public rollout waits for P2 |

## Founder device smoke (Play internal + early-access tracks)

1. Open Google Play on the Android device → **Sunshine Daycare**. If needed,
   join the internal or early-access (alpha) testing programme for this app
   with the founder's Google account (Play Console → testing → testers). The
   update is **8.0.0 (versionCode 8)** on both tracks — update in place; it
   must not ask to install a second app or remove the existing app.
2. Launcher still shows **Sunshine Daycare**; cold start shows the branded
   splash and opens on the **Sunshine sign-in screen** (`/login`, no address
   bar).
3. Sign in (`parent@example.test` or a staff account) → lands on the role home.
4. Open **Newsfeed** — posts/media render.
5. Open **Messages**, attach a photo and send; confirm the sent bubble + photo
   render. Also try an upload from the staff portal if signed in as staff.
6. Press **Back** a few times (steps back through history, minimizes at root).
7. Deep link `https://sunshine.kiddyapp.net/child/newsfeed` opens the app on
   that page.
8. In-app **Notifications** bell shows in-app rows. **OS push is not expected**
   in this build (P2 / KID-2640).
9. Record pass/fail for steps 2–8 on the KID-2639 card. If anything fails,
   attach the screen + exact step; roll back by halting the internal/alpha track
   release if needed.
