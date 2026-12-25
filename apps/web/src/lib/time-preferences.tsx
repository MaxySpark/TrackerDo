import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { UpdateUserTimePreferencesInput, UserTimePreferences } from "@trackerdo/api-contract";
import {
  buildTemporalContextSummary,
  clampWorkdayRolloverHour,
  formatRolloverHourLabel,
  formatUtcOffsetLabel,
  isValidTimeZone,
  MAX_WORKDAY_ROLLOVER_HOUR,
  MIN_WORKDAY_ROLLOVER_HOUR,
} from "@trackerdo/domain";
import { Button } from "@ui-sdk/react/button";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { toast } from "@ui-sdk/react/toast";
import { Check, Clock, Globe, MoonStar, RotateCcw, Search, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  extractApiErrorMessage,
  getActiveTimePreferences,
  getBrowserTimeZone,
  runApi,
  setActiveTimePreferences,
} from "./api-client.js";

const FEATURED_TIMEZONES = [
  "Asia/Kolkata",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Asia/Dubai",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Pacific/Auckland",
  "UTC",
] as const;

const ROLLOVER_HOURS = Array.from(
  { length: MAX_WORKDAY_ROLLOVER_HOUR - MIN_WORKDAY_ROLLOVER_HOUR + 1 },
  (_, i) => MIN_WORKDAY_ROLLOVER_HOUR + i,
);

function getAllSupportedTimeZones(): string[] {
  const set = new Set<string>(FEATURED_TIMEZONES);
  const browser = getBrowserTimeZone();
  if (isValidTimeZone(browser)) set.add(browser);
  try {
    const intlAny = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
    if (typeof intlAny.supportedValuesOf === "function") {
      for (const tz of intlAny.supportedValuesOf("timeZone")) {
        set.add(tz);
      }
    }
  } catch {
    // Keep featured list
  }
  return Array.from(set);
}

function formatWorkdayBadgeDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export interface TimePreferencesContextValue {
  timezone: string;
  savedTimezone: string | null;
  browserTimezone: string;
  timezoneAutoDetect: boolean;
  workdayRolloverHour: number;
  offsetLabel: string;
  shortTzName: string;
  calendarTodayIso: string;
  workdayTodayIso: string;
  monthIso: string;
  isInRolloverWindow: boolean;
  isUpdating: boolean;
  updatePreferences: (
    patch: UpdateUserTimePreferencesInput,
    opts?: { silent?: boolean },
  ) => Promise<UserTimePreferences | null>;
}

const initialLocal = getActiveTimePreferences();
const initialSummary = buildTemporalContextSummary(
  initialLocal.timezone,
  initialLocal.workdayRolloverHour,
);

const TimePreferencesContext = createContext<TimePreferencesContextValue>({
  timezone: initialSummary.timezone,
  savedTimezone: null,
  browserTimezone: getBrowserTimeZone(),
  timezoneAutoDetect: initialLocal.timezoneAutoDetect,
  workdayRolloverHour: initialSummary.workdayRolloverHour,
  offsetLabel: initialSummary.offsetLabel,
  shortTzName: initialSummary.shortTzName,
  calendarTodayIso: initialSummary.calendarTodayIso,
  workdayTodayIso: initialSummary.workdayTodayIso,
  monthIso: initialSummary.workdayTodayIso.slice(0, 7),
  isInRolloverWindow: initialSummary.isInRolloverWindow,
  isUpdating: false,
  updatePreferences: async () => null,
});

export function useTimePreferences(): TimePreferencesContextValue {
  return useContext(TimePreferencesContext);
}

