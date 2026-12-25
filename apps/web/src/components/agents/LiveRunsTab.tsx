import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { DevinBotItem, DevinSessionItem, LiveActivitySummary } from "@trackerdo/api-contract";
import { EmptyStateCard, MarbleButton, MarbleCard, StatusPill } from "@trackerdo/ui";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  Bot,
  CalendarClock,
  CheckCircle2,
  Clock,
  Columns2,
  Cpu,
  ExternalLink,
  FileText,
  GitMerge,
  GitPullRequest,
  History,
  Link2,
  MessageSquare,
  RefreshCw,
  Unlink,
} from "lucide-react";
import { useMemo, useState } from "react";
import { runApi } from "../../lib/api-client.js";
import { useTimePreferences } from "../../lib/time-preferences.js";
import { formatDevinStatus } from "../DevinSessionPanel.js";
import {
  getAgentActivityCounts,
  isActiveDevinStatus,
  isWaitingDevinStatus,
  openSyncActivityDrawer,
} from "./SyncActivityDrawer.js";

type LiveFilter = "all" | "active" | "attention" | "completed" | "failed";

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

function botStatusTone(status: DevinBotItem["status"]): "mint" | "amber" | "blue" | "neutral" {
  switch (status) {
    case "active":
      return "mint";
    case "needs_you":
    case "error":
      return "amber";
    case "idle":
      return "blue";
    case "paused":
      return "neutral";
  }
}

function formatBotStatusLabel(status: DevinBotItem["status"]): string {
  switch (status) {
    case "needs_you":
      return "NEEDS YOU";
    case "active":
      return "ACTIVE";
    case "idle":
      return "IDLE";
    case "paused":
      return "PAUSED";
    case "error":
      return "ERROR";
  }
}

export interface LiveRunsTabProps {
  activity: LiveActivitySummary | undefined;
  isLoading: boolean;
  onRefresh: () => void;
  onOpenDevinSession: (session: DevinSessionItem) => void;
  onOpenSecondDevinSession?: (session: DevinSessionItem) => void;
  openChatSessionIds?: readonly string[];
  onOpenBot: (botId: string) => void;
  onSwitchTab: (tab: "live" | "bots" | "devin" | "automations" | "schedules") => void;
}

