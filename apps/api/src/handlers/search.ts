import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import { DbService } from "@trackerdo/db";
import { todayWorkdayIso } from "@trackerdo/domain";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  appendBrainThreadTurn,
  askAgenticBrain,
  clearBrainThreads,
  deleteBrainThread,
  generateStandupDraft,
  getBrainThread,
  listBrainThreads,
  loadSavedStandupDraft,
  loadUserAiPrefs,
  resolveAiRuntime,
  runHybridRetrieval,
  saveUserAiPrefs,
  toAiConfigView,
  updateSavedStandupDraft,
} from "../ai-engine.js";
import { AppEnv } from "../env.js";
import { ensureUserDefaultProject } from "../project-helpers.js";

export const SearchHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "search",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      query: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const trimmed = query.q.trim();
        if (!trimmed || !/[a-zA-Z0-9]/.test(trimmed)) {
          return yield* new BadRequestError({
            message: "Search query must contain at least one alphanumeric term.",
          });
        }

        const parsedLimit = query.limit ? Number.parseInt(query.limit, 10) : 20;
        const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(50, parsedLimit)) : 20;

        return yield* Effect.tryPromise({
          try: () =>
            runHybridRetrieval(dbService.raw, appEnv.env.SESSION_KV, user.id, trimmed, limit),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Hybrid search failed",
            }),
        });
      }),

      ask: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const question = payload.question.trim();
        if (!question || !/[a-zA-Z0-9]/.test(question)) {
          return yield* new BadRequestError({
            message: "Question must contain at least one alphanumeric term.",
          });
        }

        const limit = Math.max(1, Math.min(12, payload.limit ?? 6));

        return yield* Effect.tryPromise({
          try: async () => {
            const existingThread = payload.threadId
              ? await getBrainThread(appEnv.env.SESSION_KV, user.id, payload.threadId)
              : null;
            const conversationHistory = existingThread?.turns.map((t) => ({
              question: t.question,
              answer: t.answer,
            }));

            const answer = await askAgenticBrain({
              env: appEnv.env,
              rawDb: dbService.raw,
              userId: user.id,
              question,
              limit,
              projectId: payload.projectId ?? null,
              timezone: user.timezone,
              workdayRolloverHour: user.workdayRolloverHour,
              conversationHistory,
            });

            const saved = await appendBrainThreadTurn(appEnv.env.SESSION_KV, user.id, {
              threadId: existingThread?.id ?? payload.threadId ?? null,
              projectId: existingThread ? existingThread.projectId : (payload.projectId ?? null),
              answer,
            });

            return {
              ...answer,
              threadId: saved.thread.id,
              turnId: saved.turn.id,
              createdAt: saved.turn.createdAt,
            };
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "AI Brain query failed",
            }),
        });
      }),

      listHistory: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const parsedLimit = query.limit ? Number.parseInt(query.limit, 10) : 30;
        const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(40, parsedLimit)) : 30;
        return yield* Effect.tryPromise({
          try: () => listBrainThreads(appEnv.env.SESSION_KV, user.id, query.projectId, limit),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to load AI Brain history",
            }),
        });
      }),

      deleteHistoryThread: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => deleteBrainThread(appEnv.env.SESSION_KV, user.id, params.threadId),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to delete history entry",
            }),
        });
      }),

      clearHistory: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => clearBrainThreads(appEnv.env.SESSION_KV, user.id, query.projectId),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to clear AI Brain history",
            }),
        });
      }),

      aiConfig: Effect.fn(function* () {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async () => {
            const prefs = await loadUserAiPrefs(appEnv.env.SESSION_KV, user.id);
            const runtime = resolveAiRuntime(appEnv.env, prefs);
            return toAiConfigView(runtime);
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to load AI settings",
            }),
        });
      }),

      updateAiConfig: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        if (
          payload.baseUrl?.trim() &&
          !payload.baseUrl.trim().startsWith("http://") &&
          !payload.baseUrl.trim().startsWith("https://")
        ) {
          return yield* new BadRequestError({
            message: "AI Base URL must start with http:// or https://.",
          });
        }

        return yield* Effect.tryPromise({
          try: async () => {
            const saved = await saveUserAiPrefs(appEnv.env.SESSION_KV, user.id, payload);
            const runtime = resolveAiRuntime(appEnv.env, saved);
            return toAiConfigView(runtime);
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to save AI settings",
            }),
        });
      }),

      getStandup: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const fallbackToday = todayWorkdayIso(user.timezone, user.workdayRolloverHour);
        return yield* Effect.tryPromise({
          try: async () => {
            const rawProj = query.projectId?.trim();
            const resolvedProjId =
              rawProj && rawProj !== "all" && rawProj !== "inbox"
                ? rawProj
                : (await ensureUserDefaultProject(dbService.raw, user.id)).id;
            return loadSavedStandupDraft(
              appEnv.env.SESSION_KV,
              user.id,
              query.date,
              resolvedProjId,
              fallbackToday,
            );
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to load saved standup",
            }),
        });
      }),

      draftStandup: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () =>
            generateStandupDraft({
              env: appEnv.env,
              rawDb: dbService.raw,
              userId: user.id,
              targetDate: payload.date,
              projectId: payload.projectId ?? null,
              timezone: user.timezone,
              workdayRolloverHour: user.workdayRolloverHour,
            }),
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to draft standup",
            }),
        });
      }),

      saveStandup: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.date)) {
          return yield* new BadRequestError({
            message: "Invalid date format. Expected YYYY-MM-DD.",
          });
        }
        if (!payload.standup.trim()) {
          return yield* new BadRequestError({
            message: "Standup draft text cannot be empty.",
          });
        }
        return yield* Effect.tryPromise({
          try: async () => {
            const rawProj = payload.projectId?.trim();
            const resolvedProjId =
              rawProj && rawProj !== "all" && rawProj !== "inbox"
                ? rawProj
                : (await ensureUserDefaultProject(dbService.raw, user.id)).id;
            return updateSavedStandupDraft(
              appEnv.env.SESSION_KV,
              user.id,
              payload.date,
              payload.standup,
              resolvedProjId,
            );
          },
          catch: (cause) =>
            new InternalServerError({
              message: cause instanceof Error ? cause.message : "Failed to save standup draft",
            }),
        });
      }),
    });
  }),
);
