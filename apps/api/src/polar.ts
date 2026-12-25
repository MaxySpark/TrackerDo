import { createPolar, type Environment, errors, webhooks } from "@polar-sh/sdk/2026-10";
import type {
  BillingInterval,
  BillingPlanKind,
  BillingPlanOption,
  BillingStatusResult,
  BillingSubscriptionStatus,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import { billingAccounts, polarWebhookEvents, user as userTable } from "@trackerdo/db";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createAuth, getTrustedOrigins } from "./auth.js";
import type { ApiEnv } from "./env.js";

export const TRIAL_DAYS_TOTAL = 14;
const PRO_MONTHLY_CENTS = 1000;
const PRO_YEARLY_CENTS = 9600;
const PRO_YEARLY_SAVINGS_PERCENT = 20;

export function resolvePolarEnvironment(env: ApiEnv): Environment {
  return env.POLAR_ENVIRONMENT?.trim().toLowerCase() === "sandbox" ? "sandbox" : "production";
}

export function isPolarConfigured(env: ApiEnv): boolean {
  return Boolean(env.POLAR_ACCESS_TOKEN?.trim());
}

export function createPolarClient(env: ApiEnv) {
  const accessToken = env.POLAR_ACCESS_TOKEN?.trim();
  if (!accessToken) {
    throw new Error("POLAR_ACCESS_TOKEN is not configured");
  }
  return createPolar({
    accessToken,
    environment: resolvePolarEnvironment(env),
  });
}

export function getBillingPlanOptions(env: ApiEnv): BillingPlanOption[] {
  return [
    {
      key: "monthly",
      name: "TrackerDo Pro Monthly",
      productId: env.POLAR_PRODUCT_PRO_MONTHLY_ID?.trim() || null,
      interval: "month",
      priceCents: PRO_MONTHLY_CENTS,
      currency: "usd",
      savingsPercent: 0,
    },
    {
      key: "yearly",
      name: "TrackerDo Pro Yearly",
      productId: env.POLAR_PRODUCT_PRO_YEARLY_ID?.trim() || null,
      interval: "year",
      priceCents: PRO_YEARLY_CENTS,
      currency: "usd",
      savingsPercent: PRO_YEARLY_SAVINGS_PERCENT,
    },
  ];
}

export function resolveProductIds(env: ApiEnv, requested: string[]): string[] {
  const monthlyId = env.POLAR_PRODUCT_PRO_MONTHLY_ID?.trim();
  const yearlyId = env.POLAR_PRODUCT_PRO_YEARLY_ID?.trim();

  const resolved: string[] = [];
  for (const raw of requested) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (trimmed === "monthly" && monthlyId) {
      resolved.push(monthlyId);
    } else if (trimmed === "yearly" && yearlyId) {
      resolved.push(yearlyId);
    } else {
      resolved.push(trimmed);
    }
  }
  return Array.from(new Set(resolved));
}

function resolveWebOrigin(env: ApiEnv, request?: Request): string {
  const configured = env.WEB_APP_ORIGIN?.trim().replace(/\/+$/, "") || "https://app.trackerdo.com";
  if (!request) return configured;
  const headerOrigin = request.headers.get("Origin")?.trim().replace(/\/+$/, "");
  if (headerOrigin && getTrustedOrigins(env).includes(headerOrigin)) {
    return headerOrigin;
  }
  const referer = request.headers.get("Referer")?.trim();
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;
      if (getTrustedOrigins(env).includes(refOrigin)) {
        return refOrigin;
      }
    } catch {
      // Ignore malformed referer
    }
  }
  return configured;
}

function extractClientIp(request?: Request): string | undefined {
  if (!request) return undefined;
  return (
    request.headers.get("cf-connecting-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip")?.trim() ||
    undefined
  );
}

function parseIsoDate(raw: unknown): Date | null {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return null;
}

