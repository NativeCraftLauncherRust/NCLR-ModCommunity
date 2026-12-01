import { DEFAULT_COMMUNITY_REPOSITORY } from "./app";
import {
  GIT_SHA, SUBMISSION_ID, configuredRepo, encoder, gitComponent, invalid, isRecord, numericId, parseJson,
  readBoundedBytes, repositoryName, sha256, type GitHubAppConfig, type GitHubAutomationOptions,
} from "./client";

export const SUBMISSION_BRANCH_PREFIX = "community/";
export const VALIDATION_WORKFLOW = "validate-submission.yml";
const DELIVERY_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const BODY_LIMIT = 768 * 1024;

type RegistryPullAction = "opened" | "reopened" | "synchronize" | "closed";
type ValidationConclusion = "success" | "failure" | "cancelled" | "timed_out" | "action_required" | "neutral" | "skipped" | "stale" | "startup_failure";

export type GitHubWebhookEvent =
  | { kind: "registry-pr"; submissionId: string; number: number; headSha: string; baseBranch: string; action: RegistryPullAction;
      merged: boolean; mergeCommitSha?: string }
  | { kind: "registry-index-push"; headSha: string; ref: string }
  | { kind: "validation-completed"; runId: string; runAttempt: string; headSha: string; conclusion: ValidationConclusion };

export interface VerifiedGitHubDelivery {
  deliveryId: string;
  /** Also deduplicate this signed-body digest because identifier and event headers are not part of the HMAC. */
  bodySha256: string;
  event: GitHubWebhookEvent;
}

export interface GitHubWebhookHooks {
  /** Atomically record both deduplication keys and apply the event or enqueue it durably. A failure must be retryable. */
  commit(delivery: VerifiedGitHubDelivery): Promise<"processed" | "duplicate">;
}

type GitHubWebhookResult = { status: "ignored" } | { status: "processed" | "duplicate"; delivery: VerifiedGitHubDelivery };

function sha(value: unknown): string | undefined {
  return typeof value === "string" && value === value.trim() && GIT_SHA.test(value) && !/^0+$/.test(value) ? value : undefined;
}

function matchesRepo(value: unknown, target: { owner: string; repository: string }, id?: string) {
  return isRecord(value) && typeof value.full_name === "string" &&
    value.full_name.toLowerCase() === `${target.owner}/${target.repository}`.toLowerCase() &&
    (id === undefined || numericId(value.id) === id);
}

function pullRequestEvent(payload: Record<string, unknown>, repo: { owner: string; repository: string }, branch: string): GitHubWebhookEvent | null {
  const actions: readonly string[] = ["opened", "reopened", "synchronize", "closed"];
  const action = payload.action;
  const pull = payload.pull_request;
  if (typeof action !== "string" || !actions.includes(action) || !isRecord(pull) || !isRecord(pull.head) || !isRecord(pull.base) ||
    !matchesRepo(pull.head.repo, repo) || !matchesRepo(pull.base.repo, repo) || pull.base.ref !== branch ||
    typeof pull.head.ref !== "string" || !pull.head.ref.startsWith(SUBMISSION_BRANCH_PREFIX)) return null;

  const submissionId = pull.head.ref.slice(SUBMISSION_BRANCH_PREFIX.length);
  const number = payload.number;
  const headSha = sha(pull.head.sha);
  if (submissionId !== submissionId.trim() || !SUBMISSION_ID.test(submissionId) || !headSha ||
    typeof number !== "number" || !Number.isSafeInteger(number) || number <= 0 || pull.number !== number) return null;

  const merged = action === "closed" && pull.merged === true;
  const mergeCommitSha = merged ? sha(pull.merge_commit_sha) : undefined;
  if (merged && !mergeCommitSha) return null;
  return { kind: "registry-pr", action: action as RegistryPullAction, number, submissionId, headSha, baseBranch: branch, merged,
    ...(mergeCommitSha ? { mergeCommitSha } : {}) };
}

function validationEvent(payload: Record<string, unknown>, repo: { owner: string; repository: string }, repoId?: string): GitHubWebhookEvent | null {
  const run = payload.workflow_run;
  if (payload.action !== "completed" || !isRecord(run) || !matchesRepo(run.head_repository, repo, repoId) ||
    run.event !== "workflow_dispatch" || (run.path !== `.github/workflows/${VALIDATION_WORKFLOW}` &&
      run.path !== `.github/workflows/${VALIDATION_WORKFLOW}@refs/heads/main`) || run.head_branch !== "main") return null;
  const runId = numericId(run.id);
  const runAttempt = numericId(run.run_attempt);
  const headSha = sha(run.head_sha);
  const conclusions: readonly string[] = ["success", "failure", "cancelled", "timed_out", "action_required", "neutral", "skipped", "stale", "startup_failure"];
  if (!runId || !runAttempt || !headSha || typeof run.conclusion !== "string" || !conclusions.includes(run.conclusion)) return null;
  return { kind: "validation-completed", runId, runAttempt, headSha, conclusion: run.conclusion as ValidationConclusion };
}

