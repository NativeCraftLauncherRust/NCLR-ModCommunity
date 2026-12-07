# NCLR Mods V2 App integration

The production origin is https://nclauncher.top. Community reads and downloads are available to guests. Use /api/auth/ for account features and an authorized HTTPS origin when testing on a device. The local development server listens on http://localhost:8080.

| Request | Purpose |
| --- | --- |
| GET /api/v1/capabilities | Feature flags, upload limit, and sign-in options |
| GET /api/v1/home | Editorial selections, recent publications, trends, and announcements |
| GET /api/v1/categories | Category IDs, translations, and known tags |
| GET /api/v1/projects?q=…&platform=ios&api=0.2&nclr=…&game=26.3&page=1&limit=24 | Discovery |
| GET /api/v1/projects/{slug} | Project details, maintainers, and latest stable release |
| GET /api/v1/projects/{slug}/versions?platform=ios&api=0.2&nclr=… | Releases and files |
| GET /api/v1/projects/{slug}/versions/{version} | Exact downloadable release, file descriptor and native App link |
| GET /api/v1/projects/{slug}/dependencies?version=… | Dependency and conflict declarations |
| POST /api/v1/updates?platform=ios&api=0.2&nclr=… | Send {"installed":[{"project":"my-mod","version":"1.0.0"}]} |
| GET /api/v1/registry/root.json | Ed25519-signed V2 catalog and revocation descriptors |
| GET /api/v1/registry/snapshots/{revision}/catalog.json | Catalog bytes referenced by the signed root |
| GET /api/v1/registry/snapshots/{revision}/revocations.json | Revocation bytes referenced by the signed root |
| HEAD or GET /files/{id} | File size and ETag, or complete HMOD bytes and single-range downloads |

Paginated results contain items, page, limit, and hasMore. Public catalog and Registry reads carry ETags. Use conditional requests and retain the previous validated response on transient failure. Reset account-specific data on sign-out. Error bodies contain error.code, error.message, and error.requestId. Retry idempotent reads with bounded backoff and respect HTTP 429.

Compatibility filters match declarations on the same release. An empty declaration means compatibility is unknown. Combine these declarations with the loaded Horizon API, game version, NCLR version, platform, and native installer's side, dependency, hash, and package checks. Use Horizon's Rust SemVer semantics. Installation requires confirmation through the existing loader. Update checks compare against an installed release already known to the instance.

A file descriptor contains name, size, sha256, and url. Resolve url against the same origin. Exact release lookup accepts a slug or project UUID and a URL-encoded SemVer. It returns appUrl for public catalog projects in the form `nclr://mods/{projectId}?version={version}`. Opening the link selects the release in the App. The user confirms installation in the App.

Exact release lookup returns HTTP 404 for pending, archived, revoked, missing or filter-incompatible releases. File URLs are revocable and use `Cache-Control: private, no-store`. Stream to private staging and check the length and SHA-256 against the signed catalog. Clients that implement resume can use `Range: bytes={offset}-` with the file ETag in `If-Range`. Append only a matching 206 response. A 200 response starts a fresh file, and a 416 response requires rechecking the current length. Recheck the signed root and revocations before installation. The server's completed transfer measurement means the service finished sending a complete response.

## Sessions

POST /api/auth/login with username, password, kind set to app, and a device label. Store the resulting accessToken and refreshToken in Keychain. Access expires after 15 minutes. POST /api/auth/refresh with refreshToken and persist the new pair atomically. Serialize refresh on each device. A replay of an already used token revokes the associated session. Use Authorization: Bearer for native calls. Keep tokens outside telemetry, links, user defaults, and browser history.

For GitHub, generate a 43–128-character PKCE verifier. Send the unpadded SHA-256 base64url challenge to POST /api/auth/github/app and open the returned URL in a platform authentication session. The registered server callback is /api/auth/github/callback. Receive nclr://mods-auth/callback with the single-use code, valid for 90 seconds. Submit it with the original verifier and label to POST /api/auth/github/exchange. Linking a GitHub identity starts in signed-in Web settings.

## Submissions

Send an .hmod file as the raw body of POST /api/v1/uploads with Content-Length, an encoded X-File-Name, and a unique Idempotency-Key. Reuse the same key on a retry of the same file. Poll GET /api/v1/uploads/{id} for ready or failed. A content mod that only adds `assets/` and `data/` is accepted without `mod.wasm`; its `side` is copied from `horizon-mod.toml` and appears on the release. First submissions use POST /api/v1/workspace/projects with project and version fields. Later versions use POST /api/v1/workspace/projects/{slug}/versions. Call DELETE /api/v1/uploads/{id} to cancel an unused upload.

## Signed index transition

The production App configuration uses the V2 registry, the provisioned raw 32-byte Ed25519 public key and a minimum revision of 6. The V2 registry uses project UUIDs and same-origin `/files/{id}` links. Prior schema 1 builds use their existing trust root and GitHub Release URLs. The App keeps separate revision checkpoints by schema.

Base64url-decode payload and signature. Verify the signature over exact decoded bytes, validate descriptor paths and types, then verify document sizes and SHA-256. Activate catalog and revocations together. Persist the highest revision and reject different payloads at the same revision. Provision production trust out of band. The public-key endpoint supports development inspection.

Read `catalogJson` and `revocations` from the same signed root. A release with `available: false` preserves previously published file identity for local update checks. A release with `revoked: true` or a matching revocation record cannot be installed. A missing release or project is unavailable. V2 platform `ios` also applies to iPadOS in the native client. Missing game or NCLR version declarations indicate unknown compatibility. The App still checks the Horizon API, platform, side, local dependencies, package hash and manifest before installing. Game runtime verifies the remaining compatibility at launch.
