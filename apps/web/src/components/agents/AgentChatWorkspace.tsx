import type { DevinSessionItem } from "@trackerdo/api-contract";
import {
  type AgentsWorkspaceMode,
  getWorkspaceSheetOverlayClass,
  getWorkspaceSheetSurfaceClass,
  StatusPill,
  WorkspaceSheetModeToggle,
} from "@trackerdo/ui";
import { Popover, PopoverContent, PopoverTrigger } from "@ui-sdk/react/popover";
import { ArrowLeftRight, Columns2, Cpu, MessageSquare, Plus, Search, X } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { DevinSessionPanel, formatDevinStatus, getDevinPhase } from "../DevinSessionPanel.js";

export interface AgentChatWorkspaceProps {
  /** All known Devin sessions (for quick switching & opening a 2nd side-by-side chat). */
  allSessions: readonly DevinSessionItem[];
  /** Currently open chat sessions (1 or 2). */
  openSessions: readonly DevinSessionItem[];
  /** Layout presentation mode. */
  mode: AgentsWorkspaceMode;
  /** True when rendering inline docked beside the Agents page (xl+ desktop, no backdrop). */
  isDocked: boolean;
  onModeChange: (next: AgentsWorkspaceMode) => void;
  onAddSecondSession: (session: DevinSessionItem) => void;
  onReplaceSessionAt: (slotIndex: 0 | 1, session: DevinSessionItem) => void;
  onSwapSessions: () => void;
  onCloseSessionAt: (slotIndex: 0 | 1) => void;
  onCloseAll: () => void;
}

function SessionStatusDot({ status }: { status: string }) {
  const phase = getDevinPhase(status);
  return (
    <span
      aria-hidden="true"
      className={`h-2 w-2 shrink-0 rounded-full ${
        phase === "awaiting_input"
          ? "bg-[var(--accent-brand)] animate-pulse motion-reduce:animate-none"
          : phase === "working"
            ? "bg-[var(--accent-blue)] animate-pulse motion-reduce:animate-none"
            : phase === "done"
              ? "bg-emerald-500"
              : phase === "failed"
                ? "bg-rose-500"
                : "bg-[var(--text-muted)]"
      }`}
    />
  );
}

