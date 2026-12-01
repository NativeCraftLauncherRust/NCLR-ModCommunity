import { z } from "zod";
import { DEFAULT_COMMUNITY_REPOSITORY, createGitHubInstallationToken } from "./app";
import {
  GIT_SHA, INTERNAL_ID, MAX_HMOD_BYTES, REGISTRY_VERSION, SHA256, SUBMISSION_ID, checked, decodeBase64Url,
  dispose, encoder, githubJson, invalid, isRecord, now, numericId, parseJson, readBoundedBytes, repoPath,
  repositoryName, withGitHubDeadline, type GitHubAppConfig, type GitHubAutomationOptions,
} from "./client";
import { VALIDATION_WORKFLOW } from "./webhook";

export const VALIDATION_AUDIENCE = "nclr-mod-submission-validation";
const VALIDATION_ID = /^[0-9a-f]{32,64}$/;
const GITHUB_OIDC = "https://token.actions.githubusercontent.com";
const BRANCH = "main";

const side = z.enum(["client", "server", "both"]);
const hash = z.string().regex(/^[a-f0-9]{128}(?![\s\S])/);
const internalId = z.string().regex(INTERNAL_ID).refine((value) => value === value.trim());
const packageRule = z.object({ internalId, version: z.string().min(1).max(128), side }).strict();
const success = z.object({
  ok: z.literal(true),
  size: z.number().int().min(22).max(MAX_HMOD_BYTES),
  sha256: z.string().regex(SHA256).length(64),
  manifest: z.object({
    id: internalId,
    name: z.string().min(1).max(120),
    version: z.string().regex(REGISTRY_VERSION).refine((value) => value === value.trim()),
    api: z.literal("0.2"),
    side,
    authors: z.array(z.string().min(1).max(120)).max(32),
    description: z.string().max(24000),
    license: z.string().max(200),
    capabilities: z.array(z.literal("registries")).max(1),
    wasm: z.object({ sha512: hash, toolchain: z.string().min(1).max(240), builtWith: z.string().min(1).max(200).optional(),
      memoryMiB: z.number().int().min(1).max(4096).optional(), linked: z.record(internalId, hash).optional() }).strict(),
    dependencies: z.array(packageRule.extend({ kind: z.enum(["required", "optional"]) })).max(64),
    conflicts: z.array(packageRule.extend({ kind: z.enum(["incompatible", "discouraged"]) })).max(128),
  }).strict(),
}).strict();
const result = z.discriminatedUnion("ok", [success, z.object({ ok: z.literal(false), reason: z.string().min(1).max(300) }).strict()]);

export type PackageValidationSuccess = z.infer<typeof success>;
export type PackageValidationResult = z.infer<typeof result>;

export function parseSubmissionValidationResult(input: unknown): PackageValidationResult {
  const parsed = result.safeParse(input);
  if (!parsed.success) invalid("validation_result", "The isolated package validation result is invalid.");
  if (parsed.data.ok && Object.keys(parsed.data.manifest.wasm.linked ?? {}).length > 64) {
    invalid("validation_result", "The isolated package validation result has too many linked modules.");
  }
  return parsed.data;
}

export function createValidationId() {
  return crypto.randomUUID().replace(/-/g, "");
}

function communityRepo(env: GitHubAppConfig) {
  return repositoryName(env.GITHUB_ORG, env.GITHUB_COMMUNITY_REPO ?? DEFAULT_COMMUNITY_REPOSITORY, 503);
}

/** Create the attempt in the database first. Bind this returned run ID before serving private bytes. */
export async function dispatchSubmissionValidation(
  env: GitHubAppConfig,
  input: { submissionId: string; validationId: string },
  options: GitHubAutomationOptions = {},
): Promise<{ runId: string }> {
  const submissionId = checked(input.submissionId, SUBMISSION_ID, "submission ID");
  const validationId = checked(input.validationId, VALIDATION_ID, "validation attempt ID");
  const repo = communityRepo(env);
  if (!numericId(env.GITHUB_COMMUNITY_REPO_ID)) invalid("validation_configuration", "The stable Community repository ID is unavailable.", 503);
  const { token } = await createGitHubInstallationToken(env, { capability: "submission-validation" }, options);
  const dispatch = await githubJson<{ workflow_run_id?: unknown }>(`${repoPath(repo)}/actions/workflows/${VALIDATION_WORKFLOW}/dispatches`,
    { method: "POST", token, body: { ref: BRANCH, return_run_details: true, inputs: { submission_id: submissionId, validation_id: validationId } } }, options);
  const runId = numericId(dispatch?.workflow_run_id);
  if (!runId) invalid("validation_dispatch", "GitHub did not return the validation run identity.", 502);
  return { runId };
}

export interface ValidationWorkflowIdentity {
  repositoryId: string;
  runId: string;
  runAttempt: string;
  workflowSha: string;
  actorGithubId: string;
}

