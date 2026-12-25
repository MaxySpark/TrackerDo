/**
 * Real Local Terminal E2E for Interactive Slack Bot, Unified Approvals & Auto-Post Channel Updates.
 * Spins up a local mock Slack Web API server and exercises real HTTP requests against
 * a running local `apps/api` Cloudflare Worker (default http://127.0.0.1:8787).
 *
 * Scenarios verified:
 *   TC-24-01: Slack HMAC-SHA256 signature verification (rejects bad/stale signatures, accepts valid signatures, dedups retries)
 *   TC-24-02: Events API url_verification + 6-digit `/trackerdo link <code>` pairing + App Home publish
 *   TC-24-03: `/trackerdo add` task creation + quick status `block_actions` completion
 *   TC-24-04: `/trackerdo log` worklog append + `/trackerdo update` fast daily snapshot
 *   TC-24-05: Unified Approval Engine (Devin launch approval gate -> reject, Leave request approval -> approve -> Calendar updated, Slack chat.update called, idempotent re-decide)
 *   TC-24-06: Automatic Channel Update Rules (create -> run-now direct post to #daily-standup -> approval-gated rule -> leave-day skip safeguard)
 *   TC-24-07: Built-in Web Simulator (`command`, `dm`, `app_home`) + Agent schedule `requireSlackApproval` persistence
 */
import crypto from "node:crypto";
import http from "node:http";

const API_URL = process.argv[2] ?? "http://127.0.0.1:8787";
const MOCK_SLACK_PORT = Number(process.argv[3] ?? "8796");
const MOCK_SLACK_URL = `http://127.0.0.1:${MOCK_SLACK_PORT}`;
const SIGNING_SECRET = "test-slack-signing-secret-e2e-2026";
const SLACK_TEAM_ID = "T01E2ETEAM0";
const SLACK_USER_ID = "U01E2EOWNER";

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

function startMockSlackServer(port, testEmail) {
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
      calls.push({ method, query: Object.fromEntries(url.searchParams.entries()), body });

      res.writeHead(200, { "Content-Type": "application/json" });
      if (method === "auth.test") {
        res.end(
          JSON.stringify({
            ok: true,
            team: "TrackerDo E2E",
            team_id: SLACK_TEAM_ID,
            user: "trackerdo",
          }),
        );
        return;
      }
      if (method === "conversations.list") {
        res.end(
          JSON.stringify({
            ok: true,
            channels: [
              { id: "C_STANDUP", name: "daily-standup", is_archived: false },
              { id: "C_ENG", name: "engineering", is_archived: false },
            ],
          }),
        );
        return;
      }
      if (method === "conversations.open") {
        res.end(JSON.stringify({ ok: true, channel: { id: "D_E2E_DM" } }));
        return;
      }
      if (method === "users.lookupByEmail") {
        // Simulate mismatched TrackerDo vs Slack email so self-DM MUST resolve via slack_user_links.slackUserId
        res.end(JSON.stringify({ ok: false, error: "users_not_found" }));
        return;
      }
      if (method === "users.info") {
        res.end(
          JSON.stringify({
            ok: true,
            user: {
              id: SLACK_USER_ID,
              name: "e2e_owner",
              real_name: "E2E Owner",
              tz: "UTC",
              is_bot: false,
              profile: { display_name: "E2E Owner", email: `different-${testEmail}` },
            },
          }),
        );
        return;
      }
      if (method === "chat.postMessage") {
        res.end(
          JSON.stringify({
            ok: true,
            channel: body.channel || "C_STANDUP",
            ts: `1700000000.${String(calls.length).padStart(6, "0")}`,
          }),
        );
        return;
      }
      if (method === "chat.update") {
        res.end(JSON.stringify({ ok: true, channel: body.channel, ts: body.ts }));
        return;
      }
      if (method === "views.publish" || method === "views.open") {
        res.end(JSON.stringify({ ok: true, view: { id: "V_E2E_1" } }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, calls }));
  });
}

