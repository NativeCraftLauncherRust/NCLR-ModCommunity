import { generateKeyPairSync } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createGitHubAppJwt, createGitHubInstallationToken } from "./app";
import { base64Url, decodeBase64Url, encoder, hex, sha256, type GitHubAppConfig } from "./client";
import { parseGitHubReleaseAddress, reverifyRepositoryRelease, verifyRepositoryRelease } from "./releases";
import { createValidationId, dispatchSubmissionValidation, VALIDATION_AUDIENCE, verifyValidationWorkflowRequest } from "./validation";
import { processGitHubWebhook, type GitHubWebhookHooks } from "./webhook";

const time = Date.parse("2026-12-02T00:00:00Z");
const now = () => time;
const options = { now };
const sha = "a".repeat(40);
const env: GitHubAppConfig = {
  GITHUB_ORG: "NativeCraftLauncherRust", GITHUB_REGISTRY_REPO: "NCLR-ModRegistry", GITHUB_ASSETS_REPO: "NCLR-ModAssets",
  GITHUB_COMMUNITY_REPO_ID: "222", GITHUB_APP_ID: "300", GITHUB_INSTALLATION_ID: "400", GITHUB_WEBHOOK_SECRET: "test-only-signed-body",
};
const signer = generateKeyPairSync("rsa", { modulusLength: 2048 });
const hmod = Uint8Array.from([0x50, 0x4b, 3, 4, ...Array.from({ length: 35 }, () => 0)]);
let fingerprint: string;

beforeAll(async () => { fingerprint = await sha256(hmod); });

function page(data: unknown, status = 200) { return Response.json(data, { status }); }

describe("GitHub App credentials", () => {
  it.each(["pkcs1", "pkcs8"] as const)("signs a short JWT from %s PEM", async (type) => {
    const pem = signer.privateKey.export({ format: "pem", type });
    const jwt = await createGitHubAppJwt({ ...env, GITHUB_APP_PRIVATE_KEY: pem.replace(/\n/g, "\\n") }, options);
    const [header, claims, signature] = jwt.split(".");
    expect(JSON.parse(new TextDecoder().decode(decodeBase64Url(header)))).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(new TextDecoder().decode(decodeBase64Url(claims)))).toEqual({ iss: "300", iat: time / 1000 - 60, exp: time / 1000 + 540 });
    const key = await crypto.subtle.importKey("jwk", signer.publicKey.export({ format: "jwk" }),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decodeBase64Url(signature), encoder.encode(`${header}.${claims}`))).toBe(true);
  });

  it("scopes a staging token only to private staging Contents and rejects excess grants", async () => {
    const config = { ...env, GITHUB_APP_PRIVATE_KEY: signer.privateKey.export({ format: "pem", type: "pkcs1" }) };
    function fake(excess: boolean) {
      return vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe("https://api.github.com/app/installations/400/access_tokens");
        expect(init?.redirect).toBe("manual");
        expect(new Headers(init?.headers).get("authorization")).toMatch(/^Bearer ey/);
        expect(JSON.parse(String(init?.body))).toEqual({ permissions: { contents: "write" }, repositories: ["NCLR-ModStaging"] });
        return page({ token: "scoped-test-token", expires_at: new Date(time + 3_600_000).toISOString(),
          permissions: { contents: "write", metadata: "read", ...(excess ? { actions: "write" } : {}) },
          repositories: [{ full_name: "NativeCraftLauncherRust/NCLR-ModStaging" }] }, 201);
      });
    }
    await expect(createGitHubInstallationToken(config, { capability: "staging" }, { ...options, fetch: fake(false) }))
      .resolves.toMatchObject({ token: "scoped-test-token" });
    await expect(createGitHubInstallationToken(config, { capability: "staging" }, { ...options, fetch: fake(true) }))
      .rejects.toMatchObject({ code: "github_app_scope" });
  });

  it("reports GitHub rate-limiting without exposing the error body", async () => {
    const config = { ...env, GITHUB_APP_PRIVATE_KEY: signer.privateKey.export({ format: "pem", type: "pkcs8" }) };
    const rateLimited = vi.fn<typeof fetch>(async () => new Response("upstream details", { status: 403, headers: { "retry-after": "123" } }));
    await expect(createGitHubInstallationToken(config, { capability: "registry-read" }, { ...options, fetch: rateLimited }))
      .rejects.toMatchObject({ code: "github_rate_limit", status: 429, retryAfterSeconds: 123 });
  });
});

