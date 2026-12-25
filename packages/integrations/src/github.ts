import type {
  GitHubCiState,
  GitHubPrState,
  GitHubPrSummary,
  GitHubReviewDecision,
} from "@trackerdo/api-contract";
import type { NormalizedExternalTask } from "./connectors.js";

export interface GitHubPrMetadata {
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
  createdAt?: string | null;
  mergedAt: string | null;
  sourceDate?: string | null;
  role: "authored" | "review_requested" | "assigned" | "linked";
  ticketRefs: string[];
}

export interface GitHubSyncBatchResult {
  login: string | null;
  prs: NormalizedExternalTask[];
  issues: NormalizedExternalTask[];
}

export interface GitHubRepoSummary {
  fullName: string;
  name: string;
  owner: string;
  isPrivate: boolean;
  pushedAt: string | null;
}

export async function fetchGitHubRepositories(
  authHeaders: Record<string, string>,
): Promise<GitHubRepoSummary[]> {
  const res = await fetch(
    "https://api.github.com/user/repos?sort=pushed&direction=desc&per_page=100&affiliation=owner,collaborator,organization_member",
    {
      headers: {
        ...GITHUB_HEADERS_BASE,
        ...authHeaders,
      },
    },
  );
  if (!res.ok) {
    throw new Error(`GitHub repos fetch failed (${res.status})`);
  }
  const rows = (await res.json()) as Array<{
    full_name?: string;
    name?: string;
    private?: boolean;
    pushed_at?: string | null;
    owner?: { login?: string };
  }>;
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((r) => Boolean(r.full_name))
    .map((r) => ({
      fullName: String(r.full_name),
      name: String(r.name ?? r.full_name),
      owner: String(r.owner?.login ?? String(r.full_name).split("/")[0] ?? ""),
      isPrivate: Boolean(r.private),
      pushedAt: r.pushed_at ?? null,
    }));
}

const GITHUB_HEADERS_BASE: Record<string, string> = {
  Accept: "application/vnd.github+json",
  "User-Agent": "TrackerDo-Worker/0.1",
  "X-GitHub-Api-Version": "2022-11-28",
};

/**
 * Collision-free GitHub external ID with explicit `owner/repo#number` prefix
 * so PR/issue numbers across different repositories never collide in D1.
 */
export function formatGitHubExternalId(
  repoFullName: string | null | undefined,
  number: number,
): string {
  const cleanRepo = (repoFullName ?? "").trim().replace(/^\/+|\/+$/g, "");
  return cleanRepo ? `${cleanRepo}#${number}` : `github#${number}`;
}

/**
 * Compact display label for UI chips (e.g. `TrackerDo#20` from `MaxySpark/TrackerDo#20`).
 */
export function formatShortRepoRef(externalId: string): string {
  const slashIdx = externalId.indexOf("/");
  return slashIdx >= 0 ? externalId.slice(slashIdx + 1) : externalId;
}

export function parseGitHubPrUrl(
  rawUrl: string,
): { owner: string; repo: string; number: number; canonicalUrl: string } | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (!/^(?:www\.)?github\.com$/i.test(parsed.hostname)) return null;
    const match = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/i.exec(parsed.pathname);
    if (!match?.[1] || !match[2] || !match[3]) return null;
    const owner = match[1];
    const repo = match[2];
    const number = Number.parseInt(match[3], 10);
    if (!Number.isFinite(number) || number <= 0) return null;
    return {
      owner,
      repo,
      number,
      canonicalUrl: `https://github.com/${owner}/${repo}/pull/${number}`,
    };
  } catch {
    return null;
  }
}

export function extractTicketRefsFromText(...parts: Array<string | null | undefined>): string[] {
  const refs = new Set<string>();
  const combined = parts.filter(Boolean).join(" ");
  if (!combined) return [];

  // Match Jira/Linear/TrackerDo ticket keys like ENG-142, TRK-104, MTG-20261214-AB12C
  const keyRegex = /\b([A-Z][A-Z0-9]{1,9}-\d+(?:-[A-Z0-9]{3,8})?)\b/g;
  for (const match of combined.matchAll(keyRegex)) {
    if (match[1]) refs.add(match[1].toUpperCase());
  }

  // Match explicit closing/referencing issue numbers like "fixes #42", "closes #104"
  const closingRegex = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)\s+#(\d+)\b/gi;
  for (const match of combined.matchAll(closingRegex)) {
    if (match[1]) refs.add(`#${match[1]}`);
  }

  return Array.from(refs).slice(0, 12);
}

