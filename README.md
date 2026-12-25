# Gitflare

**English** | [简体中文](README.zh-CN.md)

A lightweight, self-hosted **Git portal deployed on Cloudflare Workers**, backed by GitHub's public repositories. Browse code with edge SSR, clone over HTTPS via a streaming read-only Git Smart HTTP v2 proxy, open and comment on Issues, review Pull Requests with live-synced **Pending Reviews**, and upload images to Cloudflare R2 — all on Cloudflare's free tier.

---

## Features

- **Edge SSR & SEO**: React 19 `renderToString` + React Router `StaticRouter` + Hono serve full HTML, dynamic `<title>` / OpenGraph meta tags, and `__INITIAL_DATA__` hydration directly from Cloudflare's edge. Anonymous HTML responses use `caches.default` (30s edge TTL); authenticated sessions enforce `Cache-Control: no-store`.
- **Clean Short URLs**: `/` and `/{owner}` render the profile overview & Profile README; `/{repo}` opens any public repository directly (with HTTP 302 compatibility redirects from `/{owner}/{repo}/*`).
- **Read-Only `git clone` Proxy**: Streaming Git Smart HTTP v2 proxy supporting `git clone https://your-domain/{repo}.git` (and `/{owner}/{repo}.git`). Actively blocks `git-receive-pack` (403) and strips all cookies/auth headers so private repositories can never be exposed.
- **GitHub App OAuth & Stateless Sessions**: Encrypted `HttpOnly` AES-256-GCM session cookies with automatic refresh-token rotation and in-portal repository starring.
- **Code Browser & Markdown**: Lazy client-only Shiki syntax highlighting (JavaScript regex engine, zero WASM, excluded from the Worker bundle), `#L10-L20` line anchors, relative README image rewriting to a streaming raw proxy, and graceful binary/large-file previews.
- **Issues & Synced PR Pending Review**: Create issues, comment, add emoji reactions, close/reopen; inspect PR Conversation / Commits / Files Changed in Unified or Split diff views, add single-line or multi-line comments, and manage **Pending Reviews** synced live with `github.com` (add/edit/delete drafts, resolve threads, submit or discard).
- **Cloudflare R2 Image Uploads & Repo Image Cache (Optional)**: Drag, paste, or pick images directly inside Markdown editors, and automatically cache public repository/README images (relative paths, same-owner GitHub raw/blob URLs, and public `user-attachments`) into R2 under `repo-cache/`, rewriting rendered HTML/SSR `<img>` & `<picture><source>` URLs directly to R2 while redirecting `/raw` hits with HTTP 302. Server-side magic-byte inspection permits only real PNG, JPEG, GIF, and WebP files (≤ 5 MB by default) and permanently rejects SVG/HTML.
- **Built-in Onboarding**: Deploying with an empty `GITHUB_OWNER` automatically serves an interactive **Setup Guide** (`/_setup`) showing live feature status and one-click copyable Callback URLs and Wrangler commands.

---

## Architecture

```mermaid
flowchart LR
  User["Browser / git CLI"] --> CF["Cloudflare Workers Edge"]
  CF -->|/_static/*| Assets["Workers Static Assets\n(0 CPU)"]
  CF -->|git-upload-pack| GitProxy["Git Smart HTTP v2\nRead-Only Proxy"]
  CF -->|GET HTML| SSR["Hono Edge SSR\n+ caches.default"]
  CF -->|/api/*| API["Hono API Routes\n(AES-GCM Session + ETag Cache)"]
  API -->|POST /api/uploads| R2["Cloudflare R2\n(Magic-Byte Checked)"]
  GitProxy --> GH["GitHub Upstream\n(Public Repos Only)"]
  API --> GH
```

---

## Progressive Configuration Matrix

Gitflare degrades gracefully — you can launch a working read-only site in under a minute with **zero secrets**, then enable collaboration and uploads whenever you need them:

