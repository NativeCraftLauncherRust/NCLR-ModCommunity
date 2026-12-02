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

Create the production GitHub App installation with only **Contents: read/write**, **Pull requests: read/write**, **Actions: read/write**, **Administration: read**, **Metadata: read**. Install it only on the four modules repositories above. The Worker mints short-lived installation tokens scoped to one repository and operation. Community users and browsers never receive those tokens. Sessions store GitHub's numeric immutable user ID.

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

After deploying, sign in as an administrator and open `/api/v1/admin/publishing-readiness`. A successful response proves that the deployed Worker can mint a staging token with `Contents: write` and read the designated private repository. The response contains permission and visibility labels only. Check production uploads separately with a real package.

Set the public OAuth callback in GitHub as `https://mods.nclr.cc.cd/api/auth/github/callback`. Set the Webhook URL as `https://mods.nclr.cc.cd/api/webhooks/github`, with Pull request, Push and Workflow run events. Put `TURNSTILE_SITE_KEY` in the public build configuration. Register the trusted public key and steward IDs through their existing settings. In the Registry repository Actions settings, `REGISTRY_AUTOMATION_GITHUB_IDS` must include the numeric bot account ID for the Community publishing App. The current bot `nclr-mods-publisher[bot]` is `363737252`. Registry branch review and the verified-data check apply to its pull requests.

## Independent Registry publication

The production signing key is a 32-byte seed kept only in the protected `registry-publish` GitHub Environment. Its corresponding 32-byte public key is configured in the environment's `REGISTRY_PUBLIC_KEY` variable and copied to the Worker and NCLR client through separate trusted provisioning. Bootstrap requires the environment variable `REGISTRY_ALLOW_BOOTSTRAP=true` and a manual protected `Publish signed Registry` run. Turn bootstrap off after revision 1 is published. Existing `index` snapshots are immutable. Recover by publishing the next revision from reviewed `main` data. Disable force push and deletion on the `index` branch.

The Worker fetches `index/root.json`, verifies Ed25519 using Web Crypto, enforces strict paths and sizes, verifies the catalog and revocation documents, rejects lower revisions and payload changes at an existing revision, and commits a complete query projection only after validation. If any check fails, the last active revision remains available.

The GitHub webhook and scheduler can retry the same snapshot. The update only moves the active revision if that revision is still later than the active one. The published-release state changes only when the active snapshot contains the exact version, file SHA-256, project identity or revocation record.

## Database lifecycle

The protected **Deploy NCLR Mods** workflow applies D1 migrations before deploying the Worker. The production database recorded only `0001_initial.sql` during the file-first audit. `0002_webhook_receipts.sql` adds the receipt columns needed for immediate Registry webhook reconciliation. `0003_file_first.sql` adds private intake, upload leases and package facts, publication media checkpoints, idempotency keys and SemVer precedence checks. These migrations are append-only. Create a D1 export before any schema change that is not backward compatible. Keep verified static Registry snapshots and the private staging Release history as separate recovery evidence. User and community data are not reconstructible from Registry, so export D1 regularly and test restoration into a separate database.

```sh
npx cf d1 migrations apply "$D1_DATABASE_ID" --dir migrations
```

`download_events` holds at most a rolling set of daily fingerprints and the scheduled job removes old rows. `download_daily_stats` contains bounded day/file aggregates. Scheduled cleanup removes expired upload objects marked for deletion, old sessions and OAuth states, past rate-limit windows and processed webhook receipts. Never count a link request as an installation.

## Deployment and rollback

