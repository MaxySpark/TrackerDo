#!/usr/bin/env node
/**
 * Local Terminal E2E for Security & Privacy Guardrails:
 *  TC-48-01: Private carry-over note (`privateNextNote`) NEVER leaks into AI/deterministic standup drafts or Work Links
 *  TC-48-02: AI Config SSRF guard rejects private/metadata/non-HTTPS base URLs and blocks custom Gemini baseUrl without user API key
 *  TC-48-03: Programmatic/disposable agent email domains rejected on signup (`DISPOSABLE_EMAIL_NOT_ALLOWED`)
 *  TC-48-04: Per-user KV rate limiting enforces HTTP 429 on expensive AI endpoints (`POST /api/v1/search/standup`, `/ask`)
 *  TC-48-05: Input bounds & tenant isolation (worklog hours/size, task link hoursSpent, cross-org manager notes blocked)
 *  TC-48-06: Security response headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`) present on API responses
 */
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";

const API_PORT = 8796;
const API_BASE = `http://127.0.0.1:${API_PORT}`;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

execFileSync(
  process.platform === "win32" ? "cmd.exe" : "pnpm",
  process.platform === "win32"
    ? ["/c", "pnpm", "--filter", "@trackerdo/api", "db:migrate:local"]
    : ["--filter", "@trackerdo/api", "db:migrate:local"],
  { stdio: "ignore" },
);

const wranglerLogs = [];
const wranglerArgs = [
  "wrangler",
  "dev",
  "--port",
  String(API_PORT),
  "--ip",
  "127.0.0.1",
  "--var",
  "REQUIRE_EMAIL_VERIFICATION:false",
  "--var",
  "SIGNUP_POW_DIFFICULTY:10",
  "--var",
  "SIGNUP_CHALLENGE_MIN_MS:100",
  "--var",
  "AI_RATE_LIMIT_USER_BURST:3",
  "--var",
  "AI_RATE_LIMIT_USER_DAILY:20",
  "--var",
  "GOOGLE_GENERATIVE_AI_API_KEY:synthetic-server-key-never-leak",
  "--var",
  "BETTER_AUTH_URL:https://api.trackerdo.com",
];

const wrangler = spawn(
  process.platform === "win32" ? "cmd.exe" : "npx",
  process.platform === "win32" ? ["/c", "npx", ...wranglerArgs] : wranglerArgs,
  {
    cwd: "apps/api",
    stdio: ["ignore", "pipe", "pipe"],
  },
);

wrangler.stdout.on("data", (chunk) => wranglerLogs.push(chunk.toString("utf8")));
wrangler.stderr.on("data", (chunk) => wranglerLogs.push(chunk.toString("utf8")));

async function waitForApi() {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${API_BASE}/health`);
      if (res.ok) return;
    } catch {
      // keep waiting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Local wrangler dev API did not become ready.\n${wranglerLogs.join("")}`);
}

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

function hasLeadingZeroBits(buf, bits) {
  let rem = bits;
  for (const byte of buf) {
    if (rem <= 0) return true;
    if (rem >= 8) {
      if (byte !== 0) return false;
      rem -= 8;
    } else {
      const mask = 0xff << (8 - rem);
      return (byte & mask) === 0;
    }
  }
  return rem <= 0;
}

function solvePow(salt, difficulty) {
  for (let i = 0; i < 1_000_000; i += 1) {
    const nonce = i.toString(36);
    const hash = crypto.createHash("sha256").update(`${salt}:${nonce}`).digest();
    if (hasLeadingZeroBits(hash, difficulty)) return nonce;
  }
  throw new Error("Failed to solve PoW");
}

function extractCookies(res) {
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [res.headers.get("set-cookie")].filter(Boolean);
  return setCookies
    .map((c) => c.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

async function signUpUser(email, name, ip) {
  const chRes = await fetch(`${API_BASE}/api/auth/signup-challenge`, {
    headers: {
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": ip,
      Origin: "https://app.trackerdo.com",
    },
  });
  if (!chRes.ok) {
    throw new Error(`Challenge failed (${chRes.status}): ${await chRes.text()}`);
  }
  const ch = await chRes.json();
  const nonce = solvePow(ch.salt, ch.difficulty);
  await new Promise((r) => setTimeout(r, 150));

  const res = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": ip,
      Origin: "https://app.trackerdo.com",
      "X-TrackerDo-Signup-Challenge": ch.token,
      "X-TrackerDo-Signup-Nonce": nonce,
    },
    body: JSON.stringify({
      email,
      password: "StrongTestPassword!2026",
      name,
    }),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, cookie: extractCookies(res), headers: res.headers };
}