function mapPolarInterval(
  raw: unknown,
  env: ApiEnv,
  productId?: string | null,
): BillingInterval | null {
  if (raw === "month" || raw === "year") return raw;
  if (productId && productId === env.POLAR_PRODUCT_PRO_MONTHLY_ID?.trim()) return "month";
  if (productId && productId === env.POLAR_PRODUCT_PRO_YEARLY_ID?.trim()) return "year";
  return null;
}

function mapPolarSubscriptionStatus(raw: unknown): BillingSubscriptionStatus {
  switch (raw) {
    case "active":
      return "active";
    case "trialing":
      return "trialing";
    case "canceled":
      return "canceled";
    case "past_due":
    case "unpaid":
      return "past_due";
    case "incomplete":
    case "incomplete_expired":
      return "incomplete";
    case "revoked":
      return "revoked";
    default:
      return "none";
  }
}

export async function createPolarCheckoutSession(
  env: ApiEnv,
  opts: {
    products: string[];
    user?: { id: string; email: string; name?: string | null } | null;
    customerEmail?: string;
    discountId?: string;
    theme?: "light" | "dark";
    request?: Request;
  },
): Promise<{ url: string; checkoutId: string }> {
  const polar = createPolarClient(env);
  const productIds = resolveProductIds(env, opts.products);
  if (productIds.length === 0) {
    throw new Error("No valid Polar product ID configured or provided");
  }

  const webOrigin = resolveWebOrigin(env, opts.request);
  const successUrl = `${webOrigin}/billing/success?checkout_id={CHECKOUT_ID}`;
  const returnUrl = `${webOrigin}/billing`;

  const checkout = await polar.checkouts.create({
    products: productIds,
    success_url: successUrl,
    return_url: returnUrl,
    external_customer_id: opts.user?.id ?? undefined,
    customer_email: opts.user?.email ?? opts.customerEmail ?? undefined,
    customer_name: opts.user?.name ?? undefined,
    customer_ip_address: extractClientIp(opts.request),
    discount_id: opts.discountId ?? undefined,
    allow_discount_codes: true,
  });

  const redirectUrl = new URL(checkout.url);
  if (opts.theme === "light" || opts.theme === "dark") {
    redirectUrl.searchParams.set("theme", opts.theme);
  }

  return {
    url: redirectUrl.toString(),
    checkoutId: checkout.id,
  };
}

export async function createPolarPortalSession(
  env: ApiEnv,
  opts: {
    userId: string;
    polarCustomerId?: string | null;
    request?: Request;
  },
): Promise<{ url: string }> {
  const polar = createPolarClient(env);
  const returnUrl = `${resolveWebOrigin(env, opts.request)}/billing`;

  const session = opts.polarCustomerId
    ? await polar.customerSessions.create({
        customer_id: opts.polarCustomerId,
        return_url: returnUrl,
      })
    : await polar.customerSessions.create({
        external_customer_id: opts.userId,
        return_url: returnUrl,
      });

  return { url: session.customer_portal_url };
}

async function resolveSessionUser(
  request: Request,
  env: ApiEnv,
): Promise<{ id: string; email: string; name: string } | null> {
  try {
    const auth = createAuth(env, request);
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.user?.id) return null;
    return {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
    };
  } catch {
    return null;
  }
}

/**
 * Canonical Web Standards Checkout endpoint (GET /api/polar/checkout?products=...)
 * 302-redirects to Polar hosted checkout. Uses server-side Better Auth user ID.
 */
export async function handlePolarCheckout(request: Request, env: ApiEnv): Promise<Response> {
  if (request.method !== "GET") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }
  if (!isPolarConfigured(env)) {
    return Response.json({ error: "Polar billing is not configured" }, { status: 503 });
  }

  const url = new URL(request.url);
  const rawProducts = url.searchParams.getAll("products");
  const planAlias = url.searchParams.get("plan");
  const requested = rawProducts.length > 0 ? rawProducts : planAlias ? [planAlias] : ["monthly"];

  const productIds = resolveProductIds(env, requested);
  if (productIds.length === 0) {
    return Response.json({ error: "Missing products in query params" }, { status: 400 });
  }

  const sessionUser = await resolveSessionUser(request, env);
  const themeParam = url.searchParams.get("theme");
  const theme = themeParam === "light" || themeParam === "dark" ? themeParam : undefined;

  try {
    const { url: checkoutUrl } = await createPolarCheckoutSession(env, {
      products: productIds,
      user: sessionUser,
      customerEmail: sessionUser?.email ?? url.searchParams.get("customer_email") ?? undefined,
      discountId: url.searchParams.get("discount_id") ?? undefined,
      theme,
      request,
    });
    return Response.redirect(checkoutUrl, 302);
  } catch (err) {
    console.error("[polar] checkout creation failed:", err);
    const message = err instanceof Error ? err.message : "Failed to create Polar checkout";
    return Response.json({ error: message }, { status: 500 });
  }
}

