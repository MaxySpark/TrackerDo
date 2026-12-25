import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { IntegrationConnection } from "@trackerdo/api-contract";
import { ActionSpinner, EmptyStateCard, MarbleButton, MarbleCard, StatusPill } from "@trackerdo/ui";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import {
  ArrowRight,
  Bot,
  Building2,
  CalendarClock,
  Cpu,
  GitPullRequest,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Webhook,
  Zap,
} from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { getActiveTimePreferences, runApi } from "../../lib/api-client.js";
import { useProjectScope } from "../../lib/project-scope.js";
import { DevinRepoPicker } from "../DevinRepoPicker.js";

const FIELD_INPUT =
  "w-full h-10 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20";

const DETECTED_TZ = getActiveTimePreferences().timezone;

export interface DevinAutomationsTabProps {
  devinConnected: boolean;
  devinIntegrations?: readonly IntegrationConnection[];
  selectedIntegrationId?: string;
  onSelectIntegrationId?: (id: string) => void;
  onSwitchToSchedules: () => void;
}

export function DevinAutomationsTab({
  devinConnected,
  devinIntegrations = [],
  selectedIntegrationId = "",
  onSelectIntegrationId,
  onSwitchToSchedules,
}: DevinAutomationsTabProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [showCreator, setShowCreator] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<"all" | "board">("all");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [triggerType, setTriggerType] = useState<"schedule" | "webhook" | "github" | "slack">(
    "schedule",
  );
  const [cronExpression, setCronExpression] = useState("0 9 * * 1-5");
  const [timezone, setTimezone] = useState(DETECTED_TZ);
  const [playbookId, setPlaybookId] = useState("");
  const [repos, setRepos] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");

  const { activeProject } = useProjectScope();
  const devinQuery = {
    ...(activeProject ? { projectId: activeProject.id } : {}),
    ...(selectedIntegrationId ? { integrationId: selectedIntegrationId } : {}),
  };

  const automationsQuery = useQuery({
    queryKey: ["devin", "automations", activeProject?.id ?? "all", selectedIntegrationId || "auto"],
    queryFn: () => runApi((api) => api.devin.listAutomations({ query: devinQuery })),
    enabled: devinConnected,
  });

  const playbooksQuery = useQuery({
    queryKey: ["devin", "playbooks", activeProject?.id ?? "all", selectedIntegrationId || "auto"],
    queryFn: () => runApi((api) => api.devin.listPlaybooks({ query: devinQuery })),
    enabled: devinConnected,
  });

  const boardReposQuery = useQuery({
    queryKey: [
      "devin",
      "repositories",
      activeProject?.id ?? "all",
      selectedIntegrationId || "auto",
    ],
    queryFn: () => runApi((api) => api.devin.listRepositories({ query: devinQuery })),
    enabled: devinConnected && Boolean(activeProject),
    staleTime: 60_000,
  });

  const createMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.devin.createAutomation({
          query: devinQuery,
          payload: {
            name: name.trim(),
            description: description.trim() || undefined,
            triggerType,
            cronExpression: triggerType === "schedule" ? cronExpression.trim() : undefined,
            timezone: triggerType === "schedule" ? timezone.trim() || "UTC" : undefined,
            prompt: prompt.trim(),
            playbookId: playbookId.trim() || undefined,
            repos: repos.map((r) => r.trim()).filter(Boolean),
            enabled: true,
          },
        }),
      ),
    onSuccess: async (created) => {
      setShowCreator(false);
      setName("");
      setDescription("");
      setPrompt("");
      setPlaybookId("");
      setRepos([]);
      await queryClient.invalidateQueries({ queryKey: ["devin", "automations"] });
      toast.success(`Created Devin automation "${created.name}"`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not create Devin automation");
    },
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      runApi((api) =>
        api.devin.updateAutomation({
          params: { id },
          query: devinQuery,
          payload: { enabled },
        }),
      ),
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({ queryKey: ["devin", "automations"] });
      toast.info(updated.enabled ? `Enabled "${updated.name}"` : `Paused "${updated.name}"`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not update automation");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      runApi((api) => api.devin.deleteAutomation({ params: { id }, query: devinQuery })),
    onSuccess: async () => {
      setConfirmDeleteId(null);
      await queryClient.invalidateQueries({ queryKey: ["devin", "automations"] });
      toast.success("Devin automation removed");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not delete automation");
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim()) return;
    createMutation.mutate();
  };

  const data = automationsQuery.data;
  const items = data?.items ?? [];
  const playbooks = playbooksQuery.data?.items ?? [];
  const activeAccountName =
    data?.integrationDisplayName ||
    devinIntegrations.find((i) => i.id === selectedIntegrationId)?.displayName ||
    null;
  const activeOrgId = data?.orgId ?? null;

  const boardRepoSet = useMemo(() => {
    const set = new Set<string>();
    for (const r of boardReposQuery.data?.defaultRepos ?? []) set.add(r.toLowerCase());
    if (boardReposQuery.data?.filteredByBoard) {
      for (const r of boardReposQuery.data.items) set.add(r.fullName.toLowerCase());
    }
    return set;
  }, [boardReposQuery.data]);

  const boardMatchingItems = useMemo(() => {
    if (boardRepoSet.size === 0) return items;
    return items.filter(
      (item) => item.repos.length > 0 && item.repos.some((r) => boardRepoSet.has(r.toLowerCase())),
    );
  }, [items, boardRepoSet]);

  if (!devinConnected) {
    return (
      <EmptyStateCard
        icon={<Zap className="h-5 w-5" strokeWidth={1.75} absoluteStrokeWidth />}
        title="Connect Devin v3 to manage Devin Automations"
        description="Devin Automations let Devin react automatically to schedules, GitHub events, Slack mentions, or custom webhooks using your v3 Organization API key (cog_...)."
        primaryAction={
          <MarbleButton variant="primary" onClick={() => void navigate({ to: "/integrations" })}>
            Connect Devin
          </MarbleButton>
        }
      />
    );
  }

  const visibleItems =
    scopeFilter === "board" && boardRepoSet.size > 0 ? boardMatchingItems : items;

  const accountSelector =
    devinIntegrations.length > 1 && onSelectIntegrationId ? (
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
            {data?.version ? ` · ${data.version}` : ""})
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
        {data?.version && (
          <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.25 font-mono text-[10px] font-semibold uppercase text-[var(--text-muted)]">
            {data.version}
          </span>
        )}
      </span>
    ) : null;

  if (data && !data.available) {
    return (
      <div className="space-y-4">
        {accountSelector && <div className="flex justify-end">{accountSelector}</div>}
        <MarbleCard variant="white" padding="md" className="space-y-4">
          <div className="flex items-start gap-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-amber-500/12 text-amber-600 dark:text-amber-400">
              <ShieldAlert
                className="h-4 w-4"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </span>
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-[var(--text-primary)]">
                  Devin Automations require a v3 Organization key
                </h2>
                {data.version && (
                  <StatusPill tone="amber">Key: {data.version.toUpperCase()}</StatusPill>
                )}
              </div>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{data.reason}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <MarbleButton variant="primary" size="sm" onClick={onSwitchToSchedules}>
              <Bot className="h-3.5 w-3.5" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
              <span>Use Personal TrackerDo Schedules</span>
              <ArrowRight
                className="h-3.5 w-3.5 rtl:-scale-x-100"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </MarbleButton>
            <MarbleButton
              variant="outline"
              size="sm"
              onClick={() => void navigate({ to: "/integrations" })}
            >
              <Cpu className="h-3.5 w-3.5" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
              Manage Devin Keys
            </MarbleButton>
          </div>
        </MarbleCard>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Shared Org Scope Banner */}
      <div className="flex flex-col gap-2.5 rounded-[14px] border border-transparent bg-[var(--surface-card)] px-4 py-3 shadow-[var(--shadow-border)] @[640px]/agents:flex-row @[640px]/agents:items-center @[640px]/agents:justify-between">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]">
            <Building2
              className="h-3.5 w-3.5"
              strokeWidth={2}
              absoluteStrokeWidth
              aria-hidden="true"
            />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <span>Shared Organization Automations</span>
              {activeOrgId && (
                <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.25 font-mono text-[10.5px] font-medium text-[var(--text-muted)]">
                  {activeOrgId}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
              Devin v3 Automations are organization-wide on{" "}
              <strong>{activeAccountName || "your connected Devin org"}</strong> (changes affect the
              whole org). For personal or board-private schedules, use{" "}
              <button
                type="button"
                onClick={onSwitchToSchedules}
                className="cursor-pointer font-semibold text-[var(--accent-brand-text)] hover:underline"
              >
                Schedules
              </button>
              .
            </p>
          </div>
        </div>
        {accountSelector && <div className="shrink-0">{accountSelector}</div>}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="mono-label">DEVIN ORG AUTOMATIONS ({visibleItems.length})</div>
          {boardRepoSet.size > 0 && (
            <div className="inline-flex items-center gap-1 rounded-[10px] bg-[var(--surface-muted)] p-0.5">
              <button
                type="button"
                onClick={() => setScopeFilter("all")}
                className={`cursor-pointer rounded-[8px] px-2.5 py-1 text-[11px] font-semibold tabular-nums transition-colors ${
                  scopeFilter === "all"
                    ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                All Org ({items.length})
              </button>
              <button
                type="button"
                onClick={() => setScopeFilter("board")}
                className={`cursor-pointer rounded-[8px] px-2.5 py-1 text-[11px] font-semibold tabular-nums transition-colors ${
                  scopeFilter === "board"
                    ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                Board Repos ({boardMatchingItems.length})
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <MarbleButton variant="outline" size="sm" onClick={() => void automationsQuery.refetch()}>
            <RefreshCw
              className={`h-3.5 w-3.5 ${automationsQuery.isFetching ? "animate-spin" : ""}`}
              strokeWidth={2}
              absoluteStrokeWidth
            />
            Refresh
          </MarbleButton>
          <MarbleButton
            variant="primary"
            size="sm"
            data-agent-action="devin-new-automation"
            onClick={() => setShowCreator((v) => !v)}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} absoluteStrokeWidth />
            {showCreator ? "Close Builder" : "New Devin Automation"}
          </MarbleButton>
        </div>
      </div>

      {showCreator && (
        <MarbleCard variant="white" padding="md">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="text-sm font-bold text-[var(--text-primary)]">
              Create Devin Automation Bot
            </div>

            <div className="grid grid-cols-1 @[560px]/agents:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="auto-name"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  Bot Name
                </label>
                <Input
                  id="auto-name"
                  type="text"
                  required
                  placeholder="Nightly Flaky Test Fixer"
                  value={name}
                  onValueChange={setName}
                  className={FIELD_INPUT}
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="auto-trigger"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  Trigger Source
                </label>
                <select
                  id="auto-trigger"
                  value={triggerType}
                  onChange={(e) =>
                    setTriggerType(e.target.value as "schedule" | "webhook" | "github" | "slack")
                  }
                  className={FIELD_INPUT}
                >
                  <option value="schedule">Schedule (Cron)</option>
                  <option value="github">GitHub Event</option>
                  <option value="slack">Slack Mention / Event</option>
                  <option value="webhook">Custom Webhook</option>
                </select>
              </div>
            </div>

            {triggerType === "schedule" && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label
                    htmlFor="auto-cron"
                    className="text-xs font-semibold text-[var(--text-secondary)]"
                  >
                    Cron Expression
                  </label>
                  <Input
                    id="auto-cron"
                    type="text"
                    placeholder="0 9 * * 1-5"
                    value={cronExpression}
                    onValueChange={setCronExpression}
                    className={FIELD_INPUT}
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="auto-tz"
                    className="text-xs font-semibold text-[var(--text-secondary)]"
                  >
                    Timezone
                  </label>
                  <Input
                    id="auto-tz"
                    type="text"
                    placeholder="UTC"
                    value={timezone}
                    onValueChange={setTimezone}
                    className={FIELD_INPUT}
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 @[560px]/agents:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="auto-playbook"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  Playbook (optional)
                </label>
                <select
                  id="auto-playbook"
                  value={playbookId}
                  onChange={(e) => setPlaybookId(e.target.value)}
                  className={FIELD_INPUT}
                >
                  <option value="">None</option>
                  {playbooks.map((pb) => (
                    <option key={pb.playbookId} value={pb.playbookId}>
                      {pb.macro ? `${pb.macro} — ` : ""}
                      {pb.title}
                    </option>
                  ))}
                </select>
              </div>

              <DevinRepoPicker
                id="auto-repos"
                label="Repositories (optional)"
                value={repos}
                onChange={setRepos}
                projectId={activeProject?.id}
                integrationId={selectedIntegrationId || undefined}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="auto-desc"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                Description (optional)
              </label>
              <Input
                id="auto-desc"
                type="text"
                placeholder="What this Devin bot monitors or fixes"
                value={description}
                onValueChange={setDescription}
                className={FIELD_INPUT}
              />
            </div>

            <div className="space-y-1">
              <label
                htmlFor="auto-prompt"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                Bot Instructions
              </label>
              <textarea
                id="auto-prompt"
                rows={3}
                required
                placeholder="Check recent CI failures, reproduce locally, open a PR with the fix, and post a summary."
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
              />
            </div>

            <div className="flex justify-end gap-2">
              <MarbleButton
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowCreator(false)}
              >
                Cancel
              </MarbleButton>
              <MarbleButton
                type="submit"
                variant="primary"
                size="sm"
                loading={createMutation.isPending}
                disabled={!name.trim() || !prompt.trim()}
              >
                {createMutation.isPending ? "Creating…" : "Create Devin Automation"}
              </MarbleButton>
            </div>
          </form>
        </MarbleCard>
      )}

      {automationsQuery.isLoading ? (
        <MarbleCard variant="white" padding="md">
          <div className="py-6 text-center text-xs text-[var(--text-muted)]">
            Loading Devin automations…
          </div>
        </MarbleCard>
      ) : visibleItems.length === 0 ? (
        <EmptyStateCard
          icon={<Zap className="h-5 w-5" strokeWidth={1.75} absoluteStrokeWidth />}
          title={
            scopeFilter === "board" && items.length > 0
              ? "No org automations match this board's repos"
              : "No Devin Automations configured"
          }
          description={
            scopeFilter === "board" && items.length > 0
              ? "Switch to All Org to view organization-wide automations on other repositories."
              : "Create an automation bot to trigger Devin automatically on a schedule, GitHub event, Slack mention, or webhook."
          }
          primaryAction={
            scopeFilter === "board" && items.length > 0 ? (
              <MarbleButton variant="outline" size="sm" onClick={() => setScopeFilter("all")}>
                Show All Org ({items.length})
              </MarbleButton>
            ) : (
              <MarbleButton variant="primary" size="sm" onClick={() => setShowCreator(true)}>
                New Devin Automation
              </MarbleButton>
            )
          }
        />
      ) : (
        <div className="grid grid-cols-1 @[780px]/agents:grid-cols-2 gap-3">
          {visibleItems.map((item) => {
            const TriggerIcon =
              item.triggerType === "schedule"
                ? CalendarClock
                : item.triggerType === "github"
                  ? GitPullRequest
                  : item.triggerType === "webhook"
                    ? Webhook
                    : Zap;
            const confirmingDelete = confirmDeleteId === item.id;

            return (
              <div
                key={item.id}
                className="rounded-[12px] border border-transparent bg-[var(--surface-card)] p-4 shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)] transition-shadow space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill tone={item.enabled ? "mint" : "neutral"}>
                        {item.enabled ? "ACTIVE" : "PAUSED"}
                      </StatusPill>
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                        <TriggerIcon className="h-3 w-3" strokeWidth={2} absoluteStrokeWidth />
                        {item.triggerSummary}
                      </span>
                      <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.04em] text-[var(--text-muted)]">
                        Org
                      </span>
                    </div>
                    <h3 className="text-sm font-bold text-[var(--text-primary)]">{item.name}</h3>
                    {item.description && (
                      <p className="text-xs text-[var(--text-secondary)]">{item.description}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {confirmingDelete ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={deleteMutation.isPending}
                          onClick={() => deleteMutation.mutate(item.id)}
                          className="inline-flex items-center gap-1 rounded-[8px] bg-rose-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                        >
                          {deleteMutation.isPending && deleteMutation.variables === item.id ? (
                            <ActionSpinner size="xs" />
                          ) : null}
                          Delete Org Bot
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={toggleMutation.isPending}
                          onClick={() =>
                            toggleMutation.mutate({ id: item.id, enabled: !item.enabled })
                          }
                          title={
                            item.enabled
                              ? "Pause shared org automation"
                              : "Enable shared org automation"
                          }
                          aria-label={item.enabled ? `Pause ${item.name}` : `Enable ${item.name}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 cursor-pointer"
                        >
                          {toggleMutation.isPending && toggleMutation.variables?.id === item.id ? (
                            <ActionSpinner size="sm" />
                          ) : item.enabled ? (
                            <Pause className="h-3.5 w-3.5" strokeWidth={2} absoluteStrokeWidth />
                          ) : (
                            <Play
                              className="h-3.5 w-3.5 translate-x-[1px]"
                              strokeWidth={2}
                              absoluteStrokeWidth
                            />
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={deleteMutation.isPending}
                          onClick={() => setConfirmDeleteId(item.id)}
                          title="Delete shared org automation"
                          aria-label={`Delete ${item.name}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={2} absoluteStrokeWidth />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {item.prompt && (
                  <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                    {item.prompt}
                  </p>
                )}

                {item.repos.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {item.repos.map((repo) => (
                      <span
                        key={repo}
                        className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
                      >
                        {repo}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
