import { TrackerDoApi } from "@trackerdo/api-contract";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AppEnv } from "../env.js";
import { isEmailVerificationRequired, isTurnstileEnabled } from "../signup-security.js";

export const SystemHandlers = HttpApiBuilder.group(TrackerDoApi, "system", (handlers) =>
  Effect.gen(function* () {
    const { env } = yield* AppEnv;
    return handlers.handleAll({
      health: () =>
        Effect.succeed({
          ok: true,
          service: "trackerdo-api",
          timestamp: new Date().toISOString(),
        }),
      authProviders: () =>
        Effect.succeed({
          google: Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim()),
          github: Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim()),
          email: Boolean(env.EMAIL),
          emailVerificationRequired: isEmailVerificationRequired(env),
          turnstileSiteKey: isTurnstileEnabled(env)
            ? (env.TURNSTILE_SITE_KEY?.trim() ?? null)
            : null,
        }),
    });
  }),
);
