import type {
  AgentActionRecord,
  AgentRunItem,
  AgentScheduleItem,
  AppNotification,
  CodingAgentProvider,
  CodingAgentSessionMetadata,
  DevinAttachment,
  DevinMessage,
  DevinPullRequest,
  DevinSessionFeed,
  DevinSessionItem,
  NotificationKind,
  SlackConnectionMeta,
  SlackWorkspaceSummary,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import {
  type AgentRunRow,
  type AgentScheduleRow,
  type DevinSessionRow,
  devinBots,
  devinSessions,
  externalTasks,
  type IntegrationRow,
  integrations,
  type NotificationRow,
  notifications,
  projectIntegrations,
  projects,
  slackUserLinks,
  taskComments,
  taskPrLinks,
  user as userTable,
  worklogs,
  worklogTaskLinks,
} from "@trackerdo/db";
import { workdayIsoInTimeZone } from "@trackerdo/domain";
import {
  buildAuthorizationHeader,
  createDevinSession,
  createT3CodeThread,
  type DevinClientConfig,
  fetchGitHubPrByUrl,
  formatCodingAgentProviderLabel,
  formatTaskSlackMessage,
  getDevinSession,
  getT3CodeThread,
  isNonAuthoredGitHubPr,
  listDevinSessionAttachments,
  listDevinSessionMessages,
  listDevinSessions,
  listT3CodeThreads,
  lookupDevinUserIdByEmail,
  markdownToSlackMrkdwn,
  normalizeT3CodeEndpointUrl,
  parseStoredCredentials,
  refreshOAuthIfNeeded,
  resolveTaskSourceDate,
  type SlackClientConfig,
  type SlackSendResult,
  sendSlackMessage,
  type T3CodeClientConfig,
  type T3CodeSessionMetadata,
  type TaskSlackDevinItem,
  type TaskSlackPrItem,
} from "@trackerdo/integrations";
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { decryptCredential, encryptCredential } from "./crypto.js";
import type { ApiEnv } from "./env.js";
import {
  ensureUserDefaultProject,
  parseProjectCommsConfig,
  parseProjectDevinConfig,
} from "./project-helpers.js";
import {
  buildScreenshotUploadInstruction,
  createSignedSessionMediaUploadUrl,
  mergeSessionMediaIntoFeed,
  readActiveSessionMedia,
  shouldRequestScreenshots,
} from "./session-media.js";
import { loadUserTimePrefs } from "./time-prefs.js";

export function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw?.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function mergeConfigJsonError(
  existingConfigJson: string | null | undefined,
  errorMessage: string | null,
  extra?: Record<string, unknown>,
): string {
  const prev = parseJsonSafe<Record<string, unknown>>(existingConfigJson, {});
  const next: Record<string, unknown> = { ...prev, ...(extra ?? {}) };
  if (errorMessage) {
    next.lastError = errorMessage.trim().slice(0, 500);
    next.lastErrorAt = new Date().toISOString();
  } else {
    delete next.lastError;
    delete next.lastErrorAt;
  }
  return JSON.stringify(next);
}

export function isReconnectRequiredError(errorMessage: string | null | undefined): boolean {
  if (!errorMessage) return false;
  return /\b(401|403|invalid_token|invalid_grant|unauthorized|expired|reconnect|bad credentials|saml sso|token refresh failed)\b/i.test(
    errorMessage,
  );
}

export async function recordIntegrationSyncError(
  rawDb: D1Database,
  integrationId: string,
  errorMessage: string,
): Promise<void> {
  const db = drizzle(rawDb, { schema });
  const [row] = await db
    .select({ configJson: integrations.configJson })
    .from(integrations)
    .where(eq(integrations.id, integrationId))
    .limit(1);
  if (!row) return;
  await db
    .update(integrations)
    .set({
      status: "error",
      configJson: mergeConfigJsonError(row.configJson, errorMessage),
      updatedAt: new Date(),
    })
    .where(eq(integrations.id, integrationId));
}

export function serializeDevinSession(row: DevinSessionRow): DevinSessionItem {
  const repos = parseJsonSafe<string[]>(row.reposJson, []);
  const pullRequests = parseJsonSafe<DevinPullRequest[]>(row.pullRequestsJson, []);
  const metadata = parseJsonSafe<CodingAgentSessionMetadata | null>(row.metadataJson, null);
  const provider: CodingAgentProvider = row.provider === "t3code" ? "t3code" : "devin";
  return {
    id: row.id,
    provider,
    taskId: row.taskId,
    projectId: row.projectId ?? null,
    integrationId: row.integrationId ?? null,
    botId: row.botId ?? null,
    parentDevinSessionId: row.parentDevinSessionId ?? null,
    isBotRoot: Boolean(row.isBotRoot),
    needsAttention: Boolean(row.needsAttention),
    attentionReason: row.attentionReason ?? null,
    acuUsed: row.acuUsed ?? null,
    devinSessionId: row.devinSessionId,
    title: row.title,
    prompt: row.prompt,
    status: row.status,
    statusDetail: row.statusDetail,
    url: row.url,
    repos: Array.isArray(repos) ? repos : [],
    pullRequests: Array.isArray(pullRequests) ? pullRequests : [],
    metadata,
    lastMessage: row.lastMessage,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function extractDevinSessionIdFromMetadata(metadataJson: string | null): string | null {
  if (!metadataJson) return null;
  const parsed = parseJsonSafe<Record<string, unknown> | null>(metadataJson, null);
  const raw = parsed?.devinSessionId;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

export function normalizeNotificationActionUrl(input: {
  actionUrl?: string | null;
  relatedTaskId?: string | null;
  kind?: NotificationKind;
  devinSessionId?: string | null;
}): string | null {
  const relatedTaskId = input.relatedTaskId?.trim() || null;
  const kind = input.kind;
  const devinSessionId = input.devinSessionId?.trim() || null;

  if (relatedTaskId) {
    const params = new URLSearchParams({ taskId: relatedTaskId });
    if (kind === "devin") {
      params.set("tab", "devin");
      if (devinSessionId) {
        params.set("sessionId", devinSessionId);
      }
    }
    return `/tasks?${params.toString()}`;
  }

  const trimmed = input.actionUrl?.trim();
  if (trimmed?.startsWith("/") && !trimmed.startsWith("//")) {
    return trimmed;
  }

  if (kind === "devin") {
    return "/tasks";
  }

  if (trimmed && /^https?:\/\//i.test(trimmed)) {
    return kind === "briefing" || kind === "agent" ? "/agents" : "/tasks";
  }

  return null;
}

export function serializeNotification(row: NotificationRow): AppNotification {
  const devinSessionId = extractDevinSessionIdFromMetadata(row.metadataJson);
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    actionUrl: normalizeNotificationActionUrl({
      actionUrl: row.actionUrl,
      relatedTaskId: row.relatedTaskId,
      kind: row.kind,
      devinSessionId,
    }),
    relatedTaskId: row.relatedTaskId,
    metadataJson: row.metadataJson,
    isRead: Boolean(row.isRead),
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeAgentSchedule(row: AgentScheduleRow): AgentScheduleItem {
  return {
    id: row.id,
    projectId: row.projectId ?? null,
    name: row.name,
    description: row.description,
    prompt: row.prompt,
    cadence: row.cadence,
    runTime: row.runTime,
    dayOfWeek: row.dayOfWeek ?? null,
    timezone: row.timezone,
    enabled: Boolean(row.enabled),
    allowInAppNotify: Boolean(row.allowInAppNotify),
    allowSlackReminder: Boolean(row.allowSlackReminder),
    allowDevinFix: Boolean(row.allowDevinFix),
    targetDevinBotId: row.targetDevinBotId ?? null,
    allowCreateTask: Boolean(row.allowCreateTask),
    requireSlackApproval: Boolean(row.requireSlackApproval),
    slackTarget: row.slackTarget ?? null,
    lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
    nextRunAt: row.nextRunAt ? row.nextRunAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeAgentRun(row: AgentRunRow): AgentRunItem {
  const actions = parseJsonSafe<AgentActionRecord[]>(row.actionsJson, []);
  return {
    id: row.id,
    scheduleId: row.scheduleId ?? null,
    trigger: row.trigger,
    status: row.status,
    summary: row.summary,
    actions: Array.isArray(actions) ? actions : [],
    provider: row.provider,
    model: row.model,
    error: row.error ?? null,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export function extractDevinClientConfig(row: IntegrationRow): DevinClientConfig | null {
  const parsedCreds = parseStoredCredentials(row.encryptedCredentials);
  let apiKey = "";
  if (parsedCreds.kind === "oauth") {
    apiKey = parsedCreds.accessToken;
  } else if (parsedCreds.kind === "raw") {
    apiKey = parsedCreds.headerValue;
  }
  if (!apiKey.trim()) return null;

  const cfg = parseJsonSafe<{ orgId?: string | null; baseUrl?: string | null }>(row.configJson, {});
  const baseUrl = cfg.baseUrl?.trim() || row.endpointUrl?.trim() || "https://api.devin.ai";
  const orgId = cfg.orgId?.trim() || null;

  return {
    apiKey,
    orgId,
    baseUrl,
  };
}

export function extractSlackClientConfig(row: IntegrationRow): SlackClientConfig | null {
  const parsedCreds = parseStoredCredentials(row.encryptedCredentials);
  const cfg = parseJsonSafe<{
    webhookUrl?: string | null;
    defaultTarget?: string | null;
    apiBaseUrl?: string | null;
  }>(row.configJson, {});

  let token: string | null = null;
  if (parsedCreds.kind === "oauth") {
    token = parsedCreds.accessToken;
  } else if (parsedCreds.kind === "raw") {
    const raw = parsedCreds.headerValue.replace(/^Bearer\s+/i, "").trim();
    if (raw && !/^https?:\/\//i.test(raw)) {
      token = raw;
    }
  }

  let webhookUrl = cfg.webhookUrl?.trim() || null;
  if (!webhookUrl && row.endpointUrl && /hooks\.slack\.com|webhook/i.test(row.endpointUrl)) {
    webhookUrl = row.endpointUrl.trim();
  }
  if (!webhookUrl && parsedCreds.kind === "raw" && /^https?:\/\//i.test(parsedCreds.headerValue)) {
    webhookUrl = parsedCreds.headerValue.trim();
  }

  const apiBaseUrl =
    cfg.apiBaseUrl?.trim() ||
    (row.endpointUrl && !/hooks\.slack\.com|webhook/i.test(row.endpointUrl)
      ? row.endpointUrl.trim()
      : "https://slack.com/api");

  if (!token && !webhookUrl) return null;

  return {
    token,
    webhookUrl,
    apiBaseUrl,
    defaultTarget: cfg.defaultTarget?.trim() || null,
  };
}

export interface T3CodeSecurityContext {
  encryptionSecret?: string | null;
  allowLocalHttp?: boolean;
}

export async function loadUserT3CodeIntegration(
  rawDb: D1Database,
  userId: string,
  opts?: {
    integrationId?: string | null;
    projectId?: string | null;
    security?: T3CodeSecurityContext;
  },
): Promise<{
  row: IntegrationRow;
  clientConfig: T3CodeClientConfig;
  devinConfig: ReturnType<typeof parseProjectDevinConfig> | null;
  projectAiBrief: string | null;
  projectName: string | null;
} | null> {
  const db = drizzle(rawDb, { schema });
  let row: IntegrationRow | null = null;
  let devinConfig: ReturnType<typeof parseProjectDevinConfig> | null = null;
  let projectAiBrief: string | null = null;
  let projectName: string | null = null;

  if (opts?.integrationId?.trim()) {
    const [byId] = await db
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.id, opts.integrationId.trim()),
          eq(integrations.userId, userId),
          eq(integrations.provider, "t3code"),
        ),
      )
      .limit(1);
    if (byId) row = byId;
  }

  if (opts?.projectId && opts.projectId !== "all" && opts.projectId !== "inbox") {
    const [proj] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, opts.projectId), eq(projects.userId, userId)))
      .limit(1);
    if (proj) {
      projectAiBrief = proj.aiBrief ?? null;
      projectName = proj.name;
    }

    const boundRows = await db
      .select({ binding: projectIntegrations, integration: integrations })
      .from(projectIntegrations)
      .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
      .where(
        and(
          eq(projectIntegrations.userId, userId),
          eq(projectIntegrations.projectId, opts.projectId),
          eq(projectIntegrations.enabled, true),
          eq(integrations.provider, "t3code"),
        ),
      )
      .orderBy(desc(projectIntegrations.updatedAt));

    const preferred = row
      ? (boundRows.find((b) => b.integration.id === row?.id) ?? boundRows[0])
      : boundRows[0];
    if (preferred) {
      if (!row) row = preferred.integration;
      devinConfig = parseProjectDevinConfig(preferred.binding.devinConfigJson);
    }
  }

  if (!row) {
    const scopeFilter =
      opts?.projectId && opts.projectId !== "all" && opts.projectId !== "inbox"
        ? or(
            eq(integrations.scope, "global"),
            isNull(integrations.ownerProjectId),
            eq(integrations.ownerProjectId, opts.projectId),
          )
        : or(eq(integrations.scope, "global"), isNull(integrations.ownerProjectId));
    const [fallback] = await db
      .select()
      .from(integrations)
      .where(and(eq(integrations.userId, userId), eq(integrations.provider, "t3code"), scopeFilter))
      .orderBy(desc(integrations.updatedAt))
      .limit(1);
    row = fallback ?? null;
  }

  if (!row) return null;

  const cfg = parseJsonSafe<{ endpointUrl?: string }>(row.configJson, {});
  const endpointUrl = normalizeT3CodeEndpointUrl(row.endpointUrl || cfg.endpointUrl || "");
  if (!endpointUrl) return null;

  const integrationId = row.id;
  const encSecret = opts?.security?.encryptionSecret ?? null;
  const decryptedCreds = await decryptCredential(row.encryptedCredentials, encSecret);
  const clientConfig: T3CodeClientConfig = {
    endpointUrl,
    rawCredentials: decryptedCreds,
    allowLocalHttp: opts?.security?.allowLocalHttp,
    onCredentialsRefreshed: async (updatedRaw: string) => {
      const toStore = encSecret ? await encryptCredential(updatedRaw, encSecret) : updatedRaw;
      await db
        .update(integrations)
        .set({
          encryptedCredentials: toStore,
          status: "connected",
        })
        .where(eq(integrations.id, integrationId));
    },
  };

  return { row, clientConfig, devinConfig, projectAiBrief, projectName };
}

export async function loadUserDevinIntegration(
  rawDb: D1Database,
  userId: string,
  opts?: { integrationId?: string | null; projectId?: string | null },
) {
  const db = drizzle(rawDb, { schema });
  let row: IntegrationRow | null = null;
  let devinConfig: ReturnType<typeof parseProjectDevinConfig> | null = null;
  let projectAiBrief: string | null = null;
  let projectName: string | null = null;

  // 1. Explicit integrationId takes highest priority (prevents multi-org session cross-talk)
  if (opts?.integrationId?.trim()) {
    const [byId] = await db
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.id, opts.integrationId.trim()),
          eq(integrations.userId, userId),
          eq(integrations.provider, "devin"),
        ),
      )
      .limit(1);
    row = byId ?? null;
  }

  // 2. Project-bound Devin integration (with project defaults + aiBrief)
  if (opts?.projectId?.trim() && opts.projectId !== "all" && opts.projectId !== "inbox") {
    const [proj] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, opts.projectId.trim()), eq(projects.userId, userId)))
      .limit(1);
    if (proj) {
      projectName = proj.name;
      projectAiBrief = proj.aiBrief?.trim() || null;
      const [bound] = await db
        .select({
          binding: projectIntegrations,
          integration: integrations,
        })
        .from(projectIntegrations)
        .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
        .where(
          and(
            eq(projectIntegrations.userId, userId),
            eq(projectIntegrations.projectId, proj.id),
            eq(projectIntegrations.enabled, true),
            eq(integrations.provider, "devin"),
          ),
        )
        .orderBy(desc(projectIntegrations.updatedAt))
        .limit(1);

      if (bound) {
        if (!row) row = bound.integration;
        devinConfig = parseProjectDevinConfig(bound.binding.devinConfigJson);
      }
    }
  }

  // 3. Global fallback to user's newest connected Devin integration
  if (!row) {
    const [fallback] = await db
      .select()
      .from(integrations)
      .where(and(eq(integrations.userId, userId), eq(integrations.provider, "devin")))
      .orderBy(desc(integrations.updatedAt))
      .limit(1);
    row = fallback ?? null;
  }

  if (!row) return null;
  const clientConfig = extractDevinClientConfig(row);
  if (!clientConfig) return null;
  return { row, clientConfig, devinConfig, projectAiBrief, projectName };
}

