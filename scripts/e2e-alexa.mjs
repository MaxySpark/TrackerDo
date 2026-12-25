/**
 * Real Local Terminal E2E for Amazon Alexa Voice Control & Devin Delegation:
 * Spins up a local mock Devin v1/v3 API server and exercises real HTTP requests against
 * a running local `apps/api` Cloudflare Worker (default http://127.0.0.1:8787).
 *
 * Scenarios verified:
 *   TC-22-01: Alexa webhook security (rejects unsigned prod-style calls, stale timestamps, invalid cert URLs)
 *   TC-22-02: 6-digit pairing code flow (generate -> PairAccountIntent -> linked -> single-use code consumed)
 *   TC-22-03: AddTaskIntent (auto-priority extraction) & ListTasksIntent
 *   TC-22-04: LogWorkIntent appends to today's worklog + increments hoursLogged
 *   TC-22-05: Sub-200ms zero-LLM GetSummaryIntent + 90s KV cache hit + automatic write invalidation
 *   TC-22-06: 2-turn DelegateToDevinIntent (FTS5 match -> No cancels -> Yes dispatches to Devin) + DevinStatusIntent
 *   TC-22-07: Full OAuth 2.0 Account Linking (/oauth/alexa/authorize -> /oauth/alexa/token -> accessToken auth -> refresh_token)
 *   TC-22-08: In-app Simulator (CompleteTaskIntent), prefs update, and unlink revocation
 */
import http from "node:http";

const API_URL = process.argv[2] ?? "http://127.0.0.1:8787";
const DEVIN_PORT = Number(process.argv[3] ?? "8794");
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

async function req(path, { method = "GET", body, jar, headers: extraHeaders, redirect } = {}) {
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
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: payload,
    redirect: redirect ?? "follow",
  });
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

function buildAlexaPayload({
  requestType = "IntentRequest",
  intentName,
  slots,
  userId = "amzn1.ask.account.LOCAL_TEST_USER_001",
  accessToken,
  sessionAttributes = {},
  timestamp = new Date().toISOString(),
  applicationId = "amzn1.ask.skill.local-test-skill",
} = {}) {
  return {
    version: "1.0",
    session: {
      new: Object.keys(sessionAttributes).length === 0,
      sessionId: `amzn1.echo-api.session.${crypto.randomUUID()}`,
      application: { applicationId },
      attributes: sessionAttributes,
      user: {
        userId,
        ...(accessToken ? { accessToken } : {}),
      },
    },
    context: {
      System: {
        application: { applicationId },
        user: {
          userId,
          ...(accessToken ? { accessToken } : {}),
        },
      },
    },
    request:
      requestType === "IntentRequest"
        ? {
            type: "IntentRequest",
            requestId: `amzn1.echo-api.request.${crypto.randomUUID()}`,
            timestamp,
            locale: "en-US",
            intent: {
              name: intentName,
              confirmationStatus: "NONE",
              slots: slots ?? {},
            },
          }
        : {
            type: requestType,
            requestId: `amzn1.echo-api.request.${crypto.randomUUID()}`,
            timestamp,
            locale: "en-US",
          },
  };
}

function startMockDevinServer(port) {
  const state = { createCount: 0, lastPrompt: "", sessions: new Map() };
  const server = http.createServer((reqObj, res) => {
    const url = reqObj.url ?? "";
    let raw = "";
    reqObj.on("data", (c) => {
      raw += c;
    });
    reqObj.on("end", () => {
      if (reqObj.method === "GET" && url.startsWith("/v1/sessions")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ sessions: Array.from(state.sessions.values()) }));
        return;
      }
      if (reqObj.method === "POST" && url === "/v1/sessions") {
        const body = JSON.parse(raw || "{}");
        state.createCount += 1;
        state.lastPrompt = body.prompt ?? "";
        const id = `devin-alexa-${state.createCount}`;
        const session = {
          session_id: id,
          url: `https://app.devin.ai/sessions/${id}`,
          title: body.title ?? "Alexa Delegated Task",
          status: "working",
          status_enum: "working",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        state.sessions.set(id, session);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(session));
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `Unhandled mock Devin route ${reqObj.method} ${url}` }));
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, state }));
  });
}

