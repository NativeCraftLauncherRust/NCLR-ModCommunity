import {
  GIT_SHA, SUBMISSION_ID, checked, configuredRepo, encoder, fromBase64, getGitHubCommitRef, gitComponent,
  githubJson, hex, invalid, isRecord, isUpstream, optionalGitHubJson, parseJson, repoPath, sha256,
  type GitHubAppConfig, type GitHubAutomationOptions,
} from "./client";
import { SUBMISSION_BRANCH_PREFIX } from "./webhook";

const REGISTRY_DATA_PATH = /^registry\/(?:revocations\.json|mods\/[a-z0-9_-]+\/(?:manifest\.json|versions\/[0-9A-Za-z.+-]+\.json))$/;

export interface RegistryPullRequest {
  branch: string;
  baseSha: string;
  headSha: string;
  prNumber: number;
  prUrl: string;
  state: "open" | "closed" | "merged";
}

interface RegistryContext {
  target: { owner: string; repository: string };
  path: string;
  baseBranch: string;
  token: string | undefined;
  options: GitHubAutomationOptions;
}

interface RegistryChange {
  path: string;
  contents: string;
}

function dictionaryOrder(_key: string, value: unknown) {
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
}

export function deterministicJson(data: unknown) {
  return `${JSON.stringify(data, dictionaryOrder)}\n`;
}

export function registryContext(env: GitHubAppConfig, options: GitHubAutomationOptions, token?: string): RegistryContext {
  const target = configuredRepo(env, "registry");
  return { target, path: repoPath(target), baseBranch: gitComponent(options.registryBranch ?? "main", "Registry branch", 503), token, options };
}

export async function registryHead(context: RegistryContext) {
  const sha = await getGitHubCommitRef(context.path, `heads/${context.baseBranch}`, context.token, context.options);
  if (!sha) invalid("registry_base", "The configured Registry branch does not exist.", 503);
  return sha;
}

export async function getRegistryBaseSha(env: GitHubAppConfig, options: GitHubAutomationOptions = {}) {
  return registryHead(registryContext(env, options));
}

export async function readRegistryFile(context: RegistryContext, path: string, ref: string): Promise<unknown | null> {
  checked(path, REGISTRY_DATA_PATH, "Registry data path");
  checked(ref, GIT_SHA, "Registry source SHA");
  const response = await optionalGitHubJson<{ type?: unknown; encoding?: unknown; content?: unknown; size?: unknown }>(
    `${context.path}/contents/${path}?ref=${ref}`, { token: context.token }, context.options,
  );
  if (!response) return null;
  if (response.type !== "file" || response.encoding !== "base64" || typeof response.content !== "string" ||
    typeof response.size !== "number" || !Number.isSafeInteger(response.size) || response.size > 1_048_576 || response.size < 2) {
    invalid("registry_document", "The Registry file is invalid or exceeds its size limit.", 502);
  }
  try {
    const bytes = fromBase64(response.content.replace(/\s/g, ""));
    if (bytes.length !== response.size) invalid("registry_document", "The Registry file size is inconsistent.", 502);
    return parseJson(bytes);
  } catch { return invalid("registry_document", "The Registry file does not contain valid JSON.", 502); }
}

interface GitHubPull {
  number?: unknown;
  html_url?: unknown;
  body?: unknown;
  state?: unknown;
  merged?: unknown;
  merged_at?: unknown;
  head?: { ref?: unknown; sha?: unknown; repo?: { full_name?: unknown } };
  base?: { ref?: unknown; repo?: { full_name?: unknown } };
}

async function blobSha(contents: string) {
  const encoded = encoder.encode(contents);
  const header = encoder.encode(`blob ${encoded.length}\0`);
  const bytes = new Uint8Array(header.length + encoded.length);
  bytes.set(header);
  bytes.set(encoded, header.length);
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-1", bytes)));
}

export interface RegistryWriteRequest {
  submissionId: string;
  baseSha: string;
  actorGithubId: string;
  title: string;
  changes: RegistryChange[];
  beforeWrite?: () => Promise<void>;
}

