import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { Mood } from "@trackerdo/api-contract";
import {
  EmptyStateCard,
  MarbleButton,
  MarbleCard,
  MarbleDatePicker,
  StatCallout,
  StatusPill,
} from "@trackerdo/ui";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { toast } from "@ui-sdk/react/toast";
import {
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Flame,
  Headphones,
} from "lucide-react";
import { useEffect, useState } from "react";
import { trackEvent } from "../lib/analytics.js";
import { currentMonthIso, runApi } from "../lib/api-client.js";
import { API_BASE_URL } from "../lib/auth-client.js";
import { useProjectScope } from "../lib/project-scope.js";
import { useWebMcpPageContext, useWebMcpTools } from "../lib/webmcp/index.js";

function shiftMonthIso(monthIso: string, delta: number): string {
  const [y, m] = monthIso.split("-").map(Number);
  const d = new Date(Date.UTC(y ?? 2026, (m ?? 12) - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthRange(monthIso: string): { from: string; to: string } {
  const [y, m] = monthIso.split("-").map(Number);
  const lastDay = new Date(Date.UTC(y ?? 2026, m ?? 12, 0)).getUTCDate();
  return {
    from: `${monthIso}-01`,
    to: `${monthIso}-${String(lastDay).padStart(2, "0")}`,
  };
}

const MOOD_META: Record<Mood, { label: string; color: string }> = {
  energized: { label: "Energized", color: "bg-[var(--accent-brand)]" },
  good: { label: "Good", color: "bg-emerald-500" },
  steady: { label: "Steady", color: "bg-[var(--accent-blue)]" },
  tired: { label: "Tired", color: "bg-amber-400" },
  blocked: { label: "Blocked", color: "bg-rose-500" },
};

export function AnalyticsPage() {
  const navigate = useNavigate();
  const { activeProject, queryProjectId, setScope } = useProjectScope();
  const [month, setMonth] = useState(currentMonthIso());
  const initialRange = monthRange(month);
  const [fromDate, setFromDate] = useState(initialRange.from);
  const [toDate, setToDate] = useState(initialRange.to);
  const [exporting, setExporting] = useState<"csv" | "xlsx" | null>(null);
  const [lastExportMeta, setLastExportMeta] = useState<string | null>(null);

  useEffect(() => {
    const next = monthRange(month);
    setFromDate(next.from);
    setToDate(next.to);
  }, [month]);

  const statsQuery = useQuery({
    queryKey: ["worklogs", "stats", month, queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.worklogs.stats({
          query: queryProjectId ? { month, projectId: queryProjectId } : { month },
        }),
      ),
  });

  const listQuery = useQuery({
    queryKey: ["worklogs", "list", month, queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.worklogs.list({
          query: queryProjectId ? { month, projectId: queryProjectId } : { month },
        }),
      ),
  });

  const spotifyInsightsQuery = useQuery({
    queryKey: ["spotify", "insights", month],
    queryFn: () => runApi((api) => api.spotify.insights({ query: { month } })),
  });
  const spotifyInsights = spotifyInsightsQuery.data;

  const projectHoursQuery = useQuery({
    queryKey: ["projects", "hours-breakdown", month],
    queryFn: () => runApi((api) => api.projects.hoursBreakdown({ query: { month } })),
  });
  const projectHours = projectHoursQuery.data ?? [];
  const totalProjectHours = projectHours.reduce((sum, item) => sum + item.hoursLogged, 0);

  const stats = statsQuery.data;
  const entries = listQuery.data ?? [];
  const dailyHours = stats?.dailyHours ?? [];
  const maxHours = Math.max(8, ...dailyHours.map((d) => d.hours));

  const moodCounts: Record<Mood, number> = {
    energized: 0,
    good: 0,
    steady: 0,
    tired: 0,
    blocked: 0,
  };
  for (const entry of entries) {
    if (entry.wordCount > 0 || entry.hoursLogged > 0) {
      moodCounts[entry.mood] = (moodCounts[entry.mood] ?? 0) + 1;
    }
  }
  const totalMoodEntries = Object.values(moodCounts).reduce((a, b) => a + b, 0);

  const handleExport = async (format: "csv" | "xlsx") => {
    setExporting(format);
    try {
      const params = new URLSearchParams({ format });
      if (fromDate) params.set("from", fromDate);
      if (toDate) params.set("to", toDate);
      if (activeProject) params.set("projectId", activeProject.id);

      const res = await fetch(`${API_BASE_URL}/api/v1/exports?${params.toString()}`, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(errText || `Export failed (${res.status})`);
      }

      const cacheHeader = res.headers.get("X-TrackerDo-Export-Cache") ?? "MISS";
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      const slugSuffix = activeProject ? `-${activeProject.slug}` : "";
      anchor.download = `trackerdo-worklogs${slugSuffix}-${fromDate}-to-${toDate}.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(objectUrl);

      const sizeKb = Math.max(1, Math.round(blob.size / 1024));
      setLastExportMeta(`${format.toUpperCase()} · ${sizeKb} KB`);
      trackEvent("export_downloaded", {
        format,
        cache_status: cacheHeader,
      });
      toast.success(`Downloaded ${format.toUpperCase()} export`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed");
    } finally {
      setExporting(null);
    }
  };

  useWebMcpPageContext("/analytics", "Analytics & Exports", {
    month,
    fromDate,
    toDate,
    daysLogged: stats?.daysLogged ?? 0,
    totalHours: stats?.totalHours ?? 0,
    completionPercent: stats?.completionPercent ?? 0,
    currentStreak: stats?.currentStreak ?? 0,
    lastExportMeta,
  });

  useWebMcpTools("page-analytics", [
    {
      name: "trackerdo_analytics_get_report",
      title: "Get Monthly Analytics Report",
      description:
        "Returns monthly hours, completion percentage, streak, daily hours breakdown, mood distribution, leave summary, and Spotify focus insights.",
      category: "analytics",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          month: {
            type: "string",
            description: "Optional YYYY-MM month (defaults to current view)",
          },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const targetMonth =
          typeof args.month === "string" && /^\d{4}-\d{2}$/.test(args.month.trim())
            ? args.month.trim()
            : month;
        if (targetMonth === month) {
          return {
            month,
            fromDate,
            toDate,
            stats: stats ?? null,
            moodCounts,
            spotifyInsights: spotifyInsights ?? null,
          };
        }
        const [remoteStats, remoteSpotify] = await Promise.all([
          runApi((api) =>
            api.worklogs.stats({
              query: queryProjectId
                ? { month: targetMonth, projectId: queryProjectId }
                : { month: targetMonth },
            }),
          ),
          runApi((api) => api.spotify.insights({ query: { month: targetMonth } })),
        ]);
        return { month: targetMonth, stats: remoteStats, spotifyInsights: remoteSpotify };
      },
    },
    {
      name: "trackerdo_analytics_set_period",
      title: "Set Analytics Month or Export Range",
      description: "Updates the viewed analytics month (YYYY-MM) and/or custom export date range.",
      category: "analytics",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          month: { type: "string", description: "YYYY-MM month" },
          fromDate: { type: "string", description: "YYYY-MM-DD export start date" },
          toDate: { type: "string", description: "YYYY-MM-DD export end date" },
        },
        additionalProperties: false,
      },
      execute: (args) => {
        if (typeof args.month === "string" && /^\d{4}-\d{2}$/.test(args.month.trim())) {
          setMonth(args.month.trim());
        }
        if (typeof args.fromDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.fromDate.trim())) {
          setFromDate(args.fromDate.trim());
        }
        if (typeof args.toDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.toDate.trim())) {
          setToDate(args.toDate.trim());
        }
        return {
          ok: true,
          month: typeof args.month === "string" ? args.month : month,
          fromDate: typeof args.fromDate === "string" ? args.fromDate : fromDate,
          toDate: typeof args.toDate === "string" ? args.toDate : toDate,
        };
      },
    },
    {
      name: "trackerdo_analytics_export",
      title: "Download CSV or Excel Export",
      description:
        "Triggers a CSV or Excel (.xlsx) worklog export download for the active date range.",
      category: "analytics",
      inputSchema: {
        type: "object",
        properties: {
          format: { type: "string", enum: ["csv", "xlsx"] },
        },
        required: ["format"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const format = args.format === "xlsx" ? "xlsx" : "csv";
        await handleExport(format);
        return { ok: true, format, fromDate, toDate };
      },
    },
  ]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <span className="inline-flex items-center rounded-full border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-3 py-1 font-mono text-xs font-semibold text-[var(--text-primary)] tabular-nums">
          {month}
        </span>

        <div className="flex items-center gap-2">
          <MarbleButton
            variant="outline"
            size="sm"
            aria-label="Previous analytics month"
            onClick={() => setMonth((m) => shiftMonthIso(m, -1))}
          >
            <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </MarbleButton>
          <MarbleButton variant="outline" size="sm" onClick={() => setMonth(currentMonthIso())}>
            Current month
          </MarbleButton>
          <MarbleButton
            variant="outline"
            size="sm"
            aria-label="Next analytics month"
            onClick={() => setMonth((m) => shiftMonthIso(m, 1))}
          >
            <ChevronRight className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </MarbleButton>
        </div>
      </div>

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCallout
          label="COMPLETION RATE"
          value={`${stats?.completionPercent ?? 0}%`}
          hint={`${stats?.daysLogged ?? 0} of ${stats?.targetWorkdays ?? 22} workdays`}
          accent={<StatusPill tone="mint">{month}</StatusPill>}
        />
        <StatCallout
          label="TOTAL HOURS"
          value={`${stats?.totalHours ?? 0}h`}
          hint="Logged hours this month"
        />
        <StatCallout
          label="CURRENT STREAK"
          value={`${stats?.currentStreak ?? 0}d`}
          hint="Consecutive workdays"
          accent={<Flame className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />}
        />
        <StatCallout
          label="AVG WORDS / LOG"
          value={stats?.averageWords ?? 0}
          hint="Average entry depth"
        />
      </section>

      {projectHours.length > 0 && (
        <MarbleCard variant="white" padding="md" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[var(--text-primary)]">
                Hours & Tasks by Project Board ({month})
              </h2>
              <p className="text-xs text-[var(--text-muted)]">
                Click any board to scope exports, tasks, and updates.
              </p>
            </div>
            <span className="font-mono text-xs font-semibold text-[var(--text-secondary)] tabular-nums">
              {Math.round(totalProjectHours * 100) / 100}h linked
            </span>
          </div>
          <div className="space-y-2.5">
            {projectHours.map((item) => {
              const pct =
                totalProjectHours > 0
                  ? Math.round((item.hoursLogged / totalProjectHours) * 100)
                  : 0;
              const isSelected = Boolean(activeProject && item.projectId === activeProject.id);
              return (
                <button
                  key={item.projectId ?? "default"}
                  type="button"
                  onClick={() => setScope(item.projectId ?? "all")}
                  className={`w-full text-left rounded-[10px] border p-2.5 transition-colors cursor-pointer ${
                    isSelected
                      ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]"
                      : "border-[var(--border-subtle)] bg-[var(--surface-subtle)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="inline-flex items-center gap-2 font-semibold text-[var(--text-primary)] min-w-0">
                      <span
                        className="size-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: item.projectColor }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{item.projectName}</span>
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-[var(--text-secondary)] tabular-nums shrink-0">
                      {item.hoursLogged}h · {item.taskCount} tasks ({pct}%)
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full rounded-full bg-[var(--surface-muted)] overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.max(pct, item.hoursLogged > 0 ? 4 : 0)}%`,
                        backgroundColor: item.projectColor,
                      }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        </MarbleCard>
      )}

      {!statsQuery.isLoading && (stats?.daysLogged ?? 0) === 0 && (
        <EmptyStateCard
          icon={<BarChart3 className="h-5 w-5 text-[var(--accent-brand)]" aria-hidden="true" />}
          eyebrow="GETTING STARTED"
          title="Charts appear once you log your first day"
          description="Save a daily worklog to see daily hours bars, mood distribution, and leave breakdowns for this month."
          primaryAction={
            <MarbleButton variant="primary" onClick={() => void navigate({ to: "/worklog" })}>
              Write first worklog
            </MarbleButton>
          }
        />
      )}

      <MarbleCard variant="mist" padding="md" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-[var(--text-primary)]">
              Download CSV or Excel (.xlsx){activeProject ? ` · ${activeProject.name}` : ""}
            </h2>
          </div>
          {lastExportMeta && (
            <StatusPill tone="violet" className="max-w-full truncate">
              LAST: {lastExportMeta}
            </StatusPill>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <Field name="export-from" className="sm:col-span-3 space-y-1">
            <FieldLabel className="mono-label block">FROM DATE</FieldLabel>
            <MarbleDatePicker
              size="sm"
              value={fromDate}
              onChange={setFromDate}
              ariaLabel="Export from date"
              placeholder="From date…"
            />
          </Field>

          <Field name="export-to" className="sm:col-span-3 space-y-1">
            <FieldLabel className="mono-label block">TO DATE</FieldLabel>
            <MarbleDatePicker
              size="sm"
              value={toDate}
              onChange={setToDate}
              ariaLabel="Export to date"
              placeholder="To date…"
            />
          </Field>

          <div className="sm:col-span-6 grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 sm:justify-end">
            <MarbleButton
              variant="outline"
              size="md"
              className="w-full sm:w-auto"
              loading={exporting === "csv"}
              disabled={exporting !== null}
              onClick={() => void handleExport("csv")}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {exporting === "csv" ? "Exporting…" : "Export CSV"}
            </MarbleButton>
            <MarbleButton
              variant="primary"
              size="md"
              className="w-full sm:w-auto"
              loading={exporting === "xlsx"}
              disabled={exporting !== null}
              onClick={() => void handleExport("xlsx")}
            >
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
              {exporting === "xlsx" ? "Exporting…" : "Export Excel"}
            </MarbleButton>
          </div>
        </div>
      </MarbleCard>

      {!statsQuery.isLoading && (stats?.daysLogged ?? 0) > 0 && (
        <section className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1fr)_420px] gap-6">
          <MarbleCard variant="white" padding="md" className="min-w-0 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-[var(--text-primary)]">
                  Hours per logged date
                </h2>
              </div>
              <span className="mono-label">PEAK {maxHours}H</span>
            </div>

            <div className="flex items-end gap-2 h-44 pt-4 pb-1 overflow-x-auto no-scrollbar">
              {dailyHours.map((item) => {
                const pct = Math.max(8, Math.round((item.hours / maxHours) * 100));
                const isLeave = item.leaveDuration !== "none";
                return (
                  <div
                    key={item.date}
                    className="flex flex-col items-center gap-1.5 min-w-[38px] flex-1"
                  >
                    <span className="text-[11px] font-semibold text-[var(--text-secondary)] tabular-nums">
                      {item.hours}h
                    </span>
                    <div className="w-full max-w-[32px] h-28 flex items-end">
                      <div
                        className={`w-full rounded-t-[6px] transition-all ${
                          isLeave ? "bg-amber-400" : "bg-[var(--accent-brand)]"
                        }`}
                        style={{ height: `${item.hours > 0 ? pct : 6}%` }}
                      />
                    </div>
                    <span className="mono-label tabular-nums">{item.date.slice(8)}</span>
                  </div>
                );
              })}
            </div>
          </MarbleCard>

          <MarbleCard variant="white" padding="md" className="space-y-4">
            <div>
              <h2 className="text-base font-bold text-[var(--text-primary)]">
                Mood &amp; leave distribution
              </h2>
            </div>

            <div className="space-y-2.5">
              {(Object.keys(MOOD_META) as Mood[]).map((moodKey) => {
                const count = moodCounts[moodKey];
                const pct = totalMoodEntries > 0 ? Math.round((count / totalMoodEntries) * 100) : 0;
                return (
                  <div key={moodKey} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-body)]">
                        {MOOD_META[moodKey].label}
                      </span>
                      <span className="mono-label tabular-nums">
                        {count} ({pct}%)
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-[var(--surface-muted)] border border-[var(--border-default)] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${MOOD_META[moodKey].color}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="grid grid-cols-3 gap-2 pt-3 border-t border-[var(--border-default)] text-center">
              <div className="rounded-[9px] bg-[var(--surface-subtle)] border border-[var(--border-default)] p-2">
                <div className="text-base font-bold text-[var(--text-primary)] tabular-nums">
                  {stats?.leaveSummary.casual ?? 0}d
                </div>
                <div className="mono-label">CASUAL</div>
              </div>
              <div className="rounded-[9px] bg-[var(--surface-subtle)] border border-[var(--border-default)] p-2">
                <div className="text-base font-bold text-[var(--text-primary)] tabular-nums">
                  {stats?.leaveSummary.sick ?? 0}d
                </div>
                <div className="mono-label">SICK</div>
              </div>
              <div className="rounded-[9px] bg-[var(--surface-subtle)] border border-[var(--border-default)] p-2">
                <div className="text-base font-bold text-[var(--text-primary)] tabular-nums">
                  {stats?.leaveSummary.comp ?? 0}d
                </div>
                <div className="mono-label">COMP</div>
              </div>
            </div>
          </MarbleCard>
        </section>
      )}

      {/* Compact Focus & Soundtrack Insights */}
      <MarbleCard variant="white" padding="md" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-[var(--text-primary)]">
              Focus sprints &amp; soundtrack insights
            </h2>
          </div>
          {spotifyInsights?.topMoodOnSoundtrackDays && (
            <StatusPill tone="mint">
              Top mood: {MOOD_META[spotifyInsights.topMoodOnSoundtrackDays].label}
            </StatusPill>
          )}
        </div>

        {spotifyInsights &&
        (spotifyInsights.totalFocusMinutes > 0 || spotifyInsights.topSoundtracks.length > 0) ? (
          <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-4">
            <div className="grid grid-cols-3 lg:grid-cols-1 gap-2">
              <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-2.5">
                <div className="mono-label">FOCUS TIME</div>
                <div className="text-lg font-bold text-[var(--text-primary)] tabular-nums">
                  {spotifyInsights.totalFocusMinutes}m
                </div>
                <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                  {spotifyInsights.totalSprints}{" "}
                  {spotifyInsights.totalSprints === 1 ? "sprint" : "sprints"}
                </div>
              </div>
              <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-2.5">
                <div className="mono-label">SOUNDTRACK DAYS</div>
                <div className="text-lg font-bold text-[var(--text-primary)] tabular-nums">
                  {spotifyInsights.loggedSoundtrackDays}d
                </div>
                <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                  {spotifyInsights.avgHoursOnSoundtrackDays}h avg logged
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="mono-label">TOP SOUNDTRACKS THIS MONTH</div>
              <div className="space-y-1.5">
                {spotifyInsights.topSoundtracks.map((track) => (
                  <div
                    key={`${track.name}-${track.artists}`}
                    className="flex items-center justify-between gap-2 rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Headphones
                        className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {track.name}
                        </div>
                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                          {track.artists}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                        {track.focusMinutes > 0 ? `${track.focusMinutes}m` : `${track.count}×`}
                      </span>
                      {track.externalUrl && (
                        <a
                          href={track.externalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open ${track.name} in Spotify`}
                          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                        >
                          <ExternalLink
                            className="size-3.5 rtl:-scale-x-100"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3.5 py-3 text-xs text-[var(--text-secondary)]">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <Headphones
                className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                strokeWidth={1.75}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              <span>
                Connect Spotify or start a 25m Focus Sprint from the sidebar player to see your
                focus soundtrack trends here.
              </span>
            </div>
            <MarbleButton
              variant="outline"
              size="sm"
              onClick={() => void navigate({ to: "/integrations" })}
            >
              Connect Spotify
            </MarbleButton>
          </div>
        )}
      </MarbleCard>
    </div>
  );
}
