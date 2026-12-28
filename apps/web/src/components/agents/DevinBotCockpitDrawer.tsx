import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  DevinBotDetail,
  DevinBotFeed,
  DevinBotItem,
  DevinSessionItem,
} from "@trackerdo/api-contract";
import {
  getWorkspaceSheetOverlayClass,
  getWorkspaceSheetSurfaceClass,
  MarbleButton,
  StatusPill,
  useWorkspaceSheetMode,
  WorkspaceSheetModeToggle,
} from "@trackerdo/ui";
import { Textarea } from "@ui-sdk/react/textarea";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCircle2,
  ExternalLink,
  FileText,
  GitPullRequest,
  Link2,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { runApi } from "../../lib/api-client.js";
import { API_BASE_URL } from "../../lib/auth-client.js";
import { subscribeKeyboardViewport } from "../../lib/keyboard-viewport.js";
import { useTimePreferences } from "../../lib/time-preferences.js";
import { cleanDevinBubbleText, DevinMarkdown } from "../DevinMarkdown.js";
import { DevinSessionPanel } from "../DevinSessionPanel.js";

function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

function statusTone(
  status: DevinBotItem["status"],
): "violet" | "mint" | "amber" | "blue" | "neutral" {
  switch (status) {
    case "active":
      return "mint";
    case "needs_you":
    case "error":
      return "amber";
    case "paused":
      return "neutral";
    case "idle":
      return "blue";
  }
}

export interface DevinBotCockpitDrawerProps {
  botId: string | null;
  onClose: () => void;
  onEdit: (bot: DevinBotItem) => void;
}

