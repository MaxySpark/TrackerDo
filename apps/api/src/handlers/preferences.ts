import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import { DbService, user as userTable } from "@trackerdo/db";
import {
  isValidTimeZone,
  isValidWorkdayRolloverHour,
  MAX_WORKDAY_ROLLOVER_HOUR,
  MIN_WORKDAY_ROLLOVER_HOUR,
} from "@trackerdo/domain";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { invalidateStatsCache } from "../cache.js";
import { buildUserTimePreferencesView, resolveEffectiveUserTimePrefs } from "../time-prefs.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

export const PreferencesHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "preferences",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;

    return handlers.handleAll({
      getTime: Effect.fn(function* () {
        const currentUser = yield* CurrentUser;
        const prefs = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select({
                timezone: userTable.timezone,
                timezoneAutoDetect: userTable.timezoneAutoDetect,
                workdayRolloverHour: userTable.workdayRolloverHour,
              })
              .from(userTable)
              .where(eq(userTable.id, currentUser.id))
              .limit(1);
            return resolveEffectiveUserTimePrefs(row ?? null, currentUser.timezone);
          })
          .pipe(Effect.mapError(toInternalError));

        return buildUserTimePreferencesView(prefs);
      }),

      updateTime: Effect.fn(function* ({ payload }) {
        const currentUser = yield* CurrentUser;

        let nextTimezone: string | undefined;
        if (payload.timezone !== undefined) {
          const trimmed = payload.timezone.trim();
          if (!isValidTimeZone(trimmed)) {
            return yield* new BadRequestError({
              message: `Invalid IANA timezone "${payload.timezone}". Example: "Asia/Kolkata" or "America/Los_Angeles".`,
            });
          }
          nextTimezone = trimmed;
        }

        let nextRollover: number | undefined;
        if (payload.workdayRolloverHour !== undefined) {
          if (!isValidWorkdayRolloverHour(payload.workdayRolloverHour)) {
            return yield* new BadRequestError({
              message: `workdayRolloverHour must be an integer between ${MIN_WORKDAY_ROLLOVER_HOUR} and ${MAX_WORKDAY_ROLLOVER_HOUR}.`,
            });
          }
          nextRollover = payload.workdayRolloverHour;
        }

        const updatedPrefs = yield* dbService
          .use(async (db) => {
            const updates: Partial<typeof userTable.$inferInsert> = {
              updatedAt: new Date(),
            };
            if (nextTimezone !== undefined) {
              updates.timezone = nextTimezone;
            }
            if (payload.timezoneAutoDetect !== undefined) {
              updates.timezoneAutoDetect = payload.timezoneAutoDetect;
            }
            if (nextRollover !== undefined) {
              updates.workdayRolloverHour = nextRollover;
            }

            if (
              nextTimezone !== undefined ||
              payload.timezoneAutoDetect !== undefined ||
              nextRollover !== undefined
            ) {
              await db.update(userTable).set(updates).where(eq(userTable.id, currentUser.id));
            }

            const [row] = await db
              .select({
                timezone: userTable.timezone,
                timezoneAutoDetect: userTable.timezoneAutoDetect,
                workdayRolloverHour: userTable.workdayRolloverHour,
              })
              .from(userTable)
              .where(eq(userTable.id, currentUser.id))
              .limit(1);

            return resolveEffectiveUserTimePrefs(row ?? null, currentUser.timezone);
          })
          .pipe(Effect.mapError(toInternalError));

        const view = buildUserTimePreferencesView(updatedPrefs);
        yield* Effect.tryPromise({
          try: () => invalidateStatsCache(currentUser.id, view.workdayTodayIso.slice(0, 7)),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));

        return view;
      }),
    });
  }),
);
