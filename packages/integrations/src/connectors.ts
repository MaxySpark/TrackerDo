import type {
  IntegrationProvider,
  ProjectFilterConfig,
  ProviderResourceOption,
} from "@trackerdo/api-contract";
import { Effect, Schema } from "effect";
import { fetchGitHubPullRequestsAndIssues, formatGitHubExternalId } from "./github.js";
import { fetchJiraFilteredTasks } from "./jira.js";
import {
  buildAuthorizationHeader,
  type DiscoveredMcpTool,
  isReadOnlyMcpTool,
  MCP_AI_SYNC_TOOL,
  MCP_BRAIN_ONLY_TOOL,
  type McpSyncPlan,
  type McpSyncPlanFieldMap,
  parseMcpResponseBody,
  refreshOAuthIfNeeded,
  resolveValidMcpTool,
} from "./mcp-oauth.js";

export interface NormalizedExternalTask {
  provider: IntegrationProvider;
  externalId: string;
  title: string;
  status: string;
  url: string | null;
  metadataJson: string | null;
  mcpServerName: string | null;
  sourceDate?: string | null;
}

export interface ConnectorConfig {
  id: string;
  provider: IntegrationProvider;
  displayName: string;
  endpointUrl: string | null;
  toolName: string | null;
  credentials: string | null;
  configJson: string | null;
  filterConfig?: ProjectFilterConfig | null;
  lastSyncedAt?: Date | string | null;
  fullSync?: boolean;
  onCredentialsRefreshed?: (updatedRaw: string) => Promise<void> | void;
}

const INCREMENTAL_SKEW_MS = 2 * 60_000;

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

/**
 * Resolves the canonical source date (ISO timestamp) for any synced or personal task:
 * - Explicit `sourceDate` / `source_date` (set to created date for Jira, GitHub PRs/Issues,
 *   custom tasks, and the source/event/created date for Custom MCP & meetings)
 * - Explicit `createdAt` / `created_at` / `created`
 * - Provider-specific metadata (`meetingStartsAt`, `meetingDate`, `date`, `startsAt`, `timestamp`, `mergedAt`, `due`)
 * - `MTG-YYYYMMDD-*` external IDs
 * - For legacy personal/custom tasks without metadata date: original insert timestamp
 * - Returns `null` for external tasks without a source date (never falls back to sync/pull time)
 */
export function resolveTaskSourceDate(input: {
  metadataJson?: string | null;
  externalId?: string | null;
  syncedAt?: Date | string | null;
  updatedAt?: Date | string | null;
}): string | null {
  const meta = parseConfigJson(input.metadataJson ?? null);
  const fromMeta =
    normalizeIsoDate(meta.sourceDate) ??
    normalizeIsoDate(meta.source_date) ??
    normalizeIsoDate(meta.createdAt) ??
    normalizeIsoDate(meta.created_at) ??
    normalizeIsoDate(meta.created) ??
    normalizeIsoDate(meta.meetingStartsAt) ??
    normalizeIsoDate(meta.meetingDate) ??
    normalizeIsoDate(meta.date) ??
    normalizeIsoDate(meta.startsAt) ??
    normalizeIsoDate(meta.starts_at) ??
    normalizeIsoDate(meta.timestamp) ??
    normalizeIsoDate(meta.mergedAt) ??
    normalizeIsoDate(meta.due);
  if (fromMeta) return fromMeta;

  if (input.externalId) {
    const mtgMatch = /^MTG-(\d{4})(\d{2})(\d{2})-/i.exec(input.externalId);
    if (mtgMatch?.[1] && mtgMatch[2] && mtgMatch[3]) {
      return `${mtgMatch[1]}-${mtgMatch[2]}-${mtgMatch[3]}T00:00:00.000Z`;
    }
  }

  // Personal/custom tasks are never synced; for legacy rows created before metadataJson.createdAt
  // was persisted, syncedAt holds the immutable insert timestamp (updatedAt changes on drag).
  if (meta.kind === "personal") {
    return normalizeIsoDate(input.syncedAt) ?? normalizeIsoDate(input.updatedAt);
  }

  // Never fall back to sync/pull time for external tasks that lack a source date.
  return null;
}

