import type { Context } from "hono";
import type {
  BlobResponse,
  CommitDetail,
  CommitFileChange,
  CommitSummary,
  IssueDetail,
  IssueSummary,
  ProfileData,
  PullDetail,
  PullSummary,
  ReleaseItem,
  RepoDetail,
  SsrInitialData,
  TreeResponse,
} from "../../shared/types";
import { renderAppHtml } from "../../src/entry-server";
import { getSiteConfig, REPO_NAME_RE } from "../lib/constants";
import type { AppEnv } from "../lib/env";
import { parseCookieHeader, resolveSession } from "../lib/session";

const ROBOTS_TXT = [
  "# Disallow crawling repository file blob pages (/*/blob/*) by default.",
  "# Googlebot crawls individual source files very aggressively, which can quickly",
  "# exhaust Cloudflare Workers request quotas for self-hosted deployments, so this",
  "# is pre-restricted upstream.",
  "#",
  "# 默认限制所有爬虫抓取仓库文件详情页（/*/blob/*）：",
  "# Google 爬虫抓取极为激进，部分使用者的 Cloudflare Workers 额度已接近耗尽，",
  "# 因此在上游预设限制以保护额度。",
  "",
  "User-agent: *",
  "Allow: /",
  "Disallow: /api/",
  "Disallow: /*/blob/*",
  "",
].join("\n");

const REPO_SUBROUTES = new Set(["tree", "blob", "commits", "commit", "issues", "pulls", "pull", "releases"]);

const FALLBACK_TEMPLATE = `<!doctype html>
<html lang="zh-CN" data-theme="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <!--ssr-head-->
  </head>
  <body>
    <div id="root"><!--ssr-outlet--></div>
    <!--ssr-data-->
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>`;

let cachedProdTemplate: string | null = null;

