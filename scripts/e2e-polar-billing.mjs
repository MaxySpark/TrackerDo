#!/usr/bin/env node
/**
 * Local Terminal E2E for Polar Billing Integration (Feature 43).
 *
 * Prerequisites:
 *   - Local API Worker running on http://127.0.0.1:8787 (with apps/api/.dev.vars populated)
 *   - Optional: `polar webhook listen 8787/api/polar/webhook --org <your-polar-org-id>`
 *     running when POLAR_TRIGGER_TEST=1 is passed.
 */
import { execFileSync } from "node:child_process";

const API_BASE = process.env.API_BASE || "http://127.0.0.1:8787";
const ORG_ID = process.env.POLAR_ORG_ID || "your-polar-org-id";
const MONTHLY_ID = process.env.POLAR_PRODUCT_PRO_MONTHLY_ID || "your-monthly-product-id";
const YEARLY_ID = process.env.POLAR_PRODUCT_PRO_YEARLY_ID || "your-yearly-product-id";

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function main() {
  const suffix = Date.now();
  const email = `polar-e2e-${suffix}@example.com`;
  const password = `PolarE2E!${suffix}`;

  // 1. Sign up fresh user
  const signupRes = await fetch(`${API_BASE}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
    body: JSON.stringify({ name: "Polar E2E Tester", email, password }),
  });
  const signupText = await signupRes.text();
  assert(signupRes.ok, `Signup failed: ${signupRes.status} ${signupText}`);
  const setCookies = signupRes.headers.getSetCookie?.() ?? [];
  const cookieHeader = setCookies.map((c) => c.split(";")[0]).join("; ");
  const signupJson = JSON.parse(signupText);
  const userId = signupJson?.user?.id;
  assert(Boolean(userId), "Expected user.id from signup");
  console.log(`PASS [TC-43-01] Signed up E2E user ${userId} (${email})`);

  // 2. Check initial GET /api/v1/billing/status
  const statusRes = await fetch(`${API_BASE}/api/v1/billing/status`, {
    headers: { Cookie: cookieHeader },
  });
  assert(statusRes.ok, `Billing status failed: ${statusRes.status}`);
  const status = await statusRes.json();
  assert(status.configured === true, "Expected Polar configured=true");
  assert(status.environment === "production", `Expected production, got ${status.environment}`);
  assert(status.plan === "trial", `Expected initial plan=trial, got ${status.plan}`);
  assert(
    status.isTrialActive === true &&
      status.trialDaysTotal === 14 &&
      status.trialDaysRemaining >= 13,
    "Expected active 14-day trial",
  );
  assert(
    status.plans.some((p) => p.productId === MONTHLY_ID && p.priceCents === 1000),
    "Missing Monthly $10 plan",
  );
  assert(
    status.plans.some((p) => p.productId === YEARLY_ID && p.priceCents === 9600),
    "Missing Yearly $96 plan",
  );
  console.log(
    "PASS [TC-43-02] GET /api/v1/billing/status returns production trial + $10/mo & $96/yr plans",
  );

  // 3. Unauthenticated portal returns 401
  const unauthPortal = await fetch(`${API_BASE}/api/polar/portal`, { redirect: "manual" });
  assert(unauthPortal.status === 401, `Expected 401 for unauth portal, got ${unauthPortal.status}`);
  console.log("PASS [TC-43-03] GET /api/polar/portal rejects unauthenticated request with 401");

  // 4. Unsigned / bad-signature webhook rejected with 403
  const badWebhook = await fetch(`${API_BASE}/api/polar/webhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": `msg_bad_${suffix}`,
      "webhook-timestamp": String(Math.floor(Date.now() / 1000)),
      "webhook-signature": "v1,invalid_signature_bytes",
    },
    body: JSON.stringify({ type: "order.paid", data: {} }),
  });
  assert(
    badWebhook.status === 403,
    `Expected 403 for invalid webhook signature, got ${badWebhook.status}`,
  );
  console.log("PASS [TC-43-04] POST /api/polar/webhook rejects invalid signature with 403");

  // 5. Real Polar CLI webhook trigger (order.paid -> active -> revoked)
  if (process.env.POLAR_TRIGGER_TEST === "1") {
    const runTrigger = (eventName, overrides) => {
      const args = [
        "webhook",
        "trigger",
        eventName,
        "--org",
        ORG_ID,
        "--json",
        ...overrides.flatMap((o) => ["--override", o]),
      ];
      const out = execFileSync("polar", args, {
        encoding: "utf8",
        shell: process.platform === "win32",
      });
      const parsed = JSON.parse(out);
      assert(
        parsed?.delivery?.status >= 200 && parsed?.delivery?.status < 300,
        `${eventName} delivery failed: ${out}`,
      );
      return parsed;
    };

    runTrigger("order.paid", [
      `data.customer.external_id=${userId}`,
      `data.customer.email=${email}`,
      `data.product_id=${MONTHLY_ID}`,
    ]);
    const afterPaid = await (
      await fetch(`${API_BASE}/api/v1/billing/status`, { headers: { Cookie: cookieHeader } })
    ).json();
    assert(
      afterPaid.plan === "pro" && afterPaid.status === "active",
      `Expected pro/active after order.paid, got ${afterPaid.plan}/${afterPaid.status}`,
    );
    console.log(
      "PASS [TC-43-05] polar webhook trigger order.paid -> 202 & D1 synced to plan=pro, status=active",
    );

    runTrigger("subscription.revoked", [
      `data.customer.external_id=${userId}`,
      `data.customer.email=${email}`,
      `data.product_id=${MONTHLY_ID}`,
    ]);
    const afterRevoked = await (
      await fetch(`${API_BASE}/api/v1/billing/status`, { headers: { Cookie: cookieHeader } })
    ).json();
    assert(
      afterRevoked.status === "revoked",
      `Expected status=revoked after subscription.revoked, got ${afterRevoked.status}`,
    );
    console.log(
      "PASS [TC-43-06] polar webhook trigger subscription.revoked -> 202 & D1 synced to revoked",
    );
  } else {
    console.log("SKIP [TC-43-05..06] Set POLAR_TRIGGER_TEST=1 with `polar webhook listen` running");
  }

  // 6. Probe GET /api/polar/checkout?products=<MONTHLY_ID>
  const checkoutRes = await fetch(
    `${API_BASE}/api/polar/checkout?products=${MONTHLY_ID}&theme=dark`,
    {
      headers: { Cookie: cookieHeader },
      redirect: "manual",
    },
  );
  if (checkoutRes.status === 302) {
    const loc = checkoutRes.headers.get("location") || "";
    assert(loc.includes("polar.sh"), `Expected polar.sh redirect, got ${loc}`);
    console.log(`PASS [TC-43-07] GET /api/polar/checkout -> 302 ${loc}`);
  } else {
    const errText = await checkoutRes.text();
    console.log(
      `INFO [TC-43-07] GET /api/polar/checkout returned ${checkoutRes.status}: ${errText} (expected until Polar org review enables checkout_payments in production)`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
