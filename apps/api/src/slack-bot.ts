import type {
  CreateSlackAutoUpdateInput,
  RunSlackAutoUpdateResult,
  SlackAutoUpdateItem,
  SlackBotActivityEvent,
  SlackBotPairCodeResult,
  SlackBotPrefs,
  SlackBotSimulateInput,
  SlackBotSimulateResult,
  SlackBotStatusResult,
  SlackBotUpdatePrefsInput,
  TaskPriority,
  UpdateSlackAutoUpdateInput,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import {
  approvalRequests,
  devinSessions,
  externalTasks,
  integrations,
  projects,
  type SlackAutoUpdateRow,
  slackAutoUpdates,
  slackUserLinks,
  teamFeedItems,
  user as userTable,
  worklogs,
  worklogTaskLinks,
} from "@trackerdo/db";
import {
  getZonedDateTimeParts,
  normalizeTimeZone,
  shiftDateIso,
  todayWorkdayIso,
} from "@trackerdo/domain";
import {
  buildAddTaskModal,
  buildAppHomeView,
  buildApprovalCardBlocks,
  buildDecisionReasonModal,
  buildEditDevinApprovalModal,
  buildFocusSprintBlocks,
  buildHelpBlocks,
  buildLogWorkModal,
  buildRequestApprovalModal,
  buildStandupPreviewBlocks,
  buildTaskCreatedBlocks,
  clipSlackText,
  formatStandupSlackMessage,
  getSlackPermalink,
  getSlackUserInfo,
  openSlackModal,
  publishSlackHomeView,
  respondToSlackUrl,
  type SlackBlock,
  type SlackClientConfig,
  sendDevinMessage,
  sendSlackMessage,
} from "@trackerdo/integrations";
import { and, asc, desc, eq, gte, isNull, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { computeNextRunAt } from "./agent-runner.js";
import {
  askAgenticBrain,
  defaultToneForProfile,
  generateProjectUpdateDraft,
  generateStandupDraft,
  runD1TaskFtsSearch,
} from "./ai-engine.js";
import {
  createApprovalRequest,
  decideApprovalRequest,
  listApprovalsForUser,
  toApprovalCardData,
} from "./approvals.js";
import { createBackgroundJob } from "./background-jobs.js";
import { invalidateStatsCache } from "./cache.js";
import type { ApiEnv } from "./env.js";
import {
  dispatchTaskToDevin,
  extractSlackClientConfig,
  listUserSlackWorkspaces,
  loadUserDevinIntegration,
  loadUserSlackIntegration,
  parseJsonSafe,
} from "./integration-helpers.js";
import { ensureUserDefaultProject, resolveProjectFromSlackContext } from "./project-helpers.js";
import { verifySlackHttpRequest } from "./slack-security.js";
import { loadUserTimePrefs } from "./time-prefs.js";
import { computeStreak, countWords, monthOfDate, sha256Hex } from "./utils.js";

const PAIR_CODE_TTL_SECONDS = 600;
const MAX_RECENT_EVENTS = 15;
const DONE_STATUS_SET = new Set(["done", "closed", "merged", "completed", "resolved", "cancelled"]);

function prefsKvKey(userId: string): string {
  return `slack-bot:prefs:${userId}`;
}

function eventsKvKey(userId: string): string {
  return `slack-bot:events:${userId}`;
}

function pairCodeKvKey(code: string): string {
  return `slack-bot:pair:${code}`;
}

function activePairKvKey(userId: string): string {
  return `slack-bot:active-pair:${userId}`;
}

function homeBoardKvKey(userId: string): string {
  return `slack-bot:home-board:${userId}`;
}

function standupPostKvKey(token: string): string {
  return `slack-bot:standup-post:${token}`;
}

async function listActiveBoardsForSlack(
  env: ApiEnv,
  userId: string,
): Promise<Array<{ id: string; name: string; slug: string; isDefault: boolean }>> {
  const db = drizzle(env.DB, { schema });
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      slug: projects.slug,
      isDefault: projects.isDefault,
    })
    .from(projects)
    .where(and(eq(projects.userId, userId), isNull(projects.archivedAt)))
    .orderBy(asc(projects.sortOrder), asc(projects.createdAt))
    .limit(50);

  if (rows.length > 0) {
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      isDefault: Boolean(r.isDefault),
    }));
  }

  const fallback = await ensureUserDefaultProject(env.DB, userId);
  return [{ id: fallback.id, name: fallback.name, slug: fallback.slug, isDefault: true }];
}

async function resolveUserTodayIso(
  env: ApiEnv,
  userId: string,
  overrideTimeZone?: string | null,
): Promise<string> {
  const timePrefs = await loadUserTimePrefs(env.DB, userId, overrideTimeZone);
  const trimmedOverride = overrideTimeZone?.trim();
  const effectiveTz =
    trimmedOverride && trimmedOverride !== "UTC"
      ? normalizeTimeZone(trimmedOverride, timePrefs.timezone)
      : timePrefs.timezone;
  return todayWorkdayIso(effectiveTz, timePrefs.workdayRolloverHour);
}

function getApiBaseUrl(env: ApiEnv): string {
  return (env.BETTER_AUTH_URL || "https://api.trackerdo.com").replace(/\/$/, "");
}

function getWebOrigin(env: ApiEnv): string {
  return (env.WEB_APP_ORIGIN || "https://app.trackerdo.com").replace(/\/$/, "");
}

export function buildSlackAppManifestYaml(apiBaseUrl: string): string {
  const base = apiBaseUrl.replace(/\/$/, "");
  return [
    "display_information:",
    "  name: TrackerDo",
    "  description: Multi-board tasks, worklogs, standups, AI Brain & Devin in Slack",
    '  background_color: "#6647F0"',
    "features:",
    "  app_home:",
    "    home_tab_enabled: true",
    "    messages_tab_enabled: true",
    "    messages_tab_read_only_enabled: false",
    "  bot_user:",
    "    display_name: TrackerDo",
    "    always_online: true",
    "  shortcuts:",
    "    - name: Save as TrackerDo Task",
    "      type: message",
    "      callback_id: save_as_task",
    "      description: Create a TrackerDo task from this Slack message",
    "    - name: Log to TrackerDo Worklog",
    "      type: message",
    "      callback_id: log_to_worklog",
    "      description: Append this Slack message to today's TrackerDo worklog",
    "  slash_commands:",
    "    - command: /trackerdo",
    `      url: ${base}/api/v1/slack/commands`,
    "      description: Multi-board tasks, worklogs, standups, Devin & AI Brain",
    "      usage_hint: boards | add | log | update | standup | autopost | devin | ask | help",
    "      should_escape: false",
    "oauth_config:",
    "  redirect_urls:",
    `    - ${base}/api/v1/integrations/oauth/slack/callback`,
    "  scopes:",
    "    bot:",
    "      - app_mentions:read",
    "      - channels:read",
    "      - chat:write",
    "      - commands",
    "      - groups:read",
    "      - im:history",
    "      - im:read",
    "      - im:write",
    "      - users:read",
    "      - users:read.email",
    "settings:",
    "  event_subscriptions:",
    `    request_url: ${base}/api/v1/slack/events`,
    "    bot_events:",
    "      - app_home_opened",
    "      - app_mention",
    "      - message.im",
    "  interactivity:",
    "    is_enabled: true",
    `    request_url: ${base}/api/v1/slack/interactions`,
    "  org_deploy_enabled: false",
    "  socket_mode_enabled: false",
    "  token_rotation_enabled: false",
  ].join("\n");
}

export function buildSlackManifestCreateUrl(apiBaseUrl: string): string {
  const yaml = buildSlackAppManifestYaml(apiBaseUrl);
  return `https://api.slack.com/apps?new_app=1&manifest_yaml=${encodeURIComponent(yaml)}`;
}

function defaultSlackBotPrefs(signingSecretConfigured = false): SlackBotPrefs {
  return {
    requireDevinApproval: false,
    requireStandupApproval: false,
    requireAgentApproval: false,
    enableAppHome: true,
    enableDmBrain: true,
    eodCheckinEnabled: false,
    eodCheckinTime: "17:30",
    eodCheckinTimezone: "UTC",
    defaultChannel: null,
    signingSecretConfigured,
  };
}

export async function loadSlackBotPrefs(
  env: ApiEnv,
  userId: string,
  integrationId?: string | null,
): Promise<SlackBotPrefs> {
  const slackConn = await loadUserSlackIntegration(env.DB, userId, {
    integrationId: integrationId ?? null,
  });
  const cfg = slackConn
    ? parseJsonSafe<{ signingSecret?: string; defaultTarget?: string }>(
        slackConn.row.configJson,
        {},
      )
    : {};
  const signingSecretConfigured = Boolean(
    env.SLACK_SIGNING_SECRET?.trim() || cfg.signingSecret?.trim(),
  );
  const defaults: SlackBotPrefs = {
    ...defaultSlackBotPrefs(signingSecretConfigured),
    defaultChannel: cfg.defaultTarget ?? null,
  };

  const raw = await env.SESSION_KV.get(prefsKvKey(userId)).catch(() => null);
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<SlackBotPrefs>;
    return {
      requireDevinApproval:
        typeof parsed.requireDevinApproval === "boolean"
          ? parsed.requireDevinApproval
          : defaults.requireDevinApproval,
      requireStandupApproval:
        typeof parsed.requireStandupApproval === "boolean"
          ? parsed.requireStandupApproval
          : defaults.requireStandupApproval,
      requireAgentApproval:
        typeof parsed.requireAgentApproval === "boolean"
          ? parsed.requireAgentApproval
          : defaults.requireAgentApproval,
      enableAppHome:
        typeof parsed.enableAppHome === "boolean" ? parsed.enableAppHome : defaults.enableAppHome,
      enableDmBrain:
        typeof parsed.enableDmBrain === "boolean" ? parsed.enableDmBrain : defaults.enableDmBrain,
      eodCheckinEnabled:
        typeof parsed.eodCheckinEnabled === "boolean"
          ? parsed.eodCheckinEnabled
          : defaults.eodCheckinEnabled,
      eodCheckinTime: parsed.eodCheckinTime?.trim() || defaults.eodCheckinTime,
      eodCheckinTimezone: parsed.eodCheckinTimezone?.trim() || defaults.eodCheckinTimezone,
      defaultChannel: integrationId?.trim()
        ? (cfg.defaultTarget ?? null)
        : parsed.defaultChannel !== undefined
          ? parsed.defaultChannel
          : defaults.defaultChannel,
      signingSecretConfigured,
    };
  } catch {
    return defaults;
  }
}

async function recordBotEvent(
  env: ApiEnv,
  userId: string,
  event: Omit<SlackBotActivityEvent, "id" | "createdAt">,
): Promise<void> {
  try {
    const raw = await env.SESSION_KV.get(eventsKvKey(userId));
    const list = raw ? (JSON.parse(raw) as SlackBotActivityEvent[]) : [];
    const next: SlackBotActivityEvent = {
      id: crypto.randomUUID(),
      kind: event.kind,
      summary: event.summary.slice(0, 180),
      latencyMs: Math.max(0, Math.round(event.latencyMs)),
      createdAt: new Date().toISOString(),
    };
    const merged = [next, ...(Array.isArray(list) ? list : [])].slice(0, MAX_RECENT_EVENTS);
    await env.SESSION_KV.put(eventsKvKey(userId), JSON.stringify(merged));
  } catch {
    // non-fatal telemetry
  }
}

async function loadRecentBotEvents(env: ApiEnv, userId: string): Promise<SlackBotActivityEvent[]> {
  try {
    const raw = await env.SESSION_KV.get(eventsKvKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SlackBotActivityEvent[];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_RECENT_EVENTS) : [];
  } catch {
    return [];
  }
}

export async function updateSlackBotPrefsForUser(
  env: ApiEnv,
  userId: string,
  input: SlackBotUpdatePrefsInput,
): Promise<SlackBotPrefs> {
  const targetIntegrationId = input.integrationId?.trim() || null;
  const current = await loadSlackBotPrefs(env, userId, targetIntegrationId);
  let signingSecretConfigured = current.signingSecretConfigured;

  if (input.signingSecret !== undefined || input.defaultChannel !== undefined) {
    const slackConn = await loadUserSlackIntegration(env.DB, userId, {
      integrationId: targetIntegrationId,
    });
    if (slackConn) {
      const prevCfg = parseJsonSafe<Record<string, unknown>>(slackConn.row.configJson, {});
      if (input.signingSecret !== undefined) {
        const cleanSecret = input.signingSecret?.trim() || "";
        if (cleanSecret) {
          prevCfg.signingSecret = cleanSecret;
          signingSecretConfigured = true;
        } else {
          delete prevCfg.signingSecret;
          signingSecretConfigured = Boolean(env.SLACK_SIGNING_SECRET?.trim());
        }
      }
      if (input.defaultChannel !== undefined) {
        prevCfg.defaultTarget = input.defaultChannel?.trim() || null;
      }
      const db = drizzle(env.DB, { schema });
      await db
        .update(integrations)
        .set({ configJson: JSON.stringify(prevCfg), updatedAt: new Date() })
        .where(eq(integrations.id, slackConn.row.id));
    }
  }

  const next: SlackBotPrefs = {
    requireDevinApproval: input.requireDevinApproval ?? current.requireDevinApproval,
    requireStandupApproval: input.requireStandupApproval ?? current.requireStandupApproval,
    requireAgentApproval: input.requireAgentApproval ?? current.requireAgentApproval,
    enableAppHome: input.enableAppHome ?? current.enableAppHome,
    enableDmBrain: input.enableDmBrain ?? current.enableDmBrain,
    eodCheckinEnabled: input.eodCheckinEnabled ?? current.eodCheckinEnabled,
    eodCheckinTime: input.eodCheckinTime?.trim() || current.eodCheckinTime,
    eodCheckinTimezone: input.eodCheckinTimezone?.trim() || current.eodCheckinTimezone,
    defaultChannel:
      input.defaultChannel !== undefined
        ? input.defaultChannel?.trim() || null
        : current.defaultChannel,
    signingSecretConfigured,
  };

  await env.SESSION_KV.put(prefsKvKey(userId), JSON.stringify(next));
  return next;
}

export async function generateSlackPairCodeForUser(
  env: ApiEnv,
  userId: string,
): Promise<SlackBotPairCodeResult> {
  const randomArr = new Uint32Array(1);
  crypto.getRandomValues(randomArr);
  const code = String(100000 + ((randomArr[0] ?? 0) % 900000));
  const expiresAt = new Date(Date.now() + PAIR_CODE_TTL_SECONDS * 1000).toISOString();

  await Promise.all([
    env.SESSION_KV.put(pairCodeKvKey(code), JSON.stringify({ userId, expiresAt }), {
      expirationTtl: PAIR_CODE_TTL_SECONDS,
    }),
    env.SESSION_KV.put(activePairKvKey(userId), JSON.stringify({ code, expiresAt }), {
      expirationTtl: PAIR_CODE_TTL_SECONDS,
    }),
  ]);

  return {
    code,
    expiresAt,
    expiresInSeconds: PAIR_CODE_TTL_SECONDS,
    slackCommand: `/trackerdo link ${code}`,
  };
}

