/**
 * Real Local Terminal E2E for Live Runs, Devin Sessions, Playbooks & Automations:
 * Spins up a local mock Devin v3/v1 API server and runs real HTTP calls against
 * a local `apps/api` Cloudflare Worker (default http://127.0.0.1:8787).
 *
 * Scenarios verified:
 *   TC-23-01: GET /api/v1/agents/activity returns clean initial live activity summary
 *   TC-23-02: POST /api/v1/integrations/sync creates & completes a tracked `background_jobs` row
 *   TC-23-03: POST /api/v1/agents/jobs/:id/cancel cancels a job cleanly
 *   TC-23-04: Connect Devin v3 (`cog_...` + `orgId`) -> syncOrgSessions imports org sessions & records `devin_sync` job
 *   TC-23-05: Devin Playbooks (GET list + POST create + launch Devin session with `playbookId` & `devinMode`)
 *   TC-23-06: Devin Automations (GET list + POST create + PUT toggle + DELETE remove)
 *   TC-23-07: Graceful v1 / missing-permission fallback for Devin Automations (returns `available: false` cleanly)
 */
import http from "node:http";

const API_URL = process.argv[2] ?? "http://127.0.0.1:8787";
const DEVIN_PORT = Number(process.argv[3] ?? "8795");
const DEVIN_BASE_URL = `http://127.0.0.1:${DEVIN_PORT}`;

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

