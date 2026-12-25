# TrackerDo Agent Guidelines

## Architecture & Engineering Rules
- **Monorepo**: `pnpm` + `Turborepo` (self-hosted Cloudflare R2 remote cache in `apps/turbo-cache`).
- **4 Apps**:
  - `apps/landing` — Astro marketing & landing page (Workers Static Assets)
  - `apps/web` — Decoupled TanStack Router SPA + TanStack Query + `@ui-sdk/react` (WebMCP `createAgent`) + TipTap Slack-style editor
  - `apps/api` — Effect `HttpApi` Cloudflare Worker + Better Auth (Drizzle D1 + KV `secondaryStorage`) + Workers Cache API + Workflows + Queues + R2 + Vectorize + AI Gateway
  - `apps/turbo-cache` — Self-hosted Turborepo v8 Remote Cache Cloudflare Worker backed by R2
- **Design System**: ClickUp™ White Marble (`#ffffff`, `#f8f9fa`, `#202020`, `#090c1d`, `#6647f0`, `#0091ff`, `#6ee7b7`, `9999px` pills, mono micro-labels).
- **Workflow & E2E Policy**:
  - No unit tests. Verify every feature with **real local Terminal E2E** (backend/infra) or **Browser E2E** (T3 Browser `preview_*` on desktop & mobile viewports).
  - Create a dedicated branch per task, run `pnpm typecheck && pnpm lint && pnpm build` + E2E checks, then open a PR.

## Learning More About Effect
This repository uses the Effect TypeScript library (`effect@4.x`).

Before writing any Effect code, first read `node_modules/effect/AGENTS.md` **completely**, and follow the links in the file when required.

If you need to learn more about particular Effect APIs and concepts that the guide doesn't cover, search through the source code in `node_modules/effect/src`.

## Installed Library Documentation
- **Turborepo**: Read `node_modules/turbo/docs/README.md` before changing `turbo.json` or pipelines.
- **UI SDK (`ui-sdk.dev`)**: Read `node_modules/@ui-sdk/react/docs/llms.txt` before composing `@ui-sdk/react` components; always wire `createAgent` + `registerTools` (WebMCP).
- **Self-Hosting & Contributing**: See `SELF_HOSTING.md` and `CONTRIBUTING.md`.
