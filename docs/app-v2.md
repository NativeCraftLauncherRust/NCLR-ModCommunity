# NCLR Mods V2 App integration

Use the configured instance origin with /api/v1/ for community data and /api/auth/ for authentication. The local test origin is http://localhost:8080. On an iPhone, localhost refers to the device itself. Use an authorized HTTPS test endpoint for physical devices.

| Request | Purpose |
| --- | --- |
| GET /api/v1/capabilities | Feature flags, upload limit, and sign-in options |
| GET /api/v1/home | Editorial selections, recent publications, trends, and announcements |
| GET /api/v1/categories | Category IDs, translations, and known tags |
| GET /api/v1/projects?q=…&platform=ios&api=0.2&nclr=…&game=26.3&page=1&limit=24 | Discovery |
| GET /api/v1/projects/{slug} | Project details, maintainers, and latest stable release |
| GET /api/v1/projects/{slug}/versions?platform=ios&api=0.2&nclr=… | Releases and files |
| GET /api/v1/projects/{slug}/dependencies?version=… | Dependency and conflict declarations |
| POST /api/v1/updates?platform=ios&api=0.2&nclr=… | Send {"installed":[{"project":"my-mod","version":"1.0.0"}]} |
| GET /api/v1/registry/root.json | Ed25519-signed V2 catalog and revocation descriptors |

Paginated results contain items, page, limit, and hasMore. Public catalog and Registry reads carry ETags. Use conditional requests and retain the previous validated response on transient failure. Reset account-specific data on sign-out. Error bodies contain error.code, error.message, and error.requestId. Retry idempotent reads with bounded backoff and respect HTTP 429.

Compatibility filters match declarations on the same release. An empty declaration means compatibility is unknown. Combine these declarations with the loaded Horizon API, game version, NCLR version, platform, and native installer's side, dependency, hash, and package checks. Use Horizon's Rust SemVer semantics. Installation requires confirmation through the existing loader. Update checks compare against an installed release already known to the instance.

A file descriptor contains name, size, sha256, and url. Resolve url against the same origin. Stream to private staging, verify the length and SHA-256, and then pass the package to the existing installer. Resume with byte ranges and the ETag. Recheck revocation before installation. A revoked file returns HTTP 404. The server's completed transfer measurement means the service finished sending a complete response.

## Sessions

POST /api/auth/login with username, password, kind set to app, and a device label. Store the resulting accessToken and refreshToken in Keychain. Access expires after 15 minutes. POST /api/auth/refresh with refreshToken and persist the new pair atomically. Serialize refresh on each device. A replay of an already used token revokes the associated session. Use Authorization: Bearer for native calls. Keep tokens outside telemetry, links, user defaults, and browser history.

For GitHub, generate a 43–128-character PKCE verifier. Send the unpadded SHA-256 base64url challenge to POST /api/auth/github/app and open the returned URL in a platform authentication session. The registered server callback is /api/auth/github/callback. Receive nclr://mods-auth/callback with the single-use code, valid for 90 seconds. Submit it with the original verifier and label to POST /api/auth/github/exchange. Linking a GitHub identity starts in signed-in Web settings.

## Submissions

Send an .hmod file as the raw body of POST /api/v1/uploads with Content-Length, an encoded X-File-Name, and a unique Idempotency-Key. Reuse the same key on a retry of the same file. Poll GET /api/v1/uploads/{id} for ready or failed. First submissions use POST /api/v1/workspace/projects with project and version fields. Later versions use POST /api/v1/workspace/projects/{slug}/versions. Call DELETE /api/v1/uploads/{id} to cancel an unused upload.

## Signed index transition

Current launcher builds accept schema 1, expect a trusted raw 32-byte Ed25519 public key, and require a GitHub Release URL in the primary artifact field. Keep the existing revision and origin available to those builds. The independent V2 view uses schema 2 for community identities and same-origin file URLs. A native build adopting it needs a versioned reader and a provisioned V2 key.

Base64url-decode payload and signature. Verify the signature over exact decoded bytes, validate descriptor paths and types, then verify document sizes and SHA-256. Activate catalog and revocations together. Persist the highest revision and reject different payloads at the same revision. Provision production trust out of band. The public-key endpoint supports development inspection.
