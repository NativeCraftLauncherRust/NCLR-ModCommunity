# NCLR Mods community

The community site and versioned API for native NCLR/Horizon `.hmod` mods. The public catalog is generated from the signed [NCLR Mod Registry](https://github.com/NativeCraftLauncherRust/NCLR-ModRegistry) index. This repository contains the React application, Hono Worker, D1 migrations, submission and review flows, and deployment automation.

## Local development

Use Node.js 24.22 or later and install dependencies from the lockfile.

```sh
npm ci
npm run typecheck
npm test
npm run lint
npm run build
```

`cf dev` runs the Vite application and the Worker locally. Database tests use the migration files directly. Production uses Worker Static Assets and D1 in the same Worker; R2 is optional and disabled for the current deployment.

## Publishing storage

Reviewed `.hmod` files are attached to immutable GitHub Releases in `NCLR-ModAssets`. Icons and screenshots are SHA-256-addressed files in that public repository and Registry metadata pins an immutable commit. Unreviewed packages stay in private Release assets in `NCLR-ModStaging`. GitHub App installation tokens are short lived and scoped to one repository operation. GitHub archives are retained according to the repository and release retention policy; the staging objects are removed through the scheduled cleanup workflow.

## Resources and documentation

- [OpenAPI specification](docs/openapi.ts) is served at `/api/v1/openapi.json`.
- [Deployment and operations](docs/operations.md) describes secrets, migrations, rollback, backups, and the current infrastructure limits.
- [Progress record](PROGRESS.md) separates implemented behavior from production checks and remaining external setup.

## Security

Uploads are bounded and verified by file magic, ZIP structure, manifest, hashes and a separate constrained GitHub Actions check. The service never executes submitted WASM. Registry signature and rollback checks are mandatory before a snapshot is activated. Code hashes and review establish provenance and integrity, not a guarantee that a mod is safe to run.

Do not commit credentials. Report security concerns privately to the organization maintainers; ordinary project bugs and licensing reports use the issue and reporting entry points on the community site.