export async function unlinkSlackForUser(
  env: ApiEnv,
  userId: string,
  integrationId?: string | null,
): Promise<void> {
  const db = drizzle(env.DB, { schema });
  if (integrationId?.trim()) {
    await db
      .delete(slackUserLinks)
      .where(
        and(
          eq(slackUserLinks.userId, userId),
          eq(slackUserLinks.integrationId, integrationId.trim()),
        ),
      );
    return;
  }
  await db.delete(slackUserLinks).where(eq(slackUserLinks.userId, userId));
}

export async function getSlackBotStatusForUser(
  env: ApiEnv,
  userId: string,
  integrationId?: string | null,
): Promise<SlackBotStatusResult> {
  const db = drizzle(env.DB, { schema });
  const requestedIntegrationId = integrationId?.trim() || null;
  const [slackConn, allLinks, workspaces, prefs, recentEvents, activePairRaw, approvals, autoRows] =
    await Promise.all([
      loadUserSlackIntegration(env.DB, userId, { integrationId: requestedIntegrationId }),
      db
        .select()
        .from(slackUserLinks)
        .where(eq(slackUserLinks.userId, userId))
        .orderBy(desc(slackUserLinks.linkedAt))
        .limit(20),
      listUserSlackWorkspaces(env.DB, userId, env.SLACK_SIGNING_SECRET),
      loadSlackBotPrefs(env, userId, requestedIntegrationId),
      loadRecentBotEvents(env, userId),
      env.SESSION_KV.get(activePairKvKey(userId)).catch(() => null),
      listApprovalsForUser(env, userId),
      db
        .select({ id: slackAutoUpdates.id })
        .from(slackAutoUpdates)
        .where(eq(slackAutoUpdates.userId, userId)),
    ]);

  const cfgMeta = slackConn
    ? parseJsonSafe<{ teamId?: string | null; teamName?: string | null }>(
        slackConn.row.configJson,
        {},
      )
    : {};
  const link = slackConn
    ? (allLinks.find((l) => l.integrationId === slackConn.row.id) ??
      (cfgMeta.teamId ? allLinks.find((l) => l.slackTeamId === cfgMeta.teamId) : undefined) ??
      (workspaces.length <= 1 ? (allLinks[0] ?? null) : null))
    : (allLinks[0] ?? null);
  const deliveryMode: "bot_api" | "webhook" | "none" = slackConn
    ? slackConn.clientConfig.token?.trim()
      ? "bot_api"
      : slackConn.clientConfig.webhookUrl?.trim()
        ? "webhook"
        : "none"
    : "none";

  let activePairingCode: string | null = null;
  let pairingCodeExpiresAt: string | null = null;
  if (activePairRaw) {
    try {
      const parsed = JSON.parse(activePairRaw) as { code?: string; expiresAt?: string };
      if (parsed.code && parsed.expiresAt && Date.parse(parsed.expiresAt) > Date.now()) {
        activePairingCode = parsed.code;
        pairingCodeExpiresAt = parsed.expiresAt;
      }
    } catch {
      // ignore
    }
  }

  const apiBase = getApiBaseUrl(env);
  return {
    slackConnected: Boolean(slackConn),
    selectedIntegrationId: slackConn?.row.id ?? null,
    oauthConfigured: Boolean(env.SLACK_CLIENT_ID?.trim() && env.SLACK_CLIENT_SECRET?.trim()),
    oauthInstallUrl: `${apiBase}/api/v1/integrations/oauth/slack/start`,
    deliveryMode,
    linked: Boolean(link),
    linkedAt: link?.linkedAt ? link.linkedAt.toISOString() : null,
    slackTeamId: link?.slackTeamId ?? cfgMeta.teamId ?? null,
    slackTeamName: cfgMeta.teamName ?? slackConn?.row.displayName ?? null,
    slackUserId: link?.slackUserId ?? null,
    slackDisplayName: link?.slackDisplayName ?? null,
    slackEmail: link?.slackEmail ?? null,
    activePairingCode,
    pairingCodeExpiresAt,
    pendingApprovalsCount: approvals.pendingForMe.length,
    autoUpdatesCount: autoRows.length,
    eventsUrl: `${apiBase}/api/v1/slack/events`,
    commandsUrl: `${apiBase}/api/v1/slack/commands`,
    interactionsUrl: `${apiBase}/api/v1/slack/interactions`,
    oauthRedirectUrl: `${apiBase}/api/v1/integrations/oauth/slack/callback`,
    manifestYaml: buildSlackAppManifestYaml(apiBase),
    manifestCreateUrl: buildSlackManifestCreateUrl(apiBase),
    prefs,
    recentEvents,
    workspaces,
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Automatic Channel Updates CRUD & Cron Runner
// ────────────────────────────────────────────────────────────────────────────

export function serializeAutoUpdateRow(row: SlackAutoUpdateRow): SlackAutoUpdateItem {
  return {
    id: row.id,
    projectId: row.projectId ?? null,
    integrationId: row.integrationId ?? null,
    communicationProfile: row.communicationProfile ?? null,
    name: row.name,
    targetChannel: row.targetChannel,
    format: row.format,
    cadence: row.cadence,
    runTime: row.runTime,
    dayOfWeek: row.dayOfWeek ?? null,
    timezone: row.timezone,
    requireApproval: Boolean(row.requireApproval),
    skipIfEmpty: Boolean(row.skipIfEmpty),
    onLeaveBehavior: row.onLeaveBehavior,
    alsoPostTeamFeed: Boolean(row.alsoPostTeamFeed),
    enabled: Boolean(row.enabled),
    lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
    nextRunAt: row.nextRunAt ? row.nextRunAt.toISOString() : null,
    lastStatus: row.lastStatus ?? null,
    lastError: row.lastError ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listAutoUpdatesForUser(
  env: ApiEnv,
  userId: string,
  projectId?: string | null,
): Promise<SlackAutoUpdateItem[]> {
  const db = drizzle(env.DB, { schema });
  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;
  const rows = await db
    .select()
    .from(slackAutoUpdates)
    .where(
      scopedProjectId
        ? and(eq(slackAutoUpdates.userId, userId), eq(slackAutoUpdates.projectId, scopedProjectId))
        : eq(slackAutoUpdates.userId, userId),
    )
    .orderBy(desc(slackAutoUpdates.createdAt));
  return rows.map(serializeAutoUpdateRow);
}

export async function createAutoUpdateForUser(
  env: ApiEnv,
  userId: string,
  input: CreateSlackAutoUpdateInput,
): Promise<SlackAutoUpdateItem> {
  const name = input.name.trim();
  const targetChannel = input.targetChannel.trim();
  if (!name || !targetChannel) {
    throw new Error("Rule name and target Slack channel are required.");
  }
  const format = input.format ?? "standup";
  const cadence = input.cadence ?? "weekdays";
  const runTime = input.runTime?.trim() || "09:30";
  if (!/^\d{1,2}:\d{2}$/.test(runTime)) {
    throw new Error("Run time must be in HH:MM 24-hour format (e.g. 09:30 or 18:00).");
  }
  const userTimePrefs = input.timezone?.trim() ? null : await loadUserTimePrefs(env.DB, userId);
  const timezone = input.timezone?.trim() || userTimePrefs?.timezone || "UTC";
  const enabled = input.enabled ?? true;
  const nextRunAt = enabled
    ? computeNextRunAt({
        cadence,
        runTime,
        dayOfWeek: input.dayOfWeek ?? null,
        timezone,
      })
    : null;

  const scopedProjectId =
    input.projectId && input.projectId !== "all" && input.projectId !== "inbox"
      ? input.projectId.trim()
      : null;

  const db = drizzle(env.DB, { schema });
  const now = new Date();
  const [created] = await db
    .insert(slackAutoUpdates)
    .values({
      userId,
      projectId: scopedProjectId,
      integrationId: input.integrationId?.trim() || null,
      communicationProfile: input.communicationProfile ?? undefined,
      name: name.slice(0, 120),
      targetChannel: targetChannel.slice(0, 120),
      format,
      cadence,
      runTime,
      dayOfWeek: input.dayOfWeek ?? null,
      timezone,
      requireApproval: input.requireApproval ?? false,
      skipIfEmpty: input.skipIfEmpty ?? true,
      onLeaveBehavior: input.onLeaveBehavior ?? "skip",
      alsoPostTeamFeed: input.alsoPostTeamFeed ?? false,
      enabled,
      nextRunAt,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!created) throw new Error("Failed to create Slack auto-update rule.");
  return serializeAutoUpdateRow(created);
}

export async function updateAutoUpdateForUser(
  env: ApiEnv,
  userId: string,
  id: string,
  input: UpdateSlackAutoUpdateInput,
): Promise<SlackAutoUpdateItem | null> {
  const db = drizzle(env.DB, { schema });
  const [existing] = await db
    .select()
    .from(slackAutoUpdates)
    .where(and(eq(slackAutoUpdates.id, id), eq(slackAutoUpdates.userId, userId)))
    .limit(1);
  if (!existing) return null;

  const cadence = input.cadence ?? existing.cadence;
  const runTime = input.runTime?.trim() ?? existing.runTime;
  if (!/^\d{1,2}:\d{2}$/.test(runTime)) {
    throw new Error("Run time must be in HH:MM 24-hour format.");
  }
  const dayOfWeek = input.dayOfWeek !== undefined ? input.dayOfWeek : existing.dayOfWeek;
  const timezone = input.timezone?.trim() || existing.timezone;
  const enabled = input.enabled ?? Boolean(existing.enabled);
  const nextRunAt = enabled ? computeNextRunAt({ cadence, runTime, dayOfWeek, timezone }) : null;

  const [updated] = await db
    .update(slackAutoUpdates)
    .set({
      projectId:
        input.projectId !== undefined
          ? input.projectId && input.projectId !== "all" && input.projectId !== "inbox"
            ? input.projectId.trim()
            : null
          : existing.projectId,
      integrationId:
        input.integrationId !== undefined
          ? input.integrationId?.trim() || null
          : existing.integrationId,
      communicationProfile:
        input.communicationProfile !== undefined
          ? input.communicationProfile
          : existing.communicationProfile,
      name: input.name !== undefined ? input.name.trim().slice(0, 120) : existing.name,
      targetChannel:
        input.targetChannel !== undefined
          ? input.targetChannel.trim().slice(0, 120)
          : existing.targetChannel,
      format: input.format ?? existing.format,
      cadence,
      runTime,
      dayOfWeek,
      timezone,
      requireApproval: input.requireApproval ?? Boolean(existing.requireApproval),
      skipIfEmpty: input.skipIfEmpty ?? Boolean(existing.skipIfEmpty),
      onLeaveBehavior: input.onLeaveBehavior ?? existing.onLeaveBehavior,
      alsoPostTeamFeed: input.alsoPostTeamFeed ?? Boolean(existing.alsoPostTeamFeed),
      enabled,
      nextRunAt,
      updatedAt: new Date(),
    })
    .where(eq(slackAutoUpdates.id, existing.id))
    .returning();

  return serializeAutoUpdateRow(updated ?? existing);
}

export async function deleteAutoUpdateForUser(
  env: ApiEnv,
  userId: string,
  id: string,
): Promise<boolean> {
  const db = drizzle(env.DB, { schema });
  const [existing] = await db
    .select({ id: slackAutoUpdates.id })
    .from(slackAutoUpdates)
    .where(and(eq(slackAutoUpdates.id, id), eq(slackAutoUpdates.userId, userId)))
    .limit(1);
  if (!existing) return false;
  await db.delete(slackAutoUpdates).where(eq(slackAutoUpdates.id, id));
  return true;
}

async function buildFormattedAutoUpdateText(
  env: ApiEnv,
  userId: string,
  rule: SlackAutoUpdateRow,
  todayIso: string,
): Promise<{ text: string; isEmpty: boolean; isLeave: boolean; hoursToday: number }> {
  const db = drizzle(env.DB, { schema });
  const [todayLog] = await db
    .select()
    .from(worklogs)
    .where(and(eq(worklogs.userId, userId), eq(worklogs.date, todayIso)))
    .limit(1);

  const isLeave = Boolean(todayLog && todayLog.leaveDuration === "full");
  const hoursToday = todayLog?.hoursLogged ?? 0;

  if (isLeave) {
    if (rule.onLeaveBehavior === "post_ooo") {
      return {
        text: `🌴 *Out on Leave today (${todayIso})* — ${todayLog?.leaveKind ?? "casual"} leave.`,
        isEmpty: false,
        isLeave: true,
        hoursToday: 0,
      };
    }
    return { text: "", isEmpty: true, isLeave: true, hoursToday: 0 };
  }

  // Project-isolated auto-update rule: strictly pull ONLY this project's tasks, hours, comments & links!
  if (rule.projectId) {
    const [proj] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, rule.projectId), eq(projects.userId, userId)))
      .limit(1);
    if (proj) {
      const lookbackDays = rule.format === "weekly_digest" ? 7 : 1;
      const fromIso = shiftDateIso(todayIso, -lookbackDays);
      const tone = rule.communicationProfile
        ? defaultToneForProfile(rule.communicationProfile)
        : rule.format === "weekly_digest" && proj.communicationProfile === "client_update"
          ? "client_update"
          : defaultToneForProfile(proj.communicationProfile);
      const draft = await generateProjectUpdateDraft({
        env,
        rawDb: env.DB,
        userId,
        project: proj,
        tone,
        fromDate: fromIso,
        toDate: todayIso,
      });
      const isEmpty = draft.taskCount === 0 && draft.hoursLogged === 0;
      return {
        text: draft.slackText,
        isEmpty,
        isLeave: false,
        hoursToday: draft.hoursLogged || hoursToday,
      };
    }
  }

  if (rule.format === "weekly_digest") {
    const sevenDaysAgo = shiftDateIso(todayIso, -7);
    const logs = await db
      .select()
      .from(worklogs)
      .where(and(eq(worklogs.userId, userId), gte(worklogs.date, sevenDaysAgo)))
      .orderBy(desc(worklogs.date));
    const totalHours =
      Math.round(logs.reduce((acc, w) => acc + (w.hoursLogged || 0), 0) * 100) / 100;
    const isEmpty = logs.length === 0;
    const highlights = logs
      .filter((w) => w.contentText.trim())
      .slice(0, 5)
      .map((w) => `• *${w.date}* (${w.hoursLogged}h): ${clipSlackText(w.contentText, 160)}`);
    const text = isEmpty
      ? ""
      : [
          `📊 *Weekly Work Recap (${sevenDaysAgo} → ${todayIso})*`,
          `*Total logged:* ${totalHours}h across ${logs.length} day(s)`,
          ...(highlights.length > 0 ? ["", ...highlights] : []),
        ].join("\n");
    return { text, isEmpty, isLeave: false, hoursToday };
  }

  if (rule.format === "eod_summary") {
    const hasLog = Boolean(todayLog && (todayLog.contentText.trim() || todayLog.hoursLogged > 0));
    const doneTasks = await db
      .select({
        externalId: externalTasks.externalId,
        title: externalTasks.title,
        url: externalTasks.url,
      })
      .from(externalTasks)
      .where(and(eq(externalTasks.userId, userId), eq(externalTasks.status, "done")))
      .orderBy(desc(externalTasks.updatedAt))
      .limit(5);

    if (!hasLog && doneTasks.length === 0) {
      return { text: "", isEmpty: true, isLeave: false, hoursToday: 0 };
    }

    const lines = [
      `🌆 *End-of-Day Update (${todayIso})* · ${hoursToday}h · Mood: ${todayLog?.mood ?? "good"}`,
    ];
    if (todayLog?.contentText.trim()) {
      lines.push(clipSlackText(todayLog.contentText.trim(), 1200));
    }
    if (doneTasks.length > 0) {
      lines.push(
        "*Completed / Recent Tasks:*\n" +
          doneTasks.map((t) => `• ${t.externalId} — ${t.title}`).join("\n"),
      );
    }
    if (todayLog?.privateNextNote.trim()) {
      lines.push(`*Up Next:* ${clipSlackText(todayLog.privateNextNote, 300)}`);
    }
    return { text: lines.join("\n\n"), isEmpty: false, isLeave: false, hoursToday };
  }

  // Default: "standup" — uses TrackerDo's full date-aware Standup Draft with work links
  const draft = await generateStandupDraft({ env, rawDb: env.DB, userId, targetDate: todayIso });
  const draftLinks = draft.links ?? [];
  const formatted = formatStandupSlackMessage({
    standup: draft.standup,
    links: draftLinks,
  });
  const hasRealContent =
    Boolean(todayLog && (todayLog.contentText.trim() || todayLog.hoursLogged > 0)) ||
    draftLinks.length > 0 ||
    formatted.length > 60;
  return {
    text: formatted,
    isEmpty: !hasRealContent,
    isLeave: false,
    hoursToday,
  };
}

export async function executeSlackAutoUpdateRule(
  env: ApiEnv,
  rule: SlackAutoUpdateRow,
): Promise<RunSlackAutoUpdateResult> {
  const db = drizzle(env.DB, { schema });
  const todayIso = await resolveUserTodayIso(env, rule.userId, rule.timezone);
  const now = new Date();

  const built = await buildFormattedAutoUpdateText(env, rule.userId, rule, todayIso);

  if (built.isLeave && rule.onLeaveBehavior === "skip") {
    await db
      .update(slackAutoUpdates)
      .set({ lastRunAt: now, lastStatus: "skipped_leave", lastError: null, updatedAt: now })
      .where(eq(slackAutoUpdates.id, rule.id));
    return {
      ok: true,
      posted: false,
      approvalId: null,
      targetChannel: rule.targetChannel,
      previewText: "Skipped because today is marked as full leave in TrackerDo Calendar.",
      skippedReason: "on_leave",
    };
  }

  if (built.isEmpty && rule.skipIfEmpty) {
    await db
      .update(slackAutoUpdates)
      .set({ lastRunAt: now, lastStatus: "skipped_empty", lastError: null, updatedAt: now })
      .where(eq(slackAutoUpdates.id, rule.id));

    // Send a gentle private nudge DM if user has a Slack link in THIS workspace
    const slackConn = await loadUserSlackIntegration(env.DB, rule.userId, {
      integrationId: rule.integrationId ?? null,
      projectId: rule.projectId ?? null,
    });
    if (slackConn?.clientConfig.token?.trim()) {
      const userLinks = await db
        .select({
          integrationId: slackUserLinks.integrationId,
          slackTeamId: slackUserLinks.slackTeamId,
          slackUserId: slackUserLinks.slackUserId,
        })
        .from(slackUserLinks)
        .where(eq(slackUserLinks.userId, rule.userId))
        .orderBy(desc(slackUserLinks.lastActiveAt))
        .limit(10);
      const matchedLink =
        userLinks.find((l) => l.integrationId === slackConn.row.id) ??
        (slackConn.teamId
          ? userLinks.find((l) => l.slackTeamId === slackConn.teamId)
          : undefined) ??
        null;
      if (matchedLink?.slackUserId) {
        await sendSlackMessage(slackConn.clientConfig, {
          target: matchedLink.slackUserId,
          text: `📝 Skipped your scheduled update to *${rule.targetChannel}* because nothing is logged yet today. Run \`/trackerdo log\` to log work first.`,
        }).catch(() => undefined);
      }
    }

    return {
      ok: true,
      posted: false,
      approvalId: null,
      targetChannel: rule.targetChannel,
      previewText: "Skipped because there are no logged updates yet today.",
      skippedReason: "empty_day",
    };
  }

  const finalText = built.text || `Daily update (${todayIso})`;

  if (rule.requireApproval) {
    const approval = await createApprovalRequest(env, {
      requesterUserId: rule.userId,
      approverUserId: rule.userId,
      projectId: rule.projectId ?? null,
      kind: "standup_post",
      title: `Post "${rule.name}" to ${rule.targetChannel}`,
      summary: finalText,
      payload: {
        projectId: rule.projectId ?? null,
        integrationId: rule.integrationId ?? null,
        text: finalText,
        targetChannel: rule.targetChannel,
        alsoPostTeamFeed: Boolean(rule.alsoPostTeamFeed),
        hoursLogged: built.hoursToday,
        autoUpdateRuleId: rule.id,
      },
    });
    await db
      .update(slackAutoUpdates)
      .set({
        lastRunAt: now,
        lastStatus: "awaiting_approval",
        lastError: null,
        updatedAt: now,
      })
      .where(eq(slackAutoUpdates.id, rule.id));

    return {
      ok: true,
      posted: false,
      approvalId: approval.id,
      targetChannel: rule.targetChannel,
      previewText: finalText,
      skippedReason: null,
    };
  }

  // Direct Auto-Post mode
  const slackConn = await loadUserSlackIntegration(env.DB, rule.userId, {
    integrationId: rule.integrationId ?? null,
    projectId: rule.projectId ?? null,
  });
  let posted = false;
  let postError: string | null = null;
  if (
    slackConn &&
    (slackConn.clientConfig.token?.trim() || slackConn.clientConfig.webhookUrl?.trim())
  ) {
    try {
      await sendSlackMessage(slackConn.clientConfig, {
        target: rule.targetChannel,
        text: finalText,
      });
      posted = true;
    } catch (err) {
      postError = err instanceof Error ? err.message : "Failed to post Slack update";
    }
  } else {
    postError = "Slack is not connected yet (generated preview only).";
  }

  await db
    .update(slackAutoUpdates)
    .set({
      lastRunAt: now,
      lastStatus: posted ? "posted" : "preview_only",
      lastError: postError,
      updatedAt: now,
    })
    .where(eq(slackAutoUpdates.id, rule.id));

  return {
    ok: !postError || !slackConn,
    posted,
    approvalId: null,
    targetChannel: rule.targetChannel,
    previewText: finalText,
    skippedReason: postError,
  };
}

export async function runSlackAutoUpdateNowForUser(
  env: ApiEnv,
  userId: string,
  ruleId: string,
): Promise<RunSlackAutoUpdateResult | null> {
  const db = drizzle(env.DB, { schema });
  const [rule] = await db
    .select()
    .from(slackAutoUpdates)
    .where(and(eq(slackAutoUpdates.id, ruleId), eq(slackAutoUpdates.userId, userId)))
    .limit(1);
  if (!rule) return null;
  return executeSlackAutoUpdateRule(env, rule);
}

export async function runDueSlackAutoUpdatesCron(
  env: ApiEnv,
): Promise<{ checked: number; ran: number }> {
  const db = drizzle(env.DB, { schema });
  const now = new Date();
  const dueRules = await db
    .select()
    .from(slackAutoUpdates)
    .where(and(eq(slackAutoUpdates.enabled, true), lte(slackAutoUpdates.nextRunAt, now)))
    .limit(20);

  let ran = 0;
  for (const rule of dueRules) {
    const nextRunAt = computeNextRunAt({
      cadence: rule.cadence,
      runTime: rule.runTime,
      dayOfWeek: rule.dayOfWeek,
      timezone: rule.timezone,
      fromDate: new Date(now.getTime() + 60_000),
    });
    await db
      .update(slackAutoUpdates)
      .set({ nextRunAt, updatedAt: now })
      .where(eq(slackAutoUpdates.id, rule.id));

    await executeSlackAutoUpdateRule(env, rule).catch(() => undefined);
    ran += 1;
  }

  return { checked: dueRules.length, ran };
}

export async function runSlackEodCheckinCron(env: ApiEnv): Promise<{ sent: number }> {
  const db = drizzle(env.DB, { schema });
  const links = await db.select().from(slackUserLinks).limit(50);
  let sent = 0;

  for (const link of links) {
    const [prefs, userTimePrefs] = await Promise.all([
      loadSlackBotPrefs(env, link.userId),
      loadUserTimePrefs(env.DB, link.userId),
    ]);
    if (!prefs.eodCheckinEnabled) continue;

    const effectiveTz = normalizeTimeZone(
      prefs.eodCheckinTimezone && prefs.eodCheckinTimezone !== "UTC"
        ? prefs.eodCheckinTimezone
        : userTimePrefs.timezone,
    );
    const now = new Date();
    const todayIso = todayWorkdayIso(effectiveTz, userTimePrefs.workdayRolloverHour, now);
    const dedupKey = `slack:eod-checkin:${link.userId}:${todayIso}`;
    const already = await env.SESSION_KV.get(dedupKey).catch(() => null);
    if (already) continue;

    // Check if current time in user's timezone matches eodCheckinTime (within 15-min window)
    const zonedNow = getZonedDateTimeParts(now, effectiveTz);
    const curHour = zonedNow.hour;
    const curMin = zonedNow.minute;
    const [targetH = 17, targetM = 30] = prefs.eodCheckinTime
      .split(":")
      .map((n) => Number.parseInt(n, 10));
    if (curHour !== targetH || Math.floor(curMin / 15) !== Math.floor(targetM / 15)) {
      continue;
    }

    const [todayLog] = await db
      .select({ hoursLogged: worklogs.hoursLogged, leaveDuration: worklogs.leaveDuration })
      .from(worklogs)
      .where(and(eq(worklogs.userId, link.userId), eq(worklogs.date, todayIso)))
      .limit(1);

    if (todayLog && (todayLog.hoursLogged > 0 || todayLog.leaveDuration !== "none")) {
      await env.SESSION_KV.put(dedupKey, "1", { expirationTtl: 86400 }).catch(() => undefined);
      continue;
    }

    const slackConn = await loadUserSlackIntegration(env.DB, link.userId, {
      integrationId: link.integrationId ?? null,
      teamId: link.slackTeamId ?? null,
    });
    if (!slackConn?.clientConfig.token?.trim()) continue;

    await sendSlackMessage(slackConn.clientConfig, {
      target: link.slackUserId,
      text: "🌇 Wrapping up for the day? Quick-log your hours and highlights in TrackerDo.",
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: "🌇 *End-of-Day Check-In*\nYou haven't logged hours yet today. Capture your progress in 10 seconds:",
          },
        },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              style: "primary",
              text: { type: "plain_text", text: "Log Today's Work", emoji: true },
              action_id: "home_open_log_work",
              value: "eod",
            },
            {
              type: "button",
              text: { type: "plain_text", text: "Draft Standup", emoji: true },
              action_id: "home_draft_standup",
              value: "eod",
            },
          ],
        },
      ],
    }).catch(() => undefined);

    await env.SESSION_KV.put(dedupKey, "1", { expirationTtl: 86400 }).catch(() => undefined);
    sent += 1;
  }

  return { sent };
}

