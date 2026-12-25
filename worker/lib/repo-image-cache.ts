import type { Context } from "hono";
import {
  type CacheableImageExt,
  type GhAssetImageTarget,
  classifyCacheableImageUrl,
  encodeRepoPath,
  extractMarkdownImageUrls,
  normalizeCacheableExt,
} from "../../shared/image-urls";
import {
  ApiError,
  GITFLARE_USER_AGENT,
  type RepoImageCacheConfig,
  getRepoImageCacheConfig,
} from "./constants";
import type { AppEnv } from "./env";
import { ensurePublicRepo } from "./github";
import { detectSafeImageMime } from "./magic-bytes";

const MAX_README_IMAGES = 20;
const MAX_WARMUP_PER_REQUEST = 6;
const MAX_REVALIDATE_PER_REQUEST = 4;
const EDGE_META_TTL_SEC = 60;

interface CachedMetaEntry {
  url: string;
  etag: string | null;
  commitSha: string | null;
  cachedAt: number;
}

export interface RepoImageLookupResult {
  url: string;
  key: string;
  etag: string | null;
  commitSha: string | null;
  cachedAt: number;
  needsRevalidate: boolean;
}

function getEdgeCache(): Cache | null {
  try {
    return (caches as unknown as { default?: Cache })?.default ?? null;
  } catch {
    return null;
  }
}

export function runInBackground(c: Context<AppEnv>, promise: Promise<unknown>): void {
  const safe = promise.catch(() => undefined);
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // No ExecutionContext (e.g. unit tests without executionCtx)
    void safe;
  }
}

async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  const buf = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function buildRepoImageR2Key(
  prefix: string,
  owner: string,
  repo: string,
  ref: string,
  path: string,
  ext: CacheableImageExt
): Promise<string> {
  const hash = (await sha256Hex(`${ref}\0${path}`)).slice(0, 32);
  return `${prefix}/repo/${owner.toLowerCase()}/${repo.toLowerCase()}/${hash}.${ext}`;
}

async function buildGhAssetR2Keys(
  prefix: string,
  canonicalUrl: string,
  ext: CacheableImageExt | null
): Promise<{ lookupKey: string; isPointer: boolean; hash: string }> {
  const hash = (await sha256Hex(canonicalUrl)).slice(0, 32);
  if (ext) {
    return { lookupKey: `${prefix}/gh-asset/${hash}.${ext}`, isPointer: false, hash };
  }
  return { lookupKey: `${prefix}/gh-asset/${hash}`, isPointer: true, hash };
}

function edgeMetaCacheKey(lookupKey: string): Request {
  return new Request(`https://cache.internal/r2-img-meta/${encodeURIComponent(lookupKey)}`, {
    method: "GET",
  });
}

async function readEdgeMeta(lookupKey: string): Promise<CachedMetaEntry | null> {
  const edgeCache = getEdgeCache();
  if (!edgeCache) return null;
  try {
    const hit = await edgeCache.match(edgeMetaCacheKey(lookupKey));
    if (!hit) return null;
    const parsed = (await hit.json()) as Partial<CachedMetaEntry>;
    if (typeof parsed.url !== "string" || !parsed.url) return null;
    return {
      url: parsed.url,
      etag: typeof parsed.etag === "string" ? parsed.etag : null,
      commitSha: typeof parsed.commitSha === "string" ? parsed.commitSha : null,
      cachedAt: typeof parsed.cachedAt === "number" ? parsed.cachedAt : 0,
    };
  } catch {
    return null;
  }
}

