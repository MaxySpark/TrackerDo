import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { LiveActivitySummary } from "@trackerdo/api-contract";
import { StatusPill } from "@trackerdo/ui";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover";
import { toast } from "@ui-sdk/react/toast";
import { Activity, AlertCircle, ArrowRight, Bot, Cpu, History, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { runApi } from "../../lib/api-client.js";
import { formatDevinStatus } from "../DevinSessionPanel.js";
import {
  getAgentActivityCounts,
  isActiveDevinStatus,
  isSilentBackgroundSyncJob,
  isUnresolvedFailedJob,
  isWaitingDevinStatus,
  SyncActivityDrawer,
  subscribeOpenSyncActivityDrawer,
} from "./SyncActivityDrawer.js";

function formatElapsed(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ${min % 60}m`;
  return `${Math.floor(hr / 24)}d`;
}

export function useLiveActivityQuery(projectId?: string) {
  return useQuery<LiveActivitySummary>({
    queryKey: ["agents", "activity", projectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.agents.liveActivity({
          query: projectId ? { limit: "25", projectId } : { limit: "25" },
        }),
      ),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data && (data.runningCount > 0 || data.waitingCount > 0)) {
        return 5_000;
      }
      return 30_000;
    },
  });
}

export function LiveActivityPill() {
  const navigate = useNavigate();
  const activityQuery = useLiveActivityQuery();
  const data = activityQuery.data;
  const [syncDrawerOpen, setSyncDrawerOpen] = useState(false);

  useEffect(() => subscribeOpenSyncActivityDrawer(() => setSyncDrawerOpen(true)), []);

  const counts = getAgentActivityCounts(data);
  const botsNeedingYou = (data?.devinBots ?? []).filter((b) => b.needsYouCount > 0);
  const activeDevin = (data?.devinSessions ?? []).filter((s) => isActiveDevinStatus(s.status));
  const runningAgentRuns = (data?.recentAgentRuns ?? []).filter((r) => r.status === "running");
  const recentDevin = (data?.devinSessions ?? [])
    .filter((s) => !isActiveDevinStatus(s.status))
    .slice(0, 4);
  const allJobs = data?.jobs ?? [];
  const runningSyncJobs = allJobs.filter((j) => j.status === "queued" || j.status === "running");
  const failedSyncJobs = allJobs.filter((j) => isUnresolvedFailedJob(j, allJobs));

  // Notify via toast only on high-signal transitions (agent completions/waits or failures, never silent cron syncs)
  const hydratedRef = useRef(false);
  const prevJobsRef = useRef<Map<string, string>>(new Map());
  const prevDevinRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (!data) return;

    const nextJobs = new Map<string, string>();
    for (const job of data.jobs) {
      nextJobs.set(job.id, job.status);
    }
    const nextDevin = new Map<string, string>();
    for (const sess of data.devinSessions) {
      nextDevin.set(sess.id, sess.status.toLowerCase());
    }

    if (hydratedRef.current) {
      for (const job of data.jobs) {
        const prev = prevJobsRef.current.get(job.id);
        const wasActive = prev === "queued" || prev === "running" || prev === "waiting";
        if (!wasActive) continue;
        if (job.status === "failed") {
          toast.error(`Sync failed: ${job.title}`);
        } else if (job.status === "completed" && !isSilentBackgroundSyncJob(job)) {
          toast.success(`Completed: ${job.title}`);
        }
      }

      for (const sess of data.devinSessions) {
        const prev = prevDevinRef.current.get(sess.id);
        const curr = sess.status.toLowerCase();
        if (prev && prev !== curr) {
          if (isWaitingDevinStatus(curr) && !isWaitingDevinStatus(prev)) {
            toast.info(`Devin is waiting for you: ${sess.title}`);
          } else if ((curr === "finished" || curr === "completed") && isActiveDevinStatus(prev)) {
            toast.success(`Devin finished: ${sess.title}`);
          } else if ((curr === "error" || curr === "failed") && isActiveDevinStatus(prev)) {
            toast.error(`Devin error: ${sess.title}`);
          }
        }
      }
    }

    hydratedRef.current = true;
    prevJobsRef.current = nextJobs;
    prevDevinRef.current = nextDevin;
  }, [data]);

  const isRunning = counts.agentRunningCount > 0;
  const isWaiting = !isRunning && counts.agentWaitingCount > 0;
  const hasFailedSync = counts.totalAgentActive === 0 && counts.failedSyncCount > 0;
  const badgeText = counts.totalAgentActive > 9 ? "9+" : String(counts.totalAgentActive);

  const triggerTone = isRunning
    ? "border-[var(--accent-blue)]/35 bg-[var(--accent-blue)]/12 text-[var(--accent-blue)] hover:bg-[var(--accent-blue)]/18"
    : isWaiting
      ? "border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] hover:brightness-95"
      : "border-[var(--border-default)] bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--text-primary)]";

  const triggerLabel = isRunning
    ? `${counts.agentRunningCount} agent ${counts.agentRunningCount === 1 ? "run" : "runs"} active`
    : isWaiting
      ? `${counts.agentWaitingCount} agent ${counts.agentWaitingCount === 1 ? "item" : "items"} waiting for reply`
      : hasFailedSync
        ? `Agent activity (${counts.failedSyncCount} sync failed)`
        : "Agent activity (idle)";

  return (
    <>
      <Popover>
        <PopoverTrigger
          aria-label={triggerLabel}
          title={triggerLabel}
          data-agent-action="open-live-runs-popover"
          className={`relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-95 cursor-pointer [-webkit-tap-highlight-color:transparent] ${triggerTone}`}
        >
          <Bot
            className={`size-4 shrink-0 ${isRunning ? "animate-pulse motion-reduce:animate-none" : ""}`}
            strokeWidth={1.85}
            absoluteStrokeWidth
            aria-hidden="true"
          />

          {counts.totalAgentActive > 0 ? (
            <span
              aria-hidden="true"
              className={`absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold leading-none text-white tabular-nums ring-2 ring-[var(--surface-header)] ${
                isRunning ? "bg-[var(--accent-blue)]" : "bg-[var(--accent-brand)]"
              }`}
            >
              {isRunning && (
                <span className="absolute inset-0 rounded-full bg-[var(--accent-blue)] opacity-60 animate-ping motion-reduce:animate-none" />
              )}
              <span className="relative">{badgeText}</span>
            </span>
          ) : hasFailedSync ? (
            <span
              aria-hidden="true"
              className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full bg-amber-500 ring-2 ring-[var(--surface-header)]"
            />
          ) : null}
        </PopoverTrigger>

        {/* Concentric: 8px inner items + 12px padding = 20px cap -> 14px popover shell */}
        <PopoverContent
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 w-[min(368px,calc(100vw-24px))] rounded-[14px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-3 overscroll-contain origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:translate-y-1 data-ending-style:scale-[0.98] motion-reduce:transition-none"
        >
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] ${
                    isRunning
                      ? "bg-[var(--accent-blue)]/14 text-[var(--accent-blue)]"
                      : "bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]"
                  }`}
                >
                  <Activity
                    className="h-3.5 w-3.5"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </span>
                <div className="min-w-0">
                  <PopoverTitle className="text-[13px] font-bold text-[var(--text-primary)] leading-tight">
                    {counts.totalAgentActive > 0 ? "Active Agents" : "Agent Activity"}
                  </PopoverTitle>
                  <PopoverDescription className="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5 tabular-nums">
                    {counts.totalAgentActive > 0
                      ? `${counts.agentRunningCount} running · ${counts.agentWaitingCount} waiting for reply`
                      : "All agents idle"}
                  </PopoverDescription>
                </div>
              </div>
              <PopoverClose
                aria-label="Close agent activity"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
              >
                <X
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              </PopoverClose>
            </div>

            <div className="max-h-72 overflow-y-auto overscroll-contain column-scroll space-y-1.5 px-0.5 py-0.5 -mx-0.5">
              {counts.totalAgentActive > 0 ? (
                <>
                  {botsNeedingYou.map((bot) => (
                    <PopoverClose
                      key={bot.id}
                      onClick={() =>
                        void navigate({
                          to: "/agents",
                          search: { tab: "bots", botId: bot.id },
                        })
                      }
                      className="w-full text-left flex items-start gap-2.5 rounded-[8px] border border-amber-500/25 bg-amber-500/10 p-2.5 hover:bg-amber-500/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
                    >
                      <Bot
                        className="h-3.5 w-3.5 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                            {bot.name}
                          </span>
                          <StatusPill tone="amber">{bot.needsYouCount} NEEDS YOU</StatusPill>
                        </div>
                        <p className="truncate text-[11px] text-amber-800 dark:text-amber-300">
                          {bot.projectName || "Board"} · Open Bot Cockpit to unblock
                        </p>
                      </div>
                    </PopoverClose>
                  ))}

                  {activeDevin.map((session) => {
                    const info = formatDevinStatus(session.status);
                    return (
                      <PopoverClose
                        key={session.id}
                        onClick={() =>
                          void navigate({
                            to: "/agents",
                            search: { tab: "live", sessionId: session.id },
                          })
                        }
                        className="w-full text-left flex items-start gap-2.5 rounded-[8px] border border-transparent bg-[var(--surface-subtle)] p-2.5 shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-shadow cursor-pointer"
                      >
                        <Cpu
                          className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--accent-brand)]"
                          strokeWidth={2}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                              {session.title}
                            </span>
                            <StatusPill tone={info.tone}>
                              {info.shortLabel.toUpperCase()}
                            </StatusPill>
                          </div>
                          {session.lastMessage && (
                            <p className="truncate text-[11px] text-[var(--text-secondary)]">
                              {session.lastMessage}
                            </p>
                          )}
                        </div>
                      </PopoverClose>
                    );
                  })}

                  {runningAgentRuns.map((run) => (
                    <PopoverClose
                      key={run.id}
                      onClick={() => void navigate({ to: "/agents", search: { tab: "schedules" } })}
                      className="w-full text-left flex items-start gap-2.5 rounded-[8px] border border-transparent bg-[var(--surface-subtle)] p-2.5 shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-shadow cursor-pointer"
                    >
                      <Bot
                        className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--accent-blue)]"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                            Scheduled agent run
                          </span>
                          <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                            {formatElapsed(run.startedAt)}
                          </span>
                        </div>
                        <p className="truncate text-[11px] text-[var(--text-secondary)]">
                          {run.summary || "Running briefing…"}
                        </p>
                      </div>
                    </PopoverClose>
                  ))}
                </>
              ) : recentDevin.length > 0 ? (
                <>
                  <div className="mono-label px-0.5">RECENT DEVIN SESSIONS</div>
                  {recentDevin.map((session) => {
                    const info = formatDevinStatus(session.status);
                    return (
                      <PopoverClose
                        key={session.id}
                        onClick={() =>
                          void navigate({
                            to: "/agents",
                            search: { tab: "live", sessionId: session.id },
                          })
                        }
                        className="w-full text-left flex items-start gap-2.5 rounded-[8px] border border-transparent bg-[var(--surface-subtle)] p-2.5 shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-shadow cursor-pointer"
                      >
                        <Cpu
                          className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[var(--text-muted)]"
                          strokeWidth={1.75}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                              {session.title}
                            </span>
                            <StatusPill tone={info.tone}>
                              {info.shortLabel.toUpperCase()}
                            </StatusPill>
                          </div>
                          <p className="truncate text-[11px] text-[var(--text-muted)] tabular-nums">
                            {formatElapsed(session.updatedAt)} ago
                            {session.repos[0] ? ` · ${session.repos[0]}` : ""}
                          </p>
                        </div>
                      </PopoverClose>
                    );
                  })}
                </>
              ) : (
                <div className="rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3.5 py-4 text-center space-y-1">
                  <p className="text-xs font-semibold text-[var(--text-primary)]">
                    No recent agent runs
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Launch a Devin session, connect a Bot, or run a scheduled briefing to track it
                    here.
                  </p>
                </div>
              )}
            </div>

            {/* Quiet 1-line Sync Status Strip (only shown when syncing or when a sync failed) */}
            {(runningSyncJobs.length > 0 || failedSyncJobs.length > 0) && (
              <PopoverClose
                onClick={() => setSyncDrawerOpen(true)}
                className={`w-full flex items-center justify-between gap-2 rounded-[8px] border px-2.5 py-1.5 text-[11px] font-medium transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] ${
                  failedSyncJobs.length > 0
                    ? "border-amber-500/25 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/15"
                    : "border-[var(--accent-blue)]/25 bg-[var(--accent-blue-soft)] text-[var(--accent-blue)] hover:brightness-95"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  {failedSyncJobs.length > 0 ? (
                    <AlertCircle
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  ) : (
                    <RefreshCw
                      className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate">
                    {failedSyncJobs.length > 0
                      ? `${failedSyncJobs.length} background ${failedSyncJobs.length === 1 ? "sync" : "syncs"} failed`
                      : `Syncing: ${runningSyncJobs[0]?.title ?? "sources"}…`}
                  </span>
                </span>
                <span className="shrink-0 font-semibold underline underline-offset-2">
                  {failedSyncJobs.length > 0 ? "Review" : "Log"}
                </span>
              </PopoverClose>
            )}

            <div className="pt-1 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
              <PopoverClose
                onClick={() => void navigate({ to: "/agents", search: { tab: "live" } })}
                className="flex-1 inline-flex items-center justify-between rounded-[8px] bg-[var(--accent-brand-soft)] ps-2.5 pe-2.5 py-2 text-xs font-semibold text-[var(--accent-brand-text)] hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Bot
                    className="h-3.5 w-3.5"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  Open Agents
                </span>
                <ArrowRight
                  className="h-3.5 w-3.5 rtl:-scale-x-100"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              </PopoverClose>

              <PopoverClose
                onClick={() => setSyncDrawerOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2.5 pe-2.5 py-2 text-xs font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer shrink-0"
              >
                <History
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>Sync log</span>
              </PopoverClose>
            </div>
          </div>
        </PopoverContent>
      </Popover>

      <SyncActivityDrawer
        open={syncDrawerOpen}
        onOpenChange={setSyncDrawerOpen}
        activity={data}
        isFetching={activityQuery.isFetching}
        onRefresh={() => void activityQuery.refetch()}
      />
    </>
  );
}