// ────────────────────────────────────────────────────────────────────────────
// Core Bot Domain Helpers (Task, Worklog, Snapshot, App Home)
// ────────────────────────────────────────────────────────────────────────────

function parsePriorityAndDueFromText(raw: string): {
  title: string;
  priority: TaskPriority;
  dueDate: string | null;
} {
  let priority: TaskPriority = "medium";
  let dueDate: string | null = null;
  let cleaned = raw.trim();

  const prioMatch = cleaned.match(/(?:^|\s)!(urgent|high|medium|low)\b/i);
  if (prioMatch?.[1]) {
    priority = prioMatch[1].toLowerCase() as TaskPriority;
    cleaned = cleaned.replace(prioMatch[0], " ").trim();
  } else if (/\b(urgent|asap|p0|blocker)\b/i.test(cleaned)) {
    priority = "urgent";
  } else if (/\b(high priority|important|p1)\b/i.test(cleaned)) {
    priority = "high";
  }

  const dueMatch = cleaned.match(/(?:^|\s)due:(\d{4}-\d{2}-\d{2})\b/i);
  if (dueMatch?.[1]) {
    dueDate = dueMatch[1];
    cleaned = cleaned.replace(dueMatch[0], " ").trim();
  }

  return {
    title: cleaned.replace(/\s+/g, " ").trim(),
    priority,
    dueDate,
  };
}

