const BASE_URL = process.env.TURBO_API ?? "http://127.0.0.1:8788";
const TOKEN = process.env.TURBO_TOKEN ?? "trackerdo-local-cache-token";

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function run() {
  // TC-01-02: Health & unauthorized checks
  const healthRes = await fetch(`${BASE_URL}/health`);
  assert(healthRes.status === 200, `Expected 200 from /health, got ${healthRes.status}`);
  const health = await healthRes.json();
  assert(health.ok === true, "Expected /health ok: true");

  const unauthRes = await fetch(`${BASE_URL}/v8/artifacts/status`);
  assert(unauthRes.status === 401, `Expected 401 without token, got ${unauthRes.status}`);

  const badTokenRes = await fetch(`${BASE_URL}/v8/artifacts/status`, {
    headers: { authorization: "Bearer wrong-token" },
  });
  assert(badTokenRes.status === 401, `Expected 401 with wrong token, got ${badTokenRes.status}`);

  // TC-01-03: Status + PUT / HEAD / GET artifact roundtrip
  const statusRes = await fetch(`${BASE_URL}/v8/artifacts/status`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  assert(statusRes.status === 200, `Expected 200 from status, got ${statusRes.status}`);
  const statusJson = await statusRes.json();
  assert(statusJson.status === "enabled", "Expected remote cache status enabled");

  const hash = `e2e_${Date.now()}`;
  const payload = "trackerdo-r2-remote-cache-e2e-payload";

  const putRes = await fetch(`${BASE_URL}/v8/artifacts/${hash}?slug=trackerdo`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "content-type": "application/octet-stream",
      "x-artifact-tag": "sig-e2e",
      "x-artifact-duration": "42",
    },
    body: payload,
  });
  assert(putRes.status === 202, `Expected 202 from PUT artifact, got ${putRes.status}`);

  const headRes = await fetch(`${BASE_URL}/v8/artifacts/${hash}?slug=trackerdo`, {
    method: "HEAD",
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  assert(headRes.status === 200, `Expected 200 from HEAD artifact, got ${headRes.status}`);
  assert(headRes.headers.get("x-artifact-tag") === "sig-e2e", "Expected x-artifact-tag header");

  const getRes = await fetch(`${BASE_URL}/v8/artifacts/${hash}?slug=trackerdo`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  assert(getRes.status === 200, `Expected 200 from GET artifact, got ${getRes.status}`);
  const fetchedText = await getRes.text();
  assert(fetchedText === payload, "Downloaded payload mismatch");

  console.log("PASS: TC-01-02 & TC-01-03 verified against", BASE_URL);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
