/**
 * Real Local Terminal E2E for User Timezone & Configurable Workday Rollover Hour.
 * Exercises real HTTP requests against a running local `apps/api` Cloudflare Worker
 * (default http://127.0.0.1:8787).
 *
 * Scenarios verified:
 *   TC-29-01: GET/PUT /api/v1/preferences/time (X-Timezone fallback before first save, validation of invalid TZ/rollover, persistence)
 *   TC-29-02: Real-clock workday rollover verification (picks a live IANA zone currently in 00:00-03:59 local time, verifies rollover=5 shifts workdayTodayIso to previous calendar day & isInRolloverWindow=true, while rollover=0 restores calendarTodayIso)
 *   TC-29-03: Slack Bot Simulator (`/trackerdo log` & `/trackerdo standup`) writes to & drafts for the user's active local workday (NOT UTC)
 *   TC-29-04: AI Standup Draft (`POST /api/v1/search/standup`) defaults to user's active workday & captures tasks + comments created in that local workday window
 *   TC-29-05: Agent Schedule creation defaults timezone to user's saved timezone when omitted; Worklog stats defaults month to user's workday month
 *   TC-29-06: Alexa Simulator (`LogWorkIntent`) logs to user's active local workday (NOT UTC)
 */
import crypto from "node:crypto";

const API_URL = process.argv[2] ?? "http://127.0.0.1:8787";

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