function normalizeCiState(raw: string | null | undefined): GitHubCiState {
  const s = (raw ?? "").toUpperCase();
  if (s === "SUCCESS") return "passing";
  if (s === "FAILURE" || s === "ERROR") return "failing";
  if (s === "PENDING" || s === "EXPECTED") return "pending";
  return "unknown";
}

function normalizeReviewDecision(raw: string | null | undefined): GitHubReviewDecision {
  const s = (raw ?? "").toUpperCase();
  if (s === "APPROVED") return "approved";
  if (s === "CHANGES_REQUESTED") return "changes_requested";
  if (s === "REVIEW_REQUIRED") return "review_required";
  return "none";
}

function normalizePrState(input: {
  state?: string | null;
  isDraft?: boolean | null;
  merged?: boolean | null;
  mergedAt?: string | null;
}): GitHubPrState {
  if (input.merged || input.mergedAt || (input.state ?? "").toUpperCase() === "MERGED") {
    return "merged";
  }
  if ((input.state ?? "").toUpperCase() === "CLOSED") {
    return "closed";
  }
  if (input.isDraft) {
    return "draft";
  }
  return "open";
}

interface GraphQlPrNode {
  __typename?: string;
  number?: number;
  title?: string;
  url?: string;
  state?: string;
  isDraft?: boolean;
  merged?: boolean;
  mergedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  headRefName?: string | null;
  baseRefName?: string | null;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  reviewDecision?: string | null;
  body?: string | null;
  bodyText?: string | null;
  repository?: { nameWithOwner?: string | null } | null;
  author?: { login?: string | null } | null;
  commits?: {
    nodes?: Array<{
      commit?: {
        statusCheckRollup?: { state?: string | null } | null;
      } | null;
    }>;
  } | null;
  closingIssuesReferences?: {
    nodes?: Array<{ number?: number; repository?: { nameWithOwner?: string | null } | null }>;
  } | null;
}

function normalizeGraphQlPrNode(
  node: GraphQlPrNode,
  role: GitHubPrMetadata["role"],
): NormalizedExternalTask | null {
  if (!node.number || !node.title || !node.repository?.nameWithOwner) return null;
  const repo = node.repository.nameWithOwner;
  const prState = normalizePrState({
    state: node.state,
    isDraft: node.isDraft,
    merged: node.merged,
    mergedAt: node.mergedAt,
  });
  const rollupState = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  const ciState = normalizeCiState(rollupState);
  const reviewDecision = normalizeReviewDecision(node.reviewDecision);

  const closingRefs = (node.closingIssuesReferences?.nodes ?? [])
    .filter((n): n is { number: number; repository?: { nameWithOwner?: string | null } | null } =>
      Boolean(n.number),
    )
    .map((n) => formatGitHubExternalId(n.repository?.nameWithOwner ?? repo, n.number));

  const bodySample = (node.body ?? node.bodyText)?.slice(0, 1200);
  const ticketRefs = Array.from(
    new Set([
      ...closingRefs,
      ...extractTicketRefsFromText(node.title, node.headRefName, bodySample),
    ]),
  );

  const createdAt = node.createdAt ?? null;
  const sourceDate = createdAt ?? node.updatedAt ?? node.mergedAt ?? null;
  const meta: GitHubPrMetadata = {
    kind: "github_pr",
    isPr: true,
    repo,
    number: node.number,
    prState,
    headRef: node.headRefName ?? null,
    baseRef: node.baseRefName ?? null,
    additions: node.additions ?? 0,
    deletions: node.deletions ?? 0,
    changedFiles: node.changedFiles ?? 0,
    ciState,
    reviewDecision,
    authorLogin: node.author?.login ?? null,
    createdAt,
    mergedAt: node.mergedAt ?? null,
    sourceDate,
    role,
    ticketRefs,
  };

  return {
    provider: "github",
    externalId: formatGitHubExternalId(repo, node.number),
    title: node.title,
    status: prState,
    url: node.url ?? `https://github.com/${repo}/pull/${node.number}`,
    metadataJson: JSON.stringify(meta),
    mcpServerName: null,
    sourceDate,
  };
}

