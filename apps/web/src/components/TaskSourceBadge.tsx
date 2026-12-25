import type {
  IntegrationProvider,
  MergedTaskSource,
  TaskLinkRelation,
  TaskPriority,
} from "@trackerdo/api-contract";
import { CalendarClock, Flag, GitPullRequest } from "lucide-react";
import { formatShortExternalId, parseGitHubPrMeta } from "../lib/github-pr.js";
import { AlexaGlyph } from "./AlexaDrawerContent.js";
import { ProviderGlyph } from "./IntegrationControls.js";

export type TaskSourceKind =
  | "personal"
  | "alexa"
  | "jira"
  | "github_pr"
  | "github_issue"
  | "gtasks"
  | "mcp"
  | "devin"
  | "slack";

export interface TaskSourceDescriptor {
  kind: TaskSourceKind;
  provider: IntegrationProvider;
  label: string;
  shortLabel: string;
  tileClass: string;
  accentBarClass: string;
  pillClass: string;
}

export interface TaskSourceInput {
  provider: IntegrationProvider;
  externalId: string;
  status?: string;
  mcpServerName?: string | null;
  metadataJson?: string | null;
}

function parseCustomTaskMeta(
  metadataJson: string | null | undefined,
  externalId: string,
): "alexa" | "personal" | null {
  if (metadataJson) {
    try {
      const parsed = JSON.parse(metadataJson) as { kind?: string; source?: string };
      if (parsed?.source === "alexa") return "alexa";
      if (parsed?.kind === "personal") return "personal";
    } catch {
      // ignore malformed metadata
    }
  }
  if (/^TASK-[A-Z0-9]{6}$/i.test(externalId.trim())) {
    return "personal";
  }
  return null;
}

