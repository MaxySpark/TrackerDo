import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { BackgroundJobItem, LiveActivitySummary } from "@trackerdo/api-contract";
import { MarbleButton, StatusPill } from "@trackerdo/ui";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { toast } from "@ui-sdk/react/toast";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  RefreshCw,
  StopCircle,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { runApi } from "../../lib/api-client.js";

const OPEN_SYNC_ACTIVITY_EVENT = "trackerdo:open-sync-activity";

export function openSyncActivityDrawer(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_SYNC_ACTIVITY_EVENT));
}

export function subscribeOpenSyncActivityDrawer(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(OPEN_SYNC_ACTIVITY_EVENT, listener);
  return () => window.removeEventListener(OPEN_SYNC_ACTIVITY_EVENT, listener);
}

export function isActiveDevinStatus(status: string): boolean {
  const s = status.toLowerCase();
  return (
    s !== "finished" &&
    s !== "completed" &&
    s !== "stopped" &&
    s !== "error" &&
    s !== "failed" &&
    s !== "suspended" &&
    s !== "sleeping" &&
    s !== "paused" &&
    s !== "idle" &&
    s !== "archived" &&
    s !== "expired" &&
    s !== "terminated"
  );
}

export function isWaitingDevinStatus(status: string): boolean {
  const s = status.toLowerCase();
  return (
    s === "blocked" ||
    s === "waiting" ||
    s === "waiting_for_input" ||
    s === "needs_input" ||
    s === "needs_you"
  );
}

export function isSilentBackgroundSyncJob(job: BackgroundJobItem): boolean {
  return job.kind !== "agent_run";
}

function jobSignature(job: BackgroundJobItem): string {
  return `${job.kind}::${job.title.trim().toLowerCase()}`;
}

/**
 * Returns true if a failed job has NOT been superseded by a newer completed run
 * of the same sync/bot job (so old recovered failures stop triggering active alerts).
 */
export function isUnresolvedFailedJob(
  job: BackgroundJobItem,
  allJobs: readonly BackgroundJobItem[],
): boolean {
  if (job.status !== "failed") return false;
  const sig = jobSignature(job);
  const jobTime = Date.parse(job.startedAt) || 0;
  for (const candidate of allJobs) {
    if (candidate.id === job.id || candidate.status !== "completed") continue;
    const sameSig =
      jobSignature(candidate) === sig ||
      (Boolean(job.integrationId) &&
        candidate.kind === job.kind &&
        candidate.integrationId === job.integrationId);
    if (!sameSig) continue;
    const candTime = Date.parse(candidate.startedAt) || 0;
    if (candTime > jobTime) {
      return false;
    }
  }
  return true;
}

export interface AgentActivityCounts {
  activeDevinRunning: number;
  activeDevinWaiting: number;
  runningAgentRuns: number;
  botNeedsYouCount: number;
  agentRunningCount: number;
  agentWaitingCount: number;
  totalAgentActive: number;
  runningSyncCount: number;
  failedSyncCount: number;
  totalFailedSyncCount: number;
}

export function getAgentActivityCounts(
  activity: LiveActivitySummary | undefined,
): AgentActivityCounts {
  const sessions = activity?.devinSessions ?? [];
  const jobs = activity?.jobs ?? [];
  const agentRuns = activity?.recentAgentRuns ?? [];

  let activeDevinRunning = 0;
  let activeDevinWaiting = 0;
  for (const s of sessions) {
    if (!isActiveDevinStatus(s.status)) continue;
    if (isWaitingDevinStatus(s.status)) {
      activeDevinWaiting += 1;
    } else {
      activeDevinRunning += 1;
    }
  }

  const runningAgentRuns = agentRuns.filter((r) => r.status === "running").length;
  const botNeedsYouCount = activity?.botNeedsYouCount ?? 0;

  const agentRunningCount = activeDevinRunning + runningAgentRuns;
  const agentWaitingCount = activeDevinWaiting + botNeedsYouCount;
  const totalAgentActive = agentRunningCount + agentWaitingCount;

  let runningSyncCount = 0;
  let failedSyncCount = 0;
  let totalFailedSyncCount = 0;
  for (const j of jobs) {
    if (j.status === "queued" || j.status === "running") {
      runningSyncCount += 1;
    } else if (j.status === "failed") {
      totalFailedSyncCount += 1;
      if (isUnresolvedFailedJob(j, jobs)) {
        failedSyncCount += 1;
      }
    }
  }

  return {
    activeDevinRunning,
    activeDevinWaiting,
    runningAgentRuns,
    botNeedsYouCount,
    agentRunningCount,
    agentWaitingCount,
    totalAgentActive,
    runningSyncCount,
    failedSyncCount,
    totalFailedSyncCount,
  };
}