const PR_FIELDS_FRAGMENT = `
  ... on PullRequest {
    __typename
    number
    title
    url
    state
    isDraft
    merged
    mergedAt
    createdAt
    updatedAt
    headRefName
    baseRefName
    additions
    deletions
    changedFiles
    reviewDecision
    body
    repository { nameWithOwner }
    author { login }
    commits(last: 1) {
      nodes {
        commit {
          statusCheckRollup { state }
        }
      }
    }
    closingIssuesReferences(first: 5) {
      nodes {
        number
        repository { nameWithOwner }
      }
    }
  }
`;

const PR_FIELDS_LEAN_FRAGMENT = `
  ... on PullRequest {
    __typename
    number
    title
    url
    state
    isDraft
    merged
    mergedAt
    createdAt
    updatedAt
    headRefName
    baseRefName
    additions
    deletions
    changedFiles
    reviewDecision
    repository { nameWithOwner }
    author { login }
  }
`;

async function extractGitHubErrorDetail(res: Response): Promise<string> {
  const ssoHeader = res.headers.get("x-github-sso");
  const rateRemaining = res.headers.get("x-ratelimit-remaining");
  let detail = "";
  try {
    const text = await res.text();
    if (text.trim()) {
      try {
        const parsed = JSON.parse(text) as {
          message?: string;
          errors?: Array<{ message?: string }>;
        };
        detail = parsed.message || parsed.errors?.[0]?.message || text.slice(0, 160);
      } catch {
        detail = text
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 160);
      }
    }
  } catch {
    // ignore
  }
  if (ssoHeader) {
    return `${detail ? `${detail} — ` : ""}SAML SSO authorization required for this token.`;
  }
  if (rateRemaining === "0") {
    return `${detail ? `${detail} — ` : ""}GitHub API rate limit reached; try again shortly.`;
  }
  return detail;
}

interface RestSearchIssueItem {
  number: number;
  title: string;
  state: string;
  draft?: boolean;
  html_url?: string;
  repository_url?: string;
  created_at?: string;
  updated_at?: string;
  body?: string | null;
  user?: { login?: string | null } | null;
  pull_request?: { merged_at?: string | null } | null;
}

function repoFromRepositoryUrl(url: string | undefined): string | null {
  if (!url) return null;
  const match = /\/repos\/([^/]+\/[^/]+)$/i.exec(url.trim());
  return match?.[1] ?? null;
}

async function searchGitHubPrBucketRest(
  query: string,
  role: GitHubPrMetadata["role"],
  limit: number,
  authHeaders: Record<string, string>,
): Promise<NormalizedExternalTask[]> {
  const url = new URL("https://api.github.com/search/issues");
  url.searchParams.set("q", query);
  url.searchParams.set("sort", "updated");
  url.searchParams.set("order", "desc");
  url.searchParams.set("per_page", String(limit));

  const res = await fetch(url.toString(), {
    headers: { ...GITHUB_HEADERS_BASE, ...authHeaders },
  });
  if (!res.ok) {
    const detail = await extractGitHubErrorDetail(res);
    throw new Error(
      `GitHub REST Search API returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
    );
  }
  const data = (await res.json()) as { items?: RestSearchIssueItem[] };
  const results: NormalizedExternalTask[] = [];
  for (const item of data.items ?? []) {
    const repo = repoFromRepositoryUrl(item.repository_url);
    if (!repo || !item.number || !item.title) continue;
    const prState = normalizePrState({
      state: item.state,
      isDraft: item.draft,
      mergedAt: item.pull_request?.merged_at,
    });
    const createdAt = item.created_at ?? null;
    const mergedAt = item.pull_request?.merged_at ?? null;
    const sourceDate = createdAt ?? item.updated_at ?? mergedAt ?? null;
    const meta: GitHubPrMetadata = {
      kind: "github_pr",
      isPr: true,
      repo,
      number: item.number,
      prState,
      headRef: null,
      baseRef: null,
      additions: 0,
      deletions: 0,
      changedFiles: 0,
      ciState: "unknown",
      reviewDecision: "none",
      authorLogin: item.user?.login ?? null,
      createdAt,
      mergedAt,
      sourceDate,
      role,
      ticketRefs: extractTicketRefsFromText(item.title, item.body?.slice(0, 1200)),
    };
    results.push({
      provider: "github",
      externalId: formatGitHubExternalId(repo, item.number),
      title: item.title,
      status: prState,
      url: item.html_url ?? `https://github.com/${repo}/pull/${item.number}`,
      metadataJson: JSON.stringify(meta),
      mcpServerName: null,
      sourceDate,
    });
  }
  return results;
}

