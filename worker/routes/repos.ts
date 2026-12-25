import { Hono } from "hono";
import type {
  BlobResponse,
  CommitDetail,
  CommitSummary,
  ReleaseItem,
  RepoDetail,
  TreeEntry,
  TreeResponse,
} from "../../shared/types";
import { ApiError, GITFLARE_USER_AGENT, requireOwner, validateRepoName } from "../lib/constants";
import type { AppEnv } from "../lib/env";
import {
  assertPublicRepoObject,
  ensurePublicRepo,
  githubRest,
  requireUserToken,
} from "../lib/github";
import {
  handleCachedRawRepoImage,
  resolveBlobCachedImageUrl,
  resolveMarkdownImageMap,
} from "../lib/repo-image-cache";

const repos = new Hono<AppEnv>();

function decodeBase64Utf8(b64: string): string {
  const clean = b64.replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(bytes);
}

function guessMimeHint(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico"].includes(ext)) return `image/${ext === "jpg" ? "jpeg" : ext}`;
  if (ext === "pdf") return "application/pdf";
  if (["zip", "gz", "tar", "wasm", "exe", "bin", "mp4", "mp3", "woff2", "ttf"].includes(ext)) {
    return "application/octet-stream";
  }
  return "text/plain";
}

function isBinaryFilename(filename: string): boolean {
  const mime = guessMimeHint(filename);
  return mime !== "text/plain";
}

function mapCommit(raw: {
  sha: string;
  commit: { message: string; author: { name: string; date: string } };
  author: { login: string; avatar_url: string } | null;
}): CommitSummary {
  const [title, ...rest] = raw.commit.message.split("\n");
  return {
    sha: raw.sha,
    shortSha: raw.sha.slice(0, 7),
    message: title,
    messageBody: rest.join("\n").trim(),
    authorName: raw.commit.author.name,
    authorLogin: raw.author?.login ?? null,
    authorAvatarUrl: raw.author?.avatar_url ?? null,
    date: raw.commit.author.date,
  };
}

// Repository detail + branches/tags + latest release + star state
repos.get("/:repo", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));

  const [meta, branches, tags] = await Promise.all([
    githubRest<{
      name: string;
      private: boolean;
      description: string | null;
      language: string | null;
      stargazers_count: number;
      default_branch: string;
      license: { spdx_id: string | null } | null;
      updated_at: string;
      homepage: string | null;
      topics?: string[];
      open_issues_count: number;
      archived: boolean;
    }>(c, `/repos/${owner}/${repoName}`, { cacheTtlSec: 30 }),
    githubRest<Array<{ name: string }>>(c, `/repos/${owner}/${repoName}/branches?per_page=100`, { cacheTtlSec: 60 }).catch(() => []),
    githubRest<Array<{ name: string }>>(c, `/repos/${owner}/${repoName}/tags?per_page=50`, { cacheTtlSec: 60 }).catch(() => []),
  ]);

  assertPublicRepoObject(meta);

  let latestRelease: RepoDetail["latestRelease"] = null;
  try {
    const rel = await githubRest<{ tag_name: string; name: string; published_at: string }>(
      c,
      `/repos/${owner}/${repoName}/releases/latest`,
      { cacheTtlSec: 120 }
    );
    latestRelease = { tagName: rel.tag_name, name: rel.name || rel.tag_name, publishedAt: rel.published_at };
  } catch {
    latestRelease = null;
  }

  let starred = false;
  const session = c.get("session");
  if (session?.accessToken) {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie");
    try {
      await githubRest(c, `/user/starred/${owner}/${repoName}`, {
        token: session.accessToken,
        bypassCache: true,
      });
      starred = true;
    } catch {
      starred = false;
    }
  }

  const detail: RepoDetail = {
    name: meta.name,
    description: meta.description,
    language: meta.language,
    languageColor: null,
    stars: meta.stargazers_count,
    starred,
    defaultBranch: meta.default_branch || "main",
    license: meta.license?.spdx_id && meta.license.spdx_id !== "NOASSERTION" ? meta.license.spdx_id : null,
    updatedAt: meta.updated_at,
    homepage: meta.homepage || null,
    topics: meta.topics ?? [],
    openIssuesCount: meta.open_issues_count,
    archived: meta.archived,
    branches: branches.map((b) => b.name),
    tags: tags.map((t) => t.name),
    latestRelease,
  };

  return c.json(detail);
});

