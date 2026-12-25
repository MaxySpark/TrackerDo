/**
 * Real Local Terminal E2E for Personal Projects / Boards, Scoped & Duplicated Integrations,
 * Multi-Board Jira, Project-Based Devin, Audience Update Composer & Zero-Data-Loss Default Board.
 *
 * Exercises real HTTP requests against a running local `apps/api` Cloudflare Worker (default http://127.0.0.1:8787)
 * paired with a local mock HTTP server simulating Jira Agile API, Devin API (two orgs), and Slack Web API.
 */
import http from "node:http";

const API_URL = process.argv[2] ?? "http://127.0.0.1:8787";
const MOCK_PORT = Number(process.argv[3] ?? "8798");
const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}`;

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
    if (typeof body === "string") {
      payload = body;
    } else {
      headers.set("Content-Type", "application/json");
      payload = JSON.stringify(body);
    }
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
  return { status: res.status, headers: res.headers, json, text };
}

function startMockProvidersServer(port) {
  const calls = [];
  const server = http.createServer((reqObj, res) => {
    const url = new URL(reqObj.url ?? "/", `http://127.0.0.1:${port}`);
    let raw = "";
    reqObj.on("data", (c) => {
      raw += c;
    });
    reqObj.on("end", () => {
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = { raw };
      }
      const authHeader = reqObj.headers.authorization ?? "";
      calls.push({
        method: reqObj.method,
        path: url.pathname,
        search: url.search,
        auth: authHeader,
        body,
      });
      res.setHeader("Content-Type", "application/json");

      // Mock Jira Agile Boards Discovery
      if (url.pathname.includes("/rest/agile/1.0/board")) {
        if (url.pathname.endsWith("/issue")) {
          const boardId = url.pathname.includes("/board/101/") ? 101 : 102;
          res.end(
            JSON.stringify({
              issues: [
                {
                  id: `${boardId}-1`,
                  key: boardId === 101 ? "PLAT-42" : "MOB-19",
                  fields: {
                    summary:
                      boardId === 101 ? "Upgrade D1 worker pool" : "Fix iOS safe-area header",
                    status: { name: "In Progress" },
                    priority: { name: "High" },
                    updated: new Date().toISOString(),
                  },
                },
              ],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            values: [
              {
                id: 101,
                name: "Platform Sprint Board",
                type: "scrum",
                location: { projectKey: "PLAT" },
              },
              {
                id: 102,
                name: "Mobile App Board",
                type: "kanban",
                location: { projectKey: "MOB" },
              },
            ],
          }),
        );
        return;
      }

      if (url.pathname.includes("/rest/api/3/project/search")) {
        res.end(
          JSON.stringify({
            values: [
              { key: "PLAT", name: "Platform Core" },
              { key: "MOB", name: "Mobile Clients" },
            ],
          }),
        );
        return;
      }

      // Mock Devin v1 Sessions API (differentiates between org tokens!)
      if (url.pathname.endsWith("/v1/sessions") && reqObj.method === "POST") {
        const isFreelance = authHeader.includes("freelance-token");
        const sid = isFreelance ? "devin-freelance-001" : "devin-office-001";
        res.end(
          JSON.stringify({
            session_id: sid,
            url: `https://app.devin.ai/sessions/${sid}`,
            status_enum: "working",
          }),
        );
        return;
      }

      // Mock Slack Web API
      if (url.pathname.endsWith("/chat.postMessage")) {
        res.end(
          JSON.stringify({ ok: true, channel: body.channel ?? "C_MOCK", ts: "1700000001.000100" }),
        );
        return;
      }
      if (url.pathname.endsWith("/conversations.list")) {
        res.end(
          JSON.stringify({
            ok: true,
            channels: [
              { id: "C_OFFICE", name: "eng-standup", is_private: false },
              { id: "C_CLIENT", name: "acme-updates", is_private: true },
            ],
          }),
        );
        return;
      }
      if (url.pathname.endsWith("/users.list")) {
        res.end(JSON.stringify({ ok: true, members: [] }));
        return;
      }

      res.statusCode = 200;
      res.end(JSON.stringify({ ok: true }));
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, calls }));
  });
}

