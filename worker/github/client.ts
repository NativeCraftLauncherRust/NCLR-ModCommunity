const API_ORIGIN = "https://api.github.com";
const UPLOAD_ORIGIN = "https://uploads.github.com";
const API_VERSION = "2026-03-10";
const JSON_LIMIT = 2 * 1024 * 1024;

export const MAX_HMOD_BYTES = 32 * 1024 * 1024;
export const SHA256 = /^[a-f0-9]{64}$/;
export const GIT_SHA = /^[a-f0-9]{40}$/;
export const PROJECT_ID = /^(?=.{1,64}$)[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
export const INTERNAL_ID = /^[a-z0-9_]{1,64}$/;
export const REGISTRY_VERSION = /^(?=.{1,96}$)(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
export const SUBMISSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;
export const GIT_COMPONENT = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,191}$/;
export const HMOD_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,114}\.hmod$/;
export const encoder = new TextEncoder();

export interface GitHubAutomationOptions {
  fetch?: typeof fetch;
  /** Milliseconds since the Unix epoch. */
  now?: () => number;
  registryBranch?: string;
  indexBranch?: string;
}

export interface GitHubRepositoryConfig {
  GITHUB_ORG?: string;
  GITHUB_REGISTRY_REPO?: string;
  GITHUB_ASSETS_REPO?: string;
  GITHUB_STAGING_REPO?: string;
  GITHUB_COMMUNITY_REPO?: string;
  GITHUB_COMMUNITY_REPO_ID?: string;
}

export interface GitHubAppConfig extends GitHubRepositoryConfig {
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_INSTALLATION_ID?: string;
  GITHUB_WEBHOOK_SECRET?: string;
}

export class GitHubAutomationError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly upstreamStatus?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "GitHubAutomationError";
  }

  get retryable() {
    return this.status >= 500 || this.status === 429 || this.retryAfterSeconds !== undefined;
  }
}

export function invalid(code: string, message: string, status = 422): never {
  throw new GitHubAutomationError(code, message, status);
}

export function isRecord(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input);
}

export function numericId(input: unknown): string | undefined {
  if (typeof input === "number" && Number.isSafeInteger(input) && input > 0) return String(input);
  if (typeof input === "string" && input === input.trim() && /^[1-9][0-9]{0,19}$/.test(input)) return input;
}

export function checked(input: unknown, pattern: RegExp, description: string, status = 422): string {
  if (typeof input !== "string" || input !== input.trim() || !pattern.test(input)) {
    invalid(status === 503 ? "github_configuration" : "github_input", `Invalid ${description}.`, status);
  }
  return input;
}

export function gitComponent(input: unknown, description: string, status = 422): string {
  const value = checked(input, GIT_COMPONENT, description, status);
  if (value.includes("..") || value.endsWith(".") || value.endsWith(".lock")) {
    invalid(status === 503 ? "github_configuration" : "github_input", `Invalid ${description}.`, status);
  }
  return value;
}

export function repositoryName(owner: unknown, repository: unknown, status = 422) {
  return {
    owner: checked(owner, /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/, "GitHub owner", status),
    repository: checked(repository, /^(?!\.{1,2}$)[a-zA-Z0-9._-]{1,100}$/, "GitHub repository", status),
  };
}

