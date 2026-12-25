import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type {
  DevinPlaybookItem,
  DevinRunMode,
  DevinSessionItem,
  IntegrationConnection,
} from "@trackerdo/api-contract";
import { ActionSpinner, EmptyStateCard, MarbleButton, MarbleCard, StatusPill } from "@trackerdo/ui";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import {
  Archive,
  BookOpen,
  Columns2,
  Cpu,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { runApi } from "../../lib/api-client.js";
import {
  clearDevinLauncherDraft,
  readDevinLauncherDraft,
  writeDevinLauncherDraft,
} from "../../lib/draft-storage.js";
import { useProjectScope } from "../../lib/project-scope.js";
import { DevinRepoPicker } from "../DevinRepoPicker.js";
import { formatDevinStatus } from "../DevinSessionPanel.js";

const FIELD_INPUT =
  "w-full h-10 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20";

function isActiveStatus(status: string): boolean {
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

export interface DevinPlaybooksTabProps {
  devinConnected: boolean;
  devinIntegrations?: readonly IntegrationConnection[];
  selectedIntegrationId?: string;
  onSelectIntegrationId?: (id: string) => void;
  sessions: readonly DevinSessionItem[];
  onOpenSession: (session: DevinSessionItem) => void;
  onOpenSecondSession?: (session: DevinSessionItem) => void;
  openChatSessionIds?: readonly string[];
}

export function DevinPlaybooksTab({
  devinConnected,
  devinIntegrations = [],
  selectedIntegrationId = "",
  onSelectIntegrationId,
  sessions,
  onOpenSession,
  onOpenSecondSession,
  openChatSessionIds = [],
}: DevinPlaybooksTabProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { activeProject } = useProjectScope();
  const scopeKey = activeProject?.id ?? "all";
  const initialDraft = readDevinLauncherDraft(scopeKey);

  const [sessionFilter, setSessionFilter] = useState<"all" | "running" | "waiting" | "done">("all");
  const [showLauncher, setShowLauncher] = useState(false);
  const [launchTitle, setLaunchTitle] = useState(initialDraft?.title ?? "");
  const [launchPrompt, setLaunchPrompt] = useState(initialDraft?.prompt ?? "");
  const [launchRepos, setLaunchRepos] = useState<string[]>(initialDraft?.repos ?? []);
  const [launchPlaybookId, setLaunchPlaybookId] = useState(initialDraft?.playbookId ?? "");
  const [launchMode, setLaunchMode] = useState<DevinRunMode>(initialDraft?.mode ?? "normal");
  const [launchBypassApproval, setLaunchBypassApproval] = useState(
    initialDraft?.bypassApproval ?? false,
  );
  const [hasLauncherDraft, setHasLauncherDraft] = useState(Boolean(initialDraft));

  const [showPlaybookForm, setShowPlaybookForm] = useState(false);
  const [pbTitle, setPbTitle] = useState("");
  const [pbMacro, setPbMacro] = useState("");
  const [pbBody, setPbBody] = useState("");

  const devinQuery = {
    ...(activeProject ? { projectId: activeProject.id } : {}),
    ...(selectedIntegrationId ? { integrationId: selectedIntegrationId } : {}),
  };

  useEffect(() => {
    const draft = readDevinLauncherDraft(scopeKey);
    if (draft) {
      setLaunchTitle(draft.title);
      setLaunchPrompt(draft.prompt);
      setLaunchRepos(draft.repos);
      setLaunchPlaybookId(draft.playbookId);
      setLaunchMode(draft.mode);
      setLaunchBypassApproval(draft.bypassApproval);
      setHasLauncherDraft(true);
    } else {
      setLaunchTitle("");
      setLaunchPrompt("");
      setLaunchRepos([]);
      setLaunchPlaybookId("");
      setLaunchMode("normal");
      setLaunchBypassApproval(false);
      setHasLauncherDraft(false);
    }
  }, [scopeKey]);

  const persistLauncherDraft = (
    patch: Partial<{
      title: string;
      prompt: string;
      repos: string[];
      playbookId: string;
      mode: DevinRunMode;
      bypassApproval: boolean;
    }>,
  ) => {
    const next = {
      title: patch.title ?? launchTitle,
      prompt: patch.prompt ?? launchPrompt,
      repos: patch.repos ?? launchRepos,
      playbookId: patch.playbookId ?? launchPlaybookId,
      mode: patch.mode ?? launchMode,
      bypassApproval: patch.bypassApproval ?? launchBypassApproval,
    };
    writeDevinLauncherDraft(scopeKey, next);
    setHasLauncherDraft(
      Boolean(next.title || next.prompt || next.repos.length > 0 || next.playbookId),
    );
  };

  const playbooksQuery = useQuery({
    queryKey: ["devin", "playbooks", activeProject?.id ?? "all", selectedIntegrationId || "auto"],
    queryFn: () => runApi((api) => api.devin.listPlaybooks({ query: devinQuery })),
    enabled: devinConnected,
  });

  const syncOrgMutation = useMutation({
    mutationFn: () => runApi((api) => api.devin.syncOrgSessions({ query: devinQuery })),
    onSuccess: async (res) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
      ]);
      toast.success(
        `Synced ${res.totalRemote} Devin session${res.totalRemote === 1 ? "" : "s"} (${res.imported} imported, ${res.updated} updated)`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to sync org sessions");
    },
  });

  const launchSessionMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.devin.createSession({
          payload: {
            projectId: activeProject?.id,
            integrationId: selectedIntegrationId || undefined,
            title: launchTitle.trim() || undefined,
            prompt: launchPrompt.trim(),
            repos: launchRepos.map((r) => r.trim()).filter(Boolean),
            playbookId: launchPlaybookId.trim() || undefined,
            devinMode: launchMode,
            bypassApproval: launchBypassApproval,
          },
        }),
      ),
    onSuccess: async (created) => {
      clearDevinLauncherDraft(scopeKey);
      setHasLauncherDraft(false);
      setShowLauncher(false);
      setLaunchTitle("");
      setLaunchPrompt("");
      setLaunchRepos([]);
      setLaunchPlaybookId("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
      ]);
      toast.success(`Devin started "${created.title}"`);
      onOpenSession(created);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not launch Devin session");
    },
  });

  const closeSessionMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.devin.closeSession({ params: { id } })),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
      ]);
      toast.success("Devin session closed");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not close Devin session");
    },
  });

  const createPlaybookMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.devin.createPlaybook({
          query: devinQuery,
          payload: {
            title: pbTitle.trim(),
            body: pbBody.trim(),
            macro: pbMacro.trim() || undefined,
          },
        }),
      ),
    onSuccess: async (created) => {
      setShowPlaybookForm(false);
      setPbTitle("");
      setPbMacro("");
      setPbBody("");
      await queryClient.invalidateQueries({ queryKey: ["devin", "playbooks"] });
      toast.success(`Created Devin playbook "${created.title}"`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not create playbook");
    },
  });

  const playbooks = playbooksQuery.data?.items ?? [];
  const activeAccountName =
    playbooksQuery.data?.integrationDisplayName ||
    devinIntegrations.find((i) => i.id === selectedIntegrationId)?.displayName ||
    null;
  const activeApiVersion = playbooksQuery.data?.version ?? null;
  const isSkillsOnlyOrg = Boolean(
    playbooksQuery.data &&
      !playbooksQuery.data.available &&
      /uses?\s+skills|skills\s+only/i.test(playbooksQuery.data.reason ?? ""),
  );

  const filteredSessions = useMemo(() => {
    return sessions.filter((s) => {
      const st = s.status.toLowerCase();
      if (sessionFilter === "running")
        return isActiveStatus(st) && st !== "blocked" && st !== "waiting";
      if (sessionFilter === "waiting") return st === "blocked" || st === "waiting";
      if (sessionFilter === "done") return !isActiveStatus(st);
      return true;
    });
  }, [sessions, sessionFilter]);

  const handleUsePlaybook = (pb: DevinPlaybookItem) => {
    const nextTitle = `Run ${pb.title}`;
    const nextPrompt = launchPrompt.trim()
      ? launchPrompt
      : pb.macro
        ? `Follow playbook ${pb.macro} (${pb.title}). `
        : `Execute the "${pb.title}" playbook on the target repository.`;
    setLaunchPlaybookId(pb.playbookId);
    setLaunchTitle(nextTitle);
    setLaunchPrompt(nextPrompt);
    persistLauncherDraft({
      playbookId: pb.playbookId,
      title: nextTitle,
      prompt: nextPrompt,
    });
    setShowLauncher(true);
  };

  const handleLaunchSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!launchPrompt.trim()) return;
    launchSessionMutation.mutate();
  };

  const handlePlaybookSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!pbTitle.trim() || !pbBody.trim()) return;
    createPlaybookMutation.mutate();
  };

  if (!devinConnected) {
    return (
      <EmptyStateCard
        icon={<Cpu className="h-5 w-5" strokeWidth={1.75} absoluteStrokeWidth />}
        title="Connect Devin to run sessions & Playbook bots"
        description="Add your Devin v3 Organization API key (cog_...) or v1 key in Integrations to stream live Devin sessions, import org sessions, and launch reusable Playbooks."
        primaryAction={
          <MarbleButton variant="primary" onClick={() => void navigate({ to: "/integrations" })}>
            Connect Devin in Integrations
          </MarbleButton>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4 split-pane:flex-1 split-pane:min-h-0 column-scroll split-pane:overflow-y-auto split-pane:overscroll-contain split-pane:scroll-py-2 split-pane:-mx-1 split-pane:px-1 split-pane:pt-0.5 split-pane:pb-10 split-pane:@[860px]/agents:overflow-hidden split-pane:@[860px]/agents:mx-0 split-pane:@[860px]/agents:px-0 split-pane:@[860px]/agents:pt-0 split-pane:@[860px]/agents:pb-0">
      {/* Top Action Strip */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex max-w-full flex-nowrap overflow-x-auto no-scrollbar items-center gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
          {(
            [
              { id: "all", label: `All (${sessions.length})` },
              {
                id: "running",
                label: `Running (${sessions.filter((s) => isActiveStatus(s.status) && !["blocked", "waiting"].includes(s.status.toLowerCase())).length})`,
              },
              {
                id: "waiting",
                label: `Waiting (${sessions.filter((s) => ["blocked", "waiting"].includes(s.status.toLowerCase())).length})`,
              },
              {
                id: "done",
                label: `Done (${sessions.filter((s) => !isActiveStatus(s.status)).length})`,
              },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setSessionFilter(f.id)}
              className={`rounded-[6px] px-2.5 py-1.5 text-xs font-semibold tabular-nums transition-all cursor-pointer ${
                sessionFilter === f.id
                  ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {devinIntegrations.length > 1 && onSelectIntegrationId ? (
            <label className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] ps-2.5 pe-2 py-1 text-xs text-[var(--text-secondary)]">
              <ShieldCheck
                className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand)]"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              <span className="sr-only">Active Devin account</span>
              <select
                aria-label="Active Devin account"
                value={selectedIntegrationId}
                onChange={(e) => onSelectIntegrationId(e.target.value)}
                className="bg-transparent text-xs font-semibold text-[var(--text-primary)] focus:outline-none cursor-pointer max-w-[200px] truncate"
              >
                <option value="">
                  Auto ({activeAccountName || "Board default"}
                  {activeApiVersion ? ` · ${activeApiVersion}` : ""})
                </option>
                {devinIntegrations.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.displayName || `Devin (${i.id.slice(0, 6)})`}
                  </option>
                ))}
              </select>
            </label>
          ) : activeAccountName ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)]">
              <ShieldCheck
                className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand)]"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              <span className="truncate max-w-[180px]">{activeAccountName}</span>
              {activeApiVersion && (
                <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.25 font-mono text-[10px] font-semibold uppercase text-[var(--text-muted)]">
                  {activeApiVersion}
                </span>
              )}
            </span>
          ) : null}
          <MarbleButton
            variant="outline"
            size="sm"
            data-agent-action="devin-import-org-sessions"
            disabled={syncOrgMutation.isPending}
            onClick={() => syncOrgMutation.mutate()}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncOrgMutation.isPending ? "animate-spin" : ""}`}
              strokeWidth={2}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            {syncOrgMutation.isPending ? "Importing…" : "Import Org Sessions"}
          </MarbleButton>
          <MarbleButton
            variant="primary"
            size="sm"
            data-agent-action="devin-toggle-launcher"
            onClick={() => setShowLauncher((v) => !v)}
          >
            <Play
              className="h-3.5 w-3.5 translate-x-[1px]"
              strokeWidth={2}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            {showLauncher ? "Close Launcher" : "Launch Devin Bot"}
          </MarbleButton>
        </div>
      </div>

      {/* Launch New Devin Session / Playbook Bot Form */}
      {showLauncher && (
        <MarbleCard
          variant="white"
          padding="md"
          className="shrink-0 column-scroll split-pane:max-h-[42dvh] split-pane:overflow-y-auto split-pane:overscroll-contain"
        >
          <form onSubmit={handleLaunchSubmit} className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles
                  className="h-4 w-4 text-[var(--accent-brand)]"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <h2 className="text-sm font-bold text-[var(--text-primary)]">
                  Launch Devin Session or Playbook Bot
                </h2>
              </div>
              <div className="flex items-center gap-2">
                {hasLauncherDraft && (
                  <span className="rounded-full border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-brand-text)]">
                    Draft saved
                  </span>
                )}
                {playbooksQuery.data?.version && (
                  <StatusPill tone="violet">
                    API {playbooksQuery.data.version.toUpperCase()}
                  </StatusPill>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 @[660px]/agents:grid-cols-3 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="devin-launch-title"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  Session Title (optional)
                </label>
                <Input
                  id="devin-launch-title"
                  type="text"
                  placeholder="Fix CI on auth-service"
                  value={launchTitle}
                  onValueChange={(next) => {
                    setLaunchTitle(next);
                    persistLauncherDraft({ title: next });
                  }}
                  className={FIELD_INPUT}
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="devin-launch-playbook"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  Playbook (optional)
                </label>
                <select
                  id="devin-launch-playbook"
                  value={launchPlaybookId}
                  onChange={(e) => {
                    setLaunchPlaybookId(e.target.value);
                    persistLauncherDraft({ playbookId: e.target.value });
                  }}
                  className={FIELD_INPUT}
                >
                  <option value="">No playbook (freeform prompt)</option>
                  {playbooks.map((pb) => (
                    <option key={pb.playbookId} value={pb.playbookId}>
                      {pb.macro ? `${pb.macro} — ` : ""}
                      {pb.title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="devin-launch-mode"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  Devin Mode (v3)
                </label>
                <select
                  id="devin-launch-mode"
                  value={launchMode}
                  onChange={(e) => {
                    const next = e.target.value as DevinRunMode;
                    setLaunchMode(next);
                    persistLauncherDraft({ mode: next });
                  }}
                  className={FIELD_INPUT}
                >
                  <option value="normal">Normal (full engineering)</option>
                  <option value="fast">Fast (quicker turnaround)</option>
                  <option value="lite">Lite (lightweight fixes)</option>
                </select>
              </div>
            </div>

            <DevinRepoPicker
              id="devin-launch-repos"
              label="Repositories (optional)"
              value={launchRepos}
              onChange={(nextRepos) => {
                setLaunchRepos(nextRepos);
                persistLauncherDraft({ repos: nextRepos });
              }}
              projectId={activeProject?.id}
              integrationId={selectedIntegrationId || undefined}
            />

            <div className="space-y-1">
              <label
                htmlFor="devin-launch-prompt"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                Prompt / Instructions
              </label>
              <textarea
                id="devin-launch-prompt"
                rows={3}
                required
                placeholder="Inspect failing GitHub checks on main, fix the root cause, run verification, and open a PR."
                value={launchPrompt}
                onChange={(e) => {
                  setLaunchPrompt(e.target.value);
                  persistLauncherDraft({ prompt: e.target.value });
                }}
                className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={launchBypassApproval}
                  onChange={(e) => {
                    setLaunchBypassApproval(e.target.checked);
                    persistLauncherDraft({ bypassApproval: e.target.checked });
                  }}
                />
                <span>Bypass approval (autonomous execution)</span>
              </label>

              <div className="flex items-center gap-2">
                <MarbleButton
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowLauncher(false)}
                >
                  Cancel
                </MarbleButton>
                <MarbleButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={launchSessionMutation.isPending}
                  disabled={!launchPrompt.trim()}
                >
                  <Play
                    className="h-3.5 w-3.5 translate-x-[1px]"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  {launchSessionMutation.isPending ? "Launching…" : "Start Devin Session"}
                </MarbleButton>
              </div>
            </div>
          </form>
        </MarbleCard>
      )}

      {/* Main Split: Sessions List (left) + Playbooks Library (right) */}
      <div className="grid grid-cols-1 @[860px]/agents:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] gap-5 items-start split-pane:@[860px]/agents:flex-1 split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:items-stretch split-pane:@[860px]/agents:overflow-hidden">
        {/* Sessions Column */}
        <section
          aria-label="Devin sessions"
          className="flex flex-col gap-2.5 min-w-0 split-pane:@[860px]/agents:h-full split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:overflow-hidden"
        >
          <div className="shrink-0 flex min-h-8 items-center justify-between gap-2 pb-2 border-b border-[var(--border-default)]">
            <div className="mono-label">DEVIN SESSIONS ({filteredSessions.length})</div>
          </div>
          <div className="space-y-2.5 column-scroll split-pane:@[860px]/agents:flex-1 split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:overflow-y-auto split-pane:@[860px]/agents:overscroll-contain split-pane:@[860px]/agents:scroll-py-2 split-pane:@[860px]/agents:-mx-1 split-pane:@[860px]/agents:px-1 split-pane:@[860px]/agents:pt-0.5 split-pane:@[860px]/agents:pb-16">
            {filteredSessions.length === 0 ? (
              <MarbleCard variant="white" padding="md">
                <div className="py-6 text-center space-y-2">
                  <p className="text-xs font-semibold text-[var(--text-primary)]">
                    No sessions in this view
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    Click <strong>Import Org Sessions</strong> to pull active Devin sessions started
                    from Slack, GitHub, or Devin UI, or click <strong>Launch Devin Bot</strong>.
                  </p>
                </div>
              </MarbleCard>
            ) : (
              <div className="space-y-2.5">
                {filteredSessions.map((session) => {
                  const statusInfo = formatDevinStatus(session.status);
                  const active = isActiveStatus(session.status);
                  return (
                    <div
                      key={session.id}
                      className="rounded-[12px] border border-transparent bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)] transition-shadow space-y-2"
                    >
                      <div className="flex flex-col @[460px]/agents:flex-row @[460px]/agents:items-start justify-between gap-2.5">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusPill tone={statusInfo.tone}>{statusInfo.label}</StatusPill>
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                              {session.devinSessionId.slice(0, 14)}
                            </span>
                          </div>
                          <h3 className="text-sm font-bold text-[var(--text-primary)] leading-snug">
                            {session.title}
                          </h3>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onOpenSession(session)}
                            className={`inline-flex items-center gap-1.5 rounded-[8px] ps-2.5 pe-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                              openChatSessionIds.includes(session.id)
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
                            {openChatSessionIds.includes(session.id) ? "Open" : "Chat"}
                          </button>
                          {onOpenSecondSession &&
                            !openChatSessionIds.includes(session.id) &&
                            openChatSessionIds.length > 0 && (
                              <button
                                type="button"
                                onClick={() => onOpenSecondSession(session)}
                                title="Open alongside in 2nd chat pane"
                                aria-label={`Open ${session.title} in 2nd chat pane`}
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
                              disabled={closeSessionMutation.isPending}
                              onClick={() => closeSessionMutation.mutate(session.id)}
                              title="Close Devin session"
                              aria-label={`Close ${session.title}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                            >
                              {closeSessionMutation.isPending &&
                              closeSessionMutation.variables === session.id ? (
                                <ActionSpinner size="sm" />
                              ) : (
                                <Archive
                                  className="h-3.5 w-3.5"
                                  strokeWidth={2}
                                  absoluteStrokeWidth
                                />
                              )}
                            </button>
                          )}
                        </div>
                      </div>

                      {session.lastMessage && (
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                          {session.lastMessage}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {session.pullRequests.map((pr) => {
                            const merged = pr.prState.toLowerCase() === "merged";
                            return (
                              <a
                                key={pr.prUrl}
                                href={pr.prUrl}
                                target="_blank"
                                rel="noreferrer"
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold hover:underline ${
                                  merged
                                    ? "border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                                    : "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                }`}
                              >
                                {merged ? (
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
                                <span>PR ({pr.prState})</span>
                              </a>
                            );
                          })}
                        </div>
                        {session.url && (
                          <a
                            href={session.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-blue)] hover:underline"
                          >
                            Open Devin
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

        {/* Playbooks Column */}
        <section
          aria-label="Devin playbooks and bot templates"
          className="flex flex-col gap-2.5 min-w-0 split-pane:@[860px]/agents:h-full split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:overflow-hidden"
        >
          <div className="shrink-0 flex min-h-8 items-center justify-between gap-2 pb-2 border-b border-[var(--border-default)]">
            <div className="mono-label">
              {isSkillsOnlyOrg
                ? "DEVIN SKILLS & PLAYBOOKS"
                : `DEVIN PLAYBOOKS / BOT TEMPLATES (${playbooks.length})`}
            </div>
            {!isSkillsOnlyOrg && (
              <button
                type="button"
                data-agent-action="devin-toggle-new-playbook"
                onClick={() => setShowPlaybookForm((v) => !v)}
                className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] ps-2 pe-2.5 py-1 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-brand)] cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={2} absoluteStrokeWidth />
                {showPlaybookForm ? "Close" : "New Playbook"}
              </button>
            )}
          </div>

          <div className="space-y-3 column-scroll split-pane:@[860px]/agents:flex-1 split-pane:@[860px]/agents:min-h-0 split-pane:@[860px]/agents:overflow-y-auto split-pane:@[860px]/agents:overscroll-contain split-pane:@[860px]/agents:scroll-py-2 split-pane:@[860px]/agents:-mx-1 split-pane:@[860px]/agents:px-1 split-pane:@[860px]/agents:pt-0.5 split-pane:@[860px]/agents:pb-16">
            {showPlaybookForm && (
              <MarbleCard variant="white" padding="md">
                <form onSubmit={handlePlaybookSubmit} className="space-y-3">
                  <div className="text-xs font-bold text-[var(--text-primary)]">
                    Create Reusable Devin Playbook
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <Input
                      type="text"
                      required
                      placeholder="Title (e.g. PR Security Review Bot)"
                      value={pbTitle}
                      onValueChange={setPbTitle}
                      className={FIELD_INPUT}
                    />
                    <Input
                      type="text"
                      placeholder="Macro trigger (e.g. !review-pr)"
                      value={pbMacro}
                      onValueChange={setPbMacro}
                      className={FIELD_INPUT}
                    />
                  </div>
                  <textarea
                    rows={4}
                    required
                    placeholder="Step-by-step markdown instructions Devin should follow every time this playbook runs…"
                    value={pbBody}
                    onChange={(e) => setPbBody(e.target.value)}
                    className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                  />
                  <div className="flex justify-end gap-2">
                    <MarbleButton
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setShowPlaybookForm(false)}
                    >
                      Cancel
                    </MarbleButton>
                    <MarbleButton
                      type="submit"
                      variant="primary"
                      size="sm"
                      disabled={
                        createPlaybookMutation.isPending || !pbTitle.trim() || !pbBody.trim()
                      }
                    >
                      {createPlaybookMutation.isPending ? "Creating…" : "Save Playbook"}
                    </MarbleButton>
                  </div>
                </form>
              </MarbleCard>
            )}

            {playbooksQuery.isLoading ? (
              <MarbleCard variant="white" padding="md">
                <div className="py-5 text-center text-xs text-[var(--text-muted)]">
                  Loading Devin playbooks…
                </div>
              </MarbleCard>
            ) : isSkillsOnlyOrg ? (
              <MarbleCard variant="white" padding="md" className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-[var(--text-primary)]">
                    <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
                      <Sparkles
                        className="h-3.5 w-3.5"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                    </span>
                    <span>This Devin org uses Skills instead of Playbooks</span>
                  </div>
                  {activeApiVersion && (
                    <StatusPill tone="violet">{activeApiVersion.toUpperCase()}</StatusPill>
                  )}
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {activeAccountName ? (
                    <>
                      <strong>{activeAccountName}</strong> has migrated from legacy Playbooks to{" "}
                      <strong>Devin Skills</strong> (your key is healthy). Mention any skill by name
                      directly in a session or Bot chat — for example,{" "}
                      <code className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                        use dev-site-qa skill
                      </code>
                      .
                    </>
                  ) : (
                    <>
                      Cognition retired legacy Playbooks on this org in favor of{" "}
                      <strong>Devin Skills</strong>. Invoke any skill directly in a session or Bot
                      prompt by name.
                    </>
                  )}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <a
                    href="https://app.devin.ai/settings/customize"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2.5 pe-2 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-brand)]/40 transition-colors"
                  >
                    <span>Manage Skills in Devin</span>
                    <ExternalLink
                      className="h-3 w-3 rtl:-scale-x-100"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  </a>
                </div>
              </MarbleCard>
            ) : playbooksQuery.data && !playbooksQuery.data.available ? (
              <MarbleCard variant="white" padding="md" className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-bold text-amber-700 dark:text-amber-300">
                  <BookOpen className="h-4 w-4 shrink-0" strokeWidth={2} absoluteStrokeWidth />
                  <span>
                    Playbooks unavailable
                    {activeAccountName ? ` on ${activeAccountName}` : ""}
                  </span>
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {playbooksQuery.data.reason}
                </p>
              </MarbleCard>
            ) : playbooks.length === 0 ? (
              <MarbleCard variant="white" padding="md">
                <div className="py-5 text-center space-y-1.5">
                  <BookOpen
                    className="h-5 w-5 mx-auto text-[var(--text-muted)]"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                  />
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    No Devin playbooks yet
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">
                    Create a playbook to standardize recurring engineering bots (PR review, bug
                    triage, test repair) and launch them in one click.
                  </p>
                </div>
              </MarbleCard>
            ) : (
              <div className="space-y-2.5">
                {playbooks.map((pb) => (
                  <div
                    key={pb.playbookId}
                    className="rounded-[12px] border border-transparent bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)] transition-shadow space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {pb.macro && <StatusPill tone="violet">{pb.macro}</StatusPill>}
                          <span className="font-mono text-[11px] text-[var(--text-muted)]">
                            {pb.playbookId.slice(0, 14)}
                          </span>
                        </div>
                        <h3 className="text-sm font-bold text-[var(--text-primary)]">{pb.title}</h3>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleUsePlaybook(pb)}
                        data-agent-action={`run-playbook-${pb.playbookId}`}
                        className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--accent-brand-soft)] ps-2.5 pe-3 py-1.5 text-xs font-semibold text-[var(--accent-brand-text)] hover:brightness-95 transition cursor-pointer shrink-0"
                      >
                        <Play
                          className="h-3 w-3 translate-x-[1px]"
                          strokeWidth={2}
                          absoluteStrokeWidth
                        />
                        Run Bot
                      </button>
                    </div>
                    {pb.body && (
                      <p className="text-xs text-[var(--text-secondary)] line-clamp-3 whitespace-pre-line leading-relaxed">
                        {pb.body}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