function AddSecondChatPicker({
  candidates,
  onPick,
}: {
  candidates: readonly DevinSessionItem[];
  onPick: (session: DevinSessionItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.devinSessionId.toLowerCase().includes(q) ||
        s.repos.some((r) => r.toLowerCase().includes(q)),
    );
  }, [candidates, query]);

  if (candidates.length === 0) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        type="button"
        data-agent-action="agents-split-second-chat"
        aria-label="Split 2nd chat side-by-side"
        title="Split 2nd chat side-by-side"
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[8px] border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] px-2 @[580px]/sheet:ps-2 @[580px]/sheet:pe-2.5 text-xs font-semibold text-[var(--accent-brand-text)] transition-colors hover:brightness-95 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)]"
      >
        <Columns2
          className="h-3.5 w-3.5 shrink-0"
          strokeWidth={2}
          absoluteStrokeWidth
          aria-hidden="true"
        />
        <span className="hidden @[580px]/sheet:inline">
          Split<span className="hidden @[740px]/sheet:inline"> 2nd Chat</span>
        </span>
        <Plus
          className="h-3 w-3 @[580px]/sheet:hidden"
          strokeWidth={2}
          absoluteStrokeWidth
          aria-hidden="true"
        />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        className="z-[60] w-[min(360px,calc(100vw-24px))] rounded-[14px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-2.5 overscroll-contain origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:translate-y-1 data-ending-style:scale-[0.98] motion-reduce:transition-none"
      >
        <div className="px-1 pb-2 flex items-center justify-between gap-2">
          <span className="mono-label text-[var(--text-primary)]">OPEN 2ND CHAT SIDE-BY-SIDE</span>
          <span className="font-mono text-[10.5px] text-[var(--text-muted)] tabular-nums">
            {candidates.length}
          </span>
        </div>

        {candidates.length > 5 && (
          <div className="relative mb-2">
            <Search
              className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-muted)]"
              strokeWidth={1.75}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter Devin sessions…"
              aria-label="Filter Devin sessions to open in 2nd chat"
              className="w-full h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] ps-8 pe-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
            />
          </div>
        )}

        <div className="max-h-72 overflow-y-auto overscroll-contain space-y-1">
          {filtered.length === 0 ? (
            <div className="py-5 text-center text-xs text-[var(--text-muted)]">
              No matching Devin sessions.
            </div>
          ) : (
            filtered.map((sess) => {
              const st = formatDevinStatus(sess.status);
              return (
                <button
                  key={sess.id}
                  type="button"
                  onClick={() => {
                    onPick(sess);
                    setOpen(false);
                    setQuery("");
                  }}
                  className="w-full text-start rounded-[10px] border border-transparent bg-[var(--surface-subtle)]/70 hover:bg-[var(--surface-hover)] hover:border-[var(--border-default)] px-2.5 py-2 transition-colors cursor-pointer flex items-start justify-between gap-2"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <SessionStatusDot status={sess.status} />
                      <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                        {sess.title}
                      </span>
                    </div>
                    <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                      {sess.devinSessionId}
                    </div>
                  </div>
                  <StatusPill tone={st.tone} className="shrink-0">
                    {st.shortLabel.toUpperCase()}
                  </StatusPill>
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const ChatPaneSlot = memo(function ChatPaneSlot({
  session,
  slotIndex,
  isSplit,
  allSessions,
  otherOpenSessionId,
  onReplace,
  onClosePane,
}: {
  session: DevinSessionItem;
  slotIndex: 0 | 1;
  isSplit: boolean;
  allSessions: readonly DevinSessionItem[];
  otherOpenSessionId: string | null;
  onReplace: (session: DevinSessionItem) => void;
  onClosePane: () => void;
}) {
  const switchable = useMemo(
    () => allSessions.filter((s) => s.id !== otherOpenSessionId),
    [allSessions, otherOpenSessionId],
  );

  return (
    <section
      aria-label={`Devin chat ${slotIndex + 1}: ${session.title}`}
      className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--surface-canvas)] [contain:layout_style]"
    >
      {/* Per-pane compact switcher header only in dual-chat mode (single-chat switches from workspace header) */}
      {isSplit && (
        <div className="shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-1.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="shrink-0 rounded-full bg-[var(--surface-card)] border border-[var(--border-default)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--text-secondary)]">
              CHAT {slotIndex + 1}
            </span>
            <SessionStatusDot status={session.status} />
            {switchable.length > 1 ? (
              <select
                aria-label={`Switch session in chat ${slotIndex + 1}`}
                value={session.id}
                onChange={(e) => {
                  const picked = switchable.find((s) => s.id === e.target.value);
                  if (picked) onReplace(picked);
                }}
                className="min-w-0 flex-1 truncate rounded-[7px] border border-transparent hover:border-[var(--border-default)] bg-transparent px-1.5 py-0.5 text-xs font-semibold text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] cursor-pointer"
              >
                {switchable.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title} ({formatDevinStatus(s.status).shortLabel})
                  </option>
                ))}
              </select>
            ) : (
              <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                {session.title}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onClosePane}
            title={`Close chat ${slotIndex + 1}`}
            aria-label={`Close chat ${slotIndex + 1}: ${session.title}`}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
        <DevinSessionPanel key={session.id} session={session} />
      </div>
    </section>
  );
});

export const AgentChatWorkspace = memo(function AgentChatWorkspace({
  allSessions,
  openSessions,
  mode,
  isDocked,
  onModeChange,
  onAddSecondSession,
  onReplaceSessionAt,
  onSwapSessions,
  onCloseSessionAt,
  onCloseAll,
}: AgentChatWorkspaceProps) {
  const [narrowActiveSlot, setNarrowActiveSlot] = useState<0 | 1>(0);
  const closeAllRef = useRef(onCloseAll);
  closeAllRef.current = onCloseAll;

  const isSplit = openSessions.length === 2;
  const primary = openSessions[0] ?? null;
  const secondary = openSessions[1] ?? null;

  useEffect(() => {
    if (!isSplit) setNarrowActiveSlot(0);
  }, [isSplit]);

  // Keep floating Mochi buddy tucked away while docked chat occupies the bottom-right corner
  useEffect(() => {
    if (!isDocked || openSessions.length === 0 || typeof document === "undefined") return;
    document.documentElement.dataset.dockedChatOpen = "true";
    return () => {
      delete document.documentElement.dataset.dockedChatOpen;
    };
  }, [isDocked, openSessions.length]);

  // Escape closes overlay modes (never hijacks Escape while docked beside the page)
  useEffect(() => {
    if (isDocked || openSessions.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeAllRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDocked, openSessions.length]);

  const secondChatCandidates = useMemo(() => {
    const openIds = new Set(openSessions.map((s) => s.id));
    return allSessions.filter((s) => !openIds.has(s.id));
  }, [allSessions, openSessions]);

  if (!primary) return null;

  const overlayMode = mode === "docked" ? "center" : mode;

  const workspaceInner = (
    <>
      {/* Top Workspace Header */}
      <div className="shrink-0 flex items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-3 @[560px]/sheet:px-4 py-2.5">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
            {isSplit ? (
              <Columns2
                className="h-4 w-4"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            ) : (
              <Cpu className="h-4 w-4" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            {!isSplit && allSessions.length > 1 ? (
              <>
                <h2 className="sr-only">{primary.title}</h2>
                <select
                  aria-label="Switch active coding session"
                  title={primary.title}
                  value={primary.id}
                  onChange={(e) => {
                    const picked = allSessions.find((s) => s.id === e.target.value);
                    if (picked) onReplaceSessionAt(0, picked);
                  }}
                  className="-ms-1 max-w-full w-full truncate rounded-[6px] border border-transparent hover:border-[var(--border-default)] bg-transparent px-1 py-0.5 text-sm font-bold text-[var(--text-primary)] leading-tight focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] cursor-pointer"
                >
                  {allSessions.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title} ({formatDevinStatus(s.status).shortLabel})
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <h2
                title={isSplit ? "Dual Devin Live Chats" : primary.title}
                className="text-sm font-bold text-[var(--text-primary)] truncate leading-tight"
              >
                {isSplit ? "Dual Devin Live Chats" : primary.title}
              </h2>
            )}
            <div className="text-[11px] font-mono text-[var(--text-muted)] truncate">
              {isSplit
                ? `${primary.devinSessionId.slice(0, 12)} · ${secondary?.devinSessionId.slice(0, 12)}`
                : primary.devinSessionId}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!isSplit && (
            <AddSecondChatPicker candidates={secondChatCandidates} onPick={onAddSecondSession} />
          )}

          {isSplit && (
            <button
              type="button"
              onClick={onSwapSessions}
              title="Swap left and right chats"
              aria-label="Swap left and right chats"
              className="hidden @[820px]/sheet:inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <ArrowLeftRight
                className="h-3.5 w-3.5"
                strokeWidth={1.75}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </button>
          )}

          <WorkspaceSheetModeToggle mode={mode} onModeChange={onModeChange} showDockedOption />

          <button
            type="button"
            onClick={onCloseAll}
            aria-label={isSplit ? "Close all Devin chats" : "Close Devin live chat"}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--accent-brand)]"
          >
            <X className="h-4 w-4" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Narrow Switcher when 2 chats are open in a <820px container (mobile / Side Peek / narrow Dock) */}
      {isSplit && secondary && (
        <div
          role="tablist"
          aria-label="Active Devin chats"
          className="shrink-0 flex @[820px]/sheet:hidden items-center gap-1 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-1.5"
        >
          {[primary, secondary].map((sess, idx) => {
            const slot = idx as 0 | 1;
            const active = narrowActiveSlot === slot;
            return (
              <button
                key={sess.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setNarrowActiveSlot(slot)}
                className={`flex-1 min-w-0 inline-flex items-center justify-center gap-1.5 rounded-[8px] px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <SessionStatusDot status={sess.status} />
                <span className="truncate">{sess.title}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Chat Panes Body: 1 pane or 2 side-by-side panes driven by @container/sheet */}
      <div
        className={`flex flex-1 min-h-0 flex-col overflow-hidden ${
          isSplit
            ? "@[820px]/sheet:grid @[820px]/sheet:grid-cols-2 @[820px]/sheet:divide-x @[820px]/sheet:divide-[var(--border-default)]"
            : ""
        }`}
      >
        <div
          className={`${
            !isSplit || narrowActiveSlot === 0 ? "flex" : "hidden @[820px]/sheet:flex"
          } flex-1 min-h-0 min-w-0 flex-col overflow-hidden`}
        >
          <ChatPaneSlot
            session={primary}
            slotIndex={0}
            isSplit={isSplit}
            allSessions={allSessions}
            otherOpenSessionId={secondary?.id ?? null}
            onReplace={(next) => onReplaceSessionAt(0, next)}
            onClosePane={() => onCloseSessionAt(0)}
          />
        </div>

        {secondary && (
          <div
            className={`${
              narrowActiveSlot === 1 ? "flex" : "hidden @[820px]/sheet:flex"
            } flex-1 min-h-0 min-w-0 flex-col overflow-hidden`}
          >
            <ChatPaneSlot
              session={secondary}
              slotIndex={1}
              isSplit={isSplit}
              allSessions={allSessions}
              otherOpenSessionId={primary.id}
              onReplace={(next) => onReplaceSessionAt(1, next)}
              onClosePane={() => onCloseSessionAt(1)}
            />
          </div>
        )}
      </div>
    </>
  );

  if (isDocked) {
    return (
      <aside
        data-docked-chat-workspace=""
        aria-label={
          isSplit ? "Docked dual Devin live chats" : `Docked Devin live chat: ${primary.title}`
        }
        className={`flex shrink-0 flex-col min-h-0 h-full rounded-[14px] border border-transparent bg-[var(--surface-canvas)] text-[var(--text-body)] shadow-[var(--shadow-border)] overflow-hidden overscroll-contain @container/sheet [contain:layout_style] ${
          isSplit
            ? "w-[clamp(460px,52%,1160px)] 2xl:w-[clamp(580px,58%,1160px)]"
            : "w-[clamp(440px,48%,780px)]"
        }`}
      >
        {workspaceInner}
      </aside>
    );
  }

  return (
    <div
      className={getWorkspaceSheetOverlayClass(overlayMode)}
      role="dialog"
      aria-modal="true"
      aria-label={isSplit ? "Dual Devin live chats" : `Devin live chat for ${primary.title}`}
    >
      <button
        type="button"
        aria-label="Close Devin live chat workspace"
        onClick={onCloseAll}
        className="fixed inset-0 bg-black/45 cursor-default"
      />
      <aside data-keyboard-sheet="" className={getWorkspaceSheetSurfaceClass(overlayMode)}>
        {workspaceInner}
      </aside>
    </div>
  );
});

export function OpenChatsStatusPill({
  openSessions,
  mode,
  onOpenWide,
}: {
  openSessions: readonly DevinSessionItem[];
  mode: AgentsWorkspaceMode;
  onOpenWide: () => void;
}) {
  if (openSessions.length === 0) return null;
  return (
    <button
      type="button"
      onClick={onOpenWide}
      data-agent-action="agents-focus-open-chats"
      className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] ps-2.5 pe-3 text-xs font-semibold text-[var(--accent-brand-text)] hover:brightness-95 transition-colors cursor-pointer"
    >
      <MessageSquare
        className="h-3.5 w-3.5 shrink-0"
        strokeWidth={2}
        absoluteStrokeWidth
        aria-hidden="true"
      />
      <span className="tabular-nums">
        {openSessions.length === 2 ? "2 Chats Open" : "1 Chat Open"}
      </span>
      <span className="hidden sm:inline font-mono text-[10px] uppercase opacity-75">· {mode}</span>
    </button>
  );
}
