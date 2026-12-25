import { Columns2, Maximize2, PanelRight, PanelRightOpen } from "lucide-react";
import { useCallback, useState } from "react";

export type WorkspaceSheetMode = "side" | "center" | "full";
export type AgentsWorkspaceMode = WorkspaceSheetMode | "docked";

const STORAGE_PREFIX = "trackerdo.workspaceSheetMode.";

function isValidMode(value: unknown, allowDocked: boolean): boolean {
  if (value === "side" || value === "center" || value === "full") return true;
  return allowDocked && value === "docked";
}

function readStoredMode<T extends string>(
  storageKey: string,
  fallback: T,
  allowDocked: boolean,
): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${storageKey}`);
    if (raw && isValidMode(raw, allowDocked)) {
      return raw as T;
    }
  } catch {
    // Ignore restricted storage environments.
  }
  return fallback;
}

export function useWorkspaceSheetMode(
  storageKey = "default",
  defaultMode: WorkspaceSheetMode = "center",
): [WorkspaceSheetMode, (next: WorkspaceSheetMode) => void] {
  const [mode, setModeState] = useState<WorkspaceSheetMode>(() =>
    readStoredMode(storageKey, defaultMode, false),
  );

  const setMode = useCallback(
    (next: WorkspaceSheetMode) => {
      setModeState(next);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(`${STORAGE_PREFIX}${storageKey}`, next);
        } catch {
          // Ignore storage quota / private mode failures.
        }
      }
    },
    [storageKey],
  );

  return [mode, setMode];
}

export function useAgentsWorkspaceMode(
  storageKey = "agents-chat",
  defaultMode: AgentsWorkspaceMode = "docked",
): [AgentsWorkspaceMode, (next: AgentsWorkspaceMode) => void] {
  const [mode, setModeState] = useState<AgentsWorkspaceMode>(() =>
    readStoredMode(storageKey, defaultMode, true),
  );

  const setMode = useCallback(
    (next: AgentsWorkspaceMode) => {
      setModeState(next);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(`${STORAGE_PREFIX}${storageKey}`, next);
        } catch {
          // Ignore storage quota / private mode failures.
        }
      }
    },
    [storageKey],
  );

  return [mode, setMode];
}

/**
 * Outer fixed wrapper classes for custom dialog-backed sheets (e.g. TaskDetailDrawer).
 * Uses a clean non-blurred translucent scrim to avoid full-screen GPU re-blurring on scroll/SSE.
 */
export function getWorkspaceSheetOverlayClass(mode: WorkspaceSheetMode): string {
  switch (mode) {
    case "side":
      return "fixed inset-0 z-50 flex justify-end items-stretch";
    case "full":
      return "fixed inset-0 z-50 flex items-stretch justify-stretch p-0";
    case "center":
      return "fixed inset-0 z-50 flex justify-end sm:justify-center sm:items-center sm:p-5 lg:p-6";
  }
}

/**
 * Surface container classes for custom dialog-backed sheets.
 * Sets `@container/sheet` so internal grids flip between 1-col and 2-col by container width,
 * plus `[contain:layout_style]` and `overscroll-contain` for smooth 60fps independent scrolling.
 */
export function getWorkspaceSheetSurfaceClass(mode: WorkspaceSheetMode): string {
  const shared =
    "relative z-10 flex min-w-0 flex-col bg-[var(--surface-canvas)] text-[var(--text-body)] overscroll-contain @container/sheet [contain:layout_style]";
  switch (mode) {
    case "side":
      return `${shared} h-dvh w-full sm:w-1/2 sm:min-w-[540px] lg:min-w-[680px] sm:border-s border-[var(--border-strong)] pt-[env(safe-area-inset-top)] shadow-[-16px_0_48px_rgba(9,12,29,0.22)] dark:shadow-[-16px_0_52px_rgba(0,0,0,0.58)]`;
    case "full":
      return `${shared} h-dvh w-full rounded-none border-0 pt-[env(safe-area-inset-top)] sm:pt-0`;
    case "center":
      return `${shared} h-dvh w-full sm:h-[min(90dvh,940px)] sm:w-[min(1340px,calc(100%-40px))] sm:rounded-[16px] sm:overflow-hidden border border-transparent pt-[env(safe-area-inset-top)] sm:pt-0 shadow-[var(--shadow-border),0_24px_64px_-16px_rgba(9,12,29,0.34)] dark:shadow-[var(--shadow-border),0_28px_72px_-16px_rgba(0,0,0,0.68)]`;
  }
}

/**
 * Surface container classes for `@ui-sdk/react/drawer` `<DrawerContent />`.
 * Uses `sm:inset-0 sm:m-auto` (zero transform dependency) so drawer slide transforms
 * never collide with centering, and avoids `100vw` so scrollbars never cause overflow.
 */
export function getWorkspaceDrawerContentClass(mode: WorkspaceSheetMode): string {
  const shared =
    "z-50 flex min-w-0 flex-col bg-[var(--surface-canvas)] text-[var(--text-body)] overscroll-contain @container/sheet [contain:layout_style] outline-none";
  switch (mode) {
    case "side":
      return `${shared} fixed inset-y-0 end-0 m-0 h-dvh w-full sm:w-1/2 sm:min-w-[540px] lg:min-w-[680px] border-s border-[var(--border-default)] shadow-[-16px_0_48px_rgba(9,12,29,0.22)] dark:shadow-[-16px_0_52px_rgba(0,0,0,0.58)]`;
    case "full":
      return `${shared} fixed inset-0 m-0 h-dvh w-full rounded-none border-0`;
    case "center":
      return `${shared} fixed inset-0 sm:m-auto h-dvh w-full sm:h-[min(90dvh,940px)] sm:w-[min(1340px,calc(100%-48px))] sm:rounded-[16px] sm:overflow-hidden border border-transparent shadow-[var(--shadow-border),0_24px_64px_-16px_rgba(9,12,29,0.34)] dark:shadow-[var(--shadow-border),0_28px_72px_-16px_rgba(0,0,0,0.68)]`;
  }
}

export interface WorkspaceSheetModeToggleProps {
  mode: AgentsWorkspaceMode;
  onModeChange: (next: AgentsWorkspaceMode) => void;
  showDockedOption?: boolean;
  className?: string;
}

export function WorkspaceSheetModeToggle({
  mode,
  onModeChange,
  showDockedOption = false,
  className = "",
}: WorkspaceSheetModeToggleProps) {
  const options: Array<{
    id: AgentsWorkspaceMode;
    label: string;
    title: string;
    icon: typeof PanelRight;
    desktopOnly?: boolean;
  }> = [
    ...(showDockedOption
      ? [
          {
            id: "docked" as const,
            label: "Dock",
            title: "Dock beside page (no backdrop)",
            icon: PanelRightOpen,
            desktopOnly: true,
          },
        ]
      : []),
    {
      id: "side",
      label: "Side",
      title: "Side peek drawer",
      icon: PanelRight,
    },
    {
      id: "center",
      label: "Wide",
      title: "Wide 2-column center workspace",
      icon: Columns2,
    },
    {
      id: "full",
      label: "Full",
      title: "Full desktop workspace",
      icon: Maximize2,
    },
  ];

  return (
    <fieldset
      aria-label="Workspace layout mode"
      className={`hidden sm:inline-flex items-center gap-0.5 rounded-[9px] bg-[var(--surface-muted)] p-0.5 border-0 m-0 shrink-0 ${className}`}
    >
      {options.map((opt) => {
        const Icon = opt.icon;
        const active = mode === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            aria-pressed={active}
            aria-label={opt.title}
            title={opt.title}
            data-agent-action={`sheet-mode-${opt.id}`}
            onClick={() => onModeChange(opt.id)}
            className={`${
              opt.desktopOnly ? "hidden split-pane:inline-flex" : "inline-flex"
            } h-7 min-w-7 items-center justify-center gap-1 rounded-[7px] border border-transparent px-1.5 @[680px]/sheet:px-2 text-[11px] font-semibold transition-[background-color,color,box-shadow] duration-150 ease-out cursor-pointer [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] ${
              active
                ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Icon
              className={`h-3.5 w-3.5 shrink-0 ${opt.id === "side" ? "rtl:-scale-x-100" : ""}`}
              strokeWidth={2}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            <span className="hidden @[680px]/sheet:inline">{opt.label}</span>
          </button>
        );
      })}
    </fieldset>
  );
}
