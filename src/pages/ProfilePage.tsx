import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { BookMarked, Building2, ExternalLink, Link2, MapPin, Users } from "lucide-react";
import type { ProfileData } from "../../shared/types";
import { Layout } from "../components/Layout";
import { MarkdownRenderer } from "../components/MarkdownRenderer";
import { StarButton } from "../components/StarButton";
import { useApp } from "../context/AppContext";
import { api } from "../lib/api";
import { formatRelativeTime } from "../lib/i18n";

export function ProfilePage() {
  const { lang, t, ssrData } = useApp();
  const [data, setData] = useState<ProfileData | null>(() => ssrData?.profile ?? null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedLang, setSelectedLang] = useState("all");

  useEffect(() => {
    if (ssrData?.profile && data) return;
    let active = true;
    api
      .getProfile()
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Failed to load profile");
      });
    return () => {
      active = false;
    };
  }, []);

  const languages = useMemo(() => {
    if (!data) return [];
    return [...new Set(data.repos.map((r) => r.language).filter((x): x is string => Boolean(x)))].sort();
  }, [data]);

  const filteredRepos = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.repos.filter((r) => {
      const matchQ = !q || r.name.toLowerCase().includes(q) || (r.description || "").toLowerCase().includes(q);
      const matchL = selectedLang === "all" || r.language === selectedLang;
      return matchQ && matchL;
    });
  }, [data, search, selectedLang]);

  return (
    <Layout>
      <main className="max-w-[1280px] mx-auto px-5 py-6">
        {error ? (
          <div
            className="rounded-lg border p-6 text-sm"
            style={{ background: "var(--bg-surface)", borderColor: "var(--signal-closed)", color: "var(--signal-closed)" }}
          >
            {error}
          </div>
        ) : !data ? (
          <div className="py-16 text-center text-sm" style={{ color: "var(--fg-muted)" }}>
            {t("loading")}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[280px_minmax(0,1fr)] gap-7 items-start">
            {(() => {
              const isOrg = data.accountType === "Organization";
              const readmeRepo = data.profileReadmeRepo || (isOrg ? ".github" : data.login);
              const readmePath = data.profileReadmePath || (isOrg ? "profile/README.md" : "README.md");
              const readmeRef = data.profileReadmeRef || "main";
              const readmeBaseDir = readmePath.includes("/") ? readmePath.slice(0, readmePath.lastIndexOf("/")) : "";

              return (
                <>
                  <aside className="flex flex-col gap-4">
                    <img
                      src={data.avatarUrl}
                      alt={data.login}
                      className={isOrg ? "w-28 h-28 rounded-xl border" : "w-28 h-28 rounded-full border"}
                      style={{ borderColor: "var(--border-default)" }}
                    />
                    <div>
                      <h1 className="text-2xl font-semibold leading-tight m-0">{data.name || data.login}</h1>
                      <div className="flex items-center gap-2 flex-wrap mt-0.5">
                        <span className="font-mono text-[15px]" style={{ color: "var(--fg-muted)" }}>
                          @{data.login}
                        </span>
                        {isOrg && (
                          <span
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-medium"
                            style={{ borderColor: "var(--border-default)", color: "var(--fg-muted)" }}
                          >
                            <Building2 className="w-3 h-3" />
                            <span>{t("organizationBadge")}</span>
                          </span>
                        )}
                      </div>
                    </div>
                    {data.bio && <p className="text-sm m-0">{data.bio}</p>}

                    <div className="flex items-center gap-2 flex-wrap">
                      <a
                        href={`https://github.com/${data.login}`}
                        target="_blank"
                        rel="noreferrer"
                        className="h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 no-underline"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-default)",
                          color: "var(--fg-default)",
                        }}
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{t("viewOnGithub")}</span>
                      </a>
                      {data.profileReadme !== null && (
                        <Link
                          to={`/${encodeURIComponent(readmeRepo)}/tree/${encodeURIComponent(readmeRef)}`}
                          className="h-7 px-2.5 rounded-md border text-xs font-medium inline-flex items-center gap-1.5 no-underline"
                          style={{
                            background: "var(--bg-surface)",
                            borderColor: "var(--border-default)",
                            color: "var(--fg-default)",
                          }}
                        >
                          <span>{isOrg ? ".github" : "Profile Repo"}</span>
                        </Link>
                      )}
                    </div>

                    <ul className="list-none m-0 p-0 flex flex-col gap-2 text-[13px]" style={{ color: "var(--fg-muted)" }}>
                      {isOrg ? (
                        <li className="flex items-center gap-2">
                          <BookMarked className="w-4 h-4 shrink-0" />
                          <span className="tabular-nums">
                            {data.repos.length} {t("publicRepos")}
                          </span>
                        </li>
                      ) : (
                        <li className="flex items-center gap-2">
                          <Users className="w-4 h-4 shrink-0" />
                          <span className="tabular-nums">
                            {data.followers} followers · {data.following} following
                          </span>
                        </li>
                      )}
                      {data.location && (
                        <li className="flex items-center gap-2">
                          <MapPin className="w-4 h-4 shrink-0" />
                          <span>{data.location}</span>
                        </li>
                      )}
                      {data.websiteUrl && (
                        <li className="flex items-center gap-2">
                          <Link2 className="w-4 h-4 shrink-0" />
                          <a
                            href={data.websiteUrl.startsWith("http") ? data.websiteUrl : `https://${data.websiteUrl}`}
                            target="_blank"
                            rel="noreferrer"
                            className="truncate"
                          >
                            {data.websiteUrl.replace(/^https?:\/\//, "")}
                          </a>
                        </li>
                      )}
                    </ul>
                  </aside>

                  <section className="flex flex-col gap-6 min-w-0">
                    {data.profileReadme && (
                      <div
                        className="rounded-lg border overflow-hidden"
                        style={{ background: "var(--bg-canvas)", borderColor: "var(--border-default)" }}
                      >
                        <div
                          className="px-4 py-2.5 border-b flex items-center justify-between text-xs"
                          style={{ background: "var(--bg-surface)", borderColor: "var(--border-muted)" }}
                        >
                          <span className="font-mono">
                            {readmeRepo} / <strong>{readmePath}</strong>
                          </span>
                          <span style={{ color: "var(--fg-muted)" }}>
                            {isOrg ? "Organization README" : "Profile README"}
                          </span>
                        </div>
                        <div className="p-5">
                          <MarkdownRenderer
                            content={data.profileReadme}
                            repoName={readmeRepo}
                            refName={readmeRef}
                            baseDir={readmeBaseDir}
                            imageMap={data.profileReadmeImageMap}
                          />
                        </div>
                      </div>
                    )}

              <div>
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-semibold m-0">
                    {t("allPublicRepos")} ({filteredRepos.length})
                  </h2>
                </div>

                <div className="flex items-center gap-2 flex-wrap mb-3.5">
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t("searchRepos")}
                    className="h-8 px-2.5 rounded-md border text-[13px] flex-1 min-w-[200px] outline-none"
                    style={{
                      background: "var(--bg-canvas)",
                      borderColor: "var(--border-default)",
                      color: "var(--fg-default)",
                    }}
                  />
                  <select
                    value={selectedLang}
                    onChange={(e) => setSelectedLang(e.target.value)}
                    className="h-8 px-2.5 rounded-md border text-[13px]"
                    style={{
                      background: "var(--bg-canvas)",
                      borderColor: "var(--border-default)",
                      color: "var(--fg-default)",
                    }}
                  >
                    <option value="all">{t("allLanguages")}</option>
                    {languages.map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {filteredRepos.map((repo) => (
                    <article
                      key={repo.name}
                      className="rounded-lg border p-4 flex flex-col justify-between gap-3 transition-colors"
                      style={{ background: "var(--bg-canvas)", borderColor: "var(--border-default)" }}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <Link
                            to={`/${encodeURIComponent(repo.name)}`}
                            className="inline-flex items-center gap-1.5 font-semibold text-sm no-underline hover:underline min-w-0"
                            style={{ color: "var(--accent-primary)" }}
                          >
                            <BookMarked className="w-4 h-4 shrink-0" />
                            <span className="truncate">{repo.name}</span>
                          </Link>
                          <StarButton
                            repoName={repo.name}
                            initialStarred={repo.starred}
                            initialCount={repo.stars}
                            compact
                          />
                        </div>
                        <p className="mt-2 mb-0 text-[13px] leading-snug" style={{ color: "var(--fg-muted)" }}>
                          {repo.description || t("noDescription")}
                        </p>
                      </div>

                      <div
                        className="flex items-center gap-3.5 text-xs flex-wrap"
                        style={{ color: "var(--fg-muted)" }}
                      >
                        {repo.language && (
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              className="w-2.5 h-2.5 rounded-full inline-block"
                              style={{ background: repo.languageColor || "var(--accent-primary)" }}
                            />
                            {repo.language}
                          </span>
                        )}
                        {repo.license && <span>{repo.license}</span>}
                        <span>{formatRelativeTime(repo.updatedAt, lang)}</span>
                      </div>
                    </article>
                  ))}
                </div>
              </div>
                  </section>
                </>
              );
            })()}
          </div>
        )}
      </main>
    </Layout>
  );
}
