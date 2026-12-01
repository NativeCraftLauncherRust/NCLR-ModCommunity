import { registryProject, type Project, type Version } from "../registry";
import { createGitHubInstallationToken } from "./app";
import { publishStagedAsset, stagedReleaseAddress, type PublishedReleaseAsset, type StagedReleaseSource } from "./assets";
import {
  GIT_SHA, INTERNAL_ID, PROJECT_ID, REGISTRY_VERSION, checked, githubJson, invalid, isRecord, numericId,
  type GitHubAppConfig, type GitHubAutomationOptions,
} from "./client";
import {
  parseGitHubReleaseAddress, reverifyRepositoryRelease, sameReleaseAddress, verifyHmodFingerprint,
  type GitHubNumericId, type VerifiedGitHubReleaseAsset,
} from "./releases";
import { deterministicJson, readRegistryFile, registryContext, writeRegistryPull, type RegistryPullRequest } from "./registry-pr";
import { parseSubmissionValidationResult, type PackageValidationSuccess } from "./validation";

export type CanonicalRegistryProject = Project;

export type ApproveSubmissionInput = {
  submissionId: string;
  registryBaseSha: string;
  /** Stable submitter GitHub ID from the server session. Backend independently authorizes the reviewer. */
  actorGithubId: GitHubNumericId;
  project: CanonicalRegistryProject;
} & (
  | { version?: undefined; source?: undefined; validation?: undefined }
  | { version: string; source: StagedReleaseSource | { kind: "github"; asset: VerifiedGitHubReleaseAsset }; validation: PackageValidationSuccess }
);

export interface RegistryPublicationResult extends RegistryPullRequest {
  fileUrl?: string;
  release?: PublishedReleaseAsset;
}

const reserved = /^(?:std|minecraft|c|horizon|con|prn|aux|nul|(?:com|lpt)[1-9])$/;
const compareVersions = (version: string) => version.split("+", 1)[0];

function validateProject(raw: CanonicalRegistryProject) {
  const parsed = registryProject.safeParse(raw);
  if (!parsed.success) invalid("registry_project", "The approved publication is not a canonical Registry project.");
  const project = parsed.data;
  checked(project.id, PROJECT_ID, "Registry project ID");
  checked(project.internalId, INTERNAL_ID, "Horizon mod ID");
  if (reserved.test(project.id) || reserved.test(project.internalId) || !project.name.trim() || !project.summary.trim() ||
    project.name.length > 120 || project.summary.length > 240 || project.description.length > 24_000 || project.license.length > 200 ||
    project.maintainers.length < 1 || project.maintainers.length > 32 || project.screenshots.some((item) => !item.alt.trim() || item.alt.length > 240) ||
    project.tags.some((tag) => tag.length > 40) || new Set(project.categories).size !== project.categories.length ||
    new Set(project.tags).size !== project.tags.length || project.versions.length > 256 ||
    Date.parse(project.createdAt) > Date.parse(project.updatedAt) || [project.authors, project.maintainers].some((people) =>
      people.some((person) => !person.name.trim() || person.name.length > 120))) {
    invalid("registry_project", "The approved project does not meet Registry v1 limits.");
  }
  owners(project);
  const uniqueVersions = new Set<string>();
  const fileIds = new Set<string>();
  const fileUrls = new Set<string>();
  for (const release of project.versions) {
    const precedence = compareVersions(checked(release.version, REGISTRY_VERSION, "Registry version"));
    if (uniqueVersions.has(precedence) || fileIds.has(release.file.id) || fileUrls.has(release.file.url.toLowerCase()) ||
      release.apiVersion !== "0.2" || release.capabilities.length !== 1 || release.capabilities[0] !== "registries" ||
      release.file.mirrors.some((mirror) => mirror.sha256 !== release.file.sha256) ||
      Date.parse(release.publishedAt) < Date.parse(project.createdAt)) {
      invalid("registry_version", "The approved project contains invalid or duplicate version metadata.");
    }
    uniqueVersions.add(precedence);
    fileIds.add(release.file.id);
    fileUrls.add(release.file.url.toLowerCase());
  }
  return project;
}

