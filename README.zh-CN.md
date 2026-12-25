# Gitflare

[English](README.md) | **简体中文**

部署在 **Cloudflare Workers** 上的轻量级开源 **Git 托管门户**（底层由 GitHub 公开仓库承载）。支持边缘 SSR、只读 Git Smart HTTP v2 流式 `git clone` 代理、GitHub App 登录、Star、Issues 讨论、与 `github.com` 实时同步的 PR **Pending Review** 以及 Cloudflare R2 安全图床，对 Cloudflare 免费套餐友好。

---

## 核心特性

- **边缘 SSR 与 SEO**：基于 React 19 `renderToString` + React Router `StaticRouter` + Hono 在边缘直出完整 HTML、动态 `<title>` / OpenGraph 分享卡片与 `__INITIAL_DATA__` 无缝水合；`forge_theme` / `forge_lang` Cookie 同步避免首屏主题闪烁；匿名 HTML 走 `caches.default` 30 秒缓存，登录态强制 `no-store`。
- **极简短路径**：`/` 与 `/{owner}` 展示个人主页与 Profile README，`/{repo}` 直接访问公开仓库（兼容 `/{owner}/{repo}/*` 302 自动跳转）。
- **只读 `git clone` 代理**：基于 Workers 流式转发 Git Smart HTTP v2 协议，支持 `git clone https://你的域名/{repo}.git`（及 `/{owner}/{repo}.git`）；主动拒绝 `git-receive-pack`（403）且永不透传 Cookie 或认证头，杜绝私有仓库泄露。
- **GitHub App 登录与无状态加密会话**：AES-256-GCM 加密的 `HttpOnly` Cookie，内置 Refresh Token 自动静默续期，支持站内点亮/取消 Star。
- **代码浏览与 README 增强**：Shiki 仅在浏览器端按需加载（纯 JS 引擎无 WASM，完全排除在 Worker Bundle 之外）、`#L10-L20` 行号锚点、README 相对路径图片自动重写至流式 Raw 代理、大文件/二进制文件降级预览。
- **Issues & 同步 Pending PR Review**：支持新建 Issue、评论、Emoji Reaction、关闭/重开；PR 支持 Conversation / Commits / Files Changed、Unified & Split 双视图、单行/多行评论，以及与 `github.com` 实时同步的 **Pending Review**（增/改/删草稿、Resolve 线程、Submit / Discard）。
- **Cloudflare R2 图床与仓库图片缓存（可选）**：Issue / PR 编辑器支持拖拽、粘贴、选图上传至 R2；同时自动在 R2 的 `repo-cache/` 前缀下缓存公开仓库与 README 中的图片（相对路径、本账号 GitHub 绝对图链及公开 `user-attachments`），在 SSR / 页面渲染层直接替换为 R2 公开访问链接，并在 `/raw` 路由命中时 `302` 跳转至 R2。后端严格校验文件头 Magic Bytes（仅放行真实 PNG/JPEG/GIF/WebP，默认 ≤ 5MB，永久阻断 SVG/HTML），可通过 `R2_REPO_IMAGE_CACHE_*` 变量灵活调优。
- **内置开箱配置向导**：当 `GITHUB_OWNER` 尚未填写时，访问首页自动展示可视化 **配置向导页**（`/_setup`），实时检测各项能力就绪状态，并提供一键复制 Callback URL 与 Wrangler 部署命令。

---

## 渐进式能力矩阵

Gitflare 支持优雅降级 —— 无需任何 Secret，**仅填写 `GITHUB_OWNER` 即可在 1 分钟内跑通只读站点**，其余能力按需开启：

| 配置档位 | 所需变量 | 解锁能力 |
|---|---|---|
| **1. 极速只读** | `GITHUB_OWNER` | 个人主页、代码浏览、Commits、Releases、边缘 SSR、只读 `git clone`（60 次/小时 API 额度） |
| **2. 生产只读（推荐）** | + `GITHUB_PUBLIC_READ_TOKEN` | 匿名额度提升至 5,000 次/小时，并支持 GraphQL 置顶仓库 |
| **3. 完整协作** | + GitHub App OAuth + `SESSION_SECRET` | GitHub 登录、Star、发 Issue/评论/Reaction、同步 PR Pending Review |
| **4. R2 图床与图片缓存** | + R2 `UPLOADS` 绑定 + `R2_PUBLIC_ORIGIN` | Issue / PR 编辑器传图 + 公开仓库与 README 图片 R2 自动缓存及链接替换（支持 `R2_REPO_IMAGE_CACHE_*` 调参） |

---

## 5 分钟快速上手

### 1. 克隆并安装依赖

