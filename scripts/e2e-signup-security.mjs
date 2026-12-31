#!/usr/bin/env node
/**
 * Local Terminal E2E for Signup Security, Anti-Bot/Crawler Protection,
 * Email Verification & Multi-Window KV Rate Limiting.
 */
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";

const MOCK_PORT = 9955;
const API_PORT = 8795;
const API_BASE = `http://127.0.0.1:${API_PORT}`;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const receivedSlack = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    try {
      receivedSlack.push(JSON.parse(raw));
    } catch {
      receivedSlack.push({ raw });
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
  });
});

await new Promise((resolve) => server.listen(MOCK_PORT, "127.0.0.1", resolve));

// Ensure local D1 schema is migrated
execFileSync(
  process.platform === "win32" ? "cmd.exe" : "pnpm",
  process.platform === "win32"
    ? ["/c", "pnpm", "--filter", "@trackerdo/api", "db:migrate:local"]
    : ["--filter", "@trackerdo/api", "db:migrate:local"],
  { stdio: "ignore" },
);

const wranglerLogs = [];
const wrangler = spawn(
  process.platform === "win32" ? "cmd.exe" : "npx",
  process.platform === "win32"
    ? [
        "/c",
        "npx",
        "wrangler",
        "dev",
        "--port",
        String(API_PORT),
        "--ip",
        "127.0.0.1",
        "--var",
        `BETTER_AUTH_URL:http://127.0.0.1:${API_PORT}`,
        "--var",
        "BETTER_AUTH_SECRET:trackerdo-e2e-local-secret-32chars-minimum",
        "--var",
        `FOUNDER_NOTIFY_SLACK_WEBHOOK_URL:http://127.0.0.1:${MOCK_PORT}/slack`,
        "--var",
        "REQUIRE_EMAIL_VERIFICATION:true",
        "--var",
        "SIGNUP_POW_DIFFICULTY:12",
        "--var",
        "SIGNUP_CHALLENGE_MIN_MS:700",
      ]
    : [
        "wrangler",
        "dev",
        "--port",
        String(API_PORT),
        "--ip",
        "127.0.0.1",
        "--var",
        `BETTER_AUTH_URL:http://127.0.0.1:${API_PORT}`,
        "--var",
        "BETTER_AUTH_SECRET:trackerdo-e2e-local-secret-32chars-minimum",
        "--var",
        `FOUNDER_NOTIFY_SLACK_WEBHOOK_URL:http://127.0.0.1:${MOCK_PORT}/slack`,
        "--var",
        "REQUIRE_EMAIL_VERIFICATION:true",
        "--var",
        "SIGNUP_POW_DIFFICULTY:12",
        "--var",
        "SIGNUP_CHALLENGE_MIN_MS:700",
      ],
  {
    cwd: "apps/api",
    stdio: ["ignore", "pipe", "pipe"],
  },
);

const capturedEmailPaths = [];
function onLogChunk(chunk) {
  const text = chunk.toString("utf8");
  wranglerLogs.push(text);
  const pathMatches = text.match(
    /[A-Za-z]:\\[^\r\n]+\.(?:eml|txt|html)|\/[^\s]+\.(?:eml|txt|html)/g,
  );
  if (pathMatches) {
    for (const p of pathMatches) {
      const cleaned = p.trim();
      if (!capturedEmailPaths.includes(cleaned)) capturedEmailPaths.push(cleaned);
    }
  }
}
wrangler.stdout.on("data", onLogChunk);
wrangler.stderr.on("data", onLogChunk);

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
  throw new Error(`Local wrangler dev API did not become ready in 30s.\n${wranglerLogs.join("")}`);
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
    if (hasLeadingZeroBits(hash, difficulty)) {
      return nonce;
    }
  }
  throw new Error("Failed to solve PoW");
}

