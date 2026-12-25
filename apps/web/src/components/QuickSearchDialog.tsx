import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { BrainThread, ExternalTask, SearchHit } from "@trackerdo/api-contract";
import { ActionSpinner } from "@trackerdo/ui";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import {
  ArrowRight,
  BarChart3,
  Bot,
  BrainCircuit,
  CalendarDays,
  CheckSquare,
  CornerDownLeft,
  CreditCard,
  FileEdit,
  History,
  LayoutDashboard,
  Plug,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { runApi } from "../lib/api-client.js";
import { FEATURE_FLAGS } from "../lib/feature-flags.js";
import { formatShortExternalId } from "../lib/github-pr.js";
import { useProjectScope } from "../lib/project-scope.js";
import { TaskSourceLogoTile } from "./TaskSourceBadge.js";

interface QuickSearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tasks: readonly ExternalTask[];
}

interface QuickItem {
  id: string;
  section: "ask" | "worklogs" | "tasks" | "history" | "pages";
  label: string;
  subtitle?: string;
  meta?: string;
  onSelect: () => void;
  kind:
    | { type: "ask"; query: string }
    | { type: "worklog"; hit: SearchHit }
    | { type: "task"; task: ExternalTask }
    | { type: "thread"; thread: BrainThread }
    | { type: "page"; icon: typeof LayoutDashboard };
}

const DATE_FORMATTER = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return DATE_FORMATTER.format(new Date(y, m - 1, d));
}

function cleanSnippet(raw: string): string {
  return raw.replace(/\[|\]/g, "").replace(/\s+/g, " ").trim();
}

const PAGE_DESTINATIONS: Array<{
  id: string;
  label: string;
  subtitle: string;
  to: string;
  keywords: string;
  icon: typeof LayoutDashboard;
}> = [
  {
    id: "page-home",
    label: "Overview",
    subtitle: "Today's pulse, quick capture, and standup",
    to: "/",
    keywords: "home dashboard overview today standup",
    icon: LayoutDashboard,
  },
  {
    id: "page-worklog",
    label: "Daily Worklog",
    subtitle: "Write today's notes, link PRs, and log hours",
    to: "/worklog",
    keywords: "worklog journal notes log today hours",
    icon: FileEdit,
  },
  {
    id: "page-calendar",
    label: "Calendar & Leave",
    subtitle: "Monthly attendance, logged days, and time off",
    to: "/calendar",
    keywords: "calendar leave attendance holiday ooo",
    icon: CalendarDays,
  },
  {
    id: "page-tasks",
    label: "Tasks",
    subtitle: "Personal tasks and synced GitHub, Jira, and Google Tasks",
    to: "/tasks",
    keywords: "tasks kanban board jira github issues pr google",
    icon: CheckSquare,
  },
  {
    id: "page-brain",
    label: "AI Brain",
    subtitle: "Ask anything across worklogs, tasks, and connected tools",
    to: "/brain",
    keywords: "ai brain ask standup digest duplicates recall search",
    icon: BrainCircuit,
  },
  {
    id: "page-analytics",
    label: "Analytics & Exports",
    subtitle: "Monthly hours, streaks, and CSV or Excel reports",
    to: "/analytics",
    keywords: "analytics export csv excel charts hours spotify focus",
    icon: BarChart3,
  },
  {
    id: "page-agents",
    label: "Agents",
    subtitle: "Running AI sessions, playbooks, and daily schedules",
    to: "/agents",
    keywords: "agents devin t3code t3 claude codex schedules automations playbooks bots",
    icon: Bot,
  },
  ...(FEATURE_FLAGS.team
    ? [
        {
          id: "page-team",
          label: "Team Hub",
          subtitle: "Async standups, pulse check-ins, and manager notes",
          to: "/team",
          keywords: "team hub standups pulse",
          icon: Users,
        },
      ]
    : []),
  {
    id: "page-integrations",
    label: "Integrations",
    subtitle: "Connect GitHub, Jira, Slack, Spotify, Alexa, and AI agents",
    to: "/integrations",
    keywords:
      "integrations slack jira github google tasks spotify alexa voice devin t3code t3 mcp oauth settings",
    icon: Plug,
  },
  {
    id: "page-billing",
    label: "Billing & Plan",
    subtitle: "Manage TrackerDo Pro subscription, invoices, and Polar portal",
    to: "/billing",
    keywords: "billing plan pro subscription polar checkout invoices upgrade trial",
    icon: CreditCard,
  },
];