function parseHoursAndMood(raw: string): {
  hours: number;
  mood: "energized" | "good" | "steady" | "tired" | "blocked";
  note: string;
} {
  let hours = 0;
  let mood: "energized" | "good" | "steady" | "tired" | "blocked" = "good";
  let cleaned = raw.trim();

  const hrMatch = cleaned.match(/\b(\d{1,2}(?:\.\d{1,2})?)\s*h(?:rs?|ours?)?\b/i);
  if (hrMatch?.[1]) {
    const v = Number.parseFloat(hrMatch[1]);
    if (Number.isFinite(v) && v >= 0 && v <= 24) {
      hours = v;
      cleaned = cleaned.replace(hrMatch[0], " ").trim();
    }
  } else {
    const minMatch = cleaned.match(/\b(\d{1,3})\s*m(?:ins?|inutes?)?\b/i);
    if (minMatch?.[1]) {
      const m = Number.parseInt(minMatch[1], 10);
      if (Number.isFinite(m) && m > 0 && m <= 720) {
        hours = Math.round((m / 60) * 100) / 100;
        cleaned = cleaned.replace(minMatch[0], " ").trim();
      }
    }
  }

  const moodMatch = cleaned.match(/#(energized|good|steady|tired|blocked)\b/i);
  if (moodMatch?.[1]) {
    mood = moodMatch[1].toLowerCase() as typeof mood;
    cleaned = cleaned.replace(moodMatch[0], " ").trim();
  }

  return { hours, mood, note: cleaned.replace(/\s+/g, " ").trim() };
}

export async function createTaskFromSlack(
  env: ApiEnv,
  userId: string,
  input: {
    rawTitle: string;
    projectId?: string | null;
    priority?: TaskPriority;
    dueDate?: string | null;
    description?: string | null;
    url?: string | null;
    linkToday?: boolean;
  },
): Promise<{
  id: string;
  externalId: string;
  title: string;
  priority: TaskPriority;
  status: string;
  dueDate: string | null;
}> {
  const parsed = parsePriorityAndDueFromText(input.rawTitle);
  const title = (parsed.title || input.rawTitle).trim().slice(0, 220);
  const priority = input.priority ?? parsed.priority;
  const dueDate = input.dueDate ?? parsed.dueDate;
  const extId = `SLK-${Math.floor(1000 + Math.random() * 9000)}`;
  const now = new Date();
  const db = drizzle(env.DB, { schema });
  const targetProjectId =
    input.projectId && input.projectId !== "all" && input.projectId !== "inbox"
      ? input.projectId
      : (await ensureUserDefaultProject(env.DB, userId)).id;

  const [created] = await db
    .insert(externalTasks)
    .values({
      userId,
      projectId: targetProjectId,
      provider: "slack",
      externalId: extId,
      title,
      status: "todo",
      priority,
      dueDate,
      url: input.url?.trim() || null,
      description: input.description?.trim() || null,
      syncedAt: now,
      updatedAt: now,
    })
    .returning();

  if (!created) throw new Error("Failed to create task.");

  if (input.linkToday) {
    const todayIso = await resolveUserTodayIso(env, userId);
    const [existingLog] = await db
      .select({ id: worklogs.id })
      .from(worklogs)
      .where(and(eq(worklogs.userId, userId), eq(worklogs.date, todayIso)))
      .limit(1);
    if (existingLog) {
      await db
        .insert(worklogTaskLinks)
        .values({ worklogId: existingLog.id, taskId: created.id, hoursSpent: 0 })
        .onConflictDoNothing();
    }
  }

  return {
    id: created.id,
    externalId: created.externalId,
    title: created.title,
    priority,
    status: created.status,
    dueDate: created.dueDate ?? null,
  };
}

export async function logWorkFromSlack(
  env: ApiEnv,
  userId: string,
  input: {
    dateIso?: string;
    projectId?: string | null;
    hours: number;
    note: string;
    mood?: "energized" | "good" | "steady" | "tired" | "blocked";
    taskId?: string | null;
    privateNextNote?: string | null;
    shareTeamFeed?: boolean;
  },
): Promise<{ dateIso: string; totalHours: number; mood: string }> {
  const db = drizzle(env.DB, { schema });
  const dateIso =
    input.dateIso && /^\d{4}-\d{2}-\d{2}$/.test(input.dateIso)
      ? input.dateIso
      : await resolveUserTodayIso(env, userId);
  const addHours = Number.isFinite(input.hours) && input.hours > 0 ? input.hours : 0;
  const noteLine = input.note.trim();
  const now = new Date();

  const defaultProj = await ensureUserDefaultProject(env.DB, userId);
  let targetProjectId = defaultProj.id;
  if (input.projectId && input.projectId !== "all" && input.projectId !== "inbox") {
    const [ownedProj] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.userId, userId)))
      .limit(1);
    if (ownedProj) {
      targetProjectId = ownedProj.id;
    }
  }
  const [existing] = await db
    .select()
    .from(worklogs)
    .where(
      and(
        eq(worklogs.userId, userId),
        eq(worklogs.projectId, targetProjectId),
        eq(worklogs.date, dateIso),
      ),
    )
    .limit(1);

  let worklogId = "";
  let totalHours = addHours;
  const finalMood = input.mood ?? existing?.mood ?? "good";
  let finalMarkdown = noteLine ? `- ${noteLine}` : "";
  let finalText = noteLine;

  if (existing) {
    worklogId = existing.id;
    totalHours = Math.min(24, Math.round(((existing.hoursLogged || 0) + addHours) * 100) / 100);
    finalMarkdown = noteLine
      ? [existing.contentMarkdown.trim(), `- ${noteLine}`].filter(Boolean).join("\n")
      : existing.contentMarkdown;
    finalText = noteLine
      ? [existing.contentText.trim(), noteLine].filter(Boolean).join("\n")
      : existing.contentText;
    const contentHash = await sha256Hex(finalText);
    await db
      .update(worklogs)
      .set({
        contentMarkdown: finalMarkdown,
        contentText: finalText,
        contentHash,
        wordCount: countWords(finalText),
        hoursLogged: totalHours,
        mood: finalMood,
        privateNextNote: input.privateNextNote?.trim()
          ? input.privateNextNote.trim()
          : existing.privateNextNote,
        updatedAt: now,
      })
      .where(eq(worklogs.id, existing.id));

    await env.INGEST_QUEUE.send({
      kind: "index_worklog",
      worklogId: existing.id,
      userId,
      date: dateIso,
      contentHash,
    }).catch(() => undefined);
  } else {
    const contentHash = await sha256Hex(finalText);
    const [inserted] = await db
      .insert(worklogs)
      .values({
        userId,
        projectId: targetProjectId,
        date: dateIso,
        contentJson: JSON.stringify({ type: "doc", content: [] }),
        contentMarkdown: finalMarkdown,
        contentText: finalText,
        contentHash,
        wordCount: countWords(finalText),
        hoursLogged: totalHours,
        mood: finalMood,
        leaveDuration: "none",
        leaveKind: "casual",
        privateNextNote: input.privateNextNote?.trim() || "",
        visibility: "private",
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: worklogs.id });
    worklogId = inserted?.id ?? "";
    if (worklogId) {
      await env.INGEST_QUEUE.send({
        kind: "index_worklog",
        worklogId,
        userId,
        date: dateIso,
        contentHash,
      }).catch(() => undefined);
    }
  }

  if (worklogId && input.taskId) {
    await db
      .insert(worklogTaskLinks)
      .values({ worklogId, taskId: input.taskId, hoursSpent: addHours })
      .onConflictDoNothing();
  }

  if (input.shareTeamFeed && noteLine) {
    const [mem] = await db
      .select({ organizationId: schema.member.organizationId })
      .from(schema.member)
      .where(eq(schema.member.userId, userId))
      .limit(1);
    if (mem?.organizationId) {
      await db.insert(teamFeedItems).values({
        organizationId: mem.organizationId,
        userId,
        source: "slack",
        summary: noteLine.slice(0, 1000),
        hoursLogged: addHours,
        mood: finalMood,
        createdAt: now,
      });
    }
  }

  await invalidateStatsCache(userId, monthOfDate(dateIso)).catch(() => undefined);
  return { dateIso, totalHours, mood: finalMood };
}

async function buildHomeDataForUser(env: ApiEnv, userId: string, overrideBoardId?: string | null) {
  const db = drizzle(env.DB, { schema });
  const todayIso = await resolveUserTodayIso(env, userId);

  const [userRows, boardList, savedBoardId, logRows, taskRows, devinRows, autoRows] =
    await Promise.all([
      db.select({ name: userTable.name }).from(userTable).where(eq(userTable.id, userId)).limit(1),
      listActiveBoardsForSlack(env, userId),
      overrideBoardId !== undefined
        ? Promise.resolve(overrideBoardId)
        : env.SESSION_KV.get(homeBoardKvKey(userId)).catch(() => null),
      db
        .select()
        .from(worklogs)
        .where(eq(worklogs.userId, userId))
        .orderBy(desc(worklogs.date))
        .limit(60),
      db
        .select()
        .from(externalTasks)
        .where(eq(externalTasks.userId, userId))
        .orderBy(desc(externalTasks.updatedAt))
        .limit(60),
      db
        .select()
        .from(devinSessions)
        .where(eq(devinSessions.userId, userId))
        .orderBy(desc(devinSessions.updatedAt))
        .limit(15),
      db
        .select()
        .from(slackAutoUpdates)
        .where(eq(slackAutoUpdates.userId, userId))
        .orderBy(desc(slackAutoUpdates.createdAt))
        .limit(12),
    ]);

  const boardNameById = new Map(boardList.map((b) => [b.id, b.name]));
  const selectedBoardId =
    savedBoardId && savedBoardId !== "all" && boardNameById.has(savedBoardId)
      ? savedBoardId
      : "all";

  const scopedLogs =
    selectedBoardId !== "all" ? logRows.filter((w) => w.projectId === selectedBoardId) : logRows;
  const todayLogs = scopedLogs.filter((w) => w.date === todayIso);
  const hoursToday =
    Math.round(todayLogs.reduce((sum, w) => sum + (w.hoursLogged || 0), 0) * 100) / 100;
  const todayLog = todayLogs[0] ?? null;
  const priorNoteRow = scopedLogs.find((w) => w.date < todayIso && w.privateNextNote.trim());
  const streakDays = computeStreak(Array.from(new Set(logRows.map((w) => w.date))));

  const openTasks = taskRows
    .filter((t) => !t.archivedAt && !DONE_STATUS_SET.has(t.status.toLowerCase()))
    .filter((t) => (selectedBoardId !== "all" ? t.projectId === selectedBoardId : true))
    .slice(0, 10)
    .map((t) => ({
      id: t.id,
      externalId: t.externalId,
      title: t.title,
      status: t.status,
      priority: t.priority ?? null,
      provider: t.provider,
      url: t.url ?? null,
      dueDate: t.dueDate ?? null,
      projectName: t.projectId ? (boardNameById.get(t.projectId) ?? null) : null,
    }));

  const activeDevinSessions = devinRows
    .filter(
      (s) => !["finished", "completed", "stopped", "archived"].includes(s.status.toLowerCase()),
    )
    .filter((s) => (selectedBoardId !== "all" ? s.projectId === selectedBoardId : true))
    .slice(0, 4)
    .map((s) => ({
      id: s.id,
      devinSessionId: s.devinSessionId,
      title: s.title,
      status: s.status,
      url: s.url ?? null,
    }));

  const scopedAutoRows =
    selectedBoardId !== "all"
      ? autoRows.filter((r) => !r.projectId || r.projectId === selectedBoardId)
      : autoRows;

  const webAppUrl = getWebOrigin(env);
  return {
    userName: userRows[0]?.name || "Teammate",
    todayIso,
    hoursToday,
    moodToday: todayLog?.mood ?? "good",
    streakDays,
    carryOverNote: priorNoteRow?.privateNextNote.trim() || null,
    boards: boardList.map((b) => ({ id: b.id, name: b.name, slug: b.slug })),
    selectedBoardId,
    openTasks,
    pendingApprovalsForMe: [],
    pendingApprovalsRequested: [],
    activeDevinSessions,
    autoUpdates: scopedAutoRows.slice(0, 6).map((r) => ({
      id: r.id,
      name: r.name,
      targetChannel: r.targetChannel,
      cadence: r.cadence,
      runTime: r.runTime,
      requireApproval: Boolean(r.requireApproval),
      enabled: Boolean(r.enabled),
      projectName: r.projectId ? (boardNameById.get(r.projectId) ?? null) : null,
    })),
    webAppUrl,
  };
}

async function publishAppHomeForUser(
  env: ApiEnv,
  slackCfg: SlackClientConfig,
  userId: string,
  slackUserId: string,
): Promise<void> {
  if (!slackCfg.token?.trim()) return;
  const prefs = await loadSlackBotPrefs(env, userId);
  if (!prefs.enableAppHome) return;
  const data = await buildHomeDataForUser(env, userId);
  const view = buildAppHomeView(data);
  await publishSlackHomeView(slackCfg, { userId: slackUserId, view }).catch(() => undefined);
}

// ────────────────────────────────────────────────────────────────────────────
// Hybrid Slack User & Workspace Resolution
// ────────────────────────────────────────────────────────────────────────────

async function findWorkspaceSlackBotConfig(
  env: ApiEnv,
  teamId?: string | null,
): Promise<{ integrationId: string; ownerUserId: string; clientConfig: SlackClientConfig } | null> {
  const db = drizzle(env.DB, { schema });
  const rows = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.provider, "slack"), eq(integrations.status, "connected")))
    .orderBy(desc(integrations.updatedAt));

  const cleanTeamId = teamId?.trim() && teamId.trim() !== "default" ? teamId.trim() : null;
  let untaggedFallback: (typeof rows)[number] | null = null;
  for (const row of rows) {
    const cfg = extractSlackClientConfig(row);
    if (!cfg?.token?.trim()) continue;
    const meta = parseJsonSafe<{ teamId?: string | null }>(row.configJson, {});
    if (cleanTeamId && meta.teamId === cleanTeamId) {
      return { integrationId: row.id, ownerUserId: row.userId, clientConfig: cfg };
    }
    // Only consider rows without a conflicting teamId as fallback (never route Workspace A's event to Workspace B's bot!)
    if (!untaggedFallback && (!cleanTeamId || !meta.teamId)) {
      untaggedFallback = row;
    }
  }

  if (untaggedFallback) {
    const cfg = extractSlackClientConfig(untaggedFallback);
    if (cfg) {
      return {
        integrationId: untaggedFallback.id,
        ownerUserId: untaggedFallback.userId,
        clientConfig: cfg,
      };
    }
  }
  return null;
}

async function resolveLinkedUser(
  env: ApiEnv,
  teamId: string,
  slackUserId: string,
  slackCfg: SlackClientConfig | null,
  integrationId: string | null,
): Promise<{ userId: string; slackDisplayName: string | null } | null> {
  const db = drizzle(env.DB, { schema });

  // 1. Direct lookup in slack_user_links
  const [link] = await db
    .select()
    .from(slackUserLinks)
    .where(and(eq(slackUserLinks.slackTeamId, teamId), eq(slackUserLinks.slackUserId, slackUserId)))
    .limit(1);

  if (link) {
    await db
      .update(slackUserLinks)
      .set({ lastActiveAt: new Date(), updatedAt: new Date() })
      .where(eq(slackUserLinks.id, link.id))
      .catch(() => undefined);
    return { userId: link.userId, slackDisplayName: link.slackDisplayName };
  }

  // 2. Hybrid auto-link by Slack email -> TrackerDo user email
  if (slackCfg?.token?.trim()) {
    const info = await getSlackUserInfo(slackCfg, slackUserId);
    if (info?.email) {
      const [matchedUser] = await db
        .select({ id: userTable.id })
        .from(userTable)
        .where(eq(userTable.email, info.email.toLowerCase().trim()))
        .limit(1);
      if (matchedUser) {
        const now = new Date();
        await db
          .insert(slackUserLinks)
          .values({
            userId: matchedUser.id,
            integrationId,
            slackTeamId: teamId,
            slackUserId,
            slackEmail: info.email.toLowerCase().trim(),
            slackDisplayName: info.displayName,
            linkedAt: now,
            lastActiveAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [slackUserLinks.slackTeamId, slackUserLinks.slackUserId],
            set: {
              userId: matchedUser.id,
              slackEmail: info.email.toLowerCase().trim(),
              slackDisplayName: info.displayName,
              lastActiveAt: now,
              updatedAt: now,
            },
          });
        return { userId: matchedUser.id, slackDisplayName: info.displayName };
      }
    }
  }

  return null;
}

