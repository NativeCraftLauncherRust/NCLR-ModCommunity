import {
  HMOD_NAME, MAX_HMOD_BYTES, SHA256, checked, dispose, gitComponent, githubJson, invalid,
  isRecord, now, numericId, readBoundedBytes, repoPath, repositoryName, sha256, upstreamError,
  withGitHubDeadline, type GitHubAutomationOptions,
} from "./client";

export type GitHubNumericId = number | string;

export interface GitHubReleaseAddress {
  owner: string;
  repository: string;
  tag: string;
  fileName: string;
}

export interface VerifiedGitHubReleaseAsset extends GitHubReleaseAddress {
  url: string;
  repositoryId: string;
  ownerGithubId: string;
  releaseId: string;
  assetId: string;
  size: number;
  sha256: string;
  immutable: boolean;
  actorGithubId: string;
  permission: "repository-owner" | "repository-write";
  verifiedAt: string;
}

export interface VerifyRepositoryReleaseInput {
  actorGithubId: GitHubNumericId;
  url: string;
  /** Short-lived user OAuth access token. Required only if public owner identity does not establish ACL. */
  userOAuthToken?: string;
  expectedSha256?: string;
}

export const HMOD_MIME_TYPES = new Set([
  "application/octet-stream", "application/zip", "application/x-zip-compressed", "application/x-hmod", "binary/octet-stream",
]);

function publicHttps(url: URL) {
  return url.protocol === "https:" && !url.port && !url.username && !url.password && !url.hash;
}

function unsafeUrlCharacters(value: string) {
  return /[\\\s]/.test(value) || Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}

export function parseGitHubReleaseAddress(address: string): GitHubReleaseAddress {
  if (typeof address !== "string" || address.length > 512 || unsafeUrlCharacters(address) ||
    !/^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+\/releases\/download\/[a-zA-Z0-9._%+-]+\/[a-zA-Z0-9._%+-]+$/.test(address)) {
    invalid("release_address", "Use a fixed HTTPS GitHub Release asset address.");
  }
  const url = new URL(address);
  const parts = url.pathname.split("/");
  if (parts.length !== 7 || parts[3] !== "releases" || parts[4] !== "download") {
    invalid("release_address", "Use a fixed HTTPS GitHub Release asset address.");
  }
  const [, owner, repository, , , tag, fileName] = parts;
  let decodedTag: string;
  let decodedName: string;
  try { decodedTag = decodeURIComponent(tag); decodedName = decodeURIComponent(fileName); }
  catch { return invalid("release_address", "The release tag or filename is invalid."); }
  if (!publicHttps(url) || url.hostname !== "github.com" || url.search || decodedTag.toLowerCase() === "latest") {
    invalid("release_address", "Use a fixed HTTPS GitHub Release asset address.");
  }
  return { ...repositoryName(owner, repository), tag: gitComponent(checked(decodedTag, /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,119}$/, "release tag"), "release tag"),
    fileName: checked(decodedName, HMOD_NAME, ".hmod asset name") };
}

export function githubReleaseAddress(address: GitHubReleaseAddress) {
  const { owner, repository } = repositoryName(address.owner, address.repository);
  const tag = gitComponent(checked(address.tag, /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,119}$/, "release tag"), "release tag");
  if (tag.toLowerCase() === "latest") invalid("release_address", "Specify the fixed release tag.");
  const fileName = checked(address.fileName, HMOD_NAME, ".hmod asset name");
  return `https://github.com/${owner}/${repository}/releases/download/${tag}/${fileName}`;
}

export function sameReleaseAddress(left: GitHubReleaseAddress, right: GitHubReleaseAddress) {
  return left.owner.toLowerCase() === right.owner.toLowerCase() && left.repository.toLowerCase() === right.repository.toLowerCase() &&
    left.tag === right.tag && left.fileName === right.fileName;
}

