# KID-2595 — serve the Sunshine center on staging for Play closed-track testers

Date: 2026-12-22. Author: Cody.

Founder direction (KID-215, 2026-12-22 10:01Z): Sunshine is the founder's
testing centre — all families there are friends with testing data, nothing
real. Testers use the Play closed-track app (TWA wrapping
`https://sunshine.kiddyapp.net`). Serve staging behind that same domain so a
staging fix reaches testers the same day without waiting for a production cut.

## Result

**`https://sunshine.kiddyapp.net` now serves the staging Worker
`kiddy-web-staging`** (staging database + staging build). The domain, DNS
record and TWA package are unchanged.

| Item | Before (prod) | After (staging) |
| --- | --- | --- |
| Zone route `sunshine.kiddyapp.net/*` (id `290823ce0c5d45b1b9b8b8e8370fb1a6`) | `kiddy-web` | `kiddy-web-staging` |
| DNS `sunshine.kiddyapp.net` CNAME → `b4b44b37769285ea.vercel-dns-017.com`, proxied | unchanged | unchanged |
| Served login chunk | `page-46925c3e02d0b8b0.js` | `page-941e6520c5d11c37.js` (same as `staging.kiddyapp.net`) |
| Asset links | 200, same fingerprints | 200, same fingerprints |
| Data | production Sunshine | staging clone of Sunshine (test data) |

No production database or production storage was written. Production stays
reachable at `https://kiddyapp.net`, `https://www.kiddyapp.net`,
`https://maple-grove.kiddyapp.net` and
`https://kiddy-web.trois4ever.workers.dev`.

## Changes

1. **`lib/subdomain.ts`** — added `staging` to `RESERVED_SUBDOMAINS`. Staging
   now needs `PUBLIC_APEX_DOMAIN=kiddyapp.net` so `sunshine.kiddyapp.net`
   resolves as a tenant host (for tenancy, manifest and asset links), while
   `staging.kiddyapp.net` must remain the generic staging surface.
2. **`tests/unit/kid212-subdomain.test.ts`** — pins `staging.<apex>` as a
   reserved/apex host.
3. **Staging Worker** — deployed code above, then set Worker secret
   `PUBLIC_APEX_DOMAIN=kiddyapp.net` on `kiddy-web-staging` (staging only;
   production already had the binding).
4. **Staging data** — cloned the Sunshine centre and its related test data from
   production into staging via a temporary read-prod / write-staging Worker
   using the existing Hyperdrive bindings (same pattern as earlier DB probes).
   No production rows were changed.
5. **Cloudflare route** — updated the existing zone route id
   `290823ce0c5d45b1b9b8b8e8370fb1a6` from script `kiddy-web` to
   `kiddy-web-staging` with a `PUT` to the Workers Routes API. DNS untouched;
   the route is out-of-band (not declared in `wrangler.jsonc`), so future
   staging deploys keep it.

### Staging deploy record

| Item | Value |
| --- | --- |
| Branch / change | `kid2595-sunshine-staging` (from `origin/staging` `7d39ce9`) |
| Worker | `kiddy-web-staging` |
| Deploy message | `KID-2595-reserved-staging-host` |
| Code version | `1da9409e-c925-4cd9-b44a-5619cae0d93e` |
| Current version (after `PUBLIC_APEX_DOMAIN` secret) | `d383c41d-668e-4f34-8fb1-9ad6516edcb5` |
| Previous rollback version | `8ad950ce-adf9-4f8d-9b65-80ea696397e7` |
| Build inputs | `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`, Chatwoot base URL + public website token, `KIDDY_CSP_MODE=enforce`, build-time placeholder `SESSION_SECRET` |
| New Worker secret | `PUBLIC_APEX_DOMAIN=kiddyapp.net` (staging) |

### Staging Sunshine clone

Cloned from the production Sunshine centre (`mtnfwlhn-jokgnsiw`) into the
staging database (`pjubkhhuccoqboypgpty`) in one transaction, with account IDs
remapped to existing staging rows where the same test email already existed
(`mayoda0@gmail.com`; staging `system` / platform operator untouched):

