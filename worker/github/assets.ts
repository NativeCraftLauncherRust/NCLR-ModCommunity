import { createGitHubInstallationToken } from "./app";
import {
  PROJECT_ID, REGISTRY_VERSION, checked, configuredRepo, encoder, githubJson, invalid, isUpstream, numericId,
  optionalGitHubJson, repoPath, sha256, type GitHubAppConfig, type GitHubAutomationOptions,
} from "./client";
import {
  assertPublicRepository, fetchGitHubReleaseAsset, githubReleaseAddress, releaseAssetMetadata,
  type GitHubRelease, type GitHubReleaseAddress, type GitHubReleaseAsset, type GitHubRepository,
} from "./releases";

export interface StagedReleaseSource {
  kind: "staged";
  bytes: Uint8Array;
  /** Persist the checkpoint before retrying a stalled or failed release operation. */
  draftReleaseId?: string;
  onDraftCreated?: (releaseId: string) => Promise<void>;
}

export interface PublishedReleaseAsset {
  url: string;
  releaseId: string;
  assetId: string;
  repositoryId: string;
}

async function stagedAddress(env: GitHubAppConfig, input: { projectId: string; version: string; fileName: string }): Promise<GitHubReleaseAddress> {
  const id = checked(input.projectId, PROJECT_ID, "Registry ID");
  const version = checked(input.version, REGISTRY_VERSION, "Registry version");
  const namedTag = `mods-${id}--v${version}`;
  const tag = namedTag.length <= 120 && !namedTag.endsWith(".lock") ? namedTag :
    `mod-${id}--${(await sha256(encoder.encode(version))).slice(0, 48)}`;
  return { ...configuredRepo(env, "assets"), tag, fileName: input.fileName };
}

/** Use the same fixed address in the canonical version before requesting approval. */
export async function stagedReleaseAddress(env: GitHubAppConfig, input: { projectId: string; version: string; fileName: string }) {
  return githubReleaseAddress(await stagedAddress(env, input));
}

interface AssetEligibility {
  projectId: string;
  version: string;
  fileName: string;
  size: number;
  sha256: string;
}

