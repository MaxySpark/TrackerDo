import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { Check, ChevronDown, Layers, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { useProjectScope } from "../../lib/project-scope.js";

function BoardScopeMenuContent({ onSelectDone }: { onSelectDone: () => void }) {
  const { scope, setScope, projects, openCreateProjectDrawer, openEditProjectDrawer } =
    useProjectScope();

  const totalTasks = projects.reduce((sum, p) => sum + p.openTaskCount + p.doneTaskCount, 0);

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between px-2 pt-0.5 pb-1">
        <PopoverTitle className="mono-label">Project Board Scope</PopoverTitle>
        <span className="text-[10px] font-mono text-[var(--text-muted)]">
          {projects.length} {projects.length === 1 ? "board" : "boards"}
        </span>
      </div>

      {/* All Boards (Global) */}
      <button
        type="button"
        onClick={() => {
          setScope("all");
          onSelectDone();
        }}
        className={`w-full flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-2 text-xs transition-colors cursor-pointer ${
          scope === "all"
            ? "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] font-semibold"
            : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] font-medium"
        }`}
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <Layers className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate">All Boards (Global)</span>
        </span>
        <span className="inline-flex items-center gap-1.5 shrink-0">
          {totalTasks > 0 && (
            <span className="rounded-full bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-[var(--text-secondary)]">
              {totalTasks}
            </span>
          )}
          {scope === "all" && <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />}
        </span>
      </button>

      {/* Individual Boards */}
      {projects.length > 0 && (
        <div className="pt-1 mt-1 border-t border-[var(--border-subtle)] space-y-0.5 max-h-60 overflow-y-auto overscroll-contain">
          {projects.map((proj) => {
            const active = scope === proj.id;
            const projTotalTasks = proj.openTaskCount + proj.doneTaskCount;
            return (
              <div
                key={proj.id}
                className={`group flex items-center gap-1 rounded-[8px] transition-colors ${
                  active ? "bg-[var(--accent-brand-soft)]" : "hover:bg-[var(--surface-hover)]"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setScope(proj.id);
                    onSelectDone();
                  }}
                  className={`flex-1 min-w-0 flex items-center justify-between gap-2 ps-2.5 pe-1.5 py-2 text-xs text-left cursor-pointer ${
                    active
                      ? "text-[var(--accent-brand-text)] font-semibold"
                      : "text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] font-medium"
                  }`}
                >
                  <span className="inline-flex items-center gap-2 min-w-0">
                    <span
                      className="size-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: proj.color }}
                      aria-hidden="true"
                    />
                    <span className="truncate">{proj.name}</span>
                    {proj.isDefault && (
                      <span className="rounded px-1 py-0.25 text-[9px] font-mono uppercase bg-[var(--surface-muted)] text-[var(--text-muted)] shrink-0">
                        Default
                      </span>
                    )}
                  </span>
                  <span className="inline-flex items-center gap-1 shrink-0">
                    {projTotalTasks > 0 && (
                      <span
                        title={`${proj.openTaskCount} open · ${proj.doneTaskCount} done`}
                        className="rounded-full bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-[var(--text-secondary)]"
                      >
                        {projTotalTasks}
                      </span>
                    )}
                    {active && <Check className="size-3.5" strokeWidth={2} aria-hidden="true" />}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Edit or rename ${proj.name}`}
                  title={`Edit or rename ${proj.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectDone();
                    openEditProjectDrawer(proj);
                  }}
                  className="inline-flex size-7 shrink-0 items-center justify-center rounded-[6px] me-1 text-[var(--text-muted)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <Pencil className="size-3" strokeWidth={1.75} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Create New */}
      <div className="pt-1 mt-1 border-t border-[var(--border-subtle)]">
        <button
          type="button"
          onClick={() => {
            onSelectDone();
            openCreateProjectDrawer();
          }}
          className="w-full flex items-center gap-2 rounded-[8px] px-2.5 py-2 text-xs font-semibold text-[var(--accent-brand-text)] hover:bg-[var(--accent-brand-soft)] transition-colors cursor-pointer"
        >
          <Plus className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
          <span>New Project / Board</span>
        </button>
      </div>
    </div>
  );
}

/**
 * Compact $better-ui Board Scope Switcher positioned right below `Personal | Team`
 * inside the collapsible Sidebar.
 */
export function SidebarBoardSwitcher() {
  const [open, setOpen] = useState(false);
  const { scope, activeProject, scopeLabel, scopeColor, openEditProjectDrawer } = useProjectScope();

  return (
    <div className="flex items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          aria-label={`Project board scope: ${scopeLabel}`}
          data-agent-action="switch-project-board"
          className="flex-1 min-w-0 flex items-center justify-between gap-2 rounded-[9px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] ps-2.5 pe-2 py-2 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            {scope === "all" ? (
              <Layers
                className="size-3.5 shrink-0 text-[var(--accent-brand)]"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            ) : (
              <span
                className="size-2.5 rounded-full shrink-0"
                style={{ backgroundColor: scopeColor }}
                aria-hidden="true"
              />
            )}
            <span className="truncate">{scopeLabel}</span>
          </span>
          <ChevronDown
            className="size-3.5 shrink-0 text-[var(--text-muted)]"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </PopoverTrigger>
        <PopoverContent
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 w-[min(272px,calc(100vw-24px))] rounded-[16px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-2 overscroll-contain origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:translate-y-1 data-ending-style:scale-[0.98] motion-reduce:transition-none"
        >
          <BoardScopeMenuContent onSelectDone={() => setOpen(false)} />
        </PopoverContent>
      </Popover>

      {activeProject && (
        <button
          type="button"
          aria-label={`Edit ${activeProject.name} settings`}
          title={`Rename or configure ${activeProject.name}`}
          onClick={() => openEditProjectDrawer(activeProject)}
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-[9px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
        >
          <Pencil className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/**
 * Always-accessible Top-Bar Scope Pill (for collapsed desktop sidebar & mobile header).
 */
export function TopBarScopePill() {
  const [open, setOpen] = useState(false);
  const { scope, scopeLabel, scopeColor } = useProjectScope();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={`Active project board: ${scopeLabel}`}
        title={`Board scope: ${scopeLabel} (click to switch)`}
        className="inline-flex h-7 max-w-[160px] sm:max-w-[200px] items-center gap-1.5 rounded-full border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] ps-2 pe-2 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer shrink-0"
      >
        {scope === "all" ? (
          <Layers
            className="size-3 shrink-0 text-[var(--accent-brand)]"
            strokeWidth={2}
            aria-hidden="true"
          />
        ) : (
          <span
            className="size-2 rounded-full shrink-0"
            style={{ backgroundColor: scopeColor }}
            aria-hidden="true"
          />
        )}
        <span className="truncate">{scopeLabel}</span>
        <ChevronDown
          className="size-3 shrink-0 text-[var(--text-muted)]"
          strokeWidth={2}
          aria-hidden="true"
        />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={8}
        collisionPadding={12}
        className="z-50 w-[min(280px,calc(100vw-24px))] rounded-[16px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-2 overscroll-contain origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:translate-y-1 data-ending-style:scale-[0.98] motion-reduce:transition-none"
      >
        <BoardScopeMenuContent onSelectDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
