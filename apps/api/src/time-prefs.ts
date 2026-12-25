import type { UserTimePreferences } from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import { user as userTable } from "@trackerdo/db";
import {
  buildTemporalContextSummary,
  clampWorkdayRolloverHour,
  DEFAULT_TIMEZONE,
  isValidTimeZone,
  normalizeTimeZone,
} from "@trackerdo/domain";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

export interface ResolvedUserTimePrefs {
  timezone: string;
  savedTimezone: string | null;
  timezoneAutoDetect: boolean;
  workdayRolloverHour: number;
}

export function buildUserTimePreferencesView(
  prefs: ResolvedUserTimePrefs,
  now: Date = new Date(),
): UserTimePreferences {
  const ctx = buildTemporalContextSummary(prefs.timezone, prefs.workdayRolloverHour, now);
  return {
    timezone: ctx.timezone,
    savedTimezone: prefs.savedTimezone,
    timezoneAutoDetect: prefs.timezoneAutoDetect,
    workdayRolloverHour: ctx.workdayRolloverHour,
    offsetLabel: ctx.offsetLabel,
    shortTzName: ctx.shortTzName,
    calendarTodayIso: ctx.calendarTodayIso,
    workdayTodayIso: ctx.workdayTodayIso,
    isInRolloverWindow: ctx.isInRolloverWindow,
  };
}

export function resolveEffectiveUserTimePrefs(
  row: {
    timezone?: string | null;
    timezoneAutoDetect?: boolean | number | null;
    workdayRolloverHour?: number | null;
  } | null,
  fallbackTimeZone?: string | null,
): ResolvedUserTimePrefs {
  const savedTimezone =
    typeof row?.timezone === "string" && isValidTimeZone(row.timezone) ? row.timezone.trim() : null;
  const fallback =
    typeof fallbackTimeZone === "string" && isValidTimeZone(fallbackTimeZone)
      ? fallbackTimeZone.trim()
      : DEFAULT_TIMEZONE;
  const timezone = savedTimezone ?? fallback;
  const timezoneAutoDetect =
    row?.timezoneAutoDetect === undefined || row?.timezoneAutoDetect === null
      ? true
      : Boolean(row.timezoneAutoDetect);
  const workdayRolloverHour = clampWorkdayRolloverHour(row?.workdayRolloverHour ?? 0);
  return {
    timezone,
    savedTimezone,
    timezoneAutoDetect,
    workdayRolloverHour,
  };
}

export async function loadUserTimePrefs(
  rawDb: D1Database,
  userId: string,
  fallbackTimeZone?: string | null,
): Promise<ResolvedUserTimePrefs> {
  try {
    const db = drizzle(rawDb, { schema });
    const [row] = await db
      .select({
        timezone: userTable.timezone,
        timezoneAutoDetect: userTable.timezoneAutoDetect,
        workdayRolloverHour: userTable.workdayRolloverHour,
      })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1);
    return resolveEffectiveUserTimePrefs(row ?? null, fallbackTimeZone);
  } catch {
    return resolveEffectiveUserTimePrefs(null, fallbackTimeZone);
  }
}

export async function seedUserTimezoneIfUnset(
  rawDb: D1Database,
  userId: string,
  candidateTimeZone: string | null | undefined,
): Promise<void> {
  if (!isValidTimeZone(candidateTimeZone)) return;
  const cleanTz = normalizeTimeZone(candidateTimeZone);
  try {
    await rawDb
      .prepare(
        `UPDATE user
         SET timezone = ?1, updated_at = ?2
         WHERE id = ?3 AND (timezone IS NULL OR trim(timezone) = '')`,
      )
      .bind(cleanTz, Math.floor(Date.now() / 1000), userId)
      .run();
  } catch {
    // Non-fatal opportunistic seed
  }
}
