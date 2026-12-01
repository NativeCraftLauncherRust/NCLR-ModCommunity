import { createHash, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { stagedReleaseAddress } from "./assets";
import { sha256, type GitHubAppConfig } from "./client";
import { approveSubmission, type ApproveSubmissionInput, type CanonicalRegistryProject } from "./publish";
import { parseGitHubReleaseAddress } from "./releases";

const instant = "2026-12-02T00:00:00.000Z";
const now = () => Date.parse(instant);
const baseSha = "1".repeat(40);
const commitSha = "2".repeat(40);
const org = "NativeCraftLauncherRust";
const registry = `${org}/NCLR-ModRegistry`;
const assets = `${org}/NCLR-ModAssets`;
const env: GitHubAppConfig = {
  GITHUB_ORG: org, GITHUB_REGISTRY_REPO: "NCLR-ModRegistry", GITHUB_ASSETS_REPO: "NCLR-ModAssets",
  GITHUB_APP_ID: "30", GITHUB_INSTALLATION_ID: "40",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "pem", type: "pkcs1" }),
};

async function approved(actorGithubId = "51") {
  const contents = Uint8Array.of(0x50, 0x4b, 3, 4, ...Array.from({ length: 32 }, () => 0));
  const internalId = "touch_controller";
  const id = "touch-controls";
  const version = "0.1.0";
  const name = `${internalId}.hmod`;
  const url = await stagedReleaseAddress(env, { projectId: id, version, fileName: name });
  const sha = await sha256(contents);
  const wasm = { sha512: "3".repeat(128), toolchain: "Horizon toolchain", side: "client" as const };
  const project: CanonicalRegistryProject = {
    id, internalId, name: "TouchController", summary: "Touch controls", description: "Touch controls for Horizon", type: "mod",
    status: "published", authors: [{ name: "Author" }], maintainers: [{ name: "Maintainer", githubId: "51" }], categories: ["utility"],
    tags: [], license: "MIT", screenshots: [], createdAt: instant, updatedAt: instant,
    versions: [{ version, apiVersion: "0.2", gameVersions: ["26.3"], platforms: ["ios"], wasm,
      channel: "stable", dependencies: [], conflicts: [], capabilities: ["registries"], changelog: "", publishedAt: instant,
      file: { id: "touch-controls-010", name, size: contents.length, url, sha256: sha, mirrors: [] } }],
  };
  return { submissionId: "review-23", actorGithubId, registryBaseSha: baseSha, project, version, source: { kind: "staged", bytes: contents },
    validation: { ok: true, size: contents.length, sha256: sha, manifest: { id: internalId, name: project.name, version, api: "0.2", side: "client",
      description: "", authors: [], license: "MIT", capabilities: ["registries"], wasm: { sha512: wasm.sha512, toolchain: wasm.toolchain }, dependencies: [], conflicts: [] } },
  } satisfies ApproveSubmissionInput;
}