/**
 * Canonical Web Standards Customer Portal endpoint (GET /api/polar/portal)
 * Requires authenticated Better Auth session and 302-redirects to Polar Customer Portal.
 */
export async function handlePolarPortal(request: Request, env: ApiEnv): Promise<Response> {
  if (request.method !== "GET") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }
  if (!isPolarConfigured(env)) {
    return Response.json({ error: "Polar billing is not configured" }, { status: 503 });
  }

  const sessionUser = await resolveSessionUser(request, env);
  if (!sessionUser) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const db = drizzle(env.DB, { schema });
    const [acct] = await db
      .select({ polarCustomerId: billingAccounts.polarCustomerId })
      .from(billingAccounts)
      .where(eq(billingAccounts.userId, sessionUser.id))
      .limit(1);

    const { url: portalUrl } = await createPolarPortalSession(env, {
      userId: sessionUser.id,
      polarCustomerId: acct?.polarCustomerId ?? null,
      request,
    });
    return Response.redirect(portalUrl, 302);
  } catch (err) {
    if (err instanceof errors.ResourceNotFound) {
      return Response.json(
        { error: "No Polar billing profile exists for this account yet." },
        { status: 404 },
      );
    }
    console.error("[polar] portal creation failed:", err);
    return Response.json(
      { error: "Failed to create Polar customer portal session" },
      { status: 500 },
    );
  }
}

async function resolveUserIdFromPolarCustomer(
  db: ReturnType<typeof drizzle<typeof schema>>,
  opts: {
    externalId?: string | null;
    polarCustomerId?: string | null;
    email?: string | null;
  },
): Promise<string | null> {
  if (opts.externalId?.trim()) {
    const [found] = await db
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.id, opts.externalId.trim()))
      .limit(1);
    if (found) return found.id;
  }

  if (opts.polarCustomerId?.trim()) {
    const [byCustomer] = await db
      .select({ userId: billingAccounts.userId })
      .from(billingAccounts)
      .where(eq(billingAccounts.polarCustomerId, opts.polarCustomerId.trim()))
      .limit(1);
    if (byCustomer) return byCustomer.userId;
  }

  if (opts.email?.trim()) {
    const [byEmail] = await db
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.email, opts.email.trim().toLowerCase()))
      .limit(1);
    if (byEmail) return byEmail.id;
  }

  return null;
}