/** Internal release operation. The enclosing approval must validate ownership and isolated scan evidence first. */
export async function publishStagedAsset(
  env: GitHubAppConfig,
  input: AssetEligibility,
  source: StagedReleaseSource,
  options: GitHubAutomationOptions,
): Promise<PublishedReleaseAsset> {
  const address = await stagedAddress(env, input);
  const url = githubReleaseAddress(address);
  const path = repoPath(address);
  const releaseByTag = `${path}/releases/tags/${encodeURIComponent(address.tag)}`;
  const { token } = await createGitHubInstallationToken(env, { capability: "asset-publish" }, options);
  const repository = await githubJson<GitHubRepository>(path, { token }, options);
  const { repositoryId } = assertPublicRepository(repository, address);
  const marker = `NCLR Mod Community\n\nArtifact SHA-256: ${input.sha256}`;

  function checkedRelease(release: GitHubRelease) {
    const releaseId = numericId(release?.id);
    if (!releaseId || release.tag_name !== address.tag || release.body !== marker ||
      typeof release.draft !== "boolean" || !Array.isArray(release.assets) || release.assets.length > 1) {
      invalid("release_conflict", "The Assets release tag is already in use by another artifact.", 409);
    }
    return { releaseId, asset: release.assets[0] as GitHubReleaseAsset | undefined };
  }

  function checkedAsset(asset: GitHubReleaseAsset) {
    const result = releaseAssetMetadata(asset, address);
    if (result.size !== input.size || result.declaredSha256 !== input.sha256) {
      invalid("release_conflict", "The existing release asset differs from the checked package.", 409);
    }
    return result;
  }

  async function checkedPublished(release: GitHubRelease) {
    const { releaseId, asset } = checkedRelease(release);
    if (release.draft !== false || release.immutable !== true || !asset ||
      typeof release.published_at !== "string" || !Number.isFinite(Date.parse(release.published_at))) {
      invalid("release_immutability", "The Assets release was not confirmed as published and immutable.", 409);
    }
    const { assetId } = checkedAsset(asset);
    // A detached public download proves the address consumers will use also has the reviewed bytes.
    await fetchGitHubReleaseAsset({ url, repositoryId, size: input.size, sha256: input.sha256 }, options);
    return { releaseId, assetId, repositoryId, url };
  }

  async function locateRelease() {
    const published = await optionalGitHubJson<GitHubRelease>(releaseByTag, { token }, options);
    if (published) return published;
    if (source.draftReleaseId !== undefined) {
      const checkpoint = numericId(source.draftReleaseId);
      if (!checkpoint) invalid("release_checkpoint", "The Assets draft checkpoint is invalid.", 409);
      const saved = await optionalGitHubJson<GitHubRelease>(`${path}/releases/${checkpoint}`, { token }, options);
      if (!saved) invalid("release_checkpoint", "The Assets draft checkpoint no longer exists.", 409);
      return saved;
    }
    // A GitHub lookup by tag can omit drafts. Look back through recent releases to recover a lost create response.
    for (let page = 1; page <= 3; page++) {
      const releases = await githubJson<GitHubRelease[]>(`${path}/releases?per_page=30&page=${page}`, { token }, options);
      if (!Array.isArray(releases)) invalid("github_response", "GitHub returned an invalid release list.", 502);
      const matches = releases.filter((release) => release?.tag_name === address.tag);
      if (matches.length > 1) invalid("release_conflict", "Multiple Assets releases use this tag.", 409);
      if (matches.length === 1) return matches[0];
      if (releases.length < 30) break;
    }
    return null;
  }

  let release = await locateRelease();
  if (release?.draft === false) return checkedPublished(release);
  // Checking this repository policy needs Administration: read. The token can only read policy in Assets.
  const policy = await createGitHubInstallationToken(env, { capability: "asset-policy-read" }, options);
  const immutable = await optionalGitHubJson<{ enabled?: unknown }>(`${path}/immutable-releases`, { token: policy.token }, options);
  if (immutable?.enabled !== true) {
    invalid("release_immutability", "Enable immutable releases on the Assets repository before publishing a package.", 503);
  }
  if (!release) {
    try {
      const existingTag = await optionalGitHubJson(`${path}/git/ref/tags/${encodeURIComponent(address.tag)}`, { token }, options);
      if (existingTag) invalid("release_conflict", "The existing Assets tag has no matching managed release.", 409);
      const branch = repository.default_branch;
      if (typeof branch !== "string" || !branch.length || branch.length > 200) {
        invalid("release_configuration", "The Assets repository needs an initialized default branch.", 503);
      }
      release = await githubJson<GitHubRelease>(`${path}/releases`, {
        method: "POST", token, body: { tag_name: address.tag, target_commitish: branch, name: `${input.projectId} ${input.version}`,
          body: marker, draft: true, prerelease: false, make_latest: "false" },
      }, options);
    } catch (error) {
      if (!isUpstream(error, 409, 422)) throw error;
      release = await locateRelease();
      if (!release) throw error;
    }
  }
  if (release.draft === false) return checkedPublished(release);
  const { releaseId, asset } = checkedRelease(release);
  if (source.onDraftCreated) await source.onDraftCreated(releaseId);

  const emptyStarter = asset?.state === "starter" && asset.name === address.fileName && asset.size === 0
    ? numericId(asset.id) : null;
  if (asset && !emptyStarter) {
    checkedAsset(asset);
  } else {
    if (emptyStarter) {
      // A failed GitHub upload can leave this empty reservation on the managed draft.
      await githubJson(`${path}/releases/assets/${emptyStarter}`, { token, method: "DELETE" }, options);
    }
    try {
      const uploaded = await githubJson<GitHubReleaseAsset>(`${path}/releases/${releaseId}/assets?name=${encodeURIComponent(address.fileName)}`, {
        token, method: "POST", assetUpload: true, upload: source.bytes,
      }, options);
      checkedAsset(uploaded);
    } catch (error) {
      if (!isUpstream(error, 409, 422)) throw error;
      const current = await githubJson<GitHubRelease>(`${path}/releases/${releaseId}`, { token }, options);
      if (current.draft === false) return checkedPublished(current);
      const attached = checkedRelease(current).asset;
      if (!attached) throw error;
      checkedAsset(attached);
    }
  }

  try {
    const published = await githubJson<GitHubRelease>(`${path}/releases/${releaseId}`, {
      method: "PATCH", token, body: { draft: false, make_latest: "false" },
    }, options);
    return await checkedPublished(published);
  } catch (error) {
    if (!isUpstream(error, 409, 422)) throw error;
    const published = await optionalGitHubJson<GitHubRelease>(releaseByTag, { token }, options);
    if (!published || published.draft !== false) throw error;
    return checkedPublished(published);
  }
}
