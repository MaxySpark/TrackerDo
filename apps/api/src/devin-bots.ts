import type {
  DevinBotDetail,
  DevinBotFeed,
  DevinBotItem,
  DevinMessage,
  DevinPullRequest,
  DevinSessionItem,
  SyncDevinBotResult,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import {
  approvalRequests,
  type DevinBotRow,
  devinBots,
  devinSessions,
  externalTasks,
  type IntegrationRow,
  integrations,
  projectIntegrations,
  projects,
  slackUserLinks,
  taskComments,
  taskPrLinks,
  user as userTable,
} from "@trackerdo/db";
import {
  buildApprovalCardBlocks,
  type DevinClientConfig,
  dispatchMessageToDevinBot,
  fetchDevinBotChildren,
  listDevinBotMessages,
  lookupDevinUserIdByEmail,
  sendSlackMessage,
} from "@trackerdo/integrations";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  completeBackgroundJob,
  createBackgroundJob,
  failBackgroundJob,
} from "./background-jobs.js";
import {
  attachLinkedWorklogDatesToSessions,
  createInAppNotification,
  extractDevinClientConfig,
  loadUserSlackIntegration,
  mergePrRowIntoParentTask,
  reconcileDevinPullRequests,
  serializeDevinSession,
} from "./integration-helpers.js";
import { parseProjectDevinConfig } from "./project-helpers.js";

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function isNeedsAttentionStatus(status: string | null | undefined): boolean {
  const s = (status ?? "").toLowerCase().trim();
  return (
    s === "blocked" ||
    s === "waiting" ||
    s === "waiting_for_input" ||
    s === "needs_input" ||
    s === "needs_you" ||
    s === "paused"
  );
}

export function isActiveDevinStatus(status: string | null | undefined): boolean {
  const s = (status ?? "").toLowerCase().trim();
  return (
    s === "working" ||
    s === "running" ||
    s === "in_progress" ||
    s === "queued" ||
    s === "starting" ||
    isNeedsAttentionStatus(s)
  );
}

export interface LoadedDevinBotIntegration {
  row: IntegrationRow;
  clientConfig: DevinClientConfig;
}

/**
 * Fail-closed credential firewall for Devin Bots.
 * Loads ONLY the Bot's explicitly bound `integration_id` (or the board's explicit
 * `project_integrations` Devin binding when `integration_id` is unset).
 * NEVER falls back to another org's global Devin key.
 */
export async function loadDevinBotIntegration(
  rawDb: D1Database,
  userId: string,
  bot: Pick<DevinBotRow, "id" | "name" | "projectId" | "integrationId">,
): Promise<LoadedDevinBotIntegration> {
  const db = drizzle(rawDb, { schema });

  if (bot.integrationId) {
    const [row] = await db
      .select()
      .from(integrations)
      .where(
        and(
          eq(integrations.id, bot.integrationId),
          eq(integrations.userId, userId),
          eq(integrations.provider, "devin"),
        ),
      )
      .limit(1);

    if (!row) {
      throw new Error(
        `Devin account for bot "${bot.name}" is disconnected or removed. Reconnect the board's Devin account to continue.`,
      );
    }
    if (row.status !== "connected") {
      throw new Error(
        `Devin account "${row.displayName}" bound to bot "${bot.name}" is currently ${row.status}. Reconnect it before running bot actions.`,
      );
    }
    const clientConfig = extractDevinClientConfig(row);
    if (!clientConfig) {
      throw new Error(
        `Devin account "${row.displayName}" bound to bot "${bot.name}" is missing valid API credentials. Reconnect it in Integrations.`,
      );
    }
    return { row, clientConfig };
  }

  // Only allow explicit project binding for this exact board — never global fallback
  const [bound] = await db
    .select({
      integration: integrations,
    })
    .from(projectIntegrations)
    .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
    .where(
      and(
        eq(projectIntegrations.userId, userId),
        eq(projectIntegrations.projectId, bot.projectId),
        eq(projectIntegrations.enabled, true),
        eq(integrations.provider, "devin"),
        eq(integrations.status, "connected"),
      ),
    )
    .orderBy(desc(projectIntegrations.updatedAt))
    .limit(1);

  if (!bound) {
    throw new Error(
      `No Devin account is bound to bot "${bot.name}" or its Project Board. Connect a board-specific Devin account to avoid cross-org credential fallback.`,
    );
  }

  const clientConfig = extractDevinClientConfig(bound.integration);
  if (!clientConfig) {
    throw new Error(
      `Devin account "${bound.integration.displayName}" bound to this board has invalid credentials. Reconnect it to continue.`,
    );
  }
  return { row: bound.integration, clientConfig };
}