async function linkSlackUserByPairCode(
  env: ApiEnv,
  code: string,
  teamId: string,
  slackUserId: string,
  slackCfg: SlackClientConfig | null,
  integrationId: string | null,
): Promise<{ ok: boolean; message: string; userId?: string }> {
  const cleanCode = code.replace(/\D/g, "");
  if (cleanCode.length !== 6) {
    return {
      ok: false,
      message:
        "Please pass the 6-digit code from TrackerDo Integrations: `/trackerdo link 123456`.",
    };
  }
  const raw = await env.SESSION_KV.get(pairCodeKvKey(cleanCode));
  if (!raw) {
    return {
      ok: false,
      message:
        "That pairing code is invalid or expired. Generate a fresh one in TrackerDo → Integrations → Slack.",
    };
  }
  const parsed = JSON.parse(raw) as { userId?: string };
  if (!parsed.userId) {
    return { ok: false, message: "Invalid pairing payload." };
  }

  const info = slackCfg?.token?.trim() ? await getSlackUserInfo(slackCfg, slackUserId) : null;
  const db = drizzle(env.DB, { schema });
  const now = new Date();

  await db
    .insert(slackUserLinks)
    .values({
      userId: parsed.userId,
      integrationId,
      slackTeamId: teamId,
      slackUserId,
      slackEmail: info?.email?.toLowerCase().trim() ?? null,
      slackDisplayName: info?.displayName ?? null,
      linkedAt: now,
      lastActiveAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [slackUserLinks.slackTeamId, slackUserLinks.slackUserId],
      set: {
        userId: parsed.userId,
        integrationId,
        slackEmail: info?.email?.toLowerCase().trim() ?? null,
        slackDisplayName: info?.displayName ?? null,
        lastActiveAt: now,
        updatedAt: now,
      },
    });

  await Promise.all([
    env.SESSION_KV.delete(pairCodeKvKey(cleanCode)).catch(() => undefined),
    env.SESSION_KV.delete(activePairKvKey(parsed.userId)).catch(() => undefined),
  ]);

  if (slackCfg?.token?.trim()) {
    await publishAppHomeForUser(env, slackCfg, parsed.userId, slackUserId);
  }

  return {
    ok: true,
    userId: parsed.userId,
    message:
      "✅ Linked your Slack account to TrackerDo! Open the *TrackerDo App Home* tab or type `/trackerdo help` to get started.",
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Unified Command Executor (used by Slash Commands, DM Chat & Simulator)
// ────────────────────────────────────────────────────────────────────────────

interface ExecutedBotCommand {
  text: string;
  blocks?: SlackBlock[];
  createdApprovalId?: string | null;
  createdTaskId?: string | null;
  responseType?: "ephemeral" | "in_channel";
}

async function executeBotTextCommand(
  env: ApiEnv,
  userId: string,
  rawInput: string,
  opts?: {
    channelId?: string | null;
    channelName?: string | null;
    teamId?: string | null;
    slackUserId?: string | null;
    isSimulation?: boolean;
  },
): Promise<ExecutedBotCommand> {
  const startedMs = Date.now();
  const trimmed = rawInput.trim();
  const [firstWord = "", ...restTokens] = trimmed.split(/\s+/);
  const sub = firstWord.toLowerCase();
  const rawRest = restTokens.join(" ").trim();
  const db = drizzle(env.DB, { schema });

  // Resolve project context from explicit #project-slug tag or Slack channel/workspace routing
  const routedContext = await resolveProjectFromSlackContext(env.DB, userId, {
    text: rawRest,
    slackChannelId: opts?.channelId ?? null,
    slackTeamId: opts?.teamId ?? null,
  });
  const routedProject = routedContext.project;
  const rest = routedContext.cleanedText || rawRest;

  const finish = async (kind: string, res: ExecutedBotCommand): Promise<ExecutedBotCommand> => {
    await recordBotEvent(env, userId, {
      kind,
      summary: `${sub || "menu"}: ${res.text.slice(0, 120)}`,
      latencyMs: Date.now() - startedMs,
    });
    return res;
  };

  // Help / Menu
  if (!sub || sub === "help") {
    return finish("help", {
      text: "TrackerDo Slack Bot commands",
      blocks: buildHelpBlocks(),
    });
  }

  // List Boards & #slug tags
  if (sub === "boards" || sub === "projects") {
    const boardList = await listActiveBoardsForSlack(env, userId);
    const allTasks = await db
      .select({
        projectId: externalTasks.projectId,
        status: externalTasks.status,
        archivedAt: externalTasks.archivedAt,
      })
      .from(externalTasks)
      .where(eq(externalTasks.userId, userId));
    const openCountByBoard = new Map<string, number>();
    for (const t of allTasks) {
      if (!t.projectId || t.archivedAt || DONE_STATUS_SET.has(t.status.toLowerCase())) continue;
      openCountByBoard.set(t.projectId, (openCountByBoard.get(t.projectId) ?? 0) + 1);
    }
    const lines = boardList.map((b) => {
      const openCount = openCountByBoard.get(b.id) ?? 0;
      return `• *${clipSlackText(b.name, 50)}* (\`#${b.slug}\`)${b.isDefault ? " · _default_" : ""} — ${openCount} open task${openCount === 1 ? "" : "s"}`;
    });
    const text = `Your TrackerDo Boards (${boardList.length}):\n${lines.join("\n")}`;
    return finish("boards", {
      text,
      blocks: [
        {
          type: "header",
          text: {
            type: "plain_text",
            text: `Your TrackerDo Boards (${boardList.length})`,
            emoji: true,
          },
        },
        {
          type: "section",
          text: { type: "mrkdwn", text: lines.join("\n") },
        },
        {
          type: "context",
          elements: [
            {
              type: "mrkdwn",
              text: "💡 Prefix any command with `#board-slug`, e.g. `/trackerdo add #office Fix login`, `/trackerdo standup #office`, or switch boards in *App Home*.",
            },
          ],
        },
      ],
    });
  }

  // Add Task
  if (sub === "add" || sub === "task" || sub === "todo") {
    if (!rest) {
      return finish("add_prompt", {
        text: "Use `/trackerdo add [#board-slug] <title> [!high|!urgent] [due:YYYY-MM-DD]` or click *+ Add Task* in App Home.",
      });
    }
    const created = await createTaskFromSlack(env, userId, {
      rawTitle: rest,
      projectId: routedProject?.id ?? null,
    });
    const boardTag = routedProject ? ` [${routedProject.name}]` : "";
    return finish("add_task", {
      text: `Added task ${created.externalId} — ${created.title}${boardTag} (${created.priority})`,
      blocks: buildTaskCreatedBlocks({
        ...created,
        projectName: routedProject?.name ?? null,
        webAppUrl: getWebOrigin(env),
      }),
      createdTaskId: created.id,
    });
  }

  // Log Work
  if (sub === "log" || sub === "worklog") {
    if (!rest) {
      return finish("log_prompt", {
        text: "Use `/trackerdo log [#board-slug] 2h Built feature #energized` or click *Log Work* in App Home.",
      });
    }
    const parsed = parseHoursAndMood(rest);
    const saved = await logWorkFromSlack(env, userId, {
      projectId: routedProject?.id ?? null,
      hours: parsed.hours,
      mood: parsed.mood,
      note: parsed.note || rest,
    });
    const boardLabel = routedProject ? ` · Board: *${routedProject.name}*` : "";
    return finish("log_work", {
      text: `✅ Logged work for *${saved.dateIso}* (${saved.totalHours}h total today · mood: *${saved.mood}*${routedProject ? ` · ${routedProject.name}` : ""}).`,
      blocks: [
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `✅ *Work Logged (${saved.dateIso})*\n• *Total Today:* ${saved.totalHours}h · *Mood:* ${saved.mood}${boardLabel}\n• *Entry:* ${clipSlackText(parsed.note || rest, 400)}`,
          },
        },
      ],
    });
  }

  // Fast Daily Update / Summary
  if (sub === "update" || sub === "summary" || sub === "status") {
    const home = await buildHomeDataForUser(
      env,
      userId,
      routedProject ? routedProject.id : undefined,
    );
    const activeBoardName =
      routedProject?.name ?? home.boards.find((b) => b.id === home.selectedBoardId)?.name ?? null;
    const taskLines =
      home.openTasks.length > 0
        ? home.openTasks
            .slice(0, 5)
            .map(
              (t) =>
                `• \`${t.externalId}\` ${clipSlackText(t.title, 90)} _(${!activeBoardName && t.projectName ? `${t.projectName} · ` : ""}${t.status})_`,
            )
            .join("\n")
        : "• All clear — no open tasks!";
    const headerTitle = activeBoardName
      ? `Daily Update · ${activeBoardName} · ${home.todayIso}`
      : `Daily Update · ${home.todayIso}`;
    const text = `TrackerDo Update${activeBoardName ? ` [${activeBoardName}]` : ""} (${home.todayIso}): ${home.hoursToday}h logged · ${home.streakDays}d streak · ${home.openTasks.length} open task(s).`;
    return finish("update", {
      text,
      blocks: [
        {
          type: "header",
          text: { type: "plain_text", text: clipSlackText(headerTitle, 148), emoji: true },
        },
        {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `*Logged Today:* ${home.hoursToday}h  ·  *Mood:* ${home.moodToday}  ·  *Streak:* 🔥 ${home.streakDays}d  ·  *Active Devin:* ${home.activeDevinSessions.length}`,
          },
        },
        {
          type: "section",
          text: { type: "mrkdwn", text: `*Top Open Tasks:*\n${taskLines}` },
        },
      ],
    });
  }

  // Standup Draft (direct 1-click post by default; optional approval if explicitly enabled)
  if (sub === "standup") {
    const dateIso = /^\d{4}-\d{2}-\d{2}$/.test(rest)
      ? rest
      : await resolveUserTodayIso(env, userId);
    const draft = await generateStandupDraft({
      env,
      rawDb: env.DB,
      userId,
      targetDate: dateIso,
      projectId: routedProject?.id ?? null,
    });
    const formatted = formatStandupSlackMessage({
      standup: draft.standup,
      links: draft.links ?? [],
    });
    const prefs = await loadSlackBotPrefs(env, userId);
    const targetChannel =
      prefs.defaultChannel || (opts?.channelName ? `#${opts.channelName}` : "#general");

    let approvalId: string | null = null;
    let postToken: string | null = null;
    if (prefs.requireStandupApproval) {
      const appr = await createApprovalRequest(env, {
        requesterUserId: userId,
        approverUserId: userId,
        projectId: routedProject?.id ?? null,
        kind: "standup_post",
        title: `Post Standup${routedProject ? ` (${routedProject.name})` : ""} (${dateIso}) to ${targetChannel}`,
        summary: formatted,
        payload: {
          projectId: routedProject?.id ?? null,
          text: formatted,
          targetChannel,
          alsoPostTeamFeed: false,
        },
        skipSlackDispatch: true,
      });
      approvalId = appr.id;
    } else {
      postToken = crypto.randomUUID();
      await env.SESSION_KV.put(
        standupPostKvKey(postToken),
        JSON.stringify({
          userId,
          text: formatted,
          targetChannel,
          projectId: routedProject?.id ?? null,
          boardName: routedProject?.name ?? null,
        }),
        { expirationTtl: 3600 },
      ).catch(() => undefined);
    }

    return finish("standup", {
      text: formatted,
      blocks: buildStandupPreviewBlocks({
        dateIso,
        formattedMrkdwn: formatted,
        approvalId,
        postToken,
        targetChannel,
        boardName: routedProject?.name ?? null,
      }),
      createdApprovalId: approvalId,
    });
  }

  // Auto-Post Channel Update Rule shortcut
  if (sub === "autopost") {
    if (!rest) {
      const rules = await listAutoUpdatesForUser(env, userId);
      if (rules.length === 0) {
        return finish("autopost_list", {
          text: "No automatic channel updates configured yet. Try `/trackerdo autopost #daily-standup 09:30 weekdays`.",
        });
      }
      const boardList = await listActiveBoardsForSlack(env, userId);
      const boardNameById = new Map(boardList.map((b) => [b.id, b.name]));
      const lines = rules.map((r) => {
        const bName = r.projectId ? boardNameById.get(r.projectId) : null;
        return `${r.enabled ? "🟢" : "⏸️"} *${r.name}*${bName ? ` [${bName}]` : ""} → \`${r.targetChannel}\` (${r.cadence} ${r.runTime} ${r.timezone})`;
      });
      return finish("autopost_list", {
        text: `Scheduled Channel Updates:\n${lines.join("\n")}`,
      });
    }
    const tokens = rest.split(/\s+/);
    const channelToken = tokens[0] ?? "#daily-standup";
    const timeToken = tokens.find((t) => /^\d{1,2}:\d{2}$/.test(t)) ?? "09:30";
    const cadenceToken = tokens.find((t) => /^(daily|weekdays|weekly)$/i.test(t))?.toLowerCase() as
      | "daily"
      | "weekdays"
      | "weekly"
      | undefined;
    const requireApproval = /\bapprove|approval|confirm\b/i.test(rest);
    const created = await createAutoUpdateForUser(env, userId, {
      projectId: routedProject?.id ?? null,
      name: routedProject ? `${routedProject.name} → ${channelToken}` : `Standup → ${channelToken}`,
      targetChannel: channelToken,
      format: "standup",
      cadence: cadenceToken ?? "weekdays",
      runTime: timeToken,
      requireApproval,
    });
    const boardTag = routedProject ? ` for board *${routedProject.name}*` : "";
    return finish("autopost_create", {
      text: `✅ Scheduled automatic updates${boardTag} to *${created.targetChannel}* (${created.cadence} at ${created.runTime} ${created.timezone}).`,
    });
  }

  // List Tasks
  if (sub === "tasks" || sub === "list") {
    const prioFilter = /^(urgent|high|medium|low)$/i.test(rest) ? rest.toLowerCase() : null;
    const [rows, boardList] = await Promise.all([
      db
        .select()
        .from(externalTasks)
        .where(eq(externalTasks.userId, userId))
        .orderBy(desc(externalTasks.updatedAt))
        .limit(50),
      listActiveBoardsForSlack(env, userId),
    ]);
    const boardNameById = new Map(boardList.map((b) => [b.id, b.name]));
    const open = rows
      .filter((t) => !t.archivedAt && !DONE_STATUS_SET.has(t.status.toLowerCase()))
      .filter((t) => (routedProject ? t.projectId === routedProject.id : true))
      .filter((t) => (!prioFilter ? true : (t.priority ?? "medium") === prioFilter))
      .slice(0, 8);
    if (open.length === 0) {
      return finish("list_tasks", {
        text: prioFilter
          ? `No open ${prioFilter} priority tasks found${routedProject ? ` in ${routedProject.name}` : ""}.`
          : `No open tasks right now${routedProject ? ` in ${routedProject.name}` : ""}! Use \`/trackerdo add <title>\` to add one.`,
      });
    }
    const headerTitle = `Open Tasks${routedProject ? ` · ${routedProject.name}` : ""}${prioFilter ? ` (${prioFilter})` : ""} · ${open.length}`;
    const blocks: SlackBlock[] = [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: clipSlackText(headerTitle, 148),
          emoji: true,
        },
      },
      ...open.map((t) => {
        const bName = !routedProject && t.projectId ? boardNameById.get(t.projectId) : null;
        const meta = [bName, t.status, t.priority ?? "medium"].filter(Boolean).join(" · ");
        return {
          type: "section",
          text: {
            type: "mrkdwn",
            text: `*\`${t.externalId}\`* ${clipSlackText(t.title, 120)} _(${meta})_`,
          },
          accessory: {
            type: "button",
            text: { type: "plain_text", text: "Mark Done", emoji: true },
            action_id: "task_quick_status",
            value: `done:${t.id}`,
          },
        };
      }),
    ];
    return finish("list_tasks", {
      text: open.map((t) => `• ${t.externalId} — ${t.title}`).join("\n"),
      blocks,
    });
  }

  // Complete Task
  if (sub === "done" || sub === "complete") {
    if (!rest) {
      return finish("done_prompt", {
        text: "Specify which task to complete: `/trackerdo done <task title or ID>`.",
      });
    }
    const matches = await runD1TaskFtsSearch(env.DB, userId, rest, 3);
    const target = matches[0];
    if (!target) {
      return finish("done_not_found", { text: `Could not find a task matching "${rest}".` });
    }
    await db
      .update(externalTasks)
      .set({ status: "done", updatedAt: new Date() })
      .where(and(eq(externalTasks.id, target.id), eq(externalTasks.userId, userId)));
    return finish("done_task", {
      text: `✅ Marked *${target.externalId} — ${target.title}* as Done!`,
    });
  }

  // Approvals list or quick request
  if (sub === "approvals" || sub === "approve") {
    if (!rest || sub === "approvals") {
      const list = await listApprovalsForUser(env, userId);
      if (list.pendingForMe.length === 0) {
        return finish("approvals_empty", {
          text: "No pending approvals waiting on you right now. Use `/trackerdo approve <title>` or click *Request Approval* in App Home.",
        });
      }
      const blocks: SlackBlock[] = [];
      for (const item of list.pendingForMe.slice(0, 3)) {
        blocks.push(...buildApprovalCardBlocks(toApprovalCardData(item, getWebOrigin(env))));
        blocks.push({ type: "divider" });
      }
      return finish("approvals_list", {
        text: `You have ${list.pendingForMe.length} pending approval(s).`,
        blocks,
      });
    }

    // Parse optional <@U12345> mention from `/trackerdo approve <@U123> Deploy v2.4`
    const mentionMatch = rest.match(/<@([UW][A-Z0-9]+)(?:\|[^>]+)?>/);
    const approverSlackUserId = mentionMatch?.[1] ?? null;
    const title = rest.replace(/<@[^>]+>/g, "").trim() || "Approval Request";
    const created = await createApprovalRequest(env, {
      requesterUserId: userId,
      approverSlackUserId,
      kind: "custom",
      title,
      summary: `Requested via Slack command${opts?.channelName ? ` in #${opts.channelName}` : ""}.`,
      skipSlackDispatch: Boolean(opts?.isSimulation),
    });
    return finish("approval_create", {
      text: `⏳ Approval requested: *${created.title}* (ID \`${created.id.slice(0, 8)}\`).`,
      blocks: buildApprovalCardBlocks(toApprovalCardData(created, getWebOrigin(env))),
      createdApprovalId: created.id,
    });
  }

  // Devin AI Delegation (gated by Approval Engine by default)
  if (sub === "devin") {
    if (!rest) {
      const sessions = await db
        .select()
        .from(devinSessions)
        .where(eq(devinSessions.userId, userId))
        .orderBy(desc(devinSessions.updatedAt))
        .limit(5);
      if (sessions.length === 0) {
        return finish("devin_status", {
          text: "No recent Devin sessions. Use `/trackerdo devin <task>` to start one.",
        });
      }
      const lines = sessions.map(
        (s) => `• *${s.title}* — _${s.status}_${s.url ? ` (<${s.url}|Open>)` : ""}`,
      );
      return finish("devin_status", { text: `*Recent Devin Sessions:*\n${lines.join("\n")}` });
    }

    const matches = await runD1TaskFtsSearch(
      env.DB,
      userId,
      rest,
      1,
      undefined,
      routedProject?.id ?? null,
    );
    const task = matches[0] ?? null;
    const title = task ? `${task.externalId} — ${task.title}` : rest;
    const prompt = task
      ? `Investigate and resolve task ${task.externalId}: ${task.title}`
      : `Investigate and complete: ${rest}`;
    const prefs = await loadSlackBotPrefs(env, userId);

    if (prefs.requireDevinApproval) {
      const appr = await createApprovalRequest(env, {
        requesterUserId: userId,
        approverUserId: userId,
        projectId: routedProject?.id ?? null,
        kind: "devin_launch",
        title,
        summary: `*Proposed Devin Prompt:*\n${prompt}`,
        relatedTaskId: task?.id ?? null,
        payload: { projectId: routedProject?.id ?? null, taskId: task?.id ?? null, title, prompt },
        skipSlackDispatch: Boolean(opts?.isSimulation),
      });
      return finish("devin_approval", {
        text: `⏳ Devin AI fix queued for approval: *${title}*`,
        blocks: buildApprovalCardBlocks(toApprovalCardData(appr, getWebOrigin(env))),
        createdApprovalId: appr.id,
      });
    }

    const session = await dispatchTaskToDevin(env.DB, {
      userId,
      projectId: routedProject?.id ?? null,
      taskId: task?.id ?? undefined,
      title,
      prompt,
    });
    return finish("devin_launch", {
      text: `🤖 Launched Devin session *${session.title}*${session.url ? ` (<${session.url}|Open>)` : ""}.`,
    });
  }

  // Carry-Over Note for Tomorrow
  if (sub === "tomorrow" || sub === "note") {
    if (!rest) {
      return finish("tomorrow_prompt", {
        text: "Usage: `/trackerdo tomorrow Remind team about DB migration`",
      });
    }
    const saved = await logWorkFromSlack(env, userId, {
      hours: 0,
      note: "",
      privateNextNote: rest,
    });
    return finish("tomorrow_note", {
      text: `📝 Saved carry-over note for tomorrow (attached to ${saved.dateIso}): _"${clipSlackText(rest, 200)}"_`,
    });
  }

  // Leave Request (creates leave_request approval)
  if (sub === "leave" || sub === "ooo") {
    const dateMatch = rest.match(/\b(\d{4}-\d{2}-\d{2})\b/);
    const userToday = await resolveUserTodayIso(env, userId);
    const tomorrowIso = shiftDateIso(userToday, 1);
    const dateIso = dateMatch?.[1] ?? (/\btomorrow\b/i.test(rest) ? tomorrowIso : userToday);
    const leaveDuration = /\bhalf\b/i.test(rest) ? "half" : "full";
    const leaveKind = /\bsick\b/i.test(rest) ? "sick" : /\bcomp\b/i.test(rest) ? "comp" : "casual";
    const mentionMatch = rest.match(/<@([UW][A-Z0-9]+)(?:\|[^>]+)?>/);

    const appr = await createApprovalRequest(env, {
      requesterUserId: userId,
      approverSlackUserId: mentionMatch?.[1] ?? null,
      approverUserId: mentionMatch?.[1] ? null : userId,
      kind: "leave_request",
      title: `${leaveDuration === "half" ? "Half-day" : "Full-day"} ${leaveKind} leave on ${dateIso}`,
      summary: rest || `Requesting ${leaveDuration}-day ${leaveKind} leave on ${dateIso}.`,
      payload: { date: dateIso, leaveDuration, leaveKind },
      skipSlackDispatch: Boolean(opts?.isSimulation),
    });

    return finish("leave_request", {
      text: `🌴 Leave approval requested for *${dateIso}* (${leaveDuration} · ${leaveKind}).`,
      blocks: buildApprovalCardBlocks(toApprovalCardData(appr, getWebOrigin(env))),
      createdApprovalId: appr.id,
    });
  }

  // Focus Sprint
  if (sub === "focus" || sub === "sprint") {
    const minMatch = rest.match(/\b(\d{1,3})\s*m?\b/i);
    const minutes = minMatch?.[1]
      ? Math.min(180, Math.max(5, Number.parseInt(minMatch[1], 10)))
      : 25;
    const taskQuery = minMatch ? rest.replace(minMatch[0], "").trim() : rest;
    let taskId: string | null = null;
    let taskTitle: string | null = taskQuery || null;
    if (taskQuery) {
      const hits = await runD1TaskFtsSearch(env.DB, userId, taskQuery, 1);
      if (hits[0]) {
        taskId = hits[0].id;
        taskTitle = `${hits[0].externalId} — ${hits[0].title}`;
      }
    }
    return finish("focus", {
      text: `🎯 Focus Sprint started (${minutes}m)${taskTitle ? ` on ${taskTitle}` : ""}.`,
      blocks: buildFocusSprintBlocks({ minutes, taskId, taskTitle }),
    });
  }

  // Trigger Background Source Sync
  if (sub === "sync") {
    const workflowId = `slack-sync-${userId.slice(0, 10)}-${Date.now()}`;
    const job = await createBackgroundJob(env.DB, {
      userId,
      kind: "task_sync",
      title: "Slack-triggered source sync",
      sourceProvider: "all",
      externalRunId: workflowId,
      status: "queued",
      stage: "Queued from Slack…",
      actionUrl: "/tasks",
    }).catch(() => null);
    await env.TASK_SYNC_WORKFLOW.create({
      id: workflowId,
      params: { userId, fullSync: false, jobId: job?.id },
    }).catch(() => undefined);
    return finish("sync", {
      text: "🔄 Background sync started for your connected GitHub, Jira, Google Tasks, and MCP sources!",
    });
  }

  // AI Brain Ask (explicit `ask` or natural language fallback)
  const question = sub === "ask" ? rest : trimmed;
  if (!question) {
    return finish("ask_prompt", {
      text: "Ask anything: `/trackerdo ask What did I ship last week?`",
    });
  }
  const brain = await askAgenticBrain({
    env,
    rawDb: env.DB,
    userId,
    question,
    limit: 6,
    projectId: routedProject?.id ?? null,
  });
  const citationLine =
    brain.citations.length > 0
      ? `\n\n_Sources: ${brain.citations
          .slice(0, 4)
          .map((c) => c.date)
          .join(", ")}_`
      : "";
  return finish("ask_brain", {
    text: `${brain.answer}${citationLine}`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: clipSlackText(`🧠 *TrackerDo AI Brain*\n${brain.answer}${citationLine}`, 2900),
        },
      },
    ],
  });
}

