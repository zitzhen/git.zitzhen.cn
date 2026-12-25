export type CacheableImageExt = "png" | "jpg" | "gif" | "webp";

export interface RepoImageTarget {
  kind: "repo";
  canonicalKey: string;
  repo: string;
  ref: string;
  path: string;
  ext: CacheableImageExt;
  sourceType: "relative" | "github-absolute";
}

export interface GhAssetImageTarget {
  kind: "gh-asset";
  canonicalKey: string;
  url: string;
  ext: CacheableImageExt | null;
}

export type CacheableImageTarget = RepoImageTarget | GhAssetImageTarget;

export interface ClassifyImageContext {
  owner?: string;
  repoName?: string;
  refName?: string;
  baseDir?: string;
  allowGhAssets?: boolean;
}

const REPO_NAME_SAFE_RE = /^[A-Za-z0-9._-]+$/;
const GH_ATTACHMENT_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

export function resolveRelativePath(baseDir: string, relative: string): string {
  const stack = baseDir ? baseDir.split("/").filter(Boolean) : [];
  for (const seg of relative.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") stack.pop();
    else stack.push(seg);
  }
  return stack.join("/");
}

export function stripQueryAndHash(url: string): string {
  return url.split("#")[0].split("?")[0];
}

export function normalizeCacheableExt(pathOrUrl: string): CacheableImageExt | null {
  const clean = stripQueryAndHash(pathOrUrl).trim();
  const lastSeg = clean.split("/").pop() || "";
  const dot = lastSeg.lastIndexOf(".");
  if (dot <= 0 || dot === lastSeg.length - 1) return null;
  const ext = lastSeg.slice(dot + 1).toLowerCase();
  if (ext === "png") return "png";
  if (ext === "jpg" || ext === "jpeg") return "jpg";
  if (ext === "gif") return "gif";
  if (ext === "webp") return "webp";
  return null;
}

function decodePathSafely(rawPath: string): string | null {
  const segments = rawPath.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const decoded: string[] = [];
  for (const seg of segments) {
    let val = seg;
    try {
      val = decodeURIComponent(seg);
    } catch {
      val = seg;
    }
    if (!val || val === "." || val === ".." || val.includes("\\") || val.includes("\0") || val.includes("/")) {
      return null;
    }
    decoded.push(val);
  }
  return decoded.join("/");
}

function splitRefAndPath(parts: string[]): { ref: string; path: string } | null {
  if (parts.length < 2) return null;
  let ref = "";
  let fileParts: string[] = [];

  if (parts[0] === "refs" && (parts[1] === "heads" || parts[1] === "tags") && parts.length >= 4) {
    ref = parts[2];
    fileParts = parts.slice(3);
  } else {
    ref = parts[0];
    fileParts = parts.slice(1);
  }

  try {
    ref = decodeURIComponent(ref);
  } catch {
    // keep raw ref
  }
  if (!ref || ref === "." || ref === ".." || ref.includes("..") || ref.includes("\\")) {
    return null;
  }

  const path = decodePathSafely(fileParts.join("/"));
  if (!path) return null;
  return { ref, path };
}

export function buildRepoImageCanonicalKey(repo: string, ref: string, path: string): string {
  return `repo:${repo.toLowerCase()}:${ref}:${path}`;
}

export function encodeRepoPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function buildRawRepoImagePath(repo: string, ref: string, path: string): string {
  return `/api/repos/${encodeURIComponent(repo)}/raw/${encodeURIComponent(ref)}/${encodeRepoPath(path)}`;
}

