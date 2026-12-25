/**
 * Local Terminal E2E for PR #7 — Analytics & R2-cached CSV / Excel (.xlsx) exports:
 * - Unauthenticated export blocked (401)
 * - Invalid format blocked (400)
 * - CSV export MISS -> HIT from R2, validates RFC 4180 quoting & rows
 * - Binary .xlsx export MISS -> HIT from R2, validates ZIP magic bytes PK\x03\x04 & worksheet XML
 * - Worklog update invalidates fingerprint -> MISS with updated row data
 */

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

async function reqRaw(path, { method = "GET", body, jar } = {}) {
  const headers = new Headers({ Origin: "http://127.0.0.1:5173" });
  if (jar) {
    const c = jar.header();
    if (c) headers.set("Cookie", c);
  }
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (jar) jar.ingest(res);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, bytes, text: new TextDecoder().decode(bytes) };
}

async function main() {
  console.log(`Testing Analytics & R2-cached CSV/XLSX Exports at ${API_URL}...`);

  // 1. Anonymous blocked
  const anon = await reqRaw("/api/v1/exports?format=csv");
  assert(anon.status === 401, `Expected 401 for anonymous export, got ${anon.status}`);
  console.log("  [PASS] Anonymous /api/v1/exports -> 401");

  // 2. Sign up & seed 2 worklogs
  const jar = new CookieJar();
  const email = `export-e2e-${Date.now()}@trackerdo.dev`;
  const signup = await reqRaw("/api/auth/sign-up/email", {
    method: "POST",
    jar,
    body: { email, password: "TrackerDo!Password123", name: "Export Tester" },
  });
  assert(signup.status === 200, `Signup failed: ${signup.status}`);

  const badFmt = await reqRaw("/api/v1/exports?format=pdf", { jar });
  assert(badFmt.status === 400, `Expected 400 for invalid format, got ${badFmt.status}`);
  console.log("  [PASS] Invalid format=pdf -> 400");

  await reqRaw("/api/v1/worklogs/2026-12-08", {
    method: "PUT",
    jar,
    body: {
      contentJson: "{}",
      contentMarkdown: 'Shipped "CSV, Excel" export engine.',
      contentText: 'Shipped "CSV, Excel" export engine.',
      hoursLogged: 7.5,
      mood: "energized",
    },
  });

  await reqRaw("/api/v1/worklogs/2026-12-09", {
    method: "PUT",
    jar,
    body: {
      contentJson: "{}",
      contentMarkdown: "Verified R2 artifact caching.",
      contentText: "Verified R2 artifact caching.",
      hoursLogged: 8,
      mood: "good",
      leaveDuration: "half",
      leaveKind: "casual",
    },
  });

  // 3. CSV Export: MISS -> HIT
  const csvMiss = await reqRaw("/api/v1/exports?format=csv&from=2026-12-01&to=2026-12-31", { jar });
  assert(
    csvMiss.status === 200 &&
      csvMiss.headers.get("x-trackerdo-export-cache") === "MISS" &&
      csvMiss.headers.get("content-type")?.includes("text/csv") &&
      csvMiss.text.includes("date,hours_logged,mood") &&
      csvMiss.text.includes('"Shipped ""CSV, Excel"" export engine."'),
    `CSV MISS failed: ${csvMiss.status} cache=${csvMiss.headers.get("x-trackerdo-export-cache")} body=${csvMiss.text}`,
  );

  const csvHit = await reqRaw("/api/v1/exports?format=csv&from=2026-12-01&to=2026-12-31", { jar });
  assert(
    csvHit.status === 200 &&
      csvHit.headers.get("x-trackerdo-export-cache") === "HIT" &&
      csvHit.text === csvMiss.text,
    `CSV R2 HIT failed: cache=${csvHit.headers.get("x-trackerdo-export-cache")}`,
  );
  console.log("  [PASS] CSV Export R2 MISS -> HIT + RFC 4180 quote escaping verified");

  // 4. XLSX Export: MISS -> HIT + ZIP/OpenXML validation
  const xlsxMiss = await reqRaw("/api/v1/exports?format=xlsx&from=2026-12-01&to=2026-12-31", {
    jar,
  });
  assert(
    xlsxMiss.status === 200 &&
      xlsxMiss.headers.get("x-trackerdo-export-cache") === "MISS" &&
      xlsxMiss.headers
        .get("content-type")
        ?.includes("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") &&
      xlsxMiss.bytes[0] === 0x50 &&
      xlsxMiss.bytes[1] === 0x4b &&
      xlsxMiss.bytes[2] === 0x03 &&
      xlsxMiss.bytes[3] === 0x04 &&
      xlsxMiss.text.includes("xl/worksheets/sheet1.xml") &&
      xlsxMiss.text.includes("Verified R2 artifact caching."),
    `XLSX MISS failed: ${xlsxMiss.status} cache=${xlsxMiss.headers.get("x-trackerdo-export-cache")}`,
  );

  const xlsxHit = await reqRaw("/api/v1/exports?format=xlsx&from=2026-12-01&to=2026-12-31", {
    jar,
  });
  assert(
    xlsxHit.status === 200 &&
      xlsxHit.headers.get("x-trackerdo-export-cache") === "HIT" &&
      xlsxHit.bytes.length === xlsxMiss.bytes.length,
    `XLSX R2 HIT failed: cache=${xlsxHit.headers.get("x-trackerdo-export-cache")}`,
  );
  console.log("  [PASS] Binary .xlsx Export R2 MISS -> HIT (valid OpenXML ZIP verified)");

  // 5. Mutation changes fingerprint -> MISS with new row
  await reqRaw("/api/v1/worklogs/2026-12-10", {
    method: "PUT",
    jar,
    body: {
      contentJson: "{}",
      contentMarkdown: "Fresh row invalidating R2 cache.",
      contentText: "Fresh row invalidating R2 cache.",
      hoursLogged: 6.5,
      mood: "steady",
    },
  });

  const csvAfterWrite = await reqRaw("/api/v1/exports?format=csv&from=2026-12-01&to=2026-12-31", {
    jar,
  });
  assert(
    csvAfterWrite.status === 200 &&
      csvAfterWrite.headers.get("x-trackerdo-export-cache") === "MISS" &&
      csvAfterWrite.text.includes("Fresh row invalidating R2 cache."),
    `CSV fingerprint invalidation failed: cache=${csvAfterWrite.headers.get("x-trackerdo-export-cache")}`,
  );
  console.log("  [PASS] Export fingerprint invalidates R2 cache on worklog mutation -> MISS");

  console.log("\nALL PR #7 ANALYTICS & R2 EXPORT E2E SCENARIOS PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
