import { useNavigate } from "@tanstack/react-router";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover";
import {
  Bot,
  BrainCircuit,
  CheckSquare,
  FileEdit,
  HelpCircle,
  LayoutDashboard,
  Plug,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";

const GUIDE_PAGES = [
  {
    to: "/",
    label: "Overview",
    hint: "Quick daily notes, hours, and today's pulse",
    icon: LayoutDashboard,
  },
  {
    to: "/worklog",
    label: "Daily Worklog",
    hint: "Rich notes, inline task/PR chips, and tomorrow's private note",
    icon: FileEdit,
  },
  {
    to: "/tasks",
    label: "Tasks",
    hint: "Kanban board for personal tasks and synced GitHub/Jira work",
    icon: CheckSquare,
  },
  {
    to: "/brain",
    label: "AI Brain",
    hint: "Ask across past worklogs, tasks, and draft standups",
    icon: BrainCircuit,
  },
  {
    to: "/agents",
    label: "Agents",
    hint: "Monitor coding agent runs and daily scheduled briefings",
    icon: Bot,
  },
  {
    to: "/integrations",
    label: "Integrations",
    hint: "1-click connect for GitHub, Jira, Google Tasks, and Slack",
    icon: Plug,
  },
] as const;

const SHORTCUTS = [
  { keys: "⌘K / /", label: "Quick search" },
  { keys: "Ctrl+Enter", label: "Save quick log" },
  { keys: "/", label: "Editor slash blocks" },
  { keys: "?", label: "Toggle this guide" },
] as const;

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

export function QuickGuidePopover() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "?") return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      setOpen((prev) => !prev);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Quick guide and shortcuts"
        title="Quick guide (?)"
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent]"
      >
        <HelpCircle className="h-4 w-4" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
      </PopoverTrigger>

      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="z-50 w-[min(360px,calc(100vw-24px))] rounded-[16px] border border-transparent bg-[var(--surface-card)] p-3.5 text-[var(--text-body)] shadow-[var(--shadow-border),0_20px_48px_-12px_rgba(9,12,29,0.28)] outline-none space-y-3 overscroll-contain"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <PopoverTitle className="text-sm font-bold text-[var(--text-primary)] tracking-[-0.015em]">
              Quick Guide
            </PopoverTitle>
            <PopoverDescription className="text-[11px] text-[var(--text-muted)]">
              Where everything lives in TrackerDo
            </PopoverDescription>
          </div>
          <PopoverClose
            aria-label="Close quick guide"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <X className="size-3.5" strokeWidth={2} aria-hidden="true" />
          </PopoverClose>
        </div>

        <div className="space-y-0.5">
          {GUIDE_PAGES.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.to}
                type="button"
                onClick={() => {
                  setOpen(false);
                  void navigate({ to: item.to });
                }}
                className="w-full flex items-start gap-2.5 rounded-[8px] px-2 py-1.5 text-start hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
              >
                <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-[var(--surface-subtle)] text-[var(--accent-brand)]">
                  <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    {item.label}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] leading-snug">
                    {item.hint}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="border-t border-[var(--border-subtle)] pt-2.5 space-y-1.5">
          <div className="mono-label">SHORTCUTS</div>
          <div className="grid grid-cols-2 gap-1.5">
            {SHORTCUTS.map((s) => (
              <div
                key={s.label}
                className="flex items-center justify-between gap-2 rounded-[7px] bg-[var(--surface-subtle)] px-2 py-1 text-[11px]"
              >
                <span className="text-[var(--text-secondary)] truncate">{s.label}</span>
                <kbd className="shrink-0 rounded bg-[var(--surface-card)] border border-[var(--border-default)] px-1.5 py-0.25 font-mono text-[10px] font-semibold text-[var(--text-primary)]">
                  {s.keys}
                </kbd>
              </div>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