| Data | Count |
| --- | --- |
| Institute / branch / rooms | 1 Sunshine Daycare (`subdomain=sunshine`) / 1 / 5 |
| Staff / linked staff accounts | 6 / 5 |
| Children / family links | 15 / 26 |
| Accounts in the Sunshine tenant (owner + staff + parents) | 24 |
| Credential hashes equal to production | 24 / 24 (same passwords; no credential values copied to evidence) |
| Newsfeed posts / comments / likes / tags | 23 / 7 / 14 / 77 |
| Messages / threads | 81 / 13 |
| Daily reports / check-ins / bus events | 11 / 183 / 26 |
| Forms / responses | 5 / 9 |
| Consents / incidents / events | 22 / 1 / 8 |
| Notifications | 280 |

Copied accounts have `auth_user_id` cleared (app-side password verification is
the login path, matching production for these test accounts). Media/branding
URLs that pointed at production public storage remain read-only URLs; no
production object was modified. Push subscriptions and notification
preferences were not copied; a tester can re-enable notifications in staging.

## Verification (2026-12-22, after the route flip)

| Check | Result |
| --- | --- |
| `GET https://sunshine.kiddyapp.net/login` | 200, `x-opennext: 1`; login chunk `page-941e6520c5d11c37.js` matches `https://staging.kiddyapp.net/login` and differs from `https://kiddyapp.net/login` (`page-46925c3e02d0b8b0.js`) |
| `GET https://sunshine.kiddyapp.net/` | 200; Sunshine Daycare brand |
| `GET https://sunshine.kiddyapp.net/manifest.webmanifest` | 200; `name: "Sunshine Daycare"`, `display: "standalone"`, `start_url: "/"`, theme `#6366f1` |
| `GET https://sunshine.kiddyapp.net/.well-known/assetlinks.json` | 200; packages `sunshine.kiddy.app` (release + Play signing fingerprints), `net.kiddyapp.sunshine`, `com.kiddy.app`; sha256 `da2362442eaaf24c7b41c5251adf434b90472b3610e904036534e95a9a4480ae` |
| Google Digital Asset Links `assetlinks:check` `sunshine.kiddy.app` release cert `8C:E1:…:01:BD` | `linked: true` |
| Google Digital Asset Links `assetlinks:check` `sunshine.kiddy.app` Play signing cert `AF:88:…:EB:D7` | `linked: true` |
| Login on `sunshine.kiddyapp.net` with cloned test parent `parent@example.test` | 200; `/child` renders Sunshine Daycare, Leo Nguyen, Ella Nguyen, Becca Nassef |
| Staging clone credential hashes vs production | 24/24 match |
| Production surfaces: `kiddyapp.net/login`, `maple-grove.kiddyapp.net/login`, `kiddy-web.trois4ever.workers.dev/login` | all 200, `x-opennext: 1` |
| `staging.kiddyapp.net/login` after apex secret | 200 (generic Kiddy surface preserved) |
| Cloudflare zone route | `sunshine.kiddyapp.net/*` → `kiddy-web-staging`; DNS CNAME unchanged, proxied |
| Device/emulator TWA check | see "TWA device check" below |

### TWA device/emulator check

TWA full-screen behaviour depends on Android Chrome verifying Digital Asset
Links for `sunshine.kiddyapp.net`. The published statement and Google's
verifier both pass for both `sunshine.kiddy.app` fingerprints above.

A live check was attempted on a local Android 13 (`android-33`, google_apis,
x86_64) emulator with the v7 universal APK (`sunshine.kiddy.app`,
versionCode 7):

- APK installed and `LauncherActivity` launched; the TWA splash screen rendered
  edge-to-edge with no URL bar or browser chrome.
- The host has no `/dev/kvm`, so the emulator ran in software emulation. Under
  that load Chrome's sandboxed renderer processes repeatedly crashed and the
  login page could not be driven inside the emulator, so the on-device login
  step is **not** independently recorded here.
- Login itself was verified over HTTP against the same staging Worker and data
  (see table above), and Google's Digital Asset Links verifier reports
  `linked: true` for both candidate fingerprints.

