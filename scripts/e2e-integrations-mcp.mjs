/**
 * Local Terminal E2E for PR #6:
 * - Registers a Custom MCP HTTP server against apps/api
 * - Triggers real Cloudflare TaskSyncWorkflow (POST /api/v1/integrations/sync)
 * - Polls GET /api/v1/tasks until tasks pulled from mock-mcp-server appear in D1
 * - Runs Hybrid Task Matcher (POST /api/v1/tasks/match) on worklog text
 * - Links matched task to worklog, verifies GET /api/v1/worklogs/:date includes linkedTasks
 * - Unlinks task and removes MCP integration
 */

const API_URL = process.argv[2] ?? "http://127.0.0.1:8787";
const MCP_URL = process.argv[3] ?? "http://127.0.0.1:8790/mcp";

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

class CookieJar {
  #cookies = new Map();
  ingest(res) {
    const rawList =
      typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const raw of rawList) {
      const [pair] = raw.split(";");
      if (!pair) continue;
      const i = pair.indexOf("=");
      if (i <= 0) continue;
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v || /max-age=0/i.test(raw)) this.#cookies.delete(k);
      else this.#cookies.set(k, v);
    }
  }
  header() {
    return Array.from(this.#cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }
}

async function req(path, { method = "GET", body, jar } = {}) {
  const headers = new Headers({ Origin: "http://127.0.0.1:5173" });
  if (jar) {
    const c = jar.header();
    if (c) headers.set("Cookie", c);
  }
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (jar) jar.ingest(res);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function main() {
  console.log(`Testing Integrations + TaskSyncWorkflow + Custom MCP (${API_URL} -> ${MCP_URL})...`);

  const jar = new CookieJar();
  const email = `mcp-e2e-${Date.now()}@trackerdo.dev`;
  const signup = await req("/api/auth/sign-up/email", {
    method: "POST",
    jar,
    body: { email, password: "TrackerDo!Password123", name: "MCP Tester" },
  });
  assert(signup.status === 200, `Sign up failed: ${signup.status} ${signup.text}`);

  // 1. Register Custom MCP server
  const created = await req("/api/v1/integrations/mcp", {
    method: "POST",
    jar,
    body: {
      displayName: "Local Engineering MCP",
      endpointUrl: MCP_URL,
      toolName: "list_tasks",
      authHeader: "Bearer local-test-secret",
    },
  });
  assert(
    created.status === 200 && created.json?.provider === "mcp" && created.json?.id,
    `Create MCP failed: ${created.status} ${created.text}`,
  );
  console.log("  [PASS] POST /api/v1/integrations/mcp");

  // 2. Trigger real Cloudflare TaskSyncWorkflow
  const sync = await req("/api/v1/integrations/sync", {
    method: "POST",
    jar,
    body: { provider: "mcp" },
  });
  assert(
    sync.status === 200 && sync.json?.queued === true,
    `Trigger sync failed: ${sync.status} ${sync.text}`,
  );
  console.log(`  [PASS] POST /api/v1/integrations/sync (${sync.json.workflowId})`);

  // 3. Poll GET /api/v1/tasks until Workflow finishes syncing mock MCP tasks
  let tasks = [];
  for (let i = 0; i < 30; i++) {
    const list = await req("/api/v1/tasks?provider=mcp", { jar });
    if (list.status === 200 && Array.isArray(list.json) && list.json.length >= 3) {
      tasks = list.json;
      break;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  assert(
    tasks.length === 3,
    `Expected 3 synced MCP tasks from TaskSyncWorkflow, got ${tasks.length}`,
  );
  console.log("  [PASS] TaskSyncWorkflow pulled & persisted 3 tasks from mock MCP server");

  // 4. Hybrid Task Matcher test
  const matched = await req("/api/v1/tasks/match", {
    method: "POST",
    jar,
    body: {
      text: "Worked on ENG-104 OAuth callback fix and Cloudflare Workflows durable task sync pipeline.",
    },
  });
  assert(
    matched.status === 200 &&
      Array.isArray(matched.json) &&
      matched.json.length >= 2 &&
      matched.json[0].task.externalId === "ENG-104" &&
      matched.json[0].confidence >= 0.9,
    `Hybrid matcher failed: ${matched.status} ${matched.text}`,
  );
  console.log("  [PASS] POST /api/v1/tasks/match ranked ENG-104 first (>= 90% confidence)");

  // 5. Create worklog & link matched task
  const date = "2026-12-10";
  const wl = await req(`/api/v1/worklogs/${date}`, {
    method: "PUT",
    jar,
    body: {
      contentJson: "{}",
      contentMarkdown: "Fixed ENG-104 OAuth callback.",
      contentText: "Fixed ENG-104 OAuth callback.",
      hoursLogged: 6,
      mood: "energized",
    },
  });
  assert(wl.status === 200, `Upsert worklog failed: ${wl.status} ${wl.text}`);

  const targetTask = matched.json[0].task;
  const link = await req(`/api/v1/tasks/worklogs/${date}/links`, {
    method: "POST",
    jar,
    body: { taskId: targetTask.id, hoursSpent: 3.5 },
  });
  assert(
    link.status === 200 && link.json?.task?.externalId === "ENG-104",
    `Link task failed: ${link.status} ${link.text}`,
  );

  const wlCheck = await req(`/api/v1/worklogs/${date}`, { jar });
  assert(
    wlCheck.status === 200 &&
      wlCheck.json?.linkedTasks?.length === 1 &&
      wlCheck.json.linkedTasks[0].hoursSpent === 3.5,
    `Worklog linkedTasks check failed: ${wlCheck.status} ${wlCheck.text}`,
  );
  console.log("  [PASS] Linked ENG-104 to worklog & verified GET /api/v1/worklogs/:date");

  // 6. Unlink & remove integration
  const unlink = await req(`/api/v1/tasks/worklogs/${date}/links/${targetTask.id}`, {
    method: "DELETE",
    jar,
  });
  assert(unlink.status === 200 && unlink.json?.ok === true, `Unlink failed: ${unlink.status}`);

  const del = await req(`/api/v1/integrations/${created.json.id}`, {
    method: "DELETE",
    jar,
  });
  assert(del.status === 200 && del.json?.ok === true, `Remove integration failed: ${del.status}`);
  console.log("  [PASS] Unlinked task & removed MCP integration cleanly");

  console.log("\nALL PR #6 INTEGRATIONS + WORKFLOW + MCP E2E SCENARIOS PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