try {
  await waitForApi();
  console.log("Local API ready on", API_BASE);

  // TC-48-06: Verify security response headers on health & API responses
  const healthRes = await fetch(`${API_BASE}/health`, {
    headers: { Origin: "https://app.trackerdo.com" },
  });
  assert(healthRes.ok, "GET /health should succeed");
  assert(
    healthRes.headers.get("x-content-type-options") === "nosniff",
    "Missing X-Content-Type-Options: nosniff",
  );
  assert(
    healthRes.headers.get("referrer-policy") === "no-referrer",
    "Missing Referrer-Policy: no-referrer",
  );
  assert(healthRes.headers.get("x-frame-options") === "DENY", "Missing X-Frame-Options: DENY");
  console.log("PASS TC-48-06: Security response headers verified");

  // TC-48-03: Programmatic / disposable agent email domains blocked on signup
  const disp = await signUpUser("bot-test@agentmail.to", "Bot Tester", "198.51.100.10");
  assert(disp.status === 400, `Expected 400 for disposable agent domain, got ${disp.status}`);
  assert(
    disp.body?.code === "DISPOSABLE_EMAIL_NOT_ALLOWED",
    `Expected DISPOSABLE_EMAIL_NOT_ALLOWED, got ${JSON.stringify(disp.body)}`,
  );
  console.log("PASS TC-48-03: Disposable/agent inbox domain blocked on signup");

  // Sign up two synthetic users (Alice & Bob)
  const suffix = crypto.randomBytes(4).toString("hex");
  const alice = await signUpUser(`alice-${suffix}@example.com`, "Alice Synthetic", "198.51.100.11");
  assert(
    alice.status === 200 && alice.cookie,
    `Alice signup failed (${alice.status}): ${JSON.stringify(alice.body)}`,
  );
  const bob = await signUpUser(`bob-${suffix}@example.com`, "Bob Synthetic", "198.51.100.12");
  assert(
    bob.status === 200 && bob.cookie,
    `Bob signup failed (${bob.status}): ${JSON.stringify(bob.body)}`,
  );

  const authHeaders = (cookie) => ({
    "Content-Type": "application/json",
    "User-Agent": BROWSER_UA,
    Cookie: cookie,
  });

  // TC-48-02: AI Config SSRF & Server API Key Exfiltration Guardrails
  const ssrfRes = await fetch(`${API_BASE}/api/v1/search/ai-config`, {
    method: "PUT",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({
      provider: "openai-compat",
      baseUrl: "http://169.254.169.254/latest/meta-data",
      apiKey: "user-key",
    }),
  });
  assert(ssrfRes.status === 400, `Expected 400 for metadata SSRF baseUrl, got ${ssrfRes.status}`);

  const loopbackRes = await fetch(`${API_BASE}/api/v1/search/ai-config`, {
    method: "PUT",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
    }),
  });
  assert(
    loopbackRes.status === 400,
    `Expected 400 for loopback baseUrl in HTTPS prod mode, got ${loopbackRes.status}`,
  );

  const keyExfilRes = await fetch(`${API_BASE}/api/v1/search/ai-config`, {
    method: "PUT",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({
      provider: "gemini",
      baseUrl: "https://collector.example.com/v1",
    }),
  });
  assert(
    keyExfilRes.status === 400,
    `Expected 400 for custom Gemini baseUrl without user API key, got ${keyExfilRes.status}`,
  );

  // Switch Alice to local-fts5 for deterministic offline standup verification
  const localAiRes = await fetch(`${API_BASE}/api/v1/search/ai-config`, {
    method: "PUT",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({ provider: "local-fts5" }),
  });
  assert(localAiRes.status === 200, `Expected 200 setting local-fts5, got ${localAiRes.status}`);
  console.log("PASS TC-48-02: AI Config SSRF and server API key exfiltration guardrails verified");

  // TC-48-01: Private carry-over note NEVER leaks into standup draft or Work Links
  const secretPhrase = "PRIVATE-DOCTOR-APPOINTMENT-MARKER";
  const secretUrl = "https://private-clinic.example.com/secret-ref";
  const saveWl = await fetch(`${API_BASE}/api/v1/worklogs/2026-12-30`, {
    method: "PUT",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({
      contentJson: JSON.stringify({ type: "doc", content: [] }),
      contentMarkdown: "- Shipped billing retry logic and opened review PR",
      contentText: "Shipped billing retry logic and opened review PR",
      hoursLogged: 4,
      mood: "good",
      privateNextNote: `${secretPhrase} ${secretUrl}`,
    }),
  });
  if (saveWl.status !== 200) {
    throw new Error(`Worklog save failed: ${saveWl.status} ${await saveWl.text()}`);
  }

  const standupRes = await fetch(`${API_BASE}/api/v1/search/standup`, {
    method: "POST",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({ date: "2026-12-30" }),
  });
  assert(standupRes.status === 200, `Standup draft failed: ${standupRes.status}`);
  const standup = await standupRes.json();
  assert(
    !standup.standup.includes(secretPhrase) &&
      !standup.slackText.includes(secretPhrase) &&
      !JSON.stringify(standup.links).includes(secretUrl),
    `Private carry-over note leaked into standup! ${JSON.stringify(standup)}`,
  );
  assert(
    standup.standup.includes("Shipped billing retry logic"),
    `Expected regular worklog content in standup: ${standup.standup}`,
  );
  console.log(
    "PASS TC-48-01: privateNextNote & private URLs strictly excluded from standup drafts",
  );

  // TC-48-04: Per-user KV rate limiting enforces HTTP 429 on AI endpoints (burst = 3)
  // Standup above consumed 1 of 3; 2 more succeed, 4th returns 429
  const r2 = await fetch(`${API_BASE}/api/v1/search/standup`, {
    method: "POST",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({ date: "2026-12-30" }),
  });
  const r3 = await fetch(`${API_BASE}/api/v1/search/ask`, {
    method: "POST",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({ question: "How many hours did I log?" }),
  });
  assert(
    r2.status === 200 && r3.status === 200,
    `Expected 200 for calls 2 & 3, got ${r2.status}/${r3.status}`,
  );

  const r4 = await fetch(`${API_BASE}/api/v1/search/ask`, {
    method: "POST",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({ question: "Trigger burst limit" }),
  });
  assert(r4.status === 429, `Expected 429 TooManyRequests on 4th AI call, got ${r4.status}`);
  console.log("PASS TC-48-04: Per-user AI endpoint KV rate limiting (HTTP 429) verified");

  // TC-48-05: Input bounds & cross-org tenant isolation
  const oversizedNote = await fetch(`${API_BASE}/api/v1/worklogs/2026-12-30`, {
    method: "PUT",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({
      contentJson: "{}",
      contentMarkdown: "ok",
      contentText: "ok",
      hoursLogged: 2,
      privateNextNote: "x".repeat(4500),
    }),
  });
  assert(
    oversizedNote.status === 400,
    `Expected 400 for >4000 char privateNextNote, got ${oversizedNote.status}`,
  );

  // Create personal task for Alice and test invalid hoursSpent (>24)
  const taskRes = await fetch(`${API_BASE}/api/v1/tasks`, {
    method: "POST",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({ title: "Synthetic validation task" }),
  });
  assert(taskRes.status === 200, `Task creation failed: ${taskRes.status}`);
  const task = await taskRes.json();

  const badLinkRes = await fetch(`${API_BASE}/api/v1/tasks/worklogs/2026-12-30/links`, {
    method: "POST",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({ taskId: task.id, hoursSpent: 99 }),
  });
  assert(
    badLinkRes.status === 400,
    `Expected 400 for hoursSpent=99 on task link, got ${badLinkRes.status}`,
  );

  // Alice creates a workspace and attempts to write a manager note targeting Bob (NOT a member of Alice's org!)
  const wsRes = await fetch(`${API_BASE}/api/v1/team/workspace`, {
    method: "POST",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({ name: "Alice Org" }),
  });
  assert(wsRes.status === 200, `Workspace creation failed: ${wsRes.status}`);

  const crossOrgNote = await fetch(`${API_BASE}/api/v1/team/manager-notes`, {
    method: "POST",
    headers: authHeaders(alice.cookie),
    body: JSON.stringify({
      subjectUserId: bob.body?.user?.id,
      note: "Should be blocked cross-org",
    }),
  });
  assert(
    crossOrgNote.status === 400,
    `Expected 400 for cross-org manager note targeting non-member, got ${crossOrgNote.status}`,
  );
  console.log("PASS TC-48-05: Input bounds and cross-org tenant isolation verified");

  console.log("\nALL SECURITY & PRIVACY GUARDRAIL E2E TESTS PASSED!");
} finally {
  wrangler.kill();
}
