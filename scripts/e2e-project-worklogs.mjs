#!/usr/bin/env node
/**
 * Local Terminal E2E for Per-Project Daily Worklogs, Isolated AI Standup Drafts & Combined Dashboard.
 *
 * Usage: node scripts/e2e-project-worklogs.mjs [apiBaseUrl]
 */
const BASE = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

class SessionClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  captureCookies(res) {
    const raw =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : res.headers.get("set-cookie")
          ? [res.headers.get("set-cookie")]
          : [];
    for (const entry of raw) {
      const pair = entry.split(";")[0];
      const idx = pair.indexOf("=");
      if (idx > 0) {
        this.cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
      }
    }
  }

  cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  async req(path, opts = {}) {
    const headers = {
      origin: "http://localhost:5173",
      ...(opts.headers || {}),
    };
    if (this.cookies.size > 0) headers.cookie = this.cookieHeader();
    if (opts.body !== undefined && !headers["content-type"]) {
      headers["content-type"] = "application/json";
    }
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: opts.method || "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    this.captureCookies(res);
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, ok: res.ok, json, text };
  }
}

async function run() {
  const client = new SessionClient(BASE);
  const stamp = Date.now();
  const email = `e2e-proj-worklogs-${stamp}@trackerdo.local`;
  const password = "TrackerDoE2E!2026";
  const today = "2026-12-23";
  const yesterday = "2026-12-22";

  console.log(`Testing against ${BASE} with ${email}`);

  // 1. Sign up fresh user
  const signup = await client.req("/api/auth/sign-up/email", {
    method: "POST",
    body: { name: "E2E Worklog Tester", email, password },
  });
  assert(signup.ok, `Sign-up failed: ${signup.status} ${signup.text}`);

  // 2. Fetch Default Board + create a second board (Hobby Lab)
  const listProj = await client.req("/api/v1/projects");
  assert(
    listProj.ok && Array.isArray(listProj.json) && listProj.json.length >= 1,
    "Expected Default Board",
  );
  const defaultBoard = listProj.json.find((p) => p.isDefault) || listProj.json[0];

  const createHobby = await client.req("/api/v1/projects", {
    method: "POST",
    body: {
      name: "Hobby Lab",
      kind: "hobby",
      color: "#10b981",
      communicationProfile: "devlog",
      aiBrief: "Weekend Rust & hardware side project.",
    },
  });
  assert(createHobby.ok, `Create Hobby Lab failed: ${createHobby.status} ${createHobby.text}`);
  const hobbyBoard = createHobby.json?.project ?? createHobby.json;
  assert(
    hobbyBoard?.id && hobbyBoard.id !== defaultBoard.id,
    `Expected distinct Hobby board ID, got: ${createHobby.text}`,
  );
  console.log("PASS TC-28-01: Boards ready:", defaultBoard.name, "+", hobbyBoard.name);

  // 3. Create one task on Default Board (Office) and one task on Hobby Lab
  const officeTaskRes = await client.req("/api/v1/tasks", {
    method: "POST",
    body: {
      title: "OFFICE_UNIQUE_SHIP_PAYMENTS_V2",
      status: "in_progress",
      projectId: defaultBoard.id,
    },
  });
  assert(officeTaskRes.ok, `Create office task failed: ${officeTaskRes.text}`);
  const officeTask = officeTaskRes.json;

  const hobbyTaskRes = await client.req("/api/v1/tasks", {
    method: "POST",
    body: {
      title: "HOBBY_UNIQUE_ESP32_FIRMWARE",
      status: "in_progress",
      projectId: hobbyBoard.id,
    },
  });
  assert(hobbyTaskRes.ok, `Create hobby task failed: ${hobbyTaskRes.text}`);
  const hobbyTask = hobbyTaskRes.json;

  // 4. Write separate carry-over notes for yesterday on each board
  const yOffice = await client.req(`/api/v1/worklogs/${yesterday}`, {
    method: "PUT",
    body: {
      projectId: defaultBoard.id,
      contentJson: "{}",
      contentMarkdown: "- OFFICE_YESTERDAY_DEPLOY_STAGING",
      contentText: "OFFICE_YESTERDAY_DEPLOY_STAGING",
      hoursLogged: 7,
      privateNextNote: "OFFICE_CARRYOVER_TOKEN",
    },
  });
  assert(yOffice.ok, `Yesterday office worklog failed: ${yOffice.text}`);

  const yHobby = await client.req(`/api/v1/worklogs/${yesterday}`, {
    method: "PUT",
    body: {
      projectId: hobbyBoard.id,
      contentJson: "{}",
      contentMarkdown: "- HOBBY_YESTERDAY_SOLDER_SENSOR",
      contentText: "HOBBY_YESTERDAY_SOLDER_SENSOR",
      hoursLogged: 1.5,
      privateNextNote: "HOBBY_CARRYOVER_TOKEN",
    },
  });
  assert(yHobby.ok, `Yesterday hobby worklog failed: ${yHobby.text}`);

  // 5. Write separate worklogs on the SAME date (today) for both boards
  const tOffice = await client.req(`/api/v1/worklogs/${today}`, {
    method: "PUT",
    body: {
      projectId: defaultBoard.id,
      contentJson: "{}",
      contentMarkdown: "- OFFICE_TODAY_STRIPE_WEBHOOK",
      contentText: "OFFICE_TODAY_STRIPE_WEBHOOK",
      hoursLogged: 6,
      mood: "good",
    },
  });
  assert(tOffice.ok, `Today office worklog failed: ${tOffice.text}`);
  assert(
    tOffice.json.carryOverFromYesterday === "OFFICE_CARRYOVER_TOKEN",
    `Office carry-over leaked or missing: ${tOffice.json.carryOverFromYesterday}`,
  );

  const tHobby = await client.req(`/api/v1/worklogs/${today}`, {
    method: "PUT",
    body: {
      projectId: hobbyBoard.id,
      contentJson: "{}",
      contentMarkdown: "- HOBBY_TODAY_RUST_BLINK",
      contentText: "HOBBY_TODAY_RUST_BLINK",
      hoursLogged: 2,
      mood: "energized",
    },
  });
  assert(tHobby.ok, `Today hobby worklog failed: ${tHobby.text}`);
  assert(
    tHobby.json.carryOverFromYesterday === "HOBBY_CARRYOVER_TOKEN",
    `Hobby carry-over leaked or missing: ${tHobby.json.carryOverFromYesterday}`,
  );
  console.log("PASS TC-28-02: Separate same-day worklogs & isolated carry-over notes");

  // 6. Link each task to today -> verify each links strictly to its own board's worklog
  const linkOffice = await client.req(`/api/v1/tasks/worklogs/${today}/links`, {
    method: "POST",
    body: { taskId: officeTask.id, hoursSpent: 3, projectId: defaultBoard.id },
  });
  assert(linkOffice.ok, `Link office task failed: ${linkOffice.text}`);

  const linkHobby = await client.req(`/api/v1/tasks/worklogs/${today}/links`, {
    method: "POST",
    body: { taskId: hobbyTask.id, hoursSpent: 2, projectId: hobbyBoard.id },
  });
  assert(linkHobby.ok, `Link hobby task failed: ${linkHobby.text}`);

  const getOffice = await client.req(`/api/v1/worklogs/${today}?projectId=${defaultBoard.id}`);
  assert(getOffice.ok, `Get office worklog failed: ${getOffice.text}`);
  assert(
    getOffice.json.contentText.includes("OFFICE_TODAY_STRIPE_WEBHOOK"),
    "Office content mismatch",
  );
  assert(!getOffice.json.contentText.includes("HOBBY_"), "Office worklog leaked hobby text");
  assert(
    getOffice.json.linkedTasks.length === 1 &&
      getOffice.json.linkedTasks[0].task.id === officeTask.id,
    "Office linked tasks should contain ONLY officeTask",
  );

  const getHobby = await client.req(`/api/v1/worklogs/${today}?projectId=${hobbyBoard.id}`);
  assert(getHobby.ok, `Get hobby worklog failed: ${getHobby.text}`);
  assert(getHobby.json.contentText.includes("HOBBY_TODAY_RUST_BLINK"), "Hobby content mismatch");
  assert(!getHobby.json.contentText.includes("OFFICE_"), "Hobby worklog leaked office text");
  assert(
    getHobby.json.linkedTasks.length === 1 && getHobby.json.linkedTasks[0].task.id === hobbyTask.id,
    "Hobby linked tasks should contain ONLY hobbyTask",
  );
  console.log("PASS TC-28-03: Per-board worklog retrieval & task link isolation");

  // 7. Combined listByDate & Combined Stats (no double-counting days!)
  const allToday = await client.req(`/api/v1/worklogs/${today}/all`);
  assert(
    allToday.ok && allToday.json.length === 2,
    `Expected 2 worklogs for ${today}, got ${allToday.text}`,
  );

  const combinedStats = await client.req("/api/v1/worklogs/stats?month=2026-12");
  assert(combinedStats.ok, `Combined stats failed: ${combinedStats.text}`);
  assert(
    combinedStats.json.daysLogged === 2,
    `Expected 2 unique logged days, got ${combinedStats.json.daysLogged}`,
  );
  assert(
    combinedStats.json.totalHours === 16.5,
    `Expected 16.5 combined hours (7+1.5+6+2), got ${combinedStats.json.totalHours}`,
  );

  const hobbyStats = await client.req(
    `/api/v1/worklogs/stats?month=2026-12&projectId=${hobbyBoard.id}`,
  );
  assert(hobbyStats.ok, `Hobby stats failed: ${hobbyStats.text}`);
  assert(
    hobbyStats.json.totalHours === 3.5,
    `Expected 3.5 hobby hours (1.5+2), got ${hobbyStats.json.totalHours}`,
  );
  console.log("PASS TC-28-04: Combined Dashboard stats sum hours without double-counting days");

  // 8. AI Standup Draft strict isolation (ZERO cross-project leakage!)
  const draftOffice = await client.req("/api/v1/search/standup", {
    method: "POST",
    body: { date: today, projectId: defaultBoard.id },
  });
  assert(draftOffice.ok, `Office standup draft failed: ${draftOffice.text}`);
  assert(draftOffice.json.projectId === defaultBoard.id, "Office draft missing projectId");
  assert(
    !draftOffice.json.standup.includes("HOBBY_"),
    `Office draft leaked HOBBY content: ${draftOffice.json.standup}`,
  );

  const draftHobby = await client.req("/api/v1/search/standup", {
    method: "POST",
    body: { date: today, projectId: hobbyBoard.id },
  });
  assert(draftHobby.ok, `Hobby standup draft failed: ${draftHobby.text}`);
  assert(draftHobby.json.projectId === hobbyBoard.id, "Hobby draft missing projectId");
  assert(
    !draftHobby.json.standup.includes("OFFICE_"),
    `Hobby draft leaked OFFICE content: ${draftHobby.json.standup}`,
  );
  console.log("PASS TC-28-05: AI Standup Drafts are 100% isolated per board (zero mixing)");

  // 9. Auto-match scoped to board
  const matchHobby = await client.req("/api/v1/tasks/match", {
    method: "POST",
    body: {
      text: "OFFICE_UNIQUE_SHIP_PAYMENTS_V2 and HOBBY_UNIQUE_ESP32_FIRMWARE",
      projectId: hobbyBoard.id,
    },
  });
  assert(matchHobby.ok, `Match failed: ${matchHobby.text}`);
  assert(
    matchHobby.json.every((m) => m.task.id !== officeTask.id),
    "Auto-match in Hobby Lab returned an Office task!",
  );
  console.log("PASS TC-28-06: Auto-match suggestions isolated per board");

  console.log("\nALL 6 E2E CHECKS PASSED (TC-28-01..TC-28-06)");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