type SyncFilter = "all" | "running" | "failed" | "completed";

interface GroupedJobEntry {
  key: string;
  latest: BackgroundJobItem;
  older: BackgroundJobItem[];
  resolvedFailure: boolean;
}

function groupJobsForDisplay(
  jobs: readonly BackgroundJobItem[],
  allJobs: readonly BackgroundJobItem[],
): GroupedJobEntry[] {
  const activeOrUnresolved: GroupedJobEntry[] = [];
  const groupedHistory = new Map<string, GroupedJobEntry>();

  for (const job of jobs) {
    const isActive =
      job.status === "queued" || job.status === "running" || job.status === "waiting";
    const isUnresolvedFail = job.status === "failed" && isUnresolvedFailedJob(job, allJobs);
    if (isActive || isUnresolvedFail) {
      activeOrUnresolved.push({ key: job.id, latest: job, older: [], resolvedFailure: false });
      continue;
    }

    const resolvedFailure = job.status === "failed" && !isUnresolvedFail;
    const groupKey = `${job.kind}::${job.title}::${job.status}::${resolvedFailure ? "resolved" : "raw"}`;
    const existing = groupedHistory.get(groupKey);
    if (!existing) {
      groupedHistory.set(groupKey, { key: groupKey, latest: job, older: [], resolvedFailure });
    } else {
      existing.older.push(job);
    }
  }

  return [...activeOrUnresolved, ...groupedHistory.values()];
}

