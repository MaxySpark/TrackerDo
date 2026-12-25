import type { BackgroundJobItem, DevinSessionItem } from "@trackerdo/api-contract";
import { ActionSpinner, MarbleButton, StatusPill } from "@trackerdo/ui";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover";
import {
  Activity,
  Archive,
  BellOff,
  BellRing,
  Check,
  Cpu,
  Droplets,
  FileText,
  Footprints,
  Headphones,
  HeartHandshake,
  MapPin,
  MessageSquare,
  Moon,
  RefreshCw,
  Snowflake,
  Sparkles,
  Target,
  Wind,
  X,
} from "lucide-react";
import { type PointerEventHandler, type ReactNode, useEffect, useState } from "react";
import {
  MOCHI_POSITION_PRESETS,
  type MochiDailyWellness,
  type MochiPosition,
  type MochiPrefs,
  type MochiTip,
} from "../../lib/mochi-engine.js";
import { type MochiAgentState, type MochiExpression, MochiMiniAvatar } from "./MochiCatSvg.js";

export interface MochiAiAdvice {
  text: string;
  provider: string;
  model: string;
}

export interface MochiBuddyPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  expression: MochiExpression;
  prefs: MochiPrefs;
  wellness: MochiDailyWellness;
  activeTip: MochiTip | null;
  listeningLabel?: string | null;
  onOpenSpotify?: () => void;
  agentState?: MochiAgentState;
  runningCount?: number;
  activeJobs?: readonly BackgroundJobItem[];
  waitingSessions?: readonly DevinSessionItem[];
  approvingSessionId?: string | null;
  closingSessionId?: string | null;
  onApproveSession?: (session: DevinSessionItem) => void;
  onOpenSessionChat?: (session: DevinSessionItem) => void;
  onCloseSession?: (session: DevinSessionItem) => void;
  onOpenLiveRuns?: () => void;
  canSyncSources?: boolean;
  syncLoading?: boolean;
  onSyncSources?: () => void;
  standupLoading?: boolean;
  onDraftStandup?: () => void;
  isFestiveSeason?: boolean;
  santaHat?: boolean;
  onToggleSantaHat?: () => void;
  breathingOpen: boolean;
  onBreathingOpenChange: (open: boolean) => void;
  aiAdvice: MochiAiAdvice | null;
  aiLoading: boolean;
  aiError: string | null;
  onAskAi: () => void;
  onShowFinishEarly: () => void;
  onNextTip: () => void;
  onLogWater: () => void;
  onLogBreak: () => void;
  onToggleRoaming: () => void;
  onToggleCadence: () => void;
  onSelectPositionPreset: (position: MochiPosition, roaming?: boolean) => void;
  onSleep: () => void;
  onRunTipAction: (tip: MochiTip) => void;
  triggerWidth: number;
  triggerHeight: number;
  popoverSide?: "top" | "bottom";
  popoverAlign?: "start" | "center" | "end";
  isDragging: boolean;
  onTriggerClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onTriggerDoubleClick?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onTriggerPointerDown?: PointerEventHandler<HTMLButtonElement>;
  onTriggerPointerMove?: PointerEventHandler<HTMLButtonElement>;
  onTriggerPointerUp?: PointerEventHandler<HTMLButtonElement>;
  onTriggerPointerCancel?: PointerEventHandler<HTMLButtonElement>;
  onTriggerMouseEnter?: () => void;
  onTriggerMouseLeave?: () => void;
  triggerContent: ReactNode;
}

const EXPRESSION_BADGE: Record<
  MochiExpression,
  { label: string; tone: "violet" | "mint" | "blue" | "amber" | "neutral" }
> = {
  happy: { label: "Happy", tone: "violet" },
  talking: { label: "Chatting", tone: "violet" },
  alert: { label: "Priority", tone: "amber" },
  hydrate: { label: "Hydrate", tone: "blue" },
  care: { label: "Stress Check", tone: "mint" },
  celebrate: { label: "Cheering", tone: "mint" },
  focus: { label: "Focus", tone: "violet" },
  sleepy: { label: "Sleepy", tone: "neutral" },
  surprised: { label: "Wheee!", tone: "violet" },
};

const BREATH_PHASES = [
  { label: "Inhale slowly…", hint: "4 seconds through your nose" },
  { label: "Hold gently…", hint: "4 seconds, drop your shoulders" },
  { label: "Exhale softly…", hint: "4 seconds, unclench your jaw" },
] as const;