// ────────────────────────────────────────────────────────────────────────────
// Slack HTTP Ingress Handlers (Events, Slash Commands, Interactivity)
// ────────────────────────────────────────────────────────────────────────────

export async function handleSlackCommandsWebhook(
  request: Request,
  env: ApiEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }
  const rawBody = await request.text();
  const form = new URLSearchParams(rawBody);
  const teamId = form.get("team_id")?.trim() || "default";
  const slackUserId = form.get("user_id")?.trim() || "";
  const channelId = form.get("channel_id")?.trim() || "";
  const channelName = form.get("channel_name")?.trim() || "";
  const text = (form.get("text") ?? "").trim();
  const triggerId = form.get("trigger_id")?.trim() || "";
  const responseUrl = form.get("response_url")?.trim() || "";

  const verified = await verifySlackHttpRequest(request, rawBody, env, teamId);
  if (!verified.ok) {
    return Response.json({ error: verified.reason || "Unauthorized" }, { status: 401 });
  }
  if (verified.isDuplicateRetry) {
    return new Response("", { status: 200 });
  }

  const workspace = await findWorkspaceSlackBotConfig(env, teamId);
  const slackCfg = workspace?.clientConfig ?? null;
  const integrationId = workspace?.integrationId ?? null;

  // Handle `/trackerdo link <6-digit-code>` even before user is linked
  const linkMatch = text.match(/^link\s+(\d{6})$/i);
  if (linkMatch?.[1]) {
    const linked = await linkSlackUserByPairCode(
      env,
      linkMatch[1],
      teamId,
      slackUserId,
      slackCfg,
      integrationId,
    );
    return Response.json({ response_type: "ephemeral", text: linked.message });
  }

  const resolved = await resolveLinkedUser(env, teamId, slackUserId, slackCfg, integrationId);
  if (!resolved) {
    return Response.json({
      response_type: "ephemeral",
      text: `👋 Link your Slack account to TrackerDo first: open *${getWebOrigin(env)}/integrations* → *Slack* → *Generate 6-Digit Pairing Code*, then run \`/trackerdo link <code >\`.`,
    });
  }

  const [sub = ""] = text.toLowerCase().split(/\s+/);

  // Open interactive Modals synchronously when command has no args & triggerId is present
  if (triggerId && slackCfg?.token?.trim()) {
    if (sub === "add" && text.toLowerCase() === "add") {
      const [boards, routed] = await Promise.all([
        listActiveBoardsForSlack(env, resolved.userId),
        resolveProjectFromSlackContext(env.DB, resolved.userId, {
          slackChannelId: channelId,
          slackTeamId: teamId,
        }),
      ]);
      await openSlackModal(slackCfg, {
        triggerId,
        view: buildAddTaskModal({
          channelId,
          boards,
          defaultProjectId: routed.project?.id ?? boards.find((b) => b.isDefault)?.id ?? null,
        }),
      }).catch(() => undefined);
      return new Response("", { status: 200 });
    }
    if (sub === "log" && text.toLowerCase() === "log") {
      const [home, routed] = await Promise.all([
        buildHomeDataForUser(env, resolved.userId),
        resolveProjectFromSlackContext(env.DB, resolved.userId, {
          slackChannelId: channelId,
          slackTeamId: teamId,
        }),
      ]);
      await openSlackModal(slackCfg, {
        triggerId,
        view: buildLogWorkModal(
          {
            dateIso: home.todayIso,
            channelId,
            boards: home.boards,
            defaultProjectId:
              routed.project?.id ?? (home.selectedBoardId !== "all" ? home.selectedBoardId : null),
          },
          home.openTasks,
        ),
      }).catch(() => undefined);
      return new Response("", { status: 200 });
    }
    if (
      (sub === "approve" || sub === "leave") &&
      (text.toLowerCase() === "approve" || text.toLowerCase() === "leave")
    ) {
      const home = await buildHomeDataForUser(env, resolved.userId);
      await openSlackModal(slackCfg, {
        triggerId,
        view: buildRequestApprovalModal(home.openTasks, { dateIso: home.todayIso, channelId }),
      }).catch(() => undefined);
      return new Response("", { status: 200 });
    }
  }

  // Slow AI commands (`standup`, `ask`) -> immediate ack + ctx.waitUntil response_url
  if ((sub === "standup" || sub === "ask") && responseUrl) {
    ctx.waitUntil(
      (async () => {
        try {
          const result = await executeBotTextCommand(env, resolved.userId, text, {
            channelId,
            channelName,
            teamId,
            slackUserId,
          });
          await respondToSlackUrl(responseUrl, {
            response_type: "ephemeral",
            text: result.text,
            blocks: result.blocks,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Something went wrong";
          await respondToSlackUrl(responseUrl, {
            response_type: "ephemeral",
            text: `⚠️ ${msg}`,
          });
        }
      })(),
    );
    return Response.json({
      response_type: "ephemeral",
      text:
        sub === "standup"
          ? "✨ Drafting your standup with work links…"
          : "🧠 Searching TrackerDo AI Brain…",
    });
  }

  // Fast D1 commands return inline (<300ms)
  const result = await executeBotTextCommand(env, resolved.userId, text, {
    channelId,
    channelName,
    teamId,
    slackUserId,
  });

  if (slackCfg?.token?.trim()) {
    ctx.waitUntil(publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId));
  }

  return Response.json({
    response_type: result.responseType ?? "ephemeral",
    text: result.text,
    ...(result.blocks ? { blocks: result.blocks } : {}),
  });
}

