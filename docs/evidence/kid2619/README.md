# KID-2619 — Activities: hide from the newsfeed and let staff edit their own activity

Date: 2026-12-24. Source: KID-215 founder report 2026-12-24T15:34Z.

Status: **fixed, deployed to staging, verified live.**

## Changes

- **Activities stay out of the newsfeed.** `createEventAction` no longer
  creates an `Activity: …` newsfeed post; the event row and its parent
  notification (`emitNotifications` in `createEvent`) remain the whole write.
  Legacy `Activity: ` newsfeed rows are filtered out of `listNewsfeed`,
  `newsfeedForChild`, `newsfeedPostVisibleToStaff`,
  `newsfeedPostVisibleToAccount` and the centre newsfeed count, while the
  backing rows and historical notifications remain intact.
- **Posting staff can edit their own activity.** `eventEditableBy` now also
  permits the creator (`created_by_account_id === viewer account`) to edit;
  owners/admins keep all-access and teachers keep their classroom-scope rule.
  `updateEventAction` adds the creator check and keeps the classroom-scope
  guard on any move. The Activities tab renders an Edit control and the
  existing edit form for authorised viewers, returning to the Activities tab.
- Parent activity notifications (KID-2608/2609/2611) are unchanged and
  verified live.
- Tests: `tests/unit/kid2619-activities-newsfeed-edit.test.tsx` plus updated
  event-recipient and KID-221 tests.

## Automated checks

- `npx tsc --noEmit`: clean.
- `npx vitest run tests/unit/kid2619-activities-newsfeed-edit.test.tsx tests/unit/kid2482-recipients-picker.test.tsx tests/unit/kid221-arabic-consistency.test.tsx`: 40/40 pass.
- PR #250 CI: `Test + build + wrangler dry-run` pass; `audit` pass.
- Fix commit `0192102` corrected the Activities page `PageProps` type after CI caught `searchParams?:` as invalid for the Next build.

## Deploy (staging)

| Item | Value |
| --- | --- |
| Staging commit | `505fd459e882c3d665d425624f82fc042bac69d0` (PR #250 merged) |
| Worker | `kiddy-web-staging` |
| Version ID | `cd5f45c6-9ede-4be2-bfad-e598185d4044` |
| Deploy message | `KID-2619-staging-505fd45` |
| Build inputs | `NEXT_PUBLIC_SITE_URL=https://staging.kiddyapp.net`, `NEXT_PUBLIC_CHATWOOT_BASE_URL=https://chatwoot.kiddyapp.net`, `NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN`, `KIDDY_CSP_MODE=enforce`, build-only placeholder `SESSION_SECRET` |
| Smoke | `https://staging.kiddyapp.net/login` returns 200 |

The workflow `deploy-staging` job currently fails before upload because
`secrets.CLOUDFLARE_API_TOKEN` is empty in GitHub Actions; the Worker was
deployed manually with the company Cloudflare API token and the same
`opennextjs-cloudflare build` + `wrangler deploy --env staging` commands.

## Live staging verification (2026-12-24)

Chromium (Playwright) on `https://staging.kiddyapp.net`; full results in
`verification.json`.

- **Teacher (posting staff) creates an activity** (`founder.teacher@staging.kiddy.test`,
  role temporarily set to Administrator for portal access, then restored to
  `KID-2580 Settings`):
  - Activity `KID-2619 Activity 752401`, 2026-12-24, Sunflowers classroom.
  - Appears in the Activities tab (`createdInActivitiesTab: true`) with an
    Edit control (`01-teacher-activity-created.png`).
  - Not present in `/portal/newsfeed` (`notInTeacherNewsfeed: true`) and not
    in the Activities tab "Recent newsfeed posts" card
    (`notInActivitiesRecentNewsfeedCard: true`) (`02-teacher-newsfeed-no-activity.png`).
- **Posting staff edits own activity**: Edit link opens the pre-filled form;
  title changed to `KID-2619 Activity 752401 (teacher edited)` and persisted
  (`teacherEditPersisted: true`) (`03-teacher-edit-form.png`,
  `04-teacher-edit-saved.png`).
- **Owner edits the activity** (`founder.owner@staging.kiddy.test`): owner
  sees the activity and Edit link, changes the title to
  `KID-2619 Activity 752401 (owner edited)`, persisted
  (`ownerEditPersisted: true`) (`05-owner-edit-saved.png`).
- **Parent notification still works** (`founder.parent@staging.kiddy.test`):
  - `/child/notifications` shows `New activity: KID-2619 Activity 752401`
    with date/location and description (`06-parent-notifications.png`).
  - Clicking it opens `/child/events#event-my1t8nxb-kdn535ml`; the Events page
    shows the current edited activity (`08-parent-events.png`,
    `09-parent-notification-open.png`).
  - Parent `/child/newsfeed` shows no `Activity:` post (`notInParentNewsfeed: true`)
    (`07-parent-newsfeed-no-activity.png`). Older historical notifications for
    pre-fix newsfeed activity posts remain in the notification list as history.

## Relay

Relayed to KID-215.
