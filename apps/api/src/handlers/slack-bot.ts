import {
  BadRequestError,
  CurrentUser,
  ForbiddenError,
  InternalServerError,
  NotFoundError,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  createApprovalRequest,
  decideApprovalRequest,
  listApprovalsForUser,
} from "../approvals.js";
import { AppEnv } from "../env.js";
import { parseJsonSafe } from "../integration-helpers.js";
import {
  createAutoUpdateForUser,
  deleteAutoUpdateForUser,
  generateSlackPairCodeForUser,
  getSlackBotStatusForUser,
  listAutoUpdatesForUser,
  runSlackAutoUpdateNowForUser,
  simulateSlackCommandForUser,
  unlinkSlackForUser,
  updateAutoUpdateForUser,
  updateSlackBotPrefsForUser,
} from "../slack-bot.js";

const toInternalError = (cause: unknown) =>
  new InternalServerError({
    message: cause instanceof Error ? cause.message : "Slack bot operation failed",
  });

export const SlackBotHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "slackBot",
  Effect.fn(function* (handlers) {
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      status: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => getSlackBotStatusForUser(appEnv.env, user.id, query.integrationId ?? null),
          catch: toInternalError,
        });
      }),

      createPairCode: Effect.fn(function* () {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => generateSlackPairCodeForUser(appEnv.env, user.id),
          catch: toInternalError,
        });
      }),

      updatePrefs: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        if (payload.eodCheckinTime && !/^\d{1,2}:\d{2}$/.test(payload.eodCheckinTime.trim())) {
          return yield* new BadRequestError({
            message: "EOD check-in time must be in HH:MM 24-hour format (e.g. 17:30).",
          });
        }
        return yield* Effect.tryPromise({
          try: () => updateSlackBotPrefsForUser(appEnv.env, user.id, payload),
          catch: toInternalError,
        });
      }),

      unlink: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        yield* Effect.tryPromise({
          try: () => unlinkSlackForUser(appEnv.env, user.id, query.integrationId ?? null),
          catch: toInternalError,
        });
        return { ok: true };
      }),

      simulate: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => simulateSlackCommandForUser(appEnv.env, appEnv.ctx, user.id, payload),
          catch: toInternalError,
        });
      }),

      listApprovals: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => listApprovalsForUser(appEnv.env, user.id, query.projectId ?? null),
          catch: toInternalError,
        });
      }),

      createApproval: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        if (!payload.title.trim()) {
          return yield* new BadRequestError({ message: "Approval title is required." });
        }
        const parsedPayload = parseJsonSafe<Record<string, unknown>>(payload.payloadJson, {});
        return yield* Effect.tryPromise({
          try: () =>
            createApprovalRequest(appEnv.env, {
              requesterUserId: user.id,
              organizationId: user.activeOrganizationId,
              projectId: payload.projectId ?? null,
              kind: payload.kind,
              title: payload.title,
              summary: payload.summary,
              approverSlackUserId: payload.approverSlackUserId ?? null,
              approverEmail: payload.approverEmail ?? null,
              targetChannel: payload.targetChannel ?? null,
              relatedTaskId: payload.relatedTaskId ?? null,
              payload: parsedPayload,
              expiresInHours: payload.expiresInHours,
            }),
          catch: toInternalError,
        });
      }),

      decideApproval: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: async () => {
            const res = await decideApprovalRequest(appEnv.env, {
              approvalId: params.id,
              decision: payload.decision,
              deciderUserId: user.id,
              note: payload.note ?? null,
              overridePrompt: payload.overridePrompt ?? null,
            });
            return res.item;
          },
          catch: (err) => {
            const msg = err instanceof Error ? err.message : "Failed to decide approval";
            if (msg.toLowerCase().includes("not found")) {
              return new NotFoundError({ message: msg });
            }
            if (
              msg.toLowerCase().includes("not authorized") ||
              msg.toLowerCase().includes("only the")
            ) {
              return new ForbiddenError({ message: msg });
            }
            return new InternalServerError({ message: msg });
          },
        });
      }),

      listAutoUpdates: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => listAutoUpdatesForUser(appEnv.env, user.id, query.projectId ?? null),
          catch: toInternalError,
        });
      }),

      createAutoUpdate: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        if (!payload.name.trim() || !payload.targetChannel.trim()) {
          return yield* new BadRequestError({
            message: "Rule name and target Slack channel are required.",
          });
        }
        return yield* Effect.tryPromise({
          try: () => createAutoUpdateForUser(appEnv.env, user.id, payload),
          catch: (err) =>
            new BadRequestError({
              message: err instanceof Error ? err.message : "Failed to create auto-update rule",
            }),
        });
      }),

      updateAutoUpdate: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const updated = yield* Effect.tryPromise({
          try: () => updateAutoUpdateForUser(appEnv.env, user.id, params.id, payload),
          catch: (err) =>
            new BadRequestError({
              message: err instanceof Error ? err.message : "Failed to update auto-update rule",
            }),
        });
        if (!updated) {
          return yield* new NotFoundError({ message: `Auto-update rule ${params.id} not found.` });
        }
        return updated;
      }),

      deleteAutoUpdate: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const deleted = yield* Effect.tryPromise({
          try: () => deleteAutoUpdateForUser(appEnv.env, user.id, params.id),
          catch: toInternalError,
        });
        if (!deleted) {
          return yield* new NotFoundError({ message: `Auto-update rule ${params.id} not found.` });
        }
        return { ok: true };
      }),

      runAutoUpdateNow: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const result = yield* Effect.tryPromise({
          try: () => runSlackAutoUpdateNowForUser(appEnv.env, user.id, params.id),
          catch: toInternalError,
        });
        if (!result) {
          return yield* new NotFoundError({ message: `Auto-update rule ${params.id} not found.` });
        }
        return result;
      }),
    });
  }),
);
