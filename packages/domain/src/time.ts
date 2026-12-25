export const DEFAULT_TIMEZONE = "UTC";
export const MIN_WORKDAY_ROLLOVER_HOUR = 0;
export const MAX_WORKDAY_ROLLOVER_HOUR = 6;

const DATE_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};
const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export interface ZonedDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dayOfWeek: number;
  calendarDateIso: string;
}

export interface WorkdayUtcBounds {
  startMs: number;
  endMs: number;
  startSec: number;
  endSec: number;
}

export interface TemporalContextSummary {
  timezone: string;
  offsetLabel: string;
  shortTzName: string;
  workdayRolloverHour: number;
  calendarTodayIso: string;
  workdayTodayIso: string;
  workdayYesterdayIso: string;
  dayOfWeek: string;
  currentLocalDateTime: string;
  isInRolloverWindow: boolean;
}

const tzValidityCache = new Map<string, boolean>();

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (typeof tz !== "string") return false;
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 80) return false;
  const cached = tzValidityCache.get(trimmed);
  if (cached !== undefined) return cached;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).format(new Date(0));
    tzValidityCache.set(trimmed, true);
    return true;
  } catch {
    tzValidityCache.set(trimmed, false);
    return false;
  }
}

export function normalizeTimeZone(
  tz: string | null | undefined,
  fallback = DEFAULT_TIMEZONE,
): string {
  const trimmed = typeof tz === "string" ? tz.trim() : "";
  if (trimmed && isValidTimeZone(trimmed)) return trimmed;
  return isValidTimeZone(fallback) ? fallback : DEFAULT_TIMEZONE;
}

export function clampWorkdayRolloverHour(hour: number | null | undefined): number {
  if (typeof hour !== "number" || !Number.isFinite(hour)) return 0;
  const rounded = Math.trunc(hour);
  return Math.max(MIN_WORKDAY_ROLLOVER_HOUR, Math.min(MAX_WORKDAY_ROLLOVER_HOUR, rounded));
}

export function isValidWorkdayRolloverHour(hour: unknown): hour is number {
  return (
    typeof hour === "number" &&
    Number.isInteger(hour) &&
    hour >= MIN_WORKDAY_ROLLOVER_HOUR &&
    hour <= MAX_WORKDAY_ROLLOVER_HOUR
  );
}