// Directory tree + README + latest commit for that path
repos.get("/:repo/tree", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  const repoInfo = await ensurePublicRepo(c, repoName);

  const ref = c.req.query("ref") || repoInfo.default_branch || "main";
  const path = (c.req.query("path") || "").replace(/^\/+|\/+$/g, "");
  const encodedPath = path ? `/${path.split("/").map(encodeURIComponent).join("/")}` : "";

  const [contents, commits] = await Promise.all([
    githubRest<
      | Array<{ name: string; path: string; type: string; size: number; sha: string }>
      | { name: string; path: string; type: string; size: number; sha: string }
    >(c, `/repos/${owner}/${repoName}/contents${encodedPath}?ref=${encodeURIComponent(ref)}`, { cacheTtlSec: 30 }),
    githubRest<
      Array<{
        sha: string;
        commit: { message: string; author: { name: string; date: string } };
        author: { login: string; avatar_url: string } | null;
      }>
    >(
      c,
      `/repos/${owner}/${repoName}/commits?sha=${encodeURIComponent(ref)}${path ? `&path=${encodeURIComponent(path)}` : ""}&per_page=1`,
      { cacheTtlSec: 30 }
    ).catch(() => []),
  ]);

  if (!Array.isArray(contents)) {
    throw new ApiError(400, "Target path is a file, not a directory");
  }

  const entries: TreeEntry[] = contents
    .map((item) => ({
      name: item.name,
      path: item.path,
      type: (item.type === "dir" || item.type === "symlink" || item.type === "submodule" ? item.type : "file") as TreeEntry["type"],
      size: item.size,
      sha: item.sha,
    }))
    .sort((a, b) => {
      if (a.type === "dir" && b.type !== "dir") return -1;
      if (a.type !== "dir" && b.type === "dir") return 1;
      return a.name.localeCompare(b.name);
    });

  let readme: TreeResponse["readme"] = null;
  const readmeItem = entries.find((e) => e.type === "file" && /^readme(\.(md|markdown|txt))?$/i.test(e.name));
  if (readmeItem) {
    try {
      const encodedReadmePath = readmeItem.path.split("/").map(encodeURIComponent).join("/");
      const readmeBlob = await githubRest<{ content?: string; encoding?: string }>(
        c,
        `/repos/${owner}/${repoName}/contents/${encodedReadmePath}?ref=${encodeURIComponent(ref)}`,
        { cacheTtlSec: 60 }
      );
      if (readmeBlob.content && readmeBlob.encoding === "base64") {
        const readmeContent = decodeBase64Utf8(readmeBlob.content);
        const imageMap = await resolveMarkdownImageMap(c, {
          owner,
          repoName,
          refName: ref,
          baseDir: path,
          content: readmeContent,
          commitSha: commits[0]?.sha ?? null,
        });
        readme = {
          name: readmeItem.name,
          path: readmeItem.path,
          content: readmeContent,
          ...(imageMap ? { imageMap } : {}),
        };
      }
    } catch {
      readme = null;
    }
  }

  const result: TreeResponse = {
    ref,
    path,
    entries,
    readme,
    latestCommit: commits[0] ? mapCommit(commits[0]) : null,
  };
  return c.json(result);
});

// Single file blob metadata + text content (handles >1MB & binary gracefully)
repos.get("/:repo/blob", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  const repoInfo = await ensurePublicRepo(c, repoName);

  const ref = c.req.query("ref") || repoInfo.default_branch || "main";
  const path = (c.req.query("path") || "").replace(/^\/+|\/+$/g, "");
  if (!path) throw new ApiError(400, "Missing file path");

  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const item = await githubRest<{
    name: string;
    path: string;
    sha: string;
    size: number;
    type: string;
    content?: string;
    encoding?: string;
  }>(c, `/repos/${owner}/${repoName}/contents/${encodedPath}?ref=${encodeURIComponent(ref)}`, { cacheTtlSec: 60 });

  if (Array.isArray(item) || item.type !== "file") {
    throw new ApiError(400, "Target path is not a file");
  }

  const mimeHint = guessMimeHint(item.name);
  const isTooLarge = item.size > 1024 * 1024 || (!item.content && item.size > 0);
  const isBinary = isBinaryFilename(item.name);

  let content: string | null = null;
  if (!isTooLarge && !isBinary && item.content && item.encoding === "base64") {
    content = decodeBase64Utf8(item.content);
  }

  const rawUrl = `/api/repos/${encodeURIComponent(repoName)}/raw/${encodeURIComponent(ref)}/${encodedPath}`;
  const cachedImageUrl = mimeHint.startsWith("image/")
    ? await resolveBlobCachedImageUrl(c, {
        owner,
        repoName,
        ref,
        path: item.path,
      })
    : null;

  const result: BlobResponse = {
    ref,
    path: item.path,
    name: item.name,
    sha: item.sha,
    size: item.size,
    isBinary,
    isTooLarge,
    mimeHint,
    content,
    rawUrl,
    ...(cachedImageUrl ? { cachedImageUrl } : {}),
  };
  return c.json(result);
});