export function assertHmodSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 22 || value > MAX_HMOD_BYTES) {
    invalid("hmod_size", "The .hmod archive is outside the supported size limit.", 413);
  }
  return value;
}

export async function verifyHmodFingerprint(bytes: Uint8Array, size: number, expectedSha256?: string) {
  assertHmodSize(size);
  if (bytes.length !== size) invalid("file_size_mismatch", "The .hmod archive differs from the recorded file size.");
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    invalid("hmod_magic", "The .hmod file must be a ZIP archive beginning with a file entry.");
  }
  const digest = await sha256(bytes);
  if (expectedSha256 !== undefined && checked(expectedSha256, SHA256, "SHA-256") !== digest) {
    invalid("file_hash_mismatch", "The .hmod archive differs from the recorded SHA-256.");
  }
  return digest;
}

function allowedAssetRedirect(url: URL, repositoryId: string) {
  if (!publicHttps(url) || url.href.length > 8192) return false;
  const uuid = "[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}";
  const prefixes = {
    "release-assets.githubusercontent.com": ["github-production-release-asset"],
    "objects.githubusercontent.com": ["github-production-release-asset-2e65be", "github-production-release-asset"],
    "github-releases.githubusercontent.com": ["", "github-production-release-asset-2e65be"],
  };
  const allowed = Object.entries(prefixes).find(([hostname]) => hostname === url.hostname)?.[1];
  return allowed?.some((prefix) => new RegExp(`^/${prefix ? `${prefix}/` : ""}${repositoryId}/${uuid}$`).test(url.pathname)) ?? false;
}