function isPresetActive(current: MochiPosition, preset: MochiPosition): boolean {
  if (current.mode !== preset.mode) return false;
  if (preset.mode === "floor") return true;
  return (
    Math.abs(current.xRatio - preset.xRatio) < 0.08 &&
    Math.abs(current.yRatio - preset.yRatio) < 0.08
  );
}

export function MochiBuddyPopover({
  open,
  onOpenChange,
  expression,
  prefs,
  wellness,
  activeTip,
  listeningLabel,
  onOpenSpotify,
  agentState = "idle",
  runningCount = 0,
  activeJobs = [],
  waitingSessions = [],
  approvingSessionId = null,
  closingSessionId = null,
  onApproveSession,
  onOpenSessionChat,
  onCloseSession,
  onOpenLiveRuns,
  canSyncSources = false,
  syncLoading = false,
  onSyncSources,
  standupLoading = false,
  onDraftStandup,
  isFestiveSeason = false,
  santaHat = false,
  onToggleSantaHat,
  breathingOpen,
  onBreathingOpenChange,
  aiAdvice,
  aiLoading,
  aiError,
  onAskAi,
  onShowFinishEarly,
  onNextTip,
  onLogWater,
  onLogBreak,
  onToggleRoaming,
  onToggleCadence,
  onSelectPositionPreset,
  onSleep,
  onRunTipAction,
  triggerWidth,
  triggerHeight,
  popoverSide = "top",
  popoverAlign = "end",
  isDragging,
  onTriggerClick,
  onTriggerDoubleClick,
  onTriggerPointerDown,
  onTriggerPointerMove,
  onTriggerPointerUp,
  onTriggerPointerCancel,
  onTriggerMouseEnter,
  onTriggerMouseLeave,
  triggerContent,
}: MochiBuddyPopoverProps) {
  const [breathStep, setBreathStep] = useState(0);

  useEffect(() => {
    if (!open || !breathingOpen) {
      setBreathStep(0);
      return;
    }
    const timer = window.setInterval(() => {
      setBreathStep((prev) => (prev + 1) % BREATH_PHASES.length);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [open, breathingOpen]);

  const badge = EXPRESSION_BADGE[expression];
  const currentPhase = BREATH_PHASES[breathStep] ?? BREATH_PHASES[0];

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        aria-label="Open Mochi work buddy (drag to move, double-click to pet)"
        title="Click to chat · Double-click to pet · Drag anywhere to move"
        data-agent-action="open-mochi-buddy"
        onClick={onTriggerClick}
        onDoubleClick={onTriggerDoubleClick}
        onPointerDown={onTriggerPointerDown}
        onPointerMove={onTriggerPointerMove}
        onPointerUp={onTriggerPointerUp}
        onPointerCancel={onTriggerPointerCancel}
        onMouseEnter={onTriggerMouseEnter}
        onMouseLeave={onTriggerMouseLeave}
        className={`pointer-events-auto group relative inline-flex items-end justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] rounded-[14px] touch-none select-none transition-transform duration-150 ${
          isDragging ? "cursor-grabbing scale-[1.04]" : "cursor-grab active:scale-95"
        }`}
        style={{
          width: triggerWidth,
          height: triggerHeight,
        }}
      >
        {triggerContent}
      </PopoverTrigger>
      <PopoverContent
        side={popoverSide}
        align={popoverAlign}
        sideOffset={10}
        collisionPadding={12}
        className="pointer-events-auto z-50 w-[min(356px,calc(100vw-24px))] max-h-[min(660px,calc(100dvh-96px))] overflow-y-auto overscroll-contain rounded-[16px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-3.5 origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:translate-y-1.5 data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:translate-y-1 data-ending-style:scale-[0.98] motion-reduce:transition-none"
      >
        <div className="space-y-3">
          {/* Header */}
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--accent-brand-soft)] border border-[var(--accent-brand)]/20">
                <MochiMiniAvatar santaHat={santaHat} className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <PopoverTitle className="text-[13.5px] font-bold text-[var(--text-primary)] tracking-[-0.015em] leading-tight">
                    Mochi
                  </PopoverTitle>
                  <StatusPill
                    tone={
                      agentState === "running"
                        ? "blue"
                        : agentState === "waiting"
                          ? "amber"
                          : badge.tone
                    }
                  >
                    {agentState === "running"
                      ? "Coding"
                      : agentState === "waiting"
                        ? "Needs Approval"
                        : badge.label}
                  </StatusPill>
                </div>
                <PopoverDescription className="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5 tabular-nums">
                  Work buddy · {wellness.sessionActiveMin}m active today
                </PopoverDescription>
              </div>
            </div>
            <PopoverClose
              aria-label="Close Mochi companion panel"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </PopoverClose>
          </div>

          {/* Live Agent Approvals & Running Jobs */}
          {waitingSessions.length > 0 && (
            <div className="rounded-[14px] border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] p-2 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-brand-text)]">
                  <Cpu className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>Awaiting Approval ({waitingSessions.length})</span>
                </span>
                {onOpenLiveRuns && (
                  <button
                    type="button"
                    onClick={onOpenLiveRuns}
                    className="font-mono text-[10.5px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    Agents →
                  </button>
                )}
              </div>
              <div className="space-y-2">
                {waitingSessions.slice(0, 2).map((sess) => {
                  const isApproving = approvingSessionId === sess.id;
                  const isClosing = closingSessionId === sess.id;
                  return (
                    <div
                      key={sess.id}
                      className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2 space-y-1.5"
                    >
                      <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {sess.title}
                      </div>
                      {sess.lastMessage && (
                        <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-snug">
                          {sess.lastMessage}
                        </p>
                      )}
                      <div className="flex items-center gap-1.5 pt-0.5">
                        {onApproveSession && (
                          <MarbleButton
                            size="sm"
                            variant="blue"
                            loading={isApproving}
                            disabled={isClosing}
                            onClick={() => onApproveSession(sess)}
                            data-agent-action="mochi-approve-devin"
                            className="h-7 ps-2 pe-2.5 text-[11px]"
                          >
                            <Check className="h-3 w-3" aria-hidden="true" />
                            <span>{isApproving ? "Approving…" : "Approve"}</span>
                          </MarbleButton>
                        )}
                        {onOpenSessionChat && (
                          <MarbleButton
                            size="sm"
                            variant="outline"
                            onClick={() => onOpenSessionChat(sess)}
                            className="h-7 ps-2 pe-2.5 text-[11px]"
                          >
                            <MessageSquare className="h-3 w-3" aria-hidden="true" />
                            <span>Chat</span>
                          </MarbleButton>
                        )}
                        {onCloseSession && (
                          <button
                            type="button"
                            disabled={isClosing || isApproving}
                            onClick={() => onCloseSession(sess)}
                            title="Close Devin session"
                            aria-label={`Close ${sess.title}`}
                            className="ms-auto inline-flex h-7 w-7 items-center justify-center rounded-[7px] border border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            {isClosing ? (
                              <ActionSpinner size="xs" />
                            ) : (
                              <Archive className="h-3 w-3" aria-hidden="true" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {runningCount > 0 && (
            <button
              type="button"
              onClick={onOpenLiveRuns}
              className="w-full flex items-center justify-between gap-2 rounded-[10px] border border-[var(--accent-blue)]/30 bg-[var(--accent-blue)]/10 px-2.5 py-1.5 text-left text-[11.5px] text-[var(--accent-blue)] hover:bg-[var(--accent-blue)]/16 transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5 min-w-0 font-medium">
                <Activity
                  className="size-3.5 shrink-0 animate-pulse"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span className="truncate">
                  {runningCount} {runningCount === 1 ? "run" : "runs"} active
                  {activeJobs[0]?.title ? ` · ${activeJobs[0].title}` : ""}
                </span>
              </span>
              <span className="shrink-0 font-mono text-[11px] opacity-85">Live →</span>
            </button>
          )}

          {/* Current tip preview */}
          {listeningLabel && (
            <button
              type="button"
              onClick={onOpenSpotify}
              className="w-full flex items-center justify-between gap-2 rounded-[10px] border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1.5 text-left text-[11.5px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15 transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5 min-w-0 font-medium">
                <Headphones
                  className="size-3.5 shrink-0"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span className="truncate">Vibing to {listeningLabel}</span>
              </span>
              <span className="shrink-0 font-mono text-[11px] opacity-80">Player →</span>
            </button>
          )}
          {activeTip && (
            <div className="rounded-[10px] bg-[var(--surface-subtle)] border border-[var(--border-subtle)] p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-brand-text)]">
                  {activeTip.badge}
                </span>
                <button
                  type="button"
                  onClick={onNextTip}
                  aria-label="Show another tip"
                  className="inline-flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  <span>Another</span>
                </button>
              </div>
              <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                {activeTip.message}
              </p>
              {activeTip.action && (
                <div>
                  <MarbleButton
                    size="sm"
                    variant="outline"
                    onClick={() => onRunTipAction(activeTip)}
                  >
                    {activeTip.action.label}
                  </MarbleButton>
                </div>
              )}
            </div>
          )}

          {/* Guided 4-4-4 Breathing Stress Reset */}
          {breathingOpen && (
            <div className="rounded-[10px] border border-emerald-500/25 bg-emerald-500/8 p-3 flex flex-col items-center text-center gap-2">
              <div className="relative flex h-16 w-16 items-center justify-center">
                <span
                  aria-hidden="true"
                  className="mochi-breath-ring absolute inset-1 rounded-full bg-emerald-400/25 border border-emerald-500/45"
                />
                <Wind
                  className="relative h-5 w-5 text-emerald-600 dark:text-emerald-300"
                  aria-hidden="true"
                />
              </div>
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  {currentPhase.label}
                </div>
                <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                  {currentPhase.hint}
                </div>
              </div>
              <div className="flex items-center gap-2 pt-0.5">
                <MarbleButton
                  size="sm"
                  variant="blue"
                  onClick={() => {
                    onLogBreak();
                    onBreathingOpenChange(false);
                  }}
                >
                  Feeling better
                </MarbleButton>
                <MarbleButton
                  size="sm"
                  variant="ghost"
                  onClick={() => onBreathingOpenChange(false)}
                >
                  Done
                </MarbleButton>
              </div>
            </div>
          )}

          {/* Daily Wellness Counters */}
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                  <Droplets className="h-3.5 w-3.5 text-sky-500" aria-hidden="true" />
                  <span>Water</span>
                </div>
                <div className="text-sm font-bold text-[var(--text-primary)] tabular-nums mt-0.5">
                  {wellness.waterCups} / 8
                </div>
              </div>
              <button
                type="button"
                onClick={onLogWater}
                aria-label="Log one cup of water"
                data-agent-action="mochi-log-water"
                className="inline-flex h-7 items-center rounded-[7px] bg-sky-500/14 border border-sky-500/25 px-2 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-500/22 transition-colors cursor-pointer shrink-0"
              >
                +1 cup
              </button>
            </div>

            <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                  <HeartHandshake className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                  <span>Breaks</span>
                </div>
                <div className="text-sm font-bold text-[var(--text-primary)] tabular-nums mt-0.5">
                  {wellness.breaksTaken} today
                </div>
              </div>
              <button
                type="button"
                onClick={onLogBreak}
                aria-label="Log a stretch or eye break"
                data-agent-action="mochi-log-break"
                className="inline-flex h-7 items-center rounded-[7px] bg-emerald-500/14 border border-emerald-500/25 px-2 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/22 transition-colors cursor-pointer shrink-0"
              >
                +1
              </button>
            </div>
          </div>

          {/* Quick Buddy & Work Actions */}
          <div className="grid grid-cols-2 gap-1.5">
            {onSyncSources && (
              <MarbleButton
                size="sm"
                variant="outline"
                loading={syncLoading}
                disabled={!canSyncSources}
                title={
                  canSyncSources
                    ? "Sync connected GitHub, Jira, Google Tasks, and MCP sources"
                    : "Connect a source in Integrations first to sync tasks"
                }
                onClick={onSyncSources}
                data-agent-action="mochi-sync-sources"
                className="w-full justify-start"
              >
                <RefreshCw className="h-3.5 w-3.5 text-[var(--accent-blue)]" aria-hidden="true" />
                <span>
                  {syncLoading ? "Syncing…" : canSyncSources ? "Sync sources" : "No sources yet"}
                </span>
              </MarbleButton>
            )}

            {onDraftStandup && (
              <MarbleButton
                size="sm"
                variant="outline"
                loading={standupLoading}
                onClick={onDraftStandup}
                data-agent-action="mochi-draft-standup"
                className="w-full justify-start"
              >
                <FileText className="h-3.5 w-3.5 text-[var(--accent-brand)]" aria-hidden="true" />
                <span>{standupLoading ? "Drafting…" : "Draft standup"}</span>
              </MarbleButton>
            )}

            <MarbleButton
              size="sm"
              variant="outline"
              onClick={onShowFinishEarly}
              data-agent-action="mochi-finish-early"
              className="w-full justify-start"
            >
              <Target className="h-3.5 w-3.5 text-[var(--accent-brand)]" aria-hidden="true" />
              <span>Finish early?</span>
            </MarbleButton>

            <MarbleButton
              size="sm"
              variant="outline"
              onClick={() => onBreathingOpenChange(!breathingOpen)}
              data-agent-action="mochi-stress-breathe"
              className="w-full justify-start"
            >
              <Wind className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
              <span>{breathingOpen ? "Hide breath" : "Stress check"}</span>
            </MarbleButton>

            <MarbleButton
              size="sm"
              variant="blue"
              loading={aiLoading}
              onClick={onAskAi}
              data-agent-action="mochi-ask-ai"
              className="col-span-2 w-full"
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {aiLoading ? "Mochi is checking your work…" : "Ask Mochi AI for coaching"}
              </span>
            </MarbleButton>
          </div>

          {/* On-demand AI Coaching Output */}
          {(aiAdvice || aiError) && (
            <div className="rounded-[10px] border border-[var(--accent-brand)]/25 bg-[var(--accent-brand-soft)] p-2.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-brand-text)]">
                  Mochi AI Coach
                </span>
                {aiAdvice && (
                  <span className="text-[11px] text-[var(--text-muted)] truncate max-w-[150px]">
                    {aiAdvice.provider}
                  </span>
                )}
              </div>
              {aiError ? (
                <p className="text-xs text-red-600 dark:text-red-400 leading-relaxed">{aiError}</p>
              ) : (
                <p className="text-xs text-[var(--text-primary)] leading-relaxed whitespace-pre-line">
                  {aiAdvice?.text.replace(/\*\*(.*?)\*\*/g, "$1")}
                </p>
              )}
            </div>
          )}

          {/* Position Presets & Drag Hint */}
          <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]">
                <MapPin className="h-3 w-3 text-[var(--accent-brand)]" aria-hidden="true" />
                <span>Position</span>
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">Drag Mochi anywhere</span>
            </div>
            <div className="grid grid-cols-4 gap-1">
              {MOCHI_POSITION_PRESETS.map((preset) => {
                const active = isPresetActive(prefs.position, preset.position);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    data-agent-action={`mochi-pos-${preset.id}`}
                    onClick={() => onSelectPositionPreset(preset.position, preset.roaming)}
                    className={`h-7 rounded-[7px] px-1.5 text-[11px] font-medium border transition-colors cursor-pointer truncate ${
                      active
                        ? "bg-[var(--accent-brand-soft)] border-[var(--accent-brand)]/30 text-[var(--accent-brand-text)] font-semibold"
                        : "bg-[var(--surface-card)] border-[var(--border-default)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Preferences Footer */}
          <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-pressed={prefs.roaming && prefs.position.mode === "floor"}
                onClick={onToggleRoaming}
                className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-[11px] font-medium border transition-colors cursor-pointer ${
                  prefs.roaming && prefs.position.mode === "floor"
                    ? "bg-[var(--accent-brand-soft)] border-[var(--accent-brand)]/25 text-[var(--accent-brand-text)]"
                    : "bg-[var(--surface-subtle)] border-[var(--border-default)] text-[var(--text-secondary)]"
                }`}
              >
                <Footprints className="h-3 w-3" aria-hidden="true" />
                <span>
                  {prefs.roaming && prefs.position.mode === "floor" ? "Walking" : "Perched"}
                </span>
              </button>

              <button
                type="button"
                aria-pressed={prefs.cadence === "active"}
                onClick={onToggleCadence}
                className={`inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-[11px] font-medium border transition-colors cursor-pointer ${
                  prefs.cadence === "active"
                    ? "bg-[var(--surface-subtle)] border-[var(--border-default)] text-[var(--text-primary)]"
                    : "bg-[var(--surface-muted)] border-[var(--border-default)] text-[var(--text-muted)]"
                }`}
              >
                {prefs.cadence === "active" ? (
                  <BellRing className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <BellOff className="h-3 w-3" aria-hidden="true" />
                )}
                <span>{prefs.cadence === "active" ? "Active tips" : "Quiet"}</span>
              </button>

              {isFestiveSeason && onToggleSantaHat && (
                <button
                  type="button"
                  aria-pressed={santaHat}
                  onClick={onToggleSantaHat}
                  title="Toggle Christmas week Santa cap"
                  className={`inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium border transition-colors cursor-pointer ${
                    santaHat
                      ? "bg-rose-500/12 border-rose-500/30 text-rose-700 dark:text-rose-300"
                      : "bg-[var(--surface-subtle)] border-[var(--border-default)] text-[var(--text-muted)]"
                  }`}
                >
                  <Snowflake className="h-3 w-3" aria-hidden="true" />
                  <span>Santa</span>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onSleep}
              aria-label="Put Mochi to sleep"
              className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <Moon className="h-3 w-3" aria-hidden="true" />
              <span>Nap</span>
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