function owners(project: Record<string, unknown>) {
  const people = project.maintainers;
  if (!Array.isArray(people)) invalid("registry_owner", "The Registry project has no stable owner information.", 409);
  const stableIds: string[] = [];
  for (const person of people) {
    if (!isRecord(person) || (person.githubId !== undefined && (typeof person.githubId !== "string" || !numericId(person.githubId)))) {
      invalid("registry_owner", "The Registry owner has an invalid stable GitHub identity.", 409);
    }
    if (typeof person.githubId === "string") stableIds.push(person.githubId);
  }
  if (!stableIds.length || new Set(stableIds).size !== stableIds.length) {
    invalid("registry_owner", "The Registry project must have unique stable maintainer identities.", 409);
  }
  return stableIds.sort();
}

function checkedPackage(project: Project, version: Version, input: PackageValidationSuccess) {
  const report = parseSubmissionValidationResult(input);
  if (!report.ok) invalid("validation_result", "This version requires a successful isolated package check.", 409);
  const manifest = report.manifest;
  const normalizedWasm = (wasm: Version["wasm"]) => deterministicJson({ ...wasm, linked: wasm.linked ?? {} });
  if (manifest.id !== project.internalId || manifest.version !== version.version || manifest.api !== version.apiVersion ||
    deterministicJson(manifest.capabilities) !== deterministicJson(version.capabilities) ||
    normalizedWasm({ ...manifest.wasm, side: manifest.side }) !== normalizedWasm(version.wasm) ||
    (manifest.license.trim() && manifest.license.trim() !== project.license.trim()) ||
    report.size !== version.file.size || report.sha256 !== version.file.sha256 ||
    manifest.dependencies.length !== version.dependencies.length || manifest.conflicts.length !== version.conflicts.length) {
    invalid("validation_mismatch", "The isolated package evidence differs from the approved Registry version.", 409);
  }
}