/** The caller must first resolve membership of the named asset in the fixed, public release. */
export async function fetchGitHubReleaseAsset(
  input: { url: string; repositoryId: GitHubNumericId; size: number; sha256?: string },
  options: GitHubAutomationOptions = {},
): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }> {
  const repositoryId = numericId(input.repositoryId);
  if (!repositoryId) invalid("release_repository", "The release repository ID is invalid.");
  const size = assertHmodSize(input.size);
  const start = githubReleaseAddress(parseGitHubReleaseAddress(input.url));
  return withGitHubDeadline(25_000, async (signal) => {
    let url = new URL(start);
    for (let hop = 0; hop < 3; hop++) {
      const response = await (options.fetch ?? fetch)(url, {
        headers: { Accept: "application/octet-stream, application/zip", "Accept-Encoding": "identity", "User-Agent": "NCLR-ModCommunity/1" },
        redirect: "manual", signal,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await dispose(response.body);
        if (!location || location.length > 8192 || unsafeUrlCharacters(location)) invalid("release_redirect", "GitHub returned an invalid release asset redirect.", 502);
        try { url = new URL(location, url); } catch { return invalid("release_redirect", "GitHub returned an invalid release asset redirect.", 502); }
        if (hop >= 2 || !allowedAssetRedirect(url, repositoryId)) invalid("release_redirect", "The release asset redirect was outside the allowed GitHub endpoints.", 502);
        continue;
      }
      if (response.status !== 200) {
        await dispose(response.body);
        throw upstreamError(response, now(options));
      }
      const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
      const encoding = response.headers.get("content-encoding");
      if (!mime || !HMOD_MIME_TYPES.has(mime) || (encoding && encoding.toLowerCase() !== "identity")) {
        await dispose(response.body);
        invalid("release_mime", "GitHub did not return an unencoded .hmod archive.");
      }
      const bytes = await readBoundedBytes(response, MAX_HMOD_BYTES, { expected: size, signal });
      return { bytes, sha256: await verifyHmodFingerprint(bytes, size, input.sha256) };
    }
    invalid("release_redirect", "GitHub returned too many release asset redirects.", 502);
  });
}

export interface GitHubRepository {
  id: unknown;
  name: unknown;
  full_name: unknown;
  private: unknown;
  visibility?: unknown;
  default_branch?: unknown;
  owner: { login: unknown; id: unknown; type?: unknown };
  permissions?: Record<string, unknown>;
}

export interface GitHubRelease {
  id: unknown;
  tag_name: unknown;
  draft: unknown;
  published_at?: unknown;
  immutable?: unknown;
  body?: unknown;
  assets?: unknown;
}

export interface GitHubReleaseAsset {
  id: unknown;
  name: unknown;
  state: unknown;
  content_type?: unknown;
  size: unknown;
  digest?: unknown;
  browser_download_url?: unknown;
}

export function assertPublicRepository(repository: GitHubRepository, target: Pick<GitHubReleaseAddress, "owner" | "repository">) {
  const repositoryId = numericId(repository?.id);
  const ownerGithubId = numericId(repository?.owner?.id);
  if (!repositoryId || !ownerGithubId || repository.private !== false ||
    (repository.visibility !== undefined && repository.visibility !== "public") ||
    typeof repository.full_name !== "string" || repository.full_name.toLowerCase() !== `${target.owner}/${target.repository}`.toLowerCase() ||
    typeof repository.owner.login !== "string" || repository.owner.login.toLowerCase() !== target.owner.toLowerCase() ||
    typeof repository.name !== "string" || repository.name.toLowerCase() !== target.repository.toLowerCase()) {
    invalid("release_repository", "GitHub did not confirm the expected public repository.");
  }
  return { repositoryId, ownerGithubId, owner: repository.owner.login, repository: repository.name };
}

export function releaseAssetMetadata(asset: GitHubReleaseAsset, address: GitHubReleaseAddress) {
  const assetId = numericId(asset?.id);
  if (!assetId || asset.state !== "uploaded" || asset.name !== address.fileName || typeof asset.browser_download_url !== "string" ||
    !sameReleaseAddress(parseGitHubReleaseAddress(asset.browser_download_url), address) ||
    typeof asset.content_type !== "string" || !HMOD_MIME_TYPES.has(asset.content_type.split(";", 1)[0].trim().toLowerCase())) {
    invalid("release_asset", "GitHub did not confirm the selected uploaded .hmod asset.");
  }
  let declaredSha256: string | undefined;
  if (asset.digest !== null && asset.digest !== undefined) {
    if (typeof asset.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) {
      invalid("release_asset", "GitHub returned an invalid release asset digest.", 502);
    }
    declaredSha256 = asset.digest.slice(7);
  }
  return { assetId, size: assertHmodSize(asset.size), declaredSha256 };
}

async function findPublicAsset(address: GitHubReleaseAddress, options: GitHubAutomationOptions) {
  const path = repoPath(address);
  // Callers must be able to download a public version without a user or App bearer token.
  const repository = await githubJson<GitHubRepository>(path, {}, options);
  const ids = assertPublicRepository(repository, address);
  const canonicalAddress = { ...address, owner: ids.owner, repository: ids.repository };
  const release = await githubJson<GitHubRelease>(`${path}/releases/tags/${encodeURIComponent(address.tag)}`, {}, options);
  const releaseId = numericId(release?.id);
  if (!releaseId || release.draft !== false || release.tag_name !== address.tag ||
    typeof release.published_at !== "string" || !Number.isFinite(Date.parse(release.published_at)) || !Array.isArray(release.assets)) {
    invalid("release_tag", "The tag does not identify a published GitHub Release.");
  }
  const matches = release.assets.filter((asset: unknown): asset is GitHubReleaseAsset => isRecord(asset) && asset.name === address.fileName);
  if (matches.length !== 1) invalid("release_asset", "The fixed GitHub Release does not contain exactly one asset with that name.");
  const asset = releaseAssetMetadata(matches[0], canonicalAddress);
  return { ...asset, ...ids, releaseId, immutable: release.immutable === true,
    ownerType: repository.owner.type, url: githubReleaseAddress(canonicalAddress) };
}

/** Called from an authenticated submit/link route. Persist `asset` in server-owned state and discard the OAuth token. */
export async function verifyRepositoryRelease(
  input: VerifyRepositoryReleaseInput,
  options: GitHubAutomationOptions = {},
): Promise<VerifiedGitHubReleaseAsset> {
  const actorGithubId = numericId(input.actorGithubId);
  if (!actorGithubId) invalid("github_actor", "A verified GitHub user identity is required.", 403);
  const address = parseGitHubReleaseAddress(input.url);
  const remote = await findPublicAsset(address, options);
  let permission: VerifiedGitHubReleaseAsset["permission"] = "repository-owner";
  if (remote.ownerType !== "User" || remote.ownerGithubId !== actorGithubId) {
    if (!input.userOAuthToken) invalid("github_repository_acl", "The actor must prove write access to this GitHub repository.", 403);
    const request = { token: input.userOAuthToken };
    const user = await githubJson<{ id?: unknown }>("/user", request, options);
    if (numericId(user?.id) !== actorGithubId) invalid("github_actor", "The GitHub OAuth identity does not match the signed-in actor.", 403);
    const repository = await githubJson<GitHubRepository>(repoPath(address), request, options);
    const confirmed = assertPublicRepository(repository, address);
    if (confirmed.repositoryId !== remote.repositoryId || confirmed.ownerGithubId !== remote.ownerGithubId ||
      ![repository.permissions?.admin, repository.permissions?.maintain, repository.permissions?.push].includes(true)) {
      invalid("github_repository_acl", "GitHub did not confirm write access for this actor.", 403);
    }
    permission = "repository-write";
  }
  const checkedFile = await fetchGitHubReleaseAsset({ ...remote, sha256: input.expectedSha256 ?? remote.declaredSha256 }, options);
  if (remote.declaredSha256 !== undefined && checkedFile.sha256 !== remote.declaredSha256) {
    invalid("file_hash_mismatch", "The file differs from the release digest reported by GitHub.");
  }
  return { ...address, owner: remote.owner, repository: remote.repository, url: remote.url,
    repositoryId: remote.repositoryId, ownerGithubId: remote.ownerGithubId, releaseId: remote.releaseId,
    assetId: remote.assetId, immutable: remote.immutable, size: remote.size, sha256: checkedFile.sha256, actorGithubId, permission,
    verifiedAt: new Date(now(options)).toISOString() };
}

/** Recheck stable provenance and the bytes at review time using only public GitHub endpoints. */
export async function reverifyRepositoryRelease(
  asset: VerifiedGitHubReleaseAsset,
  actor: GitHubNumericId = asset.actorGithubId,
  options: GitHubAutomationOptions = {},
): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }> {
  const address = parseGitHubReleaseAddress(asset.url);
  const actorGithubId = numericId(actor);
  checked(asset.sha256, SHA256, "SHA-256");
  if (!actorGithubId || asset.actorGithubId !== actorGithubId || !sameReleaseAddress(address, asset) ||
    !Number.isFinite(Date.parse(asset.verifiedAt)) || Date.parse(asset.verifiedAt) > now(options) + 60_000 ||
    (asset.permission !== "repository-owner" && asset.permission !== "repository-write")) {
    invalid("github_repository_acl", "The stored release authorization does not belong to this submission actor.", 403);
  }
  const remote = await findPublicAsset(address, options);
  if (asset.repositoryId !== remote.repositoryId || asset.ownerGithubId !== remote.ownerGithubId || asset.releaseId !== remote.releaseId ||
    asset.assetId !== remote.assetId || asset.size !== remote.size || (asset.immutable && !remote.immutable) ||
    (remote.declaredSha256 !== undefined && remote.declaredSha256 !== asset.sha256) ||
    (asset.permission === "repository-owner" && (remote.ownerType !== "User" || remote.ownerGithubId !== actorGithubId))) {
    invalid("release_asset_changed", "The GitHub Release asset or its ownership changed. Verify the source again.", 409);
  }
  return fetchGitHubReleaseAsset({ ...remote, sha256: asset.sha256 }, options);
}
