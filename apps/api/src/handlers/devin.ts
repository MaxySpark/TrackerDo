import {
  BadRequestError,
  CurrentUser,
  type DevinRepositoriesResult,
  type DevinRepositoryOption,
  InternalServerError,
  NotFoundError,
  type T3CodeWorkspaceResult,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import {
  DbService,
  devinSessions,
  externalTasks,
  integrations,
  projectIntegrations,
} from "@trackerdo/db";
import {
  buildAuthorizationHeader,
  closeDevinSession,
  closeT3CodeThread,
  createDevinAutomation,
  createDevinPlaybook,
  deleteDevinAutomation,
  discoverT3CodeWorkspace,
  fetchGitHubRepositories,
  isLocalApiOrigin,
  listDevinAutomations,
  listDevinPlaybooks,
  listDevinRepositories,
  lookupDevinUserIdByEmail,
  parseT3AttachmentRef,
  refreshOAuthIfNeeded,
  sendDevinMessage,
  sendT3CodeMessage,
  type T3CodeSessionMetadata,
  type T3CodeUploadedAttachment,
  updateDevinAutomation,
} from "@trackerdo/integrations";
import { and, desc, eq } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  completeBackgroundJob,
  createBackgroundJob,
  failBackgroundJob,
} from "../background-jobs.js";
import { getEncryptionSecret } from "../crypto.js";
import { AppEnv } from "../env.js";
import {
  attachLinkedWorklogDatesToSessions,
  dispatchTaskToDevin,
  fetchDevinSessionFeed,
  linkDevinSessionToWorklog,
  loadUserDevinIntegration,
  loadUserT3CodeIntegration,
  parseJsonSafe,
  refreshDevinSessionRow,
  serializeDevinSession,
  syncOrgDevinSessions,
  unlinkDevinSessionFromWorklog,
} from "../integration-helpers.js";
import { parseProjectDevinConfig, parseProjectFilterConfig } from "../project-helpers.js";
import {
  buildScreenshotUploadInstruction,
  createSignedSessionMediaUploadUrl,
  extractLocalImagePathsFromMessages,
  SESSION_MEDIA_FETCH_TTL_MS,
  shouldRequestScreenshots,
} from "../session-media.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

