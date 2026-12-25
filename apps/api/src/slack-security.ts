import * as schema from "@trackerdo/db";
import { integrations } from "@trackerdo/db";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { ApiEnv } from "./env.js";
import { parseJsonSafe } from "./integration-helpers.js";

const MAX_TIMESTAMP_SKEW_SECONDS = 300;
const DEDUP_TTL_SECONDS = 300;

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function computeSlackSignature(
  signingSecret: string,
  timestamp: string,
  rawBody: string,
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(signingSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const baseString = `v0:${timestamp}:${rawBody}`;
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(baseString));
  const hex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `v0=${hex}`;
}

async function collectCandidateSigningSecrets(
  env: ApiEnv,
  teamId?: string | null,
): Promise<string[]> {
  const secrets = new Set<string>();
  if (env.SLACK_SIGNING_SECRET?.trim()) {
    secrets.add(env.SLACK_SIGNING_SECRET.trim());
  }
  try {
    const db = drizzle(env.DB, { schema });
    const rows = await db
      .select({ configJson: integrations.configJson })
      .from(integrations)
      .where(eq(integrations.provider, "slack"));

    for (const row of rows) {
      const cfg = parseJsonSafe<{ signingSecret?: string; teamId?: string | null }>(
        row.configJson,
        {},
      );
      if (cfg.signingSecret?.trim()) {
        if (!teamId || !cfg.teamId || cfg.teamId === teamId) {
          secrets.add(cfg.signingSecret.trim());
        }
      }
    }
  } catch {
    // Ignore DB lookup failures; fall back to env secret
  }
  return Array.from(secrets);
}

export interface SlackVerificationResult {
  ok: boolean;
  reason?: string;
  isDuplicateRetry?: boolean;
}

export async function verifySlackHttpRequest(
  request: Request,
  rawBody: string,
  env: ApiEnv,
  teamIdHint?: string | null,
): Promise<SlackVerificationResult> {
  const allowUnsigned = env.SLACK_ALLOW_UNSIGNED_DEV === "true";
  const timestamp = request.headers.get("X-Slack-Request-Timestamp")?.trim() ?? "";
  const signature = request.headers.get("X-Slack-Signature")?.trim() ?? "";
  const retryNum = request.headers.get("X-Slack-Retry-Num")?.trim() ?? "";

  if (!signature || !timestamp) {
    if (allowUnsigned) {
      return { ok: true };
    }
    return { ok: false, reason: "Missing X-Slack-Signature or X-Slack-Request-Timestamp header." };
  }

  const tsSeconds = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(tsSeconds)) {
    return { ok: false, reason: "Invalid X-Slack-Request-Timestamp." };
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - tsSeconds) > MAX_TIMESTAMP_SKEW_SECONDS) {
    return { ok: false, reason: "Slack request timestamp is outside the 5-minute replay window." };
  }

  const secrets = await collectCandidateSigningSecrets(env, teamIdHint);
  if (secrets.length === 0) {
    if (allowUnsigned) {
      return { ok: true };
    }
    return {
      ok: false,
      reason: "Slack Signing Secret is not configured on this server or workspace.",
    };
  }

  let matched = false;
  for (const secret of secrets) {
    const expected = await computeSlackSignature(secret, timestamp, rawBody);
    if (timingSafeEqualHex(expected, signature)) {
      matched = true;
      break;
    }
  }

  if (!matched) {
    return { ok: false, reason: "Invalid Slack request signature." };
  }

  // Deduplicate Slack automatic retries (e.g., if a cold start took >3s)
  if (retryNum) {
    const dedupKey = `slack:dedup:${signature.slice(0, 48)}`;
    const alreadySeen = await env.SESSION_KV.get(dedupKey).catch(() => null);
    if (alreadySeen) {
      return { ok: true, isDuplicateRetry: true };
    }
    await env.SESSION_KV.put(dedupKey, "1", { expirationTtl: DEDUP_TTL_SECONDS }).catch(
      () => undefined,
    );
  } else {
    const dedupKey = `slack:dedup:${signature.slice(0, 48)}`;
    await env.SESSION_KV.put(dedupKey, "1", { expirationTtl: DEDUP_TTL_SECONDS }).catch(
      () => undefined,
    );
  }

  return { ok: true };
}