export async function writeRegistryPull(context: RegistryContext, input: RegistryWriteRequest): Promise<RegistryPullRequest> {
  const { path, target, token, options, baseBranch } = context;
  const baseSha = checked(input.baseSha, GIT_SHA, "reviewed Registry SHA");
  const branch = SUBMISSION_BRANCH_PREFIX + checked(input.submissionId, SUBMISSION_ID, "submission ID");
  const changes = input.changes;
  if (!changes.length || changes.length > 2 || new Set(changes.map((change) => change.path)).size !== changes.length ||
    changes.some((change) => change.path !== change.path.trim() || !REGISTRY_DATA_PATH.test(change.path) ||
      encoder.encode(change.contents).length > 1_048_576)) {
    invalid("registry_changes", "The reviewed change exceeds the Registry publication scope.");
  }
  const payloadHash = await sha256(encoder.encode(deterministicJson({
    submissionId: input.submissionId, baseSha, actor: input.actorGithubId, changes,
  })));
  const marker = `Community submission ${input.submissionId}\n\nReviewed base: ${baseSha}\nPayload SHA-256: ${payloadHash}`;
  const prBody = `${marker}\n\nGitHub actor ID: ${input.actorGithubId}\n\nReview and required Registry checks apply before merging.`;
  const ref = `heads/${branch}`;
  const sameRepository = (fullName: unknown) => typeof fullName === "string" &&
    fullName.toLowerCase() === `${target.owner}/${target.repository}`.toLowerCase();

  async function checkedCommit(sha: string) {
    const result = await githubJson<{ sha?: unknown; commit?: { message?: unknown }; parents?: { sha?: unknown }[];
      files?: { filename?: unknown; status?: unknown; sha?: unknown }[] }>(`${path}/commits/${sha}?per_page=100`, { token }, options);
    if (result?.sha !== sha || result.commit?.message !== marker || result.parents?.length !== 1 || result.parents[0].sha !== baseSha ||
      !Array.isArray(result.files) || result.files.length !== changes.length) {
      invalid("registry_branch_conflict", "The existing Registry branch differs from the reviewed proposal.", 409);
    }
    const expected = await Promise.all(changes.map(async (change) => ({ path: change.path, sha: await blobSha(change.contents) })));
    const files = result.files;
    if (expected.some((change) => !files.some((file) => file.filename === change.path && file.sha === change.sha &&
      (file.status === "modified" || file.status === "added")))) {
      invalid("registry_branch_conflict", "The existing Registry branch contains unexpected file changes.", 409);
    }
  }

  async function existingPull() {
    const query = new URLSearchParams({ state: "all", head: `${target.owner}:${branch}`, base: baseBranch, per_page: "10" });
    const candidates = await githubJson<GitHubPull[]>(`${path}/pulls?${query}`, { token }, options);
    if (!Array.isArray(candidates)) invalid("registry_pr", "GitHub returned an invalid Registry PR list.", 502);
    if (candidates.length > 1) invalid("registry_pr_conflict", "Multiple Registry PRs match this submission.", 409);
    return candidates[0];
  }

  async function checkedPull(pull: GitHubPull, expectedHead?: string): Promise<RegistryPullRequest> {
    const prNumber = pull.number;
    const head = pull.head?.sha;
    if (typeof prNumber !== "number" || !Number.isSafeInteger(prNumber) || prNumber <= 0 ||
      pull.head?.ref !== branch || !sameRepository(pull.head.repo?.full_name) ||
      pull.base?.ref !== baseBranch || !sameRepository(pull.base.repo?.full_name) || pull.body !== prBody ||
      typeof head !== "string" || head.length !== 40 || !GIT_SHA.test(head) || (expectedHead !== undefined && expectedHead !== head) ||
      (pull.state !== "open" && pull.state !== "closed")) {
      invalid("registry_pr_conflict", "The existing Registry PR differs from the reviewed proposal.", 409);
    }
    const prUrl = `https://github.com/${target.owner}/${target.repository}/pull/${prNumber}`;
    if (typeof pull.html_url !== "string" || pull.html_url.toLowerCase() !== prUrl.toLowerCase()) {
      invalid("registry_pr", "GitHub returned an unexpected Registry PR address.", 502);
    }
    if (expectedHead === undefined) await checkedCommit(head);
    const state = pull.state === "open" ? "open" : pull.merged === true || typeof pull.merged_at === "string" ? "merged" : "closed";
    return { branch, baseSha, headSha: head, prNumber, prUrl, state };
  }

  const existing = await existingPull();
  if (existing) return checkedPull(existing);
  if (await registryHead(context) !== baseSha) invalid("registry_base_changed", "The Registry base changed after review. Refresh and review the submission again.", 409);

  let head = await getGitHubCommitRef(path, ref, token, options);
  if (head) await checkedCommit(head);
  if (input.beforeWrite) await input.beforeWrite();
  if (await registryHead(context) !== baseSha) invalid("registry_base_changed", "The Registry base changed during publication. Refresh and review the submission again.", 409);

  if (!head) {
    const base = await githubJson<{ sha?: unknown; tree?: { sha?: unknown } }>(`${path}/git/commits/${baseSha}`, { token }, options);
    if (base?.sha !== baseSha) invalid("registry_base", "GitHub did not return the reviewed commit.", 502);
    const baseTree = checked(base.tree?.sha, GIT_SHA, "Registry base tree", 502);
    const tree = await githubJson<{ sha?: unknown }>(`${path}/git/trees`, { method: "POST", token,
      body: { base_tree: baseTree, tree: changes.map((change) => ({ path: change.path, content: change.contents, mode: "100644", type: "blob" })) },
    }, options);
    const treeSha = checked(tree?.sha, GIT_SHA, "new Registry tree", 502);
    const commit = await githubJson<{ sha?: unknown }>(`${path}/git/commits`, {
      method: "POST", token, body: { message: marker, tree: treeSha, parents: [baseSha] },
    }, options);
    head = checked(commit?.sha, GIT_SHA, "new Registry commit", 502);
    try {
      const created = await githubJson<{ ref?: unknown; object?: { sha?: unknown } }>(`${path}/git/refs`, {
        method: "POST", token, body: { ref: `refs/${ref}`, sha: head },
      }, options);
      if (created?.ref !== `refs/${ref}` || created.object?.sha !== head) invalid("registry_branch", "GitHub returned an unexpected Registry branch.", 502);
    } catch (error) {
      if (!isUpstream(error, 409, 422)) throw error;
      const concurrent = await getGitHubCommitRef(path, ref, token, options);
      if (!concurrent) throw error;
      await checkedCommit(concurrent);
      head = concurrent;
    }
  }

  try {
    const created = await githubJson<GitHubPull>(`${path}/pulls`, {
      method: "POST", token, body: { title: input.title, head: branch, base: baseBranch, body: prBody, maintainer_can_modify: false },
    }, options);
    return await checkedPull(created, head);
  } catch (error) {
    if (!isUpstream(error, 409, 422)) throw error;
    const concurrent = await existingPull();
    if (!concurrent) throw error;
    return checkedPull(concurrent);
  }
}
