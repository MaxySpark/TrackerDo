import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  NotFoundError,
  type ProjectDetail,
  TooManyRequestsError,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import {
  DbService,
  externalTasks,
  integrations,
  projectIntegrations,
  projects,
} from "@trackerdo/db";
import { and, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { generateProjectUpdateDraft } from "../ai-engine.js";
import { createApprovalRequest } from "../approvals.js";
import { createBackgroundJob } from "../background-jobs.js";
import { AppEnv } from "../env.js";
import {
  dispatchSlackReminder,
  extractSlackConnectionMeta,
  loadUserSlackIntegration,
} from "../integration-helpers.js";
import {
  computeProjectHoursBreakdown,
  ensureUserDefaultProject,
  generateUniqueProjectSlug,
  inferBindingRoleFromProvider,
  listUserProjectSummaries,
  loadProjectBindingsWithIntegrations,
  parseProjectCommsConfig,
  parseProjectDevinConfig,
  parseProjectFilterConfig,
  resolveProjectByRef,
  serializeProjectBinding,
} from "../project-helpers.js";
import { checkUserAiRateLimit } from "../signup-security.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

async function loadProjectDetail(
  rawDb: D1Database,
  userId: string,
  projectId: string,
): Promise<ProjectDetail | null> {
  const summaries = await listUserProjectSummaries(rawDb, userId, true);
  const project = summaries.find((p) => p.id === projectId);
  if (!project) return null;
  const bindings = await loadProjectBindingsWithIntegrations(rawDb, userId, project.id);
  return { project, bindings };
}

export const ProjectHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "projects",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      list: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const includeArchived = query.includeArchived === "true" || query.includeArchived === "1";
        return yield* Effect.tryPromise({
          try: () => listUserProjectSummaries(appEnv.env.DB, user.id, includeArchived),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to list projects",
            }),
        });
      }),

      create: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const name = payload.name.trim();
        if (!name) {
          return yield* new BadRequestError({ message: "Project name is required." });
        }

        return yield* Effect.tryPromise({
          try: async () => {
            await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const slug = await generateUniqueProjectSlug(
              appEnv.env.DB,
              user.id,
              payload.slug?.trim() || name,
            );
            const now = new Date();
            const createdId = await dbService
              .use(async (db) => {
                if (payload.isDefault) {
                  await db
                    .update(projects)
                    .set({ isDefault: false, updatedAt: now })
                    .where(eq(projects.userId, user.id));
                }
                const existingCount = (
                  await db
                    .select({ id: projects.id })
                    .from(projects)
                    .where(eq(projects.userId, user.id))
                ).length;
                const [row] = await db
                  .insert(projects)
                  .values({
                    userId: user.id,
                    slug,
                    name: name.slice(0, 80),
                    description: (payload.description ?? "").trim().slice(0, 500),
                    kind: payload.kind ?? "personal",
                    icon: (payload.icon?.trim() || "layers").slice(0, 40),
                    color: (payload.color?.trim() || "#6346e8").slice(0, 24),
                    communicationProfile: payload.communicationProfile ?? "office_standup",
                    aiBrief: (payload.aiBrief ?? "").trim().slice(0, 4000),
                    columnLabelsJson: payload.columnLabels
                      ? JSON.stringify(payload.columnLabels)
                      : null,
                    voiceAliasesJson: payload.voiceAliases
                      ? JSON.stringify(
                          payload.voiceAliases
                            .map((a) => a.trim().toLowerCase())
                            .filter(Boolean)
                            .slice(0, 12),
                        )
                      : null,
                    sortOrder: existingCount,
                    isDefault: Boolean(payload.isDefault),
                    createdAt: now,
                    updatedAt: now,
                  })
                  .returning({ id: projects.id });
                if (!row) throw new Error("Failed to create project");
                return row.id;
              })
              .pipe(Effect.runPromise);

            const detail = await loadProjectDetail(appEnv.env.DB, user.id, createdId);
            if (!detail) throw new Error("Created project could not be loaded");
            return detail;
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to create project",
            }),
        });
      }),

      hoursBreakdown: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () =>
            computeProjectHoursBreakdown(appEnv.env.DB, user.id, {
              month: query.month?.trim() || undefined,
              date: query.date?.trim() || undefined,
            }),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to compute hours breakdown",
            }),
        });
      }),

      get: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const found = yield* Effect.tryPromise({
          try: async () => {
            await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const row = await resolveProjectByRef(appEnv.env.DB, user.id, params.idOrSlug);
            if (!row) return null;
            return loadProjectDetail(appEnv.env.DB, user.id, row.id);
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to load project",
            }),
        });

        if (!found) {
          return yield* new NotFoundError({ message: `Project "${params.idOrSlug}" not found.` });
        }
        return found;
      }),

      update: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const existing = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(projects)
              .where(and(eq(projects.id, params.id), eq(projects.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!existing) {
          return yield* new NotFoundError({ message: `Project ${params.id} not found.` });
        }

        if (payload.name !== undefined && !payload.name.trim()) {
          return yield* new BadRequestError({ message: "Project name cannot be empty." });
        }

        const now = new Date();
        const nextSlug =
          payload.slug?.trim() && payload.slug.trim() !== existing.slug
            ? yield* Effect.tryPromise({
                try: () =>
                  generateUniqueProjectSlug(
                    appEnv.env.DB,
                    user.id,
                    payload.slug?.trim() || existing.name,
                    existing.id,
                  ),
                catch: (cause) =>
                  new InternalServerError({
                    message: cause instanceof Error ? cause.message : "Slug check failed",
                  }),
              })
            : existing.slug;

        yield* dbService
          .use(async (db) => {
            if (payload.isDefault) {
              await db
                .update(projects)
                .set({ isDefault: false, updatedAt: now })
                .where(eq(projects.userId, user.id));
            }
            const patch: Partial<typeof projects.$inferInsert> = {
              slug: nextSlug,
              updatedAt: now,
            };
            if (payload.name !== undefined) patch.name = payload.name.trim().slice(0, 80);
            if (payload.description !== undefined) {
              patch.description = payload.description.trim().slice(0, 500);
            }
            if (payload.kind !== undefined) patch.kind = payload.kind;
            if (payload.icon !== undefined)
              patch.icon = payload.icon.trim().slice(0, 40) || "layers";
            if (payload.color !== undefined) {
              patch.color = payload.color.trim().slice(0, 24) || "#6346e8";
            }
            if (payload.communicationProfile !== undefined) {
              patch.communicationProfile = payload.communicationProfile;
            }
            if (payload.aiBrief !== undefined)
              patch.aiBrief = payload.aiBrief.trim().slice(0, 4000);
            if (payload.columnLabels !== undefined) {
              patch.columnLabelsJson = JSON.stringify(payload.columnLabels);
            }
            if (payload.voiceAliases !== undefined) {
              patch.voiceAliasesJson = JSON.stringify(
                payload.voiceAliases
                  .map((a) => a.trim().toLowerCase())
                  .filter(Boolean)
                  .slice(0, 12),
              );
            }
            if (payload.sortOrder !== undefined) patch.sortOrder = Math.round(payload.sortOrder);
            if (payload.isDefault !== undefined) patch.isDefault = payload.isDefault;
            if (payload.archived !== undefined) {
              patch.archivedAt = payload.archived ? now : null;
            }

            await db
              .update(projects)
              .set(patch)
              .where(and(eq(projects.id, existing.id), eq(projects.userId, user.id)));
          })
          .pipe(Effect.mapError(toInternalError));

        const detail = yield* Effect.tryPromise({
          try: () => loadProjectDetail(appEnv.env.DB, user.id, existing.id),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to reload project",
            }),
        });
        if (!detail) {
          return yield* new NotFoundError({ message: `Project ${params.id} not found.` });
        }
        return detail;
      }),

      remove: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const userProjects = yield* dbService
          .use(async (db) => db.select().from(projects).where(eq(projects.userId, user.id)))
          .pipe(Effect.mapError(toInternalError));

        const target = userProjects.find((p) => p.id === params.id);
        if (!target) {
          return yield* new NotFoundError({ message: `Project ${params.id} not found.` });
        }
        const remaining = userProjects.filter((p) => p.id !== target.id && !p.archivedAt);
        if (remaining.length === 0) {
          return yield* new BadRequestError({
            message:
              "You cannot delete your only active board. Rename it instead or create another board first.",
          });
        }

        const fallback = remaining.find((p) => p.isDefault) ?? remaining[0] ?? null;

        yield* dbService
          .use(async (db) => {
            if (fallback) {
              if (target.isDefault && !fallback.isDefault) {
                await db
                  .update(projects)
                  .set({ isDefault: true, updatedAt: new Date() })
                  .where(eq(projects.id, fallback.id));
              }
              // Zero data loss: safely move all tasks from deleted board into the fallback default board
              await db
                .update(externalTasks)
                .set({ projectId: fallback.id })
                .where(
                  and(eq(externalTasks.userId, user.id), eq(externalTasks.projectId, target.id)),
                );
            }
            await db
              .delete(projects)
              .where(and(eq(projects.id, target.id), eq(projects.userId, user.id)));
          })
          .pipe(Effect.mapError(toInternalError));

        return { ok: true, movedTasksToProjectId: fallback?.id ?? null };
      }),

      createBinding: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const [proj, integration] = yield* dbService
          .use(async (db) => {
            const [[p], [intRow]] = await Promise.all([
              db
                .select()
                .from(projects)
                .where(and(eq(projects.id, params.id), eq(projects.userId, user.id)))
                .limit(1),
              db
                .select()
                .from(integrations)
                .where(
                  and(eq(integrations.id, payload.integrationId), eq(integrations.userId, user.id)),
                )
                .limit(1),
            ]);
            return [p ?? null, intRow ?? null] as const;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!proj) {
          return yield* new NotFoundError({ message: `Project ${params.id} not found.` });
        }
        if (!integration) {
          return yield* new NotFoundError({
            message: `Integration ${payload.integrationId} not found.`,
          });
        }

        const role = payload.role ?? inferBindingRoleFromProvider(integration.provider);
        const now = new Date();
        const effectiveCommsConfig = (() => {
          if (integration.provider !== "slack") return payload.commsConfig ?? null;
          const slackMeta = extractSlackConnectionMeta(integration);
          const merged = {
            ...(payload.commsConfig ?? {}),
            ...(!payload.commsConfig?.slackTeamId && slackMeta.teamId
              ? { slackTeamId: slackMeta.teamId }
              : {}),
            ...(!payload.commsConfig?.defaultChannel && slackMeta.defaultTarget
              ? { defaultChannel: slackMeta.defaultTarget }
              : {}),
          };
          return Object.keys(merged).length > 0 ? merged : null;
        })();
        const created = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .insert(projectIntegrations)
              .values({
                userId: user.id,
                projectId: proj.id,
                integrationId: integration.id,
                role,
                label: (payload.label?.trim() || integration.displayName).slice(0, 100),
                filterConfigJson: payload.filterConfig
                  ? JSON.stringify(payload.filterConfig)
                  : null,
                devinConfigJson: payload.devinConfig ? JSON.stringify(payload.devinConfig) : null,
                commsConfigJson: effectiveCommsConfig ? JSON.stringify(effectiveCommsConfig) : null,
                enabled: payload.enabled ?? true,
                lastSyncedAt: null,
                createdAt: now,
                updatedAt: now,
              })
              .returning();
            if (!row) throw new Error("Failed to create project integration binding");
            return row;
          })
          .pipe(Effect.mapError(toInternalError));

        return serializeProjectBinding(created, integration);
      }),

      updateBinding: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const existing = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select({
                binding: projectIntegrations,
                integration: integrations,
              })
              .from(projectIntegrations)
              .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
              .where(
                and(
                  eq(projectIntegrations.id, params.bindingId),
                  eq(projectIntegrations.projectId, params.id),
                  eq(projectIntegrations.userId, user.id),
                ),
              )
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!existing) {
          return yield* new NotFoundError({ message: "Project integration binding not found." });
        }

        const now = new Date();
        const updated = yield* dbService
          .use(async (db) => {
            const patch: Partial<typeof projectIntegrations.$inferInsert> = { updatedAt: now };
            if (payload.role !== undefined) patch.role = payload.role;
            if (payload.label !== undefined) patch.label = payload.label.trim().slice(0, 100);
            if (payload.filterConfig !== undefined) {
              patch.filterConfigJson = JSON.stringify(payload.filterConfig);
              // Reset binding watermark when filters change so newly matched repos/boards pull cleanly
              patch.lastSyncedAt = null;
            }
            if (payload.devinConfig !== undefined) {
              patch.devinConfigJson = JSON.stringify(payload.devinConfig);
            }
            if (payload.commsConfig !== undefined) {
              const nextComms =
                existing.integration.provider === "slack" && !payload.commsConfig.slackTeamId
                  ? {
                      ...payload.commsConfig,
                      ...(extractSlackConnectionMeta(existing.integration).teamId
                        ? { slackTeamId: extractSlackConnectionMeta(existing.integration).teamId }
                        : {}),
                    }
                  : payload.commsConfig;
              patch.commsConfigJson = JSON.stringify(nextComms);
            }
            if (payload.enabled !== undefined) patch.enabled = payload.enabled;

            const [row] = await db
              .update(projectIntegrations)
              .set(patch)
              .where(eq(projectIntegrations.id, existing.binding.id))
              .returning();
            if (!row) throw new Error("Failed to update binding");
            return row;
          })
          .pipe(Effect.mapError(toInternalError));

        return serializeProjectBinding(updated, existing.integration);
      }),

      removeBinding: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const deleted = yield* dbService
          .use(async (db) => {
            const rows = await db
              .delete(projectIntegrations)
              .where(
                and(
                  eq(projectIntegrations.id, params.bindingId),
                  eq(projectIntegrations.projectId, params.id),
                  eq(projectIntegrations.userId, user.id),
                ),
              )
              .returning({ id: projectIntegrations.id });
            return rows.length > 0;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!deleted) {
          return yield* new NotFoundError({ message: "Project integration binding not found." });
        }
        return { ok: true };
      }),

      duplicateBinding: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const [source, targetProject] = yield* dbService
          .use(async (db) => {
            const [[src], [target]] = await Promise.all([
              db
                .select({
                  binding: projectIntegrations,
                  integration: integrations,
                })
                .from(projectIntegrations)
                .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
                .where(
                  and(
                    eq(projectIntegrations.id, params.bindingId),
                    eq(projectIntegrations.projectId, params.id),
                    eq(projectIntegrations.userId, user.id),
                  ),
                )
                .limit(1),
              db
                .select()
                .from(projects)
                .where(and(eq(projects.id, payload.targetProjectId), eq(projects.userId, user.id)))
                .limit(1),
            ]);
            return [src ?? null, target ?? null] as const;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!source) {
          return yield* new NotFoundError({ message: "Source integration binding not found." });
        }
        if (!targetProject) {
          return yield* new NotFoundError({
            message: `Target project ${payload.targetProjectId} not found.`,
          });
        }

        const mergedFilter = {
          ...parseProjectFilterConfig(source.binding.filterConfigJson),
          ...(payload.filterConfig ?? {}),
        };
        const mergedDevin = {
          ...parseProjectDevinConfig(source.binding.devinConfigJson),
          ...(payload.devinConfig ?? {}),
        };
        const mergedComms = {
          ...parseProjectCommsConfig(source.binding.commsConfigJson),
          ...(payload.commsConfig ?? {}),
        };

        const now = new Date();
        const cloned = yield* dbService
          .use(async (db) => {
            // If the underlying account was private to the source project, promote to global so both projects share it
            if (
              source.integration.scope === "project" &&
              targetProject.id !== source.binding.projectId
            ) {
              await db
                .update(integrations)
                .set({ scope: "global", updatedAt: now })
                .where(eq(integrations.id, source.integration.id));
            }
            const [row] = await db
              .insert(projectIntegrations)
              .values({
                userId: user.id,
                projectId: targetProject.id,
                integrationId: source.integration.id,
                role: source.binding.role,
                label: (
                  payload.label?.trim() ||
                  `${source.integration.displayName} (${targetProject.name})`
                ).slice(0, 100),
                filterConfigJson: JSON.stringify(mergedFilter),
                devinConfigJson:
                  Object.keys(mergedDevin).length > 0 ? JSON.stringify(mergedDevin) : null,
                commsConfigJson:
                  Object.keys(mergedComms).length > 0 ? JSON.stringify(mergedComms) : null,
                enabled: true,
                // Independent watermark starts fresh for the duplicated project filter!
                lastSyncedAt: null,
                createdAt: now,
                updatedAt: now,
              })
              .returning();
            if (!row) throw new Error("Failed to duplicate binding");
            return row;
          })
          .pipe(Effect.mapError(toInternalError));

        return serializeProjectBinding(cloned, {
          ...source.integration,
          scope:
            source.integration.scope === "project" && targetProject.id !== source.binding.projectId
              ? "global"
              : source.integration.scope,
        });
      }),

      sync: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const proj = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(projects)
              .where(and(eq(projects.id, params.id), eq(projects.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!proj) {
          return yield* new NotFoundError({ message: `Project ${params.id} not found.` });
        }

        const workflowId = crypto.randomUUID();
        const job = yield* Effect.tryPromise({
          try: () =>
            createBackgroundJob(appEnv.env.DB, {
              userId: user.id,
              projectId: proj.id,
              kind: "task_sync",
              title: `Sync ${proj.name} sources`,
              sourceProvider: "all",
              externalRunId: workflowId,
              status: "queued",
              stage: `Queued sync for ${proj.name}…`,
              actionUrl: "/tasks",
            }),
          catch: () => new InternalServerError({ message: "job-init-skip" }),
        }).pipe(Effect.orElseSucceed(() => null));

        yield* Effect.tryPromise({
          try: () =>
            appEnv.env.TASK_SYNC_WORKFLOW.create({
              id: workflowId,
              params: {
                userId: user.id,
                projectId: proj.id,
                bindingId: payload.bindingId,
                fullSync: payload.fullSync,
                jobId: job?.id,
              },
            }),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to queue project sync",
            }),
        });

        return { queued: true, workflowId };
      }),

      draftUpdate: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const proj = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(projects)
              .where(and(eq(projects.id, params.id), eq(projects.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!proj) {
          return yield* new NotFoundError({ message: `Project ${params.id} not found.` });
        }

        const aiLimit = yield* Effect.tryPromise({
          try: () => checkUserAiRateLimit(appEnv.env, user.id),
          catch: () => new InternalServerError({ message: "Failed to check AI rate limit" }),
        });
        if (!aiLimit.allowed) {
          return yield* new TooManyRequestsError({
            message: aiLimit.message,
            retryAfterSeconds: aiLimit.retryAfterSeconds,
          });
        }

        const draft = yield* Effect.tryPromise({
          try: () =>
            generateProjectUpdateDraft({
              env: appEnv.env,
              rawDb: appEnv.env.DB,
              userId: user.id,
              project: proj,
              tone: payload.tone,
              fromDate: payload.fromDate,
              toDate: payload.toDate,
              extraContext: payload.extraContext,
              timezone: user.timezone,
              workdayRolloverHour: user.workdayRolloverHour,
            }),
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Failed to draft project update",
            }),
        });

        let sentToSlack = false;
        let approvalId: string | null = null;

        if (payload.sendToSlack) {
          const slackConn = yield* Effect.tryPromise({
            try: () =>
              loadUserSlackIntegration(appEnv.env.DB, user.id, {
                integrationId: payload.integrationId?.trim() || null,
                projectId: proj.id,
              }),
            catch: () => new BadRequestError({ message: "Slack lookup failed" }),
          }).pipe(Effect.orElseSucceed(() => null));

          if (!slackConn) {
            return yield* new BadRequestError({
              message:
                "No Slack workspace is bound to this project board. Bind a Slack workspace to this board in Integrations, or choose a workspace before sending.",
            });
          }

          const target =
            payload.targetChannel?.trim() ||
            draft.suggestedTarget ||
            slackConn.clientConfig.defaultTarget ||
            null;

          if (payload.requireApproval) {
            const approval = yield* Effect.tryPromise({
              try: () =>
                createApprovalRequest(appEnv.env, {
                  requesterUserId: user.id,
                  projectId: proj.id,
                  kind: "standup_post",
                  title: `${proj.name}: ${draft.tone.replace(/_/g, " ")} update`,
                  summary: draft.markdown.slice(0, 1200),
                  targetChannel: target,
                  payload: {
                    projectId: proj.id,
                    projectName: proj.name,
                    targetChannel: target,
                    slackText: draft.slackText,
                    standupText: draft.markdown,
                    integrationId: slackConn.row.id,
                  },
                }),
              catch: (cause) =>
                new BadRequestError({
                  message: cause instanceof Error ? cause.message : "Failed to request approval",
                }),
            });
            approvalId = approval.id;
          } else {
            yield* Effect.tryPromise({
              try: () =>
                dispatchSlackReminder(appEnv.env.DB, {
                  userId: user.id,
                  projectId: proj.id,
                  integrationId: slackConn.row.id,
                  target,
                  message: draft.slackText,
                }),
              catch: (cause) =>
                new BadRequestError({
                  message:
                    cause instanceof Error ? cause.message : "Failed to send update to Slack",
                }),
            });
            sentToSlack = true;
          }
        }

        return {
          ...draft,
          sentToSlack,
          approvalId,
        };
      }),

      assignTasks: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const proj = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select({ id: projects.id })
              .from(projects)
              .where(and(eq(projects.id, params.id), eq(projects.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!proj) {
          return yield* new NotFoundError({ message: `Project ${params.id} not found.` });
        }

        const uniqueIds = Array.from(
          new Set(payload.taskIds.map((id) => id.trim()).filter(Boolean)),
        );
        if (uniqueIds.length === 0) {
          return { ok: true, updatedCount: 0 };
        }

        const updatedCount = yield* dbService
          .use(async (db) => {
            let total = 0;
            for (let i = 0; i < uniqueIds.length; i += 80) {
              const slice = uniqueIds.slice(i, i + 80);
              const updated = await db
                .update(externalTasks)
                .set({ projectId: proj.id })
                .where(and(eq(externalTasks.userId, user.id), inArray(externalTasks.id, slice)))
                .returning({ id: externalTasks.id });
              total += updated.length;
            }
            return total;
          })
          .pipe(Effect.mapError(toInternalError));

        return { ok: true, updatedCount };
      }),
    });
  }),
);
