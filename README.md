<p align="center">
  <img src="./assets/brand/trackerdo-logo.svg" alt="TrackerDo" width="64" height="64" />
</p>

<h1 align="center">TrackerDo</h1>

<p align="center">
  <strong>Personal engineering workspace to track daily work, run coding agents from any device, and draft office or client updates in one place.</strong>
</p>

<p align="center">
  <a href="https://trackerdo.com"><img src="https://img.shields.io/badge/Hosted_Cloud-trackerdo.com-6647f0?style=flat-square" alt="Hosted Cloud" /></a>
  <a href="https://registry.modelcontextprotocol.io/v0.1/servers?search=com.trackerdo"><img src="https://img.shields.io/badge/MCP_Registry-com.trackerdo%2Fmcp-10b981?style=flat-square" alt="Official MCP Registry" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-0091ff?style=flat-square" alt="AGPL-3.0 License" /></a>
</p>

---

TrackerDo is a personal developer tool I built to scratch my own itch: keeping track of what I actually shipped across GitHub PRs, Jira tickets, Slack, and coding agents on multiple machines so I can check progress from desktop or mobile and send clean daily updates without digging through five tabs every evening.

### Hosted Cloud vs. Self-Hosted

| | TrackerDo Cloud (`trackerdo.com`) | Self-Hosted (This Repo) |
|---|---|---|
| **Setup** | Ready in 10 seconds | Deploy to your own Cloudflare account |
| **Cost** | 14-day free trial, then $10/mo ($96/yr) | Free forever (billing disabled when `POLAR_ACCESS_TOKEN` is unset) |
| **Remote MCP** | Live at `https://mcp.trackerdo.com/mcp` | Hosted on your own Worker domain |
| **Maintenance** | Managed DB, migrations, OAuth apps & email | Full control over your own D1, R2, KV & keys |

👉 **Want zero setup?** Use the hosted version at **[trackerdo.com](https://trackerdo.com)** (14 days free, no credit card required).
👉 **Prefer running your own instance?** Follow the quickstart below or [SELF_HOSTING.md](./SELF_HOSTING.md).

---

### 55-Second Walkthrough

[![Watch TrackerDo 55s Demo](https://trackerdo.com/trackerdo-demo-poster.jpg)](https://trackerdo.com/#demo)

> Watch with audio at [trackerdo.com/#demo](https://trackerdo.com/#demo) (recorded with 100% synthetic data).

---

### What's Inside

- **Daily Worklog & Carry-Over Notes:** Rich TipTap Slack-style editor with checklists, hours, mood, leave tracking, and tomorrow carry-over notes.
- **Isolated Project Boards:** Keep office work, freelance clients, and side projects completely isolated—each with its own daily log, repos, Jira board, Slack workspace, and standup tone.
- **1-Click Tool Sync:** Pull assigned tickets and PRs from **GitHub**, **Jira Cloud**, **Google Tasks**, and **Custom MCP** servers directly onto a Kanban board and link them to today's log.
- **Coding Agents Across Devices:** Launch and monitor **Devin AI** (Sessions, Bots, Playbooks, Automations) and **T3 Code** (Claude Code & OpenAI Codex across your machines) from a task card, steer or queue follow-ups, and review on-demand verification screenshots from desktop or mobile.
- **Remote MCP Server (`com.trackerdo/mcp`):** Standards-compliant Streamable HTTP + OAuth 2.1 PKCE server with 24 tools, published in the [Official MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers?search=com.trackerdo):
  ```bash
  claude mcp add --transport http trackerdo https://mcp.trackerdo.com/mcp
  ```
- **AI Brain & Standup Drafts:** Ask questions across months of logs and synced tasks with exact date citations, draft audience-aware standups, or run with zero LLM keys via SQLite FTS5. Supports Gemini, local Ollama, and OpenAI-compatible endpoints.
- **Analytics & Exports:** Monthly hours, streaks, leave balances, and 1-click **CSV / Excel (`.xlsx`)** timesheet exports.
- **Optional Extras:** Interactive Slack App (`/trackerdo` commands, approval cards, leave-aware auto-updates), Spotify Focus Sprints, Amazon Alexa voice control, and Mochi desktop buddy.

---

### Tech Stack

| Layer | Technology |
|---|---|
| **Monorepo** | `pnpm` + `Turborepo` |
| **API (`apps/api`)** | Cloudflare Workers, Effect `HttpApi`, Better Auth, Drizzle ORM on D1 (+ FTS5), KV, R2, Queues, Workflows |
| **Web App (`apps/web`)** | Vite, React 19, TanStack Router, TanStack Query, TipTap, `@ui-sdk/react` (WebMCP) |
| **Landing (`apps/landing`)** | Astro + Tailwind CSS v4 (Cloudflare Workers Static Assets) |
| **Shared (`packages/*`)** | `api-contract`, `db`, `domain`, `editor`, `integrations`, `ui`, `config-ts` |

---

### Local Development (5 Minutes)

**Prerequisites:** Node.js `>= 22`, `pnpm >= 10`.

```bash
# 1. Clone and install dependencies
git clone https://github.com/MaxySpark/TrackerDo.git
cd TrackerDo
pnpm install

# 2. Create local environment file
cp .env.example .env

# 3. Apply local D1 SQLite migrations
pnpm --filter @trackerdo/api exec wrangler d1 migrations apply trackerdo-db --local

# 4. Start API (http://127.0.0.1:8787) and Web SPA (http://127.0.0.1:5173)
pnpm --filter @trackerdo/api dev
# In a second terminal:
pnpm --filter @trackerdo/web dev
```

Open `http://127.0.0.1:5173`, create a local account, and start logging. All Cloudflare services (Workers, D1, KV, R2, Queues, Workflows) run 100% locally via Wrangler with zero cloud credentials required.

For production deployment to your own Cloudflare account, see **[SELF_HOSTING.md](./SELF_HOSTING.md)**.

---

### Contributing & Security

- Contributions, bug reports, and self-hosting improvements are welcome—see [CONTRIBUTING.md](./CONTRIBUTING.md).
- To report a security issue privately, see [SECURITY.md](./SECURITY.md).

### License

TrackerDo is licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)**. You are free to run, modify, and self-host TrackerDo for personal or internal use; if you host a modified version over a network for others, you must make your modified source code available under AGPL-3.0.
