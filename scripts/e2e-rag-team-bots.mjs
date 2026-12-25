import assert from "node:assert/strict";

const API_BASE = "http://127.0.0.1:8787";
const ORIGIN = "http://127.0.0.1:5173";
const WEBHOOK_SECRET = "trackerdo-local-webhook-secret";

function extractCookieHeader(res, currentCookie = "") {
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : res.headers.get("set-cookie")
        ? [res.headers.get("set-cookie")]
        : [];

  const jar = new Map();
  if (currentCookie) {
    for (const part of currentCookie.split(";")) {
      const [k, ...rest] = part.trim().split("=");
      if (k) jar.set(k, rest.join("="));
    }
  }
  for (const sc of setCookies) {
    if (!sc) continue;
    const [pair] = sc.split(";");
    const [k, ...rest] = pair.trim().split("=");
    if (k) jar.set(k, rest.join("="));
  }
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

async function req(path, { method = "GET", cookie = "", body, headers = {} } = {}) {
  const finalHeaders = {
    Origin: ORIGIN,
    ...headers,
  };
  if (cookie) finalHeaders.Cookie = cookie;
  let payloadBody;
  if (body !== undefined) {
    if (typeof body === "string") {
      payloadBody = body;
    } else {
      finalHeaders["Content-Type"] = "application/json";
      payloadBody = JSON.stringify(body);
    }
  }
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: finalHeaders,
    body: payloadBody,
  });
  const nextCookie = extractCookieHeader(res, cookie);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json, cookie: nextCookie };
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function pollUntil(fn, { timeoutMs = 15000, intervalMs = 500, label = "condition" } = {}) {
  const start = Date.now();
  let lastVal = null;
  while (Date.now() - start < timeoutMs) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function signUp(name, email, password) {
  const res = await req("/api/auth/sign-up/email", {
    method: "POST",
    body: { name, email, password },
  });
  assert.equal(
    res.status,
    200,
    `Expected 200 sign-up for ${email}, got ${res.status}: ${res.text}`,
  );
  assert.ok(res.cookie, `Expected session cookie for ${email}`);
  return { cookie: res.cookie, user: res.json.user };
}

async function main() {
  const ts = Date.now();
  const managerEmail = `rag-manager-${ts}@trackerdo.local`;
  const memberEmail = `rag-member-${ts}@trackerdo.local`;

  console.log("1. Signing up Manager and Member test users...");
  const manager = await signUp("Avery Manager", managerEmail, "TrackerDoPass!123");
  const member = await signUp("Sam Engineer", memberEmail, "TrackerDoPass!123");

  console.log("2. Saving worklog -> Cloudflare Queue -> WorklogIndexWorkflow -> Hybrid RAG...");
  const worklogDate = "2026-12-08";
  const saveRes = await req(`/api/v1/worklogs/${worklogDate}`, {
    method: "PUT",
    cookie: manager.cookie,
    body: {
      contentJson: JSON.stringify({ type: "doc", content: [] }),
      contentMarkdown:
        "Refactored Kubernetes ingress authentication gateway and Cloudflare Workers edge caching for low-latency sessions.",
      contentText:
        "Refactored Kubernetes ingress authentication gateway and Cloudflare Workers edge caching for low-latency sessions.",
      hoursLogged: 7.5,
      mood: "energized",
      leaveDuration: "none",
      leaveKind: "casual",
      privateNextNote: "Verify rollout metrics tomorrow",
    },
  });
  assert.equal(saveRes.status, 200, `Save worklog failed: ${saveRes.text}`);

  // Wait for Queue consumer + WorklogIndexWorkflow to index vectors into KV so search returns source: "hybrid"
  const hybridHits = await pollUntil(
    async () => {
      const searchRes = await req(
        `/api/v1/search?q=${encodeURIComponent("authentication gateway")}`,
        { cookie: manager.cookie },
      );
      if (searchRes.status !== 200 || !Array.isArray(searchRes.json)) return null;
      const hybrid = searchRes.json.find((h) => h.date === worklogDate && h.source === "hybrid");
      return hybrid ? searchRes.json : null;
    },
    { timeoutMs: 20000, intervalMs: 500, label: "hybrid RAG vector indexing via Queue + Workflow" },
  );
  assert.ok(hybridHits.length >= 1, "Expected hybrid RAG search hit");
  console.log(
    `   PASS: Hybrid RAG hit verified (source=${hybridHits[0].source}, score=${hybridHits[0].score})`,
  );

  console.log("3. Testing AI Brain grounded answer synthesis & cross-user isolation...");
  const askRes = await req("/api/v1/search/ask", {
    method: "POST",
    cookie: manager.cookie,
    body: { question: "authenticating gateways caching" },
  });
  assert.equal(askRes.status, 200, `AI Brain ask failed: ${askRes.text}`);
  assert.ok(
    askRes.json.answer.includes(worklogDate),
    `Expected citation for ${worklogDate} in answer`,
  );
  assert.ok(askRes.json.citations.length >= 1, "Expected at least one citation");

  const memberSearch = await req(`/api/v1/search?q=${encodeURIComponent("Kubernetes ingress")}`, {
    cookie: member.cookie,
  });
  assert.equal(memberSearch.status, 200);
  assert.equal(memberSearch.json.length, 0, "Member must NOT see Manager's private worklogs");
  console.log("   PASS: Grounded citations verified & cross-user isolation enforced");

  console.log("4. Creating Team Workspace & testing RBAC Private Manager Notes...");
  const wsRes = await req("/api/v1/team/workspace", {
    method: "POST",
    cookie: manager.cookie,
    body: { name: `Platform Squad ${ts}` },
  });
  assert.equal(wsRes.status, 200, `Create workspace failed: ${wsRes.text}`);
  const orgSlug = wsRes.json.organization.slug;
  assert.ok(orgSlug, "Expected organization slug");

  const addMemberRes = await req("/api/v1/team/members", {
    method: "POST",
    cookie: manager.cookie,
    body: { email: memberEmail, role: "member" },
  });
  assert.equal(addMemberRes.status, 200, `Add member failed: ${addMemberRes.text}`);
  assert.equal(addMemberRes.json.role, "member");

  const memberNotesGet = await req("/api/v1/team/manager-notes", { cookie: member.cookie });
  assert.equal(
    memberNotesGet.status,
    403,
    `Expected 403 for member reading manager notes, got ${memberNotesGet.status}`,
  );

  const memberNotesPost = await req("/api/v1/team/manager-notes", {
    method: "POST",
    cookie: member.cookie,
    body: { subjectUserId: member.user.id, note: "Should be rejected" },
  });
  assert.equal(
    memberNotesPost.status,
    403,
    `Expected 403 for member creating manager note, got ${memberNotesPost.status}`,
  );

  const managerNoteCreate = await req("/api/v1/team/manager-notes", {
    method: "POST",
    cookie: manager.cookie,
    body: {
      subjectUserId: member.user.id,
      note: "Strong ownership on Cloudflare Queues pipeline; ready for staff track.",
      worklogDate,
    },
  });
  assert.equal(
    managerNoteCreate.status,
    200,
    `Manager create note failed: ${managerNoteCreate.text}`,
  );

  const managerNotesList = await req("/api/v1/team/manager-notes", { cookie: manager.cookie });
  assert.equal(managerNotesList.status, 200);
  assert.equal(managerNotesList.json.length, 1);
  assert.equal(managerNotesList.json[0].subjectUserId, member.user.id);
  console.log("   PASS: RBAC strictly enforces 403 for members and 200 for managers");

  console.log("5. Testing Slack & MS Teams webhooks -> Cloudflare Queue -> Team Feed...");
  const badWebhook = await req("/api/v1/webhooks/slack", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      text: "Unauthorized attempt",
      organization_slug: orgSlug,
    }).toString(),
  });
  assert.equal(badWebhook.status, 401, "Expected 401 for missing webhook secret");

  const slackRes = await req("/api/v1/webhooks/slack", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-TrackerDo-Webhook-Secret": WEBHOOK_SECRET,
    },
    body: new URLSearchParams({
      organization_slug: orgSlug,
      user_email: memberEmail,
      text: "Shipped Slack slash-command ingestion 6.5h #energized",
    }).toString(),
  });
  assert.equal(slackRes.status, 202, `Slack webhook failed: ${slackRes.text}`);
  assert.equal(slackRes.json.queued, true);

  const teamsRes = await req("/api/v1/webhooks/teams", {
    method: "POST",
    headers: {
      "X-TrackerDo-Webhook-Secret": WEBHOOK_SECRET,
    },
    body: {
      organizationSlug: orgSlug,
      userEmail: managerEmail,
      text: "<at>TrackerDo</at> Deployed Teams bot card pipeline 5h #steady",
    },
  });
  assert.equal(teamsRes.status, 202, `Teams webhook failed: ${teamsRes.text}`);
  assert.equal(teamsRes.json.queued, true);

  const webPost = await req("/api/v1/team/feed", {
    method: "POST",
    cookie: member.cookie,
    body: { summary: "Reviewed PR #8 RAG hybrid search from Web", hoursLogged: 2, mood: "good" },
  });
  assert.equal(webPost.status, 200, `Web post feed failed: ${webPost.text}`);

  const feedItems = await pollUntil(
    async () => {
      const res = await req("/api/v1/team/feed", { cookie: member.cookie });
      if (res.status !== 200 || !Array.isArray(res.json)) return null;
      const hasSlack = res.json.some((item) => item.source === "slack" && item.hoursLogged === 6.5);
      const hasTeams = res.json.some((item) => item.source === "teams" && item.hoursLogged === 5);
      const hasWeb = res.json.some((item) => item.source === "web");
      return hasSlack && hasTeams && hasWeb ? res.json : null;
    },
    { timeoutMs: 20000, intervalMs: 500, label: "Slack + Teams queue ingestion into Team Feed" },
  );
  assert.equal(feedItems.length, 3, `Expected 3 team feed items, got ${feedItems.length}`);
  console.log(
    "   PASS: Slack (6.5h), Teams (5h), and Web updates persisted via Queue into Team Feed",
  );

  console.log("6. Testing Pulse Surveys creation & deduplicated voting...");
  const createSurveyRes = await req("/api/v1/team/surveys", {
    method: "POST",
    cookie: manager.cookie,
    body: {
      question: "Ready for Friday release cut?",
      options: ["Ship it", "Needs QA", "Hold"],
    },
  });
  assert.equal(createSurveyRes.status, 200, `Create survey failed: ${createSurveyRes.text}`);
  const surveyId = createSurveyRes.json.id;

  const v1 = await req(`/api/v1/team/surveys/${surveyId}/vote`, {
    method: "POST",
    cookie: manager.cookie,
    body: { optionId: "opt-1" },
  });
  assert.equal(v1.status, 200);
  // Manager changes vote -> must replace previous vote, not double-count
  const v1Change = await req(`/api/v1/team/surveys/${surveyId}/vote`, {
    method: "POST",
    cookie: manager.cookie,
    body: { optionId: "opt-2" },
  });
  assert.equal(v1Change.status, 200);

  const v2 = await req(`/api/v1/team/surveys/${surveyId}/vote`, {
    method: "POST",
    cookie: member.cookie,
    body: { optionId: "opt-1" },
  });
  assert.equal(v2.status, 200);
  const opt1 = v2.json.options.find((o) => o.id === "opt-1");
  const opt2 = v2.json.options.find((o) => o.id === "opt-2");
  assert.equal(opt1.votes, 1, "Expected 1 vote for opt-1");
  assert.equal(opt2.votes, 1, "Expected 1 vote for opt-2 (re-vote replaced prior vote)");
  assert.equal(v2.json.userVotedOptionId, "opt-1");
  console.log("   PASS: Pulse survey creation & upsert voting verified");

  console.log("\nALL PR #8 TERMINAL E2E ASSERTIONS PASSED!");
}

main().catch((err) => {
  console.error("E2E FAILED:", err);
  process.exit(1);
});
