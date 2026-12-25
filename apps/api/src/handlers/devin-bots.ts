import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  NotFoundError,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import { DbService, devinBots, integrations, projectIntegrations, projects } from "@trackerdo/db";
import {
  discoverRemoteDevinBots,
  parseDevinBotReference,
  validateSafeWebhookUrl,
} from "@trackerdo/integrations";
import { and, desc, eq } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  delegateTaskToDevinBot,
  fetchDevinBotFeed,
  getDevinBotDetail,
  sendMessageToDevinBot,
  serializeDevinBotsWithMeta,
  syncDevinBot,
} from "../devin-bots.js";
import { AppEnv } from "../env.js";
import { extractDevinClientConfig } from "../integration-helpers.js";
import { parseProjectDevinConfig } from "../project-helpers.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

export const DevinBotHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "devinBots",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      list: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const includeChildren = query.includeChildren === "true" || query.includeChildren === "1";
        return yield* dbService
          .use(async (db) => {
            const conditions = [eq(devinBots.userId, user.id)];
            if (
              query.projectId?.trim() &&
              query.projectId !== "all" &&
              query.projectId !== "inbox"
            ) {
              conditions.push(eq(devinBots.projectId, query.projectId.trim()));
            }
            const rows = await db
              .select()
              .from(devinBots)
              .where(and(...conditions))
              .orderBy(desc(devinBots.needsYouCount), desc(devinBots.updatedAt));
            return serializeDevinBotsWithMeta(appEnv.env.DB, user.id, rows, {
              includeChildren,
            });
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      discover: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async () => {
            let integRow: typeof integrations.$inferSelect | null = null;

            const resolved = await dbService.use(async (db) => {
              if (query.integrationId?.trim()) {
                const [byId] = await db
                  .select()
                  .from(integrations)
                  .where(
                    and(
                      eq(integrations.id, query.integrationId.trim()),
                      eq(integrations.userId, user.id),
                      eq(integrations.provider, "devin"),
                    ),
                  )
                  .limit(1);
                return byId ?? null;
              }
              if (
                query.projectId?.trim() &&
                query.projectId !== "all" &&
                query.projectId !== "inbox"
              ) {
                const [bound] = await db
                  .select({ integration: integrations })
                  .from(projectIntegrations)
                  .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
                  .where(
                    and(
                      eq(projectIntegrations.userId, user.id),
                      eq(projectIntegrations.projectId, query.projectId.trim()),
                      eq(projectIntegrations.enabled, true),
                      eq(integrations.provider, "devin"),
                    ),
                  )
                  .orderBy(desc(projectIntegrations.updatedAt))
                  .limit(1);
                return bound?.integration ?? null;
              }
              return null;
            });

            integRow = await Effect.runPromise(resolved);
            if (!integRow) {
              return {
                connected: false,
                nativeBotsAvailable: false,
                version: null,
                integrationId: null,
                integrationDisplayName: null,
                reason:
                  "No Devin account is bound to this Project Board yet. Connect a board-specific Devin account first.",
                items: [],
              };
            }

            const clientConfig = extractDevinClientConfig(integRow);
            if (!clientConfig) {
              return {
                connected: false,
                nativeBotsAvailable: false,
                version: null,
                integrationId: integRow.id,
                integrationDisplayName: integRow.displayName,
                reason: "Selected Devin integration is missing valid API credentials.",
                items: [],
              };
            }

            const discovered = await discoverRemoteDevinBots(clientConfig);
            return {
              connected: true,
              nativeBotsAvailable: discovered.nativeBotsAvailable,
              version: discovered.version,
              integrationId: integRow.id,
              integrationDisplayName: integRow.displayName,
              reason: discovered.reason,
              items: discovered.items,
            };
          },
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Failed to discover Devin Bots",
            }),
        });
      }),

      create: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const name = payload.name.trim();
        if (!name) {
          return yield* new BadRequestError({ message: "Bot name is required." });
        }
        const projectId = payload.projectId.trim();
        if (!projectId || projectId === "all" || projectId === "inbox") {
          return yield* new BadRequestError({
            message: "A specific Project Board is required for every Devin Bot.",
          });
        }

        // Validate project ownership
        const project = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(projects)
              .where(and(eq(projects.id, projectId), eq(projects.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!project) {
          return yield* new NotFoundError({ message: `Project Board ${projectId} not found.` });
        }

        // Validate integration ownership & fail-closed isolation
        let resolvedIntegrationId: string | null = payload.integrationId?.trim() || null;
        if (resolvedIntegrationId) {
          const integ = yield* dbService
            .use(async (db) => {
              const [row] = await db
                .select()
                .from(integrations)
                .where(
                  and(
                    eq(integrations.id, resolvedIntegrationId!),
                    eq(integrations.userId, user.id),
                    eq(integrations.provider, "devin"),
                  ),
                )
                .limit(1);
              return row ?? null;
            })
            .pipe(Effect.mapError(toInternalError));

          if (!integ) {
            return yield* new BadRequestError({
              message:
                "Selected Devin integration was not found or does not belong to your account.",
            });
          }
          if (
            integ.scope === "project" &&
            integ.ownerProjectId &&
            integ.ownerProjectId !== projectId
          ) {
            return yield* new BadRequestError({
              message: `Devin account "${integ.displayName}" is private to another Project Board and cannot be bound here.`,
            });
          }
        }

        const parsedRef = parseDevinBotReference(payload.botUrlOrId);
        const externalBotId = payload.externalBotId?.trim() || parsedRef.externalBotId || null;
        const botSessionId = payload.botSessionId?.trim() || parsedRef.botSessionId || null;
        const botUrl = parsedRef.botUrl ?? null;
        // If the user pasted an /bots/<id> URL while the UI defaulted to devin_v3_session,
        // automatically prefer devin_v3_bot_api (which also falls back to session IDs).
        const connectionMode =
          payload.connectionMode === "devin_v3_session" &&
          parsedRef.suggestedMode === "devin_v3_bot_api" &&
          externalBotId &&
          !botSessionId
            ? "devin_v3_bot_api"
            : (payload.connectionMode ?? parsedRef.suggestedMode ?? "devin_v3_session");

        if (payload.webhookUrl?.trim()) {
          try {
            validateSafeWebhookUrl(payload.webhookUrl);
          } catch (err) {
            return yield* new BadRequestError({
              message: err instanceof Error ? err.message : "Invalid webhook URL.",
            });
          }
        }

        const created = yield* dbService
          .use(async (db) => {
            // If no explicit integrationId was passed for a Devin API mode, check only this board's binding
            if (
              !resolvedIntegrationId &&
              (connectionMode === "devin_v3_session" || connectionMode === "devin_v3_bot_api")
            ) {
              const [bound] = await db
                .select({ integrationId: projectIntegrations.integrationId })
                .from(projectIntegrations)
                .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
                .where(
                  and(
                    eq(projectIntegrations.userId, user.id),
                    eq(projectIntegrations.projectId, projectId),
                    eq(projectIntegrations.enabled, true),
                    eq(integrations.provider, "devin"),
                  ),
                )
                .orderBy(desc(projectIntegrations.updatedAt))
                .limit(1);
              resolvedIntegrationId = bound?.integrationId ?? null;
            }

            const now = new Date();
            const [row] = await db
              .insert(devinBots)
              .values({
                userId: user.id,
                projectId,
                integrationId: resolvedIntegrationId,
                name: name.slice(0, 120),
                kind: payload.kind ?? "outcome_bot",
                connectionMode,
                externalBotId,
                botSessionId,
                botUrl,
                outcomeGoal: (payload.outcomeGoal ?? "").trim().slice(0, 4000),
                slackHandle: payload.slackHandle?.trim() || null,
                slackChannelId: payload.slackChannelId?.trim() || null,
                webhookUrl: payload.webhookUrl?.trim() || null,
                defaultReposJson:
                  payload.defaultRepos && payload.defaultRepos.length > 0
                    ? JSON.stringify(payload.defaultRepos)
                    : null,
                routeTagsJson:
                  payload.routeTags && payload.routeTags.length > 0
                    ? JSON.stringify(payload.routeTags)
                    : null,
                autoIngestChildren: payload.autoIngestChildren ?? true,
                autoLinkTasks: payload.autoLinkTasks ?? true,
                autoCreateUnmatchedTasks: payload.autoCreateUnmatchedTasks ?? false,
                autoIncludeInStandup: payload.autoIncludeInStandup ?? true,
                requireSlackApproval: payload.requireSlackApproval ?? false,
                status: "active",
                needsYouCount: 0,
                activeChildrenCount: 0,
                createdAt: now,
                updatedAt: now,
              })
              .returning();

            if (!row) throw new Error("Failed to create Devin Bot");

            // Optionally set as board defaultBotId in project_integrations
            if (payload.setAsDefaultForBoard && resolvedIntegrationId) {
              const [existingBinding] = await db
                .select()
                .from(projectIntegrations)
                .where(
                  and(
                    eq(projectIntegrations.userId, user.id),
                    eq(projectIntegrations.projectId, projectId),
                    eq(projectIntegrations.integrationId, resolvedIntegrationId),
                  ),
                )
                .limit(1);
              if (existingBinding) {
                const prevCfg = parseProjectDevinConfig(existingBinding.devinConfigJson);
                await db
                  .update(projectIntegrations)
                  .set({
                    devinConfigJson: JSON.stringify({ ...prevCfg, defaultBotId: row.id }),
                    updatedAt: now,
                  })
                  .where(eq(projectIntegrations.id, existingBinding.id));
              }
            }

            const [serialized] = await serializeDevinBotsWithMeta(appEnv.env.DB, user.id, [row]);
            return serialized!;
          })
          .pipe(Effect.mapError(toInternalError));

        // Best-effort initial sync so /bots/<id> resolves its session ID immediately or surfaces a clear lastError
        if (
          (created.connectionMode === "devin_v3_session" ||
            created.connectionMode === "devin_v3_bot_api") &&
          (created.externalBotId || created.botSessionId)
        ) {
          const synced = yield* Effect.tryPromise({
            try: () => syncDevinBot(appEnv.env.DB, user.id, created.id),
            catch: () => null,
          }).pipe(Effect.catch(() => Effect.succeed(null)));
          if (synced?.bot) {
            return synced.bot;
          }
          // Re-read row so any saved lastError / status = "error" is returned immediately to the UI
          const refreshed = yield* dbService
            .use(async (db) => {
              const [fresh] = await db
                .select()
                .from(devinBots)
                .where(and(eq(devinBots.id, created.id), eq(devinBots.userId, user.id)))
                .limit(1);
              if (!fresh) return created;
              const [ser] = await serializeDevinBotsWithMeta(appEnv.env.DB, user.id, [fresh]);
              return ser ?? created;
            })
            .pipe(Effect.catch(() => Effect.succeed(created)));
          return refreshed;
        }

        return created;
      }),

      getById: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const detail = yield* Effect.tryPromise({
          try: () => getDevinBotDetail(appEnv.env.DB, user.id, params.id),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to load Devin Bot",
            }),
        });
        if (!detail) {
          return yield* new NotFoundError({ message: `Devin Bot ${params.id} not found.` });
        }
        return detail;
      }),

      update: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const existing = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(devinBots)
              .where(and(eq(devinBots.id, params.id), eq(devinBots.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!existing) {
          return yield* new NotFoundError({ message: `Devin Bot ${params.id} not found.` });
        }

        const nextProjectId = payload.projectId?.trim() || existing.projectId;
        if (payload.projectId && payload.projectId !== existing.projectId) {
          const targetProj = yield* dbService
            .use(async (db) => {
              const [p] = await db
                .select({ id: projects.id })
                .from(projects)
                .where(and(eq(projects.id, nextProjectId), eq(projects.userId, user.id)))
                .limit(1);
              return p ?? null;
            })
            .pipe(Effect.mapError(toInternalError));
          if (!targetProj) {
            return yield* new BadRequestError({ message: "Target Project Board not found." });
          }
        }

        const nextIntegrationId =
          payload.integrationId !== undefined
            ? payload.integrationId?.trim() || null
            : existing.integrationId;

        if (
          nextIntegrationId &&
          (payload.integrationId !== undefined || nextProjectId !== existing.projectId)
        ) {
          const integ = yield* dbService
            .use(async (db) => {
              const [row] = await db
                .select()
                .from(integrations)
                .where(
                  and(
                    eq(integrations.id, nextIntegrationId),
                    eq(integrations.userId, user.id),
                    eq(integrations.provider, "devin"),
                  ),
                )
                .limit(1);
              return row ?? null;
            })
            .pipe(Effect.mapError(toInternalError));

          if (!integ) {
            return yield* new BadRequestError({
              message:
                "Selected Devin integration was not found or does not belong to your account.",
            });
          }
          if (
            integ.scope === "project" &&
            integ.ownerProjectId &&
            integ.ownerProjectId !== nextProjectId
          ) {
            return yield* new BadRequestError({
              message: `Devin account "${integ.displayName}" is private to another Project Board and cannot be bound here.`,
            });
          }
        }

        if (payload.webhookUrl?.trim()) {
          try {
            validateSafeWebhookUrl(payload.webhookUrl);
          } catch (err) {
            return yield* new BadRequestError({
              message: err instanceof Error ? err.message : "Invalid webhook URL.",
            });
          }
        }

        const parsedRef =
          payload.botUrlOrId !== undefined ? parseDevinBotReference(payload.botUrlOrId) : null;
        const nextExternalBotId = parsedRef ? parsedRef.externalBotId : existing.externalBotId;
        const nextBotSessionId = parsedRef ? parsedRef.botSessionId : existing.botSessionId;
        const rawNextMode = payload.connectionMode ?? existing.connectionMode;
        const nextConnectionMode =
          rawNextMode === "devin_v3_session" &&
          parsedRef?.suggestedMode === "devin_v3_bot_api" &&
          nextExternalBotId &&
          !nextBotSessionId
            ? "devin_v3_bot_api"
            : rawNextMode;

        const updatedBot = yield* dbService
          .use(async (db) => {
            const [updated] = await db
              .update(devinBots)
              .set({
                projectId: nextProjectId,
                integrationId: nextIntegrationId,
                name:
                  payload.name !== undefined ? payload.name.trim().slice(0, 120) : existing.name,
                kind: payload.kind ?? existing.kind,
                connectionMode: nextConnectionMode,
                externalBotId: nextExternalBotId,
                botSessionId: nextBotSessionId,
                botUrl: parsedRef ? parsedRef.botUrl : existing.botUrl,
                outcomeGoal:
                  payload.outcomeGoal !== undefined
                    ? payload.outcomeGoal.trim().slice(0, 4000)
                    : existing.outcomeGoal,
                slackHandle:
                  payload.slackHandle !== undefined
                    ? payload.slackHandle?.trim() || null
                    : existing.slackHandle,
                slackChannelId:
                  payload.slackChannelId !== undefined
                    ? payload.slackChannelId?.trim() || null
                    : existing.slackChannelId,
                webhookUrl:
                  payload.webhookUrl !== undefined
                    ? payload.webhookUrl?.trim() || null
                    : existing.webhookUrl,
                defaultReposJson:
                  payload.defaultRepos !== undefined
                    ? JSON.stringify(payload.defaultRepos)
                    : existing.defaultReposJson,
                routeTagsJson:
                  payload.routeTags !== undefined
                    ? JSON.stringify(payload.routeTags)
                    : existing.routeTagsJson,
                autoIngestChildren:
                  payload.autoIngestChildren ?? Boolean(existing.autoIngestChildren),
                autoLinkTasks: payload.autoLinkTasks ?? Boolean(existing.autoLinkTasks),
                autoCreateUnmatchedTasks:
                  payload.autoCreateUnmatchedTasks ?? Boolean(existing.autoCreateUnmatchedTasks),
                autoIncludeInStandup:
                  payload.autoIncludeInStandup ?? Boolean(existing.autoIncludeInStandup),
                requireSlackApproval:
                  payload.requireSlackApproval ?? Boolean(existing.requireSlackApproval),
                status: payload.status ?? existing.status,
                lastError:
                  parsedRef || payload.integrationId !== undefined ? null : existing.lastError,
                updatedAt: new Date(),
              })
              .where(eq(devinBots.id, existing.id))
              .returning();

            const [serialized] = await serializeDevinBotsWithMeta(appEnv.env.DB, user.id, [
              updated ?? existing,
            ]);
            return serialized!;
          })
          .pipe(Effect.mapError(toInternalError));

        return updatedBot;
      }),

      remove: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const deleted = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .delete(devinBots)
              .where(and(eq(devinBots.id, params.id), eq(devinBots.userId, user.id)))
              .returning({ id: devinBots.id });
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!deleted) {
          return yield* new NotFoundError({ message: `Devin Bot ${params.id} not found.` });
        }
        return { ok: true };
      }),

      sync: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => syncDevinBot(appEnv.env.DB, user.id, params.id),
          catch: (cause) => {
            const msg = cause instanceof Error ? cause.message : "Failed to sync Devin Bot";
            if (msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),

      getFeed: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => fetchDevinBotFeed(appEnv.env.DB, user.id, params.id),
          catch: (cause) => {
            const msg = cause instanceof Error ? cause.message : "Failed to load Bot feed";
            if (msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),

      sendMessage: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () =>
            sendMessageToDevinBot(appEnv.env.DB, user.id, params.id, {
              message: payload.message,
              attachmentUrls: payload.attachmentUrls ? [...payload.attachmentUrls] : undefined,
              targetChildSessionId: payload.targetChildSessionId ?? null,
            }),
          catch: (cause) => {
            const msg = cause instanceof Error ? cause.message : "Failed to message Devin Bot";
            if (msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),

      delegateTask: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () =>
            delegateTaskToDevinBot(appEnv.env.DB, user.id, params.id, {
              taskId: payload.taskId,
              extraInstructions: payload.extraInstructions,
              repos: payload.repos ? [...payload.repos] : undefined,
              includeTaskContext: payload.includeTaskContext,
              bypassApproval: payload.bypassApproval,
              confirmCrossBoardMove: payload.confirmCrossBoardMove,
            }),
          catch: (cause) => {
            const msg =
              cause instanceof Error ? cause.message : "Failed to delegate task to Devin Bot";
            if (msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),
    });
  }),
);
