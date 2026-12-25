import type { ExternalTask, MatchCandidate } from "@trackerdo/api-contract";

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "onto",
  "over",
  "your",
  "have",
  "been",
  "were",
  "will",
  "about",
  "after",
  "before",
  "today",
  "worked",
  "task",
  "issue",
  "update",
]);

function tokenize(input: string): string[] {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9#_-]+/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchTasksAgainstWorklog(
  worklogText: string,
  tasks: readonly ExternalTask[],
  excludeTaskIds: readonly string[] = [],
  limit = 6,
): MatchCandidate[] {
  const normalizedText = worklogText.trim();
  if (!normalizedText || tasks.length === 0) return [];

  const excluded = new Set(excludeTaskIds);
  const lowerText = normalizedText.toLowerCase();
  const textTokens = new Set(tokenize(normalizedText));
  const candidates: MatchCandidate[] = [];

  for (const task of tasks) {
    if (excluded.has(task.id)) continue;

    const matchedTerms = new Set<string>();
    let score = 0;

    // 1. Exact external ID match (e.g. ENG-104, MCP-401, owner/repo#142, #142, PR #142)
    const extId = task.externalId.trim();
    if (extId.length >= 2) {
      const hashMatch = /#(\d+)$/.exec(extId);
      const bareNum = hashMatch?.[1] ?? extId.replace(/^#/, "");
      const shortRepoRef = extId.includes("/") ? extId.slice(extId.indexOf("/") + 1) : extId;
      const exactRe = new RegExp(`(^|[^a-z0-9])${escapeRegExp(extId.toLowerCase())}([^a-z0-9]|$)`);
      const shortExactRe =
        shortRepoRef !== extId
          ? new RegExp(`(^|[^a-z0-9])${escapeRegExp(shortRepoRef.toLowerCase())}([^a-z0-9]|$)`)
          : null;
      const prNumRe = /^\d+$/.test(bareNum)
        ? new RegExp(`(#|pr\\s*#?)${escapeRegExp(bareNum)}([^0-9]|$)`)
        : null;

      if (exactRe.test(lowerText) || shortExactRe?.test(lowerText) || prNumRe?.test(lowerText)) {
        score = Math.max(score, 0.96);
        matchedTerms.add(shortRepoRef);
      }
    }

    // 2. Title token overlap
    const titleTokens = tokenize(task.title);
    if (titleTokens.length > 0) {
      let overlap = 0;
      for (const tok of titleTokens) {
        if (textTokens.has(tok)) {
          overlap++;
          matchedTerms.add(tok);
        } else if (tok.length >= 5) {
          for (const t of textTokens) {
            if (t.length >= 5 && (t.startsWith(tok.slice(0, 5)) || tok.startsWith(t.slice(0, 5)))) {
              overlap += 0.65;
              matchedTerms.add(tok);
              break;
            }
          }
        }
      }
      const ratio = overlap / Math.max(2, Math.min(titleTokens.length, 6));
      const tokenScore = Math.min(0.88, ratio * 0.85);
      if (overlap >= 1) {
        score = Math.max(score, tokenScore);
      }
    }

    // 3. Bonus if provider or MCP server name is explicitly mentioned alongside a token match
    if (score >= 0.25) {
      if (lowerText.includes(task.provider)) {
        score = Math.min(0.99, score + 0.04);
      }
      if (task.mcpServerName && lowerText.includes(task.mcpServerName.toLowerCase())) {
        score = Math.min(0.99, score + 0.04);
      }
      candidates.push({
        task,
        confidence: Math.round(score * 100) / 100,
        matchedTerms: Array.from(matchedTerms).slice(0, 5),
      });
    }
  }

  candidates.sort((a, b) => b.confidence - a.confidence);
  return candidates.slice(0, limit);
}

export interface PrMatchSuggestion {
  prTask: ExternalTask;
  confidence: number;
  exactKeyMatch: boolean;
  matchedTerms: string[];
}

function extractPrMetaForMatch(raw: string | null): {
  isPr: boolean;
  headRef: string;
  repo: string;
  ticketRefs: string[];
} {
  if (!raw) return { isPr: false, headRef: "", repo: "", ticketRefs: [] };
  try {
    const parsed = JSON.parse(raw) as {
      kind?: string;
      isPr?: boolean;
      headRef?: string | null;
      repo?: string | null;
      ticketRefs?: unknown;
    };
    return {
      isPr: parsed.kind === "github_pr" || parsed.isPr === true,
      headRef: typeof parsed.headRef === "string" ? parsed.headRef : "",
      repo: typeof parsed.repo === "string" ? parsed.repo : "",
      ticketRefs: Array.isArray(parsed.ticketRefs)
        ? parsed.ticketRefs.filter((r): r is string => typeof r === "string")
        : [],
    };
  } catch {
    return { isPr: false, headRef: "", repo: "", ticketRefs: [] };
  }
}

/**
 * Ranks synced GitHub PRs against a target task using:
 * 1. Exact ticket-key reference match (e.g. ENG-142, MTG-..., owner/repo#12, #12) -> confidence 0.98 (`exactKeyMatch: true`)
 * 2. Title + head-branch keyword overlap -> confidence 0.40..0.88 (1-click suggestion)
 */
export function matchPrsForTask(
  task: ExternalTask,
  allGithubTasks: readonly ExternalTask[],
  excludePrIds: readonly string[] = [],
  limit = 5,
): PrMatchSuggestion[] {
  const excluded = new Set(excludePrIds);
  excluded.add(task.id);

  const taskExtUpper = task.externalId.trim().toUpperCase();
  const taskShortHash = /#(\d+)$/.exec(taskExtUpper)?.[0] ?? null;
  const taskTokens = new Set(tokenize(`${task.title} ${task.externalId}`));
  const suggestions: PrMatchSuggestion[] = [];

  for (const pr of allGithubTasks) {
    if (excluded.has(pr.id) || pr.provider !== "github") continue;
    const meta = extractPrMetaForMatch(pr.metadataJson);
    if (!meta.isPr) continue;

    const matchedTerms = new Set<string>();
    let score = 0;
    let exactKeyMatch = false;

    const prHaystackUpper =
      `${pr.title} ${meta.headRef} ${meta.ticketRefs.join(" ")}`.toUpperCase();

    // 1. Exact ticket key or closing issue reference match
    if (taskExtUpper.length >= 3) {
      const refSet = new Set(meta.ticketRefs.map((r) => r.toUpperCase()));
      if (
        refSet.has(taskExtUpper) ||
        (taskShortHash && task.provider === "github" && refSet.has(taskShortHash)) ||
        prHaystackUpper.includes(taskExtUpper)
      ) {
        score = 0.98;
        exactKeyMatch = true;
        matchedTerms.add(task.externalId);
      }
    }

    // 2. Title + head branch token overlap
    const prTokens = tokenize(`${pr.title} ${meta.headRef.replace(/[_/-]+/g, " ")}`);
    if (prTokens.length > 0 && taskTokens.size > 0) {
      let overlap = 0;
      for (const tok of prTokens) {
        if (taskTokens.has(tok)) {
          overlap++;
          matchedTerms.add(tok);
        } else if (tok.length >= 5) {
          for (const tt of taskTokens) {
            if (
              tt.length >= 5 &&
              (tt.startsWith(tok.slice(0, 5)) || tok.startsWith(tt.slice(0, 5)))
            ) {
              overlap += 0.65;
              matchedTerms.add(tok);
              break;
            }
          }
        }
      }
      if (overlap >= 1.5) {
        const ratio = overlap / Math.max(2, Math.min(taskTokens.size, 6));
        score = Math.max(score, Math.min(0.88, ratio * 0.85));
      }
    }

    if (score >= 0.35) {
      suggestions.push({
        prTask: pr,
        confidence: Math.round(score * 100) / 100,
        exactKeyMatch,
        matchedTerms: Array.from(matchedTerms).slice(0, 4),
      });
    }
  }

  suggestions.sort((a, b) => b.confidence - a.confidence);
  return suggestions.slice(0, limit);
}
