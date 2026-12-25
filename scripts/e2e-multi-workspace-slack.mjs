/**
 * Real Local Terminal E2E for Multi-Workspace Slack Bots per Project / Board.
 * Spins up 3 local mock Slack servers (Workspace Alpha Bot API, Workspace Beta Bot API,
 * and Workspace Gamma Incoming Webhook) and exercises real HTTP requests against
 * a running local `apps/api` Cloudflare Worker (default http://127.0.0.1:8787).
 *
 * Scenarios verified:
 *   TC-34-01: Connect 3 separate Slack integrations (2 Bot Tokens w/ separate Signing Secrets + 1 Incoming Webhook) and verify auto-captured teamId/teamName/slackMeta
 *   TC-34-02: Bind each Project Board to its own Slack workspace (`scope: "project"`), verify auto-populated `commsConfig.slackTeamId` & per-board `listSlackTargets`
 *   TC-34-03: Strict cross-workspace isolation guardrail — unbound board never silently falls back to another board's private Slack workspace
 *   TC-34-04: Task Slack update routing — tasks on Board A route exclusively to Workspace Alpha; tasks on Board B route exclusively to Workspace Beta
 *   TC-34-05: Project Update Composer (`draft-update` with `sendToSlack: true`) routes across Bot API workspaces AND Incoming Webhook workspace independently
 *   TC-34-06: Per-workspace Slack Auto-Post rules (`integrationId` + `projectId`) & `GET /api/v1/slack-bot/status?integrationId=...`
 *   TC-34-07: Inbound multi-workspace HMAC-SHA256 verification (Secret A for T_ALPHA, Secret B for T_BETA, rejects cross-secret) & workspace→board auto-routing
 */
import crypto from "node:crypto";
import http from "node:http";

const API_URL = process.argv[2] ?? "http://127.0.0.1:8787";
const PORT_ALPHA = Number(process.argv[3] ?? "8797");
const PORT_BETA = Number(process.argv[4] ?? "8798");
const PORT_GAMMA_WEBHOOK = Number(process.argv[5] ?? "8799");

const SECRET_ALPHA = "signing-secret-workspace-alpha-2026";
const SECRET_BETA = "signing-secret-workspace-beta-2026";
const TEAM_ALPHA = "T_ALPHA_001";
const TEAM_BETA = "T_BETA_002";
const USER_ALPHA = "U_ALPHA_001";
const USER_BETA = "U_BETA_002";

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

function signSlackBody(secret, ts, rawBody) {
  const hmac = crypto.createHmac("sha256", secret);
  hmac.update(`v0:${ts}:${rawBody}`);
  return `v0=${hmac.digest("hex")}`;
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

function startMockSlackWorkspace({ port, teamId, teamName, botId, channels, userId, userEmail }) {
  const calls = [];
  const server = http.createServer((reqObj, res) => {
    const url = new URL(reqObj.url ?? "/", `http://127.0.0.1:${port}`);
    let raw = "";
    reqObj.on("data", (c) => {
      raw += c;
    });
    reqObj.on("end", () => {
      const method = url.pathname.replace(/^\//, "");
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = { raw };
      }
      calls.push({
        method,
        auth: reqObj.headers.authorization ?? "",
        query: Object.fromEntries(url.searchParams.entries()),
        body,
      });

      res.writeHead(200, { "Content-Type": "application/json" });
      if (method === "auth.test") {
        res.end(
          JSON.stringify({
            ok: true,
            team: teamName,
            team_id: teamId,
            user: `${teamName.toLowerCase().replace(/\s+/g, "-")}-bot`,
            user_id: botId,
            bot_id: botId,
          }),
        );
        return;
      }
      if (method === "conversations.list") {
        res.end(JSON.stringify({ ok: true, channels }));
        return;
      }
      if (method === "users.list") {
        res.end(
          JSON.stringify({
            ok: true,
            members: [
              {
                id: userId,
                name: `${teamId.toLowerCase()}_user`,
                real_name: `${teamName} User`,
                deleted: false,
                is_bot: false,
                profile: { display_name: `${teamName} User`, email: userEmail },
              },
            ],
          }),
        );
        return;
      }
      if (method === "users.info") {
        res.end(
          JSON.stringify({
            ok: true,
            user: {
              id: userId,
              name: `${teamId.toLowerCase()}_user`,
              real_name: `${teamName} User`,
              tz: "UTC",
              is_bot: false,
              profile: { display_name: `${teamName} User`, email: userEmail },
            },
          }),
        );
        return;
      }
      if (method === "conversations.open") {
        res.end(JSON.stringify({ ok: true, channel: { id: `D_${teamId}` } }));
        return;
      }
      if (method === "chat.postMessage") {
        res.end(
          JSON.stringify({
            ok: true,
            channel: body.channel || channels[0]?.id || "C_DEFAULT",
            ts: `1700000000.${String(calls.length).padStart(6, "0")}`,
          }),
        );
        return;
      }
      if (method === "views.publish") {
        res.end(JSON.stringify({ ok: true, view: { id: `V_${teamId}` } }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, calls }));
  });
}

function startMockWebhookServer(port) {
  const deliveries = [];
  const server = http.createServer((reqObj, res) => {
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
      deliveries.push({ path: reqObj.url, body });
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
    });
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, deliveries }));
  });
}