```bash
git clone https://github.com/Iamliuxiaozhen/Gitflare.git
cd Gitflare
pnpm install
```

### 2. 运行交互式配置向导

```bash
pnpm setup
```

向导会引导输入 `GITHUB_OWNER`（以及可选的 Token 和域名），自动生成 32 字节强随机 `SESSION_SECRET`，写入本地 `.dev.vars`（已加入 `.gitignore`），并可同步更新 [`wrangler.jsonc`](wrangler.jsonc) 中的非敏感配置。

也可以手动复制 [`.dev.vars.example`](.dev.vars.example) 为 `.dev.vars` 后编辑。

### 3. 启动本地开发

```bash
pnpm dev
```

打开 `http://localhost:5173` 即可预览；随时访问 `http://localhost:5173/_setup` 查看当前配置诊断清单。

---

## 部署到 Cloudflare Workers

### 第一步：填写 `wrangler.jsonc`

在 [`wrangler.jsonc`](wrangler.jsonc) 的 `vars` 中配置非敏感项：

```jsonc
"vars": {
  "GITHUB_OWNER": "your-github-username",
  "SITE_NAME": "Gitflare",
  "APP_ORIGIN": "https://git.example.com",
  "R2_PUBLIC_ORIGIN": "https://assets.example.com", // 不用 R2 时留空即可
  "R2_REPO_IMAGE_CACHE": "true",                    // 是否开启仓库/README 图片 R2 缓存（"true" | "false"）
  "R2_REPO_IMAGE_CACHE_PREFIX": "repo-cache",       // R2 缓存前缀（可单独配置 Lifecycle 过期清理）
  "R2_REPO_IMAGE_CACHE_MAX_BYTES": "5242880",       // 单图最大缓存字节数（默认 5MB，范围 64KB~20MB）
  "R2_REPO_IMAGE_CACHE_REVALIDATE_SECONDS": "3600", // 后台 ETag 校验最小间隔秒数（默认 1 小时，0 为仅随提交校验）
  "R2_REPO_IMAGE_CACHE_GH_ASSETS": "true"           // 是否同时缓存 README 中的 GitHub 公开附件图链
}
```

> **提示**：如果暂不启用 R2 图床，部署前可以先创建空桶（`npx wrangler r2 bucket create gitflare-uploads`），或者直接删除 `wrangler.jsonc` 中的 `r2_buckets` 段。

### 第二步：（推荐）准备公开只读 PAT

在 **GitHub Settings → Developer settings → Fine-grained personal access tokens** 创建一个权限**仅限 Public Repositories (read-only)** 的 PAT，写入 Worker Secret：

```bash
npx wrangler secret put GITHUB_PUBLIC_READ_TOKEN
```

### 第三步：（可选）创建 GitHub App 以开启登录与协作

在 **GitHub Settings → Developer settings → GitHub Apps** 新建 GitHub App 并安装到目标账号/组织：

- **Callback URLs**：
  - `https://你的域名/api/auth/callback`
  - `http://localhost:5173/api/auth/callback`（本地开发）
- **Expire user authorization tokens**：勾选启用（后端已内置自动续期）
- **Repository permissions**：
  - `Contents`: Read-only
  - `Metadata`: Read-only
  - `Issues`: Read & write
  - `Pull requests`: Read & write
- **Account permissions**：
  - `Starring`: Read & write

写入生产环境 Secrets：

```bash
npx wrangler secret put GITHUB_APP_CLIENT_ID
npx wrangler secret put GITHUB_APP_CLIENT_SECRET
# 生成 32 字节十六进制密钥：openssl rand -hex 32
npx wrangler secret put SESSION_SECRET
```

### 第四步：（可选）配置 Cloudflare R2 图床

1. 创建与 `wrangler.jsonc` 中 `r2_buckets[0].bucket_name` 同名的 R2 存储桶：
   ```bash
   npx wrangler r2 bucket create gitflare-uploads
   ```
2. 在 Cloudflare Dashboard 为该存储桶绑定公开自定义域名，并将该域名填入 `wrangler.jsonc` 的 `R2_PUBLIC_ORIGIN`。
3. **建议补充（免费）**：在 Cloudflare Dashboard → Security → WAF → Rate limiting rules 为 `POST /api/uploads` 添加限流规则（例如单 IP 每分钟最多 10 次），保护 R2 免费额度。

### 第五步：一键发布

```bash
pnpm deploy
```

---

## 常用开发与测试命令

```bash
pnpm typecheck   # 客户端 + Worker TypeScript 类型校验
pnpm test        # 运行 Vitest 单元与 SSR 测试
pnpm build       # 构建生产环境静态资源与 Worker SSR 产物
```

---

## 开源协议

本项目基于 [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE) 开源。