function fakeServer(input: Awaited<ReturnType<typeof approved>>, scenarios: { baseMoved?: boolean; failPrResponse?: boolean; mutable?: boolean;
  replace?: boolean; occupied?: boolean; previousOwner?: string } = {}) {
  const file = input.project.versions[0].file;
  const tag = parseGitHubReleaseAddress(file.url).tag;
  const mutations: string[] = [];
  const files: { path: string; content: string }[] = [];
  const json = (data: unknown, status = 200) => Response.json(data, { status });
  const notFound = () => new Response(null, { status: 404 });
  const release = {
    id: 777, tag_name: tag, body: `NCLR Mod Community\n\nArtifact SHA-256: ${file.sha256}`, draft: !scenarios.replace, immutable: Boolean(scenarios.replace),
    assets: [] as unknown[], published_at: scenarios.replace ? instant : null as string | null,
  };
  const asset = { id: 778, name: file.name, state: "uploaded", size: file.size, content_type: "application/zip",
    browser_download_url: file.url, digest: `sha256:${scenarios.replace ? "9".repeat(64) : file.sha256}` };
  if (scenarios.replace) release.assets.push(asset);
  let hasRelease = Boolean(scenarios.replace);
  let marker = "";
  let branch = scenarios.occupied ? commitSha : "";
  let pull: object | undefined;
  const api = vi.fn<typeof fetch>(async (request, settings) => {
    const url = new URL(String(request));
    const method = settings?.method ?? "GET";
    const path = url.pathname;
    const bearer = new Headers(settings?.headers).get("authorization");
    const body = typeof settings?.body === "string" ? JSON.parse(settings.body) : undefined;
    if (path === "/app/installations/40/access_tokens") {
      const repo = body.repositories[0];
      const permission = Object.keys(body.permissions).join("-");
      return json({ token: `${repo}-${permission}`, expires_at: new Date(now() + 3_600_000).toISOString(), permissions: body.permissions,
        repositories: [{ full_name: `${org}/${repo}` }] }, 201);
    }
    if (url.hostname === "uploads.github.com") {
      mutations.push("upload-asset");
      expect(path).toBe(`/repos/${assets}/releases/777/assets`);
      expect(url.searchParams.get("name")).toBe(file.name);
      expect(bearer).toBe("Bearer NCLR-ModAssets-contents");
      expect(settings?.body).toEqual(input.source.bytes);
      release.assets.push(asset);
      return json(asset, 201);
    }
    if (url.hostname === "github.com") {
      expect(url.href).toBe(file.url);
      expect(release.draft).toBe(false);
      expect(bearer).toBeNull();
      return new Response(input.source.bytes, { headers: { "content-length": String(file.size), "content-type": "application/octet-stream" } });
    }
    const registryPath = `/repos/${registry}`;
    const assetsPath = `/repos/${assets}`;
    if (path.startsWith(registryPath)) {
      expect(bearer).toBe("Bearer NCLR-ModRegistry-contents-pull_requests");
      const item = path.slice(registryPath.length);
      if (item.endsWith("/manifest.json")) {
        if (!scenarios.previousOwner) return notFound();
        const { versions: _versions, ...manifest } = input.project;
        const json = JSON.stringify({ ...manifest, maintainers: [{ name: "Former custodian", githubId: scenarios.previousOwner }], schemaVersion: 1 });
        return pageContents(json);
      }
      if (item === "/git/ref/heads/main") return json({ ref: "refs/heads/main", object: { sha: scenarios.baseMoved ? "4".repeat(40) : baseSha, type: "commit" } });
      if (item === "/git/ref/heads/community/review-23") return branch ? json({ ref: "refs/heads/community/review-23", object: { type: "commit", sha: branch } }) : notFound();
      if (item === `/git/commits/${baseSha}`) return json({ sha: baseSha, tree: { sha: "5".repeat(40) } });
      if (item === "/git/trees" && method === "POST") {
        mutations.push("create-tree");
        expect(body.base_tree).toBe("5".repeat(40));
        expect(body.tree.every((entry: { mode: string; type: string }) => entry.mode === "100644" && entry.type === "blob")).toBe(true);
        files.push(...body.tree);
        return json({ sha: "6".repeat(40) }, 201);
      }
      if (item === "/git/commits" && method === "POST") {
        mutations.push("create-commit");
        expect(body.parents).toEqual([baseSha]);
        marker = body.message;
        return json({ sha: commitSha }, 201);
      }
      if (item === "/git/refs" && method === "POST") {
        mutations.push("create-ref");
        expect(body).toEqual({ ref: "refs/heads/community/review-23", sha: commitSha });
        branch = body.sha;
        return json({ ref: body.ref, object: { sha: branch } }, 201);
      }
      if (item === `/commits/${commitSha}`) {
        return json({ sha: commitSha, commit: { message: marker }, parents: [{ sha: baseSha }], files: files.map(({ path, content }) => ({
          filename: path, status: "added", sha: createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest("hex"),
        })) });
      }
      if (item === "/pulls" && method === "GET") return json(pull ? [pull] : []);
      if (item === "/pulls" && method === "POST") {
        mutations.push("open-pr");
        expect(body).toMatchObject({ base: "main", head: "community/review-23", maintainer_can_modify: false });
        pull = { number: 3, state: "open", html_url: `https://github.com/${registry}/pull/3`, body: body.body,
          head: { ref: body.head, sha: commitSha, repo: { full_name: registry } }, base: { ref: "main", repo: { full_name: registry } } };
        if (scenarios.failPrResponse) throw new Error("simulated lost response");
        return json(pull, 201);
      }
    }
    if (path.startsWith(assetsPath)) {
      const item = path.slice(assetsPath.length);
      expect(bearer).toBe(`Bearer NCLR-ModAssets-${item === "/immutable-releases" ? "administration" : "contents"}`);
      if (!item) return json({ id: 123, owner: { id: 321, login: org, type: "Organization" }, name: "NCLR-ModAssets", full_name: assets,
        private: false, visibility: "public", default_branch: "main" });
      if (item === `/releases/tags/${tag}`) return hasRelease && !release.draft ? json(release) : notFound();
      if (item === "/releases" && method === "GET") return json(hasRelease ? [release] : []);
      if (item === "/releases" && method === "POST") {
        expect(body).toMatchObject({ tag_name: tag, draft: true, make_latest: "false" });
        mutations.push("create-draft");
        hasRelease = true;
        return json(release, 201);
      }
      if (item === "/immutable-releases") return json({ enabled: !scenarios.mutable });
      if (item === `/git/ref/tags/${tag}`) return notFound();
      if (item === "/releases/777" && method === "PATCH") {
        expect(body).toMatchObject({ draft: false });
        expect(release.assets).toHaveLength(1);
        mutations.push("publish-immutable");
        release.draft = false;
        release.immutable = true;
        release.published_at = instant;
        return json(release);
      }
    }
    throw new Error(`Unexpected ${method} ${url.href}`);
  });

  return { fetch: api, mutations, files };
}