function toDateObj(input: Date | number | string): Date | null {
  if (input instanceof Date) {
    return Number.isNaN(input.getTime()) ? null : input;
  }
  if (typeof input === "number") {
    if (!Number.isFinite(input)) return null;
    const ms = input > 1e12 || input < -1e12 ? input : input * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const ms = Date.parse(input);
  if (Number.isNaN(ms)) return null;
  return new Date(ms);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Pure calendar date shift on YYYY-MM-DD (immune to DST and host timezone).
 */
export function shiftDateIso(dateIso: string, deltaDays: number): string {
  const m = DATE_ISO_RE.exec(dateIso);
  if (!m) return dateIso;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatYmd(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate());
}

/**
 * Returns 0 (Sunday) .. 6 (Saturday) for a plain YYYY-MM-DD calendar date.
 */
export function dayOfWeekOfDateIso(dateIso: string): number {
  const m = DATE_ISO_RE.exec(dateIso);
  if (!m) return 0;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
}

export function getZonedDateTimeParts(
  input: Date | number | string,
  timeZone: string,
): ZonedDateTimeParts {
  const safeTz = normalizeTimeZone(timeZone);
  const date = toDateObj(input) ?? new Date();
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const year = Number.parseInt(pick("year"), 10) || date.getUTCFullYear();
  const month = Number.parseInt(pick("month"), 10) || date.getUTCMonth() + 1;
  const day = Number.parseInt(pick("day"), 10) || date.getUTCDate();
  const rawHour = Number.parseInt(pick("hour"), 10);
  const hour = Number.isFinite(rawHour) ? rawHour % 24 : 0;
  const minute = Number.parseInt(pick("minute"), 10) || 0;
  const second = Number.parseInt(pick("second"), 10) || 0;
  const weekday = pick("weekday");
  const calendarDateIso = formatYmd(year, month, day);
  const dayOfWeek = WEEKDAY_MAP[weekday] ?? dayOfWeekOfDateIso(calendarDateIso);
  return { year, month, day, hour, minute, second, dayOfWeek, calendarDateIso };
}

/**
 * Returns the plain calendar YYYY-MM-DD for an instant in the given IANA timezone.
 */
export function dateIsoInTimeZone(input: Date | number | string, timeZone: string): string {
  return getZonedDateTimeParts(input, timeZone).calendarDateIso;
}

/**
 * Returns the effective workday YYYY-MM-DD for an instant in `timeZone` applying
 * `rolloverHour` (0..6). When local wall-clock hour < rolloverHour, activity still
 * belongs to the previous calendar day. DST-safe because it checks wall-clock hour.
 */
export function workdayIsoInTimeZone(
  input: Date | number | string,
  timeZone: string,
  rolloverHour = 0,
): string {
  const parts = getZonedDateTimeParts(input, timeZone);
  const safeRollover = clampWorkdayRolloverHour(rolloverHour);
  if (safeRollover > 0 && parts.hour < safeRollover) {
    return shiftDateIso(parts.calendarDateIso, -1);
  }
  return parts.calendarDateIso;
}

export function todayCalendarIso(timeZone: string, now: Date = new Date()): string {
  return dateIsoInTimeZone(now, timeZone);
}

export function todayWorkdayIso(
  timeZone: string,
  rolloverHour = 0,
  now: Date = new Date(),
): string {
  return workdayIsoInTimeZone(now, timeZone, rolloverHour);
}

export function currentMonthIsoInTimeZone(
  timeZone: string,
  rolloverHour = 0,
  now: Date = new Date(),
): string {
  return todayWorkdayIso(timeZone, rolloverHour, now).slice(0, 7);
}

/**
 * Converts a local wall-clock timestamp `(dateIso, hour, minute, second)` in `timeZone`
 * into an exact UTC epoch millisecond timestamp. Uses a 2-pass offset refinement so it
 * handles half-hour zones (e.g. Asia/Kolkata +05:30) and DST transitions accurately.
 */
export function zonedWallTimeToUtcMs(
  dateIso: string,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const safeTz = normalizeTimeZone(timeZone);
  const m = DATE_ISO_RE.exec(dateIso);
  if (!m) return Date.now();
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const targetWallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);

  let guess = targetWallAsUtc;
  for (let i = 0; i < 3; i++) {
    const actual = getZonedDateTimeParts(guess, safeTz);
    const actualWallAsUtc = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
    );
    const diff = targetWallAsUtc - actualWallAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/**
 * Exact UTC epoch bounds `[startMs, endMs]` (inclusive) for a single workday `dateIso`
 * in `timeZone` with optional `rolloverHour` (e.g. rollover=4 -> 04:00 local on dateIso
 * through 03:59:59.999 local on dateIso+1).
 */
export function workdayBoundsUtc(
  dateIso: string,
  timeZone: string,
  rolloverHour = 0,
): WorkdayUtcBounds {
  const safeTz = normalizeTimeZone(timeZone);
  const safeRollover = clampWorkdayRolloverHour(rolloverHour);
  const startMs = zonedWallTimeToUtcMs(dateIso, safeRollover, 0, 0, safeTz);
  const nextStartMs = zonedWallTimeToUtcMs(shiftDateIso(dateIso, 1), safeRollover, 0, 0, safeTz);
  const endMs = Math.max(startMs, nextStartMs - 1);
  return {
    startMs,
    endMs,
    startSec: Math.floor(startMs / 1000),
    endSec: Math.floor(endMs / 1000),
  };
}

/**
 * Exact UTC epoch bounds `[startMs, endMs]` covering inclusive workdays `[fromDateIso..toDateIso]`.
 */
export function workdayRangeBoundsUtc(
  fromDateIso: string,
  toDateIso: string,
  timeZone: string,
  rolloverHour = 0,
): WorkdayUtcBounds {
  const safeTz = normalizeTimeZone(timeZone);
  const safeRollover = clampWorkdayRolloverHour(rolloverHour);
  const startMs = zonedWallTimeToUtcMs(fromDateIso, safeRollover, 0, 0, safeTz);
  const endBounds = workdayBoundsUtc(toDateIso, safeTz, safeRollover);
  return {
    startMs,
    endMs: Math.max(startMs, endBounds.endMs),
    startSec: Math.floor(startMs / 1000),
    endSec: Math.floor(Math.max(startMs, endBounds.endMs) / 1000),
  };
}

export function getShortTimeZoneName(timeZone: string, now: Date = new Date()): string {
  const safeTz = normalizeTimeZone(timeZone);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: safeTz,
      timeZoneName: "short",
    }).formatToParts(now);
    return parts.find((p) => p.type === "timeZoneName")?.value ?? safeTz;
  } catch {
    return safeTz;
  }
}

