import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import {
  Check,
  Copy,
  ExternalLink,
  FileCode2,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  Star,
  Tag,
} from "lucide-react";
import type { BlobResponse, TreeResponse } from "../../shared/types";
import { ClonePopover } from "../components/ClonePopover";
import { MarkdownRenderer } from "../components/MarkdownRenderer";
import { useApp } from "../context/AppContext";
import { api } from "../lib/api";
import { formatBytes, formatRelativeTime } from "../lib/i18n";
import { useRepoContext } from "./RepoLayout";

function parseLineHash(hash: string): { start: number; end: number } | null {
  const m = /^#L(\d+)(?:-L(\d+))?$/.exec(hash);
  if (!m) return null;
  const s = Number(m[1]);
  const e = m[2] ? Number(m[2]) : s;
  return { start: Math.min(s, e), end: Math.max(s, e) };
}

export function CodePage({ mode }: { mode: "root" | "tree" | "blob" }) {
  const { repo } = useRepoContext();
  const params = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { theme, lang, t, toast, origin, ssrData } = useApp();

  const ref = params.ref || repo.defaultBranch || "main";
  const path = (params["*"] || "").replace(/^\/+|\/+$/g, "");
  const routeKey = `${repo.name.toLowerCase()}:${ref}:${path}`;

  const initialTree = mode !== "blob" && ssrData?.tree?.key === routeKey ? ssrData.tree.data : null;
  const initialBlob = mode === "blob" && ssrData?.blob?.key === routeKey ? ssrData.blob.data : null;

  const [treeData, setTreeData] = useState<TreeResponse | null>(initialTree);
  const [blobData, setBlobData] = useState<BlobResponse | null>(initialBlob);
  const [highlightedLines, setHighlightedLines] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const selectedRange = parseLineHash(location.hash);

  useEffect(() => {
    if (mode !== "blob" && initialTree && treeData === initialTree) return;
    if (mode === "blob" && initialBlob && blobData === initialBlob) return;

    let active = true;
    setError(null);
    setTreeData(null);
    setBlobData(null);
    setHighlightedLines(null);

    if (mode === "blob") {
      api
        .getBlob(repo.name, ref, path)
        .then((res) => {
          if (active) setBlobData(res);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Failed to load file");
        });
    } else {
      api
        .getTree(repo.name, ref, path)
        .then((res) => {
          if (active) setTreeData(res);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : "Failed to load directory");
        });
    }

    return () => {
      active = false;
    };
  }, [repo.name, ref, path, mode]);

  useEffect(() => {
    if (import.meta.env.SSR) return;
    let active = true;
    const text = blobData?.content;
    const filePath = blobData?.path;
    if (!text || !filePath) {
      setHighlightedLines(null);
      return;
    }
    void import("../lib/highlight")
      .then(({ highlightCodeLines }) => highlightCodeLines(text, filePath, theme))
      .then((lines) => {
        if (active) setHighlightedLines(lines);
      });
    return () => {
      active = false;
    };
  }, [blobData, theme]);

  const base = `/${encodeURIComponent(repo.name)}`;
  const pathSegments = path ? path.split("/").filter(Boolean) : [];
  const allRefs = [...new Set([repo.defaultBranch, ...repo.branches, ...repo.tags])].filter(Boolean);

  function onRefChange(nextRef: string) {
    if (mode === "blob" && path) {
      navigate(`${base}/blob/${encodeURIComponent(nextRef)}/${path}`);
    } else if (path) {
      navigate(`${base}/tree/${encodeURIComponent(nextRef)}/${path}`);
    } else {
      navigate(`${base}/tree/${encodeURIComponent(nextRef)}`);
    }
  }

  function onSelectLine(lineNum: number, shiftKey: boolean) {
    if (shiftKey && selectedRange) {
      const s = Math.min(selectedRange.start, lineNum);
      const e = Math.max(selectedRange.start, lineNum);
      navigate({ hash: s === e ? `#L${s}` : `#L${s}-L${e}` }, { replace: true });
    } else {
      navigate({ hash: `#L${lineNum}` }, { replace: true });
    }
  }

  async function copyCode() {
    if (!blobData?.content) return;
    await navigator.clipboard.writeText(blobData.content);
    setCopied(true);
    toast(t("copied"));
    setTimeout(() => setCopied(false), 1800);
  }


  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_296px] gap-6 items-start">
      <div className="flex flex-col gap-4 min-w-0">
        <div className="flex items-center justify-between gap-2.5 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <div className="inline-flex items-center gap-1.5">
              <GitBranch className="w-4 h-4" style={{ color: "var(--fg-muted)" }} />
              <select
                value={ref}
                onChange={(e) => onRefChange(e.target.value)}
                className="h-8 px-2.5 rounded-md border text-[13px] font-mono"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-default)",
                  color: "var(--fg-default)",
                }}
              >
                {allRefs.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>

            {pathSegments.length > 0 ? (
              <div className="font-mono text-xs flex items-center gap-1.5 flex-wrap">
                <Link to={`${base}/tree/${encodeURIComponent(ref)}`} className="no-underline hover:underline">
                  {repo.name}
                </Link>
                {pathSegments.map((seg, idx) => {
                  const subPath = pathSegments.slice(0, idx + 1).join("/");
                  const isLast = idx === pathSegments.length - 1;
                  return (
                    <span key={subPath} className="inline-flex items-center gap-1.5">
                      <span style={{ color: "var(--fg-subtle)" }}>/</span>
                      {isLast ? (
                        <strong>{seg}</strong>
                      ) : (
                        <Link
                          to={`${base}/tree/${encodeURIComponent(ref)}/${subPath}`}
                          className="no-underline hover:underline"
                        >
                          {seg}
                        </Link>
                      )}
                    </span>
                  );
                })}
              </div>
            ) : (
              <Link
                to={`${base}/commits/${encodeURIComponent(ref)}`}
                className="inline-flex items-center gap-1 text-xs no-underline hover:underline"
                style={{ color: "var(--fg-muted)" }}
              >
                <GitCommitHorizontal className="w-4 h-4" />
                <span>{t("commits")}</span>
              </Link>
            )}
          </div>

          <ClonePopover repoName={repo.name} />
        </div>

        {error && (
          <div
            className="rounded-lg border p-4 text-sm"
            style={{ background: "var(--bg-surface)", borderColor: "var(--signal-closed)", color: "var(--signal-closed)" }}
          >
            {error}
          </div>
        )}

        {!error && mode !== "blob" && !treeData && (
          <div className="py-12 text-center text-sm" style={{ color: "var(--fg-muted)" }}>
            {t("loading")}
          </div>
        )}

        {!error && mode === "blob" && !blobData && (
          <div className="py-12 text-center text-sm" style={{ color: "var(--fg-muted)" }}>
            {t("loading")}
          </div>
        )}

        {treeData && (
          <>
            <div
              className="rounded-lg border overflow-hidden"
              style={{ background: "var(--bg-canvas)", borderColor: "var(--border-default)" }}
            >
              {treeData.latestCommit && (
                <div
                  className="px-4 py-2.5 border-b flex items-center justify-between gap-3 text-[13px]"
                  style={{ background: "var(--bg-surface)", borderColor: "var(--border-muted)" }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {treeData.latestCommit.authorAvatarUrl && (
                      <img
                        src={treeData.latestCommit.authorAvatarUrl}
                        alt={treeData.latestCommit.authorName}
                        className="w-5 h-5 rounded-full shrink-0"
                      />
                    )}
                    <strong className="shrink-0">
                      {treeData.latestCommit.authorLogin || treeData.latestCommit.authorName}
                    </strong>
                    <Link
                      to={`${base}/commit/${treeData.latestCommit.sha}`}
                      className="truncate no-underline hover:underline"
                      style={{ color: "var(--fg-muted)" }}
                    >
                      {treeData.latestCommit.message}
                    </Link>
                  </div>
                  <div className="flex items-center gap-3 text-xs shrink-0" style={{ color: "var(--fg-muted)" }}>
                    <Link
                      to={`${base}/commit/${treeData.latestCommit.sha}`}
                      className="font-mono no-underline hover:underline"
                    >
                      {treeData.latestCommit.shortSha}
                    </Link>
                    <span>{formatRelativeTime(treeData.latestCommit.date, lang)}</span>
                  </div>
                </div>
              )}

              <table className="w-full border-collapse text-[13px]">
                <tbody>
                  {pathSegments.length > 0 && (
                    <tr className="border-b" style={{ borderColor: "var(--border-muted)" }}>
                      <td colSpan={2} className="px-3.5 py-2">
                        <Link
                          to={
                            pathSegments.length > 1
                              ? `${base}/tree/${encodeURIComponent(ref)}/${pathSegments.slice(0, -1).join("/")}`
                              : `${base}/tree/${encodeURIComponent(ref)}`
                          }
                          className="inline-flex items-center gap-2 no-underline hover:underline"
                          style={{ color: "var(--fg-default)" }}
                        >
                          <Folder className="w-4 h-4" style={{ color: "var(--accent-primary)" }} />
                          <span>..</span>
                        </Link>
                      </td>
                    </tr>
                  )}

                  {treeData.entries.map((entry) => {
                    const target =
                      entry.type === "dir"
                        ? `${base}/tree/${encodeURIComponent(ref)}/${entry.path}`
                        : `${base}/blob/${encodeURIComponent(ref)}/${entry.path}`;
                    return (
                      <tr
                        key={entry.path}
                        className="border-b last:border-b-0 transition-colors"
                        style={{ borderColor: "var(--border-muted)" }}
                      >
                        <td className="px-3.5 py-2">
                          <Link
                            to={target}
                            className="inline-flex items-center gap-2 no-underline hover:underline"
                            style={{ color: "var(--fg-default)" }}
                          >
                            {entry.type === "dir" ? (
                              <Folder className="w-4 h-4 shrink-0" style={{ color: "var(--accent-primary)" }} />
                            ) : (
                              <FileCode2 className="w-4 h-4 shrink-0" style={{ color: "var(--fg-muted)" }} />
                            )}
                            <span>{entry.name}</span>
                          </Link>
                        </td>
                        <td className="px-3.5 py-2 text-right font-mono text-xs tabular-nums" style={{ color: "var(--fg-subtle)" }}>
                          {entry.type === "file" ? formatBytes(entry.size) : ""}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {treeData.readme && (
              <div
                className="rounded-lg border overflow-hidden"
                style={{ background: "var(--bg-canvas)", borderColor: "var(--border-default)" }}
              >
                <div
                  className="px-4 py-2.5 border-b flex items-center justify-between text-xs"
                  style={{ background: "var(--bg-surface)", borderColor: "var(--border-muted)" }}
                >
                  <span className="font-mono font-semibold">{treeData.readme.name}</span>
                </div>
                <div className="p-5">
                  <MarkdownRenderer
                    content={treeData.readme.content}
                    repoName={repo.name}
                    refName={ref}
                    baseDir={path}
                    imageMap={treeData.readme.imageMap}
                  />
                </div>
              </div>
            )}
          </>
        )}

        {blobData && (
          <div
            className="rounded-lg border overflow-hidden"
            style={{ background: "var(--bg-canvas)", borderColor: "var(--border-default)" }}
          >
            <div
              className="px-4 py-2 border-b flex items-center justify-between gap-2 flex-wrap text-xs"
              style={{ background: "var(--bg-surface)", borderColor: "var(--border-muted)" }}
            >
              <div className="flex items-center gap-2.5">
                <span className="font-mono font-semibold">{blobData.name}</span>
                <span className="tabular-nums" style={{ color: "var(--fg-muted)" }}>
                  {blobData.content ? `${blobData.content.split("\n").length} lines · ` : ""}
                  {formatBytes(blobData.size)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {blobData.content && (
                  <button
                    type="button"
                    onClick={() => void copyCode()}
                    className="h-6 px-2 rounded border inline-flex items-center gap-1 cursor-pointer"
                    style={{
                      background: "var(--bg-canvas)",
                      borderColor: "var(--border-default)",
                      color: "var(--fg-default)",
                    }}
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>Copy</span>
                  </button>
                )}
                <a
                  href={blobData.rawUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="h-6 px-2 rounded border inline-flex items-center gap-1 no-underline"
                  style={{
                    background: "var(--bg-canvas)",
                    borderColor: "var(--border-default)",
                    color: "var(--fg-default)",
                  }}
                >
                  <span>{t("rawFile")}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>

            {blobData.mimeHint.startsWith("image/") ? (
              <div className="p-6 flex justify-center" style={{ background: "var(--bg-surface)" }}>
                <img
                  src={blobData.cachedImageUrl || blobData.rawUrl}
                  alt={blobData.name}
                  className="max-w-full max-h-[540px] rounded border"
                  style={{ borderColor: "var(--border-default)" }}
                />
              </div>
            ) : blobData.isTooLarge || blobData.isBinary || blobData.content === null ? (
              <div className="p-8 text-center text-sm" style={{ color: "var(--fg-muted)" }}>
                <p className="mb-3">{t("largeFileNotice")}</p>
                <a
                  href={blobData.rawUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="h-8 px-3 rounded-md border inline-flex items-center gap-1.5 no-underline text-xs font-medium"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--border-default)",
                    color: "var(--fg-default)",
                  }}
                >
                  <span>{t("rawFile")}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse font-mono text-[12.5px] leading-relaxed">
                  <tbody>
                    {blobData.content.split("\n").map((line, idx) => {
                      const num = idx + 1;
                      const isSel = Boolean(selectedRange && num >= selectedRange.start && num <= selectedRange.end);
                      return (
                        <tr
                          key={num}
                          style={{ background: isSel ? "var(--diff-select-bg)" : "transparent" }}
                        >
                          <td
                            onClick={(e) => onSelectLine(num, e.shiftKey)}
                            className="w-[52px] px-3 text-right select-none cursor-pointer border-r align-top tabular-nums"
                            style={{ borderColor: "var(--border-muted)", color: "var(--fg-subtle)" }}
                          >
                            {num}
                          </td>
                          <td className="px-4 whitespace-pre align-top">
                            {highlightedLines?.[idx] !== undefined ? (
                              <span dangerouslySetInnerHTML={{ __html: highlightedLines[idx] }} />
                            ) : (
                              line
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      <aside className="flex flex-col gap-5">
        <div className="pb-4 border-b" style={{ borderColor: "var(--border-muted)" }}>
          <h3 className="text-sm font-semibold mb-2 mt-0">{t("about")}</h3>
          <p className="text-[13px] mb-3 mt-0" style={{ color: "var(--fg-muted)" }}>
            {repo.description || t("noDescription")}
          </p>
          {repo.topics.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-3">
              {repo.topics.map((tp) => (
                <span
                  key={tp}
                  className="px-2 py-0.5 rounded-full text-[11px] font-medium border"
                  style={{
                    borderColor: "var(--accent-primary)",
                    color: "var(--accent-primary)",
                    background: "var(--accent-primary-bg)",
                  }}
                >
                  {tp}
                </span>
              ))}
            </div>
          )}
          <ul className="list-none m-0 p-0 flex flex-col gap-2 text-[13px]" style={{ color: "var(--fg-muted)" }}>
            <li className="flex items-center gap-2">
              <Star className="w-4 h-4" />
              <span className="tabular-nums">{repo.stars} stars</span>
            </li>
            {repo.license && (
              <li className="flex items-center gap-2">
                <Tag className="w-4 h-4" />
                <span>{repo.license} license</span>
              </li>
            )}
            {repo.language && (
              <li className="flex items-center gap-2">
                <FileCode2 className="w-4 h-4" />
                <span>{repo.language}</span>
              </li>
            )}
          </ul>
        </div>

        <div className="pb-4 border-b" style={{ borderColor: "var(--border-muted)" }}>
          <h3 className="text-[13px] font-semibold mb-2 mt-0">Quick Clone</h3>
          <div
            className="flex items-center rounded-md border overflow-hidden"
            style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
          >
            <input
              type="text"
              readOnly
              value={`git clone ${origin}/${repo.name}.git`}
              className="flex-1 bg-transparent border-none px-2.5 py-1.5 font-mono text-xs min-w-0 outline-none"
            />
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(`git clone ${origin}/${repo.name}.git`);
                toast(t("copied"));
              }}
              className="px-2.5 py-1.5 border-l cursor-pointer"
              style={{ borderColor: "var(--border-default)", color: "var(--fg-muted)" }}
              title="Copy"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {repo.latestRelease && (
          <div>
            <h3 className="text-[13px] font-semibold mb-2 mt-0">{t("releases")}</h3>
            <Link to={`${base}/releases`} className="inline-flex items-center gap-2 text-sm no-underline hover:underline">
              <Tag className="w-4 h-4" />
              <strong>{repo.latestRelease.tagName}</strong>
              <span
                className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                style={{ background: "var(--signal-open-bg)", color: "var(--signal-open)" }}
              >
                Latest
              </span>
            </Link>
          </div>
        )}
      </aside>
    </div>
  );
}
