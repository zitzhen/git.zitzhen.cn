import type { Context } from "hono";
import { ApiError, GITFLARE_USER_AGENT, requireOwner } from "./constants";
import type { AppEnv } from "./env";

const GITHUB_API_BASE = "https://api.github.com";
const USER_AGENT = GITFLARE_USER_AGENT;

function getEdgeCache(): Cache | null {
  try {
    // caches.default is available on Cloudflare Workers runtime (not in Node unit tests)
    return (caches as unknown as { default?: Cache })?.default ?? null;
  } catch {
    return null;
  }
}

export function assertPublicRepoObject(repo: { private?: boolean; isPrivate?: boolean } | null | undefined): void {
  if (!repo || repo.private === true || repo.isPrivate === true) {
    throw new ApiError(404, "Repository not found");
  }
}

export function getReadToken(c: Context<AppEnv>): string | null {
  const session = c.get("session");
  if (session?.accessToken) return session.accessToken;
  return c.env.GITHUB_PUBLIC_READ_TOKEN || null;
}

export function requireUserToken(c: Context<AppEnv>): string {
  const session = c.get("session");
  if (!session?.accessToken) {
    throw new ApiError(401, "Authentication with GitHub is required");
  }
  return session.accessToken;
}

export interface GitHubRestOptions {
  method?: string;
  body?: unknown;
  token?: string | null;
  accept?: string;
  cacheTtlSec?: number;
  bypassCache?: boolean;
}

/**
 * GitHub REST API wrapper with Cloudflare Cache API + ETag / 304 revalidation
 * for anonymous public GET requests.
 */
export async function githubRest<T>(
  c: Context<AppEnv>,
  path: string,
  options: GitHubRestOptions = {}
): Promise<T> {
  const method = (options.method || "GET").toUpperCase();
  const isAuthenticated = Boolean(c.get("session")?.accessToken);
  const token = options.token !== undefined ? options.token : getReadToken(c);
  const url = path.startsWith("http") ? path : `${GITHUB_API_BASE}${path}`;

  const cache = getEdgeCache();
  const canCache =
    cache !== null &&
    method === "GET" &&
    !isAuthenticated &&
    !options.bypassCache &&
    (options.cacheTtlSec ?? 30) > 0;

  const cacheKey = new Request(`https://cache.internal/gh/rest${path}`, { method: "GET" });
  let cachedEntry: { etag: string | null; cachedAt: number; data: T } | null = null;

  if (canCache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      try {
        cachedEntry = (await hit.json()) as { etag: string | null; cachedAt: number; data: T };
        const ageSec = (Date.now() - cachedEntry.cachedAt) / 1000;
        if (ageSec < (options.cacheTtlSec ?? 30)) {
          return cachedEntry.data;
        }
      } catch {
        cachedEntry = null;
      }
    }
  }

  const headers = new Headers({
    Accept: options.accept || "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": USER_AGENT,
  });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (cachedEntry?.etag) headers.set("If-None-Match", cachedEntry.etag);
  if (options.body !== undefined) headers.set("Content-Type", "application/json");

  const res = await fetch(url, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 304 && cachedEntry) {
    const refreshed = { ...cachedEntry, cachedAt: Date.now() };
    if (canCache && cache) {
      c.executionCtx.waitUntil(
        cache.put(
          cacheKey,
          new Response(JSON.stringify(refreshed), {
            headers: {
              "Content-Type": "application/json",
              "Cache-Control": "public, max-age=3600",
            },
          })
        )
      );
    }
    return cachedEntry.data;
  }

  if (res.status === 204) {
    return undefined as T;
  }

  if (!res.ok) {
    let message = `GitHub API error (${res.status})`;
    try {
      const errJson = (await res.json()) as { message?: string };
      if (errJson.message) message = errJson.message;
    } catch {
      // ignore non-json error body
    }
    throw new ApiError(res.status, message);
  }

  const data = (await res.json()) as T;

  if (canCache && cache) {
    const entry = {
      etag: res.headers.get("etag"),
      cachedAt: Date.now(),
      data,
    };
    c.executionCtx.waitUntil(
      cache.put(
        cacheKey,
        new Response(JSON.stringify(entry), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "public, max-age=3600",
          },
        })
      )
    );
  }

  return data;
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export interface GitHubGraphQLOptions {
  token?: string | null;
  cacheTtlSec?: number;
  bypassCache?: boolean;
  allowPartialData?: boolean;
}

export async function githubGraphQL<T>(
  c: Context<AppEnv>,
  query: string,
  variables: Record<string, unknown> = {},
  options: GitHubGraphQLOptions = {}
): Promise<T> {
  const isAuthenticated = Boolean(c.get("session")?.accessToken);
  const token = options.token !== undefined ? options.token : getReadToken(c);

  if (!token) {
    throw new ApiError(503, "GitHub GraphQL requires GITHUB_PUBLIC_READ_TOKEN or user login");
  }

  const cache = getEdgeCache();
  const ttl = options.cacheTtlSec ?? 45;
  const canCache = cache !== null && !isAuthenticated && !options.bypassCache && ttl > 0;
  let cacheKey: Request | null = null;

  if (canCache) {
    const hash = await sha256Hex(JSON.stringify({ query, variables }));
    cacheKey = new Request(`https://cache.internal/gh/graphql/${hash}`, { method: "GET" });
    const hit = await cache.match(cacheKey);
    if (hit) {
      return (await hit.json()) as T;
    }
  } else if (isAuthenticated) {
    c.header("Cache-Control", "no-store");
    c.header("Vary", "Cookie");
  }

  const res = await fetch(`${GITHUB_API_BASE}/graphql`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    throw new ApiError(res.status, `GitHub GraphQL HTTP error (${res.status})`);
  }

  const payload = (await res.json()) as { data?: T; errors?: Array<{ message: string; type?: string }> };
  if (payload.errors?.length && !(options.allowPartialData && payload.data)) {
    const notFound = payload.errors.some((e) => e.type === "NOT_FOUND");
    throw new ApiError(notFound ? 404 : 422, payload.errors[0].message);
  }
  if (!payload.data) {
    throw new ApiError(502, "Empty GitHub GraphQL response");
  }

  if (canCache && cache && cacheKey) {
    c.executionCtx.waitUntil(
      cache.put(
        cacheKey,
        new Response(JSON.stringify(payload.data), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, max-age=${ttl}`,
          },
        })
      )
    );
  }

  return payload.data;
}

/**
 * Verifies a repository under the configured owner exists and is strictly public.
 */
export async function ensurePublicRepo(c: Context<AppEnv>, repoName: string): Promise<{ default_branch: string; private: boolean }> {
  const owner = requireOwner(c.env);
  const repo = await githubRest<{ default_branch: string; private: boolean }>(
    c,
    `/repos/${owner}/${repoName}`,
    { cacheTtlSec: 60 }
  );
  assertPublicRepoObject(repo);
  return repo;
}