export function formatUtcOffsetLabel(timeZone: string, now: Date = new Date()): string {
  const safeTz = normalizeTimeZone(timeZone);
  const parts = getZonedDateTimeParts(now, safeTz);
  const wallAsUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  const actualUtc = Math.floor(now.getTime() / 1000) * 1000;
  const offsetMinutes = Math.round((wallAsUtc - actualUtc) / 60_000);
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${pad2(h)}:${pad2(m)}`;
}

export function formatRolloverHourLabel(rolloverHour: number): string {
  const h = clampWorkdayRolloverHour(rolloverHour);
  if (h === 0) return "12:00 AM (Midnight)";
  return `${h}:00 AM`;
}

export function formatInstantInTimeZone(
  input: Date | number | string,
  timeZone: string,
  opts?: { includeYear?: boolean; includeTz?: boolean },
): string {
  const safeTz = normalizeTimeZone(timeZone);
  const date = toDateObj(input);
  if (!date) return "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: safeTz,
      month: "short",
      day: "numeric",
      ...(opts?.includeYear ? { year: "numeric" } : {}),
      hour: "numeric",
      minute: "2-digit",
      ...(opts?.includeTz ? { timeZoneName: "short" } : {}),
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export function buildTemporalContextSummary(
  timeZone: string,
  rolloverHour = 0,
  now: Date = new Date(),
): TemporalContextSummary {
  const safeTz = normalizeTimeZone(timeZone);
  const safeRollover = clampWorkdayRolloverHour(rolloverHour);
  const parts = getZonedDateTimeParts(now, safeTz);
  const isInRolloverWindow = safeRollover > 0 && parts.hour < safeRollover;
  const workdayTodayIso = isInRolloverWindow
    ? shiftDateIso(parts.calendarDateIso, -1)
    : parts.calendarDateIso;
  const workdayYesterdayIso = shiftDateIso(workdayTodayIso, -1);
  const offsetLabel = formatUtcOffsetLabel(safeTz, now);
  const shortTzName = getShortTimeZoneName(safeTz, now);
  const currentLocalDateTime = `${parts.calendarDateIso} ${pad2(parts.hour)}:${pad2(parts.minute)} ${shortTzName}`;
  const dayOfWeek = WEEKDAY_NAMES[dayOfWeekOfDateIso(workdayTodayIso)] ?? "Day";

  return {
    timezone: safeTz,
    offsetLabel,
    shortTzName,
    workdayRolloverHour: safeRollover,
    calendarTodayIso: parts.calendarDateIso,
    workdayTodayIso,
    workdayYesterdayIso,
    dayOfWeek,
    currentLocalDateTime,
    isInRolloverWindow,
  };
}
