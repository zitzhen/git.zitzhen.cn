import { describe, expect, it } from "vitest";
import {
  classifyCacheableImageUrl,
  extractMarkdownImageUrls,
  normalizeCacheableExt,
  rewriteSrcSet,
} from "../../../shared/image-urls";
import { getRepoImageCacheConfig } from "../constants";

describe("shared image URL classifier & Markdown extractor", () => {
  it("classifies relative repository raster images and strips query/hash fragments", () => {
    const res = classifyCacheableImageUrl("./docs/hero.png?raw=true#gh-dark-mode-only", {
      owner: "octocat",
      repoName: "hello-world",
      refName: "main",
      baseDir: "",
    });
    expect(res).toEqual({
      kind: "repo",
      canonicalKey: "repo:hello-world:main:docs/hero.png",
      repo: "hello-world",
      ref: "main",
      path: "docs/hero.png",
      ext: "png",
      sourceType: "relative",
    });

    const nested = classifyCacheableImageUrl("../assets/my%20banner.JPEG", {
      owner: "octocat",
      repoName: "hello-world",
      refName: "dev",
      baseDir: "docs/guides",
    });
    expect(nested).toEqual({
      kind: "repo",
      canonicalKey: "repo:hello-world:dev:docs/assets/my banner.JPEG",
      repo: "hello-world",
      ref: "dev",
      path: "docs/assets/my banner.JPEG",
      ext: "jpg",
      sourceType: "relative",
    });
  });

  it("classifies same-owner GitHub absolute URLs (raw, blob?raw=true, refs/heads) and rejects other owners", () => {
    const rawUrl = classifyCacheableImageUrl(
      "https://raw.githubusercontent.com/Octocat/demo/refs/heads/main/img/arch.webp",
      { owner: "octocat", repoName: "other" }
    );
    expect(rawUrl).toEqual({
      kind: "repo",
      canonicalKey: "repo:demo:main:img/arch.webp",
      repo: "demo",
      ref: "main",
      path: "img/arch.webp",
      ext: "webp",
      sourceType: "github-absolute",
    });

    const blobRaw = classifyCacheableImageUrl(
      "https://github.com/octocat/demo/blob/v1.0/shots/ui.gif?raw=true",
      { owner: "octocat" }
    );
    expect(blobRaw).toEqual({
      kind: "repo",
      canonicalKey: "repo:demo:v1.0:shots/ui.gif",
      repo: "demo",
      ref: "v1.0",
      path: "shots/ui.gif",
      ext: "gif",
      sourceType: "github-absolute",
    });

    const blobHtml = classifyCacheableImageUrl(
      "https://github.com/octocat/demo/blob/main/shots/ui.png",
      { owner: "octocat" }
    );
    expect(blobHtml).toBeNull();

    const otherOwner = classifyCacheableImageUrl(
      "https://raw.githubusercontent.com/someone-else/demo/main/shots/ui.png",
      { owner: "octocat" }
    );
    expect(otherOwner).toBeNull();
  });

  it("classifies public GitHub attachment URLs and blocks private/untrusted hosts and SVG", () => {
    const attachment = classifyCacheableImageUrl(
      "https://github.com/user-attachments/assets/12345678-aaaa-bbbb-cccc-1234567890ab",
      { owner: "octocat", allowGhAssets: true }
    );
    expect(attachment).toEqual({
      kind: "gh-asset",
      canonicalKey: "gh-asset:https://github.com/user-attachments/assets/12345678-aaaa-bbbb-cccc-1234567890ab",
      url: "https://github.com/user-attachments/assets/12345678-aaaa-bbbb-cccc-1234567890ab",
      ext: null,
    });

    expect(
      classifyCacheableImageUrl(
        "https://github.com/user-attachments/assets/12345678-aaaa-bbbb-cccc-1234567890ab",
        { owner: "octocat", allowGhAssets: false }
      )
    ).toBeNull();

    expect(
      classifyCacheableImageUrl("https://user-images.githubusercontent.com/42/12345-shot.png", {
        owner: "octocat",
      })
    ).toEqual({
      kind: "gh-asset",
      canonicalKey: "gh-asset:https://user-images.githubusercontent.com/42/12345-shot.png",
      url: "https://user-images.githubusercontent.com/42/12345-shot.png",
      ext: "png",
    });

    // Security rejections
    expect(classifyCacheableImageUrl("./logo.svg", { owner: "octocat", repoName: "demo" })).toBeNull();
    expect(classifyCacheableImageUrl("https://img.shields.io/badge/test-ok-green.svg", { owner: "octocat" })).toBeNull();
    expect(classifyCacheableImageUrl("https://private-user-images.githubusercontent.com/1/a.png?jwt=1", { owner: "octocat" })).toBeNull();
    expect(classifyCacheableImageUrl("https://example.com/pic.png", { owner: "octocat" })).toBeNull();
    expect(normalizeCacheableExt("logo.svg")).toBeNull();
  });

  it("extracts images from Markdown, reference defs, HTML img & picture source, ignoring code blocks", () => {
    const md = [
      "# Title",
      "```markdown",
      "![ignored](./in-code-block.png)",
      "```",
      "Inline code `![ignored2](./inline-code.png)`.",
      "![hero](./hero.png \"Hero\")",
      "![ref][pic-ref]",
      '<picture><source media="(prefers-color-scheme: dark)" srcset="./dark.png 1x, ./dark@2x.png 2x"><img src="./light.webp" /></picture>',
      '<img src="https://github.com/octocat/demo/blob/main/a.png?raw=true&amp;v=1" />',
      "",
      "[pic-ref]: ./ref-img.jpg",
    ].join("\n");

    const urls = extractMarkdownImageUrls(md);
    expect(urls).toEqual([
      "./hero.png",
      "./ref-img.jpg",
      "./light.webp",
      "https://github.com/octocat/demo/blob/main/a.png?raw=true&v=1",
      "./dark.png",
      "./dark@2x.png",
    ]);

    expect(rewriteSrcSet("./dark.png 1x, ./dark@2x.png 2x", (u) => `https://r2.test/${u.slice(2)}`)).toBe(
      "https://r2.test/dark.png 1x, https://r2.test/dark@2x.png 2x"
    );
  });

  it("parses and clamps admin-tunable R2 repo image cache config options", () => {
    const mockBucket = { head: async () => null, put: async () => null } as unknown as R2Bucket;

    const defaults = getRepoImageCacheConfig({
      UPLOADS: mockBucket,
      R2_PUBLIC_ORIGIN: "https://assets.example.com/",
    });
    expect(defaults).toEqual({
      enabled: true,
      publicOrigin: "https://assets.example.com",
      prefix: "repo-cache",
      maxBytes: 5 * 1024 * 1024,
      revalidateSeconds: 3600,
      cacheGhAssets: true,
    });

    const custom = getRepoImageCacheConfig({
      UPLOADS: mockBucket,
      R2_PUBLIC_ORIGIN: "https://assets.example.com",
      R2_REPO_IMAGE_CACHE: "false",
      R2_REPO_IMAGE_CACHE_PREFIX: "/custom/cache/",
      R2_REPO_IMAGE_CACHE_MAX_BYTES: "999999999",
      R2_REPO_IMAGE_CACHE_REVALIDATE_SECONDS: "0",
      R2_REPO_IMAGE_CACHE_GH_ASSETS: "false",
    });
    expect(custom).toEqual({
      enabled: false,
      publicOrigin: "https://assets.example.com",
      prefix: "custom/cache",
      maxBytes: 20 * 1024 * 1024,
      revalidateSeconds: 0,
      cacheGhAssets: false,
    });

    const invalidPrefix = getRepoImageCacheConfig({
      UPLOADS: mockBucket,
      R2_PUBLIC_ORIGIN: "https://assets.example.com",
      R2_REPO_IMAGE_CACHE_PREFIX: "../bad prefix",
      R2_REPO_IMAGE_CACHE_MAX_BYTES: "100",
    });
    expect(invalidPrefix.prefix).toBe("repo-cache");
    expect(invalidPrefix.maxBytes).toBe(64 * 1024);
  });
});
