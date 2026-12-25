import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { AppNotification } from "@trackerdo/api-contract";
import { ActionSpinner, MarbleButton, StatusPill } from "@trackerdo/ui";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import {
  ArrowRight,
  Bell,
  Bot,
  Check,
  CheckCheck,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { runApi } from "../lib/api-client.js";
import { FEATURE_FLAGS } from "../lib/feature-flags.js";
import { NotificationMarkdown } from "./DevinMarkdown.js";

function formatRelativeTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function kindTone(kind: AppNotification["kind"]): "violet" | "blue" | "mint" | "amber" | "neutral" {
  switch (kind) {
    case "briefing":
    case "agent":
      return "violet";
    case "devin":
      return "blue";
    case "slack":
      return "mint";
    case "approval":
    case "reminder":
      return "amber";
    default:
      return "neutral";
  }
}

type InternalRoutePath =
  | "/"
  | "/worklog"
  | "/calendar"
  | "/tasks"
  | "/integrations"
  | "/analytics"
  | "/brain"
  | "/agents"
  | "/team";

const ALLOWED_INTERNAL_ROUTES = new Set<string>([
  "/",
  "/worklog",
  "/calendar",
  "/tasks",
  "/integrations",
  "/analytics",
  "/brain",
  "/agents",
  ...(FEATURE_FLAGS.team ? ["/team"] : []),
]);

type NotificationNavTarget =
  | {
      kind: "task";
      taskId: string;
      tab: "details" | "devin";
      sessionId?: string;
      label: string;
    }
  | {
      kind: "route";
      to: InternalRoutePath;
      date?: string;
      label: string;
    };

function extractDevinSessionId(metadataJson: string | null): string | undefined {
  if (!metadataJson) return undefined;
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    return typeof parsed.devinSessionId === "string" && parsed.devinSessionId.trim()
      ? parsed.devinSessionId.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

function internalRouteLabel(path: InternalRoutePath): string {
  switch (path) {
    case "/tasks":
      return "Open tasks";
    case "/agents":
      return "Open agents";
    case "/worklog":
      return "Open worklog";
    case "/calendar":
      return "Open calendar";
    case "/integrations":
      return "Open integrations";
    case "/analytics":
      return "Open analytics";
    case "/brain":
      return "Open brain";
    case "/team":
      return "Open team";
    default:
      return "Open home";
  }
}

/**
 * Resolves every notification strictly to an in-app route.
 * Never opens external URLs (such as app.devin.ai) from notifications.
 */
function resolveNotificationTarget(item: AppNotification): NotificationNavTarget | null {
  const devinSessionId = extractDevinSessionId(item.metadataJson);

  if (item.relatedTaskId?.trim()) {
    const isDevin = item.kind === "devin";
    return {
      kind: "task",
      taskId: item.relatedTaskId.trim(),
      tab: isDevin ? "devin" : "details",
      sessionId: isDevin ? devinSessionId : undefined,
      label: isDevin ? "Open task · Devin" : "Open task",
    };
  }

  const rawUrl = item.actionUrl?.trim();
  if (rawUrl?.startsWith("/") && !rawUrl.startsWith("//")) {
    try {
      const parsed = new URL(rawUrl, "https://trackerdo.local");
      if (parsed.pathname === "/tasks") {
        const taskId = parsed.searchParams.get("taskId")?.trim();
        if (taskId) {
          const isDevin = parsed.searchParams.get("tab") === "devin" || item.kind === "devin";
          const sessionId = parsed.searchParams.get("sessionId")?.trim() || devinSessionId;
          return {
            kind: "task",
            taskId,
            tab: isDevin ? "devin" : "details",
            sessionId: isDevin ? sessionId : undefined,
            label: isDevin ? "Open task · Devin" : "Open task",
          };
        }
      }
      if (ALLOWED_INTERNAL_ROUTES.has(parsed.pathname)) {
        const to = parsed.pathname as InternalRoutePath;
        const date =
          to === "/worklog" ? parsed.searchParams.get("date")?.trim() || undefined : undefined;
        return {
          kind: "route",
          to,
          date,
          label: internalRouteLabel(to),
        };
      }
    } catch {
      // Fall through to safe internal default
    }
  }

  if (item.kind === "devin") {
    return { kind: "route", to: "/tasks", label: "Open tasks" };
  }

  if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
    const fallback: InternalRoutePath =
      item.kind === "briefing" || item.kind === "agent" ? "/agents" : "/tasks";
    return { kind: "route", to: fallback, label: internalRouteLabel(fallback) };
  }

  return null;
}

function shouldFadeNotificationBody(body: string): boolean {
  return body.length > 260 || body.split("\n").length > 5;
}

export interface NotificationBellProps {
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
}

export function NotificationBell({ open: controlledOpen, onOpenChange }: NotificationBellProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (onOpenChange) {
      onOpenChange(next);
    } else {
      setInternalOpen(next);
    }
  };

  const [tab, setTab] = useState<"all" | "unread">("all");
  const [composerOpen, setComposerOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");

  const notificationsQuery = useQuery({
    queryKey: ["notifications", "list"],
    queryFn: () => runApi((api) => api.notifications.list({ query: { limit: "40" } })),
    refetchInterval: 20_000,
  });

  useEffect(() => {
    if (!open) return;
    void queryClient.invalidateQueries({ queryKey: ["notifications", "list"] });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (onOpenChange) onOpenChange(false);
        else setInternalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onOpenChange, queryClient]);

  const markReadMutation = useMutation({
    mutationFn: ({ id, isRead }: { id: string; isRead: boolean }) =>
      runApi((api) => api.notifications.markRead({ params: { id }, payload: { isRead } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
  });

  const markAllMutation = useMutation({
    mutationFn: () => runApi((api) => api.notifications.markAllRead()),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      toast.success("All notifications marked read");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.notifications.remove({ params: { id } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
    },
  });

  const createSelfMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.notifications.create({
          payload: {
            title: title.trim(),
            body: body.trim(),
            kind: "reminder",
            actionUrl: "/tasks",
          },
        }),
      ),
    onSuccess: async () => {
      setTitle("");
      setBody("");
      setComposerOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      toast.success("In-app reminder added");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not create reminder");
    },
  });

  const unreadCount = notificationsQuery.data?.unreadCount ?? 0;
  const allItems = notificationsQuery.data?.items ?? [];
  const visibleItems = tab === "unread" ? allItems.filter((n) => !n.isRead) : allItems;

  const handleOpenItem = (item: AppNotification) => {
    if (!item.isRead) {
      markReadMutation.mutate({ id: item.id, isRead: true });
    }
    const target = resolveNotificationTarget(item);
    if (!target) return;

    setOpen(false);
    if (target.kind === "task") {
      void navigate({
        to: "/tasks",
        search: {
          taskId: target.taskId,
          tab: target.tab,
          ...(target.sessionId ? { sessionId: target.sessionId } : {}),
        },
      });
      return;
    }

    if (target.to === "/worklog" && target.date) {
      void navigate({ to: "/worklog", search: { date: target.date } });
      return;
    }

    void navigate({ to: target.to });
  };

  const handleSelfSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !body.trim()) return;
    createSelfMutation.mutate();
  };

  const drawer =
    open && typeof document !== "undefined"
      ? createPortal(
          <div
            className="fixed inset-0 z-50 flex justify-end"
            role="dialog"
            aria-modal="true"
            aria-label="Notification Center"
          >
            {/* Backdrop Scrim */}
            <button
              type="button"
              aria-label="Close notification center"
              onClick={() => setOpen(false)}
              className="fixed inset-0 bg-black/45 backdrop-blur-[2px] cursor-default"
            />

            {/* Right-Hand Slide-Over Drawer (safe-area aware, dvh height) */}
            <aside
              data-keyboard-sheet=""
              className="relative z-10 flex h-dvh w-full max-w-[440px] flex-col sm:border-l border-[var(--border-strong)] bg-[var(--surface-canvas)] text-[var(--text-body)] pt-[env(safe-area-inset-top)] shadow-[-16px_0_48px_rgba(9,12,29,0.24)]"
            >
              {/* Header */}
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-4 sm:px-5 py-3.5 sm:py-4">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
                    <Bell className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm font-bold text-[var(--text-primary)]">
                        Notifications
                      </h2>
                      {unreadCount > 0 && <StatusPill tone="violet">{unreadCount} new</StatusPill>}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void notificationsQuery.refetch()}
                    title="Refresh notifications"
                    aria-label="Refresh notifications"
                    className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${notificationsQuery.isFetching ? "animate-spin" : ""}`}
                      aria-hidden="true"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close notifications"
                    className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Filter & Quick Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-4 sm:px-5 py-2.5 text-xs">
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setTab("all")}
                    className={`rounded-full px-3 py-1 font-semibold cursor-pointer ${
                      tab === "all"
                        ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                        : "bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    All ({allItems.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab("unread")}
                    className={`rounded-full px-3 py-1 font-semibold cursor-pointer ${
                      tab === "unread"
                        ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                        : "bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    Unread ({unreadCount})
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setComposerOpen((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-brand)] hover:text-[var(--accent-brand-text)] cursor-pointer"
                  >
                    <Plus className="h-3 w-3" aria-hidden="true" />
                    Self Reminder
                  </button>
                  {unreadCount > 0 && (
                    <button
                      type="button"
                      onClick={() => markAllMutation.mutate()}
                      disabled={markAllMutation.isPending}
                      title="Mark all as read"
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-60 cursor-pointer"
                    >
                      {markAllMutation.isPending ? (
                        <ActionSpinner size="xs" />
                      ) : (
                        <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      Read all
                    </button>
                  )}
                </div>
              </div>

              {/* Inline Self-Notification Composer */}
              {composerOpen && (
                <form
                  onSubmit={handleSelfSubmit}
                  className="border-b border-[var(--border-default)] bg-[var(--surface-card)] p-4 space-y-2.5"
                >
                  <div className="mono-label">SEND SELF IN-APP REMINDER</div>
                  <Input
                    type="text"
                    placeholder="Reminder title (e.g. Follow up on API PR)"
                    value={title}
                    onValueChange={setTitle}
                    className="w-full h-10 sm:h-9 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 text-sm sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                  />
                  <textarea
                    rows={2}
                    placeholder="Notes or next step…"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 py-2 text-sm sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                  />
                  <div className="flex justify-end gap-2">
                    <MarbleButton
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setComposerOpen(false)}
                    >
                      Cancel
                    </MarbleButton>
                    <MarbleButton
                      type="submit"
                      variant="primary"
                      size="sm"
                      loading={createSelfMutation.isPending}
                      disabled={!title.trim() || !body.trim()}
                    >
                      <Send className="h-3 w-3 rtl:-scale-x-100" aria-hidden="true" />
                      {createSelfMutation.isPending ? "Saving…" : "Notify me"}
                    </MarbleButton>
                  </div>
                </form>
              )}

              {/* Scrollable Notification Feed */}
              <div className="flex-1 overflow-y-auto overscroll-contain p-4 space-y-2.5">
                {notificationsQuery.isError ? (
                  <div className="rounded-[12px] border border-amber-500/35 bg-amber-500/10 p-4 text-center space-y-2">
                    <p className="text-xs font-semibold text-amber-800 dark:text-amber-200">
                      Could not load notifications
                    </p>
                    <MarbleButton
                      variant="outline"
                      size="sm"
                      onClick={() => void notificationsQuery.refetch()}
                    >
                      Retry
                    </MarbleButton>
                  </div>
                ) : visibleItems.length === 0 ? (
                  <div className="rounded-[12px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-card)] px-5 py-10 text-center space-y-3">
                    <Bell
                      className="h-6 w-6 mx-auto text-[var(--text-muted)]"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <div className="space-y-1">
                      <p className="text-sm font-bold text-[var(--text-primary)]">
                        {tab === "unread" ? "All caught up" : "No notifications yet"}
                      </p>
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        Scheduled agent briefings, Devin session updates, sync events, and self
                        reminders appear here.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <MarbleButton
                        variant="primary"
                        size="sm"
                        onClick={() => setComposerOpen(true)}
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Add Self Reminder
                      </MarbleButton>
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setOpen(false);
                          void navigate({ to: "/agents" });
                        }}
                      >
                        <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                        Open Agents
                      </MarbleButton>
                    </div>
                  </div>
                ) : (
                  visibleItems.map((item) => {
                    const target = resolveNotificationTarget(item);
                    const hasLongBody = shouldFadeNotificationBody(item.body);
                    return (
                      <div
                        key={item.id}
                        className={`rounded-[12px] border p-3.5 space-y-2.5 shadow-[var(--shadow-border)] transition-colors ${
                          item.isRead
                            ? "border-transparent bg-[var(--surface-card)]"
                            : "border-[var(--accent-brand)]/40 bg-[var(--surface-card)]"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {!item.isRead && (
                              <span
                                aria-hidden="true"
                                className="h-2 w-2 rounded-full bg-[var(--accent-brand)] shrink-0"
                              />
                            )}
                            <StatusPill tone={kindTone(item.kind)}>
                              {item.kind.toUpperCase()}
                            </StatusPill>
                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
                              {formatRelativeTime(item.createdAt)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {!item.isRead && (
                              <button
                                type="button"
                                disabled={
                                  markReadMutation.isPending &&
                                  markReadMutation.variables?.id === item.id
                                }
                                onClick={() =>
                                  markReadMutation.mutate({ id: item.id, isRead: true })
                                }
                                title="Mark read"
                                aria-label="Mark notification read"
                                className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-emerald-600 disabled:opacity-60 cursor-pointer"
                              >
                                {markReadMutation.isPending &&
                                markReadMutation.variables?.id === item.id ? (
                                  <ActionSpinner size="xs" />
                                ) : (
                                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                                )}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={
                                deleteMutation.isPending && deleteMutation.variables === item.id
                              }
                              onClick={() => deleteMutation.mutate(item.id)}
                              title="Delete"
                              aria-label="Delete notification"
                              className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-600 disabled:opacity-60 cursor-pointer"
                            >
                              {deleteMutation.isPending && deleteMutation.variables === item.id ? (
                                <ActionSpinner size="xs" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleOpenItem(item)}
                          className="block w-full text-left space-y-2 cursor-pointer group focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] rounded-[8px]"
                        >
                          <div className="text-[13px] font-semibold leading-snug text-[var(--text-primary)] group-hover:text-[var(--accent-brand-text)] line-clamp-2 transition-colors">
                            {item.title}
                          </div>

                          <div className="relative max-h-[144px] overflow-hidden">
                            <NotificationMarkdown content={item.body} />
                            {hasLongBody && (
                              <div
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-[var(--surface-card)] to-transparent"
                              />
                            )}
                          </div>

                          {target && (
                            <div className="pt-0.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-brand-text)]">
                              <span>{target.label}</span>
                              <ArrowRight
                                className="h-3 w-3 transition-transform duration-150 group-hover:translate-x-0.5 rtl:-scale-x-100"
                                aria-hidden="true"
                              />
                            </div>
                          )}
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Footer */}
              <div className="border-t border-[var(--border-default)] bg-[var(--surface-card)] px-4 sm:px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center justify-between gap-2 text-xs">
                <span className="text-[var(--text-muted)]">Auto-updates every 20s</span>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    void navigate({ to: "/agents" });
                  }}
                  className="inline-flex items-center gap-1.5 font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                >
                  <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Scheduled Agents</span>
                  <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                </button>
              </div>
            </aside>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-label={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ""}`}
        title={
          unreadCount > 0 ? `Notifications (${unreadCount} unread)` : "Open Notification Center"
        }
        className={`relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border transition-[background-color,box-shadow,color,transform] duration-150 ease-out active:scale-95 cursor-pointer [-webkit-tap-highlight-color:transparent] ${
          unreadCount > 0
            ? "border-[var(--accent-brand)]/40 bg-[var(--accent-brand-soft)] text-[var(--accent-brand)] hover:bg-[var(--accent-brand-soft)]/80"
            : "border-transparent bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] hover:shadow-[var(--shadow-border-hover)]"
        }`}
      >
        <Bell
          className="size-4 shrink-0"
          strokeWidth={1.75}
          absoluteStrokeWidth
          aria-hidden="true"
        />
        {unreadCount > 0 && (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-brand)] px-1 font-mono text-[10px] font-bold leading-none text-white tabular-nums ring-2 ring-[var(--surface-header)]"
          >
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>
      {drawer}
    </>
  );
}