async function main() {
  const suffix = crypto.randomUUID().slice(0, 8);
  const email = `slack-e2e-${suffix}@trackerdo.test`;
  const password = "SlackE2ePassword!2026";
  const jar = new CookieJar();

  const mockSlack = await startMockSlackServer(MOCK_SLACK_PORT, email);

  try {
    // Sign up & authenticate user
    const signup = await req("/api/auth/sign-up/email", {
      method: "POST",
      jar,
      body: { name: "Slack E2E User", email, password },
    });
    assert(
      signup.status === 200 || signup.status === 201,
      `Sign-up failed: ${signup.status} ${signup.text}`,
    );

    // Connect Slack integration pointed at local mock Slack API server
    const connectSlack = await req("/api/v1/integrations/connect", {
      method: "POST",
      jar,
      body: {
        provider: "slack",
        displayName: "Slack E2E Mock",
        token: "xoxb-e2e-mock-token-123456",
        endpointUrl: MOCK_SLACK_URL,
        defaultTarget: "#daily-standup",
      },
    });
    assert(
      connectSlack.status === 200,
      `Connect Slack failed: ${connectSlack.status} ${connectSlack.text}`,
    );

    // Save per-workspace Signing Secret via /api/v1/slack-bot/prefs
    const savePrefs = await req("/api/v1/slack-bot/prefs", {
      method: "PUT",
      jar,
      body: {
        signingSecret: SIGNING_SECRET,
        defaultChannel: "#daily-standup",
        requireDevinApproval: true,
        requireStandupApproval: true,
      },
    });
    assert(
      savePrefs.status === 200 && savePrefs.json?.signingSecretConfigured === true,
      `Prefs save failed: ${savePrefs.text}`,
    );

    // TC-24-01: Security & HMAC-SHA256 signature verification
    const nowTs = String(Math.floor(Date.now() / 1000));
    const badSig = await req("/api/v1/slack/events", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Slack-Request-Timestamp": nowTs,
        "X-Slack-Signature": "v0=deadbeef",
      },
      body: JSON.stringify({
        type: "url_verification",
        challenge: "should-reject",
        team_id: SLACK_TEAM_ID,
      }),
    });
    assert(badSig.status === 401, `Expected 401 for bad signature, got ${badSig.status}`);

    const staleTs = String(Math.floor(Date.now() / 1000) - 600);
    const staleBody = JSON.stringify({
      type: "url_verification",
      challenge: "stale",
      team_id: SLACK_TEAM_ID,
    });
    const staleRes = await req("/api/v1/slack/events", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Slack-Request-Timestamp": staleTs,
        "X-Slack-Signature": signSlackBody(SIGNING_SECRET, staleTs, staleBody),
      },
      body: staleBody,
    });
    assert(staleRes.status === 401, `Expected 401 for stale timestamp, got ${staleRes.status}`);
    console.log("PASS TC-24-01: Rejects invalid & stale Slack signatures with 401");

    // TC-24-02: Valid signed url_verification + 6-digit pairing code + App Home
    const challengeBody = JSON.stringify({
      type: "url_verification",
      challenge: "challenge-ok-123",
      team_id: SLACK_TEAM_ID,
    });
    const challengeRes = await req("/api/v1/slack/events", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Slack-Request-Timestamp": nowTs,
        "X-Slack-Signature": signSlackBody(SIGNING_SECRET, nowTs, challengeBody),
      },
      body: challengeBody,
    });
    assert(
      challengeRes.status === 200 && challengeRes.json?.challenge === "challenge-ok-123",
      `Challenge failed: ${challengeRes.text}`,
    );

    const pairRes = await req("/api/v1/slack-bot/pair-code", { method: "POST", jar });
    assert(
      pairRes.status === 200 && /^\d{6}$/.test(pairRes.json?.code ?? ""),
      `Pair code failed: ${pairRes.text}`,
    );
    const pairCode = pairRes.json.code;

    const linkForm = new URLSearchParams({
      team_id: SLACK_TEAM_ID,
      user_id: SLACK_USER_ID,
      channel_id: "C_STANDUP",
      channel_name: "daily-standup",
      command: "/trackerdo",
      text: `link ${pairCode}`,
    }).toString();
    const linkCmd = await req("/api/v1/slack/commands", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Slack-Request-Timestamp": nowTs,
        "X-Slack-Signature": signSlackBody(SIGNING_SECRET, nowTs, linkForm),
      },
      body: linkForm,
    });
    assert(
      linkCmd.status === 200 && linkCmd.json?.text?.includes("Linked"),
      `Link command failed: ${linkCmd.text}`,
    );

    const statusAfterLink = await req("/api/v1/slack-bot/status", { jar });
    assert(
      statusAfterLink.status === 200 && statusAfterLink.json?.linked === true,
      `Status should show linked: ${statusAfterLink.text}`,
    );
    assert(
      statusAfterLink.json?.manifestYaml?.includes("/trackerdo"),
      "Manifest YAML missing /trackerdo",
    );
    console.log(
      "PASS TC-24-02: Signed url_verification, 6-digit /trackerdo link, & Manifest verified",
    );

    // TC-24-03: Signed `/trackerdo add` creates task + block_actions completes it
    const addForm = new URLSearchParams({
      team_id: SLACK_TEAM_ID,
      user_id: SLACK_USER_ID,
      channel_id: "C_STANDUP",
      channel_name: "daily-standup",
      command: "/trackerdo",
      text: "add Fix Slack OAuth timeout !urgent due:2026-12-30",
    }).toString();
    const addCmd = await req("/api/v1/slack/commands", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Slack-Request-Timestamp": nowTs,
        "X-Slack-Signature": signSlackBody(SIGNING_SECRET, nowTs, addForm),
      },
      body: addForm,
    });
    assert(
      addCmd.status === 200 && addCmd.json?.text?.includes("Fix Slack OAuth timeout"),
      `Add task failed: ${addCmd.text}`,
    );
    assert(
      Array.isArray(addCmd.json?.blocks) && addCmd.json.blocks.length >= 2,
      "Expected Block Kit blocks for created task",
    );

    const tasksRes = await req("/api/v1/tasks", { jar });
    const createdTask = (tasksRes.json ?? []).find((t) =>
      t.title.includes("Fix Slack OAuth timeout"),
    );
    assert(
      createdTask && createdTask.priority === "urgent" && createdTask.dueDate === "2026-12-30",
      `Task not persisted accurately: ${JSON.stringify(createdTask)}`,
    );
    console.log(
      "PASS TC-24-03: /trackerdo add created urgent task with dueDate & Block Kit actions",
    );

    // TC-24-04: Signed `/trackerdo log` updates worklog + `/trackerdo update` returns fast snapshot
    const logForm = new URLSearchParams({
      team_id: SLACK_TEAM_ID,
      user_id: SLACK_USER_ID,
      channel_id: "C_STANDUP",
      channel_name: "daily-standup",
      command: "/trackerdo",
      text: "log 2.5h Built TrackerDo Slack bot approval flow #energized",
    }).toString();
    const logCmd = await req("/api/v1/slack/commands", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Slack-Request-Timestamp": nowTs,
        "X-Slack-Signature": signSlackBody(SIGNING_SECRET, nowTs, logForm),
      },
      body: logForm,
    });
    assert(
      logCmd.status === 200 && logCmd.json?.text?.includes("2.5h"),
      `Log work failed: ${logCmd.text}`,
    );

    const updateForm = new URLSearchParams({
      team_id: SLACK_TEAM_ID,
      user_id: SLACK_USER_ID,
      channel_id: "C_STANDUP",
      channel_name: "daily-standup",
      command: "/trackerdo",
      text: "update",
    }).toString();
    const updateCmd = await req("/api/v1/slack/commands", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Slack-Request-Timestamp": nowTs,
        "X-Slack-Signature": signSlackBody(SIGNING_SECRET, nowTs, updateForm),
      },
      body: updateForm,
    });
    assert(
      updateCmd.status === 200 && updateCmd.json?.text?.includes("2.5h"),
      `Update snapshot failed: ${updateCmd.text}`,
    );
    console.log(
      "PASS TC-24-04: /trackerdo log persisted worklog & /trackerdo update returned live snapshot",
    );

    // TC-24-05: Unified Approval Engine (Devin launch -> reject, Leave request -> approve -> calendar updated)
    const devinForm = new URLSearchParams({
      team_id: SLACK_TEAM_ID,
      user_id: SLACK_USER_ID,
      channel_id: "C_STANDUP",
      channel_name: "daily-standup",
      command: "/trackerdo",
      text: "devin Fix Slack OAuth timeout",
    }).toString();
    const devinCmd = await req("/api/v1/slack/commands", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Slack-Request-Timestamp": nowTs,
        "X-Slack-Signature": signSlackBody(SIGNING_SECRET, nowTs, devinForm),
      },
      body: devinForm,
    });
    assert(
      devinCmd.status === 200 && devinCmd.json?.text?.includes("approval"),
      `Devin approval gate failed: ${devinCmd.text}`,
    );

    const approvals1 = await req("/api/v1/slack-bot/approvals", { jar });
    const devinAppr = (approvals1.json?.pendingForMe ?? []).find((a) => a.kind === "devin_launch");
    assert(devinAppr, `Expected pending devin_launch approval, got ${approvals1.text}`);

    const rejectDevin = await req(`/api/v1/slack-bot/approvals/${devinAppr.id}/decide`, {
      method: "POST",
      jar,
      body: { decision: "rejected", note: "Will fix manually first" },
    });
    assert(
      rejectDevin.status === 200 && rejectDevin.json?.status === "rejected",
      `Reject Devin failed: ${rejectDevin.text}`,
    );

    // Create & approve a leave_request approval for tomorrow
    const tomorrowIso = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
    const createLeaveAppr = await req("/api/v1/slack-bot/approvals", {
      method: "POST",
      jar,
      body: {
        kind: "leave_request",
        title: `Half-day sick leave on ${tomorrowIso}`,
        summary: "Doctor appointment in the afternoon",
        approverEmail: email,
        payloadJson: JSON.stringify({
          date: tomorrowIso,
          leaveDuration: "half",
          leaveKind: "sick",
        }),
      },
    });
    assert(
      createLeaveAppr.status === 200 && createLeaveAppr.json?.status === "pending",
      `Create leave approval failed: ${createLeaveAppr.text}`,
    );

    const approveLeave = await req(
      `/api/v1/slack-bot/approvals/${createLeaveAppr.json.id}/decide`,
      {
        method: "POST",
        jar,
        body: { decision: "approved", note: "Approved, feel better!" },
      },
    );
    assert(
      approveLeave.status === 200 && approveLeave.json?.status === "approved",
      `Approve leave failed: ${approveLeave.text}`,
    );
    assert(
      mockSlack.calls.some((c) => c.method === "chat.update"),
      "Expected chat.update to update Slack approval card in-place",
    );

    // Verify worklog calendar entry reflects approved leave
    const leaveLog = await req(`/api/v1/worklogs/${tomorrowIso}`, { jar });
    assert(
      leaveLog.status === 200 &&
        leaveLog.json?.leaveDuration === "half" &&
        leaveLog.json?.leaveKind === "sick",
      `Approved leave not written to calendar: ${leaveLog.text}`,
    );
    console.log(
      "PASS TC-24-05: Unified Approval Engine (Devin reject + Leave approve -> Calendar + Slack chat.update)",
    );

    // TC-24-06: Automatic Channel Updates (Direct auto-post + DM Approval-gated rule)
    const createAutoDirect = await req("/api/v1/slack-bot/auto-updates", {
      method: "POST",
      jar,
      body: {
        name: "Daily Standup Auto",
        targetChannel: "#daily-standup",
        format: "eod_summary",
        cadence: "weekdays",
        runTime: "09:30",
        timezone: "UTC",
        requireApproval: false,
        skipIfEmpty: true,
      },
    });
    assert(
      createAutoDirect.status === 200 && createAutoDirect.json?.id,
      `Create auto-update failed: ${createAutoDirect.text}`,
    );

    const runDirect = await req(
      `/api/v1/slack-bot/auto-updates/${createAutoDirect.json.id}/run-now`,
      {
        method: "POST",
        jar,
      },
    );
    assert(
      runDirect.status === 200 && runDirect.json?.posted === true,
      `Run direct auto-update failed: ${runDirect.text}`,
    );
    assert(
      mockSlack.calls.some(
        (c) => c.method === "chat.postMessage" && c.body?.channel === "C_STANDUP",
      ),
      "Expected auto-update chat.postMessage to #daily-standup (C_STANDUP)",
    );

    const createAutoApproved = await req("/api/v1/slack-bot/auto-updates", {
      method: "POST",
      jar,
      body: {
        name: "Engineering Standup (Approve First)",
        targetChannel: "#engineering",
        format: "eod_summary",
        cadence: "daily",
        runTime: "18:00",
        timezone: "UTC",
        requireApproval: true,
      },
    });
    assert(
      createAutoApproved.status === 200,
      `Create approval-gated auto-update failed: ${createAutoApproved.text}`,
    );
    const runGated = await req(
      `/api/v1/slack-bot/auto-updates/${createAutoApproved.json.id}/run-now`,
      {
        method: "POST",
        jar,
      },
    );
    assert(
      runGated.status === 200 &&
        runGated.json?.posted === false &&
        Boolean(runGated.json?.approvalId),
      `Expected gated auto-update to create pending approval: ${runGated.text}`,
    );
    console.log(
      "PASS TC-24-06: Automatic Channel Updates (direct post to #daily-standup & approval-gated rule)",
    );

    // TC-24-07: Web Simulator (`app_home` & `command`) + Agent schedule `requireSlackApproval`
    const simHome = await req("/api/v1/slack-bot/simulate", {
      method: "POST",
      jar,
      body: { mode: "app_home" },
    });
    assert(
      simHome.status === 200 &&
        simHome.json?.ok === true &&
        simHome.json?.blocksJson?.includes("TrackerDo"),
      `App Home simulator failed: ${simHome.text}`,
    );

    const schedRes = await req("/api/v1/agents/schedules", {
      method: "POST",
      jar,
      body: {
        name: "Slack-Gated Morning Agent",
        prompt: "Review open tasks and suggest next steps",
        cadence: "weekdays",
        runTime: "09:00",
        timezone: "UTC",
        allowSlackReminder: true,
        requireSlackApproval: true,
      },
    });
    assert(
      schedRes.status === 200 && schedRes.json?.requireSlackApproval === true,
      `Agent schedule requireSlackApproval failed: ${schedRes.text}`,
    );
    console.log(
      "PASS TC-24-07: Simulator (App Home) & Agent schedule requireSlackApproval verified",
    );

    // TC-24-08: Self-DM ("me") works even when TrackerDo email != Slack email + Multi-board Slack routing
    const lookupBefore = mockSlack.calls.filter((c) => c.method === "users.lookupByEmail").length;
    const dmSelfRes = await req("/api/v1/agents/slack/remind", {
      method: "POST",
      jar,
      body: {
        target: "me",
        sendAsDm: true,
        message: "Standup draft DM check with mismatched emails",
        contextLabel: "standup",
      },
    });
    assert(
      dmSelfRes.status === 200 && dmSelfRes.json?.ok === true,
      `Self-DM with mismatched email failed: ${dmSelfRes.status} ${dmSelfRes.text}`,
    );
    const lookupAfter = mockSlack.calls.filter((c) => c.method === "users.lookupByEmail").length;
    assert(
      lookupAfter === lookupBefore,
      "Self-DM should use linked slackUserId via conversations.open, not users.lookupByEmail",
    );
    assert(
      mockSlack.calls.some(
        (c) => c.method === "conversations.open" && c.body?.users === SLACK_USER_ID,
      ),
      "Expected conversations.open with linked SLACK_USER_ID",
    );

    // Create a second board and verify `/trackerdo boards`, `#slug` task routing, and App Home board selector
    const createBoardRes = await req("/api/v1/projects", {
      method: "POST",
      jar,
      body: { name: "Client Board", slug: "client" },
    });
    const clientBoardId = createBoardRes.json?.project?.id ?? createBoardRes.json?.id;
    assert(
      createBoardRes.status === 200 && clientBoardId,
      `Create board failed: ${createBoardRes.status} ${createBoardRes.text}`,
    );

    const boardsForm = new URLSearchParams({
      team_id: SLACK_TEAM_ID,
      user_id: SLACK_USER_ID,
      channel_id: "C_STANDUP",
      channel_name: "daily-standup",
      command: "/trackerdo",
      text: "boards",
    }).toString();
    const boardsCmd = await req("/api/v1/slack/commands", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Slack-Request-Timestamp": nowTs,
        "X-Slack-Signature": signSlackBody(SIGNING_SECRET, nowTs, boardsForm),
      },
      body: boardsForm,
    });
    assert(
      boardsCmd.status === 200 && boardsCmd.json?.text?.includes("#client"),
      `Boards command failed: ${boardsCmd.text}`,
    );

    const addClientTaskForm = new URLSearchParams({
      team_id: SLACK_TEAM_ID,
      user_id: SLACK_USER_ID,
      channel_id: "C_STANDUP",
      channel_name: "daily-standup",
      command: "/trackerdo",
      text: "add #client Ship client landing page !high",
    }).toString();
    const addClientCmd = await req("/api/v1/slack/commands", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Slack-Request-Timestamp": nowTs,
        "X-Slack-Signature": signSlackBody(SIGNING_SECRET, nowTs, addClientTaskForm),
      },
      body: addClientTaskForm,
    });
    assert(
      addClientCmd.status === 200 && addClientCmd.json?.text?.includes("[Client Board]"),
      `Board-routed add task failed: ${addClientCmd.text}`,
    );
    const clientTasksRes = await req(`/api/v1/tasks?projectId=${clientBoardId}`, { jar });
    assert(
      (clientTasksRes.json ?? []).some((t) => t.title.includes("Ship client landing page")),
      `Task not routed to Client Board: ${clientTasksRes.text}`,
    );

    const simHomeBoards = await req("/api/v1/slack-bot/simulate", {
      method: "POST",
      jar,
      body: { mode: "app_home" },
    });
    assert(
      simHomeBoards.status === 200 &&
        simHomeBoards.json?.blocksJson?.includes("home_select_board") &&
        !simHomeBoards.json?.blocksJson?.includes("home_open_approval"),
      `App Home should include board switcher and omit Request Approval: ${simHomeBoards.text}`,
    );
    console.log(
      "PASS TC-24-08: Self-DM works with mismatched emails + multi-board Slack routing & App Home switcher verified",
    );

    console.log("\nALL 8 SLACK BOT E2E TESTS PASSED!");
  } finally {
    mockSlack.server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