export function extractSlackConnectionMeta(row: IntegrationRow): SlackConnectionMeta {
  const cfg = parseJsonSafe<{
    teamId?: string | null;
    teamName?: string | null;
    defaultTarget?: string | null;
    signingSecret?: string | null;
    webhookUrl?: string | null;
  }>(row.configJson, {});
  const clientConfig = extractSlackClientConfig(row);
  const deliveryMode: "bot_api" | "webhook" | "none" = clientConfig?.token?.trim()
    ? "bot_api"
    : clientConfig?.webhookUrl?.trim()
      ? "webhook"
      : "none";
  return {
    teamId: cfg.teamId?.trim() || null,
    teamName: cfg.teamName?.trim() || null,
    deliveryMode,
    defaultTarget: cfg.defaultTarget?.trim() || null,
    signingSecretConfigured: Boolean(cfg.signingSecret?.trim()),
  };
}

export async function listUserSlackWorkspaces(
  rawDb: D1Database,
  userId: string,
  serverSigningSecret?: string | null,
): Promise<SlackWorkspaceSummary[]> {
  const db = drizzle(rawDb, { schema });
  const [slackRows, bindingRows, linkRows] = await Promise.all([
    db
      .select()
      .from(integrations)
      .where(and(eq(integrations.userId, userId), eq(integrations.provider, "slack")))
      .orderBy(desc(integrations.updatedAt)),
    db
      .select({
        integrationId: projectIntegrations.integrationId,
        projectId: projectIntegrations.projectId,
      })
      .from(projectIntegrations)
      .where(and(eq(projectIntegrations.userId, userId), eq(projectIntegrations.enabled, true))),
    db
      .select()
      .from(slackUserLinks)
      .where(eq(slackUserLinks.userId, userId))
      .orderBy(desc(slackUserLinks.lastActiveAt)),
  ]);

  const boundMap = new Map<string, string[]>();
  for (const b of bindingRows) {
    const list = boundMap.get(b.integrationId) ?? [];
    if (!list.includes(b.projectId)) list.push(b.projectId);
    boundMap.set(b.integrationId, list);
  }

  const hasServerSecret = Boolean(serverSigningSecret?.trim());

  return slackRows.map((row) => {
    const meta = extractSlackConnectionMeta(row);
    const matchedLink =
      linkRows.find((l) => l.integrationId === row.id) ??
      (meta.teamId ? linkRows.find((l) => l.slackTeamId === meta.teamId) : undefined) ??
      null;
    return {
      integrationId: row.id,
      displayName: row.displayName,
      teamId: meta.teamId ?? matchedLink?.slackTeamId ?? null,
      teamName: meta.teamName,
      deliveryMode: meta.deliveryMode,
      scope: row.scope ?? "global",
      ownerProjectId: row.ownerProjectId ?? null,
      boundProjectIds: boundMap.get(row.id) ?? [],
      defaultTarget: meta.defaultTarget,
      linked: Boolean(matchedLink),
      slackDisplayName: matchedLink?.slackDisplayName ?? null,
      signingSecretConfigured: meta.signingSecretConfigured || hasServerSecret,
    };
  });
}

export async function loadUserSlackIntegration(
  rawDb: D1Database,
  userId: string,
  opts?: {
    integrationId?: string | null;
    projectId?: string | null;
    teamId?: string | null;
    allowPrivateFallback?: boolean;
  },
) {
  const db = drizzle(rawDb, { schema });
  let row: IntegrationRow | null = null;
  let defaultProjectChannel: string | null = null;
  let isProjectBound = false;

  const scopedProjectId =
    opts?.projectId?.trim() && opts.projectId !== "all" && opts.projectId !== "inbox"
      ? opts.projectId.trim()
      : null;

  // 1. Explicit integrationId takes highest priority
  if (opts?.integrationId?.trim()) {
    const [byId] = await db
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.id, opts.integrationId.trim()),
          eq(integrations.userId, userId),
          eq(integrations.provider, "slack"),
        ),
      )
      .limit(1);
    row = byId ?? null;
    if (row && scopedProjectId) {
      const [boundSame] = await db
        .select({ commsConfigJson: projectIntegrations.commsConfigJson })
        .from(projectIntegrations)
        .where(
          and(
            eq(projectIntegrations.userId, userId),
            eq(projectIntegrations.projectId, scopedProjectId),
            eq(projectIntegrations.integrationId, row.id),
            eq(projectIntegrations.enabled, true),
          ),
        )
        .limit(1);
      if (boundSame) {
        isProjectBound = true;
        defaultProjectChannel =
          parseProjectCommsConfig(boundSame.commsConfigJson).defaultChannel?.trim() || null;
      }
    }
  }

  // 2. Explicit Slack workspace teamId match
  if (!row && opts?.teamId?.trim()) {
    const targetTeam = opts.teamId.trim();
    const candidates = await db
      .select()
      .from(integrations)
      .where(and(eq(integrations.userId, userId), eq(integrations.provider, "slack")))
      .orderBy(desc(integrations.updatedAt));
    row =
      candidates.find((c) => {
        const meta = parseJsonSafe<{ teamId?: string | null }>(c.configJson, {});
        return meta.teamId === targetTeam;
      }) ?? null;
  }

  // 3. Project-bound Slack integration (with board-specific defaultChannel)
  if (!row && scopedProjectId) {
    const [bound] = await db
      .select({
        binding: projectIntegrations,
        integration: integrations,
      })
      .from(projectIntegrations)
      .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
      .where(
        and(
          eq(projectIntegrations.userId, userId),
          eq(projectIntegrations.projectId, scopedProjectId),
          eq(projectIntegrations.enabled, true),
          eq(integrations.provider, "slack"),
        ),
      )
      .orderBy(desc(projectIntegrations.updatedAt))
      .limit(1);
    if (bound) {
      row = bound.integration;
      isProjectBound = true;
      defaultProjectChannel =
        parseProjectCommsConfig(bound.binding.commsConfigJson).defaultChannel?.trim() || null;
    }
  }

  // 4. Direct user Slack integration fallback
  // Cross-workspace isolation guardrail: when scoped to a specific project board with no Slack binding,
  // ONLY fall back to a `global` Slack workspace — never silently leak into another board's `project`-private Slack!
  if (!row) {
    const directConditions = [
      eq(integrations.userId, userId),
      eq(integrations.provider, "slack"),
      ...(scopedProjectId && !opts?.allowPrivateFallback ? [eq(integrations.scope, "global")] : []),
    ];
    const [directRow] = await db
      .select()
      .from(integrations)
      .where(and(...directConditions))
      .orderBy(desc(integrations.updatedAt))
      .limit(1);
    row = directRow ?? null;
  }

  // 5. Fallback for teammates in a shared Slack workspace installed by another user (global context only)
  if (!row && !scopedProjectId) {
    const [link] = await db
      .select({ integrationId: slackUserLinks.integrationId })
      .from(slackUserLinks)
      .where(eq(slackUserLinks.userId, userId))
      .orderBy(desc(slackUserLinks.linkedAt))
      .limit(1);

    if (link?.integrationId) {
      const [workspaceRow] = await db
        .select()
        .from(integrations)
        .where(and(eq(integrations.id, link.integrationId), eq(integrations.provider, "slack")))
        .limit(1);
      row = workspaceRow ?? null;
    }
  }

  if (!row) return null;
  const clientConfig = extractSlackClientConfig(row);
  if (!clientConfig) return null;
  if (defaultProjectChannel) {
    clientConfig.defaultTarget = defaultProjectChannel;
  }
  const meta = extractSlackConnectionMeta(row);
  return {
    row,
    clientConfig,
    isProjectBound,
    teamId: meta.teamId,
    teamName: meta.teamName,
    deliveryMode: meta.deliveryMode,
  };
}