describe("fixed release assets", () => {
  const url = "https://github.com/example/mod/releases/download/v0.1.0/mod.hmod";
  const cdn = "https://release-assets.githubusercontent.com/github-production-release-asset/70/346bc8e0-e9ad-4ca9-ba77-69c5b00363e9?sig=opaque";
  const repository = { id: 70, name: "mod", full_name: "example/mod", private: false, owner: { id: 30, login: "example", type: "User" } };
  const release = () => ({ id: 80, draft: false, immutable: true, tag_name: "v0.1.0", published_at: new Date(time).toISOString(),
    assets: [{ id: 90, name: "mod.hmod", size: hmod.length, state: "uploaded", browser_download_url: url,
      content_type: "application/zip", digest: `sha256:${fingerprint}` }] });

  function upstream(settings: { redirect?: string; tokenUser?: number; permission?: boolean; assetId?: number; corrupt?: boolean; length?: number } = {}) {
    return vi.fn<typeof fetch>(async (input, init) => {
      const target = new URL(String(input));
      const author = new Headers(init?.headers).get("Authorization");
      expect(init?.redirect).toBe("manual");
      if (target.href === "https://api.github.com/user") {
        expect(author).toBe("Bearer user-token");
        return page({ id: settings.tokenUser ?? 51 });
      }
      if (target.href === "https://api.github.com/repos/example/mod") {
        return page(author === null ? repository : { ...repository, permissions: { push: settings.permission ?? true } });
      }
      expect(author).toBeNull();
      if (target.href === "https://api.github.com/repos/example/mod/releases/tags/v0.1.0") {
        const data = release();
        if (settings.assetId !== undefined) data.assets[0].id = settings.assetId;
        return page(data);
      }
      if (target.href === url) return new Response(null, { status: 302, headers: { location: settings.redirect ?? cdn } });
      if (target.href === cdn) {
        const body = hmod.slice();
        if (settings.corrupt) body[10] = 17;
        return new Response(body, { headers: { "content-type": "application/zip", "content-length": String(settings.length ?? body.length) } });
      }
      throw new Error(`Unexpected fetch ${target.href}`);
    });
  }

  it("authorizes a stable public owner without an OAuth token", async () => {
    const fake = upstream();
    const result = await verifyRepositoryRelease({ actorGithubId: "30", url }, { ...options, fetch: fake });
    expect(result).toMatchObject({ actorGithubId: "30", repositoryId: "70", ownerGithubId: "30", releaseId: "80", assetId: "90",
      url, sha256: fingerprint, permission: "repository-owner" });
    expect(fake).toHaveBeenCalledTimes(4);
  });

  it("requires the matching numeric OAuth identity and explicit write ACL for collaborators", async () => {
    const input = { actorGithubId: 51, userOAuthToken: "user-token", url };
    await expect(verifyRepositoryRelease(input, { ...options, fetch: upstream() })).resolves.toMatchObject({ permission: "repository-write" });
    await expect(verifyRepositoryRelease(input, { ...options, fetch: upstream({ tokenUser: 52 }) })).rejects.toMatchObject({ code: "github_actor", status: 403 });
    await expect(verifyRepositoryRelease(input, { ...options, fetch: upstream({ permission: false }) })).rejects.toMatchObject({ code: "github_repository_acl" });
  });

  it("rejects mutable aliases, unsafe redirects, mismatched repository IDs, sizes, and content hashes", async () => {
    for (const address of [url.replace("/v0.1.0/", "/latest/"), url.replace("/v0.1.0/", "/v0.1.0%2Fother/"), url + "?token=x", url.replace("github.com", "github.com.example.org")]) {
      expect(() => parseGitHubReleaseAddress(address)).toThrow();
    }
    const input = { actorGithubId: 30, url };
    for (const redirect of ["http://127.0.0.1/file", cdn.replace("/70/", "/71/"), cdn.replace(".com/", ".com.example.org/")]) {
      const fake = upstream({ redirect });
      await expect(verifyRepositoryRelease(input, { ...options, fetch: fake })).rejects.toMatchObject({ code: "release_redirect" });
      expect(fake).toHaveBeenCalledTimes(3);
    }
    await expect(verifyRepositoryRelease(input, { ...options, fetch: upstream({ length: hmod.length + 1 }) })).rejects.toMatchObject({ code: "file_size_mismatch" });
    await expect(verifyRepositoryRelease(input, { ...options, fetch: upstream({ corrupt: true }) })).rejects.toMatchObject({ code: "file_hash_mismatch" });
  });

  it("rejects a replacement attachment even when its bytes are identical", async () => {
    const asset = await verifyRepositoryRelease({ actorGithubId: 30, url }, { ...options, fetch: upstream() });
    await expect(reverifyRepositoryRelease(asset, 30, { ...options, fetch: upstream({ assetId: 91 }) }))
      .rejects.toMatchObject({ code: "release_asset_changed", status: 409 });
  });
});

