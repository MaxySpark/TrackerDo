import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type {
  ExternalTask,
  IntegrationProvider,
  KanbanStatus,
  TaskLinkRelation,
  TaskPriority,
} from "@trackerdo/api-contract";
import { EmptyStateCard, MarbleButton, MarbleCard, MarbleDatePicker } from "@trackerdo/ui";
import { Input } from "@ui-sdk/react/input";
import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuTrigger } from "@ui-sdk/react/menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIcon,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/react/select";
import { toast } from "@ui-sdk/react/toast";
import {
  Archive,
  ArchiveRestore,
  CalendarDays,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Clock,
  Columns3,
  Cpu,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Link2,
  List,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Unlink,
  X,
  XCircle,
} from "lucide-react";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { formatDevinStatus, getDevinPhase } from "../components/DevinSessionPanel.js";
import { ProviderGlyph } from "../components/IntegrationControls.js";
import {
  KANBAN_COLUMNS,
  normalizeKanbanStatus,
  parseTaskMetadata,
  TaskDetailDrawer,
  type TaskDrawerTab,
} from "../components/TaskDetailDrawer.js";
import {
  getTaskSourceDescriptor,
  PersonalTaskGlyph,
  PRIORITY_OPTIONS,
  TaskDueDateBadge,
  TaskPriorityBadge,
  TaskSourceIdentity,
} from "../components/TaskSourceBadge.js";
import { trackEvent } from "../lib/analytics.js";
import { runApi } from "../lib/api-client.js";
import { formatShortExternalId, parseGitHubPrMeta } from "../lib/github-pr.js";
import { useProjectScope } from "../lib/project-scope.js";
import { useTimePreferences } from "../lib/time-preferences.js";
import { markdownToPlainText, markdownToTipTapJson } from "../lib/webmcp/content.js";
import { useWebMcpPageContext, useWebMcpTools } from "../lib/webmcp/index.js";

type TaskFilter =
  | IntegrationProvider
  | "all"
  | "personal"
  | "github_prs"
  | "github_issues"
  | "archived";
type ViewMode = "kanban" | "list";

function formatShortSyncDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  // Date-only source timestamps stored at UTC midnight render cleanly as "Nov 9"
  if (/T00:00:00(?:\.000)?Z$/i.test(iso)) {
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  }
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const FILTERS: { value: TaskFilter; label: string }[] = [
  { value: "all", label: "All sources" },
  { value: "personal", label: "Personal" },
  { value: "github_prs", label: "Pull Requests" },
  { value: "github_issues", label: "GitHub Issues" },
  { value: "jira", label: "Jira" },
  { value: "gtasks", label: "Google Tasks" },
  { value: "mcp", label: "Custom MCP" },
];

const KANBAN_STATUS_ITEMS = KANBAN_COLUMNS.map((col) => ({
  value: col.id,
  label: col.label,
}));

const STATUS_TRIGGER_CLASSES: Record<KanbanStatus, string> = {
  todo: "border-[var(--border-strong)] bg-[var(--surface-card)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]",
  in_progress:
    "border-[var(--accent-blue)]/35 bg-[var(--accent-blue-soft)] text-[var(--accent-blue)] hover:bg-[var(--accent-blue-soft)]",
  in_review:
    "border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] hover:bg-[var(--accent-brand)]/18",
  done: "border-emerald-500/35 bg-emerald-500/12 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-500/18",
};

