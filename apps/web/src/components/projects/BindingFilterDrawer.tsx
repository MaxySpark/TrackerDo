import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  DevinRunMode,
  IntegrationConnection,
  ProjectCommsConfig,
  ProjectDevinConfig,
  ProjectFilterConfig,
  ProjectIntegrationBinding,
  ProjectSummary,
  ProjectUpdateTone,
} from "@trackerdo/api-contract";
import { ActionSpinner, MarbleButton } from "@trackerdo/ui";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { toast } from "@ui-sdk/react/toast";
import { Copy, Filter, RefreshCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { extractApiErrorMessage, runApi } from "../../lib/api-client.js";
import { DevinRepoPicker } from "../DevinRepoPicker.js";

export type BindingDrawerMode =
  | { kind: "bind"; project: ProjectSummary; integration: IntegrationConnection }
  | { kind: "edit"; project: ProjectSummary; binding: ProjectIntegrationBinding }
  | {
      kind: "duplicate";
      sourceProject: ProjectSummary;
      binding: ProjectIntegrationBinding;
      projects: ProjectSummary[];
    };

export function BindingFilterDrawer({
  mode,
  onClose,
}: {
  mode: BindingDrawerMode | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const isOpen = Boolean(mode);

  const integrationId =
    mode?.kind === "bind"
      ? mode.integration.id
      : mode?.kind === "edit" || mode?.kind === "duplicate"
        ? mode.binding.integrationId
        : null;

  const provider =
    mode?.kind === "bind"
      ? mode.integration.provider
      : mode?.kind === "edit" || mode?.kind === "duplicate"
        ? mode.binding.provider
        : null;

  const resourcesQuery = useQuery({
    queryKey: ["integrations", "resources", integrationId],
    enabled: Boolean(
      isOpen &&
        integrationId &&
        (provider === "github" ||
          provider === "jira" ||
          provider === "gtasks" ||
          provider === "slack"),
    ),
    queryFn: () =>
      runApi((api) =>
        api.integrations.listResources({
          params: { id: integrationId ?? "" },
        }),
      ),
    staleTime: 60_000,
  });

  const [label, setLabel] = useState("");
  const [targetProjectId, setTargetProjectId] = useState("");

  // GitHub filter fields
  const [selectedRepos, setSelectedRepos] = useState<string[]>([]);
  const [manualRepo, setManualRepo] = useState("");
  const [orgsRaw, setOrgsRaw] = useState("");
  const [labelsRaw, setLabelsRaw] = useState("");
  const [excludeLabelsRaw, setExcludeLabelsRaw] = useState("");
  const [customQuery, setCustomQuery] = useState("");
  const [includePrs, setIncludePrs] = useState(true);
  const [includeIssues, setIncludeIssues] = useState(true);
  const [onlyAuthored, setOnlyAuthored] = useState(false);

  // Jira filter fields
  const [selectedBoardIds, setSelectedBoardIds] = useState<number[]>([]);
  const [selectedProjectKeys, setSelectedProjectKeys] = useState<string[]>([]);
  const [onlyOpenSprints, setOnlyOpenSprints] = useState(false);
  const [onlyAssignedToMe, setOnlyAssignedToMe] = useState(false);
  const [customJql, setCustomJql] = useState("");

  // Google Tasks filter fields
  const [selectedTaskListIds, setSelectedTaskListIds] = useState<string[]>([]);

  // MCP filter fields
  const [meetingFilter, setMeetingFilter] = useState("");
  const [toolName, setToolName] = useState("");
  const [toolArgsJson, setToolArgsJson] = useState("");
  const [aiBrainEnabled, setAiBrainEnabled] = useState(true);

  // Devin config fields
  const [devinRepos, setDevinRepos] = useState<string[]>([]);
  const [devinPlaybookId, setDevinPlaybookId] = useState("");
  const [devinMode, setDevinMode] = useState<DevinRunMode>("normal");
  const [devinPromptContext, setDevinPromptContext] = useState("");
  const [devinDefaultBotId, setDevinDefaultBotId] = useState("");
  const [devinBotRouteReposRaw, setDevinBotRouteReposRaw] = useState("");
  const [devinBotRouteTagsRaw, setDevinBotRouteTagsRaw] = useState("");
  const [devinBotRoutePrefixesRaw, setDevinBotRoutePrefixesRaw] = useState("");

  // T3 Code config fields
  const [t3EnvironmentId, setT3EnvironmentId] = useState("");
  const [t3ProjectId, setT3ProjectId] = useState("");
  const [t3ProviderInstanceId, setT3ProviderInstanceId] = useState("");
  const [t3Model, setT3Model] = useState("");
  const [t3RuntimeMode, setT3RuntimeMode] = useState<
    "approval-required" | "auto-accept-edits" | "auto" | "full-access" | ""
  >("");

  // Slack comms config fields
  const [slackDefaultChannel, setSlackDefaultChannel] = useState("");
  const [slackRouteChannelsRaw, setSlackRouteChannelsRaw] = useState("");
  const [slackToneOverride, setSlackToneOverride] = useState<ProjectUpdateTone | "">("");
  const [slackRequireApproval, setSlackRequireApproval] = useState(true);

  useEffect(() => {
    if (!mode) return;
    if (mode.kind === "bind") {
      setLabel(`${mode.integration.displayName} (${mode.project.name})`);
      setTargetProjectId(mode.project.id);
      setSelectedRepos([]);
      setOrgsRaw("");
      setLabelsRaw("");
      setExcludeLabelsRaw("");
      setCustomQuery("");
      setIncludePrs(true);
      setIncludeIssues(true);
      setOnlyAuthored(false);
      setSelectedBoardIds([]);
      setSelectedProjectKeys([]);
      setOnlyOpenSprints(false);
      setOnlyAssignedToMe(false);
      setCustomJql("");
      setSelectedTaskListIds([]);
      setMeetingFilter("");
      setToolName("");
      setToolArgsJson("");
      setAiBrainEnabled(true);
      setDevinRepos([]);
      setDevinPlaybookId("");
      setDevinMode("normal");
      setDevinPromptContext("");
      setDevinDefaultBotId("");
      setDevinBotRouteReposRaw("");
      setDevinBotRouteTagsRaw("");
      setDevinBotRoutePrefixesRaw("");
      setT3EnvironmentId("");
      setT3ProjectId("");
      setT3ProviderInstanceId("");
      setT3Model("");
      setT3RuntimeMode("");
      setSlackDefaultChannel("");
      setSlackRouteChannelsRaw("");
      setSlackToneOverride("");
      setSlackRequireApproval(true);
    } else {
      const b = mode.binding;
      const f = b.filterConfig;
      const d = b.devinConfig;
      const c = b.commsConfig;
      setLabel(
        mode.kind === "duplicate"
          ? `${b.integrationDisplayName} (Copy)`
          : b.label || b.integrationDisplayName,
      );
      if (mode.kind === "duplicate") {
        const other = mode.projects.find((p) => p.id !== mode.sourceProject.id);
        setTargetProjectId(other?.id ?? mode.sourceProject.id);
      } else {
        setTargetProjectId(mode.project.id);
      }
      setSelectedRepos([...(f.repos ?? [])]);
      setOrgsRaw((f.orgs ?? []).join(", "));
      setLabelsRaw((f.labels ?? []).join(", "));
      setExcludeLabelsRaw((f.excludeLabels ?? []).join(", "));
      setCustomQuery(f.customQuery ?? "");
      setIncludePrs(f.includePrs ?? true);
      setIncludeIssues(f.includeIssues ?? true);
      setOnlyAuthored(f.onlyAuthored ?? false);
      setSelectedBoardIds([...(f.boardIds ?? [])]);
      setSelectedProjectKeys([...(f.projectKeys ?? [])]);
      setOnlyOpenSprints(f.onlyOpenSprints ?? false);
      setOnlyAssignedToMe(f.onlyAssignedToMe ?? false);
      setCustomJql(f.customJql ?? "");
      setSelectedTaskListIds([...(f.taskListIds ?? [])]);
      setMeetingFilter(f.meetingFilter ?? "");
      setToolName(f.toolName ?? "");
      setToolArgsJson(f.toolArgsJson ?? "");
      setAiBrainEnabled(f.aiBrainEnabled ?? true);
      setDevinRepos([...(d.defaultRepos ?? [])]);
      setDevinPlaybookId(d.defaultPlaybookId ?? "");
      setDevinMode(d.defaultMode ?? "normal");
      setDevinPromptContext(d.promptContext ?? "");
      setDevinDefaultBotId(d.defaultBotId ?? "");
      setDevinBotRouteReposRaw((d.botRouteRules?.repos ?? []).join(", "));
      setDevinBotRouteTagsRaw((d.botRouteRules?.tags ?? []).join(", "));
      setDevinBotRoutePrefixesRaw((d.botRouteRules?.titlePrefixes ?? []).join(", "));
      setT3EnvironmentId(d.t3EnvironmentId ?? "");
      setT3ProjectId(d.t3ProjectId ?? "");
      setT3ProviderInstanceId(d.t3ProviderInstanceId ?? "");
      setT3Model(d.t3Model ?? "");
      setT3RuntimeMode(
        d.t3RuntimeMode === "approval-required" ||
          d.t3RuntimeMode === "auto-accept-edits" ||
          d.t3RuntimeMode === "auto" ||
          d.t3RuntimeMode === "full-access"
          ? d.t3RuntimeMode
          : "",
      );
      setSlackDefaultChannel(c.defaultChannel ?? "");
      setSlackRouteChannelsRaw((c.routeChannelIds ?? []).join(", "));
      setSlackToneOverride(c.toneOverride ?? "");
      setSlackRequireApproval(c.requireApproval ?? true);
    }
  }, [mode]);

  const buildConfigs = (): {
    filterConfig: ProjectFilterConfig;
    devinConfig: ProjectDevinConfig;
    commsConfig: ProjectCommsConfig;
  } => {
    const splitCsv = (raw: string) =>
      raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

    const resources = resourcesQuery.data?.resources ?? [];
    const boardNames = selectedBoardIds
      .map((id) => resources.find((r) => r.kind === "jira_board" && Number(r.id) === id)?.name)
      .filter((v): v is string => Boolean(v));
    const taskListNames = selectedTaskListIds
      .map((id) => resources.find((r) => r.kind === "gtasks_list" && r.id === id)?.name)
      .filter((v): v is string => Boolean(v));

    const filterConfig: {
      repos?: string[];
      orgs?: string[];
      labels?: string[];
      excludeLabels?: string[];
      customQuery?: string;
      includePrs?: boolean;
      includeIssues?: boolean;
      onlyAuthored?: boolean;
      boardIds?: number[];
      boardNames?: string[];
      projectKeys?: string[];
      onlyOpenSprints?: boolean;
      onlyAssignedToMe?: boolean;
      customJql?: string;
      taskListIds?: string[];
      taskListNames?: string[];
      meetingFilter?: string;
      toolName?: string;
      toolArgsJson?: string;
      aiBrainEnabled?: boolean;
    } = {};
    if (provider === "github") {
      if (selectedRepos.length > 0) filterConfig.repos = selectedRepos;
      const orgs = splitCsv(orgsRaw);
      if (orgs.length > 0) filterConfig.orgs = orgs;
      const lbls = splitCsv(labelsRaw);
      if (lbls.length > 0) filterConfig.labels = lbls;
      const exLbls = splitCsv(excludeLabelsRaw);
      if (exLbls.length > 0) filterConfig.excludeLabels = exLbls;
      if (customQuery.trim()) filterConfig.customQuery = customQuery.trim();
      filterConfig.includePrs = includePrs;
      filterConfig.includeIssues = includeIssues;
      filterConfig.onlyAuthored = onlyAuthored;
    } else if (provider === "jira") {
      if (selectedBoardIds.length > 0) filterConfig.boardIds = selectedBoardIds;
      if (boardNames.length > 0) filterConfig.boardNames = boardNames;
      if (selectedProjectKeys.length > 0) filterConfig.projectKeys = selectedProjectKeys;
      filterConfig.onlyOpenSprints = onlyOpenSprints;
      filterConfig.onlyAssignedToMe = onlyAssignedToMe;
      if (customJql.trim()) filterConfig.customJql = customJql.trim();
    } else if (provider === "gtasks") {
      if (selectedTaskListIds.length > 0) filterConfig.taskListIds = selectedTaskListIds;
      if (taskListNames.length > 0) filterConfig.taskListNames = taskListNames;
    } else if (provider === "mcp") {
      if (meetingFilter.trim()) filterConfig.meetingFilter = meetingFilter.trim();
      if (toolName.trim()) filterConfig.toolName = toolName.trim();
      if (toolArgsJson.trim()) filterConfig.toolArgsJson = toolArgsJson.trim();
      filterConfig.aiBrainEnabled = aiBrainEnabled;
    }

    const devinConfig: {
      defaultRepos?: string[];
      defaultPlaybookId?: string | null;
      defaultMode?: DevinRunMode;
      promptContext?: string;
      defaultBotId?: string | null;
      botRouteRules?: {
        repos?: string[];
        tags?: string[];
        titlePrefixes?: string[];
      };
      t3EnvironmentId?: string | null;
      t3ProjectId?: string | null;
      t3ProviderInstanceId?: string | null;
      t3Model?: string | null;
      t3RuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access" | null;
    } = {};
    if (provider === "t3code") {
      if (t3EnvironmentId.trim()) devinConfig.t3EnvironmentId = t3EnvironmentId.trim();
      if (t3ProjectId.trim()) devinConfig.t3ProjectId = t3ProjectId.trim();
      if (t3ProviderInstanceId.trim()) {
        devinConfig.t3ProviderInstanceId = t3ProviderInstanceId.trim();
      }
      if (t3Model.trim()) devinConfig.t3Model = t3Model.trim();
      if (t3RuntimeMode) devinConfig.t3RuntimeMode = t3RuntimeMode;
      if (devinPromptContext.trim()) devinConfig.promptContext = devinPromptContext.trim();
    } else if (provider === "devin") {
      const repos = devinRepos.map((r) => r.trim()).filter(Boolean);
      if (repos.length > 0) devinConfig.defaultRepos = repos;
      if (devinPlaybookId.trim()) devinConfig.defaultPlaybookId = devinPlaybookId.trim();
      devinConfig.defaultMode = devinMode;
      if (devinPromptContext.trim()) devinConfig.promptContext = devinPromptContext.trim();
      if (devinDefaultBotId.trim()) devinConfig.defaultBotId = devinDefaultBotId.trim();
      const routeRepos = splitCsv(devinBotRouteReposRaw);
      const routeTags = splitCsv(devinBotRouteTagsRaw);
      const routePrefixes = splitCsv(devinBotRoutePrefixesRaw);
      if (routeRepos.length > 0 || routeTags.length > 0 || routePrefixes.length > 0) {
        devinConfig.botRouteRules = {
          ...(routeRepos.length > 0 ? { repos: routeRepos } : {}),
          ...(routeTags.length > 0 ? { tags: routeTags } : {}),
          ...(routePrefixes.length > 0 ? { titlePrefixes: routePrefixes } : {}),
        };
      }
    }

    const commsConfig: {
      defaultChannel?: string | null;
      routeChannelIds?: string[];
      toneOverride?: ProjectUpdateTone | null;
      requireApproval?: boolean;
    } = {};
    if (provider === "slack") {
      if (slackDefaultChannel.trim()) commsConfig.defaultChannel = slackDefaultChannel.trim();
      const routeIds = splitCsv(slackRouteChannelsRaw);
      if (routeIds.length > 0) commsConfig.routeChannelIds = routeIds;
      if (slackToneOverride) commsConfig.toneOverride = slackToneOverride;
      commsConfig.requireApproval = slackRequireApproval;
    }

    return { filterConfig, devinConfig, commsConfig };
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!mode) throw new Error("No binding selected");
      const { filterConfig, devinConfig, commsConfig } = buildConfigs();

      if (mode.kind === "bind") {
        return runApi((api) =>
          api.projects.createBinding({
            params: { id: mode.project.id },
            payload: {
              integrationId: mode.integration.id,
              label: label.trim() || undefined,
              filterConfig,
              devinConfig,
              commsConfig,
              enabled: true,
            },
          }),
        );
      }

      if (mode.kind === "edit") {
        return runApi((api) =>
          api.projects.updateBinding({
            params: { id: mode.project.id, bindingId: mode.binding.id },
            payload: {
              label: label.trim() || undefined,
              filterConfig,
              devinConfig,
              commsConfig,
            },
          }),
        );
      }

      if (!targetProjectId) throw new Error("Choose a destination board.");
      return runApi((api) =>
        api.projects.duplicateBinding({
          params: { id: mode.sourceProject.id, bindingId: mode.binding.id },
          payload: {
            targetProjectId,
            label: label.trim() || undefined,
            filterConfig,
            devinConfig,
            commsConfig,
          },
        }),
      );
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["integrations"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "repositories"] }),
      ]);
      toast.success(
        mode?.kind === "duplicate"
          ? "Duplicated integration filter to target board (no re-auth needed!)"
          : mode?.kind === "bind"
            ? "Bound integration to board"
            : "Saved binding filter settings",
      );
      onClose();
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Failed to save integration binding"));
    },
  });

  const t3WorkspaceQuery = useQuery({
    queryKey: ["t3code", "binding-workspace", integrationId ?? "", t3EnvironmentId || "default"],
    enabled: Boolean(isOpen && integrationId && provider === "t3code"),
    queryFn: () =>
      runApi((api) =>
        api.devin.getT3CodeWorkspace({
          query: {
            ...(integrationId ? { integrationId } : {}),
            ...(t3EnvironmentId ? { environmentId: t3EnvironmentId } : {}),
          },
        }),
      ),
  });
  const t3Workspace = t3WorkspaceQuery.data ?? null;
  const selectedT3Provider =
    t3Workspace?.providers.find((p) => p.instanceId === t3ProviderInstanceId) ?? null;

  const resources = resourcesQuery.data?.resources ?? [];
  const githubRepos = resources.filter((r) => r.kind === "github_repo");
  const jiraBoards = resources.filter((r) => r.kind === "jira_board");
  const jiraProjects = resources.filter((r) => r.kind === "jira_project");
  const gtasksLists = resources.filter((r) => r.kind === "gtasks_list");
  const slackChannels = resources.filter((r) => r.kind === "slack_channel");

  const toggleItem = <T,>(arr: T[], val: T, setArr: (next: T[]) => void) => {
    setArr(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  return (
    <Drawer
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      side="right"
    >
      <DrawerBackdrop className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]" />
      <DrawerContent className="fixed inset-y-0 right-0 z-50 w-[min(520px,95vw)] h-dvh bg-[var(--surface-card)] border-l border-[var(--border-default)] flex flex-col shadow-2xl overscroll-contain">
        <div className="shrink-0 px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {mode?.kind === "duplicate" ? (
                <Copy className="size-4 text-[var(--accent-brand)]" strokeWidth={1.75} />
              ) : (
                <Filter className="size-4 text-[var(--accent-brand)]" strokeWidth={1.75} />
              )}
              <DrawerTitle className="text-base font-bold text-[var(--text-primary)] truncate">
                {mode?.kind === "duplicate"
                  ? "Duplicate Integration to Another Board"
                  : mode?.kind === "bind"
                    ? `Bind ${mode.integration.displayName} → ${mode.project.name}`
                    : `Filter & Settings · ${mode?.binding.label ?? ""}`}
              </DrawerTitle>
            </div>
            <DrawerDescription className="text-xs text-[var(--text-muted)] mt-1">
              {mode?.kind === "duplicate"
                ? "Reuses the exact same authenticated account with its own filters & independent sync watermark."
                : "Configure which repos, Jira boards, task lists, Devin defaults, or Slack channels belong to this board."}
            </DrawerDescription>
          </div>
          <DrawerClose
            aria-label="Close filter drawer"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </DrawerClose>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4">
          {mode?.kind === "duplicate" && (
            <div>
              <label
                htmlFor="dup-target-board"
                className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5"
              >
                Destination Project / Board
              </label>
              <select
                id="dup-target-board"
                value={targetProjectId}
                onChange={(e) => setTargetProjectId(e.target.value)}
                className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]"
              >
                {mode.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.id === mode.sourceProject.id ? " (Same Board — Second Filter)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label
              htmlFor="binding-label"
              className="block text-xs font-semibold text-[var(--text-secondary)] mb-1.5"
            >
              Binding Label
            </label>
            <input
              id="binding-label"
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. GitHub — Work Repos"
              className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]"
            />
          </div>

          {/* Provider-Specific Filters */}
          {provider === "github" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-secondary)]">
                    Filter Repositories ({selectedRepos.length} selected)
                  </span>
                  <button
                    type="button"
                    onClick={() => void resourcesQuery.refetch()}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    <RefreshCw className="size-3" strokeWidth={1.75} />
                    Refresh
                  </button>
                </div>
                {resourcesQuery.isLoading ? (
                  <div className="text-xs text-[var(--text-muted)] py-2">
                    Loading accessible GitHub repositories…
                  </div>
                ) : githubRepos.length > 0 ? (
                  <div className="max-h-44 overflow-y-auto overscroll-contain rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-2 space-y-1">
                    {githubRepos.map((repo) => {
                      const checked = selectedRepos.includes(repo.id);
                      return (
                        <label
                          key={repo.id}
                          className="flex items-center gap-2 rounded-[6px] px-2 py-1 text-xs hover:bg-[var(--surface-hover)] cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleItem(selectedRepos, repo.id, setSelectedRepos)}
                          />
                          <span className="font-mono text-[12px] text-[var(--text-primary)] truncate">
                            {repo.name}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {resourcesQuery.data?.warning ||
                      "Add repo names manually below (owner/repo), or leave empty to sync all repos."}
                  </p>
                )}

                <div className="flex gap-2">
                  <input
                    type="text"
                    value={manualRepo}
                    onChange={(e) => setManualRepo(e.target.value)}
                    placeholder="Add owner/repo manually"
                    className="flex-1 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                  />
                  <MarbleButton
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const clean = manualRepo.trim();
                      if (clean && !selectedRepos.includes(clean)) {
                        setSelectedRepos([...selectedRepos, clean]);
                      }
                      setManualRepo("");
                    }}
                  >
                    Add
                  </MarbleButton>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="bf-gh-labels"
                    className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                  >
                    Include Labels (CSV)
                  </label>
                  <input
                    id="bf-gh-labels"
                    type="text"
                    value={labelsRaw}
                    onChange={(e) => setLabelsRaw(e.target.value)}
                    placeholder="bug, priority"
                    className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="bf-gh-exclude-labels"
                    className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                  >
                    Exclude Labels (CSV)
                  </label>
                  <input
                    id="bf-gh-exclude-labels"
                    type="text"
                    value={excludeLabelsRaw}
                    onChange={(e) => setExcludeLabelsRaw(e.target.value)}
                    placeholder="wontfix, bot"
                    className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="bf-gh-orgs"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Organizations (CSV)
                </label>
                <input
                  id="bf-gh-orgs"
                  type="text"
                  value={orgsRaw}
                  onChange={(e) => setOrgsRaw(e.target.value)}
                  placeholder="e.g. acme-corp"
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                />
              </div>

              <div>
                <label
                  htmlFor="bf-gh-query"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Custom GitHub Search Query (optional)
                </label>
                <input
                  id="bf-gh-query"
                  type="text"
                  value={customQuery}
                  onChange={(e) => setCustomQuery(e.target.value)}
                  placeholder="e.g. state:open label:frontend"
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 font-mono text-xs"
                />
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includePrs}
                    onChange={(e) => setIncludePrs(e.target.checked)}
                  />
                  Pull Requests
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeIssues}
                    onChange={(e) => setIncludeIssues(e.target.checked)}
                  />
                  Issues
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyAuthored}
                    onChange={(e) => setOnlyAuthored(e.target.checked)}
                  />
                  Only Authored by Me
                </label>
              </div>
            </div>
          )}

          {provider === "jira" && (
            <div className="space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-secondary)]">
                    Connect One or More Jira Boards ({selectedBoardIds.length} selected)
                  </span>
                  <button
                    type="button"
                    onClick={() => void resourcesQuery.refetch()}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    <RefreshCw className="size-3" strokeWidth={1.75} />
                    Refresh Boards
                  </button>
                </div>
                {resourcesQuery.isLoading ? (
                  <div className="text-xs text-[var(--text-muted)] py-2">
                    Discovering Jira Agile boards…
                  </div>
                ) : jiraBoards.length > 0 ? (
                  <div className="max-h-44 overflow-y-auto overscroll-contain rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-2 space-y-1">
                    {jiraBoards.map((board) => {
                      const bid = Number(board.id);
                      const checked = selectedBoardIds.includes(bid);
                      return (
                        <label
                          key={board.id}
                          className="flex items-center justify-between gap-2 rounded-[6px] px-2 py-1.5 text-xs hover:bg-[var(--surface-hover)] cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleItem(selectedBoardIds, bid, setSelectedBoardIds)
                              }
                            />
                            <span className="font-semibold text-[var(--text-primary)] truncate">
                              {board.name}
                            </span>
                          </span>
                          {board.subtitle && (
                            <span className="font-mono text-[10px] text-[var(--text-muted)] shrink-0">
                              {board.subtitle}
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {resourcesQuery.data?.warning ||
                      "No Jira Agile boards returned — use Project Keys or Custom JQL below."}
                  </p>
                )}
              </div>

              {jiraProjects.length > 0 && (
                <div className="space-y-1.5">
                  <span className="text-xs font-semibold text-[var(--text-secondary)]">
                    Or Filter by Jira Project Keys
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {jiraProjects.map((jp) => {
                      const active = selectedProjectKeys.includes(jp.id);
                      return (
                        <button
                          key={jp.id}
                          type="button"
                          onClick={() =>
                            toggleItem(selectedProjectKeys, jp.id, setSelectedProjectKeys)
                          }
                          className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border transition-colors cursor-pointer ${
                            active
                              ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                              : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {jp.id}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="bf-jira-jql"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Custom JQL Filter (optional)
                </label>
                <input
                  id="bf-jira-jql"
                  type="text"
                  value={customJql}
                  onChange={(e) => setCustomJql(e.target.value)}
                  placeholder="e.g. project IN (PLAT, MOBILE) AND statusCategory != Done"
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 font-mono text-xs"
                />
              </div>

              <div className="flex flex-wrap gap-4">
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyOpenSprints}
                    onChange={(e) => setOnlyOpenSprints(e.target.checked)}
                  />
                  Only Open Sprints
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyAssignedToMe}
                    onChange={(e) => setOnlyAssignedToMe(e.target.checked)}
                  />
                  Assigned to Me Only
                </label>
              </div>
            </div>
          )}

          {provider === "gtasks" && (
            <div className="space-y-2">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">
                Google Task Lists ({selectedTaskListIds.length} selected)
              </span>
              {gtasksLists.length > 0 ? (
                <div className="max-h-48 overflow-y-auto overscroll-contain rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-2 space-y-1">
                  {gtasksLists.map((list) => (
                    <label
                      key={list.id}
                      className="flex items-center gap-2 rounded-[6px] px-2 py-1.5 text-xs hover:bg-[var(--surface-hover)] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={selectedTaskListIds.includes(list.id)}
                        onChange={() =>
                          toggleItem(selectedTaskListIds, list.id, setSelectedTaskListIds)
                        }
                      />
                      <span className="text-[var(--text-primary)]">{list.name}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-muted)]">
                  Leave unselected to sync your primary Google Tasks list.
                </p>
              )}
            </div>
          )}

          {provider === "devin" && (
            <div className="space-y-3">
              <DevinRepoPicker
                id="bf-devin-repos"
                label="Default Repositories for this Board"
                value={devinRepos}
                onChange={setDevinRepos}
                projectId={targetProjectId || undefined}
                integrationId={integrationId}
                includeUnfiltered
                compact
              />
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="bf-devin-playbook"
                    className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                  >
                    Default Playbook ID
                  </label>
                  <input
                    id="bf-devin-playbook"
                    type="text"
                    value={devinPlaybookId}
                    onChange={(e) => setDevinPlaybookId(e.target.value)}
                    placeholder="Optional playbook_id"
                    className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label
                    htmlFor="bf-devin-mode"
                    className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                  >
                    Default Mode
                  </label>
                  <select
                    id="bf-devin-mode"
                    value={devinMode}
                    onChange={(e) => setDevinMode(e.target.value as DevinRunMode)}
                    className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                  >
                    <option value="normal">Normal</option>
                    <option value="fast">Fast</option>
                    <option value="lite">Lite</option>
                  </select>
                </div>
              </div>
              <div>
                <label
                  htmlFor="bf-devin-context"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Board Prompt Context (injected into every Devin session)
                </label>
                <textarea
                  id="bf-devin-context"
                  rows={3}
                  value={devinPromptContext}
                  onChange={(e) => setDevinPromptContext(e.target.value)}
                  placeholder="e.g. Always run pnpm typecheck and open PR against staging branch."
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                />
              </div>

              <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3 space-y-2.5">
                <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--accent-brand)]">
                  Devin Bot Routing Rules (Org Isolation)
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="bf-devin-bot-repos"
                      className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1"
                    >
                      Route Repos (CSV)
                    </label>
                    <input
                      id="bf-devin-bot-repos"
                      type="text"
                      value={devinBotRouteReposRaw}
                      onChange={(e) => setDevinBotRouteReposRaw(e.target.value)}
                      placeholder="owner/repo-a, owner/repo-b"
                      className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="bf-devin-bot-tags"
                      className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1"
                    >
                      Route Tags (CSV)
                    </label>
                    <input
                      id="bf-devin-bot-tags"
                      type="text"
                      value={devinBotRouteTagsRaw}
                      onChange={(e) => setDevinBotRouteTagsRaw(e.target.value)}
                      placeholder="holiday-bot, indie"
                      className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>
                <div>
                  <label
                    htmlFor="bf-devin-bot-prefixes"
                    className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1"
                  >
                    Route Title Prefixes (CSV)
                  </label>
                  <input
                    id="bf-devin-bot-prefixes"
                    type="text"
                    value={devinBotRoutePrefixesRaw}
                    onChange={(e) => setDevinBotRoutePrefixesRaw(e.target.value)}
                    placeholder="[HobbyLab], [HolidayBot]"
                    className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
            </div>
          )}

          {provider === "t3code" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">
                  Default T3 Code Settings for this Board
                </span>
                <button
                  type="button"
                  onClick={() => void t3WorkspaceQuery.refetch()}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                >
                  <RefreshCw className="size-3" strokeWidth={1.75} />
                  Refresh
                </button>
              </div>
              <div>
                <label
                  htmlFor="bf-t3-env"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Default Target PC / Environment
                </label>
                <select
                  id="bf-t3-env"
                  value={t3EnvironmentId}
                  onChange={(e) => {
                    setT3EnvironmentId(e.target.value);
                    setT3ProjectId("");
                  }}
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-2 text-xs"
                >
                  <option value="">Default (Primary PC)</option>
                  {(t3Workspace?.environments ?? []).map((env) => (
                    <option key={env.environmentId} value={env.environmentId}>
                      {env.label} {env.isLocal ? "(Local)" : "(Peer)"} · {env.status}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="bf-t3-project"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Default T3 Project / Repo Folder
                </label>
                <select
                  id="bf-t3-project"
                  value={t3ProjectId}
                  onChange={(e) => setT3ProjectId(e.target.value)}
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-2 text-xs"
                >
                  <option value="">Scratch / Default workspace</option>
                  {(t3Workspace?.projects ?? []).map((proj) => (
                    <option key={proj.projectId} value={proj.projectId}>
                      {proj.title}
                      {proj.repoFullName ? ` (${proj.repoFullName})` : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label
                    htmlFor="bf-t3-provider"
                    className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                  >
                    Default Agent Harness
                  </label>
                  <select
                    id="bf-t3-provider"
                    value={t3ProviderInstanceId}
                    onChange={(e) => {
                      setT3ProviderInstanceId(e.target.value);
                      setT3Model("");
                    }}
                    className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-2 text-xs"
                  >
                    <option value="">T3 Code default</option>
                    {(t3Workspace?.providers ?? []).map((p) => (
                      <option key={p.instanceId} value={p.instanceId}>
                        {p.label} ({p.driverKind})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="bf-t3-model"
                    className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                  >
                    Default Model
                  </label>
                  <select
                    id="bf-t3-model"
                    value={t3Model}
                    onChange={(e) => setT3Model(e.target.value)}
                    className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-2 text-xs"
                  >
                    <option value="">Harness default</option>
                    {(selectedT3Provider?.models ?? []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label
                  htmlFor="bf-t3-runtime"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Default Runtime Mode
                </label>
                <select
                  id="bf-t3-runtime"
                  value={t3RuntimeMode}
                  onChange={(e) =>
                    setT3RuntimeMode(
                      e.target.value as
                        | "approval-required"
                        | "auto-accept-edits"
                        | "auto"
                        | "full-access"
                        | "",
                    )
                  }
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-2 text-xs"
                >
                  <option value="">Auto-accept edits (default)</option>
                  <option value="auto-accept-edits">Auto-accept edits</option>
                  <option value="auto">Auto</option>
                  <option value="approval-required">Approval required</option>
                  <option value="full-access">Full access</option>
                </select>
              </div>
              <div>
                <label
                  htmlFor="bf-t3-context"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Board Prompt Context (injected into every T3 Code thread)
                </label>
                <textarea
                  id="bf-t3-context"
                  rows={3}
                  value={devinPromptContext}
                  onChange={(e) => setDevinPromptContext(e.target.value)}
                  placeholder="e.g. Always run pnpm typecheck and open PR against staging branch."
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          )}

          {provider === "slack" && (
            <div className="space-y-3">
              {mode?.kind === "bind" && mode.integration.slackMeta?.deliveryMode === "webhook" && (
                <div className="rounded-[10px] border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                  This Slack connection uses an <strong>Incoming Webhook</strong> — updates for this
                  board will post directly to that webhook&apos;s configured channel.
                </div>
              )}
              {mode?.kind === "bind" && mode.integration.slackMeta?.teamName && (
                <div className="text-[11px] text-[var(--text-muted)]">
                  Workspace:{" "}
                  <strong className="text-[var(--text-primary)]">
                    {mode.integration.slackMeta.teamName}
                  </strong>
                  {mode.integration.slackMeta.teamId
                    ? ` (${mode.integration.slackMeta.teamId})`
                    : ""}
                </div>
              )}
              <div>
                <label
                  htmlFor="bf-slack-channel"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Default Target Channel for this Board
                </label>
                {slackChannels.length > 0 ? (
                  <select
                    id="bf-slack-channel"
                    value={slackDefaultChannel}
                    onChange={(e) => setSlackDefaultChannel(e.target.value)}
                    className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-2 text-xs"
                  >
                    <option value="">Use Slack integration default</option>
                    {slackChannels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        {ch.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="bf-slack-channel"
                    type="text"
                    value={slackDefaultChannel}
                    onChange={(e) => setSlackDefaultChannel(e.target.value)}
                    placeholder="#eng-standup or C01234567"
                    className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                  />
                )}
              </div>
              <div>
                <label
                  htmlFor="bf-slack-routes"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Auto-Route Slack Channel IDs to this Board (CSV)
                </label>
                <input
                  id="bf-slack-routes"
                  type="text"
                  value={slackRouteChannelsRaw}
                  onChange={(e) => setSlackRouteChannelsRaw(e.target.value)}
                  placeholder="C01234567, C09876543"
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
              <div>
                <label
                  htmlFor="bf-slack-tone"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Default Update Tone Override
                </label>
                <select
                  id="bf-slack-tone"
                  value={slackToneOverride}
                  onChange={(e) => setSlackToneOverride(e.target.value as ProjectUpdateTone | "")}
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                >
                  <option value="">Use board profile default</option>
                  <option value="office_standup">Office Standup</option>
                  <option value="client_update">Client Weekly Digest</option>
                  <option value="devlog">Indie Devlog</option>
                  <option value="async_handoff">Async Handoff</option>
                  <option value="blocker_escalation">Blocker Escalation</option>
                  <option value="weekend_resume">Weekend Resume</option>
                </select>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={slackRequireApproval}
                  onChange={(e) => setSlackRequireApproval(e.target.checked)}
                />
                Require DM approval before posting updates to this channel
              </label>
            </div>
          )}

          {provider === "mcp" && (
            <div className="space-y-3">
              <div>
                <label
                  htmlFor="bf-mcp-meeting"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Meeting / Topic Keyword Filter
                </label>
                <input
                  id="bf-mcp-meeting"
                  type="text"
                  value={meetingFilter}
                  onChange={(e) => setMeetingFilter(e.target.value)}
                  placeholder="e.g. Acme Sync"
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div>
                <label
                  htmlFor="bf-mcp-tool"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Override Tool Name (optional)
                </label>
                <input
                  id="bf-mcp-tool"
                  type="text"
                  value={toolName}
                  onChange={(e) => setToolName(e.target.value)}
                  placeholder="e.g. list_issues"
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
              <div>
                <label
                  htmlFor="bf-mcp-args"
                  className="block text-[11px] font-semibold text-[var(--text-secondary)] mb-1"
                >
                  Tool Arguments JSON (optional)
                </label>
                <textarea
                  id="bf-mcp-args"
                  rows={2}
                  value={toolArgsJson}
                  onChange={(e) => setToolArgsJson(e.target.value)}
                  placeholder='{"team": "platform"}'
                  className="w-full rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={aiBrainEnabled}
                  onChange={(e) => setAiBrainEnabled(e.target.checked)}
                />
                Allow AI Brain to query this MCP server inside this board
              </label>
            </div>
          )}
        </div>

        <div className="shrink-0 px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--surface-sidebar-footer)] flex items-center justify-end gap-2">
          <MarbleButton variant="outline" size="sm" onClick={onClose}>
            Cancel
          </MarbleButton>
          <MarbleButton
            variant="primary"
            size="sm"
            disabled={saveMutation.isPending}
            onClick={() => saveMutation.mutate()}
          >
            {saveMutation.isPending && <ActionSpinner size="sm" />}
            <span>
              {mode?.kind === "duplicate"
                ? "Duplicate Binding"
                : mode?.kind === "bind"
                  ? "Bind to Board"
                  : "Save Filters"}
            </span>
          </MarbleButton>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
