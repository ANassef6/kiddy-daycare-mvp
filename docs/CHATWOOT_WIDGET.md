# Chatwoot support widget: configuration and deployment runbook (KID-308)

**Status as of 2026-11-29 (KID-2538).** The widget
(`components/ChatwootWidget.tsx`) is mounted once in `app/layout.tsx` and is
controlled entirely by two `NEXT_PUBLIC_*` **build-time** values. The contract
is pinned by `tests/unit/kid306-chatwoot-widget.test.tsx`, the build guard by
`tests/unit/kid2538-chatwoot-build-env.test.ts`, and the deploy smoke check by
`tests/unit/kid2538-chatwoot-bundle-smoke.test.ts`.

## What this gets you

A live-chat support bubble (bottom-right, Chatwoot default) on every Kiddy
web page, backed by the board's Chatwoot server. Both build values set turns it
on; an explicit opt-out turns it off for a whole build.

## Enable / disable

1. Export **both** vars in the environment that runs the build (`.env.local`
   locally, the CI/deploy shell for staging and production):
   - `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`
   - `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN=<website-inbox token from the
     Paperclip secret binding — never paste it into docs, tickets, or chat>`
2. Rebuild and redeploy (the values are inlined into the client bundle, so a
   runtime/Worker secret does **not** work). The bubble appears after reload.
3. To ship a build without the widget, set `KIDDY_CHATWOOT_OFF=1` in the build
   env and leave both Chatwoot values unset. This is the only supported off
   state for a production build.

### Build guard (KID-2465, strengthened by KID-2538)

`assertChatwootBuildEnv()` in `next.config.mjs` runs on every config load and
fails a `NODE_ENV=production` build when:

- both `NEXT_PUBLIC_CHATWOOT_*` values are missing and `KIDDY_CHATWOOT_OFF=1`
  is not set (KID-2538: this was the silent widget-off regression), or
- exactly one of the pair is set (KID-2465: a half-configured pair renders
  nothing permanently), or
- `KIDDY_CHATWOOT_OFF=1` is set **and** one or both values are also set
  (contradictory configuration).

Local and preview builds (and `NODE_ENV` other than `production`) only warn on
the partial/contradictory cases; set `KIDDY_CHATWOOT_OFF=1` for a deliberately
widget-off preview build. Never set the token with `wrangler secret put`: the
browser bundle cannot read Worker secrets.

## Where the widget appears

Every web page: the component is mounted once at the bottom of the root
layout (`app/layout.tsx`), below `{children}`. Mobile apps get it
automatically — they are the same PWA/TWA build, not a separate codebase.
It is intentionally hidden on `/child/messages` and `/portal/messages`
(KID-475: the launcher overlaps the composer).

Technically: the widget loads `${BASE_URL}/packs/js/sdk.js` once via
`next/script` (`afterInteractive`) and calls `chatwootSDK.run` exactly once
per page load (guarded against dev hot-reload double-mounts).

## What a website token is

The website token identifies one Chatwoot **website inbox**. It is a public
client-side value by design — it ships to every visitor's browser — so it
needs no secrecy handling, but keep it in env, never hardcoded in code.

Create/find it in the Chatwoot dashboard: **Settings → Inboxes → Add inbox →
Website**, then copy the channel's **website token** (shown in the inbox
configuration snippet). Do NOT use a Chatwoot API key here; API keys are
private server credentials and must never appear in docs, env examples, or
chat logs. The production/staging value lives in the Paperclip secret
`chatwoot_website_token` and is delivered to the build as
`NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN`.

## Locale follows the app language (KID-2621)

The root layout resolves the request locale (the account's app language for
signed-in surfaces, the site cookie/override on the public marketing pages)
and passes it to `<ChatwootWidget locale={locale} />`:

- Before `chatwootSDK.run`, the widget writes `locale` into
  `window.chatwootSettings`. The SDK reads that value for the initial iframe
  `config-set`, so the widget chrome and the Help Center "Popular Articles"
  list open in the same EN/AR language as the app.
