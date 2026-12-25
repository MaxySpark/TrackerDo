/**
 * End-to-end Terminal E2E test for TrackerDo MCP Server (`mcp.trackerdo.com/mcp`)
 * and OAuth 2.1 (RFC 9728, RFC 8414, RFC 7591 DCR, PKCE S256, Consent, Refresh, Revoke).
 *
 * Usage:
 *   1. Ensure local D1 migrations are applied and local API worker is running on :8787
 *   2. node scripts/e2e-mcp-server.mjs
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";

const API_BASE = (process.env.API_BASE ?? "http://127.0.0.1:8787").replace(/\/+$/, "");

function base64Url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function generatePkce() {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

function extractSetCookies(res) {
  const raw = res.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

async function authorizeAndGetCode({
  clientId,
  redirectUri,
  challenge,
  state,
  cookie,
  scope = "mcp:read mcp:write",
}) {
  const authUrl = new URL(`${API_BASE}/oauth/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("scope", scope);

  const getRes = await fetch(authUrl, {
    headers: { Cookie: cookie },
    redirect: "manual",
  });
  assert.equal(getRes.status, 200, `Expected 200 consent page, got ${getRes.status}`);
  const html = await getRes.text();
  const nonceMatch = html.match(/name="consent_nonce"\s+value="([^"]+)"/);
  assert.ok(nonceMatch?.[1], "Consent page must contain consent_nonce hidden input");

  const postRes = await fetch(`${API_BASE}/oauth/authorize`, {
    method: "POST",
    headers: {
      Cookie: cookie,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      consent_nonce: nonceMatch[1],
      decision: "approve",
    }).toString(),
    redirect: "manual",
  });
  assert.equal(postRes.status, 302, `Expected 302 redirect after approve, got ${postRes.status}`);
  const location = postRes.headers.get("location");
  assert.ok(location, "Redirect Location header missing");
  const redirected = new URL(location);
  assert.equal(redirected.searchParams.get("state"), state, "OAuth state mismatch");
  const code = redirected.searchParams.get("code");
  assert.ok(code, "Authorization code missing from redirect");
  return code;
}

async function mcpRpc(accessToken, method, params = {}, id = null, sessionId = null) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  const payload =
    id === null ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params };
  const res = await fetch(`${API_BASE}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  return res;
}

async function callTool(accessToken, name, args = {}, sessionId = null) {
  const res = await mcpRpc(accessToken, "tools/call", { name, arguments: args }, 100, sessionId);
  assert.equal(res.status, 200, `tools/call ${name} HTTP ${res.status}`);
  const json = await res.json();
  assert.ok(!json.error, `tools/call ${name} JSON-RPC error: ${JSON.stringify(json.error)}`);
  assert.ok(
    !json.result?.isError,
    `tools/call ${name} returned isError: ${JSON.stringify(json.result)}`,
  );
  return json.result.structuredContent;
}

async function main() {
  console.log(`[e2e-mcp] Testing TrackerDo MCP Server at ${API_BASE}`);

  // 1. Unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate header
  const unauthRes = await fetch(`${API_BASE}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  });
  assert.equal(unauthRes.status, 401, "Unauthenticated /mcp must return 401");
  const wwwAuth = unauthRes.headers.get("www-authenticate") ?? "";
  assert.ok(
    wwwAuth.includes("resource_metadata="),
    `WWW-Authenticate must advertise resource_metadata, got: ${wwwAuth}`,
  );
  console.log("  ✓ 1. Unauthenticated /mcp returns 401 + WWW-Authenticate");

  // 2. CORS preflight on /mcp
  const preflightRes = await fetch(`${API_BASE}/mcp`, { method: "OPTIONS" });
  assert.equal(preflightRes.status, 204);
  assert.equal(preflightRes.headers.get("access-control-allow-origin"), "*");
  console.log("  ✓ 2. OPTIONS /mcp returns 204 with MCP CORS headers");

  // 3. Discovery metadata (RFC 9728 & RFC 8414)
  const prmRes = await fetch(`${API_BASE}/.well-known/oauth-protected-resource/mcp`);
  assert.equal(prmRes.status, 200);
  const prm = await prmRes.json();
  const advertisedOrigin = prm.authorization_servers?.[0];
  assert.ok(advertisedOrigin, "Protected resource metadata must advertise authorization_servers");
  const apiUrl = new URL(API_BASE);
  const advUrl = new URL(advertisedOrigin);
  assert.equal(advUrl.port, apiUrl.port, "Advertised origin port must match API_BASE");
  assert.equal(prm.resource, `${advertisedOrigin}/mcp`);
  assert.deepEqual(prm.authorization_servers, [advertisedOrigin]);

  const asRes = await fetch(`${API_BASE}/.well-known/oauth-authorization-server`);
  assert.equal(asRes.status, 200);
  const asMeta = await asRes.json();
  assert.equal(asMeta.authorization_endpoint, `${advertisedOrigin}/oauth/authorize`);
  assert.equal(asMeta.token_endpoint, `${advertisedOrigin}/oauth/token`);
  assert.equal(asMeta.registration_endpoint, `${advertisedOrigin}/oauth/register`);
  assert.equal(asMeta.revocation_endpoint, `${advertisedOrigin}/oauth/revoke`);
  assert.ok(asMeta.code_challenge_methods_supported.includes("S256"));
  console.log("  ✓ 3. RFC 9728 & RFC 8414 OAuth discovery metadata valid");

  // 4. Dynamic Client Registration (RFC 7591)
  const redirectUri = "http://127.0.0.1:41999/oauth/callback";
  const dcrRes = await fetch(`${API_BASE}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "E2E MCP Agent",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  assert.equal(dcrRes.status, 201, `DCR expected 201, got ${dcrRes.status}`);
  const client = await dcrRes.json();
  assert.ok(client.client_id?.startsWith("td_mcp_cli_"));
  console.log(`  ✓ 4. Dynamic Client Registration succeeded (${client.client_id})`);

  // 5. Unauthenticated /oauth/authorize redirects to web app login with ?next=
  const pkceFail = generatePkce();
  const unauthAuthUrl = new URL(`${API_BASE}/oauth/authorize`);
  unauthAuthUrl.searchParams.set("response_type", "code");
  unauthAuthUrl.searchParams.set("client_id", client.client_id);
  unauthAuthUrl.searchParams.set("redirect_uri", redirectUri);
  unauthAuthUrl.searchParams.set("code_challenge", pkceFail.challenge);
  unauthAuthUrl.searchParams.set("code_challenge_method", "S256");
  const unauthAuthRes = await fetch(unauthAuthUrl, { redirect: "manual" });
  assert.equal(unauthAuthRes.status, 302);
  assert.ok(
    (unauthAuthRes.headers.get("location") ?? "").includes("?next="),
    "Unauthenticated authorize should redirect to web login with ?next=",
  );
  console.log("  ✓ 5. Unauthenticated /oauth/authorize redirects to login with ?next=");

  // 6. Sign up a fresh Better Auth user
  const email = `mcp-e2e-${Date.now()}@trackerdo.test`;
  const signupRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
    body: JSON.stringify({
      name: "MCP E2E User",
      email,
      password: "Password123!",
    }),
  });
  assert.equal(signupRes.status, 200, `Sign-up failed: ${await signupRes.clone().text()}`);
  const sessionCookie = extractSetCookies(signupRes);
  assert.ok(sessionCookie, "Expected Better Auth session cookie");
  console.log(`  ✓ 6. Created test user ${email}`);

  // 7. Verify PKCE mismatch is rejected
  const badCode = await authorizeAndGetCode({
    clientId: client.client_id,
    redirectUri,
    challenge: pkceFail.challenge,
    state: "state-pkce-fail",
    cookie: sessionCookie,
  });
  const badTokenRes = await fetch(`${API_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: badCode,
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: "wrong-verifier-value",
    }).toString(),
  });
  assert.equal(badTokenRes.status, 400, "Wrong PKCE verifier must be rejected with 400");

  // 7b. Missing redirect_uri and invalid RFC 8707 resource target must be rejected
  const missingRedirectRes = await fetch(`${API_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: badCode,
      client_id: client.client_id,
      code_verifier: pkceFail.verifier,
    }).toString(),
  });
  assert.equal(missingRedirectRes.status, 400, "Missing redirect_uri must be rejected with 400");

  const badResourceAuthUrl = new URL(`${API_BASE}/oauth/authorize`);
  badResourceAuthUrl.searchParams.set("response_type", "code");
  badResourceAuthUrl.searchParams.set("client_id", client.client_id);
  badResourceAuthUrl.searchParams.set("redirect_uri", redirectUri);
  badResourceAuthUrl.searchParams.set("code_challenge", pkceFail.challenge);
  badResourceAuthUrl.searchParams.set("code_challenge_method", "S256");
  badResourceAuthUrl.searchParams.set("resource", "https://evil.example.com/mcp");
  const badResourceRes = await fetch(badResourceAuthUrl, {
    headers: { Cookie: sessionCookie },
    redirect: "manual",
  });
  assert.equal(badResourceRes.status, 302);
  assert.ok(
    (badResourceRes.headers.get("location") ?? "").includes("error=invalid_target"),
    "Mismatched RFC 8707 resource must redirect with invalid_target",
  );
  console.log("  ✓ 7. Invalid PKCE, missing redirect_uri, and mismatched resource rejected");

  // 8. Full OAuth consent + valid PKCE token exchange + single-use replay rejection
  const pkce = generatePkce();
  const authCode = await authorizeAndGetCode({
    clientId: client.client_id,
    redirectUri,
    challenge: pkce.challenge,
    state: "state-happy",
    cookie: sessionCookie,
  });
  const tokenRes = await fetch(`${API_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: authCode,
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: pkce.verifier,
    }).toString(),
  });
  assert.equal(tokenRes.status, 200, `Token exchange failed: ${await tokenRes.clone().text()}`);
  const tokens = await tokenRes.json();
  assert.ok(tokens.access_token?.startsWith("tdm_at_"));
  assert.ok(tokens.refresh_token?.startsWith("tdm_rt_"));

  const replayCodeRes = await fetch(`${API_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: authCode,
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: pkce.verifier,
    }).toString(),
  });
  assert.equal(replayCodeRes.status, 400, "Replayed authorization code must be rejected with 400");
  console.log(
    "  ✓ 8. OAuth 2.1 authorization_code + PKCE S256 token exchange & atomic single-use code verified",
  );

  // 9. MCP initialize, protocol headers, Origin guard, tools/list, resources, prompts
  const badOriginRes = await fetch(`${API_BASE}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      "Content-Type": "application/json",
      Origin: "null",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 901, method: "ping", params: {} }),
  });
  assert.equal(badOriginRes.status, 403, "Disallowed Origin: null must return 403");

  const badVersionRes = await fetch(`${API_BASE}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "1999-01-01",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 902, method: "ping", params: {} }),
  });
  assert.equal(badVersionRes.status, 400, "Unsupported MCP-Protocol-Version must return 400");

  const batch2025Res = await fetch(`${API_BASE}/mcp`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2025-11-25",
    },
    body: JSON.stringify([{ jsonrpc: "2.0", id: 903, method: "ping", params: {} }]),
  });
  assert.equal(batch2025Res.status, 400, "JSON-RPC batching must be rejected in 2025-11-25");
  const initRes = await mcpRpc(
    tokens.access_token,
    "initialize",
    {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "e2e-mcp-client", version: "1.0.0" },
    },
    1,
  );
  assert.equal(initRes.status, 200);
  const mcpSessionId = initRes.headers.get("mcp-session-id");
  assert.ok(mcpSessionId, "Mcp-Session-Id header expected on initialize");
  const initJson = await initRes.json();
  assert.equal(initJson.result.serverInfo.name, "trackerdo-mcp");

  const notifRes = await mcpRpc(
    tokens.access_token,
    "notifications/initialized",
    {},
    null,
    mcpSessionId,
  );
  assert.equal(notifRes.status, 202);

  const toolsRes = await mcpRpc(tokens.access_token, "tools/list", {}, 2, mcpSessionId);
  const toolsJson = await toolsRes.json();
  assert.equal(toolsJson.result.tools.length, 24, "Expected 24 TrackerDo MCP tools");

  const resListRes = await mcpRpc(tokens.access_token, "resources/list", {}, 3, mcpSessionId);
  const resListJson = await resListRes.json();
  assert.equal(resListJson.result.resources.length, 4);

  const resReadRes = await mcpRpc(
    tokens.access_token,
    "resources/read",
    { uri: "trackerdo://me" },
    4,
    mcpSessionId,
  );
  const resReadJson = await resReadRes.json();
  assert.ok(resReadJson.result.contents[0].text.includes(email));

  const promptsRes = await mcpRpc(tokens.access_token, "prompts/list", {}, 5, mcpSessionId);
  const promptsJson = await promptsRes.json();
  assert.equal(promptsJson.result.prompts.length, 4);

  const promptGetRes = await mcpRpc(
    tokens.access_token,
    "prompts/get",
    { name: "daily_standup", arguments: { project: "hobby-lab" } },
    6,
    mcpSessionId,
  );
  const promptGetJson = await promptGetRes.json();
  assert.ok(promptGetJson.result.messages[0].content.text.includes("hobby-lab"));
  console.log("  ✓ 9. MCP initialize, tools/list (24), resources, and prompts verified");

  // 10. End-to-end tool calls (profile, projects, tasks, comments, PR link, worklogs, FTS5 search, notifications)
  const me = await callTool(tokens.access_token, "get_me", {}, mcpSessionId);
  assert.equal(me.user.email, email);

  const createdProj = await callTool(
    tokens.access_token,
    "create_project",
    { name: "Hobby Lab MCP", kind: "hobby", communicationProfile: "devlog" },
    mcpSessionId,
  );
  assert.ok(createdProj.project.id);

  const projList = await callTool(tokens.access_token, "list_projects", {}, mcpSessionId);
  assert.ok(projList.projects.some((p) => p.id === createdProj.project.id));

  const createdTask = await callTool(
    tokens.access_token,
    "create_task",
    {
      title: "Ship OAuth 2.1 MCP Server for TrackerDo",
      description: "Enable mcp.trackerdo.com/mcp with full OAuth and tools",
      status: "in_progress",
      priority: "high",
      project: createdProj.project.slug,
    },
    mcpSessionId,
  );
  const taskId = createdTask.task.id;
  assert.ok(taskId);

  await callTool(
    tokens.access_token,
    "add_task_comment",
    { task: createdTask.task.externalId, body: "PKCE + DCR working locally" },
    mcpSessionId,
  );

  await callTool(
    tokens.access_token,
    "link_task_pr",
    {
      task: taskId,
      prUrl: "https://github.com/MaxySpark/TrackerDo/pull/999",
      prTitle: "feat(mcp): add TrackerDo MCP server",
    },
    mcpSessionId,
  );

  const taskDetail = await callTool(
    tokens.access_token,
    "get_task",
    { task: taskId },
    mcpSessionId,
  );
  assert.equal(taskDetail.comments.length, 1);
  assert.equal(taskDetail.linkedPrs.length, 1);

  const updatedTask = await callTool(
    tokens.access_token,
    "update_task",
    { task: taskId, status: "done" },
    mcpSessionId,
  );
  assert.equal(updatedTask.task.status, "done");

  const today = me.time.workdayTodayIso;
  await callTool(
    tokens.access_token,
    "upsert_worklog",
    {
      date: today,
      project: createdProj.project.slug,
      contentMarkdown: "- Built TrackerDo MCP OAuth 2.1 server",
      hoursLogged: 3.5,
      mood: "energized",
      privateNextNote: "Deploy mcp.trackerdo.com custom domain",
    },
    mcpSessionId,
  );

  const appendedWl = await callTool(
    tokens.access_token,
    "upsert_worklog",
    {
      date: today,
      project: createdProj.project.slug,
      contentMarkdown: "- Verified 24 MCP tools via local E2E",
      append: true,
      hoursLogged: 5,
    },
    mcpSessionId,
  );
  assert.ok(appendedWl.worklog.contentMarkdown.includes("Built TrackerDo MCP OAuth 2.1 server"));
  assert.ok(appendedWl.worklog.contentMarkdown.includes("Verified 24 MCP tools via local E2E"));
  assert.equal(appendedWl.worklog.hoursLogged, 5);

  await callTool(
    tokens.access_token,
    "link_task_to_worklog",
    { task: taskId, date: today, project: createdProj.project.slug, hoursSpent: 4 },
    mcpSessionId,
  );

  const fetchedWl = await callTool(
    tokens.access_token,
    "get_worklog",
    { date: today, project: createdProj.project.slug },
    mcpSessionId,
  );
  assert.equal(fetchedWl.linkedTasks.length, 1);

  const stats = await callTool(
    tokens.access_token,
    "get_worklog_stats",
    { month: today.slice(0, 7) },
    mcpSessionId,
  );
  assert.ok(stats.totalHours >= 5);

  const search = await callTool(
    tokens.access_token,
    "search_trackerdo",
    { query: "OAuth" },
    mcpSessionId,
  );
  assert.ok(search.worklogs.length >= 1 || search.tasks.length >= 1);

  await callTool(
    tokens.access_token,
    "create_notification",
    { title: "MCP Connected", body: "External agent connected via OAuth 2.1", relatedTask: taskId },
    mcpSessionId,
  );
  const notifs = await callTool(
    tokens.access_token,
    "list_notifications",
    { unreadOnly: true },
    mcpSessionId,
  );
  assert.ok(notifs.notifications.some((n) => n.title === "MCP Connected"));

  const badNotifRes = await mcpRpc(
    tokens.access_token,
    "tools/call",
    {
      name: "create_notification",
      arguments: { title: "Bad URL", body: "Should fail", actionUrl: "javascript:alert(1)" },
    },
    101,
    mcpSessionId,
  );
  const badNotifJson = await badNotifRes.json();
  assert.equal(badNotifJson.result?.isError, true, "javascript: actionUrl must be rejected");

  const badSyncRes = await mcpRpc(
    tokens.access_token,
    "tools/call",
    { name: "trigger_sync", arguments: { integrationId: "nonexistent-integration-id" } },
    102,
    mcpSessionId,
  );
  const badSyncJson = await badSyncRes.json();
  assert.equal(badSyncJson.result?.isError, true, "Unknown integrationId must be rejected");

  const delRes = await callTool(tokens.access_token, "delete_task", { task: taskId }, mcpSessionId);
  assert.equal(delRes.deleted, true);
  console.log(
    "  ✓ 10. All core MCP tools + input validation (URL safety, integration ownership) verified",
  );

  // 11. Refresh token rotation
  const refreshRes = await fetch(`${API_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
    }).toString(),
  });
  assert.equal(refreshRes.status, 200);
  const rotated = await refreshRes.json();
  assert.ok(rotated.access_token?.startsWith("tdm_at_"));
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);

  // Old refresh token must no longer work
  const reuseOldRefresh = await fetch(`${API_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: client.client_id,
    }).toString(),
  });
  assert.equal(reuseOldRefresh.status, 400);

  const pingAfterRefresh = await mcpRpc(rotated.access_token, "ping", {}, 99, mcpSessionId);
  assert.equal(pingAfterRefresh.status, 200);
  console.log("  ✓ 11. Refresh token rotation verified");

  // 12. Token revocation (RFC 7009)
  const revokeRes = await fetch(`${API_BASE}/oauth/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: rotated.access_token }).toString(),
  });
  assert.equal(revokeRes.status, 200);

  const afterRevoke = await mcpRpc(rotated.access_token, "ping", {}, 100, mcpSessionId);
  assert.equal(afterRevoke.status, 401, "Revoked token must be rejected with 401");
  console.log("  ✓ 12. RFC 7009 token revocation verified");

  // 13. MCP 2025-11-25 step-up authorization (403 + WWW-Authenticate insufficient_scope)
  const roPkce = generatePkce();
  const roCode = await authorizeAndGetCode({
    clientId: client.client_id,
    redirectUri,
    challenge: roPkce.challenge,
    state: "state-readonly",
    cookie: sessionCookie,
    scope: "mcp:read",
  });
  const roTokenRes = await fetch(`${API_BASE}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: roCode,
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: roPkce.verifier,
    }).toString(),
  });
  assert.equal(roTokenRes.status, 200);
  const roTokens = await roTokenRes.json();
  assert.equal(roTokens.scope, "mcp:read");

  const stepUpRes = await mcpRpc(
    roTokens.access_token,
    "tools/call",
    { name: "create_task", arguments: { title: "Should need write scope" } },
    103,
    mcpSessionId,
  );
  assert.equal(stepUpRes.status, 403, "Write tool with mcp:read token must return HTTP 403");
  const stepUpAuth = stepUpRes.headers.get("www-authenticate") ?? "";
  assert.ok(
    stepUpAuth.includes('error="insufficient_scope"') && stepUpAuth.includes('scope="mcp:write"'),
    `Expected RFC 6750 insufficient_scope WWW-Authenticate header, got: ${stepUpAuth}`,
  );
  console.log("  ✓ 13. MCP 2025-11-25 step-up authorization (403 insufficient_scope) verified");

  console.log("\n[e2e-mcp] ALL CHECKS PASSED!");
}

main().catch((err) => {
  console.error("[e2e-mcp] FAILED:", err);
  process.exit(1);
});