export async function handleSlackInteractionsWebhook(
  request: Request,
  env: ApiEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }
  const rawBody = await request.text();
  const form = new URLSearchParams(rawBody);
  const rawPayload = form.get("payload");
  if (!rawPayload) {
    return Response.json({ error: "Missing Slack interaction payload." }, { status: 400 });
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawPayload) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const teamObj = payload.team as { id?: string } | undefined;
  const userObj = payload.user as { id?: string } | undefined;
  const teamId = teamObj?.id?.trim() || "default";
  const slackUserId = userObj?.id?.trim() || "";
  const triggerId = typeof payload.trigger_id === "string" ? payload.trigger_id : "";
  const responseUrl = typeof payload.response_url === "string" ? payload.response_url : "";
  const type = typeof payload.type === "string" ? payload.type : "";

  const verified = await verifySlackHttpRequest(request, rawBody, env, teamId);
  if (!verified.ok) {
    return Response.json({ error: verified.reason || "Unauthorized" }, { status: 401 });
  }
  if (verified.isDuplicateRetry) {
    return new Response("", { status: 200 });
  }

  const workspace = await findWorkspaceSlackBotConfig(env, teamId);
  const slackCfg = workspace?.clientConfig ?? null;
  const resolved = await resolveLinkedUser(
    env,
    teamId,
    slackUserId,
    slackCfg,
    workspace?.integrationId ?? null,
  );

  // 1. Message Shortcuts (`save_as_task`, `log_to_worklog`)
  if (type === "message_action" && triggerId && slackCfg?.token?.trim()) {
    const callbackId = typeof payload.callback_id === "string" ? payload.callback_id : "";
    const msgObj = payload.message as { text?: string; ts?: string } | undefined;
    const chObj = payload.channel as { id?: string } | undefined;
    const msgText = (msgObj?.text ?? "").trim();
    const channelId = chObj?.id ?? "";
    const permalink =
      channelId && msgObj?.ts
        ? await getSlackPermalink(slackCfg, { channel: channelId, messageTs: msgObj.ts })
        : null;

    if (callbackId === "save_as_task") {
      const firstLine = msgText.split("\n")[0]?.slice(0, 140) || "Follow up on Slack message";
      const desc = [msgText, permalink ? `\nSlack message: ${permalink}` : ""]
        .filter(Boolean)
        .join("\n");
      const [boards, routed] = resolved
        ? await Promise.all([
            listActiveBoardsForSlack(env, resolved.userId),
            resolveProjectFromSlackContext(env.DB, resolved.userId, {
              slackChannelId: channelId,
              slackTeamId: teamId,
            }),
          ])
        : [[], { project: null }];
      await openSlackModal(slackCfg, {
        triggerId,
        view: buildAddTaskModal({
          title: firstLine,
          description: desc,
          sourcePermalink: permalink ?? undefined,
          channelId,
          boards,
          defaultProjectId: routed.project?.id ?? boards.find((b) => b.isDefault)?.id ?? null,
        }),
      }).catch(() => undefined);
      return new Response("", { status: 200 });
    }

    if (callbackId === "log_to_worklog" && resolved) {
      const [home, routed] = await Promise.all([
        buildHomeDataForUser(env, resolved.userId),
        resolveProjectFromSlackContext(env.DB, resolved.userId, {
          slackChannelId: channelId,
          slackTeamId: teamId,
        }),
      ]);
      const note = [msgText, permalink ? `(${permalink})` : ""].filter(Boolean).join(" ");
      await openSlackModal(slackCfg, {
        triggerId,
        view: buildLogWorkModal(
          {
            dateIso: home.todayIso,
            note,
            channelId,
            boards: home.boards,
            defaultProjectId:
              routed.project?.id ?? (home.selectedBoardId !== "all" ? home.selectedBoardId : null),
          },
          home.openTasks,
        ),
      }).catch(() => undefined);
      return new Response("", { status: 200 });
    }
  }

  // 2. Block Actions (buttons, overflow menus)
  if (type === "block_actions") {
    const actions = Array.isArray(payload.actions)
      ? (payload.actions as Array<{
          action_id?: string;
          value?: string;
          selected_option?: { value?: string };
        }>)
      : [];
    const action = actions[0];
    const actionId = action?.action_id ?? "";
    const value = action?.value ?? action?.selected_option?.value ?? "";

    // Open-modal triggers must happen synchronously before returning 200 OK
    if (triggerId && slackCfg?.token?.trim()) {
      if (actionId === "home_open_add_task") {
        const [boards, savedBoard] = resolved
          ? await Promise.all([
              listActiveBoardsForSlack(env, resolved.userId),
              env.SESSION_KV.get(homeBoardKvKey(resolved.userId)).catch(() => null),
            ])
          : [[], null];
        const defaultProjectId =
          savedBoard && savedBoard !== "all" && boards.some((b) => b.id === savedBoard)
            ? savedBoard
            : (boards.find((b) => b.isDefault)?.id ?? boards[0]?.id ?? null);
        await openSlackModal(slackCfg, {
          triggerId,
          view: buildAddTaskModal({ boards, defaultProjectId }),
        }).catch(() => undefined);
        return new Response("", { status: 200 });
      }
      if (actionId === "home_open_log_work" && resolved) {
        const home = await buildHomeDataForUser(env, resolved.userId);
        await openSlackModal(slackCfg, {
          triggerId,
          view: buildLogWorkModal(
            {
              dateIso: home.todayIso,
              boards: home.boards,
              defaultProjectId: home.selectedBoardId !== "all" ? home.selectedBoardId : null,
            },
            home.openTasks,
          ),
        }).catch(() => undefined);
        return new Response("", { status: 200 });
      }
      if (actionId === "home_open_approval" && resolved) {
        const home = await buildHomeDataForUser(env, resolved.userId);
        await openSlackModal(slackCfg, {
          triggerId,
          view: buildRequestApprovalModal(home.openTasks, { dateIso: home.todayIso }),
        }).catch(() => undefined);
        return new Response("", { status: 200 });
      }
      if (actionId === "approval_request_changes" && value) {
        await openSlackModal(slackCfg, {
          triggerId,
          view: buildDecisionReasonModal(value, "changes_requested"),
        }).catch(() => undefined);
        return new Response("", { status: 200 });
      }
      if (actionId === "approval_edit_devin" && value) {
        const db = drizzle(env.DB, { schema });
        const [appr] = await db
          .select({ payloadJson: approvalRequests.payloadJson, title: approvalRequests.title })
          .from(approvalRequests)
          .where(eq(approvalRequests.id, value))
          .limit(1);
        const parsedPayload = parseJsonSafe<{ prompt?: string }>(appr?.payloadJson, {});
        await openSlackModal(slackCfg, {
          triggerId,
          view: buildEditDevinApprovalModal(
            value,
            parsedPayload.prompt || `Investigate and fix: ${appr?.title ?? ""}`,
          ),
        }).catch(() => undefined);
        return new Response("", { status: 200 });
      }
    }

    // Async work for buttons
    const runBlockAction = async () => {
      if (actionId === "approval_approve" || actionId === "approval_reject") {
        const decision = actionId === "approval_approve" ? "approved" : "rejected";
        const decided = await decideApprovalRequest(env, {
          approvalId: value,
          decision,
          deciderUserId: resolved?.userId ?? null,
          deciderSlackUserId: slackUserId || null,
        });
        if (responseUrl) {
          await respondToSlackUrl(responseUrl, {
            replace_original: true,
            text: `${decided.item.title} — ${decided.item.status}`,
            blocks: buildApprovalCardBlocks(toApprovalCardData(decided.item, getWebOrigin(env))),
          });
        }
        if (resolved && slackCfg?.token?.trim()) {
          await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
        }
        return;
      }

      if (!resolved) return;

      if (actionId === "home_select_board") {
        const nextBoard = value?.trim() || "all";
        await env.SESSION_KV.put(homeBoardKvKey(resolved.userId), nextBoard).catch(() => undefined);
        if (slackCfg?.token?.trim()) {
          await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
        }
        return;
      }

      if (actionId === "standup_post_now" && value) {
        const rawDraft = await env.SESSION_KV.get(standupPostKvKey(value)).catch(() => null);
        const parsed = parseJsonSafe<{
          userId?: string;
          text?: string;
          targetChannel?: string;
          projectId?: string | null;
        }>(rawDraft, {});
        if (!parsed.text || (parsed.userId && parsed.userId !== resolved.userId)) {
          if (responseUrl) {
            await respondToSlackUrl(responseUrl, {
              replace_original: true,
              text: "⚠️ This standup draft has expired. Run `/trackerdo standup` to generate a fresh one.",
            });
          }
          return;
        }
        const slackConn = await loadUserSlackIntegration(env.DB, resolved.userId, {
          projectId: parsed.projectId ?? null,
        });
        if (slackConn) {
          try {
            const sent = await sendSlackMessage(slackConn.clientConfig, {
              target: parsed.targetChannel,
              text: parsed.text,
            });
            await env.SESSION_KV.delete(standupPostKvKey(value)).catch(() => undefined);
            if (responseUrl) {
              await respondToSlackUrl(responseUrl, {
                replace_original: true,
                text: `✅ Posted standup to *${sent.resolvedTarget}*!`,
              });
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : "Could not post standup";
            if (responseUrl) {
              await respondToSlackUrl(responseUrl, {
                response_type: "ephemeral",
                text: `⚠️ Failed to post standup: ${msg}`,
              });
            }
          }
        }
        return;
      }

      if (actionId === "standup_dismiss" && value) {
        await env.SESSION_KV.delete(standupPostKvKey(value)).catch(() => undefined);
        if (responseUrl) {
          await respondToSlackUrl(responseUrl, {
            replace_original: true,
            text: "Standup draft dismissed.",
          });
        }
        return;
      }

      if (actionId === "task_quick_status" || actionId === "task_overflow_action") {
        const [verb, taskId] = value.split(":");
        if (!taskId) return;
        const db = drizzle(env.DB, { schema });
        if (verb === "devin") {
          const [task] = await db
            .select()
            .from(externalTasks)
            .where(and(eq(externalTasks.id, taskId), eq(externalTasks.userId, resolved.userId)))
            .limit(1);
          if (task) {
            const prefs = await loadSlackBotPrefs(env, resolved.userId);
            if (prefs.requireDevinApproval) {
              await createApprovalRequest(env, {
                requesterUserId: resolved.userId,
                approverUserId: resolved.userId,
                projectId: task.projectId ?? null,
                kind: "devin_launch",
                title: `${task.externalId} — ${task.title}`,
                summary: `Launch Devin AI to investigate and fix *${task.externalId}* (${task.title}).`,
                relatedTaskId: task.id,
                payload: {
                  projectId: task.projectId ?? null,
                  taskId: task.id,
                  title: `${task.externalId} — ${task.title}`,
                  prompt: `Investigate and resolve task ${task.externalId}: ${task.title}`,
                },
              });
            } else {
              try {
                const session = await dispatchTaskToDevin(env.DB, {
                  userId: resolved.userId,
                  projectId: task.projectId ?? null,
                  taskId: task.id,
                  title: `${task.externalId} — ${task.title}`,
                  prompt: `Investigate and resolve task ${task.externalId}: ${task.title}`,
                });
                const msg = `🤖 Launched Devin session *${session.title}*${session.url ? ` (<${session.url}|Open>)` : ""}.`;
                if (responseUrl) {
                  await respondToSlackUrl(responseUrl, { response_type: "ephemeral", text: msg });
                } else if (slackCfg?.token?.trim()) {
                  await sendSlackMessage(slackCfg, { target: slackUserId, text: msg }).catch(
                    () => undefined,
                  );
                }
              } catch (err) {
                const errText = `⚠️ ${err instanceof Error ? err.message : "Could not launch Devin"}`;
                if (responseUrl) {
                  await respondToSlackUrl(responseUrl, {
                    response_type: "ephemeral",
                    text: errText,
                  });
                } else if (slackCfg?.token?.trim()) {
                  await sendSlackMessage(slackCfg, { target: slackUserId, text: errText }).catch(
                    () => undefined,
                  );
                }
              }
            }
          }
        } else if (verb === "done" || verb === "in_progress" || verb === "in_review") {
          await db
            .update(externalTasks)
            .set({ status: verb, updatedAt: new Date() })
            .where(and(eq(externalTasks.id, taskId), eq(externalTasks.userId, resolved.userId)));
          if (responseUrl) {
            await respondToSlackUrl(responseUrl, {
              response_type: "ephemeral",
              text: `✅ Updated task status to *${verb.replace("_", " ")}*.`,
            });
          }
        }
        if (slackCfg?.token?.trim()) {
          await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
        }
        return;
      }

      if (actionId === "task_quick_devin" && value) {
        const db = drizzle(env.DB, { schema });
        const [task] = await db
          .select()
          .from(externalTasks)
          .where(and(eq(externalTasks.id, value), eq(externalTasks.userId, resolved.userId)))
          .limit(1);
        if (task) {
          const prefs = await loadSlackBotPrefs(env, resolved.userId);
          if (prefs.requireDevinApproval) {
            const appr = await createApprovalRequest(env, {
              requesterUserId: resolved.userId,
              approverUserId: resolved.userId,
              projectId: task.projectId ?? null,
              kind: "devin_launch",
              title: `${task.externalId} — ${task.title}`,
              summary: `Launch Devin AI for *${task.externalId}* — ${task.title}.`,
              relatedTaskId: task.id,
              payload: {
                projectId: task.projectId ?? null,
                taskId: task.id,
                title: `${task.externalId} — ${task.title}`,
                prompt: `Investigate and resolve task ${task.externalId}: ${task.title}`,
              },
            });
            if (responseUrl) {
              await respondToSlackUrl(responseUrl, {
                response_type: "ephemeral",
                text: `⏳ Devin launch awaiting approval (${appr.id.slice(0, 8)}).`,
                blocks: buildApprovalCardBlocks(toApprovalCardData(appr, getWebOrigin(env))),
              });
            }
          } else {
            try {
              const session = await dispatchTaskToDevin(env.DB, {
                userId: resolved.userId,
                projectId: task.projectId ?? null,
                taskId: task.id,
                title: `${task.externalId} — ${task.title}`,
                prompt: `Investigate and resolve task ${task.externalId}: ${task.title}`,
              });
              if (responseUrl) {
                await respondToSlackUrl(responseUrl, {
                  response_type: "ephemeral",
                  text: `🤖 Launched Devin session *${session.title}*${session.url ? ` (<${session.url}|Open>)` : ""}.`,
                });
              }
            } catch (err) {
              if (responseUrl) {
                await respondToSlackUrl(responseUrl, {
                  response_type: "ephemeral",
                  text: `⚠️ ${err instanceof Error ? err.message : "Could not launch Devin"}`,
                });
              }
            }
          }
        }
        return;
      }

      if (actionId === "focus_complete_log") {
        const parsed = parseJsonSafe<{
          minutes?: number;
          taskId?: string | null;
          taskTitle?: string | null;
        }>(value, {});
        const mins = parsed.minutes ?? 25;
        const hrs = Math.round((mins / 60) * 100) / 100;
        const saved = await logWorkFromSlack(env, resolved.userId, {
          hours: hrs,
          mood: "energized",
          note: `Completed ${mins}m Focus Sprint${parsed.taskTitle ? ` on ${parsed.taskTitle}` : ""}`,
          taskId: parsed.taskId ?? null,
        });
        if (responseUrl) {
          await respondToSlackUrl(responseUrl, {
            replace_original: true,
            text: `✅ Focus Sprint logged! Added ${hrs}h (${saved.totalHours}h total today).`,
          });
        }
        return;
      }

      if (actionId === "home_draft_standup") {
        const savedBoard = await env.SESSION_KV.get(homeBoardKvKey(resolved.userId)).catch(
          () => null,
        );
        let standupCmd = "standup";
        if (savedBoard && savedBoard !== "all") {
          const boards = await listActiveBoardsForSlack(env, resolved.userId);
          const match = boards.find((b) => b.id === savedBoard);
          if (match) standupCmd = `standup #${match.slug}`;
        }
        const result = await executeBotTextCommand(env, resolved.userId, standupCmd, {
          slackUserId,
        });
        if (slackCfg?.token?.trim()) {
          await sendSlackMessage(slackCfg, {
            target: slackUserId,
            text: result.text,
            blocks: result.blocks,
          }).catch(() => undefined);
          await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
        }
        return;
      }

      if (actionId === "home_sync_sources") {
        await executeBotTextCommand(env, resolved.userId, "sync", { slackUserId });
        if (slackCfg?.token?.trim()) {
          await sendSlackMessage(slackCfg, {
            target: slackUserId,
            text: "🔄 Source sync started! Your Jira, GitHub, Google Tasks, and MCP items will refresh shortly.",
          }).catch(() => undefined);
        }
      }
    };

    // In dev/E2E without response_url (direct webhook tests), await synchronously so D1 state is immediately verifiable
    if (!responseUrl && env.SLACK_ALLOW_UNSIGNED_DEV === "true") {
      await runBlockAction();
    } else {
      ctx.waitUntil(runBlockAction().catch(() => undefined));
    }
    return new Response("", { status: 200 });
  }

  // 3. Modal Submissions (`view_submission`)
  if (type === "view_submission") {
    const view = payload.view as {
      callback_id?: string;
      private_metadata?: string;
      state?: { values?: Record<string, Record<string, Record<string, unknown>>> };
    };
    const callbackId = view?.callback_id ?? "";
    const values = view?.state?.values ?? {};
    const meta = parseJsonSafe<Record<string, string | null>>(view?.private_metadata, {});

    const getVal = (blockId: string, actionId: string): string => {
      const entry = values[blockId]?.[actionId];
      if (!entry) return "";
      if (typeof entry.value === "string") return entry.value;
      if (typeof entry.selected_date === "string") return entry.selected_date;
      if (typeof entry.selected_user === "string") return entry.selected_user;
      const opt = entry.selected_option as { value?: string } | undefined;
      return opt?.value ?? "";
    };
    const hasCheckbox = (blockId: string, actionId: string, target: string): boolean => {
      const entry = values[blockId]?.[actionId];
      const opts = Array.isArray(entry?.selected_options)
        ? (entry.selected_options as Array<{ value?: string }>)
        : [];
      return opts.some((o) => o.value === target);
    };

    const runModalSubmission = async () => {
      if (callbackId === "modal_approval_decision_reason" && meta.approvalId) {
        const decision = meta.decision === "changes_requested" ? "changes_requested" : "rejected";
        await decideApprovalRequest(env, {
          approvalId: meta.approvalId,
          decision,
          deciderUserId: resolved?.userId ?? null,
          deciderSlackUserId: slackUserId || null,
          note: getVal("decision_note_block", "decision_note"),
        });
        if (resolved && slackCfg?.token?.trim()) {
          await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
        }
        return;
      }

      if (callbackId === "modal_edit_devin_approval" && meta.approvalId) {
        const editedPrompt = getVal("devin_prompt_block", "devin_prompt");
        await decideApprovalRequest(env, {
          approvalId: meta.approvalId,
          decision: "approved",
          deciderUserId: resolved?.userId ?? null,
          deciderSlackUserId: slackUserId || null,
          overridePrompt: editedPrompt,
        });
        if (resolved && slackCfg?.token?.trim()) {
          await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
        }
        return;
      }

      if (!resolved) return;

      if (callbackId === "modal_add_task") {
        const title = getVal("task_title_block", "task_title");
        const projectId = getVal("task_project_block", "task_project") || null;
        const priority = (getVal("task_priority_block", "task_priority") ||
          "medium") as TaskPriority;
        const dueDate = getVal("task_due_block", "task_due") || null;
        const description = getVal("task_desc_block", "task_desc") || null;
        const linkToday = hasCheckbox("task_options_block", "task_options", "link_today");
        const created = await createTaskFromSlack(env, resolved.userId, {
          rawTitle: title,
          projectId,
          priority,
          dueDate,
          description,
          url: meta.sourcePermalink ?? null,
          linkToday,
        });
        const boards = projectId ? await listActiveBoardsForSlack(env, resolved.userId) : [];
        const boardName = projectId ? (boards.find((b) => b.id === projectId)?.name ?? null) : null;
        if (slackCfg?.token?.trim()) {
          await sendSlackMessage(slackCfg, {
            target: slackUserId,
            text: `✅ Added task ${created.externalId} — ${created.title}${boardName ? ` [${boardName}]` : ""}`,
            blocks: buildTaskCreatedBlocks({
              ...created,
              projectName: boardName,
              webAppUrl: getWebOrigin(env),
            }),
          }).catch(() => undefined);
          await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
        }
        return;
      }

      if (callbackId === "modal_log_work") {
        const dateIso =
          getVal("log_date_block", "log_date") || (await resolveUserTodayIso(env, resolved.userId));
        const projectId = getVal("log_project_block", "log_project") || null;
        const hours = Number.parseFloat(getVal("log_hours_block", "log_hours") || "0");
        const mood = (getVal("log_mood_block", "log_mood") || "good") as
          | "energized"
          | "good"
          | "steady"
          | "tired"
          | "blocked";
        const note = getVal("log_note_block", "log_note");
        const taskId = getVal("log_task_block", "log_task") || null;
        const privateNextNote = getVal("log_tomorrow_block", "log_tomorrow") || null;
        const saved = await logWorkFromSlack(env, resolved.userId, {
          dateIso,
          projectId,
          hours: Number.isFinite(hours) ? hours : 0,
          mood,
          note,
          taskId,
          privateNextNote,
          shareTeamFeed: false,
        });
        if (slackCfg?.token?.trim()) {
          await sendSlackMessage(slackCfg, {
            target: slackUserId,
            text: `✅ Saved worklog for *${saved.dateIso}* (${saved.totalHours}h total · ${saved.mood}).`,
          }).catch(() => undefined);
          await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
        }
        return;
      }

      if (callbackId === "modal_request_approval") {
        const kind = (getVal("appr_kind_block", "appr_kind") || "task_signoff") as
          | "task_signoff"
          | "leave_request"
          | "custom";
        const approverSlackUserId = getVal("appr_approver_block", "appr_approver") || null;
        const title = getVal("appr_title_block", "appr_title") || "Approval Request";
        const summary = getVal("appr_summary_block", "appr_summary") || "";
        const leaveDate =
          getVal("appr_leave_date_block", "appr_leave_date") ||
          (await resolveUserTodayIso(env, resolved.userId));
        const leaveSpec =
          getVal("appr_leave_duration_block", "appr_leave_duration") || "full:casual";
        const [leaveDuration = "full", leaveKind = "casual"] = leaveSpec.split(":");
        const relatedTaskId = getVal("appr_task_block", "appr_task") || null;

        await createApprovalRequest(env, {
          requesterUserId: resolved.userId,
          approverSlackUserId,
          kind,
          title,
          summary,
          relatedTaskId,
          payload:
            kind === "leave_request"
              ? { date: leaveDate, leaveDuration, leaveKind }
              : { taskId: relatedTaskId },
        });
        if (slackCfg?.token?.trim()) {
          await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
        }
      }
    };

    if (env.SLACK_ALLOW_UNSIGNED_DEV === "true") {
      await runModalSubmission();
    } else {
      ctx.waitUntil(runModalSubmission().catch(() => undefined));
    }
    return Response.json({ response_action: "clear" });
  }

  return new Response("", { status: 200 });
}

