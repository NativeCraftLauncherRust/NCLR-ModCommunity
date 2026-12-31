# NCLR Mods operations

This document records production setup and recovery. Keep credentials in Cloudflare Worker Secrets and GitHub protected environments. Never put a private key, OAuth secret, session secret, webhook secret or signing seed in Git, D1 or browser code.

## Production resources

| Resource | Identifier | Purpose |
| --- | --- | --- |
| Worker | `nclr-mod-community` | React static assets, API, scheduled reconciliation |
| D1 | `nclr-mod-community-db` | Accounts, interactions, submission state, verified query projection |
| Zone | `nclr.cc.cd` | Custom Domain `mods.nclr.cc.cd` |
| Public assets | `NativeCraftLauncherRust/NCLR-ModAssets` | Reviewed permanent `.hmod` Releases and commit-pinned images |
| Private staging | `NativeCraftLauncherRust/NCLR-ModStaging` | Unreviewed package and image Release assets, expire within 7 days |
| Registry | `NativeCraftLauncherRust/NCLR-ModRegistry` | Metadata, trust policy, CI and signed index |

R2 bindings are optional. The current deployment uses `STORAGE_DRIVER=github`; `stagingStorage()` retains an R2 implementation for an approved future migration. No R2 bucket is required for the site, GitHub uploads, media publication or downloads.

## Required external configuration

Create the production GitHub App installation with only **Contents: read/write**, **Pull requests: read/write**, **Actions: read/write**, **Administration: read**, **Metadata: read**. Install it only on the four modules repositories above. A regular user receives a short-lived scoped installation token only inside the publication operation. Sessions store GitHub's numeric immutable user ID.

Set these Worker Secrets through the Cloudflare dashboard or a protected deployment job:

```text
GITHUB_OAUTH_CLIENT_ID
GITHUB_OAUTH_CLIENT_SECRET
GITHUB_APP_ID
GITHUB_APP_PRIVATE_KEY
GITHUB_INSTALLATION_ID
GITHUB_WEBHOOK_SECRET
SESSION_SECRET
TURNSTILE_SECRET_KEY
```

In the GitHub `production` Environment, name the webhook credential `WEBHOOK_SECRET` (GitHub reserves the `GITHUB_` prefix). The deployment workflow maps it to the Worker binding `GITHUB_WEBHOOK_SECRET`. Use exactly the same value in the GitHub App webhook configuration.

Set the public OAuth callback in GitHub as `https://mods.nclr.cc.cd/api/auth/github/callback`. Set the Webhook URL as `https://mods.nclr.cc.cd/api/webhooks/github`, with Pull request, Push and Workflow run events. Put `TURNSTILE_SITE_KEY` in the public build configuration. Register trusted values with independent channels: production `REGISTRY_PUBLIC_KEY`, `REGISTRY_STEWARD_GITHUB_IDS`, and the current App bot ID.

## Independent Registry publication

The production signing key is a 32-byte seed kept only in the protected `registry-publish` GitHub Environment. Its corresponding 32-byte public key is configured in the environment's `REGISTRY_PUBLIC_KEY` variable and copied to the Worker and NCLR client through separate trusted provisioning. Bootstrap requires the environment variable `REGISTRY_ALLOW_BOOTSTRAP=true` and a manual protected `Publish signed Registry` run. Turn bootstrap off after revision 1 is published. Existing `index` snapshots are immutable. Recover by publishing the next revision from reviewed `main` data. Disable force push and deletion on the `index` branch.

The Worker fetches `index/root.json`, verifies Ed25519 using Web Crypto, enforces strict paths and sizes, verifies the catalog and revocation documents, rejects lower revisions and payload changes at an existing revision, and commits a complete query projection only after validation. If any check fails, the last active revision remains available.

The GitHub webhook and scheduler can retry the same snapshot. The update only moves the active revision if that revision is still later than the active one. The published-release state changes only when the active snapshot contains the exact version, file SHA-256, project identity or revocation record.

## Database lifecycle

Apply migrations from the production Worker deployment before rolling out code that requires them. Current migrations are append-only. Create a D1 export before any schema change that is not backward compatible. Keep verified static Registry snapshots and the private staging Release history as separate recovery evidence. User and community data are not reconstructible from Registry, so export D1 regularly and test restoration into a separate database.

```sh
cf d1 migrations apply nclr-mod-community-db --remote
cf d1 export nclr-mod-community-db --remote --output nclr-mod-community-backup.sql
```

`download_events` holds at most a rolling set of daily fingerprints and the scheduled job removes old rows. `download_daily_stats` contains bounded day/file aggregates. Scheduled cleanup removes expired upload objects marked for deletion, old sessions and OAuth states, past rate-limit windows and processed webhook receipts. Never count a link request as an installation.

## Deployment and rollback

The current local Cloudflare OAuth grant can read the account and write D1, but its Workers script and secret writes return HTTP 403. The Worker has not been uploaded. Create one 24-hour Account API Token in the Cloudflare dashboard with **Workers Scripts: Edit**, **Workers Routes: Edit**, **D1: Edit** and **Zone: Read** on account `Kexin_0@outlook.com's Account` and zone `nclr.cc.cd`. Save it as the `production` GitHub Environment secret `CLOUDFLARE_API_TOKEN`, then run **Deploy NCLR Mods** from `main`. Do not message the token into chat. This is the only outstanding credential needed for the Worker upload, D1 binding and Custom Domain attachment.

Run the checks, then build and deploy through one Wrangler configuration. The checked-in `cloudflare.config.ts` remains the source configuration. Deployment uses the Cloudflare CLI's build output and uploads the same files.

```sh
npm ci
npm run typecheck
npm test
npm run lint
npm run build:legacy
npm run deploy
```

Verify `/api/health`, `/api/v1/status`, `/api/v1/mods`, `/robots.txt`, `/sitemap.xml`, a deep frontend URL and an unknown `/api/v1/*` route after each production deploy. Confirm the Custom Domain is attached in **Settings > Domains & Routes**, not only as a DNS record. Cloudflare's Free Website plan is sufficient unless account limits are exceeded.

To roll back application code without reverting a schema, redeploy a previously verified commit with optional Worker version rollback. Do not revert the D1 database or active Registry snapshot together with a Worker rollback. Restore user data only from a reviewed export into an empty or isolated database. Preserve the previous app version's secrets compatibility. Do not delete custom-domain records while testing a rollback.

## Access boundaries

`ADMIN_GITHUB_USER_IDS=265815339` is the explicitly authorized initial super administrator. Appending to this protected environment setting grants a superadmin role. Reviewers and administrators can process submissions. Only administrators can revoke projects, transfer ownership or remove dangerous releases. Every important operation writes an `audit_logs` record. The backend checks roles on each protected endpoint.

GitHub login can be restricted by regional network availability. Public browsing and verified downloads do not depend on sign-in. The site explains this limitation. A different account provider needs a real identity binding and password or delegated identity flow before its UI can be offered.

## Backup and recovery

1. Export D1 before a production schema change, verify the export is non-empty, and store it in the organization's protected backup location.
2. Preserve the `index` branch's historical snapshots and the Registry PR audit. Rebuild a website query cache from a verified snapshot whenever needed.
3. Preserve public mod assets as immutable Releases. If a file is compromised, revoke it in the Registry and publish a new signed revision. Do not replace an existing immutable asset.
4. For a broken Worker release, redeploy a known commit and verify database compatibility. Restore data only into a new database after testing the migration chain.
5. If GitHub is unreachable, continue serving the last verified catalog. Official downloads fail closed if no validated file or mirror is available.