describe("GitHub webhook verification", () => {
  const repo = { full_name: "NativeCraftLauncherRust/NCLR-ModRegistry" };
  const message = { installation: { id: 400 }, repository: repo, action: "closed", number: 23,
    pull_request: { number: 23, merged: true, merge_commit_sha: "b".repeat(40), base: { ref: "main", repo }, head: { ref: "community/submission-1", sha, repo } } };

  async function delivery(body: unknown, update: { id?: string; event?: string; tamper?: boolean } = {}) {
    const text = JSON.stringify(body);
    const key = await crypto.subtle.importKey("raw", encoder.encode(env.GITHUB_WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(text))));
    return new Request("https://mods.example/api/webhooks/github", { method: "POST", headers: {
      "content-type": "application/json", "x-hub-signature-256": "sha256=" + signature,
      "x-github-delivery": update.id ?? "72d3162e-cc78-11e3-81ab-4c9367dc0958", "x-github-event": update.event ?? "pull_request",
    }, body: update.tamper ? text.replace("23", "24") : text });
  }

  it("authenticates raw bytes and deduplicates delivery and body keys via the atomic hook", async () => {
    const seen = new Set<string>();
    const applied = vi.fn();
    const hook: GitHubWebhookHooks = { async commit(item) {
      if (seen.has(item.deliveryId) || seen.has(item.bodySha256)) return "duplicate";
      seen.add(item.deliveryId);
      seen.add(item.bodySha256);
      applied(item.event);
      return "processed";
    } };
    await expect(processGitHubWebhook(env, await delivery(message), hook)).resolves.toMatchObject({ status: "processed" });
    await expect(processGitHubWebhook(env, await delivery(message), hook)).resolves.toMatchObject({ status: "duplicate" });
    await expect(processGitHubWebhook(env, await delivery(message, { id: "72d3162e-cc78-11e3-81ab-4c9367dc0959" }), hook))
      .resolves.toMatchObject({ status: "duplicate" });
    await expect(processGitHubWebhook(env, await delivery(message, { tamper: true }), hook)).rejects.toMatchObject({ code: "webhook_signature" });
    expect(applied).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "registry-pr", number: 23, submissionId: "submission-1", headSha: sha, merged: true }));
  });

  it("ignores signed events from a fork, another installation, or an out-of-scope push", async () => {
    const hook = { commit: vi.fn<GitHubWebhookHooks["commit"]>() };
    const fork = { ...message, pull_request: { ...message.pull_request, head: { ...message.pull_request.head, repo: { full_name: "fork/NCLR-ModRegistry" } } } };
    const push = { installation: { id: 400 }, repository: repo, ref: "refs/heads/main", after: sha, deleted: false };
    await expect(processGitHubWebhook(env, await delivery(fork), hook)).resolves.toEqual({ status: "ignored" });
    await expect(processGitHubWebhook(env, await delivery({ ...message, installation: { id: 402 } }), hook)).resolves.toEqual({ status: "ignored" });
    await expect(processGitHubWebhook(env, await delivery(push, { event: "push" }), hook)).resolves.toEqual({ status: "ignored" });
    expect(hook.commit).not.toHaveBeenCalled();
  });
});