function TaskStatusSelect({
  value,
  taskTitle,
  disabled,
  onChange,
}: {
  value: KanbanStatus;
  taskTitle: string;
  disabled?: boolean;
  onChange: (status: KanbanStatus) => void;
}) {
  const currentCol = KANBAN_COLUMNS.find((c) => c.id === value) ?? KANBAN_COLUMNS[0];

  return (
    <Select<KanbanStatus>
      items={KANBAN_STATUS_ITEMS}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next && next !== value) {
          onChange(next);
        }
      }}
    >
      <SelectTrigger
        aria-label={`Status for ${taskTitle}`}
        className={`inline-flex h-9 sm:h-8 min-w-[132px] items-center justify-between gap-2 rounded-[8px] border px-2.5 text-xs font-semibold shadow-[0_1px_2px_rgba(9,12,29,0.03)] transition-colors duration-150 cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] data-open:border-[var(--accent-brand)] disabled:opacity-50 disabled:cursor-not-allowed ${STATUS_TRIGGER_CLASSES[value]}`}
      >
        {(state) => (
          <>
            <span className="inline-flex items-center gap-2 min-w-0">
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${currentCol?.dotClass ?? "bg-[var(--text-muted)]"}`}
                aria-hidden="true"
              />
              <SelectValue className="truncate" />
            </span>
            <ChevronDown
              className={`h-3.5 w-3.5 shrink-0 opacity-70 transition-transform duration-150 ${
                state.open ? "rotate-180" : ""
              }`}
              aria-hidden="true"
            />
          </>
        )}
      </SelectTrigger>

      {/* Concentric radius: 7px inner item + 4px padding + 1px border = 12px */}
      <SelectContent
        side="bottom"
        align="end"
        sideOffset={6}
        collisionPadding={12}
        className="m-0 min-w-[max(168px,var(--anchor-width))] overscroll-contain space-y-0.5 rounded-[12px] border border-transparent bg-[var(--surface-card)] p-1 text-[var(--text-primary)] shadow-[var(--shadow-border),0_12px_30px_-6px_rgba(15,23,42,0.16)] dark:shadow-[var(--shadow-border),0_14px_34px_-6px_rgba(0,0,0,0.56)] outline-none origin-(--transform-origin) transition-[opacity,transform] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none"
      >
        {KANBAN_COLUMNS.map((col) => (
          <SelectItem
            key={col.id}
            value={col.id}
            label={col.label}
            className="flex w-full items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer select-none outline-none transition-colors data-selected:font-semibold data-selected:bg-[var(--accent-brand-soft)] data-selected:text-[var(--accent-brand-text)] data-highlighted:bg-[var(--surface-hover)] data-highlighted:text-[var(--text-primary)]"
          >
            <SelectItemIcon className="inline-flex items-center justify-center">
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${col.dotClass}`}
                aria-hidden="true"
              />
            </SelectItemIcon>
            <span className="flex-1 text-left">{col.label}</span>
            <SelectItemIndicator className="inline-flex items-center text-[var(--accent-brand)]">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            </SelectItemIndicator>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function TasksPage() {
  const navigate = useNavigate();
  const search = useSearch({ from: "/tasks" });
  const queryClient = useQueryClient();
  const { queryProjectId, activeProject } = useProjectScope();
  const [viewMode, setViewMode] = useState<ViewMode>("kanban");
  const [filter, setFilter] = useState<TaskFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(search.taskId ?? null);
  const [selectedTaskTab, setSelectedTaskTab] = useState<TaskDrawerTab>(
    search.tab === "devin" ? "devin" : "details",
  );
  const [selectedTaskEditMode, setSelectedTaskEditMode] = useState(false);
  const [selectedDevinSessionId, setSelectedDevinSessionId] = useState<string | null>(
    search.sessionId ?? null,
  );
  const [confirmDeleteCardId, setConfirmDeleteCardId] = useState<string | null>(null);

  useEffect(() => {
    if (!search.taskId) return;
    setSelectedTaskId(search.taskId);
    setSelectedTaskTab(search.tab === "devin" ? "devin" : "details");
    setSelectedTaskEditMode(false);
    setSelectedDevinSessionId(search.sessionId ?? null);
  }, [search.taskId, search.tab, search.sessionId]);

  const openTaskDrawer = (taskId: string, tab: TaskDrawerTab = "details", editMode = false) => {
    setSelectedTaskTab(editMode ? "details" : tab);
    setSelectedTaskEditMode(editMode);
    setSelectedDevinSessionId(null);
    setSelectedTaskId(taskId);
  };

  const closeTaskDrawer = () => {
    setSelectedTaskId(null);
    setSelectedTaskEditMode(false);
    setSelectedDevinSessionId(null);
    if (search.taskId || search.tab || search.sessionId) {
      void navigate({ to: "/tasks", search: {}, replace: true });
    }
  };
  const [addingInColumn, setAddingInColumn] = useState<KanbanStatus | null>(null);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskDescription, setNewTaskDescription] = useState("");
  const [newTaskUrl, setNewTaskUrl] = useState("");
  const [newTaskPriority, setNewTaskPriority] = useState<TaskPriority | "">("");
  const [newTaskDueDate, setNewTaskDueDate] = useState("");
  const [newTaskMoreOpen, setNewTaskMoreOpen] = useState(false);
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<KanbanStatus | null>(null);
  const columnRefs = useRef<Partial<Record<KanbanStatus, HTMLElement | null>>>({});
  const columnScrollRefs = useRef<Partial<Record<KanbanStatus, HTMLDivElement | null>>>({});
  const { workdayTodayIso: today } = useTimePreferences();

  const scrollColumnToTop = (colId: KanbanStatus) => {
    const el = columnScrollRefs.current[colId];
    if (!el) return;
    const reduced =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  };

  const tasksQuery = useQuery({
    queryKey: ["tasks", "list", "all", queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.tasks.list({
          query: queryProjectId ? { projectId: queryProjectId } : {},
        }),
      ),
  });

  const archivedTasksQuery = useQuery({
    queryKey: ["tasks", "list", "archived", queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.tasks.list({
          query: queryProjectId
            ? { archived: "only", projectId: queryProjectId }
            : { archived: "only" },
        }),
      ),
  });

  const integrationsQuery = useQuery({
    queryKey: ["integrations", "list"],
    queryFn: () => runApi((api) => api.integrations.list()),
  });

  const devinSessionsQuery = useQuery({
    queryKey: ["devin", "sessions", queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.devin.listSessions({
          query: activeProject ? { projectId: activeProject.id } : {},
        }),
      ),
    refetchInterval: (query) => {
      const list = query.state.data ?? [];
      const hasActive = list.some((s) =>
        ["new", "working", "running", "blocked"].includes(s.status.toLowerCase()),
      );
      return hasActive ? 15_000 : 60_000;
    },
  });

  const latestDevinByTask = new Map(
    (devinSessionsQuery.data ?? [])
      .filter((s) => Boolean(s.taskId))
      .map((s) => [s.taskId as string, s]),
  );

  const githubIntegration = (integrationsQuery.data ?? []).find(
    (c) => c.provider === "github" && c.status === "connected",
  );

  const createTaskMutation = useMutation({
    mutationFn: (payload: {
      title: string;
      status: KanbanStatus;
      url?: string | null;
      description?: string | null;
      priority?: TaskPriority | null;
      dueDate?: string | null;
      projectId?: string | null;
    }) =>
      runApi((api) =>
        api.tasks.create({
          payload: {
            ...payload,
            projectId: payload.projectId ?? activeProject?.id,
          },
        }),
      ),
    onSuccess: async (created) => {
      trackEvent("task_created", { status: created.status });
      setNewTaskTitle("");
      setNewTaskDescription("");
      setNewTaskUrl("");
      setNewTaskPriority("");
      setNewTaskDueDate("");
      setAddingInColumn(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
      ]);
      toast.success(`Created ${created.externalId}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to create task");
    },
  });

  const updateTaskMutation = useMutation({
    mutationFn: ({
      taskId,
      payload,
    }: {
      taskId: string;
      payload: {
        title?: string;
        status?: KanbanStatus;
        url?: string | null;
        description?: string | null;
        priority?: TaskPriority | null;
        dueDate?: string | null;
        projectId?: string | null;
        archived?: boolean;
      };
    }) =>
      runApi((api) =>
        api.tasks.update({
          params: { taskId },
          payload,
        }),
      ),
    onSuccess: async (updated) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
      ]);
      toast.success(`Updated ${formatShortExternalId(updated.externalId)}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update task");
    },
  });

  const archiveTaskMutation = useMutation({
    mutationFn: ({ taskId, archived }: { taskId: string; archived: boolean }) =>
      runApi((api) =>
        api.tasks.update({
          params: { taskId },
          payload: { archived },
        }),
      ),
    onSuccess: async (updated, { archived }) => {
      setConfirmDeleteCardId((cur) => (cur === updated.id ? null : cur));
      if (
        selectedTaskId === updated.id &&
        ((archived && filter !== "archived") || (!archived && filter === "archived"))
      ) {
        closeTaskDrawer();
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
      ]);
      const shortId = formatShortExternalId(updated.externalId);
      toast.success(archived ? `Archived ${shortId}` : `Restored ${shortId} to board`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update archive state");
    },
  });

  const deleteTaskMutation = useMutation({
    mutationFn: (taskId: string) => runApi((api) => api.tasks.remove({ params: { taskId } })),
    onSuccess: async (_res, deletedTaskId) => {
      setConfirmDeleteCardId((cur) => (cur === deletedTaskId ? null : cur));
      if (selectedTaskId === deletedTaskId) {
        closeTaskDrawer();
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["notifications"] }),
      ]);
      toast.success("Removed from your task board");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete task");
    },
  });

  const linkRelatedTaskMutation = useMutation({
    mutationFn: ({
      taskId,
      targetTaskId,
      relation,
    }: {
      taskId: string;
      targetTaskId: string;
      relation?: TaskLinkRelation;
    }) =>
      runApi((api) =>
        api.tasks.linkTask({
          params: { taskId },
          payload: { targetTaskId, relation },
        }),
      ),
    onSuccess: async (linked) => {
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      toast.success(`Linked ${formatShortExternalId(linked.externalId)}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to link tasks");
    },
  });

  const unlinkRelatedTaskMutation = useMutation({
    mutationFn: ({
      taskId,
      relatedTaskId,
      label,
    }: {
      taskId: string;
      relatedTaskId: string;
      label: string;
    }) =>
      runApi((api) => api.tasks.unlinkTask({ params: { taskId, relatedTaskId } })).then(
        () => label,
      ),
    onSuccess: async (label) => {
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      toast.success(`Unlinked ${label}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to unlink task");
    },
  });

  const mergeTaskMutation = useMutation({
    mutationFn: ({
      targetTaskId,
      sourceTaskId,
      title,
      description,
      status,
      priority,
      dueDate,
      url,
    }: {
      targetTaskId: string;
      sourceTaskId: string;
      title?: string;
      description?: string | null;
      status?: KanbanStatus;
      priority?: TaskPriority | null;
      dueDate?: string | null;
      url?: string | null;
    }) =>
      runApi((api) =>
        api.tasks.merge({
          params: { taskId: targetTaskId },
          payload: { sourceTaskId, title, description, status, priority, dueDate, url },
        }),
      ),
    onSuccess: async (res) => {
      setSelectedTaskId(res.task.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["notifications"] }),
      ]);
      const movedParts = [
        res.movedComments > 0
          ? `${res.movedComments} comment${res.movedComments === 1 ? "" : "s"}`
          : null,
        res.movedPrLinks > 0 ? `${res.movedPrLinks} PR${res.movedPrLinks === 1 ? "" : "s"}` : null,
        res.movedWorklogLinks > 0
          ? `${res.movedWorklogLinks} worklog link${res.movedWorklogLinks === 1 ? "" : "s"}`
          : null,
        res.movedDevinSessions > 0
          ? `${res.movedDevinSessions} Devin session${res.movedDevinSessions === 1 ? "" : "s"}`
          : null,
        res.movedTaskLinks > 0
          ? `${res.movedTaskLinks} task link${res.movedTaskLinks === 1 ? "" : "s"}`
          : null,
      ].filter(Boolean);
      toast.success(
        `Merged into ${formatShortExternalId(res.task.externalId)}${movedParts.length > 0 ? ` (${movedParts.join(", ")} moved)` : ""}`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to merge tasks");
    },
  });

  const updateStatusMutation = useMutation({
    mutationFn: ({ taskId, status }: { taskId: string; status: KanbanStatus }) =>
      runApi((api) =>
        api.tasks.updateStatus({
          params: { taskId },
          payload: { status },
        }),
      ),
    onMutate: async ({ taskId, status }) => {
      const cacheKey = ["tasks", "list", "all", queryProjectId ?? "all"] as const;
      await queryClient.cancelQueries({ queryKey: cacheKey });
      const prev = queryClient.getQueryData<ExternalTask[]>(cacheKey);
      if (prev) {
        queryClient.setQueryData<ExternalTask[]>(
          cacheKey,
          prev.map((t) => (t.id === taskId ? { ...t, status } : t)),
        );
      }
      return { prev, cacheKey };
    },
    onSuccess: (_res, { status }) => {
      trackEvent("task_status_changed", { to_status: status });
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.prev && ctx.cacheKey) {
        queryClient.setQueryData(ctx.cacheKey, ctx.prev);
      }
      toast.error(err instanceof Error ? err.message : "Failed to update task status");
    },
    onSettled: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
      ]);
    },
  });

  const syncGitHubMutation = useMutation({
    mutationFn: (integrationId: string) =>
      runApi((api) =>
        api.integrations.syncGitHub({
          params: { id: integrationId },
          payload: { days: 30, includeIssues: true },
        }),
      ),
    onSuccess: async (res) => {
      trackEvent("integration_synced", {
        provider: "github",
        items_synced: res.prsSynced + res.issuesSynced,
      });
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      const sinceLabel = formatShortSyncDate(res.syncedSince);
      const removedSuffix =
        res.prsRemoved && res.prsRemoved > 0
          ? ` · removed ${res.prsRemoved} non-authored ${res.prsRemoved === 1 ? "PR" : "PRs"}`
          : "";
      toast.success(
        `Synced ${res.prsSynced} PRs & ${res.issuesSynced} issues${res.login ? ` for @${res.login}` : ""}${sinceLabel ? ` (since ${sinceLabel})` : ""}${res.autoLinkedCount > 0 ? ` · ${res.autoLinkedCount} auto-linked` : ""}${removedSuffix}`,
      );
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.error(err instanceof Error ? err.message : "Failed to sync GitHub PRs");
    },
  });

  const syncMutation = useMutation({
    mutationFn: async () => {
      const providerPayload =
        filter === "all" || filter === "personal" || filter === "archived"
          ? {}
          : filter === "github_prs" || filter === "github_issues"
            ? { provider: "github" as const }
            : { provider: filter };
      const started = activeProject
        ? await runApi((api) =>
            api.projects.sync({
              params: { id: activeProject.id },
              payload: {},
            }),
          )
        : await runApi((api) => api.integrations.triggerSync({ payload: providerPayload }));

      let finalStatus: {
        status: string;
        error: string | null;
        tasksSynced?: number;
        failedCount?: number;
        failures?: ReadonlyArray<{ displayName: string; error: string }>;
      } | null = null;

      for (let attempt = 0; attempt < 35; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 1200 : 2000));
        try {
          const check = await runApi((api) =>
            api.integrations.syncStatus({ params: { workflowId: started.workflowId } }),
          );
          finalStatus = check;
          if (
            check.status === "complete" ||
            check.status === "errored" ||
            check.status === "terminated"
          ) {
            break;
          }
        } catch {
          // Keep polling while workflow initializes
        }
      }

      return { workflowId: started.workflowId, finalStatus };
    },
    onSuccess: async ({ workflowId, finalStatus }) => {
      trackEvent("integration_synced", {
        provider: filter === "github_prs" || filter === "github_issues" ? "github" : filter,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["integrations", "list"] }),
        queryClient.invalidateQueries({ queryKey: ["notifications"] }),
      ]);

      if (!finalStatus) {
        toast.info(`Sync still running in background (${workflowId.slice(0, 12)})`);
        return;
      }

      if (finalStatus.status === "errored" || finalStatus.status === "terminated") {
        toast.error(finalStatus.error || "Background sync workflow failed.");
        return;
      }

      const failures = finalStatus.failures ?? [];
      if (failures.length > 0) {
        const first = failures[0];
        toast.error(
          failures.length === 1 && first
            ? `${first.displayName}: ${first.error}`
            : `${failures.length} sources need attention (${failures.map((f) => f.displayName).join(", ")}). Open Integrations for details.`,
        );
        return;
      }

      const count = finalStatus.tasksSynced ?? 0;
      toast.success(
        count > 0
          ? `Sync complete — pulled ${count} ${count === 1 ? "item" : "items"}`
          : "Sync complete — already up to date",
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Sync failed");
    },
  });

  const linkMutation = useMutation({
    mutationFn: async ({ taskId, date = today }: { taskId: string; date?: string }) => {
      const targetTask = (tasksQuery.data ?? []).find((t) => t.id === taskId);
      const targetProjId = targetTask?.projectId ?? queryProjectId ?? undefined;
      const linked = await runApi((api) =>
        api.tasks.linkToWorklog({
          params: { date },
          payload: { taskId, hoursSpent: 1, projectId: targetProjId },
        }),
      );
      return { linked, date };
    },
    onSuccess: async ({ linked, date }) => {
      trackEvent("task_linked_to_worklog", {
        source: "tasks",
        provider: linked.task.provider,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      ]);
      toast.success(`Linked ${formatShortExternalId(linked.task.externalId)} to ${date}'s worklog`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to link task");
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: ({
      taskId,
      date,
      externalId,
    }: {
      taskId: string;
      date: string;
      externalId: string;
    }) =>
      runApi((api) =>
        api.tasks.unlinkFromWorklog({
          params: { date, taskId },
          query: queryProjectId ? { projectId: queryProjectId } : {},
        }),
      ).then(() => ({
        date,
        externalId,
      })),
    onSuccess: async ({ date, externalId }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      ]);
      toast.success(`Unlinked ${formatShortExternalId(externalId)} from ${date}'s worklog`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to unlink task");
    },
  });

  const linkPrMutation = useMutation({
    mutationFn: ({
      taskId,
      prTaskId,
      prUrl,
    }: {
      taskId: string;
      prTaskId?: string;
      prUrl?: string;
    }) =>
      runApi((api) =>
        api.tasks.linkPrToTask({
          params: { taskId },
          payload: { prTaskId, prUrl },
        }),
      ),
    onSuccess: async (pr) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
      ]);
      toast.success(`Attached PR ${formatShortExternalId(pr.externalId)} (${pr.state})`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to attach GitHub PR");
    },
  });

  const unlinkPrMutation = useMutation({
    mutationFn: ({
      taskId,
      prTaskId,
      label,
    }: {
      taskId: string;
      prTaskId: string;
      label: string;
    }) =>
      runApi((api) => api.tasks.unlinkPrFromTask({ params: { taskId, prTaskId } })).then(
        () => label,
      ),
    onSuccess: async (label) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
      ]);
      toast.success(`Unlinked PR ${label}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to unlink PR");
    },
  });

  const allTasks = tasksQuery.data ?? [];
  const archivedTasks = archivedTasksQuery.data ?? [];
  const isArchivedView = filter === "archived";
  const sourceTasks = isArchivedView ? archivedTasks : allTasks;
  const allPrTasks = allTasks.filter((t) => Boolean(parseGitHubPrMeta(t)));
  const selectedTask =
    allTasks.find((t) => t.id === selectedTaskId) ??
    archivedTasks.find((t) => t.id === selectedTaskId) ??
    null;

  const findTaskByRef = (ref: string | undefined): ExternalTask | null => {
    const raw = ref?.trim();
    if (!raw) return selectedTask;
    const needle = raw.toLowerCase();
    const pool = [...allTasks, ...archivedTasks];
    return (
      pool.find((t) => t.id.toLowerCase() === needle) ??
      pool.find(
        (t) =>
          t.externalId.toLowerCase() === needle ||
          formatShortExternalId(t.externalId).toLowerCase() === needle,
      ) ??
      pool.find((t) => t.title.toLowerCase().includes(needle)) ??
      null
    );
  };

  useWebMcpPageContext("/tasks", "Tasks", {
    viewMode,
    filter,
    searchQuery,
    totalTasks: allTasks.length,
    archivedCount: archivedTasks.length,
    selectedTaskId,
    selectedTaskTab,
  });

  useWebMcpTools("page-tasks", [
    {
      name: "trackerdo_tasks_list",
      title: "List Tasks",
      description:
        "Lists Kanban/external tasks with optional status, source filter, search query, and archived toggle.",
      category: "tasks",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["todo", "in_progress", "in_review", "done"],
          },
          source: {
            type: "string",
            enum: [
              "all",
              "personal",
              "github_prs",
              "github_issues",
              "jira",
              "gtasks",
              "mcp",
              "archived",
            ],
          },
          query: {
            type: "string",
            description: "Optional substring filter across title, ID, and description",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            default: 40,
          },
        },
        additionalProperties: false,
      },
      execute: (args) => {
        const src = (args.source as TaskFilter | undefined) ?? "all";
        const pool = src === "archived" ? archivedTasks : allTasks;
        const needle = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
        const limit = typeof args.limit === "number" ? Math.min(100, Math.max(1, args.limit)) : 40;
        const list = pool.filter((t) => {
          if (args.status && normalizeKanbanStatus(t.status) !== args.status) return false;
          if (src === "github_prs" && !parseGitHubPrMeta(t) && (t.linkedPrs?.length ?? 0) === 0) {
            return false;
          }
          if (src === "github_issues" && !(t.provider === "github" && !parseGitHubPrMeta(t))) {
            return false;
          }
          if (src === "personal") {
            const kind = getTaskSourceDescriptor(t).kind;
            if (kind !== "personal" && kind !== "alexa") return false;
          } else if (src === "jira" || src === "gtasks" || src === "mcp") {
            if (t.provider !== src) return false;
          }
          if (needle) {
            const hay = `${t.id} ${t.externalId} ${t.title} ${t.description ?? ""}`.toLowerCase();
            if (!hay.includes(needle)) return false;
          }
          return true;
        });
        return {
          total: list.length,
          items: list.slice(0, limit).map((t) => ({
            id: t.id,
            externalId: formatShortExternalId(t.externalId),
            title: t.title,
            status: normalizeKanbanStatus(t.status),
            priority: t.priority ?? null,
            dueDate: t.dueDate ?? null,
            provider: t.provider,
            linkedDates: t.linkedDates ?? [],
            linkedPrCount: t.linkedPrs?.length ?? 0,
            devinStatus: latestDevinByTask.get(t.id)?.status ?? null,
          })),
        };
      },
    },
    {
      name: "trackerdo_tasks_set_view",
      title: "Filter or Switch Tasks View",
      description:
        "Switches between Kanban and List view, changes the source filter, or updates the live search box on /tasks.",
      category: "tasks",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          viewMode: { type: "string", enum: ["kanban", "list"] },
          filter: {
            type: "string",
            enum: [
              "all",
              "personal",
              "github_prs",
              "github_issues",
              "jira",
              "gtasks",
              "mcp",
              "archived",
            ],
          },
          searchQuery: { type: "string" },
        },
        additionalProperties: false,
      },
      execute: (args) => {
        if (args.viewMode === "kanban" || args.viewMode === "list") setViewMode(args.viewMode);
        if (typeof args.filter === "string") setFilter(args.filter as TaskFilter);
        if (typeof args.searchQuery === "string") setSearchQuery(args.searchQuery);
        return {
          ok: true,
          viewMode: args.viewMode ?? viewMode,
          filter: args.filter ?? filter,
          searchQuery: typeof args.searchQuery === "string" ? args.searchQuery : searchQuery,
        };
      },
    },
    {
      name: "trackerdo_tasks_create",
      title: "Create Task",
      description: "Creates a new personal task on the Kanban board.",
      category: "tasks",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "Task title" },
          status: {
            type: "string",
            enum: ["todo", "in_progress", "in_review", "done"],
            default: "todo",
          },
          description: { type: "string" },
          priority: { type: "string", enum: ["urgent", "high", "medium", "low"] },
          dueDate: { type: "string", description: "Optional YYYY-MM-DD due date" },
          url: { type: "string", description: "Optional reference URL" },
        },
        required: ["title"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const created = await createTaskMutation.mutateAsync({
          title: String(args.title ?? "").trim(),
          status: (args.status as KanbanStatus) ?? "todo",
          description: typeof args.description === "string" ? args.description : null,
          priority: (args.priority as TaskPriority | undefined) ?? null,
          dueDate: typeof args.dueDate === "string" ? args.dueDate : null,
          url: typeof args.url === "string" ? args.url : null,
        });
        return {
          ok: true,
          id: created.id,
          externalId: created.externalId,
          title: created.title,
          status: created.status,
        };
      },
    },
    {
      name: "trackerdo_tasks_move_status",
      title: "Move Task Column",
      description:
        "Moves a task (by taskId, externalId, or title substring) to todo, in_progress, in_review, or done.",
      category: "tasks",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "Task ID, externalId, or title match" },
          status: { type: "string", enum: ["todo", "in_progress", "in_review", "done"] },
        },
        required: ["taskId", "status"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(String(args.taskId));
        if (!found) throw new Error(`Task "${String(args.taskId)}" not found.`);
        const status = args.status as KanbanStatus;
        await updateStatusMutation.mutateAsync({ taskId: found.id, status });
        return { ok: true, id: found.id, externalId: found.externalId, status };
      },
    },
    {
      name: "trackerdo_tasks_update",
      title: "Update Task Fields",
      description:
        "Updates a task's title, description, priority, dueDate, url, status, or archived flag.",
      category: "tasks",
      inputSchema: {
        type: "object",
        properties: {
          taskId: {
            type: "string",
            description: "Task ID or externalId (defaults to open drawer task)",
          },
          title: { type: "string" },
          description: { type: "string" },
          status: { type: "string", enum: ["todo", "in_progress", "in_review", "done"] },
          priority: { type: "string", enum: ["urgent", "high", "medium", "low"] },
          dueDate: { type: "string", description: "YYYY-MM-DD or empty string to clear" },
          url: { type: "string" },
          archived: { type: "boolean" },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        if (!found) throw new Error("Specify taskId or open a task drawer first.");
        if (typeof args.archived === "boolean" && Object.keys(args).length <= 2) {
          await archiveTaskMutation.mutateAsync({ taskId: found.id, archived: args.archived });
          return { ok: true, id: found.id, archived: args.archived };
        }
        const updated = await updateTaskMutation.mutateAsync({
          taskId: found.id,
          payload: {
            ...(typeof args.title === "string" ? { title: args.title } : {}),
            ...(typeof args.description === "string" ? { description: args.description } : {}),
            ...(args.status ? { status: args.status as KanbanStatus } : {}),
            ...(args.priority ? { priority: args.priority as TaskPriority } : {}),
            ...(typeof args.dueDate === "string" ? { dueDate: args.dueDate || null } : {}),
            ...(typeof args.url === "string" ? { url: args.url || null } : {}),
            ...(typeof args.archived === "boolean" ? { archived: args.archived } : {}),
          },
        });
        return { ok: true, task: updated };
      },
    },
    {
      name: "trackerdo_tasks_open_drawer",
      title: "Open or Close Task Drawer",
      description:
        "Opens the slide-over Task Detail Drawer for a task (on 'details' or 'devin' tab), or closes it when close=true.",
      category: "tasks",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "Task ID, externalId, or title match" },
          tab: { type: "string", enum: ["details", "devin"], default: "details" },
          editMode: { type: "boolean", default: false },
          close: { type: "boolean", default: false },
        },
        additionalProperties: false,
      },
      execute: (args) => {
        if (args.close === true) {
          closeTaskDrawer();
          return { ok: true, open: false };
        }
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        if (!found) throw new Error(`Task "${String(args.taskId ?? "")}" not found.`);
        const tab: TaskDrawerTab = args.tab === "devin" ? "devin" : "details";
        openTaskDrawer(found.id, tab, Boolean(args.editMode));
        return { ok: true, open: true, taskId: found.id, externalId: found.externalId, tab };
      },
    },
    {
      name: "trackerdo_tasks_delete",
      title: "Delete Task",
      description: "Permanently removes a task from the board (requires user confirmation).",
      category: "tasks",
      annotations: { destructiveHint: true, consequentialHint: true },
      confirmMessage: (args) => {
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        return found
          ? `Permanently delete task "${formatShortExternalId(found.externalId)} — ${found.title}"?`
          : `Permanently delete task "${String(args.taskId ?? "")}"?`;
      },
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "Task ID or externalId" },
        },
        required: ["taskId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(String(args.taskId));
        if (!found) throw new Error(`Task "${String(args.taskId)}" not found.`);
        await deleteTaskMutation.mutateAsync(found.id);
        return { ok: true, deletedId: found.id };
      },
    },
    {
      name: "trackerdo_tasks_sync",
      title: "Sync External Tasks / GitHub",
      description: "Triggers a background sync for connected task sources or GitHub PRs/Issues.",
      category: "tasks",
      inputSchema: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["all", "github"], default: "all" },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        if (args.target === "github") {
          if (!githubIntegration) throw new Error("GitHub integration is not connected.");
          return await syncGitHubMutation.mutateAsync(githubIntegration.id);
        }
        await syncMutation.mutateAsync();
        return { ok: true, synced: true };
      },
    },
    {
      name: "trackerdo_task_get_details",
      title: "Read Full Task Details",
      description:
        "Returns full details for a task (or the currently open drawer task) including comments, linked PRs, linked related tasks, worklog dates, and Devin sessions.",
      category: "tasks",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          taskId: {
            type: "string",
            description: "Optional taskId/externalId (defaults to open drawer task)",
          },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        if (!found) throw new Error("No task selected. Pass taskId or open a task drawer.");
        const [comments, sessions] = await Promise.all([
          runApi((api) => api.tasks.listComments({ params: { taskId: found.id } })),
          runApi((api) => api.devin.listSessions({ query: { taskId: found.id } })),
        ]);
        return { task: found, comments, devinSessions: sessions };
      },
    },
    {
      name: "trackerdo_task_add_comment",
      title: "Add Task Comment",
      description: "Adds a personal note/comment to a task (or the open drawer task).",
      category: "tasks",
      inputSchema: {
        type: "object",
        properties: {
          taskId: {
            type: "string",
            description: "Optional taskId/externalId (defaults to open drawer task)",
          },
          markdown: { type: "string", description: "Comment body in Markdown or plain text" },
        },
        required: ["markdown"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        if (!found) throw new Error("No task selected. Pass taskId or open a task drawer.");
        const md = String(args.markdown ?? "").trim();
        const created = await runApi((api) =>
          api.tasks.addComment({
            params: { taskId: found.id },
            payload: {
              contentJson: markdownToTipTapJson(md),
              contentMarkdown: md,
              contentText: markdownToPlainText(md),
            },
          }),
        );
        await queryClient.invalidateQueries({ queryKey: ["tasks", "comments", found.id] });
        await queryClient.invalidateQueries({ queryKey: ["tasks"] });
        toast.success("Comment added to task");
        return { ok: true, comment: created };
      },
    },
    {
      name: "trackerdo_task_delete_comment",
      title: "Delete Task Comment",
      description: "Deletes a personal comment from a task (requires user confirmation).",
      category: "tasks",
      annotations: { destructiveHint: true, consequentialHint: true },
      confirmMessage: "Permanently delete this task comment?",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          commentId: { type: "string" },
        },
        required: ["commentId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        if (!found) throw new Error("No task selected. Pass taskId or open a task drawer.");
        const commentId = String(args.commentId);
        await runApi((api) => api.tasks.deleteComment({ params: { taskId: found.id, commentId } }));
        await queryClient.invalidateQueries({ queryKey: ["tasks", "comments", found.id] });
        await queryClient.invalidateQueries({ queryKey: ["tasks"] });
        toast.success("Comment deleted");
        return { ok: true, commentId };
      },
    },
    {
      name: "trackerdo_task_link_worklog",
      title: "Link or Unlink Task to Worklog",
      description: "Links or unlinks a task with a specific worklog date (defaults to today).",
      category: "tasks",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          date: { type: "string", description: "YYYY-MM-DD date (defaults to today)" },
          action: { type: "string", enum: ["link", "unlink"], default: "link" },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        if (!found) throw new Error("No task selected. Pass taskId or open a task drawer.");
        const targetDate =
          typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date.trim())
            ? args.date.trim()
            : today;
        if (args.action === "unlink") {
          await unlinkMutation.mutateAsync({
            taskId: found.id,
            date: targetDate,
            externalId: found.externalId,
          });
          return { ok: true, unlinked: found.externalId, date: targetDate };
        }
        await linkMutation.mutateAsync({ taskId: found.id, date: targetDate });
        return { ok: true, linked: found.externalId, date: targetDate };
      },
    },
    {
      name: "trackerdo_task_link_pr",
      title: "Attach or Detach GitHub PR",
      description: "Attaches a GitHub PR (by URL or synced prTaskId) to a task, or detaches one.",
      category: "tasks",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          action: { type: "string", enum: ["link", "unlink"], default: "link" },
          prUrl: { type: "string", description: "GitHub Pull Request URL" },
          prTaskId: { type: "string", description: "Synced PR taskId" },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        if (!found) throw new Error("No task selected. Pass taskId or open a task drawer.");
        if (args.action === "unlink") {
          const prTaskId = String(args.prTaskId ?? "");
          if (!prTaskId) throw new Error("prTaskId is required to unlink a PR.");
          await unlinkPrMutation.mutateAsync({ taskId: found.id, prTaskId, label: prTaskId });
          return { ok: true, unlinkedPrTaskId: prTaskId };
        }
        const pr = await linkPrMutation.mutateAsync({
          taskId: found.id,
          prTaskId: typeof args.prTaskId === "string" ? args.prTaskId : undefined,
          prUrl: typeof args.prUrl === "string" ? args.prUrl : undefined,
        });
        return { ok: true, pr };
      },
    },
    {
      name: "trackerdo_task_link_related",
      title: "Link or Unlink Related Task",
      description: "Creates or removes a bidirectional relationship between two tasks.",
      category: "tasks",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          targetTaskId: { type: "string" },
          action: { type: "string", enum: ["link", "unlink"], default: "link" },
          relation: {
            type: "string",
            enum: ["relates_to", "blocks", "blocked_by", "duplicates", "parent_of", "child_of"],
            default: "relates_to",
          },
        },
        required: ["targetTaskId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        const target = findTaskByRef(String(args.targetTaskId));
        if (!found || !target)
          throw new Error("Both taskId and targetTaskId must resolve to valid tasks.");
        if (args.action === "unlink") {
          await unlinkRelatedTaskMutation.mutateAsync({
            taskId: found.id,
            relatedTaskId: target.id,
            label: formatShortExternalId(target.externalId),
          });
          return { ok: true, unlinked: target.id };
        }
        await linkRelatedTaskMutation.mutateAsync({
          taskId: found.id,
          targetTaskId: target.id,
          relation: (args.relation as TaskLinkRelation | undefined) ?? "relates_to",
        });
        return { ok: true, linked: target.id };
      },
    },
    {
      name: "trackerdo_task_merge",
      title: "Merge Two Tasks",
      description:
        "Losslessly merges sourceTaskId into targetTaskId (moves comments, PRs, worklog links, and Devin sessions; requires confirmation).",
      category: "tasks",
      annotations: { destructiveHint: true, consequentialHint: true },
      confirmMessage: (args) =>
        `Merge task "${String(args.sourceTaskId)}" into "${String(args.targetTaskId)}"? The source card will be merged into the target.`,
      inputSchema: {
        type: "object",
        properties: {
          targetTaskId: { type: "string" },
          sourceTaskId: { type: "string" },
        },
        required: ["targetTaskId", "sourceTaskId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const target = findTaskByRef(String(args.targetTaskId));
        const source = findTaskByRef(String(args.sourceTaskId));
        if (!target || !source) throw new Error("Could not find target or source task.");
        return await mergeTaskMutation.mutateAsync({
          targetTaskId: target.id,
          sourceTaskId: source.id,
        });
      },
    },
    {
      name: "trackerdo_task_send_to_slack",
      title: "Send Task Update to Slack",
      description: "Posts a formatted task update to Slack (requires user confirmation).",
      category: "tasks",
      annotations: { consequentialHint: true },
      confirmMessage: (args) =>
        `Send a Slack update for task "${String(args.taskId ?? selectedTask?.externalId ?? "")}"${args.target ? ` to ${String(args.target)}` : ""}?`,
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          target: { type: "string", description: "Channel name/ID or 'me' for DM" },
          note: { type: "string", description: "Custom message to include" },
        },
        required: ["note"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
        if (!found) throw new Error("No task selected. Pass taskId or open a task drawer.");
        const target = typeof args.target === "string" ? args.target.trim() : "";
        const message = `*${formatShortExternalId(found.externalId)}* — ${found.title}\n${String(args.note ?? "").trim()}${found.url ? `\n${found.url}` : ""}`;
        const res = await runApi((api) =>
          api.agents.sendSlackReminder({
            payload: {
              target: target || undefined,
              message,
              sendAsDm: target.toLowerCase() === "me" ? true : undefined,
              contextLabel: "task_update",
            },
          }),
        );
        toast.success(`Sent task update to Slack (${res.resolvedTarget})`);
        return res;
      },
    },
    {
      name: "trackerdo_task_devin_action",
      title: "Control Task Devin Session",
      description:
        "Starts a 'Fix with Devin' session for a task, sends a follow-up message to an active Devin session, or closes a session (requires confirmation).",
      category: "tasks",
      annotations: { consequentialHint: true },
      confirmMessage: (args) => {
        const action = String(args.action ?? "start");
        return action === "close"
          ? "Close/archive this Devin session?"
          : action === "send_message"
            ? "Send this message to the active Devin session?"
            : "Start a new Devin AI session to work on this task?";
      },
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["start", "send_message", "close"] },
          taskId: { type: "string" },
          sessionId: { type: "string", description: "Required for send_message or close" },
          prompt: {
            type: "string",
            description: "Instructions for start or follow-up message text",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const action = String(args.action);
        if (action === "start") {
          const found = findTaskByRef(typeof args.taskId === "string" ? args.taskId : undefined);
          if (!found) throw new Error("Task not found for Devin session.");
          const created = await runApi((api) =>
            api.devin.createSession({
              payload: {
                taskId: found.id,
                title: `Fix ${formatShortExternalId(found.externalId)}: ${found.title}`,
                prompt:
                  typeof args.prompt === "string" && args.prompt.trim()
                    ? args.prompt.trim()
                    : `Investigate and fix task ${found.externalId}: ${found.title}. ${found.description ?? ""}`,
              },
            }),
          );
          await queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] });
          openTaskDrawer(found.id, "devin");
          toast.success(`Started Devin session for ${formatShortExternalId(found.externalId)}`);
          return created;
        }
        const sessionId = String(args.sessionId ?? "");
        if (!sessionId) throw new Error("sessionId is required.");
        if (action === "send_message") {
          const message = String(args.prompt ?? "").trim();
          if (!message) throw new Error("prompt (message text) is required.");
          const updated = await runApi((api) =>
            api.devin.sendMessage({ params: { id: sessionId }, payload: { message } }),
          );
          await queryClient.invalidateQueries({ queryKey: ["devin"] });
          return updated;
        }
        const closed = await runApi((api) => api.devin.closeSession({ params: { id: sessionId } }));
        await queryClient.invalidateQueries({ queryKey: ["devin"] });
        toast.success("Devin session closed");
        return closed;
      },
    },
  ]);

  const q = searchQuery.trim().toLowerCase();
  const tasks = sourceTasks
    .filter((task) => {
      if (!isArchivedView) {
        if (
          filter === "github_prs" &&
          !parseGitHubPrMeta(task) &&
          (task.linkedPrs?.length ?? 0) === 0
        ) {
          return false;
        }
        const sourceDesc = getTaskSourceDescriptor(task);
        if (
          filter === "personal" &&
          sourceDesc.kind !== "personal" &&
          sourceDesc.kind !== "alexa"
        ) {
          return false;
        }
        if (filter === "gtasks" && sourceDesc.kind !== "gtasks") {
          return false;
        }
        if (
          filter === "github_issues" &&
          !(task.provider === "github" && !parseGitHubPrMeta(task))
        ) {
          return false;
        }
        if (
          filter !== "all" &&
          filter !== "personal" &&
          filter !== "gtasks" &&
          filter !== "github_prs" &&
          filter !== "github_issues" &&
          task.provider !== filter
        ) {
          return false;
        }
      }
      if (!q) return true;
      const { meeting } = parseTaskMetadata(task.metadataJson);
      const pr = parseGitHubPrMeta(task);
      const mergedText = (task.mergedSources ?? [])
        .map((m) => `${m.provider} ${m.externalId} ${m.title}`)
        .join(" ")
        .toLowerCase();
      return (
        task.title.toLowerCase().includes(q) ||
        task.externalId.toLowerCase().includes(q) ||
        (task.description?.toLowerCase().includes(q) ?? false) ||
        (task.mcpServerName?.toLowerCase().includes(q) ?? false) ||
        mergedText.includes(q) ||
        (pr?.headRef?.toLowerCase().includes(q) ?? false) ||
        (meeting?.meetingTitle?.toLowerCase().includes(q) ?? false)
      );
    })
    .sort((a, b) => {
      const aMs = a.sourceDate ? Date.parse(a.sourceDate) || 0 : 0;
      const bMs = b.sourceDate ? Date.parse(b.sourceDate) || 0 : 0;
      if (bMs !== aMs) return bMs - aMs;
      return a.externalId.localeCompare(b.externalId);
    });

  const tasksByColumn: Record<KanbanStatus, ExternalTask[]> = {
    todo: [],
    in_progress: [],
    in_review: [],
    done: [],
  };
  for (const task of tasks) {
    tasksByColumn[normalizeKanbanStatus(task.status)].push(task);
  }

  const handleCardDragStart = (e: DragEvent<HTMLElement>, taskId: string) => {
    setDraggingTaskId(taskId);
    e.dataTransfer.setData("text/plain", taskId);
    e.dataTransfer.effectAllowed = "move";
  };

  const handleColumnDragOver = (e: DragEvent<HTMLElement>, columnId: KanbanStatus) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverColumn !== columnId) {
      setDragOverColumn(columnId);
    }
  };

  const handleColumnDrop = (e: DragEvent<HTMLElement>, columnId: KanbanStatus) => {
    e.preventDefault();
    const taskId = draggingTaskId || e.dataTransfer.getData("text/plain");
    setDraggingTaskId(null);
    setDragOverColumn(null);
    if (!taskId) return;
    const task = sourceTasks.find((t) => t.id === taskId);
    if (!task || normalizeKanbanStatus(task.status) === columnId) return;
    updateStatusMutation.mutate({ taskId, status: columnId });
  };

  const submitNewTask = (status: KanbanStatus) => {
    const title = newTaskTitle.trim();
    if (!title) return;
    createTaskMutation.mutate({
      title,
      status,
      url: newTaskUrl.trim() || null,
      description: newTaskDescription.trim() || null,
      priority: newTaskPriority || null,
      dueDate: newTaskDueDate.trim() || null,
    });
  };

  return (
    <div className="flex flex-col gap-3 split-pane:flex-1 split-pane:min-h-0 split-pane:h-full">
      {/* Row 1: Unified Primary Toolbar (Mobile: Toggle+Actions then Full-Width Search; Desktop: Single Row) */}
      <div className="shrink-0 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
        {/* Segmented View Toggle (optical leading-icon padding: ps-2.5 pe-3) */}
        <div className="order-1 inline-flex shrink-0 items-center rounded-full border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-0.5">
          <button
            type="button"
            onClick={() => setViewMode("kanban")}
            className={`inline-flex items-center gap-1.5 rounded-full ps-2.5 pe-3 py-1.5 sm:py-1 text-xs font-semibold transition cursor-pointer [-webkit-tap-highlight-color:transparent] ${
              viewMode === "kanban"
                ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Columns3
              className="h-3.5 w-3.5 shrink-0"
              strokeWidth={2}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            Kanban
          </button>
          <button
            type="button"
            onClick={() => setViewMode("list")}
            className={`inline-flex items-center gap-1.5 rounded-full ps-2.5 pe-3 py-1.5 sm:py-1 text-xs font-semibold transition cursor-pointer [-webkit-tap-highlight-color:transparent] ${
              viewMode === "list"
                ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <List
              className="h-3.5 w-3.5 shrink-0 rtl:-scale-x-100"
              strokeWidth={2}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            List
          </button>
        </div>

        <div className="order-3 w-full sm:order-2 sm:w-auto sm:flex-1 sm:max-w-[260px] relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
            strokeWidth={1.75}
            absoluteStrokeWidth
            aria-hidden="true"
          />
          <Input
            type="search"
            value={searchQuery}
            onValueChange={setSearchQuery}
            placeholder="Filter tasks, PRs, branches…"
            className="h-9 sm:h-8 w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] pl-8 pr-3 text-base sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-brand)] focus:outline-none"
          />
        </div>

        <div className="order-2 sm:order-3 sm:ml-auto flex items-center gap-1.5 shrink-0">
          <MarbleButton
            variant="primary"
            size="sm"
            onClick={() => {
              setViewMode("kanban");
              setAddingInColumn("todo");
              setNewTaskTitle("");
              setNewTaskUrl("");
              scrollColumnToTop("todo");
            }}
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
            <span>New Task</span>
          </MarbleButton>

          <MarbleButton
            variant="outline"
            size="sm"
            aria-label={syncMutation.isPending ? "Syncing tasks" : "Sync tasks"}
            loading={syncMutation.isPending}
            onClick={() => syncMutation.mutate()}
          >
            <RefreshCw
              className="h-3.5 w-3.5"
              strokeWidth={2}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            <span className="hidden sm:inline">{syncMutation.isPending ? "Syncing…" : "Sync"}</span>
          </MarbleButton>

          <Menu
            onAction={(value) => {
              if (value === "sync-github" && githubIntegration) {
                syncGitHubMutation.mutate(githubIntegration.id);
              } else if (value === "manage-sources") {
                void navigate({ to: "/integrations" });
              }
            }}
          >
            <MenuTrigger
              aria-label="More board actions"
              title="Sync GitHub PRs & manage sources"
              className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-[8px] border border-transparent bg-[var(--surface-card)] text-[var(--text-secondary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] hover:shadow-[var(--shadow-border-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,box-shadow,color] duration-150 cursor-pointer [-webkit-tap-highlight-color:transparent]"
            >
              <MoreHorizontal
                className="h-4 w-4"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </MenuTrigger>
            {/* Concentric radius: 7px inner item + 4px padding + 1px border = 12px */}
            <MenuContent
              side="bottom"
              align="end"
              sideOffset={6}
              collisionPadding={12}
              className="z-50 m-0 min-w-[188px] overscroll-contain space-y-0.5 rounded-[12px] border border-transparent bg-[var(--surface-card)] p-1 text-[var(--text-primary)] shadow-[var(--shadow-border),0_12px_30px_-6px_rgba(15,23,42,0.16)] dark:shadow-[var(--shadow-border),0_14px_34px_-6px_rgba(0,0,0,0.56)] outline-none origin-(--transform-origin) transition-[opacity,transform] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none"
            >
              {githubIntegration && (
                <MenuItem
                  value="sync-github"
                  disabled={syncGitHubMutation.isPending}
                  className="flex w-full items-center gap-2 rounded-[7px] ps-2 pe-2.5 py-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer select-none outline-none transition-colors data-highlighted:bg-[var(--surface-hover)] data-disabled:opacity-50"
                >
                  <MenuItemIcon className="inline-flex items-center justify-center text-[var(--text-muted)]">
                    <GitPullRequest
                      className="h-3.5 w-3.5"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  </MenuItemIcon>
                  <span>
                    {syncGitHubMutation.isPending ? "Syncing GitHub PRs…" : "Sync GitHub PRs"}
                  </span>
                </MenuItem>
              )}
              <MenuItem
                value="manage-sources"
                className="flex w-full items-center gap-2 rounded-[7px] ps-2 pe-2.5 py-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer select-none outline-none transition-colors data-highlighted:bg-[var(--surface-hover)]"
              >
                <MenuItemIcon className="inline-flex items-center justify-center text-[var(--text-muted)]">
                  <Plug
                    className="h-3.5 w-3.5"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </MenuItemIcon>
                <span>Manage sources</span>
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      </div>

      {/* Row 2: Single-Line Source Filter Strip (only connected or populated sources + Connect CTA) */}
      <div className="shrink-0 flex flex-nowrap overflow-x-auto no-scrollbar -mx-3.5 px-3.5 pb-0.5 sm:mx-0 sm:px-0 sm:pb-0 items-center gap-1.5">
        {FILTERS.filter((item) => {
          if (item.value === "all" || item.value === "personal" || item.value === filter) {
            return true;
          }
          const connectedProviders = new Set((integrationsQuery.data ?? []).map((c) => c.provider));
          if (item.value === "github_prs" || item.value === "github_issues") {
            return (
              connectedProviders.has("github") || allTasks.some((t) => t.provider === "github")
            );
          }
          return (
            connectedProviders.has(item.value as IntegrationProvider) ||
            allTasks.some((t) => t.provider === item.value)
          );
        }).map((item) => {
          const active = filter === item.value;
          const hasIcon = item.value !== "all";
          return (
            <button
              key={item.value}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(item.value)}
              className={`inline-flex h-8 sm:h-7 shrink-0 items-center gap-1.5 rounded-full text-xs transition-[background-color,box-shadow,color] duration-150 cursor-pointer whitespace-nowrap [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] ${
                hasIcon ? "ps-2.5 pe-3" : "px-3"
              } ${
                active
                  ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] border border-transparent font-semibold shadow-[0_1px_2px_oklch(0_0_0_/_0.14)]"
                  : "bg-[var(--surface-card)] text-[var(--text-secondary)] border border-transparent font-medium shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] hover:shadow-[var(--shadow-border-hover)]"
              }`}
            >
              {item.value === "personal" ? (
                <PersonalTaskGlyph className="size-3.5 shrink-0" />
              ) : item.value === "github_prs" ? (
                <GitPullRequest
                  className="size-3.5 shrink-0"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              ) : item.value === "github_issues" ? (
                <ProviderGlyph provider="github" className="size-3.5 shrink-0" />
              ) : item.value === "jira" || item.value === "gtasks" || item.value === "mcp" ? (
                <ProviderGlyph provider={item.value} className="size-3.5 shrink-0" />
              ) : null}
              <span>{item.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => void navigate({ to: "/integrations" })}
          className="inline-flex h-8 sm:h-7 shrink-0 items-center gap-1 rounded-full border border-dashed border-[var(--border-strong)] bg-transparent ps-2 pe-2.5 text-xs font-medium text-[var(--text-muted)] hover:border-[var(--accent-brand)] hover:text-[var(--accent-brand-text)] transition-colors cursor-pointer whitespace-nowrap"
        >
          <Plus className="size-3 shrink-0" strokeWidth={2} aria-hidden="true" />
          <span>Connect source</span>
        </button>

        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-default)]" />

        <button
          type="button"
          aria-pressed={isArchivedView}
          onClick={() => setFilter(isArchivedView ? "all" : "archived")}
          className={`inline-flex h-8 sm:h-7 shrink-0 items-center gap-1.5 rounded-full ps-2.5 pe-3 text-xs transition-[background-color,box-shadow,color] duration-150 cursor-pointer whitespace-nowrap [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] ${
            isArchivedView
              ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] border border-transparent font-semibold shadow-[0_1px_2px_oklch(0_0_0_/_0.14)]"
              : "bg-[var(--surface-card)] text-[var(--text-secondary)] border border-transparent font-medium shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] hover:shadow-[var(--shadow-border-hover)]"
          }`}
        >
          <Archive
            className="size-3.5 shrink-0"
            strokeWidth={2}
            absoluteStrokeWidth
            aria-hidden="true"
          />
          <span>Archived</span>
          {archivedTasks.length > 0 && (
            <span
              className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] font-semibold tabular-nums ${
                isArchivedView
                  ? "bg-white/20 text-current"
                  : "bg-[var(--surface-muted)] text-[var(--text-secondary)]"
              }`}
            >
              {archivedTasks.length}
            </span>
          )}
        </button>
      </div>

      {/* Archived View Banner */}
      {isArchivedView && (
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-amber-500/30 bg-amber-500/8 px-3.5 py-2.5 text-xs text-[var(--text-primary)]">
          <div className="flex items-center gap-2 min-w-0">
            <Archive
              className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden="true"
            />
            <span>
              Viewing <strong>{archivedTasks.length}</strong> archived{" "}
              {archivedTasks.length === 1 ? "task" : "tasks"}. Restore a card to move it back to
              your active board, or delete it permanently.
            </span>
          </div>
          <MarbleButton variant="outline" size="sm" onClick={() => setFilter("all")}>
            Back to active board
          </MarbleButton>
        </div>
      )}

      {/* Empty State when zero tasks exist & not currently adding */}
      {isArchivedView && archivedTasks.length === 0 ? (
        <EmptyStateCard
          icon={
            <Archive className="h-5 w-5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          }
          eyebrow="ARCHIVED TASKS"
          title="No archived tasks"
          description="Tasks you archive from your board stay hidden across syncs and appear here so you can restore or delete them anytime."
          primaryAction={
            <MarbleButton variant="outline" onClick={() => setFilter("all")}>
              Back to active board
            </MarbleButton>
          }
        />
      ) : !isArchivedView && allTasks.length === 0 && addingInColumn === null ? (
        <EmptyStateCard
          icon={<CheckSquare className="h-5 w-5 text-[var(--accent-blue)]" aria-hidden="true" />}
          eyebrow="TASK BOARD"
          title="No tasks or PRs on your board yet"
          description="Create a personal task right now or connect GitHub, Jira, Google Tasks, or a Custom MCP server to pull tasks automatically."
          primaryAction={
            <MarbleButton
              variant="primary"
              onClick={() => {
                setViewMode("kanban");
                setAddingInColumn("todo");
              }}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Create first task
            </MarbleButton>
          }
          secondaryAction={
            <MarbleButton variant="outline" onClick={() => void navigate({ to: "/integrations" })}>
              Configure Integrations &amp; MCP
            </MarbleButton>
          }
        />
      ) : !isArchivedView &&
        allTasks.length > 0 &&
        tasks.length === 0 &&
        addingInColumn === null ? (
        <EmptyStateCard
          icon={<Search className="h-5 w-5 text-[var(--accent-brand)]" aria-hidden="true" />}
          eyebrow="NO MATCHES"
          title="No tasks match your current filters"
          description="Try clearing your search or switching back to All sources to see every task on this board."
          primaryAction={
            <MarbleButton
              variant="primary"
              onClick={() => {
                setFilter("all");
                setSearchQuery("");
              }}
            >
              Clear filters
            </MarbleButton>
          }
        />
      ) : viewMode === "kanban" ? (
        /* 4-Column Kanban Board (Mobile stage quick-jump + Horizontal snap-scroll on phone, per-column scroll on desktop) */
        <div className="flex flex-col gap-3 split-pane:flex-1 split-pane:min-h-0">
          <div className="flex md:hidden items-center gap-1.5 overflow-x-auto no-scrollbar -mx-3.5 px-3.5 pb-0.5">
            {KANBAN_COLUMNS.map((col) => (
              <button
                key={col.id}
                type="button"
                onClick={() =>
                  columnRefs.current[col.id]?.scrollIntoView({
                    behavior: "smooth",
                    inline: "center",
                    block: "nearest",
                  })
                }
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] active:scale-[0.98] transition-transform cursor-pointer [-webkit-tap-highlight-color:transparent]"
              >
                <span className={`h-2 w-2 rounded-full shrink-0 ${col.dotClass}`} />
                <span>{col.label}</span>
                <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  {tasksByColumn[col.id].length}
                </span>
              </button>
            ))}
          </div>

          <div className="flex overflow-x-auto snap-x snap-mandatory gap-3 -mx-3.5 px-3.5 pb-2 no-scrollbar md:grid md:grid-cols-2 xl:grid-cols-4 md:gap-3.5 md:mx-0 md:px-0 md:pb-0 md:overflow-visible items-start split-pane:flex-1 split-pane:min-h-0 split-pane:items-stretch split-pane:overflow-hidden">
            {KANBAN_COLUMNS.map((col) => {
              const colTasks = tasksByColumn[col.id];
              const isDropTarget = dragOverColumn === col.id;
              const isAddingHere = addingInColumn === col.id;
              const colTitle = activeProject?.columnLabels?.[col.id]?.trim() || col.label;

              return (
                <section
                  key={col.id}
                  ref={(el) => {
                    columnRefs.current[col.id] = el;
                  }}
                  aria-label={`${colTitle} column`}
                  onDragOver={(e) => handleColumnDragOver(e, col.id)}
                  onDragLeave={() => {
                    if (dragOverColumn === col.id) setDragOverColumn(null);
                  }}
                  onDrop={(e) => handleColumnDrop(e, col.id)}
                  className={`flex flex-col w-[84vw] max-w-[340px] shrink-0 snap-center md:w-auto md:max-w-none min-h-[380px] md:min-h-[420px] split-pane:min-h-0 split-pane:h-full split-pane:overflow-hidden transition-colors ${
                    isDropTarget
                      ? "rounded-[12px] bg-[var(--accent-brand-soft)]/35 ring-2 ring-inset ring-[var(--accent-brand)]/40 p-2 -m-2 split-pane:m-0"
                      : ""
                  }`}
                >
                  {/* Column Header (pinned above per-column scroller on desktop) */}
                  <div className="shrink-0 flex items-center justify-between gap-2 pb-2 mb-2 border-b border-[var(--border-default)] px-0.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${col.dotClass}`} />
                      <h2 className="text-sm font-bold text-[var(--text-primary)] truncate">
                        {colTitle}
                      </h2>
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${col.badgeClass}`}
                      >
                        {colTasks.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingInColumn((cur) => {
                          const next = cur === col.id ? null : col.id;
                          if (next) scrollColumnToTop(next);
                          return next;
                        });
                        setNewTaskTitle("");
                        setNewTaskDescription("");
                        setNewTaskUrl("");
                        setNewTaskPriority("");
                        setNewTaskDueDate("");
                        setNewTaskMoreOpen(false);
                      }}
                      title={`Add task to ${colTitle}`}
                      aria-label={`Add task to ${colTitle}`}
                      className="inline-flex h-8 w-8 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-[7px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] cursor-pointer [-webkit-tap-highlight-color:transparent]"
                    >
                      <Plus
                        className="h-4 w-4"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                    </button>
                  </div>

                  {/* Independent Per-Column Scroll Area (cards + inline creator) */}
                  <div
                    ref={(el) => {
                      columnScrollRefs.current[col.id] = el;
                    }}
                    className="flex-1 space-y-2 column-scroll split-pane:min-h-0 split-pane:overflow-y-auto split-pane:overscroll-contain split-pane:scroll-py-2 split-pane:-mx-1 split-pane:px-1 split-pane:pt-0.5 split-pane:pb-16"
                  >
                    {/* Inline New Task Form (concentric: 5px inner + 8px padding + 1px border = 14px) */}
                    {isAddingHere && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          submitNewTask(col.id);
                        }}
                        className="mb-2 rounded-[14px] border border-[var(--accent-brand)]/45 bg-[var(--surface-card)] p-2 space-y-2 shadow-[0_2px_8px_oklch(0_0_0_/_0.06)]"
                      >
                        <input
                          type="text"
                          value={newTaskTitle}
                          onChange={(e) => setNewTaskTitle(e.target.value)}
                          placeholder="Task title…"
                          className="w-full rounded-[5px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-brand)] focus:outline-none"
                        />
                        {newTaskMoreOpen && (
                          <div className="space-y-2 pt-0.5">
                            <textarea
                              rows={2}
                              value={newTaskDescription}
                              onChange={(e) => setNewTaskDescription(e.target.value)}
                              placeholder="Details or context (optional)…"
                              className="w-full rounded-[5px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-brand)] focus:outline-none resize-y"
                            />
                            <input
                              type="url"
                              value={newTaskUrl}
                              onChange={(e) => setNewTaskUrl(e.target.value)}
                              placeholder="Optional link (https://...)"
                              className="w-full rounded-[5px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-brand)] focus:outline-none"
                            />
                            <div className="flex flex-wrap items-center gap-1">
                              {PRIORITY_OPTIONS.map((p) => {
                                const active = newTaskPriority === p.value;
                                return (
                                  <button
                                    key={p.value}
                                    type="button"
                                    onClick={() => setNewTaskPriority(active ? "" : p.value)}
                                    className={`rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold transition cursor-pointer ${
                                      active
                                        ? p.pillClass
                                        : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                  >
                                    {p.label}
                                  </button>
                                );
                              })}
                            </div>
                            <MarbleDatePicker
                              value={newTaskDueDate}
                              onChange={setNewTaskDueDate}
                              ariaLabel="Due date (optional)"
                              placeholder="Due date (optional)"
                              size="sm"
                            />
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-1.5">
                          <button
                            type="button"
                            onClick={() => setNewTaskMoreOpen((v) => !v)}
                            className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            {newTaskMoreOpen ? "Fewer fields" : "+ More details"}
                          </button>
                          <div className="flex items-center gap-1.5">
                            <MarbleButton
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setAddingInColumn(null);
                                setNewTaskMoreOpen(false);
                              }}
                            >
                              Cancel
                            </MarbleButton>
                            <MarbleButton
                              type="submit"
                              variant="primary"
                              size="sm"
                              loading={createTaskMutation.isPending}
                              disabled={!newTaskTitle.trim()}
                            >
                              {createTaskMutation.isPending ? "Adding…" : "Add"}
                            </MarbleButton>
                          </div>
                        </div>
                      </form>
                    )}

                    {/* Cards Stack */}
                    {colTasks.length === 0 ? (
                      <div className="flex h-24 items-center justify-center rounded-[9px] border border-dashed border-[var(--border-default)] px-3 text-center text-xs text-[var(--text-muted)]">
                        Drop a card here or click +
                      </div>
                    ) : (
                      colTasks.map((task) => {
                        const prMeta = parseGitHubPrMeta(task);
                        const { isPersonal, meeting: meetingMeta } = parseTaskMetadata(
                          task.metadataJson,
                        );
                        const shortId = formatShortExternalId(task.externalId);
                        const linkedDates = task.linkedDates ?? [];
                        const linkedPrs = task.linkedPrs ?? [];
                        const linkedTasks = task.linkedTasks ?? [];
                        const isLinkedToday = linkedDates.includes(today);
                        const commentCount = task.commentCount ?? 0;
                        const detailsPreview =
                          task.description?.trim() || meetingMeta?.details?.trim() || null;
                        const isDragging = draggingTaskId === task.id;

                        return (
                          <article
                            key={task.id}
                            draggable
                            onDragStart={(e) => handleCardDragStart(e, task.id)}
                            onDragEnd={() => {
                              setDraggingTaskId(null);
                              setDragOverColumn(null);
                            }}
                            className={`group rounded-[12px] border bg-[var(--surface-card)] p-3 space-y-2 shadow-[var(--shadow-border)] transition-[box-shadow,border-color,opacity] duration-150 ease-out hover:shadow-[var(--shadow-border-hover)] ${
                              isDragging ? "opacity-50 scale-[0.98]" : ""
                            } ${
                              selectedTaskId === task.id
                                ? "border-[var(--accent-brand)] ring-2 ring-[var(--accent-brand)]/25"
                                : "border-transparent"
                            }`}
                          >
                            {/* Card Top Row: Connector Logo + Merged Sources + ID + Hover Quick Actions */}
                            <div className="flex items-center justify-between gap-1.5">
                              <TaskSourceIdentity
                                task={task}
                                mergedSources={task.mergedSources}
                                size="sm"
                              />
                              <div
                                className={`flex items-center gap-0.5 shrink-0 transition-opacity duration-150 ${
                                  confirmDeleteCardId === task.id
                                    ? "opacity-100"
                                    : "md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteCardId(null);
                                    openTaskDrawer(task.id, "details", true);
                                  }}
                                  title="Edit task"
                                  aria-label={`Edit ${shortId}`}
                                  className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent-brand-text)] transition-colors cursor-pointer"
                                >
                                  <Pencil
                                    className="h-3 w-3"
                                    strokeWidth={2}
                                    absoluteStrokeWidth
                                    aria-hidden="true"
                                  />
                                </button>
                                <button
                                  type="button"
                                  disabled={archiveTaskMutation.isPending}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    archiveTaskMutation.mutate({
                                      taskId: task.id,
                                      archived: !task.archivedAt,
                                    });
                                  }}
                                  title={
                                    task.archivedAt ? "Restore to active board" : "Archive task"
                                  }
                                  aria-label={
                                    task.archivedAt ? `Restore ${shortId}` : `Archive ${shortId}`
                                  }
                                  className={`inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-full transition-colors cursor-pointer disabled:opacity-45 ${
                                    task.archivedAt
                                      ? "text-amber-600 dark:text-amber-400 hover:bg-amber-500/15"
                                      : "text-[var(--text-muted)] hover:bg-amber-500/12 hover:text-amber-700 dark:hover:text-amber-300"
                                  }`}
                                >
                                  {task.archivedAt ? (
                                    <ArchiveRestore
                                      className="h-3 w-3"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <Archive
                                      className="h-3 w-3"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  disabled={deleteTaskMutation.isPending}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setConfirmDeleteCardId((cur) =>
                                      cur === task.id ? null : task.id,
                                    );
                                  }}
                                  title="Delete task"
                                  aria-label={`Delete ${shortId}`}
                                  className={`inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-full transition-colors cursor-pointer disabled:opacity-45 ${
                                    confirmDeleteCardId === task.id
                                      ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                                      : "text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-600 dark:hover:text-rose-400"
                                  }`}
                                >
                                  <Trash2
                                    className="h-3 w-3"
                                    strokeWidth={2}
                                    absoluteStrokeWidth
                                    aria-hidden="true"
                                  />
                                </button>
                                {task.url && (
                                  <a
                                    href={task.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    aria-label={`Open ${shortId} externally`}
                                    title="Open source link"
                                    className="inline-flex h-7 w-7 sm:h-6 sm:w-6 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--accent-blue)] transition-colors"
                                  >
                                    <ExternalLink
                                      className="h-3 w-3 rtl:-scale-x-100"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                  </a>
                                )}
                              </div>
                            </div>

                            {/* Inline Card Delete / Archive Confirmation */}
                            {confirmDeleteCardId === task.id && (
                              <div
                                role="alert"
                                className="rounded-[6px] border border-rose-500/30 bg-rose-500/8 px-2.5 py-2 space-y-2"
                              >
                                <p className="text-[11px] font-medium text-[var(--text-primary)]">
                                  Delete <strong>{shortId}</strong> from board?
                                </p>
                                <div className="flex flex-wrap items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteCardId(null)}
                                    className="rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                  {!task.archivedAt && (
                                    <button
                                      type="button"
                                      disabled={archiveTaskMutation.isPending}
                                      onClick={() =>
                                        archiveTaskMutation.mutate({
                                          taskId: task.id,
                                          archived: true,
                                        })
                                      }
                                      className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/12 ps-2 pe-2.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer disabled:opacity-50"
                                    >
                                      <Archive
                                        className="h-2.5 w-2.5"
                                        strokeWidth={2}
                                        absoluteStrokeWidth
                                        aria-hidden="true"
                                      />
                                      Archive
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={deleteTaskMutation.isPending}
                                    onClick={() => deleteTaskMutation.mutate(task.id)}
                                    className="inline-flex items-center gap-1 rounded-full bg-rose-600 ps-2 pe-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-rose-700 cursor-pointer disabled:opacity-50"
                                  >
                                    <Trash2
                                      className="h-2.5 w-2.5"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                    {deleteTaskMutation.isPending ? "Deleting…" : "Delete"}
                                  </button>
                                </div>
                              </div>
                            )}

                            {/* Card Title & Optional Details Preview (omit `block` so Tailwind v4 line-clamp `-webkit-box` applies) */}
                            <button
                              type="button"
                              onClick={() => openTaskDrawer(task.id, "details")}
                              className="block w-full text-left space-y-1 cursor-pointer group/title"
                            >
                              <span className="line-clamp-3 text-[13px] font-semibold leading-snug text-[var(--text-primary)] group-hover/title:text-[var(--accent-brand-text)]">
                                {task.title}
                              </span>
                              {detailsPreview && (
                                <span className="line-clamp-2 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                                  {detailsPreview}
                                </span>
                              )}
                            </button>

                            {/* Compact Metadata Badges (borderless timestamp to reduce chip clutter) */}
                            {(prMeta ||
                              meetingMeta?.meetingTitle ||
                              task.priority ||
                              task.dueDate ||
                              task.sourceDate) && (
                              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                                <TaskPriorityBadge priority={task.priority} />
                                <TaskDueDateBadge
                                  dueDate={task.dueDate}
                                  todayIso={today}
                                  isDone={col.id === "done"}
                                />
                                {prMeta && (prMeta.additions > 0 || prMeta.deletions > 0) && (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums">
                                    <span className="text-emerald-700 dark:text-emerald-400">
                                      +{prMeta.additions}
                                    </span>
                                    <span className="text-rose-700 dark:text-rose-400">
                                      -{prMeta.deletions}
                                    </span>
                                  </span>
                                )}
                                {prMeta && prMeta.ciState !== "unknown" && (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded-full ps-1.5 pe-2 py-0.5 font-mono text-[11px] font-semibold ${
                                      prMeta.ciState === "passing"
                                        ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                                        : prMeta.ciState === "failing"
                                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                          : "bg-[var(--surface-muted)] text-[var(--text-muted)]"
                                    }`}
                                  >
                                    {prMeta.ciState === "passing" ? (
                                      <CheckCircle2
                                        className="h-2.5 w-2.5 shrink-0"
                                        strokeWidth={2}
                                        absoluteStrokeWidth
                                        aria-hidden="true"
                                      />
                                    ) : prMeta.ciState === "failing" ? (
                                      <XCircle
                                        className="h-2.5 w-2.5 shrink-0"
                                        strokeWidth={2}
                                        absoluteStrokeWidth
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                    CI
                                  </span>
                                )}
                                {prMeta?.prState === "merged" && (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-brand-soft)] ps-1.5 pe-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)]">
                                    <GitMerge
                                      className="h-2.5 w-2.5 shrink-0"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                    merged
                                  </span>
                                )}
                                {meetingMeta?.meetingTitle && (
                                  <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-[var(--surface-subtle)] ps-1.5 pe-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] truncate">
                                    <CalendarDays
                                      className="h-2.5 w-2.5 shrink-0 text-[var(--accent-brand)]"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                    <span className="truncate">{meetingMeta.meetingTitle}</span>
                                  </span>
                                )}
                                {task.sourceDate && (
                                  <span
                                    className="inline-flex items-center gap-1 py-0.5 font-mono text-[11px] text-[var(--text-muted)] tabular-nums"
                                    title={
                                      isPersonal
                                        ? `Created: ${task.sourceDate}`
                                        : [
                                            `Source date: ${task.sourceDate}`,
                                            task.syncedAt ? `Pulled: ${task.syncedAt}` : null,
                                          ]
                                            .filter(Boolean)
                                            .join(" · ")
                                    }
                                  >
                                    <Clock
                                      className="h-2.5 w-2.5 shrink-0"
                                      strokeWidth={1.75}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                    {formatShortSyncDate(task.sourceDate)}
                                  </span>
                                )}
                              </div>
                            )}

                            {/* Card Footer: Comments, Linked Tasks, Linked PRs, Devin, Today Link */}
                            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-default)]/60 pt-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => openTaskDrawer(task.id, "details")}
                                  className={`inline-flex min-h-[30px] sm:min-h-0 items-center gap-1 rounded-full py-0.5 text-[11px] font-medium tabular-nums cursor-pointer transition ${
                                    commentCount > 0
                                      ? "bg-[var(--accent-brand-soft)] ps-1.5 pe-2 text-[var(--accent-brand-text)]"
                                      : "px-1 text-[var(--text-muted)]/80 hover:bg-[var(--surface-muted)] hover:text-[var(--text-secondary)]"
                                  }`}
                                  title="Open personal comments & notes"
                                >
                                  <MessageSquare
                                    className="h-3 w-3 shrink-0"
                                    strokeWidth={1.75}
                                    absoluteStrokeWidth
                                    aria-hidden="true"
                                  />
                                  {commentCount > 0 && <span>{commentCount}</span>}
                                </button>

                                {linkedTasks.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => openTaskDrawer(task.id, "details")}
                                    className="inline-flex min-h-[30px] sm:min-h-0 items-center gap-1 rounded-full bg-[var(--surface-subtle)] ps-1.5 pe-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--text-secondary)] cursor-pointer hover:bg-[var(--surface-hover)]"
                                    title={`${linkedTasks.length} linked task${linkedTasks.length === 1 ? "" : "s"}`}
                                  >
                                    <Link2
                                      className="h-3 w-3 shrink-0 text-[var(--accent-blue)]"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                    {linkedTasks.length}
                                  </button>
                                )}

                                {linkedPrs.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => openTaskDrawer(task.id, "details")}
                                    className="inline-flex min-h-[30px] sm:min-h-0 items-center gap-1 rounded-full bg-[var(--surface-subtle)] ps-1.5 pe-2 py-0.5 text-[11px] font-medium tabular-nums text-[var(--text-secondary)] cursor-pointer hover:bg-[var(--surface-hover)]"
                                    title={`${linkedPrs.length} linked Pull Request(s)`}
                                  >
                                    <GitPullRequest
                                      className="h-3 w-3 shrink-0 text-[var(--accent-brand)]"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                    {linkedPrs.length}
                                  </button>
                                )}

                                {(() => {
                                  const devin = latestDevinByTask.get(task.id);
                                  if (!devin) return null;
                                  const agentName =
                                    devin.provider === "t3code"
                                      ? devin.metadata?.agentHarness || "T3 Code"
                                      : "Devin";
                                  const info = formatDevinStatus(devin.status, agentName);
                                  const phase = getDevinPhase(devin.status);
                                  const isPulsing =
                                    phase === "working" || phase === "awaiting_input";
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => openTaskDrawer(task.id, "devin")}
                                      title={
                                        devin.lastMessage
                                          ? `${info.tooltip} — ${devin.lastMessage}`
                                          : info.tooltip
                                      }
                                      className={`inline-flex min-h-[30px] sm:min-h-0 items-center gap-1 rounded-full border ps-1.5 pe-2 py-0.5 font-mono text-[11px] font-semibold cursor-pointer ${
                                        phase === "done"
                                          ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                                          : phase === "awaiting_input"
                                            ? "border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                                            : phase === "failed"
                                              ? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300"
                                              : phase === "sleeping" || phase === "stopped"
                                                ? "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]"
                                                : "border-[var(--accent-blue)]/35 bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]"
                                      }`}
                                    >
                                      {isPulsing && (
                                        <span className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" />
                                      )}
                                      <Cpu
                                        className="h-2.5 w-2.5 shrink-0"
                                        strokeWidth={2}
                                        absoluteStrokeWidth
                                        aria-hidden="true"
                                      />
                                      {info.shortLabel}
                                    </button>
                                  );
                                })()}
                              </div>

                              <button
                                type="button"
                                disabled={linkMutation.isPending || unlinkMutation.isPending}
                                onClick={() => {
                                  if (isLinkedToday) {
                                    unlinkMutation.mutate({
                                      taskId: task.id,
                                      date: today,
                                      externalId: task.externalId,
                                    });
                                  } else {
                                    linkMutation.mutate({ taskId: task.id });
                                  }
                                }}
                                className={`inline-flex min-h-[30px] sm:min-h-0 items-center gap-1 rounded-full border ps-2 pe-2.5 sm:ps-1.5 sm:pe-2 py-0.5 text-[11px] font-semibold transition cursor-pointer [-webkit-tap-highlight-color:transparent] ${
                                  isLinkedToday
                                    ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 hover:bg-rose-500/12 hover:border-rose-500/40 hover:text-rose-600"
                                    : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent-blue)] hover:text-[var(--accent-blue)]"
                                }`}
                                title={
                                  isLinkedToday
                                    ? "Linked to today's worklog (click to unlink)"
                                    : "Link to today's worklog"
                                }
                              >
                                {isLinkedToday ? (
                                  <>
                                    <Unlink
                                      className="h-2.5 w-2.5 shrink-0"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                    Linked today
                                  </>
                                ) : (
                                  <>
                                    <Link2
                                      className="h-2.5 w-2.5 shrink-0"
                                      strokeWidth={2}
                                      absoluteStrokeWidth
                                      aria-hidden="true"
                                    />
                                    Link to today
                                  </>
                                )}
                              </button>
                            </div>
                          </article>
                        );
                      })
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      ) : (
        /* Compact List View */
        <div className="space-y-2.5 column-scroll split-pane:flex-1 split-pane:min-h-0 split-pane:overflow-y-auto split-pane:overscroll-contain split-pane:scroll-py-2 split-pane:-mx-1 split-pane:px-1 split-pane:pt-0.5 split-pane:pb-16">
          {tasks.length === 0 ? (
            <div className="rounded-[14px] border border-dashed border-[var(--border-default)] bg-[var(--surface-subtle)] p-8 text-center text-sm text-[var(--text-muted)]">
              No tasks match your current filter.
            </div>
          ) : (
            tasks.map((task) => {
              const prMeta = parseGitHubPrMeta(task);
              const { isPersonal, meeting: meetingMeta } = parseTaskMetadata(task.metadataJson);
              const linkedDates = task.linkedDates ?? [];
              const linkedPrs = task.linkedPrs ?? [];
              const linkedTasks = task.linkedTasks ?? [];
              const isLinkedToday = linkedDates.includes(today);
              const stage = normalizeKanbanStatus(task.status);
              const commentCount = task.commentCount ?? 0;
              const detailsPreview =
                task.description?.trim() || meetingMeta?.details?.trim() || null;

              return (
                <MarbleCard
                  key={task.id}
                  variant="white"
                  padding="sm"
                  className="transition hover:border-[var(--border-strong)]"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <TaskSourceIdentity
                          task={task}
                          mergedSources={task.mergedSources}
                          size="sm"
                          showSourceName
                        />
                        <TaskPriorityBadge priority={task.priority} />
                        <TaskDueDateBadge
                          dueDate={task.dueDate}
                          todayIso={today}
                          isDone={stage === "done"}
                        />
                        {prMeta?.headRef && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                            <GitBranch className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                            {prMeta.headRef}
                          </span>
                        )}
                        {meetingMeta?.meetingTitle && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                            <CalendarDays className="h-3 w-3 text-[var(--accent-brand)]" />
                            {meetingMeta.meetingTitle}
                          </span>
                        )}
                        {task.sourceDate && (
                          <span
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-muted)]"
                            title={
                              isPersonal
                                ? `Created: ${task.sourceDate}`
                                : [
                                    `Source date: ${task.sourceDate}`,
                                    task.syncedAt ? `Pulled: ${task.syncedAt}` : null,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")
                            }
                          >
                            <Clock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                            {formatShortSyncDate(task.sourceDate)}
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => openTaskDrawer(task.id, "details")}
                        className="block text-left space-y-0.5 cursor-pointer group/title"
                      >
                        <span className="block font-semibold text-sm text-[var(--text-primary)] group-hover/title:text-[var(--accent-brand-text)]">
                          {task.title}
                        </span>
                        {detailsPreview && (
                          <span className="line-clamp-1 text-xs text-[var(--text-muted)]">
                            {detailsPreview}
                          </span>
                        )}
                      </button>

                      {(linkedDates.length > 0 ||
                        linkedPrs.length > 0 ||
                        linkedTasks.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {linkedDates.map((linkedDate) => (
                            <span
                              key={linkedDate}
                              className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 pl-2.5 pr-1 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  void navigate({ to: "/worklog", search: { date: linkedDate } })
                                }
                                className="hover:underline cursor-pointer"
                              >
                                Linked {linkedDate === today ? "today" : linkedDate}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  unlinkMutation.mutate({
                                    taskId: task.id,
                                    date: linkedDate,
                                    externalId: task.externalId,
                                  })
                                }
                                className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-rose-500/20 hover:text-rose-600 cursor-pointer"
                              >
                                <X className="h-3 w-3" aria-hidden="true" />
                              </button>
                            </span>
                          ))}
                          {linkedPrs.map((pr) => (
                            <span
                              key={pr.id}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-brand-text)]"
                            >
                              <GitPullRequest className="h-3 w-3" aria-hidden="true" />
                              {formatShortExternalId(pr.externalId)}
                            </span>
                          ))}
                          {linkedTasks.map((rel) => (
                            <button
                              key={rel.linkId}
                              type="button"
                              onClick={() => openTaskDrawer(rel.taskId, "details")}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-blue)]/30 bg-[var(--accent-blue-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-blue)] hover:underline cursor-pointer"
                            >
                              <Link2 className="h-3 w-3" aria-hidden="true" />
                              {formatShortExternalId(rel.externalId)}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      <TaskStatusSelect
                        value={stage}
                        taskTitle={task.title}
                        onChange={(nextStatus) =>
                          updateStatusMutation.mutate({
                            taskId: task.id,
                            status: nextStatus,
                          })
                        }
                      />

                      {(() => {
                        const devin = latestDevinByTask.get(task.id);
                        if (!devin) return null;
                        const agentName =
                          devin.provider === "t3code"
                            ? devin.metadata?.agentHarness || "T3 Code"
                            : "Devin";
                        const info = formatDevinStatus(devin.status, agentName);
                        const phase = getDevinPhase(devin.status);
                        const isPulsing = phase === "working" || phase === "awaiting_input";
                        return (
                          <MarbleButton
                            variant={phase === "awaiting_input" ? "primary" : "blue"}
                            size="sm"
                            onClick={() => openTaskDrawer(task.id, "devin")}
                          >
                            {isPulsing && (
                              <span className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" />
                            )}
                            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                            {agentName} · {info.shortLabel}
                          </MarbleButton>
                        );
                      })()}

                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() => openTaskDrawer(task.id, "details", true)}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        Edit
                      </MarbleButton>

                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() => openTaskDrawer(task.id, "details")}
                      >
                        <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                        Notes ({commentCount})
                      </MarbleButton>

                      <MarbleButton
                        variant="outline"
                        size="sm"
                        loading={
                          archiveTaskMutation.isPending &&
                          archiveTaskMutation.variables?.taskId === task.id
                        }
                        disabled={archiveTaskMutation.isPending}
                        onClick={() =>
                          archiveTaskMutation.mutate({
                            taskId: task.id,
                            archived: !task.archivedAt,
                          })
                        }
                      >
                        {task.archivedAt ? (
                          <>
                            <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                            Restore
                          </>
                        ) : (
                          <>
                            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                            Archive
                          </>
                        )}
                      </MarbleButton>

                      <MarbleButton
                        variant="outline"
                        size="sm"
                        disabled={deleteTaskMutation.isPending}
                        onClick={() =>
                          setConfirmDeleteCardId((cur) => (cur === task.id ? null : task.id))
                        }
                        aria-label={`Delete ${formatShortExternalId(task.externalId)}`}
                        className="hover:!border-rose-500/50 hover:!text-rose-600 dark:hover:!text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Delete
                      </MarbleButton>

                      {isLinkedToday ? (
                        <MarbleButton
                          variant="danger"
                          size="sm"
                          loading={
                            unlinkMutation.isPending && unlinkMutation.variables?.taskId === task.id
                          }
                          disabled={unlinkMutation.isPending}
                          onClick={() =>
                            unlinkMutation.mutate({
                              taskId: task.id,
                              date: today,
                              externalId: task.externalId,
                            })
                          }
                        >
                          <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                          Unlink
                        </MarbleButton>
                      ) : (
                        <MarbleButton
                          variant="outline"
                          size="sm"
                          loading={
                            linkMutation.isPending && linkMutation.variables?.taskId === task.id
                          }
                          disabled={linkMutation.isPending}
                          onClick={() => linkMutation.mutate({ taskId: task.id })}
                        >
                          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Link today
                        </MarbleButton>
                      )}
                    </div>
                  </div>
                  {confirmDeleteCardId === task.id && (
                    <div
                      role="alert"
                      className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-rose-500/30 bg-rose-500/8 px-3 py-2 text-xs"
                    >
                      <span className="font-medium text-[var(--text-primary)]">
                        Delete <strong>{formatShortExternalId(task.externalId)}</strong> permanently
                        from your board?
                      </span>
                      <div className="flex items-center gap-1.5">
                        <MarbleButton
                          variant="outline"
                          size="sm"
                          onClick={() => setConfirmDeleteCardId(null)}
                        >
                          Cancel
                        </MarbleButton>
                        {!task.archivedAt && (
                          <MarbleButton
                            variant="outline"
                            size="sm"
                            loading={
                              archiveTaskMutation.isPending &&
                              archiveTaskMutation.variables?.taskId === task.id
                            }
                            disabled={archiveTaskMutation.isPending}
                            onClick={() =>
                              archiveTaskMutation.mutate({ taskId: task.id, archived: true })
                            }
                          >
                            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                            Archive instead
                          </MarbleButton>
                        )}
                        <MarbleButton
                          variant="danger"
                          size="sm"
                          loading={
                            deleteTaskMutation.isPending && deleteTaskMutation.variables === task.id
                          }
                          disabled={deleteTaskMutation.isPending}
                          onClick={() => deleteTaskMutation.mutate(task.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          {deleteTaskMutation.isPending ? "Deleting…" : "Delete"}
                        </MarbleButton>
                      </div>
                    </div>
                  )}
                </MarbleCard>
              );
            })
          )}
        </div>
      )}

      {/* Slide-Over Task Detail & Personal Comments Drawer */}
      <TaskDetailDrawer
        task={selectedTask}
        initialTab={selectedTaskTab}
        initialEdit={selectedTaskEditMode}
        initialDevinSessionId={selectedDevinSessionId}
        allTasks={allTasks}
        allPrTasks={allPrTasks}
        onClose={closeTaskDrawer}
        onSelectTask={(nextTaskId) => openTaskDrawer(nextTaskId, "details")}
        onStatusChange={(taskId, status) => updateStatusMutation.mutate({ taskId, status })}
        onUpdateTask={(taskId, payload) => updateTaskMutation.mutateAsync({ taskId, payload })}
        onArchiveTask={(taskId, archived) => archiveTaskMutation.mutateAsync({ taskId, archived })}
        onLinkRelatedTask={(taskId, targetTaskId, relation) =>
          linkRelatedTaskMutation.mutate({ taskId, targetTaskId, relation })
        }
        onUnlinkRelatedTask={(taskId, relatedTaskId, label) =>
          unlinkRelatedTaskMutation.mutate({ taskId, relatedTaskId, label })
        }
        onMergeTask={(payload) => mergeTaskMutation.mutateAsync(payload)}
        onLinkDate={(taskId, targetDate) => linkMutation.mutate({ taskId, date: targetDate })}
        onUnlinkDate={(taskId, date, externalId) =>
          unlinkMutation.mutate({ taskId, date, externalId })
        }
        onLinkPr={(payload) => linkPrMutation.mutate(payload)}
        onUnlinkPr={(taskId, prTaskId, label) =>
          unlinkPrMutation.mutate({ taskId, prTaskId, label })
        }
        onDeleteTask={(taskId) => deleteTaskMutation.mutateAsync(taskId)}
        isStatusPending={updateStatusMutation.isPending}
        isUpdatePending={updateTaskMutation.isPending}
        isArchivePending={archiveTaskMutation.isPending}
        isDeletePending={deleteTaskMutation.isPending}
        isLinkRelatedPending={
          linkRelatedTaskMutation.isPending || unlinkRelatedTaskMutation.isPending
        }
        isMergePending={mergeTaskMutation.isPending}
        isLinkPending={linkMutation.isPending || unlinkMutation.isPending}
        isLinkPrPending={linkPrMutation.isPending}
      />
    </div>
  );
}
