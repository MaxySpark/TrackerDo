import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type {
  AiProviderKind,
  BrainHistoryTurn,
  BrainThread,
  TaskLinkRelation,
} from "@trackerdo/api-contract";
import {
  ActionSpinner,
  MarbleButton,
  MarbleCard,
  MarbleDatePicker,
  StatusPill,
} from "@trackerdo/ui";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertCircle,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  History,
  Plug,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrainDuplicatesTab } from "../components/brain/BrainDuplicatesTab.js";
import { BrainSettingsDrawer } from "../components/brain/BrainSettingsDrawer.js";
import { RichMessageMarkdown } from "../components/DevinMarkdown.js";
import { ProjectUpdateComposer } from "../components/projects/ProjectUpdateComposer.js";
import { StandupDraftPanel } from "../components/StandupDraftPanel.js";
import { TaskSourceLogoTile } from "../components/TaskSourceBadge.js";
import { trackEvent } from "../lib/analytics.js";
import { extractApiErrorMessage, runApi, todayIso } from "../lib/api-client.js";
import { formatShortExternalId } from "../lib/github-pr.js";
import { useProjectScope } from "../lib/project-scope.js";
import { useWebMcpPageContext, useWebMcpTools } from "../lib/webmcp/index.js";

type BrainTab = "ask" | "updates" | "duplicates";

const QUICK_PROMPTS_BOARD: Array<{ label: string; query: string }> = [
  { label: "Blockers this week", query: "What blockers did I hit this week?" },
  { label: "Recent worklogs", query: "Summarize my recent worklogs" },
  { label: "Meeting decisions", query: "What did we decide in recent meetings?" },
  { label: "Priority tasks", query: "List my highest-priority open tasks" },
];

const QUICK_PROMPTS_ALL: Array<{ label: string; query: string }> = [
  { label: "Blockers across boards", query: "What blockers did I hit across my boards?" },
  { label: "Weekly summary", query: "Summarize my work across all boards this week" },
  { label: "Time allocation", query: "Where did I spend most of my time recently?" },
  { label: "Open tasks", query: "List my open tasks across projects" },
];

const FULL_DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const TIME_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return FULL_DATE_FORMATTER.format(new Date(y, m - 1, d));
}

function formatThreadTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return TIME_FORMATTER.format(date);
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}

function groupThreadsByRecency(threads: readonly BrainThread[]): Array<{
  label: string;
  items: BrainThread[];
}> {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const weekAgo = startOfToday - 6 * 24 * 60 * 60 * 1000;

  const today: BrainThread[] = [];
  const thisWeek: BrainThread[] = [];
  const earlier: BrainThread[] = [];

  for (const thread of threads) {
    const ts = new Date(thread.updatedAt).getTime();
    if (Number.isNaN(ts) || ts >= startOfToday) {
      today.push(thread);
    } else if (ts >= weekAgo) {
      thisWeek.push(thread);
    } else {
      earlier.push(thread);
    }
  }

  return [
    { label: "Today", items: today },
    { label: "This week", items: thisWeek },
    { label: "Earlier", items: earlier },
  ].filter((g) => g.items.length > 0);
}

function buildSourcesSummary(turn: BrainHistoryTurn): string {
  const parts: string[] = [];
  const logCount = turn.citations.length;
  const taskCount = (turn.taskMatches ?? []).length;
  const mcpServers = Array.from(
    new Set((turn.mcpSources ?? []).map((src) => src.serverName).filter(Boolean)),
  );

  if (logCount > 0) parts.push(`${logCount} ${logCount === 1 ? "log" : "logs"}`);
  if (taskCount > 0) parts.push(`${taskCount} ${taskCount === 1 ? "task" : "tasks"}`);
  if (mcpServers.length > 0) parts.push(mcpServers.join(", "));
  return parts.join(" · ");
}

function PromptComposer({
  value,
  onChange,
  onSubmit,
  placeholder,
  ariaLabel,
  pending,
  inputRef,
  footerLeft,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  placeholder: string;
  ariaLabel: string;
  pending: boolean;
  inputRef?: React.RefObject<HTMLTextAreaElement | null>;
  footerLeft?: React.ReactNode;
}) {
  const canSubmit = value.trim().length > 0 && !pending;

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (canSubmit) onSubmit();
  };

  return (
    <form
      onSubmit={handleFormSubmit}
      className="rounded-[14px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] focus-within:ring-2 focus-within:ring-[var(--accent-brand)]/25 transition-shadow duration-150"
    >
      <textarea
        ref={inputRef}
        rows={2}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (canSubmit) onSubmit();
          }
        }}
        aria-label={ariaLabel}
        placeholder={placeholder}
        className="block w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-base sm:text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
      />
      <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1">
        <div className="flex items-center gap-2 min-w-0 text-xs text-[var(--text-muted)]">
          {footerLeft}
        </div>
        <button
          type="submit"
          disabled={!canSubmit}
          aria-label={pending ? "Submitting question" : "Send question"}
          className="inline-flex h-8 items-center justify-center gap-1.5 rounded-[8px] bg-[var(--btn-primary-bg)] ps-2.5 pe-3 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] active:scale-[0.96] transition-[background-color,opacity,transform] duration-150 cursor-pointer shrink-0"
        >
          {pending ? (
            <ActionSpinner size="sm" />
          ) : (
            <ArrowUp className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
          )}
          <span>{pending ? "Thinking…" : "Ask"}</span>
        </button>
      </div>
    </form>
  );
}

