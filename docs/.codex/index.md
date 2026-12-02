# Community development context

Last reviewed 2026-12-02.

The Community repository owns the React site, Hono Worker, D1 state and submission orchestration. The [operations guide](../operations.md) has production resources, protected deployment steps and recovery. The [README](../../README.md) lists local commands.

- `worker/uploads.ts` and `worker/storage.ts` share one upload pipeline for project-less intake and existing projects. First release uses a D1 batch to attach ready files and create the project, membership and validation task.
- `worker/hmod.ts` reads bounded TOML metadata from the actual Horizon archive. The pinned Registry validator in GitHub Actions supplies the authoritative scan. User ownership comes from the OAuth account and project membership.
- `worker/projects.ts` handles review, approved media checkpoints and the Registry PR. `worker/registry.ts` activates signed revisions and reconciles submissions against the exact published identity, version and digest.
- `tests/publishing.test.ts` exercises transactional and publication state. `tests/browser` runs the built site and Worker on desktop Chromium and emulated iPhone and iPad WebKit.