export async function serializeDevinBotsWithMeta(
  rawDb: D1Database,
  userId: string,
  rows: DevinBotRow[],
  opts?: { includeChildren?: boolean },
): Promise<DevinBotItem[]> {
  if (rows.length === 0) return [];
  const db = drizzle(rawDb, { schema });

  const projectIds = Array.from(new Set(rows.map((r) => r.projectId)));
  const integrationIds = Array.from(
    new Set(rows.map((r) => r.integrationId).filter((id): id is string => Boolean(id))),
  );
  const botIds = rows.map((r) => r.id);

  const [projectRows, integrationRows, childRows] = await Promise.all([
    projectIds.length > 0
      ? db
          .select({ id: projects.id, name: projects.name, color: projects.color })
          .from(projects)
          .where(and(eq(projects.userId, userId), inArray(projects.id, projectIds)))
      : Promise.resolve([]),
    integrationIds.length > 0
      ? db
          .select({
            id: integrations.id,
            displayName: integrations.displayName,
            scope: integrations.scope,
            status: integrations.status,
          })
          .from(integrations)
          .where(and(eq(integrations.userId, userId), inArray(integrations.id, integrationIds)))
      : Promise.resolve([]),
    db
      .select()
      .from(devinSessions)
      .where(and(eq(devinSessions.userId, userId), inArray(devinSessions.botId, botIds)))
      .orderBy(desc(devinSessions.updatedAt)),
  ]);

  const projectMap = new Map(projectRows.map((p) => [p.id, p]));
  const integrationMap = new Map(integrationRows.map((i) => [i.id, i]));
  const childrenByBot = new Map<string, DevinSessionItem[]>();
  const prCountsByBot = new Map<string, { open: number; merged: number }>();

  const serializedChildren = await attachLinkedWorklogDatesToSessions(
    rawDb,
    userId,
    childRows.map(serializeDevinSession),
  );
  for (const serialized of serializedChildren) {
    if (!serialized.botId) continue;
    const list = childrenByBot.get(serialized.botId) ?? [];
    list.push(serialized);
    childrenByBot.set(serialized.botId, list);

    const counts = prCountsByBot.get(serialized.botId) ?? { open: 0, merged: 0 };
    for (const pr of serialized.pullRequests) {
      const state = pr.prState.toLowerCase();
      if (state === "merged") counts.merged += 1;
      else if (state === "open" || state === "draft") counts.open += 1;
    }
    prCountsByBot.set(serialized.botId, counts);
  }

  return rows.map((row) => {
    const proj = projectMap.get(row.projectId);
    const integ = row.integrationId ? integrationMap.get(row.integrationId) : null;
    const prCounts = prCountsByBot.get(row.id) ?? { open: 0, merged: 0 };
    const defaultRepos = parseJsonSafe<string[]>(row.defaultReposJson, []);
    const routeTags = parseJsonSafe<string[]>(row.routeTagsJson, []);
    const item: DevinBotItem = {
      id: row.id,
      projectId: row.projectId,
      projectName: proj?.name ?? null,
      projectColor: proj?.color ?? null,
      integrationId: row.integrationId ?? null,
      integrationDisplayName: integ?.displayName ?? null,
      integrationScope: integ?.scope ?? null,
      integrationStatus: integ?.status ?? null,
      name: row.name,
      kind: row.kind,
      connectionMode: row.connectionMode,
      externalBotId: row.externalBotId ?? null,
      botSessionId: row.botSessionId ?? null,
      botUrl: row.botUrl ?? null,
      outcomeGoal: row.outcomeGoal,
      slackHandle: row.slackHandle ?? null,
      slackChannelId: row.slackChannelId ?? null,
      webhookUrl: row.webhookUrl ?? null,
      defaultRepos: Array.isArray(defaultRepos) ? defaultRepos : [],
      routeTags: Array.isArray(routeTags) ? routeTags : [],
      autoIngestChildren: Boolean(row.autoIngestChildren),
      autoLinkTasks: Boolean(row.autoLinkTasks),
      autoCreateUnmatchedTasks: Boolean(row.autoCreateUnmatchedTasks),
      autoIncludeInStandup: Boolean(row.autoIncludeInStandup),
      requireSlackApproval: Boolean(row.requireSlackApproval),
      status: row.status,
      needsYouCount: row.needsYouCount,
      activeChildrenCount: row.activeChildrenCount,
      openPrCount: prCounts.open,
      mergedPrCount: prCounts.merged,
      lastMessage: row.lastMessage ?? null,
      lastError: row.lastError ?? null,
      lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
    if (opts?.includeChildren) {
      return {
        ...item,
        children: (childrenByBot.get(row.id) ?? []).slice(0, 20),
      };
    }
    return item;
  });
}

export async function getDevinBotDetail(
  rawDb: D1Database,
  userId: string,
  botId: string,
): Promise<DevinBotDetail | null> {
  const db = drizzle(rawDb, { schema });
  const [row] = await db
    .select()
    .from(devinBots)
    .where(and(eq(devinBots.id, botId), eq(devinBots.userId, userId)))
    .limit(1);
  if (!row) return null;

  const [serializedBot] = await serializeDevinBotsWithMeta(rawDb, userId, [row], {
    includeChildren: false,
  });
  if (!serializedBot) return null;

  const childRows = await db
    .select()
    .from(devinSessions)
    .where(and(eq(devinSessions.userId, userId), eq(devinSessions.botId, row.id)))
    .orderBy(desc(devinSessions.updatedAt))
    .limit(60);

  const allChildren = await attachLinkedWorklogDatesToSessions(
    rawDb,
    userId,
    childRows.map(serializeDevinSession),
  );
  const needsYouItems = allChildren.filter(
    (c) => Boolean(c.needsAttention) || isNeedsAttentionStatus(c.status),
  );
  const runningChildren = allChildren.filter(
    (c) => !needsYouItems.some((n) => n.id === c.id) && isActiveDevinStatus(c.status),
  );
  const completedChildren = allChildren.filter(
    (c) => !needsYouItems.some((n) => n.id === c.id) && !runningChildren.some((r) => r.id === c.id),
  );

  const taskIds = Array.from(
    new Set(allChildren.map((c) => c.taskId).filter((id): id is string => Boolean(id))),
  );
  const linkedTaskTitles: Record<string, string> = {};
  if (taskIds.length > 0) {
    const tRows = await db
      .select({ id: externalTasks.id, title: externalTasks.title })
      .from(externalTasks)
      .where(and(eq(externalTasks.userId, userId), inArray(externalTasks.id, taskIds)));
    for (const t of tRows) {
      linkedTaskTitles[t.id] = t.title;
    }
  }

  return {
    bot: serializedBot,
    needsYouItems,
    runningChildren,
    completedChildren,
    allChildren,
    linkedTaskTitles,
  };
}

function extractPrMetaFromUrl(prUrl: string): {
  repoFullName: string;
  prNumber: number;
} | null {
  const m = prUrl.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i);
  if (!m?.[1] || !m?.[2]) return null;
  const num = Number.parseInt(m[2], 10);
  if (!Number.isFinite(num)) return null;
  return { repoFullName: m[1], prNumber: num };
}

/**
 * Syncs a single Devin Bot: fetches parent + child sessions via the Bot's
 * fail-closed integration, reconciles PRs, auto-links matching Kanban tasks
 * in the same board, updates attention counters, and emits notifications/Slack cards.
 */