async function runSingleBucketGraphQl(opts: {
  query: string;
  limit: number;
  role: GitHubPrMetadata["role"];
  includeViewer: boolean;
  lean: boolean;
  authHeaders: Record<string, string>;
}): Promise<{ login: string | null; tasks: NormalizedExternalTask[] }> {
  const fragment = opts.lean ? PR_FIELDS_LEAN_FRAGMENT : PR_FIELDS_FRAGMENT;
  const gqlBody = `
    query TrackerDoPrBucket($q: String!, $limit: Int!) {
      ${opts.includeViewer ? "viewer { login }" : ""}
      bucket: search(query: $q, type: ISSUE, first: $limit) {
        nodes { ${fragment} }
      }
    }
  `;

  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...GITHUB_HEADERS_BASE,
      ...opts.authHeaders,
    },
    body: JSON.stringify({
      query: gqlBody,
      variables: { q: opts.query, limit: opts.limit },
    }),
  });

  if (res.status === 401 || res.status === 403) {
    const detail = await extractGitHubErrorDetail(res);
    const err = new Error(
      `GitHub authentication failed (HTTP ${res.status})${detail ? `: ${detail}` : ". Check your Personal Access Token or reconnect GitHub."}`,
    );
    (err as Error & { isAuthError?: boolean }).isAuthError = true;
    throw err;
  }

  if (!res.ok) {
    const detail = await extractGitHubErrorDetail(res);
    const err = new Error(
      `GitHub GraphQL API returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`,
    );
    (err as Error & { isRetryable?: boolean }).isRetryable =
      res.status >= 500 || res.status === 429;
    throw err;
  }

  const payload = (await res.json()) as {
    data?: {
      viewer?: { login?: string | null } | null;
      bucket?: { nodes?: GraphQlPrNode[] } | null;
    };
    errors?: Array<{ message?: string; type?: string }>;
  };

  if (!payload.data && payload.errors?.length) {
    const msg = payload.errors[0]?.message ?? "Unknown GraphQL error";
    const err = new Error(`GitHub GraphQL error: ${msg}`);
    (err as Error & { isRetryable?: boolean }).isRetryable =
      /timeout|something went wrong|502|504/i.test(msg);
    throw err;
  }

  const tasks: NormalizedExternalTask[] = [];
  for (const node of payload.data?.bucket?.nodes ?? []) {
    const normalized = normalizeGraphQlPrNode(node, opts.role);
    if (normalized) tasks.push(normalized);
  }
  return {
    login: payload.data?.viewer?.login ?? null,
    tasks,
  };
}

async function fetchPrBucketResilient(opts: {
  query: string;
  limit: number;
  role: GitHubPrMetadata["role"];
  includeViewer: boolean;
  authHeaders: Record<string, string>;
}): Promise<{ login: string | null; tasks: NormalizedExternalTask[] }> {
  try {
    return await runSingleBucketGraphQl({ ...opts, lean: false });
  } catch (err) {
    const tagged = err as Error & { isAuthError?: boolean; isRetryable?: boolean };
    if (tagged.isAuthError) throw err;

    // Retry with lean GraphQL fragment (omits commits/statusCheckRollup & closingIssuesReferences)
    // to avoid GitHub's 10-second GraphQL gateway timeout (HTTP 502).
    try {
      return await runSingleBucketGraphQl({ ...opts, lean: true });
    } catch (leanErr) {
      const leanTagged = leanErr as Error & { isAuthError?: boolean };
      if (leanTagged.isAuthError) throw leanErr;

      // Final fallback: GitHub REST Search API (never hits GraphQL 502 gateway limits)
      const restTasks = await searchGitHubPrBucketRest(
        opts.query,
        opts.role,
        opts.limit,
        opts.authHeaders,
      );
      const login = opts.includeViewer ? await fetchGitHubViewerLogin(opts.authHeaders) : null;
      return { login, tasks: restTasks };
    }
  }
}

