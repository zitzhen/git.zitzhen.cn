import { useState } from "react";
import { Link } from "react-router";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  CircleDashed,
  Copy,
  ImagePlus,
  KeyRound,
  ShieldCheck,
  Terminal,
  UserCheck,
} from "lucide-react";
import { Layout } from "../components/Layout";
import { useApp } from "../context/AppContext";

function CopyLine({ text }: { text: string }) {
  const { t, toast } = useApp();
  const [copied, setCopied] = useState(false);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast(t("copied"));
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast(text);
    }
  }

  return (
    <div
      className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 font-mono text-xs overflow-x-auto"
      style={{ background: "var(--bg-canvas)", borderColor: "var(--border-default)" }}
    >
      <code className="whitespace-pre text-left" style={{ color: "var(--fg-default)" }}>
        {text}
      </code>
      <button
        type="button"
        onClick={() => void onCopy()}
        className="shrink-0 p-1 rounded hover:opacity-80 cursor-pointer"
        style={{ color: "var(--fg-muted)" }}
        title="Copy"
        aria-label="Copy"
      >
        {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}

export function SetupGuidePage() {
  const { site, origin, lang } = useApp();
  const isZh = lang === "zh";
  const baseOrigin = origin || (typeof window !== "undefined" ? window.location.origin : "https://your-domain.example");
  const callbackUrl = `${baseOrigin}/api/auth/callback`;

  const steps = [
    {
      id: "owner",
      done: site.configured,
      badge: isZh ? "必需" : "Required",
      icon: <UserCheck className="w-4 h-4" />,
      title: isZh ? "1. 指定 GitHub 目标账号或组织 (GITHUB_OWNER)" : "1. Set Target GitHub User or Org (GITHUB_OWNER)",
      detail: site.configured
        ? isZh
          ? `当前已绑定公开仓库来源：@${site.owner}（站点名称：${site.siteName}）`
          : `Serving public repositories from @${site.owner} (site name: ${site.siteName}).`
        : isZh
        ? "仅需配置 GITHUB_OWNER 即可立即启动只读 Git 门户（支持代码浏览、边缘 SSR 与 git clone 代理）。"
        : "Setting GITHUB_OWNER alone is enough to launch a working read-only Git portal with edge SSR and git clone proxy.",
      snippet: `"vars": {\n  "GITHUB_OWNER": "your-github-username",\n  "SITE_NAME": "Gitflare"\n}`,
    },
    {
      id: "pat",
      done: site.features.publicReadToken,
      badge: isZh ? "推荐" : "Recommended",
      icon: <KeyRound className="w-4 h-4" />,
      title: isZh ? "2. 配置匿名只读令牌 (GITHUB_PUBLIC_READ_TOKEN)" : "2. Add Public Read Token (GITHUB_PUBLIC_READ_TOKEN)",
      detail: site.features.publicReadToken
        ? isZh
          ? "已配置兜底只读 Token，游客享有 5,000 次/小时 GitHub API 额度与 GraphQL 置顶仓库支持。"
          : "Configured. Anonymous visitors get 5,000 req/hr GitHub API quota and GraphQL pinned repos."
        : isZh
        ? "未配置时仍可匿名访问（受限于 GitHub 60 次/小时）。建议创建仅含 Public Repositories (read-only) 权限的 Fine-grained PAT。"
        : "Works without a token up to GitHub's 60 req/hr limit. Create a Fine-grained PAT scoped strictly to Public Repositories (read-only) for 5,000 req/hr.",
      snippet: "npx wrangler secret put GITHUB_PUBLIC_READ_TOKEN",
    },
    {
      id: "oauth",
      done: site.features.oauth,
      badge: isZh ? "可选 · 协作交互" : "Optional · Collaboration",
      icon: <ShieldCheck className="w-4 h-4" />,
      title: isZh ? "3. 启用 GitHub App 登录（Star / Issues / 同步 PR Review）" : "3. Enable GitHub App OAuth (Star, Issues & Synced PR Review)",
      detail: site.features.oauth
        ? isZh
          ? "GitHub App OAuth 与 AES-256-GCM 会话密钥已就绪，访客可登录参与协作。"
          : "GitHub App OAuth and AES-256-GCM session encryption are active."
        : isZh
        ? "在 GitHub Developer Settings 创建 GitHub App（勾选 Expire user authorization tokens），授予 Account: Starring (R/W) 及 Repository: Contents (R), Metadata (R), Issues (R/W), Pull requests (R/W)，并添加下方 Callback URL："
        : "Create a GitHub App (enable 'Expire user authorization tokens') with Account: Starring (R/W) and Repository: Contents (R), Metadata (R), Issues (R/W), Pull requests (R/W), then add this Callback URL:",
      snippet: callbackUrl,
      extraSnippet:
        "npx wrangler secret put GITHUB_APP_CLIENT_ID\nnpx wrangler secret put GITHUB_APP_CLIENT_SECRET\nnpx wrangler secret put SESSION_SECRET",
    },
    {
      id: "r2",
      done: site.features.uploads,
      badge: isZh ? "可选 · 图床" : "Optional · Uploads",
      icon: <ImagePlus className="w-4 h-4" />,
      title: isZh
        ? "4. 绑定 Cloudflare R2 图床与仓库图片缓存 (UPLOADS + R2_PUBLIC_ORIGIN)"
        : "4. Enable Cloudflare R2 Uploads & Repo Image Cache (UPLOADS + R2_PUBLIC_ORIGIN)",
      detail: site.features.uploads
        ? isZh
          ? `R2 已启用，公开域名：${site.r2PublicOrigin}（仓库/README 图片缓存：${site.features.repoImageCache ? "已开启" : "已通过 R2_REPO_IMAGE_CACHE 关闭"}）。`
          : `R2 enabled via ${site.r2PublicOrigin} (repo/README image cache: ${site.features.repoImageCache ? "active" : "disabled via R2_REPO_IMAGE_CACHE"}).`
        : isZh
        ? "开启后支持 Issue / PR 拖拽粘贴传图，并自动在 R2 中缓存公开仓库与 README 的 PNG/JPG/GIF/WebP 图片、将页面链接替换为 R2 直链（永久拦截 SVG，可通过 R2_REPO_IMAGE_CACHE_* 参数调优）。"
        : "Enables drag-and-drop Issue/PR image uploads and automatic R2 caching & direct link rewriting for public repo/README PNG/JPG/GIF/WebP images (SVG blocked; tunable via R2_REPO_IMAGE_CACHE_* vars).",
      snippet: "npx wrangler r2 bucket create gitflare-uploads",
    },
  ];

  return (
    <Layout>
      <main className="max-w-[920px] mx-auto px-5 py-8 flex flex-col gap-6">
        <section
          className="rounded-xl border p-6 flex flex-col gap-3"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
        >
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="inline-flex items-center gap-2">
              <span
                className="px-2.5 py-0.5 rounded-full text-xs font-semibold border"
                style={{
                  borderColor: site.configured ? "var(--signal-open)" : "var(--accent-primary)",
                  color: site.configured ? "var(--signal-open)" : "var(--accent-primary)",
                }}
              >
                {site.configured
                  ? isZh
                    ? "基础配置已就绪"
                    : "Instance Ready"
                  : isZh
                  ? "首次运行引导"
                  : "First-Run Setup"}
              </span>
              <span className="font-mono text-xs" style={{ color: "var(--fg-subtle)" }}>
                /_setup
              </span>
            </div>

            {site.configured && (
              <Link
                to="/"
                className="h-8 px-3 rounded-md text-xs font-medium inline-flex items-center gap-1.5 no-underline"
                style={{ background: "var(--action-green)", color: "var(--action-green-fg)" }}
              >
                <span>{isZh ? `进入 @${site.owner} 主页` : `Open @${site.owner} Portal`}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            )}
          </div>

          <h1 className="text-2xl font-bold m-0 tracking-tight">
            {isZh ? `欢迎使用 ${site.siteName}` : `Welcome to ${site.siteName}`}
          </h1>
          <p className="text-sm m-0 leading-relaxed" style={{ color: "var(--fg-muted)" }}>
            {isZh
              ? "Gitflare 是运行在 Cloudflare Workers 上的开源 Git 托管门户，支持边缘 SSR、只读 git clone 代理、Issues、同步 PR Pending Review 与 R2 安全图床。按下方清单完成配置，无需硬编码任何个人部署信息。"
              : "Gitflare is an open-source Git portal on Cloudflare Workers featuring edge SSR, a read-only git clone proxy, Issues, synced GitHub PR Pending Review, and R2 image uploads. Follow the checklist below to configure your instance."}
          </p>
        </section>

        <section
          className="rounded-xl border p-5 flex flex-col gap-3"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
        >
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Terminal className="w-4 h-4" style={{ color: "var(--accent-primary)" }} />
            <span>{isZh ? "快速交互式配置（本地开发与部署命令生成）" : "Interactive Setup Helper (Local Dev & Deploy Commands)"}</span>
          </div>
          <p className="text-xs m-0 leading-relaxed" style={{ color: "var(--fg-muted)" }}>
            {isZh
              ? "在项目根目录运行下方命令，向导会自动生成安全的 SESSION_SECRET、写入本地 .dev.vars、可选更新 wrangler.jsonc 并打印生产部署步骤："
              : "Run the interactive setup script in the repository root to generate a random SESSION_SECRET, create .dev.vars, optionally update wrangler.jsonc, and print production deploy commands:"}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <CopyLine text="pnpm install && pnpm setup" />
            <CopyLine text="pnpm dev" />
          </div>
        </section>

        <section className="flex flex-col gap-3.5">
          <h2 className="text-base font-semibold m-0">
            {isZh ? "实例配置诊断清单" : "Live Configuration Checklist"}
          </h2>

          {steps.map((step) => (
            <div
              key={step.id}
              className="rounded-xl border p-5 flex flex-col gap-3"
              style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
            >
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2.5 min-w-0">
                  {step.done ? (
                    <CheckCircle2 className="w-5 h-5 shrink-0" style={{ color: "var(--signal-open)" }} />
                  ) : (
                    <CircleDashed className="w-5 h-5 shrink-0" style={{ color: "var(--fg-subtle)" }} />
                  )}
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                    {step.icon}
                    <span>{step.title}</span>
                  </span>
                </div>

                <span
                  className="px-2 py-0.5 rounded-full text-[11px] font-medium border shrink-0"
                  style={{
                    borderColor: step.done ? "var(--signal-open)" : "var(--border-default)",
                    color: step.done ? "var(--signal-open)" : "var(--fg-muted)",
                  }}
                >
                  {step.done ? (isZh ? "已启用" : "Active") : step.badge}
                </span>
              </div>

              <p className="text-xs m-0 leading-relaxed" style={{ color: "var(--fg-muted)" }}>
                {step.detail}
              </p>

              <CopyLine text={step.snippet} />
              {step.extraSnippet && <CopyLine text={step.extraSnippet} />}
            </div>
          ))}
        </section>

        <section
          className="rounded-xl border p-5 flex flex-col gap-2.5"
          style={{ background: "var(--bg-surface)", borderColor: "var(--border-default)" }}
        >
          <div className="text-sm font-semibold">
            {isZh ? "部署到 Cloudflare Workers" : "Deploy to Cloudflare Workers"}
          </div>
          <p className="text-xs m-0 leading-relaxed" style={{ color: "var(--fg-muted)" }}>
            {isZh
              ? "完成 wrangler.jsonc 与 Secrets 配置后，执行一条命令即可构建静态资源、边缘 SSR 与 Worker 并发布上线："
              : "Once wrangler.jsonc and any optional Worker secrets are set, build and deploy with a single command:"}
          </p>
          <CopyLine text="pnpm deploy" />
        </section>
      </main>
    </Layout>
  );
}