/**
 * Resolves the incremental pull watermark (`since` ISO timestamp) from an integration's
 * `lastSyncedAt` timestamp, subtracting a 2-minute clock-skew overlap so updates right on
 * the sync boundary are never dropped. Returns `null` on first sync or when `fullSync` is set.
 */
export function resolveIncrementalSince(
  lastSyncedAt: Date | string | null | undefined,
  fullSync?: boolean,
): string | null {
  if (fullSync || !lastSyncedAt) return null;
  const parsed = lastSyncedAt instanceof Date ? lastSyncedAt : new Date(lastSyncedAt);
  const ms = parsed.getTime();
  if (Number.isNaN(ms)) return null;
  return new Date(Math.max(0, ms - INCREMENTAL_SKEW_MS)).toISOString();
}

function appendQueryParam(rawUrl: string, key: string, value: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.searchParams.has(key)) {
      parsed.searchParams.set(key, value);
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export interface ConnectorSyncOutput {
  tasks: NormalizedExternalTask[];
  updatedCredentials: string | null;
  githubLogin?: string | null;
}

export class ConnectorError extends Schema.TaggedError<ConnectorError>()("ConnectorError", {
  provider: Schema.String,
  message: Schema.String,
}) {}

function parseConfigJson(raw: string | null): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function fetchJiraTasks(
  cfg: ConnectorConfig,
  authHeaders: Record<string, string>,
): Promise<NormalizedExternalTask[]> {
  const sinceIso = resolveIncrementalSince(cfg.lastSyncedAt, cfg.fullSync);
  return fetchJiraFilteredTasks({
    endpointUrl: cfg.endpointUrl,
    configJson: cfg.configJson,
    authHeaders,
    filterConfig: cfg.filterConfig ?? null,
    sinceIso,
  });
}

async function fetchGithubTasks(
  cfg: ConnectorConfig,
  authHeaders: Record<string, string>,
): Promise<{ tasks: NormalizedExternalTask[]; login: string | null }> {
  const extra = parseConfigJson(cfg.configJson);
  const fc = cfg.filterConfig ?? null;
  const days =
    typeof fc?.days === "number" ? fc.days : typeof extra.days === "number" ? extra.days : 30;
  const repos =
    fc?.repos && fc.repos.length > 0
      ? [...fc.repos]
      : Array.isArray(extra.repos)
        ? extra.repos.filter((r): r is string => typeof r === "string")
        : undefined;
  const orgs = fc?.orgs && fc.orgs.length > 0 ? [...fc.orgs] : undefined;
  const labels = fc?.labels && fc.labels.length > 0 ? [...fc.labels] : undefined;
  const excludeLabels =
    fc?.excludeLabels && fc.excludeLabels.length > 0 ? [...fc.excludeLabels] : undefined;
  const customQuery = fc?.customQuery?.trim() || undefined;
  const includePrs = typeof fc?.includePrs === "boolean" ? fc.includePrs : true;
  const includeIssues =
    typeof fc?.includeIssues === "boolean"
      ? fc.includeIssues
      : typeof extra.includeIssues === "boolean"
        ? extra.includeIssues
        : true;
  const onlyAuthored = typeof fc?.onlyAuthored === "boolean" ? fc.onlyAuthored : true;
  const sinceIso = resolveIncrementalSince(cfg.lastSyncedAt, cfg.fullSync);

  // Use rich GraphQL PR + Issue sync when authenticated with GitHub
  if (
    authHeaders.Authorization &&
    (!cfg.endpointUrl || /api\.github\.com/i.test(cfg.endpointUrl))
  ) {
    const batch = await fetchGitHubPullRequestsAndIssues({
      authHeaders,
      days,
      repos,
      orgs,
      labels,
      excludeLabels,
      customQuery,
      includePrs,
      includeIssues,
      onlyAuthored,
      since: sinceIso,
    });
    return { tasks: [...batch.prs, ...batch.issues], login: batch.login };
  }

  // Fallback for custom GitHub-compatible REST endpoints (skip assigned PRs authored by others)
  const baseEndpoint =
    cfg.endpointUrl?.trim() ||
    "https://api.github.com/issues?filter=assigned&state=open&per_page=30";
  const endpoint = sinceIso ? appendQueryParam(baseEndpoint, "since", sinceIso) : baseEndpoint;
  const res = await fetch(endpoint, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "TrackerDo-Worker/0.1",
      ...authHeaders,
    },
  });
  if (!res.ok) {
    throw new Error(`GitHub API returned ${res.status}`);
  }
  const items = (await res.json()) as Array<{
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
    [...(repos ?? []), ...(orgs ?? [])].map((r) => r.trim().toLowerCase()).filter(Boolean),
  );
  const tasks: NormalizedExternalTask[] = items
    .filter((item) => !item.pull_request)
    .filter((item) => {
      if (allowedRepos.size === 0) return true;
      const repo = item.repository?.full_name?.toLowerCase() ?? "";
      if (!repo) return false;
      const orgName = repo.split("/")[0] ?? "";
      return allowedRepos.has(repo) || allowedRepos.has(orgName);
    })
    .map((item) => {
      const createdAt = normalizeIsoDate(item.created_at);
      const updatedAt = normalizeIsoDate(item.updated_at);
      const sourceDate = createdAt ?? updatedAt;
      return {
        provider: "github",
        externalId: formatGitHubExternalId(item.repository?.full_name, item.number),
        title: item.title,
        status: item.state,
        url: item.html_url ?? null,
        metadataJson: JSON.stringify({
          kind: "github_issue",
          isPr: false,
          repo: item.repository?.full_name ?? null,
          number: item.number,
          ...(createdAt ? { createdAt } : {}),
          ...(updatedAt ? { updatedAt } : {}),
          sourceDate,
        }),
        mcpServerName: null,
        sourceDate,
      };
    });
  return { tasks, login: typeof extra.login === "string" ? extra.login : null };
}