/** Server-side only. The caller serializes approvals for the same project/version using its durable submission state. */
export async function approveSubmission(env: GitHubAppConfig, input: ApproveSubmissionInput,
  options: GitHubAutomationOptions = {}): Promise<RegistryPublicationResult> {
  const project = validateProject(input.project);
  const baseSha = checked(input.registryBaseSha, GIT_SHA, "reviewed Registry SHA");
  const actorGithubId = numericId(input.actorGithubId);
  if (!actorGithubId) invalid("registry_owner", "The submitting actor needs a stable GitHub identity.", 403);
  const version = input.version === undefined ? undefined : checked(input.version, REGISTRY_VERSION, "Registry version");
  const selected = version === undefined ? undefined : project.versions.find((entry) => entry.version === version);
  if (version !== undefined && (!selected || !input.source || !input.validation)) {
    invalid("registry_version", "The submission lacks the approved version, verified source or isolated scan evidence.");
  }
  if (selected && input.validation) checkedPackage(project, selected, input.validation);

  const { token } = await createGitHubInstallationToken(env, { capability: "registry-publish" }, options);
  const context = registryContext(env, options, token);
  const directory = `registry/mods/${project.id}`;
  const manifestPath = `${directory}/manifest.json`;
  const oldManifest = await readRegistryFile(context, manifestPath, baseSha);
  const proposedOwners = owners(project);
  if (oldManifest === null) {
    if (!proposedOwners.includes(actorGithubId) || !selected || project.versions.length !== 1) {
      invalid("registry_owner", "A new Registry project needs an authorized maintainer and exactly one first release.", 403);
    }
  } else {
    if (!isRecord(oldManifest) || oldManifest.schemaVersion !== 1 || oldManifest.id !== project.id || oldManifest.internalId !== project.internalId ||
      oldManifest.createdAt !== project.createdAt || typeof oldManifest.updatedAt !== "string" ||
      !Number.isFinite(Date.parse(oldManifest.updatedAt)) || Date.parse(oldManifest.updatedAt) > Date.parse(project.updatedAt)) {
      invalid("registry_owner", "The Registry project identity or history differs from the reviewed base.", 409);
    }
    const stableOwners = owners(oldManifest);
    if (!stableOwners.includes(actorGithubId)) invalid("registry_owner", "The submitter is not an authorized Registry maintainer.", 403);
    if (deterministicJson(stableOwners) !== deterministicJson(proposedOwners)) {
      invalid("registry_owner_change", "Use a separate ownership review for changes to stable Registry maintainers.", 409);
    }
    const historical = await githubJson<unknown>(`${context.path}/contents/${directory}/versions?ref=${baseSha}`, { token }, options);
    const supplied = project.versions.filter((entry) => entry.version !== version).map((entry) => `${entry.version}.json`).sort();
    if (!Array.isArray(historical) || historical.length !== supplied.length ||
      historical.some((file) => !isRecord(file) || file.type !== "file" || typeof file.name !== "string") ||
      deterministicJson(historical.map((file) => file.name).sort()) !== deterministicJson(supplied)) {
      invalid("registry_version_conflict", "The submission does not preserve the exact published version set, or this version already exists.", 409);
    }
  }

  const { versions: _versions, ...manifest } = project;
  const manifestJson = deterministicJson({ ...manifest, schemaVersion: 1 });
  const oldManifestJson = isRecord(oldManifest) ? deterministicJson({ type: "mod", ...oldManifest }) : null;
  const changes = manifestJson === oldManifestJson ? [] : [{ path: manifestPath, contents: manifestJson }];
  let release: PublishedReleaseAsset | undefined;
  let beforeWrite: (() => Promise<void>) | undefined;
  if (selected && input.source) {
    const source = input.source;
    const selectedFile = selected.file;
    const addressed = parseGitHubReleaseAddress(selectedFile.url);
    if (addressed.fileName !== selectedFile.name) invalid("release_asset", "The Registry filename differs from its fixed release URL.");
    if (source.kind === "staged") {
      const staged = { projectId: project.id, version: selected.version, fileName: selectedFile.name, size: selectedFile.size, sha256: selectedFile.sha256 };
      if (selectedFile.url !== await stagedReleaseAddress(env, staged)) {
        invalid("release_address", "Use the deterministic Assets Release address for this staged version.");
      }
      if (source.bytes.byteLength !== selectedFile.size) invalid("file_size_mismatch", "The staged archive differs from the approved size.");
      // Make an immutable local copy before awaiting outbound GitHub writes. The caller retains its source buffer.
      const bytes = Uint8Array.from(source.bytes);
      await verifyHmodFingerprint(bytes, selectedFile.size, selectedFile.sha256);
      beforeWrite = async () => { release = await publishStagedAsset(env, staged, { ...source, bytes }, options); };
    } else {
      if (!sameReleaseAddress(addressed, source.asset) || selectedFile.url !== source.asset.url ||
        selectedFile.size !== source.asset.size || selectedFile.sha256 !== source.asset.sha256 || source.asset.actorGithubId !== actorGithubId) {
        invalid("release_asset_changed", "The selected address or fingerprint differs from the authorized GitHub asset.", 409);
      }
      beforeWrite = async () => { await reverifyRepositoryRelease(source.asset, actorGithubId, options); };
    }
    changes.push({ path: `${directory}/versions/${selected.version}.json`, contents: deterministicJson(selected) });
  }

  const pull = await writeRegistryPull(context, { submissionId: input.submissionId, actorGithubId, baseSha, changes, beforeWrite,
    title: selected ? `Publish ${project.id} ${selected.version}` : `Update ${project.id} metadata` });
  return { ...pull, ...(selected ? { fileUrl: selected.file.url } : {}), ...(release ? { release } : {}) };
}
