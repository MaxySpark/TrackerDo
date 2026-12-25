import type {
  ExternalTask,
  GitHubCiState,
  GitHubPrState,
  GitHubReviewDecision,
} from "@trackerdo/api-contract";
import type { PrEmbedAttrs } from "@trackerdo/editor";

export interface ParsedGitHubPrMeta {
  kind: "github_pr";
  isPr: true;
  repo: string;
  number: number;
  prState: GitHubPrState;
  headRef: string | null;
  baseRef: string | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  ciState: GitHubCiState;
  reviewDecision: GitHubReviewDecision;
  authorLogin: string | null;
  mergedAt: string | null;
  role: string;
  ticketRefs: string[];
}

export function formatShortExternalId(externalId: string): string {
  const slashIdx = externalId.indexOf("/");
  return slashIdx >= 0 ? externalId.slice(slashIdx + 1) : externalId;
}

export function parseGitHubPrMeta(task: {
  provider: string;
  externalId: string;
  status: string;
  metadataJson: string | null;
}): ParsedGitHubPrMeta | null {
  if (task.provider !== "github" || !task.metadataJson) return null;
  try {
    const parsed = JSON.parse(task.metadataJson) as Partial<ParsedGitHubPrMeta>;
    if (parsed.kind !== "github_pr" && parsed.isPr !== true) return null;
    const fallbackNum = /#(\d+)$/.exec(task.externalId)?.[1];
    const number = parsed.number ?? (fallbackNum ? Number(fallbackNum) : 0);
    const repo = parsed.repo || task.externalId.replace(/#\d+$/, "");
    const prState: GitHubPrState =
      task.status === "merged" ||
      task.status === "closed" ||
      task.status === "draft" ||
      task.status === "open"
        ? task.status
        : parsed.prState === "merged" ||
            parsed.prState === "closed" ||
            parsed.prState === "draft" ||
            parsed.prState === "open"
          ? parsed.prState
          : "open";

    return {
      kind: "github_pr",
      isPr: true,
      repo,
      number,
      prState,
      headRef: typeof parsed.headRef === "string" ? parsed.headRef : null,
      baseRef: typeof parsed.baseRef === "string" ? parsed.baseRef : null,
      additions: typeof parsed.additions === "number" ? parsed.additions : 0,
      deletions: typeof parsed.deletions === "number" ? parsed.deletions : 0,
      changedFiles: typeof parsed.changedFiles === "number" ? parsed.changedFiles : 0,
      ciState:
        parsed.ciState === "passing" || parsed.ciState === "failing" || parsed.ciState === "pending"
          ? parsed.ciState
          : "unknown",
      reviewDecision:
        parsed.reviewDecision === "approved" ||
        parsed.reviewDecision === "changes_requested" ||
        parsed.reviewDecision === "review_required"
          ? parsed.reviewDecision
          : "none",
      authorLogin: typeof parsed.authorLogin === "string" ? parsed.authorLogin : null,
      mergedAt: typeof parsed.mergedAt === "string" ? parsed.mergedAt : null,
      role: typeof parsed.role === "string" ? parsed.role : "authored",
      ticketRefs: Array.isArray(parsed.ticketRefs)
        ? parsed.ticketRefs.filter((r): r is string => typeof r === "string")
        : [],
    };
  } catch {
    return null;
  }
}

export function taskToPrEmbedAttrs(task: ExternalTask): PrEmbedAttrs | null {
  const meta = parseGitHubPrMeta(task);
  if (!meta) return null;
  return {
    repo: meta.repo || "github",
    number: String(meta.number),
    title: task.title,
    state: meta.prState,
    url: task.url ?? undefined,
    additions: meta.additions,
    deletions: meta.deletions,
    ciState: meta.ciState,
    reviewDecision: meta.reviewDecision,
    headRef: meta.headRef ?? undefined,
    taskId: task.id,
  };
}

export function rankSuggestedPrsForTask(
  task: ExternalTask,
  allPrTasks: ExternalTask[],
  alreadyLinkedIds: Set<string>,
): Array<{ pr: ExternalTask; meta: ParsedGitHubPrMeta; score: number }> {
  const taskExtUpper = task.externalId.trim().toUpperCase();
  const taskWords = new Set(
    `${task.title} ${task.externalId}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3),
  );

  const scored: Array<{ pr: ExternalTask; meta: ParsedGitHubPrMeta; score: number }> = [];
  for (const pr of allPrTasks) {
    if (pr.id === task.id || alreadyLinkedIds.has(pr.id)) continue;
    const meta = parseGitHubPrMeta(pr);
    if (!meta) continue;

    let score = 0;
    const hayUpper = `${pr.title} ${meta.headRef ?? ""} ${meta.ticketRefs.join(" ")}`.toUpperCase();
    if (taskExtUpper.length >= 3 && hayUpper.includes(taskExtUpper)) {
      score = 1;
    } else {
      const prWords = `${pr.title} ${(meta.headRef ?? "").replace(/[_/-]+/g, " ")}`
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3);
      let hits = 0;
      for (const w of prWords) {
        if (taskWords.has(w)) hits++;
      }
      if (hits >= 1) {
        score = Math.min(0.85, hits / Math.max(2, Math.min(taskWords.size, 5)));
      }
    }

    if (score >= 0.3) {
      scored.push({ pr, meta, score });
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, 4);
}
