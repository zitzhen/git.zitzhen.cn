import { afterEach, describe, expect, it, vi } from "vitest";
import app from "../../index";
import { serializeInitialData } from "../ssr";

const MOCK_ENV = {
  GITHUB_OWNER: "octocat",
  SITE_NAME: "Gitflare",
  R2_PUBLIC_ORIGIN: "https://assets.gitflare.example",
  APP_ORIGIN: "https://gitflare.example",
  GITHUB_APP_CLIENT_ID: "",
  GITHUB_APP_CLIENT_SECRET: "",
  GITHUB_PUBLIC_READ_TOKEN: "",
  SESSION_SECRET: "test-secret",
  UPLOADS: {} as R2Bucket,
};

const MOCK_SITE = {
  owner: "octocat",
  siteName: "Gitflare",
  r2PublicOrigin: "https://assets.gitflare.example",
  configured: true,
  features: {
    oauth: false,
    uploads: true,
    repoImageCache: false,
    publicReadToken: false,
  },
};

describe("SSR renderer, SEO tags, and routing guards", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("escapes closing script tags in serialized __INITIAL_DATA__ to prevent XSS", () => {
    const serialized = serializeInitialData({
      auth: { authenticated: false, user: null, site: MOCK_SITE },
      site: MOCK_SITE,
      theme: "dark",
      lang: "zh",
      origin: "https://gitflare.example",
      repo: {
        name: "demo",
        description: "</script><script>alert(1)</script>",
        language: "TypeScript",
        languageColor: null,
        stars: 1,
        starred: false,
        defaultBranch: "main",
        license: "MIT",
        updatedAt: "2026-12-22T00:00:00Z",
        homepage: null,
        topics: [],
        openIssuesCount: 0,
        archived: false,
        branches: ["main"],
        tags: [],
        latestRelease: null,
      },
    });
    expect(serialized).not.toContain("</script>");
    expect(serialized).toContain("\\u003c/script\\u003e");
  });

  it("renders profile SSR HTML with dynamic SEO/OG tags and honors theme/lang cookies", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/users/octocat")) {
        return new Response(
          JSON.stringify({
            login: "octocat",
            name: "The Octocat",
            avatar_url: "https://avatars.githubusercontent.com/u/1",
            bio: "Open-source contributor building tools on Cloudflare Workers.",
            location: "San Francisco",
            blog: "https://gitflare.example",
            company: null,
            followers: 10,
            following: 5,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/users/octocat/repos")) {
        return new Response(
          JSON.stringify([
            {
              name: "hello-world",
              private: false,
              description: "Sample public repository",
              language: "TypeScript",
              stargazers_count: 42,
              default_branch: "main",
              license: { spdx_id: "MIT" },
              updated_at: "2026-12-20T00:00:00Z",
              homepage: null,
              topics: ["cloudflare-workers"],
              open_issues_count: 1,
              archived: false,
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await app.request(
      "https://gitflare.example/",
      {
        method: "GET",
        headers: {
          Cookie: "forge_theme=light; forge_lang=en",
        },
      },
      MOCK_ENV
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('data-theme="light"');
    expect(html).toContain('lang="en"');
    expect(html).toContain("<title>The Octocat (@octocat) — Gitflare</title>");
    expect(html).toContain('property="og:site_name" content="Gitflare"');
    expect(html).toContain('property="og:title"');
    expect(html).toContain("hello-world");
    expect(html).toContain("Sign in with GitHub");
    expect(html).toContain('id="__INITIAL_DATA__"');
  });

  it("returns HTTP 404 when SSR requests a private or non-existent repo", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ name: "secret-repo", private: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );

    const res = await app.request("https://gitflare.example/secret-repo", { method: "GET" }, MOCK_ENV);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("redirects /{owner}/{repo}/* to /{repo}/* with HTTP 302", async () => {
    const res = await app.request(
      "https://gitflare.example/octocat/hello-world/pull/4",
      { method: "GET" },
      MOCK_ENV
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/hello-world/pull/4");
  });

  it("serves robots.txt allowing public crawling while disallowing /api/ and /*/blob/*", async () => {
    const res = await app.request("https://gitflare.example/robots.txt", { method: "GET" }, MOCK_ENV);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("User-agent: *");
    expect(body).toContain("Allow: /");
    expect(body).toContain("Disallow: /api/");
    expect(body).toContain("Disallow: /*/blob/*");
    expect(body).toContain("Google");
  });

  it("renders the first-run setup guide with no-store when GITHUB_OWNER is not configured", async () => {
    const res = await app.request(
      "https://gitflare.example/",
      {
        method: "GET",
        headers: { Cookie: "forge_lang=en" },
      },
      { ...MOCK_ENV, GITHUB_OWNER: "" }
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("<title>Setup Guide — Gitflare</title>");
    expect(html).toContain("Welcome to Gitflare");
    expect(html).toContain("https://gitflare.example/api/auth/callback");
  });

  it("exposes live site configuration capabilities on /api/auth/me without leaking secrets", async () => {
    const res = await app.request(
      "https://gitflare.example/api/auth/me",
      { method: "GET" },
      {
        ...MOCK_ENV,
        SITE_NAME: "MyForge",
        GITHUB_PUBLIC_READ_TOKEN: "ghp_secret_value",
      }
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("ghp_secret_value");
    const json = JSON.parse(text);
    expect(json.site).toEqual({
      owner: "octocat",
      siteName: "MyForge",
      r2PublicOrigin: "https://assets.gitflare.example",
      configured: true,
      features: {
        oauth: false,
        uploads: true,
        repoImageCache: false,
        publicReadToken: true,
      },
    });
  });
});
