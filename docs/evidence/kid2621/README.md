# KID-2621 — Chatwoot widget follows the app locale (EN/AR)

Date: 2026-12-24. Source: KID-215 founder report (screenshot: Chatwoot widget
"Popular Articles" in English while the app language is Arabic).

Status: **fixed, deployed to staging, verified live in both app languages.**

## Root cause

The root layout mounted `<ChatwootWidget />` with no locale. The Chatwoot SDK
therefore ran without `window.chatwootSettings.locale`, so the widget iframe
and its Help Center "Popular Articles" list loaded in the portal default
language (English) regardless of the app's `html lang/dir` and account
language.

## Fix (commit `9716e25`)

- `app/layout.tsx`: passes the already-resolved request locale (account app
  language on app surfaces, site locale on public pages) as
  `<ChatwootWidget locale={locale} />`.
- `components/ChatwootWidget.tsx`:
  - `runChatwootSdk` seeds `window.chatwootSettings.locale` before
    `chatwootSDK.run`, so the SDK's initial iframe `config-set` opens the
    widget chrome and article list in the app language.
  - `applyChatwootLocale` switches a live widget via `$chatwoot.setLocale`
    (the SDK's `set-locale` message; Chatwoot's article list watcher
    re-fetches the matching portal locale) and records the applied locale to
    avoid duplicate messages. While the iframe is still booting
    (`hasLoaded === false`), it only updates `$chatwoot.locale`, which the
    SDK sends in its `config-set` on load.
  - A `locale`/`sdkLoaded` effect keeps `chatwootSettings.locale` current and
    calls `applyChatwootLocale` if the locale changes without a document
    reload.
- `docs/CHATWOOT_WIDGET.md`: documents the locale wiring.
- `tests/unit/kid2621-chatwoot-locale.test.tsx`: 6 tests covering the layout
  prop, `chatwootSettings` seeding before run, one `setLocale` call per locale
  change, deferred handling while loading, error/absent-API degradation, and
  the widget wiring.

## Help Center article coverage (Chatwoot portal `help-center`)

Queried live on 2026-12-24 through the Chatwoot admin API
(`accounts/1/portals/help-center/categories` and `articles`); full machine
readout in `chatwoot-article-coverage.json`.

| Locale | Published | Public | Parents | Staff and admin |
| --- | --- | --- | --- | --- |
| `en` | 49 | 6 | 14 | 29 |
| `ar` | 49 | 6 | 14 | 29 |

All 49 English articles have an Arabic counterpart (49 pairs, 0 missing in
either direction), following the KID-2445 pair convention. The only slug
difference is punctuation in the one pair
`see-your-children-and-today-s-check_in-status` /
`see-your-children-and-today-s-check-in-status` (both published).

## Automated checks

- `npx vitest run tests/unit/kid2621-chatwoot-locale.test.tsx tests/unit/kid306-chatwoot-widget.test.tsx`:
  **13/13 pass**.
- `npx tsc --noEmit`: clean.
- `npx eslint components/ChatwootWidget.tsx app/layout.tsx tests/unit/kid2621-chatwoot-locale.test.tsx`:
  clean.
- `npx opennextjs-cloudflare build` (staging inputs): exit 0.

## Deploy (staging)

| Item | Value |
| --- | --- |
| Branch / commit | `staging` @ `9716e25` |
| Worker | `kiddy-web-staging` |
| Version ID | `f5e8c50e-8860-48d1-a1c1-8ecbbb4dd0a9` |
| Deploy message | `KID-2621-staging-9716e25` |
| Build inputs | `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`, `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`, existing `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN`, `KIDDY_CSP_MODE=enforce`, build-only placeholder `SESSION_SECRET` |
| Smoke | `verify-chatwoot-bundle.mjs https://staging.kiddyapp.net`: OK |

## Live staging verification (2026-12-24)

Chromium (Playwright) as `founder.parent@staging.kiddy.test` on
`https://staging.kiddyapp.net/child/settings`; full results in
`verification.json` (**13/13 pass**).

- **App language Arabic** (saved through Account Settings → language form;
  full 303 document load, `html lang=ar dir=rtl`):
  - `window.chatwootSettings.locale = "ar"`, `$chatwoot.locale = "ar"`.
  - Widget opens RTL with Arabic chrome: "المقالات الشائعة", "ابدأ المحادثة",
    "عرض جميع المقالات", "مدعوم بواسطة Chatwoot".
  - All 6 shown article titles are Arabic Help Center articles
    (`إنشاء فاتورة لطفل`, `دعوة ولي أمر إلى البوابة`,
    `تسجيل الحضور وتسجيل دخول الأطفال`, `تسجيل الدخول إلى Kiddy`,
    `تأكيد عنوان بريدك الإلكتروني`, `إضافة عضو فريق وضبط الصلاحيات`).
  - No English chrome strings ("Popular Articles", "View all articles",
    "Start conversation") remain.
  - Screenshot: `02-ar-widget-open.png`.
- **Runtime widget switch without page reload** (`$chatwoot.setLocale` — the
  same call `applyChatwootLocale` makes): document marker and
  `performance.timeOrigin` unchanged; widget switched to LTR English chrome
  ("Popular Articles") and to 6 English article titles
  (`Understand the Kiddy website (overview)`, `Record a learning observation`,
  `Share a file with parents`, `Post an update to the news feed`,
  `Read dashboard at a glance`,
  `Change your account settings and app language`); switching back in place
  restored Arabic. Screenshot: `03-runtime-en-widget-open.png`.
- **App language English** (saved through the same form, fresh document,
  `html lang=en dir=ltr`):
  - `window.chatwootSettings.locale = "en"`, `$chatwoot.locale = "en"`.
  - Widget opens English: "Popular Articles", "Start Conversation",
    "View all articles", and the 6 English article titles above; no Arabic
    chrome or Arabic article titles.
  - Screenshot: `04-en-widget-open.png`.

### Residual (not article coverage)

The configured Chatwoot inbox welcome title ("How can I help you?") is a
dashboard channel setting, not an SDK-localized chrome string, so it stays as
configured in both locales. All SDK chrome strings and all Help Center
articles come back in the selected language. Arabic article coverage has no
gaps (49/49).

## Relay

Reported to KID-215 with the staging verification summary and screenshots.