function getEdgeCache(): Cache | null {
  try {
    return (caches as unknown as { default?: Cache })?.default ?? null;
  } catch {
    return null;
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function serializeInitialData(data: SsrInitialData): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export interface SeoMeta {
  siteName: string;
  title: string;
  description: string;
  url: string;
  image?: string;
}

function buildHeadTags(meta: SeoMeta): string {
  const siteName = escapeHtmlAttr(meta.siteName);
  const title = escapeHtmlAttr(meta.title);
  const desc = escapeHtmlAttr(meta.description.slice(0, 220));
  const url = escapeHtmlAttr(meta.url);
  const lines = [
    `<title>${title}</title>`,
    `<meta name="description" content="${desc}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${siteName}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${desc}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${desc}" />`,
  ];
  if (meta.image) {
    lines.push(`<meta property="og:image" content="${escapeHtmlAttr(meta.image)}" />`);
  }
  return lines.join("\n    ");
}

async function loadHtmlTemplate(c: Context<AppEnv>): Promise<string> {
  if (cachedProdTemplate) return cachedProdTemplate;
  if (!c.env.ASSETS) return FALLBACK_TEMPLATE;

  for (const candidate of ["/index.html", "/"]) {
    try {
      const assetUrl = new URL(candidate, c.req.url);
      const res = await c.env.ASSETS.fetch(new Request(assetUrl.toString()));
      if (res.ok) {
        const html = await res.text();
        if (html.includes("<!--ssr-outlet-->")) {
          if (!html.includes("/@vite/client")) {
            cachedProdTemplate = html;
          }
          return html;
        }
      }
    } catch {
      // try next candidate
    }
  }
  return FALLBACK_TEMPLATE;
}

type InternalApiFetcher = (apiPath: string) => Promise<Response>;

async function fetchJsonOrNull<T>(fetcher: InternalApiFetcher, apiPath: string): Promise<{ status: number; data: T | null }> {
  try {
    const res = await fetcher(apiPath);
    if (!res.ok) return { status: res.status, data: null };
    return { status: res.status, data: (await res.json()) as T };
  } catch {
    return { status: 500, data: null };
  }
}

export async function handleSsrRequest(
  c: Context<AppEnv>,
  internalFetch: InternalApiFetcher
): Promise<Response> {
  const url = new URL(c.req.url);
  const pathname = url.pathname;

  // Serve clean robots.txt for search engines
  if (pathname === "/robots.txt") {
    return c.text(ROBOTS_TXT, 200, {
      "Cache-Control": "public, max-age=3600",
    });
  }

  // Do not SSR missing static/browser probe files as repository pages
  if (
    pathname.startsWith("/_static/") ||
    pathname === "/favicon.ico" ||
    pathname.startsWith("/apple-touch-icon") ||
    pathname === "/site.webmanifest"
  ) {
    return c.text("Not found", 404);
  }

  const site = getSiteConfig(c.env);
  const { owner, siteName, configured } = site;
  const segments = pathname.split("/").filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });

  // Real HTTP 302 redirect for /{owner}/{repo}/* -> /{repo}/* (except profile repo subroutes)
  if (configured && segments.length >= 2 && segments[0].toLowerCase() === owner.toLowerCase()) {
    const second = segments[1];
    if (!REPO_SUBROUTES.has(second)) {
      const targetPath = `/${segments.slice(1).map(encodeURIComponent).join("/")}${url.search}`;
      return c.redirect(targetPath, 302);
    }
  }

  const cookies = parseCookieHeader(c.req.header("cookie"));
  const theme: "dark" | "light" = cookies["forge_theme"] === "light" ? "light" : "dark";
  const lang: "zh" | "en" = cookies["forge_lang"] === "en" ? "en" : "zh";

  const session = await resolveSession(c);
  c.set("session", session);
  const isAuthenticated = Boolean(session);
  const isSetupRoute = pathname === "/_setup" || !configured;

  // Anonymous edge HTML cache check (never cache setup/diagnostic pages)
  const edgeCache = getEdgeCache();
  const cacheKey = new Request(
    `https://cache.internal/ssr/${theme}/${lang}${pathname}${url.search}`,
    { method: "GET" }
  );
  if (!isAuthenticated && !isSetupRoute && edgeCache) {
    const cached = await edgeCache.match(cacheKey);
    if (cached) return cached;
  }

  const initialData: SsrInitialData = {
    auth: {
      authenticated: isAuthenticated,
      user: session?.user ?? null,
      site,
    },
    site,
    theme,
    lang,
    origin: url.origin,
  };

  let httpStatus = 200;
  let seo: SeoMeta = {
    siteName,
    title: configured ? `@${owner} — ${siteName}` : `Setup Guide — ${siteName}`,
    description: configured
      ? `Public Git repositories of @${owner} hosted via Cloudflare Workers & GitHub API.`
      : `${siteName} first-run configuration guide for Cloudflare Workers.`,
    url: url.toString(),
  };

  const isProfileRoute =
    configured &&
    (segments.length === 0 ||
      (segments.length === 1 && segments[0].toLowerCase() === owner.toLowerCase()));

  if (isSetupRoute) {
    seo = {
      siteName,
      title: `Setup Guide — ${siteName}`,
      description: `Configure ${siteName} on Cloudflare Workers: GITHUB_OWNER, GitHub App OAuth, and optional R2 uploads.`,
      url: url.toString(),
    };
  } else if (isProfileRoute) {
    const profRes = await fetchJsonOrNull<ProfileData>(internalFetch, "/api/profile");
    if (profRes.data) {
      initialData.profile = profRes.data;
      seo = {
        siteName,
        title: `${profRes.data.name || profRes.data.login} (@${profRes.data.login}) — ${siteName}`,
        description: profRes.data.bio || seo.description,
        url: url.toString(),
        image: profRes.data.avatarUrl,
      };
    }
  } else if (segments.length >= 1 && REPO_NAME_RE.test(segments[0])) {
    const repoName = segments[0];
    const repoRes = await fetchJsonOrNull<RepoDetail>(
      internalFetch,
      `/api/repos/${encodeURIComponent(repoName)}`
    );

    if (repoRes.status === 404 || !repoRes.data) {
      httpStatus = repoRes.status === 404 ? 404 : 200;
      if (repoRes.status === 404) {
        initialData.notFound = true;
        seo.title = `404 · ${repoName} — ${siteName}`;
      }
    } else {
      const repo = repoRes.data;
      initialData.repo = repo;
      seo = {
        siteName,
        title: `${owner}/${repo.name} — ${siteName}`,
        description: repo.description || `Public repository ${owner}/${repo.name} on ${siteName}`,
        url: url.toString(),
      };

      const sub = segments[1];
      if (!sub) {
        const ref = repo.defaultBranch || "main";
        const treeRes = await fetchJsonOrNull<TreeResponse>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/tree?ref=${encodeURIComponent(ref)}`
        );
        if (treeRes.data) {
          initialData.tree = { key: `${repo.name.toLowerCase()}:${ref}:`, data: treeRes.data };
        }
      } else if (sub === "tree" && segments[2]) {
        const ref = segments[2];
        const path = segments.slice(3).join("/");
        const qs = new URLSearchParams({ ref });
        if (path) qs.set("path", path);
        const treeRes = await fetchJsonOrNull<TreeResponse>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/tree?${qs.toString()}`
        );
        if (treeRes.data) {
          initialData.tree = { key: `${repo.name.toLowerCase()}:${ref}:${path}`, data: treeRes.data };
          if (path) seo.title = `${path} · ${owner}/${repo.name} — ${siteName}`;
        }
      } else if (sub === "blob" && segments[2] && segments.length >= 4) {
        const ref = segments[2];
        const path = segments.slice(3).join("/");
        const qs = new URLSearchParams({ ref, path });
        const blobRes = await fetchJsonOrNull<BlobResponse>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/blob?${qs.toString()}`
        );
        if (blobRes.data) {
          initialData.blob = { key: `${repo.name.toLowerCase()}:${ref}:${path}`, data: blobRes.data };
          seo.title = `${path} at ${ref} · ${owner}/${repo.name}`;
        }
      } else if (sub === "commits") {
        const ref = segments[2] || repo.defaultBranch || "main";
        const commitsRes = await fetchJsonOrNull<{ commits: CommitSummary[] }>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/commits?ref=${encodeURIComponent(ref)}&page=1`
        );
        if (commitsRes.data) {
          initialData.commits = { key: `${repo.name.toLowerCase()}:${ref}:1`, data: commitsRes.data.commits };
          seo.title = `Commits · ${owner}/${repo.name} — ${siteName}`;
        }
      } else if (sub === "commit" && segments[2]) {
        const sha = segments[2];
        const commitRes = await fetchJsonOrNull<CommitDetail>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/commits/${encodeURIComponent(sha)}`
        );
        if (commitRes.data) {
          initialData.commitDetail = { key: `${repo.name.toLowerCase()}:${sha}`, data: commitRes.data };
          seo.title = `${commitRes.data.message} · ${commitRes.data.shortSha} · ${owner}/${repo.name}`;
        } else if (commitRes.status === 404) {
          httpStatus = 404;
        }
      } else if (sub === "issues" && segments.length === 2) {
        const issuesRes = await fetchJsonOrNull<{ issues: IssueSummary[] }>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/issues?state=open`
        );
        if (issuesRes.data) {
          initialData.issues = { key: `${repo.name.toLowerCase()}:open`, data: issuesRes.data.issues };
          seo.title = `Issues · ${owner}/${repo.name} — ${siteName}`;
        }
      } else if (sub === "issues" && segments[2] && /^\d+$/.test(segments[2])) {
        const num = Number(segments[2]);
        const issueRes = await fetchJsonOrNull<IssueDetail>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/issues/${num}`
        );
        if (issueRes.data) {
          initialData.issueDetail = { key: `${repo.name.toLowerCase()}:${num}`, data: issueRes.data };
          seo.title = `${issueRes.data.title} · Issue #${num} · ${owner}/${repo.name}`;
          seo.description = issueRes.data.body.replace(/\s+/g, " ").trim() || seo.description;
        } else if (issueRes.status === 404) {
          httpStatus = 404;
        }
      } else if (sub === "pulls" && segments.length === 2) {
        const pullsRes = await fetchJsonOrNull<{ pulls: PullSummary[] }>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/pulls?state=open`
        );
        if (pullsRes.data) {
          initialData.pulls = { key: `${repo.name.toLowerCase()}:open`, data: pullsRes.data.pulls };
          seo.title = `Pull Requests · ${owner}/${repo.name} — ${siteName}`;
        }
      } else if (sub === "pull" && segments[2] && /^\d+$/.test(segments[2])) {
        const num = Number(segments[2]);
        const pullRes = await fetchJsonOrNull<PullDetail>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/pulls/${num}`
        );
        if (pullRes.data) {
          initialData.pullDetail = { key: `${repo.name.toLowerCase()}:${num}`, data: pullRes.data };
          seo.title = `${pullRes.data.title} · PR #${num} · ${owner}/${repo.name}`;
          seo.description = pullRes.data.body.replace(/\s+/g, " ").trim() || seo.description;
          // Prefetch PR diff files on SSR for normal PRs (<= 30 files) to eliminate client re-fetch
          if (segments[3] === "files" && pullRes.data.changedFiles <= 30) {
            const filesRes = await fetchJsonOrNull<{ files: CommitFileChange[] }>(
              internalFetch,
              `/api/repos/${encodeURIComponent(repo.name)}/pulls/${num}/files`
            );
            if (filesRes.data) {
              initialData.pullFiles = { key: `${repo.name.toLowerCase()}:${num}`, data: filesRes.data.files };
            }
          }
        } else if (pullRes.status === 404) {
          httpStatus = 404;
        }
      } else if (sub === "releases") {
        const relRes = await fetchJsonOrNull<{ releases: ReleaseItem[] }>(
          internalFetch,
          `/api/repos/${encodeURIComponent(repo.name)}/releases`
        );
        if (relRes.data) {
          initialData.releases = { key: repo.name.toLowerCase(), data: relRes.data.releases };
          seo.title = `Releases · ${owner}/${repo.name} — ${siteName}`;
        }
      }
    }
  }

  const template = await loadHtmlTemplate(c);
  const appHtml = renderAppHtml(`${pathname}${url.search}`, initialData);
  const dataTag = `<script id="__INITIAL_DATA__" type="application/json">${serializeInitialData(initialData)}</script>`;

  const finalHtml = template
    .replace(/lang="[^"]*"/, `lang="${lang === "zh" ? "zh-CN" : "en"}"`)
    .replace(/data-theme="[^"]*"/, `data-theme="${theme}"`)
    .replace("<!--ssr-head-->", buildHeadTags(seo))
    .replace("<!--ssr-outlet-->", appHtml)
    .replace("<!--ssr-data-->", dataTag);

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    Vary: "Cookie",
  });

  if (isAuthenticated || isSetupRoute || httpStatus !== 200) {
    headers.set("Cache-Control", "no-store");
  } else {
    headers.set("Cache-Control", "public, max-age=0, s-maxage=30, stale-while-revalidate=60");
  }

  const response = new Response(finalHtml, { status: httpStatus, headers });

  if (!isAuthenticated && !isSetupRoute && httpStatus === 200 && edgeCache) {
    c.executionCtx.waitUntil(edgeCache.put(cacheKey, response.clone()));
  }

  return response;
}