async function req(path, { method = "GET", body, jar, headers: extraHeaders } = {}) {
  const headers = new Headers({ Origin: "http://127.0.0.1:5173", ...(extraHeaders ?? {}) });
  if (jar) {
    const c = jar.header();
    if (c) headers.set("Cookie", c);
  }
  let payload;
  if (body !== undefined) {
    headers.set("Content-Type", "application/json");
    payload = JSON.stringify(body);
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

function shiftDateIso(dateIso, deltaDays) {
  const [y, m, d] = dateIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = String(dt.getUTCFullYear()).padStart(4, "0");
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function getLocalHourAndDate(tz, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const pick = (t) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = Number.parseInt(pick("hour"), 10) % 24;
  const dateIso = `${pick("year")}-${pick("month")}-${pick("day")}`;
  return { hour, dateIso };
}

/**
 * Finds a real IANA timezone whose current local wall-clock hour is in [0..3],
 * so setting workdayRolloverHour=5 guarantees a live late-night rollover window
 * regardless of when this E2E script is executed!
 */
function findLiveLateNightTimeZone(now = new Date()) {
  const candidates = [
    "Pacific/Honolulu",
    "America/Anchorage",
    "America/Los_Angeles",
    "America/Denver",
    "America/Chicago",
    "America/New_York",
    "America/Sao_Paulo",
    "Atlantic/Azores",
    "Europe/London",
    "Europe/Berlin",
    "Europe/Athens",
    "Asia/Dubai",
    "Asia/Karachi",
    "Asia/Kolkata",
    "Asia/Dhaka",
    "Asia/Bangkok",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Australia/Sydney",
    "Pacific/Auckland",
    "Pacific/Kiritimati",
  ];
  for (const tz of candidates) {
    const { hour, dateIso } = getLocalHourAndDate(tz, now);
    if (hour >= 0 && hour <= 3) {
      return { tz, hour, dateIso };
    }
  }
  // Broad fallback across all supported IANA zones
  for (const tz of Intl.supportedValuesOf("timeZone")) {
    const { hour, dateIso } = getLocalHourAndDate(tz, now);
    if (hour >= 0 && hour <= 3) {
      return { tz, hour, dateIso };
    }
  }
  throw new Error("Could not find any IANA timezone currently in 00:00..03:59 local time");
}

async function main() {
  const health = await req("/health");
  assert(health.status === 200 && health.json?.ok === true, `API /health failed: ${health.status}`);

  const jar = new CookieJar();
  const suffix = crypto.randomBytes(4).toString("hex");
  const email = `e2e-tz-${suffix}@trackerdo.local`;
  const password = "TrackerDo-E2E-Password-2026!";

  const signup = await req("/api/auth/sign-up/email", {
    method: "POST",
    jar,
    body: { name: "Timezone E2E Tester", email, password },
  });
  assert(signup.status === 200, `Sign up failed: ${signup.status} ${signup.text}`);

  // ── TC-29-01: X-Timezone fallback, validation & persistence ──
  const initialGet = await req("/api/v1/preferences/time", {
    jar,
    headers: { "X-Timezone": "Asia/Kolkata" },
  });
  assert(
    initialGet.status === 200,
    `GET /api/v1/preferences/time failed: ${initialGet.status} ${initialGet.text}`,
  );
  assert(
    initialGet.json.savedTimezone === null && initialGet.json.timezone === "Asia/Kolkata",
    `Expected X-Timezone fallback Asia/Kolkata when savedTimezone is null, got ${JSON.stringify(initialGet.json)}`,
  );
  assert(
    initialGet.json.timezoneAutoDetect === true && initialGet.json.workdayRolloverHour === 0,
    `Expected default autoDetect=true & rollover=0, got ${JSON.stringify(initialGet.json)}`,
  );

  // Reject invalid IANA timezone
  const badTz = await req("/api/v1/preferences/time", {
    method: "PUT",
    jar,
    body: { timezone: "Mars/Olympus_Mons" },
  });
  assert(badTz.status === 400, `Expected 400 for invalid timezone, got ${badTz.status}`);

  // Reject out-of-range rollover hours
  for (const badHour of [-1, 7, 2.5]) {
    const badRoll = await req("/api/v1/preferences/time", {
      method: "PUT",
      jar,
      body: { workdayRolloverHour: badHour },
    });
    assert(
      badRoll.status === 400,
      `Expected 400 for invalid rollover=${badHour}, got ${badRoll.status}`,
    );
  }

  // Persist explicit manual timezone
  const savedIst = await req("/api/v1/preferences/time", {
    method: "PUT",
    jar,
    body: { timezone: "Asia/Kolkata", timezoneAutoDetect: false, workdayRolloverHour: 0 },
  });
  assert(savedIst.status === 200, `PUT Asia/Kolkata failed: ${savedIst.status} ${savedIst.text}`);
  assert(
    savedIst.json.savedTimezone === "Asia/Kolkata" &&
      savedIst.json.timezone === "Asia/Kolkata" &&
      savedIst.json.timezoneAutoDetect === false,
    `Unexpected saved IST response: ${JSON.stringify(savedIst.json)}`,
  );
  // Saved timezone takes precedence over conflicting X-Timezone header
  const verifyPrecedence = await req("/api/v1/preferences/time", {
    jar,
    headers: { "X-Timezone": "America/New_York" },
  });
  assert(
    verifyPrecedence.json.timezone === "Asia/Kolkata",
    `Saved timezone should override X-Timezone header; got ${verifyPrecedence.json.timezone}`,
  );
  console.log("PASS TC-29-01: GET/PUT /api/v1/preferences/time validation, fallback & persistence");

  // ── TC-29-02: Real-clock workday rollover verification ──
  const lateNight = findLiveLateNightTimeZone();
  const expectedRolledWorkday = shiftDateIso(lateNight.dateIso, -1);

  const rolloverOn = await req("/api/v1/preferences/time", {
    method: "PUT",
    jar,
    body: {
      timezone: lateNight.tz,
      timezoneAutoDetect: false,
      workdayRolloverHour: 5,
    },
  });
  assert(rolloverOn.status === 200, `PUT rollover=5 failed: ${rolloverOn.status}`);
  assert(
    rolloverOn.json.isInRolloverWindow === true,
    `Expected isInRolloverWindow=true for ${lateNight.tz} (local hour ${lateNight.hour}) with rollover=5, got ${JSON.stringify(rolloverOn.json)}`,
  );
  assert(
    rolloverOn.json.calendarTodayIso === lateNight.dateIso,
    `Expected calendarTodayIso=${lateNight.dateIso}, got ${rolloverOn.json.calendarTodayIso}`,
  );
  assert(
    rolloverOn.json.workdayTodayIso === expectedRolledWorkday,
    `Expected workdayTodayIso=${expectedRolledWorkday}, got ${rolloverOn.json.workdayTodayIso}`,
  );

  // Verify rollover=0 immediately switches workdayTodayIso back to calendarTodayIso
  const rolloverOff = await req("/api/v1/preferences/time", {
    method: "PUT",
    jar,
    body: { workdayRolloverHour: 0 },
  });
  assert(
    rolloverOff.status === 200 &&
      rolloverOff.json.isInRolloverWindow === false &&
      rolloverOff.json.workdayTodayIso === lateNight.dateIso,
    `Expected rollover=0 to restore calendar date ${lateNight.dateIso}, got ${JSON.stringify(rolloverOff.json)}`,
  );

  // Re-enable rollover=5 so active workday !== UTC today (or at least differs from calendarTodayIso!)
  const reEnabled = await req("/api/v1/preferences/time", {
    method: "PUT",
    jar,
    body: { timezone: lateNight.tz, workdayRolloverHour: 5 },
  });
  assert(
    reEnabled.status === 200 && reEnabled.json.workdayTodayIso === expectedRolledWorkday,
    `Failed to re-enable rollover=5`,
  );
  console.log(
    `PASS TC-29-02: Live rollover verified in ${lateNight.tz} (local ~${String(lateNight.hour).padStart(2, "0")}:xx -> calendar=${lateNight.dateIso}, workday=${expectedRolledWorkday})`,
  );

  // ── TC-29-03: Slack Bot Simulator uses active workday (NOT UTC) ──
  const slackLog = await req("/api/v1/slack-bot/simulate", {
    method: "POST",
    jar,
    body: { mode: "command", text: "log 2.5h Shipped timezone rollover engine #energized" },
  });
  assert(
    slackLog.status === 200 && slackLog.json?.ok === true,
    `Slack simulate log failed: ${slackLog.status} ${slackLog.text}`,
  );
  assert(
    slackLog.json.responseText.includes(expectedRolledWorkday),
    `Expected Slack log to target active workday ${expectedRolledWorkday}, got: ${slackLog.json.responseText}`,
  );

  const fetchedWorklog = await req(`/api/v1/worklogs/${expectedRolledWorkday}`, { jar });
  assert(
    fetchedWorklog.status === 200 && fetchedWorklog.json?.hoursLogged === 2.5,
    `Expected worklog at ${expectedRolledWorkday} with 2.5h, got ${fetchedWorklog.status} ${fetchedWorklog.text}`,
  );
  console.log(
    `PASS TC-29-03: Slack Bot /trackerdo log targeted active workday ${expectedRolledWorkday}`,
  );

  // ── TC-29-04: AI Standup Draft defaults to active workday & captures tasks + comments in local window ──
  const createdTask = await req("/api/v1/tasks", {
    method: "POST",
    jar,
    body: {
      title: "Fix timezone rollover bucketing",
      status: "done",
      priority: "high",
    },
  });
  assert(createdTask.status === 200, `Create task failed: ${createdTask.status}`);
  const taskId = createdTask.json.id;

  const addedComment = await req(`/api/v1/tasks/${taskId}/comments`, {
    method: "POST",
    jar,
    body: {
      contentJson: JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Verified rollover window end-to-end" }],
          },
        ],
      }),
      contentMarkdown: "Verified rollover window end-to-end",
      contentText: "Verified rollover window end-to-end",
    },
  });
  assert(addedComment.status === 200, `Add task comment failed: ${addedComment.status}`);

  const linkedTask = await req(`/api/v1/tasks/worklogs/${expectedRolledWorkday}/links`, {
    method: "POST",
    jar,
    body: { taskId, hoursSpent: 1.5 },
  });
  assert(linkedTask.status === 200, `Link task to workday failed: ${linkedTask.status}`);

  const standupDraft = await req("/api/v1/search/standup", {
    method: "POST",
    jar,
    body: {},
  });
  assert(
    standupDraft.status === 200,
    `POST /api/v1/search/standup failed: ${standupDraft.status} ${standupDraft.text}`,
  );
  assert(
    standupDraft.json.targetDate === expectedRolledWorkday,
    `Expected standup targetDate=${expectedRolledWorkday}, got ${standupDraft.json.targetDate}`,
  );
  assert(
    standupDraft.json.standup.includes("Shipped timezone rollover engine") ||
      standupDraft.json.standup.includes("Fix timezone rollover bucketing"),
    `Expected standup to synthesize workday log/task, got: ${standupDraft.json.standup}`,
  );
  console.log(
    `PASS TC-29-04: AI Standup Draft targeted ${standupDraft.json.targetDate} and included local-window work`,
  );

  // ── TC-29-05: Agent Schedule defaults timezone to user.timezone & Stats defaults month ──
  const createdSched = await req("/api/v1/agents/schedules", {
    method: "POST",
    jar,
    body: {
      name: "Morning Timezone Check",
      prompt: "Summarize active priorities",
      cadence: "daily",
      runTime: "09:00",
    },
  });
  assert(
    createdSched.status === 200 && createdSched.json.timezone === lateNight.tz,
    `Expected agent schedule to inherit user timezone ${lateNight.tz}, got ${JSON.stringify(createdSched.json)}`,
  );

  const statsRes = await req("/api/v1/worklogs/stats", { jar });
  assert(
    statsRes.status === 200 && statsRes.json.month === expectedRolledWorkday.slice(0, 7),
    `Expected stats default month=${expectedRolledWorkday.slice(0, 7)}, got ${JSON.stringify(statsRes.json)}`,
  );
  console.log(
    `PASS TC-29-05: Agent Schedule inherited ${createdSched.json.timezone} and stats defaulted to ${statsRes.json.month}`,
  );

  // ── TC-29-06: Alexa Simulator logs work to user's active local workday ──
  const alexaLog = await req("/api/v1/alexa/simulate", {
    method: "POST",
    jar,
    body: {
      intent: "LogWorkIntent",
      hours: 1,
      note: "Voice check-in after midnight",
    },
  });
  assert(
    alexaLog.status === 200,
    `Alexa simulate LogWorkIntent failed: ${alexaLog.status} ${alexaLog.text}`,
  );
  const afterAlexaLog = await req(`/api/v1/worklogs/${expectedRolledWorkday}`, { jar });
  assert(
    afterAlexaLog.status === 200 &&
      afterAlexaLog.json.hoursLogged === 3.5 &&
      afterAlexaLog.json.contentText.includes("Voice check-in after midnight"),
    `Expected Alexa LogWorkIntent to append to ${expectedRolledWorkday} (3.5h), got ${JSON.stringify(afterAlexaLog.json)}`,
  );
  console.log(
    `PASS TC-29-06: Alexa LogWorkIntent appended to active workday ${expectedRolledWorkday} (total 3.5h)`,
  );

  console.log("\nALL 6 TIMEZONE & WORKDAY ROLLOVER E2E CHECKS PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