export async function handleSlackEventsWebhook(
  request: Request,
  env: ApiEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }
  const rawBody = await request.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
  }

  const teamId = typeof body.team_id === "string" ? body.team_id : "default";
  const verified = await verifySlackHttpRequest(request, rawBody, env, teamId);
  if (!verified.ok) {
    return Response.json({ error: verified.reason || "Unauthorized" }, { status: 401 });
  }

  // Slack Events API URL verification challenge
  if (body.type === "url_verification" && typeof body.challenge === "string") {
    return Response.json({ challenge: body.challenge });
  }

  if (verified.isDuplicateRetry) {
    return Response.json({ ok: true, deduped: true });
  }

  const event = body.event as Record<string, unknown> | undefined;
  if (!event) return Response.json({ ok: true });

  const eventType = typeof event.type === "string" ? event.type : "";
  const slackUserId = typeof event.user === "string" ? event.user : "";
  const channel = typeof event.channel === "string" ? event.channel : "";
  const threadTs = typeof event.thread_ts === "string" ? event.thread_ts : null;
  const messageTs = typeof event.ts === "string" ? event.ts : null;

  // Ignore bot messages and message edits/deletes to prevent loops
  if (event.bot_id || event.subtype) {
    return Response.json({ ok: true });
  }

  const processEvent = async () => {
    const workspace = await findWorkspaceSlackBotConfig(env, teamId);
    const slackCfg = workspace?.clientConfig ?? null;
    if (!slackUserId) return;

    const resolved = await resolveLinkedUser(
      env,
      teamId,
      slackUserId,
      slackCfg,
      workspace?.integrationId ?? null,
    );

    if (eventType === "app_home_opened") {
      if (!slackCfg?.token?.trim()) return;
      if (!resolved) {
        await publishSlackHomeView(slackCfg, {
          userId: slackUserId,
          view: {
            type: "home",
            blocks: [
              {
                type: "header",
                text: { type: "plain_text", text: "Welcome to TrackerDo 👋", emoji: true },
              },
              {
                type: "section",
                text: {
                  type: "mrkdwn",
                  text: `Link your Slack account to see your boards, tasks, worklogs & standups here.\n\n1. Open *${getWebOrigin(env)}/integrations* → *Slack*\n2. Click *Generate 6-Digit Pairing Code*\n3. Run \`/trackerdo link <code>\` in any Slack channel or DM.`,
                },
              },
            ],
          },
        }).catch(() => undefined);
        return;
      }
      await publishAppHomeForUser(env, slackCfg, resolved.userId, slackUserId);
      return;
    }

    if (eventType === "app_mention" || (eventType === "message" && event.channel_type === "im")) {
      const rawText = (typeof event.text === "string" ? event.text : "")
        .replace(/<@[A-Z0-9]+>/g, "")
        .trim();
      if (!rawText) return;

      // Support typing `link 123456` directly in DM
      const linkMatch = rawText.match(/^link\s+(\d{6})$/i);
      if (linkMatch?.[1]) {
        const res = await linkSlackUserByPairCode(
          env,
          linkMatch[1],
          teamId,
          slackUserId,
          slackCfg,
          workspace?.integrationId ?? null,
        );
        if (slackCfg?.token?.trim() && channel) {
          await sendSlackMessage(slackCfg, {
            target: channel,
            threadTs: threadTs ?? messageTs,
            text: res.message,
          }).catch(() => undefined);
        }
        return;
      }

      if (!resolved) {
        if (slackCfg?.token?.trim() && channel) {
          await sendSlackMessage(slackCfg, {
            target: channel,
            threadTs: threadTs ?? messageTs,
            text: `👋 Pair your Slack user first with \`/trackerdo link <6-digit-code>\` from *${getWebOrigin(env)}/integrations*.`,
          }).catch(() => undefined);
        }
        return;
      }

      const prefs = await loadSlackBotPrefs(env, resolved.userId);
      if (!prefs.enableDmBrain && eventType === "message") return;

      // Check if replying inside a Devin notification thread (KV mapping)
      if (threadTs) {
        const mappedDevinId = await env.SESSION_KV.get(
          `slack:devin-thread:${channel}:${threadTs}`,
        ).catch(() => null);
        if (mappedDevinId) {
          const devinConn = await loadUserDevinIntegration(env.DB, resolved.userId);
          const devinCfg = devinConn?.clientConfig ?? null;
          if (devinCfg) {
            await sendDevinMessage(devinCfg, mappedDevinId, rawText).catch(() => undefined);
            if (slackCfg?.token?.trim()) {
              await sendSlackMessage(slackCfg, {
                target: channel,
                threadTs,
                text: "📨 Forwarded your reply to Devin AI.",
              }).catch(() => undefined);
            }
            return;
          }
        }
      }

      // Normalize natural-language DM phrasing into our fast command router
      let normalized = rawText;
      if (/^(?:add|create)\s+(?:a\s+)?task\s+/i.test(rawText)) {
        normalized = `add ${rawText.replace(/^(?:add|create)\s+(?:a\s+)?task\s+/i, "")}`;
      } else if (/^(?:log\s+work|record\s+work)\s+/i.test(rawText)) {
        normalized = `log ${rawText.replace(/^(?:log\s+work|record\s+work)\s+/i, "")}`;
      } else if (
        /^(?:give\s+me\s+(?:my\s+)?|my\s+)?(?:daily\s+)?(?:update|summary)$/i.test(rawText)
      ) {
        normalized = "update";
      } else if (/^(?:draft\s+)?(?:my\s+)?standup$/i.test(rawText)) {
        normalized = "standup";
      } else if (/^(?:show\s+)?(?:my\s+)?approvals$/i.test(rawText)) {
        normalized = "approvals";
      }

      const result = await executeBotTextCommand(env, resolved.userId, normalized, {
        channelId: channel,
        slackUserId,
      });

      if (slackCfg?.token?.trim() && channel) {
        await sendSlackMessage(slackCfg, {
          target: channel,
          threadTs: eventType === "app_mention" ? (threadTs ?? messageTs) : threadTs,
          text: result.text,
          blocks: result.blocks,
        }).catch(() => undefined);
      }
    }
  };

  if (env.SLACK_ALLOW_UNSIGNED_DEV === "true") {
    await processEvent();
  } else {
    ctx.waitUntil(processEvent().catch(() => undefined));
  }

  return Response.json({ ok: true });
}

// ────────────────────────────────────────────────────────────────────────────
// Built-In Interactive Simulator (Local & Web UI Testing without ngrok)
// ────────────────────────────────────────────────────────────────────────────

export async function simulateSlackCommandForUser(
  env: ApiEnv,
  _ctx: ExecutionContext | undefined,
  userId: string,
  input: SlackBotSimulateInput,
): Promise<SlackBotSimulateResult> {
  const startedMs = Date.now();

  if (input.mode === "app_home") {
    const data = await buildHomeDataForUser(env, userId);
    const view = buildAppHomeView(data);
    return {
      ok: true,
      mode: "app_home",
      responseText: `App Home ready: ${data.hoursToday}h today · ${data.boards.length} board(s) · ${data.openTasks.length} open task(s) · ${data.autoUpdates.length} auto-post rule(s).`,
      blocksJson: JSON.stringify(view.blocks, null, 2),
      createdApprovalId: null,
      createdTaskId: null,
      latencyMs: Date.now() - startedMs,
    };
  }

  const rawText = (input.text ?? "").trim() || "update";
  const result = await executeBotTextCommand(env, userId, rawText, {
    channelName: input.channelName?.replace(/^#/, "") || "general",
    isSimulation: true,
  });

  return {
    ok: true,
    mode: input.mode,
    responseText: result.text,
    blocksJson: JSON.stringify(result.blocks ?? [], null, 2),
    createdApprovalId: result.createdApprovalId ?? null,
    createdTaskId: result.createdTaskId ?? null,
    latencyMs: Date.now() - startedMs,
  };
}
