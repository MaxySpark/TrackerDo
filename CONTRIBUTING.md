# Contributing to TrackerDo

Thanks for your interest in contributing to TrackerDo!

## Getting Started

1. Fork the repository and create a branch from `main`.
2. Install dependencies with `pnpm install`.
3. Apply local D1 migrations:
   ```bash
   pnpm --filter @trackerdo/api exec wrangler d1 migrations apply trackerdo-db --local
   ```
4. Start the local API and Web app:
   ```bash
   pnpm --filter @trackerdo/api dev
   pnpm --filter @trackerdo/web dev
   ```

## Before Opening a Pull Request

Run the full check suite and verify your change end-to-end against the local stack:

```bash
pnpm typecheck
pnpm lint
pnpm build
```

## Guidelines

- Keep PRs focused on a single bug fix or feature.
- Never commit secrets, personal tokens, or production Cloudflare resource IDs.
- Contributions are licensed under the project's [AGPL-3.0](./LICENSE) license.
