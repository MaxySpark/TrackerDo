#!/usr/bin/env node
/**
 * Local Terminal E2E for Founder Signup Alerts (Email + Slack Incoming Webhook).
 * Starts a local mock Slack webhook receiver, launches wrangler dev with
 * FOUNDER_NOTIFY_SLACK_WEBHOOK_URL pointing to the mock receiver, signs up a new
 * user via Better Auth, and verifies the Block Kit payload arrives cleanly.
 */
import { execFileSync, spawn } from "node:child_process";
import http from "node:http";

const MOCK_PORT = 9944;
const API_PORT = 8794;
const API_BASE = `http://127.0.0.1:${API_PORT}`;

const received = [];
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    try {
      received.push(JSON.parse(raw));
    } catch {
      received.push({ raw });
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
  });
});

await new Promise((resolve) => server.listen(MOCK_PORT, "127.0.0.1", resolve));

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
        `FOUNDER_NOTIFY_SLACK_WEBHOOK_URL:http://127.0.0.1:${MOCK_PORT}/slack`,
      ]
    : [
        "wrangler",
        "dev",
        "--port",
        String(API_PORT),
        "--ip",
        "127.0.0.1",
        "--var",
        `FOUNDER_NOTIFY_SLACK_WEBHOOK_URL:http://127.0.0.1:${MOCK_PORT}/slack`,
      ],
  {
    cwd: "apps/api",
    stdio: ["ignore", "pipe", "pipe"],
  },
);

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
  throw new Error("Local wrangler dev API did not become ready in 30s");
}

try {
  await waitForApi();
  const ts = Date.now();
  const email = `signup.alert.e2e.${ts}@example.com`;
  const signupRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://127.0.0.1:5173",
    },
    body: JSON.stringify({
      name: "Jordan Alert Test",
      email,
      password: `TestPass!${ts}`,
    }),
  });

  if (!signupRes.ok) {
    throw new Error(`Signup failed (${signupRes.status}): ${await signupRes.text()}`);
  }

  // Wait up to 5s for waitUntil Slack webhook delivery
  const deadline = Date.now() + 5000;
  while (received.length === 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 150));
  }

  if (received.length !== 1) {
    throw new Error(`Expected 1 Slack webhook payload, received ${received.length}`);
  }

  const payload = received[0];
  const serialized = JSON.stringify(payload);
  if (!payload.text?.includes(email)) {
    throw new Error(`Slack fallback text missing email: ${payload.text}`);
  }
  if (!Array.isArray(payload.blocks) || payload.blocks.length < 3) {
    throw new Error(`Expected 3 Block Kit blocks, got ${payload.blocks?.length}`);
  }
  if (!serialized.includes("Jordan Alert Test") || !serialized.includes("Total Users")) {
    throw new Error(`Missing expected fields in Slack Block Kit payload: ${serialized}`);
  }

  console.log("PASS TC-46-01: Better Auth signup succeeded without blocking on alerts.");
  console.log(`PASS TC-46-02: Slack Block Kit alert received -> "${payload.text}"`);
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
