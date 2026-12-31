import * as schema from "@trackerdo/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { organization } from "better-auth/plugins";
import { drizzle } from "drizzle-orm/d1";
import {
  notifyFounderOfNewSignup,
  sendEmailVerificationEmail,
  sendPasswordResetEmail,
  sendWelcomeEmail,
} from "./email.js";
import type { ApiEnv } from "./env.js";
import { isEmailVerificationRequired } from "./signup-security.js";

function normalizeOrigin(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "[::1]";
}

function resolveAuthBaseUrl(env: ApiEnv, request?: Request): string {
  const configured = normalizeOrigin(env.BETTER_AUTH_URL) ?? "http://localhost:8787";
  if (!request) return configured;
  try {
    const configuredUrl = new URL(configured);
    const requestUrl = new URL(request.url);
    if (isLoopbackHost(configuredUrl.hostname) && isLoopbackHost(requestUrl.hostname)) {
      return requestUrl.origin;
    }
  } catch {
    // Fall back to configured URL
  }
  return configured;
}

export function getTrustedOrigins(env: ApiEnv): string[] {
  const origins = new Set<string>([
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:4321",
    "http://localhost:4321",
    "http://127.0.0.1:8787",
    "http://localhost:8787",
    "https://trackerdo.com",
    "https://www.trackerdo.com",
    "https://app.trackerdo.com",
    "https://api.trackerdo.com",
    "https://mcp.trackerdo.com",
  ]);
  const webOrigin = normalizeOrigin(env.WEB_APP_ORIGIN);
  const authOrigin = normalizeOrigin(env.BETTER_AUTH_URL);
  if (webOrigin) origins.add(webOrigin);
  if (authOrigin) origins.add(authOrigin);
  return Array.from(origins);
}

function resolveWebAppUrl(env: ApiEnv, request?: Request, authBaseUrl?: string): string {
  const configured = normalizeOrigin(env.WEB_APP_ORIGIN) ?? "https://app.trackerdo.com";
  const requestOrigin = normalizeOrigin(request?.headers.get("Origin"));
  if (
    requestOrigin &&
    requestOrigin !== authBaseUrl &&
    getTrustedOrigins(env).includes(requestOrigin)
  ) {
    return requestOrigin;
  }
  return configured;
}

