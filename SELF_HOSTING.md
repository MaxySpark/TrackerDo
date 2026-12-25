# Self-Hosting TrackerDo on Cloudflare

TrackerDo runs natively on Cloudflare Workers, D1, KV, R2, Queues, and Workflows. When `POLAR_ACCESS_TOKEN` is left unset, billing is disabled and your self-hosted instance has full unlimited access.

## 1. Prerequisites

- A [Cloudflare](https://dash.cloudflare.com) account with Workers & D1 enabled
- Node.js `>= 22`, `pnpm >= 10`, and Wrangler authenticated (`npx wrangler login`)

## 2. Provision Cloudflare Resources

Run these commands once from the repository root:

```bash
# Create D1 database
npx wrangler d1 create trackerdo-db

# Create KV namespace for sessions & cache
npx wrangler kv namespace create SESSION_KV

# Create R2 bucket for exports & verification screenshots
npx wrangler r2 bucket create trackerdo-assets

# Create Queue for background indexing
npx wrangler queues create trackerdo-ingest-queue
```

Copy the generated `database_id` and KV `id` into `apps/api/wrangler.jsonc`, and set `BETTER_AUTH_URL` and `WEB_APP_ORIGIN` to your API and Web Worker URLs (or custom domains).

## 3. Apply Remote D1 Migrations

```bash
pnpm --filter @trackerdo/api exec wrangler d1 migrations apply trackerdo-db --remote
```

## 4. Configure Required Worker Secrets

```bash
cd apps/api
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put CREDENTIALS_ENCRYPTION_KEY
```

### Optional Integrations & AI Secrets

Add only the integrations you want to use:

| Secret | Purpose |
|---|---|
| `GOOGLE_GENERATIVE_AI_API_KEY` | Gemini AI Brain & Standup drafts (or use `AI_PROVIDER=ollama` / `openai-compat`) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth sign-in & PR/Issue sync |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth sign-in & Google Tasks sync |
| `ATLASSIAN_CLIENT_ID` / `ATLASSIAN_CLIENT_SECRET` | Jira Cloud OAuth sync |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` / `SLACK_SIGNING_SECRET` | Interactive Slack App & approvals |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | Spotify Focus Sprints |

## 5. Build & Deploy

```bash
# Build all packages and apps
pnpm build

# Deploy API Worker
pnpm --filter @trackerdo/api exec wrangler deploy

# Deploy Web SPA (set VITE_API_BASE_URL to your deployed API URL)
VITE_API_BASE_URL=https://your-api.workers.dev pnpm --filter @trackerdo/web build
pnpm --filter @trackerdo/web exec wrangler deploy
```

## Want Managed Hosting Instead?

If you prefer not to manage Cloudflare bindings, OAuth apps, and migrations, use the official hosted instance at **[trackerdo.com](https://trackerdo.com)** (14-day free trial, then $10/month).