| Setup Level | Required Config | Unlocked Capabilities |
|---|---|---|
| **1. Minimal Read-Only** | `GITHUB_OWNER` | Profile, repo browser, commits, releases, edge SSR, read-only `git clone` (60 GitHub API req/hr) |
| **2. Production Read-Only** | + `GITHUB_PUBLIC_READ_TOKEN` | Raises anonymous rate limit to 5,000 req/hr & enables GraphQL pinned repositories |
| **3. Full Collaboration** | + GitHub App OAuth + `SESSION_SECRET` | Sign in with GitHub, Star repos, open/comment/react on Issues, synced PR Pending Reviews |
| **4. R2 Uploads & Image Cache** | + R2 `UPLOADS` bucket + `R2_PUBLIC_ORIGIN` | Drag/paste image uploads in Issue & PR editors + automatic R2 caching & link rewriting for public repo/README images |

---

## Quick Start (5 Minutes)

### 1. Clone & Install

```bash
git clone https://github.com/Iamliuxiaozhen/Gitflare.git
cd Gitflare
pnpm install
```

### 2. Run Interactive Setup

```bash
pnpm setup
```

`pnpm setup` asks for your `GITHUB_OWNER` (and any optional tokens/domains), generates a cryptographically strong 32-byte `SESSION_SECRET`, writes a gitignored `.dev.vars` for local development, and can update non-secret `vars` in [`wrangler.jsonc`](wrangler.jsonc).

Alternatively, copy [`.dev.vars.example`](.dev.vars.example) to `.dev.vars` manually.

### 3. Start Local Development

```bash
pnpm dev
```

Open `http://localhost:5173`. You can visit `http://localhost:5173/_setup` at any time to inspect which features are active and copy your OAuth Callback URL.

---

## Step-by-Step Deployment to Cloudflare Workers

### Step 1: Configure `wrangler.jsonc`

Set your non-secret variables in [`wrangler.jsonc`](wrangler.jsonc):

```jsonc
"vars": {
  "GITHUB_OWNER": "your-github-username",
  "SITE_NAME": "Gitflare",
  "APP_ORIGIN": "https://git.example.com",
  "R2_PUBLIC_ORIGIN": "https://assets.example.com" // leave empty if not using R2
}
```

> **Note:** If you do not plan to use R2 image uploads yet, either create the bucket (`npx wrangler r2 bucket create gitflare-uploads`) or remove the `r2_buckets` block from `wrangler.jsonc` before deploying.

### Step 2: (Recommended) Create a Public Read-Only PAT

In **GitHub Settings → Developer settings → Personal access tokens → Fine-grained tokens**, create a token with:
- **Repository access**: `Public Repositories (read-only)`
- No write permissions required.

Save it as a Worker secret:

```bash
npx wrangler secret put GITHUB_PUBLIC_READ_TOKEN
```

### Step 3: (Optional) Create a GitHub App for Login, Issues & PR Reviews

In **GitHub Settings → Developer settings → GitHub Apps → New GitHub App**:

- **Callback URLs**:
  - `https://your-domain.example/api/auth/callback`
  - `http://localhost:5173/api/auth/callback` *(local dev)*
- **Expire user authorization tokens**: **Checked** *(Gitflare automatically refreshes expired tokens)*
- **Repository permissions**:
  - `Contents`: Read-only
  - `Metadata`: Read-only
  - `Issues`: Read & write
  - `Pull requests`: Read & write
- **Account permissions**:
  - `Starring`: Read & write

Install the App on your target GitHub account/organization, then upload the secrets:

```bash
npx wrangler secret put GITHUB_APP_CLIENT_ID
npx wrangler secret put GITHUB_APP_CLIENT_SECRET
# Generate a 32-byte hex secret with: openssl rand -hex 32
npx wrangler secret put SESSION_SECRET
```

### Step 4: (Optional) Set Up Cloudflare R2 Image Uploads

1. Create the R2 bucket matching `r2_buckets[0].bucket_name` in `wrangler.jsonc`:
   ```bash
   npx wrangler r2 bucket create gitflare-uploads
   ```
