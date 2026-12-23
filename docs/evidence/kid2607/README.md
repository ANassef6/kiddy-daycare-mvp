# KID-2607 — Staging video upload fails (R2 bucket CORS)

Date: 2026-12-23. Source: founder report on KID-215, "Video upload is not
going through." Testers use the Sunshine Play closed-track app, which KID-2595
now routes to the staging Worker at `https://sunshine.kiddyapp.net`.

Status: **root cause identified, staging infrastructure fixed, real video
upload verified end-to-end on staging.**

## Root cause

KID-2509/KID-2511 direct-to-R2 uploads depend on a browser `PUT` to
`https://<account>.r2.cloudflarestorage.com/kiddy-media-staging/<key>` with the
signed `Content-Type` and `Cache-Control` headers. That cross-origin request
needs the bucket's CORS policy to allow the page origin.

KID-2595 moved `sunshine.kiddyapp.net` from the production Worker to
`kiddy-web-staging`, but the staging bucket CORS policy still allowed only the
old origins:

| Origin | Preflight result before fix |
| --- | --- |
| `https://staging.kiddyapp.net` | `204`, allowed |
| `https://sunshine.kiddyapp.net` | `403`, body `CORS not configured for this bucket` |

Production's bucket already allowed `https://*.kiddyapp.net`, so production
was not affected. The staging presign endpoint and Worker R2 secrets were
healthy (`POST /api/media/presign` returned `200` and a signed URL).

When the browser `PUT` is blocked by CORS, the client falls back to posting
the multipart file through the server action. Next.js server actions have a
6 MB body ceiling (`next.config.mjs`: `serverActions.bodySizeLimit: "6mb"`), so
any real phone video over that size fails with a 413 and the upload does not
go through. The 30 MB video cap only works on the direct-upload path.

## Fix

Updated the CORS policy of the private staging bucket `kiddy-media-staging`
in Cloudflare (account `85c675833ff17bc65e8b5b5ae43455cd`) through the R2 API.
The policy now allows `https://*.kiddyapp.net` in addition to the previous
staging origins, matching how the production bucket already covers all
`kiddyapp.net` hosts:

```json
{
  "rules": [
    {
      "allowed": {
        "origins": [
          "https://kiddy-staging-orcin.vercel.app",
          "https://staging.kiddyapp.net",
          "https://*.kiddyapp.net",
          "http://localhost:3000",
          "http://localhost:8787"
        ],
        "methods": ["GET", "PUT", "HEAD"],
        "headers": ["content-type", "cache-control"]
      },
      "exposeHeaders": ["ETag"],
      "maxAgeSeconds": 3600
    }
  ]
}
```

No application code, copy or EN/AR strings changed. `docs/STAGING.md` now
records the staging R2 CORS requirement so a future staging host move checks
it before testers use uploads.

## Deploy

| Item | Value |
| --- | --- |
| Branch | `staging` |
| Commit | `a6216c7` |
| Worker | `kiddy-web-staging` |
| Version | `cf87d008-2a3c-4b39-916f-13e132bd40f3` |
| Deploy message | `KID-2607-staging-a6216c7` |
| Build inputs | `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`, `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`, existing `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN`, `KIDDY_CSP_MODE=enforce`, build-only placeholder `SESSION_SECRET` |
| Login checks | `200` on `https://staging.kiddyapp.net/login` and `https://sunshine.kiddyapp.net/login`; CSP enforced on both |

## Verification (2026-12-23, after deploy)

Bucket preflight checks after the update:

| Origin | Result |
| --- | --- |
| `https://sunshine.kiddyapp.net` | `204`, `Access-Control-Allow-Origin: https://sunshine.kiddyapp.net` |
| `https://staging.kiddyapp.net` | `204`, allowed |
| `https://maple-grove.kiddyapp.net` | `204`, allowed |
| `https://evil.example.com` | `403`, refused |

Real browser upload on staging (`https://sunshine.kiddyapp.net`) with
Chromium through Playwright as the staging Sunshine parent fixture
(`parent@example.test`; password not recorded):

1. Opened `/child/messages` and attached a generated 71,666-byte `video/webm`
   file to a new message.
2. `POST /api/media/presign` returned `200` and a `messages/...` R2 REF.
3. Browser preflight and `PUT` to R2 succeeded with
   `Access-Control-Allow-Origin: https://sunshine.kiddyapp.net` and `PUT 200`.
4. The sent message and attachment link (`kid2607-upload-test.webm`) rendered
   in the message list; the attachment link in the new message points at the
   same object key (`messages/.../1c9fe41e-....webm`) that the browser uploaded.
5. The signed playback URL returned `206`, `Content-Type: video/webm`,
   `Content-Range: bytes 0-1023/71666`,
   `Cache-Control: private, max-age=3600`, proving the stored object is the
   uploaded video.

| Check | Result |
| --- | --- |
| Presign `200` | pass |
| R2 `PUT 200` with staging Sunshine origin | pass |
| No CORS failure | pass |
| Message visible with attachment | pass |
| Signed playback `206 video/webm` | pass |

Artifacts:

- `01-messages-before.png` — parent messages page before upload.
- `02-messages-sending.png` — upload/send in progress.
- `03-messages-after.png` — sent message with the attachment visible.
- `verification.json` — network/status summary with signed query strings
  redacted.
- `after-message-marker.txt` — marker and attachment filename extracted from
  the rendered page.