export function classifyCacheableImageUrl(
  rawUrl: string,
  ctx: ClassifyImageContext
): CacheableImageTarget | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (/^(mailto:|data:|javascript:|blob:|#|\/\/)/i.test(trimmed)) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:") return null;

    const host = parsed.hostname.toLowerCase();
    const segments = parsed.pathname.split("/").filter(Boolean);

    // 1. raw.githubusercontent.com/{owner}/{repo}/{ref}/{path}
    if (host === "raw.githubusercontent.com") {
      if (!ctx.owner || segments.length < 4) return null;
      const [urlOwner, urlRepo, ...rest] = segments;
      if (urlOwner.toLowerCase() !== ctx.owner.toLowerCase()) return null;
      if (!REPO_NAME_SAFE_RE.test(urlRepo) || urlRepo === "." || urlRepo === "..") return null;

      const split = splitRefAndPath(rest);
      if (!split) return null;
      const ext = normalizeCacheableExt(split.path);
      if (!ext) return null;

      return {
        kind: "repo",
        canonicalKey: buildRepoImageCanonicalKey(urlRepo, split.ref, split.path),
        repo: urlRepo,
        ref: split.ref,
        path: split.path,
        ext,
        sourceType: "github-absolute",
      };
    }

    // 2. github.com/user-attachments/assets/{id} or github.com/{owner}/{repo}/(raw|blob?...raw=true)/...
    if (host === "github.com") {
      if (
        segments.length === 3 &&
        segments[0] === "user-attachments" &&
        segments[1] === "assets" &&
        GH_ATTACHMENT_ID_RE.test(segments[2])
      ) {
        if (ctx.allowGhAssets === false) return null;
        const canonicalUrl = `https://github.com/user-attachments/assets/${segments[2]}`;
        return {
          kind: "gh-asset",
          canonicalKey: `gh-asset:${canonicalUrl}`,
          url: canonicalUrl,
          ext: null,
        };
      }

      if (!ctx.owner || segments.length < 5) return null;
      const [urlOwner, urlRepo, mode, ...rest] = segments;
      if (urlOwner.toLowerCase() !== ctx.owner.toLowerCase()) return null;
      if (!REPO_NAME_SAFE_RE.test(urlRepo) || urlRepo === "." || urlRepo === "..") return null;

      const rawParam = parsed.searchParams.get("raw");
      const isRawRepoUrl =
        mode === "raw" || (mode === "blob" && (rawParam === "true" || rawParam === "1"));
      if (!isRawRepoUrl) return null;

      const split = splitRefAndPath(rest);
      if (!split) return null;
      const ext = normalizeCacheableExt(split.path);
      if (!ext) return null;

      return {
        kind: "repo",
        canonicalKey: buildRepoImageCanonicalKey(urlRepo, split.ref, split.path),
        repo: urlRepo,
        ref: split.ref,
        path: split.path,
        ext,
        sourceType: "github-absolute",
      };
    }

    // 3. user-images.githubusercontent.com/{userId}/{filename}
    if (host === "user-images.githubusercontent.com") {
      if (ctx.allowGhAssets === false) return null;
      if (segments.length < 2) return null;
      const ext = normalizeCacheableExt(parsed.pathname);
      if (!ext) return null;
      const canonicalUrl = `https://user-images.githubusercontent.com/${segments.join("/")}`;
      return {
        kind: "gh-asset",
        canonicalKey: `gh-asset:${canonicalUrl}`,
        url: canonicalUrl,
        ext,
      };
    }

    return null;
  }

  // Reject unknown URI schemes (e.g. ftp:, tel:)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;

  // Relative repository path
  if (!ctx.repoName) return null;
  const rawPath = stripQueryAndHash(trimmed);
  if (!rawPath) return null;

  const cleaned = rawPath.replace(/^\/+/, "");
  const resolvedRaw = rawPath.startsWith("/")
    ? resolveRelativePath("", cleaned)
    : resolveRelativePath(ctx.baseDir || "", cleaned);
  const resolved = decodePathSafely(resolvedRaw);
  if (!resolved) return null;

  const ext = normalizeCacheableExt(resolved);
  if (!ext) return null;

  const ref = ctx.refName || "main";
  return {
    kind: "repo",
    canonicalKey: buildRepoImageCanonicalKey(ctx.repoName, ref, resolved),
    repo: ctx.repoName,
    ref,
    path: resolved,
    ext,
    sourceType: "relative",
  };
}

function unescapeHtmlAttr(val: string): string {
  return val
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function stripMarkdownCodeBlocks(markdown: string): string {
  // Remove fenced code blocks (``` or ~~~) and inline code spans (`...`)
  return markdown
    .replace(/(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "\n")
    .replace(/`[^`\n]+`/g, "");
}

export function parseSrcSetUrls(srcSet: string): string[] {
  const urls: string[] = [];
  for (const part of srcSet.split(",")) {
    const candidate = part.trim();
    if (!candidate) continue;
    const urlToken = candidate.split(/\s+/)[0];
    if (urlToken) urls.push(urlToken);
  }
  return urls;
}

export function rewriteSrcSet(srcSet: string, rewriter: (url: string) => string): string {
  return srcSet
    .split(",")
    .map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return "";
      const spaceIdx = trimmed.search(/\s/);
      if (spaceIdx === -1) return rewriter(trimmed);
      const url = trimmed.slice(0, spaceIdx);
      const descriptor = trimmed.slice(spaceIdx).trim();
      return `${rewriter(url)} ${descriptor}`;
    })
    .filter(Boolean)
    .join(", ");
}

export function extractMarkdownImageUrls(markdown: string): string[] {
  if (!markdown) return [];
  const cleaned = stripMarkdownCodeBlocks(markdown);
  const seen = new Set<string>();
  const results: string[] = [];

  const add = (raw: string | undefined) => {
    if (!raw) return;
    const val = unescapeHtmlAttr(raw.trim());
    if (!val || seen.has(val)) return;
    seen.add(val);
    results.push(val);
  };

  // 1. Markdown inline images: ![alt](url "title") or ![alt](<url>)
  const mdImgRe = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  for (const m of cleaned.matchAll(mdImgRe)) {
    add(m[1] || m[2]);
  }

  // 2. Markdown reference definitions: [id]: url
  const mdRefRe = /^[ \t]{0,3}\[[^\]]+\]:[ \t]*(?:<([^>\n]+)>|(\S+))/gm;
  for (const m of cleaned.matchAll(mdRefRe)) {
    add(m[1] || m[2]);
  }

  // 3. HTML <img ... src="...">
  const htmlImgRe = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi;
  for (const m of cleaned.matchAll(htmlImgRe)) {
    add(m[1] || m[2] || m[3]);
  }

  // 4. HTML <source ... srcset="...">
  const htmlSourceRe = /<source\b[^>]*?\bsrcset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi;
  for (const m of cleaned.matchAll(htmlSourceRe)) {
    const rawSet = unescapeHtmlAttr((m[1] || m[2] || m[3] || "").trim());
    for (const url of parseSrcSetUrls(rawSet)) {
      add(url);
    }
  }

  return results;
}