async function upsertBillingAccount(
  db: ReturnType<typeof drizzle<typeof schema>>,
  userId: string,
  patch: Partial<typeof billingAccounts.$inferInsert>,
): Promise<void> {
  const now = new Date();
  const [existing] = await db
    .select({ userId: billingAccounts.userId })
    .from(billingAccounts)
    .where(eq(billingAccounts.userId, userId))
    .limit(1);

  if (existing) {
    await db
      .update(billingAccounts)
      .set({ ...patch, lastSyncedAt: now, updatedAt: now })
      .where(eq(billingAccounts.userId, userId));
  } else {
    await db.insert(billingAccounts).values({
      userId,
      plan: patch.plan ?? "trial",
      status: patch.status ?? "trialing",
      cancelAtPeriodEnd: patch.cancelAtPeriodEnd ?? false,
      polarCustomerId: patch.polarCustomerId ?? null,
      polarSubscriptionId: patch.polarSubscriptionId ?? null,
      polarProductId: patch.polarProductId ?? null,
      billingInterval: patch.billingInterval ?? null,
      currentPeriodStart: patch.currentPeriodStart ?? null,
      currentPeriodEnd: patch.currentPeriodEnd ?? null,
      lastOrderId: patch.lastOrderId ?? null,
      lastOrderAmountCents: patch.lastOrderAmountCents ?? null,
      lastOrderCurrency: patch.lastOrderCurrency ?? null,
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }
}

/**
 * Canonical Web Standards Public Webhook endpoint (POST /api/polar/webhook).
 * Verifies raw body + Standard Webhooks signature via @polar-sh/sdk/2026-10,
 * deduplicates by `webhook-id` header in D1, and syncs billing state.
 */
export async function handlePolarWebhook(request: Request, env: ApiEnv): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ received: false, error: "Method not allowed" }, { status: 405 });
  }

  const webhookSecret = env.POLAR_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    console.error("[polar] POLAR_WEBHOOK_SECRET is not configured");
    return Response.json(
      { received: false, error: "Webhook secret not configured" },
      { status: 500 },
    );
  }

  const body = await request.text();
  const webhookId = request.headers.get("webhook-id") ?? "";
  const headers = {
    "webhook-id": webhookId,
    "webhook-timestamp": request.headers.get("webhook-timestamp") ?? "",
    "webhook-signature": request.headers.get("webhook-signature") ?? "",
  };

  let event: webhooks.WebhookPayload;
  try {
    event = await webhooks.validateEvent(body, headers, webhookSecret);
  } catch (error) {
    if (error instanceof webhooks.PolarWebhookVerificationError) {
      return Response.json({ received: false }, { status: 403 });
    }
    if (error instanceof webhooks.PolarWebhookUnknownTypeError) {
      // Signed, but an event type this SDK version does not recognize. Acknowledge so Polar doesn't retry.
      return Response.json({ received: true }, { status: 202 });
    }
    if (error instanceof webhooks.PolarWebhookError) {
      return Response.json({ received: false }, { status: 400 });
    }
    throw error;
  }

  const db = drizzle(env.DB, { schema });

  // Deduplicate strictly on the `webhook-id` header (never on event.data.id)
  if (webhookId) {
    const [alreadyProcessed] = await db
      .select({ webhookId: polarWebhookEvents.webhookId })
      .from(polarWebhookEvents)
      .where(eq(polarWebhookEvents.webhookId, webhookId))
      .limit(1);
    if (alreadyProcessed) {
      return Response.json({ received: true, duplicate: true }, { status: 202 });
    }
  }

  let matchedUserId: string | null = null;

  switch (event.type) {
    case "order.paid": {
      const order = event.data;
      const userId = await resolveUserIdFromPolarCustomer(db, {
        externalId: order.customer?.external_id,
        polarCustomerId: order.customer_id,
        email: order.customer?.email,
      });
      matchedUserId = userId;
      if (userId) {
        const productId = order.product_id ?? null;
        await upsertBillingAccount(db, userId, {
          polarCustomerId: order.customer_id,
          polarSubscriptionId: order.subscription_id ?? undefined,
          polarProductId: productId ?? undefined,
          plan: "pro",
          status: "active",
          billingInterval: mapPolarInterval(order.subscription?.recurring_interval, env, productId),
          lastOrderId: order.id,
          lastOrderAmountCents: order.total_amount,
          lastOrderCurrency: order.currency,
        });
      }
      break;
    }

    case "subscription.created":
    case "subscription.updated":
    case "subscription.active":
    case "subscription.canceled":
    case "subscription.uncanceled":
    case "subscription.revoked": {
      const sub = event.data;
      const userId = await resolveUserIdFromPolarCustomer(db, {
        externalId: sub.customer?.external_id,
        polarCustomerId: sub.customer_id,
        email: sub.customer?.email,
      });
      matchedUserId = userId;
      if (userId) {
        const mappedStatus =
          event.type === "subscription.revoked"
            ? "revoked"
            : event.type === "subscription.active"
              ? "active"
              : mapPolarSubscriptionStatus(sub.status);
        const isEntitled =
          mappedStatus === "active" ||
          mappedStatus === "trialing" ||
          (mappedStatus === "canceled" &&
            sub.cancel_at_period_end &&
            Boolean(
              sub.current_period_end && new Date(sub.current_period_end).getTime() > Date.now(),
            ));

        await upsertBillingAccount(db, userId, {
          polarCustomerId: sub.customer_id,
          polarSubscriptionId: sub.id,
          polarProductId: sub.product_id,
          plan: isEntitled ? "pro" : "free",
          status: mappedStatus,
          billingInterval: mapPolarInterval(sub.recurring_interval, env, sub.product_id),
          cancelAtPeriodEnd: Boolean(sub.cancel_at_period_end),
          currentPeriodStart: parseIsoDate(sub.current_period_start),
          currentPeriodEnd: parseIsoDate(sub.current_period_end),
        });
      }
      break;
    }

    case "customer.state_changed": {
      const state = event.data;
      const userId = await resolveUserIdFromPolarCustomer(db, {
        externalId: state.external_id,
        polarCustomerId: state.id,
        email: state.email,
      });
      matchedUserId = userId;
      if (userId) {
        const activeSub = state.active_subscriptions?.[0] ?? null;
        if (activeSub) {
          await upsertBillingAccount(db, userId, {
            polarCustomerId: state.id,
            polarSubscriptionId: activeSub.id,
            polarProductId: activeSub.product_id,
            plan: "pro",
            status: mapPolarSubscriptionStatus(activeSub.status),
            billingInterval: mapPolarInterval(
              activeSub.recurring_interval,
              env,
              activeSub.product_id,
            ),
            cancelAtPeriodEnd: Boolean(activeSub.cancel_at_period_end),
            currentPeriodStart: parseIsoDate(activeSub.current_period_start),
            currentPeriodEnd: parseIsoDate(activeSub.current_period_end),
          });
        } else {
          await upsertBillingAccount(db, userId, {
            polarCustomerId: state.id,
            plan: "free",
            status: "revoked",
            cancelAtPeriodEnd: false,
          });
        }
      }
      break;
    }

    default:
      break;
  }

  if (webhookId) {
    await db
      .insert(polarWebhookEvents)
      .values({
        webhookId,
        eventType: event.type,
        payloadSummary: JSON.stringify({
          eventType: event.type,
          matchedUserId,
        }),
        processedAt: new Date(),
      })
      .onConflictDoNothing();
  }

  return Response.json({ received: true }, { status: 202 });
}

