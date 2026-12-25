import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DevinBotItem, DevinBotKind, ProjectSummary } from "@trackerdo/api-contract";
import { MarbleButton, StatusPill } from "@trackerdo/ui";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertTriangle,
  ArrowUpRight,
  Bot,
  GitBranch,
  GitPullRequest,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Sun,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { runApi } from "../../lib/api-client.js";
import { ConnectDevinBotDrawer } from "./ConnectDevinBotDrawer.js";
import { DevinBotCockpitDrawer } from "./DevinBotCockpitDrawer.js";

function botKindMeta(kind: DevinBotKind): { label: string; icon: typeof Sun } {
  switch (kind) {
    case "holiday_bot":
      return { label: "Holiday Bot", icon: Sun };
    case "outcome_bot":
      return { label: "Outcome Bot", icon: Sparkles };
    case "ci_bot":
      return { label: "CI & Review Bot", icon: GitBranch };
    case "custom_bot":
      return { label: "Custom Bot", icon: Bot };
  }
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

export interface DevinBotsTabProps {
  activeProjectId: string;
  projects: readonly ProjectSummary[];
  initialBotId?: string;
  onSelectBotId?: (botId: string | null) => void;
}

export function DevinBotsTab({
  activeProjectId,
  projects,
  initialBotId,
  onSelectBotId,
}: DevinBotsTabProps) {
  const queryClient = useQueryClient();
  const [connectOpen, setConnectOpen] = useState(false);
  const [presetKind, setPresetKind] = useState<DevinBotKind>("holiday_bot");
  const [editingBot, setEditingBot] = useState<DevinBotItem | null>(null);
  const [cockpitBotId, setCockpitBotId] = useState<string | null>(initialBotId ?? null);

  useEffect(() => {
    if (initialBotId) {
      setCockpitBotId(initialBotId);
    }
  }, [initialBotId]);

  const openCockpit = (id: string | null) => {
    setCockpitBotId(id);
    onSelectBotId?.(id);
  };

  const scopedProjectId =
    activeProjectId && activeProjectId !== "all" && activeProjectId !== "inbox"
      ? activeProjectId
      : undefined;

  const botsQuery = useQuery<readonly DevinBotItem[]>({
    queryKey: ["devin-bots", scopedProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.devinBots.list({
          query: scopedProjectId ? { projectId: scopedProjectId } : {},
        }),
      ),
    refetchInterval: 25_000,
  });

  const syncMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.devinBots.sync({ params: { id } })),
    onSuccess: (res) => {
      toast.success(
        `${res.bot.name}: synced ${res.syncedChildren} child runs · ${res.bot.needsYouCount} waiting`,
      );
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
      void queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to sync Devin Bot.");
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
    },
  });

  const togglePauseMutation = useMutation({
    mutationFn: (vars: { id: string; status: "active" | "paused" }) =>
      runApi((api) =>
        api.devinBots.update({
          params: { id: vars.id },
          payload: { status: vars.status },
        }),
      ),
    onSuccess: (updated) => {
      toast.success(
        updated.status === "paused" ? `Paused ${updated.name}` : `Resumed ${updated.name}`,
      );
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to update Bot status.");
    },
  });

  const bots = botsQuery.data ?? [];
  const totalNeedsYou = useMemo(() => bots.reduce((sum, b) => sum + b.needsYouCount, 0), [bots]);

  return (
    <>
      <div className="space-y-5">
        {/* Top Action Bar */}
        <div className="flex flex-col gap-3 rounded-[16px] border border-transparent bg-[var(--surface-card)] p-4 shadow-[var(--shadow-border)] @[640px]/agents:flex-row @[640px]/agents:items-center @[640px]/agents:justify-between @[640px]/agents:px-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                Project-Scoped Devin Bots
              </h2>
              {totalNeedsYou > 0 && (
                <StatusPill tone="amber" className="tabular-nums">
                  {totalNeedsYou} NEEDS YOU
                </StatusPill>
              )}
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              Each Bot stays bound to one Project Board and its own Devin account so personal and
              work credentials never cross.
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <MarbleButton
              variant="outline"
              size="sm"
              onClick={() => void botsQuery.refetch()}
              disabled={botsQuery.isFetching}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${botsQuery.isFetching ? "animate-spin" : ""}`}
                strokeWidth={1.75}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              Refresh
            </MarbleButton>
            <MarbleButton
              variant="primary"
              size="sm"
              onClick={() => {
                setEditingBot(null);
                setPresetKind("holiday_bot");
                setConnectOpen(true);
              }}
            >
              <Plus
                className="h-3.5 w-3.5"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              Connect Devin Bot
            </MarbleButton>
          </div>
        </div>

        {/* Load Error State */}
        {botsQuery.isError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-200"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle
                className="mt-0.5 h-4 w-4 shrink-0"
                strokeWidth={1.75}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              <span>Unable to load Devin Bots. Check your connection and try again.</span>
            </div>
            <MarbleButton variant="outline" size="sm" onClick={() => void botsQuery.refetch()}>
              Retry
            </MarbleButton>
          </div>
        )}

        {/* Empty State */}
        {!botsQuery.isLoading && !botsQuery.isError && bots.length === 0 && (
          <div className="rounded-[18px] border border-transparent bg-[var(--surface-card)] p-6 shadow-[var(--shadow-border)] sm:p-8">
            <div className="mx-auto max-w-xl text-center">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-[14px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]">
                <Sun
                  className="h-6 w-6"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              </div>
              <h3 className="mt-3 text-base font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                Connect a Devin Holiday Bot or Outcome Bot
              </h3>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                Track child PRs, unblock &ldquo;Needs You&rdquo; check-ins, and delegate Kanban
                tasks directly to a persistent Bot — isolated per Project Board.
              </p>
              <div className="mt-5 grid grid-cols-1 gap-3 text-start @[520px]/agents:grid-cols-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingBot(null);
                    setPresetKind("holiday_bot");
                    setConnectOpen(true);
                  }}
                  className="group cursor-pointer rounded-[14px] border border-transparent bg-[var(--surface-subtle)] p-4 shadow-[var(--shadow-border)] transition-shadow hover:shadow-[var(--shadow-border-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                >
                  <div className="flex items-center justify-between">
                    <Sun
                      className="h-4 w-4 text-[var(--accent-brand)]"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <ArrowUpRight
                      className="h-3.5 w-3.5 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 rtl:-scale-x-100"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  </div>
                  <div className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
                    Connect Holiday Bot
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Paste a Devin Holiday Bot URL or Session ID and monitor child runs and PRs.
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setEditingBot(null);
                    setPresetKind("outcome_bot");
                    setConnectOpen(true);
                  }}
                  className="group cursor-pointer rounded-[14px] border border-transparent bg-[var(--surface-subtle)] p-4 shadow-[var(--shadow-border)] transition-shadow hover:shadow-[var(--shadow-border-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                >
                  <div className="flex items-center justify-between">
                    <Sparkles
                      className="h-4 w-4 text-[var(--accent-blue)]"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <ArrowUpRight
                      className="h-3.5 w-3.5 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 rtl:-scale-x-100"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  </div>
                  <div className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
                    Connect Outcome or CI Bot
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    Wire a persistent Bot via Devin API, Slack Bridge, or custom Webhook.
                  </div>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Bot Cards Grid */}
        {bots.length > 0 && (
          <div className="grid grid-cols-1 gap-4 @[780px]/agents:grid-cols-2">
            {bots.map((bot) => {
              const kindInfo = botKindMeta(bot.kind);
              const KindIcon = kindInfo.icon;
              const isSyncingThis = syncMutation.isPending && syncMutation.variables === bot.id;
              return (
                <div
                  key={bot.id}
                  className="flex flex-col justify-between rounded-[16px] border border-transparent bg-[var(--surface-card)] p-4 shadow-[var(--shadow-border)] transition-shadow hover:shadow-[var(--shadow-border-hover)] sm:p-5"
                >
                  <div className="min-w-0">
                    {/* Card Top Row */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]">
                          <KindIcon
                            className="h-5 w-5"
                            strokeWidth={1.75}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="truncate text-[14.5px] font-semibold text-[var(--text-primary)]">
                              {bot.name}
                            </h3>
                            <StatusPill tone={botStatusTone(bot.status)}>
                              {formatBotStatusLabel(bot.status)}
                            </StatusPill>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{
                                  backgroundColor: bot.projectColor || "var(--accent-brand)",
                                }}
                                aria-hidden="true"
                              />
                              {bot.projectName || "Board"}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1">
                              <ShieldCheck
                                className="h-3 w-3 shrink-0 text-[var(--accent-brand)]"
                                strokeWidth={1.75}
                                absoluteStrokeWidth
                                aria-hidden="true"
                              />
                              {bot.integrationDisplayName || "Board Devin"}
                            </span>
                          </div>
                        </div>
                      </div>

                      <span className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
                        {kindInfo.label}
                      </span>
                    </div>

                    {/* Outcome Goal */}
                    {bot.outcomeGoal && (
                      <p className="mt-3 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                        {bot.outcomeGoal}
                      </p>
                    )}

                    {/* Connection / Sync Error Banner */}
                    {bot.lastError && (
                      <div
                        role="alert"
                        className="mt-3 flex items-start justify-between gap-2.5 rounded-[10px] border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11.5px] leading-relaxed text-amber-800 dark:text-amber-200"
                      >
                        <div className="flex min-w-0 items-start gap-1.5">
                          <AlertTriangle
                            className="mt-0.5 h-3.5 w-3.5 shrink-0"
                            strokeWidth={1.75}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span className="min-w-0 break-words">{bot.lastError}</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingBot(bot);
                            setConnectOpen(true);
                          }}
                          className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 font-semibold underline underline-offset-2 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                        >
                          Fix
                        </button>
                      </div>
                    )}

                    {/* Metrics Row (concentric inner radius 10px inside 16px card) */}
                    <div className="mt-3.5 grid grid-cols-3 gap-2">
                      <div
                        className={`rounded-[10px] border px-3 py-2 ${
                          bot.needsYouCount > 0
                            ? "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                            : "border-transparent bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                        }`}
                      >
                        <div className="flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] opacity-80">
                          {bot.needsYouCount > 0 && (
                            <AlertTriangle
                              className="h-2.5 w-2.5 shrink-0"
                              strokeWidth={2}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                          )}
                          <span>Needs You</span>
                        </div>
                        <div className="mt-0.5 text-[15px] font-bold tabular-nums">
                          {bot.needsYouCount}
                        </div>
                      </div>

                      <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] px-3 py-2 text-[var(--text-primary)]">
                        <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
                          Active Runs
                        </div>
                        <div className="mt-0.5 text-[15px] font-bold tabular-nums">
                          {bot.activeChildrenCount}
                        </div>
                      </div>

                      <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] px-3 py-2 text-[var(--text-primary)]">
                        <div className="flex items-center gap-1 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
                          <GitPullRequest
                            className="h-2.5 w-2.5 shrink-0 text-[var(--accent-blue)]"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span>PRs</span>
                        </div>
                        <div className="mt-0.5 text-[15px] font-bold tabular-nums">
                          {bot.openPrCount ?? 0}
                          <span className="ms-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                            +{bot.mergedPrCount ?? 0}m
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Card Footer Actions */}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                    <div className="flex items-center gap-1.5">
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() => syncMutation.mutate(bot.id)}
                        disabled={isSyncingThis}
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${isSyncingThis ? "animate-spin" : ""}`}
                          strokeWidth={1.75}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                        {isSyncingThis ? "Syncing…" : "Sync"}
                      </MarbleButton>
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          togglePauseMutation.mutate({
                            id: bot.id,
                            status: bot.status === "paused" ? "active" : "paused",
                          })
                        }
                        disabled={togglePauseMutation.isPending}
                      >
                        {bot.status === "paused" ? (
                          <>
                            <Play
                              className="h-3 w-3 translate-x-[1px]"
                              strokeWidth={1.75}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                            Resume
                          </>
                        ) : (
                          <>
                            <Pause
                              className="h-3 w-3"
                              strokeWidth={1.75}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                            Pause
                          </>
                        )}
                      </MarbleButton>
                    </div>
                    <MarbleButton variant="primary" size="sm" onClick={() => openCockpit(bot.id)}>
                      Open Cockpit
                      <ArrowUpRight
                        className="h-3.5 w-3.5 rtl:-scale-x-100"
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                    </MarbleButton>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Connect / Edit Drawer */}
      <ConnectDevinBotDrawer
        open={connectOpen}
        onClose={() => {
          setConnectOpen(false);
          setEditingBot(null);
        }}
        projects={projects}
        defaultProjectId={scopedProjectId}
        presetKind={presetKind}
        editingBot={editingBot}
        onSaved={(saved) => openCockpit(saved.id)}
      />

      {/* Cockpit Drawer */}
      <DevinBotCockpitDrawer
        botId={cockpitBotId}
        onClose={() => openCockpit(null)}
        onEdit={(bot) => {
          openCockpit(null);
          setEditingBot(bot);
          setConnectOpen(true);
        }}
      />
    </>
  );
}