async function main() {
  const mock = await startMockProvidersServer(MOCK_PORT);
  const jar = new CookieJar();
  const email = `e2e-projects-${Date.now()}@trackerdo.test`;
  const password = "TestPassword123!";

  try {
    console.log(`1. Signing up test user ${email} against ${API_URL}...`);
    const signup = await req("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { email, password, name: "Projects E2E User" },
    });
    assert(
      signup.status === 200 || signup.status === 201,
      `Sign-up failed: ${signup.status} ${signup.text}`,
    );

    // TC-27-01: Default Board auto-created, adopts tasks, and can be renamed!
    console.log("2. [TC-27-01] Checking auto-created Default Board & rename...");
    const list1 = await req("/api/v1/projects", { jar });
    assert(
      list1.status === 200 && Array.isArray(list1.json) && list1.json.length === 1,
      `Expected 1 default board, got: ${list1.text}`,
    );
    const defaultBoard = list1.json[0];
    assert(defaultBoard.isDefault === true, "First board must be marked isDefault=true");

    // Create a task without specifying projectId -> should land in Default Board
    const legacyTask = await req("/api/v1/tasks", {
      method: "POST",
      jar,
      body: { title: "Ship quarterly security patch", status: "in_progress", priority: "high" },
    });
    assert(
      legacyTask.status === 200 || legacyTask.status === 201,
      `Create task failed: ${legacyTask.text}`,
    );
    assert(
      legacyTask.json.projectId === defaultBoard.id,
      `Expected task to default to ${defaultBoard.id}, got ${legacyTask.json.projectId}`,
    );

    // Rename Default Board -> Office Work
    const renamed = await req(`/api/v1/projects/${defaultBoard.id}`, {
      method: "PUT",
      jar,
      body: {
        name: "Office Work",
        kind: "office",
        color: "#0091ff",
        communicationProfile: "office_standup",
        aiBrief:
          "Primary engineering role at Acme Corp. Focus on Jira sprint and platform reliability.",
        voiceAliases: ["work", "dayjob"],
      },
    });
    assert(
      renamed.status === 200 &&
        renamed.json.project?.name === "Office Work" &&
        renamed.json.project?.isDefault === true,
      `Rename default board failed: ${renamed.text}`,
    );
    assert(
      renamed.json.project.openTaskCount >= 1,
      "Renamed Default Board should preserve all existing tasks",
    );
    console.log("   ✓ Default Board auto-created, adopted tasks, and renamed to 'Office Work'");

    // TC-27-02: Multi-board CRUD & Zero-Data-Loss Safe Delete
    console.log(
      "3. [TC-27-02] Creating Freelance & Hobby boards + verifying zero-data-loss delete...",
    );
    const freelance = await req("/api/v1/projects", {
      method: "POST",
      jar,
      body: {
        name: "Freelance — BetaCo",
        kind: "freelance",
        color: "#10b981",
        communicationProfile: "client_update",
        aiBrief: "Client portal redesign for BetaCo. Outcome-driven weekly digests.",
        columnLabels: {
          todo: "Scoped",
          in_progress: "Building",
          in_review: "Client QA",
          done: "Delivered",
        },
      },
    });
    assert(
      freelance.status === 200 || freelance.status === 201,
      `Create freelance board failed: ${freelance.text}`,
    );
    const freelanceId = freelance.json.project.id;

    const hobby = await req("/api/v1/projects", {
      method: "POST",
      jar,
      body: { name: "Hobby Lab", kind: "hobby", color: "#6647f0", communicationProfile: "devlog" },
    });
    assert(
      hobby.status === 200 || hobby.status === 201,
      `Create hobby board failed: ${hobby.text}`,
    );
    const hobbyId = hobby.json.project.id;

    const freelanceTask = await req("/api/v1/tasks", {
      method: "POST",
      jar,
      body: {
        title: "Build BetaCo Stripe billing webhook",
        status: "done",
        projectId: freelanceId,
      },
    });
    assert(
      freelanceTask.json.projectId === freelanceId,
      "Freelance task must belong to Freelance board",
    );

    const hobbyTask = await req("/api/v1/tasks", {
      method: "POST",
      jar,
      body: { title: "3D print ESP32 desk enclosure", status: "todo", projectId: hobbyId },
    });
    assert(hobbyTask.json.projectId === hobbyId, "Hobby task must belong to Hobby board");

    // Verify strict task filtering by projectId
    const officeTasks = await req(`/api/v1/tasks?projectId=${defaultBoard.id}`, { jar });
    const freelanceTasks = await req(`/api/v1/tasks?projectId=${freelanceId}`, { jar });
    assert(
      officeTasks.json.some((t) => t.id === legacyTask.json.id) &&
        !officeTasks.json.some((t) => t.id === freelanceTask.json.id),
      "Office board task list must be strictly isolated from Freelance tasks",
    );
    assert(
      freelanceTasks.json.some((t) => t.id === freelanceTask.json.id) &&
        !freelanceTasks.json.some((t) => t.id === legacyTask.json.id),
      "Freelance board task list must be strictly isolated from Office tasks",
    );

    // Safe delete Hobby Lab -> its task MUST safely move to Default Board (zero data loss!)
    const delHobby = await req(`/api/v1/projects/${hobbyId}`, { method: "DELETE", jar });
    assert(
      delHobby.status === 200 &&
        delHobby.json.ok === true &&
        delHobby.json.movedTasksToProjectId === defaultBoard.id,
      `Expected tasks moved to default board ${defaultBoard.id}, got: ${delHobby.text}`,
    );
    const officeTasksAfterDel = await req(`/api/v1/tasks?projectId=${defaultBoard.id}`, { jar });
    assert(
      officeTasksAfterDel.json.some((t) => t.id === hobbyTask.json.id),
      "Deleted board's task must be safely preserved on Default Board!",
    );
    console.log("   ✓ Multi-board isolation & zero-data-loss delete verified");

    // TC-27-03 & TC-27-04: Global vs Private integrations, Jira multi-board discovery & Duplicating a binding
    console.log(
      "4. [TC-27-03 & TC-27-04] Jira multi-board discovery + Duplicate integration binding...",
    );
    const jiraConn = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "jira",
        displayName: "Jira — Shared Cloud",
        scope: "global",
        endpointUrl: MOCK_BASE,
        email: "dev@acme.test",
        token: "jira-mock-token",
      },
    });
    assert(
      jiraConn.status === 200 || jiraConn.status === 201,
      `Jira connect failed: ${jiraConn.text}`,
    );
    const jiraId = jiraConn.json.id;

    // Live Agile board discovery
    const jiraRes = await req(`/api/v1/integrations/${jiraId}/resources`, { jar });
    assert(jiraRes.status === 200, `Jira resources failed: ${jiraRes.text}`);
    const discoveredBoards = jiraRes.json.resources.filter((r) => r.kind === "jira_board");
    assert(
      discoveredBoards.length === 2,
      `Expected 2 discovered Jira boards, got ${discoveredBoards.length}`,
    );

    // Bind Jira to Office Work with 2 Agile boards
    const officeJiraBindingRes = await req(`/api/v1/projects/${defaultBoard.id}/bindings`, {
      method: "POST",
      jar,
      body: {
        integrationId: jiraId,
        label: "Jira — Platform + Mobile Boards",
        filterConfig: {
          boardIds: [101, 102],
          boardNames: ["Platform Sprint Board", "Mobile App Board"],
          onlyOpenSprints: true,
        },
      },
    });
    assert(
      (officeJiraBindingRes.status === 200 || officeJiraBindingRes.status === 201) &&
        officeJiraBindingRes.json.filterConfig.boardIds.length === 2,
      `Create Jira 2-board binding failed: ${officeJiraBindingRes.status} ${officeJiraBindingRes.text}`,
    );
    const officeJiraBinding = officeJiraBindingRes.json;

    // Duplicate that exact Jira binding onto Freelance board with a different filter (zero re-auth!)
    const dupBinding = await req(
      `/api/v1/projects/${defaultBoard.id}/bindings/${officeJiraBinding.id}/duplicate`,
      {
        method: "POST",
        jar,
        body: {
          targetProjectId: freelanceId,
          label: "Jira — BetaCo Board Only",
          filterConfig: { boardIds: [102], boardNames: ["Mobile App Board"] },
        },
      },
    );
    assert(
      dupBinding.status === 200 &&
        dupBinding.json.projectId === freelanceId &&
        dupBinding.json.integrationId === jiraId &&
        dupBinding.json.lastSyncedAt === null,
      `Duplicate binding failed: ${dupBinding.text}`,
    );
    console.log("   ✓ Jira 2-board discovery & zero-reauth binding duplication verified");

    // TC-27-05: Multi-Devin org isolation per project
    console.log("5. [TC-27-05] Project-based Multi-Devin isolation...");
    const devinOffice = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "devin",
        displayName: "Devin — Office Org",
        scope: "project",
        ownerProjectId: defaultBoard.id,
        endpointUrl: MOCK_BASE,
        token: "office-token-xyz",
      },
    });
    assert(
      devinOffice.status === 200 || devinOffice.status === 201,
      `Office Devin connect failed: ${devinOffice.text}`,
    );

    const devinFreelance = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "devin",
        displayName: "Devin — Freelance Org",
        scope: "project",
        ownerProjectId: freelanceId,
        endpointUrl: MOCK_BASE,
        token: "freelance-token-abc",
      },
    });
    assert(
      devinFreelance.status === 200 || devinFreelance.status === 201,
      `Freelance Devin connect failed: ${devinFreelance.text}`,
    );

    // Configure project Devin defaults on Freelance binding
    const freelanceDetail = await req(`/api/v1/projects/${freelanceId}`, { jar });
    const devinFreelanceBinding = freelanceDetail.json.bindings.find(
      (b) => b.integrationId === devinFreelance.json.id,
    );
    assert(
      Boolean(devinFreelanceBinding),
      "Private Devin integration should auto-bind to ownerProjectId",
    );
    await req(`/api/v1/projects/${freelanceId}/bindings/${devinFreelanceBinding.id}`, {
      method: "PUT",
      jar,
      body: {
        devinConfig: {
          defaultRepos: ["betaco/billing-portal"],
          defaultMode: "fast",
          promptContext: "Always include Stripe test fixtures.",
        },
      },
    });

    // Launch Devin session scoped to Freelance board -> MUST use freelance-token-abc & inject context!
    const devinLaunch = await req("/api/v1/devin/sessions", {
      method: "POST",
      jar,
      body: {
        projectId: freelanceId,
        taskId: freelanceTask.json.id,
        title: "Verify Stripe webhook retry",
        prompt: "Add idempotency key test for BetaCo webhook",
      },
    });
    assert(
      devinLaunch.status === 200 || devinLaunch.status === 201,
      `Devin launch failed: ${devinLaunch.text}`,
    );
    assert(
      devinLaunch.json.devinSessionId === "devin-freelance-001",
      `Expected Freelance Devin org session, got ${devinLaunch.json.devinSessionId}`,
    );
    const lastDevinCall = callsByPath(mock.calls, "/v1/sessions").at(-1);
    assert(
      lastDevinCall?.auth?.includes("freelance-token-abc"),
      "Devin API call must use Freelance org token",
    );
    assert(
      lastDevinCall?.body?.prompt?.includes("Stripe test fixtures"),
      "Devin prompt must include project devinConfig.promptContext",
    );
    console.log("   ✓ Multi-Devin org routing & project prompt context injection verified");

    // TC-27-06: Audience-Aware Project Update Composer + Slack DM approval gate
    console.log("6. [TC-27-06] Audience Update Composer (Client Digest vs Office Standup)...");
    const slackConn = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "slack",
        displayName: "Slack — Workspace",
        scope: "project",
        ownerProjectId: freelanceId,
        endpointUrl: MOCK_BASE,
        token: "xoxb-mock-slack-token",
        defaultTarget: "C_CLIENT",
      },
    });
    assert(
      slackConn.status === 200 || slackConn.status === 201,
      `Slack connect failed: ${slackConn.text}`,
    );

    const clientDraft = await req(`/api/v1/projects/${freelanceId}/draft-update`, {
      method: "POST",
      jar,
      body: {
        tone: "client_update",
        sendToSlack: true,
        requireApproval: true,
      },
    });
    assert(clientDraft.status === 200, `Client draft failed: ${clientDraft.text}`);
    assert(
      /stripe|billing|webhook/i.test(clientDraft.json.markdown),
      `Client draft must include Freelance board tasks. Got: ${clientDraft.json.markdown}`,
    );
    assert(
      !/security patch/i.test(clientDraft.json.markdown),
      "Client draft MUST NOT leak Office board tasks!",
    );
    assert(
      Boolean(clientDraft.json.approvalId),
      "requireApproval=true must create a Slack approval request",
    );
    console.log(
      "   ✓ Audience Update Composer strictly isolated to Freelance board + queued DM approval",
    );

    // TC-27-07: Project-scoped AI Brain, Hours Breakdown & Project-filtered CSV export
    console.log("7. [TC-27-07] Project-scoped AI Brain, Hours Breakdown & CSV Export...");
    const today = new Date().toISOString().slice(0, 10);
    await req(`/api/v1/worklogs/${today}`, {
      method: "PUT",
      jar,
      body: {
        contentJson: JSON.stringify({ type: "doc", content: [] }),
        contentMarkdown: "Built BetaCo billing webhook",
        contentText: "Built BetaCo billing webhook",
        hoursLogged: 4.5,
        mood: "good",
        linkedTaskIds: [freelanceTask.json.id],
      },
    });
    // Link task to today's worklog with explicit hoursSpent
    const linkRes = await req(`/api/v1/tasks/worklogs/${today}/links`, {
      method: "POST",
      jar,
      body: { taskId: freelanceTask.json.id, hoursSpent: 4.5 },
    });
    assert(
      linkRes.status === 200 || linkRes.status === 201,
      `Link task to worklog failed: ${linkRes.status} ${linkRes.text}`,
    );

    const hoursBreakdown = await req(
      `/api/v1/projects/hours-breakdown?month=${today.slice(0, 7)}`,
      { jar },
    );
    assert(hoursBreakdown.status === 200, `Hours breakdown failed: ${hoursBreakdown.text}`);
    const freelanceHoursRow = hoursBreakdown.json.find((r) => r.projectId === freelanceId);
    assert(
      freelanceHoursRow && freelanceHoursRow.hoursLogged >= 4.5,
      `Expected >=4.5h for Freelance board, got ${JSON.stringify(hoursBreakdown.json)}`,
    );

    const brainFreelance = await req("/api/v1/search/ask", {
      method: "POST",
      jar,
      body: { question: "security patch", projectId: freelanceId, limit: 5 },
    });
    assert(brainFreelance.status === 200, `Brain ask failed: ${brainFreelance.text}`);
    assert(
      !(brainFreelance.json.taskMatches ?? []).some((t) => t.id === legacyTask.json.id),
      "Scoped AI Brain task search MUST NOT return Office tasks inside Freelance scope!",
    );

    const csvExport = await req(
      `/api/v1/exports?format=csv&from=${today}&to=${today}&projectId=${freelanceId}`,
      { jar },
    );
    assert(
      csvExport.status === 200 &&
        csvExport.text.includes("Built BetaCo billing webhook") &&
        csvExport.text.includes(freelanceTask.json.externalId),
      `Project-filtered CSV export failed: ${csvExport.status} ${csvExport.text}`,
    );
    const officeCsvExport = await req(
      `/api/v1/exports?format=csv&from=${today}&to=${today}&projectId=${defaultBoard.id}`,
      { jar },
    );
    assert(
      officeCsvExport.status === 200 &&
        !officeCsvExport.text.includes(freelanceTask.json.externalId),
      `Office CSV export MUST NOT include Freelance tasks: ${officeCsvExport.text}`,
    );
    console.log(
      "   ✓ Hours by Project, Scoped AI Brain isolation & Project-filtered CSV export verified",
    );

    console.log("\nALL PERSONAL PROJECTS / BOARDS E2E TESTS PASSED (TC-27-01..TC-27-07)!");
  } finally {
    mock.server.close();
  }
}

function callsByPath(calls, suffix) {
  return calls.filter((c) => c.path.endsWith(suffix));
}

main().catch((err) => {
  console.error("\nE2E FAILED:", err);
  process.exit(1);
});
