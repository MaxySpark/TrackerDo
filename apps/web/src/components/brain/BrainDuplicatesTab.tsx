import type { SimilarTaskPairSuggestion, TaskLinkRelation } from "@trackerdo/api-contract";
import { EmptyStateCard, MarbleButton, MarbleCard } from "@trackerdo/ui";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { ArrowRight, ArrowUpRight, CheckCircle2, GitMerge, Link2 } from "lucide-react";
import { useMemo, useState } from "react";
import { formatShortExternalId } from "../../lib/github-pr.js";
import { TaskSourceLogoTile } from "../TaskSourceBadge.js";

interface DuplicateCluster {
  id: string;
  topScore: number;
  taskCount: number;
  pairs: SimilarTaskPairSuggestion[];
}

function buildDuplicateClusters(pairs: readonly SimilarTaskPairSuggestion[]): DuplicateCluster[] {
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const p = parent.get(id);
    if (!p || p === id) {
      parent.set(id, id);
      return id;
    }
    const root = find(p);
    parent.set(id, root);
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  for (const pair of pairs) {
    union(pair.primary.id, pair.secondary.id);
  }

  const grouped = new Map<string, SimilarTaskPairSuggestion[]>();
  for (const pair of pairs) {
    const root = find(pair.primary.id);
    const list = grouped.get(root) ?? [];
    list.push(pair);
    grouped.set(root, list);
  }

  const clusters: DuplicateCluster[] = [];
  for (const [root, clusterPairs] of grouped.entries()) {
    const taskIds = new Set<string>();
    let topScore = 0;
    for (const p of clusterPairs) {
      taskIds.add(p.primary.id);
      taskIds.add(p.secondary.id);
      if (p.score > topScore) topScore = p.score;
    }
    clusters.push({
      id: root,
      topScore,
      taskCount: taskIds.size,
      pairs: clusterPairs.sort((a, b) => b.score - a.score),
    });
  }

  return clusters.sort((a, b) => b.topScore - a.topScore || b.taskCount - a.taskCount);
}

interface BrainDuplicatesTabProps {
  pairs: readonly SimilarTaskPairSuggestion[];
  isLoading: boolean;
  isLinkingPair: (taskId: string, targetTaskId: string) => boolean;
  isMergingPair: (targetTaskId: string, sourceTaskId: string) => boolean;
  anyLinkPending: boolean;
  anyMergePending: boolean;
  onLink: (opts: { taskId: string; targetTaskId: string; relation: TaskLinkRelation }) => void;
  onMerge: (opts: { targetTaskId: string; sourceTaskId: string }) => void;
  onOpenTask: (taskId: string) => void;
  onOpenBoard: () => void;
}