export function DevinBotCockpitDrawer({ botId, onClose, onEdit }: DevinBotCockpitDrawerProps) {
  const queryClient = useQueryClient();
  const { workdayTodayIso } = useTimePreferences();
  const [sheetMode, setSheetMode] = useWorkspaceSheetMode("bot-cockpit", "center");
  const [section, setSection] = useState<"children" | "chat" | "settings">("children");
  const [activeChildChat, setActiveChildChat] = useState<DevinSessionItem | null>(null);
  const [draft, setDraft] = useState("");
  const [replyTargetChildId, setReplyTargetChildId] = useState<string | null>(null);
  const [inlineReplies, setInlineReplies] = useState<Record<string, string>>({});
  const [liveFeed, setLiveFeed] = useState<DevinBotFeed | null>(null);
  const [streamConnected, setStreamConnected] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatContentRef = useRef<HTMLDivElement | null>(null);
  const chatPinnedRef = useRef(true);
  const chatInitialScrolledRef = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!botId) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [botId]);

  useEffect(() => {
    if (botId !== null) {
      setConfirmDisconnect(false);
      setLiveFeed(null);
      setReplyTargetChildId(null);
      setActiveChildChat(null);
      chatPinnedRef.current = true;
      chatInitialScrolledRef.current = false;
    }
  }, [botId]);

  const detailQuery = useQuery<DevinBotDetail>({
    queryKey: ["devin-bots", "detail", botId],
    queryFn: () => runApi((api) => api.devinBots.getById({ params: { id: botId ?? "" } })),
    enabled: Boolean(botId),
    refetchInterval: 20_000,
  });

  const botChatVisible = Boolean(botId);

  const feedQuery = useQuery<DevinBotFeed>({
    queryKey: ["devin-bots", "feed", botId],
    queryFn: () => runApi((api) => api.devinBots.getFeed({ params: { id: botId ?? "" } })),
    enabled: botChatVisible,
  });

  // Live SSE subscription when Chat pane is visible (Chat tab on narrow or right pane on wide)
  useEffect(() => {
    if (!botId || !botChatVisible) {
      setStreamConnected(false);
      return;
    }
    const url = `${API_BASE_URL}/api/v1/devin/bots/${encodeURIComponent(botId)}/stream`;
    const es = new EventSource(url, { withCredentials: true });
    es.onopen = () => setStreamConnected(true);
    const handlePayload = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(ev.data as string) as DevinBotFeed;
        setLiveFeed(parsed);
      } catch {
        // ignore malformed chunk
      }
    };
    es.addEventListener("snapshot", handlePayload);
    es.addEventListener("update", handlePayload);
    es.onerror = () => {
      setStreamConnected(false);
    };
    return () => {
      es.close();
      setStreamConnected(false);
    };
  }, [botId, botChatVisible]);

  const activeFeed = liveFeed ?? feedQuery.data ?? null;
  const messageCount = activeFeed?.messages.length ?? 0;

  useEffect(() => {
    if (!botChatVisible || activeChildChat || messageCount === 0) return;
    const scrollToBottom = (behavior: "auto" | "smooth") => {
      const el = chatScrollRef.current;
      if (!el) return;
      if (behavior === "smooth") {
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      } else {
        el.scrollTop = el.scrollHeight;
      }
    };
    if (!chatInitialScrolledRef.current) {
      chatInitialScrolledRef.current = true;
      chatPinnedRef.current = true;
      const raf = window.requestAnimationFrame(() => {
        scrollToBottom("auto");
        window.requestAnimationFrame(() => scrollToBottom("auto"));
      });
      return () => window.cancelAnimationFrame(raf);
    }
    if (chatPinnedRef.current) {
      scrollToBottom("smooth");
    }
  }, [botChatVisible, activeChildChat, messageCount]);

  useEffect(() => {
    if (!botId || activeChildChat) return;
    const content = chatContentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const el = chatScrollRef.current;
      if (el && chatPinnedRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [botId, activeChildChat]);

  useEffect(() => {
    return subscribeKeyboardViewport((detail) => {
      if (detail.open && section === "chat") {
        window.setTimeout(() => {
          const el = chatScrollRef.current;
          if (el && chatPinnedRef.current) {
            el.scrollTop = el.scrollHeight;
          }
        }, 120);
      }
    });
  }, [section]);

  const syncMutation = useMutation({
    mutationFn: () => runApi((api) => api.devinBots.sync({ params: { id: botId ?? "" } })),
    onSuccess: (res) => {
      toast.success(`Synced ${res.syncedChildren} child runs · ${res.bot.needsYouCount} waiting`);
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
      void queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to sync Devin Bot.");
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
    },
  });

  const togglePauseMutation = useMutation({
    mutationFn: (nextStatus: "active" | "paused") =>
      runApi((api) =>
        api.devinBots.update({
          params: { id: botId ?? "" },
          payload: { status: nextStatus },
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

  const deleteMutation = useMutation({
    mutationFn: () => runApi((api) => api.devinBots.remove({ params: { id: botId ?? "" } })),
    onSuccess: () => {
      toast.success("Devin Bot disconnected.");
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
      void queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      onClose();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to disconnect Bot.");
    },
  });

  const sendMessageMutation = useMutation({
    mutationFn: (vars: { message: string; targetChildSessionId?: string | null }) =>
      runApi((api) =>
        api.devinBots.sendMessage({
          params: { id: botId ?? "" },
          payload: {
            message: vars.message,
            targetChildSessionId: vars.targetChildSessionId ?? undefined,
          },
        }),
      ),
    onSuccess: (res, vars) => {
      toast.success(res.detail);
      const targetId = vars.targetChildSessionId;
      if (targetId) {
        setInlineReplies((prev) => ({ ...prev, [targetId]: "" }));
      } else {
        setDraft("");
      }
      setReplyTargetChildId(null);
      void queryClient.invalidateQueries({ queryKey: ["devin-bots", "detail", botId] });
      void queryClient.invalidateQueries({ queryKey: ["devin-bots", "feed", botId] });
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to send message to Bot.");
    },
  });

  const linkWorklogMutation = useMutation({
    mutationFn: (vars: { sessionId: string; date: string; projectId?: string | null }) =>
      runApi((api) =>
        api.devin.linkToWorklog({
          params: { id: vars.sessionId },
          payload: {
            date: vars.date,
            projectId: vars.projectId ?? undefined,
          },
        }),
      ),
    onSuccess: (res) => {
      toast.success(`Linked to ${res.date} worklog (included in AI Draft)`);
      void queryClient.invalidateQueries({ queryKey: ["devin-bots", "detail", botId] });
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
      void queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      void queryClient.invalidateQueries({ queryKey: ["worklogs"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["calendar"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not link run to worklog");
    },
  });

  const unlinkWorklogMutation = useMutation({
    mutationFn: (vars: { sessionId: string; date: string; projectId?: string | null }) =>
      runApi((api) =>
        api.devin.unlinkFromWorklog({
          params: { id: vars.sessionId, date: vars.date },
          query: vars.projectId ? { projectId: vars.projectId } : {},
        }),
      ),
    onSuccess: (res) => {
      toast.success(`Unlinked from ${res.date} worklog`);
      void queryClient.invalidateQueries({ queryKey: ["devin-bots", "detail", botId] });
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
      void queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] });
      void queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      void queryClient.invalidateQueries({ queryKey: ["worklogs"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["calendar"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not unlink run from worklog");
    },
  });

  const submitBotDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || sendMessageMutation.isPending) return;
    sendMessageMutation.mutate({
      message: trimmed,
      targetChildSessionId: replyTargetChildId,
    });
  };

  const isMobileComposer = () =>
    typeof window !== "undefined" &&
    (window.matchMedia("(pointer: coarse)").matches ||
      window.matchMedia("(max-width: 639px)").matches);

  const handleBotDraftKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      if (isMobileComposer() && !e.metaKey && !e.ctrlKey) {
        return;
      }
      e.preventDefault();
      submitBotDraft();
    }
  };

  const detail = detailQuery.data;
  const bot = detail?.bot;

  const renderChildCard = (child: DevinSessionItem, highlightNeedsYou = false) => {
    const taskTitle = child.taskId ? detail?.linkedTaskTitles[child.taskId] : null;
    const replyText = inlineReplies[child.devinSessionId] ?? "";
    const isSelectedChild = activeChildChat?.id === child.id;
    return (
      <div
        key={child.id}
        className={`rounded-[14px] border p-3.5 transition-shadow ${
          isSelectedChild
            ? "border-[var(--accent-brand)]/55 bg-[var(--accent-brand-soft)]/35 shadow-[var(--shadow-border)]"
            : highlightNeedsYou
              ? "border-amber-500/35 bg-amber-500/10"
              : "border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)]"
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveChildChat(child)}
                className="truncate text-start text-[13.5px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent-brand-text)] hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40 rounded"
              >
                {child.title}
              </button>
              <StatusPill tone={highlightNeedsYou ? "amber" : "neutral"}>
                {child.status.toUpperCase()}
              </StatusPill>
              {typeof child.acuUsed === "number" && (
                <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-[var(--text-secondary)]">
                  {child.acuUsed.toFixed(2)} ACU
                </span>
              )}
            </div>
            {child.attentionReason && (
              <p className="mt-1 text-xs font-medium text-amber-800 dark:text-amber-200">
                {child.attentionReason}
              </p>
            )}
            {child.lastMessage && (
              <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                {child.lastMessage}
              </p>
            )}
          </div>
          {child.url && (
            <a
              href={child.url}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${child.title} in Devin`}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
              title="Open child session in Devin"
            >
              <ExternalLink
                className="h-3.5 w-3.5 rtl:-scale-x-100"
                strokeWidth={1.75}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </a>
          )}
        </div>

        {/* Linked PRs + Linked Kanban Task */}
        {(child.pullRequests.length > 0 || taskTitle) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {taskTitle && (
              <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-brand-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent-brand-text)]">
                Kanban: {taskTitle}
              </span>
            )}
            {child.pullRequests.map((pr) => (
              <a
                key={pr.prUrl}
                href={pr.prUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-brand)]/40"
              >
                <GitPullRequest
                  className="h-3 w-3 text-[var(--accent-blue)]"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>PR ({pr.prState})</span>
              </a>
            ))}
          </div>
        )}

        {/* Inline Unblock Reply for Needs You */}
        {highlightNeedsYou && (
          <form
            className="mt-3 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!replyText.trim()) return;
              sendMessageMutation.mutate({
                message: replyText.trim(),
                targetChildSessionId: child.devinSessionId,
              });
            }}
          >
            <input
              type="text"
              aria-label={`Reply to unblock ${child.title}`}
              value={replyText}
              onChange={(e) =>
                setInlineReplies((prev) => ({
                  ...prev,
                  [child.devinSessionId]: e.target.value,
                }))
              }
              placeholder="Reply to unblock this child session…"
              className="min-w-0 flex-1 rounded-full border border-amber-500/35 bg-[var(--surface-card)] px-3.5 py-1.5 text-base sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/35"
            />
            <MarbleButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={sendMessageMutation.isPending || !replyText.trim()}
            >
              <Send className="h-3 w-3" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
              Unblock
            </MarbleButton>
          </form>
        )}

        {(() => {
          const linkedDates = child.linkedWorklogDates ?? [];
          const isLoggedToday = linkedDates.includes(workdayTodayIso);
          const isLinkBusy =
            (linkWorklogMutation.isPending &&
              linkWorklogMutation.variables?.sessionId === child.id) ||
            (unlinkWorklogMutation.isPending &&
              unlinkWorklogMutation.variables?.sessionId === child.id);

          return (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span>Updated {formatShortTime(child.updatedAt)}</span>
                {linkedDates.length > 0 && !isLoggedToday && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                    <FileText
                      className="h-2.5 w-2.5"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    Logged {linkedDates[0]}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {isLoggedToday ? (
                  <button
                    type="button"
                    disabled={isLinkBusy}
                    onClick={() =>
                      unlinkWorklogMutation.mutate({
                        sessionId: child.id,
                        date: workdayTodayIso,
                        projectId: bot?.projectId ?? child.projectId ?? null,
                      })
                    }
                    title={`Unlink from ${workdayTodayIso} worklog`}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-[8px] border border-emerald-500/35 bg-emerald-500/12 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 transition-colors"
                  >
                    <FileText
                      className="h-3 w-3"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <span>In Today&apos;s Log</span>
                    <Unlink
                      className="h-2.5 w-2.5 opacity-75"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={isLinkBusy}
                    onClick={() =>
                      linkWorklogMutation.mutate({
                        sessionId: child.id,
                        date: workdayTodayIso,
                        projectId: bot?.projectId ?? child.projectId ?? null,
                      })
                    }
                    title={`Link to ${workdayTodayIso} daily worklog so AI Draft summarizes this run`}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent-brand)]/45 hover:text-[var(--accent-brand-text)] disabled:opacity-50 transition-colors"
                  >
                    <Link2
                      className="h-3 w-3"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <span>{isLinkBusy ? "Linking…" : "Log to Worklog"}</span>
                  </button>
                )}

                {!highlightNeedsYou && (
                  <button
                    type="button"
                    onClick={() => setActiveChildChat(child)}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-[8px] bg-[var(--accent-brand-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-brand-text)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                  >
                    <MessageSquare
                      className="h-3 w-3"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    Open Chat
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    );
  };

  if (!botId || typeof document === "undefined") return null;

  return createPortal(
    <div
      className={getWorkspaceSheetOverlayClass(sheetMode)}
      role="dialog"
      aria-modal="true"
      aria-label={bot ? `${bot.name} cockpit` : "Devin Bot cockpit"}
    >
      <button
        type="button"
        aria-label="Close bot cockpit"
        onClick={onClose}
        className="fixed inset-0 bg-black/45 cursor-default"
      />
      <aside data-keyboard-sheet="" className={getWorkspaceSheetSurfaceClass(sheetMode)}>
        {/* Header */}
        <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-card)] px-5 py-4 sm:px-6">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]">
                {bot?.kind === "holiday_bot" ? (
                  <Sun
                    className="h-5 w-5"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                ) : (
                  <Bot
                    className="h-5 w-5"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-base font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                    {bot?.name ?? "Loading Bot…"}
                  </h2>
                  {bot && (
                    <StatusPill tone={statusTone(bot.status)}>
                      {bot.status.replace("_", " ").toUpperCase()}
                    </StatusPill>
                  )}
                </div>
                {bot && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: bot.projectColor || "var(--accent-brand)" }}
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
                      {bot.integrationDisplayName || "Board Devin Account"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>Synced {formatShortTime(bot.lastSyncedAt)}</span>
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <WorkspaceSheetModeToggle
                mode={sheetMode}
                onModeChange={(next) => {
                  if (next !== "docked") setSheetMode(next);
                }}
              />
              <button
                type="button"
                onClick={onClose}
                aria-label="Close bot cockpit"
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
              >
                <X className="h-4 w-4" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Action Bar */}
          {bot && (
            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
              <div
                role="tablist"
                aria-label="Devin Bot cockpit sections"
                className="inline-flex rounded-[10px] bg-[var(--surface-muted)] p-0.5"
              >
                {[
                  {
                    id: "children" as const,
                    label: `Child Runs (${detail?.allChildren.length ?? 0})`,
                    narrowOnly: false,
                  },
                  { id: "chat" as const, label: "Persistent Chat", narrowOnly: true },
                  { id: "settings" as const, label: "Settings", narrowOnly: false },
                ].map((tab) => {
                  const selected =
                    section === tab.id || (tab.id === "children" && section === "chat");
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={section === tab.id}
                      onClick={() => {
                        setActiveChildChat(null);
                        setSection(tab.id);
                      }}
                      className={`${
                        tab.narrowOnly ? "@[920px]/sheet:hidden" : ""
                      } cursor-pointer rounded-[8px] px-3 py-1 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40 ${
                        section === tab.id || (tab.id === "children" && selected)
                          ? section === tab.id
                            ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                            : "text-[var(--text-secondary)] @[920px]/sheet:bg-[var(--surface-card)] @[920px]/sheet:text-[var(--text-primary)] @[920px]/sheet:shadow-[var(--shadow-border)] hover:text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5">
                <MarbleButton
                  variant="outline"
                  size="sm"
                  onClick={() => syncMutation.mutate()}
                  disabled={syncMutation.isPending}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${syncMutation.isPending ? "animate-spin" : ""}`}
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  Sync
                </MarbleButton>
                <MarbleButton
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    togglePauseMutation.mutate(bot.status === "paused" ? "active" : "paused")
                  }
                  disabled={togglePauseMutation.isPending}
                >
                  {bot.status === "paused" ? (
                    <>
                      <Play
                        className="h-3.5 w-3.5 translate-x-[1px]"
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      Resume
                    </>
                  ) : (
                    <>
                      <Pause
                        className="h-3.5 w-3.5"
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      Pause
                    </>
                  )}
                </MarbleButton>
                {bot.botUrl && (
                  <a
                    href={bot.botUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Open ${bot.name} in Devin`}
                    title="Open in Devin"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                  >
                    <ExternalLink
                      className="h-3.5 w-3.5 rtl:-scale-x-100"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  </a>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Adaptive Body: Single column on narrow/Side Peek; 2-column Runs/Settings + Live Chat on wide sheets */}
        {detailQuery.isLoading ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2
              className="h-6 w-6 animate-spin text-[var(--accent-brand)]"
              aria-hidden="true"
            />
          </div>
        ) : !detail || !bot ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-[var(--text-secondary)]">
            <p>Unable to load Devin Bot details. Check your connection and try again.</p>
            <MarbleButton variant="outline" size="sm" onClick={() => void detailQuery.refetch()}>
              Retry
            </MarbleButton>
          </div>
        ) : (
          <div className="flex flex-1 min-h-0 flex-col @[920px]/sheet:grid @[920px]/sheet:grid-cols-[minmax(360px,0.94fr)_minmax(0,1.06fr)] overflow-hidden">
            {/* LEFT COLUMN: Metrics + Child Runs / Settings (always visible on wide; tab-controlled on narrow) */}
            <div
              className={`${
                !activeChildChat && section !== "chat" ? "flex" : "hidden @[920px]/sheet:flex"
              } flex-1 min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain px-5 py-4 sm:px-6 [contain:layout_style]`}
            >
              {/* Outcome Goal + Metrics */}
              <div className="mb-4 rounded-[16px] border border-transparent bg-[var(--surface-card)] p-4 shadow-[var(--shadow-border)]">
                {bot.outcomeGoal && (
                  <div className="mb-3 flex items-start gap-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                    <Sparkles
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-brand)]"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <span>{bot.outcomeGoal}</span>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    { label: "Needs You", value: bot.needsYouCount, accent: bot.needsYouCount > 0 },
                    { label: "Running", value: bot.activeChildrenCount, accent: false },
                    { label: "Open PRs", value: bot.openPrCount ?? 0, accent: false },
                    { label: "Merged", value: bot.mergedPrCount ?? 0, accent: false },
                  ].map((m) => (
                    <div
                      key={m.label}
                      className={`rounded-[10px] border px-2.5 py-2 ${
                        m.accent
                          ? "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200"
                          : "border-transparent bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                      }`}
                    >
                      <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.05em] opacity-75">
                        {m.label}
                      </div>
                      <div className="mt-0.5 text-base font-bold tabular-nums">{m.value}</div>
                    </div>
                  ))}
                </div>
                {bot.lastError && (
                  <div
                    role="alert"
                    className="mt-3 flex items-start justify-between gap-2.5 rounded-[10px] border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs leading-relaxed text-rose-700 dark:text-rose-300"
                  >
                    <div className="flex min-w-0 items-start gap-2">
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
                      onClick={() => onEdit(bot)}
                      className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 font-semibold underline underline-offset-2 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                    >
                      Edit Bot
                    </button>
                  </div>
                )}
              </div>

              {section === "settings" ? (
                <div className="space-y-4 rounded-[16px] border border-transparent bg-[var(--surface-card)] p-4 shadow-[var(--shadow-border)]">
                  <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-[var(--text-muted)]">
                        Connection Mode
                      </div>
                      <div className="mt-0.5 font-mono text-[var(--text-primary)]">
                        {bot.connectionMode}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-[var(--text-muted)]">
                        Bot Kind
                      </div>
                      <div className="mt-0.5 font-mono text-[var(--text-primary)]">{bot.kind}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-[var(--text-muted)]">
                        Session / Bot Ref
                      </div>
                      <div
                        className="mt-0.5 truncate font-mono text-[var(--text-primary)]"
                        title={
                          bot.botSessionId ||
                          bot.externalBotId ||
                          bot.slackChannelId ||
                          bot.webhookUrl ||
                          undefined
                        }
                      >
                        {bot.botSessionId ||
                          bot.externalBotId ||
                          bot.slackChannelId ||
                          bot.webhookUrl ||
                          "—"}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-[var(--text-muted)]">
                        Slack Approval Gate
                      </div>
                      <div className="mt-0.5 text-[var(--text-primary)]">
                        {bot.requireSlackApproval ? "Required" : "Direct dispatch"}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                    <MarbleButton variant="outline" size="sm" onClick={() => onEdit(bot)}>
                      <Settings2
                        className="h-3.5 w-3.5"
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      Edit Configuration
                    </MarbleButton>

                    {confirmDisconnect ? (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-[var(--text-secondary)]">
                          Disconnect {bot.name}?
                        </span>
                        <MarbleButton
                          variant="outline"
                          size="sm"
                          onClick={() => setConfirmDisconnect(false)}
                        >
                          Cancel
                        </MarbleButton>
                        <button
                          type="button"
                          onClick={() => deleteMutation.mutate()}
                          disabled={deleteMutation.isPending}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/50"
                        >
                          {deleteMutation.isPending ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <Trash2
                              className="h-3.5 w-3.5"
                              strokeWidth={1.75}
                              absoluteStrokeWidth
                              aria-hidden="true"
                            />
                          )}
                          Disconnect Bot
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnect(true)}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-rose-600 transition-colors hover:bg-rose-500/10 dark:text-rose-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/40"
                      >
                        <Trash2
                          className="h-3.5 w-3.5"
                          strokeWidth={1.75}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                        Disconnect Bot
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-5">
                  {detail.needsYouItems.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-amber-700 dark:text-amber-300">
                        <AlertTriangle
                          className="h-3.5 w-3.5"
                          strokeWidth={1.75}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                        <span>Needs Your Input ({detail.needsYouItems.length})</span>
                      </div>
                      {detail.needsYouItems.map((c) => renderChildCard(c, true))}
                    </div>
                  )}

                  {detail.runningChildren.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-blue)]">
                        Running Child Sessions ({detail.runningChildren.length})
                      </div>
                      {detail.runningChildren.map((c) => renderChildCard(c, false))}
                    </div>
                  )}

                  {detail.completedChildren.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                        <CheckCircle2
                          className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
                          strokeWidth={1.75}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                        <span>Completed ({detail.completedChildren.length})</span>
                      </div>
                      {detail.completedChildren.map((c) => renderChildCard(c, false))}
                    </div>
                  )}

                  {detail.allChildren.length === 0 && (
                    <div className="rounded-[16px] border border-transparent bg-[var(--surface-card)] p-8 text-center shadow-[var(--shadow-border)]">
                      <Bot
                        className="mx-auto h-7 w-7 text-[var(--text-muted)]"
                        strokeWidth={1.5}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <p className="mt-2 text-sm font-medium text-[var(--text-primary)]">
                        No child sessions synced yet
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                        Select Sync to pull child runs from Devin, or delegate a Kanban task to this
                        Bot.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* RIGHT COLUMN: Live Chat Workspace (Persistent Bot Chat OR Selected Child Run Chat) */}
            <div
              className={`${
                activeChildChat || section === "chat" ? "flex" : "hidden @[920px]/sheet:flex"
              } flex-1 min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--surface-canvas)] @[920px]/sheet:border-s @[920px]/sheet:border-[var(--border-default)] [contain:layout_style]`}
            >
              {/* Right Pane Header Bar */}
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-card)] px-4 py-2 sm:px-5">
                {activeChildChat ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveChildChat(null)}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2 pe-2.5 py-1 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-brand)]/40 hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                    >
                      <ArrowLeft
                        className="h-3.5 w-3.5 rtl:-scale-x-100"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <span className="@[920px]/sheet:hidden">Child Runs</span>
                      <span className="hidden @[920px]/sheet:inline">Bot Chat</span>
                    </button>
                    <div className="min-w-0 flex-1 text-end">
                      <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                        {activeChildChat.title}
                      </div>
                      <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                        {activeChildChat.devinSessionId}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-2 min-w-0">
                      <MessageSquare
                        className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand)]"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <span className="mono-label text-[var(--text-primary)] truncate">
                        PERSISTENT BOT CHAT
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] shrink-0">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          streamConnected ? "bg-emerald-500" : "bg-[var(--text-muted)]"
                        }`}
                        aria-hidden="true"
                      />
                      {streamConnected ? "Live SSE" : "Snapshot"}
                    </span>
                  </>
                )}
              </div>

              {activeChildChat ? (
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  <DevinSessionPanel key={activeChildChat.id} session={activeChildChat} />
                </div>
              ) : (
                <>
                  <div
                    ref={chatScrollRef}
                    onScroll={() => {
                      const el = chatScrollRef.current;
                      if (!el) return;
                      chatPinnedRef.current =
                        el.scrollHeight - el.scrollTop - el.clientHeight <= 96;
                    }}
                    className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5"
                  >
                    <div ref={chatContentRef} className="space-y-2.5">
                      {(activeFeed?.messages ?? []).length === 0 ? (
                        <div className="rounded-[14px] border border-transparent bg-[var(--surface-card)] p-6 text-center text-xs text-[var(--text-secondary)] shadow-[var(--shadow-border)]">
                          <MessageSquare
                            className="mx-auto mb-2 h-5 w-5 text-[var(--text-muted)]"
                            strokeWidth={1.75}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          Send a message below to steer {bot.name} directly.
                        </div>
                      ) : (
                        (activeFeed?.messages ?? []).map((msg, idx) => {
                          const isUser = msg.source === "user" || msg.origin === "user";
                          return (
                            <div
                              key={msg.eventId || `${msg.createdAt}-${idx}`}
                              className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                            >
                              <div
                                className={`max-w-[85%] overflow-hidden rounded-[14px] px-3.5 py-2.5 text-[13px] leading-relaxed ${
                                  isUser
                                    ? "bg-[var(--accent-brand)] text-white"
                                    : "w-full border border-transparent bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                                }`}
                              >
                                <DevinMarkdown
                                  content={cleanDevinBubbleText(msg.message, isUser) || msg.message}
                                  isUserBubble={isUser}
                                />
                                {msg.createdAt && (
                                  <div className="mt-1 text-[10px] opacity-70">
                                    {formatShortTime(msg.createdAt)}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>

                  {/* Pinned Bottom Chat Composer */}
                  <form
                    data-keyboard-composer=""
                    className="shrink-0 space-y-1.5 border-t border-[var(--border-default)] bg-[var(--surface-card)] px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] sm:px-5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submitBotDraft();
                    }}
                  >
                    {replyTargetChildId && (
                      <div className="flex items-center justify-between rounded-[8px] border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-brand-text)]">
                        <span className="truncate">
                          Replying to child session {replyTargetChildId.slice(0, 14)}…
                        </span>
                        <button
                          type="button"
                          onClick={() => setReplyTargetChildId(null)}
                          className="ms-2 shrink-0 cursor-pointer font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                        >
                          Clear
                        </button>
                      </div>
                    )}
                    <div className="flex items-end gap-2">
                      <Textarea
                        autoResize
                        rows={1}
                        enterKeyHint={isMobileComposer() ? "enter" : "send"}
                        aria-label={`Message ${bot.name}`}
                        value={draft}
                        onValueChange={setDraft}
                        onKeyDown={handleBotDraftKeyDown}
                        placeholder={`Message ${bot.name}…`}
                        className={`flex-1 min-w-0 min-h-10 sm:min-h-9 max-h-40 resize-none rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3 py-[7px] sm:py-[6px] text-sm sm:text-xs leading-[20px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:bg-[var(--surface-card)] ${
                          draft.length === 0 ? "h-10 sm:h-9 overflow-y-hidden" : "overflow-y-auto"
                        }`}
                      />
                      <MarbleButton
                        type="submit"
                        variant="primary"
                        size="sm"
                        loading={sendMessageMutation.isPending}
                        disabled={!draft.trim()}
                        className="shrink-0 h-10 sm:h-9"
                      >
                        <Send
                          className="h-3.5 w-3.5 rtl:-scale-x-100"
                          strokeWidth={1.75}
                          absoluteStrokeWidth
                          aria-hidden="true"
                        />
                        <span>Send</span>
                      </MarbleButton>
                    </div>
                    <div className="hidden sm:flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                      <span>Enter to send · Shift+Enter for a new line</span>
                    </div>
                  </form>
                </>
              )}
            </div>
          </div>
        )}
      </aside>
    </div>,
    document.body,
  );
}