export async function fetchGoogleTaskLists(
  authHeaders: Record<string, string>,
): Promise<ProviderResourceOption[]> {
  const res = await fetch("https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=50", {
    headers: {
      Accept: "application/json",
      ...authHeaders,
    },
  });
  if (!res.ok) {
    throw new Error(`Google Tasks Lists API returned HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    items?: Array<{ id?: string; title?: string; updated?: string }>;
  };
  return (data.items ?? [])
    .filter((item): item is { id: string; title: string; updated?: string } =>
      Boolean(item.id && item.title),
    )
    .map((item) => ({
      id: item.id,
      name: item.title,
      kind: "gtasks_list" as const,
      subtitle: "Google Tasks list",
      metaJson: null,
    }));
}

async function fetchGoogleTasks(
  cfg: ConnectorConfig,
  authHeaders: Record<string, string>,
): Promise<NormalizedExternalTask[]> {
  const sinceIso = resolveIncrementalSince(cfg.lastSyncedAt, cfg.fullSync);
  const taskListIds = (cfg.filterConfig?.taskListIds ?? []).filter((id) => Boolean(id.trim()));
  const taskListNames = cfg.filterConfig?.taskListNames ?? [];

  const endpoints: Array<{ url: string; listId: string | null; listName: string | null }> =
    taskListIds.length > 0
      ? taskListIds.map((listId, idx) => ({
          url: `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(listId)}/tasks?showCompleted=false&maxResults=30`,
          listId,
          listName: taskListNames[idx] ?? null,
        }))
      : [
          {
            url:
              cfg.endpointUrl?.trim() ||
              "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false&maxResults=30",
            listId: null,
            listName: null,
          },
        ];

  const allTasks: NormalizedExternalTask[] = [];
  const seen = new Set<string>();

  for (const target of endpoints) {
    const endpoint = sinceIso ? appendQueryParam(target.url, "updatedMin", sinceIso) : target.url;
    const res = await fetch(endpoint, {
      headers: {
        Accept: "application/json",
        ...authHeaders,
      },
    });
    if (!res.ok) {
      const errSnippet = (await res.text().catch(() => ""))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 140);
      throw new Error(
        `Google Tasks API returned HTTP ${res.status}${errSnippet ? `: ${errSnippet}` : ""}${res.status === 401 || res.status === 403 ? " — reconnect Google Tasks." : ""}`,
      );
    }
    const data = (await res.json()) as {
      items?: Array<{
        id: string;
        title?: string;
        status?: string;
        webViewLink?: string;
        due?: string;
        updated?: string;
      }>;
    };
    for (const item of data.items ?? []) {
      if (!item.title || seen.has(item.id)) continue;
      seen.add(item.id);
      const sourceDate = normalizeIsoDate(item.updated ?? item.due);
      const meta: Record<string, unknown> = {};
      if (item.due) meta.due = item.due;
      if (sourceDate) meta.sourceDate = sourceDate;
      if (target.listId) meta.taskListId = target.listId;
      if (target.listName) meta.taskListName = target.listName;
      allTasks.push({
        provider: "gtasks",
        externalId: item.id,
        title: item.title ?? "Untitled task",
        status: item.status ?? "needsAction",
        url: item.webViewLink ?? null,
        metadataJson: Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
        mcpServerName: null,
        sourceDate,
      });
    }
  }
  return allTasks;
}

interface RawMcpTask {
  id?: string | number;
  externalId?: string;
  key?: string;
  identifier?: string;
  title?: string;
  name?: string;
  summary?: string;
  subject?: string;
  checkName?: string;
  monitorName?: string;
  controlName?: string;
  incidentTitle?: string;
  label?: string;
  description?: string;
  status?: string;
  state?: string;
  checkStatus?: string;
  health?: string;
  severity?: string;
  result?: string;
  workflowStatus?: string;
  url?: string;
  html_url?: string;
  htmlUrl?: string;
  webUrl?: string;
  permalink?: string;
  link?: string;
  sourceDate?: string;
  source_date?: string;
  createdAt?: string;
  created_at?: string;
  created?: string;
  updatedAt?: string;
  updated_at?: string;
  modifiedAt?: string;
  date?: string;
  startsAt?: string;
  starts_at?: string;
  meetingDate?: string;
  meeting_date?: string;
  timestamp?: string;
  [key: string]: unknown;
}

const MCP_ARRAY_PRIORITY_KEYS = [
  "tasks",
  "items",
  "issues",
  "todos",
  "checks",
  "monitors",
  "controls",
  "incidents",
  "risks",
  "alerts",
  "findings",
  "tickets",
  "reviews",
  "actions",
  "approvals",
  "requests",
  "records",
  "results",
  "entries",
  "nodes",
  "data",
] as const;

function readDotPath(obj: unknown, path: string | null | undefined): unknown {
  if (!path?.trim() || !obj || typeof obj !== "object") return undefined;
  let current: unknown = obj;
  for (const part of path.trim().split(".")) {
    if (!part) continue;
    if (!current || typeof current !== "object" || Array.isArray(current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function findObjectArray(payload: Record<string, unknown>): RawMcpTask[] | null {
  for (const key of MCP_ARRAY_PRIORITY_KEYS) {
    const val = payload[key];
    if (Array.isArray(val) && val.some((x) => x && typeof x === "object" && !Array.isArray(x))) {
      return val as RawMcpTask[];
    }
  }
  for (const val of Object.values(payload)) {
    if (Array.isArray(val) && val.some((x) => x && typeof x === "object" && !Array.isArray(x))) {
      return val as RawMcpTask[];
    }
  }
  for (const nestedKey of ["data", "result", "payload", "response"]) {
    const nested = payload[nestedKey];
    if (nested && typeof nested === "object" && !Array.isArray(nested)) {
      const inner = findObjectArray(nested as Record<string, unknown>);
      if (inner) return inner;
    }
  }
  return null;
}

function readStringField(
  item: RawMcpTask,
  preferredField: string | null | undefined,
  fallbacks: readonly string[],
): string | null {
  if (preferredField?.trim()) {
    const mapped = readDotPath(item, preferredField) ?? item[preferredField.trim()];
    if (typeof mapped === "string" && mapped.trim()) return mapped.trim();
    if (typeof mapped === "number") return String(mapped);
  }
  for (const key of fallbacks) {
    const val = item[key];
    if (typeof val === "string" && val.trim()) return val.trim();
    if (typeof val === "number") return String(val);
  }
  return null;
}

function normalizeMcpPayload(
  payload: unknown,
  serverName: string,
  sinceMs: number | null = null,
  options?: {
    fieldMap?: McpSyncPlanFieldMap;
    stepLabel?: string;
    idPrefix?: string;
  },
): NormalizedExternalTask[] {
  const fieldMap = options?.fieldMap;
  let rawItems: RawMcpTask[] = [];
  if (Array.isArray(payload)) {
    rawItems = payload as RawMcpTask[];
  } else if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    const mappedItems = fieldMap?.itemsPath ? readDotPath(obj, fieldMap.itemsPath) : undefined;
    if (Array.isArray(mappedItems)) {
      rawItems = mappedItems as RawMcpTask[];
    } else if (obj.structuredContent && typeof obj.structuredContent === "object") {
      return normalizeMcpPayload(obj.structuredContent, serverName, sinceMs, options);
    } else if (
      Array.isArray(obj.content) &&
      obj.content.some(
        (b) =>
          b &&
          typeof b === "object" &&
          (b as { type?: unknown }).type === "text" &&
          typeof (b as { text?: unknown }).text === "string",
      )
    ) {
      for (const block of obj.content as Array<{ type?: string; text?: string }>) {
        if (block.type === "text" && block.text) {
          try {
            const parsed = JSON.parse(block.text) as unknown;
            const normalized = normalizeMcpPayload(parsed, serverName, sinceMs, options);
            if (normalized.length > 0) return normalized;
          } catch {
            const lines = block.text
              .split(/\r?\n/)
              .map((l) => l.replace(/^[-*•]\s*(\[[ xX]\]\s*)?/, "").trim())
              .filter((l) => l.length >= 4);
            if (lines.length > 0) {
              const prefix = options?.idPrefix ? `${options.idPrefix}-` : "MCP-";
              return lines.slice(0, 30).map((line, idx) => ({
                provider: "mcp" as const,
                externalId: `${prefix}${idx + 1}`,
                title: line.slice(0, 160),
                status: "open",
                url: null,
                metadataJson: JSON.stringify({
                  server: serverName,
                  ...(options?.stepLabel ? { sourceTool: options.stepLabel } : {}),
                }),
                mcpServerName: serverName,
              }));
            }
          }
        }
      }
    } else {
      const detectedArray = findObjectArray(obj);
      if (detectedArray) {
        rawItems = detectedArray;
      }
    }
  }

  return rawItems
    .filter((item) => item && typeof item === "object" && !Array.isArray(item))
    .map((item, idx) => {
      const title = readStringField(item, fieldMap?.titleField, [
        "title",
        "name",
        "summary",
        "subject",
        "checkName",
        "monitorName",
        "controlName",
        "incidentTitle",
        "label",
        "description",
      ]);
      return { item, idx, title };
    })
    .filter(({ title }) => Boolean(title))
    .filter(({ item }) => {
      if (sinceMs === null) return true;
      const rawTs = readStringField(item, fieldMap?.dateField, [
        "updatedAt",
        "updated_at",
        "modifiedAt",
        "sourceDate",
        "source_date",
        "createdAt",
        "created_at",
        "created",
        "date",
        "startsAt",
        "starts_at",
        "meetingDate",
        "meeting_date",
        "timestamp",
      ]);
      if (!rawTs) return true;
      const parsedMs = Date.parse(rawTs);
      return Number.isNaN(parsedMs) || parsedMs >= sinceMs;
    })
    .slice(0, 60)
    .map(({ item, idx, title }) => {
      const sourceDate = normalizeIsoDate(
        readStringField(item, fieldMap?.dateField, [
          "sourceDate",
          "source_date",
          "createdAt",
          "created_at",
          "created",
          "date",
          "startsAt",
          "starts_at",
          "meetingDate",
          "meeting_date",
          "timestamp",
          "updatedAt",
          "updated_at",
          "modifiedAt",
        ]),
      );
      const rawId =
        readStringField(item, fieldMap?.idField, [
          "externalId",
          "key",
          "identifier",
          "id",
          "checkId",
          "monitorId",
          "controlId",
          "incidentId",
        ]) ?? `MCP-${idx + 1}`;
      const externalId = options?.idPrefix ? `${options.idPrefix}:${rawId}` : rawId;
      const status =
        readStringField(item, fieldMap?.statusField, [
          "status",
          "state",
          "checkStatus",
          "workflowStatus",
          "health",
          "result",
          "severity",
        ]) ?? "open";
      const url = readStringField(item, fieldMap?.urlField, [
        "url",
        "html_url",
        "htmlUrl",
        "webUrl",
        "permalink",
        "link",
      ]);
      const priority = readStringField(item, fieldMap?.priorityField, ["priority", "severity"]);

      return {
        provider: "mcp" as const,
        externalId,
        title: (title ?? "MCP Task").slice(0, 220),
        status,
        url,
        metadataJson: JSON.stringify({
          server: serverName,
          ...(options?.stepLabel ? { sourceTool: options.stepLabel } : {}),
          ...(priority ? { priority } : {}),
          ...(sourceDate ? { sourceDate } : {}),
        }),
        mcpServerName: serverName,
        sourceDate,
      };
    });
}

async function fetchCustomMcpTasks(
  cfg: ConnectorConfig,
  authHeaders: Record<string, string>,
): Promise<NormalizedExternalTask[]> {
  if (!cfg.endpointUrl) {
    throw new Error("Custom MCP endpointUrl is required");
  }
  const parsedCfg = parseConfigJson(cfg.configJson) as {
    tools?: DiscoveredMcpTool[];
    syncPlan?: McpSyncPlan | null;
  };
  const availableTools = Array.isArray(parsedCfg.tools) ? parsedCfg.tools : [];
  const syncPlan =
    parsedCfg.syncPlan && typeof parsedCfg.syncPlan === "object" ? parsedCfg.syncPlan : null;

  const requestedTool = cfg.filterConfig?.toolName?.trim() || cfg.toolName?.trim() || "";
  const effectiveTool =
    availableTools.length > 0 ? resolveValidMcpTool(requestedTool, availableTools) : requestedTool;

  if (effectiveTool === MCP_BRAIN_ONLY_TOOL || !effectiveTool) {
    return [];
  }
  if (effectiveTool === MCP_AI_SYNC_TOOL && (!syncPlan || syncPlan.mode === "brain_only")) {
    return [];
  }

  let toolArgs: Record<string, unknown> = {};
  if (cfg.filterConfig?.toolArgsJson?.trim()) {
    try {
      const parsed = JSON.parse(cfg.filterConfig.toolArgsJson) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        toolArgs = parsed as Record<string, unknown>;
      }
    } catch {
      // ignore malformed override args
    }
  }
  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2025-03-26",
    ...authHeaders,
  };

  let sessionId: string | null = null;
  try {
    const initRes = await fetch(cfg.endpointUrl, {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "TrackerDo", version: "0.1.0" },
        },
      }),
    });
    sessionId = initRes.headers.get("mcp-session-id");
    if (initRes.ok) {
      await initRes.text().catch(() => "");
      await fetch(cfg.endpointUrl, {
        method: "POST",
        headers: sessionId ? { ...baseHeaders, "Mcp-Session-Id": sessionId } : baseHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      }).catch(() => undefined);
    }
  } catch {
    // Stateless servers may skip initialize
  }

  const sinceIso = resolveIncrementalSince(cfg.lastSyncedAt, cfg.fullSync);
  const sinceMs = sinceIso ? Date.parse(sinceIso) : null;
  const effectiveSinceMs = sinceMs !== null && !Number.isNaN(sinceMs) ? sinceMs : null;
  const callHeaders = sessionId ? { ...baseHeaders, "Mcp-Session-Id": sessionId } : baseHeaders;
  const endpointUrl = cfg.endpointUrl;
  let nextRpcId = 2;

  const invokeTool = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    const rpcRes = await fetch(endpointUrl, {
      method: "POST",
      headers: callHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextRpcId++,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    if (!rpcRes.ok) {
      const errSnippet = (await rpcRes.text().catch(() => ""))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 140);
      if (rpcRes.status === 401 || rpcRes.status === 403) {
        throw new Error(
          `MCP server "${cfg.displayName}" unauthorized (HTTP ${rpcRes.status})${errSnippet ? `: ${errSnippet}` : ""}. Reconnect this MCP server to refresh credentials.`,
        );
      }
      throw new Error(
        `MCP server "${cfg.displayName}" returned HTTP ${rpcRes.status}${errSnippet ? `: ${errSnippet}` : ""}`,
      );
    }
    const rpcJson = (await parseMcpResponseBody(rpcRes)) as {
      result?: unknown;
      error?: { message?: string };
    };
    if (rpcJson.error) {
      throw new Error(rpcJson.error.message || `MCP tool "${name}" failed`);
    }
    return rpcJson.result ?? rpcJson;
  };

  if (effectiveTool === MCP_AI_SYNC_TOOL && syncPlan) {
    const readOnlyToolSet = new Set(
      availableTools
        .filter((t) => isReadOnlyMcpTool({ name: t.name, readOnly: t.readOnly }))
        .map((t) => t.name),
    );
    const steps = syncPlan.steps
      .filter((s) => s.toolName && (readOnlyToolSet.size === 0 || readOnlyToolSet.has(s.toolName)))
      .slice(0, 3);
    if (steps.length === 0) return [];

    const deduped = new Map<string, NormalizedExternalTask>();
    let lastErr: Error | null = null;
    let succeededSteps = 0;

    for (const step of steps) {
      try {
        const mergedArgs = { ...(step.arguments ?? {}), ...toolArgs };
        const result = await invokeTool(step.toolName, mergedArgs);
        succeededSteps += 1;
        const normalized = normalizeMcpPayload(result, cfg.displayName, effectiveSinceMs, {
          fieldMap: step.fieldMap,
          stepLabel: step.label || step.toolName,
          idPrefix: steps.length > 1 ? step.toolName : undefined,
        });
        for (const task of normalized) {
          if (!deduped.has(task.externalId)) {
            deduped.set(task.externalId, task);
          }
        }
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (succeededSteps === 0 && lastErr) {
      throw lastErr;
    }
    return Array.from(deduped.values());
  }

  const singleResult = await invokeTool(effectiveTool, toolArgs);
  return normalizeMcpPayload(singleResult, cfg.displayName, effectiveSinceMs, {
    stepLabel: effectiveTool,
  });
}

export function fetchTasksWithRefresh(
  cfg: ConnectorConfig,
): Effect.Effect<ConnectorSyncOutput, ConnectorError> {
  return Effect.tryPromise({
    try: async () => {
      const refreshed = await refreshOAuthIfNeeded(cfg.credentials, {
        onRefreshed: cfg.onCredentialsRefreshed,
      });
      if (refreshed.isExpired && refreshed.refreshError) {
        throw new Error(refreshed.refreshError);
      }
      if (
        refreshed.isExpired &&
        refreshed.creds.kind === "oauth" &&
        !refreshed.creds.refreshToken
      ) {
        throw new Error(
          `OAuth session for "${cfg.displayName}" expired and cannot be refreshed automatically. Please reconnect.`,
        );
      }
      const { creds, updatedRaw } = refreshed;
      const authHeaders = buildAuthorizationHeader(creds);

      let tasks: NormalizedExternalTask[];
      let githubLogin: string | null = null;
      switch (cfg.provider) {
        case "jira":
          tasks = await fetchJiraTasks(cfg, authHeaders);
          break;
        case "github": {
          const ghOut = await fetchGithubTasks(cfg, authHeaders);
          tasks = ghOut.tasks;
          githubLogin = ghOut.login;
          break;
        }
        case "gtasks":
          tasks = await fetchGoogleTasks(cfg, authHeaders);
          break;
        case "mcp":
          tasks = await fetchCustomMcpTasks(cfg, authHeaders);
          break;
        case "devin":
        case "t3code":
        case "slack":
        case "spotify":
          tasks = [];
          break;
      }

      return { tasks, updatedCredentials: updatedRaw, githubLogin };
    },
    catch: (cause) =>
      new ConnectorError({
        provider: cfg.provider,
        message: cause instanceof Error ? cause.message : "Connector sync failed",
      }),
  });
}

export function fetchTasksFromConnector(
  cfg: ConnectorConfig,
): Effect.Effect<NormalizedExternalTask[], ConnectorError> {
  return fetchTasksWithRefresh(cfg).pipe(Effect.map((out) => out.tasks));
}