function TurnAnswerCard({
  turn,
  defaultExpandedSources,
  onOpenWorklog,
  onOpenTask,
}: {
  turn: BrainHistoryTurn;
  defaultExpandedSources: boolean;
  onOpenWorklog: (date: string) => void;
  onOpenTask: (taskId: string) => void;
}) {
  const [sourcesOpen, setSourcesOpen] = useState(defaultExpandedSources);
  const [copied, setCopied] = useState(false);

  const taskMatches = turn.taskMatches ?? [];
  const mcpSources = turn.mcpSources ?? [];
  const totalSources = turn.citations.length + taskMatches.length + mcpSources.length;
  const summaryLabel = buildSourcesSummary(turn);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(turn.answer);
      setCopied(true);
      toast.success("Copied");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Unable to copy");
    }
  };

  return (
    <article className="space-y-2.5">
      <div className="flex items-baseline justify-between gap-3 px-0.5">
        <h2 className="text-[15px] font-semibold text-[var(--text-primary)] tracking-[-0.015em] leading-snug text-balance">
          {turn.question}
        </h2>
        <time
          dateTime={turn.createdAt}
          className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums"
        >
          {formatThreadTimestamp(turn.createdAt)}
        </time>
      </div>

      <MarbleCard variant="white" padding="md" className="space-y-4">
        <div className="max-w-[68ch] text-pretty text-sm leading-[1.6] text-[var(--text-body)]">
          <RichMessageMarkdown content={turn.answer} />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {totalSources > 0 ? (
              <button
                type="button"
                aria-expanded={sourcesOpen}
                onClick={() => setSourcesOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-subtle)] ps-2.5 pe-2 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,color] duration-150 cursor-pointer"
              >
                <span className="truncate">{summaryLabel}</span>
                {sourcesOpen ? (
                  <ChevronUp className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <ChevronDown
                    className="size-3.5 shrink-0"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                )}
              </button>
            ) : (
              <span className="text-xs text-[var(--text-muted)]">No sources</span>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1.5 rounded-[7px] ps-2 pe-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,color] duration-150 cursor-pointer"
          >
            {copied ? (
              <Check
                className="size-3.5 text-emerald-600 dark:text-emerald-400"
                strokeWidth={2}
                aria-hidden="true"
              />
            ) : (
              <Copy className="size-3.5" strokeWidth={2} aria-hidden="true" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
        </div>

        {sourcesOpen && totalSources > 0 && (
          <div className="space-y-3.5 pt-1">
            {turn.citations.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
                  Worklogs
                </div>
                <div className="divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)]">
                  {turn.citations.map((hit) => (
                    <div
                      key={hit.worklogId}
                      className="p-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2.5"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                            {formatIsoDate(hit.date)}
                          </span>
                          <StatusPill tone="mint" className="tabular-nums">
                            {hit.hoursLogged}h
                          </StatusPill>
                        </div>
                        <p className="max-w-[68ch] text-xs text-[var(--text-secondary)] leading-relaxed line-clamp-2">
                          {hit.snippet.replace(/\[|\]/g, "")}
                        </p>
                      </div>
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        aria-label={`Open worklog for ${formatIsoDate(hit.date)}`}
                        onClick={() => onOpenWorklog(hit.date)}
                        className="shrink-0 self-start"
                      >
                        <span>View log</span>
                        <ArrowUpRight
                          className="size-3.5 rtl:-scale-x-100"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      </MarbleButton>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {taskMatches.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
                  Tasks
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {taskMatches.map((tm) => (
                    <button
                      key={tm.id}
                      type="button"
                      onClick={() => onOpenTask(tm.id)}
                      className="flex items-start justify-between gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 text-start hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color] duration-150 cursor-pointer"
                    >
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <span className="mt-0.5 shrink-0">
                          <TaskSourceLogoTile
                            task={{
                              provider: tm.provider,
                              externalId: tm.externalId,
                              mcpServerName: tm.mcpServerName,
                              metadataJson: null,
                            }}
                            size="xs"
                          />
                        </span>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                              {formatShortExternalId(tm.externalId)}
                            </span>
                            <StatusPill tone="neutral">{tm.status}</StatusPill>
                          </div>
                          <div className="text-xs font-semibold text-[var(--text-primary)] leading-snug line-clamp-2">
                            {tm.title}
                          </div>
                        </div>
                      </div>
                      <ArrowUpRight
                        className="size-3.5 shrink-0 text-[var(--text-muted)] mt-0.5 rtl:-scale-x-100"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {mcpSources.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Plug
                  className="size-3 text-[var(--text-muted)]"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                {Array.from(new Set(mcpSources.map((s) => s.serverName))).map((serverName) => (
                  <span
                    key={serverName}
                    className="inline-flex items-center rounded-full bg-[var(--surface-subtle)] border border-[var(--border-subtle)] px-2.5 py-0.5 text-xs font-medium text-[var(--text-secondary)]"
                  >
                    {serverName}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </MarbleCard>
    </article>
  );
}

function ThreadListRows({
  threads,
  activeThreadId,
  onSelectThread,
  onDeleteThread,
}: {
  threads: readonly BrainThread[];
  activeThreadId: string | null;
  onSelectThread: (threadId: string) => void;
  onDeleteThread: (threadId: string) => void;
}) {
  const groups = useMemo(() => groupThreadsByRecency(threads), [threads]);

  return (
    <div className="space-y-4">
      {groups.map((group) => (
        <div key={group.label} className="space-y-1">
          <div className="px-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
            {group.label}
          </div>
          <div className="divide-y divide-[var(--border-subtle)] rounded-[12px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] overflow-hidden">
            {group.items.map((thread) => {
              const selected = thread.id === activeThreadId;
              const lastTurn = thread.turns[thread.turns.length - 1];
              const sources = lastTurn ? buildSourcesSummary(lastTurn) : "";
              return (
                <div
                  key={thread.id}
                  className={`group flex items-center gap-2 transition-[background-color] duration-150 ${
                    selected
                      ? "bg-[var(--accent-brand-soft)]"
                      : "hover:bg-[var(--surface-hover)]/60"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectThread(thread.id)}
                    aria-current={selected ? "true" : undefined}
                    className="flex-1 min-w-0 flex items-center justify-between gap-3 px-3.5 py-2.5 text-start focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent-brand)] cursor-pointer"
                  >
                    <span
                      className={`truncate text-sm ${
                        selected
                          ? "font-semibold text-[var(--accent-brand-text)]"
                          : "font-medium text-[var(--text-primary)]"
                      }`}
                    >
                      {thread.title}
                    </span>
                    <span className="shrink-0 flex items-center gap-2 text-xs text-[var(--text-muted)] tabular-nums">
                      {thread.turns.length > 1 ? (
                        <span>{thread.turns.length} turns</span>
                      ) : sources ? (
                        <span className="hidden sm:inline">{sources}</span>
                      ) : null}
                      <span>{formatThreadTimestamp(thread.updatedAt)}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteThread(thread.id)}
                    aria-label={`Delete conversation: ${thread.title}`}
                    title="Delete"
                    className="me-2 inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-muted)] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-[var(--surface-subtle)] hover:text-rose-600 dark:hover:text-rose-400 focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)] transition-[opacity,background-color,color] duration-150 cursor-pointer"
                  >
                    <Trash2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

export function BrainPage() {
  const navigate = useNavigate();
  const routeSearch = useSearch({ from: "/brain" });
  const queryClient = useQueryClient();
  const { activeProject, openEditProjectDrawer } = useProjectScope();

  const [activeTab, setActiveTab] = useState<BrainTab>(routeSearch.tab ?? "ask");
  const [questionText, setQuestionText] = useState("");
  const [followUpText, setFollowUpText] = useState("");
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(
    routeSearch.thread ?? null,
  );
  const [showingHome, setShowingHome] = useState(!routeSearch.thread);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);
  const [standupDate, setStandupDate] = useState(() => todayIso());
  const [standupOpen, setStandupOpen] = useState(true);
  const [liveStatus, setLiveStatus] = useState("");

  const consumedQueryRef = useRef<string | null>(null);
  const promptInputRef = useRef<HTMLTextAreaElement>(null);

  const historyQueryKey = useMemo(
    () => ["search", "history", activeProject?.id ?? "all"] as const,
    [activeProject?.id],
  );

  const historyQuery = useQuery({
    queryKey: historyQueryKey,
    staleTime: 30_000,
    queryFn: () =>
      runApi((api) =>
        api.search.listHistory({
          query: activeProject ? { projectId: activeProject.id, limit: "30" } : { limit: "30" },
        }),
      ),
  });

  const threads = historyQuery.data ?? [];

  const aiConfigQuery = useQuery({
    queryKey: ["search", "ai-config"],
    queryFn: () => runApi((api) => api.search.aiConfig()),
  });

  const brainReadinessWorklogsQuery = useQuery({
    queryKey: ["worklogs", "list", todayIso().slice(0, 7), activeProject?.id ?? "all"],
    staleTime: 60_000,
    queryFn: () =>
      runApi((api) =>
        api.worklogs.list({
          query: activeProject
            ? { month: todayIso().slice(0, 7), projectId: activeProject.id }
            : { month: todayIso().slice(0, 7) },
        }),
      ),
  });

  const brainReadinessTasksQuery = useQuery({
    queryKey: ["tasks", "list", activeProject?.id ?? "all"],
    staleTime: 60_000,
    queryFn: () =>
      runApi((api) =>
        api.tasks.list({
          query: activeProject ? { projectId: activeProject.id } : {},
        }),
      ),
  });

  const hasBrainData =
    (brainReadinessWorklogsQuery.data?.length ?? 0) > 0 ||
    (brainReadinessTasksQuery.data?.length ?? 0) > 0 ||
    threads.length > 0;
  const isBrainReadinessLoaded =
    !brainReadinessWorklogsQuery.isLoading && !brainReadinessTasksQuery.isLoading;

  const activeAiProviderLabel = useMemo(() => {
    const cfg = aiConfigQuery.data;
    if (!cfg) return null;
    if (cfg.resolvedProvider === "gemini") return "Gemini AI";
    if (cfg.resolvedProvider === "ollama" || cfg.resolvedProvider === "openai-compat") {
      return "Local AI";
    }
    return "Keyword search only";
  }, [aiConfigQuery.data]);

  const similarPairsQuery = useQuery({
    queryKey: ["tasks", "similar-pairs"],
    queryFn: () => runApi((api) => api.tasks.similarPairs({ query: { limit: "12" } })),
  });

  const unlinkedPairs = useMemo(
    () => (similarPairsQuery.data ?? []).filter((p) => !p.alreadyLinked),
    [similarPairsQuery.data],
  );

  useEffect(() => {
    if (routeSearch.tab && routeSearch.tab !== activeTab) {
      setActiveTab(routeSearch.tab);
    }
  }, [routeSearch.tab, activeTab]);

  useEffect(() => {
    if (routeSearch.thread) {
      setSelectedThreadId(routeSearch.thread);
      setShowingHome(false);
    }
  }, [routeSearch.thread]);

  useEffect(() => {
    if (selectedThreadId && threads.length > 0 && !threads.some((t) => t.id === selectedThreadId)) {
      setSelectedThreadId(null);
      setShowingHome(true);
    }
  }, [threads, selectedThreadId]);

  const activeThread = useMemo<BrainThread | null>(() => {
    if (showingHome) return null;
    if (selectedThreadId) {
      return threads.find((t) => t.id === selectedThreadId) ?? null;
    }
    return null;
  }, [showingHome, selectedThreadId, threads]);

  const updateUrl = useCallback(
    (next: { tab?: BrainTab; thread?: string | null; q?: string | undefined }) => {
      const resolvedTab = next.tab ?? activeTab;
      const resolvedThread =
        next.thread === null
          ? undefined
          : next.thread !== undefined
            ? next.thread
            : (selectedThreadId ?? undefined);
      void navigate({
        to: "/brain",
        replace: true,
        search: {
          tab: resolvedTab,
          thread: resolvedThread,
          q: next.q,
        },
      });
    },
    [navigate, activeTab, selectedThreadId],
  );

  const askMutation = useMutation({
    mutationFn: ({ question, threadId }: { question: string; threadId?: string | null }) =>
      runApi((api) =>
        api.search.ask({
          payload: {
            question,
            limit: 8,
            projectId: activeProject?.id,
            threadId: threadId ?? undefined,
          },
        }),
      ),
    onMutate: () => {
      setLiveStatus("Searching…");
    },
    onSuccess: (res, vars) => {
      const threadId = res.threadId ?? vars.threadId ?? crypto.randomUUID();
      const newTurn: BrainHistoryTurn = {
        id: res.turnId ?? crypto.randomUUID(),
        question: res.question,
        answer: res.answer,
        mode: res.mode,
        provider: res.provider,
        model: res.model,
        toolsUsed: [...res.toolsUsed],
        citations: [...res.citations],
        taskMatches: res.taskMatches ? [...res.taskMatches] : undefined,
        mcpSources: res.mcpSources ? [...res.mcpSources] : undefined,
        createdAt: res.createdAt ?? new Date().toISOString(),
      };

      queryClient.setQueryData<BrainThread[]>(historyQueryKey, (existing = []) => {
        const idx = existing.findIndex((t) => t.id === threadId);
        const prev = idx >= 0 ? existing[idx] : undefined;
        if (prev) {
          const updated: BrainThread = {
            ...prev,
            updatedAt: newTurn.createdAt,
            turns: [...prev.turns, newTurn],
          };
          return [updated, ...existing.slice(0, idx), ...existing.slice(idx + 1)];
        }
        const created: BrainThread = {
          id: threadId,
          title: res.question.slice(0, 120),
          projectId: activeProject?.id ?? null,
          createdAt: newTurn.createdAt,
          updatedAt: newTurn.createdAt,
          turns: [newTurn],
        };
        return [created, ...existing];
      });

      setSelectedThreadId(threadId);
      setShowingHome(false);
      setQuestionText("");
      setFollowUpText("");
      updateUrl({ tab: "ask", thread: threadId, q: undefined });

      const sourceCount =
        res.citations.length + (res.taskMatches?.length ?? 0) + (res.mcpSources?.length ?? 0);
      setLiveStatus(
        sourceCount > 0
          ? `Answer ready with ${sourceCount} ${sourceCount === 1 ? "source" : "sources"}.`
          : "Answer ready.",
      );
      trackEvent("ai_brain_asked", {
        provider: res.provider,
        citations_count: res.citations.length,
      });
    },
    onError: () => {
      setLiveStatus("Unable to answer right now.");
    },
  });

  useEffect(() => {
    const incomingQ = routeSearch.q?.trim();
    if (!incomingQ || consumedQueryRef.current === incomingQ) return;
    consumedQueryRef.current = incomingQ;
    setActiveTab("ask");
    setShowingHome(true);
    setSelectedThreadId(null);
    setQuestionText(incomingQ);
    askMutation.mutate({ question: incomingQ, threadId: null });
  }, [routeSearch.q, askMutation]);

  const deleteThreadMutation = useMutation({
    mutationFn: (threadId: string) =>
      runApi((api) => api.search.deleteHistoryThread({ params: { threadId } })),
    onSuccess: (_res, threadId) => {
      queryClient.setQueryData<BrainThread[]>(historyQueryKey, (existing = []) =>
        existing.filter((t) => t.id !== threadId),
      );
      if (selectedThreadId === threadId || activeThread?.id === threadId) {
        setSelectedThreadId(null);
        setShowingHome(true);
        updateUrl({ thread: null });
      }
      toast.success("Deleted");
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Unable to delete conversation"));
    },
  });

  const clearHistoryMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.search.clearHistory({
          query: activeProject ? { projectId: activeProject.id } : {},
        }),
      ),
    onSuccess: () => {
      queryClient.setQueryData<BrainThread[]>(historyQueryKey, []);
      setSelectedThreadId(null);
      setShowingHome(true);
      setHistoryDrawerOpen(false);
      updateUrl({ thread: null });
      toast.success("History cleared");
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Unable to clear history"));
    },
  });

  const linkPairMutation = useMutation({
    mutationFn: ({
      taskId,
      targetTaskId,
      relation,
    }: {
      taskId: string;
      targetTaskId: string;
      relation: TaskLinkRelation;
    }) =>
      runApi((api) =>
        api.tasks.linkTask({
          params: { taskId },
          payload: { targetTaskId, relation },
        }),
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      toast.success("Tasks linked");
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Unable to link tasks"));
    },
  });

  const mergePairMutation = useMutation({
    mutationFn: ({ targetTaskId, sourceTaskId }: { targetTaskId: string; sourceTaskId: string }) =>
      runApi((api) =>
        api.tasks.merge({
          params: { taskId: targetTaskId },
          payload: { sourceTaskId },
        }),
      ),
    onSuccess: async (res) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
      ]);
      toast.success(`Merged into ${formatShortExternalId(res.task.externalId)}`);
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Unable to merge tasks"));
    },
  });

  const savedStandupQuery = useQuery({
    queryKey: ["search", "standup", standupDate, activeProject?.id ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.search.getStandup({
          query: activeProject
            ? { date: standupDate, projectId: activeProject.id }
            : { date: standupDate },
        }),
      ),
  });

  const savedStandup = savedStandupQuery.data ?? null;

  const standupMutation = useMutation({
    mutationFn: (dateIso: string) =>
      runApi((api) =>
        api.search.draftStandup({
          payload: {
            date: dateIso,
            projectId: activeProject?.id,
          },
        }),
      ),
    onSuccess: (res, dateIso) => {
      queryClient.setQueryData(["search", "standup", dateIso, activeProject?.id ?? "all"], res);
      setStandupOpen(true);
      trackEvent("ai_standup_generated", {
        source: "brain",
        provider: res.provider,
      });
      toast.success(`Standup drafted for ${formatIsoDate(res.targetDate ?? dateIso)}`);
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Unable to draft standup"));
    },
  });

  const openAskHome = () => {
    setShowingHome(true);
    setSelectedThreadId(null);
    setHistoryDrawerOpen(false);
    setFollowUpText("");
    updateUrl({ tab: "ask", thread: null, q: undefined });
    window.setTimeout(() => promptInputRef.current?.focus(), 20);
  };

  const selectThread = (threadId: string) => {
    setSelectedThreadId(threadId);
    setShowingHome(false);
    setHistoryDrawerOpen(false);
    updateUrl({ tab: "ask", thread: threadId, q: undefined });
  };

  const submitNewQuestion = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || askMutation.isPending) return;
    setQuestionText(trimmed);
    askMutation.mutate({ question: trimmed, threadId: null });
  };

  const submitFollowUp = () => {
    const trimmed = followUpText.trim();
    if (!trimmed || !activeThread || askMutation.isPending) return;
    askMutation.mutate({ question: trimmed, threadId: activeThread.id });
  };

  const handleRerunLatest = () => {
    if (!activeThread || askMutation.isPending) return;
    const latestTurn = activeThread.turns[activeThread.turns.length - 1];
    if (!latestTurn) return;
    askMutation.mutate({ question: latestTurn.question, threadId: activeThread.id });
  };

  const handleTabChange = (value: string | null) => {
    if (value === "ask" || value === "updates" || value === "duplicates") {
      setActiveTab(value);
      updateUrl({ tab: value });
    }
  };

  const aiCfg = aiConfigQuery.data;
  const quickPrompts = activeProject ? QUICK_PROMPTS_BOARD : QUICK_PROMPTS_ALL;

  useWebMcpPageContext("/brain", "AI Brain", {
    activeTab,
    activeThreadId: activeThread?.id ?? null,
    historyCount: threads.length,
    standupDate,
    settingsOpen,
    similarPairsCount: unlinkedPairs.length,
  });

  useWebMcpTools("page-brain", [
    {
      name: "trackerdo_brain_ask",
      title: "Ask AI Brain",
      description:
        "Asks TrackerDo AI Brain a natural-language question across worklogs, synced tasks, and Brain-enabled MCP servers, persisting the turn in history and returning citations.",
      category: "brain",
      annotations: { readOnlyHint: false },
      inputSchema: {
        type: "object",
        properties: {
          question: { type: "string", description: "Question to ask AI Brain" },
          threadId: { type: "string", description: "Optional thread ID for a follow-up question" },
        },
        required: ["question"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const q = String(args.question ?? "").trim();
        const tid =
          typeof args.threadId === "string" && args.threadId.trim() ? args.threadId.trim() : null;
        setActiveTab("ask");
        return await askMutation.mutateAsync({ question: q, threadId: tid });
      },
    },
    {
      name: "trackerdo_brain_list_history",
      title: "List AI Brain History",
      description: "Returns saved AI Brain conversation threads for the active scope.",
      category: "brain",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({ threads }),
    },
    {
      name: "trackerdo_brain_draft_standup",
      title: "Draft AI Brain Standup",
      description: "Generates an AI standup draft for a specific date and opens Draft Updates.",
      category: "brain",
      inputSchema: {
        type: "object",
        properties: {
          date: { type: "string", description: "Optional YYYY-MM-DD standup date" },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const target =
          typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date.trim())
            ? args.date.trim()
            : standupDate;
        setStandupDate(target);
        setActiveTab("updates");
        return await standupMutation.mutateAsync(target);
      },
    },
    {
      name: "trackerdo_brain_get_similar_tasks",
      title: "Get Similar / Duplicate Task Pairs",
      description:
        "Returns AI-detected similar or duplicate task pairs across Jira, GitHub, and MCP.",
      category: "brain",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({ pairs: unlinkedPairs }),
    },
    {
      name: "trackerdo_brain_link_or_merge_pair",
      title: "Link or Merge Similar Task Pair",
      description:
        "Links two tasks together or merges sourceTaskId into targetTaskId (merging requires confirmation).",
      category: "brain",
      confirmMessage: (args) =>
        args.action === "merge"
          ? `Merge task ${String(args.sourceTaskId)} into ${String(args.targetTaskId)}?`
          : null,
      annotations: { consequentialHint: true },
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["link", "merge"] },
          targetTaskId: { type: "string" },
          sourceTaskId: { type: "string" },
          relation: {
            type: "string",
            enum: ["relates_to", "blocks", "blocked_by", "duplicates", "parent_of", "child_of"],
            default: "relates_to",
          },
        },
        required: ["action", "targetTaskId", "sourceTaskId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const targetTaskId = String(args.targetTaskId);
        const sourceTaskId = String(args.sourceTaskId);
        if (args.action === "merge") {
          return await mergePairMutation.mutateAsync({ targetTaskId, sourceTaskId });
        }
        return await linkPairMutation.mutateAsync({
          taskId: targetTaskId,
          targetTaskId: sourceTaskId,
          relation: (args.relation as TaskLinkRelation | undefined) ?? "relates_to",
        });
      },
    },
    {
      name: "trackerdo_brain_get_config",
      title: "Get AI Brain Provider Config",
      description:
        "Returns the active AI Brain provider, model, and base URL (never returns API keys).",
      category: "brain",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        provider: aiCfg?.provider ?? "auto",
        resolvedProvider: aiCfg?.resolvedProvider ?? "local-fts5",
        model: aiCfg?.model ?? "d1-fts5-extractive",
        baseUrl: aiCfg?.baseUrl ?? null,
        hasCustomApiKey: Boolean(aiCfg?.hasApiKey),
      }),
    },
    {
      name: "trackerdo_brain_set_provider",
      title: "Switch AI Brain Provider",
      description:
        "Updates the runtime AI Brain provider (auto, gemini, ollama, openai-compat, local-fts5) and optional model/baseUrl.",
      category: "brain",
      inputSchema: {
        type: "object",
        properties: {
          provider: {
            type: "string",
            enum: ["auto", "gemini", "ollama", "openai-compat", "local-fts5"],
          },
          model: { type: "string" },
          baseUrl: { type: "string" },
        },
        required: ["provider"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const nextProvider = args.provider as AiProviderKind;
        const nextModel = typeof args.model === "string" ? args.model.trim() : undefined;
        const nextBaseUrl = typeof args.baseUrl === "string" ? args.baseUrl.trim() : undefined;
        const saved = await runApi((api) =>
          api.search.updateAiConfig({
            payload: {
              provider: nextProvider,
              model: nextModel || undefined,
              baseUrl: nextBaseUrl || undefined,
            },
          }),
        );
        await queryClient.invalidateQueries({ queryKey: ["search", "ai-config"] });
        toast.success("AI provider settings saved");
        return saved;
      },
    },
  ]);

  return (
    <div className="space-y-5">
      <div role="status" aria-live="polite" className="sr-only">
        {liveStatus}
      </div>

      <Tabs value={activeTab} onValueChange={handleTabChange} className="space-y-5">
        {/* Clean single-row toolbar: leading tabs, quiet trailing utilities */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList
            aria-label="AI Brain sections"
            className="inline-flex items-center gap-0.5 rounded-[10px] bg-[var(--surface-muted)] p-1"
          >
            <TabsTab
              value="ask"
              className="inline-flex items-center gap-1.5 rounded-[6px] border border-transparent px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,color] duration-150 cursor-pointer"
            >
              <span>Ask</span>
            </TabsTab>
            <TabsTab
              value="updates"
              className="inline-flex items-center gap-1.5 rounded-[6px] border border-transparent px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,color] duration-150 cursor-pointer"
            >
              <span>Draft updates</span>
            </TabsTab>
            <TabsTab
              value="duplicates"
              className="inline-flex items-center gap-1.5 rounded-[6px] border border-transparent px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,color] duration-150 cursor-pointer"
            >
              <span>Duplicates</span>
              {unlinkedPairs.length > 0 && (
                <span className="rounded-full bg-[var(--accent-brand-soft)] px-1.5 py-0.25 font-mono text-[10px] font-bold text-[var(--accent-brand-text)] tabular-nums">
                  {unlinkedPairs.length}
                </span>
              )}
            </TabsTab>
          </TabsList>

          <div className="flex items-center gap-2">
            {activeTab === "ask" && threads.length > 0 && (
              <button
                type="button"
                onClick={() => setHistoryDrawerOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] ps-2 pe-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,color] duration-150 cursor-pointer"
              >
                <History className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                <span>History</span>
                <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  {threads.length}
                </span>
              </button>
            )}

            {activeAiProviderLabel && (
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                title="Change AI provider or model"
                className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className={`size-1.5 rounded-full ${
                    aiConfigQuery.data?.resolvedProvider === "local-fts5"
                      ? "bg-amber-500"
                      : "bg-emerald-500"
                  }`}
                />
                <span>{activeAiProviderLabel}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="AI provider settings"
              title="AI provider settings"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,color] duration-150 cursor-pointer"
            >
              <SlidersHorizontal className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* TAB 1: ASK (Single focused column — no floating empty history sidebar) */}
        <TabsPanel value="ask" className="outline-none">
          <div className="mx-auto w-full max-w-[760px] space-y-5">
            {askMutation.isError && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-rose-500/35 bg-rose-500/8 px-4 py-3 text-sm text-rose-700 dark:text-rose-300"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle
                    className="size-4 shrink-0 mt-0.5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>
                    {extractApiErrorMessage(
                      askMutation.error,
                      "Unable to answer right now. Check your connection or provider settings and try again.",
                    )}
                  </span>
                </div>
                {askMutation.variables && (
                  <MarbleButton
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (askMutation.variables) {
                        askMutation.mutate(askMutation.variables);
                      }
                    }}
                  >
                    Try again
                  </MarbleButton>
                )}
              </div>
            )}

            {activeThread ? (
              <div className="space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={openAskHome}
                    className="inline-flex items-center gap-1.5 rounded-[7px] ps-1.5 pe-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,color] duration-150 cursor-pointer"
                  >
                    <ArrowLeft
                      className="size-3.5 rtl:-scale-x-100"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <span>All questions</span>
                  </button>
                  <div className="flex items-center gap-1.5">
                    <MarbleButton
                      variant="outline"
                      size="sm"
                      disabled={askMutation.isPending}
                      onClick={handleRerunLatest}
                    >
                      <RefreshCw
                        className={`size-3.5 ${askMutation.isPending ? "animate-spin" : ""}`}
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>Refresh</span>
                    </MarbleButton>
                    <MarbleButton variant="outline" size="sm" onClick={openAskHome}>
                      <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      <span>New</span>
                    </MarbleButton>
                  </div>
                </div>

                <div className="space-y-6">
                  {activeThread.turns.map((turn, idx) => (
                    <TurnAnswerCard
                      key={turn.id}
                      turn={turn}
                      defaultExpandedSources={idx === activeThread.turns.length - 1}
                      onOpenWorklog={(date) => void navigate({ to: "/worklog", search: { date } })}
                      onOpenTask={(taskId) => void navigate({ to: "/tasks", search: { taskId } })}
                    />
                  ))}
                </div>

                {askMutation.isPending && (
                  <div className="flex items-center gap-2.5 px-1 text-sm text-[var(--text-secondary)]">
                    <ActionSpinner size="sm" />
                    <span>Thinking…</span>
                  </div>
                )}

                <PromptComposer
                  value={followUpText}
                  onChange={setFollowUpText}
                  onSubmit={submitFollowUp}
                  placeholder="Ask a follow-up…"
                  ariaLabel="Ask a follow-up question"
                  pending={askMutation.isPending}
                  footerLeft={
                    <span className="tabular-nums">
                      {activeThread.turns.length}{" "}
                      {activeThread.turns.length === 1 ? "turn" : "turns"} in thread
                    </span>
                  }
                />
              </div>
            ) : (
              <div className="space-y-6 pt-2">
                <div className="space-y-3">
                  <PromptComposer
                    inputRef={promptInputRef}
                    value={questionText}
                    onChange={setQuestionText}
                    onSubmit={() => submitNewQuestion(questionText)}
                    placeholder="Ask about blockers, tickets, deployments, or meetings…"
                    ariaLabel="Ask AI Brain"
                    pending={askMutation.isPending}
                    footerLeft={
                      activeProject ? (
                        <button
                          type="button"
                          onClick={() => openEditProjectDrawer(activeProject)}
                          className="inline-flex items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color,color] duration-150 cursor-pointer"
                        >
                          <span
                            className="size-2 rounded-full shrink-0"
                            style={{ backgroundColor: activeProject.color }}
                            aria-hidden="true"
                          />
                          <span className="truncate">{activeProject.name}</span>
                          <span className="text-[var(--text-muted)]">· Edit brief</span>
                        </button>
                      ) : (
                        <span>All boards</span>
                      )
                    }
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[11px] text-[var(--text-muted)]">
                    <span>
                      Searches your past worklogs, synced tasks, and enabled connected tools.
                    </span>
                  </div>

                  {isBrainReadinessLoaded && !hasBrainData ? (
                    <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                          Give AI Brain something to search
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                          Log your first daily note or connect GitHub / Jira so answers come back
                          cited to your real work.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <MarbleButton
                          variant="primary"
                          size="sm"
                          onClick={() => void navigate({ to: "/worklog" })}
                        >
                          Write first worklog
                        </MarbleButton>
                        <MarbleButton
                          variant="outline"
                          size="sm"
                          onClick={() => void navigate({ to: "/integrations" })}
                        >
                          Connect GitHub or Jira
                        </MarbleButton>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1.5 px-0.5">
                      {quickPrompts.map((item) => (
                        <button
                          key={item.label}
                          type="button"
                          disabled={askMutation.isPending}
                          onClick={() => submitNewQuestion(item.query)}
                          className="rounded-full border border-transparent bg-[var(--surface-card)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] disabled:opacity-50 transition-[background-color,color] duration-150 cursor-pointer"
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {askMutation.isPending && (
                  <div className="flex items-center gap-2.5 px-1 text-sm text-[var(--text-secondary)]">
                    <ActionSpinner size="sm" />
                    <span>Thinking…</span>
                  </div>
                )}

                {threads.length > 0 && (
                  <section aria-label="Recent conversations" className="space-y-3 pt-2">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <h2 className="text-xs font-semibold text-[var(--text-secondary)]">Recent</h2>
                      {threads.length > 1 && (
                        <button
                          type="button"
                          disabled={clearHistoryMutation.isPending}
                          onClick={() => clearHistoryMutation.mutate()}
                          className="text-xs font-medium text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50 cursor-pointer transition-colors"
                        >
                          {clearHistoryMutation.isPending ? "Clearing…" : "Clear all"}
                        </button>
                      )}
                    </div>
                    <ThreadListRows
                      threads={threads}
                      activeThreadId={null}
                      onSelectThread={selectThread}
                      onDeleteThread={(id) => deleteThreadMutation.mutate(id)}
                    />
                  </section>
                )}
              </div>
            )}
          </div>
        </TabsPanel>

        {/* TAB 2: DRAFT UPDATES */}
        <TabsPanel value="updates" className="outline-none">
          <div className="mx-auto w-full max-w-[820px] space-y-4">
            {activeProject ? (
              <ProjectUpdateComposer project={activeProject} />
            ) : (
              <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-4 py-3 text-xs text-[var(--text-secondary)]">
                Viewing <strong>All Boards</strong>. Pick a specific board from the sidebar to draft
                audience-tailored client updates, devlogs, or handoffs.
              </div>
            )}

            <MarbleCard variant="white" padding="md">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-sm font-bold text-[var(--text-primary)]">Daily standup</h2>
                <div className="flex flex-wrap items-center gap-2">
                  <MarbleDatePicker
                    value={standupDate}
                    onChange={setStandupDate}
                    ariaLabel="Standup draft date"
                    placeholder="YYYY-MM-DD"
                    size="sm"
                    className="w-[152px]"
                  />
                  <MarbleButton
                    type="button"
                    variant={activeProject ? "outline" : "primary"}
                    size="sm"
                    loading={standupMutation.isPending}
                    onClick={() => {
                      if (savedStandup) {
                        setStandupOpen((v) => !v);
                      } else {
                        standupMutation.mutate(standupDate);
                      }
                    }}
                  >
                    <FileText className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    <span>
                      {standupMutation.isPending
                        ? "Drafting…"
                        : savedStandup
                          ? standupOpen
                            ? "Hide draft"
                            : "Show draft"
                          : "Draft standup"}
                    </span>
                  </MarbleButton>
                </div>
              </div>
            </MarbleCard>

            {standupOpen && savedStandup && (
              <StandupDraftPanel
                draft={savedStandup}
                targetDate={standupDate}
                isRegenerating={standupMutation.isPending}
                onRegenerate={() => standupMutation.mutate(standupDate)}
                onClose={() => setStandupOpen(false)}
              />
            )}
          </div>
        </TabsPanel>

        {/* TAB 3: DUPLICATE TASK CLEANUP */}
        <TabsPanel value="duplicates" className="outline-none">
          <div className="mx-auto w-full max-w-[920px]">
            <BrainDuplicatesTab
              pairs={unlinkedPairs}
              isLoading={similarPairsQuery.isLoading}
              isLinkingPair={(taskId, targetTaskId) =>
                linkPairMutation.isPending &&
                linkPairMutation.variables?.taskId === taskId &&
                linkPairMutation.variables?.targetTaskId === targetTaskId
              }
              isMergingPair={(targetTaskId, sourceTaskId) =>
                mergePairMutation.isPending &&
                mergePairMutation.variables?.targetTaskId === targetTaskId &&
                mergePairMutation.variables?.sourceTaskId === sourceTaskId
              }
              anyLinkPending={linkPairMutation.isPending}
              anyMergePending={mergePairMutation.isPending}
              onLink={(vars) => linkPairMutation.mutate(vars)}
              onMerge={(vars) => mergePairMutation.mutate(vars)}
              onOpenTask={(taskId) => void navigate({ to: "/tasks", search: { taskId } })}
              onOpenBoard={() => void navigate({ to: "/tasks", search: {} })}
            />
          </div>
        </TabsPanel>
      </Tabs>

      {/* Slide-over History Drawer (for switching conversations without cluttering the canvas) */}
      <Drawer open={historyDrawerOpen} onOpenChange={setHistoryDrawerOpen} side="right">
        <DrawerBackdrop className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px] transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
        <DrawerContent className="fixed inset-y-0 right-0 z-50 w-[min(420px,92vw)] h-dvh bg-[var(--surface-canvas)] border-l border-[var(--border-default)] flex flex-col shadow-2xl overscroll-contain">
          <div className="shrink-0 px-4 py-3.5 border-b border-[var(--border-subtle)] bg-[var(--surface-card)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <DrawerTitle className="text-sm font-bold text-[var(--text-primary)]">
                History
              </DrawerTitle>
              <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--text-secondary)] tabular-nums">
                {threads.length}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <MarbleButton variant="outline" size="sm" onClick={openAskHome}>
                <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>New</span>
              </MarbleButton>
              <DrawerClose
                aria-label="Close history"
                className="inline-flex size-8 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </DrawerClose>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto overscroll-contain p-4">
            <ThreadListRows
              threads={threads}
              activeThreadId={activeThread?.id ?? null}
              onSelectThread={selectThread}
              onDeleteThread={(id) => deleteThreadMutation.mutate(id)}
            />
          </div>

          {threads.length > 1 && (
            <div className="shrink-0 px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--surface-card)] flex justify-end">
              <button
                type="button"
                disabled={clearHistoryMutation.isPending}
                onClick={() => clearHistoryMutation.mutate()}
                className="text-xs font-medium text-[var(--text-muted)] hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50 cursor-pointer transition-colors"
              >
                {clearHistoryMutation.isPending ? "Clearing…" : "Clear history"}
              </button>
            </div>
          )}
        </DrawerContent>
      </Drawer>

      {/* Slide-over AI Provider Settings Drawer */}
      <BrainSettingsDrawer open={settingsOpen} onOpenChange={setSettingsOpen} config={aiCfg} />
    </div>
  );
}