async function getChallenge(ip) {
  const res = await fetch(`${API_BASE}/api/auth/signup-challenge`, {
    headers: {
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": ip,
      Origin: "http://127.0.0.1:5173",
    },
  });
  if (!res.ok) {
    throw new Error(`signup-challenge failed (${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  const nonce = solvePow(data.salt, data.difficulty);
  return { ...data, nonce };
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function extractVerifyUrlFromCapturedEmails(emailAddress) {
  const combinedLogs = wranglerLogs.join("\n");
  const decodeQuotedPrintable = (raw) =>
    raw
      .replace(/=\r?\n/g, "")
      .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));

  const rewriteToApiBase = (rawUrl) => {
    const cleaned = rawUrl.replaceAll("&amp;", "&");
    const parsed = new URL(cleaned);
    const target = new URL(API_BASE);
    parsed.protocol = target.protocol;
    parsed.host = target.host;
    return parsed.toString();
  };

  // Check any .txt / .html / .eml files written by wrangler local send_email emulation
  for (let i = capturedEmailPaths.length - 1; i >= 0; i -= 1) {
    const emailPath = capturedEmailPaths[i];
    try {
      const raw = fs.readFileSync(emailPath, "utf8");
      const decoded = decodeQuotedPrintable(raw);
      if (decoded.includes(emailAddress)) {
        const match = decoded.match(/https?:\/\/[^\s"<>]+\/api\/auth\/verify-email\?[^\s"<>]+/);
        if (match) return rewriteToApiBase(match[0]);
      }
    } catch {
      // ignore unreadable path
    }
  }

  // Fallback: inspect stdout/stderr directly
  const decodedLogs = decodeQuotedPrintable(combinedLogs);
  const match = decodedLogs.match(/https?:\/\/[^\s"<>]+\/api\/auth\/verify-email\?[^\s"<>]+/);
  return match ? rewriteToApiBase(match[0]) : null;
}

try {
  await waitForApi();
  const ts = Date.now();
  const runOctet = (ts % 200) + 20;
  const testIp = (slot) => `10.${runOctet}.${Math.floor(slot / 200)}.${(slot % 200) + 1}`;

  // TC-47-01: robots.txt, authProviders metadata, and Crawler/Bot UA blocking
  const robotsRes = await fetch(`${API_BASE}/robots.txt`);
  assert(robotsRes.status === 200, `Expected 200 for /robots.txt, got ${robotsRes.status}`);
  const robotsText = await robotsRes.text();
  assert(
    robotsText.includes("Disallow: /"),
    `Expected Disallow: / in robots.txt, got ${robotsText}`,
  );

  const providersRes = await fetch(`${API_BASE}/auth-providers`);
  assert(providersRes.ok, `Expected 200 for /auth-providers, got ${providersRes.status}`);
  const providers = await providersRes.json();
  assert(
    providers.emailVerificationRequired === true,
    `Expected emailVerificationRequired=true, got ${JSON.stringify(providers)}`,
  );

  for (const botUa of [
    "Googlebot/2.1 (+http://www.google.com/bot.html)",
    "GPTBot/1.0",
    "Scrapy/2.11.0",
    "",
  ]) {
    const botRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": botUa,
        "CF-Connecting-IP": testIp(10),
        Origin: "http://127.0.0.1:5173",
      },
      body: JSON.stringify({
        name: "Bot User",
        email: `bot.${ts}@company-test.example`,
        password: `TestPass!${ts}`,
      }),
    });
    assert(botRes.status === 403, `Expected 403 for bot UA "${botUa}", got ${botRes.status}`);
    assert(
      botRes.headers.get("x-robots-tag")?.includes("noindex"),
      "Expected X-Robots-Tag: noindex on auth response",
    );
    const botBody = await botRes.json();
    assert(botBody.code === "BOT_BLOCKED", `Expected BOT_BLOCKED, got ${JSON.stringify(botBody)}`);
  }
  console.log(
    "PASS TC-47-01: /robots.txt, X-Robots-Tag, authProviders metadata, and bot/crawler UA blocking verified.",
  );

  // TC-47-02: Missing challenge, forged signature, honeypot, too-fast submit, wrong PoW
  const missingChallengeRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": testIp(11),
      Origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({
      name: "No Challenge",
      email: `nochallenge.${ts}@company-test.example`,
      password: `TestPass!${ts}`,
    }),
  });
  assert(
    missingChallengeRes.status === 403,
    `Expected 403 without challenge, got ${missingChallengeRes.status}`,
  );

  const hpRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": testIp(12),
      Origin: "http://127.0.0.1:5173",
      "X-TrackerDo-Signup-HP": "https://spam-bot.example",
    },
    body: JSON.stringify({
      name: "Honeypot Bot",
      email: `hp.${ts}@company-test.example`,
      password: `TestPass!${ts}`,
    }),
  });
  assert(hpRes.status === 403, `Expected 403 for honeypot trap, got ${hpRes.status}`);

  const fastChallenge = await getChallenge(testIp(13));
  const fastRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": testIp(13),
      Origin: "http://127.0.0.1:5173",
      "X-TrackerDo-Signup-Challenge": fastChallenge.token,
      "X-TrackerDo-Signup-Nonce": fastChallenge.nonce,
    },
    body: JSON.stringify({
      name: "Fast Bot",
      email: `fast.${ts}@company-test.example`,
      password: `TestPass!${ts}`,
    }),
  });
  assert(fastRes.status === 400, `Expected 400 for instant submit, got ${fastRes.status}`);
  const fastBody = await fastRes.json();
  assert(
    fastBody.code === "SUBMITTED_TOO_FAST",
    `Expected SUBMITTED_TOO_FAST, got ${JSON.stringify(fastBody)}`,
  );

  const badPowChallenge = await getChallenge(testIp(14));
  await new Promise((r) => setTimeout(r, 760));
  const badPowRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": testIp(14),
      Origin: "http://127.0.0.1:5173",
      "X-TrackerDo-Signup-Challenge": badPowChallenge.token,
      "X-TrackerDo-Signup-Nonce": "definitely-wrong-nonce",
    },
    body: JSON.stringify({
      name: "Bad Pow",
      email: `badpow.${ts}@company-test.example`,
      password: `TestPass!${ts}`,
    }),
  });
  assert(badPowRes.status === 403, `Expected 403 for invalid PoW, got ${badPowRes.status}`);
  console.log(
    "PASS TC-47-02: Challenge required, honeypot, minimum fill timing, and SHA-256 PoW verified.",
  );

  // TC-47-03: Disposable email and spam display name rejection
  const dispRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": testIp(15),
      Origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({
      name: "Throwaway User",
      email: `throwaway.${ts}@mailinator.com`,
      password: `TestPass!${ts}`,
    }),
  });
  assert(dispRes.status === 400, `Expected 400 for disposable email, got ${dispRes.status}`);
  const dispBody = await dispRes.json();
  assert(
    dispBody.code === "DISPOSABLE_EMAIL_NOT_ALLOWED",
    `Expected DISPOSABLE_EMAIL_NOT_ALLOWED, got ${JSON.stringify(dispBody)}`,
  );

  const spamNameRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": testIp(16),
      Origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({
      name: "Free crypto at https://spam-link.xyz",
      email: `spamname.${ts}@company-test.example`,
      password: `TestPass!${ts}`,
    }),
  });
  assert(
    spamNameRes.status === 400,
    `Expected 400 for URL in display name, got ${spamNameRes.status}`,
  );
  const spamNameBody = await spamNameRes.json();
  assert(
    spamNameBody.code === "INVALID_NAME",
    `Expected INVALID_NAME, got ${JSON.stringify(spamNameBody)}`,
  );
  console.log("PASS TC-47-03: Disposable email domains and link-spam display names rejected.");

  // TC-47-04: Valid signup creates unverified account, blocks replay, blocks unverified login, defers founder alert
  const validIp = testIp(20);
  const validEmail = `alice.verified.${ts}@company-test.example`;
  const validPassword = `SecurePass!${ts}`;
  const validChallenge = await getChallenge(validIp);
  await new Promise((r) => setTimeout(r, 760));

  const signupRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": validIp,
      Origin: "http://127.0.0.1:5173",
      "X-TrackerDo-Signup-Challenge": validChallenge.token,
      "X-TrackerDo-Signup-Nonce": validChallenge.nonce,
    },
    body: JSON.stringify({
      name: "Alice Verified",
      email: validEmail,
      password: validPassword,
      callbackURL: "http://127.0.0.1:5173/verify-email?verified=1",
    }),
  });
  if (!signupRes.ok) {
    throw new Error(
      `Expected valid signup to succeed, got ${signupRes.status}: ${await signupRes.text()}`,
    );
  }
  const signupBody = await signupRes.json();
  assert(signupBody.user?.email === validEmail, "Expected created user in response");
  assert(
    signupBody.user?.emailVerified === false,
    "Expected emailVerified=false before verification",
  );
  assert(!signupBody.token, "Expected NO active session token before email verification");

  // Replaying same challenge must fail
  const replayRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": validIp,
      Origin: "http://127.0.0.1:5173",
      "X-TrackerDo-Signup-Challenge": validChallenge.token,
      "X-TrackerDo-Signup-Nonce": validChallenge.nonce,
    },
    body: JSON.stringify({
      name: "Replay User",
      email: `replay.${ts}@company-test.example`,
      password: validPassword,
    }),
  });
  assert(replayRes.status === 403, `Expected 403 for replayed challenge, got ${replayRes.status}`);
  const replayBody = await replayRes.json();
  assert(
    replayBody.code === "CHALLENGE_REPLAYED",
    `Expected CHALLENGE_REPLAYED, got ${JSON.stringify(replayBody)}`,
  );

  // Signing in while unverified must be blocked with 403
  const unverifiedLoginRes = await fetch(`${API_BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": validIp,
      Origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({ email: validEmail, password: validPassword }),
  });
  if (unverifiedLoginRes.status !== 403) {
    throw new Error(
      `Expected 403 when signing in before email verification, got ${unverifiedLoginRes.status}: ${await unverifiedLoginRes.text()}`,
    );
  }

  await new Promise((r) => setTimeout(r, 600));
  assert(
    receivedSlack.length === 0,
    `Expected 0 founder Slack alerts before verification, got ${receivedSlack.length}`,
  );
  console.log(
    "PASS TC-47-04: Valid signup created unverified user, blocked replay & unverified sign-in, deferred founder alert.",
  );

  // TC-47-05: Click verification link -> user verified, sign-in succeeds, founder alert fires
  const verifyUrl = extractVerifyUrlFromCapturedEmails(validEmail);
  assert(
    verifyUrl,
    `Could not find verification URL in wrangler local email output.\nLogs:\n${wranglerLogs.join("")}`,
  );

  const verifyRes = await fetch(verifyUrl, {
    redirect: "manual",
    headers: { "User-Agent": BROWSER_UA, "CF-Connecting-IP": validIp },
  });
  assert(
    verifyRes.status === 302 || verifyRes.status === 200,
    `Expected 302/200 on verify-email, got ${verifyRes.status}`,
  );

  const verifiedLoginRes = await fetch(`${API_BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": validIp,
      Origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({ email: validEmail, password: validPassword }),
  });
  if (!verifiedLoginRes.ok) {
    throw new Error(
      `Expected sign-in to succeed after verification, got ${verifiedLoginRes.status}: ${await verifiedLoginRes.text()}`,
    );
  }

  // Wait up to 4s for post-verification waitUntil Slack alert
  const slackDeadline = Date.now() + 4000;
  while (receivedSlack.length === 0 && Date.now() < slackDeadline) {
    await new Promise((r) => setTimeout(r, 150));
  }
  assert(
    receivedSlack.length === 1 && receivedSlack[0]?.text?.includes(validEmail),
    `Expected post-verification founder Slack alert for ${validEmail}, got ${JSON.stringify(receivedSlack)}`,
  );
  console.log(
    "PASS TC-47-05: Email verification activated account, enabled sign-in, and delivered post-verification founder alert.",
  );

  // TC-47-06: Multi-window KV rate limiter (IP burst, Gmail alias canonicalization & resend cooldown)
  const rlIp = testIp(42);
  for (let i = 1; i <= 3; i += 1) {
    const r = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": BROWSER_UA,
        "CF-Connecting-IP": rlIp,
        Origin: "http://127.0.0.1:5173",
      },
      body: JSON.stringify({
        name: `Burst User ${i}`,
        email: `burst.${ts}.${i}@company-test.example`,
        password: validPassword,
      }),
    });
    assert(r.status !== 429, `Attempt ${i} should not be rate-limited yet, got ${r.status}`);
  }
  const rlBlockedRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": rlIp,
      Origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({
      name: "Burst User 4",
      email: `burst.${ts}.4@company-test.example`,
      password: validPassword,
    }),
  });
  assert(
    rlBlockedRes.status === 429,
    `Expected 429 on 4th IP signup attempt, got ${rlBlockedRes.status}`,
  );
  assert(Number(rlBlockedRes.headers.get("retry-after")) > 0, "Expected Retry-After header on 429");
  assert(
    rlBlockedRes.headers.get("x-ratelimit-remaining") === "0",
    "Expected X-RateLimit-Remaining: 0",
  );

  // Test Gmail +alias / dot canonicalization across distinct IPs
  const aliasEmails = [
    `alias.test.${ts}+1@gmail.com`,
    `aliastest${ts}+2@gmail.com`,
    `a.l.i.a.s.t.e.s.t.${ts}+3@googlemail.com`,
    `aliastest${ts}+4@gmail.com`,
  ];
  for (let i = 0; i < 4; i += 1) {
    const r = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": BROWSER_UA,
        "CF-Connecting-IP": testIp(60 + i),
        Origin: "http://127.0.0.1:5173",
      },
      body: JSON.stringify({
        name: `Alias User ${i}`,
        email: aliasEmails[i],
        password: validPassword,
      }),
    });
    if (i < 3) {
      assert(
        r.status !== 429,
        `Alias attempt ${i + 1} should not be rate-limited, got ${r.status}`,
      );
    } else {
      assert(
        r.status === 429,
        `Expected 429 on 4th canonicalized Gmail alias signup across IPs, got ${r.status}`,
      );
    }
  }

  // Test 60s resend verification email cooldown
  const resendIp = testIp(88);
  const resend1 = await fetch(`${API_BASE}/api/auth/send-verification-email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": resendIp,
      Origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({ email: `cooldown.${ts}@company-test.example` }),
  });
  assert(resend1.status !== 429, `First resend should not be rate-limited, got ${resend1.status}`);
  const resend2 = await fetch(`${API_BASE}/api/auth/send-verification-email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": BROWSER_UA,
      "CF-Connecting-IP": resendIp,
      Origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({ email: `cooldown.${ts}@company-test.example` }),
  });
  assert(
    resend2.status === 429,
    `Second immediate resend should hit 60s cooldown (429), got ${resend2.status}`,
  );
  console.log(
    "PASS TC-47-06: Multi-window atomic D1 rate limiter (IP burst, Gmail alias canonicalization, resend cooldown) verified.",
  );

  // TC-47-08: Concurrent parallel-burst & atomic single-use challenge replay race tests
  const raceReplayIp = testIp(110);
  const raceChallenge = await getChallenge(raceReplayIp);
  await new Promise((r) => setTimeout(r, 760));

  const parallelReplayResponses = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      fetch(`${API_BASE}/api/auth/sign-up/email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
          "CF-Connecting-IP": raceReplayIp,
          Origin: "http://127.0.0.1:5173",
          "X-TrackerDo-Signup-Challenge": raceChallenge.token,
          "X-TrackerDo-Signup-Nonce": raceChallenge.nonce,
        },
        body: JSON.stringify({
          name: `Race Replay ${i}`,
          email: `race.replay.${ts}.${i}@company-test.example`,
          password: validPassword,
          callbackURL: "http://127.0.0.1:5173/verify-email?verified=1",
        }),
      }),
    ),
  );
  const replayStatuses = parallelReplayResponses.map((r) => r.status);
  const replaySuccessCount = replayStatuses.filter((s) => s === 200).length;
  const replayRejectedCount = replayStatuses.filter((s) => s === 403 || s === 429).length;
  assert(
    replaySuccessCount === 1 && replayRejectedCount === 5,
    `Expected exactly 1 success (200) and 5 atomic rejections (403/429) for 6 parallel shared-challenge signups, got statuses: ${JSON.stringify(replayStatuses)}`,
  );

  const raceBurstIp = testIp(120);
  const parallelBurstResponses = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      fetch(`${API_BASE}/api/auth/sign-up/email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": BROWSER_UA,
          "CF-Connecting-IP": raceBurstIp,
          Origin: "http://127.0.0.1:5173",
        },
        body: JSON.stringify({
          name: `Race Burst ${i}`,
          email: `race.burst.${ts}.${i}@company-test.example`,
          password: validPassword,
        }),
      }),
    ),
  );
  const burstStatuses = parallelBurstResponses.map((r) => r.status);
  const burstPassedRateLimit = burstStatuses.filter((s) => s !== 429).length;
  const burstRateLimited = burstStatuses.filter((s) => s === 429).length;
  assert(
    burstPassedRateLimit <= 3 && burstPassedRateLimit >= 1 && burstRateLimited >= 5,
    `Expected at most 3 requests to pass rate limit and at least 5 to get 429 in 8 parallel burst requests, got statuses: ${JSON.stringify(burstStatuses)}`,
  );
  console.log(
    `PASS TC-47-08: Concurrent parallel replay (${JSON.stringify(replayStatuses)}) & parallel IP burst (${JSON.stringify(burstStatuses)}) atomically enforced via D1 + Edge Rate Limits.`,
  );
} finally {
  if (process.platform === "win32" && wrangler.pid) {
    try {
      execFileSync("taskkill", ["/PID", String(wrangler.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // already exited
    }
  } else {
    wrangler.kill();
  }
  server.close();
}
process.exit(0);
