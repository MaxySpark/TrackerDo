# TrackerDo Cloudflare D1 Database Schema

Managed with **Drizzle ORM (`drizzle-orm/d1`)** and **Drizzle Kit** SQL migrations in `packages/db/migrations/`.

## D1 Constraints Enforced
- **Foreign Keys**: Always enabled in D1 (`onDelete: "cascade"` or `"set null"` explicitly defined on all relations).
- **Booleans & Timestamps**: Stored as SQLite `INTEGER` via Drizzle `integer({ mode: "boolean" })` and `integer({ mode: "timestamp" })`.
- **100 Bound Parameter Limit**: Bulk inserts MUST use `chunkRowsForD1(rows, columnsPerRow)` (`packages/db/src/bulk.ts`), capped at 96 parameters per statement.
- **Full-Text Search**: `worklogs_fts` (`FTS5`) virtual table kept synchronized via SQLite triggers (`0001_worklogs_fts5.sql`).

## Tables

### Auth & Organizations (`src/schema/auth.ts` — Better Auth Drizzle SQLite)
- `user`: Core user identity (`id`, `name`, `email` unique, `email_verified`, `image`, `role`)
- `organization`: Multi-tenant team workspaces (`id`, `name`, `slug` unique, `logo`, `metadata`)
- `member`: Organization membership & role (`organization_id`, `user_id`, `role`)
- `invitation`: Pending organization invitations (`organization_id`, `email`, `role`, `status`, `expires_at`, `inviter_id`)
- `session`: Persistent session fallback (`token` unique, `user_id`, `active_organization_id`, `expires_at`; primary hot-path storage is Cloudflare KV via Better Auth `secondaryStorage`)
- `account`: OAuth & password credentials (`provider_id`, `account_id`, tokens, password hash)
- `verification`: Email/OAuth verification tokens

### Application Data (`src/schema/app.ts`)
- `worklogs`: One entry per `(user_id, date)` with TipTap JSON, Markdown, plain text, SHA-256 `content_hash` (for embedding deduplication), `word_count`, `hours_logged`, `mood`, `leave_duration`, `leave_kind`, `private_next_note`, and `visibility`
- `worklogs_fts` *(FTS5 virtual table)*: Indexes `content_text`, `content_markdown`, `date`, `user_id`, and `worklog_id` for sub-millisecond local & edge full-text search
- `integrations`: Connected Jira, GitHub, Google Tasks, and Custom MCP servers per user/org
- `external_tasks`: Pulled issues, PRs, and MCP tasks (`unique(user_id, provider, external_id)`)
- `worklog_task_links`: Join table linking worklogs to external tasks with per-task `hours_spent`
- `manager_notes`: RBAC-protected private manager evaluation notes per team member
- `surveys` & `survey_votes`: Simple team pulse surveys with one vote per `(survey_id, user_id)`
- `team_feed_items`: Daily updates ingested from Web, Slack `/worklog`, and MS Teams

## Migration Workflow
```bash
pnpm --filter @trackerdo/db db:generate
# Always inspect generated SQL in packages/db/migrations/ before applying!
pnpm --filter @trackerdo/db db:migrate:local
```