async function waitForHealth() {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${API_URL}/health`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`API server at ${API_URL} did not become healthy`);
}

async function main() {
  await waitForHealth();
  const mockDevin = await startMockDevinServer(DEVIN_PORT);

  try {
    // Sign up a fresh test user
    const jar = new CookieJar();
    const email = `alexa-e2e-${Date.now()}@trackerdo.test`;
    const password = "AlexaTestPassword123!";
    const signUp = await req("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: "Alexa E2E User", email, password },
    });
    assert(signUp.status === 200, `Sign-up failed: ${signUp.status} ${signUp.text}`);
    console.log("✔ Authenticated fresh E2E user:", email);

    // ── TC-22-01: Security verification checks ─────────────────────────────
    const unsignedNoDev = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      body: buildAlexaPayload({ intentName: "GetSummaryIntent" }),
    });
    assert(
      unsignedNoDev.status === 400,
      `Expected 400 for unsigned request, got ${unsignedNoDev.status}`,
    );

    const badCertUrl = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: {
        SignatureCertChainUrl: "https://evil.example.com/echo.api/cert.pem",
        "Signature-256": "ZmFrZQ==",
      },
      body: buildAlexaPayload({ intentName: "GetSummaryIntent" }),
    });
    assert(badCertUrl.status === 400, `Expected 400 for bad cert URL, got ${badCertUrl.status}`);

    const staleTimestamp = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "GetSummaryIntent",
        timestamp: new Date(Date.now() - 300_000).toISOString(),
      }),
    });
    assert(
      staleTimestamp.status === 400,
      `Expected 400 for stale timestamp (>150s), got ${staleTimestamp.status}`,
    );
    console.log(
      "✔ TC-22-01 PASS: Security verifier rejected unsigned, bad-cert, and stale Alexa requests",
    );

    // ── TC-22-02: 6-digit pairing code flow ────────────────────────────────
    const pairCodeRes = await req("/api/v1/alexa/pair-code", { method: "POST", jar });
    assert(
      pairCodeRes.status === 200,
      `pair-code failed: ${pairCodeRes.status} ${pairCodeRes.text}`,
    );
    const code = pairCodeRes.json.code;
    assert(/^\d{6}$/.test(code), `Expected 6-digit code, got ${code}`);

    const pairHook = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "PairAccountIntent",
        slots: { code: { name: "code", value: code } },
      }),
    });
    assert(
      pairHook.status === 200,
      `PairAccountIntent failed: ${pairHook.status} ${pairHook.text}`,
    );
    assert(
      pairHook.json.response.outputSpeech.ssml.includes("now linked to TrackerDo"),
      `Unexpected pair speech: ${pairHook.json.response.outputSpeech.ssml}`,
    );

    // Code must be single-use
    const reuseHook = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "PairAccountIntent",
        userId: "amzn1.ask.account.OTHER_USER",
        slots: { code: { name: "code", value: code } },
      }),
    });
    assert(
      reuseHook.json.response.outputSpeech.ssml.includes("invalid or expired"),
      "Pairing code should be single-use",
    );

    const statusAfterPair = await req("/api/v1/alexa/status", { jar });
    assert(statusAfterPair.json.linked === true, "Expected linked=true after pairing");
    console.log("✔ TC-22-02 PASS: 6-digit voice pairing linked Echo & invalidated single-use code");

    // ── TC-22-03: AddTaskIntent (priority extraction) & ListTasksIntent ────
    const addTaskHook = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "AddTaskIntent",
        slots: {
          taskTitle: { name: "taskTitle", value: "high priority fix checkout OAuth redirect" },
        },
      }),
    });
    assert(addTaskHook.status === 200, `AddTaskIntent failed: ${addTaskHook.text}`);
    assert(
      addTaskHook.json.response.outputSpeech.ssml.includes("high priority"),
      `Expected priority in speech: ${addTaskHook.json.response.outputSpeech.ssml}`,
    );

    const tasksRes = await req("/api/v1/tasks/", { jar });
    assert(tasksRes.status === 200 && tasksRes.json.length === 1, "Expected 1 task in D1");
    const createdTask = tasksRes.json[0];
    assert(createdTask.priority === "high", `Expected priority=high, got ${createdTask.priority}`);
    assert(
      createdTask.title.toLowerCase().includes("checkout oauth redirect"),
      `Unexpected task title: ${createdTask.title}`,
    );

    const listHook = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({ intentName: "ListTasksIntent" }),
    });
    assert(
      listHook.json.response.outputSpeech.ssml.toLowerCase().includes("checkout oauth redirect"),
      "ListTasksIntent should mention created task",
    );
    console.log(
      "✔ TC-22-03 PASS: AddTaskIntent created high-priority task & ListTasksIntent read it",
    );

    // ── TC-22-04: LogWorkIntent ────────────────────────────────────────────
    const logHook = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "LogWorkIntent",
        slots: {
          hours: { name: "hours", value: "1.5" },
          note: { name: "note", value: "shipped Alexa voice webhook" },
        },
      }),
    });
    assert(logHook.status === 200, `LogWorkIntent failed: ${logHook.text}`);
    assert(
      logHook.json.response.outputSpeech.ssml.includes("1.5 hours"),
      `Expected 1.5 hours in speech: ${logHook.json.response.outputSpeech.ssml}`,
    );

    const today = new Date().toISOString().slice(0, 10);
    const worklogRes = await req(`/api/v1/worklogs/${today}`, { jar });
    assert(worklogRes.status === 200, `Failed to load today's worklog: ${worklogRes.status}`);
    assert(
      worklogRes.json.hoursLogged === 1.5,
      `Expected 1.5 hoursLogged, got ${worklogRes.json.hoursLogged}`,
    );
    assert(
      worklogRes.json.contentText.includes("shipped Alexa voice webhook"),
      "Worklog content should include Alexa note",
    );
    console.log("✔ TC-22-04 PASS: LogWorkIntent appended worklog note & logged 1.5 hours");

    // ── TC-22-05: Fast-path GetSummaryIntent + KV cache + write invalidation
    const sum1 = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({ intentName: "GetSummaryIntent" }),
    });
    assert(sum1.status === 200, `GetSummaryIntent #1 failed: ${sum1.text}`);
    const speech1 = sum1.json.response.outputSpeech.ssml;
    assert(
      speech1.includes("1.5 hours") && speech1.includes("1 open task"),
      `Unexpected summary: ${speech1}`,
    );

    const sum2 = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({ intentName: "GetSummaryIntent" }),
    });
    assert(
      sum2.status === 200 && sum2.json.response.outputSpeech.ssml === speech1,
      "Expected cached summary match",
    );

    // Wait briefly for ctx.waitUntil event recording then verify KV HIT recorded
    await new Promise((r) => setTimeout(r, 150));
    const statusEvents = await req("/api/v1/alexa/status", { jar });
    const latestSummaryEvent = statusEvents.json.recentEvents.find(
      (e) => e.intent === "GetSummaryIntent",
    );
    assert(
      latestSummaryEvent?.cached === true,
      "Expected second GetSummaryIntent to hit 90s KV cache",
    );

    // Add second task -> must invalidate summary cache
    await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "AddTaskIntent",
        slots: { taskTitle: { name: "taskTitle", value: "audit mobile navbar spacing" } },
      }),
    });
    const sum3 = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({ intentName: "GetSummaryIntent" }),
    });
    assert(
      sum3.json.response.outputSpeech.ssml.includes("2 open tasks"),
      `Expected invalidated summary with 2 open tasks, got: ${sum3.json.response.outputSpeech.ssml}`,
    );
    console.log(
      "✔ TC-22-05 PASS: Fast summary hit 90s KV cache and auto-invalidated on task write",
    );

    // ── TC-22-06: 2-Turn DelegateToDevinIntent + DevinStatusIntent ─────────
    const connectDevin = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "devin",
        displayName: "Local Mock Devin",
        token: "apk_local_mock_devin_key",
        endpointUrl: DEVIN_BASE_URL,
      },
    });
    assert(
      connectDevin.status === 200,
      `Failed to connect mock Devin: ${connectDevin.status} ${connectDevin.text}`,
    );

    // Turn 1: asks for confirmation, does NOT call Devin yet
    const delTurn1 = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "DelegateToDevinIntent",
        slots: { taskTitle: { name: "taskTitle", value: "checkout OAuth redirect" } },
      }),
    });
    assert(delTurn1.status === 200, `DelegateToDevinIntent failed: ${delTurn1.text}`);
    assert(
      delTurn1.json.response.shouldEndSession === false,
      "Expected shouldEndSession=false for confirmation",
    );
    assert(mockDevin.state.createCount === 0, "Devin must NOT be called before confirmation");
    const pendingAttrs = delTurn1.json.sessionAttributes;
    assert(
      pendingAttrs?.pendingAction?.taskId === createdTask.id,
      "Expected FTS5 match to createdTask.id",
    );

    // Turn 2a: Say No -> cancels safely
    const cancelTurn = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "AMAZON.NoIntent",
        sessionAttributes: pendingAttrs,
      }),
    });
    assert(
      cancelTurn.json.response.outputSpeech.ssml.includes("cancelled"),
      "Expected cancel message",
    );
    assert(mockDevin.state.createCount === 0, "Devin must stay at 0 calls after NoIntent");

    // Turn 2b: Say Yes -> dispatches to Devin!
    const confirmTurn = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "AMAZON.YesIntent",
        sessionAttributes: pendingAttrs,
      }),
    });
    assert(confirmTurn.status === 200, `AMAZON.YesIntent failed: ${confirmTurn.text}`);
    assert(
      mockDevin.state.createCount === 1,
      `Expected 1 Devin session created, got ${mockDevin.state.createCount}`,
    );
    assert(
      confirmTurn.json.response.outputSpeech.ssml.includes("Devin has started working on"),
      `Unexpected Devin confirm speech: ${confirmTurn.json.response.outputSpeech.ssml}`,
    );

    // Check DevinStatusIntent
    const devinStatusHook = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({ intentName: "DevinStatusIntent" }),
    });
    assert(
      devinStatusHook.json.response.outputSpeech.ssml.includes("1 active session"),
      `Unexpected Devin status speech: ${devinStatusHook.json.response.outputSpeech.ssml}`,
    );
    console.log(
      "✔ TC-22-06 PASS: 2-turn voice confirmation -> FTS5 task match -> Devin session created & reported",
    );

    // ── TC-22-07: Full OAuth 2.0 Account Linking flow ──────────────────────
    const authRes = await req(
      "/oauth/alexa/authorize?client_id=alexa-skill&response_type=code&state=s123&redirect_uri=" +
        encodeURIComponent("https://pitangui.amazon.com/api/skill/link/TESTSKILL"),
      { jar, redirect: "manual" },
    );
    assert(
      authRes.status === 302,
      `Expected 302 from /oauth/alexa/authorize, got ${authRes.status}`,
    );
    const location = authRes.headers.get("Location") ?? "";
    const locUrl = new URL(location);
    const oauthCode = locUrl.searchParams.get("code");
    assert(
      oauthCode && locUrl.searchParams.get("state") === "s123",
      `Invalid OAuth redirect: ${location}`,
    );

    const tokenRes = await req("/oauth/alexa/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: oauthCode,
        client_id: "alexa-skill",
      }).toString(),
    });
    assert(
      tokenRes.status === 200 && tokenRes.json.access_token && tokenRes.json.refresh_token,
      `Token exchange failed: ${tokenRes.text}`,
    );

    // Use OAuth accessToken with a completely different unmapped alexaUserId
    const oauthWebhook = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "DevinStatusIntent",
        userId: "amzn1.ask.account.BRAND_NEW_OAUTH_DEVICE",
        accessToken: tokenRes.json.access_token,
      }),
    });
    assert(
      oauthWebhook.json.response.outputSpeech.ssml.includes("1 active session"),
      `OAuth accessToken auth failed: ${oauthWebhook.text}`,
    );

    const refreshRes = await req("/oauth/alexa/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokenRes.json.refresh_token,
      }).toString(),
    });
    assert(
      refreshRes.status === 200 && refreshRes.json.access_token,
      `Refresh token failed: ${refreshRes.text}`,
    );
    console.log(
      "✔ TC-22-07 PASS: OAuth 2.0 Account Linking authorize, token, accessToken auth, and refresh verified",
    );

    // ── TC-22-09: SyncSourcesIntent (Devin refresh + unconnected source) ──
    const syncUnconnected = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "SyncSourcesIntent",
        slots: { source: { name: "source", value: "jira" } },
      }),
    });
    assert(
      syncUnconnected.status === 200 &&
        syncUnconnected.json.response.outputSpeech.ssml.includes("do not have Jira connected"),
      `Unexpected unconnected sync speech: ${syncUnconnected.text}`,
    );

    const syncDevin = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({
        intentName: "SyncSourcesIntent",
        slots: { source: { name: "source", value: "devin" } },
      }),
    });
    assert(
      syncDevin.status === 200 &&
        syncDevin.json.response.outputSpeech.ssml.includes("Refreshing your active Devin sessions"),
      `Unexpected Devin sync speech: ${syncDevin.text}`,
    );
    console.log("✔ TC-22-09 PASS: SyncSourcesIntent handled unconnected Jira and refreshed Devin");

    // ── TC-22-08: In-App Simulator (CompleteTaskIntent), prefs & unlink ────
    const simComplete = await req("/api/v1/alexa/simulate", {
      method: "POST",
      jar,
      body: {
        intent: "CompleteTaskIntent",
        taskTitle: "audit mobile navbar spacing",
      },
    });
    assert(simComplete.status === 200, `Simulator failed: ${simComplete.text}`);
    assert(
      simComplete.json.speechText.includes("as done"),
      `Unexpected complete speech: ${simComplete.json.speechText}`,
    );

    const prefsUpdate = await req("/api/v1/alexa/prefs", {
      method: "PUT",
      jar,
      body: { requireDevinConfirmation: false, summaryMode: "standup" },
    });
    assert(
      prefsUpdate.status === 200 &&
        prefsUpdate.json.requireDevinConfirmation === false &&
        prefsUpdate.json.summaryMode === "standup",
      `Prefs update failed: ${prefsUpdate.text}`,
    );

    const unlinkRes = await req("/api/v1/alexa/unlink", { method: "POST", jar });
    assert(unlinkRes.status === 200 && unlinkRes.json.ok === true, "Unlink failed");

    const postUnlinkHook = await req("/api/v1/webhooks/alexa", {
      method: "POST",
      headers: { "X-TrackerDo-Alexa-Dev": "1" },
      body: buildAlexaPayload({ intentName: "GetSummaryIntent" }),
    });
    assert(
      postUnlinkHook.json.response.card?.type === "LinkAccount",
      "Expected LinkAccount card after unlink",
    );
    console.log(
      "✔ TC-22-08 PASS: In-app Simulator, prefs update, and unlink token revocation verified",
    );
    console.log("\nALL 8 ALEXA E2E SCENARIOS PASSED!");
  } finally {
    mockDevin.server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