export async function createInAppNotification(
  rawDb: D1Database,
  input: {
    userId: string;
    title: string;
    body: string;
    kind?: NotificationKind;
    actionUrl?: string | null;
    relatedTaskId?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<AppNotification> {
  const db = drizzle(rawDb, { schema });
  const kind = input.kind ?? "reminder";
  const devinSessionId =
    typeof input.metadata?.devinSessionId === "string" ? input.metadata.devinSessionId : null;
  const normalizedActionUrl = normalizeNotificationActionUrl({
    actionUrl: input.actionUrl,
    relatedTaskId: input.relatedTaskId,
    kind,
    devinSessionId,
  });
  const [created] = await db
    .insert(notifications)
    .values({
      userId: input.userId,
      kind,
      title: input.title.trim().slice(0, 180),
      body: input.body.trim().slice(0, 4000),
      actionUrl: normalizedActionUrl,
      relatedTaskId: input.relatedTaskId ?? null,
      metadataJson: input.metadata ? JSON.stringify(input.metadata) : null,
      isRead: false,
      readAt: null,
      createdAt: new Date(),
    })
    .returning();

  if (!created) throw new Error("Failed to insert notification");
  return serializeNotification(created);
}

export async function dispatchTaskToDevin(
  rawDb: D1Database,
  input: {
    userId: string;
    provider?: CodingAgentProvider;
    taskId?: string;
    projectId?: string | null;
    integrationId?: string | null;
    title?: string;
    prompt?: string;
    extraInstructions?: string;
    repos?: string[];
    includeTaskContext?: boolean;
    bypassApproval?: boolean;
    playbookId?: string;
    devinMode?: "normal" | "fast" | "lite";
    t3EnvironmentId?: string;
    t3ProjectId?: string;
    t3ProviderInstanceId?: string;
    t3DriverKind?: string;
    t3Model?: string;
    t3RuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
    t3InteractionMode?: "default" | "plan";
    t3WorkspaceStrategy?: "root" | "worktree";
    captureScreenshots?: boolean;
    apiEnv?: ApiEnv;
    security?: T3CodeSecurityContext;
  },
): Promise<DevinSessionItem> {
  const db = drizzle(rawDb, { schema });

  let taskRow: typeof externalTasks.$inferSelect | null = null;
  if (input.taskId) {
    const [found] = await db
      .select()
      .from(externalTasks)
      .where(and(eq(externalTasks.id, input.taskId), eq(externalTasks.userId, input.userId)))
      .limit(1);
    if (!found) {
      throw new Error(`Task ${input.taskId} not found.`);
    }
    taskRow = found;
  }

  const resolvedProjectId =
    input.projectId && input.projectId !== "all" && input.projectId !== "inbox"
      ? input.projectId
      : (taskRow?.projectId ?? (await ensureUserDefaultProject(rawDb, input.userId)).id);

  // Determine target coding-agent provider: explicit input.provider, or inferred from integrationId
  let resolvedProvider: CodingAgentProvider = input.provider ?? "devin";
  if (!input.provider && input.integrationId?.trim()) {
    const [selectedInt] = await db
      .select({ provider: integrations.provider })
      .from(integrations)
      .where(
        and(eq(integrations.id, input.integrationId.trim()), eq(integrations.userId, input.userId)),
      )
      .limit(1);
    if (selectedInt?.provider === "t3code") {
      resolvedProvider = "t3code";
    }
  }

  const t3Conn =
    resolvedProvider === "t3code"
      ? await loadUserT3CodeIntegration(rawDb, input.userId, {
          integrationId: input.integrationId,
          projectId: resolvedProjectId,
          security: input.security,
        })
      : null;
  const devinConn =
    resolvedProvider === "devin"
      ? await loadUserDevinIntegration(rawDb, input.userId, {
          integrationId: input.integrationId,
          projectId: resolvedProjectId,
        })
      : null;

  if (resolvedProvider === "t3code" && !t3Conn) {
    throw new Error("T3 Code is not connected yet. Connect T3 Code in Integrations first.");
  }
  if (resolvedProvider === "devin" && !devinConn) {
    throw new Error("Devin is not connected yet. Connect Devin in Integrations first.");
  }

  const activeConfig = t3Conn?.devinConfig ?? devinConn?.devinConfig ?? null;
  const activeProjectName = t3Conn?.projectName ?? devinConn?.projectName ?? null;
  const activeProjectAiBrief = t3Conn?.projectAiBrief ?? devinConn?.projectAiBrief ?? null;

  const inferredRepos = new Set<string>([
    ...(input.repos ?? []).map((r) => r.trim()).filter(Boolean),
    ...(activeConfig?.defaultRepos ?? []).map((r) => r.trim()).filter(Boolean),
  ]);
  const contextLines: string[] = [];
  if (activeProjectName) {
    contextLines.push(`Project Board: ${activeProjectName}`);
  }
  if (activeProjectAiBrief) {
    contextLines.push(`Project Context Brief:\n${activeProjectAiBrief}`);
  }
  if (activeConfig?.promptContext?.trim()) {
    contextLines.push(`Project Coding Agent Instructions:\n${activeConfig.promptContext.trim()}`);
  }

  if (taskRow) {
    const found = taskRow;
    if (input.includeTaskContext !== false) {
      contextLines.push(
        `Task: [${found.externalId}] ${found.title}`,
        `Source: ${found.provider.toUpperCase()} | Status: ${found.status}`,
      );
      if (found.url) contextLines.push(`URL: ${found.url}`);

      const trimmedDescription = found.description?.trim() ?? "";
      if (trimmedDescription) {
        contextLines.push(`Task Description:\n${trimmedDescription}`);
      }

      const meta = parseJsonSafe<Record<string, unknown>>(found.metadataJson, {});
      if (typeof meta.repo === "string" && meta.repo.includes("/")) {
        inferredRepos.add(meta.repo);
      }
      if (
        typeof meta.details === "string" &&
        meta.details.trim() &&
        meta.details.trim() !== trimmedDescription
      ) {
        contextLines.push(`Details: ${meta.details.trim()}`);
      }

      // Include linked PRs
      const prLinks = await db
        .select({ prTaskId: taskPrLinks.prTaskId })
        .from(taskPrLinks)
        .where(and(eq(taskPrLinks.userId, input.userId), eq(taskPrLinks.taskId, found.id)));

      if (prLinks.length > 0) {
        const prRows = await db
          .select()
          .from(externalTasks)
          .where(
            and(
              eq(externalTasks.userId, input.userId),
              inArray(
                externalTasks.id,
                prLinks.map((p) => p.prTaskId),
              ),
            ),
          );
        if (prRows.length > 0) {
          contextLines.push("Linked Pull Requests:");
          for (const pr of prRows) {
            const prMeta = parseJsonSafe<Record<string, unknown>>(pr.metadataJson, {});
            if (typeof prMeta.repo === "string" && prMeta.repo.includes("/")) {
              inferredRepos.add(prMeta.repo);
            }
            const branchInfo =
              typeof prMeta.headRef === "string" ? ` (branch: ${prMeta.headRef})` : "";
            const ciInfo =
              typeof prMeta.ciState === "string" && prMeta.ciState !== "unknown"
                ? ` [CI: ${prMeta.ciState}]`
                : "";
            contextLines.push(
              `- ${pr.externalId}: ${pr.title}${branchInfo}${ciInfo}${pr.url ? ` — ${pr.url}` : ""}`,
            );
          }
        }
      }

      // Include personal task comments/notes
      const comments = await db
        .select()
        .from(taskComments)
        .where(and(eq(taskComments.userId, input.userId), eq(taskComments.taskId, found.id)))
        .orderBy(asc(taskComments.createdAt));

      if (comments.length > 0) {
        contextLines.push("Personal Developer Notes on This Task:");
        for (const c of comments.slice(-8)) {
          const text = (c.contentMarkdown || c.contentText || "").trim();
          if (text) contextLines.push(`- ${text.slice(0, 600)}`);
        }
      }
    }
  }

  const finalPromptParts: string[] = [];

  // Look up TrackerDo user for Devin attribution (create_as_user_id + clear author label)
  const [userRow] = await db
    .select({ name: userTable.name, email: userTable.email })
    .from(userTable)
    .where(eq(userTable.id, input.userId))
    .limit(1);

  const authorLabel = userRow?.name?.trim() ? `${userRow.name.trim()} (TrackerDo)` : null;

  if (input.prompt?.trim()) {
    finalPromptParts.push(input.prompt.trim());
  } else if (taskRow) {
    finalPromptParts.push(
      `Investigate and fix the following engineering task, run tests, and open a clean Pull Request with a concise summary.`,
    );
  }
  if (authorLabel) {
    finalPromptParts.push(`Requested by: ${authorLabel}`);
  }
  if (contextLines.length > 0) {
    finalPromptParts.push(contextLines.join("\n"));
  }
  if (input.extraInstructions?.trim()) {
    finalPromptParts.push(`Additional Instructions:\n${input.extraInstructions.trim()}`);
  }

  const finalPrompt = finalPromptParts.join("\n\n").trim();
  if (!finalPrompt) {
    throw new Error("A task or prompt is required to launch a coding agent session.");
  }

  const title =
    input.title?.trim() ||
    (taskRow ? `Fix ${taskRow.externalId}: ${taskRow.title}` : finalPrompt.slice(0, 96));

  const repos = Array.from(inferredRepos);

  if (resolvedProvider === "t3code" && t3Conn) {
    const effectiveEnvId =
      input.t3EnvironmentId?.trim() || activeConfig?.t3EnvironmentId?.trim() || undefined;
    const effectiveT3ProjectId =
      input.t3ProjectId?.trim() || activeConfig?.t3ProjectId?.trim() || undefined;
    const effectiveInstanceId =
      input.t3ProviderInstanceId?.trim() || activeConfig?.t3ProviderInstanceId?.trim() || undefined;
    let effectiveModel = input.t3Model?.trim() || activeConfig?.t3Model?.trim() || undefined;
    if (effectiveInstanceId && !effectiveModel && t3Conn.row.configJson) {
      const cachedCfg = parseJsonSafe<{
        providers?: Array<{ instanceId?: string; models?: Array<{ id?: string }> }>;
      }>(t3Conn.row.configJson, {});
      const matchedProvider = cachedCfg.providers?.find(
        (p) => p.instanceId === effectiveInstanceId,
      );
      const fallbackModelId = matchedProvider?.models?.[0]?.id?.trim();
      if (fallbackModelId) {
        effectiveModel = fallbackModelId;
      }
    }
    const effectiveRuntimeMode =
      input.t3RuntimeMode ?? activeConfig?.t3RuntimeMode ?? "auto-accept-edits";

    const preallocatedSessionId = crypto.randomUUID();
    let t3Prompt =
      repos.length > 0 ? `${finalPrompt}\n\nTarget Repositories: ${repos.join(", ")}` : finalPrompt;

    if (input.apiEnv && shouldRequestScreenshots(input.captureScreenshots, t3Prompt)) {
      const signed = await createSignedSessionMediaUploadUrl(input.apiEnv, {
        sessionRowId: preallocatedSessionId,
        userId: input.userId,
      });
      t3Prompt = `${t3Prompt}\n\n${buildScreenshotUploadInstruction(signed.uploadUrl)}`;
    }

    const remote = await createT3CodeThread(t3Conn.clientConfig, {
      title,
      prompt: t3Prompt,
      environmentId: effectiveEnvId,
      projectId: effectiveT3ProjectId,
      providerInstanceId: effectiveInstanceId,
      driverKind: input.t3DriverKind?.trim() || undefined,
      model: effectiveModel,
      runtimeMode: effectiveRuntimeMode,
      interactionMode: input.t3InteractionMode ?? "default",
      workspaceStrategy: input.t3WorkspaceStrategy ?? "worktree",
      clientRequestId: crypto.randomUUID(),
    });

    const now = new Date();
    const [saved] = await db
      .insert(devinSessions)
      .values({
        id: preallocatedSessionId,
        userId: input.userId,
        integrationId: t3Conn.row.id,
        projectId: resolvedProjectId,
        taskId: taskRow?.id ?? null,
        provider: "t3code",
        devinSessionId: remote.session.sessionId,
        title: remote.session.title || title,
        prompt: finalPrompt,
        status: remote.session.status,
        statusDetail: remote.session.statusDetail,
        url: remote.session.url,
        reposJson: repos.length > 0 ? JSON.stringify(repos) : null,
        pullRequestsJson:
          remote.session.pullRequests.length > 0
            ? JSON.stringify(remote.session.pullRequests)
            : null,
        metadataJson: JSON.stringify(remote.metadata),
        lastMessage: remote.session.lastMessage,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!saved) throw new Error("Failed to save T3 Code session");

    const providerLabel = formatCodingAgentProviderLabel("t3code", {
      agentHarness: remote.metadata.agentHarness,
      environmentLabel: remote.metadata.environmentLabel,
    });
    await createInAppNotification(rawDb, {
      userId: input.userId,
      kind: "devin",
      title: `${providerLabel} started: ${saved.title}`,
      body: `Thread \`${remote.session.sessionId}\` is now **${remote.session.status}**.${taskRow ? " Open the task to follow progress." : ""}`,
      actionUrl: taskRow ? "/tasks" : "/agents",
      relatedTaskId: taskRow?.id ?? null,
      metadata: {
        provider: "t3code",
        devinSessionId: remote.session.sessionId,
        status: remote.session.status,
      },
    }).catch(() => undefined);

    return serializeDevinSession(saved);
  }

  if (!devinConn) {
    throw new Error("Devin is not connected yet. Connect Devin in Integrations first.");
  }

  const devinUserId =
    userRow?.email || userRow?.name
      ? await lookupDevinUserIdByEmail(devinConn.clientConfig, userRow?.email ?? "", userRow?.name)
      : null;

  const effectivePlaybookId =
    input.playbookId?.trim() || devinConn.devinConfig?.defaultPlaybookId?.trim() || undefined;
  const effectiveMode = input.devinMode ?? devinConn.devinConfig?.defaultMode;

  const remote = await createDevinSession(devinConn.clientConfig, {
    prompt: finalPrompt,
    title,
    repos: repos.length > 0 ? repos : undefined,
    tags: [
      "trackerdo",
      ...(taskRow ? [taskRow.provider] : []),
      ...(effectivePlaybookId ? ["playbook"] : []),
    ],
    bypassApproval: input.bypassApproval ?? false,
    playbookId: effectivePlaybookId,
    devinMode: effectiveMode,
    createAsUserId: devinUserId ?? undefined,
  });

  const now = new Date();
  const [saved] = await db
    .insert(devinSessions)
    .values({
      userId: input.userId,
      integrationId: devinConn.row.id,
      projectId: resolvedProjectId,
      taskId: taskRow?.id ?? null,
      provider: "devin",
      devinSessionId: remote.sessionId,
      title: remote.title || title,
      prompt: finalPrompt,
      status: remote.status,
      statusDetail: remote.statusDetail,
      url: remote.url,
      reposJson: repos.length > 0 ? JSON.stringify(repos) : null,
      pullRequestsJson: remote.pullRequests.length > 0 ? JSON.stringify(remote.pullRequests) : null,
      lastMessage: remote.lastMessage,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!saved) throw new Error("Failed to save Devin session");

  await createInAppNotification(rawDb, {
    userId: input.userId,
    kind: "devin",
    title: `Devin started: ${saved.title}`,
    body: `Session \`${remote.sessionId}\` is now **${remote.status}**.${taskRow ? " Open the task to follow progress." : ""}`,
    actionUrl: taskRow ? "/tasks" : "/agents",
    relatedTaskId: taskRow?.id ?? null,
    metadata: { devinSessionId: remote.sessionId, status: remote.status },
  }).catch(() => undefined);

  return serializeDevinSession(saved);
}

const GITHUB_PR_URL_RE = /https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/gi;

/**
 * Reconciles PRs reported by Devin (or mentioned in Devin messages) against live GitHub API
 * so merged/closed PRs reflect real GitHub status instead of Devin's cached "open" state,
 * AND automatically attaches every Devin PR to the parent task via `task_pr_links`.
 */
export async function reconcileDevinPullRequests(
  rawDb: D1Database,
  userId: string,
  taskId: string | null,
  rawPullRequests: readonly DevinPullRequest[],
  existingPullRequests: readonly DevinPullRequest[] = [],
  messageTexts: readonly string[] = [],
): Promise<DevinPullRequest[]> {
  const byUrl = new Map<string, DevinPullRequest>();
  for (const pr of [...existingPullRequests, ...rawPullRequests]) {
    if (!pr.prUrl?.trim()) continue;
    const cleanUrl = pr.prUrl.trim().replace(/\/+$/, "");
    byUrl.set(cleanUrl, { prUrl: cleanUrl, prState: pr.prState || "open" });
  }
  for (const text of messageTexts) {
    for (const m of text.matchAll(GITHUB_PR_URL_RE)) {
      const owner = m[1];
      const repo = m[2];
      const num = m[3];
      if (!owner || !repo || !num) continue;
      const cleanUrl = `https://github.com/${owner}/${repo}/pull/${num}`;
      if (!byUrl.has(cleanUrl)) {
        byUrl.set(cleanUrl, { prUrl: cleanUrl, prState: "open" });
      }
    }
  }

  if (byUrl.size === 0) return [];

  const db = drizzle(rawDb, { schema });
  const [ghIntegration] = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.userId, userId), eq(integrations.provider, "github")))
    .limit(1);

  let authHeaders: Record<string, string> = {};
  if (ghIntegration?.encryptedCredentials) {
    try {
      const { creds } = await refreshOAuthIfNeeded(ghIntegration.encryptedCredentials, {
        onRefreshed: async (updatedRaw) => {
          await db
            .update(integrations)
            .set({ encryptedCredentials: updatedRaw, updatedAt: new Date() })
            .where(eq(integrations.id, ghIntegration.id));
        },
      });
      authHeaders = buildAuthorizationHeader(creds);
    } catch {
      // Fallback to unauthenticated / stored state
    }
  }

  const now = new Date();
  const reconciled: DevinPullRequest[] = [];

  for (const [cleanUrl, pr] of byUrl.entries()) {
    const ghMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i.exec(cleanUrl);
    if (!ghMatch?.[1] || !ghMatch[2] || !ghMatch[3]) {
      reconciled.push(pr);
      continue;
    }

    const repoFull = `${ghMatch[1]}/${ghMatch[2]}`;
    const prNumber = Number(ghMatch[3]);
    const externalId = `${repoFull}#${prNumber}`;
    let liveState = pr.prState;
    let prTaskRowId: string | null = null;

    // 1. Try fetching live PR status from GitHub (fixes stale "open" after PR is merged!)
    try {
      const fetched = await fetchGitHubPrByUrl(cleanUrl, authHeaders);
      const parsedMeta = parseJsonSafe<{ prState?: string }>(fetched.metadataJson, {});
      if (parsedMeta.prState) {
        liveState = parsedMeta.prState;
      }

      const parsedFetchedSource = fetched.sourceDate ? new Date(fetched.sourceDate) : null;
      const effectiveFetchedUpdatedAt =
        parsedFetchedSource && !Number.isNaN(parsedFetchedSource.getTime())
          ? parsedFetchedSource
          : now;

      const [existingBeforeUpsert] = await db
        .select({ metadataJson: externalTasks.metadataJson, projectId: externalTasks.projectId })
        .from(externalTasks)
        .where(
          and(
            eq(externalTasks.userId, userId),
            eq(externalTasks.provider, "github"),
            eq(externalTasks.externalId, fetched.externalId),
          ),
        )
        .limit(1);
      const mergedPrMeta = mergeTaskMetadataPreservingUserFlags(
        existingBeforeUpsert?.metadataJson,
        fetched.metadataJson,
      );

      const [prRow] = await db
        .insert(externalTasks)
        .values({
          userId,
          integrationId: ghIntegration?.id ?? null,
          projectId: existingBeforeUpsert?.projectId ?? null,
          provider: "github",
          externalId: fetched.externalId,
          title: fetched.title,
          status: fetched.status,
          url: fetched.url,
          metadataJson: mergedPrMeta,
          mcpServerName: null,
          syncedAt: now,
          updatedAt: effectiveFetchedUpdatedAt,
        })
        .onConflictDoUpdate({
          target: [externalTasks.userId, externalTasks.provider, externalTasks.externalId],
          set: {
            title: fetched.title,
            status: fetched.status,
            url: fetched.url,
            metadataJson: mergedPrMeta,
            syncedAt: now,
            updatedAt: effectiveFetchedUpdatedAt,
          },
        })
        .returning({ id: externalTasks.id });

      prTaskRowId = prRow?.id ?? null;
    } catch {
      // 2. Fallback: reuse already-synced PR row in D1 or create lightweight record so it still auto-attaches
      const [existingPrRow] = await db
        .select()
        .from(externalTasks)
        .where(
          and(
            eq(externalTasks.userId, userId),
            eq(externalTasks.provider, "github"),
            eq(externalTasks.externalId, externalId),
          ),
        )
        .limit(1);

      if (existingPrRow) {
        prTaskRowId = existingPrRow.id;
        const parsedMeta = parseJsonSafe<{ prState?: string }>(existingPrRow.metadataJson, {});
        if (parsedMeta.prState) {
          liveState = parsedMeta.prState;
        }
      } else if (taskId) {
        const [createdPrRow] = await db
          .insert(externalTasks)
          .values({
            userId,
            integrationId: ghIntegration?.id ?? null,
            provider: "github",
            externalId,
            title: `PR #${prNumber} (${repoFull})`,
            status: liveState === "merged" || liveState === "closed" ? "done" : "in_review",
            url: cleanUrl,
            metadataJson: JSON.stringify({
              kind: "github_pr",
              repo: repoFull,
              number: prNumber,
              prState: liveState,
              draft: false,
              headRef: "",
              baseRef: "",
              additions: 0,
              deletions: 0,
              changedFiles: 0,
              ciState: "unknown",
              reviewDecision: "none",
              referencedKeys: [],
            }),
            mcpServerName: null,
            syncedAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing()
          .returning({ id: externalTasks.id });
        prTaskRowId = createdPrRow?.id ?? null;
      }
    }

    // 3. Auto-merge & attach the Devin PR into the parent task (no duplicate Kanban card!)
    if (taskId && prTaskRowId && prTaskRowId !== taskId) {
      await mergePrRowIntoParentTask(rawDb, userId, taskId, prTaskRowId, {
        linkSource: "auto",
        autoMergedByDevin: true,
      });
    }

    reconciled.push({ prUrl: cleanUrl, prState: liveState });
  }

  return reconciled;
}

export async function refreshDevinSessionRow(
  rawDb: D1Database,
  userId: string,
  sessionRowId: string,
  security?: T3CodeSecurityContext,
): Promise<DevinSessionItem> {
  const db = drizzle(rawDb, { schema });
  const [existing] = await db
    .select()
    .from(devinSessions)
    .where(and(eq(devinSessions.id, sessionRowId), eq(devinSessions.userId, userId)))
    .limit(1);

  if (!existing) {
    throw new Error(`Coding agent session ${sessionRowId} not found.`);
  }

  if (existing.provider === "t3code") {
    const t3Conn = await loadUserT3CodeIntegration(rawDb, userId, {
      integrationId: existing.integrationId,
      projectId: existing.projectId,
      security,
    });
    if (!t3Conn) {
      throw new Error("T3 Code integration is disconnected.");
    }
    const existingMeta = parseJsonSafe<T3CodeSessionMetadata>(existing.metadataJson, {});
    const remote = await getT3CodeThread(t3Conn.clientConfig, existing.devinSessionId, {
      environmentId: existingMeta.environmentId ?? null,
      includePullRequests: true,
    });
    const mergedMeta: T3CodeSessionMetadata = {
      ...existingMeta,
      ...Object.fromEntries(
        Object.entries(remote.metadata).filter(([, v]) => v !== undefined && v !== null),
      ),
    };
    const existingPrs = parseJsonSafe<DevinPullRequest[]>(existing.pullRequestsJson, []);
    const livePrs = await reconcileDevinPullRequests(
      rawDb,
      userId,
      existing.taskId,
      remote.session.pullRequests,
      existingPrs,
      remote.messages.map((m) => m.message),
    );
    const now = new Date();
    const [updated] = await db
      .update(devinSessions)
      .set({
        status: remote.session.status,
        statusDetail: remote.session.statusDetail,
        url: remote.session.url ?? existing.url,
        pullRequestsJson: livePrs.length > 0 ? JSON.stringify(livePrs) : existing.pullRequestsJson,
        metadataJson: JSON.stringify(mergedMeta),
        lastMessage: remote.session.lastMessage ?? existing.lastMessage,
        updatedAt: now,
      })
      .where(eq(devinSessions.id, existing.id))
      .returning();

    if (!updated) throw new Error("Failed to update T3 Code session");

    const prevStatus = existing.status.toLowerCase();
    const nextStatus = remote.session.status.toLowerCase();
    if (
      prevStatus !== nextStatus &&
      (nextStatus === "finished" || nextStatus === "blocked" || nextStatus === "stopped")
    ) {
      const providerLabel = formatCodingAgentProviderLabel("t3code", {
        agentHarness: mergedMeta.agentHarness,
        environmentLabel: mergedMeta.environmentLabel,
      });
      const prNote =
        livePrs.length > 0
          ? `\n\nPR: ${livePrs.map((p) => `${p.prUrl} (${p.prState})`).join(", ")}`
          : "";
      await createInAppNotification(rawDb, {
        userId,
        kind: "devin",
        title: `${providerLabel} ${nextStatus === "blocked" ? "waiting for you" : nextStatus}: ${updated.title}`,
        body: `${remote.session.lastMessage || `Session moved to ${nextStatus}.`}${prNote}`,
        actionUrl: "/tasks",
        relatedTaskId: updated.taskId,
        metadata: {
          provider: "t3code",
          devinSessionId: updated.devinSessionId,
          status: nextStatus,
        },
      }).catch(() => undefined);
    }

    return serializeDevinSession(updated);
  }

  const devinConn = await loadUserDevinIntegration(rawDb, userId, {
    integrationId: existing.integrationId,
    projectId: existing.projectId,
  });
  if (!devinConn) {
    throw new Error("Devin integration is disconnected.");
  }

  const remote = await getDevinSession(devinConn.clientConfig, existing.devinSessionId);
  const existingPrs = parseJsonSafe<DevinPullRequest[]>(existing.pullRequestsJson, []);
  const livePrs = await reconcileDevinPullRequests(
    rawDb,
    userId,
    existing.taskId,
    remote.pullRequests,
    existingPrs,
    remote.lastMessage ? [remote.lastMessage] : [],
  );
  const now = new Date();

  const [updated] = await db
    .update(devinSessions)
    .set({
      status: remote.status,
      statusDetail: remote.statusDetail,
      url: remote.url ?? existing.url,
      pullRequestsJson: livePrs.length > 0 ? JSON.stringify(livePrs) : existing.pullRequestsJson,
      lastMessage: remote.lastMessage ?? existing.lastMessage,
      updatedAt: now,
    })
    .where(eq(devinSessions.id, existing.id))
    .returning();

  if (!updated) throw new Error("Failed to update Devin session");

  // Auto-notify when Devin finishes or needs attention
  const prevStatus = existing.status.toLowerCase();
  const nextStatus = remote.status.toLowerCase();
  if (
    prevStatus !== nextStatus &&
    (nextStatus === "finished" || nextStatus === "blocked" || nextStatus === "stopped")
  ) {
    const prNote =
      livePrs.length > 0
        ? `\n\nPR: ${livePrs.map((p) => `${p.prUrl} (${p.prState})`).join(", ")}`
        : "";
    await createInAppNotification(rawDb, {
      userId,
      kind: "devin",
      title: `Devin ${nextStatus === "blocked" ? "waiting for you" : nextStatus}: ${updated.title}`,
      body: `${remote.lastMessage || `Devin session moved to ${nextStatus}.`}${prNote}`,
      actionUrl: "/tasks",
      relatedTaskId: updated.taskId,
      metadata: { devinSessionId: updated.devinSessionId, status: nextStatus },
    }).catch(() => undefined);
  }

  return serializeDevinSession(updated);
}

export async function fetchDevinSessionFeed(
  rawDb: D1Database,
  userId: string,
  sessionRowId: string,
  security?: T3CodeSecurityContext,
): Promise<DevinSessionFeed> {
  const db = drizzle(rawDb, { schema });
  const [existing] = await db
    .select()
    .from(devinSessions)
    .where(and(eq(devinSessions.id, sessionRowId), eq(devinSessions.userId, userId)))
    .limit(1);

  if (!existing) {
    throw new Error(`Coding agent session ${sessionRowId} not found.`);
  }

  if (existing.provider === "t3code") {
    const t3Conn = await loadUserT3CodeIntegration(rawDb, userId, {
      integrationId: existing.integrationId,
      projectId: existing.projectId,
      security,
    });
    if (!t3Conn) {
      const fallbackMeta = parseJsonSafe<Record<string, unknown>>(existing.metadataJson, {});
      const fallbackMedia = readActiveSessionMedia(fallbackMeta);
      const mergedFallback = mergeSessionMediaIntoFeed(
        [
          {
            eventId: `prompt-${existing.id}`,
            source: "user",
            message: existing.prompt,
            createdAt: existing.createdAt.toISOString(),
            username: "You",
            origin: "trackerdo",
            attachments: [],
          },
        ],
        fallbackMedia,
      );
      return {
        session: serializeDevinSession(existing),
        messages: mergedFallback.messages,
        attachments: mergedFallback.attachments,
      };
    }

    const existingMeta = parseJsonSafe<T3CodeSessionMetadata>(existing.metadataJson, {});
    const remote = await getT3CodeThread(t3Conn.clientConfig, existing.devinSessionId, {
      environmentId: existingMeta.environmentId ?? null,
      includePullRequests: true,
    });
    const mergedMeta: T3CodeSessionMetadata = {
      ...existingMeta,
      ...Object.fromEntries(
        Object.entries(remote.metadata).filter(([, v]) => v !== undefined && v !== null),
      ),
    };
    const existingPrs = parseJsonSafe<DevinPullRequest[]>(existing.pullRequestsJson, []);
    const livePrs = await reconcileDevinPullRequests(
      rawDb,
      userId,
      existing.taskId,
      remote.session.pullRequests,
      existingPrs,
      remote.messages.map((m) => m.message),
    );
    const latestMessageText =
      remote.messages.length > 0
        ? (remote.messages[remote.messages.length - 1]?.message ?? remote.session.lastMessage)
        : remote.session.lastMessage;
    const now = new Date();
    const [updated] = await db
      .update(devinSessions)
      .set({
        status: remote.session.status,
        statusDetail: remote.session.statusDetail,
        url: remote.session.url ?? existing.url,
        pullRequestsJson: livePrs.length > 0 ? JSON.stringify(livePrs) : existing.pullRequestsJson,
        metadataJson: JSON.stringify(mergedMeta),
        lastMessage: latestMessageText ?? existing.lastMessage,
        updatedAt: now,
      })
      .where(eq(devinSessions.id, existing.id))
      .returning();

    const prevStatus = existing.status.toLowerCase();
    const nextStatus = remote.session.status.toLowerCase();
    if (
      prevStatus !== nextStatus &&
      (nextStatus === "finished" || nextStatus === "blocked" || nextStatus === "stopped")
    ) {
      const providerLabel = formatCodingAgentProviderLabel("t3code", {
        agentHarness: mergedMeta.agentHarness,
        environmentLabel: mergedMeta.environmentLabel,
      });
      const prNote =
        livePrs.length > 0
          ? `\n\nPR: ${livePrs.map((p) => `${p.prUrl} (${p.prState})`).join(", ")}`
          : "";
      await createInAppNotification(rawDb, {
        userId,
        kind: "devin",
        title: `${providerLabel} ${nextStatus === "blocked" ? "waiting for you" : nextStatus}: ${updated?.title ?? existing.title}`,
        body: `${latestMessageText || `Session moved to ${nextStatus}.`}${prNote}`,
        actionUrl: "/tasks",
        relatedTaskId: existing.taskId,
        metadata: {
          provider: "t3code",
          devinSessionId: existing.devinSessionId,
          status: nextStatus,
        },
      }).catch(() => undefined);
    }

    const feedMessages: DevinMessage[] =
      remote.messages.length > 0
        ? remote.messages
        : [
            {
              eventId: `prompt-${existing.id}`,
              source: "user",
              message: existing.prompt,
              createdAt: existing.createdAt.toISOString(),
              username: "You",
              origin: "trackerdo",
              attachments: [],
            },
          ];

    const storedMedia = readActiveSessionMedia(mergedMeta as Record<string, unknown>);
    const mergedFeed = mergeSessionMediaIntoFeed(feedMessages, storedMedia);

    return {
      session: serializeDevinSession(updated ?? existing),
      messages: mergedFeed.messages,
      attachments: mergedFeed.attachments,
    };
  }

  const devinConn = await loadUserDevinIntegration(rawDb, userId, {
    integrationId: existing.integrationId,
    projectId: existing.projectId,
  });
  if (!devinConn) {
    // Graceful fallback when Devin is disconnected: return stored session + initial prompt
    return {
      session: serializeDevinSession(existing),
      messages: [
        {
          eventId: `prompt-${existing.id}`,
          source: "user",
          message: existing.prompt,
          createdAt: existing.createdAt.toISOString(),
          username: "You",
          origin: "trackerdo",
          attachments: [],
        },
      ],
      attachments: [],
    };
  }

  const [remote, remoteMessages, remoteAttachments] = await Promise.all([
    getDevinSession(devinConn.clientConfig, existing.devinSessionId),
    listDevinSessionMessages(devinConn.clientConfig, existing.devinSessionId, 100).catch(() => []),
    listDevinSessionAttachments(devinConn.clientConfig, existing.devinSessionId).catch(() => []),
  ]);

  const latestMessageText =
    remoteMessages.length > 0
      ? (remoteMessages[remoteMessages.length - 1]?.message ?? remote.lastMessage)
      : remote.lastMessage;

  const existingPrs = parseJsonSafe<DevinPullRequest[]>(existing.pullRequestsJson, []);
  const livePrs = await reconcileDevinPullRequests(
    rawDb,
    userId,
    existing.taskId,
    remote.pullRequests,
    existingPrs,
    remoteMessages.map((m) => m.message),
  );

  const now = new Date();
  const [updated] = await db
    .update(devinSessions)
    .set({
      status: remote.status,
      statusDetail: remote.statusDetail,
      url: remote.url ?? existing.url,
      pullRequestsJson: livePrs.length > 0 ? JSON.stringify(livePrs) : existing.pullRequestsJson,
      lastMessage: latestMessageText ?? existing.lastMessage,
      updatedAt: now,
    })
    .where(eq(devinSessions.id, existing.id))
    .returning();

  const prevStatus = existing.status.toLowerCase();
  const nextStatus = remote.status.toLowerCase();
  if (
    prevStatus !== nextStatus &&
    (nextStatus === "finished" || nextStatus === "blocked" || nextStatus === "stopped")
  ) {
    const prNote =
      livePrs.length > 0
        ? `\n\nPR: ${livePrs.map((p) => `${p.prUrl} (${p.prState})`).join(", ")}`
        : "";
    await createInAppNotification(rawDb, {
      userId,
      kind: "devin",
      title: `Devin ${nextStatus === "blocked" ? "waiting for you" : nextStatus}: ${updated?.title ?? existing.title}`,
      body: `${latestMessageText || `Devin session moved to ${nextStatus}.`}${prNote}`,
      actionUrl: "/tasks",
      relatedTaskId: existing.taskId,
      metadata: { devinSessionId: existing.devinSessionId, status: nextStatus },
    }).catch(() => undefined);
  }

  // Merge session-level attachments with any extracted message attachments (dedup by URL)
  const attByUrl = new Map<string, DevinAttachment>();
  for (const a of remoteAttachments) {
    attByUrl.set(a.url, a);
  }
  const messages: DevinMessage[] =
    remoteMessages.length > 0
      ? remoteMessages
      : [
          {
            eventId: `prompt-${existing.id}`,
            source: "user",
            message: existing.prompt,
            createdAt: existing.createdAt.toISOString(),
            username: "You",
            origin: "trackerdo",
            attachments: [],
          },
          ...(latestMessageText
            ? [
                {
                  eventId: `last-${existing.id}`,
                  source: "devin" as const,
                  message: latestMessageText,
                  createdAt: now.toISOString(),
                  username: "Devin",
                  origin: "devin",
                  attachments: [],
                },
              ]
            : []),
        ];

  for (const m of messages) {
    for (const a of m.attachments) {
      if (!attByUrl.has(a.url)) attByUrl.set(a.url, a);
    }
  }

  return {
    session: serializeDevinSession(updated ?? existing),
    messages,
    attachments: Array.from(attByUrl.values()),
  };
}

/**
 * Periodically refreshes active Devin sessions from the Worker's Cron trigger so
 * users receive in-app notifications when Devin finishes or needs input even while offline.
 */
export async function syncActiveDevinSessionsCron(
  rawDb: D1Database,
  security?: T3CodeSecurityContext,
): Promise<{ checked: number; updated: number }> {
  const db = drizzle(rawDb, { schema });
  const recent = await db
    .select()
    .from(devinSessions)
    .orderBy(desc(devinSessions.updatedAt))
    .limit(25);

  const active = recent.filter((s) => {
    const st = s.status.toLowerCase();
    return st === "new" || st === "working" || st === "running" || st === "blocked";
  });

  let updatedCount = 0;
  for (const row of active) {
    try {
      await refreshDevinSessionRow(rawDb, row.userId, row.id, security);
      updatedCount += 1;
    } catch {
      // Skip individual session errors without blocking others
    }
  }

  return { checked: active.length, updated: updatedCount };
}

export async function dispatchSlackReminder(
  rawDb: D1Database,
  input: {
    userId: string;
    projectId?: string | null;
    integrationId?: string | null;
    target?: string | null;
    message: string;
    taskId?: string | null;
    includeTaskLink?: boolean;
    includeLinkedPrs?: boolean;
    includeDevinSessions?: boolean;
    prIds?: readonly string[];
    devinSessionIds?: readonly string[];
    sendAsDm?: boolean;
  },
): Promise<SlackSendResult> {
  const db = drizzle(rawDb, { schema });

  // Infer projectId from taskId when caller didn't pass projectId explicitly
  let resolvedProjectId =
    input.projectId && input.projectId !== "all" && input.projectId !== "inbox"
      ? input.projectId.trim()
      : null;
  if (!resolvedProjectId && !input.integrationId?.trim() && input.taskId?.trim()) {
    const [taskProj] = await db
      .select({ projectId: externalTasks.projectId })
      .from(externalTasks)
      .where(and(eq(externalTasks.id, input.taskId.trim()), eq(externalTasks.userId, input.userId)))
      .limit(1);
    if (taskProj?.projectId) {
      resolvedProjectId = taskProj.projectId;
    }
  }

  const slackConn = await loadUserSlackIntegration(rawDb, input.userId, {
    integrationId: input.integrationId,
    projectId: resolvedProjectId,
  });
  if (!slackConn) {
    if (resolvedProjectId) {
      const anySlack = await db
        .select({ id: integrations.id })
        .from(integrations)
        .where(and(eq(integrations.userId, input.userId), eq(integrations.provider, "slack")))
        .limit(1);
      if (anySlack.length > 0) {
        throw new Error(
          "No Slack workspace is bound to this project board. Bind a Slack workspace to this board in Integrations, or choose a workspace explicitly before sending.",
        );
      }
    }
    throw new Error("Slack is not connected yet. Connect Slack in Integrations first.");
  }

  // Resolve explicit self-DM shortcuts ("me", "self", "dm", "dm:self") or sendAsDm flag
  let resolvedTargetInput = input.target?.trim() || undefined;
  const normalizedTargetLower = resolvedTargetInput?.toLowerCase() ?? "";
  const wantsSelfDm =
    normalizedTargetLower === "me" ||
    normalizedTargetLower === "self" ||
    normalizedTargetLower === "dm" ||
    normalizedTargetLower === "dm:self" ||
    (Boolean(input.sendAsDm) && !resolvedTargetInput);

  if (wantsSelfDm) {
    if (!slackConn.clientConfig.token?.trim()) {
      throw new Error(
        "Sending a Slack DM requires a Slack Bot Token (xoxb-...) or Slack OAuth connection. Update your Slack integration to enable DMs.",
      );
    }

    const cfgMeta = parseJsonSafe<{
      teamId?: string | null;
      authedUserId?: string | null;
    }>(slackConn.row.configJson, {});

    const linkedRows = await db
      .select({
        integrationId: slackUserLinks.integrationId,
        slackTeamId: slackUserLinks.slackTeamId,
        slackUserId: slackUserLinks.slackUserId,
        slackEmail: slackUserLinks.slackEmail,
      })
      .from(slackUserLinks)
      .where(eq(slackUserLinks.userId, input.userId))
      .orderBy(desc(slackUserLinks.lastActiveAt))
      .limit(10);

    const bestLink =
      linkedRows.find((r) => r.integrationId === slackConn.row.id) ??
      (cfgMeta.teamId ? linkedRows.find((r) => r.slackTeamId === cfgMeta.teamId) : undefined) ??
      linkedRows[0] ??
      null;

    if (bestLink?.slackUserId?.trim()) {
      // Direct Slack User ID -> opens DM via conversations.open without email lookup
      resolvedTargetInput = bestLink.slackUserId.trim();
    } else if (cfgMeta.authedUserId?.trim()) {
      // Installer's Slack User ID captured during OAuth
      resolvedTargetInput = cfgMeta.authedUserId.trim();
    } else if (bestLink?.slackEmail?.trim()) {
      resolvedTargetInput = bestLink.slackEmail.trim();
    } else {
      const [userRow] = await db
        .select({ email: userTable.email })
        .from(userTable)
        .where(eq(userTable.id, input.userId))
        .limit(1);
      if (!userRow?.email?.trim()) {
        throw new Error(
          "Could not resolve your Slack user for DM. Pair your Slack account in Integrations → Slack (/trackerdo link) or pick your @username from the list.",
        );
      }
      resolvedTargetInput = userRow.email.trim();
    }
  }

  const customMessage = input.message.trim();
  const hasStructuredTaskOptions =
    input.includeTaskLink !== undefined ||
    input.includeLinkedPrs !== undefined ||
    input.includeDevinSessions !== undefined ||
    (input.prIds !== undefined && input.prIds.length > 0) ||
    (input.devinSessionIds !== undefined && input.devinSessionIds.length > 0);

  let finalText = "";

  if (input.taskId) {
    const [task] = await db
      .select()
      .from(externalTasks)
      .where(and(eq(externalTasks.id, input.taskId), eq(externalTasks.userId, input.userId)))
      .limit(1);

    if (task && hasStructuredTaskOptions) {
      const includeTask = Boolean(input.includeTaskLink);
      const includePrs =
        Boolean(input.includeLinkedPrs) || Boolean(input.prIds && input.prIds.length > 0);
      const includeDevin =
        Boolean(input.includeDevinSessions) ||
        Boolean(input.devinSessionIds && input.devinSessionIds.length > 0);

      const linkedPrItems: TaskSlackPrItem[] = [];
      const seenPrUrls = new Set<string>();

      if (includePrs) {
        const prIdFilter = input.prIds && input.prIds.length > 0 ? new Set(input.prIds) : null;

        const prLinks = await db
          .select({ prTaskId: taskPrLinks.prTaskId })
          .from(taskPrLinks)
          .where(and(eq(taskPrLinks.userId, input.userId), eq(taskPrLinks.taskId, task.id)));

        const prTaskIds = prLinks
          .map((p) => p.prTaskId)
          .filter((id) => !prIdFilter || prIdFilter.has(id));

        if (prTaskIds.length > 0) {
          const prRows = await db
            .select()
            .from(externalTasks)
            .where(
              and(eq(externalTasks.userId, input.userId), inArray(externalTasks.id, prTaskIds)),
            );

          for (const pr of prRows) {
            if (!pr.url?.trim()) continue;
            const meta = parseJsonSafe<Record<string, unknown>>(pr.metadataJson, {});
            const cleanUrl = pr.url.trim().replace(/\/+$/, "");
            seenPrUrls.add(cleanUrl);
            linkedPrItems.push({
              externalId: pr.externalId,
              title: pr.title,
              url: pr.url.trim(),
              state: typeof meta.prState === "string" ? meta.prState : pr.status,
              additions: typeof meta.additions === "number" ? meta.additions : undefined,
              deletions: typeof meta.deletions === "number" ? meta.deletions : undefined,
              ciState: typeof meta.ciState === "string" ? meta.ciState : undefined,
            });
          }
        }

        // If the task itself is a GitHub PR and no separate linked PRs exist, include it
        const taskMeta = parseJsonSafe<Record<string, unknown>>(task.metadataJson, {});
        const isSelfPr =
          task.provider === "github" &&
          (taskMeta.kind === "github_pr" ||
            taskMeta.isPr === true ||
            Boolean(task.url && /\/pull\/\d+/i.test(task.url)));
        if (
          isSelfPr &&
          task.url?.trim() &&
          (!prIdFilter || prIdFilter.has(task.id)) &&
          !seenPrUrls.has(task.url.trim().replace(/\/+$/, ""))
        ) {
          seenPrUrls.add(task.url.trim().replace(/\/+$/, ""));
          linkedPrItems.push({
            externalId: task.externalId,
            title: task.title,
            url: task.url.trim(),
            state: typeof taskMeta.prState === "string" ? taskMeta.prState : task.status,
            additions: typeof taskMeta.additions === "number" ? taskMeta.additions : undefined,
            deletions: typeof taskMeta.deletions === "number" ? taskMeta.deletions : undefined,
            ciState: typeof taskMeta.ciState === "string" ? taskMeta.ciState : undefined,
          });
        }
      }

      const devinItems: TaskSlackDevinItem[] = [];
      if (includeDevin || includePrs) {
        const sessionRows = await db
          .select()
          .from(devinSessions)
          .where(and(eq(devinSessions.userId, input.userId), eq(devinSessions.taskId, task.id)))
          .orderBy(desc(devinSessions.updatedAt));

        const sessionFilter =
          input.devinSessionIds && input.devinSessionIds.length > 0
            ? new Set(input.devinSessionIds)
            : null;

        for (const s of sessionRows) {
          if (
            includeDevin &&
            (!sessionFilter || sessionFilter.has(s.id) || sessionFilter.has(s.devinSessionId))
          ) {
            devinItems.push({
              devinSessionId: s.devinSessionId,
              title: s.title,
              status: s.status,
              url: s.url,
            });
          }
          // Also include any Devin-opened PR URLs if includePrs is enabled without explicit prIds filter
          if (includePrs && (!input.prIds || input.prIds.length === 0)) {
            const devinPrs = parseJsonSafe<DevinPullRequest[]>(s.pullRequestsJson, []);
            for (const pr of devinPrs) {
              const cleanUrl = pr.prUrl?.trim().replace(/\/+$/, "");
              if (!cleanUrl || seenPrUrls.has(cleanUrl)) continue;
              seenPrUrls.add(cleanUrl);
              const ghMatch = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i.exec(cleanUrl);
              linkedPrItems.push({
                externalId: ghMatch ? `${ghMatch[1]}#${ghMatch[2]}` : cleanUrl,
                title: "",
                url: cleanUrl,
                state: pr.prState || "open",
              });
            }
          }
        }
      }

      finalText = formatTaskSlackMessage({
        customMessage,
        task: includeTask
          ? {
              provider: task.provider,
              externalId: task.externalId,
              title: task.title,
              status: task.status,
              url: task.url,
            }
          : null,
        linkedPrs: linkedPrItems,
        devinSessions: devinItems,
      });
    } else if (task) {
      finalText = formatTaskSlackMessage({
        customMessage,
        task: !customMessage.includes(task.externalId)
          ? {
              provider: task.provider,
              externalId: task.externalId,
              title: task.title,
              status: task.status,
              url: task.url,
            }
          : null,
      });
    } else {
      finalText = markdownToSlackMrkdwn(customMessage);
    }
  } else {
    finalText = markdownToSlackMrkdwn(customMessage);
  }

  if (!finalText) {
    throw new Error("Enter a custom message or select at least one task link to send to Slack.");
  }

  try {
    return await sendSlackMessage(slackConn.clientConfig, {
      target: resolvedTargetInput,
      text: finalText,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (wantsSelfDm && /users_not_found/i.test(message)) {
      throw new Error(
        "Your TrackerDo email doesn't match a user in this Slack workspace. Pair your Slack account via /trackerdo link <code> (in Integrations → Slack), reconnect via Add to Slack, or pick your @username from the recipient list.",
      );
    }
    throw err;
  }
}

/**
 * Deletes previously synced GitHub PRs from `external_tasks` that were NOT authored
 * by `viewerLogin` (e.g. old `review_requested` / `assigned` PRs from teammates),
 * while preserving the user's authored PRs, GitHub issues, and manually linked PRs.
 */
export async function pruneNonAuthoredGitHubPrs(
  rawDb: D1Database,
  userId: string,
  viewerLogin: string | null | undefined,
): Promise<number> {
  const db = drizzle(rawDb, { schema });
  const rows = await db
    .select({
      id: externalTasks.id,
      provider: externalTasks.provider,
      metadataJson: externalTasks.metadataJson,
    })
    .from(externalTasks)
    .where(and(eq(externalTasks.userId, userId), eq(externalTasks.provider, "github")));

  const staleIds = rows
    .filter((row) => isNonAuthoredGitHubPr(row, viewerLogin))
    .map((row) => row.id);

  if (staleIds.length === 0) return 0;

  // Respect D1's 100 bound-parameter limit (1 userId + up to 40 IDs per DELETE statement).
  const chunkSize = 40;
  for (let i = 0; i < staleIds.length; i += chunkSize) {
    const chunk = staleIds.slice(i, i + chunkSize);
    await db
      .delete(externalTasks)
      .where(and(eq(externalTasks.userId, userId), inArray(externalTasks.id, chunk)));
  }

  return staleIds.length;
}

/**
 * Pulls recent Devin sessions from the connected Devin org/account API (including sessions
 * started from Slack, GitHub, or Devin Automations) and upserts them into `devin_sessions`
 * while preserving any existing TrackerDo `taskId` links.
 */
export async function syncOrgDevinSessions(
  rawDb: D1Database,
  userId: string,
  limit = 25,
  opts?: {
    projectId?: string | null;
    integrationId?: string | null;
    security?: T3CodeSecurityContext;
  },
): Promise<{
  imported: number;
  updated: number;
  totalRemote: number;
  sessions: DevinSessionItem[];
}> {
  const db = drizzle(rawDb, { schema });
  const [devinConn, t3Conn] = await Promise.all([
    loadUserDevinIntegration(rawDb, userId, opts),
    loadUserT3CodeIntegration(rawDb, userId, opts),
  ]);
  if (!devinConn && !t3Conn) {
    throw new Error("Connect Devin or T3 Code in Integrations first.");
  }
  const targetProjectId =
    opts?.projectId && opts.projectId !== "all" && opts.projectId !== "inbox"
      ? opts.projectId
      : (await ensureUserDefaultProject(rawDb, userId)).id;

  let imported = 0;
  let updated = 0;
  let totalRemote = 0;

  if (devinConn) {
    const remoteList = await listDevinSessions(devinConn.clientConfig, limit);
    const [existingRows, userBots, devinBindings, [userRow]] = await Promise.all([
      db.select().from(devinSessions).where(eq(devinSessions.userId, userId)),
      db.select().from(devinBots).where(eq(devinBots.userId, userId)),
      db
        .select()
        .from(projectIntegrations)
        .where(
          and(
            eq(projectIntegrations.userId, userId),
            eq(projectIntegrations.integrationId, devinConn.row.id),
            eq(projectIntegrations.enabled, true),
          ),
        ),
      db
        .select({ email: userTable.email, name: userTable.name })
        .from(userTable)
        .where(eq(userTable.id, userId))
        .limit(1),
    ]);

    // Index existing rows by BOTH exact ID and prefix-free hex ID so v1/v3 never duplicate
    const byDevinId = new Map<string, (typeof existingRows)[number]>();
    const userLaunchedCleanIds = new Set<string>();
    for (const row of existingRows) {
      const cleanId = row.devinSessionId.replace(/^devin-/, "");
      byDevinId.set(row.devinSessionId, row);
      byDevinId.set(cleanId, row);
      const isImported =
        row.prompt === "Imported from Devin workspace" ||
        row.prompt.startsWith("Started via Devin Playbook") ||
        row.prompt.startsWith("Child session orchestrated by Devin Bot");
      if (!isImported || row.taskId) {
        userLaunchedCleanIds.add(cleanId);
      }
    }

    // Resolve current user's Devin identity (user_id on v3 + requesting_user_email on v1)
    // so Import Org Sessions ONLY imports the current user's own sessions — never teammates'.
    let ownerDevinUserId: string | null =
      userRow?.email || userRow?.name
        ? await lookupDevinUserIdByEmail(
            devinConn.clientConfig,
            userRow?.email ?? "",
            userRow?.name,
          ).catch(() => null)
        : null;

    const ownerEmails = new Set<string>();
    if (userRow?.email?.trim()) {
      ownerEmails.add(userRow.email.trim().toLowerCase());
    }

    // Infer work Devin user_id / requesting_user_email from sessions this user launched via TrackerDo
    for (const r of remoteList) {
      const cleanSid = r.sessionId.replace(/^devin-/, "");
      if (!userLaunchedCleanIds.has(cleanSid)) continue;
      if (
        !ownerDevinUserId &&
        r.userId &&
        !r.serviceUserId &&
        !r.userId.startsWith("service-user-")
      ) {
        ownerDevinUserId = r.userId;
      }
      if (r.requestingUserEmail?.trim()) {
        ownerEmails.add(r.requestingUserEmail.trim().toLowerCase());
      }
    }

    const ownedRemoteList = remoteList.filter((r) => {
      const cleanSid = r.sessionId.replace(/^devin-/, "");
      // Always keep sessions this user already launched/linked in TrackerDo
      if (userLaunchedCleanIds.has(cleanSid)) return true;
      // Skip org-wide automation service-user runs
      if (r.origin === "automation" || r.serviceUserId || r.userId?.startsWith("service-user-")) {
        return false;
      }
      // v3 strict user_id match
      if (r.userId) {
        return Boolean(ownerDevinUserId && r.userId === ownerDevinUserId);
      }
      // v1 strict requesting_user_email match
      if (r.requestingUserEmail) {
        return ownerEmails.has(r.requestingUserEmail.trim().toLowerCase());
      }
      // If Devin API returned neither user_id nor email (e.g. single-user personal account), allow only if no owner filter was established
      return !ownerDevinUserId && ownerEmails.size === 0;
    });

    const botBySessionId = new Map(
      userBots.filter((b) => b.botSessionId).map((b) => [b.botSessionId!, b]),
    );
    const botByExternalId = new Map(
      userBots.filter((b) => b.externalBotId).map((b) => [b.externalBotId!, b]),
    );
    const parsedBindings = devinBindings.map((binding) => ({
      projectId: binding.projectId,
      config: parseProjectDevinConfig(binding.devinConfigJson),
    }));

    function resolveSessionRoute(remote: (typeof remoteList)[number]): {
      projectId: string;
      botId: string | null;
      parentDevinSessionId: string | null;
      matched: boolean;
    } {
      // 1. Match explicit parent_session_id or bot_id against devin_bots first
      const matchedBot =
        (remote.parentSessionId ? botBySessionId.get(remote.parentSessionId) : undefined) ??
        (remote.botId ? botByExternalId.get(remote.botId) : undefined) ??
        botBySessionId.get(remote.sessionId);
      if (matchedBot) {
        return {
          projectId: matchedBot.projectId,
          botId: matchedBot.id,
          parentDevinSessionId: remote.parentSessionId ?? matchedBot.botSessionId ?? null,
          matched: true,
        };
      }

      // 2. Evaluate botRouteRules (repos, tags, titlePrefixes) across bindings for this integration
      const remoteTags = (remote.tags ?? []).map((t) => t.toLowerCase());
      const remoteTitle = (remote.title ?? "").toLowerCase();
      const remotePrUrls = (remote.pullRequests ?? []).map((pr) => (pr.prUrl ?? "").toLowerCase());
      for (const b of parsedBindings) {
        const rules = b.config.botRouteRules;
        if (!rules) continue;
        if (
          rules.tags?.some((tag) => remoteTags.includes(tag.toLowerCase().trim())) ||
          rules.titlePrefixes?.some(
            (prefix) => prefix.trim() && remoteTitle.startsWith(prefix.toLowerCase().trim()),
          ) ||
          rules.repos?.some((repo) => {
            const r = repo.toLowerCase().trim();
            if (!r) return false;
            const escaped = r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const repoBoundaryRe = new RegExp(
              `(?<![a-z0-9._-])${escaped}(?![a-z0-9_-]|\\.[a-z0-9_-])`,
            );
            return (
              repoBoundaryRe.test(remoteTitle) ||
              remotePrUrls.some((prUrl) => repoBoundaryRe.test(prUrl))
            );
          })
        ) {
          return {
            projectId: b.projectId,
            botId: b.config.defaultBotId ?? null,
            parentDevinSessionId: remote.parentSessionId ?? null,
            matched: true,
          };
        }
      }

      // 3. Fall back to explicitly requested projectId / Default Board
      return {
        projectId: targetProjectId,
        botId: null,
        parentDevinSessionId: remote.parentSessionId ?? null,
        matched: false,
      };
    }

    const now = new Date();
    totalRemote += ownedRemoteList.length;

    for (const remote of ownedRemoteList) {
      const existing =
        byDevinId.get(remote.sessionId) ?? byDevinId.get(remote.sessionId.replace(/^devin-/, ""));
      const route = resolveSessionRoute(remote);
      const createdAtDate =
        remote.createdAt && !Number.isNaN(new Date(remote.createdAt).getTime())
          ? new Date(remote.createdAt)
          : now;
      const updatedAtDate =
        remote.updatedAt && !Number.isNaN(new Date(remote.updatedAt).getTime())
          ? new Date(remote.updatedAt)
          : now;
      const statusLower = (remote.status || "").toLowerCase();
      const needsAttention =
        statusLower === "blocked" ||
        statusLower === "waiting" ||
        statusLower === "waiting_for_input" ||
        statusLower === "needs_input" ||
        statusLower === "needs_you";

      if (existing) {
        const existingPrs = parseJsonSafe<DevinPullRequest[]>(existing.pullRequestsJson, []);
        const reconciledPrs =
          remote.pullRequests.length > 0 || existingPrs.length > 0
            ? await reconcileDevinPullRequests(
                rawDb,
                userId,
                existing.taskId,
                remote.pullRequests,
                existingPrs,
              )
            : [];
        const nextProjectId = existing.taskId
          ? (existing.projectId ?? route.projectId)
          : route.matched
            ? route.projectId
            : (existing.projectId ?? route.projectId);
        const boardChanged = Boolean(existing.projectId && nextProjectId !== existing.projectId);
        await db
          .update(devinSessions)
          .set({
            botId: boardChanged ? route.botId : (route.botId ?? existing.botId),
            parentDevinSessionId: route.parentDevinSessionId ?? existing.parentDevinSessionId,
            projectId: nextProjectId,
            title: remote.title || existing.title,
            status: remote.status || existing.status,
            statusDetail: remote.statusDetail ?? existing.statusDetail,
            url: remote.url ?? existing.url,
            pullRequestsJson:
              reconciledPrs.length > 0 ? JSON.stringify(reconciledPrs) : existing.pullRequestsJson,
            lastMessage: remote.lastMessage ?? existing.lastMessage,
            needsAttention,
            attentionReason: needsAttention
              ? remote.statusDetail || remote.lastMessage || "Waiting for your input"
              : null,
            acuUsed: remote.acuUsed ?? existing.acuUsed,
            updatedAt: updatedAtDate,
          })
          .where(eq(devinSessions.id, existing.id));
        updated += 1;
      } else {
        const reconciledPrs =
          remote.pullRequests.length > 0
            ? await reconcileDevinPullRequests(rawDb, userId, null, remote.pullRequests, [])
            : [];
        await db.insert(devinSessions).values({
          userId,
          integrationId: devinConn.row.id,
          projectId: route.projectId,
          botId: route.botId,
          parentDevinSessionId: route.parentDevinSessionId,
          isBotRoot: Boolean(botBySessionId.get(remote.sessionId)),
          needsAttention,
          attentionReason: needsAttention
            ? remote.statusDetail || remote.lastMessage || "Waiting for your input"
            : null,
          acuUsed: remote.acuUsed ?? null,
          taskId: null,
          devinSessionId: remote.sessionId,
          title: remote.title || `Devin session ${remote.sessionId.slice(0, 10)}`,
          prompt: remote.playbookId
            ? `Started via Devin Playbook (${remote.playbookId})`
            : "Imported from Devin workspace",
          status: remote.status || "working",
          statusDetail: remote.statusDetail,
          url: remote.url,
          reposJson: null,
          pullRequestsJson: reconciledPrs.length > 0 ? JSON.stringify(reconciledPrs) : null,
          lastMessage: remote.lastMessage,
          createdAt: createdAtDate,
          updatedAt: updatedAtDate,
        });
        imported += 1;
      }
    }
  }

  // Sync recent T3 Code threads into Live Runs (preserving any existing TrackerDo task links)
  if (t3Conn) {
    try {
      const t3Threads = await listT3CodeThreads(t3Conn.clientConfig, { limit });
      const existingT3Rows = await db
        .select()
        .from(devinSessions)
        .where(and(eq(devinSessions.userId, userId), eq(devinSessions.provider, "t3code")));
      const byT3Id = new Map(existingT3Rows.map((r) => [r.devinSessionId, r]));
      const now = new Date();
      totalRemote += t3Threads.length;

      for (const remote of t3Threads) {
        const sid = remote.session.sessionId;
        if (!sid) continue;
        const existing = byT3Id.get(sid);
        const createdAtDate =
          remote.session.createdAt && !Number.isNaN(new Date(remote.session.createdAt).getTime())
            ? new Date(remote.session.createdAt)
            : now;
        const updatedAtDate =
          remote.session.updatedAt && !Number.isNaN(new Date(remote.session.updatedAt).getTime())
            ? new Date(remote.session.updatedAt)
            : now;
        const statusLower = (remote.session.status || "").toLowerCase();
        const needsAttention =
          statusLower === "blocked" ||
          statusLower === "waiting" ||
          statusLower === "waiting_for_input" ||
          statusLower === "needs_input";

        if (existing) {
          const existingMeta = parseJsonSafe<T3CodeSessionMetadata>(existing.metadataJson, {});
          const mergedMeta: T3CodeSessionMetadata = {
            ...existingMeta,
            ...Object.fromEntries(
              Object.entries(remote.metadata).filter(([, v]) => v !== undefined && v !== null),
            ),
          };
          const existingPrs = parseJsonSafe<DevinPullRequest[]>(existing.pullRequestsJson, []);
          const reconciledPrs =
            remote.session.pullRequests.length > 0 || existingPrs.length > 0
              ? await reconcileDevinPullRequests(
                  rawDb,
                  userId,
                  existing.taskId,
                  remote.session.pullRequests,
                  existingPrs,
                )
              : [];
          await db
            .update(devinSessions)
            .set({
              title: remote.session.title || existing.title,
              status: remote.session.status || existing.status,
              statusDetail: remote.session.statusDetail ?? existing.statusDetail,
              url: remote.session.url ?? existing.url,
              pullRequestsJson:
                reconciledPrs.length > 0
                  ? JSON.stringify(reconciledPrs)
                  : existing.pullRequestsJson,
              metadataJson: JSON.stringify(mergedMeta),
              lastMessage: remote.session.lastMessage ?? existing.lastMessage,
              needsAttention,
              attentionReason: needsAttention
                ? remote.session.statusDetail ||
                  remote.session.lastMessage ||
                  "Waiting for your input"
                : null,
              updatedAt: updatedAtDate,
            })
            .where(eq(devinSessions.id, existing.id));
          updated += 1;
        } else {
          const reconciledPrs =
            remote.session.pullRequests.length > 0
              ? await reconcileDevinPullRequests(
                  rawDb,
                  userId,
                  null,
                  remote.session.pullRequests,
                  [],
                )
              : [];
          await db.insert(devinSessions).values({
            userId,
            integrationId: t3Conn.row.id,
            projectId: targetProjectId,
            taskId: null,
            provider: "t3code",
            devinSessionId: sid,
            title: remote.session.title || `T3 Code thread ${sid.slice(0, 10)}`,
            prompt: "Imported from T3 Code",
            status: remote.session.status || "working",
            statusDetail: remote.session.statusDetail,
            url: remote.session.url,
            reposJson: null,
            pullRequestsJson: reconciledPrs.length > 0 ? JSON.stringify(reconciledPrs) : null,
            metadataJson: JSON.stringify(remote.metadata),
            lastMessage: remote.session.lastMessage,
            needsAttention,
            attentionReason: needsAttention
              ? remote.session.statusDetail ||
                remote.session.lastMessage ||
                "Waiting for your input"
              : null,
            createdAt: createdAtDate,
            updatedAt: updatedAtDate,
          });
          imported += 1;
        }
      }
    } catch (t3SyncErr) {
      if (!devinConn) throw t3SyncErr;
    }
  }

  const refreshedRows = await db
    .select()
    .from(devinSessions)
    .where(eq(devinSessions.userId, userId))
    .orderBy(desc(devinSessions.updatedAt))
    .limit(50);

  const linkedSessions = await attachLinkedWorklogDatesToSessions(
    rawDb,
    userId,
    refreshedRows.map(serializeDevinSession),
  );

  return {
    imported,
    updated,
    totalRemote,
    sessions: linkedSessions,
  };
}

/**
 * Merges incoming synced task metadata while preserving user-managed flags
 * like `unlinkedWorklogDates` and `mergedIntoTaskId` so unlinked PRs and
 * auto-merged Devin PRs keep their state across future syncs.
 */
export function mergeTaskMetadataPreservingUserFlags(
  existingMetaJson: string | null | undefined,
  incomingMetaJson: string | null | undefined,
): string | null {
  const existing = parseJsonSafe<Record<string, unknown>>(existingMetaJson, {});
  const unlinkedDates = Array.isArray(existing.unlinkedWorklogDates)
    ? existing.unlinkedWorklogDates.filter(
        (d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d),
      )
    : [];
  const mergedIntoTaskId =
    typeof existing.mergedIntoTaskId === "string" && existing.mergedIntoTaskId.trim()
      ? existing.mergedIntoTaskId.trim()
      : null;
  const autoMergedByDevin = existing.autoMergedByDevin === true;

  if (unlinkedDates.length === 0 && !mergedIntoTaskId) {
    return incomingMetaJson ?? existingMetaJson ?? null;
  }
  const incoming = parseJsonSafe<Record<string, unknown>>(incomingMetaJson, {});
  return JSON.stringify({
    ...incoming,
    ...(unlinkedDates.length > 0
      ? { unlinkedWorklogDates: Array.from(new Set(unlinkedDates)) }
      : {}),
    ...(mergedIntoTaskId ? { mergedIntoTaskId } : {}),
    ...(autoMergedByDevin ? { autoMergedByDevin: true } : {}),
  });
}

function isGitHubPrRow(row: {
  provider: string;
  url?: string | null;
  metadataJson?: string | null;
}): boolean {
  if (row.provider !== "github") return false;
  const meta = parseJsonSafe<Record<string, unknown>>(row.metadataJson, {});
  return (
    meta.kind === "github_pr" ||
    meta.isPr === true ||
    meta.isPullRequest === true ||
    Boolean(row.url && /\/pull\/\d+/i.test(row.url))
  );
}

/**
 * Auto-merges a GitHub PR task row into the parent task Devin is working on:
 * - Links `(parentTaskId, prTaskId)` in `task_pr_links` so live PR metadata renders on the parent card
 * - Appends the GitHub PR to `parentTask.mergedSourcesJson` (deduped)
 * - Marks `prRow.metadataJson.mergedIntoTaskId = parentTaskId` so it never creates a duplicate Kanban card
 * - Migrates any existing `worklog_task_links` from the PR row onto the parent task
 */
export async function mergePrRowIntoParentTask(
  rawDb: D1Database,
  userId: string,
  parentTaskId: string,
  prTaskId: string,
  opts?: { linkSource?: "auto" | "manual" | "url"; autoMergedByDevin?: boolean },
): Promise<boolean> {
  if (!parentTaskId || !prTaskId || parentTaskId === prTaskId) return false;
  const db = drizzle(rawDb, { schema });
  const [parentTask, prRow] = await Promise.all([
    db
      .select()
      .from(externalTasks)
      .where(and(eq(externalTasks.id, parentTaskId), eq(externalTasks.userId, userId)))
      .limit(1)
      .then((r) => r[0] ?? null),
    db
      .select()
      .from(externalTasks)
      .where(and(eq(externalTasks.id, prTaskId), eq(externalTasks.userId, userId)))
      .limit(1)
      .then((r) => r[0] ?? null),
  ]);

  if (!parentTask || !prRow || !isGitHubPrRow(prRow)) return false;

  const now = new Date();

  // 1. Ensure task_pr_links attachment exists
  await db
    .insert(taskPrLinks)
    .values({
      userId,
      taskId: parentTask.id,
      prTaskId: prRow.id,
      linkSource: opts?.linkSource ?? "auto",
      createdAt: now,
    })
    .onConflictDoNothing();

  // 2. Append PR to parent task's mergedSourcesJson (deduped by provider + externalId)
  const existingMerged = parseJsonSafe<
    Array<{
      provider: string;
      externalId: string;
      title: string;
      status?: string | null;
      url?: string | null;
    }>
  >(parentTask.mergedSourcesJson, []);
  const prKey = `${prRow.provider}:${prRow.externalId.toLowerCase()}`;
  const alreadyMergedIdx = existingMerged.findIndex(
    (m) => `${m.provider}:${m.externalId.toLowerCase()}` === prKey,
  );
  const nextSourceEntry = {
    provider: prRow.provider,
    externalId: prRow.externalId,
    title: prRow.title,
    status: prRow.status,
    url: prRow.url,
  };
  let nextMerged = existingMerged;
  let mergedChanged = false;
  if (alreadyMergedIdx === -1) {
    nextMerged = [...existingMerged, nextSourceEntry];
    mergedChanged = true;
  } else {
    const cur = existingMerged[alreadyMergedIdx];
    if (
      cur &&
      (cur.status !== prRow.status || cur.title !== prRow.title || cur.url !== prRow.url)
    ) {
      nextMerged = [...existingMerged];
      nextMerged[alreadyMergedIdx] = nextSourceEntry;
      mergedChanged = true;
    }
  }
  if (mergedChanged) {
    await db
      .update(externalTasks)
      .set({ mergedSourcesJson: JSON.stringify(nextMerged) })
      .where(eq(externalTasks.id, parentTask.id));
  }

  // 3. Mark PR row as merged into parentTaskId (and align projectId with parent task)
  const prMeta = parseJsonSafe<Record<string, unknown>>(prRow.metadataJson, {});
  const nextAutoFlag = opts?.autoMergedByDevin ?? true;
  if (
    prMeta.mergedIntoTaskId !== parentTask.id ||
    (nextAutoFlag && prMeta.autoMergedByDevin !== true) ||
    (parentTask.projectId && prRow.projectId !== parentTask.projectId)
  ) {
    prMeta.mergedIntoTaskId = parentTask.id;
    if (nextAutoFlag) prMeta.autoMergedByDevin = true;
    await db
      .update(externalTasks)
      .set({
        metadataJson: JSON.stringify(prMeta),
        ...(parentTask.projectId ? { projectId: parentTask.projectId } : {}),
      })
      .where(eq(externalTasks.id, prRow.id));
  }

  // 4. Move any existing worklog links from the standalone PR row onto the parent task
  const prWorklogLinks = await db
    .select()
    .from(worklogTaskLinks)
    .where(eq(worklogTaskLinks.taskId, prRow.id));
  for (const wlLink of prWorklogLinks) {
    await db
      .insert(worklogTaskLinks)
      .values({
        worklogId: wlLink.worklogId,
        taskId: parentTask.id,
        hoursSpent: wlLink.hoursSpent,
        linkedAt: wlLink.linkedAt,
      })
      .onConflictDoNothing();
    await db.delete(worklogTaskLinks).where(eq(worklogTaskLinks.id, wlLink.id));
  }

  return true;
}

/**
 * Matches newly synced GitHub PRs against active Devin sessions that are working
 * on a parent task (`devin_sessions.task_id IS NOT NULL`), auto-merging each PR
 * into its parent task so no duplicate Kanban card is created.
 */
export async function autoMergeSyncedPrsWithDevinTasks(
  rawDb: D1Database,
  userId: string,
  syncedPrRows: readonly {
    id: string;
    provider: string;
    url?: string | null;
    metadataJson?: string | null;
  }[],
): Promise<number> {
  const prs = syncedPrRows.filter((r) => r.url && isGitHubPrRow(r));
  if (prs.length === 0) return 0;

  const db = drizzle(rawDb, { schema });
  const sessions = await db
    .select({
      taskId: devinSessions.taskId,
      pullRequestsJson: devinSessions.pullRequestsJson,
    })
    .from(devinSessions)
    .where(eq(devinSessions.userId, userId))
    .orderBy(desc(devinSessions.updatedAt))
    .limit(120);

  const taskIdByPrUrl = new Map<string, string>();
  for (const s of sessions) {
    if (!s.taskId || !s.pullRequestsJson) continue;
    const sessionPrs = parseJsonSafe<DevinPullRequest[]>(s.pullRequestsJson, []);
    for (const p of sessionPrs) {
      const clean = p.prUrl?.trim().replace(/\/+$/, "").toLowerCase();
      if (clean && !taskIdByPrUrl.has(clean)) {
        taskIdByPrUrl.set(clean, s.taskId);
      }
    }
  }
  if (taskIdByPrUrl.size === 0) return 0;

  let mergedCount = 0;
  for (const pr of prs) {
    const clean = pr.url?.trim().replace(/\/+$/, "").toLowerCase();
    if (!clean) continue;
    const parentTaskId = taskIdByPrUrl.get(clean);
    if (!parentTaskId || parentTaskId === pr.id) continue;
    const ok = await mergePrRowIntoParentTask(rawDb, userId, parentTaskId, pr.id, {
      linkSource: "auto",
      autoMergedByDevin: true,
    });
    if (ok) mergedCount += 1;
  }
  return mergedCount;
}

/**
 * Records or clears a user's explicit worklog unlink for a task on `dateIso`
 * so auto-linking respects manual unlinks on future syncs.
 */
export async function recordTaskWorklogUnlinkSuppression(
  rawDb: D1Database,
  userId: string,
  taskId: string,
  dateIso: string,
  suppressed: boolean,
): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return;
  const db = drizzle(rawDb, { schema });
  const [row] = await db
    .select({ id: externalTasks.id, metadataJson: externalTasks.metadataJson })
    .from(externalTasks)
    .where(and(eq(externalTasks.id, taskId), eq(externalTasks.userId, userId)))
    .limit(1);
  if (!row) return;

  const meta = parseJsonSafe<Record<string, unknown>>(row.metadataJson, {});
  const existing = Array.isArray(meta.unlinkedWorklogDates)
    ? meta.unlinkedWorklogDates.filter(
        (d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d),
      )
    : [];
  const nextSet = new Set(existing);
  if (suppressed) {
    nextSet.add(dateIso);
  } else {
    nextSet.delete(dateIso);
  }

  const nextDates = Array.from(nextSet).sort();
  if (nextDates.length === 0) {
    delete meta.unlinkedWorklogDates;
  } else {
    meta.unlinkedWorklogDates = nextDates;
  }

  await db
    .update(externalTasks)
    .set({ metadataJson: JSON.stringify(meta) })
    .where(and(eq(externalTasks.id, taskId), eq(externalTasks.userId, userId)))
    .catch(() => undefined);
}

/**
 * Auto-links synced GitHub PRs to the daily worklog of their created date
 * (in the user's configured timezone/workday rollover), skipping any date
 * the user explicitly unlinked.
 */
export async function autoLinkGitHubPrsToCreatedWorklog(
  rawDb: D1Database,
  userId: string,
  tasks: readonly {
    id: string;
    projectId?: string | null;
    provider: string;
    externalId: string;
    url?: string | null;
    metadataJson?: string | null;
    sourceDate?: string | null;
  }[],
): Promise<number> {
  const prCandidates = tasks.filter((t) => {
    if (t.provider !== "github") return false;
    const meta = parseJsonSafe<Record<string, unknown>>(t.metadataJson, {});
    return (
      meta.kind === "github_pr" ||
      meta.isPr === true ||
      Boolean(t.url && /\/pull\/\d+/i.test(t.url))
    );
  });
  if (prCandidates.length === 0) return 0;

  const db = drizzle(rawDb, { schema });
  const [timePrefs, defaultProj] = await Promise.all([
    loadUserTimePrefs(rawDb, userId),
    ensureUserDefaultProject(rawDb, userId),
  ]);

  const now = new Date();
  const cutoffMs = now.getTime() - 120 * 86_400_000;
  const worklogIdCache = new Map<string, string>();
  let autoLinked = 0;

  // Map PRs already attached to a parent task so we auto-link the parent task instead of a duplicate PR entry
  const existingPrLinks = await db
    .select({ taskId: taskPrLinks.taskId, prTaskId: taskPrLinks.prTaskId })
    .from(taskPrLinks)
    .where(eq(taskPrLinks.userId, userId));
  const parentTaskIdByPrId = new Map<string, string>();
  for (const link of existingPrLinks) {
    if (!parentTaskIdByPrId.has(link.prTaskId)) {
      parentTaskIdByPrId.set(link.prTaskId, link.taskId);
    }
  }

  for (const pr of prCandidates) {
    const meta = parseJsonSafe<Record<string, unknown>>(pr.metadataJson, {});
    const createdRaw =
      (typeof meta.createdAt === "string" && meta.createdAt.trim()
        ? meta.createdAt.trim()
        : null) ??
      (typeof meta.sourceDate === "string" && meta.sourceDate.trim()
        ? meta.sourceDate.trim()
        : null) ??
      pr.sourceDate ??
      resolveTaskSourceDate({
        metadataJson: pr.metadataJson,
        externalId: pr.externalId,
      });

    if (!createdRaw) continue;
    const parsedMs = Date.parse(createdRaw);
    if (!Number.isFinite(parsedMs) || parsedMs < cutoffMs) continue;

    const createdDateIso = workdayIsoInTimeZone(
      Math.floor(parsedMs / 1000),
      timePrefs.timezone,
      timePrefs.workdayRolloverHour,
    );
    if (!/^\d{4}-\d{2}-\d{2}$/.test(createdDateIso)) continue;

    // Respect explicit user unlinks for this date on the PR itself
    const unlinkedDates = Array.isArray(meta.unlinkedWorklogDates) ? meta.unlinkedWorklogDates : [];
    if (unlinkedDates.includes(createdDateIso)) continue;

    // If this PR is merged/linked into a parent task (e.g. a task Devin is working on),
    // link the parent task to the created-date worklog instead of creating a duplicate PR entry!
    const mergedParentId =
      (typeof meta.mergedIntoTaskId === "string" && meta.mergedIntoTaskId.trim()
        ? meta.mergedIntoTaskId.trim()
        : null) ??
      parentTaskIdByPrId.get(pr.id) ??
      null;

    let effectiveTaskId = pr.id;
    let targetProjectId = pr.projectId ?? defaultProj.id;

    if (mergedParentId && mergedParentId !== pr.id) {
      const [parentRow] = await db
        .select({
          id: externalTasks.id,
          projectId: externalTasks.projectId,
          metadataJson: externalTasks.metadataJson,
        })
        .from(externalTasks)
        .where(and(eq(externalTasks.id, mergedParentId), eq(externalTasks.userId, userId)))
        .limit(1);
      if (parentRow) {
        const parentMeta = parseJsonSafe<Record<string, unknown>>(parentRow.metadataJson, {});
        const parentUnlinked = Array.isArray(parentMeta.unlinkedWorklogDates)
          ? parentMeta.unlinkedWorklogDates
          : [];
        if (parentUnlinked.includes(createdDateIso)) continue;
        effectiveTaskId = parentRow.id;
        targetProjectId = parentRow.projectId ?? targetProjectId;
      }
    }

    const cacheKey = `${targetProjectId}:${createdDateIso}`;
    let worklogId = worklogIdCache.get(cacheKey);

    if (!worklogId) {
      await db
        .insert(worklogs)
        .values({
          userId,
          organizationId: null,
          projectId: targetProjectId,
          date: createdDateIso,
          contentJson: JSON.stringify({ type: "doc", content: [] }),
          contentMarkdown: "",
          contentText: "",
          contentHash: "",
          wordCount: 0,
          hoursLogged: 0,
          mood: "good",
          leaveDuration: "none",
          leaveKind: "casual",
          privateNextNote: "",
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();

      const [wl] = await db
        .select({ id: worklogs.id })
        .from(worklogs)
        .where(
          and(
            eq(worklogs.userId, userId),
            eq(worklogs.projectId, targetProjectId),
            eq(worklogs.date, createdDateIso),
          ),
        )
        .limit(1);

      if (!wl) continue;
      worklogId = wl.id;
      worklogIdCache.set(cacheKey, worklogId);
    }

    const inserted = await db
      .insert(worklogTaskLinks)
      .values({
        worklogId,
        taskId: effectiveTaskId,
        hoursSpent: 0,
        linkedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: worklogTaskLinks.id });

    if (inserted.length > 0) {
      autoLinked += 1;
    }
  }

  return autoLinked;
}

/**
 * Enriches serialized Devin sessions with the list of daily worklog dates their linked task
 * is attached to (`linkedWorklogDates`), so Cockpit & Worklog UI show link status live.
 */
export async function attachLinkedWorklogDatesToSessions(
  rawDb: D1Database,
  userId: string,
  sessions: readonly DevinSessionItem[],
): Promise<DevinSessionItem[]> {
  const taskIds = Array.from(
    new Set(sessions.map((s) => s.taskId).filter((id): id is string => Boolean(id))),
  );
  if (taskIds.length === 0) return [...sessions];

  const datesByTaskId = new Map<string, string[]>();
  for (let i = 0; i < taskIds.length; i += 40) {
    const chunk = taskIds.slice(i, i + 40);
    const placeholders = chunk.map((_, idx) => `?${idx + 2}`).join(", ");
    const res = await rawDb
      .prepare(
        `SELECT l.task_id, w.date
         FROM worklog_task_links l
         JOIN worklogs w ON l.worklog_id = w.id
         WHERE w.user_id = ?1 AND l.task_id IN (${placeholders})
         ORDER BY w.date DESC`,
      )
      .bind(userId, ...chunk)
      .all<{ task_id: string; date: string }>()
      .catch(() => ({ results: [] }));

    for (const row of res.results ?? []) {
      const list = datesByTaskId.get(row.task_id) ?? [];
      if (!list.includes(row.date)) list.push(row.date);
      datesByTaskId.set(row.task_id, list);
    }
  }

  return sessions.map((s) => ({
    ...s,
    linkedWorklogDates: s.taskId ? (datesByTaskId.get(s.taskId) ?? []) : [],
  }));
}

/**
 * Links a Devin session or AgentBot child run to a daily worklog date so AI Draft
 * can summarize what you + your AgentBots accomplished on that day.
 */
export async function linkDevinSessionToWorklog(
  rawDb: D1Database,
  userId: string,
  sessionIdOrExternalId: string,
  input: {
    date: string;
    hoursSpent?: number;
    projectId?: string | null;
  },
): Promise<{
  ok: true;
  date: string;
  taskId: string;
  sessionId: string;
  linkedWorklogDates: string[];
}> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
    throw new Error(`Invalid date "${input.date}"`);
  }

  const db = drizzle(rawDb, { schema });
  const [session] = await db
    .select()
    .from(devinSessions)
    .where(and(eq(devinSessions.userId, userId), eq(devinSessions.id, sessionIdOrExternalId)))
    .limit(1);

  const resolvedSession =
    session ??
    (
      await db
        .select()
        .from(devinSessions)
        .where(
          and(
            eq(devinSessions.userId, userId),
            eq(devinSessions.devinSessionId, sessionIdOrExternalId),
          ),
        )
        .limit(1)
    )[0];

  if (!resolvedSession) {
    throw new Error("Devin session not found.");
  }

  const defaultProj = await ensureUserDefaultProject(rawDb, userId);
  const requestedProj =
    input.projectId && input.projectId !== "all" && input.projectId !== "inbox"
      ? input.projectId.trim()
      : null;
  const targetProjectId = requestedProj ?? resolvedSession.projectId ?? defaultProj.id;

  let botName: string | null = null;
  if (resolvedSession.botId) {
    const [botRow] = await db
      .select({ name: devinBots.name })
      .from(devinBots)
      .where(eq(devinBots.id, resolvedSession.botId))
      .limit(1);
    botName = botRow?.name ?? null;
  }

  const now = new Date();
  let taskId = resolvedSession.taskId ?? null;

  // Verify existing linked task still exists
  if (taskId) {
    const [existingTask] = await db
      .select({ id: externalTasks.id })
      .from(externalTasks)
      .where(and(eq(externalTasks.id, taskId), eq(externalTasks.userId, userId)))
      .limit(1);
    if (!existingTask) {
      taskId = null;
    }
  }

  const prs = parseJsonSafe<DevinPullRequest[]>(resolvedSession.pullRequestsJson, []);
  const firstPrUrl = prs[0]?.prUrl ?? null;

  if (!taskId) {
    const extId = resolvedSession.botId
      ? `BOT-${resolvedSession.devinSessionId}`
      : `DEVIN-${resolvedSession.devinSessionId}`;
    const [existingByExt] = await db
      .select({ id: externalTasks.id })
      .from(externalTasks)
      .where(
        and(
          eq(externalTasks.userId, userId),
          eq(externalTasks.provider, "devin"),
          eq(externalTasks.externalId, extId),
        ),
      )
      .limit(1);

    const statusLower = resolvedSession.status.toLowerCase();
    const mappedStatus =
      statusLower === "finished" || statusLower === "completed" || statusLower === "archived"
        ? "done"
        : statusLower === "blocked" || statusLower === "waiting_for_user"
          ? "in_review"
          : "in_progress";

    const descriptionParts = [
      botName ? `AgentBot: ${botName}` : "Devin Agent session",
      resolvedSession.lastMessage
        ? `Latest update: ${resolvedSession.lastMessage.slice(0, 400)}`
        : null,
      resolvedSession.prompt &&
      !resolvedSession.prompt.startsWith("Child session orchestrated by Devin Bot") &&
      resolvedSession.prompt !== "Imported from Devin workspace"
        ? `Prompt: ${resolvedSession.prompt.slice(0, 300)}`
        : null,
    ].filter(Boolean);

    const metaJson = JSON.stringify({
      kind: "devin_bot_work",
      botId: resolvedSession.botId ?? null,
      botName,
      devinSessionId: resolvedSession.devinSessionId,
      status: resolvedSession.status,
      pullRequests: prs,
      sourceDate: resolvedSession.createdAt.toISOString(),
    });

    if (existingByExt) {
      taskId = existingByExt.id;
      await db
        .update(externalTasks)
        .set({
          title: resolvedSession.title,
          status: mappedStatus,
          url: resolvedSession.url ?? firstPrUrl,
          description: descriptionParts.join("\n\n"),
          metadataJson: mergeTaskMetadataPreservingUserFlags(null, metaJson),
          updatedAt: now,
        })
        .where(eq(externalTasks.id, taskId));
    } else {
      const newTaskId = crypto.randomUUID();
      await db.insert(externalTasks).values({
        id: newTaskId,
        userId,
        integrationId: resolvedSession.integrationId ?? null,
        projectId: targetProjectId,
        provider: "devin",
        externalId: extId,
        title: resolvedSession.title,
        status: mappedStatus,
        url: resolvedSession.url ?? firstPrUrl,
        description: descriptionParts.join("\n\n"),
        metadataJson: metaJson,
        syncedAt: now,
        updatedAt: now,
      });
      taskId = newTaskId;
    }

    await db
      .update(devinSessions)
      .set({ taskId, updatedAt: now })
      .where(eq(devinSessions.id, resolvedSession.id));
  }

  // Ensure worklog row exists for (userId, targetProjectId, input.date)
  await db
    .insert(worklogs)
    .values({
      userId,
      organizationId: null,
      projectId: targetProjectId,
      date: input.date,
      contentJson: JSON.stringify({ type: "doc", content: [] }),
      contentMarkdown: "",
      contentText: "",
      contentHash: "",
      wordCount: 0,
      hoursLogged: 0,
      mood: "good",
      leaveDuration: "none",
      leaveKind: "casual",
      privateNextNote: "",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();

  const [wl] = await db
    .select({ id: worklogs.id })
    .from(worklogs)
    .where(
      and(
        eq(worklogs.userId, userId),
        eq(worklogs.projectId, targetProjectId),
        eq(worklogs.date, input.date),
      ),
    )
    .limit(1);

  if (!wl) {
    throw new Error(`Could not initialize worklog for ${input.date}`);
  }

  await db
    .insert(worklogTaskLinks)
    .values({
      worklogId: wl.id,
      taskId,
      hoursSpent: input.hoursSpent ?? 0,
      linkedAt: now,
    })
    .onConflictDoUpdate({
      target: [worklogTaskLinks.worklogId, worklogTaskLinks.taskId],
      set: { hoursSpent: input.hoursSpent ?? 0 },
    });

  await recordTaskWorklogUnlinkSuppression(rawDb, userId, taskId, input.date, false);

  const linkedDatesRes = await rawDb
    .prepare(
      `SELECT DISTINCT w.date
       FROM worklog_task_links l
       JOIN worklogs w ON l.worklog_id = w.id
       WHERE w.user_id = ?1 AND l.task_id = ?2
       ORDER BY w.date DESC`,
    )
    .bind(userId, taskId)
    .all<{ date: string }>()
    .catch(() => ({ results: [] }));

  return {
    ok: true,
    date: input.date,
    taskId,
    sessionId: resolvedSession.id,
    linkedWorklogDates: (linkedDatesRes.results ?? []).map((r) => r.date),
  };
}

/**
 * Unlinks a Devin session / AgentBot child run from a daily worklog date.
 */
export async function unlinkDevinSessionFromWorklog(
  rawDb: D1Database,
  userId: string,
  sessionIdOrExternalId: string,
  date: string,
  projectId?: string | null,
): Promise<{
  ok: true;
  date: string;
  taskId: string | null;
  linkedWorklogDates: string[];
}> {
  const db = drizzle(rawDb, { schema });
  const [session] = await db
    .select()
    .from(devinSessions)
    .where(and(eq(devinSessions.userId, userId), eq(devinSessions.id, sessionIdOrExternalId)))
    .limit(1);

  const resolvedSession =
    session ??
    (
      await db
        .select()
        .from(devinSessions)
        .where(
          and(
            eq(devinSessions.userId, userId),
            eq(devinSessions.devinSessionId, sessionIdOrExternalId),
          ),
        )
        .limit(1)
    )[0];

  if (!resolvedSession) {
    throw new Error("Devin session not found.");
  }

  if (!resolvedSession.taskId) {
    return { ok: true, date, taskId: null, linkedWorklogDates: [] };
  }

  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;
  const conds = [eq(worklogs.userId, userId), eq(worklogs.date, date)];
  if (scopedProjectId) conds.push(eq(worklogs.projectId, scopedProjectId));

  const matchingWorklogs = await db
    .select({ id: worklogs.id })
    .from(worklogs)
    .where(and(...conds));

  for (const wl of matchingWorklogs) {
    await db
      .delete(worklogTaskLinks)
      .where(
        and(
          eq(worklogTaskLinks.worklogId, wl.id),
          eq(worklogTaskLinks.taskId, resolvedSession.taskId),
        ),
      );
  }

  await recordTaskWorklogUnlinkSuppression(rawDb, userId, resolvedSession.taskId, date, true);

  const linkedDatesRes = await rawDb
    .prepare(
      `SELECT DISTINCT w.date
       FROM worklog_task_links l
       JOIN worklogs w ON l.worklog_id = w.id
       WHERE w.user_id = ?1 AND l.task_id = ?2
       ORDER BY w.date DESC`,
    )
    .bind(userId, resolvedSession.taskId)
    .all<{ date: string }>()
    .catch(() => ({ results: [] }));

  return {
    ok: true,
    date,
    taskId: resolvedSession.taskId,
    linkedWorklogDates: (linkedDatesRes.results ?? []).map((r) => r.date),
  };
}
