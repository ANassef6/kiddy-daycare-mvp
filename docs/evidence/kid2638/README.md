# KID-2638 — P0 Capacitor spike on staging (Android): debug APK + go/no-go

Date: 2026-12-28. Author: Cody. Parent: KID-2633. Plan: approved Capacitor
plan (revision 3d7f468a, copied onto KID-2638).

## Verdict: **GO — round-2 device smoke all pass; P0 closed**

The Capacitor architecture works on Android: the project builds, installs and
renders its native splash, loads **https://sunshine.kiddyapp.net/login** in the
WebView, and Android **verifies App Links** for the spike package through the
live `lib/twa.ts` assetlinks registry (`pm get-app-links` →
`sunshine.kiddyapp.net: verified`; Google `assetlinks:check` → `linked: true`).
The staging web flows the shell loads (login → newsfeed → messenger with file
upload) pass in a mobile headless Chromium run.

**Founder device smoke round 1 (2026-12-28):** install, splash and no address
bar passed; the flows failed because the first APK opened the **public
marketing site `/`** ("It loads on the main website, not the sunshine login
screen!"). Fixed: the shell's launch URL is now `<origin>/login`
(`https://sunshine.kiddyapp.net/login`), and `allowNavigation` is derived from
the same origin. Round 2 APK attached; the founder re-smoke closes the gate.

**Founder device smoke round 2 (2026-12-29):** the round-2 APK opens on the
Sunshine sign-in screen (**pass**), and the founder signed in, checked in Becca
and created a newsfeed post on the device. The only reported issue was a
missing push notification; the remaining flow list (uploads, messenger, Back,
deep link) is still to be confirmed. Push findings:

- **In-app newsfeed notification works.** The founder's post ("testing new app"
  by `bluestaff`) created a parent in-app row on staging: signed in as
  `parent@example.test`, `/child/notifications` shows "New post from bluestaff —
  testing new app". The announcement emission path is intact.
- **OS push is out of P0 scope (P2 / KID-2640).** The spike APK declares only
  `INTERNET` and has no `@capacitor/push-notifications`/FCM plugin; the PWA's
  VAPID web-push subscription cannot be registered inside the Capacitor WebView.
  Push is delivered by P2, after P1's Play internal-testing cut.
- **Manual child check-in/out sends no notification today.** `checkInOutAction`
  writes `check_in` + audit only; the only attendance notifications are bus
  arrival (`bus_on`/`bus_off`) and end-of-day auto-checkout. Checking in Becca
  therefore sends nothing on any surface (PWA/TWA included); it is pre-existing
  behavior, not a shell regression.

**Founder round-2 flow confirmation (2026-12-29, follow-up card on KID-2638):**
- Uploads in the shell: **pass**.
- Messenger with a photo: **pass**.
- Android Back button: **pass**.
- Deep link to `https://sunshine.kiddyapp.net/child/newsfeed`: **pass**.
- In-app Notifications bell shows "New post from bluestaff — testing new app":
  **yes** — matches the staging evidence above.
- Manual child check-in/out: founder chose **add parent notifications for
  manual check-in and check-out to P2 (KID-2640)**. Recorded in KID-2640's
  scope; not part of P0/P1.

With those answers every P0 acceptance leg is confirmed on the founder's
device: GO. P0 closes and P1 (KID-2639) is unblocked.

The one leg that could not run on this host is **in-WebView** interaction testing on this host:
there is no `/dev/kvm`. Under QEMU TCG the Android 13 system-server/SystemUI
ANRs and the WebView renderer crashes with `SIGTRAP` (`Renderer process crashed`)
on both the Google-APIs and AOSP images after loading the site, so the
login/upload/messenger clicks could not be driven inside the emulator WebView.
The founder's device run on the attached debug APK closed that gap (all-pass
above); P1 can start.

## Deliverable — debug APK

**Attachment on KID-2638 (round 2 — start at `/login`):** `sunshine-spike-login-debug-kid2638.apk`

The round 1 APK (`sunshine-spike-debug-kid2638.apk`, SHA-256
`4204065a…8dcde7`) opened the marketing root `/`; install the round 2 APK over
it (same applicationId and debug cert, updates in place).