2. Attach a public custom domain (e.g. `https://assets.example.com`) to the bucket in the Cloudflare Dashboard and set `R2_PUBLIC_ORIGIN` in `wrangler.jsonc`.
3. **Recommended (Free)**: Add a Cloudflare WAF Rate Limiting rule on `POST /api/uploads` (e.g., 10 requests/minute per IP) to protect your R2 free tier.

### Step 5: Deploy

```bash
pnpm deploy
```

---

## Configuration Reference

| Variable | Location | Required | Description |
|---|---|---|---|
| `GITHUB_OWNER` | `wrangler.jsonc` / `.dev.vars` | **Yes** | Target GitHub username or organization |
| `SITE_NAME` | `wrangler.jsonc` / `.dev.vars` | No | Brand name in header, footer, and `<title>` (default: `Gitflare`) |
| `APP_ORIGIN` | `wrangler.jsonc` / `.dev.vars` | No | Canonical public origin for CSRF validation (defaults to request origin) |
| `R2_PUBLIC_ORIGIN` | `wrangler.jsonc` / `.dev.vars` | No | Public domain serving your R2 `UPLOADS` bucket |
| `R2_REPO_IMAGE_CACHE` | `wrangler.jsonc` / `.dev.vars` | No | Enable R2 caching & direct link rewriting for public repo/README images (`true` / `false`, default: `true` when R2 is configured) |
| `R2_REPO_IMAGE_CACHE_PREFIX` | `wrangler.jsonc` / `.dev.vars` | No | Key prefix inside `UPLOADS` bucket for cached repo images (default: `repo-cache`; pairs well with an R2 Lifecycle Rule) |
| `R2_REPO_IMAGE_CACHE_MAX_BYTES` | `wrangler.jsonc` / `.dev.vars` | No | Max single image size in bytes eligible for R2 caching (default: `5242880` = 5 MB, clamped to 64 KB–20 MB) |
| `R2_REPO_IMAGE_CACHE_REVALIDATE_SECONDS` | `wrangler.jsonc` / `.dev.vars` | No | Min seconds before background ETag revalidation of cached repo images (default: `3600`, `0` disables time-based revalidation) |
| `R2_REPO_IMAGE_CACHE_GH_ASSETS` | `wrangler.jsonc` / `.dev.vars` | No | Also cache public GitHub attachment images (`user-attachments/assets` & `user-images.githubusercontent.com`, default: `true`) |
| `GITHUB_PUBLIC_READ_TOKEN` | Worker Secret / `.dev.vars` | Recommended | Fine-grained PAT (Public Repos read-only) for 5,000 req/hr anonymous browsing |
| `GITHUB_APP_CLIENT_ID` | Worker Secret / `.dev.vars` | Optional | GitHub App OAuth Client ID |
| `GITHUB_APP_CLIENT_SECRET` | Worker Secret / `.dev.vars` | Optional | GitHub App OAuth Client Secret |
| `SESSION_SECRET` | Worker Secret / `.dev.vars` | Optional | 32-byte hex key for AES-256-GCM stateless session cookies |

---

## Development & Verification

```bash
pnpm typecheck   # TypeScript checks for both client and Worker
pnpm test        # Vitest unit & SSR test suite
pnpm build       # Production client + Worker SSR bundle
```

---

## Security Design

- **Strict Public-Only Guard**: Every repository API and SSR route verifies `private !== true` before returning content; private repositories always return `404`.
- **Read-Only Git Proxy**: `git-receive-pack` is blocked with `403`, and upstream Git requests never forward browser cookies or user tokens.
- **Stateless Encrypted Sessions**: Session tokens are stored client-side in `HttpOnly; SameSite=Lax; Secure` cookies encrypted with Web Crypto AES-256-GCM.
- **CSRF & XSS Protections**: All `/api/*` mutations require `X-Requested-With: fetch` and same-origin checks; SSR `__INITIAL_DATA__` escapes `<`, `>`, `&`, U+2028, and U+2029; R2 uploads validate raw magic bytes and block SVG/HTML.

---

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE).