function formatDuration(startedIso: string, finishedIso: string | null): string {
  const start = new Date(startedIso).getTime();
  const end = finishedIso ? new Date(finishedIso).getTime() : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end)) return "—";
  const sec = Math.max(0, Math.floor((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function jobKindLabel(kind: BackgroundJobItem["kind"]): string {
  switch (kind) {
    case "task_sync":
      return "SOURCE SYNC";
    case "github_sync":
      return "GITHUB SYNC";
    case "meeting_import":
      return "MEETING IMPORT";
    case "worklog_index":
      return "AI BRAIN INDEX";
    case "devin_sync":
      return "DEVIN SYNC";
    case "devin_bot_sync":
      return "BOT SYNC";
    case "agent_run":
      return "AGENT RUN";
    case "export":
      return "EXPORT";
  }
}

function jobStatusTone(
  status: BackgroundJobItem["status"],
  resolvedFailure = false,
): "blue" | "violet" | "mint" | "amber" | "neutral" {
  if (resolvedFailure) return "neutral";
  switch (status) {
    case "queued":
    case "running":
      return "blue";
    case "waiting":
      return "violet";
    case "completed":
      return "mint";
    case "failed":
      return "amber";
    case "cancelled":
      return "neutral";
  }
}

export interface SyncActivityDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activity: LiveActivitySummary | undefined;
  isFetching?: boolean;
  onRefresh: () => void;
}

export function SyncActivityDrawer({
  open,
  onOpenChange,
  activity,
  isFetching = false,
  onRefresh,
}: SyncActivityDrawerProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<SyncFilter>("all");
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!open) {
      setExpandedGroups({});
    }
  }, [open]);

  const triggerSyncMutation = useMutation({
    mutationFn: () => runApi((api) => api.integrations.triggerSync({ payload: {} })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      toast.success("Source sync started");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to start source sync.");
    },
  });

  const cancelJobMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.agents.cancelJob({ params: { id } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      toast.info("Background job cancelled");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to cancel job.");
    },
  });

  const dismissJobMutation = useMutation({
    mutationFn: async (ids: string[]) => {
      await Promise.all(
        ids.map((id) => runApi((api) => api.agents.dismissJob({ params: { id } }))),
      );
      return ids.length;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to dismiss job.");
    },
  });

  const clearJobsMutation = useMutation({
    mutationFn: (status: "failed" | "finished") =>
      runApi((api) => api.agents.clearJobs({ payload: { status } })),
    onSuccess: async (res, status) => {
      await queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      toast.success(
        status === "failed"
          ? `Cleared ${res.deleted} failed ${res.deleted === 1 ? "job" : "jobs"}`
          : `Cleared ${res.deleted} finished ${res.deleted === 1 ? "job" : "jobs"}`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to clear jobs.");
    },
  });

  const jobs = activity?.jobs ?? [];
  const counts = getAgentActivityCounts(activity);
  const finishedJobCount = jobs.filter(
    (j) => j.status === "completed" || j.status === "failed" || j.status === "cancelled",
  ).length;

  const filteredJobs = useMemo(() => {
    return jobs.filter((j) => {
      if (filter === "running") return j.status === "queued" || j.status === "running";
      if (filter === "failed") return j.status === "failed" || j.status === "cancelled";
      if (filter === "completed") return j.status === "completed";
      return true;
    });
  }, [jobs, filter]);

  const groupedEntries = useMemo(
    () => groupJobsForDisplay(filteredJobs, jobs),
    [filteredJobs, jobs],
  );

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]" />
      <DrawerContent className="fixed inset-y-0 right-0 z-50 w-full max-w-[520px] h-dvh bg-[var(--surface-canvas)] border-l border-[var(--border-default)] flex flex-col shadow-2xl overscroll-contain">
        {/* Pinned Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-4 sm:px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] ${
                counts.failedSyncCount > 0
                  ? "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                  : counts.runningSyncCount > 0
                    ? "bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]"
                    : "bg-[var(--surface-subtle)] text-[var(--text-secondary)]"
              }`}
            >
              {counts.failedSyncCount > 0 ? (
                <AlertTriangle
                  className="h-4 w-4"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              ) : (
                <Activity
                  className="h-4 w-4"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              )}
            </span>
            <div className="min-w-0">
              <DrawerTitle className="text-sm font-bold text-[var(--text-primary)] truncate">
                Sync &amp; Background Jobs
              </DrawerTitle>
              <div className="text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                {counts.runningSyncCount} running · {counts.failedSyncCount} active failed ·{" "}
                {jobs.length} recent
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              aria-label="Refresh sync activity"
              title="Refresh sync activity"
              className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isFetching ? "animate-spin motion-reduce:animate-none" : ""}`}
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </button>
            <DrawerClose
              aria-label="Close sync activity"
              className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
            >
              <X className="h-4 w-4" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
            </DrawerClose>
          </div>
        </div>

        {/* Pinned Filter + Actions Strip */}
        <div className="shrink-0 flex flex-col gap-2.5 border-b border-[var(--border-subtle)] bg-[var(--surface-card)]/70 px-4 sm:px-5 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex flex-nowrap overflow-x-auto no-scrollbar items-center gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "running", label: "Running" },
                  { id: "failed", label: "Failed" },
                  { id: "completed", label: "Completed" },
                ] as const
              ).map((f) => {
                const active = filter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className={`shrink-0 rounded-[6px] px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] ${
                      active
                        ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            {counts.totalFailedSyncCount > 0 ? (
              <button
                type="button"
                disabled={clearJobsMutation.isPending}
                onClick={() => clearJobsMutation.mutate("failed")}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-[8px] border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-500/18 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
              >
                <Trash2
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>Clear failed</span>
              </button>
            ) : finishedJobCount > 0 ? (
              <button
                type="button"
                disabled={clearJobsMutation.isPending}
                onClick={() => clearJobsMutation.mutate("finished")}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
              >
                <Trash2
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>Clear log</span>
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <MarbleButton
                variant="outline"
                size="sm"
                disabled={triggerSyncMutation.isPending}
                onClick={() => triggerSyncMutation.mutate()}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${triggerSyncMutation.isPending ? "animate-spin motion-reduce:animate-none" : ""}`}
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                {triggerSyncMutation.isPending ? "Syncing…" : "Sync sources"}
              </MarbleButton>
              <MarbleButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  void navigate({ to: "/integrations" });
                }}
              >
                Manage sources
              </MarbleButton>
            </div>

            {counts.totalFailedSyncCount > 0 && finishedJobCount > counts.totalFailedSyncCount && (
              <button
                type="button"
                disabled={clearJobsMutation.isPending}
                onClick={() => clearJobsMutation.mutate("finished")}
                className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Clear all history
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Job Feed (routine completed & resolved runs grouped to prevent noise) */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain column-scroll scroll-py-2 px-4 sm:px-5 py-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-2.5">
          {groupedEntries.length === 0 ? (
            <div className="rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-card)] px-5 py-8 text-center space-y-2">
              <Activity
                className="h-5 w-5 mx-auto text-[var(--text-muted)]"
                strokeWidth={1.75}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                {filter === "all"
                  ? "No recent sync or background jobs"
                  : `No ${filter} jobs right now`}
              </div>
              <p className="text-xs text-[var(--text-muted)] max-w-xs mx-auto leading-relaxed">
                Connector syncs, GitHub PR pulls, meeting imports, and bot heartbeats are recorded
                here.
              </p>
              {filter !== "all" && (
                <div className="pt-1">
                  <MarbleButton variant="outline" size="sm" onClick={() => setFilter("all")}>
                    Show all jobs
                  </MarbleButton>
                </div>
              )}
            </div>
          ) : (
            groupedEntries.map(({ key, latest: job, older, resolvedFailure }) => {
              const isRunning = job.status === "queued" || job.status === "running";
              const pct =
                typeof job.progressCurrent === "number" &&
                typeof job.progressTotal === "number" &&
                job.progressTotal > 0
                  ? Math.min(100, Math.round((job.progressCurrent / job.progressTotal) * 100))
                  : null;
              const isExpanded = Boolean(expandedGroups[key]);
              const groupJobIds = [job.id, ...older.map((o) => o.id)];

              return (
                <div
                  key={key}
                  className="rounded-[12px] border border-transparent bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-border)] space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusPill tone={jobStatusTone(job.status, resolvedFailure)}>
                          {resolvedFailure ? "RESOLVED" : job.status.toUpperCase()}
                        </StatusPill>
                        <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-secondary)]">
                          {jobKindLabel(job.kind)}
                        </span>
                        <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                          {formatDuration(job.startedAt, job.finishedAt)}
                        </span>
                        {older.length > 0 && (
                          <span className="rounded-full bg-[var(--surface-subtle)] border border-[var(--border-subtle)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-secondary)] tabular-nums">
                            {older.length + 1} runs
                          </span>
                        )}
                      </div>
                      <div className="text-[13px] font-bold text-[var(--text-primary)] truncate">
                        {job.title}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {isRunning ? (
                        <button
                          type="button"
                          disabled={cancelJobMutation.isPending}
                          onClick={() => cancelJobMutation.mutate(job.id)}
                          aria-label={`Cancel ${job.title}`}
                          className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2 pe-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-rose-600 dark:hover:text-rose-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] cursor-pointer"
                        >
                          <StopCircle
                            className="h-3.5 w-3.5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          Cancel
                        </button>
                      ) : (
                        <>
                          {job.status === "failed" && !resolvedFailure ? (
                            <XCircle
                              className="h-4 w-4 text-amber-500 shrink-0"
                              strokeWidth={2}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                          ) : (
                            <CheckCircle2
                              className={`h-4 w-4 shrink-0 ${
                                resolvedFailure ? "text-[var(--text-muted)]" : "text-emerald-500"
                              }`}
                              strokeWidth={2}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                          )}
                          <button
                            type="button"
                            disabled={dismissJobMutation.isPending}
                            onClick={() => dismissJobMutation.mutate(groupJobIds)}
                            aria-label={`Dismiss ${job.title}`}
                            title={
                              older.length > 0
                                ? `Dismiss ${older.length + 1} runs`
                                : "Dismiss entry"
                            }
                            className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
                          >
                            <X
                              className="h-3.5 w-3.5"
                              strokeWidth={1.75}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {isRunning && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                        <span className="inline-flex items-center gap-1.5 truncate">
                          <Loader2
                            className="h-3 w-3 animate-spin motion-reduce:animate-none text-[var(--accent-blue)] shrink-0"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span className="truncate">{job.stage || "Running…"}</span>
                        </span>
                        {pct !== null && (
                          <span className="font-mono tabular-nums shrink-0">{pct}%</span>
                        )}
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                        <div
                          className={`h-full rounded-full bg-[var(--accent-blue)] transition-all duration-300 ${
                            pct === null ? "w-2/5 animate-pulse motion-reduce:animate-none" : ""
                          }`}
                          style={pct !== null ? { width: `${Math.max(8, pct)}%` } : undefined}
                        />
                      </div>
                    </div>
                  )}

                  {!isRunning && job.resultSummary && (
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      {job.resultSummary}
                    </p>
                  )}

                  {job.error && (
                    <div
                      className={`rounded-[8px] border px-2.5 py-2 space-y-1.5 ${
                        resolvedFailure
                          ? "border-[var(--border-subtle)] bg-[var(--surface-subtle)]"
                          : "border-amber-500/25 bg-amber-500/10"
                      }`}
                    >
                      {resolvedFailure && (
                        <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                          Older failure — a newer sync succeeded
                        </div>
                      )}
                      <p
                        className={`text-xs leading-relaxed ${
                          resolvedFailure
                            ? "text-[var(--text-muted)] line-clamp-2"
                            : "text-amber-800 dark:text-amber-300"
                        }`}
                      >
                        {job.error}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        {!resolvedFailure && (
                          <>
                            <button
                              type="button"
                              disabled={triggerSyncMutation.isPending}
                              onClick={() => triggerSyncMutation.mutate()}
                              className="text-[11px] font-semibold text-amber-900 dark:text-amber-200 underline underline-offset-2 hover:opacity-80 cursor-pointer"
                            >
                              Retry sync
                            </button>
                            <span className="text-amber-500/60" aria-hidden="true">
                              ·
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                onOpenChange(false);
                                void navigate({ to: "/integrations" });
                              }}
                              className="text-[11px] font-semibold text-amber-900 dark:text-amber-200 underline underline-offset-2 hover:opacity-80 cursor-pointer"
                            >
                              Check source credentials
                            </button>
                            <span className="text-amber-500/60" aria-hidden="true">
                              ·
                            </span>
                          </>
                        )}
                        <button
                          type="button"
                          disabled={dismissJobMutation.isPending}
                          onClick={() => dismissJobMutation.mutate(groupJobIds)}
                          className={`text-[11px] font-semibold underline underline-offset-2 hover:opacity-80 cursor-pointer ${
                            resolvedFailure
                              ? "text-[var(--text-secondary)]"
                              : "text-amber-900 dark:text-amber-200"
                          }`}
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] font-mono tabular-nums">
                    <span>
                      {older.length > 0 ? "Last run " : "Started "}
                      {formatShortTime(job.startedAt)}
                    </span>
                    <div className="flex items-center gap-3">
                      {older.length > 0 && (
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedGroups((prev) => ({ ...prev, [key]: !prev[key] }))
                          }
                          className="inline-flex items-center gap-1 font-sans font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {isExpanded ? (
                            <ChevronDown
                              className="h-3.5 w-3.5"
                              strokeWidth={2}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                          ) : (
                            <ChevronRight
                              className="h-3.5 w-3.5 rtl:-scale-x-100"
                              strokeWidth={2}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                          )}
                          <span>
                            {isExpanded
                              ? `Hide ${older.length} older`
                              : `Show ${older.length} older`}
                          </span>
                        </button>
                      )}
                      {job.actionUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            onOpenChange(false);
                            void navigate({ to: job.actionUrl as "/tasks" });
                          }}
                          className="font-sans font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                        >
                          Open →
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && older.length > 0 && (
                    <div className="mt-2 pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                      {older.map((oldJob) => (
                        <div
                          key={oldJob.id}
                          className="flex items-center justify-between gap-2 rounded-[7px] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="truncate text-[var(--text-secondary)]">
                            {oldJob.resultSummary || oldJob.error || oldJob.stage || "Completed"}
                          </span>
                          <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
                            {formatDuration(oldJob.startedAt, oldJob.finishedAt)} ·{" "}
                            {formatShortTime(oldJob.startedAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
