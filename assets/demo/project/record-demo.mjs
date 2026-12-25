#!/usr/bin/env node
/**
 * Scripted TrackerDo Product Demo Recorder (100% synthetic data, zero private work).
 *
 * Produces:
 *   - assets/demo/trackerdo-demo.mp4 (H.264 yuv420p + faststart, 1280x808)
 *   - assets/demo/project/timings.json
 *   - assets/demo/project/verify-*.png (frame checks for visual QA)
 *
 * Requires local API (:8787) and Web (:5173) running, plus playwright-core & ffmpeg-static.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const TOOLS_DIR = process.env.DEMO_TOOLS_DIR || path.join(process.cwd(), "demo-tools");

const { chromium } = require(path.join(TOOLS_DIR, "node_modules", "playwright-core"));
const ffmpegPath = require(path.join(TOOLS_DIR, "node_modules", "ffmpeg-static"));

const API_BASE = "http://127.0.0.1:8787";
const WEB_BASE = "http://127.0.0.1:5173";
const CHROME_PATH = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "assets", "demo");
const PROJECT_DIR = path.join(OUT_DIR, "project");
const RAW_DIR = path.join(PROJECT_DIR, "raw");
const FINAL_MP4 = path.join(OUT_DIR, "trackerdo-demo.mp4");

fs.mkdirSync(RAW_DIR, { recursive: true });

function isoDaysAgo(daysAgo) {
  const d = new Date(Date.now() - daysAgo * 86400 * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function apiJson(cookie, method, urlPath, body) {
  const res = await fetch(`${API_BASE}${urlPath}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: WEB_BASE,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${urlPath} failed (${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

async function seedSyntheticWorkspace() {
  const ts = Date.now();
  const tag = String(ts).slice(-3);
  const email = `alex.rivera.${tag}@acme-labs.dev`;
  const password = `DemoPass!${ts}`;

  const signupRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_BASE },
    body: JSON.stringify({ name: "Alex Rivera", email, password }),
  });
  const signupText = await signupRes.text();
  if (!signupRes.ok) {
    throw new Error(`Signup failed (${signupRes.status}): ${signupText}`);
  }
  const setCookies = signupRes.headers.getSetCookie?.() ?? [];
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");

  // Create a second synthetic Project Board ("Client Portal") to showcase multi-project isolation
  await apiJson(cookie, "POST", "/api/v1/projects", {
    name: "Client Portal",
    description: "Isolated freelance client deliverables, PRs, and billable timesheets.",
    kind: "freelance",
    color: "#0091ff",
    communicationProfile: "client_update",
  }).catch(() => {});

  // Seed 6 days of realistic synthetic worklogs (all 100% fictional open-source / SaaS tasks)
  const dailySeed = [
    {
      daysAgo: 5,
      hours: 7.5,
      mood: "good",
      md: "### Shipped\n- Implemented cursor-paginated invoice export endpoint (`API-198`)\n- Added retry guard on webhook dispatcher and verified idempotency\n- Reviewed 2 frontend layout PRs for mobile drawer responsiveness",
      next: "Start OAuth PKCE refresh rotation and write integration tests.",
    },
    {
      daysAgo: 4,
      hours: 8.0,
      mood: "energized",
      md: "### Shipped\n- Built OAuth 2.1 PKCE refresh token rotation (`API-201`)\n- Fixed dark-mode focus contrast across modal dialogs (`UI-405`)\n- Paired on Q1 API rate-limit architecture",
      next: "Tackle mobile checkout spacing regression and invoice PDF totals.",
    },
    {
      daysAgo: 3,
      hours: 4.0,
      mood: "steady",
      leaveDuration: "half",
      leaveKind: "casual",
      md: "### Shipped\n- Investigated checkout sticky-bar clipping on iOS Safari (`UI-412`)\n- Logged afternoon half-day casual leave",
      next: "Merge UI-412 fix and review API-204 billing webhook handler.",
    },
    {
      daysAgo: 2,
      hours: 8.5,
      mood: "energized",
      md: "### Shipped\n- Merged mobile checkout spacing fix (`UI-412`, PR #412)\n- Completed multi-currency tax rounding fix on invoice exports (`BILL-118`)\n- Ran 2x 50m deep focus sprints with zero context switches",
      next: "Dispatch API-204 idempotency test suite and review verification screenshots.",
    },
    {
      daysAgo: 1,
      hours: 7.5,
      mood: "good",
      md: "### Shipped\n- Shipped Stripe/Polar webhook signature verification & `webhook-id` dedup (`API-204`)\n- Updated remote MCP OAuth metadata discovery and verified Claude Code connection\n- Exported client timesheet `.xlsx` for sprint review",
      next: "Verify API-204 end-to-end screenshots, polish onboarding checklist, and post weekly standup to #engineering.",
    },
    {
      daysAgo: 0,
      hours: 7.5,
      mood: "energized",
      md: "### Shipped Today\n- [x] Verified `API-204` webhook idempotency and subscription lifecycle sync\n- [x] Merged `UI-412` mobile viewport spacing fix (PR #412)\n- [x] Published `com.trackerdo/mcp` remote OAuth 2.1 MCP server\n- [ ] Share weekly standup summary in `#engineering`",
      next: "Review client portal Q1 roadmap and ship CSV summary totals row.",
    },
  ];

  const mdToTiptap = (md) => {
    const content = [];
    for (const rawLine of md.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("### ")) {
        content.push({
          type: "heading",
          attrs: { level: 3 },
          content: [{ type: "text", text: line.slice(4) }],
        });
      } else if (line.startsWith("- [x] ") || line.startsWith("- [ ] ")) {
        const checked = line.startsWith("- [x] ");
        content.push({
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked },
              content: [{ type: "paragraph", content: [{ type: "text", text: line.slice(6) }] }],
            },
          ],
        });
      } else if (line.startsWith("- ")) {
        content.push({
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [{ type: "text", text: line.slice(2) }] }],
            },
          ],
        });
      } else {
        content.push({ type: "paragraph", content: [{ type: "text", text: line }] });
      }
    }
    return JSON.stringify({ type: "doc", content });
  };

  for (const entry of dailySeed) {
    const date = isoDaysAgo(entry.daysAgo);
    const cleanText = entry.md
      .replace(/^- \[x\] /gm, "✓ ")
      .replace(/^- \[ \] /gm, "○ ")
      .replace(/[#`*]/g, "");
    await apiJson(cookie, "PUT", `/api/v1/worklogs/${date}`, {
      contentJson: mdToTiptap(entry.md),
      contentMarkdown: entry.md,
      contentText: cleanText,
      hoursLogged: entry.hours,
      mood: entry.mood,
      leaveDuration: entry.leaveDuration ?? "none",
      leaveKind: entry.leaveKind ?? "casual",
      privateNextNote: entry.next,
    });
  }

  // Seed realistic synthetic tasks across all 4 Kanban columns
  const taskSpecs = [
    {
      title: "API-204: Webhook idempotency & subscription lifecycle sync",
      status: "in_progress",
      priority: "urgent",
      description:
        "Verify Standard Webhooks signatures on raw request body, deduplicate by `webhook-id` header, and sync active/canceled/revoked state into D1.",
      comment:
        "Verified `order.paid` and `subscription.revoked` end-to-end. Ready to send final update in `#engineering`.",
    },
    {
      title: "UI-412: Fix mobile bottom sheet padding on iOS Safari",
      status: "done",
      priority: "high",
      description:
        "Ensure safe-area inset padding keeps action buttons clear of the iOS home indicator across 390x844 viewports.",
      comment: "Merged in PR #412 with visual verification screenshots attached.",
    },
    {
      title: "BILL-118: Multi-currency rounding on monthly .xlsx timesheets",
      status: "in_review",
      priority: "high",
      description:
        "Ensure subtotal and leave-adjusted billable hours match client invoice sheets down to 2 decimal places.",
      comment: "Awaiting final review from Maya before tagging v1.2.",
    },
    {
      title: "OPS-119: Add 30-day TTL cleanup cron for session screenshots",
      status: "todo",
      priority: "medium",
      description:
        "Sweep expired verification screenshots on every scheduled worker tick and return 410 Gone on stale URLs.",
    },
    {
      title: "MTG-1225: Prep Q1 architecture recap from weekly product sync",
      status: "todo",
      priority: "medium",
      description:
        "Action item extracted from Weekly Product Sync: summarize API latency benchmarks and MCP adoption metrics.",
    },
  ];

  const createdTasks = [];
  for (const spec of taskSpecs) {
    const task = await apiJson(cookie, "POST", "/api/v1/tasks", {
      title: spec.title,
      status: spec.status,
      priority: spec.priority,
      description: spec.description,
    });
    createdTasks.push(task);
    if (spec.comment && task?.id) {
      await apiJson(cookie, "POST", `/api/v1/tasks/${task.id}/comments`, {
        contentJson: mdToTiptap(spec.comment),
        contentMarkdown: spec.comment,
        contentText: spec.comment.replace(/`/g, ""),
      });
    }
  }

  // Link top 2 tasks to today's worklog
  const today = isoDaysAgo(0);
  for (const t of createdTasks.slice(0, 2)) {
    if (t?.id) {
      await apiJson(cookie, "POST", `/api/v1/tasks/worklogs/${today}/links`, {
        taskId: t.id,
        hoursSpent: 3.5,
      });
    }
  }

  return { email, password, cookie, tasks: createdTasks };
}

async function renderCardPng(browser, html, width, height, outPath) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: "load" });
  await page.waitForTimeout(150);
  await page.screenshot({ path: outPath });
  await page.close();
}

function getLogoDataUri() {
  const svg = fs.readFileSync(path.join(ROOT, "assets", "brand", "trackerdo-logo.svg"), "utf8");
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

async function renderBrandedAssets(browser) {
  const logoUri = getLogoDataUri();

  // 1. Browser chrome bar (1280x48) showing app.trackerdo.com (zero localhost!)
  const chromePath = path.join(RAW_DIR, "browser-chrome.png");
  await renderCardPng(
    browser,
    `<!doctype html><html><body style="margin:0;width:1280px;height:48px;background:#f3f4f6;border-bottom:1px solid #e2e5ec;display:flex;align-items:center;padding:0 18px;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;">
      <div style="display:flex;gap:8px;align-items:center;">
        <span style="width:12px;height:12px;border-radius:999px;background:#ff5f56;display:inline-block;"></span>
        <span style="width:12px;height:12px;border-radius:999px;background:#ffbd2e;display:inline-block;"></span>
        <span style="width:12px;height:12px;border-radius:999px;background:#27c93f;display:inline-block;"></span>
      </div>
      <div style="margin:0 auto;width:440px;height:30px;background:#ffffff;border:1px solid #e2e5ec;border-radius:8px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:12.5px;color:#374151;font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,0.03);">
        <span style="width:7px;height:7px;border-radius:999px;background:#10b981;display:inline-block;"></span>
        <span>app.trackerdo.com</span>
      </div>
      <div style="width:52px;"></div>
    </body></html>`,
    1280,
    48,
    chromePath,
  );

  // 2. Intro title card (1280x808)
  const introPath = path.join(RAW_DIR, "intro-card.png");
  await renderCardPng(
    browser,
    `<!doctype html><html><body style="margin:0;width:1280px;height:808px;background:radial-gradient(circle at 50% 25%, #f5f3ff 0%, #f8f9fb 52%, #ffffff 100%);display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;color:#090c1d;text-align:center;padding:48px;box-sizing:border-box;">
      <div style="display:inline-flex;align-items:center;gap:14px;padding:12px 22px;border-radius:999px;background:#ffffff;border:1px solid rgba(102,71,240,0.18);box-shadow:0 8px 30px rgba(9,12,29,0.06);margin-bottom:28px;">
        <img src="${logoUri}" width="34" height="34" />
        <span style="font-size:24px;font-weight:800;letter-spacing:-0.03em;color:#090c1d;">Tracker<span style="color:#6647f0;">Do</span></span>
      </div>
      <h1 style="margin:0;font-size:56px;line-height:1.08;font-weight:800;letter-spacing:-0.04em;max-width:920px;color:#090c1d;">
        Remember everything you shipped.<br/>Draft standups in two minutes.
      </h1>
      <div style="width:88px;height:4px;border-radius:999px;background:linear-gradient(90deg,#6647f0,#0091ff,#10b981);margin:28px 0;"></div>
      <p style="margin:0;font-size:22px;color:#525866;max-width:760px;line-height:1.5;font-weight:500;">
        Daily worklogs, synced Kanban tasks, AI Brain, coding agents &amp; Remote MCP — built for engineers.
      </p>
      <div style="margin-top:34px;display:inline-flex;gap:12px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;font-weight:700;color:#6647f0;letter-spacing:0.06em;text-transform:uppercase;">
        <span style="background:#f3f0ff;padding:8px 16px;border-radius:999px;">14 DAYS FREE</span>
        <span style="background:#ecfdf5;color:#059669;padding:8px 16px;border-radius:999px;">TRACKERDO.COM</span>
      </div>
    </body></html>`,
    1280,
    808,
    introPath,
  );

  // 3. Outro CTA card (1280x808)
  const outroPath = path.join(RAW_DIR, "outro-card.png");
  await renderCardPng(
    browser,
    `<!doctype html><html><body style="margin:0;width:1280px;height:808px;background:radial-gradient(circle at 50% 20%, #171530 0%, #0b0d14 70%);display:flex;flex-direction:column;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif;color:#ffffff;text-align:center;padding:48px;box-sizing:border-box;">
      <div style="display:inline-flex;align-items:center;gap:14px;margin-bottom:24px;">
        <img src="${logoUri}" width="44" height="44" />
        <span style="font-size:32px;font-weight:800;letter-spacing:-0.03em;">Tracker<span style="color:#a78bfa;">Do</span></span>
      </div>
      <h2 style="margin:0;font-size:50px;line-height:1.1;font-weight:800;letter-spacing:-0.035em;max-width:860px;">
        Start your 14-day free trial today.
      </h2>
      <p style="margin:18px 0 0;font-size:21px;color:rgba(255,255,255,0.75);max-width:720px;line-height:1.5;">
        No credit card required · Then $10/month (or $96/year) · Export your worklogs anytime.
      </p>
      <div style="margin-top:32px;display:inline-flex;align-items:center;gap:12px;padding:14px 28px;border-radius:12px;background:#ffffff;color:#090c1d;font-size:20px;font-weight:800;letter-spacing:-0.02em;">
        <span>trackerdo.com</span>
      </div>
      <div style="margin-top:26px;padding:12px 20px;border-radius:10px;background:rgba(255,255,255,0.07);border:1px solid rgba(255,255,255,0.14);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:14px;color:#6ee7b7;">
        claude mcp add --transport http trackerdo https://mcp.trackerdo.com/mcp
      </div>
    </body></html>`,
    1280,
    808,
    outroPath,
  );

  return { chromePath, introPath, outroPath };
}

const OVERLAY_INIT_SCRIPT = `
(() => {
  if (window.__TD_DEMO_OVERLAY__) return;
  window.__TD_DEMO_OVERLAY__ = true;

  function ensureOverlay() {
    if (!document.body) return;
    if (!document.getElementById("td-demo-cursor")) {
      const cursor = document.createElement("div");
      cursor.id = "td-demo-cursor";
      cursor.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M4 3L19 11.5L12.2 13.4L9.4 20L4 3Z" fill="#090c1d" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/></svg>';
      Object.assign(cursor.style, {
        position: "fixed",
        left: "640px",
        top: "380px",
        zIndex: "2147483647",
        pointerEvents: "none",
        transition: "left 460ms cubic-bezier(0.22,1,0.36,1), top 460ms cubic-bezier(0.22,1,0.36,1)",
        filter: "drop-shadow(0 3px 6px rgba(0,0,0,0.28))",
      });
      document.body.appendChild(cursor);
    }
    if (!document.getElementById("td-demo-caption")) {
      const wrap = document.createElement("div");
      wrap.id = "td-demo-caption";
      Object.assign(wrap.style, {
        position: "fixed",
        left: "50%",
        bottom: "18px",
        transform: "translateX(-50%)",
        zIndex: "2147483646",
        pointerEvents: "none",
        display: "flex",
        alignItems: "center",
        gap: "12px",
        padding: "10px 18px",
        borderRadius: "999px",
        background: "rgba(9,12,29,0.92)",
        color: "#ffffff",
        border: "1px solid rgba(255,255,255,0.14)",
        boxShadow: "0 12px 32px rgba(9,12,29,0.28)",
        fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif",
        fontSize: "14.5px",
        fontWeight: "600",
        maxWidth: "920px",
        opacity: "0",
        transition: "opacity 220ms ease",
      });
      wrap.innerHTML = '<span id="td-demo-step" style="font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;font-weight:700;letter-spacing:0.06em;padding:4px 9px;border-radius:999px;background:#6647f0;color:#ffffff;white-space:nowrap;"></span><span id="td-demo-text" style="white-space:nowrap;"></span>';
      document.body.appendChild(wrap);
    }
  }

  window.__tdSetCaption = (stepLabel, text) => {
    ensureOverlay();
    const wrap = document.getElementById("td-demo-caption");
    const stepEl = document.getElementById("td-demo-step");
    const textEl = document.getElementById("td-demo-text");
    if (!wrap || !stepEl || !textEl) return;
    stepEl.textContent = stepLabel;
    textEl.textContent = text;
    wrap.style.opacity = text ? "1" : "0";
  };

  window.__tdMoveCursor = (x, y) => {
    ensureOverlay();
    const c = document.getElementById("td-demo-cursor");
    if (!c) return;
    c.style.left = Math.round(x) + "px";
    c.style.top = Math.round(y) + "px";
  };

  window.__tdRipple = (x, y) => {
    ensureOverlay();
    const r = document.createElement("div");
    Object.assign(r.style, {
      position: "fixed",
      left: Math.round(x - 16) + "px",
      top: Math.round(y - 16) + "px",
      width: "32px",
      height: "32px",
      borderRadius: "999px",
      border: "2.5px solid #6647f0",
      background: "rgba(102,71,240,0.18)",
      zIndex: "2147483645",
      pointerEvents: "none",
      transform: "scale(0.4)",
      opacity: "1",
      transition: "transform 360ms ease-out, opacity 360ms ease-out",
    });
    document.body.appendChild(r);
    requestAnimationFrame(() => {
      r.style.transform = "scale(1.6)";
      r.style.opacity = "0";
    });
    setTimeout(() => r.remove(), 420);
  };

  document.addEventListener("DOMContentLoaded", ensureOverlay);
})();
`;

async function clickWithCursor(page, locator) {
  await locator.waitFor({ state: "visible", timeout: 10000 });
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (box) {
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.evaluate(([cx, cy]) => window.__tdMoveCursor?.(cx, cy), [x, y]);
    await page.waitForTimeout(520);
    await page.evaluate(([cx, cy]) => window.__tdRipple?.(cx, cy), [x, y]);
    await page.waitForTimeout(140);
  }
  await locator.click();
}

async function main() {
  console.log("1. Seeding synthetic demo workspace...");
  const demo = await seedSyntheticWorkspace();
  console.log(
    `   Seeded synthetic user ${demo.email} (${demo.tasks.length} tasks, 6 daily worklogs)`,
  );

  const browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ["--disable-blink-features=AutomationControlled"],
  });

  try {
    console.log("2. Rendering branded intro, browser chrome & outro cards...");
    const { chromePath, introPath, outroPath } = await renderBrandedAssets(browser);

    console.log("3. Signing in & recording crisp 1280x760 walkthrough...");
    const context = await browser.newContext({
      viewport: { width: 1280, height: 760 },
      recordVideo: { dir: RAW_DIR, size: { width: 1280, height: 760 } },
      bypassCSP: true,
      ignoreHTTPSErrors: true,
    });
    await context.addInitScript(OVERLAY_INIT_SCRIPT);

    // Pre-set clean Light theme & dismiss onboarding clutter cleanly
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem("trackerdo-theme", "light");
      } catch {}
    });

    const page = await context.newPage();
    const recordStart = Date.now();
    const timings = [];

    // Programmatic sign-in inside the browser context so session cookies stick cleanly
    await page.goto(WEB_BASE, { waitUntil: "networkidle" });
    await page.evaluate(
      async ({ apiBase, email, password }) => {
        const res = await fetch(`${apiBase}/api/auth/sign-in/email`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        if (!res.ok) throw new Error(`Browser sign-in failed: ${res.status}`);
      },
      { apiBase: API_BASE, email: demo.email, password: demo.password },
    );

    await page.goto(`${WEB_BASE}/`, { waitUntil: "networkidle" });
    await page
      .getByText("Overview", { exact: false })
      .first()
      .waitFor({ state: "visible", timeout: 15000 });
    await page.waitForTimeout(500);

    // Put Mochi buddy to sleep and dismiss only the Getting Started card before recording starts,
    // keeping the "From Yesterday" carry-over banner visible and the bottom bar completely clear.
    const mochiToggle = page.getByRole("button", { name: "Put Mochi buddy to sleep" });
    if (await mochiToggle.isVisible().catch(() => false)) {
      await mochiToggle.click();
      await page.waitForTimeout(200);
    }
    const gettingStartedDismiss = page
      .locator("div, section")
      .filter({ hasText: "GETTING STARTED" })
      .getByRole("button", { name: /Dismiss/i })
      .first();
    if (await gettingStartedDismiss.isVisible().catch(() => false)) {
      await gettingStartedDismiss.click();
      await page.waitForTimeout(250);
    }
    await page.waitForTimeout(450);

    const showStep = async (stepNum, total, text, holdMs = 3200) => {
      const offsetMs = Date.now() - recordStart;
      timings.push({ step: stepNum, label: `STEP ${stepNum} / ${total}`, text, offsetMs });
      await page.evaluate(
        ([label, caption]) => window.__tdSetCaption?.(label, caption),
        [`STEP ${stepNum} / ${total}`, text],
      );
      if (holdMs > 0) await page.waitForTimeout(holdMs);
    };

    const TOTAL = 6;
    const qaPoints = {};
    const markQa = (key) => {
      qaPoints[key] = Date.now() - recordStart;
    };

    // STEP 1: Overview
    const firstVisibleOffsetMs = Date.now() - recordStart;
    await showStep(
      1,
      TOTAL,
      "Your daily pulse: logged hours, streak, carry-over notes & synced tasks in one overview.",
      2200,
    );
    markQa("overview");
    await page.waitForTimeout(1600);

    // STEP 2: Daily Worklog (All Boards Digest -> Default Board Rich Editor)
    const worklogNav = page.getByRole("button", { name: "Navigate to Daily Worklog" });
    await showStep(
      2,
      TOTAL,
      "Write rich Slack-style worklogs linked directly to tickets, PRs & tomorrow notes.",
      1400,
    );
    await clickWithCursor(page, worklogNav);
    await page.waitForURL("**/worklog**", { timeout: 10000 });
    await page.waitForTimeout(1100);

    // Open Default Board's full TipTap editor so viewers see rich worklog + linked tasks
    const editLogBtn = page.getByRole("button", { name: /Edit Log/i }).first();
    if (await editLogBtn.isVisible().catch(() => false)) {
      await clickWithCursor(page, editLogBtn);
      await page.waitForTimeout(1600);
    }
    markQa("worklog");
    await page.waitForTimeout(1600);

    // STEP 3: Kanban Tasks & Detail Drawer
    const tasksNav = page.getByRole("button", { name: "Navigate to Tasks" });
    await showStep(
      3,
      TOTAL,
      "Track synced GitHub, Jira & personal tasks on a Kanban board — click any card for full context.",
      1500,
    );
    await clickWithCursor(page, tasksNav);
    await page.waitForURL("**/tasks**", { timeout: 10000 });
    await page.waitForTimeout(1800);
    const apiTaskCard = page.getByText("API-204", { exact: false }).first();
    if (await apiTaskCard.isVisible().catch(() => false)) {
      await clickWithCursor(page, apiTaskCard);
      await page.waitForTimeout(1800);
      markQa("tasks");
      await page.waitForTimeout(1600);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);
    } else {
      markQa("tasks");
    }

    // STEP 4: AI Brain
    const brainNav = page.getByRole("button", { name: "Navigate to AI Brain" });
    await showStep(
      4,
      TOTAL,
      "Ask AI Brain across months of worklogs & tasks — every answer is date-cited.",
      1500,
    );
    await clickWithCursor(page, brainNav);
    await page.waitForURL("**/brain**", { timeout: 10000 });
    await page.waitForTimeout(1000);
    const brainInput = page.locator("main textarea, main input[type='text']").first();
    if (await brainInput.isVisible().catch(() => false)) {
      await clickWithCursor(page, brainInput);
      await brainInput.fill("What did I ship this week?");
      await page.waitForTimeout(450);
      const askBtn = page.locator("main").getByRole("button", { name: "Ask", exact: true });
      if (await askBtn.isVisible().catch(() => false)) {
        await clickWithCursor(page, askBtn);
      } else {
        await page.keyboard.press("Enter");
      }
      // Wait for the live AI Brain response to finish rendering, then hold so viewers can read it
      await page
        .getByText("Thinking...")
        .first()
        .waitFor({ state: "visible", timeout: 3000 })
        .catch(() => {});
      await page
        .getByText("Thinking...")
        .first()
        .waitFor({ state: "hidden", timeout: 15000 })
        .catch(() => {});
      await page.waitForTimeout(1600);
      markQa("brain");
      await page.waitForTimeout(2400);
    } else {
      markQa("brain");
      await page.waitForTimeout(2200);
    }

    // STEP 5: Analytics & 1-Click Excel Export
    const analyticsNav = page.getByRole("button", { name: "Navigate to Analytics" });
    await showStep(
      5,
      TOTAL,
      "Track monthly hours & leave trends and export clean CSV or Excel (.xlsx) timesheets.",
      1600,
    );
    await clickWithCursor(page, analyticsNav);
    await page.waitForURL("**/analytics**", { timeout: 10000 });
    await page.waitForTimeout(1800);
    markQa("analytics");
    await page.waitForTimeout(1600);

    // STEP 6: Integrations, Remote MCP & Billing
    const integrationsNav = page.getByRole("button", { name: "Navigate to Integrations" });
    await showStep(
      6,
      TOTAL,
      "Connect GitHub, Jira, Slack, Devin, T3 Code & Remote MCP — free for 14 days, then $10/mo.",
      1600,
    );
    await clickWithCursor(page, integrationsNav);
    await page.waitForURL("**/integrations**", { timeout: 10000 });
    await page.waitForTimeout(1600);
    markQa("integrations");
    await page.waitForTimeout(1200);

    const billingNav = page.getByRole("button", { name: "Navigate to Billing" });
    if (await billingNav.isVisible().catch(() => false)) {
      await clickWithCursor(page, billingNav);
      await page.waitForURL("**/billing**", { timeout: 10000 });
      await page.waitForTimeout(1600);
      markQa("billing");
      await page.waitForTimeout(1400);
    }

    const totalRecordMs = Date.now() - recordStart;
    const video = page.video();
    await context.close();
    const rawWebm = await video.path();

    fs.writeFileSync(
      path.join(PROJECT_DIR, "timings.json"),
      JSON.stringify({ firstVisibleOffsetMs, totalRecordMs, qaPoints, timings }, null, 2),
      "utf8",
    );

    console.log("4. Encoding final 1280x808 H.264 MP4 with Intro + Chrome + Outro...");
    const trimMs = Math.max(0, firstVisibleOffsetMs - 250);
    const trimSec = (trimMs / 1000).toFixed(3);
    const introDur = 2.8;
    const outroDur = 3.4;
    const introMp4 = path.join(RAW_DIR, "01-intro.mp4");
    const mainMp4 = path.join(RAW_DIR, "02-main.mp4");
    const outroMp4 = path.join(RAW_DIR, "03-outro.mp4");
    const concatList = path.join(RAW_DIR, "concat.txt");

    // Intro clip (2.8s)
    execFileSync(
      ffmpegPath,
      [
        "-y",
        "-loop",
        "1",
        "-t",
        String(introDur),
        "-i",
        introPath,
        "-vf",
        "fade=t=in:st=0:d=0.35,fade=t=out:st=2.45:d=0.35,format=yuv420p",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        introMp4,
      ],
      { stdio: "pipe" },
    );

    // Main walkthrough clip stacked under fake app.trackerdo.com browser chrome
    execFileSync(
      ffmpegPath,
      [
        "-y",
        "-ss",
        trimSec,
        "-i",
        rawWebm,
        "-i",
        chromePath,
        "-filter_complex",
        "[1:v][0:v]vstack=inputs=2,fade=t=in:st=0:d=0.3,format=yuv420p",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-crf",
        "21",
        "-pix_fmt",
        "yuv420p",
        mainMp4,
      ],
      { stdio: "pipe" },
    );

    // Outro clip (3.4s)
    execFileSync(
      ffmpegPath,
      [
        "-y",
        "-loop",
        "1",
        "-t",
        String(outroDur),
        "-i",
        outroPath,
        "-vf",
        "fade=t=in:st=0:d=0.35,fade=t=out:st=3.05:d=0.35,format=yuv420p",
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        outroMp4,
      ],
      { stdio: "pipe" },
    );

    fs.writeFileSync(
      concatList,
      `${[introMp4, mainMp4, outroMp4].map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n")}\n`,
      "utf8",
    );

    const silentMp4 = path.join(RAW_DIR, "04-silent.mp4");
    const soundtrackWav = path.join(RAW_DIR, "soundtrack.wav");

    execFileSync(
      ffmpegPath,
      [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concatList,
        "-c:v",
        "libx264",
        "-crf",
        "21",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        silentMp4,
      ],
      { stdio: "pipe" },
    );

    const totalFinalSec = introDur + Math.max(0, totalRecordMs - trimMs) / 1000 + outroDur;
    console.log("5. Generating royalty-free ambient soundtrack & muxing stereo AAC audio...");
    execFileSync(
      process.execPath,
      [
        path.join(PROJECT_DIR, "generate-music.mjs"),
        String(Math.ceil(totalFinalSec) + 1),
        soundtrackWav,
      ],
      { stdio: "inherit" },
    );

    execFileSync(
      ffmpegPath,
      [
        "-y",
        "-i",
        silentMp4,
        "-i",
        soundtrackWav,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-af",
        "highpass=f=35,lowpass=f=8500,volume=0.82",
        "-shortest",
        "-movflags",
        "+faststart",
        FINAL_MP4,
      ],
      { stdio: "pipe" },
    );

    // Extract QA verification frames dynamically from each scene
    const toFinalSec = (ms) => (introDur + Math.max(0, ms - trimMs) / 1000).toFixed(2);
    const qaFrames = [
      ["verify-01-intro.png", "1.20"],
      ["verify-02-overview.png", toFinalSec(qaPoints.overview ?? firstVisibleOffsetMs + 2000)],
      ["verify-03-worklog.png", toFinalSec(qaPoints.worklog ?? firstVisibleOffsetMs + 8000)],
      ["verify-04-tasks.png", toFinalSec(qaPoints.tasks ?? firstVisibleOffsetMs + 16000)],
      ["verify-05-brain.png", toFinalSec(qaPoints.brain ?? firstVisibleOffsetMs + 24000)],
      ["verify-06-analytics.png", toFinalSec(qaPoints.analytics ?? firstVisibleOffsetMs + 30000)],
      [
        "verify-07-integrations.png",
        toFinalSec(qaPoints.integrations ?? firstVisibleOffsetMs + 35000),
      ],
      ["verify-08-billing.png", toFinalSec(qaPoints.billing ?? firstVisibleOffsetMs + 40000)],
      ["verify-09-outro.png", Math.max(1, totalFinalSec - 1.5).toFixed(2)],
    ];
    for (const [name, sec] of qaFrames) {
      execFileSync(
        ffmpegPath,
        ["-y", "-ss", sec, "-i", FINAL_MP4, "-frames:v", "1", path.join(PROJECT_DIR, name)],
        { stdio: "pipe" },
      );
    }

    const stat = fs.statSync(FINAL_MP4);
    console.log(
      `DONE! Exported ${FINAL_MP4} (${(stat.size / (1024 * 1024)).toFixed(2)} MB, ~${totalFinalSec.toFixed(1)}s)`,
    );
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