export function BrainDuplicatesTab({
  pairs,
  isLoading,
  isLinkingPair,
  isMergingPair,
  anyLinkPending,
  anyMergePending,
  onLink,
  onMerge,
  onOpenTask,
  onOpenBoard,
}: BrainDuplicatesTabProps) {
  const [confirmMerge, setConfirmMerge] = useState<SimilarTaskPairSuggestion | null>(null);
  const clusters = useMemo(() => buildDuplicateClusters(pairs), [pairs]);

  if (isLoading) {
    return (
      <MarbleCard variant="white" padding="md" className="space-y-3">
        <div className="h-4 w-48 rounded bg-[var(--surface-muted)] animate-pulse" />
        <div className="h-20 w-full rounded-[10px] bg-[var(--surface-subtle)] animate-pulse" />
        <div className="h-20 w-full rounded-[10px] bg-[var(--surface-subtle)] animate-pulse" />
      </MarbleCard>
    );
  }

  if (pairs.length === 0) {
    return (
      <EmptyStateCard
        icon={
          <CheckCircle2
            className="h-5 w-5 text-emerald-600 dark:text-emerald-400"
            aria-hidden="true"
          />
        }
        eyebrow="Task hygiene"
        title="No duplicate tasks detected"
        description="Your synced tasks look clean. New overlaps across Jira, GitHub, Google Tasks, and meeting items will appear here."
        primaryAction={
          <MarbleButton variant="outline" size="sm" onClick={onOpenBoard}>
            <span>Open task board</span>
            <ArrowUpRight
              className="size-3.5 rtl:-scale-x-100"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </MarbleButton>
        }
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-[var(--text-primary)]">Possible duplicates</h2>
        <MarbleButton variant="outline" size="sm" onClick={onOpenBoard}>
          <span>Open task board</span>
          <ArrowUpRight
            className="size-3.5 rtl:-scale-x-100"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </MarbleButton>
      </div>

      <div className="space-y-3">
        {clusters.map((cluster) => (
          <MarbleCard key={cluster.id} variant="white" padding="md" className="space-y-3">
            {cluster.pairs.length > 1 && (
              <div className="flex items-center justify-between gap-2 pb-1 border-b border-[var(--border-subtle)]">
                <span className="text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                  {cluster.taskCount} overlapping tasks in this group
                </span>
                <span className="rounded-full bg-[var(--accent-brand-soft)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)] tabular-nums">
                  Up to {Math.round(cluster.topScore * 100)}% match
                </span>
              </div>
            )}

            <div className="divide-y divide-[var(--border-subtle)]">
              {cluster.pairs.map((pair) => {
                const primaryId = formatShortExternalId(pair.primary.externalId);
                const secondaryId = formatShortExternalId(pair.secondary.externalId);
                return (
                  <div
                    key={`${pair.primary.id}:${pair.secondary.id}`}
                    className="py-3 first:pt-0 last:pb-0 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start sm:items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenTask(pair.primary.id)}
                          title={`${primaryId} — ${pair.primary.title}`}
                          className="flex items-start gap-2 min-w-0 rounded-[8px] border border-transparent bg-[var(--surface-subtle)] px-2.5 py-2 text-start hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color] duration-150 cursor-pointer"
                        >
                          <span className="mt-0.5 shrink-0">
                            <TaskSourceLogoTile task={pair.primary} size="xs" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block font-mono text-[11px] text-[var(--text-muted)]">
                              {primaryId}
                            </span>
                            <span className="block text-xs font-semibold text-[var(--text-primary)] leading-snug line-clamp-2">
                              {pair.primary.title}
                            </span>
                          </span>
                        </button>

                        <ArrowRight
                          className="hidden sm:block size-3.5 shrink-0 text-[var(--text-muted)] rtl:-scale-x-100"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />

                        <button
                          type="button"
                          onClick={() => onOpenTask(pair.secondary.id)}
                          title={`${secondaryId} — ${pair.secondary.title}`}
                          className="flex items-start gap-2 min-w-0 rounded-[8px] border border-transparent bg-[var(--surface-subtle)] px-2.5 py-2 text-start hover:bg-[var(--surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-[background-color] duration-150 cursor-pointer"
                        >
                          <span className="mt-0.5 shrink-0">
                            <TaskSourceLogoTile task={pair.secondary} size="xs" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block font-mono text-[11px] text-[var(--text-muted)]">
                              {secondaryId}
                            </span>
                            <span className="block text-xs font-semibold text-[var(--text-primary)] leading-snug line-clamp-2">
                              {pair.secondary.title}
                            </span>
                          </span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                        <span className="rounded-full bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)] tabular-nums">
                          {Math.round(pair.score * 100)}% match
                        </span>
                        <span className="leading-snug">{pair.reason}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <MarbleButton
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={isLinkingPair(pair.primary.id, pair.secondary.id)}
                        disabled={anyLinkPending}
                        onClick={() =>
                          onLink({
                            taskId: pair.primary.id,
                            targetTaskId: pair.secondary.id,
                            relation: pair.suggestedRelation,
                          })
                        }
                      >
                        <Link2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <span>Link</span>
                      </MarbleButton>
                      <MarbleButton
                        type="button"
                        variant="outline"
                        size="sm"
                        loading={isMergingPair(pair.primary.id, pair.secondary.id)}
                        disabled={anyMergePending}
                        onClick={() => setConfirmMerge(pair)}
                      >
                        <GitMerge className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        <span>Merge</span>
                      </MarbleButton>
                    </div>
                  </div>
                );
              })}
            </div>
          </MarbleCard>
        ))}
      </div>

      <AlertDialog
        open={Boolean(confirmMerge)}
        onOpenChange={(open) => {
          if (!open) setConfirmMerge(null);
        }}
      >
        <AlertDialogBackdrop className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
        <AlertDialogContent className="fixed left-1/2 top-1/2 z-50 w-[min(480px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 rounded-[14px] border border-transparent bg-[var(--surface-card)] p-5 text-[var(--text-body)] shadow-[var(--shadow-border),0_22px_54px_-12px_rgba(9,12,29,0.34)] outline-none transition-[opacity,transform] duration-150 data-starting-style:scale-[0.98] data-starting-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0 motion-reduce:transition-none">
          {confirmMerge && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <AlertDialogTitle className="text-base font-bold text-[var(--text-primary)]">
                  Merge duplicate tasks
                </AlertDialogTitle>
                <AlertDialogDescription className="text-sm text-[var(--text-secondary)] leading-relaxed">
                  Comments, links, and source references from the duplicate task will move into the
                  primary task, and the duplicate will be archived. This cannot be undone.
                </AlertDialogDescription>
              </div>

              <div className="rounded-[10px] bg-[var(--surface-subtle)] p-3 space-y-2 text-xs">
                <div>
                  <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                    Keep primary task
                  </span>
                  <div className="font-semibold text-[var(--text-primary)] mt-0.5">
                    <span className="font-mono text-[var(--text-secondary)] me-1.5">
                      {formatShortExternalId(confirmMerge.primary.externalId)}
                    </span>
                    {confirmMerge.primary.title}
                  </div>
                </div>
                <div className="border-t border-[var(--border-subtle)] pt-2">
                  <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                    Archive duplicate task
                  </span>
                  <div className="font-semibold text-[var(--text-primary)] mt-0.5">
                    <span className="font-mono text-[var(--text-secondary)] me-1.5">
                      {formatShortExternalId(confirmMerge.secondary.externalId)}
                    </span>
                    {confirmMerge.secondary.title}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <AlertDialogClose
                  onClick={() => setConfirmMerge(null)}
                  className="inline-flex h-9 items-center justify-center rounded-[8px] bg-[var(--surface-card)] px-4 text-xs font-semibold text-[var(--text-primary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] cursor-pointer transition-[background-color] duration-150"
                >
                  Cancel
                </AlertDialogClose>
                <AlertDialogClose
                  value="confirm"
                  onClick={() => {
                    const target = confirmMerge;
                    setConfirmMerge(null);
                    onMerge({
                      targetTaskId: target.primary.id,
                      sourceTaskId: target.secondary.id,
                    });
                  }}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-[8px] bg-rose-600 px-4 text-xs font-semibold text-white hover:bg-rose-700 cursor-pointer transition-[background-color] duration-150"
                >
                  <GitMerge className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  <span>Merge tasks</span>
                </AlertDialogClose>
              </div>
            </div>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