export async function getUserBillingStatus(
  env: ApiEnv,
  userId: string,
): Promise<BillingStatusResult> {
  const db = drizzle(env.DB, { schema });
  const [[userRow], [acct]] = await Promise.all([
    db
      .select({ id: userTable.id, createdAt: userTable.createdAt })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1),
    db.select().from(billingAccounts).where(eq(billingAccounts.userId, userId)).limit(1),
  ]);

  const createdAt = userRow?.createdAt ? new Date(userRow.createdAt) : new Date();
  const trialEndsDate = new Date(createdAt.getTime() + TRIAL_DAYS_TOTAL * 24 * 60 * 60 * 1000);
  const msRemaining = trialEndsDate.getTime() - Date.now();
  const trialDaysRemaining = Math.max(0, Math.ceil(msRemaining / (24 * 60 * 60 * 1000)));
  const isTrialActive = trialDaysRemaining > 0;

  const hasPaidPro =
    acct?.plan === "pro" &&
    (acct.status === "active" ||
      acct.status === "trialing" ||
      (acct.status === "canceled" &&
        Boolean(acct.currentPeriodEnd && acct.currentPeriodEnd.getTime() > Date.now())));

  let effectivePlan: BillingPlanKind;
  let effectiveStatus: BillingSubscriptionStatus;

  if (hasPaidPro && acct) {
    effectivePlan = "pro";
    effectiveStatus = acct.status;
  } else if (isTrialActive) {
    effectivePlan = "trial";
    effectiveStatus =
      acct?.status === "past_due" || acct?.status === "revoked" || acct?.status === "canceled"
        ? acct.status
        : "trialing";
  } else {
    effectivePlan = "free";
    effectiveStatus = acct?.status ?? "none";
  }

  return {
    configured: isPolarConfigured(env),
    environment: resolvePolarEnvironment(env),
    plan: effectivePlan,
    status: effectiveStatus,
    hasActiveAccess: !isPolarConfigured(env) || hasPaidPro || isTrialActive,
    isTrialActive: !hasPaidPro && isTrialActive,
    trialDaysTotal: TRIAL_DAYS_TOTAL,
    trialDaysRemaining: hasPaidPro ? 0 : trialDaysRemaining,
    trialEndsAt: trialEndsDate.toISOString(),
    billingInterval: acct?.billingInterval ?? null,
    polarCustomerId: acct?.polarCustomerId ?? null,
    polarSubscriptionId: acct?.polarSubscriptionId ?? null,
    polarProductId: acct?.polarProductId ?? null,
    cancelAtPeriodEnd: acct?.cancelAtPeriodEnd ?? false,
    currentPeriodStart: acct?.currentPeriodStart ? acct.currentPeriodStart.toISOString() : null,
    currentPeriodEnd: acct?.currentPeriodEnd ? acct.currentPeriodEnd.toISOString() : null,
    lastOrderId: acct?.lastOrderId ?? null,
    lastOrderAmountCents: acct?.lastOrderAmountCents ?? null,
    lastOrderCurrency: acct?.lastOrderCurrency ?? null,
    lastSyncedAt: acct?.lastSyncedAt ? acct.lastSyncedAt.toISOString() : null,
    plans: getBillingPlanOptions(env),
  };
}