function writeEdgeMeta(c: Context<AppEnv>, lookupKey: string, entry: CachedMetaEntry): void {
  const edgeCache = getEdgeCache();
  if (!edgeCache) return;
  runInBackground(
    c,
    edgeCache.put(
      edgeMetaCacheKey(lookupKey),
      new Response(JSON.stringify(entry), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${EDGE_META_TTL_SEC}`,
        },
      })
    )
  );
}

function shouldRevalidate(
  config: RepoImageCacheConfig,
  meta: { commitSha: string | null; cachedAt: number },
  currentCommitSha?: string | null
): boolean {
  if (currentCommitSha && meta.commitSha !== currentCommitSha) {
    return true;
  }
  if (config.revalidateSeconds > 0 && meta.cachedAt > 0) {
    const ageSec = (Date.now() - meta.cachedAt) / 1000;
    if (ageSec >= config.revalidateSeconds) {
      return true;
    }
  }
  return false;
}

export async function readBytesWithLimit(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!body) return null;
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readBoundedOrStream(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number
): Promise<
  | { kind: "bytes"; bytes: Uint8Array<ArrayBuffer> }
  | { kind: "stream"; stream: ReadableStream<Uint8Array> }
  | { kind: "empty" }
> {
  if (!body) return { kind: "empty" };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      reader.releaseLock();
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { kind: "bytes", bytes: out };
    }
    if (!value || value.byteLength === 0) continue;
    chunks.push(value);
    total += value.byteLength;
    if (total > maxBytes) {
      const combined = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const c of chunks) controller.enqueue(c);
        },
        async pull(controller) {
          const next = await reader.read();
          if (next.done) {
            reader.releaseLock();
            controller.close();
          } else if (next.value) {
            controller.enqueue(next.value);
          }
        },
        async cancel(reason) {
          await reader.cancel(reason).catch(() => undefined);
          reader.releaseLock();
        },
      });
      return { kind: "stream", stream: combined };
    }
  }
}

export async function lookupRepoImageCache(
  c: Context<AppEnv>,
  params: {
    owner: string;
    repo: string;
    ref: string;
    path: string;
    ext: CacheableImageExt;
    commitSha?: string | null;
  }
): Promise<RepoImageLookupResult | null> {
  const config = getRepoImageCacheConfig(c.env);
  if (!config.enabled || !c.env.UPLOADS) return null;

  const key = await buildRepoImageR2Key(
    config.prefix,
    params.owner,
    params.repo,
    params.ref,
    params.path,
    params.ext
  );

  const edgeMeta = await readEdgeMeta(key);
  if (edgeMeta) {
    return {
      url: edgeMeta.url,
      key,
      etag: edgeMeta.etag,
      commitSha: edgeMeta.commitSha,
      cachedAt: edgeMeta.cachedAt,
      needsRevalidate: shouldRevalidate(config, edgeMeta, params.commitSha),
    };
  }

  let head: R2Object | null = null;
  try {
    head = await c.env.UPLOADS.head(key);
  } catch {
    return null;
  }
  if (!head) return null;

  const meta = head.customMetadata || {};
  const contentHash = meta.contentHash || "";
  const etag = meta.etag || null;
  const storedCommitSha = meta.commitSha || null;
  const cachedAt = Number(meta.cachedAt || "0") || 0;
  const url = `${config.publicOrigin}/${key}${contentHash ? `?v=${contentHash}` : ""}`;

  const entry: CachedMetaEntry = {
    url,
    etag,
    commitSha: storedCommitSha,
    cachedAt,
  };
  writeEdgeMeta(c, key, entry);

  return {
    url,
    key,
    etag,
    commitSha: storedCommitSha,
    cachedAt,
    needsRevalidate: shouldRevalidate(config, entry, params.commitSha),
  };
}

async function putRepoImageToR2(
  c: Context<AppEnv>,
  config: RepoImageCacheConfig,
  params: {
    key: string;
    bytes: Uint8Array;
    mime: string;
    etag: string | null;
    owner: string;
    repo: string;
    ref: string;
    path: string;
    commitSha?: string | null;
  }
): Promise<string> {
  const contentHash = (await sha256Hex(params.bytes)).slice(0, 12);
  const now = Date.now();
  await c.env.UPLOADS!.put(params.key, params.bytes, {
    httpMetadata: {
      contentType: params.mime,
      cacheControl: "public, max-age=31536000, immutable",
    },
    customMetadata: {
      contentHash,
      etag: params.etag || "",
      commitSha: params.commitSha || "",
      cachedAt: String(now),
      owner: params.owner.toLowerCase(),
      repo: params.repo.toLowerCase(),
      ref: params.ref.slice(0, 120),
      path: params.path.slice(0, 240),
    },
  });

  const url = `${config.publicOrigin}/${params.key}?v=${contentHash}`;
  writeEdgeMeta(c, params.key, {
    url,
    etag: params.etag,
    commitSha: params.commitSha || null,
    cachedAt: now,
  });
  return url;
}

export async function cacheRepoImageFromUpstream(
  c: Context<AppEnv>,
  params: {
    owner: string;
    repo: string;
    ref: string;
    path: string;
    ext: CacheableImageExt;
    commitSha?: string | null;
    previousEtag?: string | null;
    existingUrl?: string | null;
  }
): Promise<{ status: "cached"; url: string } | { status: "not-modified" } | { status: "skipped" }> {
  const config = getRepoImageCacheConfig(c.env);
  if (!config.enabled || !c.env.UPLOADS) return { status: "skipped" };

  const key = await buildRepoImageR2Key(
    config.prefix,
    params.owner,
    params.repo,
    params.ref,
    params.path,
    params.ext
  );
  const encodedPath = encodeRepoPath(params.path);
  const upstreamUrl = `https://raw.githubusercontent.com/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/${encodeURIComponent(params.ref)}/${encodedPath}`;

  const headers = new Headers({ "User-Agent": GITFLARE_USER_AGENT });
  if (params.previousEtag) {
    headers.set("If-None-Match", params.previousEtag);
  }

  let res: Response;
  try {
    res = await fetch(upstreamUrl, { headers });
  } catch {
    return { status: "skipped" };
  }

  if (res.status === 304) {
    if (params.existingUrl) {
      writeEdgeMeta(c, key, {
        url: params.existingUrl,
        etag: params.previousEtag || null,
        commitSha: params.commitSha || null,
        cachedAt: Date.now(),
      });
    }
    return { status: "not-modified" };
  }

  if (!res.ok) return { status: "skipped" };

  const contentLength = Number(res.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > config.maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    return { status: "skipped" };
  }

  const bytes = await readBytesWithLimit(res.body, config.maxBytes);
  if (!bytes || bytes.byteLength === 0) return { status: "skipped" };

  const detected = detectSafeImageMime(bytes);
  if (!detected) return { status: "skipped" };

  const url = await putRepoImageToR2(c, config, {
    key,
    bytes,
    mime: detected.mime,
    etag: res.headers.get("etag"),
    owner: params.owner,
    repo: params.repo,
    ref: params.ref,
    path: params.path,
    commitSha: params.commitSha,
  });

  return { status: "cached", url };
}

export async function lookupGhAssetCache(
  c: Context<AppEnv>,
  target: GhAssetImageTarget
): Promise<string | null> {
  const config = getRepoImageCacheConfig(c.env);
  if (!config.enabled || !config.cacheGhAssets || !c.env.UPLOADS) return null;

  const { lookupKey, isPointer } = await buildGhAssetR2Keys(config.prefix, target.url, target.ext);
  const edgeMeta = await readEdgeMeta(lookupKey);
  if (edgeMeta) return edgeMeta.url;

  let head: R2Object | null = null;
  try {
    head = await c.env.UPLOADS.head(lookupKey);
  } catch {
    return null;
  }
  if (!head) return null;

  let finalKey = lookupKey;
  if (isPointer) {
    const targetKey = head.customMetadata?.targetKey || "";
    if (!targetKey || !targetKey.startsWith(`${config.prefix}/gh-asset/`)) {
      return null;
    }
    finalKey = targetKey;
  }

  const url = `${config.publicOrigin}/${finalKey}`;
  writeEdgeMeta(c, lookupKey, {
    url,
    etag: null,
    commitSha: null,
    cachedAt: Number(head.customMetadata?.cachedAt || "0") || Date.now(),
  });
  return url;
}

export async function cacheGhAssetFromUpstream(
  c: Context<AppEnv>,
  target: GhAssetImageTarget
): Promise<{ status: "cached"; url: string } | { status: "skipped" }> {
  const config = getRepoImageCacheConfig(c.env);
  if (!config.enabled || !config.cacheGhAssets || !c.env.UPLOADS) return { status: "skipped" };

  let res: Response;
  try {
    res = await fetch(target.url, {
      headers: { "User-Agent": GITFLARE_USER_AGENT },
      redirect: "follow",
    });
  } catch {
    return { status: "skipped" };
  }

  if (!res.ok) return { status: "skipped" };

  const contentLength = Number(res.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > config.maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    return { status: "skipped" };
  }

  const bytes = await readBytesWithLimit(res.body, config.maxBytes);
  if (!bytes || bytes.byteLength === 0) return { status: "skipped" };

  const detected = detectSafeImageMime(bytes);
  if (!detected) return { status: "skipped" };

  const { lookupKey, isPointer, hash } = await buildGhAssetR2Keys(config.prefix, target.url, target.ext);
  const contentHash = (await sha256Hex(bytes)).slice(0, 12);
  const now = Date.now();

  if (isPointer) {
    const dataKey = `${config.prefix}/gh-asset/${hash}.${detected.ext}`;
    await c.env.UPLOADS.put(dataKey, bytes, {
      httpMetadata: {
        contentType: detected.mime,
        cacheControl: "public, max-age=31536000, immutable",
      },
      customMetadata: {
        contentHash,
        sourceUrl: target.url.slice(0, 240),
        cachedAt: String(now),
      },
    });
    await c.env.UPLOADS.put(lookupKey, new Uint8Array(0), {
      httpMetadata: {
        contentType: "application/octet-stream",
        cacheControl: "no-store",
      },
      customMetadata: {
        targetKey: dataKey,
        contentHash,
        cachedAt: String(now),
      },
    });

    const url = `${config.publicOrigin}/${dataKey}`;
    writeEdgeMeta(c, lookupKey, { url, etag: null, commitSha: null, cachedAt: now });
    return { status: "cached", url };
  }

  await c.env.UPLOADS.put(lookupKey, bytes, {
    httpMetadata: {
      contentType: detected.mime,
      cacheControl: "public, max-age=31536000, immutable",
    },
    customMetadata: {
      contentHash,
      sourceUrl: target.url.slice(0, 240),
      cachedAt: String(now),
    },
  });

  const url = `${config.publicOrigin}/${lookupKey}`;
  writeEdgeMeta(c, lookupKey, { url, etag: null, commitSha: null, cachedAt: now });
  return { status: "cached", url };
}

export async function resolveMarkdownImageMap(
  c: Context<AppEnv>,
  options: {
    owner: string;
    repoName: string;
    refName: string;
    baseDir?: string;
    content: string;
    commitSha?: string | null;
  }
): Promise<Record<string, string> | undefined> {
  const config = getRepoImageCacheConfig(c.env);
  if (!config.enabled || !c.env.UPLOADS || !options.content) return undefined;

  const extracted = extractMarkdownImageUrls(options.content);
  if (extracted.length === 0) return undefined;

  const uniqueTargets = new Map<string, NonNullable<ReturnType<typeof classifyCacheableImageUrl>>>();
  for (const rawUrl of extracted) {
    if (uniqueTargets.size >= MAX_README_IMAGES) break;
    const classified = classifyCacheableImageUrl(rawUrl, {
      owner: options.owner,
      repoName: options.repoName,
      refName: options.refName,
      baseDir: options.baseDir || "",
      allowGhAssets: config.cacheGhAssets,
    });
    if (!classified) continue;
    if (!uniqueTargets.has(classified.canonicalKey)) {
      uniqueTargets.set(classified.canonicalKey, classified);
    }
  }

  if (uniqueTargets.size === 0) return undefined;

  // Verify any cross-repo references under the same owner are strictly public before touching R2
  const verifiedPublicRepos = new Map<string, boolean>([[options.repoName.toLowerCase(), true]]);
  async function isRepoPublic(targetRepo: string): Promise<boolean> {
    const key = targetRepo.toLowerCase();
    const cached = verifiedPublicRepos.get(key);
    if (cached !== undefined) return cached;
    try {
      await ensurePublicRepo(c, targetRepo);
      verifiedPublicRepos.set(key, true);
      return true;
    } catch {
      verifiedPublicRepos.set(key, false);
      return false;
    }
  }

  const imageMap: Record<string, string> = {};
  const backgroundTasks: Array<() => Promise<unknown>> = [];
  let warmupCount = 0;
  let revalidateCount = 0;

  await Promise.all(
    Array.from(uniqueTargets.values()).map(async (target) => {
      if (target.kind === "repo") {
        if (!(await isRepoPublic(target.repo))) return;
        const isCurrentRepoRef =
          target.repo.toLowerCase() === options.repoName.toLowerCase() &&
          target.ref === options.refName;
        const effectiveCommitSha = isCurrentRepoRef ? options.commitSha : null;

        const hit = await lookupRepoImageCache(c, {
          owner: options.owner,
          repo: target.repo,
          ref: target.ref,
          path: target.path,
          ext: target.ext,
          commitSha: effectiveCommitSha,
        });

        if (hit) {
          imageMap[target.canonicalKey] = hit.url;
          if (hit.needsRevalidate && revalidateCount < MAX_REVALIDATE_PER_REQUEST) {
            revalidateCount++;
            backgroundTasks.push(() =>
              cacheRepoImageFromUpstream(c, {
                owner: options.owner,
                repo: target.repo,
                ref: target.ref,
                path: target.path,
                ext: target.ext,
                commitSha: effectiveCommitSha,
                previousEtag: hit.etag,
                existingUrl: hit.url,
              })
            );
          }
        } else if (warmupCount < MAX_WARMUP_PER_REQUEST) {
          warmupCount++;
          backgroundTasks.push(() =>
            cacheRepoImageFromUpstream(c, {
              owner: options.owner,
              repo: target.repo,
              ref: target.ref,
              path: target.path,
              ext: target.ext,
              commitSha: effectiveCommitSha,
            })
          );
        }
        return;
      }

      // GitHub public attachment image
      const hitUrl = await lookupGhAssetCache(c, target);
      if (hitUrl) {
        imageMap[target.canonicalKey] = hitUrl;
      } else if (warmupCount < MAX_WARMUP_PER_REQUEST) {
        warmupCount++;
        backgroundTasks.push(() => cacheGhAssetFromUpstream(c, target));
      }
    })
  );

  if (backgroundTasks.length > 0) {
    runInBackground(
      c,
      Promise.allSettled(backgroundTasks.map((fn) => fn()))
    );
  }

  return Object.keys(imageMap).length > 0 ? imageMap : undefined;
}

export async function resolveBlobCachedImageUrl(
  c: Context<AppEnv>,
  params: {
    owner: string;
    repoName: string;
    ref: string;
    path: string;
  }
): Promise<string | null> {
  const config = getRepoImageCacheConfig(c.env);
  if (!config.enabled || !c.env.UPLOADS) return null;

  const ext = normalizeCacheableExt(params.path);
  if (!ext) return null;

  const hit = await lookupRepoImageCache(c, {
    owner: params.owner,
    repo: params.repoName,
    ref: params.ref,
    path: params.path,
    ext,
  });

  if (hit) {
    if (hit.needsRevalidate) {
      runInBackground(
        c,
        cacheRepoImageFromUpstream(c, {
          owner: params.owner,
          repo: params.repoName,
          ref: params.ref,
          path: params.path,
          ext,
          previousEtag: hit.etag,
          existingUrl: hit.url,
        })
      );
    }
    return hit.url;
  }

  runInBackground(
    c,
    cacheRepoImageFromUpstream(c, {
      owner: params.owner,
      repo: params.repoName,
      ref: params.ref,
      path: params.path,
      ext,
    })
  );
  return null;
}

/**
 * Handles GET /api/repos/:repo/raw/:ref/:path for cacheable raster images when R2 cache is enabled:
 * - R2 HIT -> 302 redirect to R2 public URL (+ background ETag revalidation if stale)
 * - R2 MISS -> single upstream fetch, magic-byte & size check, write to R2, return image directly
 */
export async function handleCachedRawRepoImage(
  c: Context<AppEnv>,
  params: {
    owner: string;
    repoName: string;
    ref: string;
    filePath: string;
  }
): Promise<Response | null> {
  const config = getRepoImageCacheConfig(c.env);
  if (!config.enabled || !c.env.UPLOADS) return null;

  const ext = normalizeCacheableExt(params.filePath);
  if (!ext) return null;

  const hit = await lookupRepoImageCache(c, {
    owner: params.owner,
    repo: params.repoName,
    ref: params.ref,
    path: params.filePath,
    ext,
  });

  if (hit) {
    if (hit.needsRevalidate) {
      runInBackground(
        c,
        cacheRepoImageFromUpstream(c, {
          owner: params.owner,
          repo: params.repoName,
          ref: params.ref,
          path: params.filePath,
          ext,
          previousEtag: hit.etag,
          existingUrl: hit.url,
        })
      );
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: hit.url,
        "Cache-Control": "public, max-age=300",
        "X-Gitflare-Image-Cache": "HIT",
      },
    });
  }

  const encodedPath = encodeRepoPath(params.filePath);
  const upstreamUrl = `https://raw.githubusercontent.com/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repoName)}/${encodeURIComponent(params.ref)}/${encodedPath}`;
  const upstream = await fetch(upstreamUrl, {
    headers: { "User-Agent": GITFLARE_USER_AGENT },
  });

  if (!upstream.ok) {
    throw new ApiError(upstream.status, "Raw file not found");
  }

  const contentLength = Number(upstream.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > config.maxBytes) {
    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type": upstream.headers.get("content-type") || "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=300",
        "X-Gitflare-Image-Cache": "BYPASS",
      },
    });
  }

  const bodyResult = await readBoundedOrStream(upstream.body, config.maxBytes);
  if (bodyResult.kind === "empty") {
    return new Response(null, { status: 200, headers: { "X-Gitflare-Image-Cache": "BYPASS" } });
  }
  if (bodyResult.kind === "stream") {
    return new Response(bodyResult.stream, {
      status: 200,
      headers: {
        "Content-Type": upstream.headers.get("content-type") || "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=300",
        "X-Gitflare-Image-Cache": "BYPASS",
      },
    });
  }

  const detected = detectSafeImageMime(bodyResult.bytes);
  if (!detected) {
    // Disguised SVG/HTML or non-raster file: never write to R2 and serve safely
    return new Response(bodyResult.bytes, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=300",
        "X-Gitflare-Image-Cache": "BYPASS",
      },
    });
  }

  const key = await buildRepoImageR2Key(
    config.prefix,
    params.owner,
    params.repoName,
    params.ref,
    params.filePath,
    ext
  );
  const etag = upstream.headers.get("etag");

  runInBackground(
    c,
    putRepoImageToR2(c, config, {
      key,
      bytes: bodyResult.bytes,
      mime: detected.mime,
      etag,
      owner: params.owner,
      repo: params.repoName,
      ref: params.ref,
      path: params.filePath,
    })
  );

  return new Response(bodyResult.bytes, {
    status: 200,
    headers: {
      "Content-Type": detected.mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=300",
      "X-Gitflare-Image-Cache": "MISS",
    },
  });
}