| Item | Value |
| --- | --- |
| file | `sunshine-spike-login-debug-kid2638.apk` |
| SHA-256 | `cc960655e9ebcbdbc7af2f49485171432a17c2f2f704044aaef2adcf767896b5` |
| size | 6,685,768 bytes |
| applicationId | `sunshine.kiddy.app.spike` (side-by-side with the Play TWA; does not replace/conflict with `sunshine.kiddy.app`) |
| label | Sunshine Spike |
| versionCode / versionName | 1 / 1.0 |
| min / target / compile SDK | 26 / 37 / 37 |
| signature | debug keystore, cert SHA-256 `9D:7D:8D:C9:19:95:8F:05:50:49:6A:06:78:10:2E:78:77:4B:BD:FE:43:58:FD:F6:6D:E0:C2:BC:3B:E3:34:78` (v2) |
| server.url | `https://sunshine.kiddyapp.net/login` (staging Worker / Sunshine clone; launch URL = origin + `/login`) |
| deep link | `https://sunshine.kiddyapp.net/*`, `autoVerify=true` App Links |
| INTERNET permission | declared (Capacitor template moved it to the manifest; verified present) |

Debug keystore (outside the repo, for rebuilds):
`/paperclip/keystores/kiddy-capacitor-spike-debug.keystore`
(alias `androiddebugkey`, storepass `android`). The P0 spike debug cert is
added to `lib/twa.ts` for package `sunshine.kiddy.app.spike`; **P1 removes**
that package + fingerprint and uses `sunshine.kiddy.app` with the release/Play
signing already in the registry.

Build recipe and config details: [docs/CAPACITOR.md](../../CAPACITOR.md).
Raw manifest/signature/badging outputs: `apksigner.txt`,
`aapt2-badging.txt`, `AndroidManifest.plain.txt`, `apk-sha256.txt`,
`apk-capacitor-config.json` (bundled config from round 2 APK: `server.url` →
`https://sunshine.kiddyapp.net/login`).

## What was verified

### Staging deploy (PR #253 → staging)

- PR #253 merged as `05b0cf1` (`d47f856` implementation; follow-up commit adds
  docs + StatusBar alignment config).
- Staging workflow run `52297804831`: verify job (tsc + db-split test + OpenNext
  build + wrangler dry-run) **pass**; deploy job uploaded and deployed
  `kiddy-web-staging` — **Current Version ID `2a24d389-ed6c-4df9-adce-487df0308e92`**.
  The post-deploy Chatwoot chunk check returned a transient 404 immediately
  after upload and marked the job failed; running the same check seconds later
  passed: `KID-2538 smoke: OK — https://chatwoot.kiddyapp.net is inlined ...`
  (`chatwoot-bundle-check.txt`).
- `https://staging.kiddyapp.net/login` 200; `https://sunshine.kiddyapp.net/login` 200.
- Deployed layout chunk `/_next/static/chunks/app/layout-b076761d8845b169.js`
  contains `appUrlOpen` — `NativeShell` shipped to staging.

### Assetlinks registry + App Links

- Live `https://sunshine.kiddyapp.net/.well-known/assetlinks.json`
  (`live-assetlinks.json`): 4 packages; `sunshine.kiddy.app.spike` carries the
  shared release cert + spike debug cert (2 fingerprints).
- Google Digital Asset Links `assetlinks:check` for package
  `sunshine.kiddy.app.spike` + spike cert: `{"linked": true}` (`da-check-spike.json`).
- Emulator (Android 13 AOSP, WebView 101, TCG) `pm get-app-links
  sunshine.kiddy.app.spike` after `pm verify-app-links --re-verify`:
  `Domain verification state: sunshine.kiddyapp.net: verified`
  (`emulator-app-links-verified.txt`).
- `adb shell am start -a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d "https://sunshine.kiddyapp.net/child/newsfeed" sunshine.kiddy.app.spike`
  started `sunshine.kiddy.app.spike/.MainActivity` (same intent resolves to a
  resolver only because the AOSP image has no browser/default handler).

### Native shell on the emulator

- Debug APK installed on Android 13 (API 33, AOSP and Google-APIs images) —
  `adb install -r ...` → `Success`; `pm get-app-links` above.
- Native splash screen captured (`native-splash-emulator.png` — Android 12+
  system splash with the branded Sunshine adaptive icon; the
  `@capacitor/splash-screen` branded portrait/landscape drawables are generated
  from the Sunshine logo and packaged in `res/drawable-*`).
