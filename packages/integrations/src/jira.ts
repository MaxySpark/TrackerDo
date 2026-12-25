import type { ProjectFilterConfig, ProviderResourceOption } from "@trackerdo/api-contract";
import type { NormalizedExternalTask } from "./connectors.js";

function normalizeIsoDate(raw: unknown): string | null {
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw.toISOString();
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00.000Z`;
  }
  const ms = Date.parse(trimmed);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export function resolveJiraApiEndpoints(input: {
  endpointUrl: string | null;
  configJson: string | null;
}): { apiBase: string; browseBase: string } {
  let cloudId: string | null = null;
  if (input.configJson?.trim()) {
    try {
      const parsed = JSON.parse(input.configJson) as Record<string, unknown>;
      if (typeof parsed.cloudId === "string" && parsed.cloudId.trim()) {
        cloudId = parsed.cloudId.trim();
      }
    } catch {
      // ignore malformed configJson
    }
  }
  const siteUrl = input.endpointUrl?.replace(/\/$/, "") ?? null;
  const apiBase = cloudId ? `https://api.atlassian.com/ex/jira/${cloudId}` : siteUrl;
  if (!apiBase) {
    throw new Error("Jira site URL or Atlassian cloudId is required");
  }
  return { apiBase, browseBase: siteUrl || apiBase };
}

function appendJiraSinceToJql(baseJql: string, sinceIso: string | null): string {
  if (!sinceIso) return baseJql;
  const parsedMs = Date.parse(sinceIso);
  if (Number.isNaN(parsedMs)) return baseJql;
  const diffMinutes = Math.max(5, Math.ceil((Date.now() - parsedMs) / 60_000) + 2);
  const clause = `updated >= "-${diffMinutes}m"`;
  const orderIdx = baseJql.search(/\border\s+by\b/i);
  if (orderIdx >= 0) {
    const filterPart = baseJql.slice(0, orderIdx).trim();
    const orderPart = baseJql.slice(orderIdx).trim();
    return filterPart ? `${clause} AND (${filterPart}) ${orderPart}` : `${clause} ${orderPart}`;
  }
  return baseJql.trim() ? `${clause} AND (${baseJql.trim()})` : clause;
}

export function buildJiraFilterJql(
  filter: ProjectFilterConfig | null | undefined,
  fallbackJql: string,
  sinceIso: string | null,
): string {
  const clauses: string[] = [];
  const projectKeys = (filter?.projectKeys ?? [])
    .map((k) => k.trim().toUpperCase())
    .filter((k) => /^[A-Z][A-Z0-9_]{0,15}$/.test(k));

  if (projectKeys.length > 0) {
    clauses.push(`project IN (${projectKeys.join(", ")})`);
  }
  if (filter?.onlyAssignedToMe) {
    clauses.push("assignee = currentUser()");
  }
  if (filter?.onlyOpenSprints) {
    clauses.push("sprint in openSprints()");
  }
  const customJql = filter?.customJql?.trim();
  if (customJql) {
    clauses.push(`(${customJql})`);
  }

  let baseJql: string;
  if (clauses.length > 0) {
    baseJql = `${clauses.join(" AND ")} ORDER BY updated DESC`;
  } else {
    baseJql = fallbackJql || "assignee = currentUser() ORDER BY updated DESC";
  }

  return appendJiraSinceToJql(baseJql, sinceIso);
}

/**
 * Discovers Jira Agile boards (Scrum & Kanban) and fallback Jira projects
 * so a TrackerDo project can connect to one or more Jira boards cleanly.
 */
export async function fetchJiraBoardsAndProjects(
  input: { endpointUrl: string | null; configJson: string | null },
  authHeaders: Record<string, string>,
): Promise<{ resources: ProviderResourceOption[]; warning: string | null }> {
  const { apiBase } = resolveJiraApiEndpoints(input);
  const resources: ProviderResourceOption[] = [];
  let warning: string | null = null;

  // 1. Try Jira Software Agile API boards first
  try {
    const res = await fetch(`${apiBase}/rest/agile/1.0/board?maxResults=50`, {
      headers: {
        Accept: "application/json",
        ...authHeaders,
      },
    });
    if (res.ok) {
      const data = (await res.json()) as {
        values?: Array<{
          id: number;
          name: string;
          type?: string;
          location?: { projectKey?: string; projectName?: string };
        }>;
      };
      for (const b of data.values ?? []) {
        if (typeof b.id !== "number" || !b.name) continue;
        const projKey = b.location?.projectKey?.trim() || null;
        const boardType = b.type ? b.type.toUpperCase() : "BOARD";
        resources.push({
          id: String(b.id),
          name: b.name,
          kind: "jira_board",
          subtitle: projKey ? `${boardType} · ${projKey}` : boardType,
          metaJson: JSON.stringify({
            boardId: b.id,
            type: b.type ?? null,
            projectKey: projKey,
            projectName: b.location?.projectName ?? null,
          }),
        });
      }
    } else if (res.status === 401 || res.status === 403) {
      warning =
        "Jira Agile board scope not granted on this token; falling back to Jira Projects. You can also enter custom JQL.";
    }
  } catch {
    warning = "Could not query Jira Agile boards; falling back to Jira Projects.";
  }

  // 2. Also list Jira Projects (useful for projectKeys filter or if Agile boards unavailable)
  try {
    const projRes = await fetch(`${apiBase}/rest/api/3/project/search?maxResults=50`, {
      headers: {
        Accept: "application/json",
        ...authHeaders,
      },
    });
    if (projRes.ok) {
      const projData = (await projRes.json()) as {
        values?: Array<{ id?: string; key?: string; name?: string; projectTypeKey?: string }>;
      };
      for (const p of projData.values ?? []) {
        if (!p.key || !p.name) continue;
        resources.push({
          id: p.key,
          name: `${p.key} — ${p.name}`,
          kind: "jira_project",
          subtitle: p.projectTypeKey ? `Project (${p.projectTypeKey})` : "Jira Project",
          metaJson: JSON.stringify({ projectKey: p.key, projectName: p.name }),
        });
      }
    }
  } catch {
    // Non-fatal if project list fails when boards already loaded
  }

  return { resources, warning };
}