function pageContents(value: string) {
  return Response.json({ type: "file", size: Buffer.byteLength(value), encoding: "base64", content: Buffer.from(value).toString("base64") });
}

describe("approved Registry publication", () => {
  it("publishes a verified immutable attachment before an atomic Registry PR and reuses that PR on retry", async () => {
    const input = await approved();
    const upstream = fakeServer(input);
    const options = { now, fetch: upstream.fetch };
    const first = await approveSubmission(env, input, options);
    expect(first).toMatchObject({ prNumber: 3, headSha: commitSha, baseSha, state: "open", release: { releaseId: "777", assetId: "778" } });
    expect(upstream.mutations).toEqual(["create-draft", "upload-asset", "publish-immutable", "create-tree", "create-commit", "create-ref", "open-pr"]);
    expect(upstream.files.map((file) => file.path)).toEqual(["registry/mods/touch-controls/manifest.json", "registry/mods/touch-controls/versions/0.1.0.json"]);
    expect(JSON.parse(upstream.files[0].content)).toMatchObject({ schemaVersion: 1, id: "touch-controls", internalId: "touch_controller" });
    expect(JSON.parse(upstream.files[0].content)).not.toHaveProperty("versions");
    await expect(approveSubmission(env, input, options)).resolves.toMatchObject({ prNumber: 3, headSha: commitSha, state: "open" });
    expect(upstream.mutations).toHaveLength(7);
  });

  it("recovers after GitHub opened a PR whose HTTP response was lost", async () => {
    const input = await approved();
    const upstream = fakeServer(input, { failPrResponse: true });
    await expect(approveSubmission(env, input, { now, fetch: upstream.fetch })).rejects.toMatchObject({ code: "github_network", retryable: true });
    await expect(approveSubmission(env, input, { now, fetch: upstream.fetch })).resolves.toMatchObject({ prNumber: 3, headSha: commitSha });
    expect(upstream.mutations.filter((item) => item === "open-pr")).toHaveLength(1);
  });

  it.each([
    [{ baseMoved: true }, "registry_base_changed"],
    [{ occupied: true }, "registry_branch_conflict"],
    [{ mutable: true }, "release_immutability"],
    [{ replace: true }, "release_conflict"],
    [{ previousOwner: "52" }, "registry_owner"],
  ] as const)("fails closed before mutating either repository for %o", async (scenario, code) => {
    const input = await approved();
    const upstream = fakeServer(input, scenario);
    await expect(approveSubmission(env, input, { now, fetch: upstream.fetch })).rejects.toMatchObject({ code });
    expect(upstream.mutations).toEqual([]);
  });

  it("rejects altered scanned content and a caller outside the stable Registry ACL", async () => {
    const input = await approved("52");
    const upstream = fakeServer(input);
    await expect(approveSubmission(env, input, { now, fetch: upstream.fetch })).rejects.toMatchObject({ code: "registry_owner" });
    const typed = await approved();
    typed.source.bytes[10] = 17;
    await expect(approveSubmission(env, typed, { now, fetch: upstream.fetch })).rejects.toMatchObject({ code: "file_hash_mismatch" });
    expect(upstream.mutations).toEqual([]);
  });
});
