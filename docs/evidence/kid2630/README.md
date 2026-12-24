# KID-2630 — Staging deploy workflow fails early: `CLOUDFLARE_API_TOKEN` empty

Date: 2026-12-24. Author: Cody.

Status: **manual staging deploy documented as the deliberate standard; missing
GitHub Actions secrets handed to the founder.**

## Diagnosis

Failed workflow run: `Cloudflare Workers verify` #248 (`51630892311`) on
`staging` @ `2e2f9ab`, 2026-12-24T17:05:37Z.

- `Test + build + wrangler dry-run`: pass.
- `Deploy staging Worker`: failed at `npx wrangler deploy --env staging` after
  the build:

  ```
  ERROR In a non-interactive environment, it's necessary to set a
  CLOUDFLARE_API_TOKEN environment variable for wrangler to work.
  ```

- Job env at failure showed `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and
  `NEXT_PUBLIC_SITE_URL` empty.
- `gh secret list` on `ANassef6/kiddy-daycare-mvp` (repo and `staging`
  environment) contained only:
  - `STAGING_NEXT_PUBLIC_CHATWOOT_BASE_URL`
  - `STAGING_NEXT_PUBLIC_CHATWOOT_WEBSITE_TOKEN`

  Missing: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`,
  `STAGING_NEXT_PUBLIC_SITE_URL`.
- Repository variable `CF_DEPLOY_ENABLED=true` (set 2026-11-29), so the deploy
  job runs on every `staging` push and fails.
- The Chatwoot build-time preflight added in KID-2465 was dropped from the
  workflow in `52a26ad` (KID-2560 cut); the deploy job no longer checked its
  build values before building.

The missing token cannot be fixed from the repo or by an agent without a
platform action on GitHub. Per the founder's manual-platform-steps rule
(KID-215, 2026-12-11), the secret step is handed to the founder with ordered
steps, reasons, and one copy-paste block instead of being executed here.

## Changes

- `.github/workflows/cloudflare-verify.yml` (`deploy-staging`):
  - Added a `Require staging deploy secrets` preflight before checkout/build.
    It fails in seconds and names each missing value by its GitHub secret name.
  - Restored the Chatwoot build-env requirement inside that preflight.
  - Removed the unused `STAGING_NEXT_PUBLIC_SUPABASE_*` env mappings: the
    verified manual staging build runs without them, and inlining them changes
    the browser auth/confirm flow.
  - Pointed the job comment at `docs/STAGING.md#deploy-automation-kid-2630`.
- `docs/STAGING.md`:
  - Flow now states that pushing to `staging` does not deploy while the secrets
    are missing; the manual build + deploy remains the deliberate standard.
  - New `Deploy automation (KID-2630)` section: secret table with current
    state, ordered founder steps (Cloudflare token, account ID, GitHub secrets)
    with what each does and why, one copy-paste block, end-to-end verification,
    and the alternative (`CF_DEPLOY_ENABLED=false` for manual-only).
- `docs/CLOUDFLARE_MIGRATION.md`: staging deploy note now names the secret
  prerequisite and links the runbook.

## Verification

- Preflight shell logic tested locally:
  - with the required env vars unset, it names `CLOUDFLARE_API_TOKEN`,
    `CLOUDFLARE_ACCOUNT_ID` and `STAGING_NEXT_PUBLIC_SITE_URL` and exits 1;
  - with non-empty dummies, it exits 0.
- PR #251 CI: `Test + build + wrangler dry-run` pass (2m56s) and
  `dependency-audit` pass (1m01s). The deploy job is skipped on pull requests.
- Merged to `staging` as `31ab4fb` (2026-12-24T17:24Z).
- Post-merge staging run #248 (`51633963845`, 2026-12-24T17:24:38Z,
  `staging` @ `31ab4fb`):
  - `Test + build + wrangler dry-run`: pass (2m51s).
  - `Deploy staging Worker`: failed in **5s** at `Require staging deploy
    secrets`; `Run actions/checkout`, `setup-node`, `npm ci`,
    `opennextjs-cloudflare build` and `wrangler deploy` were skipped.
  - Annotations named all three missing secrets:
    `STAGING_NEXT_PUBLIC_SITE_URL`, `CLOUDFLARE_ACCOUNT_ID`,
    `CLOUDFLARE_API_TOKEN`.
  - This confirms the fail-fast preflight and that the missing GitHub secrets
    are the only blocker to a green workflow-triggered staging deploy.

## Founder handoff

Pending interaction card `504c146d-c0c5-40d5-8c58-bded7dd0eb59` on KID-2630
(`ask_user_questions`, `human_only`) asks the founder to choose:

1. **Add the GitHub secrets** using the steps and copy-paste block in
   `docs/STAGING.md#deploy-automation-kid-2630`, then re-run the workflow so the
   team can verify a green automated staging deploy; or
2. **Keep manual deploys** and set the `CF_DEPLOY_ENABLED` repository variable
   to `false` so the staging workflow's deploy job is skipped.

The manual deploy path stays the standard until the founder answers.