- Capacitor boot logs show plugin registration (App, SplashScreen, StatusBar,
  built-in SystemBars) and `Capacitor: Loading app at https://sunshine.kiddyapp.net`
  (round 1). Round 2's bundled `assets/capacitor.config.json` was verified to
  carry `"url": "https://sunshine.kiddyapp.net/login"`; live
  `https://sunshine.kiddyapp.net/login` returns 200 with title "Sunshine Daycare".
  Round 2 was rebuilt with the registered debug cert (`9d7d8dc9…33478`) so it
  updates the round 1 install in place.
- WebView was placed at `screenY=24` on a `320x640` / 24px status-bar display
  (DevTools description `screenY:24, height:616`), confirming SystemBars native
  inset padding keeps content below the status bar.
- **Not completed on emulator:** in-WebView login/newsfeed/upload/messenger and
  back-button/deep-link navigation after page load. No `/dev/kvm`; QEMU TCG
  causes SystemUI ANRs and WebView renderer `SIGTRAP` crashes; the app process
  then dies because Capacitor's `onRenderProcessGone` returns `false` when no
  listener handles it (`emulator-renderer-crash.txt`). This is recorded as a P1
  hardening item, not a blocker to the shell contract.

### Web flows the shell loads (headless Chromium, mobile 390×844, Android UA)

Run against `https://sunshine.kiddyapp.net` with the staging Sunshine parent
fixture `parent@example.test` (password not recorded):

| Flow | Result |
| --- | --- |
| Login | 200 → redirected to `/child`; children render (Leo/Ella/Becca); signed in as `parent@example.test` (`chrome-01-login-child.png`) |
| Newsfeed | `/child/newsfeed` renders post cards (`chrome-02-newsfeed.png`) |
| Messenger + upload | `/child/messages`: attached a 64×64 PNG + sent a message; `/api/media/presign` **200**, direct R2 `PUT` **200**, attachment `GET` **200**, server action **303** redirect, message text rendered (`chrome-03-messages-before.png`, `chrome-05-messages-send.png`) |

Local checks after the `/login` fix: `npx tsc --noEmit` clean; targeted unit
tests `tests/unit/kid443-assetlinks.test.ts` +
`tests/unit/kid2638-capacitor-spike.test.ts` **13/13 pass** (the config guard
now asserts the `/login` launch URL and host-derived `allowNavigation`); PR CI
verify + audit pass for round 1.

## Founder on-device smoke checklist (debug APK)

Install `sunshine-spike-login-debug-kid2638.apk` (allows install from unknown
sources; installs alongside the Play "Sunshine Daycare" app; updates the round
1 spike in place). Then:

1. Launcher shows **Sunshine Spike** with the Sunshine artwork icon; cold
   start shows the branded native splash, status bar is readable and content
   starts below it (no content under the clock/cutout).
2. The app opens on the **Sunshine sign-in screen**
   (`https://sunshine.kiddyapp.net/login`, heading "Sign in", Sunshine brand),
   not the public marketing website. Sign in with a parent or staff account
   (`parent@example.test` / its Sunshine password). Confirm the page is fully
   interactive (no blank page, no browser URL bar).
3. Open **Newsfeed** and confirm posts/media render.
4. Open **Messages**, attach a photo and send a message; confirm the sent
   bubble + attachment render; also try a photo/video upload from the portal
   if signed in as staff.
5. Press Android **Back** a few times: it should step back through history and
   minimize the app at the root (not close abruptly).
6. Deep link: run or tap `https://sunshine.kiddyapp.net/child/newsfeed` — the
   app should open directly on that page. (App Links are verified; if another
   verified handler opens, choose Sunshine Spike / set it as default.)
7. Push is **not expected** in this spike build (P2 / KID-2640). In-app
   notifications still appear in the app's Notifications bell. Manual child
   check-in does not notify on any surface today (only bus arrival does); the
   founder added manual check-in/out parent notifications to P2 (KID-2640).

**Round-2 result:** steps 1–7 confirmed on the founder's device (all pass).

## Findings → P1/P2/P3 scope changes