/** Authenticate the workflow itself. The route also has to match runId, attempt and URL IDs against server-owned state. */
export async function verifyValidationWorkflowRequest(
  env: GitHubAppConfig,
  request: Request,
  options: GitHubAutomationOptions = {},
): Promise<ValidationWorkflowIdentity> {
  const repositoryId = numericId(env.GITHUB_COMMUNITY_REPO_ID);
  const repo = communityRepo(env);
  if (!repositoryId) invalid("validation_configuration", "The stable Community repository ID is unavailable.", 503);
  const authorize = request.headers.get("authorization");
  const deny = (): never => invalid("validation_identity", "A valid bound GitHub validation workflow identity is required.", 401);
  if (!authorize || !authorize.startsWith("Bearer ") || authorize.length > 8192) return deny();
  const parts = authorize.slice(7).split(".");
  if (parts.length !== 3) return deny();
  let header: unknown;
  let claims: unknown;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    header = parseJson(decodeBase64Url(parts[0]));
    claims = parseJson(decodeBase64Url(parts[1]));
    signature = decodeBase64Url(parts[2]);
  } catch { return deny(); }
  if (!isRecord(header) || header.alg !== "RS256" || typeof header.kid !== "string" || !/^[a-zA-Z0-9_+=./-]{1,128}$/.test(header.kid) ||
    header.crit !== undefined || header.jku !== undefined || header.x5u !== undefined || !isRecord(claims)) return deny();
  const keyId = header.kid;
  const runId = numericId(claims.run_id);
  const runAttempt = numericId(claims.run_attempt);
  const actorGithubId = numericId(claims.actor_id);
  const workflowSha = claims.workflow_sha;
  const repoFullName = `${repo.owner}/${repo.repository}`.toLowerCase();
  const workflowRef = `${repoFullName}/.github/workflows/${VALIDATION_WORKFLOW}@refs/heads/${BRANCH}`;
  const time = Math.floor(now(options) / 1000);
  const issued = claims.iat;
  const expires = claims.exp;
  const notBefore = claims.nbf;
  if (claims.iss !== GITHUB_OIDC || claims.aud !== VALIDATION_AUDIENCE || numericId(claims.repository_id) !== repositoryId ||
    typeof claims.repository !== "string" || claims.repository.toLowerCase() !== repoFullName || claims.event_name !== "workflow_dispatch" ||
    claims.runner_environment !== "github-hosted" || claims.ref !== `refs/heads/${BRANCH}` ||
    typeof claims.workflow_ref !== "string" || claims.workflow_ref.toLowerCase() !== workflowRef ||
    (claims.job_workflow_ref !== undefined && (typeof claims.job_workflow_ref !== "string" || claims.job_workflow_ref.toLowerCase() !== workflowRef)) ||
    typeof workflowSha !== "string" || workflowSha.length !== 40 || !GIT_SHA.test(workflowSha) || claims.sha !== workflowSha ||
    !runId || !runAttempt || !actorGithubId ||
    typeof issued !== "number" || !Number.isSafeInteger(issued) || issued > time + 30 ||
    typeof expires !== "number" || !Number.isSafeInteger(expires) || expires <= time || expires - issued <= 0 || expires - issued > 600 ||
    typeof notBefore !== "number" || !Number.isSafeInteger(notBefore) || notBefore > time + 30 || notBefore >= expires) return deny();

  const jwks = await withGitHubDeadline(5000, async (signal) => {
    const response = await (options.fetch ?? fetch)(`${GITHUB_OIDC}/.well-known/jwks`, {
      headers: { Accept: "application/json", "Accept-Encoding": "identity" }, redirect: "manual", signal,
    });
    if (response.status !== 200) {
      await dispose(response.body);
      invalid("validation_provider", "GitHub Actions signing keys are unavailable.", 503);
    }
    return parseJson(await readBoundedBytes(response, 128 * 1024, { signal, tooLargeStatus: 502 }));
  });
  if (!isRecord(jwks) || !Array.isArray(jwks.keys)) invalid("validation_provider", "GitHub Actions returned invalid signing keys.", 503);
  const keys = jwks.keys.filter((key: unknown): key is Record<string, unknown> => isRecord(key) && key.kid === keyId);
  if (keys.length !== 1) return deny();
  const jwk = keys[0];
  if (jwk.kty !== "RSA" || (jwk.use !== undefined && jwk.use !== "sig") || (jwk.alg !== undefined && jwk.alg !== "RS256") ||
    typeof jwk.n !== "string" || typeof jwk.e !== "string") return deny();
  try {
    const key = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    if ((key.algorithm as RsaKeyAlgorithm).modulusLength < 2048 ||
      !await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, encoder.encode(`${parts[0]}.${parts[1]}`))) return deny();
  } catch { return deny(); }
  return { repositoryId, runId, runAttempt, workflowSha, actorGithubId };
}