export function TimePreferencesProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const browserTimezone = useMemo(() => getBrowserTimeZone(), []);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const autoSyncedKeyRef = useRef<string | null>(null);

  // Refresh effective workday once per minute so rollover/midnight transitions live
  useEffect(() => {
    const id = window.setInterval(() => {
      setClockTick(Date.now());
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  const prefsQuery = useQuery({
    queryKey: ["preferences", "time"],
    staleTime: 60_000,
    queryFn: () => runApi((api) => api.preferences.getTime()),
  });

  const mutation = useMutation({
    mutationFn: (payload: UpdateUserTimePreferencesInput) =>
      runApi((api) => api.preferences.updateTime({ payload })),
    onSuccess: (updated) => {
      setActiveTimePreferences({
        timezone: updated.timezone,
        timezoneAutoDetect: updated.timezoneAutoDetect,
        workdayRolloverHour: updated.workdayRolloverHour,
      });
      queryClient.setQueryData(["preferences", "time"], updated);
      setClockTick(Date.now());
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
        queryClient.invalidateQueries({ queryKey: ["search", "standup"] }),
      ]);
    },
  });

  // Sync server prefs into module-level api-client store whenever fetched
  useEffect(() => {
    const data = prefsQuery.data;
    if (!data) return;
    setActiveTimePreferences({
      timezone: data.timezone,
      timezoneAutoDetect: data.timezoneAutoDetect,
      workdayRolloverHour: data.workdayRolloverHour,
    });
  }, [prefsQuery.data]);

  // Auto-detect browser timezone on first login or when user travels while auto-detect is enabled
  useEffect(() => {
    const data = prefsQuery.data;
    if (!data?.timezoneAutoDetect || !isValidTimeZone(browserTimezone)) return;
    if (data.savedTimezone === browserTimezone) return;
    const syncKey = `${data.savedTimezone ?? "unset"}->${browserTimezone}`;
    if (autoSyncedKeyRef.current === syncKey) return;
    autoSyncedKeyRef.current = syncKey;

    const hadPreviousTimezone = Boolean(data.savedTimezone);
    void mutation
      .mutateAsync({
        timezone: browserTimezone,
        timezoneAutoDetect: true,
      })
      .then(() => {
        if (hadPreviousTimezone) {
          toast.info(`Timezone synced to ${browserTimezone}`);
        }
      })
      .catch(() => {
        // Non-fatal auto-sync retry next session
      });
  }, [prefsQuery.data, browserTimezone, mutation]);

  const updatePreferences = useCallback(
    async (
      patch: UpdateUserTimePreferencesInput,
      opts?: { silent?: boolean },
    ): Promise<UserTimePreferences | null> => {
      try {
        const updated = await mutation.mutateAsync(patch);
        if (!opts?.silent) {
          toast.success(
            `Time preferences saved (${updated.shortTzName}${updated.workdayRolloverHour > 0 ? ` · ${updated.workdayRolloverHour} AM rollover` : ""})`,
          );
        }
        return updated;
      } catch (err) {
        if (!opts?.silent) {
          toast.error(extractApiErrorMessage(err, "Could not save time preferences"));
        }
        return null;
      }
    },
    [mutation],
  );

  const server = prefsQuery.data;
  const activeSnapshot = getActiveTimePreferences();
  const effectiveTimezone = server?.timezone ?? activeSnapshot.timezone;
  const effectiveAutoDetect = server?.timezoneAutoDetect ?? activeSnapshot.timezoneAutoDetect;
  const effectiveRollover = clampWorkdayRolloverHour(
    server?.workdayRolloverHour ?? activeSnapshot.workdayRolloverHour,
  );

  const temporal = useMemo(
    () => buildTemporalContextSummary(effectiveTimezone, effectiveRollover, new Date(clockTick)),
    [effectiveTimezone, effectiveRollover, clockTick],
  );

  const value = useMemo<TimePreferencesContextValue>(
    () => ({
      timezone: temporal.timezone,
      savedTimezone: server?.savedTimezone ?? null,
      browserTimezone,
      timezoneAutoDetect: effectiveAutoDetect,
      workdayRolloverHour: temporal.workdayRolloverHour,
      offsetLabel: temporal.offsetLabel,
      shortTzName: temporal.shortTzName,
      calendarTodayIso: temporal.calendarTodayIso,
      workdayTodayIso: temporal.workdayTodayIso,
      monthIso: temporal.workdayTodayIso.slice(0, 7),
      isInRolloverWindow: temporal.isInRolloverWindow,
      isUpdating: mutation.isPending,
      updatePreferences,
    }),
    [
      temporal,
      server?.savedTimezone,
      browserTimezone,
      effectiveAutoDetect,
      mutation.isPending,
      updatePreferences,
    ],
  );

  return (
    <TimePreferencesContext.Provider value={value}>{children}</TimePreferencesContext.Provider>
  );
}

function TimePreferencesPopoverBody() {
  const {
    timezone,
    browserTimezone,
    timezoneAutoDetect,
    workdayRolloverHour,
    offsetLabel,
    shortTzName,
    workdayTodayIso,
    calendarTodayIso,
    isInRolloverWindow,
    isUpdating,
    updatePreferences,
  } = useTimePreferences();

  const [tzSearch, setTzSearch] = useState("");
  const allTimezones = useMemo(() => getAllSupportedTimeZones(), []);

  const filteredTimezones = useMemo(() => {
    const q = tzSearch.trim().toLowerCase();
    if (!q) {
      const top = new Set<string>([timezone, browserTimezone, ...FEATURED_TIMEZONES]);
      return Array.from(top).filter((tz) => isValidTimeZone(tz));
    }
    return allTimezones.filter((tz) => tz.toLowerCase().includes(q)).slice(0, 40);
  }, [tzSearch, allTimezones, timezone, browserTimezone]);

  const handleToggleAutoDetect = (checked: boolean) => {
    void updatePreferences({
      timezoneAutoDetect: checked,
      ...(checked ? { timezone: browserTimezone } : {}),
    });
  };

  const handleSelectTimezone = (tz: string) => {
    if (tz === timezone && !timezoneAutoDetect) return;
    void updatePreferences({
      timezone: tz,
      timezoneAutoDetect: false,
    });
  };

  const handleSelectRollover = (hour: number) => {
    if (hour === workdayRolloverHour) return;
    void updatePreferences({ workdayRolloverHour: hour });
  };

  return (
    <div className="space-y-3">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Globe className="h-3.5 w-3.5 text-[var(--accent-brand)] shrink-0" aria-hidden="true" />
            <PopoverTitle className="text-xs font-bold text-[var(--text-primary)]">
              Time &amp; Workday
            </PopoverTitle>
          </div>
          <PopoverDescription className="text-[11px] text-[var(--text-muted)] mt-0.5 leading-snug">
            Used across Worklogs, task links, Slack, Alexa &amp; AI Standups.
          </PopoverDescription>
        </div>
        <PopoverClose
          aria-label="Close time settings"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </PopoverClose>
      </div>

      {/* Live Workday Status Banner */}
      <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] px-2.5 py-2 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="mono-label text-[10px]">ACTIVE WORKDAY</span>
          <span className="font-mono text-[10px] font-semibold text-[var(--accent-brand-text)] tabular-nums">
            {shortTzName} · {offsetLabel}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-[var(--text-primary)] tabular-nums">
            {formatWorkdayBadgeDate(workdayTodayIso)} ({workdayTodayIso})
          </span>
          {isInRolloverWindow && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-brand-text)]">
              <MoonStar className="h-2.5 w-2.5" aria-hidden="true" />
              Late-night
            </span>
          )}
        </div>
        {isInRolloverWindow && calendarTodayIso !== workdayTodayIso && (
          <p className="text-[11px] text-[var(--text-muted)] leading-snug">
            Calendar is {calendarTodayIso}, but your workday stays on {workdayTodayIso} until{" "}
            {formatRolloverHourLabel(workdayRolloverHour)}.
          </p>
        )}
      </div>

      {/* Auto-Detect Toggle */}
      <div className="flex items-center justify-between gap-3 rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[var(--text-primary)]">
            Auto-detect timezone
          </div>
          <div className="text-[11px] text-[var(--text-muted)] truncate">
            Browser: {browserTimezone}
          </div>
        </div>
        <Switch
          checked={timezoneAutoDetect}
          disabled={isUpdating}
          onCheckedChange={handleToggleAutoDetect}
          aria-label="Auto-detect timezone from browser"
          className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent bg-[var(--border-strong)] transition-colors data-[checked]:bg-[var(--accent-brand)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] disabled:opacity-60 cursor-pointer"
        >
          <SwitchThumb className="pointer-events-none block h-4 w-4 rounded-full bg-white shadow-sm transition-transform translate-x-0.5 data-[checked]:translate-x-[18px]" />
        </Switch>
      </div>

      {/* Timezone Search & List */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="trackerdo-tz-search"
            className="text-[11px] font-semibold text-[var(--text-secondary)]"
          >
            Preferred timezone
          </label>
          {timezone !== browserTimezone && (
            <button
              type="button"
              disabled={isUpdating}
              onClick={() =>
                void updatePreferences({ timezone: browserTimezone, timezoneAutoDetect: true })
              }
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
              Use browser
            </button>
          )}
        </div>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-muted)]"
            aria-hidden="true"
          />
          <input
            id="trackerdo-tz-search"
            type="text"
            value={tzSearch}
            onChange={(e) => setTzSearch(e.target.value)}
            placeholder="Search IANA zone (e.g. Asia/Kolkata, New_York)…"
            className="w-full h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] pl-8 pr-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20"
          />
        </div>
        <div
          role="listbox"
          aria-label="Timezones"
          className="max-h-36 overflow-y-auto overscroll-contain rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-1 space-y-0.5"
        >
          {filteredTimezones.length === 0 ? (
            <div className="px-2 py-3 text-center text-[11px] text-[var(--text-muted)]">
              No matching IANA timezone
            </div>
          ) : (
            filteredTimezones.map((tz) => {
              const selected = tz === timezone;
              return (
                <button
                  key={tz}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={isUpdating}
                  onClick={() => handleSelectTimezone(tz)}
                  className={`w-full flex items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-left text-xs transition-colors cursor-pointer disabled:opacity-60 ${
                    selected
                      ? "bg-[var(--surface-card)] font-semibold text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className="truncate">{tz}</span>
                  <span className="inline-flex items-center gap-1.5 shrink-0 font-mono text-[10px] text-[var(--text-muted)] tabular-nums">
                    <span>{formatUtcOffsetLabel(tz)}</span>
                    {selected && (
                      <Check
                        className="h-3.5 w-3.5 text-[var(--accent-brand)]"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Workday Rollover Hour */}
      <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]">
            <Clock className="h-3 w-3 text-[var(--accent-brand)]" aria-hidden="true" />
            Workday rollover hour
          </span>
          <span className="font-mono text-[10px] font-semibold text-[var(--text-muted)] tabular-nums">
            {formatRolloverHourLabel(workdayRolloverHour)}
          </span>
        </div>
        <div
          role="radiogroup"
          aria-label="Workday rollover hour"
          className="grid grid-cols-7 gap-1 rounded-[9px] bg-[var(--surface-muted)] p-1"
        >
          {ROLLOVER_HOURS.map((hour) => {
            const active = workdayRolloverHour === hour;
            const label = hour === 0 ? "12a" : `${hour}a`;
            return (
              <Button
                key={hour}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={isUpdating}
                title={
                  hour === 0
                    ? "Midnight (standard calendar day)"
                    : `Work before ${hour}:00 AM counts toward previous day`
                }
                onClick={() => handleSelectRollover(hour)}
                className={`h-7 rounded-[6px] font-mono text-[11px] font-semibold tabular-nums transition-all cursor-pointer disabled:opacity-60 ${
                  active
                    ? "bg-[var(--surface-card)] text-[var(--accent-brand-text)] shadow-[var(--shadow-border)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {label}
              </Button>
            );
          })}
        </div>
        <p className="text-[11px] text-[var(--text-muted)] leading-snug">
          {workdayRolloverHour === 0
            ? "New workday starts at midnight (12:00 AM)."
            : `Late-night work before ${workdayRolloverHour}:00 AM stays on the previous workday for worklogs & AI standups.`}
        </p>
      </div>
    </div>
  );
}

export function TimePreferencesControl({ className = "" }: { className?: string }) {
  const { workdayTodayIso, shortTzName, timezone, workdayRolloverHour, isInRolloverWindow } =
    useTimePreferences();

  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Time & workday settings (${workdayTodayIso}, ${timezone}, rollover ${formatRolloverHourLabel(workdayRolloverHour)})`}
        title={`${timezone} · Active workday ${workdayTodayIso}${workdayRolloverHour > 0 ? ` · Rollover ${workdayRolloverHour}:00 AM` : ""}`}
        data-agent-action="time-preferences-menu"
        className={`hidden md:inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer shrink-0 ${className}`}
      >
        <span className="tabular-nums">{formatWorkdayBadgeDate(workdayTodayIso)}</span>
        <span aria-hidden="true" className="text-[var(--border-strong)]">
          ·
        </span>
        <span className="font-mono text-[11px] font-semibold text-[var(--accent-brand-text)] tabular-nums">
          {shortTzName}
        </span>
        {workdayRolloverHour > 0 && (
          <span
            className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.25 font-mono text-[10px] font-semibold tabular-nums ${
              isInRolloverWindow
                ? "bg-[var(--accent-brand)] text-white"
                : "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
            }`}
          >
            <MoonStar className="h-2.5 w-2.5" aria-hidden="true" />
            {workdayRolloverHour}a
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        className="z-50 w-[min(332px,calc(100vw-24px))] rounded-[14px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-3.5 overscroll-contain origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:translate-y-1 data-ending-style:scale-[0.98] motion-reduce:transition-none"
      >
        <TimePreferencesPopoverBody />
      </PopoverContent>
    </Popover>
  );
}

export function TimePreferencesMobileRow() {
  const { shortTzName, timezone, workdayRolloverHour, isInRolloverWindow } = useTimePreferences();

  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Time & workday settings (${timezone})`}
        data-agent-action="time-preferences-mobile"
        className="lg:hidden w-full flex items-center justify-between gap-2 rounded-[8px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-3 py-2 text-left cursor-pointer hover:bg-[var(--surface-hover)] transition-colors"
      >
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
          <Globe className="h-3.5 w-3.5 text-[var(--accent-brand)]" aria-hidden="true" />
          <span>Time &amp; Day</span>
        </span>
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)] tabular-nums">
          <span>{shortTzName}</span>
          {workdayRolloverHour > 0 && (
            <span
              className={`rounded-full px-1.5 py-0.25 text-[10px] ${
                isInRolloverWindow
                  ? "bg-[var(--accent-brand)] text-white"
                  : "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
              }`}
            >
              {workdayRolloverHour}a
            </span>
          )}
        </span>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        collisionPadding={12}
        className="z-[60] w-[min(320px,calc(100vw-24px))] rounded-[14px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-3.5 overscroll-contain"
      >
        <TimePreferencesPopoverBody />
      </PopoverContent>
    </Popover>
  );
}