export function repoPath(repo: { owner: string; repository: string }): string;
export function repoPath(owner: string, repository: string): string;
export function repoPath(target: string | { owner: string; repository: string }, name?: string): string {
  const { owner, repository } = typeof target === "string" ? repositoryName(target, name) : target;
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`;
}

export function configuredRepo(env: GitHubRepositoryConfig, kind: "registry" | "assets") {
  return repositoryName(env.GITHUB_ORG, kind === "registry" ? env.GITHUB_REGISTRY_REPO : env.GITHUB_ASSETS_REPO, 503);
}

export function now(options: GitHubAutomationOptions) {
  return options.now ? options.now() : Date.now();
}

export function toBase64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export function fromBase64(encoded: string) {
  return Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
}

export function base64Url(bytes: Uint8Array) {
  return toBase64(bytes).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function decodeBase64Url(encoded: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(encoded) || encoded.length % 4 === 1) throw new Error("Invalid base64url");
  const bytes = fromBase64(encoded.replace(/-/g, "+").replace(/_/g, "/"));
  if (base64Url(bytes) !== encoded) throw new Error("Invalid base64url encoding");
  return bytes;
}

export function hex(bytes: Uint8Array) {
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

/** Copy only when a view is backed by a SharedArrayBuffer. */
export function bufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return Uint8Array.from(bytes);
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bufferSource(bytes))));
}

export async function dispose(body: ReadableStream<Uint8Array> | null) {
  if (body) void body.cancel().catch(() => undefined);
}

export async function readBoundedBytes(
  message: { headers: Headers; body: ReadableStream<Uint8Array> | null },
  limit: number,
  options: { expected?: number; signal?: AbortSignal; tooLargeStatus?: number } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const encoding = message.headers.get("content-encoding");
  const declared = !encoding || encoding.toLowerCase() === "identity" ? message.headers.get("content-length") : null;
  const rejectSize = () => invalid("body_too_large", "The file or response exceeds its size limit.", options.tooLargeStatus ?? 413);
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    await dispose(message.body);
    rejectSize();
  }
  if (options.expected !== undefined && declared !== null && Number(declared) !== options.expected) {
    await dispose(message.body);
    invalid("file_size_mismatch", "The file size differs from the recorded size.");
  }
  if (!message.body) {
    if (options.expected) invalid("file_size_mismatch", "The file is empty.");
    return new Uint8Array();
  }
  const reader = message.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  options.signal?.addEventListener("abort", cancel, { once: true });
  const knownSize = options.expected ?? (declared === null ? undefined : Number(declared));
  const output = knownSize === undefined ? undefined : new Uint8Array(knownSize);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let completed = false;
  try {
    options.signal?.throwIfAborted();
    for (;;) {
      const { value, done } = await reader.read();
      options.signal?.throwIfAborted();
      if (done) break;
      if (size + value.byteLength > limit) rejectSize();
      if (output && size + value.byteLength > output.length) {
        invalid("file_size_mismatch", "The response exceeded its declared size.");
      }
      if (output) output.set(value, size);
      else chunks.push(value);
      size += value.byteLength;
    }
    completed = true;
    if (output) {
      if (size !== output.length) invalid("file_size_mismatch", "The response was shorter than its declared size.");
      return output;
    }
    const combined = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return combined;
  } finally {
    options.signal?.removeEventListener("abort", cancel);
    if (!completed) cancel();
    reader.releaseLock();
  }
}

export function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export function upstreamError(response: Response, currentTime: number): GitHubAutomationError {
  const status = response.status;
  const retryHeader = response.headers.get("retry-after");
  const rateLimited = status === 429 || (status === 403 &&
    (retryHeader !== null || response.headers.get("x-ratelimit-remaining") === "0"));
  if (rateLimited) {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const retry = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : NaN;
    const retryDate = retryHeader ? Math.ceil((Date.parse(retryHeader) - currentTime) / 1000) : NaN;
    const seconds = Number.isFinite(retry) ? retry : Number.isFinite(retryDate) ? retryDate :
      reset * 1000 > currentTime ? Math.ceil(reset - currentTime / 1000) : 60;
    return new GitHubAutomationError("github_rate_limit", "GitHub temporarily limited requests.", 429, status, Math.max(1, Math.min(3600, seconds)));
  }
  const publicStatus = [404, 409, 422].includes(status) ? status : status >= 500 ? 503 : 502;
  return new GitHubAutomationError("github_http", `GitHub returned HTTP ${status}.`, publicStatus, status);
}

export function isUpstream(error: unknown, ...statuses: number[]) {
  return error instanceof GitHubAutomationError && error.upstreamStatus !== undefined && statuses.includes(error.upstreamStatus);
}

export async function withGitHubDeadline<T>(timeout: number, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await action(controller.signal);
  } catch (error) {
    if (error instanceof GitHubAutomationError) throw error;
    if (controller.signal.aborted) invalid("github_timeout", "GitHub did not respond within the request deadline.", 504);
    invalid("github_network", "The GitHub request could not be completed.", 503);
  } finally {
    clearTimeout(timer);
  }
}

export interface JsonRequest {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  token?: string;
  body?: unknown;
  upload?: Uint8Array;
  /** Only a code-generated uploads.github.com release asset path may use this flag. */
  assetUpload?: boolean;
}

export async function githubJson<T>(path: string, request: JsonRequest, options: GitHubAutomationOptions): Promise<T> {
  const origin = request.assetUpload ? UPLOAD_ORIGIN : API_ORIGIN;
  const url = new URL(path, origin);
  if (!path.startsWith("/") || url.origin !== origin || url.hash || url.username || url.password ||
    (request.assetUpload && !/^\/repos\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+\/releases\/[1-9][0-9]*\/assets$/.test(url.pathname))) {
    invalid("github_configuration", "An invalid GitHub API endpoint was configured.", 503);
  }
  const headers = new Headers({ Accept: "application/vnd.github+json", "X-GitHub-Api-Version": API_VERSION, "User-Agent": "NCLR-ModCommunity/1", "Accept-Encoding": "identity" });
  if (request.token !== undefined) {
    if (request.token !== request.token.trim() || !/^[a-zA-Z0-9_.-]{1,4096}$/.test(request.token)) invalid("github_token", "Invalid GitHub credential.", 401);
    headers.set("Authorization", `Bearer ${request.token}`);
  }
  let body: BodyInit | undefined;
  if (request.upload) {
    headers.set("Content-Type", "application/zip");
    body = bufferSource(request.upload);
  } else if (request.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(request.body);
  }
  return withGitHubDeadline(request.assetUpload ? 20_000 : 8_000, async (signal) => {
    const response = await (options.fetch ?? fetch)(url, { method: request.method ?? "GET", headers, body, signal, redirect: "manual" });
    if (!response.ok) {
      await dispose(response.body);
      throw upstreamError(response, now(options));
    }
    if (response.status === 204) return undefined as T;
    const data = await readBoundedBytes(response, JSON_LIMIT, { signal, tooLargeStatus: 502 });
    try {
      return parseJson(data) as T;
    } catch {
      invalid("github_response", "GitHub returned an invalid JSON response.", 502);
    }
  });
}

export async function optionalGitHubJson<T>(path: string, request: JsonRequest, options: GitHubAutomationOptions): Promise<T | null> {
  try {
    return await githubJson<T>(path, request, options);
  } catch (error) {
    if (isUpstream(error, 404)) return null;
    throw error;
  }
}

export async function getGitHubCommitRef(path: string, ref: string, token: string | undefined, options: GitHubAutomationOptions) {
  const encoded = ref.split("/").map(encodeURIComponent).join("/");
  const result = await optionalGitHubJson<{ ref?: unknown; object?: { type?: unknown; sha?: unknown } }>(
    `${path}/git/ref/${encoded}`, { token }, options,
  );
  if (!result) return null;
  if (result.ref !== `refs/${ref}` || result.object?.type !== "commit") {
    invalid("github_ref", "GitHub returned a different Git reference or object type.", 502);
  }
  return checked(result.object.sha, GIT_SHA, "GitHub commit SHA", 502);
}