interface RawJiraIssue {
  key: string;
  fields?: {
    summary?: string;
    status?: { name?: string };
    priority?: { name?: string };
    updated?: string;
    created?: string;
    project?: { key?: string; name?: string };
  };
}

function normalizeJiraIssue(
  issue: RawJiraIssue,
  browseBase: string,
  boardInfo?: { id: number; name: string | null },
): NormalizedExternalTask {
  const createdAt = normalizeIsoDate(issue.fields?.created);
  const updatedAt = normalizeIsoDate(issue.fields?.updated);
  const sourceDate = createdAt ?? updatedAt;
  return {
    provider: "jira",
    externalId: issue.key,
    title: issue.fields?.summary ?? issue.key,
    status: issue.fields?.status?.name ?? "Open",
    url: `${browseBase}/browse/${issue.key}`,
    metadataJson: JSON.stringify({
      priority: issue.fields?.priority?.name ?? null,
      projectKey: issue.fields?.project?.key ?? null,
      ...(boardInfo ? { jiraBoardId: boardInfo.id, jiraBoardName: boardInfo.name } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      sourceDate,
    }),
    mcpServerName: null,
    sourceDate,
  };
}

/**
 * Fetches Jira issues across one or more selected Jira Agile boards (or JQL/projectKeys).
 * Deduplicates by issue key when an issue appears on multiple boards.
 */
export async function fetchJiraFilteredTasks(opts: {
  endpointUrl: string | null;
  configJson: string | null;
  authHeaders: Record<string, string>;
  filterConfig?: ProjectFilterConfig | null;
  sinceIso: string | null;
}): Promise<NormalizedExternalTask[]> {
  const { apiBase, browseBase } = resolveJiraApiEndpoints({
    endpointUrl: opts.endpointUrl,
    configJson: opts.configJson,
  });

  let fallbackJql = "assignee = currentUser() ORDER BY updated DESC";
  if (opts.configJson?.trim()) {
    try {
      const parsed = JSON.parse(opts.configJson) as Record<string, unknown>;
      if (typeof parsed.jql === "string" && parsed.jql.trim()) {
        fallbackJql = parsed.jql.trim();
      }
    } catch {
      // ignore
    }
  }

  const filter = opts.filterConfig ?? null;
  const boardIds = (filter?.boardIds ?? []).filter((n) => Number.isFinite(n) && n > 0);
  const boardNames = filter?.boardNames ?? [];
  const fields = "summary,status,priority,issuetype,updated,created,project";

  // Multi-board Agile sync when one or more Jira boards are selected
  if (boardIds.length > 0) {
    const issueMap = new Map<string, NormalizedExternalTask>();
    const jqlClauses: string[] = [];
    if (filter?.onlyAssignedToMe) jqlClauses.push("assignee = currentUser()");
    if (filter?.onlyOpenSprints) jqlClauses.push("sprint in openSprints()");
    if (filter?.customJql?.trim()) jqlClauses.push(`(${filter.customJql.trim()})`);
    const baseBoardJql = jqlClauses.length > 0 ? jqlClauses.join(" AND ") : "";
    const boardJql = appendJiraSinceToJql(baseBoardJql, opts.sinceIso);

    for (let idx = 0; idx < boardIds.length; idx++) {
      const boardId = boardIds[idx];
      if (!boardId) continue;
      const boardName = boardNames[idx] ?? `Board #${boardId}`;
      const url = new URL(`${apiBase}/rest/agile/1.0/board/${boardId}/issue`);
      url.searchParams.set("maxResults", "30");
      url.searchParams.set("fields", fields);
      if (boardJql.trim()) {
        url.searchParams.set("jql", boardJql);
      }

      const res = await fetch(url.toString(), {
        headers: {
          Accept: "application/json",
          ...opts.authHeaders,
        },
      });
      if (!res.ok) {
        const errSnippet = (await res.text().catch(() => ""))
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 140);
        throw new Error(
          `Jira Board #${boardId} API returned HTTP ${res.status}${errSnippet ? `: ${errSnippet}` : ""}`,
        );
      }
      const data = (await res.json()) as { issues?: RawJiraIssue[] };
      for (const issue of data.issues ?? []) {
        if (!issue.key || issueMap.has(issue.key)) continue;
        issueMap.set(
          issue.key,
          normalizeJiraIssue(issue, browseBase, { id: boardId, name: boardName }),
        );
      }
    }
    return Array.from(issueMap.values());
  }

  // Standard / Custom JQL / ProjectKeys sync
  const jql = buildJiraFilterJql(filter, fallbackJql, opts.sinceIso);
  const res = await fetch(
    `${apiBase}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=30&fields=${fields}`,
    {
      headers: {
        Accept: "application/json",
        ...opts.authHeaders,
      },
    },
  );
  if (!res.ok) {
    const errSnippet = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 140);
    throw new Error(
      `Jira API returned HTTP ${res.status}${errSnippet ? `: ${errSnippet}` : ""}${res.status === 401 || res.status === 403 ? " — reconnect Jira or update your API token." : ""}`,
    );
  }
  const data = (await res.json()) as { issues?: RawJiraIssue[] };
  return (data.issues ?? []).map((issue) => normalizeJiraIssue(issue, browseBase));
}
