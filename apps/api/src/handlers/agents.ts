import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  NotFoundError,
  TooManyRequestsError,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import {
  agentRuns,
  agentSchedules,
  backgroundJobs,
  DbService,
  devinBots,
  devinSessions,
  slackUserLinks,
} from "@trackerdo/db";
import { listSlackTargets, resolveDevinApiVersion } from "@trackerdo/integrations";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { computeNextRunAt, executeAgentRun } from "../agent-runner.js";
import { listUserBackgroundJobs, serializeBackgroundJob } from "../background-jobs.js";
import { serializeDevinBotsWithMeta } from "../devin-bots.js";
import { AppEnv } from "../env.js";
import {
  attachLinkedWorklogDatesToSessions,
  createInAppNotification,
  dispatchSlackReminder,
  listUserSlackWorkspaces,
  loadUserDevinIntegration,
  loadUserSlackIntegration,
  serializeAgentRun,
  serializeAgentSchedule,
  serializeDevinSession,
} from "../integration-helpers.js";
import { checkUserAiRateLimit } from "../signup-security.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

export const AgentHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "agents",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      listSchedules: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* dbService
          .use(async (db) => {
            const conditions = [eq(agentSchedules.userId, user.id)];
            if (
              query.projectId?.trim() &&
              query.projectId !== "all" &&
              query.projectId !== "inbox"
            ) {
              conditions.push(eq(agentSchedules.projectId, query.projectId.trim()));
            }
            const rows = await db
              .select()
              .from(agentSchedules)
              .where(and(...conditions))
              .orderBy(desc(agentSchedules.createdAt));
            return rows.map(serializeAgentSchedule);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      createSchedule: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const name = payload.name.trim();
        const prompt = payload.prompt.trim();
        if (!name || !prompt) {
          return yield* new BadRequestError({
            message: "Schedule name and agent instructions are required.",
          });
        }

        const cadence = payload.cadence ?? "daily";
        const runTime = payload.runTime?.trim() || "09:00";
        if (!/^\d{1,2}:\d{2}$/.test(runTime)) {
          return yield* new BadRequestError({
            message: "Run time must be in HH:MM 24-hour format (e.g. 09:00 or 17:30).",
          });
        }
        const timezone = payload.timezone?.trim() || user.timezone || "UTC";
        const enabled = payload.enabled ?? true;
        const nextRunAt = enabled
          ? computeNextRunAt({
              cadence,
              runTime,
              dayOfWeek: payload.dayOfWeek ?? null,
              timezone,
            })
          : null;

        return yield* dbService
          .use(async (db) => {
            const now = new Date();
            const [created] = await db
              .insert(agentSchedules)
              .values({
                userId: user.id,
                projectId:
                  payload.projectId && payload.projectId !== "all" && payload.projectId !== "inbox"
                    ? payload.projectId
                    : null,
                name: name.slice(0, 120),
                description: (payload.description ?? "").trim().slice(0, 300),
                prompt: prompt.slice(0, 4000),
                cadence,
                runTime,
                dayOfWeek: payload.dayOfWeek ?? null,
                timezone,
                enabled,
                allowInAppNotify: payload.allowInAppNotify ?? true,
                allowSlackReminder: payload.allowSlackReminder ?? false,
                allowDevinFix: payload.allowDevinFix ?? false,
                targetDevinBotId: payload.targetDevinBotId?.trim() || null,
                allowCreateTask: payload.allowCreateTask ?? false,
                requireSlackApproval: payload.requireSlackApproval ?? false,
                slackTarget: payload.slackTarget?.trim() || null,
                lastRunAt: null,
                nextRunAt,
                createdAt: now,
                updatedAt: now,
              })
              .returning();
            if (!created) throw new Error("Failed to create agent schedule");
            return serializeAgentSchedule(created);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      updateSchedule: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const existing = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(agentSchedules)
              .where(and(eq(agentSchedules.id, params.id), eq(agentSchedules.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!existing) {
          return yield* new NotFoundError({ message: `Agent schedule ${params.id} not found` });
        }

        const nextCadence = payload.cadence ?? existing.cadence;
        const nextRunTime = payload.runTime?.trim() ?? existing.runTime;
        if (!/^\d{1,2}:\d{2}$/.test(nextRunTime)) {
          return yield* new BadRequestError({
            message: "Run time must be in HH:MM 24-hour format.",
          });
        }
        const nextDayOfWeek =
          payload.dayOfWeek !== undefined ? payload.dayOfWeek : existing.dayOfWeek;
        const nextTimezone = payload.timezone?.trim() || existing.timezone;
        const nextEnabled = payload.enabled ?? Boolean(existing.enabled);

        const nextRunAt = nextEnabled
          ? computeNextRunAt({
              cadence: nextCadence,
              runTime: nextRunTime,
              dayOfWeek: nextDayOfWeek,
              timezone: nextTimezone,
            })
          : null;

        return yield* dbService
          .use(async (db) => {
            const [updated] = await db
              .update(agentSchedules)
              .set({
                name:
                  payload.name !== undefined ? payload.name.trim().slice(0, 120) : existing.name,
                projectId:
                  payload.projectId !== undefined
                    ? payload.projectId &&
                      payload.projectId !== "all" &&
                      payload.projectId !== "inbox"
                      ? payload.projectId
                      : null
                    : existing.projectId,
                description:
                  payload.description !== undefined
                    ? payload.description.trim().slice(0, 300)
                    : existing.description,
                prompt:
                  payload.prompt !== undefined
                    ? payload.prompt.trim().slice(0, 4000)
                    : existing.prompt,
                cadence: nextCadence,
                runTime: nextRunTime,
                dayOfWeek: nextDayOfWeek,
                timezone: nextTimezone,
                enabled: nextEnabled,
                allowInAppNotify: payload.allowInAppNotify ?? Boolean(existing.allowInAppNotify),
                allowSlackReminder:
                  payload.allowSlackReminder ?? Boolean(existing.allowSlackReminder),
                allowDevinFix: payload.allowDevinFix ?? Boolean(existing.allowDevinFix),
                targetDevinBotId:
                  payload.targetDevinBotId !== undefined
                    ? payload.targetDevinBotId?.trim() || null
                    : existing.targetDevinBotId,
                allowCreateTask: payload.allowCreateTask ?? Boolean(existing.allowCreateTask),
                requireSlackApproval:
                  payload.requireSlackApproval ?? Boolean(existing.requireSlackApproval),
                slackTarget:
                  payload.slackTarget !== undefined
                    ? payload.slackTarget?.trim() || null
                    : existing.slackTarget,
                nextRunAt,
                updatedAt: new Date(),
              })
              .where(eq(agentSchedules.id, existing.id))
              .returning();
            if (!updated) throw new Error("Failed to update agent schedule");
            return serializeAgentSchedule(updated);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      deleteSchedule: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const deleted = yield* dbService
          .use(async (db) => {
            const rows = await db
              .delete(agentSchedules)
              .where(and(eq(agentSchedules.id, params.id), eq(agentSchedules.userId, user.id)))
              .returning({ id: agentSchedules.id });
            return rows.length > 0;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!deleted) {
          return yield* new NotFoundError({ message: `Agent schedule ${params.id} not found` });
        }
        return { ok: true };
      }),

      runSchedule: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const sched = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(agentSchedules)
              .where(and(eq(agentSchedules.id, params.id), eq(agentSchedules.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!sched) {
          return yield* new NotFoundError({ message: `Agent schedule ${params.id} not found` });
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

        return yield* Effect.tryPromise({
          try: () =>
            executeAgentRun({
              env: appEnv.env,
              rawDb: appEnv.env.DB,
              userId: user.id,
              scheduleId: sched.id,
              scheduleName: sched.name,
              trigger: "manual",
              prompt: sched.prompt,
              allowInAppNotify: Boolean(sched.allowInAppNotify),
              allowSlackReminder: Boolean(sched.allowSlackReminder),
              allowDevinFix: Boolean(sched.allowDevinFix),
              allowCreateTask: Boolean(sched.allowCreateTask),
              requireSlackApproval: Boolean(sched.requireSlackApproval),
              slackTarget: sched.slackTarget,
              projectId: sched.projectId ?? null,
            }),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Agent run failed",
            }),
        });
      }),

      runAdHoc: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const prompt = payload.prompt.trim();
        if (!prompt) {
          return yield* new BadRequestError({ message: "Agent prompt is required." });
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

        return yield* Effect.tryPromise({
          try: () =>
            executeAgentRun({
              env: appEnv.env,
              rawDb: appEnv.env.DB,
              userId: user.id,
              scheduleId: null,
              scheduleName: "On-Demand Agent Run",
              trigger: "manual",
              prompt,
              allowInAppNotify: payload.allowInAppNotify ?? true,
              allowSlackReminder: payload.allowSlackReminder ?? false,
              allowDevinFix: payload.allowDevinFix ?? false,
              allowCreateTask: payload.allowCreateTask ?? false,
              requireSlackApproval: payload.requireSlackApproval ?? false,
              slackTarget: payload.slackTarget ?? null,
              projectId:
                payload.projectId && payload.projectId !== "all" && payload.projectId !== "inbox"
                  ? payload.projectId
                  : null,
            }),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Ad-hoc agent run failed",
            }),
        });
      }),

      listRuns: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const parsedLimit = query.limit ? Number.parseInt(query.limit, 10) : 25;
        const limit = Number.isFinite(parsedLimit) ? Math.min(60, Math.max(1, parsedLimit)) : 25;

        return yield* dbService
          .use(async (db) => {
            const conditions = [eq(agentRuns.userId, user.id)];
            if (query.scheduleId?.trim()) {
              conditions.push(eq(agentRuns.scheduleId, query.scheduleId.trim()));
            }
            const rows = await db
              .select()
              .from(agentRuns)
              .where(and(...conditions))
              .orderBy(desc(agentRuns.startedAt))
              .limit(limit);
            return rows.map(serializeAgentRun);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      sendSlackReminder: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const hasTaskAttachments =
          Boolean(payload.taskId) &&
          Boolean(
            payload.includeTaskLink ||
              payload.includeLinkedPrs ||
              payload.includeDevinSessions ||
              (payload.prIds && payload.prIds.length > 0) ||
              (payload.devinSessionIds && payload.devinSessionIds.length > 0),
          );
        if (!payload.message.trim() && !hasTaskAttachments) {
          return yield* new BadRequestError({
            message: "Enter a message or select at least one task link to send to Slack.",
          });
        }

        return yield* Effect.tryPromise({
          try: async () => {
            const res = await dispatchSlackReminder(appEnv.env.DB, {
              userId: user.id,
              projectId: payload.projectId ?? null,
              integrationId: payload.integrationId ?? null,
              target: payload.target,
              message: payload.message,
              taskId: payload.taskId,
              includeTaskLink: payload.includeTaskLink,
              includeLinkedPrs: payload.includeLinkedPrs,
              includeDevinSessions: payload.includeDevinSessions,
              prIds: payload.prIds,
              devinSessionIds: payload.devinSessionIds,
              sendAsDm: payload.sendAsDm,
            });
            const label =
              payload.contextLabel === "standup"
                ? "Slack standup sent"
                : payload.taskId
                  ? "Slack task update sent"
                  : "Slack reminder sent";
            await createInAppNotification(appEnv.env.DB, {
              userId: user.id,
              kind: "slack",
              title: `${label} → ${res.resolvedTarget}`,
              body: (res.formattedText || payload.message).trim().slice(0, 400),
              actionUrl:
                payload.contextLabel === "standup"
                  ? "/worklog"
                  : payload.taskId
                    ? "/tasks"
                    : "/agents",
              relatedTaskId: payload.taskId ?? null,
            }).catch(() => undefined);
            return {
              ok: res.ok,
              channel: res.channel,
              resolvedTarget: res.resolvedTarget,
              deliveryMode: res.deliveryMode,
              formattedText: res.formattedText,
            };
          },
          catch: (cause) =>
            new BadRequestError({
              message: cause instanceof Error ? cause.message : "Failed to send Slack message",
            }),
        });
      }),

      listSlackTargets: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const linkedRows = yield* dbService
          .use((db) =>
            db
              .select({
                integrationId: slackUserLinks.integrationId,
                slackEmail: slackUserLinks.slackEmail,
              })
              .from(slackUserLinks)
              .where(eq(slackUserLinks.userId, user.id))
              .orderBy(desc(slackUserLinks.lastActiveAt))
              .limit(5),
          )
          .pipe(Effect.orElseSucceed(() => [] as const));

        return yield* Effect.tryPromise({
          try: async () => {
            const [slackConn, availableWorkspaces] = await Promise.all([
              loadUserSlackIntegration(appEnv.env.DB, user.id, {
                projectId: query.projectId ?? null,
                integrationId: query.integrationId ?? null,
              }),
              listUserSlackWorkspaces(appEnv.env.DB, user.id, appEnv.env.SLACK_SIGNING_SECRET),
            ]);
            if (!slackConn) {
              return {
                connected: false,
                integrationId: null,
                integrationDisplayName: null,
                teamId: null,
                teamName: null,
                isProjectBound: false,
                defaultTarget: null,
                selfEmail: linkedRows[0]?.slackEmail ?? user.email ?? null,
                deliveryMode: "none" as const,
                channels: [],
                users: [],
                availableWorkspaces,
              };
            }
            const targets = await listSlackTargets(slackConn.clientConfig);
            const deliveryMode = slackConn.clientConfig.token?.trim()
              ? ("bot_api" as const)
              : ("webhook" as const);
            const bestLink =
              linkedRows.find((r) => r.integrationId === slackConn.row.id) ?? linkedRows[0];
            return {
              connected: true,
              integrationId: slackConn.row.id,
              integrationDisplayName: slackConn.row.displayName,
              teamId: slackConn.teamId,
              teamName: slackConn.teamName,
              isProjectBound: slackConn.isProjectBound,
              defaultTarget: slackConn.clientConfig.defaultTarget ?? null,
              selfEmail: bestLink?.slackEmail ?? user.email ?? null,
              deliveryMode,
              channels: targets.channels,
              users: targets.users,
              availableWorkspaces,
            };
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to load Slack targets",
            }),
        });
      }),

      liveActivity: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const parsedLimit = query.limit ? Number.parseInt(query.limit, 10) : 30;
        const limit = Number.isFinite(parsedLimit) ? Math.max(5, Math.min(80, parsedLimit)) : 30;
        const scopedProjectId =
          query.projectId?.trim() && query.projectId !== "all" && query.projectId !== "inbox"
            ? query.projectId.trim()
            : null;

        return yield* dbService
          .use(async (db) => {
            const sessionConds = [eq(devinSessions.userId, user.id)];
            const botConds = [eq(devinBots.userId, user.id)];
            if (scopedProjectId) {
              sessionConds.push(eq(devinSessions.projectId, scopedProjectId));
              botConds.push(eq(devinBots.projectId, scopedProjectId));
            }
            const [jobs, sessionRows, botRows, runRows, devinConn] = await Promise.all([
              listUserBackgroundJobs(appEnv.env.DB, user.id, limit, scopedProjectId),
              db
                .select()
                .from(devinSessions)
                .where(and(...sessionConds))
                .orderBy(desc(devinSessions.updatedAt))
                .limit(limit),
              db
                .select()
                .from(devinBots)
                .where(and(...botConds))
                .orderBy(desc(devinBots.needsYouCount), desc(devinBots.updatedAt))
                .limit(25),
              db
                .select()
                .from(agentRuns)
                .where(eq(agentRuns.userId, user.id))
                .orderBy(desc(agentRuns.startedAt))
                .limit(15),
              loadUserDevinIntegration(appEnv.env.DB, user.id, { projectId: scopedProjectId }),
            ]);

            const sessions = await attachLinkedWorklogDatesToSessions(
              appEnv.env.DB,
              user.id,
              sessionRows.map(serializeDevinSession),
            );
            const bots = await serializeDevinBotsWithMeta(appEnv.env.DB, user.id, botRows, {
              includeChildren: false,
            });
            const botNeedsYouCount = bots.reduce((sum, b) => sum + b.needsYouCount, 0);
            const activeJobs = jobs.filter(
              (j) => j.status === "queued" || j.status === "running" || j.status === "waiting",
            );
            const activeDevin = sessions.filter((s) => {
              const st = s.status.toLowerCase();
              return (
                st !== "finished" &&
                st !== "completed" &&
                st !== "stopped" &&
                st !== "error" &&
                st !== "failed" &&
                st !== "suspended" &&
                st !== "sleeping" &&
                st !== "paused" &&
                st !== "idle" &&
                st !== "archived" &&
                st !== "expired" &&
                st !== "terminated"
              );
            });
            const waitingDevin = activeDevin.filter((s) => {
              const st = s.status.toLowerCase();
              return (
                st === "blocked" ||
                st === "waiting" ||
                st === "waiting_for_input" ||
                st === "needs_input" ||
                st === "needs_you"
              );
            });
            const runningAgents = runRows.filter((r) => r.status === "running");

            const waitingJobs = activeJobs.filter((j) => j.status === "waiting");
            const runningJobs = activeJobs.filter(
              (j) => j.status === "queued" || j.status === "running",
            );
            const runningDevin = activeDevin.filter((s) => {
              const st = s.status.toLowerCase();
              return (
                st !== "blocked" &&
                st !== "waiting" &&
                st !== "waiting_for_input" &&
                st !== "needs_input" &&
                st !== "needs_you"
              );
            });

            return {
              runningCount: runningJobs.length + runningDevin.length + runningAgents.length,
              waitingCount: waitingJobs.length + waitingDevin.length,
              activeJobCount: activeJobs.length,
              activeDevinCount: activeDevin.length,
              devinConnected: Boolean(devinConn),
              devinApiVersion: devinConn ? resolveDevinApiVersion(devinConn.clientConfig) : null,
              jobs,
              devinSessions: sessions,
              devinBots: bots,
              botNeedsYouCount,
              recentAgentRuns: runRows.map((r) => ({
                id: r.id,
                scheduleId: r.scheduleId ?? null,
                trigger: r.trigger,
                status: r.status,
                summary: r.summary,
                provider: r.provider,
                model: r.model,
                error: r.error ?? null,
                startedAt: r.startedAt.toISOString(),
                finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
              })),
            };
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      cancelJob: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const existing = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(backgroundJobs)
              .where(and(eq(backgroundJobs.id, params.id), eq(backgroundJobs.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!existing) {
          return yield* new NotFoundError({ message: `Job ${params.id} not found` });
        }

        // Best-effort terminate Cloudflare Workflow instance if it's still running
        const workflowRunId = existing.externalRunId;
        if (
          workflowRunId &&
          existing.kind === "task_sync" &&
          (existing.status === "queued" || existing.status === "running")
        ) {
          yield* Effect.tryPromise({
            try: async () => {
              const inst = await appEnv.env.TASK_SYNC_WORKFLOW.get(workflowRunId);
              await inst.terminate();
            },
            catch: () => new InternalServerError({ message: "skip" }),
          }).pipe(Effect.ignore);
        }

        return yield* dbService
          .use(async (db) => {
            const now = new Date();
            const [updated] = await db
              .update(backgroundJobs)
              .set({
                status: "cancelled",
                stage: "Cancelled by user",
                updatedAt: now,
                finishedAt: now,
              })
              .where(eq(backgroundJobs.id, existing.id))
              .returning();
            if (!updated) throw new Error("Failed to cancel job");
            return serializeBackgroundJob(updated);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      dismissJob: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const existing = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select()
              .from(backgroundJobs)
              .where(and(eq(backgroundJobs.id, params.id), eq(backgroundJobs.userId, user.id)))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!existing) {
          return yield* new NotFoundError({ message: `Job ${params.id} not found` });
        }

        const workflowRunId = existing.externalRunId;
        if (
          workflowRunId &&
          existing.kind === "task_sync" &&
          (existing.status === "queued" || existing.status === "running")
        ) {
          yield* Effect.tryPromise({
            try: async () => {
              const inst = await appEnv.env.TASK_SYNC_WORKFLOW.get(workflowRunId);
              await inst.terminate();
            },
            catch: () => new InternalServerError({ message: "skip" }),
          }).pipe(Effect.ignore);
        }

        yield* dbService
          .use(async (db) => {
            await db
              .delete(backgroundJobs)
              .where(and(eq(backgroundJobs.id, existing.id), eq(backgroundJobs.userId, user.id)));
          })
          .pipe(Effect.mapError(toInternalError));

        return { ok: true, id: existing.id };
      }),

      clearJobs: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const mode = payload.status ?? "failed";
        const targetStatuses =
          mode === "finished"
            ? (["completed", "failed", "cancelled"] as const)
            : (["failed"] as const);
        const scopedProjectId =
          payload.projectId?.trim() && payload.projectId !== "all" && payload.projectId !== "inbox"
            ? payload.projectId.trim()
            : null;

        const deleted = yield* dbService
          .use(async (db) => {
            const conds = [
              eq(backgroundJobs.userId, user.id),
              inArray(backgroundJobs.status, [...targetStatuses]),
            ];
            if (scopedProjectId) {
              conds.push(eq(backgroundJobs.projectId, scopedProjectId));
            }
            const removed = await db
              .delete(backgroundJobs)
              .where(and(...conds))
              .returning({ id: backgroundJobs.id });
            return removed.length;
          })
          .pipe(Effect.mapError(toInternalError));

        return { ok: true, deleted };
      }),
    });
  }),
);