async function main() {
  const suffix = crypto.randomUUID().slice(0, 8);
  const email = `multi-slack-${suffix}@trackerdo.test`;
  const password = "MultiSlackPassword!2026";
  const jar = new CookieJar();

  const mockAlpha = await startMockSlackWorkspace({
    port: PORT_ALPHA,
    teamId: TEAM_ALPHA,
    teamName: "Acme Alpha Office",
    botId: "B_ALPHA_01",
    channels: [{ id: "C_ALPHA_STANDUP", name: "alpha-standup", is_archived: false }],
    userId: USER_ALPHA,
    userEmail: `alpha-${email}`,
  });
  const mockBeta = await startMockSlackWorkspace({
    port: PORT_BETA,
    teamId: TEAM_BETA,
    teamName: "Beta Client Corp",
    botId: "B_BETA_02",
    channels: [{ id: "C_BETA_CLIENT", name: "beta-client", is_archived: false }],
    userId: USER_BETA,
    userEmail: `beta-${email}`,
  });
  const mockGammaWebhook = await startMockWebhookServer(PORT_GAMMA_WEBHOOK);

  try {
    // Sign up user
    const signup = await req("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: "Multi Slack Tester", email, password },
    });
    assert(
      signup.status === 200 || signup.status === 201,
      `Sign-up failed: ${signup.status} ${signup.text}`,
    );

    // Create 4 project boards
    const createProj = async (name, slug, kind) => {
      const res = await req("/api/v1/projects", {
        method: "POST",
        jar,
        body: { name, slug, kind },
      });
      assert(res.status === 200, `Create project ${name} failed: ${res.status} ${res.text}`);
      return res.json.project;
    };

    const boardAlpha = await createProj("Alpha Office", `alpha-office-${suffix}`, "office");
    const boardBeta = await createProj("Beta Client", `beta-client-${suffix}`, "freelance");
    const boardGamma = await createProj("Gamma Indie", `gamma-indie-${suffix}`, "hobby");
    const boardDelta = await createProj("Delta Unbound", `delta-unbound-${suffix}`, "personal");

    // ── TC-34-01: Connect 3 separate Slack integrations (2 Bot Tokens + 1 Webhook) ──
    const connAlphaRes = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "slack",
        displayName: "Slack — Acme Alpha",
        scope: "project",
        ownerProjectId: boardAlpha.id,
        endpointUrl: `http://127.0.0.1:${PORT_ALPHA}`,
        token: "xoxb-alpha-token-111",
        defaultTarget: "#alpha-standup",
        signingSecret: SECRET_ALPHA,
      },
    });
    assert(connAlphaRes.status === 200, `Connect Alpha failed: ${connAlphaRes.text}`);
    const connAlpha = connAlphaRes.json;
    assert(
      connAlpha.slackMeta?.teamId === TEAM_ALPHA,
      `Expected teamId ${TEAM_ALPHA}, got ${JSON.stringify(connAlpha.slackMeta)}`,
    );
    assert(connAlpha.slackMeta?.teamName === "Acme Alpha Office", "Alpha teamName mismatch");
    assert(connAlpha.slackMeta?.deliveryMode === "bot_api", "Alpha deliveryMode should be bot_api");
    assert(
      connAlpha.slackMeta?.signingSecretConfigured === true,
      "Alpha signingSecretConfigured should be true",
    );

    const connBetaRes = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "slack",
        displayName: "Slack — Beta Client",
        scope: "project",
        ownerProjectId: boardBeta.id,
        endpointUrl: `http://127.0.0.1:${PORT_BETA}`,
        token: "xoxb-beta-token-222",
        defaultTarget: "#beta-client",
        signingSecret: SECRET_BETA,
      },
    });
    assert(connBetaRes.status === 200, `Connect Beta failed: ${connBetaRes.text}`);
    const connBeta = connBetaRes.json;
    assert(
      connBeta.slackMeta?.teamId === TEAM_BETA,
      `Expected teamId ${TEAM_BETA}, got ${JSON.stringify(connBeta.slackMeta)}`,
    );
    assert(connBeta.slackMeta?.deliveryMode === "bot_api", "Beta deliveryMode should be bot_api");

    const connGammaRes = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "slack",
        displayName: "Slack — Gamma Webhook",
        scope: "project",
        ownerProjectId: boardGamma.id,
        token: `http://127.0.0.1:${PORT_GAMMA_WEBHOOK}/webhook/gamma`,
      },
    });
    assert(connGammaRes.status === 200, `Connect Gamma Webhook failed: ${connGammaRes.text}`);
    const connGamma = connGammaRes.json;
    assert(
      connGamma.slackMeta?.deliveryMode === "webhook",
      `Expected webhook deliveryMode, got ${JSON.stringify(connGamma.slackMeta)}`,
    );

    const listInts = await req("/api/v1/integrations", { jar });
    assert(
      listInts.status === 200 && listInts.json.filter((i) => i.provider === "slack").length === 3,
      "Expected 3 Slack integrations",
    );
    console.log(
      "PASS TC-34-01: Connected 3 distinct Slack workspace integrations with auto-captured teamId, teamName, deliveryMode & signingSecret",
    );

    // ── TC-34-02: Verify project bindings auto-populated slackTeamId & listSlackTargets resolves per-board ──
    const alphaDetail = await req(`/api/v1/projects/${boardAlpha.id}`, { jar });
    assert(alphaDetail.status === 200, `Load Alpha detail failed: ${alphaDetail.text}`);
    const alphaSlackBinding = alphaDetail.json.bindings.find(
      (b) => b.integrationId === connAlpha.id,
    );
    assert(
      alphaSlackBinding?.commsConfig?.slackTeamId === TEAM_ALPHA,
      `Alpha binding missing slackTeamId: ${JSON.stringify(alphaSlackBinding)}`,
    );

    const targetsAlpha = await req(`/api/v1/agents/slack/targets?projectId=${boardAlpha.id}`, {
      jar,
    });
    assert(
      targetsAlpha.status === 200 && targetsAlpha.json.connected === true,
      `Targets Alpha failed: ${targetsAlpha.text}`,
    );
    assert(
      targetsAlpha.json.integrationId === connAlpha.id,
      "Targets Alpha resolved wrong integrationId",
    );
    assert(targetsAlpha.json.isProjectBound === true, "Targets Alpha should be project-bound");
    assert(
      targetsAlpha.json.channels.some((c) => c.id === "C_ALPHA_STANDUP"),
      "Targets Alpha missing #alpha-standup",
    );
    assert(
      !targetsAlpha.json.channels.some((c) => c.id === "C_BETA_CLIENT"),
      "Targets Alpha leaked Beta channel!",
    );
    assert(targetsAlpha.json.availableWorkspaces?.length === 3, "Expected 3 availableWorkspaces");

    const targetsBeta = await req(`/api/v1/agents/slack/targets?projectId=${boardBeta.id}`, {
      jar,
    });
    assert(
      targetsBeta.status === 200 && targetsBeta.json.integrationId === connBeta.id,
      "Targets Beta resolved wrong integrationId",
    );
    assert(
      targetsBeta.json.channels.some((c) => c.id === "C_BETA_CLIENT"),
      "Targets Beta missing #beta-client",
    );
    console.log(
      "PASS TC-34-02: Board bindings auto-populated slackTeamId and listSlackTargets isolated per board",
    );

    // ── TC-34-03: Strict cross-workspace isolation guardrail on Delta Unbound ──
    const targetsDelta = await req(`/api/v1/agents/slack/targets?projectId=${boardDelta.id}`, {
      jar,
    });
    assert(targetsDelta.status === 200, `Targets Delta failed: ${targetsDelta.text}`);
    assert(
      targetsDelta.json.connected === false,
      `ISOLATION VIOLATION: Unbound board silently fell back to private workspace ${targetsDelta.json.integrationDisplayName}!`,
    );
    assert(
      targetsDelta.json.availableWorkspaces?.length === 3,
      "Delta should still list availableWorkspaces for explicit selection",
    );

    const sendDeltaBlocked = await req("/api/v1/agents/slack/remind", {
      method: "POST",
      jar,
      body: {
        projectId: boardDelta.id,
        message: "Should NOT leak to Alpha or Beta",
      },
    });
    assert(
      sendDeltaBlocked.status === 400,
      `Expected 400 when sending from unbound board with only private Slack bots, got ${sendDeltaBlocked.status}: ${sendDeltaBlocked.text}`,
    );
    console.log(
      "PASS TC-34-03: Strict cross-workspace isolation prevented unbound board from leaking into private Slack workspaces",
    );

    // ── TC-34-04: Task Slack updates route strictly to each task's board workspace ──
    const taskAlphaRes = await req("/api/v1/tasks", {
      method: "POST",
      jar,
      body: { title: "Ship Alpha Q1 auth fix", projectId: boardAlpha.id, status: "in_progress" },
    });
    const taskBetaRes = await req("/api/v1/tasks", {
      method: "POST",
      jar,
      body: {
        title: "Prepare Beta Client demo deck",
        projectId: boardBeta.id,
        status: "in_progress",
      },
    });
    assert(taskAlphaRes.status === 200 && taskBetaRes.status === 200, "Create tasks failed");

    const alphaPostsBefore = mockAlpha.calls.filter((c) => c.method === "chat.postMessage").length;
    const betaPostsBefore = mockBeta.calls.filter((c) => c.method === "chat.postMessage").length;

    // Even WITHOUT passing projectId explicitly, taskId alone must infer Board Alpha!
    const sendTaskAlpha = await req("/api/v1/agents/slack/remind", {
      method: "POST",
      jar,
      body: {
        taskId: taskAlphaRes.json.id,
        message: "Alpha task update ready for review",
        includeTaskLink: true,
      },
    });
    assert(sendTaskAlpha.status === 200, `Send Task Alpha failed: ${sendTaskAlpha.text}`);

    const sendTaskBeta = await req("/api/v1/agents/slack/remind", {
      method: "POST",
      jar,
      body: {
        projectId: boardBeta.id,
        taskId: taskBetaRes.json.id,
        message: "Beta client milestone update",
        includeTaskLink: true,
      },
    });
    assert(sendTaskBeta.status === 200, `Send Task Beta failed: ${sendTaskBeta.text}`);

    const alphaPosts = mockAlpha.calls
      .filter((c) => c.method === "chat.postMessage")
      .slice(alphaPostsBefore);
    const betaPosts = mockBeta.calls
      .filter((c) => c.method === "chat.postMessage")
      .slice(betaPostsBefore);
    assert(
      alphaPosts.length === 1 && alphaPosts[0].body.text.includes("Alpha task update"),
      `Alpha post mismatch: ${JSON.stringify(alphaPosts)}`,
    );
    assert(
      alphaPosts[0].auth === "Bearer xoxb-alpha-token-111",
      "Alpha post used wrong bot token!",
    );
    assert(
      betaPosts.length === 1 && betaPosts[0].body.text.includes("Beta client milestone"),
      `Beta post mismatch: ${JSON.stringify(betaPosts)}`,
    );
    assert(betaPosts[0].auth === "Bearer xoxb-beta-token-222", "Beta post used wrong bot token!");
    console.log(
      "PASS TC-34-04: Task Slack updates routed exclusively to each board's Slack bot token & channel",
    );

    // ── TC-34-05: Project Update Composer (`draft-update` with `sendToSlack: true`) across Bot APIs & Webhook ──
    const draftAlpha = await req(`/api/v1/projects/${boardAlpha.id}/draft-update`, {
      method: "POST",
      jar,
      body: { tone: "office_standup", sendToSlack: true, requireApproval: false },
    });
    assert(
      draftAlpha.status === 200 && draftAlpha.json.sentToSlack === true,
      `Draft Alpha send failed: ${draftAlpha.text}`,
    );
    assert(
      draftAlpha.json.suggestedIntegrationId === connAlpha.id,
      "Draft Alpha missing suggestedIntegrationId",
    );

    const draftGamma = await req(`/api/v1/projects/${boardGamma.id}/draft-update`, {
      method: "POST",
      jar,
      body: { tone: "devlog", sendToSlack: true, requireApproval: false },
    });
    assert(
      draftGamma.status === 200 && draftGamma.json.sentToSlack === true,
      `Draft Gamma webhook failed: ${draftGamma.text}`,
    );
    assert(
      mockGammaWebhook.deliveries.length === 1,
      `Expected 1 webhook delivery to Gamma, got ${mockGammaWebhook.deliveries.length}`,
    );
    console.log(
      "PASS TC-34-05: Project Update Composer sent Board Alpha via Alpha Bot and Board Gamma via Gamma Incoming Webhook",
    );

    // ── TC-34-06: Auto-Post rules per workspace & per-workspace status endpoint ──
    const statusBeta = await req(`/api/v1/slack-bot/status?integrationId=${connBeta.id}`, { jar });
    assert(statusBeta.status === 200, `Status Beta failed: ${statusBeta.text}`);
    assert(
      statusBeta.json.selectedIntegrationId === connBeta.id,
      "Status did not select Beta integration",
    );
    assert(
      statusBeta.json.slackTeamId === TEAM_BETA,
      `Expected TEAM_BETA in status, got ${statusBeta.json.slackTeamId}`,
    );
    assert(statusBeta.json.workspaces?.length === 3, "Status should list all 3 workspaces");

    const todayIso = new Date().toISOString().slice(0, 10);
    await req(`/api/v1/worklogs/${todayIso}`, {
      method: "PUT",
      jar,
      body: {
        projectId: boardAlpha.id,
        contentJson: JSON.stringify({ type: "doc", content: [] }),
        contentMarkdown: "- Shipped Alpha OAuth fix",
        contentText: "Shipped Alpha OAuth fix",
        hoursLogged: 4,
        mood: "energized",
      },
    });

    const ruleAlpha = await req("/api/v1/slack-bot/auto-updates", {
      method: "POST",
      jar,
      body: {
        projectId: boardAlpha.id,
        integrationId: connAlpha.id,
        name: "Alpha Daily Standup",
        targetChannel: "#alpha-standup",
        format: "standup",
        cadence: "weekdays",
        runTime: "09:30",
        requireApproval: false,
        skipIfEmpty: false,
      },
    });
    const ruleBeta = await req("/api/v1/slack-bot/auto-updates", {
      method: "POST",
      jar,
      body: {
        projectId: boardBeta.id,
        integrationId: connBeta.id,
        name: "Beta Client Recap",
        targetChannel: "#beta-client",
        format: "standup",
        cadence: "weekdays",
        runTime: "10:00",
        requireApproval: false,
        skipIfEmpty: false,
      },
    });
    assert(ruleAlpha.status === 200 && ruleBeta.status === 200, "Create auto-update rules failed");

    const alphaCountBeforeRule = mockAlpha.calls.filter(
      (c) => c.method === "chat.postMessage",
    ).length;
    const betaCountBeforeRule = mockBeta.calls.filter(
      (c) => c.method === "chat.postMessage",
    ).length;

    const runAlpha = await req(`/api/v1/slack-bot/auto-updates/${ruleAlpha.json.id}/run-now`, {
      method: "POST",
      jar,
    });
    const runBeta = await req(`/api/v1/slack-bot/auto-updates/${ruleBeta.json.id}/run-now`, {
      method: "POST",
      jar,
    });
    assert(
      runAlpha.status === 200 && runAlpha.json.posted === true,
      `Run Alpha auto-update failed: ${runAlpha.text}`,
    );
    assert(
      runBeta.status === 200 && runBeta.json.posted === true,
      `Run Beta auto-update failed: ${runBeta.text}`,
    );
    assert(
      mockAlpha.calls.filter((c) => c.method === "chat.postMessage").length ===
        alphaCountBeforeRule + 1,
      "Alpha auto-update did not hit Alpha mock server",
    );
    assert(
      mockBeta.calls.filter((c) => c.method === "chat.postMessage").length ===
        betaCountBeforeRule + 1,
      "Beta auto-update did not hit Beta mock server",
    );
    console.log(
      "PASS TC-34-06: Per-workspace Slack Auto-Post rules posted independently to Workspace Alpha and Workspace Beta",
    );

    // ── TC-34-07: Inbound multi-workspace HMAC verification & workspace→board auto-routing ──
    const postSlash = async ({ teamId, userId, channelId, text, secret }) => {
      const form = new URLSearchParams({
        team_id: teamId,
        user_id: userId,
        channel_id: channelId,
        channel_name: channelId,
        command: "/trackerdo",
        text,
      }).toString();
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = signSlackBody(secret, ts, form);
      return req("/api/v1/slack/commands", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "X-Slack-Request-Timestamp": ts,
          "X-Slack-Signature": sig,
        },
        body: form,
      });
    };

    // Pair user in Workspace Alpha
    const pairA = await req("/api/v1/slack-bot/pair-code", { method: "POST", jar });
    const linkA = await postSlash({
      teamId: TEAM_ALPHA,
      userId: USER_ALPHA,
      channelId: "C_ALPHA_STANDUP",
      text: `link ${pairA.json.code}`,
      secret: SECRET_ALPHA,
    });
    assert(
      linkA.status === 200 && linkA.json?.text?.includes("Linked"),
      `Link Alpha failed: ${linkA.status} ${linkA.text}`,
    );

    // Pair user in Workspace Beta
    const pairB = await req("/api/v1/slack-bot/pair-code", { method: "POST", jar });
    const linkB = await postSlash({
      teamId: TEAM_BETA,
      userId: USER_BETA,
      channelId: "C_BETA_CLIENT",
      text: `link ${pairB.json.code}`,
      secret: SECRET_BETA,
    });
    assert(
      linkB.status === 200 && linkB.json?.text?.includes("Linked"),
      `Link Beta failed: ${linkB.status} ${linkB.text}`,
    );

    // Cross-secret check: Secret Alpha MUST be rejected for TEAM_BETA!
    const crossSecret = await postSlash({
      teamId: TEAM_BETA,
      userId: USER_BETA,
      channelId: "C_BETA_CLIENT",
      text: "add Should be rejected",
      secret: SECRET_ALPHA,
    });
    assert(
      crossSecret.status === 401,
      `Expected 401 for wrong workspace signing secret, got ${crossSecret.status}`,
    );

    // Inbound `/trackerdo add` from Workspace Alpha -> auto-routes to Alpha Office board
    const addFromAlpha = await postSlash({
      teamId: TEAM_ALPHA,
      userId: USER_ALPHA,
      channelId: "C_ALPHA_STANDUP",
      text: "add Verify Alpha staging deploy",
      secret: SECRET_ALPHA,
    });
    assert(
      addFromAlpha.status === 200 && addFromAlpha.json?.text?.includes("[Alpha Office]"),
      `Expected inbound Alpha command to route to [Alpha Office], got: ${addFromAlpha.text}`,
    );

    // Inbound `/trackerdo add` from Workspace Beta -> auto-routes to Beta Client board
    const addFromBeta = await postSlash({
      teamId: TEAM_BETA,
      userId: USER_BETA,
      channelId: "C_BETA_CLIENT",
      text: "add Send Beta invoice",
      secret: SECRET_BETA,
    });
    assert(
      addFromBeta.status === 200 && addFromBeta.json?.text?.includes("[Beta Client]"),
      `Expected inbound Beta command to route to [Beta Client], got: ${addFromBeta.text}`,
    );
    console.log(
      "PASS TC-34-07: Inbound multi-workspace HMAC signing secrets verified & auto-routed to matching Project Boards",
    );

    console.log("\nALL MULTI-WORKSPACE SLACK E2E TESTS PASSED (TC-34-01..TC-34-07)");
  } finally {
    await new Promise((r) => mockAlpha.server.close(r));
    await new Promise((r) => mockBeta.server.close(r));
    await new Promise((r) => mockGammaWebhook.server.close(r));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