export async function verifyGitHubWebhook(
  env: GitHubAppConfig,
  request: Request,
  options: GitHubAutomationOptions = {},
): Promise<VerifiedGitHubDelivery | null> {
  const secret = env.GITHUB_WEBHOOK_SECRET;
  if (!secret || secret.length > 1024) invalid("webhook_configuration", "GitHub webhook verification is unavailable.", 503);
  const signature = request.headers.get("x-hub-signature-256");
  const deliveryId = request.headers.get("x-github-delivery");
  const headerEvent = request.headers.get("x-github-event");
  if (request.method !== "POST") invalid("webhook_method", "GitHub webhooks use POST.", 405);
  if (!signature || signature.length !== 71 || !/^sha256=[0-9a-f]{64}$/.test(signature)) {
    invalid("webhook_signature", "A valid GitHub webhook signature is required.", 401);
  }
  if (!deliveryId || deliveryId.length !== 36 || !DELIVERY_ID.test(deliveryId) || !headerEvent ||
    !/^[a-z_]{1,64}$/.test(headerEvent) || headerEvent !== headerEvent.trim()) {
    invalid("webhook_headers", "The GitHub delivery headers are invalid.", 400);
  }
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json" || request.headers.has("content-encoding")) {
    invalid("webhook_content_type", "Use an unencoded application/json GitHub webhook.", 415);
  }
  const signal = AbortSignal.timeout(5000);
  let body: Uint8Array<ArrayBuffer>;
  try {
    body = await readBoundedBytes(request, BODY_LIMIT, { signal });
  } catch (error) {
    if (signal.aborted) invalid("webhook_timeout", "The GitHub webhook body was not received in time.", 408);
    throw error;
  }
  const signatureBytes = new Uint8Array(32);
  for (let index = 0; index < signatureBytes.length; index++) signatureBytes[index] = Number.parseInt(signature.slice(7 + index * 2, 9 + index * 2), 16);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  if (!await crypto.subtle.verify("HMAC", key, signatureBytes, body)) {
    invalid("webhook_signature", "The GitHub webhook signature does not match the request body.", 401);
  }
  let parsed: unknown;
  try { parsed = parseJson(body); } catch { return invalid("webhook_json", "The GitHub webhook body is invalid JSON.", 400); }
  if (!isRecord(parsed)) invalid("webhook_json", "The GitHub webhook body must be a JSON object.", 400);
  if (!["pull_request", "push", "workflow_run"].includes(headerEvent)) return null;
  const installationId = numericId(env.GITHUB_INSTALLATION_ID);
  if (!installationId) invalid("webhook_configuration", "The GitHub App installation identity is unavailable.", 503);
  if (!isRecord(parsed.installation) || numericId(parsed.installation.id) !== installationId) return null;

  let event: GitHubWebhookEvent | null = null;
  if (headerEvent === "workflow_run") {
    const repo = repositoryName(env.GITHUB_ORG, env.GITHUB_COMMUNITY_REPO ?? DEFAULT_COMMUNITY_REPOSITORY, 503);
    const repoId = numericId(env.GITHUB_COMMUNITY_REPO_ID);
    if (matchesRepo(parsed.repository, repo, repoId)) event = validationEvent(parsed, repo, repoId);
  } else {
    const repo = configuredRepo(env, "registry");
    if (!matchesRepo(parsed.repository, repo)) return null;
    if (headerEvent === "pull_request") {
      event = pullRequestEvent(parsed, repo, gitComponent(options.registryBranch ?? "main", "Registry branch", 503));
    } else {
      const ref = `refs/heads/${gitComponent(options.indexBranch ?? "index", "Registry index branch", 503)}`;
      const headSha = sha(parsed.after);
      if (parsed.ref === ref && parsed.deleted === false && headSha) event = { kind: "registry-index-push", ref, headSha };
    }
  }
  if (!event) return null;
  return { deliveryId: deliveryId.toLowerCase(), bodySha256: await sha256(body), event };
}

export async function processGitHubWebhook(env: GitHubAppConfig, request: Request, hooks: GitHubWebhookHooks, options: GitHubAutomationOptions = {}): Promise<GitHubWebhookResult> {
  const delivery = await verifyGitHubWebhook(env, request, options);
  if (!delivery) return { status: "ignored" };
  return { status: await hooks.commit(delivery), delivery };
}