function buildRepoQualifiers(repos: string[] | undefined): string {
  if (!repos || repos.length === 0) return "";
  const qualifiers: string[] = [];
  for (const raw of repos) {
    const clean = raw.trim();
    if (!clean) continue;
    if (clean.includes("/")) {
      qualifiers.push(`repo:${clean}`);
    } else {
      qualifiers.push(`org:${clean}`);
    }
  }
  return qualifiers.join(" ");
}

export async function fetchGitHubViewerLogin(
  authHeaders: Record<string, string>,
): Promise<string | null> {
  if (!authHeaders.Authorization) return null;
  try {
    const res = await fetch("https://api.github.com/user", {
      headers: { ...GITHUB_HEADERS_BASE, ...authHeaders },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { login?: string };
    return data.login ?? null;
  } catch {
    return null;
  }
}

function buildLabelQualifiers(
  labels: string[] | undefined,
  excludeLabels: string[] | undefined,
): string {
  const parts: string[] = [];
  for (const raw of labels ?? []) {
    const clean = raw.trim().replace(/"/g, "");
    if (clean) parts.push(`label:"${clean}"`);
  }
  for (const raw of excludeLabels ?? []) {
    const clean = raw.trim().replace(/"/g, "");
    if (clean) parts.push(`-label:"${clean}"`);
  }
  return parts.join(" ");
}

export async function fetchGitHubPullRequestsAndIssues(opts: {
  authHeaders: Record<string, string>;
  days?: number;
  repos?: string[];
  orgs?: string[];
  labels?: string[];
  excludeLabels?: string[];
  customQuery?: string;
  includePrs?: boolean;
  includeIssues?: boolean;
  onlyAuthored?: boolean;
  since?: string | null;
}): Promise<GitHubSyncBatchResult> {
  const { authHeaders } = opts;
  const days = Math.min(90, Math.max(1, Math.round(opts.days ?? 30)));
  const includePrs = opts.includePrs !== false;
  const includeIssues = opts.includeIssues !== false;
  const onlyAuthored = opts.onlyAuthored !== false;
  const sinceIso = opts.since?.trim() ? opts.since.trim().replace(/\.\d{3}Z$/, "Z") : null;
  const cutoffDate =
    sinceIso ?? new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const combinedRepos = [...(opts.repos ?? []), ...(opts.orgs ?? [])];
  const repoScope = buildRepoQualifiers(combinedRepos);
  const labelScope = buildLabelQualifiers(opts.labels, opts.excludeLabels);
  const customScope = opts.customQuery?.trim() ?? "";
  const extraParts = [repoScope, labelScope, customScope].filter(Boolean).join(" ");
  const scopeSuffix = extraParts ? ` ${extraParts}` : "";

  const authorClause = onlyAuthored ? " author:@me" : "";
  const authoredQuery = `is:pr${authorClause} updated:>=${cutoffDate}${scopeSuffix} sort:updated-desc`;

  let login: string | null = null;
  const prMap = new Map<string, NormalizedExternalTask>();

  if (includePrs) {
    // Pull PRs via lightweight GraphQL query (with lean GraphQL + REST Search fallback).
    const authoredResult = await fetchPrBucketResilient({
      query: authoredQuery,
      limit: 40,
      role: "authored",
      includeViewer: true,
      authHeaders,
    });

    login = authoredResult.login ?? (await fetchGitHubViewerLogin(authHeaders));
    const normalizedLogin = login?.trim().toLowerCase() ?? null;

    for (const task of authoredResult.tasks) {
      if (onlyAuthored && normalizedLogin) {
        const meta = parseGitHubPrMetadata(task.metadataJson);
        const author = meta?.authorLogin?.trim().toLowerCase() ?? null;
        if (!author || author !== normalizedLogin) {
          continue;
        }
      }
      if (!prMap.has(task.externalId)) {
        prMap.set(task.externalId, task);
      }
    }
  } else {
    login = await fetchGitHubViewerLogin(authHeaders);
  }

  // Optionally fetch non-PR Issues (use GitHub Search API when repo/org/label/custom filters are set!)
  const issues: NormalizedExternalTask[] = [];
  if (includeIssues) {
    try {
      const hasCustomIssueScope = Boolean(repoScope || labelScope || customScope);
      if (hasCustomIssueScope) {
        const issueQuery = `is:issue is:open updated:>=${cutoffDate}${scopeSuffix} sort:updated-desc`;
        const searchUrl = new URL("https://api.github.com/search/issues");
        searchUrl.searchParams.set("q", issueQuery);
        searchUrl.searchParams.set("sort", "updated");
        searchUrl.searchParams.set("order", "desc");
        searchUrl.searchParams.set("per_page", "30");
        const searchRes = await fetch(searchUrl.toString(), {
          headers: { ...GITHUB_HEADERS_BASE, ...authHeaders },
        });
        if (searchRes.ok) {
          const data = (await searchRes.json()) as { items?: RestSearchIssueItem[] };
          for (const item of data.items ?? []) {
            if (item.pull_request) continue;
            const repo = repoFromRepositoryUrl(item.repository_url);
            const extId = formatGitHubExternalId(repo, item.number);
            if (prMap.has(extId)) continue;
            const createdAt = item.created_at ?? null;
            const updatedAt = item.updated_at ?? null;
            const sourceDate = createdAt ?? updatedAt;
            issues.push({
              provider: "github",
              externalId: extId,
              title: item.title,
              status: item.state,
              url: item.html_url ?? null,
              metadataJson: JSON.stringify({
                kind: "github_issue",
                isPr: false,
                repo,
                number: item.number,
                ...(createdAt ? { createdAt } : {}),
                ...(updatedAt ? { updatedAt } : {}),
                sourceDate,
              }),
              mcpServerName: null,
              sourceDate,
            });
          }
        }
      } else {
        const issuesUrl = new URL("https://api.github.com/issues");
        issuesUrl.searchParams.set("filter", "assigned");
        issuesUrl.searchParams.set("state", "open");
        issuesUrl.searchParams.set("per_page", "30");
        if (sinceIso) {
          issuesUrl.searchParams.set("since", sinceIso);
        }
        const issuesRes = await fetch(issuesUrl.toString(), {
          headers: { ...GITHUB_HEADERS_BASE, ...authHeaders },
        });
        if (issuesRes.ok) {
          const items = (await issuesRes.json()) as Array<{
            number: number;
            title: string;
            state: string;
            html_url?: string;
            pull_request?: unknown;
            repository?: { full_name?: string };
            updated_at?: string;
            created_at?: string;
          }>;
          const allowedRepos = new Set(
            combinedRepos.map((r) => r.trim().toLowerCase()).filter(Boolean),
          );

          for (const item of items) {
            if (item.pull_request) continue;
            const repo = item.repository?.full_name ?? null;
            if (allowedRepos.size > 0 && repo) {
              const lowerRepo = repo.toLowerCase();
              const orgName = lowerRepo.split("/")[0] ?? "";
              if (!allowedRepos.has(lowerRepo) && !allowedRepos.has(orgName)) continue;
            }
            const extId = formatGitHubExternalId(repo, item.number);
            if (prMap.has(extId)) continue;
            const createdAt = item.created_at ?? null;
            const updatedAt = item.updated_at ?? null;
            const sourceDate = createdAt ?? updatedAt;
            issues.push({
              provider: "github",
              externalId: extId,
              title: item.title,
              status: item.state,
              url: item.html_url ?? null,
              metadataJson: JSON.stringify({
                kind: "github_issue",
                isPr: false,
                repo,
                number: item.number,
                ...(createdAt ? { createdAt } : {}),
                ...(updatedAt ? { updatedAt } : {}),
                sourceDate,
              }),
              mcpServerName: null,
              sourceDate,
            });
          }
        }
      }
    } catch {
      // Non-fatal: PRs already synced cleanly
    }
  }

  return {
    login,
    prs: Array.from(prMap.values()),
    issues,
  };
}

/**
 * Fetches live details for a single GitHub PR by URL.
 * Uses GraphQL when authenticated (for CI checks + review decision), and falls back to
 * REST `GET /repos/:owner/:repo/pulls/:number` (which also works for public repos without a token).
 */
export async function fetchGitHubPrByUrl(
  rawUrl: string,
  authHeaders: Record<string, string>,
): Promise<NormalizedExternalTask> {
  const parsed = parseGitHubPrUrl(rawUrl);
  if (!parsed) {
    throw new Error("Invalid GitHub PR URL. Expected https://github.com/owner/repo/pull/123");
  }
  const { owner, repo, number } = parsed;

  // 1. Try GraphQL first when authenticated to get CI statusCheckRollup & reviewDecision in 1 call
  if (authHeaders.Authorization) {
    try {
      const gqlRes = await fetch("https://api.github.com/graphql", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...GITHUB_HEADERS_BASE,
          ...authHeaders,
        },
        body: JSON.stringify({
          query: `
            query TrackerDoSinglePr($owner: String!, $repo: String!, $number: Int!) {
              repository(owner: $owner, name: $repo) {
                pullRequest(number: $number) {
                  ${PR_FIELDS_FRAGMENT}
                }
              }
            }
          `,
          variables: { owner, repo, number },
        }),
      });
      if (gqlRes.ok) {
        const payload = (await gqlRes.json()) as {
          data?: { repository?: { pullRequest?: GraphQlPrNode | null } | null };
        };
        const prNode = payload.data?.repository?.pullRequest;
        if (prNode) {
          const normalized = normalizeGraphQlPrNode(prNode, "linked");
          if (normalized) return normalized;
        }
      }
    } catch {
      // Fall through to REST API
    }
  }

  // 2. REST API fallback (works for both authenticated private repos and unauthenticated public repos)
  const restRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${number}`, {
    headers: { ...GITHUB_HEADERS_BASE, ...authHeaders },
  });
  if (!restRes.ok) {
    throw new Error(
      restRes.status === 404
        ? `GitHub PR ${owner}/${repo}#${number} not found (connect GitHub for private repos).`
        : `GitHub API returned HTTP ${restRes.status} for ${owner}/${repo}#${number}`,
    );
  }

  const pr = (await restRes.json()) as {
    number: number;
    title: string;
    html_url?: string;
    state?: string;
    draft?: boolean;
    merged?: boolean;
    merged_at?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
    additions?: number;
    deletions?: number;
    changed_files?: number;
    body?: string | null;
    user?: { login?: string | null } | null;
    head?: { ref?: string | null; sha?: string | null } | null;
    base?: { ref?: string | null } | null;
  };

  const fullRepo = `${owner}/${repo}`;
  const prState = normalizePrState({
    state: pr.state,
    isDraft: pr.draft,
    merged: pr.merged,
    mergedAt: pr.merged_at,
  });

  // Optional lightweight combined status check on head SHA
  let ciState: GitHubCiState = "unknown";
  if (pr.head?.sha) {
    try {
      const statusRes = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/commits/${pr.head.sha}/status`,
        { headers: { ...GITHUB_HEADERS_BASE, ...authHeaders } },
      );
      if (statusRes.ok) {
        const statusJson = (await statusRes.json()) as { state?: string; total_count?: number };
        if ((statusJson.total_count ?? 0) > 0) {
          ciState = normalizeCiState(statusJson.state);
        }
      }
    } catch {
      // Optional
    }
  }

  const createdAt = pr.created_at ?? null;
  const sourceDate = createdAt ?? pr.updated_at ?? pr.merged_at ?? null;
  const meta: GitHubPrMetadata = {
    kind: "github_pr",
    isPr: true,
    repo: fullRepo,
    number: pr.number,
    prState,
    headRef: pr.head?.ref ?? null,
    baseRef: pr.base?.ref ?? null,
    additions: pr.additions ?? 0,
    deletions: pr.deletions ?? 0,
    changedFiles: pr.changed_files ?? 0,
    ciState,
    reviewDecision: "none",
    authorLogin: pr.user?.login ?? null,
    createdAt,
    mergedAt: pr.merged_at ?? null,
    sourceDate,
    role: "linked",
    ticketRefs: extractTicketRefsFromText(pr.title, pr.head?.ref, pr.body?.slice(0, 1200)),
  };

  return {
    provider: "github",
    externalId: formatGitHubExternalId(fullRepo, pr.number),
    title: pr.title,
    status: prState,
    url: pr.html_url ?? parsed.canonicalUrl,
    metadataJson: JSON.stringify(meta),
    mcpServerName: null,
    sourceDate,
  };
}

export function parseGitHubPrMetadata(raw: string | null | undefined): GitHubPrMetadata | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<GitHubPrMetadata>;
    if (parsed.kind === "github_pr" || parsed.isPr === true) {
      const repo = typeof parsed.repo === "string" ? parsed.repo : "";
      const number = typeof parsed.number === "number" ? parsed.number : 0;
      return {
        kind: "github_pr",
        isPr: true,
        repo,
        number,
        prState:
          parsed.prState === "merged" ||
          parsed.prState === "closed" ||
          parsed.prState === "draft" ||
          parsed.prState === "open"
            ? parsed.prState
            : "open",
        headRef: typeof parsed.headRef === "string" ? parsed.headRef : null,
        baseRef: typeof parsed.baseRef === "string" ? parsed.baseRef : null,
        additions: typeof parsed.additions === "number" ? parsed.additions : 0,
        deletions: typeof parsed.deletions === "number" ? parsed.deletions : 0,
        changedFiles: typeof parsed.changedFiles === "number" ? parsed.changedFiles : 0,
        ciState:
          parsed.ciState === "passing" ||
          parsed.ciState === "failing" ||
          parsed.ciState === "pending"
            ? parsed.ciState
            : "unknown",
        reviewDecision:
          parsed.reviewDecision === "approved" ||
          parsed.reviewDecision === "changes_requested" ||
          parsed.reviewDecision === "review_required"
            ? parsed.reviewDecision
            : "none",
        authorLogin: typeof parsed.authorLogin === "string" ? parsed.authorLogin : null,
        createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : null,
        mergedAt: typeof parsed.mergedAt === "string" ? parsed.mergedAt : null,
        sourceDate: typeof parsed.sourceDate === "string" ? parsed.sourceDate : null,
        role:
          parsed.role === "authored" ||
          parsed.role === "review_requested" ||
          parsed.role === "assigned" ||
          parsed.role === "linked"
            ? parsed.role
            : "authored",
        ticketRefs: Array.isArray(parsed.ticketRefs)
          ? parsed.ticketRefs.filter((r): r is string => typeof r === "string")
          : [],
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Returns true if a stored `external_tasks` row is a synced GitHub PR that was NOT
 * authored by `viewerLogin` (for example, previously pulled via `review_requested` or
 * `assigned`). Manually URL/Devin-linked PRs (`role === "linked"`) are preserved unless
 * `includeLinked` is set to `true`.
 */
export function isNonAuthoredGitHubPr(
  row: { provider: string; metadataJson: string | null | undefined },
  viewerLogin: string | null | undefined,
  opts?: { includeLinked?: boolean },
): boolean {
  if (row.provider !== "github") return false;
  const meta = parseGitHubPrMetadata(row.metadataJson);
  if (!meta) return false;
  if (meta.role === "linked" && !opts?.includeLinked) return false;

  const viewer = viewerLogin?.trim().toLowerCase() || null;
  const author = meta.authorLogin?.trim().toLowerCase() || null;

  if (viewer && author) {
    return author !== viewer;
  }

  return meta.role === "review_requested" || meta.role === "assigned";
}

export function toGitHubPrSummary(
  row: {
    id: string;
    externalId: string;
    title: string;
    status: string;
    url: string | null;
    metadataJson: string | null;
  },
  linkSource?: "manual" | "auto" | "url",
): GitHubPrSummary | null {
  const meta = parseGitHubPrMetadata(row.metadataJson);
  if (!meta) return null;

  const fallbackNumMatch = /#(\d+)$/.exec(row.externalId);
  const number = meta.number || (fallbackNumMatch?.[1] ? Number(fallbackNumMatch[1]) : 0);
  const repo = meta.repo || row.externalId.replace(/#\d+$/, "");

  const state: GitHubPrState =
    row.status === "merged" ||
    row.status === "closed" ||
    row.status === "draft" ||
    row.status === "open"
      ? row.status
      : meta.prState;

  return {
    id: row.id,
    externalId: row.externalId,
    repo,
    number,
    title: row.title,
    state,
    url: row.url ?? (repo && number ? `https://github.com/${repo}/pull/${number}` : ""),
    headRef: meta.headRef,
    baseRef: meta.baseRef,
    additions: meta.additions,
    deletions: meta.deletions,
    changedFiles: meta.changedFiles,
    ciState: meta.ciState,
    reviewDecision: meta.reviewDecision,
    authorLogin: meta.authorLogin,
    mergedAt: meta.mergedAt,
    ...(linkSource ? { linkSource } : {}),
  };
}
