import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { LeaveDuration, LeaveKind, StandupDraftResult } from "@trackerdo/api-contract";
import { MarbleButton, MarbleCard, StatCallout, StatusPill } from "@trackerdo/ui";
import { Button } from "@ui-sdk/react/button";
import { toast } from "@ui-sdk/react/toast";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  FileEdit,
  FileText,
  Save,
  Unlink,
} from "lucide-react";
import { useEffect, useState } from "react";
import { StandupDraftPanel } from "../components/StandupDraftPanel.js";
import { TaskSourceLogoTile } from "../components/TaskSourceBadge.js";
import { trackEvent } from "../lib/analytics.js";
import { currentMonthIso, runApi, todayIso } from "../lib/api-client.js";
import { formatShortExternalId } from "../lib/github-pr.js";
import { useProjectScope } from "../lib/project-scope.js";
import { useTimePreferences } from "../lib/time-preferences.js";
import { useWebMcpPageContext, useWebMcpTools } from "../lib/webmcp/index.js";

function shiftMonthIso(monthIso: string, deltaMonths: number): string {
  const [y, m] = monthIso.split("-").map(Number);
  const d = new Date(Date.UTC(y ?? 2026, (m ?? 12) - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatMonthHeading(monthIso: string): string {
  const [y, m] = monthIso.split("-").map(Number);
  const d = new Date(Date.UTC(y ?? 2026, (m ?? 12) - 1, 1));
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

const LEAVE_DURATIONS: { value: LeaveDuration; label: string }[] = [
  { value: "none", label: "Working day" },
  { value: "half", label: "Half day" },
  { value: "full", label: "Full day" },
];

const LEAVE_KINDS: { value: LeaveKind; label: string }[] = [
  { value: "casual", label: "Casual" },
  { value: "sick", label: "Sick" },
  { value: "comp", label: "Comp Off" },
];

export function CalendarPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeProject, defaultProject, queryProjectId } = useProjectScope();
  const [month, setMonth] = useState(currentMonthIso());
  const [selectedDate, setSelectedDate] = useState(todayIso());
  const [leaveDuration, setLeaveDuration] = useState<LeaveDuration>("none");
  const [leaveKind, setLeaveKind] = useState<LeaveKind>("casual");
  const [standupDraft, setStandupDraft] = useState<StandupDraftResult | null>(null);
  const [standupProjectId, setStandupProjectId] = useState<string | null>(null);

  const effectiveStandupProjectId =
    activeProject?.id ?? standupProjectId ?? defaultProject?.id ?? undefined;

  const standupMutation = useMutation({
    mutationFn: ({ targetDate, projectId }: { targetDate: string; projectId?: string }) =>
      runApi((api) =>
        api.search.draftStandup({
          payload: {
            date: targetDate,
            projectId: projectId ?? effectiveStandupProjectId,
          },
        }),
      ),
    onSuccess: (res, vars) => {
      setStandupDraft(res);
      if (res.projectId) setStandupProjectId(res.projectId);
      trackEvent("ai_standup_generated", {
        source: "calendar",
        provider: res.provider,
      });
      toast.success(
        `${res.projectName ? `${res.projectName} standup` : "Standup"} drafted for ${res.targetDate ?? vars.targetDate} via ${res.provider}`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not draft standup");
    },
  });

  const selectCalendarDate = (iso: string) => {
    setSelectedDate(iso);
    setStandupDraft(null);
  };

  const calQuery = useQuery({
    queryKey: ["calendar", month, queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.calendar.month({
          params: { month },
          query: queryProjectId ? { projectId: queryProjectId } : {},
        }),
      ),
  });

  const statsQuery = useQuery({
    queryKey: ["worklogs", "stats", month, queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.worklogs.stats({
          query: queryProjectId ? { month, projectId: queryProjectId } : { month },
        }),
      ),
  });

  const selectedWorklogQuery = useQuery({
    queryKey: ["worklogs", "byDate", selectedDate, queryProjectId ?? "all"],
    queryFn: async () => {
      try {
        if (!queryProjectId) {
          const allForDay = await runApi((api) =>
            api.worklogs.listByDate({ params: { date: selectedDate } }),
          );
          if (allForDay.length === 0) return null;
          return allForDay[0] ?? null;
        }
        return await runApi((api) =>
          api.worklogs.getByDate({
            params: { date: selectedDate },
            query: { projectId: queryProjectId },
          }),
        );
      } catch {
        return null;
      }
    },
  });

  const selectedDayAllLogsQuery = useQuery({
    queryKey: ["worklogs", "listByDate", selectedDate],
    enabled: !queryProjectId,
    queryFn: () => runApi((api) => api.worklogs.listByDate({ params: { date: selectedDate } })),
  });

  const unlinkTaskMutation = useMutation({
    mutationFn: ({ taskId, externalId }: { taskId: string; externalId: string }) =>
      runApi((api) =>
        api.tasks.unlinkFromWorklog({
          params: { date: selectedDate, taskId },
          query: queryProjectId ? { projectId: queryProjectId } : {},
        }),
      ).then(() => externalId),
    onSuccess: async (externalId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      ]);
      toast.success(`Unlinked ${externalId} from ${selectedDate}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to unlink task");
    },
  });

  const selectedLinkedTasks = queryProjectId
    ? (selectedWorklogQuery.data?.linkedTasks ?? [])
    : (selectedDayAllLogsQuery.data ?? []).flatMap((w) => w.linkedTasks);

  const byDate = new Map((calQuery.data ?? []).map((item) => [item.date, item]));
  const selectedSummary = byDate.get(selectedDate);

  useEffect(() => {
    if (selectedSummary) {
      setLeaveDuration(selectedSummary.leaveDuration);
      setLeaveKind(selectedSummary.leaveKind);
    } else {
      setLeaveDuration("none");
      setLeaveKind("casual");
    }
  }, [selectedSummary]);

  const leaveMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.calendar.setLeave({
          params: { date: selectedDate },
          payload: {
            projectId: queryProjectId ?? undefined,
            leaveDuration,
            leaveKind,
          },
        }),
      ),
    onSuccess: async () => {
      trackEvent("leave_updated", {
        leave_duration: leaveDuration,
        leave_kind: leaveKind,
      });
      const targetMonth = selectedDate.slice(0, 7);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["calendar", targetMonth] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs", "stats", targetMonth] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs", "list", targetMonth] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs", "byDate", selectedDate] }),
      ]);
      toast.success(
        leaveDuration === "none"
          ? `Cleared leave for ${selectedDate}`
          : `Saved ${leaveDuration} ${leaveKind} leave for ${selectedDate}`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to save leave");
    },
  });

  const [yearNum, monthNum] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yearNum ?? 2026, monthNum ?? 12, 0)).getUTCDate();
  const firstDow = new Date(Date.UTC(yearNum ?? 2026, (monthNum ?? 12) - 1, 1)).getUTCDay();
  const blanks = Array.from({ length: firstDow }, (_, i) => `blank-${i}`);
  const days = Array.from({ length: daysInMonth }, (_, i) => {
    const day = i + 1;
    const iso = `${month}-${String(day).padStart(2, "0")}`;
    return { day, iso, summary: byDate.get(iso) };
  });

  const handleMonthStep = (delta: number) => {
    const nextMonth = shiftMonthIso(month, delta);
    setMonth(nextMonth);
    selectCalendarDate(`${nextMonth}-01`);
  };

  const stats = statsQuery.data;
  const { workdayTodayIso: today } = useTimePreferences();

  useWebMcpPageContext("/calendar", "Calendar & Leave", {
    month,
    selectedDate,
    leaveDuration,
    leaveKind,
    daysLogged: stats?.daysLogged ?? 0,
    leaveSummary: stats?.leaveSummary ?? null,
  });

  useWebMcpTools("page-calendar", [
    {
      name: "trackerdo_calendar_get_month",
      title: "Get Calendar Month",
      description:
        "Returns monthly attendance, leave summary (casual/sick/comp), selected date details, and logged day summaries.",
      category: "calendar",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          month: {
            type: "string",
            description: "Optional YYYY-MM month (defaults to currently viewed month)",
          },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const targetMonth =
          typeof args.month === "string" && /^\d{4}-\d{2}$/.test(args.month.trim())
            ? args.month.trim()
            : month;
        const summaries =
          targetMonth === month
            ? (calQuery.data ?? [])
            : await runApi((api) =>
                api.calendar.month({
                  params: { month: targetMonth },
                  query: queryProjectId ? { projectId: queryProjectId } : {},
                }),
              );
        return {
          month: targetMonth,
          selectedDate,
          stats: targetMonth === month ? (stats ?? null) : null,
          days: summaries,
        };
      },
    },
    {
      name: "trackerdo_calendar_select_date",
      title: "Select Calendar Date or Month",
      description: "Changes the viewed calendar month and/or selects a specific YYYY-MM-DD date.",
      category: "calendar",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "YYYY-MM-DD date to select",
          },
          month: {
            type: "string",
            description: "YYYY-MM month to view",
          },
        },
        additionalProperties: false,
      },
      execute: (args) => {
        if (typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date.trim())) {
          const iso = args.date.trim();
          setMonth(iso.slice(0, 7));
          selectCalendarDate(iso);
          return { ok: true, month: iso.slice(0, 7), selectedDate: iso };
        }
        if (typeof args.month === "string" && /^\d{4}-\d{2}$/.test(args.month.trim())) {
          const m = args.month.trim();
          setMonth(m);
          selectCalendarDate(`${m}-01`);
          return { ok: true, month: m, selectedDate: `${m}-01` };
        }
        return { ok: true, month, selectedDate };
      },
    },
    {
      name: "trackerdo_calendar_set_leave",
      title: "Set Leave Status",
      description:
        "Sets working day / half leave / full leave and category (casual, sick, comp) for the selected or specified date.",
      category: "calendar",
      inputSchema: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "Optional YYYY-MM-DD date (defaults to selectedDate)",
          },
          leaveDuration: {
            type: "string",
            enum: ["none", "half", "full"],
          },
          leaveKind: {
            type: "string",
            enum: ["casual", "sick", "comp"],
            default: "casual",
          },
        },
        required: ["leaveDuration"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const targetDate =
          typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date.trim())
            ? args.date.trim()
            : selectedDate;
        const dur = args.leaveDuration as LeaveDuration;
        const kind = (args.leaveKind as LeaveKind) ?? leaveKind ?? "casual";
        setMonth(targetDate.slice(0, 7));
        selectCalendarDate(targetDate);
        setLeaveDuration(dur);
        setLeaveKind(kind);

        const saved = await runApi((api) =>
          api.calendar.setLeave({
            params: { date: targetDate },
            payload: { leaveDuration: dur, leaveKind: kind },
          }),
        );
        const targetMonth = targetDate.slice(0, 7);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["calendar", targetMonth] }),
          queryClient.invalidateQueries({ queryKey: ["worklogs", "stats", targetMonth] }),
          queryClient.invalidateQueries({ queryKey: ["worklogs", "list", targetMonth] }),
          queryClient.invalidateQueries({ queryKey: ["worklogs", "byDate", targetDate] }),
        ]);
        toast.success(
          dur === "none"
            ? `Cleared leave for ${targetDate}`
            : `Saved ${dur} ${kind} leave for ${targetDate}`,
        );
        return saved;
      },
    },
    {
      name: "trackerdo_calendar_draft_standup",
      title: "Draft Standup for Selected Date",
      description:
        "Generates the date-aware AI standup draft for the selected (or specified) calendar date and shows StandupDraftPanel.",
      category: "calendar",
      inputSchema: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "Optional YYYY-MM-DD date (defaults to selectedDate)",
          },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const targetDate =
          typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date.trim())
            ? args.date.trim()
            : selectedDate;
        if (targetDate !== selectedDate) {
          setMonth(targetDate.slice(0, 7));
          selectCalendarDate(targetDate);
        }
        return await standupMutation.mutateAsync({
          targetDate,
          projectId: effectiveStandupProjectId,
        });
      },
    },
  ]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-base sm:text-lg font-bold tracking-[-0.02em] text-[var(--text-primary)]">
          {formatMonthHeading(month)}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <MarbleButton
            variant="outline"
            size="sm"
            aria-label="Previous month"
            onClick={() => handleMonthStep(-1)}
          >
            <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </MarbleButton>
          <MarbleButton
            variant="outline"
            size="sm"
            onClick={() => {
              const cur = currentMonthIso();
              setMonth(cur);
              selectCalendarDate(todayIso());
            }}
          >
            This month
          </MarbleButton>
          <MarbleButton
            variant="outline"
            size="sm"
            aria-label="Next month"
            onClick={() => handleMonthStep(1)}
          >
            <ChevronRight className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </MarbleButton>
        </div>
      </div>

      {standupDraft && (
        <StandupDraftPanel
          draft={standupDraft}
          targetDate={selectedDate}
          projectId={standupDraft.projectId ?? effectiveStandupProjectId ?? null}
          allowBoardSwitch={!activeProject}
          onSelectProjectId={(nextProjId) => {
            setStandupProjectId(nextProjId);
            standupMutation.mutate({ targetDate: selectedDate, projectId: nextProjId });
          }}
          isRegenerating={standupMutation.isPending}
          onRegenerate={() =>
            standupMutation.mutate({
              targetDate: selectedDate,
              projectId: standupDraft.projectId ?? effectiveStandupProjectId,
            })
          }
          onClose={() => setStandupDraft(null)}
        />
      )}

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <StatCallout
          label="DAYS LOGGED"
          value={stats?.daysLogged ?? 0}
          hint={`Of ${stats?.targetWorkdays ?? 22} workdays`}
        />
        <StatCallout
          label="CASUAL LEAVE"
          value={`${stats?.leaveSummary.casual ?? 0}d`}
          hint="Full & half casual days"
        />
        <StatCallout
          label="SICK LEAVE"
          value={`${stats?.leaveSummary.sick ?? 0}d`}
          hint="Full & half sick days"
        />
        <StatCallout
          label="COMP OFF"
          value={`${stats?.leaveSummary.comp ?? 0}d`}
          hint="Compensatory time off"
        />
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_370px] 2xl:grid-cols-[minmax(0,1fr)_400px] gap-6 items-start">
        <MarbleCard variant="white" padding="md" className="min-w-0">
          <div className="grid grid-cols-7 gap-1 sm:gap-2 mb-2 text-center">
            {[
              { short: "S", full: "SUN" },
              { short: "M", full: "MON" },
              { short: "T", full: "TUE" },
              { short: "W", full: "WED" },
              { short: "T", full: "THU" },
              { short: "F", full: "FRI" },
              { short: "S", full: "SAT" },
            ].map((dow) => (
              <div key={dow.full} className="mono-label py-1">
                <span className="sm:hidden">{dow.short}</span>
                <span className="hidden sm:inline">{dow.full}</span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-1 sm:gap-2">
            {blanks.map((id) => (
              <div
                key={id}
                className="min-h-[54px] sm:h-20 rounded-[9px] bg-[var(--surface-subtle)]/50"
              />
            ))}
            {days.map(({ day, iso, summary }) => {
              const isSelected = iso === selectedDate;
              const isToday = iso === today;
              const hasEntry = Boolean(summary?.hasEntry);
              const hasLeave = Boolean(summary && summary.leaveDuration !== "none");
              return (
                <Button
                  key={iso}
                  aria-label={`Select ${iso}`}
                  onClick={() => selectCalendarDate(iso)}
                  className={`min-h-[54px] sm:h-20 rounded-[9px] border p-1 sm:p-2 flex flex-col justify-between text-left tabular-nums transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)] ${
                    isSelected
                      ? "border-[var(--accent-brand)] ring-2 ring-[var(--accent-brand)]/25 bg-[var(--accent-brand-soft)]"
                      : hasLeave
                        ? "border-amber-500/40 bg-amber-500/12 hover:border-amber-500/60"
                        : hasEntry
                          ? "border-emerald-500/40 bg-emerald-500/12 hover:border-emerald-500/60"
                          : "border-[var(--border-default)] bg-[var(--surface-card)] hover:bg-[var(--surface-hover)]"
                  } ${isToday && !isSelected ? "ring-1 ring-[var(--accent-blue)]/60" : ""}`}
                >
                  <div className="flex items-center justify-between gap-1 w-full">
                    <span className="text-xs font-bold text-[var(--text-primary)]">{day}</span>
                    {isToday && (
                      <span
                        title="Today"
                        className="size-1.5 rounded-full bg-[var(--accent-blue)] shrink-0"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <div className="space-y-0.5 w-full overflow-hidden">
                    {hasEntry && (
                      <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 truncate">
                        {summary?.hoursLogged}h
                      </div>
                    )}
                    {hasLeave && (
                      <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 truncate">
                        <span className="sm:hidden">
                          {summary?.leaveDuration === "half" ? "½" : "Off"}
                        </span>
                        <span className="hidden sm:inline">
                          {summary?.leaveDuration} {summary?.leaveKind}
                        </span>
                      </div>
                    )}
                  </div>
                </Button>
              );
            })}
          </div>

          <div className="mt-3 pt-2.5 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-[3px] border border-emerald-500/50 bg-emerald-500/20" />
              <span>Logged</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2.5 rounded-[3px] border border-amber-500/50 bg-amber-500/20" />
              <span>Leave</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-full bg-[var(--accent-blue)]" />
              <span>Today</span>
            </span>
          </div>
        </MarbleCard>

        <MarbleCard variant="white" padding="md" className="space-y-5">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <CalendarDays className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
                <span className="mono-label">SELECTED DAY</span>
              </div>
              {selectedSummary?.hasEntry ? (
                <StatusPill tone="mint">{selectedSummary.hoursLogged}h logged</StatusPill>
              ) : (
                <StatusPill tone="neutral">No worklog</StatusPill>
              )}
            </div>
            <h2
              title={selectedDate}
              className="text-xl font-extrabold text-[var(--text-primary)] tracking-[-0.02em]"
            >
              {(() => {
                const [y, m, d] = selectedDate.split("-").map(Number);
                if (!y || !m || !d) return selectedDate;
                return new Date(y, m - 1, d).toLocaleDateString(undefined, {
                  weekday: "short",
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                });
              })()}
            </h2>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {selectedSummary?.excerpt || "No worklog written for this date yet."}
            </p>
          </div>

          <div className="space-y-2">
            <MarbleButton
              variant={selectedSummary?.hasEntry ? "primary" : "outline"}
              size="sm"
              className="w-full"
              loading={standupMutation.isPending}
              onClick={() =>
                standupMutation.mutate({
                  targetDate: selectedDate,
                  projectId: effectiveStandupProjectId,
                })
              }
            >
              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
              {standupMutation.isPending
                ? `Drafting…`
                : activeProject
                  ? `AI Standup · ${activeProject.name}`
                  : "AI Standup Draft"}
            </MarbleButton>
            <MarbleButton
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => void navigate({ to: "/worklog", search: { date: selectedDate } })}
            >
              <FileEdit className="h-3.5 w-3.5" aria-hidden="true" />
              Open {selectedDate} in Worklog
            </MarbleButton>
          </div>

          {selectedLinkedTasks.length > 0 && (
            <div className="space-y-2 pt-4 border-t border-[var(--border-subtle)]">
              <div className="mono-label">LINKED TASKS ({selectedLinkedTasks.length})</div>
              <div className="space-y-1.5">
                {selectedLinkedTasks.map(({ task }) => (
                  <div
                    key={task.id}
                    className="flex items-center justify-between gap-2 rounded-[9px] border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <TaskSourceLogoTile task={task} size="xs" />
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-mono text-[11px] font-bold text-[var(--accent-brand-text)]">
                          {formatShortExternalId(task.externalId)}
                        </div>
                        <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                          {task.title}
                        </div>
                      </div>
                    </div>
                    <MarbleButton
                      variant="ghost"
                      size="sm"
                      loading={
                        unlinkTaskMutation.isPending &&
                        unlinkTaskMutation.variables?.taskId === task.id
                      }
                      disabled={unlinkTaskMutation.isPending}
                      aria-label={`Unlink ${task.externalId} from ${selectedDate}`}
                      onClick={() =>
                        unlinkTaskMutation.mutate({
                          taskId: task.id,
                          externalId: task.externalId,
                        })
                      }
                      className="shrink-0 text-rose-600 dark:text-rose-400 hover:bg-rose-500/12"
                    >
                      <Unlink className="h-3 w-3" aria-hidden="true" />
                      Unlink
                    </MarbleButton>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-3 pt-4 border-t border-[var(--border-subtle)]">
            <div className="mono-label">LEAVE STATUS</div>

            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-[var(--text-primary)]">Duration</div>
              <div className="flex flex-wrap gap-1.5">
                {LEAVE_DURATIONS.map((item) => (
                  <MarbleButton
                    key={item.value}
                    variant={leaveDuration === item.value ? "primary" : "outline"}
                    size="sm"
                    onClick={() => setLeaveDuration(item.value)}
                  >
                    {item.label}
                  </MarbleButton>
                ))}
              </div>
            </div>

            {leaveDuration !== "none" && (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Leave category
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {LEAVE_KINDS.map((item) => (
                    <MarbleButton
                      key={item.value}
                      variant={leaveKind === item.value ? "blue" : "outline"}
                      size="sm"
                      onClick={() => setLeaveKind(item.value)}
                    >
                      {item.label}
                    </MarbleButton>
                  ))}
                </div>
              </div>
            )}

            <MarbleButton
              variant="primary"
              size="md"
              loading={leaveMutation.isPending}
              onClick={() => leaveMutation.mutate()}
              className="w-full"
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              {leaveMutation.isPending ? "Saving…" : "Save leave status"}
            </MarbleButton>
          </div>
        </MarbleCard>
      </div>
    </div>
  );
}