async function req(path, { method = "GET", body, jar, headers: extraHeaders } = {}) {
  const headers = new Headers({ Origin: "http://127.0.0.1:5173", ...(extraHeaders ?? {}) });
  if (jar) {
    const c = jar.header();
    if (c) headers.set("Cookie", c);
  }
  let payload;
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${API_URL}${path}`, { method, headers, body: payload });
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

function startMockDevinServer(port) {
  const state = {
    sessions: [
      {
        session_id: "devin-org-remote-1",
        title: "Slack-triggered hotfix: payment retry",
        status_enum: "working",
        status_detail: "Running integration tests",
        url: "https://app.devin.ai/sessions/org-remote-1",
        last_message: "Investigating webhook timeout in checkout service",
        created_at: new Date(Date.now() - 120_000).toISOString(),
        updated_at: new Date().toISOString(),
        pull_requests: [],
      },
      {
        session_id: "devin-org-remote-2",
        title: "Waiting for schema approval",
        status_enum: "blocked",
        status_detail: "Needs user confirmation",
        url: "https://app.devin.ai/sessions/org-remote-2",
        last_message: "Should I apply the migration to staging first?",
        created_at: new Date(Date.now() - 300_000).toISOString(),
        updated_at: new Date().toISOString(),
        pull_requests: [],
      },
    ],
    playbooks: [
      {
        playbook_id: "pb-pr-review-01",
        title: "PR Security & Perf Review Bot",
        macro: "!review-pr",
        body: "1. Check auth boundaries\n2. Verify D1 query parameter limits\n3. Summarize risks",
        status: "active",
        created_at: new Date(Date.now() - 86_400_000).toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
    automations: [
      {
        automation_id: "auto-nightly-ci-01",
        name: "Nightly Flaky Test Triage",
        description: "Fixes failing CI runs on main every morning",
        enabled: true,
        trigger: { type: "schedule", cron: "0 8 * * 1-5", timezone: "UTC" },
        playbook_id: "pb-pr-review-01",
        prompt: "Check overnight CI failures and open fix PRs.",
        repos: ["MaxySpark/TrackerDo"],
        created_at: new Date(Date.now() - 86_400_000).toISOString(),
        updated_at: new Date().toISOString(),
      },
    ],
    lastSessionCreatePayload: null,
  };

  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (c) => chunks.push(c));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let body = {};
      try {
        body = rawBody ? JSON.parse(rawBody) : {};
      } catch {
        body = {};
      }
      const send = (status, data) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(data));
      };

      const pathname = url.pathname;
      const isV3Org = pathname.startsWith("/v3/organizations/org-e2e-1");

      // Enterprise org discovery
      if (request.method === "GET" && pathname === "/v3/enterprise/organizations") {
        return send(200, { items: [{ org_id: "org-e2e-1", name: "TrackerDo E2E Org" }] });
      }

      // Sessions list & create (v3 & v1)
      if (
        request.method === "GET" &&
        (pathname === "/v3/organizations/org-e2e-1/sessions" || pathname === "/v1/sessions")
      ) {
        return send(200, { items: state.sessions, total: state.sessions.length });
      }
      if (
        request.method === "POST" &&
        (pathname === "/v3/organizations/org-e2e-1/sessions" || pathname === "/v1/sessions")
      ) {
        state.lastSessionCreatePayload = body;
        const id = `devin-created-${Date.now()}`;
        const created = {
          session_id: id,
          title: body.title || "Created Session",
          status_enum: "working",
          status_detail: body.playbook_id ? `Running playbook ${body.playbook_id}` : "Starting",
          url: `https://app.devin.ai/sessions/${id}`,
          last_message: "Starting session…",
          playbook_id: body.playbook_id ?? null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          pull_requests: [],
        };
        state.sessions.unshift(created);
        return send(200, created);
      }

      // Playbooks
      if (
        request.method === "GET" &&
        (pathname === "/v3/organizations/org-e2e-1/playbooks" || pathname === "/v1/playbooks")
      ) {
        return send(200, { items: state.playbooks });
      }
      if (
        request.method === "POST" &&
        (pathname === "/v3/organizations/org-e2e-1/playbooks" || pathname === "/v1/playbooks")
      ) {
        const pb = {
          playbook_id: `pb-created-${Date.now()}`,
          title: body.title,
          macro: body.macro ?? null,
          body: body.body,
          status: "active",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        state.playbooks.unshift(pb);
        return send(200, pb);
      }

      // Automations (v3 org only)
      if (isV3Org && pathname === "/v3/organizations/org-e2e-1/automations") {
        if (request.method === "GET") {
          return send(200, { items: state.automations });
        }
        if (request.method === "POST") {
          const item = {
            automation_id: `auto-created-${Date.now()}`,
            name: body.name,
            description: body.description ?? null,
            enabled: body.enabled ?? true,
            trigger: body.trigger ?? { type: "schedule", cron: "0 9 * * 1-5", timezone: "UTC" },
            playbook_id: body.playbook_id ?? null,
            prompt: body.prompt ?? null,
            repos: body.repos ?? [],
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          state.automations.unshift(item);
          return send(200, item);
        }
      }
      if (isV3Org && pathname.startsWith("/v3/organizations/org-e2e-1/automations/")) {
        const id = decodeURIComponent(pathname.split("/").pop() ?? "");
        const idx = state.automations.findIndex((a) => a.automation_id === id);
        if (idx < 0) return send(404, { detail: "Automation not found" });
        if (request.method === "PATCH") {
          state.automations[idx] = {
            ...state.automations[idx],
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
            updated_at: new Date().toISOString(),
          };
          return send(200, state.automations[idx]);
        }
        if (request.method === "DELETE") {
          state.automations.splice(idx, 1);
          return send(200, { ok: true });
        }
      }

      return send(404, { detail: `Unhandled mock route: ${request.method} ${pathname}` });
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, state }));
  });
}

