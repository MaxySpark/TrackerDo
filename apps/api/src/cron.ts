import * as schema from "@trackerdo/db";
import { integrations, worklogs } from "@trackerdo/db";
import { and, eq, gte, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createBackgroundJob } from "./background-jobs.js";
import type { ApiEnv } from "./env.js";

const AUTO_SYNC_INTERVAL_MS = 30 * 60_000;
const AUTO_SYNC_LOCK_TTL_SECONDS = 25 * 60;
const SYNCABLE_TASK_PROVIDERS = ["github", "jira", "gtasks", "mcp"] as const;

/**
 * Periodically triggers incremental `TaskSyncWorkflow` (every 30 minutes per user)
 * for connected GitHub, Jira, Google Tasks, and Custom MCP sources.
 * Uses a KV throttle key + deterministic bucket workflow ID to avoid duplicate runs.
 */
export async function runAutoSourceSyncCron(
  env: ApiEnv,
): Promise<{ checkedUsers: number; queuedWorkflows: number }> {
  const db = drizzle(env.DB, { schema });
  const nowMs = Date.now();
  const bucket = Math.floor(nowMs / AUTO_SYNC_INTERVAL_MS);

  const rows = await db
    .select({
      userId: integrations.userId,
      lastSyncedAt: integrations.lastSyncedAt,
    })
    .from(integrations)
    .where(
      and(
        eq(integrations.status, "connected"),
        inArray(integrations.provider, [...SYNCABLE_TASK_PROVIDERS]),
      ),
    );

  const dueUsers = new Set<string>();
  const allUsers = new Set<string>();

  for (const row of rows) {
    allUsers.add(row.userId);
    const lastMs = row.lastSyncedAt ? row.lastSyncedAt.getTime() : 0;
    if (!lastMs || nowMs - lastMs >= AUTO_SYNC_INTERVAL_MS) {
      dueUsers.add(row.userId);
    }
  }

  let queuedWorkflows = 0;

  for (const userId of dueUsers) {
    const lockKey = `cron:source-sync:${userId}`;
    const alreadyLocked = await env.SESSION_KV.get(lockKey).catch(() => null);
    if (alreadyLocked) continue;

    const workflowId = `cron-sync-${userId.slice(0, 10)}-${bucket}`;
    try {
      const job = await createBackgroundJob(env.DB, {
        userId,
        kind: "task_sync",
        title: "Auto-sync connected sources",
        sourceProvider: "all",
        externalRunId: workflowId,
        status: "queued",
        stage: "Scheduled background sync queued…",
        actionUrl: "/tasks",
      }).catch(() => null);
      await env.TASK_SYNC_WORKFLOW.create({
        id: workflowId,
        params: {
          userId,
          fullSync: false,
          jobId: job?.id,
        },
      });
      await env.SESSION_KV.put(lockKey, new Date(nowMs).toISOString(), {
        expirationTtl: AUTO_SYNC_LOCK_TTL_SECONDS,
      }).catch(() => undefined);
      queuedWorkflows += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (!msg.toLowerCase().includes("already exists")) {
        console.warn("[cron] auto source sync enqueue failed", { userId, error: msg });
      }
    }
  }

  return { checkedUsers: allUsers.size, queuedWorkflows };
}

/**
 * Generates a weekly summary digest JSON artifact in Cloudflare R2 across recent
 * worklogs (last 7 days). Triggered by the Worker's Friday 17:00 UTC Cron.
 */
export async function runWeeklyDigestCron(env: ApiEnv): Promise<{ key: string; entries: number }> {
  const db = drizzle(env.DB, { schema });
  const now = new Date();
  const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const sinceIso = sevenDaysAgo.toISOString().slice(0, 10);
  const todayIso = now.toISOString().slice(0, 10);

  const recentRows = await db
    .select({
      userId: worklogs.userId,
      date: worklogs.date,
      hoursLogged: worklogs.hoursLogged,
      wordCount: worklogs.wordCount,
      mood: worklogs.mood,
    })
    .from(worklogs)
    .where(gte(worklogs.date, sinceIso));

  const perUser = new Map<string, { daysLogged: number; totalHours: number; totalWords: number }>();

  for (const row of recentRows) {
    const prev = perUser.get(row.userId) ?? { daysLogged: 0, totalHours: 0, totalWords: 0 };
    prev.daysLogged += 1;
    prev.totalHours = Math.round((prev.totalHours + row.hoursLogged) * 100) / 100;
    prev.totalWords += row.wordCount;
    perUser.set(row.userId, prev);
  }

  const key = `digests/${todayIso}/weekly-summary.json`;
  const payload = {
    generatedAt: now.toISOString(),
    windowStart: sinceIso,
    windowEnd: todayIso,
    totalEntries: recentRows.length,
    usersSummarized: perUser.size,
    summaries: Array.from(perUser.entries()).map(([userId, stats]) => ({
      userId,
      ...stats,
    })),
  };

  await env.ASSETS_BUCKET.put(key, JSON.stringify(payload, null, 2), {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });

  return { key, entries: recentRows.length };
}

const ABANDONED_UNVERIFIED_USER_MAX_AGE_SECONDS = 48 * 60 * 60;

/**
 * Purges expired atomic D1 auth rate-limit buckets, expired single-use signup
 * challenge records, and abandoned unverified email-only user accounts (>48h old).
 */
export async function cleanupAuthSecurityStateCron(env: ApiEnv): Promise<{
  deletedRateLimits: number;
  deletedChallenges: number;
  deletedAbandonedUsers: number;
}> {
  const nowMs = Date.now();
  // user.created_at uses Drizzle integer({ mode: "timestamp" }) -> Unix seconds
  const abandonedCutoffSec = Math.floor(nowMs / 1000) - ABANDONED_UNVERIFIED_USER_MAX_AGE_SECONDS;

  const [rlRes, chRes, userRes] = await Promise.all([
    env.DB.prepare("DELETE FROM auth_rate_limits WHERE reset_at < ?1").bind(nowMs).run(),
    env.DB.prepare("DELETE FROM used_signup_challenges WHERE expires_at < ?1").bind(nowMs).run(),
    env.DB.prepare(
      "DELETE FROM user WHERE email_verified = 0 AND created_at < ?1 AND NOT EXISTS (SELECT 1 FROM account WHERE account.user_id = user.id AND account.provider_id != 'credential')",
    )
      .bind(abandonedCutoffSec)
      .run(),
  ]);

  return {
    deletedRateLimits: rlRes.meta?.changes ?? 0,
    deletedChallenges: chRes.meta?.changes ?? 0,
    deletedAbandonedUsers: userRes.meta?.changes ?? 0,
  };
}
