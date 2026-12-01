import {
  base64Url, encoder, fromBase64, githubJson, invalid, isRecord, now, numericId, repositoryName,
  type GitHubAppConfig, type GitHubAutomationOptions,
} from "./client";

const RSA_ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
// PKCS#8 PrivateKeyInfo version and rsaEncryption algorithm identifier.
const RSA_PRIVATE_KEY_PREFIX = Uint8Array.of(0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a,
  0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00);

function der(tag: number, ...parts: Uint8Array[]) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const length = size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 255];
  const value = new Uint8Array(1 + length.length + size);
  value[0] = tag;
  value.set(length, 1);
  let offset = 1 + length.length;
  for (const part of parts) {
    value.set(part, offset);
    offset += part.length;
  }
  return value;
}

export async function createGitHubAppJwt(
  env: Pick<GitHubAppConfig, "GITHUB_APP_ID" | "GITHUB_APP_PRIVATE_KEY">,
  options: GitHubAutomationOptions = {},
): Promise<string> {
  const applicationId = numericId(env.GITHUB_APP_ID);
  const pem = env.GITHUB_APP_PRIVATE_KEY;
  if (!applicationId || !pem || pem.length > 16_384) {
    invalid("github_app_configuration", "The GitHub App ID or signing key is unavailable.", 503);
  }
  const text = pem.replace(/\\r\\n|\\n/g, "\n").trim();
  const match = /^-----BEGIN (RSA PRIVATE KEY|PRIVATE KEY)-----\s+([a-zA-Z0-9+/=\s]+)-----END \1-----$/.exec(text);
  if (!match) invalid("github_app_configuration", "The GitHub App signing key must be PKCS#1 or PKCS#8 PEM.", 503);
  let key: CryptoKey;
  try {
    const bytes = fromBase64(match[2].replace(/\s/g, ""));
    const pkcs8 = match[1] === "RSA PRIVATE KEY" ? der(0x30, RSA_PRIVATE_KEY_PREFIX, der(0x04, bytes)) : bytes;
    key = await crypto.subtle.importKey("pkcs8", pkcs8, RSA_ALGORITHM, false, ["sign"]);
  } catch {
    invalid("github_app_configuration", "The GitHub App signing key could not be imported.", 503);
  }
  if ((key.algorithm as RsaKeyAlgorithm).modulusLength < 2048) {
    invalid("github_app_configuration", "The GitHub App signing key is shorter than 2048 bits.", 503);
  }
  const timestamp = Math.floor(now(options) / 1000);
  const header = base64Url(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const claims = base64Url(encoder.encode(JSON.stringify({ iss: applicationId, iat: timestamp - 60, exp: timestamp + 540 })));
  const signed = `${header}.${claims}`;
  const signature = new Uint8Array(await crypto.subtle.sign(RSA_ALGORITHM.name, key, encoder.encode(signed)));
  return `${signed}.${base64Url(signature)}`;
}

export type GitHubInstallationCapability = "registry-read" | "registry-publish" | "asset-publish" | "asset-policy-read" | "staging" | "submission-validation";

const permissions = {
  "registry-read": { contents: "read" },
  "registry-publish": { contents: "write", pull_requests: "write" },
  "asset-publish": { contents: "write" },
  "asset-policy-read": { administration: "read" },
  staging: { contents: "write" },
  "submission-validation": { actions: "write" },
} as const;

export const DEFAULT_COMMUNITY_REPOSITORY = "NCLR-ModCommunity";
export const DEFAULT_STAGING_REPOSITORY = "NCLR-ModStaging";

/** The bearer is for internal use during this operation. It must never cross an HTTP response or be persisted. */
export async function createGitHubInstallationToken(
  env: GitHubAppConfig,
  scope: { capability: GitHubInstallationCapability; communityRepository?: string },
  options: GitHubAutomationOptions = {},
): Promise<{ token: string; expiresAt: string }> {
  const installationId = numericId(env.GITHUB_INSTALLATION_ID);
  const permission = permissions[scope.capability];
  if (!installationId || !permission) invalid("github_app_configuration", "The GitHub App installation or scope is unavailable.", 503);
  const repoName = scope.capability.startsWith("registry-") ? env.GITHUB_REGISTRY_REPO :
    scope.capability.startsWith("asset-") ? env.GITHUB_ASSETS_REPO :
      scope.capability === "staging" ? env.GITHUB_STAGING_REPO ?? DEFAULT_STAGING_REPOSITORY :
        scope.communityRepository ?? env.GITHUB_COMMUNITY_REPO ?? DEFAULT_COMMUNITY_REPOSITORY;
  const { owner, repository } = repositoryName(env.GITHUB_ORG, repoName, 503);
  const jwt = await createGitHubAppJwt(env, options);
  const response = await githubJson<{
    token?: unknown; expires_at?: unknown; repositories?: unknown; permissions?: unknown;
  }>(`/app/installations/${installationId}/access_tokens`, {
    method: "POST", token: jwt, body: { repositories: [repository], permissions: permission },
  }, options);
  if (!isRecord(response)) invalid("github_app_scope", "GitHub did not return a usable scoped installation token.", 502);
  const currentTime = now(options);
  const expires = typeof response.expires_at === "string" ? Date.parse(response.expires_at) : NaN;
  if (typeof response.token !== "string" || !/^[a-zA-Z0-9_.-]{1,4096}$/.test(response.token) ||
    !(expires > currentTime && expires <= currentTime + 3_660_000) || !isRecord(response.permissions)) {
    invalid("github_app_scope", "GitHub did not return a usable scoped installation token.", 502);
  }
  const permitted: Record<string, string> = { metadata: "read", ...permission };
  const grants = response.permissions;
  if (Object.entries(permission).some(([name, level]) => grants[name] !== level) ||
    Object.entries(grants).some(([name, level]) => permitted[name] === undefined || permitted[name] !== level)) {
    invalid("github_app_scope", "The GitHub installation token permissions differ from the requested scope.", 502);
  }
  // GitHub can omit the repository list. When it returns the list, check the full name as well as the count.
  if (response.repositories !== undefined && (!Array.isArray(response.repositories) || response.repositories.length !== 1 ||
    String(response.repositories[0]?.full_name).toLowerCase() !== `${owner}/${repository}`.toLowerCase())) {
    invalid("github_app_scope", "The GitHub installation token did not match the target repository.", 502);
  }
  return { token: response.token, expiresAt: new Date(expires).toISOString() };
}