export async function syncDevinBot(
  rawDb: D1Database,
  userId: string,
  botId: string,
): Promise<SyncDevinBotResult> {
  const db = drizzle(rawDb, { schema });
  const [bot] = await db
    .select()
    .from(devinBots)
    .where(and(eq(devinBots.id, botId), eq(devinBots.userId, userId)))
    .limit(1);

  if (!bot) {
    throw new Error(`Devin Bot ${botId} not found`);
  }

  const job = await createBackgroundJob(rawDb, {
    userId,
    projectId: bot.projectId,
    integrationId: bot.integrationId ?? null,
    kind: "devin_bot_sync",
    title: `Sync Devin Bot: ${bot.name}`,
    sourceProvider: "devin",
    status: "running",
    stage: "Fetching Bot thread & child sessions…",
    actionUrl: `/agents?tab=bots&botId=${encodeURIComponent(bot.id)}`,
  }).catch(() => null);

  try {
    let syncedChildren = 0;
    let linkedTasks = 0;
    let createdTasks = 0;
    let notificationsCreated = 0;
    const now = new Date();
    let latestBotMessage = bot.lastMessage;

    const usesDevinApi =
      bot.connectionMode === "devin_v3_session" ||
      bot.connectionMode === "devin_v3_bot_api" ||
      (bot.connectionMode === "slack_bridge" && Boolean(bot.integrationId));

    let discoveredBotSessionId = bot.botSessionId;
    let discoveredConnectionMode = bot.connectionMode;

    if (usesDevinApi) {
      // Fail-closed firewall check — throws explicit reconnect error if unbound/disconnected
      const devinConn = await loadDevinBotIntegration(rawDb, userId, bot);

      if (bot.autoIngestChildren) {
        const defaultRepos = parseJsonSafe<string[]>(bot.defaultReposJson, []);
        const routeTags = parseJsonSafe<string[]>(bot.routeTagsJson, []);

        // Resolve current user's Devin user_id + already-owned TrackerDo sessions so teammates' sessions never leak in
        const [[userRow], existingRows] = await Promise.all([
          db
            .select({ email: userTable.email, name: userTable.name })
            .from(userTable)
            .where(eq(userTable.id, userId))
            .limit(1),
          db.select().from(devinSessions).where(eq(devinSessions.userId, userId)),
        ]);

        const ownerDevinUserId =
          userRow?.email || userRow?.name
            ? await lookupDevinUserIdByEmail(
                devinConn.clientConfig,
                userRow?.email ?? "",
                userRow?.name,
              ).catch(() => null)
            : null;

        // Sessions created by this user directly (linked to a task or NOT auto-imported from another org user)
        const ownedSessionIds = new Set<string>();
        for (const r of existingRows) {
          const isImportedChild = r.prompt.startsWith("Child session orchestrated by Devin Bot");
          if (!isImportedChild || r.taskId) {
            ownedSessionIds.add(r.devinSessionId);
          }
        }

        let fetched: Awaited<ReturnType<typeof fetchDevinBotChildren>>;
        try {
          fetched = await fetchDevinBotChildren(
            devinConn.clientConfig,
            {
              parentSessionId: bot.botSessionId,
              externalBotId: bot.externalBotId,
              botRecordId: bot.id,
              botName: bot.name,
              botKind: bot.kind,
              ownerDevinUserId,
              ownedSessionIds,
              routeTags,
              defaultRepos,
              includeAllOrgSessions: devinConn.row.scope === "project",
            },
            20,
          );
        } catch (err) {
          const baseMsg = err instanceof Error ? err.message : "Failed to fetch Devin Bot";
          throw new Error(`[${devinConn.row.displayName}] ${baseMsg}`);
        }
        const { parent, children, resolvedSessionId, resolvedTransport } = fetched;
        if (resolvedSessionId && !discoveredBotSessionId) {
          discoveredBotSessionId = resolvedSessionId;
        }
        if (resolvedTransport && bot.connectionMode !== "slack_bridge") {
          discoveredConnectionMode = resolvedTransport;
        }

        if (parent?.lastMessage) {
          latestBotMessage = parent.lastMessage;
        }

        // Index existing sessions by BOTH full sessionId and prefix-free hex ID so v1/v3 never duplicate
        const byDevinId = new Map<string, (typeof existingRows)[number]>();
        for (const r of existingRows) {
          byDevinId.set(r.devinSessionId, r);
          byDevinId.set(r.devinSessionId.replace(/^devin-/, ""), r);
        }

        const syncedCleanIds = new Set(children.map((c) => c.sessionId.replace(/^devin-/, "")));
        // Clean up any previously auto-imported non-owned teammate rows attached to this Bot
        const staleImportedIds = existingRows
          .filter(
            (r) =>
              r.botId === bot.id &&
              !r.taskId &&
              r.prompt.startsWith("Child session orchestrated by Devin Bot") &&
              !syncedCleanIds.has(r.devinSessionId.replace(/^devin-/, "")),
          )
          .map((r) => r.id);
        if (staleImportedIds.length > 0) {
          for (let i = 0; i < staleImportedIds.length; i += 40) {
            const chunk = staleImportedIds.slice(i, i + 40);
            await db
              .delete(devinSessions)
              .where(and(eq(devinSessions.userId, userId), inArray(devinSessions.id, chunk)))
              .catch(() => undefined);
          }
        }

        // Preload board tasks for same-board PR/title auto-linking
        const boardTasks = bot.autoLinkTasks
          ? await db
              .select()
              .from(externalTasks)
              .where(
                and(eq(externalTasks.userId, userId), eq(externalTasks.projectId, bot.projectId)),
              )
              .limit(200)
          : [];

        for (const child of children) {
          const existing =
            byDevinId.get(child.sessionId) ?? byDevinId.get(child.sessionId.replace(/^devin-/, ""));
          const wasNeedsAttention = Boolean(existing?.needsAttention);
          const nowNeedsAttention = isNeedsAttentionStatus(child.status);
          const attentionReason = nowNeedsAttention
            ? child.statusDetail || child.lastMessage || "Waiting for your input"
            : null;

          const existingPrs = existing
            ? parseJsonSafe<DevinPullRequest[]>(existing.pullRequestsJson, [])
            : [];
          const reconciledPrs =
            child.pullRequests.length > 0 || existingPrs.length > 0
              ? await reconcileDevinPullRequests(
                  rawDb,
                  userId,
                  existing?.taskId ?? null,
                  child.pullRequests,
                  existingPrs,
                )
              : [];

          let matchedTaskId = existing?.taskId ?? null;

          // Auto-link to a Kanban task in the SAME board if not already linked
          if (!matchedTaskId && bot.autoLinkTasks && boardTasks.length > 0) {
            const childTitleLower = (child.title ?? "").toLowerCase();
            const childHaystackLower = [child.title, existing?.prompt, child.lastMessage]
              .filter(Boolean)
              .join("\n")
              .toLowerCase();
            const found = boardTasks.find((t) => {
              if (t.externalId) {
                const escapedKey = t.externalId
                  .toLowerCase()
                  .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
                const boundaryRe = new RegExp(`(?<![a-z0-9])${escapedKey}(?![a-z0-9])`);
                if (boundaryRe.test(childHaystackLower)) {
                  return true;
                }
              }
              const tTitle = t.title.toLowerCase().trim();
              if (tTitle.length >= 8 && childTitleLower.includes(tTitle)) {
                return true;
              }
              for (const pr of reconciledPrs) {
                if (t.url && pr.prUrl && t.url.toLowerCase() === pr.prUrl.toLowerCase()) {
                  return true;
                }
              }
              return false;
            });
            if (found) {
              matchedTaskId = found.id;
              linkedTasks += 1;
            }
          }

          // Opt-in: create a Kanban card on this board for unmatched Bot PRs
          if (!matchedTaskId && bot.autoCreateUnmatchedTasks && reconciledPrs.length > 0) {
            const firstPr = reconciledPrs[0];
            if (firstPr) {
              const botExternalId = `BOT-${child.sessionId}`;
              const [existingBotTask] = await db
                .select({ id: externalTasks.id })
                .from(externalTasks)
                .where(
                  and(
                    eq(externalTasks.userId, userId),
                    eq(externalTasks.provider, "devin"),
                    eq(externalTasks.externalId, botExternalId),
                  ),
                )
                .limit(1);
              if (existingBotTask) {
                matchedTaskId = existingBotTask.id;
              } else {
                const newTaskId = crypto.randomUUID();
                await db.insert(externalTasks).values({
                  id: newTaskId,
                  userId,
                  integrationId: bot.integrationId ?? null,
                  projectId: bot.projectId,
                  provider: "devin",
                  externalId: botExternalId,
                  title: child.title || `Bot PR (${bot.name})`,
                  status: firstPr.prState.toLowerCase() === "merged" ? "done" : "in_progress",
                  url: firstPr.prUrl,
                  description: `Created automatically from Devin Bot "${bot.name}" child session ${child.sessionId}.`,
                  syncedAt: now,
                });
                matchedTaskId = newTaskId;
                createdTasks += 1;
              }
            }
          }

          // Ensure task_pr_links attaches reconciled PRs (via their external_tasks PR row) to matchedTaskId
          if (matchedTaskId && reconciledPrs.length > 0) {
            for (const pr of reconciledPrs) {
              const meta = extractPrMetaFromUrl(pr.prUrl);
              const existingPrRows = await db
                .select({ id: externalTasks.id })
                .from(externalTasks)
                .where(and(eq(externalTasks.userId, userId), eq(externalTasks.url, pr.prUrl)))
                .limit(1);
              let prTaskId = existingPrRows[0]?.id ?? null;
              if (!prTaskId) {
                const newPrTaskId = crypto.randomUUID();
                await db.insert(externalTasks).values({
                  id: newPrTaskId,
                  userId,
                  integrationId: bot.integrationId ?? null,
                  projectId: bot.projectId,
                  provider: "github",
                  externalId: meta ? `${meta.repoFullName}#${meta.prNumber}` : pr.prUrl.slice(-40),
                  title: child.title || `PR from ${bot.name}`,
                  status:
                    pr.prState.toLowerCase() === "merged"
                      ? "done"
                      : pr.prState.toLowerCase() === "closed"
                        ? "done"
                        : "in_review",
                  url: pr.prUrl,
                  metadataJson: JSON.stringify({
                    isPullRequest: true,
                    prState: pr.prState,
                    repoFullName: meta?.repoFullName ?? null,
                    prNumber: meta?.prNumber ?? null,
                  }),
                  syncedAt: now,
                });
                prTaskId = newPrTaskId;
              }
              if (prTaskId && prTaskId !== matchedTaskId) {
                await mergePrRowIntoParentTask(rawDb, userId, matchedTaskId, prTaskId, {
                  linkSource: "auto",
                  autoMergedByDevin: true,
                });
              }
            }
          }

          const updatedAtDate =
            child.updatedAt && !Number.isNaN(new Date(child.updatedAt).getTime())
              ? new Date(child.updatedAt)
              : now;
          const createdAtDate =
            child.createdAt && !Number.isNaN(new Date(child.createdAt).getTime())
              ? new Date(child.createdAt)
              : now;

          if (existing) {
            await db
              .update(devinSessions)
              .set({
                botId: bot.id,
                parentDevinSessionId: bot.botSessionId,
                projectId: bot.projectId,
                integrationId: devinConn.row.id,
                taskId: matchedTaskId,
                title: child.title || existing.title,
                status: child.status || existing.status,
                statusDetail: child.statusDetail ?? existing.statusDetail,
                url: child.url ?? existing.url,
                pullRequestsJson:
                  reconciledPrs.length > 0
                    ? JSON.stringify(reconciledPrs)
                    : existing.pullRequestsJson,
                lastMessage: child.lastMessage ?? existing.lastMessage,
                needsAttention: nowNeedsAttention,
                attentionReason,
                acuUsed: child.acuUsed ?? existing.acuUsed,
                updatedAt: updatedAtDate,
              })
              .where(eq(devinSessions.id, existing.id));
          } else {
            await db.insert(devinSessions).values({
              userId,
              integrationId: devinConn.row.id,
              projectId: bot.projectId,
              botId: bot.id,
              parentDevinSessionId: bot.botSessionId,
              isBotRoot: false,
              needsAttention: nowNeedsAttention,
              attentionReason,
              acuUsed: child.acuUsed ?? null,
              taskId: matchedTaskId,
              devinSessionId: child.sessionId,
              title: child.title || `${bot.name} child session`,
              prompt: `Child session orchestrated by Devin Bot "${bot.name}"`,
              status: child.status || "working",
              statusDetail: child.statusDetail,
              url: child.url,
              reposJson: bot.defaultReposJson,
              pullRequestsJson: reconciledPrs.length > 0 ? JSON.stringify(reconciledPrs) : null,
              lastMessage: child.lastMessage,
              createdAt: createdAtDate,
              updatedAt: updatedAtDate,
            });
          }

          syncedChildren += 1;

          // Emit "Needs You" notification + Slack approval card on newly blocked transition
          if (nowNeedsAttention && !wasNeedsAttention) {
            await createInAppNotification(rawDb, {
              userId,
              kind: "devin",
              title: `${bot.name} needs your input`,
              body: `${child.title || child.sessionId}: ${attentionReason ?? "Waiting on human decision"}`,
              actionUrl: `/agents?tab=bots&botId=${encodeURIComponent(bot.id)}`,
              relatedTaskId: matchedTaskId,
              metadata: {
                botId: bot.id,
                devinSessionId: child.sessionId,
                projectId: bot.projectId,
              },
            }).catch(() => undefined);
            notificationsCreated += 1;

            // Create interactive Slack approval card if user has an active Slack link
            await maybeCreateNeedsYouSlackApproval(rawDb, {
              userId,
              bot,
              childSessionId: child.sessionId,
              childTitle: child.title || child.sessionId,
              reason: attentionReason ?? "Waiting for your input",
              relatedTaskId: matchedTaskId,
            }).catch(() => undefined);
          }
        }
      }
    }

    // Recompute Bot counters & status from all tracked children
    const trackedChildren = await db
      .select()
      .from(devinSessions)
      .where(and(eq(devinSessions.userId, userId), eq(devinSessions.botId, bot.id)));

    const needsYouCount = trackedChildren.filter(
      (c) => Boolean(c.needsAttention) || isNeedsAttentionStatus(c.status),
    ).length;
    const activeChildrenCount = trackedChildren.filter((c) => isActiveDevinStatus(c.status)).length;

    const nextStatus: DevinBotRow["status"] =
      bot.status === "paused"
        ? "paused"
        : needsYouCount > 0
          ? "needs_you"
          : activeChildrenCount > 0
            ? "active"
            : "idle";

    const [updatedBot] = await db
      .update(devinBots)
      .set({
        botSessionId: discoveredBotSessionId ?? bot.botSessionId,
        connectionMode: discoveredConnectionMode,
        status: nextStatus,
        needsYouCount,
        activeChildrenCount,
        lastMessage: latestBotMessage,
        lastError: null,
        lastSyncedAt: now,
        updatedAt: now,
      })
      .where(eq(devinBots.id, bot.id))
      .returning();

    if (job) {
      await completeBackgroundJob(
        rawDb,
        job.id,
        `Synced ${syncedChildren} child session(s) · ${needsYouCount} Needs You`,
      ).catch(() => undefined);
    }

    const [serialized] = await serializeDevinBotsWithMeta(rawDb, userId, [updatedBot ?? bot], {
      includeChildren: true,
    });

    return {
      bot: serialized!,
      syncedChildren,
      linkedTasks,
      createdTasks,
      notificationsCreated,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Failed to sync Devin Bot";
    await db
      .update(devinBots)
      .set({
        status: "error",
        lastError: errMsg.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(eq(devinBots.id, bot.id))
      .catch(() => undefined);

    if (job) {
      await failBackgroundJob(rawDb, job.id, errMsg).catch(() => undefined);
    }
    throw err;
  }
}

async function maybeCreateNeedsYouSlackApproval(
  rawDb: D1Database,
  opts: {
    userId: string;
    bot: DevinBotRow;
    childSessionId: string;
    childTitle: string;
    reason: string;
    relatedTaskId: string | null;
  },
): Promise<void> {
  const db = drizzle(rawDb, { schema });
  const [slackLink] = await db
    .select()
    .from(slackUserLinks)
    .where(eq(slackUserLinks.userId, opts.userId))
    .limit(1);

  if (!slackLink) return;

  const now = new Date();
  const [approval] = await db
    .insert(approvalRequests)
    .values({
      requesterUserId: opts.userId,
      approverUserId: opts.userId,
      approverSlackUserId: slackLink.slackUserId,
      projectId: opts.bot.projectId,
      kind: "devin_bot_action",
      status: "pending",
      title: `${opts.bot.name} Needs You: ${opts.childTitle}`,
      summary: opts.reason,
      payloadJson: JSON.stringify({
        action: "needs_you_reply",
        botId: opts.bot.id,
        targetChildSessionId: opts.childSessionId,
        defaultReply: "Approved — please proceed.",
      }),
      slackTeamId: slackLink.slackTeamId,
      slackChannelId: opts.bot.slackChannelId || slackLink.dmChannelId || null,
      relatedTaskId: opts.relatedTaskId,
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  // Best-effort interactive Slack Block Kit approval card if Slack integration is connected
  const slackConn = await loadUserSlackIntegration(rawDb, opts.userId, {
    projectId: opts.bot.projectId,
  });
  const isPrivateDm = !opts.bot.slackChannelId;
  const targetChannel = opts.bot.slackChannelId || slackLink.dmChannelId || slackLink.slackUserId;
  const canDeliverSlack =
    Boolean(slackConn && targetChannel && approval) &&
    (!isPrivateDm || Boolean(slackConn?.clientConfig.token));
  if (canDeliverSlack && slackConn && targetChannel && approval) {
    const blocks = buildApprovalCardBlocks({
      id: approval.id,
      kind: "devin_bot_action",
      status: "pending",
      title: approval.title,
      summary: approval.summary,
      requesterName: opts.bot.name,
      expiresAtIso: approval.expiresAt?.toISOString() ?? null,
    });
    const sent = await sendSlackMessage(slackConn.clientConfig, {
      target: targetChannel,
      text: `*${opts.bot.name}* needs your input on *${opts.childTitle}*: ${opts.reason}`,
      blocks,
    }).catch(() => null);
    if (sent?.ok && sent.ts) {
      await db
        .update(approvalRequests)
        .set({ slackMessageTs: sent.ts, slackChannelId: sent.channel ?? targetChannel })
        .where(eq(approvalRequests.id, approval.id))
        .catch(() => undefined);
    }
  }
}

export async function fetchDevinBotFeed(
  rawDb: D1Database,
  userId: string,
  botId: string,
): Promise<DevinBotFeed> {
  const db = drizzle(rawDb, { schema });
  const [bot] = await db
    .select()
    .from(devinBots)
    .where(and(eq(devinBots.id, botId), eq(devinBots.userId, userId)))
    .limit(1);

  if (!bot) {
    throw new Error(`Devin Bot ${botId} not found`);
  }

  const [serializedBot] = await serializeDevinBotsWithMeta(rawDb, userId, [bot], {
    includeChildren: false,
  });
  const childRows = await db
    .select()
    .from(devinSessions)
    .where(and(eq(devinSessions.userId, userId), eq(devinSessions.botId, bot.id)))
    .orderBy(desc(devinSessions.updatedAt))
    .limit(40);
  const children = childRows.map(serializeDevinSession);

  const usesDevinApi =
    (bot.connectionMode === "devin_v3_session" || bot.connectionMode === "devin_v3_bot_api") &&
    Boolean(bot.botSessionId || bot.externalBotId);

  if (usesDevinApi) {
    const devinConn = await loadDevinBotIntegration(rawDb, userId, bot);
    const { messages, attachments, resolvedSessionId } = await listDevinBotMessages(
      devinConn.clientConfig,
      { externalBotId: bot.externalBotId, botSessionId: bot.botSessionId },
    ).catch(() => ({ messages: [], attachments: [], resolvedSessionId: null }));
    if (resolvedSessionId && !bot.botSessionId) {
      await db
        .update(devinBots)
        .set({ botSessionId: resolvedSessionId, updatedAt: new Date() })
        .where(eq(devinBots.id, bot.id))
        .catch(() => undefined);
    }
    return {
      bot: serializedBot!,
      messages,
      attachments,
      children,
    };
  }

  // Graceful local feed for slack_bridge / webhook modes
  const localMessages: DevinMessage[] = [];
  if (bot.lastMessage) {
    localMessages.push({
      eventId: `local-${bot.updatedAt.getTime()}`,
      source: "user",
      message: bot.lastMessage,
      createdAt: bot.updatedAt.toISOString(),
      username: null,
      origin: bot.connectionMode,
      attachments: [],
    });
  }

  return {
    bot: serializedBot!,
    messages: localMessages,
    attachments: [],
    children,
  };
}

export async function sendMessageToDevinBot(
  rawDb: D1Database,
  userId: string,
  botId: string,
  input: {
    message: string;
    attachmentUrls?: string[];
    targetChildSessionId?: string | null;
    taskId?: string | null;
    sessionTitle?: string | null;
    repos?: readonly string[];
  },
): Promise<{
  ok: true;
  mode: DevinBotRow["connectionMode"];
  detail: string;
  bot: DevinBotItem;
  session: DevinSessionItem | null;
}> {
  const db = drizzle(rawDb, { schema });
  const [bot] = await db
    .select()
    .from(devinBots)
    .where(and(eq(devinBots.id, botId), eq(devinBots.userId, userId)))
    .limit(1);

  if (!bot) {
    throw new Error(`Devin Bot ${botId} not found`);
  }

  const text = input.message.trim();
  const attachmentUrls = (input.attachmentUrls ?? []).map((u) => u.trim()).filter(Boolean);
  if (!text && attachmentUrls.length === 0) {
    throw new Error("Message text or attachment is required.");
  }

  const targetChildId = input.targetChildSessionId?.trim() || null;
  if (targetChildId && targetChildId !== bot.botSessionId) {
    const [ownedChild] = await db
      .select({ id: devinSessions.id })
      .from(devinSessions)
      .where(
        and(
          eq(devinSessions.userId, userId),
          eq(devinSessions.botId, bot.id),
          eq(devinSessions.devinSessionId, targetChildId),
        ),
      )
      .limit(1);
    if (!ownedChild) {
      throw new Error(
        `Child session ${targetChildId} does not belong to bot "${bot.name}" on this board.`,
      );
    }
  }

  let devinClientConfig: DevinClientConfig | null = null;
  let boundDevinIntegrationId: string | null = bot.integrationId ?? null;
  let messageAsUserId: string | undefined;

  const needsDevinCreds =
    Boolean(targetChildId) ||
    bot.connectionMode === "devin_v3_session" ||
    bot.connectionMode === "devin_v3_bot_api";

  if (needsDevinCreds) {
    // Fail-closed credential firewall
    const loaded = await loadDevinBotIntegration(rawDb, userId, bot);
    devinClientConfig = loaded.clientConfig;
    boundDevinIntegrationId = loaded.row.id;

    const [u] = await db
      .select({ email: userTable.email })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1);
    if (u?.email) {
      messageAsUserId =
        (await lookupDevinUserIdByEmail(devinClientConfig, u.email).catch(() => null)) ?? undefined;
    }
  }

  const slackSender =
    bot.connectionMode === "slack_bridge" || bot.slackChannelId?.trim()
      ? async (channelId: string, formattedText: string) => {
          const slackConn = await loadUserSlackIntegration(rawDb, userId, {
            projectId: bot.projectId,
          });
          if (!slackConn) {
            return { ok: false, error: "Slack is not connected for this board." };
          }
          const res = await sendSlackMessage(slackConn.clientConfig, {
            target: channelId,
            text: formattedText,
          });
          return { ok: res.ok, ts: res.ts ?? undefined };
        }
      : undefined;

  const defaultRepos = parseJsonSafe<string[]>(bot.defaultReposJson, []);
  const explicitRepos = (input.repos ?? []).map((r) => r.trim()).filter(Boolean);
  const resolvedRepos = explicitRepos.length > 0 ? explicitRepos : defaultRepos;
  const result = await dispatchMessageToDevinBot(
    devinClientConfig,
    {
      id: bot.id,
      connectionMode: bot.connectionMode,
      externalBotId: bot.externalBotId,
      botSessionId: bot.botSessionId,
      webhookUrl: bot.webhookUrl,
      slackHandle: bot.slackHandle,
      slackChannelId: bot.slackChannelId,
      defaultRepos,
      outcomeGoal: bot.outcomeGoal,
      name: bot.name,
    },
    {
      message: text || "See attached file(s).",
      title: input.sessionTitle?.trim() || undefined,
      repos: resolvedRepos,
      attachmentUrls,
      messageAsUserId,
      targetChildSessionId: input.targetChildSessionId ?? null,
      metadata: {
        botId: bot.id,
        projectId: bot.projectId,
        userId,
        ...(input.taskId ? { taskId: input.taskId } : {}),
      },
    },
    slackSender,
  );

  const now = new Date();
  let nextNeedsYouCount = bot.needsYouCount;
  let nextActiveChildrenCount = bot.activeChildrenCount;
  let linkedSessionRow: typeof devinSessions.$inferSelect | null = null;
  const linkedTaskId = input.taskId?.trim() || null;

  // If Hybrid Bot dispatch spawned a new tracked Devin child session, persist it under this Bot (and task) right away
  if (result.spawnedSession?.sessionId) {
    const sp = result.spawnedSession;
    const [inserted] = await db
      .insert(devinSessions)
      .values({
        userId,
        integrationId: boundDevinIntegrationId,
        projectId: bot.projectId,
        botId: bot.id,
        parentDevinSessionId: bot.botSessionId,
        isBotRoot: false,
        needsAttention: false,
        attentionReason: null,
        acuUsed: sp.acuUsed ?? null,
        taskId: linkedTaskId,
        devinSessionId: sp.sessionId,
        title: input.sessionTitle?.trim() || sp.title || `${bot.name}: ${text.slice(0, 72)}`,
        prompt: text,
        status: sp.status || "working",
        statusDetail: sp.statusDetail,
        url: sp.url,
        reposJson: resolvedRepos.length > 0 ? JSON.stringify(resolvedRepos) : bot.defaultReposJson,
        pullRequestsJson: sp.pullRequests.length > 0 ? JSON.stringify(sp.pullRequests) : null,
        lastMessage: sp.lastMessage ?? text,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
      .catch(() => []);
    linkedSessionRow = inserted ?? null;
    nextActiveChildrenCount = Math.max(nextActiveChildrenCount + 1, 1);
  } else if (linkedTaskId && result.mode === "devin_v3_session" && result.externalMessageId) {
    // Direct message to a persistent Bot Devin session: link it to the delegated task so the Task drawer opens the live chat
    const sid = result.externalMessageId;
    const [existingTaskSession] = await db
      .select()
      .from(devinSessions)
      .where(
        and(
          eq(devinSessions.userId, userId),
          eq(devinSessions.taskId, linkedTaskId),
          eq(devinSessions.devinSessionId, sid),
        ),
      )
      .limit(1);

    if (existingTaskSession) {
      const [updatedRow] = await db
        .update(devinSessions)
        .set({
          botId: bot.id,
          status: "working",
          lastMessage: text,
          updatedAt: now,
        })
        .where(eq(devinSessions.id, existingTaskSession.id))
        .returning()
        .catch(() => []);
      linkedSessionRow = updatedRow ?? existingTaskSession;
    } else {
      const bareId = sid.replace(/^devin-/, "");
      const [inserted] = await db
        .insert(devinSessions)
        .values({
          userId,
          integrationId: boundDevinIntegrationId,
          projectId: bot.projectId,
          botId: bot.id,
          parentDevinSessionId: bot.botSessionId,
          isBotRoot: false,
          needsAttention: false,
          attentionReason: null,
          acuUsed: null,
          taskId: linkedTaskId,
          devinSessionId: sid,
          title: input.sessionTitle?.trim() || `${bot.name}: ${text.slice(0, 72)}`,
          prompt: text,
          status: "working",
          statusDetail: `Delegated to ${bot.name}`,
          url: `https://app.devin.ai/sessions/${bareId}`,
          reposJson:
            resolvedRepos.length > 0 ? JSON.stringify(resolvedRepos) : bot.defaultReposJson,
          pullRequestsJson: null,
          lastMessage: text,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .catch(() => []);
      linkedSessionRow = inserted ?? null;
    }
  }

  // If user replied directly to a waiting child session, clear its attention flag
  if (input.targetChildSessionId?.trim()) {
    await db
      .update(devinSessions)
      .set({
        needsAttention: false,
        attentionReason: null,
        status: "working",
        lastMessage: text,
        updatedAt: now,
      })
      .where(
        and(
          eq(devinSessions.userId, userId),
          eq(devinSessions.botId, bot.id),
          eq(devinSessions.devinSessionId, input.targetChildSessionId.trim()),
        ),
      );

    const remainingAttention = await db
      .select({ id: devinSessions.id })
      .from(devinSessions)
      .where(
        and(
          eq(devinSessions.userId, userId),
          eq(devinSessions.botId, bot.id),
          eq(devinSessions.needsAttention, true),
        ),
      );
    nextNeedsYouCount = remainingAttention.length;
  }

  const [updatedBot] = await db
    .update(devinBots)
    .set({
      lastMessage: text || "Sent attachment(s)",
      lastError: null,
      needsYouCount: nextNeedsYouCount,
      activeChildrenCount: nextActiveChildrenCount,
      status: bot.status === "paused" ? "paused" : nextNeedsYouCount > 0 ? "needs_you" : "active",
      updatedAt: now,
    })
    .where(eq(devinBots.id, bot.id))
    .returning();

  const [serialized] = await serializeDevinBotsWithMeta(rawDb, userId, [updatedBot ?? bot], {
    includeChildren: false,
  });

  return {
    ok: true,
    mode: result.mode,
    detail: result.detail,
    bot: serialized!,
    session: linkedSessionRow ? serializeDevinSession(linkedSessionRow) : null,
  };
}

export async function delegateTaskToDevinBot(
  rawDb: D1Database,
  userId: string,
  botId: string,
  input: {
    taskId: string;
    extraInstructions?: string;
    repos?: readonly string[];
    includeTaskContext?: boolean;
    bypassApproval?: boolean;
    forceRequireApproval?: boolean;
    confirmCrossBoardMove?: boolean;
  },
): Promise<{
  ok: true;
  status: "dispatched" | "approval_pending";
  detail: string;
  approvalId: string | null;
  bot: DevinBotItem;
  session: DevinSessionItem | null;
}> {
  const db = drizzle(rawDb, { schema });
  const [[bot], [task]] = await Promise.all([
    db
      .select()
      .from(devinBots)
      .where(and(eq(devinBots.id, botId), eq(devinBots.userId, userId)))
      .limit(1),
    db
      .select()
      .from(externalTasks)
      .where(and(eq(externalTasks.id, input.taskId), eq(externalTasks.userId, userId)))
      .limit(1),
  ]);

  if (!bot) throw new Error(`Devin Bot ${botId} not found`);
  if (!task) throw new Error(`Task ${input.taskId} not found`);

  // Enforce board-match isolation
  if (task.projectId && task.projectId !== bot.projectId) {
    if (!input.confirmCrossBoardMove) {
      throw new Error(
        `Cross-board delegation blocked: task "${task.title}" belongs to another Project Board. Move the task to this Bot's board first or confirm the cross-board move.`,
      );
    }
    await db
      .update(externalTasks)
      .set({ projectId: bot.projectId, updatedAt: new Date() })
      .where(eq(externalTasks.id, task.id));
  } else if (!task.projectId) {
    await db
      .update(externalTasks)
      .set({ projectId: bot.projectId, updatedAt: new Date() })
      .where(eq(externalTasks.id, task.id));
  }

  const [projRows, bindingRows, prRows, commentRows] = await Promise.all([
    db
      .select()
      .from(projects)
      .where(and(eq(projects.id, bot.projectId), eq(projects.userId, userId)))
      .limit(1),
    db
      .select()
      .from(projectIntegrations)
      .where(
        and(
          eq(projectIntegrations.projectId, bot.projectId),
          eq(projectIntegrations.userId, userId),
          eq(projectIntegrations.role, "devin"),
        ),
      )
      .limit(1),
    input.includeTaskContext !== false
      ? db
          .select({
            title: externalTasks.title,
            status: externalTasks.status,
            url: externalTasks.url,
          })
          .from(taskPrLinks)
          .innerJoin(externalTasks, eq(taskPrLinks.prTaskId, externalTasks.id))
          .where(eq(taskPrLinks.taskId, task.id))
          .limit(10)
      : Promise.resolve([]),
    input.includeTaskContext !== false
      ? db
          .select()
          .from(taskComments)
          .where(eq(taskComments.taskId, task.id))
          .orderBy(desc(taskComments.createdAt))
          .limit(8)
      : Promise.resolve([]),
  ]);

  const project = projRows[0];
  const devinCfg = parseProjectDevinConfig(bindingRows[0]?.devinConfigJson);

  const sections: string[] = [
    `Please work on the following TrackerDo Kanban task for project **${project?.name ?? "Project"}**:`,
    `Task: [${task.externalId}] ${task.title}`,
    `Source: ${task.provider.toUpperCase()} | Status: ${task.status}${task.url ? `\nURL: ${task.url}` : ""}`,
  ];

  if (bot.outcomeGoal.trim()) {
    sections.push(`Bot Outcome Goal:\n${bot.outcomeGoal.trim()}`);
  }
  if (project?.aiBrief?.trim()) {
    sections.push(`Project Context Brief:\n${project.aiBrief.trim()}`);
  }
  if (devinCfg.promptContext?.trim()) {
    sections.push(`Board Devin Guidelines:\n${devinCfg.promptContext.trim()}`);
  }
  if (input.includeTaskContext !== false && task.description?.trim()) {
    sections.push(`Task Description:\n${task.description.trim()}`);
  }
  if (prRows.length > 0) {
    sections.push(
      `Linked Pull Requests:\n${prRows.map((p) => `- [${p.status}] ${p.title}${p.url ? ` (${p.url})` : ""}`).join("\n")}`,
    );
  }
  if (commentRows.length > 0) {
    sections.push(
      `Personal Notes & Comments:\n${commentRows.map((c) => `- ${(c.contentText || c.contentMarkdown).trim().slice(0, 400)}`).join("\n")}`,
    );
  }
  if (input.extraInstructions?.trim()) {
    sections.push(`Additional Instructions:\n${input.extraInstructions.trim()}`);
  }

  const prompt = sections.join("\n\n");

  // Optional human-in-the-loop Slack approval gate
  if ((bot.requireSlackApproval || input.forceRequireApproval) && !input.bypassApproval) {
    const now = new Date();
    const [slackLink] = await db
      .select()
      .from(slackUserLinks)
      .where(eq(slackUserLinks.userId, userId))
      .limit(1);

    const targetChannel =
      bot.slackChannelId || slackLink?.dmChannelId || slackLink?.slackUserId || null;
    const [approval] = await db
      .insert(approvalRequests)
      .values({
        requesterUserId: userId,
        approverUserId: userId,
        approverSlackUserId: slackLink?.slackUserId ?? null,
        projectId: bot.projectId,
        kind: "devin_bot_action",
        status: "pending",
        title: `Delegate "${task.title}" to ${bot.name}`,
        summary: `Board: ${project?.name ?? bot.projectId} · Bot: ${bot.name} (${bot.kind})`,
        payloadJson: JSON.stringify({
          action: "delegate_task",
          botId: bot.id,
          taskId: task.id,
          message: prompt,
        }),
        slackTeamId: slackLink?.slackTeamId ?? null,
        slackChannelId: targetChannel,
        relatedTaskId: task.id,
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (approval) {
      await createInAppNotification(rawDb, {
        userId,
        kind: "devin",
        title: `Approval needed: ${bot.name}`,
        body: `Approve delegating "${task.title}" to ${bot.name}.`,
        actionUrl: `/agents?tab=bots&botId=${encodeURIComponent(bot.id)}`,
        relatedTaskId: task.id,
        metadata: { botId: bot.id, approvalId: approval.id, projectId: bot.projectId },
      }).catch(() => undefined);

      const slackConn = await loadUserSlackIntegration(rawDb, userId, {
        projectId: bot.projectId,
      });
      const isPrivateDm = !bot.slackChannelId;
      const canDeliverSlack =
        Boolean(slackConn && targetChannel) &&
        (!isPrivateDm || Boolean(slackConn?.clientConfig.token));
      if (canDeliverSlack && slackConn && targetChannel) {
        const blocks = buildApprovalCardBlocks({
          id: approval.id,
          kind: "devin_bot_action",
          status: "pending",
          title: approval.title,
          summary: approval.summary,
          requesterName: project?.name ?? "TrackerDo",
          expiresAtIso: approval.expiresAt?.toISOString() ?? null,
        });
        const sent = await sendSlackMessage(slackConn.clientConfig, {
          target: targetChannel,
          text: `Approval needed to delegate "${task.title}" to ${bot.name}.`,
          blocks,
        }).catch(() => null);
        if (sent?.ok && sent.ts) {
          await db
            .update(approvalRequests)
            .set({ slackMessageTs: sent.ts, slackChannelId: sent.channel ?? targetChannel })
            .where(eq(approvalRequests.id, approval.id))
            .catch(() => undefined);
        }
      }
    }

    const [serializedBot] = await serializeDevinBotsWithMeta(rawDb, userId, [bot]);
    return {
      ok: true,
      status: "approval_pending",
      detail: `Queued Slack/in-app approval before delegating "${task.title}" to ${bot.name}.`,
      approvalId: approval?.id ?? null,
      bot: serializedBot!,
      session: null,
    };
  }

  const sessionTitle = `[${task.externalId}] ${task.title}`.slice(0, 140);
  const dispatched = await sendMessageToDevinBot(rawDb, userId, bot.id, {
    message: prompt,
    taskId: task.id,
    sessionTitle,
    repos: input.repos,
  });

  return {
    ok: true,
    status: "dispatched",
    detail: `Delegated "${task.title}" to ${bot.name}: ${dispatched.detail}`,
    approvalId: null,
    bot: dispatched.bot,
    session: dispatched.session,
  };
}

/**
 * 15-minute Cron worker: polls up to 15 active Devin Bots ordered by `last_synced_at ASC`.
 */
export async function syncActiveDevinBotsCron(
  rawDb: D1Database,
): Promise<{ checked: number; synced: number; failed: number }> {
  const db = drizzle(rawDb, { schema });
  const rows = await db
    .select()
    .from(devinBots)
    .where(ne(devinBots.status, "paused"))
    .orderBy(asc(devinBots.lastSyncedAt))
    .limit(15);

  let synced = 0;
  let failed = 0;
  for (const bot of rows) {
    try {
      await syncDevinBot(rawDb, bot.userId, bot.id);
      synced += 1;
    } catch {
      failed += 1;
    }
  }
  return { checked: rows.length, synced, failed };
}
