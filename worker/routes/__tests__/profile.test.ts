import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProfileData } from "../../../shared/types";
import app from "../../index";

const BASE_ENV = {
  GITHUB_OWNER: "acme-org",
  SITE_NAME: "Gitflare",
  R2_PUBLIC_ORIGIN: "",
  APP_ORIGIN: "https://gitflare.example",
  GITHUB_APP_CLIENT_ID: "",
  GITHUB_APP_CLIENT_SECRET: "",
  GITHUB_PUBLIC_READ_TOKEN: "",
  SESSION_SECRET: "test-secret",
};

describe("profile route (User & Organization support)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads a GitHub Organization via GraphQL repositoryOwner including .github/profile/README.md", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            repositoryOwner: {
              __typename: "Organization",
              login: "acme-org",
              avatarUrl: "https://avatars.githubusercontent.com/u/99",
              name: "Acme Open Source",
              description: "Building edge-native tools.",
              location: "Earth",
              websiteUrl: "https://acme.example",
              pinnedItems: {
                nodes: [
                  {
                    name: "core",
                    isPrivate: false,
                    description: "Core runtime",
                    stargazerCount: 120,
                    viewerHasStarred: false,
                    updatedAt: "2026-12-20T00:00:00Z",
                    homepageUrl: null,
                    isArchived: false,
                    defaultBranchRef: { name: "main" },
                    primaryLanguage: { name: "TypeScript", color: "#3178c6" },
                    licenseInfo: { spdxId: "MIT" },
                    issues: { totalCount: 3 },
                    repositoryTopics: { nodes: [{ topic: { name: "workers" } }] },
                  },
                ],
              },
              repositories: {
                nodes: [
                  {
                    name: "core",
                    isPrivate: false,
                    description: "Core runtime",
                    stargazerCount: 120,
                    viewerHasStarred: false,
                    updatedAt: "2026-12-20T00:00:00Z",
                    homepageUrl: null,
                    isArchived: false,
                    defaultBranchRef: { name: "main" },
                    primaryLanguage: { name: "TypeScript", color: "#3178c6" },
                    licenseInfo: { spdxId: "MIT" },
                    issues: { totalCount: 3 },
                    repositoryTopics: { nodes: [{ topic: { name: "workers" } }] },
                  },
                  {
                    name: "internal-secret",
                    isPrivate: true,
                    description: "Should be filtered out",
                    stargazerCount: 0,
                    viewerHasStarred: false,
                    updatedAt: "2026-12-20T00:00:00Z",
                    homepageUrl: null,
                    isArchived: false,
                    defaultBranchRef: { name: "main" },
                    primaryLanguage: null,
                    licenseInfo: null,
                    issues: { totalCount: 0 },
                    repositoryTopics: { nodes: [] },
                  },
                ],
              },
              orgProfileRepo: {
                isPrivate: false,
                defaultBranchRef: { name: "main" },
                profileReadme: { text: "# Welcome to Acme\n\n![logo](./logo.png)" },
                rootReadme: null,
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const res = await app.request(
      "https://gitflare.example/api/profile",
      { method: "GET" },
      { ...BASE_ENV, GITHUB_PUBLIC_READ_TOKEN: "ghp_test_token" }
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as ProfileData;
    expect(data.accountType).toBe("Organization");
    expect(data.login).toBe("acme-org");
    expect(data.name).toBe("Acme Open Source");
    expect(data.bio).toBe("Building edge-native tools.");
    expect(data.profileReadme).toContain("# Welcome to Acme");
    expect(data.profileReadmeRepo).toBe(".github");
    expect(data.profileReadmePath).toBe("profile/README.md");
    expect(data.repos).toHaveLength(1);
    expect(data.repos[0].name).toBe("core");
    expect(data.repos[0].pinned).toBe(true);

    const [, init] = fetchSpy.mock.calls[0];
    expect(String(init?.body)).toContain("repositoryOwner(login: $login)");
  });

  it("loads a GitHub Organization via REST fallback and renders SSR homepage properly", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/users/acme-org")) {
        return new Response(
          JSON.stringify({
            type: "Organization",
            login: "acme-org",
            name: "Acme Open Source",
            avatar_url: "https://avatars.githubusercontent.com/u/99",
            bio: null,
            location: "Earth",
            blog: "https://acme.example",
            company: null,
            followers: 0,
            following: 0,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.endsWith("/orgs/acme-org")) {
        return new Response(
          JSON.stringify({
            name: "Acme Open Source",
            description: "Org description from /orgs endpoint",
            location: "San Francisco",
            blog: "https://acme.example",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url.includes("/orgs/acme-org/repos")) {
        return new Response(
          JSON.stringify([
            {
              name: ".github",
              private: false,
              description: "Org profile repo",
              language: null,
              stargazers_count: 1,
              default_branch: "main",
              license: null,
              updated_at: "2026-12-20T00:00:00Z",
              homepage: null,
              topics: [],
              open_issues_count: 0,
              archived: false,
            },
            {
              name: "edge-sdk",
              private: false,
              description: "Edge SDK for Workers",
              language: "TypeScript",
              stargazers_count: 88,
              default_branch: "main",
              license: { spdx_id: "Apache-2.0" },
              updated_at: "2026-12-21T00:00:00Z",
              homepage: null,
              topics: ["edge"],
              open_issues_count: 2,
              archived: false,
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (url === "https://raw.githubusercontent.com/acme-org/.github/main/profile/README.md") {
        return new Response("# Acme Org Profile\n\n![banner](./banner.png)", { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const res = await app.request(
      "https://gitflare.example/",
      {
        method: "GET",
        headers: { Cookie: "forge_lang=en" },
      },
      BASE_ENV
    );

    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<title>Acme Open Source (@acme-org) — Gitflare</title>");
    expect(html).toContain("Org description from /orgs endpoint");
    expect(html).toContain("Organization");
    expect(html).toContain("edge-sdk");
    expect(html).toContain("Acme Org Profile");
    expect(html).toContain("/api/repos/.github/raw/main/profile/banner.png");
    const renderedBody = html.split('<script id="__INITIAL_DATA__"')[0];
    expect(renderedBody).not.toContain("followers");
  });
});
