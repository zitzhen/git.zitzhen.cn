import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../../index";

const PNG_BYTES_V1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x01, 0x02, 0x03, 0x04,
]);
const PNG_BYTES_V2 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x09, 0x08, 0x07, 0x06,
]);

interface StoredR2Entry {
  bytes: Uint8Array;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
}

function createMockR2Bucket() {
  const store = new Map<string, StoredR2Entry>();
  let putCount = 0;

  const bucket = {
    async head(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        key,
        size: item.bytes.byteLength,
        httpMetadata: item.httpMetadata,
        customMetadata: item.customMetadata,
      } as unknown as R2Object;
    },
    async put(key: string, value: ArrayBuffer | ArrayBufferView | string | ReadableStream | null, options?: R2PutOptions) {
      putCount++;
      let bytes: Uint8Array;
      if (value instanceof Uint8Array) {
        bytes = new Uint8Array(value);
      } else if (value instanceof ArrayBuffer) {
        bytes = new Uint8Array(value);
      } else if (typeof value === "string") {
        bytes = new TextEncoder().encode(value);
      } else {
        bytes = new Uint8Array(0);
      }
      store.set(key, {
        bytes,
        httpMetadata: options?.httpMetadata as R2HTTPMetadata | undefined,
        customMetadata: options?.customMetadata,
      });
      return { key, size: bytes.byteLength } as unknown as R2Object;
    },
    async get(key: string) {
      const item = store.get(key);
      if (!item) return null;
      return {
        key,
        size: item.bytes.byteLength,
        httpMetadata: item.httpMetadata,
        customMetadata: item.customMetadata,
        arrayBuffer: async () => item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength),
      } as unknown as R2ObjectBody;
    },
  } as unknown as R2Bucket;

  return {
    bucket,
    store,
    getPutCount: () => putCount,
  };
}

function createMockExecutionCtx() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(promise);
    },
    passThroughOnException() {
      // no-op
    },
    props: {},
  } as unknown as ExecutionContext;
  return {
    ctx,
    async flush() {
      await Promise.allSettled(pending.splice(0));
    },
  };
}

function makeEnv(bucket: R2Bucket, overrides: Record<string, unknown> = {}) {
  return {
    GITHUB_OWNER: "octocat",
    SITE_NAME: "Gitflare",
    R2_PUBLIC_ORIGIN: "https://assets.gitflare.example",
    APP_ORIGIN: "https://gitflare.example",
    GITHUB_APP_CLIENT_ID: "",
    GITHUB_APP_CLIENT_SECRET: "",
    GITHUB_PUBLIC_READ_TOKEN: "",
    SESSION_SECRET: "test-secret",
    UPLOADS: bucket,
    ...overrides,
  };
}

function toBase64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

