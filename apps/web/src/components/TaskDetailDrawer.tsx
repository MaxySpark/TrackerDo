import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type {
  ExternalTask,
  IntegrationProvider,
  KanbanStatus,
  TaskLinkRelation,
  TaskPriority,
} from "@trackerdo/api-contract";
import {
  InlineVideoPlayer,
  type ResolvedVideoSource,
  RichCommentEditor,
  RichCommentViewer,
  resolveVideoSource,
} from "@trackerdo/editor";
import {
  ActionSpinner,
  getWorkspaceSheetOverlayClass,
  getWorkspaceSheetSurfaceClass,
  MarbleButton,
  MarbleDatePicker,
  StatusPill,
  useWorkspaceSheetMode,
  WorkspaceSheetModeToggle,
} from "@trackerdo/ui";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowLeftRight,
  ArrowRight,
  Bell,
  Bot,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Cpu,
  ExternalLink,
  FileText,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Headphones,
  Link2,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Unlink,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { trackEvent } from "../lib/analytics.js";
import { extractApiErrorMessage, runApi, todayIso, uploadTaskImage } from "../lib/api-client.js";
import {
  clearDevinHandoffDraft,
  readDevinHandoffDraft,
  writeDevinHandoffDraft,
} from "../lib/draft-storage.js";
import {
  formatShortExternalId,
  parseGitHubPrMeta,
  rankSuggestedPrsForTask,
} from "../lib/github-pr.js";
import { useProjectScope } from "../lib/project-scope.js";
import { useSpotify } from "../lib/spotify-context.js";
import { useTimePreferences } from "../lib/time-preferences.js";
import { formatDevinPlainPreview, RichMessageMarkdown } from "./DevinMarkdown.js";
import { DevinRepoPicker } from "./DevinRepoPicker.js";
import { DevinSessionPanel, formatDevinStatus, getDevinPhase } from "./DevinSessionPanel.js";
import {
  formatTaskLinkRelation,
  getTaskSourceDescriptor,
  PRIORITY_OPTIONS,
  TASK_LINK_RELATIONS,
  TaskDueDateBadge,
  TaskPriorityBadge,
  TaskSourceIdentity,
  TaskSourceLogoTile,
} from "./TaskSourceBadge.js";

export type TaskDrawerTab = "details" | "devin";

export interface MeetingTaskMetadata {
  kind?: string;
  meetingTitle?: string;
  meetingDate?: string;
  source?: "summary" | "transcript" | "both";
  details?: string;
  timestamp?: string | null;
  assignee?: string | null;
}

export function parseTaskMetadata(raw: string | null): {
  isPersonal: boolean;
  meeting: MeetingTaskMetadata | null;
} {
  if (!raw) return { isPersonal: false, meeting: null };
  try {
    const parsed = JSON.parse(raw) as Omit<MeetingTaskMetadata, "source"> & {
      source?: MeetingTaskMetadata["source"] | "alexa";
    };
    return {
      isPersonal: parsed?.kind === "personal" || parsed?.source === "alexa",
      meeting: parsed?.kind === "meeting_task" ? (parsed as MeetingTaskMetadata) : null,
    };
  } catch {
    return { isPersonal: false, meeting: null };
  }
}

export const KANBAN_COLUMNS: {
  id: KanbanStatus;
  label: string;
  dotClass: string;
  badgeClass: string;
}[] = [
  {
    id: "todo",
    label: "To Do",
    dotClass: "bg-[var(--text-muted)]",
    badgeClass: "bg-[var(--surface-muted)] text-[var(--text-secondary)]",
  },
  {
    id: "in_progress",
    label: "In Progress",
    dotClass: "bg-[var(--accent-blue)]",
    badgeClass: "bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]",
  },
  {
    id: "in_review",
    label: "In Review",
    dotClass: "bg-[var(--accent-brand)]",
    badgeClass: "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]",
  },
  {
    id: "done",
    label: "Done",
    dotClass: "bg-emerald-500",
    badgeClass: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
  },
];

export function normalizeKanbanStatus(rawStatus: string): KanbanStatus {
  const s = rawStatus
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (s === "done" || s === "completed" || s === "closed" || s === "merged" || s === "resolved") {
    return "done";
  }
  if (
    s === "in_review" ||
    s === "review" ||
    s === "review_required" ||
    s === "changes_requested" ||
    s === "code_review"
  ) {
    return "in_review";
  }
  if (s === "in_progress" || s === "doing" || s === "active" || s === "working" || s === "wip") {
    return "in_progress";
  }
  return "todo";
}

function formatCommentTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function shiftDateIso(dateIso: string, deltaDays: number): string {
  const ms = Date.parse(`${dateIso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return todayIso();
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

interface TaskDetailDrawerProps {
  task: ExternalTask | null;
  initialTab?: TaskDrawerTab;
  initialEdit?: boolean;
  initialDevinSessionId?: string | null;
  allTasks: readonly ExternalTask[];
  allPrTasks: ExternalTask[];
  onClose: () => void;
  onSelectTask: (taskId: string) => void;
  onStatusChange: (taskId: string, status: KanbanStatus) => void;
  onUpdateTask: (
    taskId: string,
    payload: {
      title?: string;
      status?: KanbanStatus;
      url?: string | null;
      description?: string | null;
      priority?: TaskPriority | null;
      dueDate?: string | null;
      projectId?: string | null;
      archived?: boolean;
    },
  ) => Promise<unknown>;
  onArchiveTask?: (taskId: string, archived: boolean) => Promise<unknown>;
  onLinkRelatedTask: (taskId: string, targetTaskId: string, relation?: TaskLinkRelation) => void;
  onUnlinkRelatedTask: (taskId: string, relatedTaskId: string, label: string) => void;
  onMergeTask: (payload: {
    targetTaskId: string;
    sourceTaskId: string;
    title?: string;
    description?: string | null;
    status?: KanbanStatus;
    priority?: TaskPriority | null;
    dueDate?: string | null;
    url?: string | null;
  }) => Promise<unknown>;
  onLinkDate: (taskId: string, date: string) => void;
  onUnlinkDate: (taskId: string, date: string, externalId: string) => void;
  onLinkPr: (payload: { taskId: string; prTaskId?: string; prUrl?: string }) => void;
  onUnlinkPr: (taskId: string, prTaskId: string, label: string) => void;
  onDeleteTask?: (taskId: string) => Promise<unknown>;
  isStatusPending?: boolean;
  isUpdatePending?: boolean;
  isArchivePending?: boolean;
  isDeletePending?: boolean;
  isLinkRelatedPending?: boolean;
  isMergePending?: boolean;
  isLinkPending?: boolean;
  isLinkPrPending?: boolean;
}

export function TaskDetailDrawer({
  task,
  initialTab = "details",
  initialEdit = false,
  initialDevinSessionId = null,
  allTasks,
  allPrTasks,
  onClose,
  onSelectTask,
  onStatusChange,
  onUpdateTask,
  onArchiveTask,
  onLinkRelatedTask,
  onUnlinkRelatedTask,
  onMergeTask,
  onLinkDate,
  onUnlinkDate,
  onLinkPr,
  onUnlinkPr,
  onDeleteTask,
  isStatusPending = false,
  isUpdatePending = false,
  isArchivePending = false,
  isDeletePending = false,
  isLinkRelatedPending = false,
  isMergePending = false,
  isLinkPending = false,
  isLinkPrPending = false,
}: TaskDetailDrawerProps) {
  const navigate = useNavigate();
  const { projects, activeProject } = useProjectScope();
  const queryClient = useQueryClient();
  const { startFocusSprint } = useSpotify();
  const [sheetMode, setSheetMode] = useWorkspaceSheetMode("task-detail", "center");
  const [activeTab, setActiveTab] = useState<TaskDrawerTab>(initialTab);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [creatingDevinSession, setCreatingDevinSession] = useState(false);
  const [mobileHeaderExpanded, setMobileHeaderExpanded] = useState(false);

  // Edit task & details state
  const [editingTask, setEditingTask] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const [editPriority, setEditPriority] = useState<TaskPriority | "">("");
  const [editDueDate, setEditDueDate] = useState("");

  // Link related task state
  const [linkTaskOpen, setLinkTaskOpen] = useState(false);
  const [linkTaskSearch, setLinkTaskSearch] = useState("");
  const [linkTaskSourceFilter, setLinkTaskSourceFilter] = useState<
    "all" | "personal" | IntegrationProvider
  >("all");
  const [linkTaskRelation, setLinkTaskRelation] = useState<TaskLinkRelation>("relates_to");

  // Merge two tasks state
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeSearch, setMergeSearch] = useState("");
  const [mergeCandidateId, setMergeCandidateId] = useState<string | null>(null);
  const [mergeDirection, setMergeDirection] = useState<"keep_current" | "keep_other">(
    "keep_current",
  );
  const [mergeTitle, setMergeTitle] = useState("");
  const [mergeDescription, setMergeDescription] = useState("");

  const [attachPrOpen, setAttachPrOpen] = useState(false);
  const [linkDateOpen, setLinkDateOpen] = useState(false);
  const [linkDateValue, setLinkDateValue] = useState(() => shiftDateIso(todayIso(), -1));
  const [prUrlInput, setPrUrlInput] = useState("");
  const [devinRepos, setDevinRepos] = useState<string[]>([]);
  const [devinInstructions, setDevinInstructions] = useState("");
  const [devinIncludeContext, setDevinIncludeContext] = useState(true);
  const [agentProvider, setAgentProvider] = useState<"devin" | "t3code">("devin");
  const [t3EnvironmentId, setT3EnvironmentId] = useState("");
  const [t3ProjectId, setT3ProjectId] = useState("");
  const [t3ProviderInstanceId, setT3ProviderInstanceId] = useState("");
  const [t3Model, setT3Model] = useState("");
  const [t3RuntimeMode, setT3RuntimeMode] = useState<
    "approval-required" | "auto-accept-edits" | "auto" | "full-access"
  >("auto-accept-edits");
  const [t3WorkspaceStrategy, setT3WorkspaceStrategy] = useState<"worktree" | "root">("worktree");
  const [t3PlanMode, setT3PlanMode] = useState(false);
  const [t3CaptureScreenshots, setT3CaptureScreenshots] = useState(false);
  const t3DefaultsAppliedKeyRef = useRef<string | null>(null);
  const [hasDevinDraft, setHasDevinDraft] = useState(false);
  const [slackFormOpen, setSlackFormOpen] = useState(false);
  const [slackIntegrationId, setSlackIntegrationId] = useState("");
  const [slackTarget, setSlackTarget] = useState("");
  const [slackMessage, setSlackMessage] = useState("");
  const [slackIncludeTask, setSlackIncludeTask] = useState(true);
  const [slackIncludePrs, setSlackIncludePrs] = useState(true);
  const [slackIncludeDevin, setSlackIncludeDevin] = useState(true);
  const [slackSelectedPrIds, setSlackSelectedPrIds] = useState<string[]>([]);
  const [slackSelectedDevinIds, setSlackSelectedDevinIds] = useState<string[]>([]);
  const [slackPreviewOpen, setSlackPreviewOpen] = useState(true);
  const [slackError, setSlackError] = useState<string | null>(null);
  const [selfNoteOpen, setSelfNoteOpen] = useState(false);
  const [selfNoteBody, setSelfNoteBody] = useState("");
  const [noteComposerCollapsed, setNoteComposerCollapsed] = useState(true);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const { workdayTodayIso: today } = useTimePreferences();
  const taskId = task?.id ?? null;

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const taskDefaultsRef = useRef({
    externalId: "",
    title: "",
    description: "",
    url: "",
    priority: "" as TaskPriority | "",
    dueDate: "",
    linkedRepos: [] as string[],
  });
  const parsedDefaultsMeta = parseTaskMetadata(task?.metadataJson ?? null);
  const parsedPrDefaultsMeta = task ? parseGitHubPrMeta(task) : null;
  taskDefaultsRef.current = {
    externalId: task?.externalId ?? "",
    title: task?.title ?? "",
    description: task?.description?.trim() || parsedDefaultsMeta.meeting?.details?.trim() || "",
    url: task?.url ?? "",
    priority: task?.priority ?? "",
    dueDate: task?.dueDate ?? "",
    linkedRepos: Array.from(
      new Set(
        [...(task?.linkedPrs ?? []).map((p) => p.repo), parsedPrDefaultsMeta?.repo ?? ""].filter(
          Boolean,
        ),
      ),
    ),
  };

  // Reset drawer state ONLY when opening a different task (or explicitly switching initialTab),
  // never when parent re-renders due to SSE/query updates or inline callback identity changes.
  useEffect(() => {
    if (!taskId) return;
    const { externalId, title, description, url, priority, dueDate, linkedRepos } =
      taskDefaultsRef.current;
    const savedDevinDraft = readDevinHandoffDraft(taskId);
    setActiveTab(initialEdit ? "details" : initialTab);
    setSelectedSessionId(initialDevinSessionId ?? null);
    setCreatingDevinSession(Boolean(!initialDevinSessionId && savedDevinDraft?.creatingSession));
    setMobileHeaderExpanded(false);
    setEditingTask(initialEdit);
    if (initialEdit) {
      setEditTitle(title);
      setEditDescription(description);
      setEditUrl(url);
      setEditPriority(priority);
      setEditDueDate(dueDate);
    }
    setLinkTaskOpen(false);
    setLinkTaskSearch("");
    setLinkTaskSourceFilter("all");
    setLinkTaskRelation("relates_to");
    setMergeOpen(false);
    setMergeSearch("");
    setMergeCandidateId(null);
    setMergeDirection("keep_current");
    setMergeTitle("");
    setMergeDescription("");
    setAttachPrOpen(false);
    setLinkDateOpen(false);
    setLinkDateValue(shiftDateIso(todayIso(), -1));
    setPrUrlInput("");
    if (savedDevinDraft) {
      setDevinRepos(savedDevinDraft.repos);
      setDevinInstructions(savedDevinDraft.instructions);
      setDevinIncludeContext(savedDevinDraft.includeContext);
      setHasDevinDraft(true);
    } else {
      setDevinRepos(linkedRepos);
      setDevinInstructions("");
      setDevinIncludeContext(true);
      setHasDevinDraft(false);
    }
    setT3EnvironmentId("");
    setT3ProjectId("");
    setT3ProviderInstanceId("");
    setT3Model("");
    setT3PlanMode(false);
    setT3CaptureScreenshots(false);
    t3DefaultsAppliedKeyRef.current = null;
    setSlackFormOpen(false);
    setSlackIntegrationId("");
    setSlackTarget("");
    setSlackMessage("");
    setSlackError(null);
    setSlackIncludeTask(true);
    setSlackIncludePrs(true);
    setSlackIncludeDevin(true);
    setSlackSelectedPrIds([]);
    setSlackSelectedDevinIds([]);
    setSlackPreviewOpen(true);
    setSelfNoteOpen(false);
    setNoteComposerCollapsed(true);
    setConfirmDeleteOpen(false);
    setSelfNoteBody(`Follow up on [${externalId}] ${title}`);
  }, [taskId, initialTab, initialEdit, initialDevinSessionId]);

  const persistDevinDraft = (next: {
    repos: string[];
    instructions: string;
    includeContext: boolean;
    creatingSession: boolean;
  }) => {
    if (!taskId) return;
    writeDevinHandoffDraft(taskId, next);
    setHasDevinDraft(true);
  };

  const discardDevinDraft = () => {
    if (!taskId) return;
    clearDevinHandoffDraft(taskId);
    setDevinRepos(taskDefaultsRef.current.linkedRepos);
    setDevinInstructions("");
    setDevinIncludeContext(true);
    setHasDevinDraft(false);
  };

  useEffect(() => {
    if (!taskId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [taskId]);

  const commentsQuery = useQuery({
    queryKey: ["tasks", task?.id ?? "", "comments"],
    enabled: Boolean(task?.id),
    queryFn: () => runApi((api) => api.tasks.listComments({ params: { taskId: task?.id ?? "" } })),
  });

  const integrationsQuery = useQuery({
    queryKey: ["integrations", "list"],
    enabled: Boolean(task?.id),
    queryFn: () => runApi((api) => api.integrations.list()),
  });

  const devinSessionsQuery = useQuery({
    queryKey: ["devin", "sessions", task?.id ?? ""],
    enabled: Boolean(task?.id),
    queryFn: () => runApi((api) => api.devin.listSessions({ query: { taskId: task?.id ?? "" } })),
  });

  const boardBotsQuery = useQuery({
    queryKey: ["devin-bots", "board", task?.projectId ?? "none"],
    enabled: Boolean(task?.id && task?.projectId),
    queryFn: () =>
      runApi((api) =>
        api.devinBots.list({
          query: task?.projectId ? { projectId: task.projectId } : {},
        }),
      ),
  });
  const boardBots = boardBotsQuery.data ?? [];
  const [selectedBoardBotId, setSelectedBoardBotId] = useState<string>("");

  const delegateToBotMutation = useMutation({
    mutationFn: (botId: string) => {
      if (!task) throw new Error("No task selected");
      const repos = devinRepos.map((r) => r.trim()).filter(Boolean);
      const repoNote = repos.length > 0 ? `Target repositories: ${repos.join(", ")}` : "";
      const extraNote = [repoNote, devinInstructions.trim()].filter(Boolean).join("\n\n");
      return runApi((api) =>
        api.devinBots.delegateTask({
          params: { id: botId },
          payload: {
            taskId: task.id,
            extraInstructions: extraNote || undefined,
            repos: repos.length > 0 ? repos : undefined,
            includeTaskContext: devinIncludeContext,
          },
        }),
      );
    },
    onSuccess: async (res) => {
      if (taskId) {
        clearDevinHandoffDraft(taskId);
      }
      setHasDevinDraft(false);
      setDevinInstructions("");
      setDevinRepos(taskDefaultsRef.current.linkedRepos);
      setDevinIncludeContext(true);
      if (res.session) {
        setCreatingDevinSession(false);
        setSelectedSessionId(res.session.id);
        setActiveTab("devin");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["devin-bots"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["notifications"] }),
      ]);
      toast.success(res.detail);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delegate task to Devin Bot.");
    },
  });

  const slackTargetsQuery = useQuery({
    queryKey: ["agents", "slack-targets", task?.projectId ?? "all", slackIntegrationId || "auto"],
    enabled: Boolean(task?.id) && slackFormOpen,
    queryFn: () =>
      runApi((api) =>
        api.agents.listSlackTargets({
          query: {
            ...(task?.projectId ? { projectId: task.projectId } : {}),
            ...(slackIntegrationId ? { integrationId: slackIntegrationId } : {}),
          },
        }),
      ),
  });

  const similarTasksQuery = useQuery({
    queryKey: ["tasks", task?.id ?? "", "similar"],
    enabled: Boolean(task?.id),
    queryFn: () =>
      runApi((api) =>
        api.tasks.similarForTask({
          params: { taskId: task?.id ?? "" },
          query: { limit: "6" },
        }),
      ),
  });

  const connectedIntegrations = integrationsQuery.data ?? [];
  const devinConnected = connectedIntegrations.some((c) => c.provider === "devin");
  const t3CodeConnected = connectedIntegrations.some(
    (c) =>
      c.provider === "t3code" &&
      (c.scope !== "project" || !c.ownerProjectId || c.ownerProjectId === task?.projectId),
  );
  const anyCodingAgentConnected = devinConnected || t3CodeConnected;
  const codingAgentTabLabel =
    !devinConnected && t3CodeConnected
      ? "T3 Code"
      : devinConnected && t3CodeConnected
        ? "Coding Agent"
        : "Devin Agent";
  const fixWithAgentLabel =
    !devinConnected && t3CodeConnected
      ? "Fix with T3 Code"
      : devinConnected && t3CodeConnected
        ? "Fix with Agent"
        : "Fix with Devin";
  const effectiveAgentProvider: "devin" | "t3code" =
    agentProvider === "t3code" && t3CodeConnected
      ? "t3code"
      : !devinConnected && t3CodeConnected
        ? "t3code"
        : "devin";

  const [t3WorkspaceRefreshTick, setT3WorkspaceRefreshTick] = useState(0);
  const t3WorkspaceQuery = useQuery({
    queryKey: [
      "t3code",
      "workspace",
      task?.projectId ?? "all",
      t3EnvironmentId || "default",
      t3WorkspaceRefreshTick,
    ],
    enabled: Boolean(task?.id) && t3CodeConnected && effectiveAgentProvider === "t3code",
    queryFn: () =>
      runApi((api) =>
        api.devin.getT3CodeWorkspace({
          query: {
            ...(task?.projectId ? { projectId: task.projectId } : {}),
            ...(t3EnvironmentId ? { environmentId: t3EnvironmentId } : {}),
            ...(t3WorkspaceRefreshTick > 0 ? { refresh: "1" } : {}),
          },
        }),
      ),
  });
  const t3Workspace = t3WorkspaceQuery.data ?? null;
  useEffect(() => {
    const defs = t3Workspace?.defaults;
    if (!task?.id || !defs) return;
    const key = `${task.id}:${t3Workspace.integrationId ?? ""}`;
    if (t3DefaultsAppliedKeyRef.current === key) return;
    t3DefaultsAppliedKeyRef.current = key;
    if (defs.t3EnvironmentId) setT3EnvironmentId(defs.t3EnvironmentId);
    if (defs.t3ProjectId) setT3ProjectId(defs.t3ProjectId);
    if (defs.t3ProviderInstanceId) setT3ProviderInstanceId(defs.t3ProviderInstanceId);
    if (defs.t3Model) setT3Model(defs.t3Model);
    if (
      defs.t3RuntimeMode === "approval-required" ||
      defs.t3RuntimeMode === "auto-accept-edits" ||
      defs.t3RuntimeMode === "auto" ||
      defs.t3RuntimeMode === "full-access"
    ) {
      setT3RuntimeMode(defs.t3RuntimeMode);
    }
  }, [task?.id, t3Workspace]);
  const selectedT3Env =
    t3Workspace?.environments.find((e) => e.environmentId === t3EnvironmentId) ?? null;
  const isSelectedT3EnvOffline =
    Boolean(selectedT3Env) &&
    !selectedT3Env?.isLocal &&
    selectedT3Env?.status.toLowerCase() !== "connected" &&
    selectedT3Env?.status.toLowerCase() !== "online";
  const selectedT3Provider =
    t3Workspace?.providers.find((p) => p.instanceId === t3ProviderInstanceId) ??
    t3Workspace?.providers[0] ??
    null;

  const startDevinMutation = useMutation({
    mutationFn: () => {
      if (!task) throw new Error("No task selected");
      const repos = devinRepos.map((r) => r.trim()).filter(Boolean);
      const isT3 = effectiveAgentProvider === "t3code";
      const chosenProvider =
        t3Workspace?.providers.find((p) => p.instanceId === t3ProviderInstanceId) ??
        t3Workspace?.providers[0] ??
        null;
      const validT3Model =
        chosenProvider && chosenProvider.models.length > 0
          ? chosenProvider.models.some((m) => m.id === t3Model)
            ? t3Model
            : chosenProvider.models[0]?.id
          : t3Model || undefined;
      return runApi((api) =>
        api.devin.createSession({
          payload: {
            provider: effectiveAgentProvider,
            taskId: task.id,
            extraInstructions: devinInstructions.trim() || undefined,
            repos: repos.length > 0 ? repos : undefined,
            includeTaskContext: devinIncludeContext,
            ...(isT3
              ? {
                  t3EnvironmentId: t3EnvironmentId || undefined,
                  t3ProjectId: t3ProjectId || undefined,
                  t3ProviderInstanceId: chosenProvider?.instanceId || undefined,
                  t3DriverKind: chosenProvider?.driverKind || undefined,
                  t3Model: validT3Model,
                  t3RuntimeMode,
                  t3InteractionMode: t3PlanMode ? "plan" : "default",
                  t3WorkspaceStrategy,
                  ...(t3CaptureScreenshots ? { captureScreenshots: true } : {}),
                }
              : {}),
          },
        }),
      );
    },
    onSuccess: async (session) => {
      const reposCount = devinRepos.map((r) => r.trim()).filter(Boolean).length;
      trackEvent("devin_session_started", {
        include_task_context: devinIncludeContext,
        repos_count: reposCount,
      });
      if (taskId) {
        clearDevinHandoffDraft(taskId);
      }
      setHasDevinDraft(false);
      setCreatingDevinSession(false);
      setDevinInstructions("");
      setDevinRepos(taskDefaultsRef.current.linkedRepos);
      setDevinIncludeContext(true);
      setT3CaptureScreenshots(false);
      setSelectedSessionId(session.id);
      setActiveTab("devin");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["notifications"] }),
      ]);
      toast.success(
        `${session.provider === "t3code" ? "T3 Code" : "Devin"} session started (${session.devinSessionId})`,
      );
    },
    onError: (err) => {
      toast.error(
        err instanceof Error
          ? err.message
          : `Failed to start ${effectiveAgentProvider === "t3code" ? "T3 Code" : "Devin"} session`,
      );
    },
  });

  const sendSlackMutation = useMutation({
    mutationFn: () => {
      if (!task) throw new Error("No task selected");
      const deliveryMode = slackTargetsQuery.data?.deliveryMode;
      const trimmedTarget = deliveryMode === "webhook" ? "" : slackTarget.trim();
      return runApi((api) =>
        api.agents.sendSlackReminder({
          payload: {
            projectId: task.projectId ?? undefined,
            integrationId: slackIntegrationId || slackTargetsQuery.data?.integrationId || undefined,
            target: trimmedTarget || undefined,
            message: slackMessage.trim(),
            taskId: task.id,
            includeTaskLink: slackIncludeTask,
            includeLinkedPrs: slackIncludePrs,
            includeDevinSessions: slackIncludeDevin,
            prIds:
              slackIncludePrs && slackSelectedPrIds.length > 0 ? slackSelectedPrIds : undefined,
            devinSessionIds:
              slackIncludeDevin && slackSelectedDevinIds.length > 0
                ? slackSelectedDevinIds
                : undefined,
            sendAsDm:
              deliveryMode === "bot_api" && trimmedTarget.toLowerCase() === "me" ? true : undefined,
            contextLabel: "task",
          },
        }),
      );
    },
    onMutate: () => {
      setSlackError(null);
    },
    onSuccess: async (res) => {
      setSlackError(null);
      setSlackFormOpen(false);
      setSlackMessage("");
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      toast.success(`Slack update sent to ${res.resolvedTarget}`);
    },
    onError: (err) => {
      const msg = extractApiErrorMessage(err, "Failed to send Slack update");
      setSlackError(msg);
      toast.error(msg);
    },
  });

  const notifySelfMutation = useMutation({
    mutationFn: () => {
      if (!task) throw new Error("No task selected");
      return runApi((api) =>
        api.notifications.create({
          payload: {
            title: `Reminder: ${task.externalId}`,
            body: selfNoteBody.trim() || task.title,
            kind: "reminder",
            actionUrl: "/tasks",
            relatedTaskId: task.id,
          },
        }),
      );
    },
    onSuccess: async () => {
      setSelfNoteOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      toast.success("In-app reminder added to your Notification Bell");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not create reminder");
    },
  });

  const addCommentMutation = useMutation({
    mutationFn: (payload: {
      contentJson: string;
      contentMarkdown: string;
      contentText: string;
    }) => {
      if (!task) throw new Error("No task selected");
      return runApi((api) =>
        api.tasks.addComment({
          params: { taskId: task.id },
          payload,
        }),
      );
    },
    onSuccess: async () => {
      if (!task) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks", task.id, "comments"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks", "list"] }),
      ]);
      toast.success("Personal comment saved");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to save comment");
    },
  });

  const deleteCommentMutation = useMutation({
    mutationFn: (commentId: string) => {
      if (!task) throw new Error("No task selected");
      return runApi((api) =>
        api.tasks.deleteComment({
          params: { taskId: task.id, commentId },
        }),
      );
    },
    onSuccess: async () => {
      if (!task) return;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks", task.id, "comments"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks", "list"] }),
      ]);
      toast.success("Comment removed");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete comment");
    },
  });

  if (!task) return null;

  const prMeta = parseGitHubPrMeta(task);
  const { isPersonal, meeting: meetingMeta } = parseTaskMetadata(task.metadataJson);
  const shortId = formatShortExternalId(task.externalId);
  const currentStage = normalizeKanbanStatus(task.status);
  const linkedDates = task.linkedDates ?? [];
  const linkedPrs = task.linkedPrs ?? [];
  const linkedTasks = task.linkedTasks ?? [];
  const mergedSources = task.mergedSources ?? [];
  const effectiveDescription = task.description?.trim() || meetingMeta?.details?.trim() || "";
  const isLinkedToday = linkedDates.includes(today);
  const comments = commentsQuery.data ?? [];
  const similarSuggestions = similarTasksQuery.data ?? [];

  const openEditTaskForm = () => {
    setEditTitle(task.title);
    setEditDescription(effectiveDescription);
    setEditUrl(task.url ?? "");
    setEditPriority(task.priority ?? "");
    setEditDueDate(task.dueDate ?? "");
    setEditingTask(true);
    setMergeOpen(false);
    setSlackFormOpen(false);
    setSelfNoteOpen(false);
    setActiveTab("details");
  };

  const computeCombinedMergeDetails = (primary: ExternalTask, secondary: ExternalTask): string => {
    const pMeta = parseTaskMetadata(primary.metadataJson);
    const sMeta = parseTaskMetadata(secondary.metadataJson);
    const pText = primary.description?.trim() || pMeta.meeting?.details?.trim() || "";
    const sText = secondary.description?.trim() || sMeta.meeting?.details?.trim() || "";
    if (pText && sText && pText !== sText) {
      return `${pText}\n\n---\nMerged from [${formatShortExternalId(secondary.externalId)}] ${secondary.title}:\n${sText}`;
    }
    return pText || sText;
  };

  const selectMergeCandidate = (
    candidateId: string,
    direction: "keep_current" | "keep_other" = "keep_current",
  ) => {
    const other = allTasks.find((t) => t.id === candidateId);
    setMergeCandidateId(candidateId);
    setMergeDirection(direction);
    if (!other) return;
    const primary = direction === "keep_current" ? task : other;
    const secondary = direction === "keep_current" ? other : task;
    setMergeTitle(primary.title);
    setMergeDescription(computeCombinedMergeDetails(primary, secondary));
  };

  const openMergePanelWith = (candidateId?: string) => {
    setMergeOpen(true);
    setEditingTask(false);
    setSlackFormOpen(false);
    setSelfNoteOpen(false);
    setActiveTab("details");
    if (candidateId) {
      selectMergeCandidate(candidateId, "keep_current");
    }
  };

  const linkedTaskIdSet = new Set(linkedTasks.map((l) => l.taskId));
  const linkTaskCandidates = linkTaskOpen
    ? allTasks
        .filter((candidate) => {
          if (candidate.id === task.id) return false;
          if (linkedTaskIdSet.has(candidate.id)) return false;
          if (linkTaskSourceFilter !== "all") {
            const desc = getTaskSourceDescriptor(candidate);
            if (linkTaskSourceFilter === "personal") {
              if (desc.kind !== "personal") return false;
            } else if (candidate.provider !== linkTaskSourceFilter) {
              return false;
            }
          }
          const q = linkTaskSearch.trim().toLowerCase();
          if (!q) return true;
          return (
            candidate.title.toLowerCase().includes(q) ||
            candidate.externalId.toLowerCase().includes(q) ||
            (candidate.mcpServerName?.toLowerCase().includes(q) ?? false) ||
            candidate.provider.toLowerCase().includes(q)
          );
        })
        .slice(0, 12)
    : [];

  const mergeCandidates = mergeOpen
    ? allTasks
        .filter((candidate) => {
          if (candidate.id === task.id) return false;
          const q = mergeSearch.trim().toLowerCase();
          if (!q) return true;
          return (
            candidate.title.toLowerCase().includes(q) ||
            candidate.externalId.toLowerCase().includes(q) ||
            (candidate.mcpServerName?.toLowerCase().includes(q) ?? false) ||
            candidate.provider.toLowerCase().includes(q)
          );
        })
        .slice(0, 12)
    : [];

  const selectedMergeOther = mergeCandidateId
    ? (allTasks.find((t) => t.id === mergeCandidateId) ?? null)
    : null;
  const mergePrimaryTask = selectedMergeOther
    ? mergeDirection === "keep_current"
      ? task
      : selectedMergeOther
    : null;
  const mergeSecondaryTask = selectedMergeOther
    ? mergeDirection === "keep_current"
      ? selectedMergeOther
      : task
    : null;
  const slackConnected = connectedIntegrations.some((c) => c.provider === "slack");
  const taskDevinSessions = devinSessionsQuery.data ?? [];
  const hasAwaitingDevin = taskDevinSessions.some(
    (s) => getDevinPhase(s.status) === "awaiting_input",
  );
  const hasWorkingDevin = taskDevinSessions.some((s) => getDevinPhase(s.status) === "working");
  const activeDevinSession =
    taskDevinSessions.find(
      (s) => s.id === selectedSessionId || s.devinSessionId === selectedSessionId,
    ) ??
    taskDevinSessions[0] ??
    null;
  const slackTargets = slackTargetsQuery.data;

  // Collect all PRs attachable to a Slack update for this task (linked PRs, self PR, or Devin-opened PRs)
  const slackAvailablePrs = (() => {
    const list: Array<{
      id: string;
      externalId: string;
      title: string;
      url: string;
      state: string;
      additions?: number;
      deletions?: number;
      ciState?: string;
    }> = [];
    const seen = new Set<string>();
    for (const pr of linkedPrs) {
      if (!pr.url) continue;
      seen.add(pr.url.replace(/\/+$/, ""));
      list.push({
        id: pr.id,
        externalId: pr.externalId,
        title: pr.title,
        url: pr.url,
        state: pr.state,
        additions: pr.additions,
        deletions: pr.deletions,
        ciState: pr.ciState,
      });
    }
    if (prMeta && task.url && !seen.has(task.url.replace(/\/+$/, ""))) {
      seen.add(task.url.replace(/\/+$/, ""));
      list.push({
        id: task.id,
        externalId: task.externalId,
        title: task.title,
        url: task.url,
        state: prMeta.prState,
        additions: prMeta.additions,
        deletions: prMeta.deletions,
        ciState: prMeta.ciState,
      });
    }
    for (const s of taskDevinSessions) {
      for (const dpr of s.pullRequests) {
        const clean = dpr.prUrl?.trim().replace(/\/+$/, "");
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        const m = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i.exec(clean);
        list.push({
          id: `devin-pr:${clean}`,
          externalId: m ? `${m[1]}#${m[2]}` : clean,
          title: "",
          url: clean,
          state: dpr.prState || "open",
        });
      }
    }
    return list;
  })();

  const effectiveSlackPrs = slackIncludePrs
    ? slackSelectedPrIds.length > 0
      ? slackAvailablePrs.filter((p) => slackSelectedPrIds.includes(p.id))
      : slackAvailablePrs
    : [];

  const effectiveSlackDevin = slackIncludeDevin
    ? slackSelectedDevinIds.length > 0
      ? taskDevinSessions.filter((s) => slackSelectedDevinIds.includes(s.id))
      : taskDevinSessions
    : [];

  const slackIssueHeading =
    task.provider === "jira"
      ? "Jira Issue"
      : prMeta
        ? "GitHub PR"
        : task.provider === "github"
          ? "GitHub Issue"
          : task.provider === "gtasks"
            ? "Google Task"
            : task.provider === "mcp"
              ? "Meeting Task"
              : "Task";

  const slackPreviewLines = (() => {
    const blocks: string[] = [];
    if (slackMessage.trim()) {
      blocks.push(slackMessage.trim());
    }
    const details: string[] = [];
    if (slackIncludeTask) {
      const stageLabel = KANBAN_COLUMNS.find((c) => c.id === currentStage)?.label ?? task.status;
      details.push(
        `${slackIssueHeading}: ${shortId} — ${task.title} (${stageLabel})${task.url ? ` · ${task.url}` : ""}`,
      );
    }
    if (effectiveSlackPrs.length === 1 && effectiveSlackPrs[0]) {
      const pr = effectiveSlackPrs[0];
      details.push(
        `Linked PR: ${formatShortExternalId(pr.externalId)}${pr.title ? ` — ${pr.title}` : ""} (${pr.state}) · ${pr.url}`,
      );
    } else if (effectiveSlackPrs.length > 1) {
      details.push("Linked PRs:");
      for (const pr of effectiveSlackPrs) {
        details.push(
          `• ${formatShortExternalId(pr.externalId)}${pr.title ? ` — ${pr.title}` : ""} (${pr.state}) · ${pr.url}`,
        );
      }
    }
    if (effectiveSlackDevin.length === 1 && effectiveSlackDevin[0]) {
      const s = effectiveSlackDevin[0];
      const url = s.url || `https://app.devin.ai/sessions/${s.devinSessionId}`;
      details.push(
        `Devin Conversation: ${s.title || s.devinSessionId} (${formatDevinStatus(s.status).shortLabel}) · ${url}`,
      );
    } else if (effectiveSlackDevin.length > 1) {
      details.push("Devin Conversations:");
      for (const s of effectiveSlackDevin) {
        const url = s.url || `https://app.devin.ai/sessions/${s.devinSessionId}`;
        details.push(
          `• ${s.title || s.devinSessionId} (${formatDevinStatus(s.status).shortLabel}) · ${url}`,
        );
      }
    }
    if (details.length > 0) {
      blocks.push(details.join("\n"));
    }
    return blocks.join("\n\n");
  })();

  const canSendSlack = Boolean(slackPreviewLines.trim());

  const linkedPrIdSet = new Set(linkedPrs.map((p) => p.id));
  const suggestedPrs =
    !prMeta && attachPrOpen ? rankSuggestedPrsForTask(task, allPrTasks, linkedPrIdSet) : [];
  const otherSyncedPrs =
    !prMeta && attachPrOpen
      ? allPrTasks
          .filter(
            (p) =>
              p.id !== task.id &&
              !linkedPrIdSet.has(p.id) &&
              !suggestedPrs.some((s) => s.pr.id === p.id),
          )
          .slice(0, 8)
      : [];

  // Always mount the Devin pane while the task drawer is open so wide Side sheets (50% ≥920px),
  // Wide Center modals, and Full workspaces all render the Devin panel immediately without blank panes.
  const shouldMountDevinWorkspace = Boolean(task);

  return (
    <div
      className={getWorkspaceSheetOverlayClass(sheetMode)}
      role="dialog"
      aria-modal="true"
      aria-label={`Task details for ${task.title}`}
    >
      <button
        type="button"
        aria-label="Close task drawer"
        onClick={onClose}
        className="fixed inset-0 bg-black/45 cursor-default"
      />
      <aside data-keyboard-sheet="" className={getWorkspaceSheetSurfaceClass(sheetMode)}>
        {/* Ultra-Compact Mobile Header when in Devin Tab (recovers ~190px of reading space) */}
        {activeTab === "devin" && !mobileHeaderExpanded && (
          <div className="sm:hidden shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2">
            <button
              type="button"
              onClick={() => setMobileHeaderExpanded(true)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
              aria-expanded={false}
              aria-label="Expand task details header"
            >
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${
                  KANBAN_COLUMNS.find((c) => c.id === currentStage)?.dotClass ??
                  "bg-[var(--text-muted)]"
                }`}
              />
              <span className="truncate text-sm font-bold tracking-[-0.02em] text-[var(--text-primary)]">
                {task.title}
              </span>
              <span className="shrink-0 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                {shortId}
              </span>
              <ChevronDown
                className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close task drawer"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Compact Sticky Drawer Header */}
        <div
          className={`${
            activeTab === "devin" && !mobileHeaderExpanded ? "hidden sm:block" : "block"
          } shrink-0 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-4 sm:px-6 pt-3 sm:pt-4 pb-2.5 sm:pb-3 space-y-2.5 sm:space-y-3`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <TaskSourceIdentity
                  task={task}
                  mergedSources={mergedSources}
                  size="md"
                  showSourceName
                />
                {projects.length > 0 && (
                  <label className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2 pe-1.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]">
                    <span
                      className="size-2 rounded-full shrink-0"
                      style={{
                        backgroundColor:
                          projects.find((p) => p.id === task.projectId)?.color ??
                          task.projectColor ??
                          "#64748b",
                      }}
                      aria-hidden="true"
                    />
                    <span className="sr-only">Project board</span>
                    <select
                      aria-label="Move task to project board"
                      value={
                        task.projectId ??
                        projects.find((p) => p.isDefault)?.id ??
                        projects[0]?.id ??
                        ""
                      }
                      disabled={isUpdatePending}
                      onChange={(e) => {
                        const nextProjId = e.target.value;
                        if (nextProjId) {
                          void onUpdateTask(task.id, { projectId: nextProjId });
                        }
                      }}
                      className="bg-transparent text-[11px] font-semibold text-[var(--text-primary)] focus:outline-none cursor-pointer pr-1"
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {(task.sourceDate || (!isPersonal && task.syncedAt)) && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-muted)]"
                    title={[
                      isPersonal
                        ? `Created: ${task.sourceDate}`
                        : task.sourceDate
                          ? `Source date: ${task.sourceDate}`
                          : null,
                      !isPersonal && task.syncedAt ? `Pulled: ${task.syncedAt}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    <Clock className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    {isPersonal ? "Created" : task.sourceDate ? "Source" : "Pulled"}{" "}
                    {task.sourceDate && /T00:00:00(?:\.000)?Z$/i.test(task.sourceDate)
                      ? new Date(task.sourceDate).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                          timeZone: "UTC",
                        })
                      : formatCommentTime(task.sourceDate ?? task.syncedAt ?? task.updatedAt)}
                  </span>
                )}
                {task.archivedAt && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                    <Archive className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    Archived
                  </span>
                )}
                {task.url && (
                  <a
                    href={task.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-blue)] hover:text-[var(--accent-blue)]"
                  >
                    Open source
                    <ExternalLink className="h-3 w-3 rtl:-scale-x-100" aria-hidden="true" />
                  </a>
                )}
              </div>
              <h2 className="text-base sm:text-lg font-extrabold tracking-[-0.025em] text-[var(--text-primary)] leading-snug">
                {task.title}
              </h2>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <WorkspaceSheetModeToggle
                mode={sheetMode}
                onModeChange={(next) => {
                  if (next !== "docked") setSheetMode(next);
                }}
              />
              {activeTab === "devin" && mobileHeaderExpanded && (
                <button
                  type="button"
                  onClick={() => setMobileHeaderExpanded(false)}
                  aria-label="Collapse task details header"
                  className="sm:hidden inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] cursor-pointer"
                >
                  <ChevronUp className="size-4" aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close task drawer"
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Inline Stage Pills + Quick Actions (single swipeable row on phones) */}
          <div className="flex flex-nowrap overflow-x-auto no-scrollbar -mx-4 px-4 pb-0.5 sm:mx-0 sm:px-0 sm:pb-0 sm:flex-wrap sm:overflow-visible items-center sm:justify-between gap-1.5 sm:gap-2">
            <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 shrink-0">
              {KANBAN_COLUMNS.map((col) => {
                const active = currentStage === col.id;
                return (
                  <button
                    key={col.id}
                    type="button"
                    disabled={isStatusPending}
                    onClick={() => onStatusChange(task.id, col.id)}
                    className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border px-2.5 py-1.5 sm:py-1 text-[11px] font-semibold transition cursor-pointer ${
                      active
                        ? "border-[var(--btn-primary-bg)] bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] shadow-xs"
                        : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${active ? "bg-current" : col.dotClass}`}
                    />
                    {col.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (editingTask) {
                    setEditingTask(false);
                  } else {
                    openEditTaskForm();
                  }
                }}
                className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border ps-2 pe-2.5 py-1.5 sm:py-1 text-[11px] font-semibold transition cursor-pointer ${
                  editingTask
                    ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                    : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Pencil
                  className="h-3 w-3"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                Edit
              </button>
              <button
                type="button"
                onClick={() => {
                  if (mergeOpen) {
                    setMergeOpen(false);
                  } else {
                    openMergePanelWith();
                  }
                }}
                className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border ps-2 pe-2.5 py-1.5 sm:py-1 text-[11px] font-semibold transition cursor-pointer ${
                  mergeOpen
                    ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                    : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                }`}
              >
                <GitMerge
                  className="h-3 w-3"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                Merge
              </button>
              <button
                type="button"
                onClick={() => {
                  setSlackFormOpen((v) => !v);
                  setSelfNoteOpen(false);
                }}
                className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border ps-2 pe-2.5 py-1.5 sm:py-1 text-[11px] font-semibold transition cursor-pointer ${
                  slackFormOpen
                    ? "border-[var(--accent-blue)] bg-[var(--accent-blue)]/10 text-[var(--accent-blue)]"
                    : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Send className="h-3 w-3 rtl:-scale-x-100" aria-hidden="true" />
                Slack
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelfNoteOpen((v) => !v);
                  setSlackFormOpen(false);
                }}
                className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border ps-2 pe-2.5 py-1.5 sm:py-1 text-[11px] font-semibold transition cursor-pointer ${
                  selfNoteOpen
                    ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                    : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Bell className="h-3 w-3" aria-hidden="true" />
                Remind Me
              </button>
              {onArchiveTask && (
                <button
                  type="button"
                  disabled={isArchivePending}
                  onClick={() => void onArchiveTask(task.id, !task.archivedAt)}
                  aria-label={task.archivedAt ? "Restore archived task" : "Archive task"}
                  className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border ps-2 pe-2.5 py-1.5 sm:py-1 text-[11px] font-semibold transition cursor-pointer disabled:opacity-50 ${
                    task.archivedAt
                      ? "border-amber-500/45 bg-amber-500/12 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20"
                      : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-amber-500/50 hover:text-amber-700 dark:hover:text-amber-300"
                  }`}
                >
                  {isArchivePending ? (
                    <ActionSpinner size="xs" />
                  ) : task.archivedAt ? (
                    <ArchiveRestore className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <Archive className="h-3 w-3" aria-hidden="true" />
                  )}
                  {task.archivedAt ? "Restore" : "Archive"}
                </button>
              )}
              {onDeleteTask && (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDeleteOpen((v) => !v);
                    setSlackFormOpen(false);
                    setSelfNoteOpen(false);
                  }}
                  aria-label="Delete task"
                  className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border ps-2 pe-2.5 py-1.5 sm:py-1 text-[11px] font-semibold transition cursor-pointer ${
                    confirmDeleteOpen
                      ? "border-rose-500/60 bg-rose-500/12 text-rose-600 dark:text-rose-400"
                      : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-rose-500/50 hover:text-rose-600 dark:hover:text-rose-400"
                  }`}
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  Delete
                </button>
              )}
            </div>
          </div>

          {confirmDeleteOpen && onDeleteTask && (
            <div
              role="alert"
              className="rounded-[12px] border border-rose-500/30 bg-rose-500/8 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
            >
              <span className="text-xs font-medium text-[var(--text-primary)]">
                Remove <strong>{formatShortExternalId(task.externalId)}</strong> from your TrackerDo
                board?
              </span>
              <div className="flex items-center gap-1.5">
                <MarbleButton
                  variant="outline"
                  size="sm"
                  disabled={isDeletePending}
                  onClick={() => setConfirmDeleteOpen(false)}
                >
                  Cancel
                </MarbleButton>
                <MarbleButton
                  variant="danger"
                  size="sm"
                  loading={isDeletePending}
                  onClick={() => void onDeleteTask(task.id)}
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  {isDeletePending ? "Removing…" : "Remove"}
                </MarbleButton>
              </div>
            </div>
          )}

          {/* Collapsible Formatted Slack Composer (or inline connect prompt if Slack isn't linked yet) */}
          {slackFormOpen && !slackConnected && (
            <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 min-w-0 flex-1">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Connect Slack to share task updates
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  Link your Slack workspace in 1 click to post formatted task, PR, and agent updates
                  to channels or DMs.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <MarbleButton
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    onClose();
                    void navigate({ to: "/integrations" });
                  }}
                >
                  Connect Slack
                </MarbleButton>
                <MarbleButton variant="ghost" size="sm" onClick={() => setSlackFormOpen(false)}>
                  Dismiss
                </MarbleButton>
              </div>
            </div>
          )}

          {slackFormOpen && slackConnected && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!canSendSlack) return;
                sendSlackMutation.mutate();
              }}
              className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3 space-y-2.5 max-h-[58dvh] overflow-y-auto overscroll-contain"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="mono-label">SEND TASK UPDATE TO SLACK</span>
                  {slackTargets?.integrationDisplayName && (
                    <span className="rounded-full bg-[var(--accent-brand-soft)] border border-[var(--accent-brand)]/30 px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)]">
                      {slackTargets.integrationDisplayName}
                      {slackTargets.isProjectBound ? " · Board" : ""}
                    </span>
                  )}
                  {slackTargets?.deliveryMode === "bot_api" && (
                    <span className="rounded-full bg-emerald-500/12 border border-emerald-500/30 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      DM &amp; CHANNELS
                    </span>
                  )}
                  {slackTargets?.deliveryMode === "webhook" && (
                    <span className="rounded-full bg-emerald-500/12 border border-emerald-500/30 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      INCOMING WEBHOOK
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setSlackFormOpen(false)}
                  className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Close
                </button>
              </div>

              {(slackTargets?.availableWorkspaces?.length ?? 0) > 1 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label
                    htmlFor="task-slack-workspace"
                    className="font-semibold text-[var(--text-secondary)] shrink-0"
                  >
                    Workspace:
                  </label>
                  <select
                    id="task-slack-workspace"
                    value={slackIntegrationId || slackTargets?.integrationId || ""}
                    onChange={(e) => {
                      setSlackIntegrationId(e.target.value);
                      setSlackTarget("");
                    }}
                    className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
                  >
                    {!slackTargets?.connected && (
                      <option value="">Choose a Slack workspace…</option>
                    )}
                    {(slackTargets?.availableWorkspaces ?? []).map((ws) => (
                      <option key={ws.integrationId} value={ws.integrationId}>
                        {ws.displayName}
                        {ws.teamName && !ws.displayName.includes(ws.teamName)
                          ? ` (${ws.teamName})`
                          : ""}
                        {ws.deliveryMode === "webhook" ? " · Webhook" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {slackTargets && !slackTargets.connected && (
                <div className="rounded-[8px] border border-amber-500/30 bg-amber-500/8 px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                  {(slackTargets.availableWorkspaces?.length ?? 0) > 0
                    ? "No Slack workspace is bound to this task's board yet. Pick a workspace above or bind one to this board in Integrations."
                    : "Slack is not connected yet. Connect Slack in Integrations first."}
                </div>
              )}

              {/* Recipient + Quick Pills (Bot API) or Webhook Status */}
              {slackTargets?.deliveryMode === "webhook" ? (
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Posts directly to your connected Slack Incoming Webhook channel. Add a Slack Bot
                  Token in Integrations to pick channels or send direct DMs.
                </p>
              ) : (
                <div className="space-y-1.5">
                  <Input
                    type="text"
                    aria-label="Slack recipient or channel"
                    placeholder={
                      slackTargets?.defaultTarget
                        ? `Recipient (default: ${slackTargets.defaultTarget}) — or type "me" for your DM`
                        : '@teammate, email@company.com, #channel, or "me" for your DM'
                    }
                    value={slackTarget}
                    onValueChange={setSlackTarget}
                    className="w-full h-9 sm:h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                  />
                  {slackTargets && (
                    <div className="flex flex-wrap gap-1">
                      {slackTargets.deliveryMode === "bot_api" && (
                        <button
                          type="button"
                          onClick={() => setSlackTarget("me")}
                          className={`rounded-full border px-2.5 py-1 sm:px-2 sm:py-0.5 font-mono text-[11px] font-semibold transition cursor-pointer ${
                            slackTarget.trim().toLowerCase() === "me"
                              ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                              : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--accent-brand)]"
                          }`}
                        >
                          DM Myself
                        </button>
                      )}
                      {slackTargets.channels.slice(0, 4).map((ch) => (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => setSlackTarget(ch.label)}
                          className={`rounded-full border px-2.5 py-1 sm:px-2 sm:py-0.5 font-mono text-[11px] transition cursor-pointer ${
                            slackTarget.trim() === ch.label
                              ? "border-[var(--accent-blue)] bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]"
                              : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--accent-brand)]"
                          }`}
                        >
                          {ch.label}
                        </button>
                      ))}
                      {slackTargets.users.slice(0, 4).map((u) => {
                        const val = u.handle || u.email || u.id;
                        return (
                          <button
                            key={u.id}
                            type="button"
                            onClick={() => setSlackTarget(val)}
                            className={`rounded-full border px-2.5 py-1 sm:px-2 sm:py-0.5 font-mono text-[11px] transition cursor-pointer ${
                              slackTarget.trim() === val
                                ? "border-[var(--accent-blue)] bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]"
                                : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--accent-brand)]"
                            }`}
                          >
                            {u.handle || u.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Custom Message */}
              <textarea
                rows={2}
                aria-label="Custom Slack message"
                placeholder="Custom message (optional if including Jira issue, PR, or Devin links below)…"
                value={slackMessage}
                onChange={(e) => setSlackMessage(e.target.value)}
                className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 py-2 text-sm sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] resize-y"
              />

              {/* Structured Links Toggles: Jira/Issue, Linked PRs, Devin Conversation */}
              <div className="space-y-1.5">
                <div className="mono-label">INCLUDE FORMATTED LINKS</div>
                <div className="flex flex-wrap gap-1.5">
                  <label
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                      slackIncludeTask
                        ? "border-[var(--accent-blue)] bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]"
                        : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={slackIncludeTask}
                      onChange={(e) => setSlackIncludeTask(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent-blue)]"
                    />
                    <span>
                      {slackIssueHeading} ({shortId})
                    </span>
                  </label>

                  <label
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                      slackAvailablePrs.length === 0
                        ? "border-[var(--border-subtle)] bg-[var(--surface-card)]/60 text-[var(--text-muted)] cursor-not-allowed opacity-70"
                        : slackIncludePrs
                          ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] cursor-pointer"
                          : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] cursor-pointer"
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={slackAvailablePrs.length === 0}
                      checked={slackAvailablePrs.length > 0 && slackIncludePrs}
                      onChange={(e) => setSlackIncludePrs(e.target.checked)}
                      className="h-3.5 w-3.5 accent-[var(--accent-brand)]"
                    />
                    <GitPullRequest className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {slackAvailablePrs.length > 0
                        ? `Linked PR${slackAvailablePrs.length === 1 ? "" : "s"} (${slackAvailablePrs.length})`
                        : "No linked PRs"}
                    </span>
                  </label>

                  <label
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                      taskDevinSessions.length === 0
                        ? "border-[var(--border-subtle)] bg-[var(--surface-card)]/60 text-[var(--text-muted)] cursor-not-allowed opacity-70"
                        : slackIncludeDevin
                          ? "border-emerald-500/50 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 cursor-pointer"
                          : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] cursor-pointer"
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={taskDevinSessions.length === 0}
                      checked={taskDevinSessions.length > 0 && slackIncludeDevin}
                      onChange={(e) => setSlackIncludeDevin(e.target.checked)}
                      className="h-3.5 w-3.5 accent-emerald-600"
                    />
                    <Cpu className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {taskDevinSessions.length > 0
                        ? `Devin Conversation${taskDevinSessions.length === 1 ? "" : "s"} (${taskDevinSessions.length})`
                        : "No Devin session"}
                    </span>
                  </label>
                </div>

                {/* Granular PR selection when multiple PRs exist */}
                {slackIncludePrs && linkedPrs.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <span className="text-[11px] text-[var(--text-muted)] mr-0.5">PRs:</span>
                    {linkedPrs.map((pr) => {
                      const active =
                        slackSelectedPrIds.length === 0 || slackSelectedPrIds.includes(pr.id);
                      return (
                        <button
                          key={pr.id}
                          type="button"
                          onClick={() => {
                            setSlackSelectedPrIds((prev) => {
                              const current = prev.length === 0 ? linkedPrs.map((p) => p.id) : prev;
                              if (current.includes(pr.id)) {
                                const next = current.filter((id) => id !== pr.id);
                                return next.length === 0 ? prev : next;
                              }
                              const next = [...current, pr.id];
                              return next.length === linkedPrs.length ? [] : next;
                            });
                          }}
                          className={`rounded-full border px-2 py-0.5 font-mono text-[11px] transition cursor-pointer ${
                            active
                              ? "border-[var(--accent-brand)]/40 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                              : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-muted)] line-through"
                          }`}
                        >
                          {formatShortExternalId(pr.externalId)} · {pr.state}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Granular Devin session selection when multiple sessions exist */}
                {slackIncludeDevin && taskDevinSessions.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <span className="text-[11px] text-[var(--text-muted)] mr-0.5">Devin:</span>
                    {taskDevinSessions.map((sess) => {
                      const active =
                        slackSelectedDevinIds.length === 0 ||
                        slackSelectedDevinIds.includes(sess.id);
                      return (
                        <button
                          key={sess.id}
                          type="button"
                          onClick={() => {
                            setSlackSelectedDevinIds((prev) => {
                              const current =
                                prev.length === 0 ? taskDevinSessions.map((s) => s.id) : prev;
                              if (current.includes(sess.id)) {
                                const next = current.filter((id) => id !== sess.id);
                                return next.length === 0 ? prev : next;
                              }
                              const next = [...current, sess.id];
                              return next.length === taskDevinSessions.length ? [] : next;
                            });
                          }}
                          className={`rounded-full border px-2 py-0.5 font-mono text-[11px] transition cursor-pointer ${
                            active
                              ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                              : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-muted)] line-through"
                          }`}
                        >
                          {sess.provider === "t3code"
                            ? `${sess.metadata?.agentHarness || "T3"} · ${sess.devinSessionId.replace(/^mcp:launch:/, "").slice(0, 6)}`
                            : sess.devinSessionId.slice(0, 12)}{" "}
                          · {formatDevinStatus(sess.status).shortLabel}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Rich Slack Message Preview */}
              {canSendSlack && (
                <div className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-2.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="mono-label text-[var(--text-muted)]">
                      SLACK MESSAGE PREVIEW
                    </span>
                    <button
                      type="button"
                      onClick={() => setSlackPreviewOpen((v) => !v)}
                      className="text-[11px] font-medium text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                    >
                      {slackPreviewOpen ? "Hide" : "Show"}
                    </button>
                  </div>
                  {slackPreviewOpen && (
                    <div className="border-l-2 border-[var(--accent-brand)] pl-3 space-y-2 max-h-44 overflow-y-auto overscroll-contain text-xs">
                      {slackMessage.trim() && (
                        <RichMessageMarkdown content={slackMessage.trim()} compact />
                      )}

                      {(slackIncludeTask ||
                        effectiveSlackPrs.length > 0 ||
                        effectiveSlackDevin.length > 0) && (
                        <div className="space-y-1.5 text-[12px] text-[var(--text-body)]">
                          {slackIncludeTask && (
                            <div className="flex flex-wrap items-baseline gap-1.5 leading-snug">
                              <span className="font-semibold text-[var(--text-primary)]">
                                {slackIssueHeading}:
                              </span>
                              {task.url ? (
                                <a
                                  href={task.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="font-medium text-[var(--accent-blue)] hover:underline break-words"
                                >
                                  {shortId} — {task.title}
                                </a>
                              ) : (
                                <span>
                                  {shortId} — {task.title}
                                </span>
                              )}
                              <span className="rounded-full bg-[var(--surface-muted)] px-1.5 py-0.2 font-mono text-[11px] text-[var(--text-secondary)]">
                                {KANBAN_COLUMNS.find((c) => c.id === currentStage)?.label ??
                                  task.status}
                              </span>
                            </div>
                          )}

                          {effectiveSlackPrs.length > 0 && (
                            <div className="space-y-1">
                              <div className="font-semibold text-[var(--text-primary)]">
                                {effectiveSlackPrs.length === 1 ? "Linked PR:" : "Linked PRs:"}
                              </div>
                              <ul className="space-y-1 pl-3.5 list-disc marker:text-[var(--text-muted)]">
                                {effectiveSlackPrs.map((pr) => (
                                  <li key={pr.id} className="leading-snug">
                                    <a
                                      href={pr.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="font-medium text-[var(--accent-brand-text)] hover:underline break-words"
                                    >
                                      {formatShortExternalId(pr.externalId)}
                                      {pr.title ? ` — ${pr.title}` : ""}
                                    </a>{" "}
                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                      ({pr.state}
                                      {(pr.additions ?? 0) > 0 || (pr.deletions ?? 0) > 0
                                        ? ` · +${pr.additions ?? 0}/-${pr.deletions ?? 0}`
                                        : ""}
                                      {pr.ciState && pr.ciState !== "unknown"
                                        ? ` · CI ${pr.ciState}`
                                        : ""}
                                      )
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {effectiveSlackDevin.length > 0 && (
                            <div className="space-y-1">
                              <div className="font-semibold text-[var(--text-primary)]">
                                {effectiveSlackDevin.length === 1
                                  ? "Devin Conversation:"
                                  : "Devin Conversations:"}
                              </div>
                              <ul className="space-y-1 pl-3.5 list-disc marker:text-[var(--text-muted)]">
                                {effectiveSlackDevin.map((sess) => {
                                  const sessUrl =
                                    sess.url ||
                                    `https://app.devin.ai/sessions/${sess.devinSessionId}`;
                                  return (
                                    <li key={sess.id} className="leading-snug">
                                      <a
                                        href={sessUrl}
                                        target="_blank"
                                        rel="noreferrer"
                                        className="font-medium text-emerald-700 dark:text-emerald-300 hover:underline break-words"
                                      >
                                        {sess.title || sess.devinSessionId}
                                      </a>{" "}
                                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                        ({formatDevinStatus(sess.status).shortLabel})
                                      </span>
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {slackError && (
                <div className="flex items-start gap-2 rounded-[8px] border border-rose-500/35 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-700 dark:text-rose-300">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{slackError}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] text-[var(--text-muted)]">
                  {slackTargets?.deliveryMode === "webhook"
                    ? "Sends formatted update to your Slack webhook"
                    : slackTarget.trim().toLowerCase() === "me"
                      ? "Sends directly to your Slack DM"
                      : "Links render as clickable Slack titles"}
                </span>
                <MarbleButton
                  type="button"
                  variant="blue"
                  size="sm"
                  loading={sendSlackMutation.isPending}
                  disabled={!canSendSlack}
                  onClick={() => {
                    if (!canSendSlack || sendSlackMutation.isPending) return;
                    sendSlackMutation.mutate();
                  }}
                >
                  <Send className="h-3 w-3 rtl:-scale-x-100" aria-hidden="true" />
                  {sendSlackMutation.isPending ? "Sending…" : "Send to Slack"}
                </MarbleButton>
              </div>
            </form>
          )}

          {/* Collapsible Self In-App Notification Strip */}
          {selfNoteOpen && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                notifySelfMutation.mutate();
              }}
              className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3 space-y-2"
            >
              <div className="flex items-center justify-between">
                <span className="mono-label">SEND SELF IN-APP NOTIFICATION</span>
                <button
                  type="button"
                  onClick={() => setSelfNoteOpen(false)}
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  Close
                </button>
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <input
                  type="text"
                  value={selfNoteBody}
                  onChange={(e) => setSelfNoteBody(e.target.value)}
                  className="flex-1 h-10 sm:h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-brand)]"
                />
                <MarbleButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={notifySelfMutation.isPending}
                >
                  <Bell className="h-3 w-3" aria-hidden="true" />
                  Notify
                </MarbleButton>
              </div>
            </form>
          )}
        </div>

        {/* 2-Tab Navigation Bar (Shown on narrow / Side Peek viewports; hidden when 2-column split is active) */}
        <div
          role="tablist"
          aria-label="Task workspace sections"
          className="shrink-0 flex @[920px]/sheet:hidden items-center gap-1 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-3 sm:px-6"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "details"}
            onClick={() => setActiveTab("details")}
            className={`relative inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-2 sm:py-2.5 text-xs font-semibold transition cursor-pointer ${
              activeTab === "details"
                ? "text-[var(--text-primary)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Details &amp; Notes</span>
            <span className="rounded-full bg-[var(--surface-muted)] px-1.5 py-0.2 font-mono text-[11px] text-[var(--text-secondary)]">
              {comments.length}
            </span>
            {activeTab === "details" && (
              <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--accent-brand)]" />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "devin"}
            onClick={() => setActiveTab("devin")}
            className={`relative inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-2 sm:py-2.5 text-xs font-semibold transition cursor-pointer ${
              activeTab === "devin"
                ? "text-[var(--accent-brand-text)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{codingAgentTabLabel}</span>
            {hasAwaitingDevin ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-brand-soft)] border border-[var(--accent-brand)]/35 px-1.5 py-0.2 font-mono text-[11px] font-bold text-[var(--accent-brand-text)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-brand)] animate-pulse" />
                NEEDS INPUT
              </span>
            ) : hasWorkingDevin ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-blue-soft)] border border-[var(--accent-blue)]/35 px-1.5 py-0.2 font-mono text-[11px] font-bold text-[var(--accent-blue)]">
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-blue)] animate-pulse" />
                WORKING
              </span>
            ) : null}
            {taskDevinSessions.length > 0 && (
              <span className="rounded-full bg-[var(--accent-brand-soft)] px-1.5 py-0.2 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)]">
                {taskDevinSessions.length}
              </span>
            )}
            {activeTab === "devin" && (
              <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--accent-brand)]" />
            )}
          </button>
        </div>

        {/* Adaptive Body: Single-column tabs on narrow sheets; 2-column Details + Devin side-by-side on wide sheets */}
        <div className="flex flex-1 min-h-0 flex-col @[920px]/sheet:grid @[920px]/sheet:grid-cols-[minmax(0,1.08fr)_minmax(380px,0.92fr)] overflow-hidden">
          {/* PANE 1: DETAILS & PERSONAL NOTES (Unified smooth scroll on phones; pinned composer on sm+) */}
          <div
            className={`${
              activeTab === "details" ? "flex" : "hidden @[920px]/sheet:flex"
            } flex-1 min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain sm:overflow-hidden [contain:layout_style]`}
          >
            <div className="sm:flex-1 sm:min-h-0 sm:overflow-y-auto sm:overscroll-contain px-4 sm:px-6 py-4 sm:py-5 space-y-4 bg-[var(--surface-canvas)]">
              {/* Quick Devin Status Banner if a session exists (1-click jump on narrow/side sheets) */}
              {activeDevinSession ? (
                <div className="flex @[920px]/sheet:hidden flex-wrap items-center justify-between gap-3 rounded-[12px] border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)]/50 px-4 py-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-brand)] text-white">
                      <Cpu className="h-4 w-4" aria-hidden="true" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="text-xs font-bold text-[var(--text-primary)]"
                          title={formatDevinStatus(activeDevinSession.status).tooltip}
                        >
                          Devin Session · {formatDevinStatus(activeDevinSession.status).label}
                        </span>
                        {getDevinPhase(activeDevinSession.status) === "awaiting_input" ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-brand)] animate-pulse" />
                            Your turn
                          </span>
                        ) : getDevinPhase(activeDevinSession.status) === "working" ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--accent-blue)]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-blue)] animate-pulse" />
                            Working…
                          </span>
                        ) : null}
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)] truncate">
                        {activeDevinSession.lastMessage
                          ? formatDevinPlainPreview(activeDevinSession.lastMessage)
                          : activeDevinSession.devinSessionId}
                      </p>
                    </div>
                  </div>
                  <MarbleButton variant="primary" size="sm" onClick={() => setActiveTab("devin")}>
                    Open Live Chat
                    <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                  </MarbleButton>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-4 py-3">
                  <div className="flex items-center gap-2.5">
                    <Cpu className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      Delegate this task to{" "}
                      {t3CodeConnected && !devinConnected
                        ? "T3 Code"
                        : devinConnected && t3CodeConnected
                          ? "Devin or T3 Code"
                          : "Devin"}{" "}
                      with your linked PRs and notes.
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <MarbleButton
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        startFocusSprint({
                          minutes: 25,
                          taskId: task.id,
                          taskTitle: task.title,
                        })
                      }
                    >
                      <Headphones
                        className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                      25m Focus
                    </MarbleButton>
                    <MarbleButton
                      variant="primary"
                      size="sm"
                      className="@[920px]/sheet:hidden"
                      onClick={() => {
                        setActiveTab("devin");
                        setCreatingDevinSession(true);
                      }}
                    >
                      <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                      {fixWithAgentLabel}
                    </MarbleButton>
                  </div>
                </div>
              )}

              {/* GitHub PR / Meeting Metadata */}
              {(prMeta || meetingMeta) && (
                <div className="rounded-[12px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-3.5 space-y-2">
                  {prMeta && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill
                        tone={
                          prMeta.prState === "merged"
                            ? "violet"
                            : prMeta.prState === "open"
                              ? "mint"
                              : prMeta.prState === "closed"
                                ? "amber"
                                : "neutral"
                        }
                      >
                        {prMeta.prState === "merged" && (
                          <GitMerge className="h-3 w-3 mr-1" aria-hidden="true" />
                        )}
                        {prMeta.prState}
                      </StatusPill>
                      {(prMeta.additions > 0 || prMeta.deletions > 0) && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px]">
                          <span className="text-emerald-600 dark:text-emerald-400">
                            +{prMeta.additions}
                          </span>
                          <span className="text-rose-600 dark:text-rose-400">
                            -{prMeta.deletions}
                          </span>
                          {prMeta.changedFiles > 0 && (
                            <span className="text-[var(--text-muted)]">
                              · {prMeta.changedFiles}f
                            </span>
                          )}
                        </span>
                      )}
                      {prMeta.ciState !== "unknown" && (
                        <StatusPill
                          tone={
                            prMeta.ciState === "passing"
                              ? "mint"
                              : prMeta.ciState === "failing"
                                ? "amber"
                                : "neutral"
                          }
                        >
                          {prMeta.ciState === "passing" ? (
                            <CheckCircle2 className="h-3 w-3 mr-1" aria-hidden="true" />
                          ) : prMeta.ciState === "failing" ? (
                            <XCircle className="h-3 w-3 mr-1" aria-hidden="true" />
                          ) : null}
                          CI {prMeta.ciState}
                        </StatusPill>
                      )}
                      {prMeta.reviewDecision !== "none" && (
                        <StatusPill
                          tone={
                            prMeta.reviewDecision === "approved"
                              ? "mint"
                              : prMeta.reviewDecision === "changes_requested"
                                ? "amber"
                                : "blue"
                          }
                        >
                          {prMeta.reviewDecision.replace("_", " ")}
                        </StatusPill>
                      )}
                      {prMeta.headRef && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                          <GitBranch className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          {prMeta.headRef}
                          {prMeta.baseRef ? ` → ${prMeta.baseRef}` : ""}
                        </span>
                      )}
                    </div>
                  )}

                  {meetingMeta?.meetingTitle && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
                        <CalendarDays className="h-3 w-3 text-[var(--accent-brand)]" />
                        {meetingMeta.meetingTitle}
                        {meetingMeta.meetingDate ? ` · ${meetingMeta.meetingDate}` : ""}
                      </span>
                      {meetingMeta.source && (
                        <StatusPill tone={meetingMeta.source === "both" ? "violet" : "blue"}>
                          {meetingMeta.source === "both"
                            ? "SUMMARY + TRANSCRIPT"
                            : meetingMeta.source.toUpperCase()}
                        </StatusPill>
                      )}
                    </div>
                  )}

                  {meetingMeta?.details && (
                    <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                      {meetingMeta.details}
                    </p>
                  )}
                </div>
              )}

              {/* Task Details, Metadata & Inline Editor */}
              <div className="rounded-[12px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="mono-label">TASK DETAILS</span>
                    {!editingTask && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <TaskPriorityBadge priority={task.priority} />
                        <TaskDueDateBadge
                          dueDate={task.dueDate}
                          todayIso={today}
                          isDone={currentStage === "done"}
                        />
                      </div>
                    )}
                  </div>
                  {!editingTask && (
                    <button
                      type="button"
                      onClick={openEditTaskForm}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2 pe-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent-brand)] hover:text-[var(--accent-brand-text)] transition cursor-pointer"
                    >
                      <Pencil
                        className="size-3"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      {effectiveDescription ? "Edit task" : "Add details"}
                    </button>
                  )}
                </div>

                {editingTask ? (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (!editTitle.trim()) return;
                      await onUpdateTask(task.id, {
                        title: editTitle.trim(),
                        description: editDescription.trim() || null,
                        url: editUrl.trim() || null,
                        priority: editPriority || null,
                        dueDate: editDueDate.trim() || null,
                      });
                      setEditingTask(false);
                    }}
                    className="space-y-3 border-t border-[var(--border-subtle)] pt-3"
                  >
                    <div className="space-y-1">
                      <label
                        htmlFor="edit-task-title"
                        className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                      >
                        Title
                      </label>
                      <Input
                        id="edit-task-title"
                        type="text"
                        value={editTitle}
                        onValueChange={setEditTitle}
                        required
                        className="w-full h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 text-sm sm:text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-brand)]"
                      />
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="edit-task-details"
                        className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                      >
                        Details &amp; acceptance notes
                      </label>
                      <textarea
                        id="edit-task-details"
                        rows={4}
                        value={editDescription}
                        onChange={(e) => setEditDescription(e.target.value)}
                        placeholder="Add context, requirements, specs, or links for this task…"
                        className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-sm sm:text-xs leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] resize-y"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <span className="block text-[11px] font-semibold text-[var(--text-secondary)]">
                          Priority
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                          {PRIORITY_OPTIONS.map((p) => {
                            const active = editPriority === p.value;
                            return (
                              <button
                                key={p.value}
                                type="button"
                                onClick={() => setEditPriority(active ? "" : p.value)}
                                className={`rounded-full border px-2.5 py-1 font-mono text-[11px] font-semibold transition cursor-pointer ${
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
                      </div>

                      <div className="space-y-1">
                        <span className="block text-[11px] font-semibold text-[var(--text-secondary)]">
                          Due date
                        </span>
                        <div className="flex items-center gap-1.5">
                          <MarbleDatePicker
                            value={editDueDate}
                            onChange={setEditDueDate}
                            ariaLabel="Task due date"
                            placeholder="YYYY-MM-DD"
                            size="sm"
                            className="flex-1"
                          />
                          {editDueDate && (
                            <button
                              type="button"
                              onClick={() => setEditDueDate("")}
                              aria-label="Clear due date"
                              className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-rose-600 cursor-pointer"
                            >
                              <X className="size-3.5" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label
                        htmlFor="edit-task-url"
                        className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                      >
                        Source or reference URL
                      </label>
                      <Input
                        id="edit-task-url"
                        type="url"
                        value={editUrl}
                        onValueChange={setEditUrl}
                        placeholder="https://..."
                        className="w-full h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 text-sm sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                      />
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <MarbleButton
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setEditingTask(false)}
                      >
                        Cancel
                      </MarbleButton>
                      <MarbleButton
                        type="submit"
                        variant="primary"
                        size="sm"
                        loading={isUpdatePending}
                        disabled={!editTitle.trim()}
                      >
                        <Check
                          className="size-3.5"
                          strokeWidth={2}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                        {isUpdatePending ? "Saving…" : "Save changes"}
                      </MarbleButton>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-2.5">
                    {effectiveDescription ? (
                      <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--text-body)]">
                        {effectiveDescription}
                      </p>
                    ) : (
                      <p className="text-xs text-[var(--text-muted)]">
                        No details added yet. Click &ldquo;Add details&rdquo; to document scope,
                        priority, or a due date.
                      </p>
                    )}

                    {/* Inline Video Players for any video URLs in the task source URL or details */}
                    {(() => {
                      const videoSources: ResolvedVideoSource[] = [];
                      const seen = new Set<string>();
                      const addIfVideo = (rawUrl: string | null | undefined) => {
                        if (!rawUrl) return;
                        const resolved = resolveVideoSource(rawUrl);
                        if (!resolved || seen.has(resolved.originalUrl)) return;
                        seen.add(resolved.originalUrl);
                        videoSources.push(resolved);
                      };
                      addIfVideo(task.url);
                      if (effectiveDescription) {
                        for (const m of effectiveDescription.matchAll(
                          /(?:https?:\/\/[^\s<>()[\]"']+|\/api\/v1\/uploads\/[^\s<>()[\]"']+)/gi,
                        )) {
                          addIfVideo(m[0]);
                        }
                      }
                      if (videoSources.length === 0) return null;
                      return (
                        <div className="space-y-2 pt-1">
                          {videoSources.map((src) => (
                            <InlineVideoPlayer key={src.originalUrl} source={src} />
                          ))}
                        </div>
                      );
                    })()}

                    {/* Merged Connector Sources List */}
                    {mergedSources.length > 0 && (
                      <div className="border-t border-[var(--border-subtle)] pt-2.5 space-y-1.5">
                        <span className="mono-label">
                          MERGED SOURCES ({mergedSources.length + 1} TOTAL)
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {mergedSources.map((src) => {
                            const srcShort = formatShortExternalId(src.externalId);
                            return (
                              <span
                                key={`${src.provider}:${src.externalId}`}
                                className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-1.5 pe-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
                                title={`Merged from ${src.provider.toUpperCase()} ${src.externalId}: ${src.title}`}
                              >
                                <TaskSourceLogoTile
                                  task={{
                                    provider: src.provider,
                                    externalId: src.externalId,
                                    status: src.status ?? undefined,
                                    mcpServerName: src.mcpServerName ?? null,
                                  }}
                                  size="xs"
                                />
                                <span className="font-mono font-semibold text-[var(--text-primary)]">
                                  {srcShort}
                                </span>
                                <span className="max-w-[160px] truncate">{src.title}</span>
                                {src.url && (
                                  <a
                                    href={src.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    aria-label={`Open merged source ${srcShort}`}
                                    className="text-[var(--text-muted)] hover:text-[var(--accent-blue)]"
                                  >
                                    <ExternalLink
                                      className="size-3 rtl:-scale-x-100"
                                      aria-hidden="true"
                                    />
                                  </a>
                                )}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Merge Two Tasks Panel (same or different sources) */}
              {mergeOpen && (
                <div className="rounded-[12px] border border-[var(--accent-brand)]/40 bg-[var(--surface-card)] shadow-[0_2px_8px_oklch(0_0_0_/_0.06)] p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <GitMerge
                        className="size-4 text-[var(--accent-brand)]"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <span className="mono-label">
                        MERGE TWO TASKS (SAME OR DIFFERENT SOURCES)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMergeOpen(false)}
                      className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      Close
                    </button>
                  </div>

                  <p className="text-xs text-[var(--text-secondary)]">
                    Combine duplicate or overlapping tasks into one card. All comments, screenshots,
                    PR links, worklog dates, linked tasks, and Devin sessions are moved over, and
                    both connector logos stay visible.
                  </p>

                  {!selectedMergeOther ? (
                    <div className="space-y-2">
                      <div className="relative">
                        <Search
                          className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                          aria-hidden="true"
                        />
                        <Input
                          type="search"
                          value={mergeSearch}
                          onValueChange={setMergeSearch}
                          placeholder="Search task by title, ID, Jira, GitHub, MCP…"
                          className="h-9 w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                        />
                      </div>

                      {/* Quick AI suggested merge candidates */}
                      {similarSuggestions.length > 0 && !mergeSearch.trim() && (
                        <div className="space-y-1.5">
                          <span className="mono-label text-[var(--accent-brand-text)]">
                            AI SUGGESTED MATCHES
                          </span>
                          {similarSuggestions.slice(0, 3).map((sug) => (
                            <button
                              key={sug.task.id}
                              type="button"
                              onClick={() => selectMergeCandidate(sug.task.id, "keep_current")}
                              className="flex w-full items-center justify-between gap-2 rounded-[8px] border border-[var(--accent-brand)]/25 bg-[var(--accent-brand-soft)]/35 px-2.5 py-2 text-left hover:bg-[var(--accent-brand-soft)]/60 transition cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <TaskSourceLogoTile task={sug.task} size="xs" />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-mono text-[11px] font-bold text-[var(--text-primary)]">
                                      {formatShortExternalId(sug.task.externalId)}
                                    </span>
                                    <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                      {sug.task.title}
                                    </span>
                                  </div>
                                  <p className="truncate text-[11px] text-[var(--text-secondary)]">
                                    {Math.round(sug.score * 100)}% match · {sug.reason}
                                  </p>
                                </div>
                              </div>
                              <span className="shrink-0 rounded-full bg-[var(--surface-card)] border border-[var(--border-default)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-brand-text)]">
                                Select
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="max-h-48 overflow-y-auto overscroll-contain space-y-1 pr-0.5">
                        {mergeCandidates.length === 0 ? (
                          <div className="rounded-[8px] border border-dashed border-[var(--border-default)] p-3 text-center text-xs text-[var(--text-muted)]">
                            No matching tasks found to merge.
                          </div>
                        ) : (
                          mergeCandidates.map((cand) => (
                            <button
                              key={cand.id}
                              type="button"
                              onClick={() => selectMergeCandidate(cand.id, "keep_current")}
                              className="flex w-full items-center justify-between gap-2 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-2 text-left hover:border-[var(--accent-brand)] hover:bg-[var(--surface-hover)] transition cursor-pointer"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <TaskSourceLogoTile task={cand} size="xs" />
                                <span className="font-mono text-[11px] font-semibold text-[var(--text-secondary)] shrink-0">
                                  {formatShortExternalId(cand.externalId)}
                                </span>
                                <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                                  {cand.title}
                                </span>
                              </div>
                              <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                                {getTaskSourceDescriptor(cand).shortLabel}
                              </span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  ) : mergePrimaryTask && mergeSecondaryTask ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        await onMergeTask({
                          targetTaskId: mergePrimaryTask.id,
                          sourceTaskId: mergeSecondaryTask.id,
                          title: mergeTitle.trim() || mergePrimaryTask.title,
                          description: mergeDescription.trim() || null,
                        });
                        setMergeOpen(false);
                        setMergeCandidateId(null);
                      }}
                      className="space-y-3"
                    >
                      {/* Visual Merge Preview + Direction Swap */}
                      <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <TaskSourceLogoTile task={mergeSecondaryTask} size="xs" />
                            <span className="font-mono text-[11px] font-semibold text-[var(--text-secondary)]">
                              {formatShortExternalId(mergeSecondaryTask.externalId)}
                            </span>
                            <ArrowRight
                              className="size-3.5 shrink-0 text-[var(--accent-brand)] rtl:-scale-x-100"
                              aria-hidden="true"
                            />
                            <TaskSourceLogoTile task={mergePrimaryTask} size="xs" />
                            <span className="font-mono text-[11px] font-bold text-[var(--text-primary)]">
                              {formatShortExternalId(mergePrimaryTask.externalId)}
                            </span>
                            <span className="rounded-full bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-[11px] font-bold text-[var(--accent-brand-text)]">
                              PRIMARY
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                const nextDir =
                                  mergeDirection === "keep_current" ? "keep_other" : "keep_current";
                                selectMergeCandidate(selectedMergeOther.id, nextDir);
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] ps-2 pe-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-brand)] cursor-pointer"
                            >
                              <ArrowLeftRight className="size-3" aria-hidden="true" />
                              Swap primary
                            </button>
                            <button
                              type="button"
                              onClick={() => setMergeCandidateId(null)}
                              className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                            >
                              Change
                            </button>
                          </div>
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)]">
                          <strong>{formatShortExternalId(mergeSecondaryTask.externalId)}</strong> (
                          {getTaskSourceDescriptor(mergeSecondaryTask).label}) will be folded into{" "}
                          <strong>{formatShortExternalId(mergePrimaryTask.externalId)}</strong> (
                          {getTaskSourceDescriptor(mergePrimaryTask).label}) and removed as a
                          separate card.
                        </p>
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="merge-result-title"
                          className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                        >
                          Merged task title
                        </label>
                        <Input
                          id="merge-result-title"
                          type="text"
                          value={mergeTitle}
                          onValueChange={setMergeTitle}
                          required
                          className="w-full h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-brand)]"
                        />
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="merge-result-details"
                          className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                        >
                          Combined details
                        </label>
                        <textarea
                          id="merge-result-details"
                          rows={3}
                          value={mergeDescription}
                          onChange={(e) => setMergeDescription(e.target.value)}
                          placeholder="Combined task details…"
                          className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-brand)] resize-y"
                        />
                      </div>

                      <div className="flex items-center justify-end gap-2">
                        <MarbleButton
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setMergeCandidateId(null);
                            setMergeOpen(false);
                          }}
                        >
                          Cancel
                        </MarbleButton>
                        <MarbleButton
                          type="submit"
                          variant="primary"
                          size="sm"
                          disabled={isMergePending || !mergeTitle.trim()}
                        >
                          <GitMerge
                            className="size-3.5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          {isMergePending ? "Merging…" : "Confirm Merge"}
                        </MarbleButton>
                      </div>
                    </form>
                  ) : null}
                </div>
              )}

              {/* Linked Tasks (Same or Different Sources) + AI Similar Task Suggestions */}
              <div className="rounded-[12px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="mono-label">LINKED TASKS ({linkedTasks.length})</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <MarbleButton
                      variant={linkTaskOpen ? "blue" : "outline"}
                      size="sm"
                      disabled={isLinkRelatedPending}
                      onClick={() => setLinkTaskOpen((v) => !v)}
                    >
                      <Link2
                        className="size-3.5"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      Link task
                    </MarbleButton>
                  </div>
                </div>

                {linkedTasks.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    No related tasks linked yet. Link tasks across Jira, GitHub, Google Tasks,
                    Custom MCP, or Personal cards.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {linkedTasks.map((rel) => {
                      const relInfo = formatTaskLinkRelation(rel.relation);
                      const relStage = normalizeKanbanStatus(rel.status);
                      const relCol =
                        KANBAN_COLUMNS.find((c) => c.id === relStage) ?? KANBAN_COLUMNS[0];
                      const relShort = formatShortExternalId(rel.externalId);
                      return (
                        <div
                          key={rel.linkId}
                          className="flex items-center justify-between gap-2 rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-2"
                        >
                          <button
                            type="button"
                            onClick={() => onSelectTask(rel.taskId)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer group/rel"
                          >
                            <TaskSourceLogoTile task={rel} size="xs" />
                            <span
                              className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${relInfo.badgeClass}`}
                            >
                              {relInfo.label}
                            </span>
                            <span className="font-mono text-[11px] font-semibold text-[var(--text-secondary)] shrink-0">
                              {relShort}
                            </span>
                            <span className="truncate text-xs font-medium text-[var(--text-primary)] group-hover/rel:text-[var(--accent-brand-text)]">
                              {rel.title}
                            </span>
                          </button>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              title={`Stage: ${relCol?.label ?? rel.status}`}
                              className={`size-2 rounded-full ${relCol?.dotClass ?? "bg-[var(--text-muted)]"}`}
                            />
                            <button
                              type="button"
                              disabled={isLinkRelatedPending}
                              onClick={() => onUnlinkRelatedTask(task.id, rel.taskId, relShort)}
                              aria-label={`Unlink ${relShort}`}
                              className="inline-flex size-6 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-rose-500/15 hover:text-rose-600 cursor-pointer"
                            >
                              <X className="size-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Inline Link Task Picker */}
                {linkTaskOpen && (
                  <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="mono-label mr-1">RELATION:</span>
                      {TASK_LINK_RELATIONS.map((rel) => (
                        <button
                          key={rel.value}
                          type="button"
                          onClick={() => setLinkTaskRelation(rel.value)}
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold transition cursor-pointer ${
                            linkTaskRelation === rel.value
                              ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                              : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                          }`}
                        >
                          {rel.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-1">
                      {(
                        [
                          { id: "all", label: "All sources" },
                          { id: "jira", label: "Jira" },
                          { id: "github", label: "GitHub" },
                          { id: "gtasks", label: "Google Tasks" },
                          { id: "mcp", label: "MCP" },
                          { id: "personal", label: "Personal" },
                        ] as const
                      ).map((src) => (
                        <button
                          key={src.id}
                          type="button"
                          onClick={() => setLinkTaskSourceFilter(src.id)}
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                            linkTaskSourceFilter === src.id
                              ? "border-[var(--accent-blue)] bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]"
                              : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {src.label}
                        </button>
                      ))}
                    </div>

                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                        aria-hidden="true"
                      />
                      <Input
                        type="search"
                        value={linkTaskSearch}
                        onValueChange={setLinkTaskSearch}
                        placeholder="Search any task to link (same or different source)…"
                        className="h-9 w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] pl-8 pr-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                      />
                    </div>

                    <div className="max-h-44 overflow-y-auto overscroll-contain space-y-1 pr-0.5">
                      {linkTaskCandidates.length === 0 ? (
                        <p className="text-center text-xs text-[var(--text-muted)] py-2">
                          No unlinked tasks match your filter.
                        </p>
                      ) : (
                        linkTaskCandidates.map((cand) => (
                          <div
                            key={cand.id}
                            className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1.5"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <TaskSourceLogoTile task={cand} size="xs" />
                              <span className="font-mono text-[11px] font-semibold text-[var(--text-secondary)] shrink-0">
                                {formatShortExternalId(cand.externalId)}
                              </span>
                              <span className="truncate text-xs text-[var(--text-primary)]">
                                {cand.title}
                              </span>
                            </div>
                            <MarbleButton
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isLinkRelatedPending}
                              onClick={() => {
                                onLinkRelatedTask(task.id, cand.id, linkTaskRelation);
                              }}
                            >
                              Link
                            </MarbleButton>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}

                {/* AI Similar Task Suggestions for this Task */}
                {similarSuggestions.filter((s) => !s.alreadyLinked).length > 0 && (
                  <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <Sparkles
                        className="size-3.5 text-[var(--accent-brand)]"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <span className="mono-label text-[var(--accent-brand-text)]">
                        AI SIMILAR TASK SUGGESTIONS
                      </span>
                    </div>
                    <div className="space-y-1.5">
                      {similarSuggestions
                        .filter((s) => !s.alreadyLinked)
                        .slice(0, 4)
                        .map((sug) => (
                          <div
                            key={sug.task.id}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-[9px] border border-[var(--accent-brand)]/25 bg-[var(--accent-brand-soft)]/30 px-2.5 py-2"
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              <TaskSourceLogoTile task={sug.task} size="xs" className="mt-0.5" />
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-mono text-[11px] font-bold text-[var(--text-primary)]">
                                    {formatShortExternalId(sug.task.externalId)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => onSelectTask(sug.task.id)}
                                    className="truncate text-xs font-semibold text-[var(--text-primary)] hover:text-[var(--accent-brand-text)] cursor-pointer text-left"
                                  >
                                    {sug.task.title}
                                  </button>
                                  <span className="rounded-full bg-[var(--surface-card)] border border-[var(--border-default)] px-1.5 py-0.2 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)]">
                                    {Math.round(sug.score * 100)}%
                                  </span>
                                </div>
                                <p className="text-[11px] text-[var(--text-secondary)] truncate">
                                  {sug.reason}
                                </p>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <MarbleButton
                                type="button"
                                variant={sug.suggestedAction === "link" ? "blue" : "outline"}
                                size="sm"
                                disabled={isLinkRelatedPending}
                                onClick={() =>
                                  onLinkRelatedTask(task.id, sug.task.id, sug.suggestedRelation)
                                }
                              >
                                <Link2 className="size-3" aria-hidden="true" />
                                Link
                              </MarbleButton>
                              <MarbleButton
                                type="button"
                                variant={sug.suggestedAction === "merge" ? "primary" : "outline"}
                                size="sm"
                                disabled={isMergePending}
                                onClick={() => openMergePanelWith(sug.task.id)}
                              >
                                <GitMerge className="size-3" aria-hidden="true" />
                                Merge
                              </MarbleButton>
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Worklog Links & Attached PRs */}
              <div className="rounded-[12px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="mono-label">DAILY WORKLOG &amp; LINKED PRS</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!prMeta && (
                      <MarbleButton
                        variant={attachPrOpen ? "blue" : "outline"}
                        size="sm"
                        onClick={() => {
                          setAttachPrOpen((v) => !v);
                          setLinkDateOpen(false);
                        }}
                      >
                        <GitPullRequest
                          className="h-3.5 w-3.5"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        Attach PR
                      </MarbleButton>
                    )}
                    <MarbleButton
                      variant={linkDateOpen ? "blue" : "outline"}
                      size="sm"
                      disabled={isLinkPending}
                      onClick={() => {
                        setLinkDateOpen((v) => !v);
                        setAttachPrOpen(false);
                      }}
                    >
                      <CalendarDays className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                      Link to date
                    </MarbleButton>
                    {isLinkedToday ? (
                      <MarbleButton
                        variant="danger"
                        size="sm"
                        loading={isLinkPending}
                        onClick={() => onUnlinkDate(task.id, today, task.externalId)}
                      >
                        <Unlink className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                        Unlink today
                      </MarbleButton>
                    ) : (
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        loading={isLinkPending}
                        onClick={() => onLinkDate(task.id, today)}
                      >
                        <Link2 className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                        Link to today
                      </MarbleButton>
                    )}
                  </div>
                </div>

                {linkDateOpen && (
                  <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="mono-label">LINK TO WORKLOG DATE</span>
                      <div className="flex items-center gap-1">
                        {[
                          { label: "Yesterday", iso: shiftDateIso(today, -1) },
                          { label: "2 days ago", iso: shiftDateIso(today, -2) },
                          { label: "Today", iso: today },
                        ].map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => setLinkDateValue(preset.iso)}
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                              linkDateValue === preset.iso
                                ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                                : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <MarbleDatePicker
                        value={linkDateValue}
                        onChange={setLinkDateValue}
                        ariaLabel="Worklog date to link"
                        placeholder="YYYY-MM-DD"
                        size="sm"
                        className="flex-1"
                      />
                      <MarbleButton
                        type="button"
                        variant="blue"
                        size="sm"
                        disabled={
                          isLinkPending ||
                          !/^\d{4}-\d{2}-\d{2}$/.test(linkDateValue) ||
                          linkedDates.includes(linkDateValue)
                        }
                        onClick={() => {
                          if (!/^\d{4}-\d{2}-\d{2}$/.test(linkDateValue)) return;
                          onLinkDate(task.id, linkDateValue);
                          setLinkDateOpen(false);
                        }}
                        className="shrink-0"
                      >
                        <Link2 className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                        {linkedDates.includes(linkDateValue) ? "Already linked" : "Link"}
                      </MarbleButton>
                    </div>
                  </div>
                )}

                {linkedDates.length === 0 && linkedPrs.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    Not linked to a daily worklog or Pull Request yet.
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {linkedDates.map((linkedDate) => (
                      <span
                        key={linkedDate}
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 pl-2.5 pr-1 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            void navigate({ to: "/worklog", search: { date: linkedDate } });
                          }}
                          className="hover:underline cursor-pointer"
                        >
                          Worklog {linkedDate === today ? "today" : linkedDate}
                        </button>
                        <button
                          type="button"
                          onClick={() => onUnlinkDate(task.id, linkedDate, task.externalId)}
                          aria-label={`Unlink from ${linkedDate}`}
                          className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-rose-500/20 hover:text-rose-600 cursor-pointer"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </span>
                    ))}

                    {linkedPrs.map((pr) => {
                      const prShort = formatShortExternalId(pr.externalId);
                      return (
                        <span
                          key={pr.id}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] pl-2.5 pr-1 py-0.5 text-[11px] font-semibold text-[var(--accent-brand-text)]"
                        >
                          <GitPullRequest className="h-3 w-3 shrink-0" aria-hidden="true" />
                          <a
                            href={pr.url}
                            target="_blank"
                            rel="noreferrer"
                            className="hover:underline"
                            title={`${pr.externalId}: ${pr.title}`}
                          >
                            {prShort} · {pr.state}
                          </a>
                          <button
                            type="button"
                            onClick={() => onUnlinkPr(task.id, pr.id, prShort)}
                            aria-label={`Unlink PR ${prShort}`}
                            className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-rose-500/20 hover:text-rose-600 cursor-pointer"
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}

                {!prMeta && attachPrOpen && (
                  <div className="border-t border-[var(--border-subtle)] pt-3 space-y-2.5">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!prUrlInput.trim()) return;
                        onLinkPr({ taskId: task.id, prUrl: prUrlInput.trim() });
                        setPrUrlInput("");
                      }}
                      className="flex flex-col sm:flex-row gap-2"
                    >
                      <Input
                        type="url"
                        placeholder="https://github.com/owner/repo/pull/123"
                        value={prUrlInput}
                        onValueChange={setPrUrlInput}
                        className="flex-1 h-10 sm:h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                      />
                      <MarbleButton
                        type="submit"
                        variant="primary"
                        size="sm"
                        loading={isLinkPrPending}
                        disabled={!prUrlInput.trim()}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        {isLinkPrPending ? "Fetching…" : "Attach URL"}
                      </MarbleButton>
                    </form>

                    {suggestedPrs.length > 0 && (
                      <div className="space-y-1">
                        <div className="mono-label">SUGGESTED PRS</div>
                        {suggestedPrs.map(({ pr, meta }) => (
                          <div
                            key={pr.id}
                            className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--accent-brand)]/25 bg-[var(--surface-card)] px-2.5 py-1.5 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono font-bold text-[var(--accent-brand-text)] shrink-0">
                                {formatShortExternalId(pr.externalId)}
                              </span>
                              <span className="truncate text-[var(--text-primary)]">
                                {pr.title}
                              </span>
                              <span className="text-[11px] font-mono uppercase text-[var(--text-muted)] shrink-0">
                                {meta.prState}
                              </span>
                            </div>
                            <MarbleButton
                              variant="blue"
                              size="sm"
                              disabled={isLinkPrPending}
                              onClick={() => onLinkPr({ taskId: task.id, prTaskId: pr.id })}
                            >
                              Attach
                            </MarbleButton>
                          </div>
                        ))}
                      </div>
                    )}

                    {otherSyncedPrs.length > 0 && (
                      <div className="space-y-1">
                        <div className="mono-label">SYNCED PRS</div>
                        {otherSyncedPrs.map((pr) => (
                          <div
                            key={pr.id}
                            className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-mono font-semibold text-[var(--text-primary)] shrink-0">
                                {formatShortExternalId(pr.externalId)}
                              </span>
                              <span className="truncate text-[var(--text-secondary)]">
                                {pr.title}
                              </span>
                            </div>
                            <MarbleButton
                              variant="outline"
                              size="sm"
                              disabled={isLinkPrPending}
                              onClick={() => onLinkPr({ taskId: task.id, prTaskId: pr.id })}
                            >
                              Attach
                            </MarbleButton>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Personal Rich Comments Section */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <MessageSquare className="h-3.5 w-3.5 text-[var(--accent-brand)]" />
                    <span className="mono-label">PERSONAL COMMENTS ({comments.length})</span>
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    Private to you · links &amp; screenshots supported
                  </span>
                </div>

                {commentsQuery.isLoading ? (
                  <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-card)] p-4 text-xs text-[var(--text-muted)]">
                    Loading personal comments…
                  </div>
                ) : comments.length === 0 ? (
                  <div className="rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-card)] p-5 text-center text-xs text-[var(--text-secondary)]">
                    No personal notes yet. Drop a screenshot, paste a link, or jot down
                    implementation context below.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {comments.map((comment) => (
                      <div
                        key={comment.id}
                        className="rounded-[12px] border border-transparent bg-[var(--surface-card)] p-4 space-y-2 shadow-[var(--shadow-border)]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[11px] font-medium text-[var(--text-secondary)]">
                            {formatCommentTime(comment.createdAt)}
                          </span>
                          <button
                            type="button"
                            disabled={deleteCommentMutation.isPending}
                            onClick={() => deleteCommentMutation.mutate(comment.id)}
                            aria-label="Delete comment"
                            title="Delete comment"
                            className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-600 disabled:opacity-50 transition cursor-pointer"
                          >
                            {deleteCommentMutation.isPending &&
                            deleteCommentMutation.variables === comment.id ? (
                              <ActionSpinner size="xs" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                          </button>
                        </div>
                        <RichCommentViewer
                          contentJson={comment.contentJson}
                          fallbackText={comment.contentText}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Rich Comment Composer (flows below comments on phones; pinned at bottom on sm+) */}
            <div
              className={`shrink-0 border-t border-[var(--border-default)] bg-[var(--surface-card)] px-4 sm:px-6 ${
                noteComposerCollapsed
                  ? "pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]"
                  : "pt-3 pb-[max(0.875rem,env(safe-area-inset-bottom))]"
              }`}
            >
              <RichCommentEditor
                key={task.id}
                collapsible
                collapsed={noteComposerCollapsed}
                onCollapsedChange={setNoteComposerCollapsed}
                submitting={addCommentMutation.isPending}
                onUploadImage={uploadTaskImage}
                onSubmit={async (payload) => {
                  await addCommentMutation.mutateAsync(payload);
                }}
              />
            </div>
          </div>

          {/* PANE 2: DEDICATED FULL-HEIGHT DEVIN AGENT WORKSPACE (Side-by-side on wide sheets, tab on narrow) */}
          <div
            className={`${
              activeTab === "devin" ? "flex" : "hidden @[920px]/sheet:flex"
            } flex-1 min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--surface-canvas)] @[920px]/sheet:border-s @[920px]/sheet:border-[var(--border-default)] [contain:layout_style]`}
          >
            {/* Desktop Split-Pane Companion Header */}
            <div className="hidden @[920px]/sheet:flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-card)] px-4 py-2">
              <div className="flex items-center gap-2 min-w-0">
                <Cpu
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand)]"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span className="mono-label text-[var(--text-primary)]">
                  {codingAgentTabLabel.toUpperCase()}
                </span>
                {hasAwaitingDevin ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-brand-soft)] border border-[var(--accent-brand)]/35 px-1.5 py-0.2 font-mono text-[10.5px] font-bold text-[var(--accent-brand-text)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-brand)] animate-pulse" />
                    NEEDS INPUT
                  </span>
                ) : hasWorkingDevin ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-blue-soft)] border border-[var(--accent-blue)]/35 px-1.5 py-0.2 font-mono text-[10.5px] font-bold text-[var(--accent-blue)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-blue)] animate-pulse" />
                    WORKING
                  </span>
                ) : null}
              </div>
              {taskDevinSessions.length > 0 && (
                <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--text-secondary)] tabular-nums">
                  {taskDevinSessions.length} session{taskDevinSessions.length === 1 ? "" : "s"}
                </span>
              )}
            </div>

            {shouldMountDevinWorkspace && (
              <>
                {/* Session Switcher / New Session Bar (Single compact row on mobile & desktop) */}
                {(taskDevinSessions.length > 0 || anyCodingAgentConnected) && (
                  <div className="shrink-0 flex flex-nowrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 sm:px-5 py-1.5 sm:py-2">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto no-scrollbar">
                      {taskDevinSessions.map((sess) => {
                        const isSelected =
                          !creatingDevinSession && activeDevinSession?.id === sess.id;
                        const phase = getDevinPhase(sess.status);
                        return (
                          <button
                            key={sess.id}
                            type="button"
                            onClick={() => {
                              setSelectedSessionId(sess.id);
                              setCreatingDevinSession(false);
                            }}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-semibold transition cursor-pointer shrink-0 ${
                              isSelected
                                ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                                : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                phase === "awaiting_input"
                                  ? "bg-[var(--accent-brand)] animate-pulse"
                                  : phase === "working"
                                    ? "bg-[var(--accent-blue)] animate-pulse"
                                    : phase === "done"
                                      ? "bg-emerald-500"
                                      : "bg-[var(--text-muted)]"
                              }`}
                            />
                            <span>
                              {sess.provider === "t3code"
                                ? `${sess.metadata?.agentHarness || "T3"} · ${sess.devinSessionId.replace(/^mcp:launch:/, "").slice(0, 6)}`
                                : sess.devinSessionId.slice(0, 14)}
                            </span>
                            <span className="text-[11px] uppercase opacity-75">
                              {formatDevinStatus(sess.status).shortLabel}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {anyCodingAgentConnected && taskDevinSessions.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const next = !creatingDevinSession;
                          setCreatingDevinSession(next);
                          if (hasDevinDraft) {
                            persistDevinDraft({
                              repos: devinRepos,
                              instructions: devinInstructions,
                              includeContext: devinIncludeContext,
                              creatingSession: next,
                            });
                          }
                        }}
                        className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition cursor-pointer ${
                          creatingDevinSession
                            ? "border-[var(--border-strong)] bg-[var(--surface-card)] text-[var(--text-primary)]"
                            : "border-transparent bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)]"
                        }`}
                      >
                        {creatingDevinSession ? (
                          <>Back</>
                        ) : (
                          <>
                            <Plus className="h-3 w-3" aria-hidden="true" />
                            <span className="hidden sm:inline">New Session</span>
                            <span className="sm:hidden">New</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )}

                {/* Main Coding Agent Workspace Body */}
                {!anyCodingAgentConnected &&
                taskDevinSessions.length === 0 &&
                boardBots.length === 0 ? (
                  <div className="flex-1 flex items-center justify-center p-8">
                    <div className="max-w-md rounded-[12px] border border-transparent bg-[var(--surface-card)] p-6 text-center space-y-3 shadow-[var(--shadow-border)]">
                      <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
                        <Cpu className="h-5 w-5" aria-hidden="true" />
                      </div>
                      <h3 className="text-base font-bold text-[var(--text-primary)]">
                        Connect Devin or T3 Code to delegate tasks
                      </h3>
                      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                        Connect Devin AI or T3 Code (Claude Code &amp; Codex across your PCs) in
                        Integrations to launch sessions directly from tasks and stream live updates.
                      </p>
                      <div className="pt-1">
                        <MarbleButton
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            onClose();
                            void navigate({ to: "/integrations" });
                          }}
                        >
                          Connect Agent in Integrations
                          <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                        </MarbleButton>
                      </div>
                    </div>
                  </div>
                ) : creatingDevinSession || !activeDevinSession ? (
                  <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 pt-4 pb-12 sm:py-6 scroll-pb-24">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (anyCodingAgentConnected) {
                          startDevinMutation.mutate();
                        } else {
                          const targetId = selectedBoardBotId || boardBots[0]?.id;
                          if (targetId) delegateToBotMutation.mutate(targetId);
                        }
                      }}
                      className="rounded-[12px] border border-transparent bg-[var(--surface-card)] p-4 sm:p-5 space-y-4 shadow-[var(--shadow-border)]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-1 min-w-0">
                          <h3 className="text-sm font-bold text-[var(--text-primary)]">
                            Delegate [{shortId}] {task.title}
                          </h3>
                          <p className="text-xs text-[var(--text-secondary)]">
                            {effectiveAgentProvider === "t3code"
                              ? "T3 Code will launch a Claude Code / Codex thread on your selected PC with this task's full context."
                              : "Devin will receive this task's title, link, attribution under your name, and optional linked PRs and personal notes."}
                          </p>
                        </div>
                        {hasDevinDraft && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="rounded-full border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-brand-text)]">
                              Draft saved
                            </span>
                            <button
                              type="button"
                              onClick={discardDevinDraft}
                              className="text-[11px] font-medium text-[var(--text-muted)] hover:text-rose-600 cursor-pointer"
                            >
                              Reset
                            </button>
                          </div>
                        )}
                      </div>

                      {devinConnected && t3CodeConnected && (
                        <div className="flex items-center gap-1.5 rounded-full bg-[var(--surface-muted)] p-1 w-fit">
                          <button
                            type="button"
                            onClick={() => setAgentProvider("devin")}
                            className={`rounded-full px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                              effectiveAgentProvider === "devin"
                                ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            Devin AI
                          </button>
                          <button
                            type="button"
                            onClick={() => setAgentProvider("t3code")}
                            className={`rounded-full px-3 py-1 text-xs font-semibold transition cursor-pointer ${
                              effectiveAgentProvider === "t3code"
                                ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            T3 Code (Claude / Codex)
                          </button>
                        </div>
                      )}

                      {effectiveAgentProvider === "t3code" && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3">
                          <div className="sm:col-span-2 flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                              T3 Code Workspace
                              {t3Workspace?.integrationDisplayName
                                ? ` · ${t3Workspace.integrationDisplayName}`
                                : ""}
                            </span>
                            <button
                              type="button"
                              disabled={t3WorkspaceQuery.isFetching}
                              onClick={() => setT3WorkspaceRefreshTick((n) => n + 1)}
                              className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
                            >
                              <RefreshCw
                                className={`h-3 w-3 ${t3WorkspaceQuery.isFetching ? "animate-spin" : ""}`}
                                aria-hidden="true"
                              />
                              Refresh
                            </button>
                          </div>
                          <div className="space-y-1">
                            <label
                              htmlFor="t3-env-select"
                              className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                            >
                              Target PC / Environment
                            </label>
                            <select
                              id="t3-env-select"
                              value={t3EnvironmentId}
                              onChange={(e) => {
                                setT3EnvironmentId(e.target.value);
                                setT3ProjectId("");
                                setT3ProviderInstanceId("");
                                setT3Model("");
                              }}
                              className="w-full h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)]"
                            >
                              <option value="">Default (Primary PC)</option>
                              {(t3Workspace?.environments ?? []).map((env) => {
                                const isOffline =
                                  !env.isLocal &&
                                  env.status.toLowerCase() !== "connected" &&
                                  env.status.toLowerCase() !== "online";
                                return (
                                  <option key={env.environmentId} value={env.environmentId}>
                                    {env.label} {env.isLocal ? "(Local)" : "(Peer)"} ·{" "}
                                    {isOffline ? "Offline" : env.status}
                                  </option>
                                );
                              })}
                            </select>
                            {isSelectedT3EnvOffline && (
                              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                                This peer PC is currently offline ({selectedT3Env?.status}). Wake it
                                up or pick another PC before launching.
                              </p>
                            )}
                          </div>

                          <div className="space-y-1">
                            <label
                              htmlFor="t3-project-select"
                              className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                            >
                              T3 Project / Repo Folder
                            </label>
                            <select
                              id="t3-project-select"
                              value={t3ProjectId}
                              onChange={(e) => setT3ProjectId(e.target.value)}
                              className="w-full h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)]"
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

                          <div className="space-y-1">
                            <label
                              htmlFor="t3-provider-select"
                              className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                            >
                              Agent Harness (Claude Code / Codex)
                            </label>
                            <select
                              id="t3-provider-select"
                              value={t3ProviderInstanceId || selectedT3Provider?.instanceId || ""}
                              onChange={(e) => {
                                setT3ProviderInstanceId(e.target.value);
                                setT3Model("");
                              }}
                              className="w-full h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)]"
                            >
                              {(t3Workspace?.providers ?? []).length === 0 ? (
                                <option value="">Default T3 Provider</option>
                              ) : (
                                (t3Workspace?.providers ?? []).map((p) => (
                                  <option key={p.instanceId} value={p.instanceId}>
                                    {p.label} ({p.driverKind})
                                  </option>
                                ))
                              )}
                            </select>
                          </div>

                          <div className="space-y-1">
                            <label
                              htmlFor="t3-model-select"
                              className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                            >
                              Model &amp; Runtime Mode
                            </label>
                            <div className="flex gap-1.5">
                              <select
                                id="t3-model-select"
                                value={t3Model || selectedT3Provider?.models[0]?.id || ""}
                                onChange={(e) => setT3Model(e.target.value)}
                                className="flex-1 min-w-0 h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 text-xs text-[var(--text-primary)]"
                              >
                                {(selectedT3Provider?.models ?? []).length === 0 ? (
                                  <option value="">Default model</option>
                                ) : (
                                  (selectedT3Provider?.models ?? []).map((m) => (
                                    <option key={m.id} value={m.id}>
                                      {m.label}
                                    </option>
                                  ))
                                )}
                              </select>
                              <select
                                aria-label="T3 Runtime Mode"
                                value={t3RuntimeMode}
                                onChange={(e) =>
                                  setT3RuntimeMode(
                                    e.target.value as
                                      | "approval-required"
                                      | "auto-accept-edits"
                                      | "auto"
                                      | "full-access",
                                  )
                                }
                                className="h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2 text-xs text-[var(--text-primary)]"
                              >
                                <option value="auto-accept-edits">Auto-accept edits</option>
                                <option value="auto">Auto</option>
                                <option value="approval-required">Approval required</option>
                                <option value="full-access">Full access</option>
                              </select>
                            </div>
                          </div>

                          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                            <div className="flex flex-wrap items-center gap-3">
                              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={t3WorkspaceStrategy === "worktree"}
                                  onChange={(e) =>
                                    setT3WorkspaceStrategy(e.target.checked ? "worktree" : "root")
                                  }
                                />
                                <span>Isolate in a new Git worktree</span>
                              </label>
                              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={t3PlanMode}
                                  onChange={(e) => setT3PlanMode(e.target.checked)}
                                />
                                <span>Plan mode (propose plan before editing)</span>
                              </label>
                              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={t3CaptureScreenshots}
                                  onChange={(e) => setT3CaptureScreenshots(e.target.checked)}
                                />
                                <span>Capture screenshots (30-day R2)</span>
                              </label>
                              {!t3CaptureScreenshots &&
                                /\b(screenshots?|screen\s*shots?|visual\s+(?:proof|check|verification|diff)|capture\s+(?:a\s+|the\s+)?(?:screenshot|image|ui|screen))\b/i.test(
                                  devinInstructions,
                                ) && (
                                  <span className="rounded-full border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-brand-text)]">
                                    Auto-enabled from prompt
                                  </span>
                                )}
                            </div>
                          </div>
                          {t3Workspace?.reason && (
                            <div className="sm:col-span-2 rounded-[8px] border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300 break-words">
                              {t3Workspace.reason}
                            </div>
                          )}
                          {t3Workspace?.accessLevel === "read_only" && (
                            <div className="sm:col-span-2 rounded-[8px] border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                              T3 Code granted <strong>Read-only</strong> MCP access. Switch to{" "}
                              <strong>Supervised</strong> or <strong>Full access</strong> in T3 Code
                              → Settings → Sharing &amp; access to launch threads.
                            </div>
                          )}
                          {t3Workspace?.unauthenticatedWarning && (
                            <div className="sm:col-span-2 rounded-[8px] border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                              Connected without authentication. Enable OAuth or a Bearer token on
                              your T3 Code endpoint before exposing it publicly.
                            </div>
                          )}
                        </div>
                      )}

                      <DevinRepoPicker
                        id="devin-repos-input"
                        label="Target repositories (optional)"
                        value={devinRepos}
                        onChange={(nextRepos) => {
                          setDevinRepos(nextRepos);
                          persistDevinDraft({
                            repos: nextRepos,
                            instructions: devinInstructions,
                            includeContext: devinIncludeContext,
                            creatingSession: creatingDevinSession,
                          });
                        }}
                        projectId={task.projectId ?? activeProject?.id}
                        suggestedRepos={taskDefaultsRef.current.linkedRepos}
                        compact
                        onDefaultsLoaded={(defaults) => {
                          if (!hasDevinDraft && devinRepos.length === 0 && defaults.length > 0) {
                            setDevinRepos(defaults);
                          }
                        }}
                      />

                      <div className="space-y-1.5">
                        <label
                          htmlFor="devin-extra-instructions"
                          className="block text-[11px] font-semibold text-[var(--text-secondary)]"
                        >
                          Extra instructions for{" "}
                          {effectiveAgentProvider === "t3code" ? "T3 Code" : "Devin"} (optional)
                        </label>
                        <textarea
                          id="devin-extra-instructions"
                          rows={4}
                          placeholder="e.g. Reproduce the bug locally, take screenshots, open a PR, and verify CI checks pass…"
                          value={devinInstructions}
                          onChange={(e) => {
                            const next = e.target.value;
                            setDevinInstructions(next);
                            persistDevinDraft({
                              repos: devinRepos,
                              instructions: next,
                              includeContext: devinIncludeContext,
                              creatingSession: creatingDevinSession,
                            });
                          }}
                          className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-3 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={devinIncludeContext}
                            onChange={(e) => {
                              const next = e.target.checked;
                              setDevinIncludeContext(next);
                              persistDevinDraft({
                                repos: devinRepos,
                                instructions: devinInstructions,
                                includeContext: next,
                                creatingSession: creatingDevinSession,
                              });
                            }}
                          />
                          <span>
                            Include linked PRs &amp; my {comments.length} personal comments
                          </span>
                        </label>

                        <div className="flex flex-wrap items-center gap-2">
                          {boardBots.length > 0 && (
                            <>
                              {boardBots.length > 1 && (
                                <select
                                  aria-label="Select Board Devin Bot"
                                  value={selectedBoardBotId || boardBots[0]?.id || ""}
                                  onChange={(e) => setSelectedBoardBotId(e.target.value)}
                                  className="h-8 rounded-full border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)]"
                                >
                                  {boardBots.map((b) => (
                                    <option key={b.id} value={b.id}>
                                      {b.name}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <MarbleButton
                                type="button"
                                variant="outline"
                                size="sm"
                                loading={delegateToBotMutation.isPending}
                                onClick={() => {
                                  const targetId = selectedBoardBotId || boardBots[0]?.id;
                                  if (targetId) delegateToBotMutation.mutate(targetId);
                                }}
                              >
                                <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                                {delegateToBotMutation.isPending
                                  ? "Delegating…"
                                  : `Delegate to ${
                                      boardBots.find((b) => b.id === selectedBoardBotId)?.name ||
                                      boardBots[0]?.name ||
                                      "Board Bot"
                                    }`}
                              </MarbleButton>
                            </>
                          )}

                          {anyCodingAgentConnected && (
                            <MarbleButton
                              type="submit"
                              variant="primary"
                              size="sm"
                              loading={startDevinMutation.isPending}
                            >
                              <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                              {startDevinMutation.isPending
                                ? agentProvider === "t3code"
                                  ? "Launching T3 Code…"
                                  : "Launching Devin…"
                                : agentProvider === "t3code"
                                  ? "Launch T3 Code Thread"
                                  : "One-Off Session"}
                            </MarbleButton>
                          )}
                        </div>
                      </div>
                    </form>
                  </div>
                ) : (
                  <DevinSessionPanel key={activeDevinSession.id} session={activeDevinSession} />
                )}
              </>
            )}
          </div>
        </div>
      </aside>
    </div>
  );
}
