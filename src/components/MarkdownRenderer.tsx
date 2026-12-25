import ReactMarkdown from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import {
  buildRawRepoImagePath,
  classifyCacheableImageUrl,
  resolveRelativePath,
  rewriteSrcSet,
} from "../../shared/image-urls";
import { useApp } from "../context/AppContext";

const SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames || []), "details", "summary", "picture", "source"],
  attributes: {
    ...defaultSchema.attributes,
    "*": [...(defaultSchema.attributes?.["*"] || []), "align", "className"],
    img: [...(defaultSchema.attributes?.img || []), "width", "height", "align", "loading"],
    source: [...(defaultSchema.attributes?.source || []), "srcSet", "media", "type"],
    a: [...(defaultSchema.attributes?.a || []), "target", "rel"],
  },
};

export function MarkdownRenderer({
  content,
  repoName,
  refName = "main",
  baseDir = "",
  imageMap,
  owner,
}: {
  content: string;
  repoName?: string;
  refName?: string;
  baseDir?: string;
  imageMap?: Record<string, string>;
  owner?: string;
}) {
  const { site } = useApp();
  const effectiveOwner = owner ?? site.owner;
  const repoImageCacheEnabled = site.features.repoImageCache;

  function rewriteImageUrl(url: string): string {
    if (!url) return url;

    const classified = classifyCacheableImageUrl(url, {
      owner: effectiveOwner,
      repoName,
      refName,
      baseDir,
    });

    if (classified) {
      const cachedUrl = imageMap?.[classified.canonicalKey];
      if (cachedUrl) return cachedUrl;

      if (classified.kind === "repo") {
        if (classified.sourceType === "relative" || repoImageCacheEnabled) {
          return buildRawRepoImagePath(classified.repo, classified.ref, classified.path);
        }
      }
      return url;
    }

    if (!repoName || /^(https?:|mailto:|data:|#)/i.test(url)) return url;
    const cleaned = url.replace(/^\//, "");
    const resolved = url.startsWith("/") ? cleaned : resolveRelativePath(baseDir, cleaned);
    const encoded = resolved.split("/").map(encodeURIComponent).join("/");
    return `/api/repos/${encodeURIComponent(repoName)}/raw/${encodeURIComponent(refName)}/${encoded}`;
  }

  function rewriteLinkUrl(url: string): string {
    if (!url || !repoName) return url;
    if (/^(https?:|mailto:|data:|#)/i.test(url)) return url;

    const cleaned = url.replace(/^\//, "");
    const resolved = url.startsWith("/") ? cleaned : resolveRelativePath(baseDir, cleaned);
    const encoded = resolved.split("/").map(encodeURIComponent).join("/");
    return `/${encodeURIComponent(repoName)}/blob/${encodeURIComponent(refName)}/${encoded}`;
  }

  const allowRawHtml = content.length <= 35_000;

  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={allowRawHtml ? [rehypeRaw, [rehypeSanitize, SANITIZE_SCHEMA]] : [[rehypeSanitize, SANITIZE_SCHEMA]]}
        components={{
          img({ src, alt, ...rest }) {
            const finalSrc = typeof src === "string" ? rewriteImageUrl(src) : undefined;
            return <img src={finalSrc} alt={alt || ""} loading="lazy" {...rest} />;
          },
          source({ srcSet, ...rest }) {
            const finalSrcSet = typeof srcSet === "string" ? rewriteSrcSet(srcSet, rewriteImageUrl) : undefined;
            return <source srcSet={finalSrcSet} {...rest} />;
          },
          a({ href, children, ...rest }) {
            const finalHref = typeof href === "string" ? rewriteLinkUrl(href) : undefined;
            const external = finalHref && /^https?:\/\//i.test(finalHref);
            return (
              <a
                href={finalHref}
                target={external ? "_blank" : undefined}
                rel={external ? "noreferrer noopener" : undefined}
                {...rest}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
