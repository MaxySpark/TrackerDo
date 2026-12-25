/**
 * Local Terminal E2E verification for TrackerDo API Worker (apps/api):
 * - Effect HttpApi health + OpenAPI + CORS preflight
 * - Better Auth sign-up, cookie session (KV secondaryStorage + cookieCache), sign-out revocation
 * - Day 0 empty states
 * - Worklog upsert (SHA-256 contentHash, wordCount, hours, mood, private next-day note carry-over)
 * - Cloudflare Workers Cache API HIT / MISS / invalidation on writes
 * - Calendar month view + leave logging (half sick leave -> leaveSummary.sick === 0.5)
 * - D1 FTS5 full-text search with snippet highlighting
 * - Validation (400) and RBAC (403 manager-notes for member role)
 */

const BASE_URL = process.argv[2] ?? "http://127.0.0.1:8787";

function assert(condition, message) {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

class CookieJar {
  #cookies = new Map();

  ingest(response) {
    const rawList =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : response.headers.get("set-cookie")
          ? [response.headers.get("set-cookie")]
          : [];

    for (const raw of rawList) {
      const [pair] = raw.split(";");
      if (!pair) continue;
      const eqIdx = pair.indexOf("=");
      if (eqIdx <= 0) continue;
      const name = pair.slice(0, eqIdx).trim();
      const value = pair.slice(eqIdx + 1).trim();
      if (!value || /max-age=0/i.test(raw)) {
        this.#cookies.delete(name);
      } else {
        this.#cookies.set(name, value);
      }
    }
  }

  header() {
    return Array.from(this.#cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  has(name) {
    return this.#cookies.has(name);
  }
}

async function req(path, { method = "GET", body, cookieJar, headers = {} } = {}) {
  const reqHeaders = new Headers(headers);
  if (!reqHeaders.has("Origin")) {
    reqHeaders.set("Origin", "http://127.0.0.1:5173");
  }
  if (cookieJar) {
    const cookieHeader = cookieJar.header();
    if (cookieHeader) reqHeaders.set("Cookie", cookieHeader);
  }
  if (body !== undefined && !reqHeaders.has("Content-Type")) {
    reqHeaders.set("Content-Type", "application/json");
  }
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  if (cookieJar) cookieJar.ingest(res);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function main() {
  console.log(`Testing TrackerDo API Worker at ${BASE_URL}...`);

  // 1. Health & OpenAPI & Better Auth mount
  const health = await req("/health");
  assert(
    health.status === 200 && health.json?.ok === true,
    `Health failed: ${health.status} ${health.text}`,
  );
  console.log("  [PASS] GET /health");

  const openapi = await req("/openapi.json");
  assert(
    openapi.status === 200 && openapi.json?.info?.title === "TrackerDo API",
    `OpenAPI failed: ${openapi.status}`,
  );
  console.log("  [PASS] GET /openapi.json");

  const authOk = await req("/api/auth/ok");
  assert(
    authOk.status === 200 && authOk.json?.ok === true,
    `Better Auth /ok failed: ${authOk.status} ${authOk.text}`,
  );
  console.log("  [PASS] GET /api/auth/ok");

  // 2. CORS preflight
  const preflight = await req("/api/v1/worklogs", {
    method: "OPTIONS",
    headers: { Origin: "http://127.0.0.1:5173" },
  });
  assert(
    preflight.status === 204 &&
      preflight.headers.get("access-control-allow-origin") === "http://127.0.0.1:5173" &&
      preflight.headers.get("access-control-allow-credentials") === "true",
    `CORS preflight failed: ${preflight.status}`,
  );
  console.log("  [PASS] OPTIONS CORS preflight");

  // 3. Anonymous request blocked
  const anon = await req("/api/v1/worklogs");
  assert(anon.status === 401, `Expected 401 for unauthenticated request, got ${anon.status}`);
  console.log("  [PASS] Unauthenticated /api/v1/worklogs -> 401");

  // 4. Sign up via Better Auth
  const jar = new CookieJar();
  const email = `e2e-${Date.now()}@trackerdo.dev`;
  const signUp = await req("/api/auth/sign-up/email", {
    method: "POST",
    cookieJar: jar,
    body: {
      email,
      password: "TrackerDo!Password123",
      name: "Alex E2E",
    },
  });
  assert(
    signUp.status === 200 && signUp.json?.user?.email === email,
    `Sign-up failed: ${signUp.status} ${signUp.text}`,
  );
  assert(
    jar.has("better-auth.session_token"),
    "Missing better-auth.session_token cookie after sign-up",
  );
  console.log("  [PASS] POST /api/auth/sign-up/email + session cookie set");

  const sessionRes = await req("/api/auth/get-session", { cookieJar: jar });
  assert(
    sessionRes.status === 200 && sessionRes.json?.user?.email === email,
    `get-session failed: ${sessionRes.status} ${sessionRes.text}`,
  );
  console.log("  [PASS] GET /api/auth/get-session (KV + cookieCache)");

  // 5. Day 0 empty state + Workers Cache API MISS -> HIT
  const emptyList = await req("/api/v1/worklogs", { cookieJar: jar });
  assert(
    emptyList.status === 200 && Array.isArray(emptyList.json) && emptyList.json.length === 0,
    `Day 0 list failed: ${emptyList.status} ${emptyList.text}`,
  );

  const statsMiss1 = await req("/api/v1/worklogs/stats?month=2026-12", { cookieJar: jar });
  assert(
    statsMiss1.status === 200 &&
      statsMiss1.json?.daysLogged === 0 &&
      statsMiss1.headers.get("x-trackerdo-cache") === "MISS",
    `Day 0 stats MISS failed: ${statsMiss1.status} cache=${statsMiss1.headers.get("x-trackerdo-cache")} ${statsMiss1.text}`,
  );

  const statsHit1 = await req("/api/v1/worklogs/stats?month=2026-12", { cookieJar: jar });
  assert(
    statsHit1.status === 200 &&
      statsHit1.json?.daysLogged === 0 &&
      statsHit1.headers.get("x-trackerdo-cache") === "HIT",
    `Day 0 stats HIT failed: ${statsHit1.status} cache=${statsHit1.headers.get("x-trackerdo-cache")}`,
  );

  const missingDay = await req("/api/v1/worklogs/2026-12-06", { cookieJar: jar });
  assert(missingDay.status === 404, `Expected 404 for missing date, got ${missingDay.status}`);
  console.log("  [PASS] Day 0 empty list, 404 date, and Workers Cache API MISS -> HIT");

  // 6. Upsert Day 1 (2026-12-05) with privateNextNote
  const day1 = await req("/api/v1/worklogs/2026-12-05", {
    method: "PUT",
    cookieJar: jar,
    body: {
      contentJson: JSON.stringify({ type: "doc", content: [] }),
      contentMarkdown: "- Implemented Better Auth KV secondary storage and Drizzle D1 migrations.",
      contentText: "Implemented Better Auth KV secondary storage and Drizzle D1 migrations.",
      hoursLogged: 7.5,
      mood: "energized",
      leaveDuration: "none",
      leaveKind: "casual",
      privateNextNote: "Ship OAuth callback fix and test PR #142",
    },
  });
  assert(
    day1.status === 200 &&
      day1.json?.wordCount === 10 &&
      typeof day1.json?.contentHash === "string" &&
      day1.json.contentHash.length === 64 &&
      day1.json?.hoursLogged === 7.5 &&
      day1.json?.mood === "energized" &&
      day1.json?.carryOverFromYesterday === null,
    `Day 1 upsert failed: ${day1.status} ${day1.text}`,
  );
  console.log("  [PASS] PUT /api/v1/worklogs/2026-12-05 (SHA-256 contentHash + wordCount)");

  // 7. Stats cache invalidated by write -> MISS -> HIT
  const statsAfterDay1 = await req("/api/v1/worklogs/stats?month=2026-12", { cookieJar: jar });
  assert(
    statsAfterDay1.status === 200 &&
      statsAfterDay1.headers.get("x-trackerdo-cache") === "MISS" &&
      statsAfterDay1.json?.daysLogged === 1 &&
      statsAfterDay1.json?.totalHours === 7.5 &&
      statsAfterDay1.json?.currentStreak === 1,
    `Stats invalidation failed: ${statsAfterDay1.status} cache=${statsAfterDay1.headers.get("x-trackerdo-cache")} ${statsAfterDay1.text}`,
  );
  console.log("  [PASS] Stats cache invalidated on upsert -> MISS with updated metrics");

  // 8. Upsert Day 2 (2026-12-06) -> receives carryOverFromYesterday
  const day2 = await req("/api/v1/worklogs/2026-12-06", {
    method: "PUT",
    cookieJar: jar,
    body: {
      contentJson: JSON.stringify({ type: "doc", content: [] }),
      contentMarkdown:
        "- Fixed Cloudflare Workers Cache API invalidation and FTS5 search triggers.",
      contentText: "Fixed Cloudflare Workers Cache API invalidation and FTS5 search triggers.",
      hoursLogged: 8,
      mood: "good",
    },
  });
  assert(
    day2.status === 200 &&
      day2.json?.carryOverFromYesterday === "Ship OAuth callback fix and test PR #142",
    `Day 2 carry-over failed: ${day2.status} ${day2.text}`,
  );

  const day2Get = await req("/api/v1/worklogs/2026-12-06", { cookieJar: jar });
  assert(
    day2Get.status === 200 &&
      day2Get.json?.carryOverFromYesterday === "Ship OAuth callback fix and test PR #142",
    `Day 2 GET failed: ${day2Get.status} ${day2Get.text}`,
  );
  console.log("  [PASS] Private next-day note carry-over verified on 2026-12-06");

  // 9. Calendar & Leave logging
  const leaveRes = await req("/api/v1/calendar/2026-12-07/leave", {
    method: "PUT",
    cookieJar: jar,
    body: {
      leaveDuration: "half",
      leaveKind: "sick",
    },
  });
  assert(
    leaveRes.status === 200 &&
      leaveRes.json?.leaveDuration === "half" &&
      leaveRes.json?.leaveKind === "sick",
    `Calendar setLeave failed: ${leaveRes.status} ${leaveRes.text}`,
  );

  const calMonth = await req("/api/v1/calendar/2026-12", { cookieJar: jar });
  assert(
    calMonth.status === 200 && Array.isArray(calMonth.json) && calMonth.json.length === 3,
    `Calendar month failed: ${calMonth.status} ${calMonth.text}`,
  );

  const statsAfterLeave = await req("/api/v1/worklogs/stats?month=2026-12", { cookieJar: jar });
  assert(
    statsAfterLeave.status === 200 &&
      statsAfterLeave.headers.get("x-trackerdo-cache") === "MISS" &&
      statsAfterLeave.json?.daysLogged === 2 &&
      statsAfterLeave.json?.currentStreak === 2 &&
      statsAfterLeave.json?.totalHours === 15.5 &&
      statsAfterLeave.json?.leaveSummary?.sick === 0.5,
    `Stats after leave failed: ${statsAfterLeave.status} ${statsAfterLeave.text}`,
  );
  console.log("  [PASS] Calendar month + half sick leave + streak/hours/leave stats");

  // 10. D1 FTS5 full-text search
  const search1 = await req("/api/v1/search?q=Drizzle", { cookieJar: jar });
  assert(
    search1.status === 200 &&
      Array.isArray(search1.json) &&
      search1.json.length === 1 &&
      search1.json[0].date === "2026-12-05" &&
      search1.json[0].source === "fts5" &&
      search1.json[0].snippet.includes("[Drizzle]"),
    `FTS5 search Drizzle failed: ${search1.status} ${search1.text}`,
  );

  const search2 = await req("/api/v1/search?q=FTS5", { cookieJar: jar });
  assert(
    search2.status === 200 && search2.json?.length === 1 && search2.json[0].date === "2026-12-06",
    `FTS5 search FTS5 failed: ${search2.status} ${search2.text}`,
  );
  console.log("  [PASS] D1 FTS5 search with bm25 ranking & snippet highlights");

  // 11. Validation & RBAC checks
  const badDate = await req("/api/v1/worklogs/2026-02-31", { cookieJar: jar });
  assert(badDate.status === 400, `Expected 400 for invalid date, got ${badDate.status}`);

  const forbidden = await req("/api/v1/team/manager-notes", { cookieJar: jar });
  assert(
    forbidden.status === 403,
    `Expected 403 for member calling manager-notes, got ${forbidden.status}`,
  );
  console.log("  [PASS] Invalid date -> 400 & member manager-notes -> 403");

  // 12. Sign out & verify old cookie revoked
  const oldCookieHeader = jar.header();
  const signOut = await req("/api/auth/sign-out", {
    method: "POST",
    cookieJar: jar,
    body: {},
  });
  assert(signOut.status === 200, `Sign-out failed: ${signOut.status} ${signOut.text}`);

  const afterRevoke = await req("/api/v1/worklogs", {
    headers: { Cookie: oldCookieHeader },
  });
  assert(
    afterRevoke.status === 401,
    `Expected 401 using revoked session cookie, got ${afterRevoke.status} ${afterRevoke.text}`,
  );
  console.log("  [PASS] POST /api/auth/sign-out revokes session (old cookie -> 401)");

  console.log("\nALL API WORKER E2E SCENARIOS PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