describe("R2 repository & README image caching (Plan A + B)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("warms R2 in background on first SSR visit and renders direct R2 URLs in HTML on second visit", async () => {
    const r2 = createMockR2Bucket();
    const exec = createMockExecutionCtx();
    const env = makeEnv(r2.bucket);

    const readmeMarkdown = [
      "# Hello World",
      "![demo](./docs/demo.png)",
      "![abs](https://raw.githubusercontent.com/octocat/hello-world/main/docs/abs.png)",
      "![att](https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555)",
      "![badge](./docs/badge.svg)",
    ].join("\n\n");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.github.com/repos/octocat/hello-world") {
        return new Response(
          JSON.stringify({
            name: "hello-world",
            private: false,
            description: "Demo repo",
            language: "TypeScript",
            stargazers_count: 10,
            default_branch: "main",
            license: { spdx_id: "MIT" },
            updated_at: "2026-12-20T00:00:00Z",
            homepage: null,
            topics: [],
            open_issues_count: 0,
            archived: false,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/branches") || url.includes("/tags")) {
        return new Response(JSON.stringify([{ name: "main" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/releases/latest")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url === "https://api.github.com/repos/octocat/hello-world/contents?ref=main") {
        return new Response(
          JSON.stringify([{ name: "README.md", path: "README.md", type: "file", size: 200, sha: "readme-sha" }]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://api.github.com/repos/octocat/hello-world/contents/README.md?ref=main") {
        return new Response(
          JSON.stringify({ content: toBase64(readmeMarkdown), encoding: "base64" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/commits?sha=main")) {
        return new Response(
          JSON.stringify([
            {
              sha: "commit-sha-1",
              commit: { message: "Initial commit", author: { name: "Octo", date: "2026-12-20T00:00:00Z" } },
              author: { login: "octocat", avatar_url: "https://avatars.githubusercontent.com/u/1" },
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://raw.githubusercontent.com/octocat/hello-world/main/docs/demo.png") {
        return new Response(PNG_BYTES_V1, {
          status: 200,
          headers: { "content-type": "image/png", etag: '"etag-demo-1"' },
        });
      }
      if (url === "https://raw.githubusercontent.com/octocat/hello-world/main/docs/abs.png") {
        return new Response(PNG_BYTES_V1, {
          status: 200,
          headers: { "content-type": "image/png", etag: '"etag-abs-1"' },
        });
      }
      if (url === "https://github.com/user-attachments/assets/11111111-2222-3333-4444-555555555555") {
        return new Response(PNG_BYTES_V1, {
          status: 200,
          headers: { "content-type": "image/png" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    // 1st visit (cold R2 cache): non-blocking SSR renders raw proxy / original attachment URLs and schedules warmup
    const firstRes = await app.request("https://gitflare.example/hello-world", { method: "GET" }, env, exec.ctx);
    expect(firstRes.status).toBe(200);
    const firstHtml = await firstRes.text();
    expect(firstHtml).toContain("/api/repos/hello-world/raw/main/docs/demo.png");
    expect(firstHtml).toContain("/api/repos/hello-world/raw/main/docs/abs.png");
    expect(firstHtml).toContain("/api/repos/hello-world/raw/main/docs/badge.svg");

    // Wait for waitUntil background warm-up to complete
    await exec.flush();
    // 2 repo PNGs + 1 gh-asset data PNG + 1 gh-asset 0-byte pointer = 4 R2 entries; SVG is NOT cached
    expect(r2.store.size).toBe(4);
    for (const key of r2.store.keys()) {
      expect(key.startsWith("repo-cache/")).toBe(true);
      expect(key).not.toContain("badge.svg");
    }

    // 2nd visit (warm R2 cache): SSR HTML directly outputs R2 public URLs!
    const secondRes = await app.request("https://gitflare.example/hello-world", { method: "GET" }, env, exec.ctx);
    expect(secondRes.status).toBe(200);
    const secondHtml = await secondRes.text();
    const renderedMarkup = secondHtml.split('<script id="__INITIAL_DATA__"')[0];

    expect(renderedMarkup).toMatch(/src="https:\/\/assets\.gitflare\.example\/repo-cache\/repo\/octocat\/hello-world\/[a-f0-9]{32}\.png\?v=[a-f0-9]{12}"/);
    expect(renderedMarkup).toMatch(/src="https:\/\/assets\.gitflare\.example\/repo-cache\/gh-asset\/[a-f0-9]{32}\.png"/);
    // SVG badge stays on raw proxy, never rewritten to R2
    expect(renderedMarkup).toContain('src="/api/repos/hello-world/raw/main/docs/badge.svg"');
  });

  it("serves raw image on first miss, writes to R2, and 302 redirects to R2 on subsequent requests", async () => {
    const r2 = createMockR2Bucket();
    const exec = createMockExecutionCtx();
    const env = makeEnv(r2.bucket);
    let rawFetchCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.github.com/repos/octocat/hello-world") {
        return new Response(JSON.stringify({ name: "hello-world", private: false, default_branch: "main" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://raw.githubusercontent.com/octocat/hello-world/main/docs/shot.png") {
        rawFetchCount++;
        return new Response(PNG_BYTES_V1, {
          status: 200,
          headers: { "content-type": "image/png", etag: '"etag-shot"' },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    // 1st request -> MISS -> 200 image + R2 write
    const missRes = await app.request(
      "https://gitflare.example/api/repos/hello-world/raw/main/docs/shot.png",
      { method: "GET" },
      env,
      exec.ctx
    );
    expect(missRes.status).toBe(200);
    expect(missRes.headers.get("content-type")).toBe("image/png");
    expect(missRes.headers.get("x-gitflare-image-cache")).toBe("MISS");
    expect(rawFetchCount).toBe(1);

    await exec.flush();
    expect(r2.store.size).toBe(1);

    // 2nd request -> HIT -> 302 redirect to R2 public URL, zero upstream raw fetch
    const hitRes = await app.request(
      "https://gitflare.example/api/repos/hello-world/raw/main/docs/shot.png",
      { method: "GET" },
      env,
      exec.ctx
    );
    expect(hitRes.status).toBe(302);
    expect(hitRes.headers.get("x-gitflare-image-cache")).toBe("HIT");
    expect(hitRes.headers.get("location")).toMatch(
      /^https:\/\/assets\.gitflare\.example\/repo-cache\/repo\/octocat\/hello-world\/[a-f0-9]{32}\.png\?v=[a-f0-9]{12}$/
    );
    expect(rawFetchCount).toBe(1);
  });

  it("blocks disguised SVG/HTML payloads and oversized files from being written to R2", async () => {
    const r2 = createMockR2Bucket();
    const exec = createMockExecutionCtx();
    // Set custom low maxBytes (64 KB) to test size limit enforcement
    const env = makeEnv(r2.bucket, { R2_REPO_IMAGE_CACHE_MAX_BYTES: "65536" });

    const fakePngSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const bigPng = new Uint8Array(70 * 1024);
    bigPng.set(PNG_BYTES_V1, 0);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.github.com/repos/octocat/hello-world") {
        return new Response(JSON.stringify({ name: "hello-world", private: false, default_branch: "main" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/evil.png")) {
        return new Response(fakePngSvg, { status: 200, headers: { "content-type": "image/png" } });
      }
      if (url.endsWith("/huge.png")) {
        return new Response(bigPng, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    const evilRes = await app.request(
      "https://gitflare.example/api/repos/hello-world/raw/main/evil.png",
      { method: "GET" },
      env,
      exec.ctx
    );
    expect(evilRes.status).toBe(200);
    expect(evilRes.headers.get("content-type")).toBe("application/octet-stream");
    expect(evilRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(evilRes.headers.get("x-gitflare-image-cache")).toBe("BYPASS");

    const hugeRes = await app.request(
      "https://gitflare.example/api/repos/hello-world/raw/main/huge.png",
      { method: "GET" },
      env,
      exec.ctx
    );
    expect(hugeRes.status).toBe(200);
    expect(hugeRes.headers.get("x-gitflare-image-cache")).toBe("BYPASS");
    expect((await hugeRes.arrayBuffer()).byteLength).toBe(70 * 1024);

    await exec.flush();
    expect(r2.store.size).toBe(0);
  });

  it("handles ETag 304 without rewriting R2 and updates contentHash in-place when image changes", async () => {
    const r2 = createMockR2Bucket();
    const exec = createMockExecutionCtx();
    const env = makeEnv(r2.bucket);

    let currentCommitSha = "sha-1";
    let imageMode: "v1" | "304" | "v2" = "v1";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.github.com/repos/octocat/hello-world") {
        return new Response(JSON.stringify({ name: "hello-world", private: false, default_branch: "main" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.com/repos/octocat/hello-world/contents?ref=main") {
        return new Response(
          JSON.stringify([{ name: "README.md", path: "README.md", type: "file", size: 40, sha: "r1" }]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://api.github.com/repos/octocat/hello-world/contents/README.md?ref=main") {
        return new Response(
          JSON.stringify({ content: toBase64("![img](./cover.png)"), encoding: "base64" }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/commits?sha=main")) {
        return new Response(
          JSON.stringify([
            {
              sha: currentCommitSha,
              commit: { message: "update", author: { name: "Octo", date: "2026-12-20T00:00:00Z" } },
              author: null,
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://raw.githubusercontent.com/octocat/hello-world/main/cover.png") {
        const reqHeaders = new Headers(init?.headers);
        if (imageMode === "304" && reqHeaders.get("If-None-Match") === '"etag-v1"') {
          return new Response(null, { status: 304 });
        }
        if (imageMode === "v2") {
          return new Response(PNG_BYTES_V2, {
            status: 200,
            headers: { "content-type": "image/png", etag: '"etag-v2"' },
          });
        }
        return new Response(PNG_BYTES_V1, {
          status: 200,
          headers: { "content-type": "image/png", etag: '"etag-v1"' },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    // 1. Warmup on sha-1
    await app.request("https://gitflare.example/api/repos/hello-world/tree?ref=main", { method: "GET" }, env, exec.ctx);
    await exec.flush();
    expect(r2.getPutCount()).toBe(1);

    const hitV1Res = await app.request("https://gitflare.example/api/repos/hello-world/tree?ref=main", { method: "GET" }, env, exec.ctx);
    const hitV1 = (await hitV1Res.json()) as { readme: { imageMap?: Record<string, string> } };
    const urlV1 = hitV1.readme.imageMap?.["repo:hello-world:main:cover.png"];
    expect(urlV1).toBeTruthy();

    // 2. Unrelated commit sha-2 -> upstream returns 304 -> 0 extra R2 writes
    currentCommitSha = "sha-2";
    imageMode = "304";
    await app.request("https://gitflare.example/api/repos/hello-world/tree?ref=main", { method: "GET" }, env, exec.ctx);
    await exec.flush();
    expect(r2.getPutCount()).toBe(1);

    // 3. Commit sha-3 actually changes image -> overwrites same R2 key with new ?v= contentHash
    currentCommitSha = "sha-3";
    imageMode = "v2";
    await app.request("https://gitflare.example/api/repos/hello-world/tree?ref=main", { method: "GET" }, env, exec.ctx);
    await exec.flush();
    expect(r2.getPutCount()).toBe(2);
    expect(r2.store.size).toBe(1);

    const hitV2Res = await app.request("https://gitflare.example/api/repos/hello-world/tree?ref=main", { method: "GET" }, env, exec.ctx);
    const hitV2 = (await hitV2Res.json()) as { readme: { imageMap?: Record<string, string> } };
    const urlV2 = hitV2.readme.imageMap?.["repo:hello-world:main:cover.png"];
    expect(urlV2).toBeTruthy();
    expect(urlV2).not.toBe(urlV1);
    // Same R2 key path, different ?v= cache-buster
    expect(urlV2!.split("?")[0]).toBe(urlV1!.split("?")[0]);
  });

  it("honors admin config switches (R2_REPO_IMAGE_CACHE=false & custom prefix)", async () => {
    const r2 = createMockR2Bucket();
    const exec = createMockExecutionCtx();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.github.com/repos/octocat/hello-world") {
        return new Response(JSON.stringify({ name: "hello-world", private: false, default_branch: "main" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://raw.githubusercontent.com/octocat/hello-world/main/a.png") {
        return new Response(PNG_BYTES_V1, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    // Disabled by admin toggle
    const disabledEnv = makeEnv(r2.bucket, { R2_REPO_IMAGE_CACHE: "false" });
    const resDisabled = await app.request(
      "https://gitflare.example/api/repos/hello-world/raw/main/a.png",
      { method: "GET" },
      disabledEnv,
      exec.ctx
    );
    expect(resDisabled.status).toBe(200);
    expect(resDisabled.headers.get("x-gitflare-image-cache")).toBeNull();
    await exec.flush();
    expect(r2.store.size).toBe(0);

    // Enabled with custom prefix
    const customEnv = makeEnv(r2.bucket, { R2_REPO_IMAGE_CACHE_PREFIX: "custom-cache" });
    await app.request(
      "https://gitflare.example/api/repos/hello-world/raw/main/a.png",
      { method: "GET" },
      customEnv,
      exec.ctx
    );
    await exec.flush();
    const storedKey = Array.from(r2.store.keys())[0];
    expect(storedKey.startsWith("custom-cache/repo/octocat/hello-world/")).toBe(true);
  });

  it("returns cachedImageUrl on /blob for cached repo images", async () => {
    const r2 = createMockR2Bucket();
    const exec = createMockExecutionCtx();
    const env = makeEnv(r2.bucket);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.github.com/repos/octocat/hello-world") {
        return new Response(JSON.stringify({ name: "hello-world", private: false, default_branch: "main" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.github.com/repos/octocat/hello-world/contents/docs/pic.png?ref=main") {
        return new Response(
          JSON.stringify({
            name: "pic.png",
            path: "docs/pic.png",
            sha: "blob-sha-1",
            size: PNG_BYTES_V1.byteLength,
            type: "file",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://raw.githubusercontent.com/octocat/hello-world/main/docs/pic.png") {
        return new Response(PNG_BYTES_V1, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("Not Found", { status: 404 });
    });

    // First blob request triggers background warmup
    const first = await app.request(
      "https://gitflare.example/api/repos/hello-world/blob?ref=main&path=docs/pic.png",
      { method: "GET" },
      env,
      exec.ctx
    );
    expect(first.status).toBe(200);
    await exec.flush();

    // Second blob request returns direct R2 cachedImageUrl
    const second = await app.request(
      "https://gitflare.example/api/repos/hello-world/blob?ref=main&path=docs/pic.png",
      { method: "GET" },
      env,
      exec.ctx
    );
    expect(second.status).toBe(200);
    const json = (await second.json()) as { rawUrl: string; cachedImageUrl?: string };
    expect(json.rawUrl).toBe("/api/repos/hello-world/raw/main/docs/pic.png");
    expect(json.cachedImageUrl).toMatch(
      /^https:\/\/assets\.gitflare\.example\/repo-cache\/repo\/octocat\/hello-world\/[a-f0-9]{32}\.png\?v=[a-f0-9]{12}$/
    );
  });

  it("rewrites Profile README <picture><source srcset> to R2 links and rejects private repos", async () => {
    const r2 = createMockR2Bucket();
    const exec = createMockExecutionCtx();
    const env = makeEnv(r2.bucket, { GITHUB_PUBLIC_READ_TOKEN: "ghp_test_token" });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.github.com/graphql") {
        return new Response(
          JSON.stringify({
            data: {
              repositoryOwner: {
                __typename: "User",
                login: "octocat",
                avatarUrl: "https://avatars.githubusercontent.com/u/1",
                name: "Octocat",
                bio: null,
                location: null,
                websiteUrl: null,
                company: null,
                followers: { totalCount: 1 },
                following: { totalCount: 1 },
                pinnedItems: { nodes: [] },
                repositories: { nodes: [] },
                profileRepo: {
                  isPrivate: false,
                  defaultBranchRef: { name: "main", target: { oid: "prof-sha-1" } },
                  object: {
                    text: '<picture><source media="(prefers-color-scheme: dark)" srcset="./dark.png"><img src="./light.png" /></picture>',
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://raw.githubusercontent.com/octocat/octocat/main/dark.png") {
        return new Response(PNG_BYTES_V1, { status: 200, headers: { "content-type": "image/png" } });
      }
      if (url === "https://raw.githubusercontent.com/octocat/octocat/main/light.png") {
        return new Response(PNG_BYTES_V2, { status: 200, headers: { "content-type": "image/png" } });
      }
      if (url === "https://api.github.com/repos/octocat/secret-repo") {
        return new Response(JSON.stringify({ name: "secret-repo", private: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    // 1st visit warms both dark.png and light.png
    const first = await app.request("https://gitflare.example/", { method: "GET" }, env, exec.ctx);
    expect(first.status).toBe(200);
    await exec.flush();
    expect(r2.store.size).toBe(2);

    // 2nd visit renders R2 URLs in both <source srcSet> and <img src>
    const second = await app.request("https://gitflare.example/", { method: "GET" }, env, exec.ctx);
    expect(second.status).toBe(200);
    const html = (await second.text()).split('<script id="__INITIAL_DATA__"')[0];
    expect(html).toMatch(/srcSet="https:\/\/assets\.gitflare\.example\/repo-cache\/repo\/octocat\/octocat\/[a-f0-9]{32}\.png\?v=[a-f0-9]{12}"/i);
    expect(html).toMatch(/src="https:\/\/assets\.gitflare\.example\/repo-cache\/repo\/octocat\/octocat\/[a-f0-9]{32}\.png\?v=[a-f0-9]{12}"/);

    // Private repo raw image must return 404 and never write to R2
    const privRes = await app.request(
      "https://gitflare.example/api/repos/secret-repo/raw/main/secret.png",
      { method: "GET" },
      env,
      exec.ctx
    );
    expect(privRes.status).toBe(404);
    await exec.flush();
    expect(r2.store.size).toBe(2);
  });
});