export const DevinHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "devin",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      listSessions: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* dbService
          .use(async (db) => {
            const conditions = [eq(devinSessions.userId, user.id)];
            if (query.taskId?.trim()) {
              conditions.push(eq(devinSessions.taskId, query.taskId.trim()));
            }
            if (
              query.projectId?.trim() &&
              query.projectId !== "all" &&
              query.projectId !== "inbox"
            ) {
              conditions.push(eq(devinSessions.projectId, query.projectId.trim()));
            }
            if (query.provider === "devin" || query.provider === "t3code") {
              conditions.push(eq(devinSessions.provider, query.provider));
            }
            const rows = await db
              .select()
              .from(devinSessions)
              .where(and(...conditions))
              .orderBy(desc(devinSessions.createdAt))
              .limit(40);
            return attachLinkedWorklogDatesToSessions(
              appEnv.env.DB,
              user.id,
              rows.map(serializeDevinSession),
            );
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      createSession: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () =>
            dispatchTaskToDevin(appEnv.env.DB, {
              userId: user.id,
              provider: payload.provider,
              taskId: payload.taskId,
              projectId: payload.projectId ?? null,
              integrationId: payload.integrationId ?? null,
              title: payload.title,
              prompt: payload.prompt,
              extraInstructions: payload.extraInstructions,
              repos: payload.repos ? [...payload.repos] : undefined,
              includeTaskContext: payload.includeTaskContext,
              bypassApproval: payload.bypassApproval,
              playbookId: payload.playbookId,
              devinMode: payload.devinMode,
              t3EnvironmentId: payload.t3EnvironmentId,
              t3ProjectId: payload.t3ProjectId,
              t3ProviderInstanceId: payload.t3ProviderInstanceId,
              t3DriverKind: payload.t3DriverKind,
              t3Model: payload.t3Model,
              t3RuntimeMode: payload.t3RuntimeMode,
              t3InteractionMode: payload.t3InteractionMode,
              t3WorkspaceStrategy: payload.t3WorkspaceStrategy,
              captureScreenshots: payload.captureScreenshots,
              apiEnv: appEnv.env,
              security: {
                encryptionSecret: getEncryptionSecret(appEnv.env),
                allowLocalHttp: isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL),
              },
            }),
          catch: (cause) => {
            const msg = cause instanceof Error ? cause.message : "Failed to start Devin session";
            if (msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),

      refreshSession: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () =>
            refreshDevinSessionRow(appEnv.env.DB, user.id, params.id, {
              encryptionSecret: getEncryptionSecret(appEnv.env),
              allowLocalHttp: isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL),
            }),
          catch: (cause) => {
            const msg = cause instanceof Error ? cause.message : "Failed to refresh Devin session";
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
          try: () =>
            fetchDevinSessionFeed(appEnv.env.DB, user.id, params.id, {
              encryptionSecret: getEncryptionSecret(appEnv.env),
              allowLocalHttp: isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL),
            }),
          catch: (cause) => {
            const msg = cause instanceof Error ? cause.message : "Failed to fetch Devin feed";
            if (msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),

      sendMessage: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const baseText = payload.message.trim();
        const attachmentUrls = (payload.attachmentUrls ?? []).map((u) => u.trim()).filter(Boolean);
        if (!baseText && attachmentUrls.length === 0) {
          return yield* new BadRequestError({ message: "Message text or attachment is required." });
        }
        const message = baseText || "See attached file(s).";

        const existing = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(devinSessions)
              .where(and(eq(devinSessions.id, params.id), eq(devinSessions.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!existing) {
          return yield* new NotFoundError({
            message: `Coding agent session ${params.id} not found`,
          });
        }

        if (existing.provider === "t3code") {
          const t3Conn = yield* Effect.tryPromise({
            try: () =>
              loadUserT3CodeIntegration(appEnv.env.DB, user.id, {
                integrationId: existing.integrationId,
                projectId: existing.projectId,
                security: {
                  encryptionSecret: getEncryptionSecret(appEnv.env),
                  allowLocalHttp: isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL),
                },
              }),
            catch: (cause) =>
              new InternalServerError({
                message:
                  cause instanceof Error ? cause.message : "Failed to load T3 Code integration",
              }),
          });
          if (!t3Conn) {
            return yield* new BadRequestError({
              message: "T3 Code is not connected. Connect T3 Code in Integrations first.",
            });
          }
          const existingMeta = parseJsonSafe<T3CodeSessionMetadata>(existing.metadataJson, {});
          const parsedT3Attachments = attachmentUrls
            .map((u) => parseT3AttachmentRef(u))
            .filter((a): a is T3CodeUploadedAttachment => a !== null);
          let outboundT3Message = message;
          if (shouldRequestScreenshots(payload.captureScreenshots, message)) {
            const signed = yield* Effect.tryPromise({
              try: () =>
                createSignedSessionMediaUploadUrl(appEnv.env, {
                  sessionRowId: existing.id,
                  userId: user.id,
                }),
              catch: (cause) =>
                new InternalServerError({
                  message:
                    cause instanceof Error
                      ? cause.message
                      : "Failed to prepare screenshot upload URL",
                }),
            });
            outboundT3Message = `${message}\n\n${buildScreenshotUploadInstruction(signed.uploadUrl)}`;
          }
          yield* Effect.tryPromise({
            try: () =>
              sendT3CodeMessage(t3Conn.clientConfig, existing.devinSessionId, outboundT3Message, {
                environmentId: existingMeta.environmentId ?? null,
                ...(parsedT3Attachments.length > 0 ? { attachments: parsedT3Attachments } : {}),
                ...(payload.t3SendMode ? { mode: payload.t3SendMode } : {}),
              }),
            catch: (cause) =>
              new BadRequestError({
                message:
                  cause instanceof Error ? cause.message : "Failed to send message to T3 Code",
              }),
          });
        } else {
          const devinConn = yield* Effect.tryPromise({
            try: () =>
              loadUserDevinIntegration(appEnv.env.DB, user.id, {
                integrationId: existing.integrationId,
                projectId: existing.projectId,
              }),
            catch: (cause) =>
              new InternalServerError({
                message:
                  cause instanceof Error ? cause.message : "Failed to load Devin integration",
              }),
          });

          if (!devinConn) {
            return yield* new BadRequestError({
              message: "Devin is not connected. Connect Devin in Integrations first.",
            });
          }

          yield* Effect.tryPromise({
            try: async () => {
              const messageAsUserId = await lookupDevinUserIdByEmail(
                devinConn.clientConfig,
                user.email ?? "",
                user.name,
              );
              await sendDevinMessage(devinConn.clientConfig, existing.devinSessionId, message, {
                messageAsUserId,
                attachmentUrls,
              });
            },
            catch: (cause) =>
              new BadRequestError({
                message: cause instanceof Error ? cause.message : "Failed to send message to Devin",
              }),
          });
        }

        return yield* dbService
          .use(async (db) => {
            const currentStatus = existing.status.toLowerCase();
            const shouldMarkWorking =
              currentStatus === "blocked" ||
              currentStatus === "waiting" ||
              currentStatus === "waiting_for_user" ||
              currentStatus === "awaiting_input" ||
              currentStatus === "needs_input" ||
              currentStatus === "sleeping" ||
              currentStatus === "suspended" ||
              currentStatus === "paused" ||
              currentStatus === "finished" ||
              currentStatus === "completed";
            const [updated] = await db
              .update(devinSessions)
              .set({
                ...(shouldMarkWorking
                  ? { status: "working", statusDetail: "Processing your reply…" }
                  : {}),
                lastMessage: `You: ${message}`,
                updatedAt: new Date(),
              })
              .where(eq(devinSessions.id, existing.id))
              .returning();
            if (!updated) throw new Error("Failed to update session");
            return serializeDevinSession(updated);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      closeSession: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const existing = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(devinSessions)
              .where(and(eq(devinSessions.id, params.id), eq(devinSessions.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!existing) {
          return yield* new NotFoundError({
            message: `Coding agent session ${params.id} not found`,
          });
        }

        if (existing.provider === "t3code") {
          const t3Conn = yield* Effect.tryPromise({
            try: () =>
              loadUserT3CodeIntegration(appEnv.env.DB, user.id, {
                integrationId: existing.integrationId,
                projectId: existing.projectId,
                security: {
                  encryptionSecret: getEncryptionSecret(appEnv.env),
                  allowLocalHttp: isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL),
                },
              }),
            catch: (cause) =>
              new InternalServerError({
                message:
                  cause instanceof Error ? cause.message : "Failed to load T3 Code integration",
              }),
          });
          if (t3Conn) {
            const existingMeta = parseJsonSafe<T3CodeSessionMetadata>(existing.metadataJson, {});
            yield* Effect.tryPromise({
              try: () =>
                closeT3CodeThread(t3Conn.clientConfig, existing.devinSessionId, {
                  environmentId: existingMeta.environmentId ?? null,
                }),
              catch: (cause) =>
                new BadRequestError({
                  message:
                    cause instanceof Error ? cause.message : "Failed to close T3 Code session",
                }),
            });
          }
        } else {
          const devinConn = yield* Effect.tryPromise({
            try: () =>
              loadUserDevinIntegration(appEnv.env.DB, user.id, {
                integrationId: existing.integrationId,
                projectId: existing.projectId,
              }),
            catch: (cause) =>
              new InternalServerError({
                message:
                  cause instanceof Error ? cause.message : "Failed to load Devin integration",
              }),
          });

          if (devinConn) {
            yield* Effect.tryPromise({
              try: () => closeDevinSession(devinConn.clientConfig, existing.devinSessionId),
              catch: (cause) =>
                new BadRequestError({
                  message: cause instanceof Error ? cause.message : "Failed to close Devin session",
                }),
            });
          }
        }

        return yield* dbService
          .use(async (db) => {
            const [updated] = await db
              .update(devinSessions)
              .set({
                status: "finished",
                statusDetail: "Closed from TrackerDo",
                updatedAt: new Date(),
              })
              .where(eq(devinSessions.id, existing.id))
              .returning();
            if (!updated) throw new Error("Failed to update closed Devin session");
            return serializeDevinSession(updated);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      fetchScreenshots: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const existing = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(devinSessions)
              .where(and(eq(devinSessions.id, params.id), eq(devinSessions.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!existing) {
          return yield* new NotFoundError({
            message: `Coding agent session ${params.id} not found`,
          });
        }

        if (existing.provider !== "t3code") {
          return yield* new BadRequestError({
            message:
              "Devin sessions already sync screenshots automatically. Use Sync to refresh attachments.",
          });
        }

        const t3Security = {
          encryptionSecret: getEncryptionSecret(appEnv.env),
          allowLocalHttp: isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL),
        };

        const t3Conn = yield* Effect.tryPromise({
          try: () =>
            loadUserT3CodeIntegration(appEnv.env.DB, user.id, {
              integrationId: existing.integrationId,
              projectId: existing.projectId,
              security: t3Security,
            }),
          catch: (cause) =>
            new InternalServerError({
              message:
                cause instanceof Error ? cause.message : "Failed to load T3 Code integration",
            }),
        });

        if (!t3Conn) {
          return yield* new BadRequestError({
            message: "T3 Code is not connected. Connect T3 Code in Integrations first.",
          });
        }

        const existingMeta = parseJsonSafe<T3CodeSessionMetadata>(existing.metadataJson, {});
        const feedSnapshot = yield* Effect.tryPromise({
          try: () =>
            fetchDevinSessionFeed(appEnv.env.DB, user.id, existing.id, t3Security).catch(
              () => null,
            ),
          catch: () => new InternalServerError({ message: "Failed to read thread" }),
        });
        const localImagePaths = feedSnapshot
          ? extractLocalImagePathsFromMessages(feedSnapshot.messages)
          : [];

        const signed = yield* Effect.tryPromise({
          try: () =>
            createSignedSessionMediaUploadUrl(appEnv.env, {
              sessionRowId: existing.id,
              userId: user.id,
              ttlMs: SESSION_MEDIA_FETCH_TTL_MS,
            }),
          catch: (cause) =>
            new InternalServerError({
              message:
                cause instanceof Error ? cause.message : "Failed to create screenshot upload URL",
            }),
        });

        const nudgePrompt = buildScreenshotUploadInstruction(signed.uploadUrl, {
          isFetchOnly: true,
          localImagePaths,
        });

        yield* Effect.tryPromise({
          try: () =>
            sendT3CodeMessage(t3Conn.clientConfig, existing.devinSessionId, nudgePrompt, {
              environmentId: existingMeta.environmentId ?? null,
              mode: "auto",
            }),
          catch: (cause) =>
            new BadRequestError({
              message:
                cause instanceof Error
                  ? cause.message
                  : "Failed to request screenshots from T3 Code",
            }),
        });

        const updatedSession = yield* dbService
          .use(async (db) => {
            const [updated] = await db
              .update(devinSessions)
              .set({
                status: "working",
                statusDetail: "Fetching screenshots from T3 Code…",
                updatedAt: new Date(),
              })
              .where(eq(devinSessions.id, existing.id))
              .returning();
            if (!updated) throw new Error("Failed to update session status");
            return serializeDevinSession(updated);
          })
          .pipe(Effect.mapError(toInternalError));

        return {
          ok: true,
          session: updatedSession,
          localPathsDetected: localImagePaths.length,
          expiresAt: signed.expiresAt,
        };
      }),

      linkToWorklog: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async () => {
            const res = await linkDevinSessionToWorklog(appEnv.env.DB, user.id, params.id, {
              date: payload.date,
              hoursSpent: payload.hoursSpent,
              projectId: payload.projectId ?? null,
            });
            return {
              ok: res.ok,
              date: res.date,
              taskId: res.taskId,
              linkedWorklogDates: res.linkedWorklogDates,
            };
          },
          catch: (cause) => {
            const msg =
              cause instanceof Error ? cause.message : "Failed to link Devin session to worklog";
            if (msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),

      unlinkFromWorklog: Effect.fn(function* ({ params, query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async () => {
            const res = await unlinkDevinSessionFromWorklog(
              appEnv.env.DB,
              user.id,
              params.id,
              params.date,
              query.projectId ?? null,
            );
            return {
              ok: res.ok,
              date: res.date,
              taskId: res.taskId,
              linkedWorklogDates: res.linkedWorklogDates,
            };
          },
          catch: (cause) => {
            const msg =
              cause instanceof Error
                ? cause.message
                : "Failed to unlink Devin session from worklog";
            if (msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),

      getT3CodeWorkspace: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async (): Promise<T3CodeWorkspaceResult> => {
            const security = {
              encryptionSecret: getEncryptionSecret(appEnv.env),
              allowLocalHttp: isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL),
            };
            const t3Conn = await loadUserT3CodeIntegration(appEnv.env.DB, user.id, {
              integrationId: query.integrationId?.trim() || null,
              projectId: query.projectId?.trim() || null,
              security,
            });
            if (!t3Conn) {
              return {
                connected: false,
                integrationId: null,
                integrationDisplayName: null,
                endpointUrl: null,
                reason: "Connect T3 Code in Integrations to dispatch Claude Code or Codex threads.",
                environments: [],
                projects: [],
                providers: [],
                runtimeModes: [],
                accessLevel: null,
                unauthenticatedWarning: false,
              };
            }

            const cached = parseJsonSafe<{
              authMode?: string;
              environments?: T3CodeWorkspaceResult["environments"];
              projects?: T3CodeWorkspaceResult["projects"];
              providers?: T3CodeWorkspaceResult["providers"];
              runtimeModes?: string[];
              toolNames?: string[];
              accessLevel?: "full" | "read_only";
              unauthenticatedWarning?: boolean;
            }>(t3Conn.row.configJson, {});

            const hasCachedTools = Array.isArray(cached.toolNames) && cached.toolNames.length > 0;
            const cachedAccessLevel: "full" | "read_only" | null = hasCachedTools
              ? (cached.accessLevel ??
                (cached.toolNames?.includes("t3_thread_launch") ? "full" : "read_only"))
              : null;
            const cachedUnauthWarning = cached.unauthenticatedWarning ?? cached.authMode === "none";

            const boardDefaults = t3Conn.devinConfig
              ? {
                  t3EnvironmentId: t3Conn.devinConfig.t3EnvironmentId ?? null,
                  t3ProjectId: t3Conn.devinConfig.t3ProjectId ?? null,
                  t3ProviderInstanceId: t3Conn.devinConfig.t3ProviderInstanceId ?? null,
                  t3Model: t3Conn.devinConfig.t3Model ?? null,
                  t3RuntimeMode: t3Conn.devinConfig.t3RuntimeMode ?? null,
                }
              : null;

            const forceRefresh = query.refresh === "1" || query.refresh === "true";
            const envId = query.environmentId?.trim() || null;

            if (
              !forceRefresh &&
              !envId &&
              ((cached.environments && cached.environments.length > 0) ||
                (cached.projects && cached.projects.length > 0) ||
                (cached.providers && cached.providers.length > 0))
            ) {
              return {
                connected: true,
                integrationId: t3Conn.row.id,
                integrationDisplayName: t3Conn.row.displayName,
                endpointUrl: t3Conn.clientConfig.endpointUrl,
                reason: null,
                environments: cached.environments ?? [],
                projects: cached.projects ?? [],
                providers: cached.providers ?? [],
                runtimeModes:
                  cached.runtimeModes && cached.runtimeModes.length > 0
                    ? cached.runtimeModes
                    : ["approval-required", "auto-accept-edits", "auto", "full-access"],
                accessLevel: cachedAccessLevel,
                unauthenticatedWarning: cachedUnauthWarning,
                defaults: boardDefaults,
              };
            }

            try {
              const discovery = await discoverT3CodeWorkspace(t3Conn.clientConfig, envId);
              const liveAccessLevel: "full" | "read_only" | null =
                discovery.toolNames.length > 0
                  ? discovery.toolNames.includes("t3_thread_launch")
                    ? "full"
                    : "read_only"
                  : null;
              if (!envId) {
                const prevCfg = parseJsonSafe<Record<string, unknown>>(t3Conn.row.configJson, {});
                await dbService
                  .use((db) =>
                    db
                      .update(integrations)
                      .set({
                        configJson: JSON.stringify({
                          ...prevCfg,
                          endpointUrl: discovery.endpointUrl,
                          environments: discovery.environments,
                          projects: discovery.projects,
                          providers: discovery.providers,
                          runtimeModes: discovery.runtimeModes,
                          toolNames: discovery.toolNames,
                          accessLevel: liveAccessLevel,
                        }),
                        status: "connected",
                      })
                      .where(eq(integrations.id, t3Conn.row.id)),
                  )
                  .pipe(Effect.runPromise)
                  .catch(() => undefined);
              }
              return {
                connected: true,
                integrationId: t3Conn.row.id,
                integrationDisplayName: t3Conn.row.displayName,
                endpointUrl: discovery.endpointUrl,
                reason: null,
                environments: discovery.environments,
                projects: discovery.projects,
                providers: discovery.providers,
                runtimeModes: discovery.runtimeModes,
                accessLevel: liveAccessLevel,
                unauthenticatedWarning: cachedUnauthWarning,
                defaults: boardDefaults,
              };
            } catch (err) {
              return {
                connected: true,
                integrationId: t3Conn.row.id,
                integrationDisplayName: t3Conn.row.displayName,
                endpointUrl: t3Conn.clientConfig.endpointUrl,
                reason:
                  err instanceof Error
                    ? `Live T3 Code discovery failed (${err.message}); showing cached workspace.`
                    : "Live T3 Code discovery failed; showing cached workspace.",
                environments: cached.environments ?? [],
                projects: cached.projects ?? [],
                providers: cached.providers ?? [],
                runtimeModes:
                  cached.runtimeModes && cached.runtimeModes.length > 0
                    ? cached.runtimeModes
                    : ["approval-required", "auto-accept-edits", "auto", "full-access"],
                accessLevel: cachedAccessLevel,
                unauthenticatedWarning: cachedUnauthWarning,
                defaults: boardDefaults,
              };
            }
          },
          catch: (cause) =>
            new InternalServerError({
              message:
                cause instanceof Error ? cause.message : "Failed to inspect T3 Code workspace",
            }),
        });
      }),

      syncOrgSessions: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const projectId = query.projectId?.trim() || null;
        const integrationId = query.integrationId?.trim() || null;
        return yield* Effect.tryPromise({
          try: async () => {
            const job = await createBackgroundJob(appEnv.env.DB, {
              userId: user.id,
              projectId:
                projectId && projectId !== "all" && projectId !== "inbox" ? projectId : null,
              kind: "devin_sync",
              title: "Sync Devin workspace sessions",
              sourceProvider: "devin",
              integrationId,
              status: "running",
              stage: "Fetching Devin sessions…",
              actionUrl: "/agents?tab=devin",
            }).catch(() => null);
            try {
              const res = await syncOrgDevinSessions(appEnv.env.DB, user.id, 30, {
                projectId,
                integrationId,
                security: {
                  encryptionSecret: getEncryptionSecret(appEnv.env),
                  allowLocalHttp: isLocalApiOrigin(appEnv.env.BETTER_AUTH_URL),
                },
              });
              if (job) {
                await completeBackgroundJob(
                  appEnv.env.DB,
                  job.id,
                  `Synced ${res.totalRemote} Devin session${res.totalRemote === 1 ? "" : "s"} (${res.imported} imported, ${res.updated} updated).`,
                  { progressCurrent: res.totalRemote, progressTotal: res.totalRemote },
                ).catch(() => undefined);
              }
              return res;
            } catch (err) {
              if (job) {
                await failBackgroundJob(
                  appEnv.env.DB,
                  job.id,
                  err instanceof Error ? err.message : "Failed to sync Devin sessions",
                ).catch(() => undefined);
              }
              throw err;
            }
          },
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Failed to sync Devin sessions",
            }),
        });
      }),

      listPlaybooks: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async () => {
            const devinConn = await loadUserDevinIntegration(appEnv.env.DB, user.id, {
              projectId: query.projectId ?? null,
              integrationId: query.integrationId ?? null,
            });
            if (!devinConn) {
              return {
                connected: false,
                available: false,
                version: null,
                integrationId: null,
                integrationDisplayName: null,
                orgId: null,
                reason: "Connect Devin in Integrations to view and launch Playbooks.",
                items: [],
              };
            }
            const res = await listDevinPlaybooks(devinConn.clientConfig);
            return {
              connected: true,
              available: res.available,
              version: res.version,
              integrationId: devinConn.row.id,
              integrationDisplayName: devinConn.row.displayName,
              orgId: devinConn.clientConfig.orgId ?? null,
              reason: res.reason,
              items: res.items,
            };
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to list Devin playbooks",
            }),
        });
      }),

      listRepositories: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const projectId =
          query.projectId?.trim() && query.projectId !== "all" && query.projectId !== "inbox"
            ? query.projectId.trim()
            : null;
        const integrationId = query.integrationId?.trim() || null;
        const bypassCache = query.refresh === "1" || query.refresh === "true";
        const unfiltered = query.unfiltered === "1" || query.unfiltered === "true";

        const normalizeRepo = (raw: string) =>
          raw
            .trim()
            .replace(/^https?:\/\/(?:www\.)?github\.com\//i, "")
            .replace(/\.git$/i, "")
            .replace(/^\/+|\/+$/g, "");

        // Inspect board integration bindings & GitHub config first so KV cache key
        // automatically reflects any filter edits with zero stale cache window.
        const scopeInfo = yield* dbService
          .use(async (db) => {
            const boundRows = projectId
              ? await db
                  .select({
                    binding: projectIntegrations,
                    integration: integrations,
                  })
                  .from(projectIntegrations)
                  .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
                  .where(
                    and(
                      eq(projectIntegrations.userId, user.id),
                      eq(projectIntegrations.projectId, projectId),
                      eq(projectIntegrations.enabled, true),
                    ),
                  )
              : [];

            const boardDevinRepos: string[] = [];
            const boardGithubRepos: string[] = [];
            const boardGithubOrgs: string[] = [];
            const boundGithubIntegrations: Array<typeof integrations.$inferSelect> = [];
            const seenBoundGhIds = new Set<string>();

            for (const row of boundRows) {
              if (row.integration.provider === "devin") {
                const cfg = parseProjectDevinConfig(row.binding.devinConfigJson);
                for (const r of cfg.defaultRepos ?? []) {
                  const clean = normalizeRepo(r);
                  if (clean) boardDevinRepos.push(clean);
                }
              } else if (row.integration.provider === "github") {
                if (!seenBoundGhIds.has(row.integration.id)) {
                  seenBoundGhIds.add(row.integration.id);
                  boundGithubIntegrations.push(row.integration);
                }
                const f = parseProjectFilterConfig(row.binding.filterConfigJson);
                for (const r of f.repos ?? []) {
                  const clean = normalizeRepo(r);
                  if (clean) boardGithubRepos.push(clean);
                }
                for (const org of f.orgs ?? []) {
                  const clean = org.trim().replace(/^\/+|\/+$/g, "");
                  if (clean) boardGithubOrgs.push(clean);
                }
              }
            }

            const ghIntegrations =
              !unfiltered && boundGithubIntegrations.length > 0
                ? boundGithubIntegrations
                : await db
                    .select()
                    .from(integrations)
                    .where(
                      and(eq(integrations.userId, user.id), eq(integrations.provider, "github")),
                    )
                    .orderBy(desc(integrations.updatedAt))
                    .limit(4);

            const globalGithubRepos: string[] = [];
            for (const gh of ghIntegrations) {
              const cfg = parseJsonSafe<{ repos?: unknown }>(gh.configJson, {});
              if (Array.isArray(cfg.repos)) {
                for (const r of cfg.repos) {
                  if (typeof r === "string") {
                    const clean = normalizeRepo(r);
                    if (clean) globalGithubRepos.push(clean);
                  }
                }
              }
            }

            return {
              boardDevinRepos: Array.from(new Set(boardDevinRepos)),
              boardGithubRepos: Array.from(new Set(boardGithubRepos)),
              boardGithubOrgs: Array.from(new Set(boardGithubOrgs)),
              globalGithubRepos: Array.from(new Set(globalGithubRepos)),
              ghIntegrations,
            };
          })
          .pipe(Effect.mapError(toInternalError));

        const hasBoardExplicitFilter =
          scopeInfo.boardDevinRepos.length > 0 ||
          scopeInfo.boardGithubRepos.length > 0 ||
          scopeInfo.boardGithubOrgs.length > 0;

        const allowedRepoList = unfiltered
          ? []
          : hasBoardExplicitFilter
            ? Array.from(new Set([...scopeInfo.boardDevinRepos, ...scopeInfo.boardGithubRepos]))
            : scopeInfo.globalGithubRepos;

        const allowedOrgList = unfiltered
          ? []
          : hasBoardExplicitFilter
            ? scopeInfo.boardGithubOrgs
            : [];

        const isFiltered = !unfiltered && (allowedRepoList.length > 0 || allowedOrgList.length > 0);
        const allowedRepoSet = new Set(allowedRepoList.map((r) => r.toLowerCase()));
        const allowedOrgSet = new Set(allowedOrgList.map((o) => o.toLowerCase()));

        const matchesFilter = (fullName: string): boolean => {
          if (!isFiltered) return true;
          const lower = normalizeRepo(fullName).toLowerCase();
          if (!lower) return false;
          if (allowedRepoSet.has(lower)) return true;
          const owner = lower.split("/")[0] ?? "";
          if (owner && allowedOrgSet.has(owner)) return true;
          return false;
        };

        const filterSig = unfiltered
          ? "unfiltered"
          : `${[...allowedRepoSet].sort().join(",")}|${[...allowedOrgSet].sort().join(",")}|${scopeInfo.ghIntegrations.map((g) => g.id).join(",")}`;
        const cacheKey = `devin-repos-v2:${user.id}:${projectId ?? "all"}:${integrationId ?? "default"}:${filterSig}`;

        if (!bypassCache) {
          const cachedRaw = yield* Effect.tryPromise({
            try: () => appEnv.env.SESSION_KV.get(cacheKey),
            catch: () => new InternalServerError({ message: "KV cache read failed" }),
          }).pipe(Effect.catch(() => Effect.succeed(null)));

          if (cachedRaw) {
            try {
              const parsed = JSON.parse(cachedRaw) as DevinRepositoriesResult;
              if (Array.isArray(parsed.items)) {
                return parsed;
              }
            } catch {
              // ignore stale cache entry
            }
          }
        }

        return yield* Effect.tryPromise({
          try: async (): Promise<DevinRepositoriesResult> => {
            const byKey = new Map<string, DevinRepositoryOption>();
            const sources = new Set<string>();
            const warnings: string[] = [];

            const upsertRepo = (entry: DevinRepositoryOption) => {
              const clean = normalizeRepo(entry.fullName);
              if (!clean || !matchesFilter(clean)) return;
              const key = clean.toLowerCase();
              const existing = byKey.get(key);
              if (!existing) {
                byKey.set(key, { ...entry, fullName: clean });
                return;
              }
              byKey.set(key, {
                ...existing,
                description: existing.description ?? entry.description ?? null,
                language: existing.language ?? entry.language ?? null,
                isPrivate: existing.isPrivate ?? entry.isPrivate,
              });
            };

            const splitRepoName = (fullName: string) => {
              const parts = fullName.split("/").filter(Boolean);
              return {
                owner: parts.length >= 2 ? (parts[0] ?? "") : "",
                name: parts.length >= 2 ? parts.slice(1).join("/") : fullName,
              };
            };

            const devinConn = await loadUserDevinIntegration(appEnv.env.DB, user.id, {
              projectId,
              integrationId,
            });

            const defaultRepos = Array.from(
              new Set(
                [...(devinConn?.devinConfig?.defaultRepos ?? []), ...scopeInfo.boardDevinRepos]
                  .map(normalizeRepo)
                  .filter(Boolean),
              ),
            );

            for (const fullName of defaultRepos) {
              const { owner, name } = splitRepoName(fullName);
              upsertRepo({
                fullName,
                name,
                owner,
                source: "project_default",
                description: "Board default repository",
                language: null,
              });
            }
            if (defaultRepos.length > 0) sources.add("project_default");

            // Seed explicit board/integration filtered repos so they are always selectable
            // even if a live upstream API call is unavailable or rate-limited.
            if (isFiltered) {
              for (const fullName of allowedRepoList) {
                const { owner, name } = splitRepoName(fullName);
                upsertRepo({
                  fullName,
                  name,
                  owner,
                  source: scopeInfo.boardDevinRepos.some(
                    (r) => r.toLowerCase() === fullName.toLowerCase(),
                  )
                    ? "project_default"
                    : "github",
                  description: null,
                  language: null,
                });
              }
            }

            const [devinReposRes, ghResult, historyRows] = await Promise.all([
              devinConn
                ? listDevinRepositories(devinConn.clientConfig).catch((err) => ({
                    available: false,
                    version: "v3" as const,
                    reason:
                      err instanceof Error ? err.message : "Could not load Devin org repositories.",
                    items: [],
                  }))
                : Promise.resolve(null),
              dbService
                .use(async (db) => {
                  const liveRepos: Array<{
                    fullName: string;
                    name: string;
                    owner: string;
                    isPrivate: boolean;
                  }> = [];

                  for (const gh of scopeInfo.ghIntegrations) {
                    try {
                      const refreshed = await refreshOAuthIfNeeded(gh.encryptedCredentials, {
                        onRefreshed: async (updatedRaw) => {
                          await appEnv.env.DB.prepare(
                            "UPDATE integrations SET encrypted_credentials = ?1, updated_at = ?2 WHERE id = ?3",
                          )
                            .bind(updatedRaw, Math.floor(Date.now() / 1000), gh.id)
                            .run();
                        },
                      });
                      const authHeaders = buildAuthorizationHeader(refreshed.creds);
                      if (!authHeaders.Authorization) continue;
                      const fetched = await fetchGitHubRepositories(authHeaders);
                      liveRepos.push(...fetched);
                    } catch {
                      // non-fatal: continue to synced tasks fallback
                    }
                  }

                  const taskConditions = [
                    eq(externalTasks.userId, user.id),
                    eq(externalTasks.provider, "github"),
                  ];
                  if (projectId && !unfiltered) {
                    taskConditions.push(eq(externalTasks.projectId, projectId));
                  }

                  const syncedRows = await db
                    .select({
                      externalId: externalTasks.externalId,
                      metadataJson: externalTasks.metadataJson,
                    })
                    .from(externalTasks)
                    .where(and(...taskConditions))
                    .orderBy(desc(externalTasks.updatedAt))
                    .limit(200);

                  return { liveRepos, syncedRows };
                })
                .pipe(Effect.runPromise)
                .catch(() => ({ liveRepos: [], syncedRows: [] })),
              dbService
                .use((db) => {
                  const histConditions = [eq(devinSessions.userId, user.id)];
                  if (projectId && !unfiltered) {
                    histConditions.push(eq(devinSessions.projectId, projectId));
                  }
                  return db
                    .select({ reposJson: devinSessions.reposJson })
                    .from(devinSessions)
                    .where(and(...histConditions))
                    .orderBy(desc(devinSessions.createdAt))
                    .limit(40);
                })
                .pipe(Effect.runPromise)
                .catch(() => []),
            ]);

            if (devinReposRes) {
              if (devinReposRes.items.length > 0) {
                let matchedAny = false;
                for (const repo of devinReposRes.items) {
                  if (!matchesFilter(repo.fullName)) continue;
                  matchedAny = true;
                  upsertRepo({
                    fullName: repo.fullName,
                    name: repo.name,
                    owner: repo.owner,
                    source: "devin",
                    description: repo.description,
                    language: repo.language,
                  });
                }
                if (matchedAny) sources.add("devin");
              } else if (!devinReposRes.available && devinReposRes.reason) {
                warnings.push(devinReposRes.reason);
              }
            }

            if (ghResult.liveRepos.length > 0) {
              let matchedAny = false;
              for (const repo of ghResult.liveRepos) {
                if (!matchesFilter(repo.fullName)) continue;
                matchedAny = true;
                upsertRepo({
                  fullName: repo.fullName,
                  name: repo.name,
                  owner: repo.owner,
                  source: "github",
                  isPrivate: repo.isPrivate,
                });
              }
              if (matchedAny) sources.add("github");
            }

            for (const row of ghResult.syncedRows) {
              let repoName = "";
              if (row.metadataJson) {
                try {
                  const meta = JSON.parse(row.metadataJson) as { repo?: string };
                  if (typeof meta.repo === "string") repoName = meta.repo.trim();
                } catch {
                  // ignore
                }
              }
              if (!repoName && row.externalId.includes("/") && row.externalId.includes("#")) {
                repoName = row.externalId.split("#")[0]?.trim() ?? "";
              }
              if (repoName && matchesFilter(repoName)) {
                sources.add("github");
                const { owner, name } = splitRepoName(repoName);
                upsertRepo({
                  fullName: repoName,
                  name,
                  owner,
                  source: "github",
                });
              }
            }

            for (const row of historyRows) {
              if (!row.reposJson) continue;
              try {
                const parsed = JSON.parse(row.reposJson) as unknown;
                if (Array.isArray(parsed)) {
                  for (const item of parsed) {
                    if (typeof item === "string" && item.trim() && matchesFilter(item.trim())) {
                      sources.add("history");
                      const { owner, name } = splitRepoName(item.trim());
                      upsertRepo({
                        fullName: item.trim(),
                        name,
                        owner,
                        source: "history",
                      });
                    }
                  }
                }
              } catch {
                // ignore malformed json
              }
            }

            const result: DevinRepositoriesResult = {
              items: Array.from(byKey.values()),
              defaultRepos,
              sources: Array.from(sources),
              filteredByBoard: isFiltered,
              warning: byKey.size === 0 && warnings.length > 0 ? (warnings[0] ?? null) : null,
            };

            if (result.items.length > 0) {
              await appEnv.env.SESSION_KV.put(cacheKey, JSON.stringify(result), {
                expirationTtl: 300,
              }).catch(() => undefined);
            }

            return result;
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to list Devin repositories",
            }),
        });
      }),

      createPlaybook: Effect.fn(function* ({ query, payload }) {
        const user = yield* CurrentUser;
        const title = payload.title.trim();
        const body = payload.body.trim();
        if (!title || !body) {
          return yield* new BadRequestError({
            message: "Playbook title and instructions body are required.",
          });
        }
        return yield* Effect.tryPromise({
          try: async () => {
            const devinConn = await loadUserDevinIntegration(appEnv.env.DB, user.id, {
              projectId: query.projectId ?? null,
              integrationId: query.integrationId ?? null,
            });
            if (!devinConn) {
              throw new Error("Devin is not connected. Connect Devin in Integrations first.");
            }
            return createDevinPlaybook(devinConn.clientConfig, {
              title,
              body,
              macro: payload.macro,
            });
          },
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Failed to create Devin playbook",
            }),
        });
      }),

      listAutomations: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async () => {
            const devinConn = await loadUserDevinIntegration(appEnv.env.DB, user.id, {
              projectId: query.projectId ?? null,
              integrationId: query.integrationId ?? null,
            });
            if (!devinConn) {
              return {
                connected: false,
                available: false,
                version: null,
                integrationId: null,
                integrationDisplayName: null,
                orgId: null,
                reason: "Connect Devin in Integrations to manage Devin Automations.",
                items: [],
              };
            }
            const res = await listDevinAutomations(devinConn.clientConfig);
            return {
              connected: true,
              available: res.available,
              version: res.version,
              integrationId: devinConn.row.id,
              integrationDisplayName: devinConn.row.displayName,
              orgId: devinConn.clientConfig.orgId ?? null,
              reason: res.reason,
              items: res.items,
            };
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to list Devin automations",
            }),
        });
      }),

      createAutomation: Effect.fn(function* ({ query, payload }) {
        const user = yield* CurrentUser;
        const name = payload.name.trim();
        const prompt = payload.prompt.trim();
        if (!name || !prompt) {
          return yield* new BadRequestError({
            message: "Automation name and prompt instructions are required.",
          });
        }
        return yield* Effect.tryPromise({
          try: async () => {
            const devinConn = await loadUserDevinIntegration(appEnv.env.DB, user.id, {
              projectId: query.projectId ?? null,
              integrationId: query.integrationId ?? null,
            });
            if (!devinConn) {
              throw new Error("Devin is not connected. Connect Devin in Integrations first.");
            }
            return createDevinAutomation(devinConn.clientConfig, {
              name,
              description: payload.description,
              triggerType: payload.triggerType,
              cronExpression: payload.cronExpression,
              timezone: payload.timezone?.trim() || user.timezone || "UTC",
              prompt,
              playbookId: payload.playbookId,
              repos: payload.repos ? [...payload.repos] : undefined,
              enabled: payload.enabled,
            });
          },
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Failed to create Devin automation",
            }),
        });
      }),

      updateAutomation: Effect.fn(function* ({ params, query, payload }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async () => {
            const devinConn = await loadUserDevinIntegration(appEnv.env.DB, user.id, {
              projectId: query.projectId ?? null,
              integrationId: query.integrationId ?? null,
            });
            if (!devinConn) {
              throw new Error("Devin is not connected. Connect Devin in Integrations first.");
            }
            return updateDevinAutomation(devinConn.clientConfig, params.id, {
              name: payload.name,
              description: payload.description,
              prompt: payload.prompt,
              enabled: payload.enabled,
            });
          },
          catch: (cause) => {
            const msg = cause instanceof Error ? cause.message : "Failed to update automation";
            if (msg.toLowerCase().includes("404") || msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),

      deleteAutomation: Effect.fn(function* ({ params, query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async () => {
            const devinConn = await loadUserDevinIntegration(appEnv.env.DB, user.id, {
              projectId: query.projectId ?? null,
              integrationId: query.integrationId ?? null,
            });
            if (!devinConn) {
              throw new Error("Devin is not connected. Connect Devin in Integrations first.");
            }
            return deleteDevinAutomation(devinConn.clientConfig, params.id);
          },
          catch: (cause) => {
            const msg = cause instanceof Error ? cause.message : "Failed to delete automation";
            if (msg.toLowerCase().includes("404") || msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            return new BadRequestError({ message: msg });
          },
        });
      }),
    });
  }),
);