1. **Renderer-crash recovery (P1, +0.5 day):** Capacitor returns `false` from
   `BridgeWebViewClient.onRenderProcessGone` → app process crash. Add
   `WebViewListener` / `MainActivity` recovery that reloads the WebView (and
   keeps an error/retry surface) before Play rollout.
2. **Android 15/16 edge-to-edge QA (P1):** StatusBar backgroundColor/overlay
   are no-ops on API 36; SystemBars native insets handled API 33 in the
   emulator, but API 36 device/emulator edge-to-edge must be on the P1 QA
   matrix.
3. **WebView floor (P1):** `browserslist` targets Chrome 111+; ensure a modern
   Play-updated WebView and consider setting `android.minWebViewVersion`.
4. **P0-only package/registry entries (P1):** switch `appId` to
   `sunshine.kiddy.app`; remove `sunshine.kiddy.app.spike` + debug fingerprint
   from `lib/twa.ts`/test; keep release + Play App Signing fingerprints; turn
   `webContentsDebuggingEnabled` off; P1 AAB signed with the Play upload key.
5. **`server.url` risk (P1):** Capacitor documents `server.url` as a
   live-reload facility, but the approved plan is a live-site WebView shell
   (the app is SSR Next.js). Keep `allowNavigation` restricted to
   `sunshine.kiddy.app`, verify Play policy review, and pin production URL via
   `CAPACITOR_SERVER_URL`.
6. **P2 push:** no native push plugin in P0. P2 adds
   `@capacitor/push-notifications`, FCM/APNs backend + token registry, dual
   stack with web-push, and re-registration; needs the founder's Firebase
   console step (`google-services.json` stays out of the repo). Keep the public
   Play rollout after P2 so replacing the TWA does not leave Android users
   without push (P1 is the internal-testing track only). **Founder decision
   (2026-12-29): P2 also adds parent notifications for manual child check-in
   and check-out** (it sends none today; only bus arrival and auto-checkout do).
7. **P3 iOS:** add `@capacitor/ios`, Apple App Site Association endpoint for
   universal links, TestFlight/App Store; hard founder gate remains Apple
   Developer account + Mac with Xcode.

## Re-estimate P1–P3 (from P0 evidence)

| Phase | Scope delta vs plan | Estimate |
| --- | --- | --- |
| **P1 — Android v1 to Play** | Switch to `sunshine.kiddy.app`, remove spike registry/debug config, release/upload-key AAB, renderer-crash recovery, API 36 edge-to-edge check, Play internal-testing upload, listing refresh, founder in-place update check | **~1.5–2.5 engineer-days** + Play review/track time; no new external dependency (existing Play Console/upload key) |
| **P2 — Push backend (FCM/APNs)** | Firebase project + service-account credentials (founder guided step ~30–45 min), `@capacitor/push-notifications`, device-token table/API, dual-stack send path, re-registration, audit of every push site, staging tests | **~3–5 engineer-days** + founder console setup; largest remaining work item |
| **P3 — iOS TestFlight → App Store** | `@capacitor/ios`, iOS shell plugins/splash/icons, universal links (AASA route), APNs wiring on top of P2, TestFlight build, App Store metadata/privacy + review | **~2–3 engineer-days** once gate clears + Apple review (days); **blocked on Apple Developer account + Mac with Xcode** |

Critical path ≈ **6.5–10.5 engineer-days** plus human console gates and store
review. P0 removes the Android integration unknowns (Capacitor build, assetlinks
App Links, hosted SSR in WebView, upload path) from P1's risk.

## Evidence index

- `native-splash-emulator.png` — Android 12+ system splash on emulator
- `chrome-01-login-child.png`, `chrome-02-newsfeed.png`,
  `chrome-03-messages-before.png`, `chrome-05-messages-send.png` — staging web
  flow screenshots
- `live-assetlinks.json`, `da-check-spike.json` — live registry + Google check
- `emulator-app-links-verified.txt`, `emulator-renderer-crash.txt` — Android
  App Links verification and QEMU TCG renderer-crash excerpt
- `apksigner.txt`, `aapt2-badging.txt`, `AndroidManifest.plain.txt`,
  `apk-sha256.txt`, `apk-capacitor-config.json`, `chatwoot-bundle-check.txt` —
  APK / deploy checks
- `staging-in-app-notification.txt` — round 2: founder's post created the
  parent in-app notification on staging (push remains P2)