function ensureCallbackUrl(rawUrl: string, fallbackCallbackUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.get("callbackURL")?.trim()) {
      parsed.searchParams.set("callbackURL", fallbackCallbackUrl);
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

async function dispatchPostActivationNotifications(
  env: ApiEnv,
  user: { id: string; email?: string | null; name?: string | null },
  appUrl: string,
): Promise<void> {
  if (!user.email) return;
  const dedupKey = `user:welcome-sent:${user.id}`;
  try {
    const alreadySent = await env.SESSION_KV.get(dedupKey);
    if (alreadySent) return;
    await env.SESSION_KV.put(dedupKey, "1", { expirationTtl: 60 * 60 * 24 * 30 });
  } catch (err) {
    console.warn("[auth] failed welcome dedup check:", err);
  }

  const signedUpAtIso = new Date().toISOString();
  let totalUsers: number | null = null;
  try {
    const row = await env.DB.prepare("SELECT COUNT(*) AS total FROM user").first<{
      total: number;
    }>();
    if (typeof row?.total === "number") {
      totalUsers = row.total;
    }
  } catch (err) {
    console.warn("[founder-signup-alert] failed to count total users:", err);
  }

  await Promise.allSettled([
    sendWelcomeEmail(env, {
      to: user.email,
      name: user.name,
      appUrl,
    }).catch((err) => {
      console.error("[email] failed to send welcome email:", err);
    }),
    notifyFounderOfNewSignup(env, {
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      totalUsers,
      signedUpAtIso,
      appUrl,
    }),
  ]);
}

export function createAuth(env: ApiEnv, request?: Request, ctx?: ExecutionContext) {
  const db = drizzle(env.DB, { schema });
  const baseURL = resolveAuthBaseUrl(env, request);
  const baseHostname = (() => {
    try {
      return new URL(baseURL).hostname;
    } catch {
      return "";
    }
  })();
  const isLoopbackBase = isLoopbackHost(baseHostname);
  const configuredSecret = env.BETTER_AUTH_SECRET?.trim() ?? "";
  if (!isLoopbackBase && configuredSecret.length < 32) {
    throw new Error(
      "BETTER_AUTH_SECRET must be configured with at least 32 characters in non-loopback environments.",
    );
  }
  const secret = configuredSecret || "trackerdo-local-dev-secret-change-in-production-32chars";

  const socialProviders: {
    github?: { clientId: string; clientSecret: string };
    google?: { clientId: string; clientSecret: string; prompt?: "select_account" };
  } = {};
  if (env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim()) {
    socialProviders.github = {
      clientId: env.GITHUB_CLIENT_ID.trim(),
      clientSecret: env.GITHUB_CLIENT_SECRET.trim(),
    };
  }
  if (env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim()) {
    socialProviders.google = {
      clientId: env.GOOGLE_CLIENT_ID.trim(),
      clientSecret: env.GOOGLE_CLIENT_SECRET.trim(),
      prompt: "select_account",
    };
  }

  const isHttps = baseURL.startsWith("https://");
  const isTrackerDoProdDomain =
    isHttps && (baseHostname === "trackerdo.com" || baseHostname.endsWith(".trackerdo.com"));
  const webOrigin = normalizeOrigin(env.WEB_APP_ORIGIN);
  const isCrossSiteHttps =
    isHttps &&
    !isTrackerDoProdDomain &&
    Boolean(webOrigin?.startsWith("https://") && webOrigin !== baseURL);
  const requireEmailVerification = isEmailVerificationRequired(env);

  return betterAuth({
    baseURL,
    secret,
    trustedOrigins: getTrustedOrigins(env),
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.account,
        verification: schema.verification,
        organization: schema.organization,
        member: schema.member,
        invitation: schema.invitation,
      },
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      sendResetPassword: async ({ user, url }) => {
        const fallbackCallback = `${resolveWebAppUrl(env, request, baseURL)}/reset-password`;
        const resetUrl = ensureCallbackUrl(url, fallbackCallback);
        await sendPasswordResetEmail(env, {
          to: user.email,
          name: user.name,
          resetUrl,
          expiresMinutes: 60,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: requireEmailVerification,
      sendOnSignIn: false,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60 * 24,
      sendVerificationEmail: async ({ user, url }) => {
        const fallbackCallback = `${resolveWebAppUrl(env, request, baseURL)}/verify-email?verified=1`;
        const verifyUrl = ensureCallbackUrl(url, fallbackCallback);
        await sendEmailVerificationEmail(env, {
          to: user.email,
          name: user.name,
          verifyUrl,
          expiresHours: 24,
        });
      },
      afterEmailVerification: async (user) => {
        const appUrl = resolveWebAppUrl(env, request, baseURL);
        const task = dispatchPostActivationNotifications(env, user, appUrl);
        if (ctx) {
          ctx.waitUntil(task);
        } else {
          await task;
        }
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            if (!user.email) return;
            // For unverified email/password signups, defer welcome + founder alerts
            // until the user verifies their email so bot/spam signups cannot trigger them.
            if (requireEmailVerification && !user.emailVerified) {
              return;
            }
            const appUrl = resolveWebAppUrl(env, request, baseURL);
            const task = dispatchPostActivationNotifications(env, user, appUrl);
            if (ctx) {
              ctx.waitUntil(task);
            } else {
              await task;
            }
          },
        },
      },
    },
    socialProviders,
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ["google", "github"],
      },
    },
    user: {
      additionalFields: {
        role: {
          type: "string",
          defaultValue: "member",
          input: false,
        },
        timezone: {
          type: "string",
          required: false,
          input: false,
        },
        timezoneAutoDetect: {
          type: "boolean",
          defaultValue: true,
          input: false,
        },
        workdayRolloverHour: {
          type: "number",
          defaultValue: 0,
          input: false,
        },
      },
    },
    secondaryStorage: {
      get: async (key) => {
        const value = await env.SESSION_KV.get(key);
        return value ?? null;
      },
      getAndDelete: async (key) => {
        const value = await env.SESSION_KV.get(key);
        if (value !== null) {
          await env.SESSION_KV.delete(key);
        }
        return value ?? null;
      },
      increment: async (key, ttl) => {
        const currentRaw = await env.SESSION_KV.get(key);
        const next = (currentRaw ? Number.parseInt(currentRaw, 10) || 0 : 0) + 1;
        await env.SESSION_KV.put(key, String(next), {
          expirationTtl: Math.max(60, Math.ceil(ttl)),
        });
        return next;
      },
      set: async (key, value, ttl) => {
        if (typeof ttl === "number" && ttl > 0) {
          await env.SESSION_KV.put(key, value, {
            expirationTtl: Math.max(60, Math.ceil(ttl)),
          });
        } else {
          await env.SESSION_KV.put(key, value);
        }
      },
      delete: async (key) => {
        await env.SESSION_KV.delete(key);
      },
    },
    session: {
      cookieCache: {
        enabled: true,
        maxAge: 300,
        strategy: "compact",
      },
    },
    rateLimit: {
      enabled: true,
      storage: "secondary-storage",
      window: 60,
      max: 60,
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"],
      },
      useSecureCookies: isHttps,
      ...(isTrackerDoProdDomain
        ? {
            crossSubDomainCookies: {
              enabled: true,
              domain: ".trackerdo.com",
            },
          }
        : {}),
      ...(isCrossSiteHttps
        ? {
            defaultCookieAttributes: {
              sameSite: "none" as const,
              secure: true,
            },
          }
        : {}),
    },
    plugins: [organization()],
  });
}

export type TrackerDoAuth = ReturnType<typeof createAuth>;