Remaining manual check on the founder/QA phone with the Play closed-track
build: open the installed Sunshine Daycare app from the Play testing link, sign
in with an existing Sunshine account (credentials unchanged by the clone), and
confirm there is no URL bar and the standalone app UI fills the screen. If a
URL bar appears while `assetlinks:check` still returns `linked: true`,
force-stop Chrome / clear its verified-links cache and retry.

## Flip-back runbook (Google production-access review window)

The domain is bound to the TWA and asset links, so **never change the domain
or DNS**. Only change which Worker owns the existing zone route
`sunshine.kiddyapp.net/*`.

### A. Flip to production (start of a Google review window)

Use the Cloudflare API (Workspace token `CLOUDFLAREAPI`, zone
`kiddyapp.net` = `7f383436baf0d1b2be82c96c1ec01c7a`):

```sh
curl -s -X PUT "https://api.cloudflare.com/client/v4/zones/7f383436baf0d1b2be82c96c1ec01c7a/workers/routes/290823ce0c5d45b1b9b8b8e8370fb1a6" \
  -H "Authorization: Bearer $CLOUDFLAREAPI" -H "Content-Type: application/json" \
  -d '{"pattern":"sunshine.kiddyapp.net/*","script":"kiddy-web"}'
```

Dashboard alternative (founder click-list):

1. Open Cloudflare Dashboard → zone **kiddyapp.net** → **Workers Routes**.
2. Find the row with pattern `sunshine.kiddyapp.net/*` (currently
   `kiddy-web-staging`).
3. Edit the route, set Worker to **`kiddy-web`**, and save. If edit is not
   offered: delete the row, then add a route with pattern
   `sunshine.kiddyapp.net/*` and Worker `kiddy-web`.
   *What it does:* the same hostname is served by the production Worker and
   production database again. *Why:* Google's reviewer sees the stable
   production surface. Do not touch DNS or the `staging.kiddyapp.net` custom
   domain.

Verify the flip:

```sh
curl -s https://sunshine.kiddyapp.net/login -o /tmp/sun-login.html -w '%{http_code}\n'
grep -o '/_next/static/chunks/app/login/page-[^"]*' /tmp/sun-login.html
curl -s https://kiddyapp.net/login | grep -o '/_next/static/chunks/app/login/page-[^"]*'
curl -s https://sunshine.kiddyapp.net/.well-known/assetlinks.json | head -c 200
```

Expected: 200; the login chunk equals the `kiddyapp.net` production login
chunk; asset links still return the same packages/fingerprints. (Current
production chunk `page-46925c3e02d0b8b0.js`; staging chunk
`page-941e6520c5d11c37.js` — chunk hashes change on deploys, so compare the two
hosts rather than trusting the literal hashes.) Check `x-opennext: 1` on the
response and that `/login` works with a production account.

### B. Flip back to staging (after the review window)

Run the same `PUT` with `"script":"kiddy-web-staging"` (or in the Dashboard,
set the same route's Worker back to `kiddy-web-staging`). Verify the login
chunk on `sunshine.kiddyapp.net` matches `staging.kiddyapp.net` and the staging
test login still works.

### Emergency rollback

- Point the route back to `kiddy-web` (production) as in step A — production
  remains deployed and healthy.
- If the staging Worker itself regresses, roll it back to the previous version
  (`8ad950ce-adf9-4f8d-9b65-80ea696397e7`, before `PUBLIC_APEX_DOMAIN`) only
  after knowing `sunshine` would then lose tenant/asset-links resolution; the
  safer emergency path is routing to `kiddy-web` (production) instead.
- DNS record `sunshine.kiddyapp.net` → Vercel CNAME stays untouched throughout;
  deleting the route would fall through to the frozen Vercel origin, which is
  not the intended rollback.

No Cloudflare dashboard step is manual for routine flips: the workspace
Cloudflare token can update the route via API. The dashboard click-list is the
fallback if a human must perform the toggle.

## Sign-off / tester notes

- Closed-track testers keep the same Play app and the same
  `https://sunshine.kiddyapp.net` address.
- Existing Sunshine test logins keep their passwords (all 24 credential hashes
  match production); the data they see is the staging clone.
- Fixes deployed to `staging` now appear in the Play app without a production
  cut. Production cuts remain the stable snapshot for Google-facing windows.

