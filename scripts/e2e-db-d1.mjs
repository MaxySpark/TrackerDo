import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chunkRowsForD1 } from "../packages/db/dist/index.js";

const DB_DIR = resolve("packages/db");
const WRANGLER_JS = resolve(DB_DIR, "node_modules", "wrangler", "bin", "wrangler.js");

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function run() {
  const now = Math.floor(Date.now() / 1000);
  const userId = `e2e-user-${Date.now()}`;
  const worklogId = `e2e-wl-${Date.now()}`;

  // TC-02-04: D1 100-param bulk chunking (25 rows x 8 cols = 200 params -> 3 chunks <= 96 params)
  const taskRows = Array.from({ length: 25 }, (_, i) => ({
    id: `${userId}-task-${i}`,
    extId: `TRK-${100 + i}`,
    title: `Chunked Sync Task ${i}`,
  }));
  const chunks = chunkRowsForD1(taskRows, 8);
  assert(chunks.length === 3, `Expected 3 chunks for 25 rows x 8 cols, got ${chunks.length}`);

  const chunkInserts = chunks.map((chunk) => {
    const values = chunk
      .map(
        (r) =>
          `('${r.id}', '${userId}', 'jira', '${r.extId}', '${r.title}', 'open', ${now}, ${now})`,
      )
      .join(", ");
    return `INSERT INTO external_tasks (id, user_id, provider, external_id, title, status, synced_at, updated_at) VALUES ${values};`;
  });

  const sqlBatch = [
    // 0: tables check
    "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;",
    // 1: seed user
    `INSERT INTO user (id, name, email, email_verified, role, created_at, updated_at) VALUES ('${userId}', 'E2E User', '${userId}@trackerdo.dev', 1, 'member', ${now}, ${now});`,
    // 2: insert worklog
    `INSERT INTO worklogs (id, user_id, date, content_json, content_markdown, content_text, content_hash, word_count, hours_logged, mood, leave_duration, leave_kind, private_next_note, visibility, created_at, updated_at) VALUES ('${worklogId}', '${userId}', '2026-12-10', '{}', 'Finished Better Auth OAuth TRK-142', 'Finished Better Auth OAuth TRK-142', 'hash1', 5, 6.5, 'good', 'none', 'casual', '', 'private', ${now}, ${now});`,
    // 3: FTS5 initial match
    `SELECT worklog_id FROM worklogs_fts WHERE worklogs_fts MATCH 'OAuth' AND user_id = '${userId}';`,
    // 4: update worklog
    `UPDATE worklogs SET content_text = 'Configured Vectorize MCP embeddings', content_markdown = 'Configured Vectorize MCP embeddings' WHERE id = '${worklogId}';`,
    // 5: FTS5 stale check
    `SELECT worklog_id FROM worklogs_fts WHERE worklogs_fts MATCH 'OAuth' AND user_id = '${userId}';`,
    // 6: FTS5 updated match
    `SELECT worklog_id FROM worklogs_fts WHERE worklogs_fts MATCH 'Vectorize' AND user_id = '${userId}';`,
    // 7..9: 3 chunked bulk inserts
    ...chunkInserts,
    // 10: verify 25 tasks
    `SELECT COUNT(*) AS cnt FROM external_tasks WHERE user_id = '${userId}';`,
    // 11: FK cascade delete user
    `DELETE FROM user WHERE id = '${userId}';`,
    // 12..14: verify cascade & FTS5 DELETE trigger cleanup
    `SELECT COUNT(*) AS cnt FROM worklogs WHERE user_id = '${userId}';`,
    `SELECT COUNT(*) AS cnt FROM external_tasks WHERE user_id = '${userId}';`,
    `SELECT COUNT(*) AS cnt FROM worklogs_fts WHERE user_id = '${userId}';`,
  ].join("\n");

  const sqlFile = join(tmpdir(), `trackerdo-e2e-d1-${Date.now()}.sql`);
  writeFileSync(sqlFile, sqlBatch, "utf8");

  try {
    const out = execFileSync(
      process.execPath,
      [WRANGLER_JS, "d1", "execute", "trackerdo-db", "--local", "--json", "--file", sqlFile],
      { cwd: DB_DIR, encoding: "utf8" },
    );
    const results = JSON.parse(out);

    const tables = (results[0]?.results ?? []).map((r) => r.name);
    for (const required of [
      "user",
      "organization",
      "member",
      "session",
      "account",
      "verification",
      "worklogs",
      "integrations",
      "external_tasks",
      "worklog_task_links",
      "manager_notes",
      "surveys",
      "survey_votes",
      "team_feed_items",
      "worklogs_fts",
    ]) {
      assert(tables.includes(required), `Missing table ${required}`);
    }

    const ftsHit1 = results[3]?.results ?? [];
    assert(
      ftsHit1.length === 1 && ftsHit1[0].worklog_id === worklogId,
      "Expected FTS5 match on inserted worklog",
    );

    const ftsOld = results[5]?.results ?? [];
    assert(ftsOld.length === 0, "Expected stale FTS5 term to be removed after UPDATE");

    const ftsNew = results[6]?.results ?? [];
    assert(
      ftsNew.length === 1 && ftsNew[0].worklog_id === worklogId,
      "Expected updated FTS5 term to match",
    );

    assert(Number(results[10]?.results?.[0]?.cnt) === 25, "Expected 25 chunked tasks inserted");
    assert(Number(results[12]?.results?.[0]?.cnt) === 0, "Expected worklogs cascade deleted");
    assert(Number(results[13]?.results?.[0]?.cnt) === 0, "Expected external_tasks cascade deleted");
    assert(Number(results[14]?.results?.[0]?.cnt) === 0, "Expected worklogs_fts cleaned up");

    console.log(
      "PASS: TC-02-02, TC-02-03, TC-02-04 & TC-02-05 verified against local Cloudflare D1",
    );
  } finally {
    rmSync(sqlFile, { force: true });
  }
}

run();