export async function syncUserBillingFromPolar(
  env: ApiEnv,
  userId: string,
  checkoutId?: string,
): Promise<BillingStatusResult> {
  if (!isPolarConfigured(env)) {
    return getUserBillingStatus(env, userId);
  }

  const polar = createPolarClient(env);
  const db = drizzle(env.DB, { schema });

  try {
    if (checkoutId?.trim()) {
      const checkout = await polar.checkouts.get(checkoutId.trim());
      if (
        checkout.status === "succeeded" &&
        (!checkout.external_customer_id || checkout.external_customer_id === userId)
      ) {
        const productId = checkout.product_id ?? null;
        await upsertBillingAccount(db, userId, {
          polarCustomerId: checkout.customer_id ?? undefined,
          polarProductId: productId ?? undefined,
          plan: "pro",
          status: "active",
          billingInterval: mapPolarInterval(null, env, productId),
        });
      }
    }
  } catch (err) {
    console.warn("[polar] checkout lookup during sync skipped:", err);
  }

  try {
    const state = await polar.customers.getStateExternal(userId);
    const activeSub = state.active_subscriptions?.[0] ?? null;
    if (activeSub) {
      await upsertBillingAccount(db, userId, {
        polarCustomerId: state.id,
        polarSubscriptionId: activeSub.id,
        polarProductId: activeSub.product_id,
        plan: "pro",
        status: mapPolarSubscriptionStatus(activeSub.status),
        billingInterval: mapPolarInterval(activeSub.recurring_interval, env, activeSub.product_id),
        cancelAtPeriodEnd: Boolean(activeSub.cancel_at_period_end),
        currentPeriodStart: parseIsoDate(activeSub.current_period_start),
        currentPeriodEnd: parseIsoDate(activeSub.current_period_end),
      });
    } else {
      const [existing] = await db
        .select()
        .from(billingAccounts)
        .where(eq(billingAccounts.userId, userId))
        .limit(1);
      if (existing) {
        await upsertBillingAccount(db, userId, {
          polarCustomerId: state.id,
          plan: "free",
          status: "revoked",
          cancelAtPeriodEnd: false,
        });
      }
    }
  } catch (err) {
    if (!(err instanceof errors.ResourceNotFound)) {
      console.warn("[polar] getStateExternal failed during sync:", err);
    }
  }

  return getUserBillingStatus(env, userId);
}