export function QuickSearchDialog({ open, onOpenChange, tasks }: QuickSearchDialogProps) {
  const navigate = useNavigate();
  const { activeProject } = useProjectScope();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setDebouncedQuery("");
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setDebouncedQuery("");
      return;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  const hasAlnumQuery = /[a-zA-Z0-9]/.test(debouncedQuery);

  const worklogsQuery = useQuery({
    queryKey: ["search", "quick", debouncedQuery],
    enabled: open && debouncedQuery.length >= 2 && hasAlnumQuery,
    staleTime: 30_000,
    queryFn: () =>
      runApi((api) =>
        api.search.query({
          query: { q: debouncedQuery, limit: "5" },
        }),
      ),
  });

  const historyQuery = useQuery({
    queryKey: ["search", "history", activeProject?.id ?? "all"],
    enabled: open,
    staleTime: 30_000,
    queryFn: () =>
      runApi((api) =>
        api.search.listHistory({
          query: activeProject ? { projectId: activeProject.id, limit: "12" } : { limit: "12" },
        }),
      ),
  });

  const closeAndRun = useCallback(
    (action: () => void) => {
      onOpenChange(false);
      action();
    },
    [onOpenChange],
  );

  const items = useMemo<QuickItem[]>(() => {
    const q = query.trim();
    const qLower = q.toLowerCase();
    const list: QuickItem[] = [];

    if (q.length >= 2 && /[a-zA-Z0-9]/.test(q)) {
      list.push({
        id: "ask-brain-direct",
        section: "ask",
        label: `Ask AI Brain: "${q}"`,
        subtitle: activeProject
          ? `Search worklogs, tasks, and MCP inside ${activeProject.name}`
          : "Synthesize an answer across worklogs, tasks, and connected sources",
        onSelect: () =>
          closeAndRun(
            () =>
              void navigate({
                to: "/brain",
                search: { q, tab: "ask" },
              }),
          ),
        kind: { type: "ask", query: q },
      });
    }

    const hits = worklogsQuery.data ?? [];
    for (const hit of hits.slice(0, 5)) {
      list.push({
        id: `worklog-${hit.worklogId}`,
        section: "worklogs",
        label: formatIsoDate(hit.date),
        subtitle: cleanSnippet(hit.snippet),
        meta: `${hit.hoursLogged}h`,
        onSelect: () =>
          closeAndRun(() => void navigate({ to: "/worklog", search: { date: hit.date } })),
        kind: { type: "worklog", hit },
      });
    }

    const scopedTasks = activeProject
      ? tasks.filter((t) => t.projectId === activeProject.id)
      : tasks;
    const matchingTasks = qLower
      ? scopedTasks
          .filter(
            (t) =>
              t.title.toLowerCase().includes(qLower) ||
              t.externalId.toLowerCase().includes(qLower) ||
              (t.description ?? "").toLowerCase().includes(qLower),
          )
          .slice(0, 5)
      : [];

    for (const task of matchingTasks) {
      list.push({
        id: `task-${task.id}`,
        section: "tasks",
        label: task.title,
        subtitle: formatShortExternalId(task.externalId),
        meta: task.status,
        onSelect: () =>
          closeAndRun(() => void navigate({ to: "/tasks", search: { taskId: task.id } })),
        kind: { type: "task", task },
      });
    }

    const threads = historyQuery.data ?? [];
    const matchingThreads = qLower
      ? threads
          .filter(
            (t) =>
              t.title.toLowerCase().includes(qLower) ||
              t.turns.some(
                (turn) =>
                  turn.question.toLowerCase().includes(qLower) ||
                  turn.answer.toLowerCase().includes(qLower),
              ),
          )
          .slice(0, 4)
      : threads.slice(0, 4);

    for (const thread of matchingThreads) {
      const turnCount = thread.turns.length;
      list.push({
        id: `thread-${thread.id}`,
        section: "history",
        label: thread.title,
        subtitle: turnCount === 1 ? "1 saved answer" : `${turnCount} turns in conversation`,
        onSelect: () =>
          closeAndRun(
            () =>
              void navigate({
                to: "/brain",
                search: { thread: thread.id, tab: "ask" },
              }),
          ),
        kind: { type: "thread", thread },
      });
    }

    const matchingPages = qLower
      ? PAGE_DESTINATIONS.filter(
          (p) =>
            p.label.toLowerCase().includes(qLower) ||
            p.subtitle.toLowerCase().includes(qLower) ||
            p.keywords.includes(qLower),
        ).slice(0, 6)
      : PAGE_DESTINATIONS;

    for (const page of matchingPages) {
      list.push({
        id: page.id,
        section: "pages",
        label: page.label,
        subtitle: page.subtitle,
        onSelect: () => closeAndRun(() => void navigate({ to: page.to })),
        kind: { type: "page", icon: page.icon },
      });
    }

    return list;
  }, [query, activeProject, worklogsQuery.data, tasks, historyQuery.data, closeAndRun, navigate]);

  const safeActiveIndex = items.length > 0 ? Math.min(activeIndex, items.length - 1) : 0;

  const sections = useMemo(() => {
    const order: Array<{ key: QuickItem["section"]; title: string }> = [
      { key: "ask", title: "AI Brain" },
      { key: "worklogs", title: "Worklogs" },
      { key: "tasks", title: activeProject ? `Tasks · ${activeProject.name}` : "Tasks" },
      { key: "history", title: "Recent AI Brain history" },
      { key: "pages", title: "Go to" },
    ];
    return order
      .map((sec) => ({
        ...sec,
        items: items
          .map((item, globalIndex) => ({ item, globalIndex }))
          .filter(({ item }) => item.section === sec.key),
      }))
      .filter((sec) => sec.items.length > 0);
  }, [items, activeProject]);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length > 0) {
        setActiveIndex((prev) => (prev + 1) % items.length);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length > 0) {
        setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
      }
      return;
    }
    if (e.key === "Enter") {
      const selected = items[safeActiveIndex];
      if (selected) {
        e.preventDefault();
        selected.onSelect();
      }
      return;
    }
    if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogBackdrop className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] transition-opacity duration-150 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
      <DialogContent
        aria-label="Quick search"
        className="fixed left-1/2 top-[max(12px,calc(var(--vv-offset-top,0px)+12px))] sm:top-[min(14vh,104px)] z-50 w-[min(600px,calc(100vw-24px))] -translate-x-1/2 rounded-[16px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--shadow-border),0_22px_54px_-12px_rgba(9,12,29,0.34)] overflow-hidden outline-none transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:scale-[0.98] motion-reduce:transition-none"
      >
        <div className="sr-only">
          <DialogTitle>Quick search</DialogTitle>
          <DialogDescription>
            Search worklogs, tasks, and recent AI Brain threads, or jump to any page.
          </DialogDescription>
        </div>

        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-3.5 py-3">
          <Search
            className="size-4 shrink-0 text-[var(--text-muted)]"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            autoComplete="off"
            spellCheck={false}
            aria-label="Search worklogs, tasks, or ask AI Brain"
            placeholder="Search worklogs, tasks, history, or ask AI Brain…"
            className="flex-1 min-w-0 bg-transparent text-base sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {worklogsQuery.isFetching && <ActionSpinner size="sm" />}
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              aria-label="Clear search query"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-[background-color,color] duration-150"
            >
              <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          <DialogClose
            aria-label="Close quick search"
            className="inline-flex h-7 shrink-0 items-center justify-center rounded-[6px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-1.5 font-mono text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
          >
            Esc
          </DialogClose>
        </div>

        <div className="max-h-[min(calc(var(--app-viewport-height,100dvh)-8.5rem),460px)] overflow-y-auto overscroll-contain p-2 space-y-3">
          {sections.length === 0 ? (
            <div className="px-3 py-8 text-center space-y-1">
              <p className="text-sm font-semibold text-[var(--text-primary)]">
                No instant matches for &ldquo;{query.trim()}&rdquo;
              </p>
              <p className="text-xs text-[var(--text-muted)]">
                Try another keyword or enter at least two characters to ask AI Brain.
              </p>
            </div>
          ) : (
            sections.map((section) => (
              <div key={section.key} className="space-y-1">
                <div className="px-2.5 pt-1 pb-0.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[var(--text-muted)]">
                  {section.title}
                </div>
                <div className="space-y-0.5">
                  {section.items.map(({ item, globalIndex }) => {
                    const isActive = globalIndex === safeActiveIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(globalIndex)}
                        onClick={item.onSelect}
                        className={`w-full flex items-center justify-between gap-3 rounded-[8px] px-2.5 py-2 text-start transition-[background-color,color] duration-150 cursor-pointer ${
                          isActive
                            ? "bg-[var(--accent-brand-soft)] text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {item.kind.type === "ask" ? (
                            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-[var(--accent-brand)] text-white">
                              <Sparkles
                                className="size-3.5"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                            </span>
                          ) : item.kind.type === "worklog" ? (
                            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-[var(--surface-subtle)] text-[var(--accent-brand)]">
                              <FileEdit
                                className="size-3.5"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                            </span>
                          ) : item.kind.type === "task" ? (
                            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-[var(--surface-subtle)]">
                              <TaskSourceLogoTile task={item.kind.task} size="xs" />
                            </span>
                          ) : item.kind.type === "thread" ? (
                            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-[var(--surface-subtle)] text-[var(--text-muted)]">
                              <History className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                            </span>
                          ) : (
                            (() => {
                              const PageIcon = item.kind.icon;
                              return (
                                <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] bg-[var(--surface-subtle)] text-[var(--text-muted)]">
                                  <PageIcon
                                    className="size-3.5"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                  />
                                </span>
                              );
                            })()
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                              {item.label}
                            </div>
                            {item.subtitle && (
                              <div className="truncate text-xs text-[var(--text-muted)]">
                                {item.subtitle}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {item.meta && (
                            <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--text-secondary)] tabular-nums">
                              {item.meta}
                            </span>
                          )}
                          {isActive ? (
                            <CornerDownLeft
                              className="size-3.5 text-[var(--accent-brand-text)] rtl:-scale-x-100"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                          ) : (
                            <ArrowRight
                              className="size-3.5 text-[var(--text-muted)] opacity-60 rtl:-scale-x-100"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--surface-sidebar-footer)] px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--border-default)] bg-[var(--surface-card)] px-1 py-0.5 font-mono text-[10px]">
                ↑↓
              </kbd>
              <span>Navigate</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--border-default)] bg-[var(--surface-card)] px-1 py-0.5 font-mono text-[10px]">
                ↵
              </kbd>
              <span>Open</span>
            </span>
          </div>
          {activeProject && (
            <span className="inline-flex items-center gap-1.5 truncate">
              <span
                className="size-1.5 rounded-full shrink-0"
                style={{ backgroundColor: activeProject.color }}
                aria-hidden="true"
              />
              <span className="truncate">Scoped to {activeProject.name}</span>
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