export function LiveRunsTab({
  activity,
  isLoading,
  onRefresh,
  onOpenDevinSession,
  onOpenSecondDevinSession,
  openChatSessionIds = [],
  onOpenBot,
  onSwitchTab,
}: LiveRunsTabProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { workdayTodayIso } = useTimePreferences();
  const [filter, setFilter] = useState<LiveFilter>("all");

  const linkWorklogMutation = useMutation({
    mutationFn: (vars: { sessionId: string; projectId?: string | null }) =>
      runApi((api) =>
        api.devin.linkToWorklog({
          params: { id: vars.sessionId },
          payload: {
            date: workdayTodayIso,
            projectId: vars.projectId ?? undefined,
          },
        }),
      ),
    onSuccess: async (res) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["devin-bots"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      ]);
      toast.success(`Linked to ${res.date} worklog (included in AI Draft)`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not link to worklog");
    },
  });

  const unlinkWorklogMutation = useMutation({
    mutationFn: (vars: { sessionId: string; projectId?: string | null }) =>
      runApi((api) =>
        api.devin.unlinkFromWorklog({
          params: { id: vars.sessionId, date: workdayTodayIso },
          query: vars.projectId ? { projectId: vars.projectId } : {},
        }),
      ),
    onSuccess: async (res) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["devin-bots"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      ]);
      toast.success(`Unlinked from ${res.date} worklog`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not unlink from worklog");
    },
  });

  const syncDevinOrgMutation = useMutation({
    mutationFn: () => runApi((api) => api.devin.syncOrgSessions({ query: {} })),
    onSuccess: async (res) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
      ]);
      toast.success(
        `Synced ${res.totalRemote} Devin session${res.totalRemote === 1 ? "" : "s"} (${res.imported} new)`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to sync Devin sessions");
    },
  });

  const syncBotMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.devinBots.sync({ params: { id } })),
    onSuccess: async (res) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["devin-bots"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
      ]);
      toast.success(
        `${res.bot.name}: ${res.syncedChildren} child runs · ${res.bot.needsYouCount} waiting`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to sync Devin Bot.");
    },
  });

  const closeDevinMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.devin.closeSession({ params: { id } })),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
      ]);
      toast.success("Coding session archived and closed");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to close coding session");
    },
  });

  const dismissFailedSyncsMutation = useMutation({
    mutationFn: () => runApi((api) => api.agents.clearJobs({ payload: { status: "failed" } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      toast.info("Dismissed failed sync alerts");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to dismiss sync alerts.");
    },
  });

  const devinSessions = activity?.devinSessions ?? [];
  const devinBots = activity?.devinBots ?? [];
  const agentRuns = activity?.recentAgentRuns ?? [];
  const counts = getAgentActivityCounts(activity);

  const filteredDevin = useMemo(() => {
    return devinSessions.filter((s) => {
      const active = isActiveDevinStatus(s.status);
      const waiting = isWaitingDevinStatus(s.status);
      const st = s.status.toLowerCase();
      if (filter === "active") return active && !waiting;
      if (filter === "attention") return waiting || st === "error" || st === "failed";
      if (filter === "completed") return st === "finished" || st === "completed";
      if (filter === "failed") return st === "error" || st === "failed" || st === "stopped";
      return true;
    });
  }, [devinSessions, filter]);

  const filteredBots = useMemo(() => {
    return devinBots.filter((b) => {
      if (filter === "active") return b.status === "active";
      if (filter === "attention")
        return b.needsYouCount > 0 || b.status === "needs_you" || b.status === "error";
      if (filter === "completed") return b.status === "idle";
      if (filter === "failed") return b.status === "error";
      return true;
    });
  }, [devinBots, filter]);

  const filteredAgentRuns = useMemo(() => {
    return agentRuns.filter((r) => {
      if (filter === "active") return r.status === "running";
      if (filter === "attention") return r.status === "failed";
      if (filter === "completed") return r.status === "completed";
      if (filter === "failed") return r.status === "failed";
      return true;
    });
  }, [agentRuns, filter]);

  const activeBotsCount = devinBots.filter(
    (b) => b.status === "active" || b.status === "needs_you",
  ).length;
  const needsAttentionCount =
    counts.agentWaitingCount +
    devinSessions.filter((s) => ["error", "failed"].includes(s.status.toLowerCase())).length +
    agentRuns.filter((r) => r.status === "failed").length;
  const completedRunsCount =
    devinSessions.filter((s) => ["finished", "completed"].includes(s.status.toLowerCase())).length +
    agentRuns.filter((r) => r.status === "completed").length;

  return (
    <div className="flex flex-col gap-4 split-pane:flex-1 split-pane:min-h-0 column-scroll split-pane:overflow-y-auto split-pane:overscroll-contain split-pane:scroll-py-2 split-pane:-mx-1 split-pane:px-1 split-pane:pt-0.5 split-pane:pb-10 split-pane:@[860px]/agents:overflow-hidden split-pane:@[860px]/agents:mx-0 split-pane:@[860px]/agents:px-0 split-pane:@[860px]/agents:pt-0 split-pane:@[860px]/agents:pb-0">
      {/* Live Metric Strip (strictly agent metrics) */}
      <div className="shrink-0 grid grid-cols-2 @[720px]/agents:grid-cols-4 gap-3">
        {[
          {
            label: "Agents Running",
            value: counts.activeDevinRunning,
            tone:
              counts.activeDevinRunning > 0
                ? "text-[var(--accent-brand)]"
                : "text-[var(--text-primary)]",
            icon: Cpu,
          },
          {
            label: "Needs Attention",
            value: needsAttentionCount,
            tone:
              needsAttentionCount > 0
                ? "text-amber-600 dark:text-amber-400"
                : "text-[var(--text-primary)]",
            icon: AlertTriangle,
          },
          {
            label: "Active Bots",
            value: activeBotsCount,
            tone: activeBotsCount > 0 ? "text-[var(--accent-blue)]" : "text-[var(--text-primary)]",
            icon: Bot,
          },
          {
            label: "Completed Runs",
            value: completedRunsCount,
            tone: "text-emerald-600 dark:text-emerald-400",
            icon: CheckCircle2,
          },
        ].map((metric) => {
          const Icon = metric.icon;
          return (
            <div
              key={metric.label}
              className="rounded-[12px] border border-transparent bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-border)] flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-[var(--text-muted)] truncate">
                  {metric.label}
                </div>
                <div
                  className={`mt-1 text-2xl font-bold tracking-[-0.03em] tabular-nums ${metric.tone}`}
                >
                  {metric.value}
                </div>
              </div>
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--surface-subtle)] text-[var(--text-secondary)]">
                <Icon className="h-4 w-4" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
              </span>
            </div>
          );
        })}
      </div>

      {/* Filter Pills + Quick Action Bar */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex max-w-full flex-nowrap overflow-x-auto no-scrollbar items-center gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
          {(
            [
              { id: "all", label: "All" },
              { id: "active", label: "Running" },
              { id: "attention", label: "Needs Attention" },
              { id: "completed", label: "Completed" },
              { id: "failed", label: "Failed" },
            ] as const
          ).map((f) => {
            const active = filter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                data-agent-action={`live-filter-${f.id}`}
                className={`shrink-0 whitespace-nowrap rounded-[6px] px-2.5 py-1.5 text-xs font-semibold transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] ${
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

        <div className="flex flex-wrap items-center gap-2">
          <MarbleButton
            variant="outline"
            size="sm"
            data-agent-action="open-sync-log-drawer"
            onClick={openSyncActivityDrawer}
          >
            {counts.runningSyncCount > 0 ? (
              <RefreshCw
                className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none text-[var(--accent-blue)]"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            ) : (
              <History
                className="h-3.5 w-3.5"
                strokeWidth={1.75}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            )}
            <span>Sync log</span>
            {counts.failedSyncCount > 0 && (
              <span className="rounded-full bg-amber-500/18 px-1.5 py-px font-mono text-[10px] font-bold text-amber-700 dark:text-amber-300 tabular-nums">
                {counts.failedSyncCount}
              </span>
            )}
          </MarbleButton>

          {activity?.devinConnected && (
            <MarbleButton
              variant="outline"
              size="sm"
              data-agent-action="sync-devin-org-live"
              disabled={syncDevinOrgMutation.isPending}
              onClick={() => syncDevinOrgMutation.mutate()}
            >
              <Cpu
                className={`h-3.5 w-3.5 ${syncDevinOrgMutation.isPending ? "animate-pulse motion-reduce:animate-none" : ""}`}
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              {syncDevinOrgMutation.isPending ? "Pulling Devin…" : "Sync Devin Sessions"}
            </MarbleButton>
          )}

          <MarbleButton
            variant="ghost"
            size="sm"
            aria-label="Refresh live runs"
            onClick={onRefresh}
          >
            <RefreshCw
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            Refresh
          </MarbleButton>
        </div>
      </div>

      {/* Inline Sync Alert (only appears if a background sync is actively running or failed) */}
      {(counts.runningSyncCount > 0 || counts.failedSyncCount > 0) && (
        <div
          role={counts.failedSyncCount > 0 ? "alert" : "status"}
          className={`shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-3.5 py-2 text-xs ${
            counts.failedSyncCount > 0
              ? "border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200"
              : "border-[var(--accent-blue)]/25 bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]"
          }`}
        >
          <span className="inline-flex items-center gap-2 min-w-0 font-medium">
            {counts.failedSyncCount > 0 ? (
              <AlertTriangle
                className="h-3.5 w-3.5 shrink-0"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            ) : (
              <RefreshCw
                className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            )}
            <span className="truncate">
              {counts.failedSyncCount > 0
                ? `${counts.failedSyncCount} background ${counts.failedSyncCount === 1 ? "sync" : "syncs"} failed.`
                : `${counts.runningSyncCount} background ${counts.runningSyncCount === 1 ? "sync" : "syncs"} in progress…`}
            </span>
          </span>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={openSyncActivityDrawer}
              className="font-semibold underline underline-offset-2 hover:opacity-80 cursor-pointer"
            >
              {counts.failedSyncCount > 0 ? "Inspect & retry" : "View progress"}
            </button>
            {counts.failedSyncCount > 0 && (
              <button
                type="button"
                disabled={dismissFailedSyncsMutation.isPending}
                onClick={() => dismissFailedSyncsMutation.mutate()}
                className="font-semibold opacity-80 hover:opacity-100 disabled:opacity-45 cursor-pointer"
              >
                {dismissFailedSyncsMutation.isPending ? "Dismissing…" : "Dismiss"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Two-Column Mission Control Grid (100% Agent Work) */}
      <div className="grid grid-cols-1 @[860px]/agents:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] gap-5 items-start split-pane:@[860px]/agents:flex-1 split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:items-stretch split-pane:@[860px]/agents:overflow-hidden">
        {/* Left: Active & Recent Coding Sessions */}
        <section
          aria-label="Coding agent sessions"
          className="flex flex-col gap-2.5 min-w-0 split-pane:@[860px]/agents:h-full split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:overflow-hidden"
        >
          <div className="shrink-0 flex min-h-7 items-center justify-between gap-2 pb-2 border-b border-[var(--border-default)]">
            <div className="mono-label">CODING SESSIONS ({filteredDevin.length})</div>
            <button
              type="button"
              onClick={() => onSwitchTab("devin")}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
            >
              <span>Launch with Playbook</span>
              <ArrowRight
                className="h-3.5 w-3.5 rtl:-scale-x-100"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="space-y-2.5 column-scroll split-pane:@[860px]/agents:flex-1 split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:overflow-y-auto split-pane:@[860px]/agents:overscroll-contain split-pane:@[860px]/agents:scroll-py-2 split-pane:@[860px]/agents:-mx-1 split-pane:@[860px]/agents:px-1 split-pane:@[860px]/agents:pt-0.5 split-pane:@[860px]/agents:pb-16">
            {isLoading && devinSessions.length === 0 ? (
              <MarbleCard variant="white" padding="md">
                <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                  Loading live coding sessions…
                </div>
              </MarbleCard>
            ) : filteredDevin.length === 0 ? (
              <EmptyStateCard
                icon={<Cpu className="h-5 w-5" strokeWidth={1.75} absoluteStrokeWidth />}
                title={
                  activity?.devinConnected
                    ? "No matching coding sessions"
                    : "Connect Devin or T3 Code to monitor live runs"
                }
                description={
                  activity?.devinConnected
                    ? "Launch a Devin or T3 Code session from any task or playbook, or pull existing sessions from your workspace."
                    : "Connect Devin or T3 Code in Integrations to stream live coding sessions across your PCs here."
                }
                primaryAction={
                  activity?.devinConnected ? (
                    <MarbleButton variant="primary" size="sm" onClick={() => onSwitchTab("devin")}>
                      Open Devin &amp; Playbooks
                    </MarbleButton>
                  ) : (
                    <MarbleButton
                      variant="primary"
                      size="sm"
                      onClick={() => void navigate({ to: "/integrations" })}
                    >
                      Connect Coding Agent
                    </MarbleButton>
                  )
                }
              />
            ) : (
              <div className="space-y-2.5">
                {filteredDevin.map((session) => {
                  const agentLabel =
                    session.provider === "t3code"
                      ? session.metadata?.agentHarness || "T3 Code"
                      : "Devin";
                  const statusInfo = formatDevinStatus(session.status, agentLabel);
                  const active = isActiveDevinStatus(session.status);
                  const openSlotIndex = openChatSessionIds.indexOf(session.id);
                  const isOpenInChat = openSlotIndex !== -1;
                  return (
                    <div
                      key={session.id}
                      className={`rounded-[12px] border p-3.5 transition-shadow space-y-2.5 ${
                        isOpenInChat
                          ? "border-[var(--accent-brand)]/45 bg-[var(--surface-card)] shadow-[var(--shadow-border)]"
                          : "border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)]"
                      }`}
                    >
                      <div className="flex flex-col @[460px]/agents:flex-row @[460px]/agents:items-start justify-between gap-2.5">
                        <div className="min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span title={statusInfo.tooltip} className="shrink-0">
                              <StatusPill tone={statusInfo.tone}>{statusInfo.label}</StatusPill>
                            </span>
                            {session.provider === "t3code" && (
                              <span
                                title={
                                  session.metadata?.model
                                    ? `Model: ${session.metadata.model}`
                                    : "T3 Code coding agent"
                                }
                                className="max-w-full truncate rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-700 dark:text-indigo-300"
                              >
                                {[
                                  "T3 Code",
                                  session.metadata?.agentHarness || null,
                                  session.metadata?.environmentLabel || null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            )}
                            {session.provider === "t3code" &&
                              (session.metadata?.tokensUsed ||
                                session.metadata?.estimatedCostUsd) && (
                                <span className="max-w-full truncate rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
                                  {session.metadata.tokensUsed
                                    ? `${session.metadata.tokensUsed.toLocaleString()} tok`
                                    : ""}
                                  {session.metadata.tokensUsed && session.metadata.estimatedCostUsd
                                    ? " · "
                                    : ""}
                                  {typeof session.metadata.estimatedCostUsd === "number"
                                    ? `$${session.metadata.estimatedCostUsd.toFixed(3)}`
                                    : ""}
                                </span>
                              )}
                            {session.repos.slice(0, 2).map((repo) => (
                              <span
                                key={repo}
                                title={repo}
                                className="max-w-full truncate rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                              >
                                {repo}
                              </span>
                            ))}
                            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                              <Clock
                                className="h-3 w-3"
                                strokeWidth={1.75}
                                absoluteStrokeWidth
                                aria-hidden="true"
                              />
                              {formatShortTime(session.updatedAt)}
                            </span>
                          </div>
                          <h3 className="text-sm font-bold text-[var(--text-primary)] leading-snug">
                            {session.title}
                          </h3>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onOpenDevinSession(session)}
                            data-agent-action={`open-devin-session-${session.id}`}
                            className={`inline-flex items-center gap-1.5 rounded-[8px] ps-2.5 pe-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                              isOpenInChat
                                ? "bg-[var(--accent-brand)] text-white hover:bg-[var(--accent-brand-hover)]"
                                : "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] hover:brightness-95"
                            }`}
                          >
                            <MessageSquare
                              className="h-3.5 w-3.5"
                              strokeWidth={2}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                            {isOpenInChat
                              ? openChatSessionIds.length > 1
                                ? `Chat ${openSlotIndex + 1}`
                                : "Chat Open"
                              : "Live Chat"}
                          </button>
                          {onOpenSecondDevinSession &&
                            !isOpenInChat &&
                            openChatSessionIds.length > 0 && (
                              <button
                                type="button"
                                onClick={() => onOpenSecondDevinSession(session)}
                                title="Open alongside in 2nd chat pane"
                                aria-label={`Open ${session.title} in 2nd chat pane`}
                                data-agent-action={`split-devin-session-${session.id}`}
                                className="hidden lg:inline-flex h-8 items-center gap-1 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 text-xs font-semibold text-[var(--text-secondary)] hover:border-[var(--accent-brand)]/45 hover:text-[var(--accent-brand-text)] transition-colors cursor-pointer"
                              >
                                <Columns2
                                  className="h-3.5 w-3.5"
                                  strokeWidth={1.75}
                                  absoluteStrokeWidth
                                  aria-hidden="true"
                                />
                                <span>Split</span>
                              </button>
                            )}
                          {active && (
                            <button
                              type="button"
                              disabled={closeDevinMutation.isPending}
                              onClick={() => closeDevinMutation.mutate(session.id)}
                              title={`Archive and close ${session.provider === "t3code" ? "T3 Code" : "Devin"} session`}
                              aria-label={`Close ${session.provider === "t3code" ? "T3 Code" : "Devin"} session ${session.title}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 transition cursor-pointer disabled:opacity-50"
                            >
                              <Archive
                                className="h-3.5 w-3.5"
                                strokeWidth={2}
                                absoluteStrokeWidth
                                aria-hidden="true"
                              />
                            </button>
                          )}
                        </div>
                      </div>

                      {session.lastMessage && (
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                          {session.lastMessage}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {session.pullRequests.map((pr) => {
                            const state = pr.prState.toLowerCase();
                            const isMerged = state === "merged";
                            return (
                              <a
                                key={pr.prUrl}
                                href={pr.prUrl}
                                target="_blank"
                                rel="noreferrer"
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold hover:underline ${
                                  isMerged
                                    ? "border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                                    : "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                }`}
                              >
                                {isMerged ? (
                                  <GitMerge
                                    className="h-3 w-3"
                                    strokeWidth={2}
                                    absoluteStrokeWidth
                                  />
                                ) : (
                                  <GitPullRequest
                                    className="h-3 w-3"
                                    strokeWidth={2}
                                    absoluteStrokeWidth
                                  />
                                )}
                                <span>PR ({state})</span>
                                <ExternalLink
                                  className="h-2.5 w-2.5 rtl:-scale-x-100"
                                  strokeWidth={2}
                                  absoluteStrokeWidth
                                />
                              </a>
                            );
                          })}
                          {session.taskId && (
                            <button
                              type="button"
                              onClick={() =>
                                void navigate({
                                  to: "/tasks",
                                  search: {
                                    taskId: session.taskId ?? undefined,
                                    tab: "devin",
                                    sessionId: session.id,
                                  },
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              View Linked Task
                            </button>
                          )}
                          {(session.linkedWorklogDates ?? []).includes(workdayTodayIso) ? (
                            <button
                              type="button"
                              disabled={
                                unlinkWorklogMutation.isPending &&
                                unlinkWorklogMutation.variables?.sessionId === session.id
                              }
                              onClick={() =>
                                unlinkWorklogMutation.mutate({
                                  sessionId: session.id,
                                  projectId: session.projectId ?? null,
                                })
                              }
                              title={`Unlink from ${workdayTodayIso} worklog`}
                              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 cursor-pointer"
                            >
                              <FileText
                                className="h-3 w-3"
                                strokeWidth={2}
                                absoluteStrokeWidth
                                aria-hidden="true"
                              />
                              <span>In Today&apos;s Log</span>
                              <Unlink
                                className="h-2.5 w-2.5 opacity-75"
                                strokeWidth={2}
                                absoluteStrokeWidth
                                aria-hidden="true"
                              />
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={
                                linkWorklogMutation.isPending &&
                                linkWorklogMutation.variables?.sessionId === session.id
                              }
                              onClick={() =>
                                linkWorklogMutation.mutate({
                                  sessionId: session.id,
                                  projectId: session.projectId ?? null,
                                })
                              }
                              title={`Link to ${workdayTodayIso} worklog so AI Draft summarizes this session`}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent-brand)]/45 hover:text-[var(--accent-brand-text)] disabled:opacity-50 cursor-pointer"
                            >
                              <Link2
                                className="h-3 w-3"
                                strokeWidth={2}
                                absoluteStrokeWidth
                                aria-hidden="true"
                              />
                              <span>Log Today</span>
                            </button>
                          )}
                        </div>

                        {session.url && (
                          <a
                            href={session.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-blue)] hover:underline"
                          >
                            Open in {session.provider === "t3code" ? "T3 Code" : "Devin"}
                            <ExternalLink
                              className="h-3 w-3 rtl:-scale-x-100"
                              strokeWidth={2}
                              absoluteStrokeWidth
                            />
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Right: Devin Bots & Scheduled Agent Runs */}
        <section
          aria-label="Devin bots and scheduled agent runs"
          className="flex flex-col gap-2.5 min-w-0 split-pane:@[860px]/agents:h-full split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:overflow-hidden"
        >
          <div className="shrink-0 flex min-h-7 items-center justify-between gap-2 pb-2 border-b border-[var(--border-default)]">
            <div className="mono-label">DEVIN BOTS ({filteredBots.length})</div>
            <button
              type="button"
              onClick={() => onSwitchTab("bots")}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
            >
              <span>Manage Bots</span>
              <ArrowRight
                className="h-3.5 w-3.5 rtl:-scale-x-100"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="space-y-5 column-scroll split-pane:@[860px]/agents:flex-1 split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:overflow-y-auto split-pane:@[860px]/agents:overscroll-contain split-pane:@[860px]/agents:scroll-py-2 split-pane:@[860px]/agents:-mx-1 split-pane:@[860px]/agents:px-1 split-pane:@[860px]/agents:pt-0.5 split-pane:@[860px]/agents:pb-16">
            {/* Connected Devin Bots */}
            {filteredBots.length === 0 ? (
              <MarbleCard variant="white" padding="md">
                <div className="py-4 text-center space-y-2">
                  <Bot
                    className="h-5 w-5 mx-auto text-[var(--text-muted)]"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    {devinBots.length === 0 ? "No Devin Bots connected" : "No matching Devin Bots"}
                  </div>
                  <p className="text-xs text-[var(--text-muted)] max-w-xs mx-auto leading-relaxed">
                    {devinBots.length === 0
                      ? "Connect a Holiday Bot or Outcome Bot to monitor child PRs and unblock Needs You alerts here."
                      : "Switch back to All to view connected bots for this workspace."}
                  </p>
                  {devinBots.length === 0 && (
                    <div className="pt-1">
                      <MarbleButton variant="outline" size="sm" onClick={() => onSwitchTab("bots")}>
                        Connect Devin Bot
                      </MarbleButton>
                    </div>
                  )}
                </div>
              </MarbleCard>
            ) : (
              <div className="space-y-2.5">
                {filteredBots.map((bot) => {
                  const isSyncingThis =
                    syncBotMutation.isPending && syncBotMutation.variables === bot.id;
                  return (
                    <div
                      key={bot.id}
                      className="rounded-[12px] border border-transparent bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)] transition-shadow space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusPill tone={botStatusTone(bot.status)}>
                              {formatBotStatusLabel(bot.status)}
                            </StatusPill>
                            {bot.needsYouCount > 0 && (
                              <StatusPill tone="amber" className="tabular-nums">
                                {bot.needsYouCount} NEEDS YOU
                              </StatusPill>
                            )}
                            {bot.projectName && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                                <span
                                  className="h-1.5 w-1.5 rounded-full shrink-0"
                                  style={{
                                    backgroundColor: bot.projectColor || "var(--accent-brand)",
                                  }}
                                  aria-hidden="true"
                                />
                                {bot.projectName}
                              </span>
                            )}
                          </div>
                          <h3 className="text-sm font-bold text-[var(--text-primary)] truncate">
                            {bot.name}
                          </h3>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onOpenBot(bot.id)}
                            className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--accent-brand-soft)] ps-2.5 pe-3 py-1.5 text-xs font-semibold text-[var(--accent-brand-text)] hover:brightness-95 transition cursor-pointer"
                          >
                            Open Cockpit
                          </button>
                          <button
                            type="button"
                            disabled={isSyncingThis}
                            onClick={() => syncBotMutation.mutate(bot.id)}
                            title={`Sync ${bot.name}`}
                            aria-label={`Sync ${bot.name}`}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3.5 w-3.5 ${isSyncingThis ? "animate-spin motion-reduce:animate-none" : ""}`}
                              strokeWidth={2}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                          </button>
                        </div>
                      </div>

                      {bot.outcomeGoal && (
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                          {bot.outcomeGoal}
                        </p>
                      )}

                      {bot.lastError && (
                        <p className="rounded-[8px] border border-amber-500/25 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-300">
                          {bot.lastError}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] font-mono tabular-nums">
                        <span>
                          {bot.activeChildrenCount} active · {bot.openPrCount} PRs
                        </span>
                        {bot.lastSyncedAt && (
                          <span>Synced {formatShortTime(bot.lastSyncedAt)}</span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Scheduled Agent Runs */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
                <div className="mono-label">SCHEDULED AGENT RUNS ({filteredAgentRuns.length})</div>
                <button
                  type="button"
                  onClick={() => onSwitchTab("schedules")}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                >
                  <span>Schedules</span>
                  <ArrowRight
                    className="h-3.5 w-3.5 rtl:-scale-x-100"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </button>
              </div>

              {filteredAgentRuns.length === 0 ? (
                <div className="rounded-[12px] border border-dashed border-[var(--border-default)] bg-[var(--surface-card)] px-4 py-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <CalendarClock
                      className="h-4 w-4 shrink-0 text-[var(--text-muted)]"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <span className="text-xs text-[var(--text-muted)] truncate">
                      No scheduled agent briefings yet.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSwitchTab("schedules")}
                    className="shrink-0 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    Set up →
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  {filteredAgentRuns.slice(0, 8).map((run) => (
                    <div
                      key={run.id}
                      className="rounded-[10px] border border-transparent bg-[var(--surface-card)] p-3 shadow-[var(--shadow-border)] space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Bot
                            className="h-3.5 w-3.5 text-[var(--accent-brand)]"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <StatusPill
                            tone={
                              run.status === "completed"
                                ? "mint"
                                : run.status === "failed"
                                  ? "amber"
                                  : "blue"
                            }
                          >
                            {run.status.toUpperCase()}
                          </StatusPill>
                          <span className="font-mono text-[11px] text-[var(--text-muted)]">
                            {run.trigger}
                          </span>
                        </div>
                        <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                          {formatShortTime(run.startedAt)}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                        {run.summary || run.error || "Agent run executed."}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
