import { CurrentUser, SessionAuth, UnauthorizedError } from "@trackerdo/api-contract";
import { Effect, Layer } from "effect";
import { HttpServerRequest } from "effect/http";
import { createAuth } from "../auth.js";
import { AppEnv } from "../env.js";
import { loadUserTimePrefs } from "../time-prefs.js";

export const SessionAuthLayer = Layer.effect(
  SessionAuth,
  Effect.gen(function* () {
    const { env } = yield* AppEnv;
    const auth = createAuth(env);

    return SessionAuth.of({
      cookie: Effect.fn(function* (httpEffect) {
        const req = yield* HttpServerRequest.HttpServerRequest;
        const headers = new Headers();
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === "string") {
            headers.set(k, v);
          }
        }

        const result = yield* Effect.tryPromise({
          try: () => auth.api.getSession({ headers, query: { disableCookieCache: true } }),
          catch: () => new UnauthorizedError({ message: "Failed to verify session" }),
        });

        if (!result?.user) {
          return yield* new UnauthorizedError({ message: "Authentication required" });
        }

        const rawUser = result.user as {
          role?: string;
          timezone?: string | null;
          timezoneAutoDetect?: boolean | number | null;
          workdayRolloverHour?: number | null;
        };
        const rawRole = rawUser.role;
        const role =
          rawRole === "admin" || rawRole === "manager" || rawRole === "member" ? rawRole : "member";

        const activeOrganizationId =
          (result.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;

        const headerTz = headers.get("x-timezone");
        const timePrefs = yield* Effect.tryPromise({
          try: () => loadUserTimePrefs(env.DB, result.user.id, headerTz),
          catch: () => new UnauthorizedError({ message: "Failed to load user time preferences" }),
        });

        return yield* Effect.provideService(httpEffect, CurrentUser, {
          id: result.user.id,
          email: result.user.email,
          name: result.user.name,
          image: result.user.image ?? null,
          activeOrganizationId,
          role,
          timezone: timePrefs.timezone,
          timezoneAutoDetect: timePrefs.timezoneAutoDetect,
          workdayRolloverHour: timePrefs.workdayRolloverHour,
        });
      }),
    });
  }),
);