- If the locale changes while the widget is already loaded, the widget calls
  `$chatwoot.setLocale(locale)` (the SDK posts `set-locale` to the iframe),
  which switches both the widget chrome and the article list without a page
  reload. The app language save itself is a 303 document POST (KID-2460), so
  in practice the widget simply boots with the new locale from the fresh
  request.
- While the iframe is still booting, only `$chatwoot.locale` is updated: the
  SDK sends it in its `config-set` on load, so no premature message is lost.

Chatwoot's Help Center portal (`help-center`) publishes both `en` and `ar`
(enabled languages in the portal config; 49 published articles/category set
in each language, paired per the KID-2445 Markdown convention). The widget's
article locale is the portal locale matching the selected app language, not
a separate setting.

## Known limitation: one shared inbox

All tenants and white-label subdomains share a **single platform support
inbox**. Per-tenant/per-subdomain tokens are a separate decision pending on
parent issue KID-305 — do not invent per-tenant routing around this doc.

## Deployment env checklist

| Var | Staging | Production |
| --- | ------- | ---------- |
| `NEXT_PUBLIC_CHATWOOT_BASE_URL` | **`https://chatwoot.kiddyapp.net`** | **`https://chatwoot.kiddyapp.net`** |
| `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` | From the `chatwoot_website_token` binding. Never paste the value into docs, evidence, tickets, or chat | Same binding. Never paste the value anywhere |
| `KIDDY_CHATWOOT_OFF` | Unset for a normal cut; `1` only for a deliberately widget-off build | Unset for a normal cut |

The base URL must be the HTTPS origin. Browsers block a plain-HTTP widget
script on an HTTPS page, so the old HTTP/Tailscale origin (`http://100.71...`)
means **no widget at all** on staging or production — that oversight
contributed to KID-429.

## Post-deploy smoke check (KID-2538)

The build guard cannot catch a deploy of the wrong artifact (stale bundle,
wrong branch, wrangler-only config). Run the bundle smoke check against the
freshly deployed host **before asking the founder to test**:

```sh
NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN="$NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN" \
  node scripts/verify-chatwoot-bundle.mjs https://staging.kiddyapp.net
```

The script fetches the deployed page, reads every
`/_next/static/chunks/app/layout-*.js` chunk, and fails (exit 1) unless the
Chatwoot base URL was inlined. When `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` is set
in the shell it also checks the token, without printing it. It falls back to
the page's other static chunks only when the widget was legitimately
code-split, and says so.

## Cut checklist (staging, and later production)

1. Export `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net` and
   `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN` in the build shell, or set
   `KIDDY_CHATWOOT_OFF=1` for an intentional off build.
2. `npx opennextjs-cloudflare build` — a missing pair fails here before a
   bundle is produced.
3. Deploy the Worker (`wrangler deploy --env staging` for staging).
4. Run `node scripts/verify-chatwoot-bundle.mjs <deployed host>` — a stale or
   wrong-artifact bundle fails here.
5. Sign in on the deployed host and confirm the launcher bubble is visible
   (and absent on `/child/messages` + `/portal/messages`). Check the browser
   console for CSP/mixed-content errors; the CSP already allowlists the
   Chatwoot host when the base URL is set.

## Tests

- `tests/unit/kid306-chatwoot-widget.test.tsx` — null render unless both vars
  are set, the script `src`/strategy/once-only `run` guard, route-based bubble
  hiding, and a no-hardcoded-URL-or-token scan over `app/` + `components/`.
- `tests/unit/kid2538-chatwoot-build-env.test.ts` — production builds fail on
  a missing or half-set pair unless explicitly opted out.
- `tests/unit/kid2538-chatwoot-bundle-smoke.test.ts` — the post-deploy check
  fails when the deployed bundle lacks the values.