export function getTaskSourceDescriptor(task: TaskSourceInput): TaskSourceDescriptor {
  const customKind = parseCustomTaskMeta(task.metadataJson, task.externalId);
  if (customKind === "alexa") {
    return {
      kind: "alexa",
      provider: task.provider,
      label: "Alexa Voice",
      shortLabel: "Alexa",
      tileClass: "bg-sky-500/14 text-sky-600 dark:text-sky-300",
      accentBarClass: "bg-sky-500",
      pillClass: "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    };
  }
  if (customKind === "personal") {
    return {
      kind: "personal",
      provider: task.provider,
      label: "Personal",
      shortLabel: "Personal",
      tileClass: "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300",
      accentBarClass: "bg-emerald-500",
      pillClass: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    };
  }

  if (task.provider === "github") {
    const isPr = Boolean(
      parseGitHubPrMeta({
        provider: task.provider,
        externalId: task.externalId,
        status: task.status ?? "open",
        metadataJson: task.metadataJson ?? null,
      }),
    );
    if (isPr) {
      return {
        kind: "github_pr",
        provider: "github",
        label: "GitHub PR",
        shortLabel: "PR",
        tileClass: "bg-violet-500/14 text-violet-700 dark:text-violet-300",
        accentBarClass: "bg-violet-500",
        pillClass: "border-violet-500/25 bg-violet-500/10 text-violet-700 dark:text-violet-300",
      };
    }
    return {
      kind: "github_issue",
      provider: "github",
      label: "GitHub",
      shortLabel: "GitHub",
      tileClass: "bg-[var(--surface-muted)] text-[var(--text-primary)]",
      accentBarClass: "bg-[var(--text-primary)]",
      pillClass:
        "border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--text-primary)]",
    };
  }

  if (task.provider === "jira") {
    return {
      kind: "jira",
      provider: "jira",
      label: "Jira",
      shortLabel: "Jira",
      tileClass: "bg-sky-500/14 text-sky-700 dark:text-sky-300",
      accentBarClass: "bg-sky-500",
      pillClass: "border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300",
    };
  }

  if (task.provider === "gtasks") {
    return {
      kind: "gtasks",
      provider: "gtasks",
      label: "Google Tasks",
      shortLabel: "GTasks",
      tileClass: "bg-amber-500/14 text-amber-800 dark:text-amber-300",
      accentBarClass: "bg-amber-500",
      pillClass: "border-amber-500/25 bg-amber-500/10 text-amber-800 dark:text-amber-300",
    };
  }

  if (task.provider === "mcp") {
    const serverName = task.mcpServerName?.trim();
    return {
      kind: "mcp",
      provider: "mcp",
      label: serverName || "Custom MCP",
      shortLabel: serverName
        ? serverName.length > 14
          ? `${serverName.slice(0, 13)}…`
          : serverName
        : "MCP",
      tileClass: "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]",
      accentBarClass: "bg-[var(--accent-brand)]",
      pillClass:
        "border-[var(--accent-brand)]/25 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]",
    };
  }

  if (task.provider === "slack") {
    return {
      kind: "slack",
      provider: "slack",
      label: "Slack",
      shortLabel: "Slack",
      tileClass: "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300",
      accentBarClass: "bg-emerald-500",
      pillClass: "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
    };
  }

  return {
    kind: "devin",
    provider: "devin",
    label: "Devin",
    shortLabel: "Devin",
    tileClass: "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]",
    accentBarClass: "bg-[var(--accent-brand)]",
    pillClass:
      "border-[var(--accent-brand)]/25 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]",
  };
}

export function PersonalTaskGlyph({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" vectorEffect="non-scaling-stroke" />
      <path d="m8.5 12.25 2.4 2.4 4.8-5.1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function TaskSourceGlyph({
  kind,
  provider,
  className = "size-3.5",
}: {
  kind: TaskSourceKind;
  provider: IntegrationProvider;
  className?: string;
}) {
  if (kind === "alexa") {
    return <AlexaGlyph className={className} />;
  }
  if (kind === "personal") {
    return <PersonalTaskGlyph className={className} />;
  }
  if (kind === "github_pr") {
    return (
      <GitPullRequest
        className={className}
        strokeWidth={2}
        absoluteStrokeWidth
        aria-hidden="true"
      />
    );
  }
  return <ProviderGlyph provider={provider} className={className} />;
}

/**
 * Compact connector logo square with forced-colors-safe shadow ring ($better-ui).
 */
export function TaskSourceLogoTile({
  task,
  size = "sm",
  className = "",
}: {
  task: TaskSourceInput;
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const desc = getTaskSourceDescriptor(task);
  const box =
    size === "xs"
      ? "size-5 rounded-[5px]"
      : size === "sm"
        ? "size-6 rounded-[6px]"
        : "size-7 rounded-[7px]";
  const glyph = size === "xs" ? "size-3" : size === "sm" ? "size-3.5" : "size-4";

  return (
    <span
      role="img"
      title={`Source: ${desc.label}`}
      aria-label={desc.label}
      className={`inline-flex shrink-0 items-center justify-center border border-transparent shadow-[var(--shadow-border)] ${box} ${desc.tileClass} ${className}`}
    >
      <TaskSourceGlyph kind={desc.kind} provider={desc.provider} className={glyph} />
    </span>
  );
}

/**
 * Full source identity cluster for task cards & drawer headers:
 * Primary connector logo tile + stacked merged source logos (if merged) + source label / short ID.
 */
export function TaskSourceIdentity({
  task,
  mergedSources,
  size = "sm",
  showSourceName = false,
}: {
  task: TaskSourceInput;
  mergedSources?: readonly MergedTaskSource[] | null;
  size?: "sm" | "md";
  showSourceName?: boolean;
}) {
  const desc = getTaskSourceDescriptor(task);
  const shortId = formatShortExternalId(task.externalId);
  const extras = mergedSources ?? [];

  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <div className="flex items-center shrink-0">
        <TaskSourceLogoTile task={task} size={size} />
        {extras.length > 0 && (
          <div
            className="flex items-center -space-x-1.5 ml-1"
            title={`Merged sources: ${extras.map((m) => `${m.provider.toUpperCase()} ${formatShortExternalId(m.externalId)}`).join(", ")}`}
          >
            {extras.slice(0, 3).map((src) => {
              const srcDesc = getTaskSourceDescriptor({
                provider: src.provider,
                externalId: src.externalId,
                status: src.status ?? undefined,
                mcpServerName: src.mcpServerName ?? null,
              });
              return (
                <span
                  key={`${src.provider}:${src.externalId}`}
                  className={`inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] ring-2 ring-[var(--surface-card)] border border-transparent shadow-[var(--shadow-border)] ${srcDesc.tileClass}`}
                >
                  <TaskSourceGlyph
                    kind={srcDesc.kind}
                    provider={srcDesc.provider}
                    className="size-3"
                  />
                </span>
              );
            })}
            {extras.length > 3 && (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] ring-2 ring-[var(--surface-card)] bg-[var(--surface-muted)] px-1 font-mono text-[11px] font-bold text-[var(--text-secondary)]">
                +{extras.length - 3}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1.5 min-w-0">
        {showSourceName && (
          <span
            className={`inline-flex shrink-0 items-center rounded-full border ps-2 pe-2 py-0.5 text-[11px] font-semibold tracking-tight ${desc.pillClass}`}
          >
            {desc.shortLabel}
          </span>
        )}
        <span
          className="font-mono text-[11px] font-semibold text-[var(--text-secondary)] truncate"
          title={`${desc.label} · ${task.externalId}`}
        >
          {shortId}
        </span>
        {!showSourceName && desc.kind === "mcp" && task.mcpServerName && (
          <span className="hidden sm:inline-flex shrink-0 items-center rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] truncate max-w-[96px]">
            {task.mcpServerName}
          </span>
        )}
      </div>
    </div>
  );
}

export const PRIORITY_OPTIONS: {
  value: TaskPriority;
  label: string;
  pillClass: string;
}[] = [
  {
    value: "urgent",
    label: "Urgent",
    pillClass: "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300",
  },
  {
    value: "high",
    label: "High",
    pillClass: "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-300",
  },
  {
    value: "medium",
    label: "Medium",
    pillClass:
      "border-[var(--accent-blue)]/30 bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]",
  },
  {
    value: "low",
    label: "Low",
    pillClass:
      "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]",
  },
];

export function TaskPriorityBadge({ priority }: { priority: TaskPriority | null | undefined }) {
  if (!priority) return null;
  const opt = PRIORITY_OPTIONS.find((p) => p.value === priority);
  if (!opt) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border ps-1.5 pe-2 py-0.5 font-mono text-[11px] font-semibold ${opt.pillClass}`}
    >
      <Flag className="size-2.5 shrink-0" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
      {opt.label}
    </span>
  );
}

export function TaskDueDateBadge({
  dueDate,
  todayIso,
  isDone = false,
}: {
  dueDate: string | null | undefined;
  todayIso: string;
  isDone?: boolean;
}) {
  if (!dueDate) return null;
  const isOverdue = !isDone && dueDate < todayIso;
  const isToday = !isDone && dueDate === todayIso;
  const formatted = (() => {
    const d = new Date(`${dueDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return dueDate;
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  })();

  return (
    <span
      title={`Due ${dueDate}`}
      className={`inline-flex items-center gap-1 rounded-full border ps-1.5 pe-2 py-0.5 font-mono text-[11px] font-medium ${
        isOverdue
          ? "border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300"
          : isToday
            ? "border-amber-500/35 bg-amber-500/12 text-amber-800 dark:text-amber-300"
            : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-muted)]"
      }`}
    >
      <CalendarClock
        className="size-2.5 shrink-0"
        strokeWidth={2}
        absoluteStrokeWidth
        aria-hidden="true"
      />
      Due {formatted}
    </span>
  );
}

export const TASK_LINK_RELATIONS: {
  value: TaskLinkRelation;
  label: string;
  badgeClass: string;
}[] = [
  {
    value: "relates_to",
    label: "Relates to",
    badgeClass:
      "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]",
  },
  {
    value: "blocks",
    label: "Blocks",
    badgeClass: "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300",
  },
  {
    value: "blocked_by",
    label: "Blocked by",
    badgeClass: "border-amber-500/30 bg-amber-500/12 text-amber-800 dark:text-amber-300",
  },
  {
    value: "duplicates",
    label: "Duplicates",
    badgeClass:
      "border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]",
  },
  {
    value: "parent_of",
    label: "Parent of",
    badgeClass:
      "border-[var(--accent-blue)]/30 bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]",
  },
  {
    value: "child_of",
    label: "Subtask of",
    badgeClass: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
];

export function formatTaskLinkRelation(relation: TaskLinkRelation): {
  label: string;
  badgeClass: string;
} {
  return (
    TASK_LINK_RELATIONS.find((r) => r.value === relation) ?? {
      label: "Relates to",
      badgeClass:
        "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]",
    }
  );
}
