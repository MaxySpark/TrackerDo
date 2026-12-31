import {
  BadRequestError,
  CurrentUser,
  type ExternalTask,
  type GitHubPrSummary,
  InternalServerError,
  type LinkedTaskRelation,
  type MergedTaskSource,
  NotFoundError,
  type ProviderResourceOption,
  type SyncFailureItem,
  type TaskLinkRelation,
  type TaskPriority,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import {
  chunkRowsForD1,
  DbService,
  devinSessions,
  type ExternalTaskRow,
  externalTasks,
  type IntegrationRow,
  integrations,
  notifications,
  projectIntegrations,
  projects,
  taskComments,
  taskLinks,
  taskPrLinks,
  worklogs,
  worklogTaskLinks,
} from "@trackerdo/db";
import { matchPrsForTask, matchTasksAgainstWorklog } from "@trackerdo/domain";
import {
  assertSafeExternalUrl,
  buildAuthorizationHeader,
  type DiscoveredMcpTool,
  discoverMcpOAuth,
  discoverMcpTools,
  discoverT3CodeWorkspace,
  fetchGitHubPrByUrl,
  fetchGitHubPullRequestsAndIssues,
  fetchGitHubRepositories,
  fetchGitHubViewerLogin,
  fetchGoogleTaskLists,
  fetchJiraBoardsAndProjects,
  fetchSpotifyOEmbed,
  fetchSpotifyProfile,
  generatePkcePair,
  getRequiredMcpToolArgs,
  isLocalApiOrigin,
  isReadOnlyMcpTool,
  listSlackTargets,
  MCP_AI_SYNC_TOOL,
  MCP_BRAIN_ONLY_TOOL,
  type McpSyncPlan,
  normalizeT3CodeEndpointUrl,
  parseSpotifyLink,
  parseStoredCredentials,
  refreshOAuthIfNeeded,
  registerDynamicOAuthClient,
  resolveIncrementalSince,
  resolveTaskSourceDate,
  resolveValidMcpTool,
  serializeMcpAuthHeader,
  toGitHubPrSummary,
  verifyDevinCredentials,
  verifySlackCredentials,
  verifyT3CodeCredentials,
} from "@trackerdo/integrations";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { findSimilarTaskPairs, findSimilarTasksForTask } from "../ai-engine.js";
import {
  completeBackgroundJob,
  createBackgroundJob,
  failBackgroundJob,
  updateBackgroundJob,
} from "../background-jobs.js";
import { encryptCredential, getEncryptionSecret } from "../crypto.js";
import { AppEnv } from "../env.js";
import {
  autoLinkGitHubPrsToCreatedWorklog,
  autoMergeSyncedPrsWithDevinTasks,
  createInAppNotification,
  extractSlackClientConfig,
  extractSlackConnectionMeta,
  isReconnectRequiredError,
  mergeConfigJsonError,
  mergePrRowIntoParentTask,
  mergeTaskMetadataPreservingUserFlags,
  parseJsonSafe,
  pruneNonAuthoredGitHubPrs,
  recordIntegrationSyncError,
  recordTaskWorklogUnlinkSuppression,
} from "../integration-helpers.js";
import { importMeetingTasksFromMcp } from "../mcp-meeting-importer.js";
import { generateMcpSyncPlan } from "../mcp-sync-planner.js";
import {
  type McpOAuthPendingState,
  mcpOAuthStateKey,
  resolveOAuthClientMetadataUrl,
} from "../oauth-integrations.js";
import { ensureUserDefaultProject, inferBindingRoleFromProvider } from "../project-helpers.js";
import { isValidDateIso } from "../utils.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

function invertTaskRelation(relation: TaskLinkRelation): TaskLinkRelation {
  switch (relation) {
    case "blocks":
      return "blocked_by";
    case "blocked_by":
      return "blocks";
    case "parent_of":
      return "child_of";
    case "child_of":
      return "parent_of";
    case "duplicates":
      return "duplicates";
    case "relates_to":
      return "relates_to";
  }
}

function parseMergedSources(raw: string | null | undefined): MergedTaskSource[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: MergedTaskSource[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const provider = rec.provider;
      if (
        provider !== "jira" &&
        provider !== "github" &&
        provider !== "gtasks" &&
        provider !== "mcp" &&
        provider !== "devin" &&
        provider !== "slack" &&
        provider !== "spotify"
      ) {
        continue;
      }
      if (typeof rec.externalId !== "string" || typeof rec.title !== "string") continue;
      out.push({
        provider,
        externalId: rec.externalId,
        title: rec.title,
        url: typeof rec.url === "string" ? rec.url : null,
        status: typeof rec.status === "string" ? rec.status : null,
        mcpServerName: typeof rec.mcpServerName === "string" ? rec.mcpServerName : null,
        mergedAt: typeof rec.mergedAt === "string" ? rec.mergedAt : new Date().toISOString(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseMetadataRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function normalizePriorityString(raw: unknown): TaskPriority | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (s === "urgent" || s === "highest" || s === "critical" || s === "blocker" || s === "p0") {
    return "urgent";
  }
  if (s === "high" || s === "major" || s === "p1") return "high";
  if (s === "medium" || s === "normal" || s === "moderate" || s === "p2") return "medium";
  if (s === "low" || s === "lowest" || s === "minor" || s === "trivial" || s === "p3") {
    return "low";
  }
  return null;
}

function resolveEffectivePriority(row: ExternalTaskRow): TaskPriority | null {
  if (row.priority) return row.priority;
  const meta = parseMetadataRecord(row.metadataJson);
  return normalizePriorityString(meta.priority);
}

function resolveEffectiveDueDate(row: ExternalTaskRow): string | null {
  if (row.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(row.dueDate)) return row.dueDate;
  const meta = parseMetadataRecord(row.metadataJson);
  const raw =
    typeof meta.dueDate === "string"
      ? meta.dueDate
      : typeof meta.due === "string"
        ? meta.due
        : null;
  if (!raw) return null;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw.trim());
  return match?.[1] ?? null;
}

function extractMetadataDetails(raw: string | null | undefined): string | null {
  const meta = parseMetadataRecord(raw);
  const details =
    typeof meta.details === "string"
      ? meta.details.trim()
      : typeof meta.description === "string"
        ? meta.description.trim()
        : "";
  return details || null;
}

async function fetchTasksByIdsChunked(
  db: Parameters<Parameters<DbService["Service"]["use"]>[0]>[0],
  userId: string,
  ids: string[],
): Promise<Map<string, ExternalTaskRow>> {
  const map = new Map<string, ExternalTaskRow>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return map;
  // Respect D1's 100 bound-parameter limit (1 param for userId + up to 80 IDs per batch)
  for (let i = 0; i < unique.length; i += 80) {
    const slice = unique.slice(i, i + 80);
    const rows = await db
      .select()
      .from(externalTasks)
      .where(and(eq(externalTasks.userId, userId), inArray(externalTasks.id, slice)));
    for (const r of rows) {
      map.set(r.id, r);
    }
  }
  return map;
}

async function hydrateSingleTask(
  db: Parameters<Parameters<DbService["Service"]["use"]>[0]>[0],
  userId: string,
  row: ExternalTaskRow,
): Promise<ExternalTask> {
  const [linkRows, prLinkRows, commentRows, relatedLinkRows] = await Promise.all([
    db
      .select({ date: worklogs.date })
      .from(worklogTaskLinks)
      .innerJoin(worklogs, eq(worklogTaskLinks.worklogId, worklogs.id))
      .where(and(eq(worklogs.userId, userId), eq(worklogTaskLinks.taskId, row.id)))
      .orderBy(desc(worklogs.date)),
    db
      .select({
        prTaskId: taskPrLinks.prTaskId,
        linkSource: taskPrLinks.linkSource,
      })
      .from(taskPrLinks)
      .where(and(eq(taskPrLinks.userId, userId), eq(taskPrLinks.taskId, row.id))),
    db
      .select({ id: taskComments.id })
      .from(taskComments)
      .where(and(eq(taskComments.userId, userId), eq(taskComments.taskId, row.id))),
    db
      .select()
      .from(taskLinks)
      .where(
        and(
          eq(taskLinks.userId, userId),
          or(eq(taskLinks.sourceTaskId, row.id), eq(taskLinks.targetTaskId, row.id)),
        ),
      )
      .orderBy(desc(taskLinks.createdAt)),
  ]);

  const refIds = [
    ...prLinkRows.map((l) => l.prTaskId),
    ...relatedLinkRows.map((l) => (l.sourceTaskId === row.id ? l.targetTaskId : l.sourceTaskId)),
  ];
  const refMap = await fetchTasksByIdsChunked(db, userId, refIds);

  const linkedPrs: GitHubPrSummary[] = [];
  for (const link of prLinkRows) {
    const prRow = refMap.get(link.prTaskId);
    if (!prRow) continue;
    const summary = toGitHubPrSummary(prRow, link.linkSource);
    if (summary) linkedPrs.push(summary);
  }

  const linkedTasks: LinkedTaskRelation[] = [];
  const seenRelated = new Set<string>();
  for (const link of relatedLinkRows) {
    const isSource = link.sourceTaskId === row.id;
    const otherId = isSource ? link.targetTaskId : link.sourceTaskId;
    if (seenRelated.has(otherId)) continue;
    const otherRow = refMap.get(otherId);
    if (!otherRow) continue;
    seenRelated.add(otherId);
    linkedTasks.push({
      linkId: link.id,
      taskId: otherRow.id,
      provider: otherRow.provider,
      externalId: otherRow.externalId,
      title: otherRow.title,
      status: otherRow.status,
      url: otherRow.url,
      mcpServerName: otherRow.mcpServerName,
      metadataJson: otherRow.metadataJson,
      relation: isSource ? link.relation : invertTaskRelation(link.relation),
      createdAt: link.createdAt.toISOString(),
    });
  }

  let projectMeta: { name: string; color: string; slug: string } | null = null;
  if (row.projectId) {
    const [p] = await db
      .select({ name: projects.name, color: projects.color, slug: projects.slug })
      .from(projects)
      .where(and(eq(projects.id, row.projectId), eq(projects.userId, userId)))
      .limit(1);
    projectMeta = p ?? null;
  }

  return {
    id: row.id,
    provider: row.provider,
    externalId: row.externalId,
    title: row.title,
    status: row.status,
    url: row.url,
    projectId: row.projectId ?? null,
    projectName: projectMeta?.name ?? null,
    projectColor: projectMeta?.color ?? null,
    projectSlug: projectMeta?.slug ?? null,
    description: row.description ?? null,
    priority: resolveEffectivePriority(row),
    dueDate: resolveEffectiveDueDate(row),
    mergedSources: parseMergedSources(row.mergedSourcesJson),
    linkedTasks,
    metadataJson: row.metadataJson,
    mcpServerName: row.mcpServerName,
    sourceDate: resolveTaskSourceDate(row),
    syncedAt: row.syncedAt.toISOString(),
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
    linkedDates: Array.from(new Set(linkRows.map((l) => l.date))),
    linkedPrs,
    commentCount: commentRows.length,
  };
}

export const TaskHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "tasks",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      list: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* dbService
          .use(async (db) => {
            await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const conditions = [eq(externalTasks.userId, user.id)];
            if (query.provider) {
              conditions.push(eq(externalTasks.provider, query.provider));
            }
            if (query.archived === "only") {
              conditions.push(isNotNull(externalTasks.archivedAt));
            } else if (query.archived !== "all") {
              conditions.push(isNull(externalTasks.archivedAt));
            }
            const projectFilter = query.projectId?.trim();
            if (projectFilter && projectFilter !== "all" && projectFilter !== "inbox") {
              conditions.push(eq(externalTasks.projectId, projectFilter));
            }
            const [rows, linkRows, prLinkRows, commentRows, relatedLinkRows, projRows] =
              await Promise.all([
                db
                  .select()
                  .from(externalTasks)
                  .where(and(...conditions))
                  .orderBy(desc(externalTasks.updatedAt))
                  .limit(300),
                db
                  .select({
                    taskId: worklogTaskLinks.taskId,
                    date: worklogs.date,
                  })
                  .from(worklogTaskLinks)
                  .innerJoin(worklogs, eq(worklogTaskLinks.worklogId, worklogs.id))
                  .where(eq(worklogs.userId, user.id))
                  .orderBy(desc(worklogs.date)),
                db
                  .select({
                    taskId: taskPrLinks.taskId,
                    prTaskId: taskPrLinks.prTaskId,
                    linkSource: taskPrLinks.linkSource,
                  })
                  .from(taskPrLinks)
                  .where(eq(taskPrLinks.userId, user.id)),
                db
                  .select({
                    taskId: taskComments.taskId,
                  })
                  .from(taskComments)
                  .where(eq(taskComments.userId, user.id)),
                db
                  .select()
                  .from(taskLinks)
                  .where(eq(taskLinks.userId, user.id))
                  .orderBy(desc(taskLinks.createdAt)),
                db
                  .select({
                    id: projects.id,
                    name: projects.name,
                    color: projects.color,
                    slug: projects.slug,
                  })
                  .from(projects)
                  .where(eq(projects.userId, user.id)),
              ]);

            const projById = new Map(projRows.map((p) => [p.id, p]));

            const commentCountByTask = new Map<string, number>();
            for (const c of commentRows) {
              commentCountByTask.set(c.taskId, (commentCountByTask.get(c.taskId) ?? 0) + 1);
            }

            const taskById = new Map<string, ExternalTaskRow>(rows.map((r) => [r.id, r]));
            const missingRefIds: string[] = [];
            for (const l of prLinkRows) {
              if (!taskById.has(l.prTaskId)) missingRefIds.push(l.prTaskId);
            }
            for (const l of relatedLinkRows) {
              if (!taskById.has(l.sourceTaskId)) missingRefIds.push(l.sourceTaskId);
              if (!taskById.has(l.targetTaskId)) missingRefIds.push(l.targetTaskId);
            }
            if (missingRefIds.length > 0) {
              const fetched = await fetchTasksByIdsChunked(db, user.id, missingRefIds);
              for (const [id, r] of fetched) {
                taskById.set(id, r);
              }
            }

            const linkedDatesByTask = new Map<string, string[]>();
            for (const link of linkRows) {
              const existing = linkedDatesByTask.get(link.taskId);
              if (existing) {
                if (!existing.includes(link.date)) existing.push(link.date);
              } else {
                linkedDatesByTask.set(link.taskId, [link.date]);
              }
            }

            const linkedPrsByTask = new Map<string, GitHubPrSummary[]>();
            for (const link of prLinkRows) {
              const prRow = taskById.get(link.prTaskId);
              if (!prRow) continue;
              const summary = toGitHubPrSummary(prRow, link.linkSource);
              if (!summary) continue;
              const existing = linkedPrsByTask.get(link.taskId);
              if (existing) {
                existing.push(summary);
              } else {
                linkedPrsByTask.set(link.taskId, [summary]);
              }
            }

            const linkedTasksByTask = new Map<string, LinkedTaskRelation[]>();
            const pushRelation = (
              ownerId: string,
              other: ExternalTaskRow,
              link: typeof taskLinks.$inferSelect,
              relation: TaskLinkRelation,
            ) => {
              const list = linkedTasksByTask.get(ownerId) ?? [];
              if (list.some((item) => item.taskId === other.id)) return;
              list.push({
                linkId: link.id,
                taskId: other.id,
                provider: other.provider,
                externalId: other.externalId,
                title: other.title,
                status: other.status,
                url: other.url,
                mcpServerName: other.mcpServerName,
                metadataJson: other.metadataJson,
                relation,
                createdAt: link.createdAt.toISOString(),
              });
              linkedTasksByTask.set(ownerId, list);
            };
            for (const link of relatedLinkRows) {
              const srcRow = taskById.get(link.sourceTaskId);
              const tgtRow = taskById.get(link.targetTaskId);
              if (!srcRow || !tgtRow) continue;
              pushRelation(srcRow.id, tgtRow, link, link.relation);
              pushRelation(tgtRow.id, srcRow, link, invertTaskRelation(link.relation));
            }

            // Hide GitHub PR rows that are already attached/merged into an active parent task
            // (so Devin-opened PRs and linked PRs render inside their parent task without creating duplicate cards)
            const absorbedPrTaskIds = new Set<string>();
            for (const link of prLinkRows) {
              if (link.taskId === link.prTaskId) continue;
              const parentRow = taskById.get(link.taskId);
              const prRow = taskById.get(link.prTaskId);
              if (!parentRow || parentRow.archivedAt || !prRow) continue;
              if (prRow.provider === "github") {
                const prMeta = parseJsonSafe<Record<string, unknown>>(prRow.metadataJson, {});
                const isPr =
                  prMeta.kind === "github_pr" ||
                  prMeta.isPr === true ||
                  prMeta.isPullRequest === true ||
                  Boolean(prRow.url && /\/pull\/\d+/i.test(prRow.url));
                if (isPr) {
                  absorbedPrTaskIds.add(link.prTaskId);
                }
              }
            }
            for (const row of rows) {
              if (row.provider !== "github") continue;
              const meta = parseJsonSafe<Record<string, unknown>>(row.metadataJson, {});
              const mergedInto =
                typeof meta.mergedIntoTaskId === "string" ? meta.mergedIntoTaskId.trim() : "";
              if (mergedInto && mergedInto !== row.id) {
                const parentRow = taskById.get(mergedInto);
                if (parentRow && !parentRow.archivedAt) {
                  absorbedPrTaskIds.add(row.id);
                }
              }
            }

            const visibleRows =
              query.provider === "github"
                ? rows
                : rows.filter((row) => !absorbedPrTaskIds.has(row.id));

            const items: ExternalTask[] = visibleRows.map((row) => {
              const proj = row.projectId ? projById.get(row.projectId) : null;
              return {
                id: row.id,
                provider: row.provider,
                externalId: row.externalId,
                title: row.title,
                status: row.status,
                url: row.url,
                projectId: row.projectId ?? null,
                projectName: proj?.name ?? null,
                projectColor: proj?.color ?? null,
                projectSlug: proj?.slug ?? null,
                description: row.description ?? null,
                priority: resolveEffectivePriority(row),
                dueDate: resolveEffectiveDueDate(row),
                mergedSources: parseMergedSources(row.mergedSourcesJson),
                linkedTasks: linkedTasksByTask.get(row.id) ?? [],
                metadataJson: row.metadataJson,
                mcpServerName: row.mcpServerName,
                sourceDate: resolveTaskSourceDate(row),
                syncedAt: row.syncedAt.toISOString(),
                archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
                updatedAt: row.updatedAt.toISOString(),
                linkedDates: linkedDatesByTask.get(row.id) ?? [],
                linkedPrs: linkedPrsByTask.get(row.id) ?? [],
                commentCount: commentCountByTask.get(row.id) ?? 0,
              };
            });

            // Sort newest-first strictly by sourceDate (never by syncedAt / pull time).
            // Tasks without a sourceDate appear after dated tasks in deterministic order.
            items.sort((a, b) => {
              const aMs = a.sourceDate ? Date.parse(a.sourceDate) || 0 : 0;
              const bMs = b.sourceDate ? Date.parse(b.sourceDate) || 0 : 0;
              if (bMs !== aMs) return bMs - aMs;
              return a.externalId.localeCompare(b.externalId);
            });

            return items;
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      create: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const title = payload.title.trim();
        if (!title) {
          return yield* new BadRequestError({ message: "Task title is required." });
        }
        const url = payload.url?.trim() || null;
        if (url && !/^https?:\/\//i.test(url)) {
          return yield* new BadRequestError({
            message: "Task URL must start with http:// or https://",
          });
        }
        const description = payload.description?.trim() || null;
        const dueDate = payload.dueDate?.trim() || null;
        if (dueDate && !isValidDateIso(dueDate)) {
          return yield* new BadRequestError({
            message: "Due date must be formatted as YYYY-MM-DD.",
          });
        }
        const priority = payload.priority ?? null;
        const status = payload.status ?? "todo";
        const provider = payload.provider ?? "gtasks";
        const externalId = `TASK-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

        return yield* dbService
          .use(async (db) => {
            const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
            let targetProj = defaultProj;
            if (payload.projectId && payload.projectId !== "all" && payload.projectId !== "inbox") {
              const [foundProj] = await db
                .select()
                .from(projects)
                .where(and(eq(projects.id, payload.projectId), eq(projects.userId, user.id)))
                .limit(1);
              if (foundProj) targetProj = foundProj;
            }
            const now = new Date();
            const createdIso = now.toISOString();
            const [created] = await db
              .insert(externalTasks)
              .values({
                userId: user.id,
                integrationId: null,
                projectId: targetProj.id,
                provider,
                externalId,
                title,
                status,
                url,
                description,
                priority,
                dueDate,
                mergedSourcesJson: null,
                metadataJson: JSON.stringify({
                  kind: "personal",
                  createdAt: createdIso,
                  sourceDate: createdIso,
                }),
                mcpServerName: null,
                syncedAt: now,
                updatedAt: now,
              })
              .returning();

            if (!created) throw new Error("Failed to create task");

            return {
              id: created.id,
              provider: created.provider,
              externalId: created.externalId,
              title: created.title,
              status: created.status,
              url: created.url,
              projectId: created.projectId ?? null,
              projectName: created.projectId ? targetProj.name : null,
              projectColor: created.projectId ? targetProj.color : null,
              projectSlug: created.projectId ? targetProj.slug : null,
              description: created.description ?? null,
              priority: created.priority ?? null,
              dueDate: created.dueDate ?? null,
              mergedSources: [],
              linkedTasks: [],
              metadataJson: created.metadataJson,
              mcpServerName: created.mcpServerName,
              sourceDate: createdIso,
              syncedAt: created.syncedAt.toISOString(),
              archivedAt: null,
              updatedAt: created.updatedAt.toISOString(),
              linkedDates: [],
              linkedPrs: [],
              commentCount: 0,
            };
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      update: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        if (payload.title !== undefined && !payload.title.trim()) {
          return yield* new BadRequestError({ message: "Task title cannot be empty." });
        }
        if (payload.url !== undefined && payload.url !== null) {
          const trimmedUrl = payload.url.trim();
          if (trimmedUrl && !/^https?:\/\//i.test(trimmedUrl)) {
            return yield* new BadRequestError({
              message: "Task URL must start with http:// or https://",
            });
          }
        }
        if (payload.dueDate !== undefined && payload.dueDate !== null) {
          const trimmedDue = payload.dueDate.trim();
          if (trimmedDue && !isValidDateIso(trimmedDue)) {
            return yield* new BadRequestError({
              message: "Due date must be formatted as YYYY-MM-DD.",
            });
          }
        }

        const updated = yield* dbService
          .use(async (db) => {
            const [existing] = await db
              .select()
              .from(externalTasks)
              .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
              .limit(1);
            if (!existing) return null;

            const updates: Partial<typeof externalTasks.$inferInsert> = {
              updatedAt: new Date(),
            };
            if (payload.title !== undefined) {
              updates.title = payload.title.trim();
            }
            if (payload.status !== undefined) {
              updates.status = payload.status;
            }
            if (payload.url !== undefined) {
              updates.url = payload.url?.trim() || null;
            }
            if (payload.description !== undefined) {
              updates.description = payload.description?.trim() || null;
            }
            if (payload.priority !== undefined) {
              updates.priority = payload.priority;
            }
            if (payload.dueDate !== undefined) {
              updates.dueDate = payload.dueDate?.trim() || null;
            }
            if (payload.archived !== undefined) {
              updates.archivedAt = payload.archived ? new Date() : null;
            }
            if (payload.projectId !== undefined) {
              if (payload.projectId?.trim()) {
                updates.projectId = payload.projectId.trim();
              } else {
                const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
                updates.projectId = defaultProj.id;
              }
            }

            const [row] = await db
              .update(externalTasks)
              .set(updates)
              .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
              .returning();
            if (!row) return null;
            return hydrateSingleTask(db, user.id, row);
          })
          .pipe(Effect.mapError(toInternalError));

        if (!updated) {
          return yield* new NotFoundError({ message: `Task ${params.taskId} not found` });
        }
        return updated;
      }),

      updateStatus: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const updated = yield* dbService
          .use(async (db) => {
            const now = new Date();
            const [row] = await db
              .update(externalTasks)
              .set({ status: payload.status, updatedAt: now })
              .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
              .returning();
            if (!row) return null;
            return hydrateSingleTask(db, user.id, row);
          })
          .pipe(Effect.mapError(toInternalError));

        if (!updated) {
          return yield* new NotFoundError({ message: `Task ${params.taskId} not found` });
        }
        return updated;
      }),

      remove: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const deleted = yield* dbService
          .use(async (db) => {
            const rows = await db
              .delete(externalTasks)
              .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
              .returning({ id: externalTasks.id });
            return rows.length > 0;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!deleted) {
          return yield* new NotFoundError({ message: `Task ${params.taskId} not found` });
        }
        return { ok: true };
      }),

      linkTask: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const targetTaskId = payload.targetTaskId.trim();
        if (!targetTaskId) {
          return yield* new BadRequestError({ message: "targetTaskId is required." });
        }
        if (targetTaskId === params.taskId) {
          return yield* new BadRequestError({ message: "Cannot link a task to itself." });
        }
        const relation: TaskLinkRelation = payload.relation ?? "relates_to";

        const result = yield* dbService
          .use(async (db) => {
            const [sourceRow, targetRow] = await Promise.all([
              db
                .select()
                .from(externalTasks)
                .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
                .limit(1)
                .then((r) => r[0] ?? null),
              db
                .select()
                .from(externalTasks)
                .where(and(eq(externalTasks.id, targetTaskId), eq(externalTasks.userId, user.id)))
                .limit(1)
                .then((r) => r[0] ?? null),
            ]);
            if (!sourceRow) return { kind: "missing_source" as const };
            if (!targetRow) return { kind: "missing_target" as const };

            const [existing] = await db
              .select()
              .from(taskLinks)
              .where(
                and(
                  eq(taskLinks.userId, user.id),
                  or(
                    and(
                      eq(taskLinks.sourceTaskId, sourceRow.id),
                      eq(taskLinks.targetTaskId, targetRow.id),
                    ),
                    and(
                      eq(taskLinks.sourceTaskId, targetRow.id),
                      eq(taskLinks.targetTaskId, sourceRow.id),
                    ),
                  ),
                ),
              )
              .limit(1);

            let savedLink: typeof taskLinks.$inferSelect;
            if (existing) {
              const storedRelation =
                existing.sourceTaskId === sourceRow.id ? relation : invertTaskRelation(relation);
              const [updated] = await db
                .update(taskLinks)
                .set({ relation: storedRelation })
                .where(eq(taskLinks.id, existing.id))
                .returning();
              savedLink = updated ?? existing;
            } else {
              const [inserted] = await db
                .insert(taskLinks)
                .values({
                  userId: user.id,
                  sourceTaskId: sourceRow.id,
                  targetTaskId: targetRow.id,
                  relation,
                  createdAt: new Date(),
                })
                .returning();
              if (!inserted) throw new Error("Failed to create task link");
              savedLink = inserted;
            }

            return {
              kind: "ok" as const,
              value: {
                linkId: savedLink.id,
                taskId: targetRow.id,
                provider: targetRow.provider,
                externalId: targetRow.externalId,
                title: targetRow.title,
                status: targetRow.status,
                url: targetRow.url,
                mcpServerName: targetRow.mcpServerName,
                metadataJson: targetRow.metadataJson,
                relation,
                createdAt: savedLink.createdAt.toISOString(),
              } satisfies LinkedTaskRelation,
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (result.kind === "missing_source") {
          return yield* new NotFoundError({ message: `Task ${params.taskId} not found` });
        }
        if (result.kind === "missing_target") {
          return yield* new NotFoundError({ message: `Target task ${targetTaskId} not found` });
        }
        return result.value;
      }),

      unlinkTask: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        yield* dbService
          .use(async (db) => {
            await db
              .delete(taskLinks)
              .where(
                and(
                  eq(taskLinks.userId, user.id),
                  or(
                    and(
                      eq(taskLinks.sourceTaskId, params.taskId),
                      eq(taskLinks.targetTaskId, params.relatedTaskId),
                    ),
                    and(
                      eq(taskLinks.sourceTaskId, params.relatedTaskId),
                      eq(taskLinks.targetTaskId, params.taskId),
                    ),
                  ),
                ),
              );
          })
          .pipe(Effect.mapError(toInternalError));
        return { ok: true };
      }),

      merge: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const sourceTaskId = payload.sourceTaskId.trim();
        if (!sourceTaskId) {
          return yield* new BadRequestError({ message: "sourceTaskId is required." });
        }
        if (sourceTaskId === params.taskId) {
          return yield* new BadRequestError({ message: "Cannot merge a task into itself." });
        }
        if (payload.title !== undefined && !payload.title.trim()) {
          return yield* new BadRequestError({ message: "Merged task title cannot be empty." });
        }
        if (payload.url !== undefined && payload.url !== null) {
          const trimmedUrl = payload.url.trim();
          if (trimmedUrl && !/^https?:\/\//i.test(trimmedUrl)) {
            return yield* new BadRequestError({
              message: "Task URL must start with http:// or https://",
            });
          }
        }
        if (payload.dueDate !== undefined && payload.dueDate !== null) {
          const trimmedDue = payload.dueDate.trim();
          if (trimmedDue && !isValidDateIso(trimmedDue)) {
            return yield* new BadRequestError({
              message: "Due date must be formatted as YYYY-MM-DD.",
            });
          }
        }

        const merged = yield* dbService
          .use(async (db) => {
            const [target, source] = await Promise.all([
              db
                .select()
                .from(externalTasks)
                .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
                .limit(1)
                .then((r) => r[0] ?? null),
              db
                .select()
                .from(externalTasks)
                .where(and(eq(externalTasks.id, sourceTaskId), eq(externalTasks.userId, user.id)))
                .limit(1)
                .then((r) => r[0] ?? null),
            ]);
            if (!target) return { kind: "missing_target" as const };
            if (!source) return { kind: "missing_source" as const };

            const now = new Date();
            const mergedAtIso = now.toISOString();

            // 1. Combine mergedSources (deduplicated by provider + externalId)
            const seenSourceKeys = new Set<string>([`${target.provider}:${target.externalId}`]);
            const combinedSources: MergedTaskSource[] = [];
            const pushMergedSource = (entry: MergedTaskSource) => {
              const key = `${entry.provider}:${entry.externalId}`;
              if (seenSourceKeys.has(key)) return;
              seenSourceKeys.add(key);
              combinedSources.push(entry);
            };
            for (const existing of parseMergedSources(target.mergedSourcesJson)) {
              pushMergedSource(existing);
            }
            pushMergedSource({
              provider: source.provider,
              externalId: source.externalId,
              title: source.title,
              url: source.url,
              status: source.status,
              mcpServerName: source.mcpServerName,
              mergedAt: mergedAtIso,
            });
            for (const inherited of parseMergedSources(source.mergedSourcesJson)) {
              pushMergedSource(inherited);
            }

            // 2. Combine details/description cleanly if caller didn't supply explicit text
            const targetDesc =
              target.description?.trim() || extractMetadataDetails(target.metadataJson) || "";
            const sourceDesc =
              source.description?.trim() || extractMetadataDetails(source.metadataJson) || "";
            let finalDescription: string | null;
            if (payload.description !== undefined) {
              finalDescription = payload.description?.trim() || null;
            } else if (targetDesc && sourceDesc && targetDesc !== sourceDesc) {
              finalDescription = `${targetDesc}\n\n---\nMerged from [${source.externalId}] ${source.title}:\n${sourceDesc}`;
            } else {
              finalDescription = targetDesc || sourceDesc || null;
            }

            const finalTitle = payload.title?.trim() || target.title;
            const finalStatus = payload.status ?? target.status;
            const finalUrl =
              payload.url !== undefined ? payload.url?.trim() || null : target.url || source.url;
            const finalPriority =
              payload.priority !== undefined
                ? payload.priority
                : (resolveEffectivePriority(target) ?? resolveEffectivePriority(source));
            const finalDueDate =
              payload.dueDate !== undefined
                ? payload.dueDate?.trim() || null
                : (resolveEffectiveDueDate(target) ?? resolveEffectiveDueDate(source));

            // 3. Re-parent comments
            const sourceComments = await db
              .select({ id: taskComments.id })
              .from(taskComments)
              .where(and(eq(taskComments.userId, user.id), eq(taskComments.taskId, source.id)));
            if (sourceComments.length > 0) {
              await db
                .update(taskComments)
                .set({ taskId: target.id })
                .where(and(eq(taskComments.userId, user.id), eq(taskComments.taskId, source.id)));
            }

            // 4. Re-parent Devin sessions
            const sourceDevin = await db
              .select({ id: devinSessions.id })
              .from(devinSessions)
              .where(and(eq(devinSessions.userId, user.id), eq(devinSessions.taskId, source.id)));
            if (sourceDevin.length > 0) {
              await db
                .update(devinSessions)
                .set({ taskId: target.id, updatedAt: now })
                .where(and(eq(devinSessions.userId, user.id), eq(devinSessions.taskId, source.id)));
            }

            // 5. Re-parent notifications
            await db
              .update(notifications)
              .set({ relatedTaskId: target.id })
              .where(
                and(eq(notifications.userId, user.id), eq(notifications.relatedTaskId, source.id)),
              );

            // 6. Re-parent worklog_task_links (combining hours on overlapping dates)
            const [sourceWlLinks, targetWlLinks] = await Promise.all([
              db.select().from(worklogTaskLinks).where(eq(worklogTaskLinks.taskId, source.id)),
              db.select().from(worklogTaskLinks).where(eq(worklogTaskLinks.taskId, target.id)),
            ]);
            const targetWlByWorklog = new Map(targetWlLinks.map((l) => [l.worklogId, l]));
            let movedWorklogLinks = 0;
            for (const link of sourceWlLinks) {
              const existingTargetLink = targetWlByWorklog.get(link.worklogId);
              if (existingTargetLink) {
                await db
                  .update(worklogTaskLinks)
                  .set({ hoursSpent: existingTargetLink.hoursSpent + link.hoursSpent })
                  .where(eq(worklogTaskLinks.id, existingTargetLink.id));
                await db.delete(worklogTaskLinks).where(eq(worklogTaskLinks.id, link.id));
              } else {
                await db
                  .update(worklogTaskLinks)
                  .set({ taskId: target.id })
                  .where(eq(worklogTaskLinks.id, link.id));
              }
              movedWorklogLinks += 1;
            }

            // 7. Re-parent task_pr_links
            const sourcePrLinks = await db
              .select()
              .from(taskPrLinks)
              .where(and(eq(taskPrLinks.userId, user.id), eq(taskPrLinks.taskId, source.id)));
            let movedPrLinks = 0;
            for (const link of sourcePrLinks) {
              if (link.prTaskId !== target.id) {
                await db
                  .insert(taskPrLinks)
                  .values({
                    userId: user.id,
                    taskId: target.id,
                    prTaskId: link.prTaskId,
                    linkSource: link.linkSource,
                    createdAt: link.createdAt,
                  })
                  .onConflictDoNothing();
                movedPrLinks += 1;
              }
            }
            await db
              .delete(taskPrLinks)
              .where(
                and(
                  eq(taskPrLinks.userId, user.id),
                  or(eq(taskPrLinks.taskId, source.id), eq(taskPrLinks.prTaskId, source.id)),
                ),
              );

            // 8. Re-parent task_links (avoiding self-links & duplicate pairs)
            const [sourceTaskLinks, targetTaskLinks] = await Promise.all([
              db
                .select()
                .from(taskLinks)
                .where(
                  and(
                    eq(taskLinks.userId, user.id),
                    or(
                      eq(taskLinks.sourceTaskId, source.id),
                      eq(taskLinks.targetTaskId, source.id),
                    ),
                  ),
                ),
              db
                .select()
                .from(taskLinks)
                .where(
                  and(
                    eq(taskLinks.userId, user.id),
                    or(
                      eq(taskLinks.sourceTaskId, target.id),
                      eq(taskLinks.targetTaskId, target.id),
                    ),
                  ),
                ),
            ]);
            const targetNeighbors = new Set<string>([target.id]);
            for (const l of targetTaskLinks) {
              targetNeighbors.add(l.sourceTaskId === target.id ? l.targetTaskId : l.sourceTaskId);
            }
            let movedTaskLinks = 0;
            for (const link of sourceTaskLinks) {
              const isSrc = link.sourceTaskId === source.id;
              const otherId = isSrc ? link.targetTaskId : link.sourceTaskId;
              if (!targetNeighbors.has(otherId)) {
                await db
                  .insert(taskLinks)
                  .values({
                    userId: user.id,
                    sourceTaskId: isSrc ? target.id : otherId,
                    targetTaskId: isSrc ? otherId : target.id,
                    relation: link.relation,
                    createdAt: link.createdAt,
                  })
                  .onConflictDoNothing();
                targetNeighbors.add(otherId);
                movedTaskLinks += 1;
              }
              await db.delete(taskLinks).where(eq(taskLinks.id, link.id));
            }

            // 9. Update surviving target task and delete merged source task
            const [updatedTarget] = await db
              .update(externalTasks)
              .set({
                title: finalTitle,
                status: finalStatus,
                url: finalUrl,
                description: finalDescription,
                priority: finalPriority,
                dueDate: finalDueDate,
                mergedSourcesJson: JSON.stringify(combinedSources),
                updatedAt: now,
              })
              .where(and(eq(externalTasks.id, target.id), eq(externalTasks.userId, user.id)))
              .returning();
            if (!updatedTarget) throw new Error("Failed to update target task during merge");

            await db
              .delete(externalTasks)
              .where(and(eq(externalTasks.id, source.id), eq(externalTasks.userId, user.id)));

            const hydrated = await hydrateSingleTask(db, user.id, updatedTarget);
            return {
              kind: "ok" as const,
              value: {
                task: hydrated,
                mergedFromTaskId: source.id,
                movedComments: sourceComments.length,
                movedPrLinks,
                movedWorklogLinks,
                movedDevinSessions: sourceDevin.length,
                movedTaskLinks,
              },
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (merged.kind === "missing_target") {
          return yield* new NotFoundError({ message: `Task ${params.taskId} not found` });
        }
        if (merged.kind === "missing_source") {
          return yield* new NotFoundError({ message: `Source task ${sourceTaskId} not found` });
        }
        return merged.value;
      }),

      similarPairs: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const parsedLimit = query.limit ? Number.parseInt(query.limit, 10) : 8;
        const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(20, parsedLimit)) : 8;
        return yield* Effect.tryPromise({
          try: () =>
            findSimilarTaskPairs({
              rawDb: dbService.raw,
              userId: user.id,
              limit,
            }),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to find similar tasks",
            }),
        });
      }),

      similarForTask: Effect.fn(function* ({ params, query }) {
        const user = yield* CurrentUser;
        const parsedLimit = query.limit ? Number.parseInt(query.limit, 10) : 6;
        const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(20, parsedLimit)) : 6;
        const result = yield* Effect.tryPromise({
          try: () =>
            findSimilarTasksForTask({
              rawDb: dbService.raw,
              userId: user.id,
              taskId: params.taskId,
              limit,
            }),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to find similar tasks",
            }),
        });
        if (!result) {
          return yield* new NotFoundError({ message: `Task ${params.taskId} not found` });
        }
        return result;
      }),

      listComments: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const result = yield* dbService
          .use(async (db) => {
            const [task] = await db
              .select({ id: externalTasks.id })
              .from(externalTasks)
              .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
              .limit(1);
            if (!task) return null;

            const rows = await db
              .select()
              .from(taskComments)
              .where(and(eq(taskComments.userId, user.id), eq(taskComments.taskId, params.taskId)))
              .orderBy(asc(taskComments.createdAt));

            return rows.map((row) => ({
              id: row.id,
              taskId: row.taskId,
              contentJson: row.contentJson,
              contentMarkdown: row.contentMarkdown,
              contentText: row.contentText,
              createdAt: row.createdAt.toISOString(),
              updatedAt: row.updatedAt.toISOString(),
            }));
          })
          .pipe(Effect.mapError(toInternalError));

        if (!result) {
          return yield* new NotFoundError({ message: `Task ${params.taskId} not found` });
        }
        return result;
      }),

      addComment: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const hasVisibleContent =
          payload.contentText.trim().length > 0 ||
          payload.contentMarkdown.trim().length > 0 ||
          payload.contentJson.includes('"type":"image"');
        if (!hasVisibleContent) {
          return yield* new BadRequestError({
            message: "Comment cannot be empty. Add text, a link, or an image.",
          });
        }

        const created = yield* dbService
          .use(async (db) => {
            const [task] = await db
              .select({ id: externalTasks.id })
              .from(externalTasks)
              .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
              .limit(1);
            if (!task) return null;

            const now = new Date();
            const [row] = await db
              .insert(taskComments)
              .values({
                userId: user.id,
                taskId: params.taskId,
                contentJson: payload.contentJson,
                contentMarkdown: payload.contentMarkdown,
                contentText: payload.contentText,
                createdAt: now,
                updatedAt: now,
              })
              .returning();

            if (!row) throw new Error("Failed to save comment");

            return {
              id: row.id,
              taskId: row.taskId,
              contentJson: row.contentJson,
              contentMarkdown: row.contentMarkdown,
              contentText: row.contentText,
              createdAt: row.createdAt.toISOString(),
              updatedAt: row.updatedAt.toISOString(),
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (!created) {
          return yield* new NotFoundError({ message: `Task ${params.taskId} not found` });
        }
        return created;
      }),

      deleteComment: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const deleted = yield* dbService
          .use(async (db) => {
            const [existing] = await db
              .select({ id: taskComments.id })
              .from(taskComments)
              .where(
                and(
                  eq(taskComments.id, params.commentId),
                  eq(taskComments.taskId, params.taskId),
                  eq(taskComments.userId, user.id),
                ),
              )
              .limit(1);
            if (!existing) return false;

            await db
              .delete(taskComments)
              .where(
                and(
                  eq(taskComments.id, params.commentId),
                  eq(taskComments.taskId, params.taskId),
                  eq(taskComments.userId, user.id),
                ),
              );
            return true;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!deleted) {
          return yield* new NotFoundError({ message: `Comment ${params.commentId} not found` });
        }
        return { ok: true };
      }),

      match: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const scopedProjectId =
          payload.projectId && payload.projectId !== "all" && payload.projectId !== "inbox"
            ? payload.projectId.trim()
            : null;
        const rows = yield* dbService
          .use(async (db) => {
            const conds = [eq(externalTasks.userId, user.id), isNull(externalTasks.archivedAt)];
            if (scopedProjectId) {
              conds.push(eq(externalTasks.projectId, scopedProjectId));
            }
            const tasks = await db
              .select()
              .from(externalTasks)
              .where(and(...conds))
              .orderBy(desc(externalTasks.updatedAt))
              .limit(150);

            return tasks.map((row) => ({
              id: row.id,
              provider: row.provider,
              externalId: row.externalId,
              title: row.title,
              status: row.status,
              url: row.url,
              projectId: row.projectId ?? null,
              metadataJson: row.metadataJson,
              mcpServerName: row.mcpServerName,
              sourceDate: resolveTaskSourceDate(row),
              syncedAt: row.syncedAt.toISOString(),
              archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
              updatedAt: row.updatedAt.toISOString(),
            }));
          })
          .pipe(Effect.mapError(toInternalError));

        return matchTasksAgainstWorklog(payload.text, rows, payload.excludeTaskIds ?? []);
      }),

      linkToWorklog: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        if (!isValidDateIso(params.date)) {
          return yield* new BadRequestError({ message: `Invalid date "${params.date}"` });
        }
        const hoursSpent = payload.hoursSpent ?? 0;
        if (!Number.isFinite(hoursSpent) || hoursSpent < 0 || hoursSpent > 24) {
          return yield* new BadRequestError({
            message: "hoursSpent must be a finite number between 0 and 24.",
          });
        }

        const linked = yield* dbService
          .use(async (db) => {
            const [task] = await db
              .select()
              .from(externalTasks)
              .where(and(eq(externalTasks.id, payload.taskId), eq(externalTasks.userId, user.id)))
              .limit(1);
            if (!task) return { kind: "missing_task" as const };

            const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const requestedProjRaw =
              payload.projectId && payload.projectId !== "all" && payload.projectId !== "inbox"
                ? payload.projectId.trim()
                : null;
            let verifiedRequestedProj: string | null = null;
            if (requestedProjRaw) {
              const [ownedProj] = await db
                .select({ id: projects.id })
                .from(projects)
                .where(and(eq(projects.id, requestedProjRaw), eq(projects.userId, user.id)))
                .limit(1);
              verifiedRequestedProj = ownedProj?.id ?? null;
            }
            const targetProjectId = verifiedRequestedProj ?? task.projectId ?? defaultProj.id;

            let [wl] = await db
              .select()
              .from(worklogs)
              .where(
                and(
                  eq(worklogs.userId, user.id),
                  eq(worklogs.projectId, targetProjectId),
                  eq(worklogs.date, params.date),
                ),
              )
              .limit(1);

            const now = new Date();
            if (!wl) {
              const [created] = await db
                .insert(worklogs)
                .values({
                  userId: user.id,
                  organizationId: user.activeOrganizationId ?? null,
                  projectId: targetProjectId,
                  date: params.date,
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
                .returning();
              wl = created;
            }
            if (!wl) return { kind: "missing_worklog" as const };

            await db
              .insert(worklogTaskLinks)
              .values({
                worklogId: wl.id,
                taskId: task.id,
                hoursSpent,
                linkedAt: now,
              })
              .onConflictDoUpdate({
                target: [worklogTaskLinks.worklogId, worklogTaskLinks.taskId],
                set: { hoursSpent },
              });

            await recordTaskWorklogUnlinkSuppression(
              appEnv.env.DB,
              user.id,
              task.id,
              params.date,
              false,
            );

            return {
              kind: "ok" as const,
              value: {
                hoursSpent,
                linkedAt: now.toISOString(),
                task: {
                  id: task.id,
                  provider: task.provider,
                  externalId: task.externalId,
                  title: task.title,
                  status: task.status,
                  url: task.url,
                  projectId: task.projectId ?? null,
                  metadataJson: task.metadataJson,
                  mcpServerName: task.mcpServerName,
                  sourceDate: resolveTaskSourceDate(task),
                  syncedAt: task.syncedAt.toISOString(),
                  updatedAt: task.updatedAt.toISOString(),
                },
              },
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (linked.kind === "missing_worklog") {
          return yield* new NotFoundError({ message: `No worklog found for ${params.date}` });
        }
        if (linked.kind === "missing_task") {
          return yield* new NotFoundError({ message: `Task ${payload.taskId} not found` });
        }
        return linked.value;
      }),

      unlinkFromWorklog: Effect.fn(function* ({ params, query }) {
        const user = yield* CurrentUser;
        const scopedProjectId =
          query.projectId && query.projectId !== "all" && query.projectId !== "inbox"
            ? query.projectId.trim()
            : null;
        const removed = yield* dbService
          .use(async (db) => {
            const conds = [eq(worklogs.userId, user.id), eq(worklogs.date, params.date)];
            if (scopedProjectId) {
              conds.push(eq(worklogs.projectId, scopedProjectId));
            }
            const matchingWorklogs = await db
              .select({ id: worklogs.id })
              .from(worklogs)
              .where(and(...conds));
            if (matchingWorklogs.length === 0) return false;
            for (const wl of matchingWorklogs) {
              await db
                .delete(worklogTaskLinks)
                .where(
                  and(
                    eq(worklogTaskLinks.worklogId, wl.id),
                    eq(worklogTaskLinks.taskId, params.taskId),
                  ),
                );
            }
            await recordTaskWorklogUnlinkSuppression(
              appEnv.env.DB,
              user.id,
              params.taskId,
              params.date,
              true,
            );
            return true;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!removed) {
          return yield* new NotFoundError({ message: `No worklog found for ${params.date}` });
        }
        return { ok: true };
      }),

      linkPrToTask: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const prTaskIdInput = payload.prTaskId?.trim();
        const prUrlInput = payload.prUrl?.trim();

        if (!prTaskIdInput && !prUrlInput) {
          return yield* new BadRequestError({
            message: "Provide either prTaskId or a GitHub prUrl to attach.",
          });
        }

        // Verify target task exists for this user
        const targetTask = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(externalTasks)
              .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!targetTask) {
          return yield* new NotFoundError({ message: `Task ${params.taskId} not found` });
        }

        if (prTaskIdInput) {
          if (prTaskIdInput === targetTask.id) {
            return yield* new BadRequestError({ message: "Cannot link a task to itself." });
          }

          const linked = yield* dbService
            .use(async (db) => {
              const [prRow] = await db
                .select()
                .from(externalTasks)
                .where(and(eq(externalTasks.id, prTaskIdInput), eq(externalTasks.userId, user.id)))
                .limit(1);
              if (!prRow) return { kind: "missing" as const };
              const summary = toGitHubPrSummary(prRow, "manual");
              if (!summary) return { kind: "not_pr" as const };

              await db
                .insert(taskPrLinks)
                .values({
                  userId: user.id,
                  taskId: targetTask.id,
                  prTaskId: prRow.id,
                  linkSource: "manual",
                  createdAt: new Date(),
                })
                .onConflictDoNothing();

              return { kind: "ok" as const, summary };
            })
            .pipe(Effect.mapError(toInternalError));

          if (linked.kind === "missing") {
            return yield* new NotFoundError({ message: `PR task ${prTaskIdInput} not found` });
          }
          if (linked.kind === "not_pr") {
            return yield* new BadRequestError({
              message: "Selected item is not a GitHub Pull Request.",
            });
          }
          return linked.summary;
        }

        // Resolve PR live by URL (using connected GitHub credentials if available, else public API)
        const ghIntegration = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.userId, user.id), eq(integrations.provider, "github")))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        const fetchedPr = yield* Effect.tryPromise({
          try: async () => {
            let authHeaders: Record<string, string> = {};
            if (ghIntegration?.encryptedCredentials) {
              const { creds } = await refreshOAuthIfNeeded(ghIntegration.encryptedCredentials, {
                onRefreshed: async (updatedRaw) => {
                  await Effect.runPromise(
                    dbService.use(async (db) => {
                      await db
                        .update(integrations)
                        .set({ encryptedCredentials: updatedRaw, updatedAt: new Date() })
                        .where(eq(integrations.id, ghIntegration.id));
                    }),
                  );
                },
              });
              authHeaders = buildAuthorizationHeader(creds);
            }
            return fetchGitHubPrByUrl(prUrlInput as string, authHeaders);
          },
          catch: (cause) =>
            new BadRequestError({
              message:
                cause instanceof Error ? cause.message : "Failed to fetch GitHub PR from URL.",
            }),
        });

        const savedSummary = yield* dbService
          .use(async (db) => {
            const now = new Date();
            const parsedPrSource = fetchedPr.sourceDate ? new Date(fetchedPr.sourceDate) : null;
            const effectivePrUpdatedAt =
              parsedPrSource && !Number.isNaN(parsedPrSource.getTime()) ? parsedPrSource : now;
            const [prRow] = await db
              .insert(externalTasks)
              .values({
                userId: user.id,
                integrationId: ghIntegration?.id ?? null,
                provider: "github",
                externalId: fetchedPr.externalId,
                title: fetchedPr.title,
                status: fetchedPr.status,
                url: fetchedPr.url,
                metadataJson: fetchedPr.metadataJson,
                mcpServerName: null,
                syncedAt: now,
                updatedAt: effectivePrUpdatedAt,
              })
              .onConflictDoUpdate({
                target: [externalTasks.userId, externalTasks.provider, externalTasks.externalId],
                set: {
                  title: fetchedPr.title,
                  status: fetchedPr.status,
                  url: fetchedPr.url,
                  metadataJson: fetchedPr.metadataJson,
                  syncedAt: now,
                  updatedAt: effectivePrUpdatedAt,
                },
              })
              .returning();

            if (!prRow) throw new Error("Failed to save fetched GitHub PR");

            await db
              .insert(taskPrLinks)
              .values({
                userId: user.id,
                taskId: targetTask.id,
                prTaskId: prRow.id,
                linkSource: "url",
                createdAt: now,
              })
              .onConflictDoNothing();

            const summary = toGitHubPrSummary(prRow, "url");
            if (!summary) throw new Error("Failed to serialize GitHub PR summary");
            return summary;
          })
          .pipe(Effect.mapError(toInternalError));

        return savedSummary;
      }),

      unlinkPrFromTask: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        yield* dbService
          .use(async (db) => {
            await db
              .delete(taskPrLinks)
              .where(
                and(
                  eq(taskPrLinks.userId, user.id),
                  eq(taskPrLinks.taskId, params.taskId),
                  eq(taskPrLinks.prTaskId, params.prTaskId),
                ),
              );

            // Clear auto-merge marker on the PR row and remove from parent mergedSourcesJson so it can stand alone if unlinked
            const [prRow, parentRow] = await Promise.all([
              db
                .select({
                  id: externalTasks.id,
                  provider: externalTasks.provider,
                  externalId: externalTasks.externalId,
                  metadataJson: externalTasks.metadataJson,
                })
                .from(externalTasks)
                .where(
                  and(eq(externalTasks.id, params.prTaskId), eq(externalTasks.userId, user.id)),
                )
                .limit(1)
                .then((r) => r[0] ?? null),
              db
                .select({
                  id: externalTasks.id,
                  mergedSourcesJson: externalTasks.mergedSourcesJson,
                })
                .from(externalTasks)
                .where(and(eq(externalTasks.id, params.taskId), eq(externalTasks.userId, user.id)))
                .limit(1)
                .then((r) => r[0] ?? null),
            ]);

            if (prRow) {
              const meta = parseJsonSafe<Record<string, unknown>>(prRow.metadataJson, {});
              if (meta.mergedIntoTaskId === params.taskId) {
                delete meta.mergedIntoTaskId;
                delete meta.autoMergedByDevin;
                await db
                  .update(externalTasks)
                  .set({ metadataJson: JSON.stringify(meta) })
                  .where(eq(externalTasks.id, prRow.id));
              }
              if (parentRow?.mergedSourcesJson) {
                const merged = parseMergedSources(parentRow.mergedSourcesJson);
                const prKey = `${prRow.provider}:${prRow.externalId.toLowerCase()}`;
                const filtered = merged.filter(
                  (m) => `${m.provider}:${m.externalId.toLowerCase()}` !== prKey,
                );
                if (filtered.length !== merged.length) {
                  await db
                    .update(externalTasks)
                    .set({
                      mergedSourcesJson: filtered.length > 0 ? JSON.stringify(filtered) : null,
                    })
                    .where(eq(externalTasks.id, parentRow.id));
                }
              }
            }
          })
          .pipe(Effect.mapError(toInternalError));

        return { ok: true };
      }),
    });
  }),
);

function serializeIntegration(row: IntegrationRow, boundProjectIds: string[] = []) {
  let configObj: {
    authMode?: string;
    tools?: DiscoveredMcpTool[];
    syncPlan?: McpSyncPlan | null;
    aiBrainEnabled?: boolean;
    lastError?: string | null;
    lastErrorAt?: string | null;
  } = {};
  if (row.configJson) {
    try {
      configObj = JSON.parse(row.configJson) as typeof configObj;
    } catch {
      configObj = {};
    }
  }
  const parsedCreds = parseStoredCredentials(row.encryptedCredentials);
  const authMode: "oauth" | "token" | "none" =
    configObj.authMode === "oauth" || parsedCreds.kind === "oauth"
      ? "oauth"
      : parsedCreds.kind === "raw"
        ? "token"
        : "none";

  const availableTools = Array.isArray(configObj.tools)
    ? configObj.tools
        .filter((t) => typeof t?.name === "string")
        .map((t) => {
          const requiredArgs = getRequiredMcpToolArgs(t);
          return {
            name: t.name,
            description: t.description ?? "",
            readOnly: isReadOnlyMcpTool({ name: t.name, readOnly: t.readOnly }),
            ...(requiredArgs.length > 0 ? { requiredArgs } : {}),
          };
        })
    : [];

  const syncPlan =
    configObj.syncPlan &&
    typeof configObj.syncPlan === "object" &&
    Array.isArray(configObj.syncPlan.steps)
      ? configObj.syncPlan
      : null;

  const lastError =
    row.status === "error" && typeof configObj.lastError === "string" && configObj.lastError.trim()
      ? configObj.lastError.trim()
      : null;
  const lastErrorAt =
    lastError && typeof configObj.lastErrorAt === "string" ? configObj.lastErrorAt : null;

  return {
    id: row.id,
    provider: row.provider,
    displayName: row.displayName,
    status: row.status,
    scope: row.scope ?? "global",
    ownerProjectId: row.ownerProjectId ?? null,
    boundProjectIds,
    authMode,
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    endpointUrl: row.endpointUrl,
    toolName: row.toolName,
    availableTools,
    syncPlan,
    aiBrainEnabled: configObj.aiBrainEnabled !== false,
    lastError,
    lastErrorAt,
    needsReconnect: row.status === "error" && isReconnectRequiredError(lastError),
    slackMeta: row.provider === "slack" ? extractSlackConnectionMeta(row) : null,
  };
}

export const IntegrationHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "integrations",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      list: Effect.fn(function* () {
        const user = yield* CurrentUser;
        return yield* dbService
          .use(async (db) => {
            await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const [rows, bindings] = await Promise.all([
              db
                .select()
                .from(integrations)
                .where(eq(integrations.userId, user.id))
                .orderBy(desc(integrations.createdAt)),
              db
                .select({
                  integrationId: projectIntegrations.integrationId,
                  projectId: projectIntegrations.projectId,
                })
                .from(projectIntegrations)
                .where(
                  and(
                    eq(projectIntegrations.userId, user.id),
                    eq(projectIntegrations.enabled, true),
                  ),
                ),
            ]);

            const byIntegration = new Map<string, string[]>();
            for (const b of bindings) {
              const list = byIntegration.get(b.integrationId) ?? [];
              if (!list.includes(b.projectId)) list.push(b.projectId);
              byIntegration.set(b.integrationId, list);
            }

            return rows.map((r) => serializeIntegration(r, byIntegration.get(r.id) ?? []));
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      providers: Effect.fn(function* () {
        yield* CurrentUser;
        const env = appEnv.env;
        const base = (env.BETTER_AUTH_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
        return {
          githubOAuthEnabled: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
          jiraOAuthEnabled: Boolean(env.ATLASSIAN_CLIENT_ID && env.ATLASSIAN_CLIENT_SECRET),
          googleOAuthEnabled: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
          slackOAuthEnabled: Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET),
          spotifyOAuthEnabled: Boolean(env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET),
          devinOAuthEnabled: Boolean(resolveOAuthClientMetadataUrl(env)),
          devinMcpUrl: "https://mcp.devin.ai/mcp",
          callbackBaseUrl: `${base}/api/v1/integrations`,
        };
      }),

      connectProvider: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const token = payload.token?.trim() ?? "";

        let endpointUrl: string | null = payload.endpointUrl?.trim() || null;
        let credentials: string | null = token || null;
        let configExtra: Record<string, unknown> = { authMode: "token" };

        if (payload.provider === "t3code") {
          const allowLocalHttp = isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL);
          const normalizedEndpoint = normalizeT3CodeEndpointUrl(endpointUrl || "");
          if (!normalizedEndpoint) {
            return yield* new BadRequestError({
              message: "T3 Code MCP URL (e.g. https://<your-t3-connect-host>/mcp) is required.",
            });
          }
          yield* Effect.try({
            try: () =>
              assertSafeExternalUrl(normalizedEndpoint, {
                allowLocalHttp,
                label: "T3 Code MCP URL",
              }),
            catch: (cause) =>
              new BadRequestError({
                message: cause instanceof Error ? cause.message : "Invalid T3 Code MCP URL.",
              }),
          });
          const rawCreds = token ? (/^Bearer\s+/i.test(token) ? token : `Bearer ${token}`) : null;
          const verified = yield* Effect.tryPromise({
            try: () =>
              verifyT3CodeCredentials({
                endpointUrl: normalizedEndpoint,
                rawCredentials: rawCreds,
                allowLocalHttp,
              }),
            catch: (cause) =>
              new BadRequestError({
                message:
                  cause instanceof Error
                    ? cause.message
                    : "Could not verify T3 Code MCP server connection.",
              }),
          });
          endpointUrl = verified.discovery.endpointUrl;
          credentials = rawCreds
            ? yield* Effect.tryPromise({
                try: () => encryptCredential(rawCreds, getEncryptionSecret(appEnv.env)),
                catch: (cause) =>
                  new InternalServerError({
                    message:
                      cause instanceof Error ? cause.message : "Failed to encrypt credentials",
                  }),
              })
            : null;
          const accessLevel =
            verified.discovery.toolNames.length > 0
              ? verified.discovery.toolNames.includes("t3_thread_launch")
                ? "full"
                : "read_only"
              : null;
          configExtra = {
            authMode: rawCreds ? "token" : "none",
            endpointUrl: verified.discovery.endpointUrl,
            environments: verified.discovery.environments,
            projects: verified.discovery.projects,
            providers: verified.discovery.providers,
            runtimeModes: verified.discovery.runtimeModes,
            toolNames: verified.discovery.toolNames,
            accessLevel,
            unauthenticatedWarning: !rawCreds,
          };
        } else if (payload.provider === "devin") {
          if (!token) {
            return yield* new BadRequestError({
              message: "Devin API Key (cog_... or apk_...) is required.",
            });
          }
          const baseUrl = (endpointUrl || "https://api.devin.ai").replace(/\/$/, "");
          const orgId = payload.orgId?.trim() || null;
          const verified = yield* Effect.tryPromise({
            try: () => verifyDevinCredentials({ apiKey: token, orgId, baseUrl }),
            catch: (cause) =>
              new BadRequestError({
                message:
                  cause instanceof Error
                    ? cause.message
                    : "Could not verify Devin API credentials.",
              }),
          });
          endpointUrl = baseUrl;
          credentials = /^Bearer\s+/i.test(token) ? token : `Bearer ${token}`;
          configExtra = {
            authMode: "token",
            orgId: verified.orgId ?? orgId,
            baseUrl,
            apiVersion: verified.version,
          };
        } else if (payload.provider === "slack") {
          const isWebhookToken = /^https?:\/\//i.test(token);
          const webhookUrl = isWebhookToken
            ? token
            : endpointUrl && /hooks\.slack\.com|webhook/i.test(endpointUrl)
              ? endpointUrl
              : null;
          const botToken = !isWebhookToken && token ? token : null;
          const apiBaseUrl =
            endpointUrl && !/hooks\.slack\.com|webhook/i.test(endpointUrl)
              ? endpointUrl.replace(/\/$/, "")
              : "https://slack.com/api";

          if (!botToken && !webhookUrl) {
            return yield* new BadRequestError({
              message: "Provide a Slack Bot Token (xoxb-...) or an Incoming Webhook URL.",
            });
          }

          const verified = yield* Effect.tryPromise({
            try: () => verifySlackCredentials({ token: botToken, webhookUrl, apiBaseUrl }),
            catch: (cause) =>
              new BadRequestError({
                message:
                  cause instanceof Error ? cause.message : "Could not verify Slack credentials.",
              }),
          });

          endpointUrl = webhookUrl || apiBaseUrl;
          credentials = botToken
            ? /^Bearer\s+/i.test(botToken)
              ? botToken
              : `Bearer ${botToken}`
            : webhookUrl;
          const cleanSigningSecret = payload.signingSecret?.trim() || null;
          configExtra = {
            authMode: "token",
            deliveryMode: verified.mode,
            webhookUrl,
            apiBaseUrl,
            defaultTarget: payload.defaultTarget?.trim() || null,
            teamId: verified.teamId,
            teamName: verified.team,
            botUserId: verified.botId ?? verified.userId,
            ...(cleanSigningSecret ? { signingSecret: cleanSigningSecret } : {}),
          };
        } else if (payload.provider === "spotify") {
          const parsedLink = parseSpotifyLink(endpointUrl || token);
          const hasBearerToken = Boolean(token && !parseSpotifyLink(token));
          if (!parsedLink && !hasBearerToken) {
            return yield* new BadRequestError({
              message:
                "Paste a Spotify playlist/track URL (for instant Focus Embed) or a Spotify Web API access token.",
            });
          }

          if (hasBearerToken) {
            const rawTok = token.replace(/^Bearer\s+/i, "").trim();
            const profile = yield* Effect.tryPromise({
              try: () => fetchSpotifyProfile(rawTok),
              catch: (cause) =>
                new BadRequestError({
                  message:
                    cause instanceof Error
                      ? cause.message
                      : "Could not verify Spotify access token.",
                }),
            });
            endpointUrl = parsedLink?.openUrl ?? "https://api.spotify.com/v1";
            credentials = `Bearer ${rawTok}`;
            configExtra = {
              authMode: "token",
              spotifyUserId: profile.id,
              spotifyDisplayName: profile.displayName,
              product: profile.product,
              avatarUrl: profile.imageUrl,
            };
          } else if (parsedLink) {
            const oembed = yield* Effect.tryPromise({
              try: () => fetchSpotifyOEmbed(parsedLink.openUrl),
              catch: () => new BadRequestError({ message: "skip" }),
            }).pipe(Effect.orElseSucceed(() => null));
            endpointUrl = parsedLink.openUrl;
            credentials = null;
            configExtra = {
              authMode: "none",
              embedUrl: parsedLink.embedUrl,
              embedTitle: oembed?.title ?? `Spotify ${parsedLink.type}`,
              embedImageUrl: oembed?.thumbnailUrl ?? null,
            };
            // Sync embed URL into Spotify KV prefs so the sidebar mini-player loads it immediately
            const existingRaw = yield* Effect.tryPromise({
              try: () => appEnv.env.SESSION_KV.get(`spotify:prefs:${user.id}`),
              catch: () => new BadRequestError({ message: "skip" }),
            }).pipe(Effect.orElseSucceed(() => null));
            let existingPrefs: Record<string, unknown> = {};
            if (existingRaw) {
              try {
                existingPrefs = JSON.parse(existingRaw) as Record<string, unknown>;
              } catch {
                existingPrefs = {};
              }
            }
            yield* Effect.tryPromise({
              try: () =>
                appEnv.env.SESSION_KV.put(
                  `spotify:prefs:${user.id}`,
                  JSON.stringify({
                    ...existingPrefs,
                    embedUrl: parsedLink.embedUrl,
                    embedOpenUrl: parsedLink.openUrl,
                    embedTitle: oembed?.title ?? `Spotify ${parsedLink.type}`,
                    embedImageUrl: oembed?.thumbnailUrl ?? null,
                    embedUri: parsedLink.uri,
                  }),
                ),
              catch: () => new BadRequestError({ message: "skip" }),
            }).pipe(Effect.orElseSucceed(() => undefined));
          }
        } else {
          if (!token) {
            return yield* new BadRequestError({ message: "API token or PAT is required." });
          }
          if (payload.provider === "jira") {
            if (!endpointUrl || !/^https?:\/\//i.test(endpointUrl)) {
              return yield* new BadRequestError({
                message: "Jira site URL is required (e.g. https://your-org.atlassian.net).",
              });
            }
            const email = payload.email?.trim();
            if (email) {
              credentials = `Basic ${btoa(`${email}:${token}`)}`;
            } else if (!/^(Basic|Bearer)\s+/i.test(token)) {
              credentials = `Bearer ${token}`;
            }
          } else if (payload.provider === "github") {
            endpointUrl = endpointUrl || "https://api.github.com/graphql";
            credentials = /^(Bearer|token)\s+/i.test(token) ? token : `Bearer ${token}`;
          } else if (payload.provider === "gtasks") {
            endpointUrl =
              endpointUrl ||
              "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false&maxResults=30";
            credentials = /^Bearer\s+/i.test(token) ? token : `Bearer ${token}`;
          }
        }

        const displayName = payload.displayName.trim() || payload.provider.toUpperCase();
        const configJson = JSON.stringify(configExtra);
        const ownerProjectId =
          payload.ownerProjectId &&
          payload.ownerProjectId !== "all" &&
          payload.ownerProjectId !== "inbox"
            ? payload.ownerProjectId
            : null;
        const scope = payload.scope ?? (ownerProjectId ? "project" : "global");

        return yield* dbService
          .use(async (db) => {
            const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const now = new Date();
            const [row] = await db
              .insert(integrations)
              .values({
                userId: user.id,
                organizationId: user.activeOrganizationId ?? null,
                provider: payload.provider,
                displayName,
                status: "connected",
                scope,
                ownerProjectId,
                endpointUrl,
                encryptedCredentials: credentials,
                configJson,
              })
              .onConflictDoUpdate({
                target: [integrations.userId, integrations.provider, integrations.displayName],
                set: {
                  status: "connected",
                  scope,
                  ownerProjectId,
                  endpointUrl,
                  encryptedCredentials: credentials,
                  configJson,
                  updatedAt: now,
                },
              })
              .returning();
            if (!row) throw new Error("Failed to save integration");

            const bindProjectId =
              ownerProjectId ?? (payload.provider !== "spotify" ? defaultProj.id : null);
            const boundProjectIds: string[] = [];
            if (bindProjectId) {
              const existingBind = await db
                .select({ id: projectIntegrations.id })
                .from(projectIntegrations)
                .where(
                  and(
                    eq(projectIntegrations.userId, user.id),
                    eq(projectIntegrations.projectId, bindProjectId),
                    eq(projectIntegrations.integrationId, row.id),
                  ),
                )
                .limit(1);
              if (existingBind.length === 0) {
                const initialSlackComms: Record<string, unknown> = {};
                if (row.provider === "slack") {
                  if (typeof configExtra.teamId === "string" && configExtra.teamId) {
                    initialSlackComms.slackTeamId = configExtra.teamId;
                  }
                  if (typeof configExtra.defaultTarget === "string" && configExtra.defaultTarget) {
                    initialSlackComms.defaultChannel = configExtra.defaultTarget;
                  }
                }
                await db.insert(projectIntegrations).values({
                  userId: user.id,
                  projectId: bindProjectId,
                  integrationId: row.id,
                  role: inferBindingRoleFromProvider(row.provider),
                  label: row.displayName,
                  commsConfigJson:
                    Object.keys(initialSlackComms).length > 0
                      ? JSON.stringify(initialSlackComms)
                      : null,
                  enabled: true,
                  createdAt: now,
                  updatedAt: now,
                });
              }
              boundProjectIds.push(bindProjectId);
            }
            return serializeIntegration(row, boundProjectIds);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      createMcp: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const endpoint = payload.endpointUrl.trim();
        if (!endpoint.startsWith("http://") && !endpoint.startsWith("https://")) {
          return yield* new BadRequestError({ message: "MCP endpointUrl must be HTTP(S)." });
        }

        const authHeaderFormat = payload.authHeaderFormat ?? "bearer";
        const storedCredentials = serializeMcpAuthHeader(payload.authHeader, authHeaderFormat);

        const discoveryAttempt = yield* Effect.tryPromise({
          try: async () => ({
            ok: true as const,
            tools: await discoverMcpTools(endpoint, storedCredentials),
          }),
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Failed to connect to MCP server.",
            }),
        }).pipe(
          Effect.catch((err) => {
            if (/HTTP\s+(401|403)\b|authentication failed/i.test(err.message)) {
              const rawHint =
                storedCredentials && authHeaderFormat !== "raw"
                  ? " If this server expects a raw Developer API key without a Bearer prefix (such as Sprinto), switch Header format to Raw API Key."
                  : "";
              return Effect.fail(new BadRequestError({ message: `${err.message}${rawHint}` }));
            }
            return Effect.succeed({ ok: false as const, tools: [] as DiscoveredMcpTool[] });
          }),
        );
        const tools = discoveryAttempt.tools;

        const resolvedTool = resolveValidMcpTool(payload.toolName, tools);
        const configJson = JSON.stringify({
          authMode: storedCredentials ? "token" : "none",
          ...(storedCredentials ? { authHeaderFormat } : {}),
          tools,
        });
        const ownerProjectId =
          payload.ownerProjectId &&
          payload.ownerProjectId !== "all" &&
          payload.ownerProjectId !== "inbox"
            ? payload.ownerProjectId
            : null;
        const scope = payload.scope ?? (ownerProjectId ? "project" : "global");

        return yield* dbService
          .use(async (db) => {
            const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const now = new Date();
            const [row] = await db
              .insert(integrations)
              .values({
                userId: user.id,
                organizationId: user.activeOrganizationId ?? null,
                provider: "mcp",
                displayName: payload.displayName.trim(),
                status: "connected",
                scope,
                ownerProjectId,
                endpointUrl: endpoint,
                toolName: resolvedTool,
                encryptedCredentials: storedCredentials,
                configJson,
              })
              .onConflictDoUpdate({
                target: [integrations.userId, integrations.provider, integrations.displayName],
                set: {
                  status: "connected",
                  scope,
                  ownerProjectId,
                  endpointUrl: endpoint,
                  toolName: resolvedTool,
                  encryptedCredentials: storedCredentials,
                  configJson,
                  updatedAt: now,
                },
              })
              .returning();
            if (!row) throw new Error("Failed to register MCP server");
            const bindProjectId = ownerProjectId ?? defaultProj.id;
            const existingBind = await db
              .select({ id: projectIntegrations.id })
              .from(projectIntegrations)
              .where(
                and(
                  eq(projectIntegrations.userId, user.id),
                  eq(projectIntegrations.projectId, bindProjectId),
                  eq(projectIntegrations.integrationId, row.id),
                ),
              )
              .limit(1);
            if (existingBind.length === 0) {
              await db.insert(projectIntegrations).values({
                userId: user.id,
                projectId: bindProjectId,
                integrationId: row.id,
                role: "source",
                label: row.displayName,
                enabled: true,
                createdAt: now,
                updatedAt: now,
              });
            }
            return serializeIntegration(row, [bindProjectId]);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      startMcpOAuth: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const targetProvider: "mcp" | "t3code" = payload.provider === "t3code" ? "t3code" : "mcp";
        const endpoint =
          targetProvider === "t3code"
            ? normalizeT3CodeEndpointUrl(payload.endpointUrl)
            : payload.endpointUrl.trim();
        const displayName =
          payload.displayName.trim() ||
          (targetProvider === "t3code" ? "T3 Code" : new URL(endpoint).hostname);
        const ownerProjectId =
          payload.ownerProjectId &&
          payload.ownerProjectId !== "all" &&
          payload.ownerProjectId !== "inbox"
            ? payload.ownerProjectId
            : null;
        const scope = payload.scope ?? (ownerProjectId ? "project" : "global");

        const allowLocalHttp = isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL);
        yield* Effect.try({
          try: () =>
            assertSafeExternalUrl(endpoint, {
              allowLocalHttp,
              label: targetProvider === "t3code" ? "T3 Code MCP URL" : "MCP endpoint URL",
            }),
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Invalid MCP endpoint URL.",
            }),
        });

        const discovery = yield* Effect.tryPromise({
          try: () => discoverMcpOAuth(endpoint, { allowLocalHttp }),
          catch: (cause) =>
            new BadRequestError({
              message:
                cause instanceof Error
                  ? cause.message
                  : "Could not reach MCP endpoint for OAuth discovery.",
            }),
        });

        // If the remote MCP server is open (no OAuth required), connect + discover tools right now
        if (!discovery.requiresOAuth) {
          let configJson: string;
          let resolvedTool: string | null = null;
          if (targetProvider === "t3code") {
            const t3Disc = yield* Effect.tryPromise({
              try: () =>
                discoverT3CodeWorkspace({
                  endpointUrl: endpoint,
                  rawCredentials: null,
                  allowLocalHttp,
                }),
              catch: (cause) =>
                new BadRequestError({
                  message:
                    cause instanceof Error
                      ? cause.message
                      : "Could not discover T3 Code workspace.",
                }),
            });
            const accessLevel =
              t3Disc.toolNames.length > 0
                ? t3Disc.toolNames.includes("t3_thread_launch")
                  ? "full"
                  : "read_only"
                : null;
            configJson = JSON.stringify({
              authMode: "none",
              endpointUrl: t3Disc.endpointUrl,
              environments: t3Disc.environments,
              projects: t3Disc.projects,
              providers: t3Disc.providers,
              runtimeModes: t3Disc.runtimeModes,
              toolNames: t3Disc.toolNames,
              accessLevel,
              unauthenticatedWarning: true,
            });
          } else {
            const tools = yield* Effect.tryPromise({
              try: () => discoverMcpTools(endpoint, null, { allowLocalHttp }),
              catch: () => new BadRequestError({ message: "skip" }),
            }).pipe(Effect.orElseSucceed((): DiscoveredMcpTool[] => []));
            resolvedTool = resolveValidMcpTool(payload.toolName, tools);
            configJson = JSON.stringify({ authMode: "none", tools });
          }

          const saved = yield* dbService
            .use(async (db) => {
              const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
              const now = new Date();
              const [row] = await db
                .insert(integrations)
                .values({
                  userId: user.id,
                  organizationId: user.activeOrganizationId ?? null,
                  provider: targetProvider,
                  displayName,
                  status: "connected",
                  scope,
                  ownerProjectId,
                  endpointUrl: endpoint,
                  toolName: resolvedTool,
                  encryptedCredentials: null,
                  configJson,
                })
                .onConflictDoUpdate({
                  target: [integrations.userId, integrations.provider, integrations.displayName],
                  set: {
                    status: "connected",
                    scope,
                    ownerProjectId,
                    endpointUrl: endpoint,
                    toolName: resolvedTool,
                    encryptedCredentials: null,
                    configJson,
                    updatedAt: now,
                  },
                })
                .returning();
              if (!row) throw new Error("Failed to save open MCP server");
              const bindProjectId = ownerProjectId ?? defaultProj.id;
              const existingBind = await db
                .select({ id: projectIntegrations.id })
                .from(projectIntegrations)
                .where(
                  and(
                    eq(projectIntegrations.userId, user.id),
                    eq(projectIntegrations.projectId, bindProjectId),
                    eq(projectIntegrations.integrationId, row.id),
                  ),
                )
                .limit(1);
              if (existingBind.length === 0) {
                await db.insert(projectIntegrations).values({
                  userId: user.id,
                  projectId: bindProjectId,
                  integrationId: row.id,
                  role: inferBindingRoleFromProvider(row.provider),
                  label: row.displayName,
                  enabled: true,
                  createdAt: now,
                  updatedAt: now,
                });
              }
              return serializeIntegration(row, [bindProjectId]);
            })
            .pipe(Effect.mapError(toInternalError));

          return {
            requiresOAuth: false,
            authUrl: null,
            integration: saved,
          };
        }

        if (!discovery.authorizationEndpoint || !discovery.tokenEndpoint) {
          return yield* new BadRequestError({
            message:
              "MCP server requires auth but did not expose authorization_endpoint / token_endpoint. Use Bearer token registration instead.",
          });
        }

        const safeAuthEndpoint = yield* Effect.try({
          try: () =>
            assertSafeExternalUrl(discovery.authorizationEndpoint as string, {
              allowLocalHttp,
              label: "OAuth authorization endpoint",
            }),
          catch: (cause) =>
            new BadRequestError({
              message:
                cause instanceof Error ? cause.message : "Invalid OAuth authorization endpoint.",
            }),
        });
        yield* Effect.try({
          try: () =>
            assertSafeExternalUrl(discovery.tokenEndpoint as string, {
              allowLocalHttp,
              label: "OAuth token endpoint",
            }),
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Invalid OAuth token endpoint.",
            }),
        });

        const apiBase = (appEnv.env.BETTER_AUTH_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
        const redirectUri = `${apiBase}/api/v1/integrations/mcp/oauth/callback`;

        let clientId = "";
        let clientSecret: string | null = null;

        if (discovery.registrationEndpoint) {
          const registered = yield* Effect.tryPromise({
            try: () =>
              registerDynamicOAuthClient(
                discovery.registrationEndpoint as string,
                redirectUri,
                "TrackerDo",
                { allowLocalHttp },
              ),
            catch: (cause) => {
              const rawMsg =
                cause instanceof Error
                  ? cause.message
                  : "Dynamic OAuth client registration with MCP server failed.";
              const redirectHint = /invalid_redirect_uri/i.test(rawMsg)
                ? ` This MCP server only allows pre-approved OAuth redirect URIs and rejected ${redirectUri}. Ask the provider to allowlist that callback URI, or switch to API Key / Token and select Raw API Key.`
                : "";
              return new BadRequestError({ message: `${rawMsg}${redirectHint}` });
            },
          });
          clientId = registered.clientId;
          clientSecret = registered.clientSecret;
        } else {
          // Server uses Client ID Metadata Documents (CIMD) rather than RFC 7591 registration
          const cimdUrl = resolveOAuthClientMetadataUrl(appEnv.env);
          if (!cimdUrl) {
            return yield* new BadRequestError({
              message:
                "This OAuth server uses Client ID Metadata Documents (CIMD), which requires a public HTTPS URL (localhost / 127.0.0.1 cannot be fetched by remote servers like Devin). Connect with an API Key instead, or set OAUTH_CLIENT_METADATA_URL / BETTER_AUTH_URL to a public https:// URL.",
            });
          }
          clientId = cimdUrl;
        }

        const pkce = yield* Effect.tryPromise({
          try: () => generatePkcePair(),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to generate PKCE pair",
            }),
        });

        const state = crypto.randomUUID();
        const pendingState: McpOAuthPendingState = {
          userId: user.id,
          organizationId: user.activeOrganizationId ?? null,
          provider: targetProvider,
          displayName,
          endpointUrl: endpoint,
          preferredToolName: payload.toolName?.trim() || null,
          resource: discovery.resource,
          tokenEndpoint: discovery.tokenEndpoint,
          clientId,
          clientSecret,
          codeVerifier: pkce.codeVerifier,
          redirectUri,
          scope,
          ownerProjectId,
        };

        yield* Effect.tryPromise({
          try: () =>
            appEnv.env.SESSION_KV.put(mcpOAuthStateKey(state), JSON.stringify(pendingState), {
              expirationTtl: 600,
            }),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to save OAuth state",
            }),
        });

        const authUrl = new URL(safeAuthEndpoint.toString());
        authUrl.searchParams.set("response_type", "code");
        authUrl.searchParams.set("client_id", clientId);
        authUrl.searchParams.set("redirect_uri", redirectUri);
        authUrl.searchParams.set("state", state);
        authUrl.searchParams.set("code_challenge", pkce.codeChallenge);
        authUrl.searchParams.set("code_challenge_method", pkce.method);
        authUrl.searchParams.set("resource", discovery.resource);
        if (discovery.scopesSupported.length > 0) {
          authUrl.searchParams.set("scope", discovery.scopesSupported.slice(0, 8).join(" "));
        }

        return {
          requiresOAuth: true,
          authUrl: authUrl.toString(),
          integration: null,
        };
      }),

      discoverMcpTools: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const found = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!found) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        if (found.provider !== "mcp" || !found.endpointUrl) {
          return yield* new BadRequestError({
            message: "Tool discovery is only supported for MCP servers.",
          });
        }

        const tools = yield* Effect.tryPromise({
          try: async () => {
            try {
              return await discoverMcpTools(
                found.endpointUrl as string,
                found.encryptedCredentials,
                {
                  onCredentialsRefreshed: async (updatedRaw) => {
                    await appEnv.env.DB.prepare(
                      "UPDATE integrations SET encrypted_credentials = ?1, updated_at = ?2 WHERE id = ?3",
                    )
                      .bind(updatedRaw, Math.floor(Date.now() / 1000), found.id)
                      .run();
                  },
                },
              );
            } catch (err) {
              const msg = err instanceof Error ? err.message : "Failed to discover MCP tools";
              await recordIntegrationSyncError(appEnv.env.DB, found.id, msg).catch(() => undefined);
              throw err;
            }
          },
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Failed to discover MCP tools",
            }),
        });

        const selectedTool = resolveValidMcpTool(found.toolName, tools);
        const nextCfg = mergeConfigJsonError(found.configJson, null, { tools });

        yield* dbService
          .use(async (db) => {
            await db
              .update(integrations)
              .set({
                toolName: selectedTool,
                configJson: nextCfg,
                status: "connected",
                updatedAt: new Date(),
              })
              .where(eq(integrations.id, found.id));
          })
          .pipe(Effect.mapError(toInternalError));

        return {
          tools: tools.map((t) => {
            const requiredArgs = getRequiredMcpToolArgs(t);
            return {
              name: t.name,
              description: t.description,
              readOnly: t.readOnly,
              ...(requiredArgs.length > 0 ? { requiredArgs } : {}),
            };
          }),
          selectedTool,
        };
      }),

      planMcpSync: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const found = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!found) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        if (found.provider !== "mcp" || !found.endpointUrl) {
          return yield* new BadRequestError({
            message: "AI Sync Plan is only supported for Custom MCP servers.",
          });
        }

        const existingCfg = parseJsonSafe<{ tools?: DiscoveredMcpTool[] }>(found.configJson, {});
        let tools = Array.isArray(existingCfg.tools) ? existingCfg.tools : [];
        if (tools.length === 0) {
          tools = yield* Effect.tryPromise({
            try: () =>
              discoverMcpTools(found.endpointUrl as string, found.encryptedCredentials, {
                onCredentialsRefreshed: async (updatedRaw) => {
                  await appEnv.env.DB.prepare(
                    "UPDATE integrations SET encrypted_credentials = ?1, updated_at = ?2 WHERE id = ?3",
                  )
                    .bind(updatedRaw, Math.floor(Date.now() / 1000), found.id)
                    .run();
                },
              }),
            catch: (cause) =>
              new BadRequestError({
                message: cause instanceof Error ? cause.message : "Failed to discover MCP tools",
              }),
          });
        }

        const plan = yield* Effect.tryPromise({
          try: () => generateMcpSyncPlan(appEnv.env, user.id, found.displayName, tools),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to plan MCP sync",
            }),
        });

        const nextTool =
          plan.mode === "tasks" && plan.steps.length > 0 ? MCP_AI_SYNC_TOOL : MCP_BRAIN_ONLY_TOOL;
        const nextCfg = mergeConfigJsonError(found.configJson, null, {
          tools,
          syncPlan: plan,
        });

        const updated = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .update(integrations)
              .set({
                toolName: nextTool,
                configJson: nextCfg,
                status: "connected",
                updatedAt: new Date(),
              })
              .where(eq(integrations.id, found.id))
              .returning();
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!updated) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        return serializeIntegration(updated);
      }),

      updateTool: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const nextTool = payload.toolName.trim();
        if (!nextTool) {
          return yield* new BadRequestError({ message: "toolName is required." });
        }

        const updated = yield* dbService
          .use(async (db) => {
            const [existing] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            if (!existing) return null;
            const nextCfg = mergeConfigJsonError(existing.configJson, null);
            const [row] = await db
              .update(integrations)
              .set({
                toolName: nextTool,
                configJson: nextCfg,
                status: "connected",
                updatedAt: new Date(),
              })
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .returning();
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!updated) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        return serializeIntegration(updated);
      }),

      setBrainSearch: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const found = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!found) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        if (found.provider !== "mcp") {
          return yield* new BadRequestError({
            message: "AI Brain live search toggle is only supported for MCP servers.",
          });
        }

        let prevCfg: Record<string, unknown> = {};
        if (found.configJson) {
          try {
            prevCfg = JSON.parse(found.configJson) as Record<string, unknown>;
          } catch {
            prevCfg = {};
          }
        }
        const nextCfg = JSON.stringify({
          ...prevCfg,
          aiBrainEnabled: payload.enabled,
        });

        const updated = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .update(integrations)
              .set({ configJson: nextCfg, updatedAt: new Date() })
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .returning();
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!updated) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        return serializeIntegration(updated);
      }),

      importMeetingTasks: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const found = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!found) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        if (found.provider !== "mcp" || !found.endpointUrl) {
          return yield* new BadRequestError({
            message: "Meeting task import is only supported for connected MCP servers.",
          });
        }

        return yield* Effect.tryPromise({
          try: async () => {
            const batchLabel =
              typeof payload.offset === "number" && payload.offset > 0
                ? `batch from #${payload.offset + 1}`
                : `${payload.days ?? 30}d scan`;
            const job = await createBackgroundJob(appEnv.env.DB, {
              userId: user.id,
              kind: "meeting_import",
              title: `Import meetings: ${found.displayName}`,
              sourceProvider: "mcp",
              integrationId: found.id,
              status: "running",
              stage: `Scanning meetings (${batchLabel})…`,
              actionUrl: "/tasks",
            }).catch(() => null);
            try {
              const res = await importMeetingTasksFromMcp({
                env: appEnv.env,
                rawDb: appEnv.env.DB,
                userId: user.id,
                projectId: found.ownerProjectId ?? null,
                fallbackUserName: user.name,
                fallbackUserEmail: user.email,
                integration: {
                  id: found.id,
                  userId: found.userId,
                  provider: found.provider,
                  displayName: found.displayName,
                  endpointUrl: found.endpointUrl,
                  toolName: found.toolName,
                  encryptedCredentials: found.encryptedCredentials,
                  configJson: found.configJson,
                  lastSyncedAt: found.lastSyncedAt,
                },
                days: payload.days,
                meetingQuery: payload.meetingQuery,
                offset: payload.offset,
                maxMeetings: payload.maxMeetings,
                includeTranscript: payload.includeTranscript,
                fullSync: payload.fullSync,
              });
              if (job) {
                await completeBackgroundJob(
                  appEnv.env.DB,
                  job.id,
                  `Scanned ${res.meetingsScanned}/${res.totalMeetingsFound} meeting(s); imported ${res.tasksImported} task(s)${res.hasMore ? " (more batches available)" : ""}.`,
                  {
                    progressCurrent: res.meetingsScanned,
                    progressTotal: Math.max(res.meetingsScanned, res.totalMeetingsFound),
                  },
                ).catch(() => undefined);
              }
              return res;
            } catch (err) {
              const msg =
                err instanceof Error
                  ? err.message
                  : "Failed to import tasks from meeting MCP server.";
              if (job) {
                await failBackgroundJob(appEnv.env.DB, job.id, msg).catch(() => undefined);
              }
              await recordIntegrationSyncError(appEnv.env.DB, found.id, msg).catch(() => undefined);
              throw err;
            }
          },
          catch: (cause) =>
            new BadRequestError({
              message:
                cause instanceof Error
                  ? cause.message
                  : "Failed to import tasks from meeting MCP server.",
            }),
        });
      }),

      listGitHubRepos: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const found = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!found) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        if (found.provider !== "github") {
          return yield* new BadRequestError({
            message: "Repository listing is only supported for GitHub integrations.",
          });
        }

        const cacheKey = `github:repos:${found.id}`;
        const cachedRaw = yield* Effect.tryPromise({
          try: () => appEnv.env.SESSION_KV.get(cacheKey),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));

        if (cachedRaw) {
          try {
            const parsed = JSON.parse(cachedRaw) as Array<{
              fullName: string;
              name: string;
              owner: string;
              isPrivate: boolean;
              pushedAt: string | null;
            }>;
            if (Array.isArray(parsed)) {
              return { repos: parsed, cached: true };
            }
          } catch {
            // fall through to live fetch
          }
        }

        const repos = yield* Effect.tryPromise({
          try: async () => {
            const byFullName = new Map<
              string,
              {
                fullName: string;
                name: string;
                owner: string;
                isPrivate: boolean;
                pushedAt: string | null;
              }
            >();

            try {
              const refreshed = await refreshOAuthIfNeeded(found.encryptedCredentials, {
                onRefreshed: async (updatedRaw) => {
                  await appEnv.env.DB.prepare(
                    "UPDATE integrations SET encrypted_credentials = ?1, updated_at = ?2 WHERE id = ?3",
                  )
                    .bind(updatedRaw, Math.floor(Date.now() / 1000), found.id)
                    .run();
                },
              });
              const authHeaders = buildAuthorizationHeader(refreshed.creds);
              if (authHeaders.Authorization) {
                const liveRepos = await fetchGitHubRepositories(authHeaders);
                for (const r of liveRepos) {
                  byFullName.set(r.fullName.toLowerCase(), r);
                }
              }
            } catch {
              // Fall back to synced repo names from D1 if live token lacks repo list scope
            }

            const syncedRows = await appEnv.env.DB.prepare(
              "SELECT external_id, metadata_json FROM external_tasks WHERE user_id = ?1 AND provider = 'github' ORDER BY updated_at DESC LIMIT 200",
            )
              .bind(user.id)
              .all<{ external_id: string; metadata_json: string | null }>();

            for (const row of syncedRows.results ?? []) {
              let repoName = "";
              if (row.metadata_json) {
                try {
                  const meta = JSON.parse(row.metadata_json) as { repo?: string };
                  if (typeof meta.repo === "string") repoName = meta.repo.trim();
                } catch {
                  // ignore
                }
              }
              if (!repoName && row.external_id.includes("/") && row.external_id.includes("#")) {
                repoName = row.external_id.split("#")[0]?.trim() ?? "";
              }
              if (repoName && !byFullName.has(repoName.toLowerCase())) {
                const [owner = "", name = repoName] = repoName.split("/");
                byFullName.set(repoName.toLowerCase(), {
                  fullName: repoName,
                  name,
                  owner,
                  isPrivate: false,
                  pushedAt: null,
                });
              }
            }

            const list = Array.from(byFullName.values());
            if (list.length > 0) {
              await appEnv.env.SESSION_KV.put(cacheKey, JSON.stringify(list), {
                expirationTtl: 300,
              }).catch(() => undefined);
            }
            return list;
          },
          catch: (err) =>
            new InternalServerError({
              message: err instanceof Error ? err.message : "Could not load GitHub repositories",
            }),
        });

        return { repos, cached: false };
      }),

      listResources: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const found = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!found) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }

        return yield* Effect.tryPromise({
          try: async () => {
            const refreshed = await refreshOAuthIfNeeded(found.encryptedCredentials, {
              onRefreshed: async (updatedRaw) => {
                await appEnv.env.DB.prepare(
                  "UPDATE integrations SET encrypted_credentials = ?1, updated_at = ?2 WHERE id = ?3",
                )
                  .bind(updatedRaw, Math.floor(Date.now() / 1000), found.id)
                  .run();
              },
            });
            const authHeaders = buildAuthorizationHeader(refreshed.creds);
            const resources: ProviderResourceOption[] = [];
            let warning: string | null = null;

            if (found.provider === "github") {
              if (authHeaders.Authorization) {
                const repos = await fetchGitHubRepositories(authHeaders).catch(() => []);
                for (const r of repos) {
                  resources.push({
                    id: r.fullName,
                    name: r.fullName,
                    kind: "github_repo",
                    subtitle: r.isPrivate ? "Private repo" : "Public repo",
                    metaJson: JSON.stringify({ owner: r.owner, name: r.name }),
                  });
                }
              }
            } else if (found.provider === "jira") {
              const jiraOut = await fetchJiraBoardsAndProjects(
                { endpointUrl: found.endpointUrl, configJson: found.configJson },
                authHeaders,
              );
              resources.push(...jiraOut.resources);
              warning = jiraOut.warning;
            } else if (found.provider === "gtasks") {
              const lists = await fetchGoogleTaskLists(authHeaders).catch((err) => {
                warning = err instanceof Error ? err.message : "Could not load Google Task lists.";
                return [] as ProviderResourceOption[];
              });
              resources.push(...lists);
            } else if (found.provider === "slack") {
              const slackCfg = extractSlackClientConfig(found);
              if (slackCfg) {
                const targets = await listSlackTargets(slackCfg).catch((err) => {
                  warning = err instanceof Error ? err.message : "Could not load Slack channels.";
                  return { channels: [], users: [], warning: null };
                });
                for (const ch of targets.channels) {
                  resources.push({
                    id: ch.id,
                    name: ch.label,
                    kind: "slack_channel",
                    subtitle: ch.handle ?? "Slack channel",
                    metaJson: null,
                  });
                }
              }
            }

            return {
              integrationId: found.id,
              provider: found.provider,
              resources,
              warning,
            };
          },
          catch: (err) =>
            new BadRequestError({
              message: err instanceof Error ? err.message : "Failed to load integration resources.",
            }),
        });
      }),

      updateScope: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const updated = yield* dbService
          .use(async (db) => {
            const [existing] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            if (!existing) return null;
            const nextOwner =
              payload.scope === "global"
                ? null
                : (payload.ownerProjectId ?? existing.ownerProjectId ?? null);
            const [row] = await db
              .update(integrations)
              .set({
                scope: payload.scope,
                ownerProjectId: nextOwner,
                updatedAt: new Date(),
              })
              .where(eq(integrations.id, existing.id))
              .returning();
            if (!row) return null;
            const binds = await db
              .select({ projectId: projectIntegrations.projectId })
              .from(projectIntegrations)
              .where(
                and(
                  eq(projectIntegrations.userId, user.id),
                  eq(projectIntegrations.integrationId, row.id),
                  eq(projectIntegrations.enabled, true),
                ),
              );
            return serializeIntegration(row, Array.from(new Set(binds.map((b) => b.projectId))));
          })
          .pipe(Effect.mapError(toInternalError));

        if (!updated) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        return updated;
      }),

      syncGitHub: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const found = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!found) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        if (found.provider !== "github") {
          return yield* new BadRequestError({
            message: "GitHub PR sync is only supported for GitHub integrations.",
          });
        }

        const days = Math.min(90, Math.max(1, Math.round(payload.days ?? 30)));
        const repos = (payload.repos ?? []).map((r) => r.trim()).filter(Boolean);
        const includeIssues = payload.includeIssues !== false;
        const sinceIso = resolveIncrementalSince(found.lastSyncedAt, payload.fullSync);

        const syncJob = yield* Effect.tryPromise({
          try: () =>
            createBackgroundJob(appEnv.env.DB, {
              userId: user.id,
              kind: "github_sync",
              title: `GitHub PR & Issue sync (${found.displayName})`,
              sourceProvider: "github",
              integrationId: found.id,
              status: "running",
              stage: `Fetching GitHub PRs${includeIssues ? " & issues" : ""} (${days}d)…`,
              progressCurrent: 0,
              progressTotal: 2,
              actionUrl: "/tasks",
            }),
          catch: () => new InternalServerError({ message: "skip" }),
        }).pipe(Effect.orElseSucceed(() => null));

        const syncBatch = yield* Effect.tryPromise({
          try: async () => {
            try {
              const refreshed = await refreshOAuthIfNeeded(found.encryptedCredentials, {
                onRefreshed: async (updatedRaw) => {
                  await appEnv.env.DB.prepare(
                    "UPDATE integrations SET encrypted_credentials = ?1, updated_at = ?2 WHERE id = ?3",
                  )
                    .bind(updatedRaw, Math.floor(Date.now() / 1000), found.id)
                    .run();
                },
              });
              if (refreshed.isExpired && refreshed.refreshError) {
                throw new Error(refreshed.refreshError);
              }
              const authHeaders = buildAuthorizationHeader(refreshed.creds);
              if (!authHeaders.Authorization) {
                throw new Error("GitHub integration is missing credentials.");
              }
              const batch = await fetchGitHubPullRequestsAndIssues({
                authHeaders,
                days,
                repos: repos.length > 0 ? repos : undefined,
                includeIssues,
                since: sinceIso,
              });
              if (syncJob) {
                await updateBackgroundJob(appEnv.env.DB, syncJob.id, {
                  stage: `Saving ${batch.prs.length} PR(s) & ${batch.issues.length} issue(s)…`,
                  progressCurrent: 1,
                  progressTotal: 2,
                }).catch(() => undefined);
              }
              return { batch, updatedCredentials: refreshed.updatedRaw };
            } catch (err) {
              const msg =
                err instanceof Error ? err.message : "Failed to sync GitHub PRs and issues.";
              if (syncJob) {
                await failBackgroundJob(appEnv.env.DB, syncJob.id, msg).catch(() => undefined);
              }
              await recordIntegrationSyncError(appEnv.env.DB, found.id, msg).catch(() => undefined);
              throw err;
            }
          },
          catch: (cause) =>
            new BadRequestError({
              message:
                cause instanceof Error ? cause.message : "Failed to sync GitHub PRs and issues.",
            }),
        });

        const allPulled = [...syncBatch.batch.prs, ...syncBatch.batch.issues];

        return yield* dbService
          .use(async (db) => {
            const now = new Date();
            const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const targetProjectId = found.ownerProjectId ?? defaultProj.id;
            const savedTasks: ExternalTask[] = [];
            const savedPrAutoLinkInputs: Array<{
              id: string;
              projectId: string | null;
              provider: string;
              externalId: string;
              url: string | null;
              metadataJson: string | null;
              sourceDate: string | null;
            }> = [];

            const existingGithubMetaRows = await db
              .select({
                externalId: externalTasks.externalId,
                metadataJson: externalTasks.metadataJson,
              })
              .from(externalTasks)
              .where(and(eq(externalTasks.userId, user.id), eq(externalTasks.provider, "github")));
            const existingMetaByExtId = new Map(
              existingGithubMetaRows.map((r) => [r.externalId, r.metadataJson]),
            );

            const batches = chunkRowsForD1(allPulled, 11);

            for (const chunk of batches) {
              for (const task of chunk) {
                const parsedSource = task.sourceDate ? new Date(task.sourceDate) : null;
                const effectiveUpdatedAt =
                  parsedSource && !Number.isNaN(parsedSource.getTime()) ? parsedSource : now;
                const mergedMetaJson = mergeTaskMetadataPreservingUserFlags(
                  existingMetaByExtId.get(task.externalId),
                  task.metadataJson,
                );
                const [row] = await db
                  .insert(externalTasks)
                  .values({
                    userId: user.id,
                    projectId: targetProjectId,
                    integrationId: found.id,
                    provider: "github",
                    externalId: task.externalId,
                    title: task.title,
                    status: task.status,
                    url: task.url,
                    metadataJson: mergedMetaJson,
                    mcpServerName: null,
                    syncedAt: now,
                    updatedAt: effectiveUpdatedAt,
                  })
                  .onConflictDoUpdate({
                    target: [
                      externalTasks.userId,
                      externalTasks.provider,
                      externalTasks.externalId,
                    ],
                    set: {
                      integrationId: found.id,
                      title: task.title,
                      status: task.status,
                      url: task.url,
                      metadataJson: mergedMetaJson,
                      syncedAt: now,
                      updatedAt: effectiveUpdatedAt,
                    },
                  })
                  .returning();

                if (row) {
                  const sourceDate = resolveTaskSourceDate(row);
                  savedTasks.push({
                    id: row.id,
                    provider: row.provider,
                    externalId: row.externalId,
                    title: row.title,
                    status: row.status,
                    url: row.url,
                    projectId: row.projectId ?? null,
                    metadataJson: row.metadataJson,
                    mcpServerName: row.mcpServerName,
                    sourceDate,
                    syncedAt: row.syncedAt.toISOString(),
                    updatedAt: row.updatedAt.toISOString(),
                  });
                  savedPrAutoLinkInputs.push({
                    id: row.id,
                    projectId: row.projectId ?? targetProjectId,
                    provider: row.provider,
                    externalId: row.externalId,
                    url: row.url,
                    metadataJson: row.metadataJson,
                    sourceDate,
                  });
                }
              }
            }

            // Auto-merge synced GitHub PRs into tasks Devin is working on (before worklog auto-linking so parent task links cleanly)
            const devinMergedCount = await autoMergeSyncedPrsWithDevinTasks(
              appEnv.env.DB,
              user.id,
              savedPrAutoLinkInputs,
            ).catch(() => 0);

            // Auto-link synced GitHub PRs to their created-date daily worklog (respecting user unlinks)
            await autoLinkGitHubPrsToCreatedWorklog(
              appEnv.env.DB,
              user.id,
              savedPrAutoLinkInputs,
            ).catch(() => 0);

            // Auto-link newly synced PRs to existing tasks when an exact ticket key matches
            let autoLinkedCount = devinMergedCount;
            const savedPrTasks = savedTasks.filter((t) => {
              if (!t.metadataJson) return false;
              try {
                const m = JSON.parse(t.metadataJson) as { kind?: string; isPr?: boolean };
                return m.kind === "github_pr" || m.isPr === true;
              } catch {
                return false;
              }
            });

            if (savedPrTasks.length > 0) {
              const allUserRows = await db
                .select()
                .from(externalTasks)
                .where(eq(externalTasks.userId, user.id))
                .limit(200);

              const candidateTasks: ExternalTask[] = allUserRows
                .filter((row) => {
                  if (row.provider !== "github") return true;
                  try {
                    const m = row.metadataJson
                      ? (JSON.parse(row.metadataJson) as { kind?: string; isPr?: boolean })
                      : null;
                    return !(m?.kind === "github_pr" || m?.isPr === true);
                  } catch {
                    return true;
                  }
                })
                .map((row) => ({
                  id: row.id,
                  provider: row.provider,
                  externalId: row.externalId,
                  title: row.title,
                  status: row.status,
                  url: row.url,
                  metadataJson: row.metadataJson,
                  mcpServerName: row.mcpServerName,
                  updatedAt: row.updatedAt.toISOString(),
                }));

              for (const task of candidateTasks) {
                const matches = matchPrsForTask(task, savedPrTasks, [], 3).filter(
                  (m) => m.exactKeyMatch,
                );
                for (const match of matches) {
                  const merged = await mergePrRowIntoParentTask(
                    appEnv.env.DB,
                    user.id,
                    task.id,
                    match.prTask.id,
                    { linkSource: "auto", autoMergedByDevin: false },
                  );
                  if (merged) autoLinkedCount++;
                }
              }
            }

            let prevCfg: Record<string, unknown> = {};
            if (found.configJson) {
              try {
                prevCfg = JSON.parse(found.configJson) as Record<string, unknown>;
              } catch {
                prevCfg = {};
              }
            }
            const resolvedLogin =
              syncBatch.batch.login ??
              (typeof prevCfg.login === "string" && prevCfg.login.trim()
                ? prevCfg.login.trim()
                : null);

            const prsRemoved = await pruneNonAuthoredGitHubPrs(
              appEnv.env.DB,
              user.id,
              resolvedLogin,
            );

            const nextCfg = mergeConfigJsonError(found.configJson, null, {
              login: resolvedLogin,
              days,
              repos,
              includeIssues,
            });

            await db
              .update(integrations)
              .set({
                status: "connected",
                lastSyncedAt: now,
                configJson: nextCfg,
                updatedAt: now,
                ...(syncBatch.updatedCredentials
                  ? { encryptedCredentials: syncBatch.updatedCredentials }
                  : {}),
              })
              .where(eq(integrations.id, found.id));

            await createInAppNotification(appEnv.env.DB, {
              userId: user.id,
              kind: "system",
              title: `GitHub sync complete (${syncBatch.batch.prs.length} PRs, ${syncBatch.batch.issues.length} issues)`,
              body: `Synced authored GitHub PRs & issues${resolvedLogin ? ` for @${resolvedLogin}` : ""}${sinceIso ? ` since ${sinceIso.slice(0, 16).replace("T", " ")} UTC` : ""}${autoLinkedCount > 0 ? ` and auto-linked ${autoLinkedCount} PR(s) to tasks` : ""}${prsRemoved > 0 ? `. Removed ${prsRemoved} non-authored PR${prsRemoved === 1 ? "" : "s"}` : ""}.`,
              actionUrl: "/tasks",
            }).catch(() => undefined);

            if (syncJob) {
              await completeBackgroundJob(
                appEnv.env.DB,
                syncJob.id,
                `Synced ${syncBatch.batch.prs.length} PR(s) & ${syncBatch.batch.issues.length} issue(s)${autoLinkedCount > 0 ? `, auto-linked ${autoLinkedCount}` : ""}.`,
                { progressCurrent: 2, progressTotal: 2 },
              ).catch(() => undefined);
            }

            return {
              integrationId: found.id,
              login: resolvedLogin,
              prsSynced: syncBatch.batch.prs.length,
              prsRemoved,
              issuesSynced: syncBatch.batch.issues.length,
              autoLinkedCount,
              syncedSince: sinceIso,
              tasks: savedTasks,
            };
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      pruneGitHubPrs: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const found = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!found) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        if (found.provider !== "github") {
          return yield* new BadRequestError({
            message: "PR cleanup is only supported for GitHub integrations.",
          });
        }

        let prevCfg: Record<string, unknown> = {};
        if (found.configJson) {
          try {
            prevCfg = JSON.parse(found.configJson) as Record<string, unknown>;
          } catch {
            prevCfg = {};
          }
        }
        let resolvedLogin =
          typeof prevCfg.login === "string" && prevCfg.login.trim() ? prevCfg.login.trim() : null;

        if (!resolvedLogin && found.encryptedCredentials) {
          const liveLogin = yield* Effect.tryPromise({
            try: async () => {
              const refreshed = await refreshOAuthIfNeeded(found.encryptedCredentials);
              const authHeaders = buildAuthorizationHeader(refreshed.creds);
              return fetchGitHubViewerLogin(authHeaders);
            },
            catch: () => new BadRequestError({ message: "skip" }),
          }).pipe(Effect.orElseSucceed(() => null));
          if (liveLogin) {
            resolvedLogin = liveLogin;
          }
        }

        const removedCount = yield* dbService
          .use(async (db) => {
            const removed = await pruneNonAuthoredGitHubPrs(appEnv.env.DB, user.id, resolvedLogin);
            if (resolvedLogin && prevCfg.login !== resolvedLogin) {
              await db
                .update(integrations)
                .set({
                  configJson: mergeConfigJsonError(found.configJson, null, {
                    login: resolvedLogin,
                  }),
                  updatedAt: new Date(),
                })
                .where(eq(integrations.id, found.id));
            }
            return removed;
          })
          .pipe(Effect.mapError(toInternalError));

        return {
          integrationId: found.id,
          login: resolvedLogin,
          removedCount,
        };
      }),

      remove: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const deleted = yield* dbService
          .use(async (db) => {
            const rows = await db
              .delete(integrations)
              .where(and(eq(integrations.id, params.id), eq(integrations.userId, user.id)))
              .returning({ id: integrations.id });
            return rows.length > 0;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!deleted) {
          return yield* new NotFoundError({ message: `Integration ${params.id} not found` });
        }
        return { ok: true };
      }),

      triggerSync: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const workflowId = `sync-${crypto.randomUUID()}`;
        const scopedProjectId =
          payload.projectId && payload.projectId !== "all" && payload.projectId !== "inbox"
            ? payload.projectId
            : undefined;
        const createdJob = yield* Effect.tryPromise({
          try: () =>
            createBackgroundJob(appEnv.env.DB, {
              userId: user.id,
              projectId: scopedProjectId ?? null,
              kind: "task_sync",
              title: payload.provider
                ? `Sync ${payload.provider.toUpperCase()} tasks`
                : scopedProjectId
                  ? "Sync project sources"
                  : "Sync all connected sources",
              sourceProvider: payload.provider ?? "all",
              integrationId: payload.integrationId ?? null,
              externalRunId: workflowId,
              status: "queued",
              stage: "Queued sync workflow…",
              actionUrl: "/tasks",
            }),
          catch: () => new InternalServerError({ message: "skip" }),
        }).pipe(Effect.orElseSucceed(() => null));

        yield* Effect.tryPromise({
          try: () =>
            appEnv.env.TASK_SYNC_WORKFLOW.create({
              id: workflowId,
              params: {
                userId: user.id,
                provider: payload.provider,
                integrationId: payload.integrationId,
                projectId: scopedProjectId,
                bindingId: payload.bindingId,
                fullSync: payload.fullSync,
                jobId: createdJob?.id,
              },
            }),
          catch: (cause) =>
            new InternalServerError({
              message:
                cause instanceof Error ? cause.message : "Failed to trigger TaskSyncWorkflow",
            }),
        });
        yield* Effect.tryPromise({
          try: () =>
            createInAppNotification(appEnv.env.DB, {
              userId: user.id,
              kind: "system",
              title: payload.provider
                ? `Task sync started (${payload.provider.toUpperCase()})`
                : "Task sync started across all sources",
              body: `Background sync workflow ${workflowId.slice(0, 14)} is pulling your latest tasks and PRs.`,
              actionUrl: "/agents?tab=live",
            }),
          catch: () => new InternalServerError({ message: "skip" }),
        }).pipe(Effect.ignore);
        return {
          queued: true,
          workflowId,
        };
      }),

      syncStatus: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const result = yield* Effect.tryPromise({
          try: async () => {
            const instance = await appEnv.env.TASK_SYNC_WORKFLOW.get(params.workflowId);
            const info = await instance.status();
            const output =
              info.output && typeof info.output === "object"
                ? (info.output as {
                    userId?: string;
                    integrationsProcessed?: number;
                    tasksSynced?: number;
                    failedCount?: number;
                    failures?: SyncFailureItem[];
                  })
                : null;
            if (output?.userId && output.userId !== user.id) {
              return null;
            }
            const errMsg =
              typeof info.error === "string"
                ? info.error
                : info.error && typeof info.error === "object" && "message" in info.error
                  ? String((info.error as { message?: unknown }).message ?? "")
                  : null;
            return {
              workflowId: params.workflowId,
              status: info.status,
              error: errMsg || null,
              integrationsProcessed: output?.integrationsProcessed,
              tasksSynced: output?.tasksSynced,
              failedCount: output?.failedCount,
              failures: output?.failures,
            };
          },
          catch: (cause) =>
            new NotFoundError({
              message:
                cause instanceof Error
                  ? cause.message
                  : `Sync workflow ${params.workflowId} not found`,
            }),
        });

        if (!result) {
          return yield* new NotFoundError({
            message: `Sync workflow ${params.workflowId} not found`,
          });
        }
        return result;
      }),
    });
  }),
);

export const ExportHandlers = HttpApiBuilder.group(TrackerDoApi, "exports", (handlers) =>
  Effect.succeed(
    handlers.handleAll({
      download: Effect.fn(function* () {
        yield* CurrentUser;
        return "date,hours_logged,mood,leave_duration,leave_kind,word_count\n";
      }),
    }),
  ),
);