// Streaming raw file proxy for README relative images and large/binary blobs
repos.get("/:repo/raw/:ref/:path{.+}", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  const ref = c.req.param("ref");
  const filePath = (c.req.param("path") || "").replace(/^\/+/, "");

  if (!ref || !filePath || filePath.includes("..")) {
    throw new ApiError(400, "Invalid raw file path");
  }

  // Strictly verify repository is public first
  await ensurePublicRepo(c, repoName);

  // Plan B: R2 cache hit -> 302 to R2 public URL; cache miss -> fetch, validate, cache & return
  const cachedRes = await handleCachedRawRepoImage(c, {
    owner,
    repoName,
    ref,
    filePath,
  });
  if (cachedRes) return cachedRes;

  const encodedPath = filePath.split("/").map(encodeURIComponent).join("/");
  const upstreamUrl = `https://raw.githubusercontent.com/${owner}/${repoName}/${encodeURIComponent(ref)}/${encodedPath}`;

  const upstream = await fetch(upstreamUrl, {
    headers: { "User-Agent": GITFLARE_USER_AGENT },
  });

  if (!upstream.ok) {
    throw new ApiError(upstream.status, "Raw file not found");
  }

  const filename = filePath.split("/").pop() || "";
  const safeContentType =
    filename.toLowerCase().endsWith(".svg") || filename.toLowerCase().endsWith(".html")
      ? "text/plain; charset=utf-8"
      : upstream.headers.get("content-type") || "application/octet-stream";

  return new Response(upstream.body, {
    status: 200,
    headers: {
      "Content-Type": safeContentType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=300",
    },
  });
});

// Commit history
repos.get("/:repo/commits", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  const repoInfo = await ensurePublicRepo(c, repoName);

  const ref = c.req.query("ref") || repoInfo.default_branch || "main";
  const page = Math.max(1, Number(c.req.query("page") || "1") || 1);

  const list = await githubRest<
    Array<{
      sha: string;
      commit: { message: string; author: { name: string; date: string } };
      author: { login: string; avatar_url: string } | null;
    }>
  >(c, `/repos/${owner}/${repoName}/commits?sha=${encodeURIComponent(ref)}&per_page=30&page=${page}`, {
    cacheTtlSec: 30,
  });

  return c.json({
    ref,
    page,
    commits: list.map(mapCommit),
  });
});

// Single commit detail & file diffs
repos.get("/:repo/commits/:sha", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  const sha = c.req.param("sha");
  if (!/^[a-fA-F0-9]{4,40}$/.test(sha)) {
    throw new ApiError(400, "Invalid commit SHA");
  }
  await ensurePublicRepo(c, repoName);

  const raw = await githubRest<{
    sha: string;
    commit: { message: string; author: { name: string; date: string } };
    author: { login: string; avatar_url: string } | null;
    stats?: { additions: number; deletions: number };
    files?: Array<{
      filename: string;
      previous_filename?: string;
      status: string;
      additions: number;
      deletions: number;
      changes: number;
      patch?: string;
    }>;
  }>(c, `/repos/${owner}/${repoName}/commits/${sha}`, { cacheTtlSec: 300 });

  const detail: CommitDetail = {
    ...mapCommit(raw),
    additions: raw.stats?.additions ?? 0,
    deletions: raw.stats?.deletions ?? 0,
    files: (raw.files ?? []).map((f) => ({
      filename: f.filename,
      previousFilename: f.previous_filename,
      status: f.status,
      additions: f.additions,
      deletions: f.deletions,
      changes: f.changes,
      patch: f.patch ?? null,
    })),
  };
  return c.json(detail);
});

// Releases list (asset download URLs redirect directly to GitHub)
repos.get("/:repo/releases", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  await ensurePublicRepo(c, repoName);

  const rawList = await githubRest<
    Array<{
      id: number;
      tag_name: string;
      name: string | null;
      body: string | null;
      draft: boolean;
      prerelease: boolean;
      published_at: string;
      html_url: string;
      tarball_url: string;
      zipball_url: string;
      author: { login: string; avatar_url: string } | null;
      assets: Array<{
        id: number;
        name: string;
        size: number;
        download_count: number;
        browser_download_url: string;
      }>;
    }>
  >(c, `/repos/${owner}/${repoName}/releases?per_page=30`, { cacheTtlSec: 60 });

  const items: ReleaseItem[] = rawList
    .filter((r) => !r.draft)
    .map((r) => ({
      id: r.id,
      tagName: r.tag_name,
      name: r.name || r.tag_name,
      body: r.body || "",
      draft: r.draft,
      prerelease: r.prerelease,
      authorLogin: r.author?.login ?? owner,
      authorAvatarUrl: r.author?.avatar_url ?? "",
      publishedAt: r.published_at,
      htmlUrl: r.html_url,
      tarballUrl: r.tarball_url,
      zipballUrl: r.zipball_url,
      assets: r.assets.map((a) => ({
        id: a.id,
        name: a.name,
        size: a.size,
        downloadCount: a.download_count,
        browserDownloadUrl: a.browser_download_url,
      })),
    }));

  return c.json({ releases: items });
});

// Star & Unstar synced with GitHub (requires GitHub App Starring: Read & write)
repos.put("/:repo/star", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  const token = requireUserToken(c);
  await ensurePublicRepo(c, repoName);

  await githubRest(c, `/user/starred/${owner}/${repoName}`, {
    method: "PUT",
    token,
    bypassCache: true,
  });
  return c.json({ starred: true });
});

repos.delete("/:repo/star", async (c) => {
  const owner = requireOwner(c.env);
  const repoName = validateRepoName(c.req.param("repo"));
  const token = requireUserToken(c);
  await ensurePublicRepo(c, repoName);

  await githubRest(c, `/user/starred/${owner}/${repoName}`, {
    method: "DELETE",
    token,
    bypassCache: true,
  });
  return c.json({ starred: false });
});

export default repos;