describe("isolated validation identity", () => {
  const repo = "NativeCraftLauncherRust/NCLR-ModCommunity";
  const provider = "https://token.actions.githubusercontent.com";
  const claims = {
    iss: provider, aud: VALIDATION_AUDIENCE, repository_id: "222", repository: repo, runner_environment: "github-hosted",
    event_name: "workflow_dispatch", ref: "refs/heads/main", workflow_ref: `${repo}/.github/workflows/validate-submission.yml@refs/heads/main`,
    sha, workflow_sha: sha, actor_id: "611", run_id: "722", run_attempt: "1", iat: time / 1000 - 1, nbf: time / 1000 - 1, exp: time / 1000 + 299,
  };

  function request(override: Record<string, unknown> = {}, tamper = false) {
    const header = base64Url(encoder.encode(JSON.stringify({ kid: "github-test", alg: "RS256" })));
    const payload = base64Url(encoder.encode(JSON.stringify({ ...claims, ...override })));
    const encoded = `${header}.${payload}`;
    const signature = signer.privateKey.asymmetricKeyType === "rsa" ? signer.privateKey : undefined;
    if (!signature) throw new Error("test RSA key unavailable");
    return crypto.subtle.importKey("pkcs8", Uint8Array.from(signature.export({ type: "pkcs8", format: "der" })),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"])
      .then((key) => crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(tamper ? encoded + "a" : encoded)))
      .then((bytes) => new Request("https://mods.example/internal", { headers: { authorization: `Bearer ${encoded}.${base64Url(new Uint8Array(bytes))}` } }));
  }

  it("checks provider, repository ID, trusted dispatch workflow, runner, time and RSA signature", async () => {
    const fetchKeys = vi.fn<typeof fetch>(async (input) => {
      expect(String(input)).toBe(`${provider}/.well-known/jwks`);
      return page({ keys: [{ ...signer.publicKey.export({ format: "jwk" }), kid: "github-test", use: "sig", alg: "RS256" }] });
    });
    await expect(verifyValidationWorkflowRequest(env, await request(), { ...options, fetch: fetchKeys })).resolves.toEqual({
      repositoryId: "222", runId: "722", runAttempt: "1", actorGithubId: "611", workflowSha: sha,
    });
    for (const override of [{ repository_id: "223" }, { ref: "refs/heads/other" }, { runner_environment: "self-hosted" }, { exp: time / 1000 - 1 }, { event_name: "pull_request" }]) {
      await expect(verifyValidationWorkflowRequest(env, await request(override), { ...options, fetch: fetchKeys })).rejects.toMatchObject({ code: "validation_identity" });
    }
    await expect(verifyValidationWorkflowRequest(env, await request({}, true), { ...options, fetch: fetchKeys })).rejects.toMatchObject({ code: "validation_identity" });
    expect(fetchKeys).toHaveBeenCalledTimes(2);
  });

  it("dispatches only the fixed workflow on main and returns the exact GitHub run ID", async () => {
    const validationId = createValidationId();
    const config = { ...env, GITHUB_APP_PRIVATE_KEY: signer.privateKey.export({ format: "pem", type: "pkcs8" }) };
    const fake = vi.fn<typeof fetch>(async (input, init) => {
      const body = JSON.parse(String(init?.body));
      if (String(input).endsWith("/access_tokens")) {
        expect(body).toEqual({ repositories: ["NCLR-ModCommunity"], permissions: { actions: "write" } });
        return page({ token: "actions-scoped", expires_at: new Date(time + 3_600_000).toISOString(), permissions: { actions: "write" } });
      }
      expect(String(input)).toBe(`https://api.github.com/repos/${repo}/actions/workflows/validate-submission.yml/dispatches`);
      expect(body).toEqual({ ref: "main", return_run_details: true, inputs: { submission_id: "submission-1", validation_id: validationId } });
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer actions-scoped");
      return page({ workflow_run_id: 722 });
    });
    await expect(dispatchSubmissionValidation(config, { submissionId: "submission-1", validationId }, { ...options, fetch: fake }))
      .resolves.toEqual({ runId: "722" });
  });
});