Merge the Community PR into `main`, then open [Deploy NCLR Mods](https://github.com/NativeCraftLauncherRust/NCLR-ModCommunity/actions/workflows/deploy.yml) and choose **Run workflow** on `main`. The workflow uses the existing protected `production` credentials and runs the build and migration before uploading the prepared bundle. No new credentials or Worker environment variables are needed. The Registry Actions automation allowlist must be configured as described above. The optional repository variable `D1_DATABASE_ID` overrides the checked-in database ID for both the migration and build binding. The validation workflow carries a trusted default Registry validator commit and production origin. Its existing repository-level overrides are managed as a coordinated deployment setting.

Verify `/api/health`, `/api/v1/status`, `/api/v1/mods`, `/robots.txt`, `/sitemap.xml`, a deep frontend URL and an unknown `/api/v1/*` route after each production deploy. Confirm the Custom Domain is attached in **Settings > Domains & Routes**, not only as a DNS record. Cloudflare's Free Website plan is sufficient unless account limits are exceeded.

To roll back application code without reverting a schema, redeploy a previously verified commit with optional Worker version rollback. Do not revert the D1 database or active Registry snapshot together with a Worker rollback. Restore user data only from a reviewed export into an empty or isolated database. Preserve the previous app version's secrets compatibility. Do not delete custom-domain records while testing a rollback.

## Publishing acceptance and recovery

1. Sign in as a regular contributor with no personal mod repository. Open **Publish a mod** in the Developer center. Select a valid `.hmod`, confirm the detected identity and fill missing copy, license and tested compatibility. Submit the first version. Use a designated release candidate when testing the full production publication path.
2. Confirm the package exists as a private ModStaging asset and the bound **Validate staged .hmod** workflow reaches **Awaiting review**. The package validator stays pinned and runs without network access or mod execution. Confirm a rejection displays its review note and allows a corrected version.
3. Approve a release candidate in the review queue. Approved media go to commit-pinned ModAssets paths. Media are checkpointed in batches for large galleries. The package becomes an immutable ModAssets Release and the App opens a Registry PR. A Registry maintainer supplies the existing protected approval and merges after the `registry/verified-data` check passes.
4. Check the Registry **Publish signed Registry** workflow. Confirm `/api/v1/status` serves a higher verified revision, the public version lists the reviewed SHA-256, and the original submission shows **Published**. A merged PR can remain in **Publishing** until its signed snapshot reaches the Worker.
5. For a failed publication, use **Retry publication** in the review queue after resolving its error. Keep the existing immutable asset and its digest. If a Registry PR was deliberately closed, resolve its review or branch state before retrying. If signing or synchronization fails, follow the Registry protection and signing runbooks and keep serving the last verified snapshot.
6. For routine testing run `npm run typecheck`, `npm run lint -- --max-warnings=0`, `npm test`, `npm run build`, and `npm run test:e2e` after installing Chromium and WebKit with Playwright. The browser suite uses the built Worker with local D1 and controlled GitHub test responses. It does not modify live repositories.

## Upload quotas

Each package is at most 16 MiB and each image at most 1 MiB. Active reservations are capped at 64 MiB per user and 400 files across staging, with 24 new reservations and 36 content attempts per user per hour. A short receive lease prevents overlapping writes and allows interrupted uploads to resume by retrying. Unused or cancelled uploads are eligible for scheduled deletion, with seven-day expiry for unused files. Referenced files survive scan, review, publication and recovery. File count, expansion, path, flags and manifest size receive a bounded Worker preflight. The Actions validator performs complete archive traversal, decompression, hash checks, image validation and static WASM inspection. The Worker only decompresses selected metadata and the approved root icon. No additional storage or paid plan is required by the implementation.

## Access boundaries

`ADMIN_GITHUB_USER_IDS=265815339` is the explicitly authorized initial super administrator. Appending to this protected environment setting grants a superadmin role. Reviewers and administrators can process submissions. Only administrators can revoke projects, transfer ownership or remove dangerous releases. Every important operation writes an `audit_logs` record. The backend checks roles on each protected endpoint.

GitHub login can be restricted by regional network availability. Public browsing and verified downloads do not depend on sign-in. The site explains this limitation. A different account provider needs a real identity binding and password or delegated identity flow before its UI can be offered.

## Backup and recovery

1. Export D1 before a production schema change, verify the export is non-empty, and store it in the organization's protected backup location.
2. Preserve the `index` branch's historical snapshots and the Registry PR audit. Rebuild a website query cache from a verified snapshot whenever needed.
3. Preserve public mod assets as immutable Releases. If a file is compromised, revoke it in the Registry and publish a new signed revision. Do not replace an existing immutable asset.
4. For a broken Worker release, redeploy a known commit and verify database compatibility. Restore data only into a new database after testing the migration chain.
5. If GitHub is unreachable, continue serving the last verified catalog. Official downloads fail closed if no validated file or mirror is available.