async function main() {
  const { server, state } = await startMockDevinServer(DEVIN_PORT);
  try {
    const jar = new CookieJar();
    const email = `e2e-liveruns-${Date.now()}@trackerdo.test`;
    const signUp = await req("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: "LiveRuns Tester", email, password: "Password123!" },
    });
    assert(signUp.status === 200, `Sign-up failed: ${signUp.status} ${signUp.text}`);

    // TC-23-01: Initial live activity
    const initAct = await req("/api/v1/agents/activity", { jar });
    assert(initAct.status === 200, `TC-23-01 failed: ${initAct.status} ${initAct.text}`);
    assert(initAct.json.devinConnected === false, "Expected devinConnected=false initially");
    assert(initAct.json.runningCount === 0, "Expected runningCount=0 initially");
    console.log("PASS TC-23-01: Initial live activity summary");

    // TC-23-02: Trigger source sync -> background_jobs row tracked
    const syncRes = await req("/api/v1/integrations/sync", {
      method: "POST",
      jar,
      body: {},
    });
    assert(
      syncRes.status === 200 && syncRes.json.queued === true,
      `TC-23-02 triggerSync failed: ${syncRes.text}`,
    );
    await new Promise((r) => setTimeout(r, 800));
    const afterSyncAct = await req("/api/v1/agents/activity", { jar });
    assert(afterSyncAct.status === 200, `activity fetch failed: ${afterSyncAct.text}`);
    const syncJob = afterSyncAct.json.jobs.find((j) => j.externalRunId === syncRes.json.workflowId);
    assert(Boolean(syncJob), `Expected background job for workflow ${syncRes.json.workflowId}`);
    console.log(
      `PASS TC-23-02: TaskSyncWorkflow tracked in background_jobs (status=${syncJob.status})`,
    );

    // TC-23-03: Cancel job endpoint works cleanly
    const cancelRes = await req(`/api/v1/agents/jobs/${encodeURIComponent(syncJob.id)}/cancel`, {
      method: "POST",
      jar,
    });
    assert(
      cancelRes.status === 200 && cancelRes.json.status === "cancelled",
      `TC-23-03 failed: ${cancelRes.text}`,
    );
    console.log("PASS TC-23-03: Cancel background job endpoint");

    // TC-23-04: Connect Devin v3 & sync org sessions
    const connectV3 = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "devin",
        displayName: "Devin v3 E2E",
        endpointUrl: DEVIN_BASE_URL,
        orgId: "org-e2e-1",
        token: "cog_test_service_user_key",
      },
    });
    assert(
      connectV3.status === 200,
      `Connect Devin v3 failed: ${connectV3.status} ${connectV3.text}`,
    );

    const syncOrg = await req("/api/v1/devin/sessions/sync-org", { method: "POST", jar });
    assert(
      syncOrg.status === 200,
      `TC-23-04 syncOrgSessions failed: ${syncOrg.status} ${syncOrg.text}`,
    );
    assert(
      syncOrg.json.imported === 2,
      `Expected 2 imported org sessions, got ${syncOrg.json.imported}`,
    );

    const liveWithDevin = await req("/api/v1/agents/activity", { jar });
    assert(liveWithDevin.status === 200, "liveActivity after Devin sync failed");
    assert(liveWithDevin.json.devinConnected === true, "Expected devinConnected=true");
    assert(liveWithDevin.json.devinApiVersion === "v3", "Expected devinApiVersion=v3");
    assert(
      liveWithDevin.json.runningCount >= 1,
      `Expected runningCount>=1, got ${liveWithDevin.json.runningCount}`,
    );
    assert(
      liveWithDevin.json.waitingCount >= 1,
      `Expected waitingCount>=1, got ${liveWithDevin.json.waitingCount}`,
    );
    assert(
      liveWithDevin.json.jobs.some((j) => j.kind === "devin_sync" && j.status === "completed"),
      "Expected completed devin_sync job in background_jobs",
    );
    console.log(
      "PASS TC-23-04: Devin v3 org sessions import + live running/waiting counts + devin_sync job",
    );

    // TC-23-05: Devin Playbooks list, create, and launch session with playbookId + devinMode
    const pbList = await req("/api/v1/devin/playbooks", { jar });
    assert(
      pbList.status === 200 && pbList.json.available === true,
      `Playbooks list failed: ${pbList.text}`,
    );
    assert(
      pbList.json.items.length === 1,
      `Expected 1 initial playbook, got ${pbList.json.items.length}`,
    );

    const pbCreate = await req("/api/v1/devin/playbooks", {
      method: "POST",
      jar,
      body: {
        title: "Release Notes Bot",
        macro: "!release-notes",
        body: "Collect merged PRs since last tag and draft release notes.",
      },
    });
    assert(
      pbCreate.status === 200 && pbCreate.json.title === "Release Notes Bot",
      `Create playbook failed: ${pbCreate.text}`,
    );

    const launchWithPb = await req("/api/v1/devin/sessions", {
      method: "POST",
      jar,
      body: {
        title: "Run Release Notes Bot",
        prompt: "Draft release notes for v1.4",
        playbookId: pbCreate.json.playbookId,
        devinMode: "fast",
        repos: ["MaxySpark/TrackerDo"],
      },
    });
    assert(
      launchWithPb.status === 200,
      `Launch session with playbook failed: ${launchWithPb.text}`,
    );
    assert(
      state.lastSessionCreatePayload?.playbook_id === pbCreate.json.playbookId,
      "Expected playbook_id forwarded to Devin API",
    );
    assert(
      state.lastSessionCreatePayload?.devin_mode === "fast",
      "Expected devin_mode='fast' forwarded",
    );
    console.log(
      "PASS TC-23-05: Devin Playbooks list, create, and session launch with playbookId & devinMode",
    );

    // TC-23-06: Devin Automations list, create, toggle, delete
    const autoList = await req("/api/v1/devin/automations", { jar });
    assert(
      autoList.status === 200 && autoList.json.available === true,
      `Automations list failed: ${autoList.text}`,
    );
    assert(
      autoList.json.items.length === 1,
      `Expected 1 automation, got ${autoList.json.items.length}`,
    );

    const autoCreate = await req("/api/v1/devin/automations", {
      method: "POST",
      jar,
      body: {
        name: "PR Triage Bot",
        triggerType: "github",
        prompt: "Label incoming PRs and check build status",
        playbookId: pbCreate.json.playbookId,
        repos: ["MaxySpark/TrackerDo"],
      },
    });
    assert(
      autoCreate.status === 200 && autoCreate.json.enabled === true,
      `Create automation failed: ${autoCreate.text}`,
    );

    const autoToggle = await req(
      `/api/v1/devin/automations/${encodeURIComponent(autoCreate.json.id)}`,
      {
        method: "PUT",
        jar,
        body: { enabled: false },
      },
    );
    assert(
      autoToggle.status === 200 && autoToggle.json.enabled === false,
      `Toggle automation failed: ${autoToggle.text}`,
    );

    const autoDelete = await req(
      `/api/v1/devin/automations/${encodeURIComponent(autoCreate.json.id)}`,
      {
        method: "DELETE",
        jar,
      },
    );
    assert(
      autoDelete.status === 200 && autoDelete.json.ok === true,
      `Delete automation failed: ${autoDelete.text}`,
    );
    console.log("PASS TC-23-06: Devin Automations list, create, toggle, delete");

    // TC-23-07: Graceful v1 fallback when connected without orgId
    await req(`/api/v1/integrations/${encodeURIComponent(connectV3.json.id)}`, {
      method: "DELETE",
      jar,
    });
    const connectV1 = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "devin",
        displayName: "Devin v1 E2E",
        endpointUrl: DEVIN_BASE_URL,
        token: "apk_v1_legacy_key",
      },
    });
    assert(connectV1.status === 200, `Connect Devin v1 failed: ${connectV1.text}`);
    const autoV1 = await req("/api/v1/devin/automations", { jar });
    assert(autoV1.status === 200, `Automations v1 fallback failed: ${autoV1.text}`);
    assert(
      autoV1.json.available === false && autoV1.json.version === "v1",
      `Expected available=false on v1, got ${autoV1.text}`,
    );
    console.log("PASS TC-23-07: Graceful v1 Automations capability fallback");

    console.log("\nALL 7 LIVE RUNS + DEVIN PLAYBOOKS/AUTOMATIONS E2E SCENARIOS PASSED!");
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
