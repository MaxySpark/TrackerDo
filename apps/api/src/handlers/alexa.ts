import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  generateAlexaPairCodeForUser,
  getAlexaStatusForUser,
  simulateAlexaCommandForUser,
  unlinkAlexaForUser,
  updateAlexaPrefsForUser,
} from "../alexa.js";
import { AppEnv } from "../env.js";

const toInternalError = (cause: unknown) =>
  new InternalServerError({
    message: cause instanceof Error ? cause.message : "Alexa operation failed",
  });

export const AlexaHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "alexa",
  Effect.fn(function* (handlers) {
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      status: Effect.fn(function* () {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => getAlexaStatusForUser(appEnv.env, user.id),
          catch: toInternalError,
        });
      }),

      createPairCode: Effect.fn(function* () {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => generateAlexaPairCodeForUser(appEnv.env, user.id),
          catch: toInternalError,
        });
      }),

      updatePrefs: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        if (payload.skillId && !/^amzn1\.ask\.skill\.[a-zA-Z0-9-]+$/.test(payload.skillId.trim())) {
          return yield* new BadRequestError({
            message: "Skill ID must look like amzn1.ask.skill.<uuid>.",
          });
        }
        return yield* Effect.tryPromise({
          try: () => updateAlexaPrefsForUser(appEnv.env, user.id, payload),
          catch: toInternalError,
        });
      }),

      unlink: Effect.fn(function* () {
        const user = yield* CurrentUser;
        yield* Effect.tryPromise({
          try: () => unlinkAlexaForUser(appEnv.env, user.id),
          catch: toInternalError,
        });
        return { ok: true };
      }),

      simulate: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => simulateAlexaCommandForUser(appEnv.env, appEnv.ctx, user.id, payload),
          catch: toInternalError,
        });
      }),
    });
  }),
);
