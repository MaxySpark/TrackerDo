import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type {
  AiConfigView,
  AiProviderKind,
  BrainAnswer,
  BrainHistoryTurn,
  BrainMcpSource,
  BrainTaskMatch,
  BrainThread,
  CommunicationProfile,
  IntegrationProvider,
  ProjectUpdateDraftResult,
  ProjectUpdateTone,
  SearchHit,
  SimilarTaskCompact,
  SimilarTaskPairSuggestion,
  SimilarTaskSuggestion,
  StandupDraftResult,
  StandupWorkLink,
  TaskLinkRelation,
  TaskPriority,
  UpdateAiConfigInput,
} from "@trackerdo/api-contract";
import type { ProjectRow } from "@trackerdo/db";
import {
  buildTemporalContextSummary,
  dayOfWeekOfDateIso,
  formatInstantInTimeZone,
  formatRolloverHourLabel,
  fuseHybridHits,
  shiftDateIso,
  synthesizeGroundedAnswer,
  todayWorkdayIso,
  workdayIsoInTimeZone,
  workdayRangeBoundsUtc,
} from "@trackerdo/domain";
import {
  assertSafeExternalUrl,
  formatStandupSlackMessage,
  isLocalApiOrigin,
} from "@trackerdo/integrations";
import { generateText, type LanguageModel, stepCountIs, type ToolSet, tool } from "ai";
import { z } from "zod";
import type { ApiEnv } from "./env.js";
import {
  createInAppNotification,
  dispatchSlackReminder,
  dispatchTaskToDevin,
} from "./integration-helpers.js";
import {
  buildCompactMcpCatalog,
  callReadOnlyMcpToolCached,
  getMcpToolSchemaForBrain,
  type LiveMcpCallBudget,
  loadConnectedBrainMcpServers,
} from "./mcp-brain.js";
import { searchConnectedMeetingMcp } from "./mcp-meeting-importer.js";
import {
  computeProjectHoursBreakdown,
  ensureUserDefaultProject,
  listUserProjectSummaries,
  loadProjectBindingsWithIntegrations,
} from "./project-helpers.js";
import { searchUserVectors } from "./rag-store.js";
import { loadUserTimePrefs } from "./time-prefs.js";
import { sanitizeFts5Query } from "./utils.js";

export interface StoredUserAiPrefs {
  provider: AiProviderKind;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}

interface FtsRow {
  id: string;
  date: string;
  snippet: string;
  rank: number;
  hours_logged: number;
}

interface WorklogBasicRow {
  id: string;
  date: string;
  content_markdown?: string;
  content_text: string;
  hours_logged: number;
  mood: string;
  leave_duration: string;
  private_next_note: string;
}

interface TaskBasicRow {
  id: string;
  provider: string;
  external_id: string;
  title: string;
  status: string;
  url?: string | null;
  description?: string | null;
  priority?: string | null;
  due_date?: string | null;
  merged_sources_json?: string | null;
  metadata_json: string | null;
  mcp_server_name: string | null;
  updated_at?: number | null;
}

export function aiPrefsKey(userId: string): string {
  return `ai:prefs:${userId}`;
}

export async function loadUserAiPrefs(
  kv: KVNamespace,
  userId: string,
): Promise<StoredUserAiPrefs | null> {
  const raw = await kv.get(aiPrefsKey(userId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredUserAiPrefs;
  } catch {
    return null;
  }
}

export async function saveUserAiPrefs(
  kv: KVNamespace,
  userId: string,
  input: UpdateAiConfigInput,
): Promise<StoredUserAiPrefs> {
  const existing = await loadUserAiPrefs(kv, userId);
  const next: StoredUserAiPrefs = {
    provider: input.provider,
    model: input.model?.trim() || undefined,
    baseUrl: input.baseUrl?.trim() || undefined,
    apiKey: input.apiKey !== undefined ? input.apiKey.trim() || undefined : existing?.apiKey,
  };
  await kv.put(aiPrefsKey(userId), JSON.stringify(next));
  return next;
}

interface ResolvedAiRuntime {
  configuredProvider: AiProviderKind;
  resolvedProvider: "gemini" | "ollama" | "openai-compat" | "local-fts5";
  modelId: string;
  baseUrl: string | null;
  hasApiKey: boolean;
  envGeminiConfigured: boolean;
  model: LanguageModel | null;
}

export function validateAiBaseUrl(
  rawUrl: string | null | undefined,
  env: Pick<ApiEnv, "BETTER_AUTH_URL">,
): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  const parsed = assertSafeExternalUrl(trimmed, {
    allowLocalHttp: isLocalApiOrigin(env.BETTER_AUTH_URL),
    label: "AI Base URL",
  });
  return parsed.toString().replace(/\/+$/, "");
}

export function resolveAiRuntime(env: ApiEnv, prefs: StoredUserAiPrefs | null): ResolvedAiRuntime {
  const envGeminiKey = env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || "";
  const envProviderRaw = (env.AI_PROVIDER?.trim().toLowerCase() || "auto") as AiProviderKind;
  const configuredProvider: AiProviderKind = prefs?.provider ?? envProviderRaw;
  const allowLocalHttp = isLocalApiOrigin(env.BETTER_AUTH_URL);

  const userKey = prefs?.apiKey?.trim() || "";
  const envApiKey = env.AI_API_KEY?.trim() || "";
  const rawUserCustomBaseUrl = prefs?.baseUrl?.trim() || "";
  let safeUserCustomBaseUrl = "";
  if (rawUserCustomBaseUrl) {
    try {
      safeUserCustomBaseUrl = validateAiBaseUrl(rawUserCustomBaseUrl, env) ?? "";
    } catch {
      // Stored custom URL fails SSRF/scheme validation — refuse to send requests to it
      return {
        configuredProvider,
        resolvedProvider: "local-fts5",
        modelId: "d1-fts5-extractive",
        baseUrl: null,
        hasApiKey: Boolean(userKey || envGeminiKey || envApiKey),
        envGeminiConfigured: Boolean(envGeminiKey),
        model: null,
      };
    }
  }
  const envBaseUrl = env.AI_BASE_URL?.trim() || "";
  const effectiveBaseUrl = safeUserCustomBaseUrl || envBaseUrl;

  // Determine effective provider
  let target: "gemini" | "ollama" | "openai-compat" | "local-fts5";
  if (configuredProvider === "local-fts5") {
    target = "local-fts5";
  } else if (configuredProvider === "gemini") {
    // Never forward server-side GOOGLE_GENERATIVE_AI_API_KEY to a user-supplied custom baseUrl
    const effectiveGeminiKey = safeUserCustomBaseUrl ? userKey : userKey || envGeminiKey;
    target = effectiveGeminiKey ? "gemini" : "local-fts5";
  } else if (configuredProvider === "ollama") {
    target = effectiveBaseUrl || allowLocalHttp ? "ollama" : "local-fts5";
  } else if (configuredProvider === "openai-compat") {
    target = effectiveBaseUrl ? "openai-compat" : "local-fts5";
  } else {
    // "auto": Gemini if key exists -> OpenAI-compatible/Ollama if AI_BASE_URL set -> zero-key local-fts5
    const effectiveGeminiKey = safeUserCustomBaseUrl ? userKey : userKey || envGeminiKey;
    if (effectiveGeminiKey) {
      target = "gemini";
    } else if (effectiveBaseUrl) {
      target = effectiveBaseUrl.includes("11434") ? "ollama" : "openai-compat";
    } else {
      target = "local-fts5";
    }
  }

  if (target === "gemini") {
    const apiKey = safeUserCustomBaseUrl ? userKey : userKey || envGeminiKey;
    const modelId = prefs?.model || env.AI_MODEL?.trim() || "gemini-helium";
    const baseURL = safeUserCustomBaseUrl || env.AI_GATEWAY_URL?.trim() || undefined;
    const google = createGoogleGenerativeAI({ apiKey, baseURL });
    return {
      configuredProvider,
      resolvedProvider: "gemini",
      modelId,
      baseUrl: baseURL ?? null,
      hasApiKey: Boolean(apiKey),
      envGeminiConfigured: Boolean(envGeminiKey),
      model: google(modelId),
    };
  }

  if (target === "ollama") {
    const baseURL = effectiveBaseUrl || "http://127.0.0.1:11434/v1";
    const modelId = prefs?.model || env.AI_MODEL?.trim() || "qwen2.5:7b";
    // Never forward server-side AI_API_KEY to a user-supplied custom baseUrl
    const apiKey = safeUserCustomBaseUrl ? userKey || "ollama" : userKey || envApiKey || "ollama";
    const ollama = createOpenAICompatible({
      name: "ollama",
      baseURL,
      apiKey,
    });
    return {
      configuredProvider,
      resolvedProvider: "ollama",
      modelId,
      baseUrl: baseURL,
      hasApiKey: Boolean(safeUserCustomBaseUrl ? userKey : userKey || envApiKey),
      envGeminiConfigured: Boolean(envGeminiKey),
      model: ollama.chatModel(modelId),
    };
  }

  if (target === "openai-compat") {
    const baseURL = effectiveBaseUrl || "http://127.0.0.1:3000/v1";
    const modelId = prefs?.model || env.AI_MODEL?.trim() || "qwen2.5:7b";
    // Never forward server-side AI_API_KEY to a user-supplied custom baseUrl
    const apiKey = safeUserCustomBaseUrl
      ? userKey || "custom-key"
      : userKey || envApiKey || "local-key";
    const compat = createOpenAICompatible({
      name: "openai-compat",
      baseURL,
      apiKey,
    });
    return {
      configuredProvider,
      resolvedProvider: "openai-compat",
      modelId,
      baseUrl: baseURL,
      hasApiKey: Boolean(safeUserCustomBaseUrl ? userKey : userKey || envApiKey),
      envGeminiConfigured: Boolean(envGeminiKey),
      model: compat.chatModel(modelId),
    };
  }

  return {
    configuredProvider,
    resolvedProvider: "local-fts5",
    modelId: "d1-fts5-extractive",
    baseUrl: effectiveBaseUrl || null,
    hasApiKey: Boolean(userKey || envGeminiKey || envApiKey),
    envGeminiConfigured: Boolean(envGeminiKey),
    model: null,
  };
}

export function toAiConfigView(runtime: ResolvedAiRuntime): AiConfigView {
  return {
    provider: runtime.configuredProvider,
    resolvedProvider: runtime.resolvedProvider,
    model: runtime.modelId,
    baseUrl: runtime.baseUrl,
    hasApiKey: runtime.hasApiKey,
    envGeminiConfigured: runtime.envGeminiConfigured,
  };
}

const FTS_QUESTION_STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "but",
  "for",
  "with",
  "from",
  "into",
  "onto",
  "about",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "how",
  "did",
  "does",
  "do",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "has",
  "have",
  "had",
  "can",
  "could",
  "should",
  "would",
  "will",
  "my",
  "me",
  "our",
  "we",
  "you",
  "your",
  "this",
  "that",
  "these",
  "those",
  "in",
  "on",
  "at",
  "to",
  "of",
  "by",
  "it",
  "its",
  "any",
  "all",
  "find",
  "show",
  "list",
  "tell",
  "check",
  "status",
]);

function buildRelaxedFts5OrQuery(raw: string): string {
  const cleaned = raw.replace(/["'*()^:?.,!;/\\]/g, " ").trim();
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !FTS_QUESTION_STOP_WORDS.has(t.toLowerCase()))
    .slice(0, 10);
  if (tokens.length === 0) return "";
  return tokens.map((token) => `"${token}"*`).join(" OR ");
}

export async function runD1FtsSearch(
  rawDb: D1Database,
  userId: string,
  rawQuery: string,
  limit: number,
  fromDate?: string,
  toDate?: string,
  projectId?: string | null,
): Promise<SearchHit[]> {
  const strictQuery = sanitizeFts5Query(rawQuery);
  const relaxedQuery = buildRelaxedFts5OrQuery(rawQuery);
  if (!strictQuery && !relaxedQuery) return [];
  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;

  const execFts = async (ftsQuery: string): Promise<SearchHit[]> => {
    const clauses = ["worklogs_fts MATCH ?1", "w.user_id = ?2"];
    const binds: unknown[] = [ftsQuery, userId];

    if (scopedProjectId) {
      binds.push(scopedProjectId);
      clauses.push(`w.project_id = ?${binds.length}`);
    }
    if (fromDate && /^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      binds.push(fromDate);
      clauses.push(`w.date >= ?${binds.length}`);
    }
    if (toDate && /^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      binds.push(toDate);
      clauses.push(`w.date <= ?${binds.length}`);
    }
    binds.push(limit);

    const sql = `SELECT w.id, w.date, snippet(worklogs_fts, 3, '[', ']', '…', 20) AS snippet, bm25(worklogs_fts) AS rank, w.hours_logged
       FROM worklogs_fts
       JOIN worklogs w ON worklogs_fts.worklog_id = w.id
       WHERE ${clauses.join(" AND ")}
       ORDER BY rank
       LIMIT ?${binds.length}`;

    const result = await rawDb
      .prepare(sql)
      .bind(...binds)
      .all<FtsRow>();
    return (result.results ?? []).map((row) => ({
      worklogId: row.id,
      date: row.date,
      snippet: row.snippet || "",
      score: Math.round((1 / (1 + Math.abs(row.rank ?? 0))) * 1000) / 1000,
      source: "fts5" as const,
      hoursLogged: row.hours_logged ?? 0,
    }));
  };

  if (strictQuery) {
    const strictHits = await execFts(strictQuery);
    if (strictHits.length > 0 || !relaxedQuery || relaxedQuery === strictQuery) {
      return strictHits;
    }
  }
  return relaxedQuery ? execFts(relaxedQuery) : [];
}

interface TaskFtsRow {
  id: string;
  provider: string;
  external_id: string;
  title: string;
  status: string;
  url: string | null;
  description: string | null;
  mcp_server_name: string | null;
  snippet: string | null;
  rank: number;
}

/**
 * Full-text search across all synced tasks (Jira, GitHub PRs/Issues, Google Tasks, Custom MCP)
 * using D1 `external_tasks_fts` with graceful fallback to SQL LIKE if FTS5 table is not yet present.
 */
export async function runD1TaskFtsSearch(
  rawDb: D1Database,
  userId: string,
  rawQuery: string,
  limit: number,
  provider?: string,
  projectId?: string | null,
): Promise<BrainTaskMatch[]> {
  const strictQuery = sanitizeFts5Query(rawQuery);
  const relaxedQuery = buildRelaxedFts5OrQuery(rawQuery);
  if (!strictQuery && !relaxedQuery) return [];
  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;

  const execTaskFts = async (ftsQuery: string): Promise<BrainTaskMatch[]> => {
    const clauses = ["external_tasks_fts MATCH ?1", "t.user_id = ?2"];
    const binds: unknown[] = [ftsQuery, userId];
    if (provider) {
      binds.push(provider);
      clauses.push(`t.provider = ?${binds.length}`);
    }
    if (scopedProjectId) {
      binds.push(scopedProjectId);
      clauses.push(`t.project_id = ?${binds.length}`);
    }
    binds.push(limit);

    const sql = `SELECT
        t.id,
        t.provider,
        t.external_id,
        t.title,
        t.status,
        t.url,
        t.description,
        t.mcp_server_name,
        snippet(external_tasks_fts, -1, '[', ']', '…', 18) AS snippet,
        bm25(external_tasks_fts, 0.0, 0.0, 0.0, 4.0, 5.0, 2.0, 2.5, 1.0) AS rank
      FROM external_tasks_fts
      JOIN external_tasks t ON external_tasks_fts.task_id = t.id
      WHERE ${clauses.join(" AND ")}
      ORDER BY rank
      LIMIT ?${binds.length}`;

    const res = await rawDb
      .prepare(sql)
      .bind(...binds)
      .all<TaskFtsRow>();

    return (res.results ?? []).map((row) => ({
      id: row.id,
      provider: toProviderSafe(row.provider),
      externalId: row.external_id,
      title: row.title,
      status: row.status,
      url: row.url ?? null,
      mcpServerName: row.mcp_server_name ?? null,
      snippet: (row.snippet || row.description || row.title || "").slice(0, 240),
      score: Math.round((1 / (1 + Math.abs(row.rank ?? 0))) * 1000) / 1000,
    }));
  };

  try {
    if (strictQuery) {
      const strictHits = await execTaskFts(strictQuery);
      if (strictHits.length > 0 || !relaxedQuery || relaxedQuery === strictQuery) {
        return strictHits;
      }
    }
    return relaxedQuery ? await execTaskFts(relaxedQuery) : [];
  } catch {
    // Graceful fallback if external_tasks_fts migration hasn't been applied on an older DB
    const tokens = rawQuery
      .replace(/[^a-zA-Z0-9_-]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !FTS_QUESTION_STOP_WORDS.has(t.toLowerCase()))
      .slice(0, 4);
    const firstToken = tokens[0];
    if (!firstToken) return [];
    const likeTerm = `%${firstToken}%`;
    const clauses = [
      "user_id = ?1",
      "(title LIKE ?2 OR external_id LIKE ?2 OR COALESCE(description, '') LIKE ?2 OR COALESCE(mcp_server_name, '') LIKE ?2)",
    ];
    const binds: unknown[] = [userId, likeTerm];
    if (provider) {
      binds.push(provider);
      clauses.push(`provider = ?${binds.length}`);
    }
    if (scopedProjectId) {
      binds.push(scopedProjectId);
      clauses.push(`project_id = ?${binds.length}`);
    }
    binds.push(limit);

    const res = await rawDb
      .prepare(
        `SELECT id, provider, external_id, title, status, url, description, mcp_server_name
         FROM external_tasks
         WHERE ${clauses.join(" AND ")}
         ORDER BY updated_at DESC
         LIMIT ?${binds.length}`,
      )
      .bind(...binds)
      .all<{
        id: string;
        provider: string;
        external_id: string;
        title: string;
        status: string;
        url: string | null;
        description: string | null;
        mcp_server_name: string | null;
      }>();

    return (res.results ?? []).map((row) => ({
      id: row.id,
      provider: toProviderSafe(row.provider),
      externalId: row.external_id,
      title: row.title,
      status: row.status,
      url: row.url ?? null,
      mcpServerName: row.mcp_server_name ?? null,
      snippet: (row.description || row.title || "").slice(0, 240),
      score: 0.5,
    }));
  }
}

function synthesizeLocalAnswerWithTasks(
  question: string,
  worklogHits: readonly SearchHit[],
  taskMatches: readonly BrainTaskMatch[],
): { answer: string; mode: "hybrid" | "fts5" | "vector" } {
  const worklogSynth = synthesizeGroundedAnswer(question, worklogHits);
  if (taskMatches.length === 0) {
    return worklogSynth;
  }

  const taskLines = taskMatches.slice(0, 5).map((t) => {
    const src = t.provider === "mcp" ? (t.mcpServerName ?? "MCP") : t.provider.toUpperCase();
    return `• [${src}] ${t.externalId} (${t.status}): ${t.title}`;
  });

  if (worklogHits.length === 0) {
    return {
      mode: "fts5",
      answer: `Found ${taskMatches.length} matching synced task${taskMatches.length === 1 ? "" : "s"} for "${question}":\n${taskLines.join("\n")}`,
    };
  }

  return {
    mode: worklogSynth.mode,
    answer: `${worklogSynth.answer}\n\nRelated synced tasks (${taskMatches.length}):\n${taskLines.join("\n")}`,
  };
}

export async function runHybridRetrieval(
  rawDb: D1Database,
  kv: KVNamespace,
  userId: string,
  rawQuery: string,
  limit: number,
): Promise<SearchHit[]> {
  const [ftsHits, vectorHits] = await Promise.all([
    runD1FtsSearch(rawDb, userId, rawQuery, limit),
    searchUserVectors(kv, userId, rawQuery, limit).catch(() => []),
  ]);
  return fuseHybridHits(ftsHits, vectorHits, limit);
}

async function fetchRecentWorklogsD1(
  rawDb: D1Database,
  userId: string,
  limit: number,
  projectId?: string | null,
): Promise<WorklogBasicRow[]> {
  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;
  const clauses = ["user_id = ?1"];
  const binds: unknown[] = [userId];
  if (scopedProjectId) {
    binds.push(scopedProjectId);
    clauses.push(`project_id = ?${binds.length}`);
  }
  binds.push(limit);
  const res = await rawDb
    .prepare(
      `SELECT id, date, content_text, hours_logged, mood, leave_duration, private_next_note
       FROM worklogs
       WHERE ${clauses.join(" AND ")}
       ORDER BY date DESC
       LIMIT ?${binds.length}`,
    )
    .bind(...binds)
    .all<WorklogBasicRow>();
  return res.results ?? [];
}

async function fetchWorklogsUpToDateD1(
  rawDb: D1Database,
  userId: string,
  targetDate: string,
  limit: number,
  projectId?: string | null,
): Promise<WorklogBasicRow[]> {
  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;
  const clauses = ["user_id = ?1", "date <= ?2"];
  const binds: unknown[] = [userId, targetDate];
  if (scopedProjectId) {
    binds.push(scopedProjectId);
    clauses.push(`project_id = ?${binds.length}`);
  }
  binds.push(limit);
  const res = await rawDb
    .prepare(
      `SELECT id, date, content_markdown, content_text, hours_logged, mood, leave_duration, private_next_note
       FROM worklogs
       WHERE ${clauses.join(" AND ")}
       ORDER BY date DESC
       LIMIT ?${binds.length}`,
    )
    .bind(...binds)
    .all<WorklogBasicRow>();
  return res.results ?? [];
}

async function fetchUserTasksD1(
  rawDb: D1Database,
  userId: string,
  provider: string | undefined,
  limit: number,
  projectId?: string | null,
): Promise<TaskBasicRow[]> {
  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;
  const clauses = ["user_id = ?1", "archived_at IS NULL"];
  const binds: unknown[] = [userId];
  if (provider) {
    binds.push(provider);
    clauses.push(`provider = ?${binds.length}`);
  }
  if (scopedProjectId) {
    binds.push(scopedProjectId);
    clauses.push(`project_id = ?${binds.length}`);
  }
  binds.push(limit);
  const res = await rawDb
    .prepare(
      `SELECT id, provider, external_id, title, status, url, description, priority, due_date, merged_sources_json, metadata_json, mcp_server_name, updated_at
       FROM external_tasks
       WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC
       LIMIT ?${binds.length}`,
    )
    .bind(...binds)
    .all<TaskBasicRow>();
  return res.results ?? [];
}

function summarizeTaskMeta(raw: string | null): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (p.kind === "github_pr" || p.isPr === true) {
      return {
        type: "pull_request",
        repo: p.repo,
        prState: p.prState,
        diff: `+${p.additions ?? 0}/-${p.deletions ?? 0}`,
        changedFiles: p.changedFiles,
        ci: p.ciState,
        review: p.reviewDecision,
        branch: p.headRef,
        mergedAt: p.mergedAt,
      };
    }
    if (p.kind === "meeting_task") {
      return {
        type: "meeting_task",
        meeting: p.meetingTitle,
        date: p.meetingDate,
        details: typeof p.details === "string" ? p.details.slice(0, 240) : undefined,
      };
    }
    const extra: Record<string, unknown> = {};
    if (typeof p.priority === "string" && p.priority) extra.priority = p.priority;
    if (typeof p.issueType === "string" && p.issueType) extra.issueType = p.issueType;
    if (typeof p.sourceDate === "string" && p.sourceDate) extra.sourceDate = p.sourceDate;
    if (typeof p.due === "string" && p.due) extra.due = p.due;
    if (Object.keys(extra).length > 0) return extra;
  } catch {
    return undefined;
  }
  return undefined;
}

const SIMILARITY_STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "onto",
  "have",
  "has",
  "had",
  "was",
  "were",
  "are",
  "been",
  "will",
  "would",
  "could",
  "should",
  "about",
  "after",
  "before",
  "under",
  "over",
  "when",
  "where",
  "what",
  "which",
  "while",
  "also",
  "just",
  "more",
  "some",
  "then",
  "than",
  "very",
  "task",
  "issue",
  "ticket",
  "item",
  "update",
  "fix",
  "add",
  "make",
  "work",
  "check",
  "need",
  "needs",
  "todo",
  "done",
  "open",
  "feat",
  "chore",
]);

function normalizePriorityOrNull(raw: string | null | undefined): TaskPriority | null {
  if (raw === "low" || raw === "medium" || raw === "high" || raw === "urgent") return raw;
  return null;
}

function toProviderSafe(raw: string): IntegrationProvider {
  if (
    raw === "jira" ||
    raw === "github" ||
    raw === "gtasks" ||
    raw === "mcp" ||
    raw === "devin" ||
    raw === "slack"
  ) {
    return raw;
  }
  return "gtasks";
}

function toCompactSimilarTask(row: TaskBasicRow): SimilarTaskCompact {
  return {
    id: row.id,
    provider: toProviderSafe(row.provider),
    externalId: row.external_id,
    title: row.title,
    status: row.status,
    url: row.url ?? null,
    description: row.description ?? null,
    priority: normalizePriorityOrNull(row.priority),
    mcpServerName: row.mcp_server_name ?? null,
    metadataJson: row.metadata_json ?? null,
  };
}

interface TaskFeatureVector {
  row: TaskBasicRow;
  tokens: Set<string>;
  titleTokens: Set<string>;
  bigrams: Set<string>;
  ticketKeys: Set<string>;
  isPersonal: boolean;
  isPr: boolean;
  prNumberKey: string | null;
  linkedWorklogDates: Set<string>;
  linkedPrIds: Set<string>;
}

function extractTaskFeatures(
  row: TaskBasicRow,
  linkedWorklogDates: Set<string>,
  linkedPrIds: Set<string>,
): TaskFeatureVector {
  let metaDetails = "";
  let meetingTitle = "";
  let headRef = "";
  let ticketRefs: string[] = [];
  let isPersonal = false;
  let isPr = false;
  let prNumberKey: string | null = null;

  if (row.metadata_json) {
    try {
      const m = JSON.parse(row.metadata_json) as Record<string, unknown>;
      if (m.kind === "personal") isPersonal = true;
      if (m.kind === "github_pr" || m.isPr === true) {
        isPr = true;
        if (typeof m.repo === "string" && typeof m.number === "number") {
          prNumberKey = `${m.repo.toLowerCase()}#${m.number}`;
        }
      }
      if (typeof m.details === "string") metaDetails = m.details;
      if (typeof m.meetingTitle === "string") meetingTitle = m.meetingTitle;
      if (typeof m.headRef === "string") headRef = m.headRef;
      if (Array.isArray(m.ticketRefs)) {
        ticketRefs = m.ticketRefs.filter((r): r is string => typeof r === "string");
      }
    } catch {
      // Ignore malformed metadata
    }
  }

  const tokenize = (raw: string): string[] =>
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !SIMILARITY_STOP_WORDS.has(w));

  const titleWords = tokenize(row.title);
  const fullText = [
    row.title,
    row.description ?? "",
    metaDetails,
    meetingTitle,
    headRef.replace(/[-_/]+/g, " "),
  ].join(" ");
  const allWords = tokenize(fullText);

  const bigrams = new Set<string>();
  for (let i = 0; i < titleWords.length - 1; i++) {
    bigrams.add(`${titleWords[i]} ${titleWords[i + 1]}`);
  }

  const ticketKeys = new Set<string>();
  const keyText = `${row.external_id} ${row.title} ${row.description ?? ""} ${metaDetails} ${headRef} ${ticketRefs.join(" ")}`;
  for (const m of keyText.matchAll(/\b([A-Z]{2,10}-\d{1,6})\b/gi)) {
    const key = m[1]?.toUpperCase();
    if (key && !key.startsWith("TASK-") && !key.startsWith("MTG-")) {
      ticketKeys.add(key);
    }
  }
  for (const ref of ticketRefs) {
    if (ref.trim()) ticketKeys.add(ref.trim().toUpperCase());
  }

  return {
    row,
    tokens: new Set(allWords),
    titleTokens: new Set(titleWords),
    bigrams,
    ticketKeys,
    isPersonal,
    isPr,
    prNumberKey,
    linkedWorklogDates,
    linkedPrIds,
  };
}

function sourceDisplayLabel(row: TaskBasicRow, isPersonal: boolean, isPr: boolean): string {
  if (isPersonal) return "Personal";
  if (row.provider === "jira") return "Jira";
  if (row.provider === "github") return isPr ? "GitHub PR" : "GitHub";
  if (row.provider === "gtasks") return "Google Tasks";
  if (row.provider === "mcp") return row.mcp_server_name || "Custom MCP";
  return row.provider;
}

function scoreTaskPair(
  a: TaskFeatureVector,
  b: TaskFeatureVector,
  alreadyLinked: boolean,
): {
  score: number;
  suggestedAction: "merge" | "link";
  suggestedRelation: TaskLinkRelation;
  reason: string;
  matchedTerms: string[];
  sameSource: boolean;
} | null {
  const sharedKeys = Array.from(a.ticketKeys).filter((k) => b.ticketKeys.has(k));
  const sharedTitleTokens = Array.from(a.titleTokens).filter((t) => b.titleTokens.has(t));
  const sharedAllTokens = Array.from(a.tokens).filter((t) => b.tokens.has(t));
  const sharedBigrams = Array.from(a.bigrams).filter((bg) => b.bigrams.has(bg));
  const sharedDates = Array.from(a.linkedWorklogDates).filter((d) => b.linkedWorklogDates.has(d));
  const sharedPrs = Array.from(a.linkedPrIds).filter((p) => b.linkedPrIds.has(p));

  const titleUnion = new Set([...a.titleTokens, ...b.titleTokens]).size;
  const titleJaccard = titleUnion > 0 ? sharedTitleTokens.length / titleUnion : 0;
  const minTitleSize = Math.min(a.titleTokens.size, b.titleTokens.size);
  const titleContainment = minTitleSize > 0 ? sharedTitleTokens.length / minTitleSize : 0;

  const allUnion = new Set([...a.tokens, ...b.tokens]).size;
  const allJaccard = allUnion > 0 ? sharedAllTokens.length / allUnion : 0;

  const sameSource =
    (a.isPersonal && b.isPersonal) ||
    (a.isPersonal === b.isPersonal &&
      a.row.provider === b.row.provider &&
      (a.row.mcp_server_name ?? null) === (b.row.mcp_server_name ?? null));

  let score = 0;
  const reasons: string[] = [];

  if (sharedKeys.length > 0) {
    score += 0.62;
    reasons.push(`Shares ticket ${sharedKeys.slice(0, 2).join(", ")}`);
  }
  if (sharedPrs.length > 0) {
    score += 0.35;
    reasons.push(`Shares ${sharedPrs.length} linked PR${sharedPrs.length === 1 ? "" : "s"}`);
  }

  const lexicalScore =
    titleJaccard * 0.65 +
    titleContainment * 0.25 +
    allJaccard * 0.25 +
    Math.min(0.24, sharedBigrams.length * 0.12);
  score += lexicalScore;

  if (sharedDates.length > 0 && (lexicalScore >= 0.15 || sharedKeys.length > 0)) {
    score += 0.08;
    reasons.push(`Logged together on ${sharedDates[0]}`);
  }

  // Slight boost for cross-source matching (e.g., Meeting MCP + Jira or GitHub + Jira)
  if (!sameSource && (sharedKeys.length > 0 || sharedTitleTokens.length >= 2)) {
    score += 0.06;
  }

  const clamped = Math.min(0.99, Math.round(score * 100) / 100);
  const hasMeaningfulOverlap =
    sharedKeys.length > 0 ||
    sharedPrs.length > 0 ||
    sharedBigrams.length >= 1 ||
    sharedTitleTokens.length >= 2 ||
    (sharedAllTokens.length >= 3 && allJaccard >= 0.22);

  if (!hasMeaningfulOverlap || clamped < 0.26) {
    return null;
  }

  const matchedTerms = Array.from(
    new Set([...sharedKeys, ...sharedBigrams, ...sharedTitleTokens, ...sharedAllTokens]),
  ).slice(0, 6);

  if (reasons.length === 0) {
    const labelA = sourceDisplayLabel(a.row, a.isPersonal, a.isPr);
    const labelB = sourceDisplayLabel(b.row, b.isPersonal, b.isPr);
    const sourceHint = sameSource ? `both in ${labelA}` : `${labelA} ↔ ${labelB}`;
    reasons.push(`Matches on ${matchedTerms.slice(0, 3).join(", ")} (${sourceHint})`);
  } else if (!sameSource) {
    const labelA = sourceDisplayLabel(a.row, a.isPersonal, a.isPr);
    const labelB = sourceDisplayLabel(b.row, b.isPersonal, b.isPr);
    reasons.push(`across ${labelA} & ${labelB}`);
  }

  // Recommend merge for very high duplicate likelihood (unless one is a PR and the other is a Jira/issue, where link is usually better)
  const onePrOneIssue = a.isPr !== b.isPr;
  const shouldMerge =
    !alreadyLinked &&
    !onePrOneIssue &&
    (clamped >= 0.62 || (sharedKeys.length > 0 && titleContainment >= 0.45));

  return {
    score: clamped,
    suggestedAction: shouldMerge ? "merge" : "link",
    suggestedRelation: shouldMerge ? "duplicates" : "relates_to",
    reason: reasons.join(" · "),
    matchedTerms,
    sameSource,
  };
}

async function loadSimilarityContextD1(rawDb: D1Database, userId: string) {
  const [tasks, worklogLinksRes, prLinksRes, taskLinksRes] = await Promise.all([
    fetchUserTasksD1(rawDb, userId, undefined, 250),
    rawDb
      .prepare(
        `SELECT l.task_id, w.date
         FROM worklog_task_links l
         JOIN worklogs w ON l.worklog_id = w.id
         WHERE w.user_id = ?1`,
      )
      .bind(userId)
      .all<{ task_id: string; date: string }>(),
    rawDb
      .prepare(`SELECT task_id, pr_task_id FROM task_pr_links WHERE user_id = ?1`)
      .bind(userId)
      .all<{ task_id: string; pr_task_id: string }>(),
    rawDb
      .prepare(`SELECT source_task_id, target_task_id FROM task_links WHERE user_id = ?1`)
      .bind(userId)
      .all<{ source_task_id: string; target_task_id: string }>(),
  ]);

  const datesByTask = new Map<string, Set<string>>();
  for (const r of worklogLinksRes.results ?? []) {
    const set = datesByTask.get(r.task_id) ?? new Set<string>();
    set.add(r.date);
    datesByTask.set(r.task_id, set);
  }

  const prsByTask = new Map<string, Set<string>>();
  for (const r of prLinksRes.results ?? []) {
    const set = prsByTask.get(r.task_id) ?? new Set<string>();
    set.add(r.pr_task_id);
    prsByTask.set(r.task_id, set);
  }

  const linkedPairs = new Set<string>();
  for (const r of taskLinksRes.results ?? []) {
    linkedPairs.add(`${r.source_task_id}::${r.target_task_id}`);
    linkedPairs.add(`${r.target_task_id}::${r.source_task_id}`);
  }

  const vectors = tasks.map((row) =>
    extractTaskFeatures(
      row,
      datesByTask.get(row.id) ?? new Set<string>(),
      prsByTask.get(row.id) ?? new Set<string>(),
    ),
  );

  return { vectors, linkedPairs };
}

export async function findSimilarTasksForTask(opts: {
  rawDb: D1Database;
  userId: string;
  taskId: string;
  limit?: number;
}): Promise<SimilarTaskSuggestion[] | null> {
  const { rawDb, userId, taskId, limit = 6 } = opts;
  const { vectors, linkedPairs } = await loadSimilarityContextD1(rawDb, userId);
  const target = vectors.find((v) => v.row.id === taskId);
  if (!target) return null;

  const suggestions: SimilarTaskSuggestion[] = [];
  for (const candidate of vectors) {
    if (candidate.row.id === target.row.id) continue;
    const alreadyLinked = linkedPairs.has(`${target.row.id}::${candidate.row.id}`);
    const scored = scoreTaskPair(target, candidate, alreadyLinked);
    if (!scored) continue;
    suggestions.push({
      task: toCompactSimilarTask(candidate.row),
      score: scored.score,
      suggestedAction: scored.suggestedAction,
      suggestedRelation: scored.suggestedRelation,
      reason: scored.reason,
      matchedTerms: scored.matchedTerms,
      sameSource: scored.sameSource,
      alreadyLinked,
    });
  }

  suggestions.sort((a, b) => {
    if (a.alreadyLinked !== b.alreadyLinked) return a.alreadyLinked ? 1 : -1;
    if (b.score !== a.score) return b.score - a.score;
    return a.task.externalId.localeCompare(b.task.externalId);
  });

  return suggestions.slice(0, Math.max(1, Math.min(20, limit)));
}

export async function findSimilarTaskPairs(opts: {
  rawDb: D1Database;
  userId: string;
  limit?: number;
  query?: string;
}): Promise<SimilarTaskPairSuggestion[]> {
  const { rawDb, userId, limit = 8, query } = opts;
  const { vectors, linkedPairs } = await loadSimilarityContextD1(rawDb, userId);
  const q = query?.trim().toLowerCase() ?? "";

  const pairs: SimilarTaskPairSuggestion[] = [];
  const cap = Math.min(vectors.length, 160);
  for (let i = 0; i < cap; i++) {
    const a = vectors[i];
    if (!a) continue;
    for (let j = i + 1; j < cap; j++) {
      const b = vectors[j];
      if (!b) continue;
      if (q) {
        const hay =
          `${a.row.external_id} ${a.row.title} ${b.row.external_id} ${b.row.title}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const alreadyLinked = linkedPairs.has(`${a.row.id}::${b.row.id}`);
      const scored = scoreTaskPair(a, b, alreadyLinked);
      if (!scored) continue;
      // Prefer Jira / non-PR issue as primary when suggesting a merge pair
      const preferBPrimary =
        (b.row.provider === "jira" && a.row.provider !== "jira") || (a.isPr && !b.isPr);
      const primary = preferBPrimary ? b : a;
      const secondary = preferBPrimary ? a : b;
      pairs.push({
        primary: toCompactSimilarTask(primary.row),
        secondary: toCompactSimilarTask(secondary.row),
        score: scored.score,
        suggestedAction: scored.suggestedAction,
        suggestedRelation: scored.suggestedRelation,
        reason: scored.reason,
        matchedTerms: scored.matchedTerms,
        sameSource: scored.sameSource,
        alreadyLinked,
      });
    }
  }

  pairs.sort((a, b) => {
    if (a.alreadyLinked !== b.alreadyLinked) return a.alreadyLinked ? 1 : -1;
    if (b.score !== a.score) return b.score - a.score;
    return a.primary.externalId.localeCompare(b.primary.externalId);
  });

  return pairs.slice(0, Math.max(1, Math.min(20, limit)));
}

const BRAIN_HISTORY_MAX_THREADS = 40;
const BRAIN_HISTORY_MAX_TURNS_PER_THREAD = 16;

function brainHistoryKey(userId: string): string {
  return `brain:history:${userId}`;
}

function normalizeHistoryProjectId(projectId?: string | null): string | null {
  if (!projectId) return null;
  const trimmed = projectId.trim();
  if (!trimmed || trimmed === "all" || trimmed === "inbox") return null;
  return trimmed;
}

async function readAllBrainThreads(kv: KVNamespace, userId: string): Promise<BrainThread[]> {
  const raw = await kv.get(brainHistoryKey(userId));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed as BrainThread[];
  } catch {
    return [];
  }
}

async function writeAllBrainThreads(
  kv: KVNamespace,
  userId: string,
  threads: readonly BrainThread[],
): Promise<void> {
  await kv.put(
    brainHistoryKey(userId),
    JSON.stringify(threads.slice(0, BRAIN_HISTORY_MAX_THREADS)),
  );
}

export async function listBrainThreads(
  kv: KVNamespace,
  userId: string,
  projectId?: string | null,
  limit = 30,
): Promise<BrainThread[]> {
  const all = await readAllBrainThreads(kv, userId);
  const scopedProjectId = normalizeHistoryProjectId(projectId);
  const filtered = scopedProjectId ? all.filter((t) => t.projectId === scopedProjectId) : all;
  return filtered.slice(0, Math.max(1, Math.min(BRAIN_HISTORY_MAX_THREADS, limit)));
}

export async function getBrainThread(
  kv: KVNamespace,
  userId: string,
  threadId: string,
): Promise<BrainThread | null> {
  const cleanId = threadId.trim();
  if (!cleanId) return null;
  const all = await readAllBrainThreads(kv, userId);
  return all.find((t) => t.id === cleanId) ?? null;
}

export async function appendBrainThreadTurn(
  kv: KVNamespace,
  userId: string,
  opts: {
    threadId?: string | null;
    projectId?: string | null;
    answer: BrainAnswer;
  },
): Promise<{ thread: BrainThread; turn: BrainHistoryTurn }> {
  const all = await readAllBrainThreads(kv, userId);
  const nowIso = new Date().toISOString();
  const scopedProjectId = normalizeHistoryProjectId(opts.projectId);
  const turn: BrainHistoryTurn = {
    id: crypto.randomUUID(),
    question: opts.answer.question,
    answer: opts.answer.answer.slice(0, 12_000),
    mode: opts.answer.mode,
    provider: opts.answer.provider,
    model: opts.answer.model,
    toolsUsed: [...opts.answer.toolsUsed],
    citations: opts.answer.citations.slice(0, 8).map((c) => ({
      ...c,
      snippet: c.snippet.slice(0, 360),
    })),
    taskMatches: opts.answer.taskMatches?.slice(0, 8).map((tm) => ({
      ...tm,
      snippet: tm.snippet.slice(0, 240),
    })),
    mcpSources: opts.answer.mcpSources?.slice(0, 8),
    createdAt: nowIso,
  };

  const targetId = opts.threadId?.trim() || "";
  const existingIdx = targetId ? all.findIndex((t) => t.id === targetId) : -1;

  const existing = existingIdx >= 0 ? all[existingIdx] : undefined;

  let nextThread: BrainThread;
  let nextList: BrainThread[];

  if (existing) {
    nextThread = {
      ...existing,
      updatedAt: nowIso,
      turns: [...existing.turns, turn].slice(-BRAIN_HISTORY_MAX_TURNS_PER_THREAD),
    };
    nextList = [nextThread, ...all.slice(0, existingIdx), ...all.slice(existingIdx + 1)];
  } else {
    const cleanTitle = opts.answer.question.replace(/\s+/g, " ").trim().slice(0, 120);
    nextThread = {
      id: targetId || crypto.randomUUID(),
      title: cleanTitle || "Untitled question",
      projectId: scopedProjectId,
      createdAt: nowIso,
      updatedAt: nowIso,
      turns: [turn],
    };
    nextList = [nextThread, ...all];
  }

  await writeAllBrainThreads(kv, userId, nextList);
  return { thread: nextThread, turn };
}

export async function deleteBrainThread(
  kv: KVNamespace,
  userId: string,
  threadId: string,
): Promise<{ deleted: boolean; id: string }> {
  const cleanId = threadId.trim();
  const all = await readAllBrainThreads(kv, userId);
  const next = all.filter((t) => t.id !== cleanId);
  if (next.length === all.length) {
    return { deleted: false, id: cleanId };
  }
  await writeAllBrainThreads(kv, userId, next);
  return { deleted: true, id: cleanId };
}

export async function clearBrainThreads(
  kv: KVNamespace,
  userId: string,
  projectId?: string | null,
): Promise<{ cleared: number }> {
  const all = await readAllBrainThreads(kv, userId);
  const scopedProjectId = normalizeHistoryProjectId(projectId);
  if (!scopedProjectId) {
    await kv.delete(brainHistoryKey(userId));
    return { cleared: all.length };
  }
  const remaining = all.filter((t) => t.projectId !== scopedProjectId);
  const cleared = all.length - remaining.length;
  await writeAllBrainThreads(kv, userId, remaining);
  return { cleared };
}

export async function askAgenticBrain(opts: {
  env: ApiEnv;
  rawDb: D1Database;
  userId: string;
  question: string;
  limit: number;
  projectId?: string | null;
  timezone?: string;
  workdayRolloverHour?: number;
  conversationHistory?: ReadonlyArray<{ question: string; answer: string }>;
}): Promise<BrainAnswer> {
  const { env, rawDb, userId, question, limit } = opts;
  const scopedProjectId =
    opts.projectId && opts.projectId !== "all" && opts.projectId !== "inbox"
      ? opts.projectId.trim()
      : null;

  const [prefs, timePrefs, scopedProject] = await Promise.all([
    loadUserAiPrefs(env.SESSION_KV, userId),
    opts.timezone
      ? Promise.resolve({
          timezone: opts.timezone,
          savedTimezone: opts.timezone,
          timezoneAutoDetect: true,
          workdayRolloverHour: opts.workdayRolloverHour ?? 0,
        })
      : loadUserTimePrefs(rawDb, userId),
    scopedProjectId
      ? rawDb
          .prepare(
            `SELECT id, name, kind, communication_profile, ai_brief
             FROM projects
             WHERE id = ?1 AND user_id = ?2
             LIMIT 1`,
          )
          .bind(scopedProjectId, userId)
          .first<{
            id: string;
            name: string;
            kind: string;
            communication_profile: string;
            ai_brief: string;
          }>()
          .catch(() => null)
      : Promise.resolve(null),
  ]);
  const runtime = resolveAiRuntime(env, prefs);

  // Tier 1: Local-first zero-LLM pre-fetch (worklogs FTS5+vector, synced tasks FTS5, and connected MCP catalog)
  const [baselineHits, baselineTaskMatches, mcpServers] = await Promise.all([
    runHybridRetrieval(rawDb, env.SESSION_KV, userId, question, limit),
    runD1TaskFtsSearch(rawDb, userId, question, Math.min(8, limit), undefined, scopedProjectId),
    loadConnectedBrainMcpServers(rawDb, userId, scopedProjectId).catch(() => []),
  ]);

  if (!runtime.model) {
    const synthesized = synthesizeLocalAnswerWithTasks(question, baselineHits, baselineTaskMatches);
    const scopePrefix = scopedProject ? `[Board: ${scopedProject.name}] ` : "";
    return {
      question,
      answer: `${scopePrefix}${synthesized.answer}`,
      mode: synthesized.mode,
      provider: runtime.resolvedProvider,
      model: runtime.modelId,
      toolsUsed: [],
      citations: baselineHits,
      taskMatches: baselineTaskMatches,
      mcpSources: [],
    };
  }

  // Collect verified citations, task matches, and MCP sources gathered during agentic execution
  const citationMap = new Map<string, SearchHit>();
  for (const hit of baselineHits) {
    citationMap.set(hit.worklogId, hit);
  }
  const taskMatchMap = new Map<string, BrainTaskMatch>();
  for (const tm of baselineTaskMatches) {
    taskMatchMap.set(tm.id, tm);
  }
  const mcpSourceMap = new Map<string, BrainMcpSource>();
  const recordMcpSource = (src: BrainMcpSource) => {
    const key = `${src.integrationId}:${src.toolName}`;
    const existing = mcpSourceMap.get(key);
    if (!existing) {
      mcpSourceMap.set(key, src);
    } else if (!src.cached) {
      mcpSourceMap.set(key, src);
    }
  };

  const toolsUsed = new Set<string>();
  const liveMcpBudget: LiveMcpCallBudget = { remaining: 2, maxCalls: 2 };
  const hasMeetingMcp = mcpServers.some((s) => s.isMeetingMcp);
  const mcpCatalog = buildCompactMcpCatalog(mcpServers);

  // Pre-inject top local evidence directly in the prompt so most local questions finish in 1 LLM call
  const preContextSections: string[] = [];
  if (opts.conversationHistory && opts.conversationHistory.length > 0) {
    const historyLines = opts.conversationHistory.slice(-4).map((turn, idx) => {
      const compactAnswer = turn.answer.replace(/\s+/g, " ").trim().slice(0, 600);
      return `Turn ${idx + 1} User: ${turn.question}\nTurn ${idx + 1} Assistant: ${compactAnswer}`;
    });
    preContextSections.push(
      `Previous conversation in this thread (use for follow-up context):\n${historyLines.join("\n\n")}`,
    );
  }
  if (scopedProject) {
    preContextSections.push(
      `Active Project Board: ${scopedProject.name} (kind: ${scopedProject.kind}, profile: ${scopedProject.communication_profile})` +
        (scopedProject.ai_brief?.trim()
          ? `\nProject AI Brief:\n${scopedProject.ai_brief.trim()}`
          : ""),
    );
  }
  if (baselineHits.length > 0) {
    const worklogLines = baselineHits.slice(0, 4).map((h) => {
      const clean = h.snippet.replace(/\[|\]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
      return `- [${h.date}] (${h.hoursLogged}h): ${clean}`;
    });
    preContextSections.push(`Pre-fetched matching worklogs:\n${worklogLines.join("\n")}`);
  }
  if (baselineTaskMatches.length > 0) {
    const taskLines = baselineTaskMatches.slice(0, 5).map((t) => {
      const src = t.provider === "mcp" ? (t.mcpServerName ?? "MCP") : t.provider.toUpperCase();
      return `- [${src}] ${t.externalId} (${t.status}): ${t.title}`;
    });
    preContextSections.push(`Pre-fetched matching synced tasks:\n${taskLines.join("\n")}`);
  }

  const enrichedPrompt =
    preContextSections.length > 0
      ? `Question: ${question}\n\n${preContextSections.join("\n\n")}`
      : question;

  const temporal = buildTemporalContextSummary(timePrefs.timezone, timePrefs.workdayRolloverHour);
  const temporalSystemLine =
    `User timezone: ${temporal.timezone} (${temporal.offsetLabel}). Current local time: ${temporal.currentLocalDateTime}. ` +
    `Active workday ("today"): ${temporal.workdayTodayIso} (${temporal.dayOfWeek}); yesterday: ${temporal.workdayYesterdayIso}` +
    (temporal.workdayRolloverHour > 0
      ? ` (workday rolls over at ${formatRolloverHourLabel(temporal.workdayRolloverHour)}${temporal.isInRolloverWindow ? " — currently in late-night rollover window" : ""}).`
      : ".") +
    ` Always interpret "today", "yesterday", "this week", and relative dates using this user timezone and active workday.`;

  const systemParts: string[] = [
    "You are TrackerDo AI Brain, an engineering worklog memory and personal action assistant.",
    temporalSystemLine,
    scopedProject
      ? `STRICT PROJECT ISOLATION: You are scoped exclusively to the "${scopedProject.name}" board. Focus only on tasks, comments, integrations, and updates belonging to "${scopedProject.name}". Do NOT leak or mix context from unrelated projects.`
      : "PORTFOLIO MODE (Chief of Staff): You have visibility across ALL of the user's personal projects/boards (e.g. Office, Freelancing, Hobby). Call getProjectPortfolioSummary when asked about cross-project balance, time allocation, or priorities across boards.",
    "Pre-fetched local worklog and synced-task hits (if any) are included with the question. If they already answer the question accurately, answer directly without extra tool calls.",
    "Otherwise, call the minimum necessary local tools first (searchWorklogs, getRecentWorklogs, searchSyncedTasks, getPersonalTaskComments, findSimilarTasks).",
    "When asked about duplicate, similar, overlapping, or related tasks across Jira, GitHub, Google Tasks, MCP, or personal tasks, call findSimilarTasks.",
    "When asked about personal notes, check both getRecentWorklogs (privateNextNote) AND getPersonalTaskComments.",
    "Only call sendInAppNotification, sendSlackReminder, or dispatchDevinFix when the user explicitly asks to notify, remind, or fix an issue.",
    "Be concise, factual, and cite exact dates in brackets like [2026-12-09] or ticket/MCP sources. Never fabricate dates, hours, or ticket IDs.",
  ];

  if (mcpServers.length > 0) {
    systemParts.push(
      `Connected read-only MCP servers (use ONLY when local worklogs/synced tasks do not answer the question or when the user asks about live/external data):\n${mcpCatalog}`,
      "To query any connected MCP server: call getMcpToolSchema first if you need parameter names, then callReadOnlyMcpTool (max 2 live MCP calls per question).",
    );
  }
  if (hasMeetingMcp) {
    systemParts.push(
      "When asked about meetings, standups, or action items from calls, call searchMeetingMcp AND searchSyncedTasks.",
    );
  }

  const tools: ToolSet = {
    listProjectDevinBots: tool({
      description:
        "List Devin Bots (such as Devin Holiday Bot or Outcome Bots) and their recent child sessions/PRs strictly scoped to the active Project Board.",
      inputSchema: z.object({
        includeChildren: z.boolean().optional(),
      }),
      execute: async () => {
        toolsUsed.add("listProjectDevinBots");
        const botRes = await rawDb
          .prepare(
            scopedProjectId
              ? `SELECT id, name, kind, status, outcome_goal, needs_you_count, active_children_count, last_message, last_synced_at
                 FROM devin_bots
                 WHERE user_id = ?1 AND project_id = ?2
                 ORDER BY needs_you_count DESC, updated_at DESC
                 LIMIT 15`
              : `SELECT id, name, kind, status, outcome_goal, needs_you_count, active_children_count, last_message, last_synced_at
                 FROM devin_bots
                 WHERE user_id = ?1
                 ORDER BY needs_you_count DESC, updated_at DESC
                 LIMIT 15`,
          )
          .bind(...(scopedProjectId ? [userId, scopedProjectId] : [userId]))
          .all<{
            id: string;
            name: string;
            kind: string;
            status: string;
            outcome_goal: string;
            needs_you_count: number;
            active_children_count: number;
            last_message: string | null;
            last_synced_at: number | null;
          }>()
          .catch(() => ({ results: [] }));
        const bots = botRes.results ?? [];
        const botIds = bots.map((b) => b.id);
        let childSessions: Array<{
          bot_id: string | null;
          devin_session_id: string;
          title: string;
          status: string;
          needs_attention: number;
          attention_reason: string | null;
          pull_requests_json: string | null;
          url: string | null;
        }> = [];
        if (botIds.length > 0) {
          const ph = botIds.map((_, idx) => `?${idx + 2}`).join(", ");
          const childRes = await rawDb
            .prepare(
              `SELECT bot_id, devin_session_id, title, status, needs_attention, attention_reason, pull_requests_json, url
               FROM devin_sessions
               WHERE user_id = ?1 AND bot_id IN (${ph})
               ORDER BY updated_at DESC
               LIMIT 25`,
            )
            .bind(userId, ...botIds)
            .all<(typeof childSessions)[number]>()
            .catch(() => ({ results: [] }));
          childSessions = childRes.results ?? [];
        }
        return {
          projectId: scopedProjectId ?? "all",
          bots: bots.map((b) => ({
            ...b,
            children: childSessions.filter((c) => c.bot_id === b.id),
          })),
        };
      },
    }),
    searchWorklogs: tool({
      description:
        "Search the user's daily worklogs using SQLite FTS5 keyword search with optional YYYY-MM-DD date range filters.",
      inputSchema: z.object({
        query: z.string().describe("Keywords or ticket ID to search for"),
        fromDate: z.string().optional().describe("Optional inclusive start date YYYY-MM-DD"),
        toDate: z.string().optional().describe("Optional inclusive end date YYYY-MM-DD"),
        limit: z.number().int().min(1).max(12).optional(),
      }),
      execute: async ({ query, fromDate, toDate, limit: toolLimit }) => {
        toolsUsed.add("searchWorklogs");
        const hits = await runD1FtsSearch(
          rawDb,
          userId,
          query,
          toolLimit ?? limit,
          fromDate,
          toDate,
          scopedProjectId,
        );
        for (const h of hits) {
          if (!citationMap.has(h.worklogId)) citationMap.set(h.worklogId, h);
        }
        return hits.map((h) => ({
          date: h.date,
          hoursLogged: h.hoursLogged,
          snippet: h.snippet,
        }));
      },
    }),
    getRecentWorklogs: tool({
      description:
        "Fetch the user's most recent daily worklogs ordered newest first (useful for weekly summaries, recent blockers, or mood/hours questions).",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(14).optional(),
      }),
      execute: async ({ limit: toolLimit }) => {
        toolsUsed.add("getRecentWorklogs");
        const rows = await fetchRecentWorklogsD1(rawDb, userId, toolLimit ?? 7, scopedProjectId);
        for (const row of rows) {
          if (!citationMap.has(row.id) && row.content_text.trim()) {
            citationMap.set(row.id, {
              worklogId: row.id,
              date: row.date,
              snippet: row.content_text.trim().slice(0, 220),
              score: 0.75,
              source: "fts5",
              hoursLogged: row.hours_logged ?? 0,
            });
          }
        }
        return rows.map((r) => ({
          date: r.date,
          hoursLogged: r.hours_logged,
          mood: r.mood,
          leaveDuration: r.leave_duration,
          content: r.content_text.slice(0, 900),
          nextDayNote: r.private_next_note.slice(0, 300),
        }));
      },
    }),
    searchSyncedTasks: tool({
      description:
        "Full-text search (or list recent) synced tasks and PRs from Jira, GitHub, Google Tasks, and Custom MCP servers (including imported meeting tasks, descriptions, priorities, and due dates).",
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .describe("Optional keywords or ticket key to search across all synced tasks via FTS5"),
        provider: z.enum(["jira", "github", "gtasks", "mcp"]).optional(),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      execute: async ({ query: q, provider, limit: toolLimit }) => {
        toolsUsed.add("searchSyncedTasks");
        if (q?.trim()) {
          const matches = await runD1TaskFtsSearch(
            rawDb,
            userId,
            q.trim(),
            toolLimit ?? 12,
            provider,
            scopedProjectId,
          );
          for (const m of matches) {
            if (!taskMatchMap.has(m.id)) taskMatchMap.set(m.id, m);
          }
          if (matches.length > 0) {
            return matches.map((m) => ({
              id: m.id,
              provider: m.provider,
              externalId: m.externalId,
              title: m.title,
              status: m.status,
              server: m.mcpServerName,
              snippet: m.snippet,
            }));
          }
        }
        const tasks = await fetchUserTasksD1(
          rawDb,
          userId,
          provider,
          toolLimit ?? 12,
          scopedProjectId,
        );
        return tasks.map((t) => ({
          id: t.id,
          provider: t.provider,
          externalId: t.external_id,
          title: t.title,
          status: t.status,
          priority: t.priority ?? null,
          dueDate: t.due_date ?? null,
          description: t.description ? t.description.slice(0, 300) : null,
          server: t.mcp_server_name,
          meta: summarizeTaskMeta(t.metadata_json),
        }));
      },
    }),
    findSimilarTasks: tool({
      description:
        "Find similar, related, or duplicate tasks across the same or different sources (Jira, GitHub PRs/Issues, Google Tasks, Custom MCP, Personal) and suggest whether to link or merge them.",
      inputSchema: z.object({
        taskId: z
          .string()
          .optional()
          .describe("Optional specific task UUID to find similar tasks for"),
        query: z
          .string()
          .optional()
          .describe("Optional ticket key or keyword filter (e.g. PROJ-123, oauth)"),
        limit: z.number().int().min(1).max(12).optional(),
      }),
      execute: async ({ taskId, query, limit: toolLimit }) => {
        toolsUsed.add("findSimilarTasks");
        if (taskId) {
          const items = await findSimilarTasksForTask({
            rawDb,
            userId,
            taskId,
            limit: toolLimit ?? 6,
          });
          return (items ?? []).map((s) => ({
            externalId: s.task.externalId,
            provider: s.task.provider,
            title: s.task.title,
            status: s.task.status,
            score: s.score,
            suggestedAction: s.suggestedAction,
            suggestedRelation: s.suggestedRelation,
            reason: s.reason,
            alreadyLinked: s.alreadyLinked,
          }));
        }
        const pairs = await findSimilarTaskPairs({
          rawDb,
          userId,
          limit: toolLimit ?? 8,
          query,
        });
        return pairs.map((p) => ({
          primary: `${p.primary.provider.toUpperCase()} ${p.primary.externalId}: ${p.primary.title}`,
          secondary: `${p.secondary.provider.toUpperCase()} ${p.secondary.externalId}: ${p.secondary.title}`,
          score: p.score,
          suggestedAction: p.suggestedAction,
          suggestedRelation: p.suggestedRelation,
          reason: p.reason,
          alreadyLinked: p.alreadyLinked,
        }));
      },
    }),
    getPersonalTaskComments: tool({
      description:
        "Fetch the user's recent personal notes and comments attached to tasks on their Kanban board.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(25).optional(),
      }),
      execute: async ({ limit: toolLimit }) => {
        toolsUsed.add("getPersonalTaskComments");
        const sql = scopedProjectId
          ? `SELECT c.task_id, c.content_markdown, c.content_text, c.created_at, t.external_id, t.title, t.status
             FROM task_comments c
             JOIN external_tasks t ON c.task_id = t.id
             WHERE c.user_id = ?1 AND t.project_id = ?2
             ORDER BY c.created_at DESC
             LIMIT ?3`
          : `SELECT c.task_id, c.content_markdown, c.content_text, c.created_at, t.external_id, t.title, t.status
             FROM task_comments c
             JOIN external_tasks t ON c.task_id = t.id
             WHERE c.user_id = ?1
             ORDER BY c.created_at DESC
             LIMIT ?2`;
        const binds = scopedProjectId
          ? [userId, scopedProjectId, toolLimit ?? 15]
          : [userId, toolLimit ?? 15];
        const res = await rawDb
          .prepare(sql)
          .bind(...binds)
          .all<{
            task_id: string;
            content_markdown: string;
            content_text: string;
            created_at: number;
            external_id: string;
            title: string;
            status: string;
          }>();
        return (res.results ?? []).map((r) => ({
          taskId: r.task_id,
          externalId: r.external_id,
          taskTitle: r.title,
          taskStatus: r.status,
          note: (r.content_markdown || r.content_text || "").slice(0, 400),
        }));
      },
    }),
    sendInAppNotification: tool({
      description:
        "Send a persistent in-app notification or reminder to the user's TrackerDo bell.",
      inputSchema: z.object({
        title: z.string(),
        body: z.string(),
        kind: z.enum(["briefing", "reminder", "agent", "devin", "slack"]).optional(),
        actionUrl: z.string().optional(),
      }),
      execute: async ({ title, body, kind, actionUrl }) => {
        toolsUsed.add("sendInAppNotification");
        const created = await createInAppNotification(rawDb, {
          userId,
          title,
          body,
          kind: kind ?? "reminder",
          actionUrl: actionUrl ?? "/agents",
        });
        return { ok: true, id: created.id, title: created.title };
      },
    }),
    sendSlackReminder: tool({
      description:
        "Send a Slack reminder to a teammate (@handle or email) or channel (#channel) using the user's connected Slack integration.",
      inputSchema: z.object({
        target: z.string().optional(),
        message: z.string(),
        taskId: z.string().optional(),
      }),
      execute: async ({ target, message, taskId }) => {
        toolsUsed.add("sendSlackReminder");
        return dispatchSlackReminder(rawDb, {
          userId,
          projectId: scopedProjectId,
          target,
          message,
          taskId,
        });
      },
    }),
    dispatchDevinFix: tool({
      description:
        "Start a Devin AI session to investigate and fix an issue from a task on the user's board.",
      inputSchema: z.object({
        taskId: z.string().optional(),
        prompt: z.string().optional(),
        extraInstructions: z.string().optional(),
        repos: z.array(z.string()).optional(),
      }),
      execute: async ({ taskId, prompt, extraInstructions, repos }) => {
        toolsUsed.add("dispatchDevinFix");
        const session = await dispatchTaskToDevin(rawDb, {
          userId,
          projectId: scopedProjectId,
          taskId,
          prompt,
          extraInstructions,
          repos,
          includeTaskContext: true,
        });
        return {
          ok: true,
          sessionId: session.devinSessionId,
          url: session.url,
          status: session.status,
        };
      },
    }),
  };

  if (!scopedProjectId) {
    tools.getProjectPortfolioSummary = tool({
      description:
        "Fetch a Chief-of-Staff summary of all the user's personal projects/boards, including open/in-progress/done counts, hours logged this month, active Devin sessions, and pending approvals.",
      inputSchema: z.object({
        month: z.string().optional().describe("Optional YYYY-MM month for hours breakdown"),
      }),
      execute: async ({ month }) => {
        toolsUsed.add("getProjectPortfolioSummary");
        const [boards, breakdown] = await Promise.all([
          listUserProjectSummaries(rawDb, userId, false),
          computeProjectHoursBreakdown(rawDb, userId, month ? { month } : undefined),
        ]);
        return {
          projects: boards.map((b) => ({
            id: b.id,
            name: b.name,
            slug: b.slug,
            kind: b.kind,
            isDefault: b.isDefault,
            openTaskCount: b.openTaskCount,
            inProgressTaskCount: b.inProgressTaskCount,
            doneTaskCount: b.doneTaskCount,
            boundIntegrationCount: b.boundIntegrationCount,
            activeDevinCount: b.activeDevinCount,
            pendingApprovalCount: b.pendingApprovalCount,
            hoursThisMonth: b.hoursThisMonth,
          })),
          hoursBreakdown: breakdown,
        };
      },
    });
  }

  // Tier 2: Conditionally attach 2 lightweight dynamic MCP meta-tools ONLY if user has Brain-enabled MCP servers
  if (mcpServers.length > 0) {
    tools.getMcpToolSchema = tool({
      description:
        "Inspect the cached input parameter schema of read-only tools on a connected MCP server before calling it.",
      inputSchema: z.object({
        serverId: z
          .string()
          .describe("Connected MCP serverId or display name from the server catalog"),
        toolName: z
          .string()
          .optional()
          .describe("Optional specific read-only tool name to inspect"),
      }),
      execute: async ({ serverId, toolName }) => {
        toolsUsed.add("getMcpToolSchema");
        return getMcpToolSchemaForBrain({
          rawDb,
          servers: mcpServers,
          serverId,
          toolName,
        });
      },
    });

    tools.callReadOnlyMcpTool = tool({
      description:
        "Execute a read-only tool on a connected MCP server (KV-cached, output trimmed, max 2 live calls per question). Mutating tools are blocked.",
      inputSchema: z.object({
        serverId: z
          .string()
          .describe("Connected MCP serverId or display name from the server catalog"),
        toolName: z.string().describe("Exact read-only tool name to invoke"),
        arguments: z
          .record(z.string(), z.unknown())
          .optional()
          .describe("JSON arguments matching the tool's inputSchema"),
      }),
      execute: async ({ serverId, toolName, arguments: toolArgs }) => {
        toolsUsed.add("callReadOnlyMcpTool");
        const res = await callReadOnlyMcpToolCached({
          kv: env.SESSION_KV,
          rawDb,
          userId,
          servers: mcpServers,
          serverId,
          toolName,
          args: toolArgs ?? {},
          budget: liveMcpBudget,
        });
        if (res.ok) {
          recordMcpSource({
            integrationId: res.integrationId,
            serverName: res.serverName,
            toolName: res.toolName,
            cached: res.cached,
          });
        }
        return res;
      },
    });
  }

  // Dedicated high-level meeting helper attached only if user has a connected meeting MCP server
  if (hasMeetingMcp) {
    tools.searchMeetingMcp = tool({
      description:
        "Search connected meeting MCP servers for recent meeting summaries, action items, and transcript excerpts (KV-cached).",
      inputSchema: z.object({
        query: z.string().describe("Keywords, person name, or meeting topic to search for"),
        days: z.number().int().min(1).max(30).optional(),
      }),
      execute: async ({ query: q, days }) => {
        toolsUsed.add("searchMeetingMcp");
        const res = await searchConnectedMeetingMcp({
          rawDb,
          kv: env.SESSION_KV,
          userId,
          query: q,
          days: days ?? 14,
        });
        for (const srv of res.connectedServerIds) {
          recordMcpSource({
            integrationId: srv.id,
            serverName: srv.name,
            toolName: "searchMeetingMcp",
            cached: res.cached,
          });
        }
        return {
          cached: res.cached,
          connectedServers: res.connectedServers,
          identity: res.identity,
          recentSummaries: res.recentSummaries,
          transcriptMatches: res.transcriptMatches,
        };
      },
    });
  }

  try {
    const aiResult = await generateText({
      model: runtime.model,
      stopWhen: stepCountIs(8),
      prepareStep: ({ stepNumber }) => (stepNumber >= 6 ? { toolChoice: "none" } : undefined),
      system: systemParts.join("\n"),
      prompt: enrichedPrompt,
      tools,
    });

    const citations = Array.from(citationMap.values()).slice(0, limit);
    const taskMatches = Array.from(taskMatchMap.values()).slice(0, Math.min(8, limit));
    const mcpSources = Array.from(mcpSourceMap.values());

    let synthesizedText = aiResult.text.trim();

    // If the model spent its step budget on tool calls without emitting a final text turn,
    // run one dedicated tool-free synthesis turn over the collected evidence.
    if (!synthesizedText) {
      const toolOutputNotes: string[] = [];
      for (const step of aiResult.steps ?? []) {
        for (const tr of step.toolResults ?? []) {
          try {
            const serialized = JSON.stringify(tr.output).slice(0, 1400);
            toolOutputNotes.push(`Tool ${tr.toolName}: ${serialized}`);
          } catch {
            // ignore non-serializable output
          }
        }
      }
      const evidenceBlocks: string[] = [];
      if (citations.length > 0) {
        evidenceBlocks.push(
          `Cited worklogs:\n${citations
            .slice(0, 6)
            .map((c) => `- [${c.date}] (${c.hoursLogged}h): ${c.snippet}`)
            .join("\n")}`,
        );
      }
      if (taskMatches.length > 0) {
        evidenceBlocks.push(
          `Matching tasks:\n${taskMatches
            .slice(0, 6)
            .map((t) => `- [${t.provider.toUpperCase()}] ${t.externalId} (${t.status}): ${t.title}`)
            .join("\n")}`,
        );
      }
      if (toolOutputNotes.length > 0) {
        evidenceBlocks.push(`Collected tool findings:\n${toolOutputNotes.slice(0, 6).join("\n")}`);
      }

      if (evidenceBlocks.length > 0) {
        const finalPass = await generateText({
          model: runtime.model,
          system: [
            "You are TrackerDo AI Brain. Synthesize a clear, direct, factual Markdown answer from the collected evidence.",
            "Group findings clearly with short bullet points, bold key takeaways, and cite dates like [2026-12-22] or ticket IDs.",
            "Do not dump raw JSON or mention internal tool names. If no blockers or matches exist, say so plainly.",
          ].join("\n"),
          prompt: `Question: ${question}\n\n${evidenceBlocks.join("\n\n")}`,
        }).catch(() => null);
        synthesizedText = finalPass?.text.trim() ?? "";
      }
    }

    if (synthesizedText) {
      return {
        question,
        answer: synthesizedText,
        mode: "agentic",
        provider: runtime.resolvedProvider,
        model: runtime.modelId,
        toolsUsed: Array.from(toolsUsed),
        citations,
        taskMatches,
        mcpSources,
      };
    }

    const localFallback = synthesizeLocalAnswerWithTasks(question, citations, taskMatches);
    return {
      question,
      answer: localFallback.answer,
      mode: localFallback.mode,
      provider: runtime.resolvedProvider,
      model: runtime.modelId,
      toolsUsed: Array.from(toolsUsed),
      citations,
      taskMatches,
      mcpSources,
    };
  } catch (err) {
    // Graceful fallback to deterministic FTS5 synthesis across worklogs & synced tasks
    const fallback = synthesizeLocalAnswerWithTasks(question, baselineHits, baselineTaskMatches);
    const errMsg = err instanceof Error ? err.message : "LLM call failed";
    return {
      question,
      answer: `${fallback.answer}\n\n_(Fallback to zero-key D1 FTS5 — ${runtime.resolvedProvider}/${runtime.modelId} unavailable: ${errMsg.slice(0, 140)})_`,
      mode: fallback.mode,
      provider: "local-fts5",
      model: "d1-fts5-extractive",
      toolsUsed: [],
      citations: baselineHits,
      taskMatches: baselineTaskMatches,
      mcpSources: [],
    };
  }
}

function normalizeUrlKey(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function classifyUrlLink(url: string, explicitLabel?: string): StandupWorkLink {
  const cleanUrl = url.trim().replace(/[.,;:!?)}\]]+$/, "");
  const ghPr = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(cleanUrl);
  if (ghPr?.[1] && ghPr[2] && ghPr[3]) {
    return {
      provider: "github",
      kind: "pr",
      label: explicitLabel?.trim() || `${ghPr[1]}/${ghPr[2]}#${ghPr[3]}`,
      url: cleanUrl,
      status: null,
    };
  }
  const ghIssue = /github\.com\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)/i.exec(cleanUrl);
  if (ghIssue?.[1] && ghIssue[2] && ghIssue[3]) {
    return {
      provider: "github",
      kind: "issue",
      label: explicitLabel?.trim() || `${ghIssue[1]}/${ghIssue[2]}#${ghIssue[3]}`,
      url: cleanUrl,
      status: null,
    };
  }
  const jiraBrowse = /\/browse\/([A-Z][A-Z0-9]+-\d+)/i.exec(cleanUrl);
  if (jiraBrowse?.[1] || /atlassian\.net/i.test(cleanUrl)) {
    return {
      provider: "jira",
      kind: "issue",
      label: explicitLabel?.trim() || (jiraBrowse?.[1]?.toUpperCase() ?? cleanUrl),
      url: cleanUrl,
      status: null,
    };
  }
  if (/app\.devin\.ai\/sessions\//i.test(cleanUrl)) {
    return {
      provider: "devin",
      kind: "devin",
      label: explicitLabel?.trim() || "Devin Session",
      url: cleanUrl,
      status: null,
    };
  }
  if (/github\.com\//i.test(cleanUrl)) {
    return {
      provider: "github",
      kind: "link",
      label: explicitLabel?.trim() || cleanUrl.replace(/^https?:\/\/(www\.)?/i, ""),
      url: cleanUrl,
      status: null,
    };
  }
  let fallbackLabel = cleanUrl;
  try {
    const parsed = new URL(cleanUrl);
    const shortPath =
      parsed.pathname.length > 36 ? `${parsed.pathname.slice(0, 36)}…` : parsed.pathname;
    fallbackLabel = `${parsed.hostname.replace(/^www\./i, "")}${shortPath === "/" ? "" : shortPath}`;
  } catch {
    // Keep raw URL
  }
  return {
    provider: "link",
    kind: "link",
    label: explicitLabel?.trim() || fallbackLabel,
    url: cleanUrl,
    status: null,
  };
}

function extractInlineUrls(texts: readonly string[]): StandupWorkLink[] {
  const results: StandupWorkLink[] = [];
  const seen = new Set<string>();

  for (const text of texts) {
    if (!text?.trim()) continue;

    // 1. Markdown links [label](https://...)
    const mdRe = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
    for (const m of text.matchAll(mdRe)) {
      const label = m[1]?.trim();
      const url = m[2]?.trim();
      if (!url) continue;
      const item = classifyUrlLink(url, label);
      const key = normalizeUrlKey(item.url);
      if (!seen.has(key)) {
        seen.add(key);
        results.push(item);
      }
    }

    // 2. Bare URLs
    const urlRe = /https?:\/\/[^\s<>()[\]"']+/g;
    for (const m of text.matchAll(urlRe)) {
      const rawUrl = m[0]?.trim();
      if (!rawUrl) continue;
      const item = classifyUrlLink(rawUrl);
      const key = normalizeUrlKey(item.url);
      if (!seen.has(key)) {
        seen.add(key);
        results.push(item);
      }
    }
  }

  return results;
}

function formatLinkTagPlain(link: StandupWorkLink): string {
  const p = link.provider.toLowerCase();
  if (p === "jira") return "Jira";
  if (p === "github") return link.kind === "pr" ? "GitHub PR" : "GitHub";
  if (p === "devin") return "Devin";
  if (p === "gtasks") return "Google Tasks";
  if (p === "mcp") return "Meeting";
  return "Link";
}

function isOpaqueInternalTaskId(id: string | null | undefined): boolean {
  if (!id) return true;
  const trimmed = id.trim();
  if (!trimmed) return true;
  return /^(?:MTG-\d{8}-[A-Z0-9]+|TASK-[A-Z0-9]+|BOT-[A-Za-z0-9_-]+|DEVIN-[A-Za-z0-9_-]+|PERS-[A-Za-z0-9_-]+)$/i.test(
    trimmed,
  );
}

function cleanStandupLinkLabel(raw: string): string {
  return raw
    .replace(/^(?:\[[^\]]+\]\s*)+/g, "")
    .replace(/^[^:]{2,40}:\s*Please work on the following TrackerDo Kanban task[^:\n]*:?\s*/i, "")
    .replace(/\*\*/g, "")
    .replace(/[[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 88);
}

function isTrivialDevinSessionTitle(title: string): boolean {
  const clean = cleanStandupLinkLabel(title).toLowerCase();
  if (!clean || clean.length <= 4) return true;
  if (/^(?:hi|hello|hey|test|ping)$/.test(clean)) return true;
  if (/^(?:if u |if you |what will be|can you tell|how do i|why is |check if )/i.test(clean)) {
    return true;
  }
  return false;
}

function taskToStandupLink(t: {
  provider: string;
  external_id: string;
  title: string;
  status: string;
  url?: string | null;
  metadata_json?: string | null;
}): StandupWorkLink | null {
  if (!t.url?.trim()) return null;
  let isPr = t.provider === "github" && /\/pull\/\d+/i.test(t.url);
  let effectiveStatus: string | null = t.status || null;
  if (t.metadata_json) {
    try {
      const meta = JSON.parse(t.metadata_json) as Record<string, unknown>;
      if (meta.kind === "github_pr" || meta.isPr === true) isPr = true;
      if (typeof meta.prState === "string" && meta.prState) effectiveStatus = meta.prState;
    } catch {
      // Ignore invalid metadata JSON
    }
  }
  const cleanTitle = cleanStandupLinkLabel(t.title);
  const shortExt =
    t.provider === "github" && t.external_id.includes("#")
      ? `PR #${t.external_id.split("#").pop()}`
      : isOpaqueInternalTaskId(t.external_id)
        ? ""
        : t.external_id;
  const label = shortExt ? `${shortExt} — ${cleanTitle}` : cleanTitle;
  return {
    provider: t.provider,
    kind: isPr ? "pr" : "issue",
    label: label.slice(0, 96),
    url: t.url.trim(),
    status: effectiveStatus,
  };
}

function stripTrailingWorkLinksSection(standup: string): string {
  const match = /(?:^|\n)\s*(?:#{1,3}\s*)?(?:\*{1,2})?Work Links:?(?:\*{1,2})?\s*(?:\n|$)/i.exec(
    standup,
  );
  if (!match) return standup.trim();
  return standup.slice(0, match.index).trim();
}

function appendMissingLinksToStandup(standup: string, links: readonly StandupWorkLink[]): string {
  const body = stripTrailingWorkLinksSection(standup);
  const curatedLinks = links.filter((l) => Boolean(l.url?.trim())).slice(0, 18);
  if (curatedLinks.length === 0) return body;

  const sectionLines: string[] = ["", "**Work Links**"];
  for (const link of curatedLinks) {
    const tag = formatLinkTagPlain(link);
    const cleanLabel = cleanStandupLinkLabel(link.label) || link.url;
    const statusPart = link.status ? ` (${link.status})` : "";
    sectionLines.push(`- [${tag}: ${cleanLabel}](${link.url})${statusPart}`);
  }
  return `${body}\n${sectionLines.join("\n")}`.trim();
}

export function standupDraftKey(userId: string, date: string, projectId?: string | null): string {
  const scoped =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;
  return scoped ? `standup:draft:${userId}:${scoped}:${date}` : `standup:draft:${userId}:${date}`;
}

export async function loadSavedStandupDraft(
  kv: KVNamespace,
  userId: string,
  targetDate?: string,
  projectId?: string | null,
  fallbackTodayIso?: string,
): Promise<StandupDraftResult | null> {
  const effectiveDate =
    targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate)
      ? targetDate
      : fallbackTodayIso && /^\d{4}-\d{2}-\d{2}$/.test(fallbackTodayIso)
        ? fallbackTodayIso
        : new Date().toISOString().slice(0, 10);
  const raw = await kv.get(standupDraftKey(userId, effectiveDate, projectId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StandupDraftResult;
    if (!parsed || typeof parsed.standup !== "string") return null;
    return {
      ...parsed,
      targetDate: parsed.targetDate ?? effectiveDate,
      slackText:
        parsed.slackText ??
        formatStandupSlackMessage({
          standup: parsed.standup,
          links: parsed.links ?? [],
        }),
    };
  } catch {
    return null;
  }
}

export async function saveStandupDraft(
  kv: KVNamespace,
  userId: string,
  draft: StandupDraftResult,
  projectId?: string | null,
): Promise<StandupDraftResult> {
  const effectiveDate = draft.targetDate || new Date().toISOString().slice(0, 10);
  const normalized: StandupDraftResult = {
    ...draft,
    targetDate: effectiveDate,
  };
  await kv.put(standupDraftKey(userId, effectiveDate, projectId), JSON.stringify(normalized));
  return normalized;
}

export async function updateSavedStandupDraft(
  kv: KVNamespace,
  userId: string,
  date: string,
  standupText: string,
  projectId?: string | null,
): Promise<StandupDraftResult> {
  const existing = await loadSavedStandupDraft(kv, userId, date, projectId);
  const cleaned = standupText.trim();
  const links = existing?.links ?? [];
  const updated: StandupDraftResult = {
    standup: cleaned,
    slackText: formatStandupSlackMessage({
      standup: cleaned,
      links,
    }),
    links,
    targetDate: date,
    provider: existing?.provider ?? "edited",
    model: existing?.model ?? "manual",
    datesCovered: existing?.datesCovered ?? [date],
  };
  await saveStandupDraft(kv, userId, updated, projectId);
  return updated;
}

export async function generateStandupDraft(opts: {
  env: ApiEnv;
  rawDb: D1Database;
  userId: string;
  targetDate?: string;
  projectId?: string | null;
  timezone?: string;
  workdayRolloverHour?: number;
}): Promise<StandupDraftResult> {
  const { env, rawDb, userId, targetDate } = opts;
  const requestedProjectId =
    opts.projectId && opts.projectId !== "all" && opts.projectId !== "inbox"
      ? opts.projectId.trim()
      : null;

  // Always isolate standup drafts to a concrete project board (falling back to the user's Default Board)
  // so Office, Freelance, and Hobby tasks/worklogs never mix into a single standup draft.
  const defaultProject = await ensureUserDefaultProject(rawDb, userId);
  let resolvedProject: {
    id: string;
    name: string;
    color: string;
    kind: string;
    communicationProfile: string;
    aiBrief: string;
  } = {
    id: defaultProject.id,
    name: defaultProject.name,
    color: defaultProject.color,
    kind: defaultProject.kind,
    communicationProfile: defaultProject.communicationProfile,
    aiBrief: defaultProject.aiBrief,
  };
  if (requestedProjectId && requestedProjectId !== defaultProject.id) {
    const foundProj = await rawDb
      .prepare(
        `SELECT id, name, color, kind, communication_profile, ai_brief
         FROM projects
         WHERE id = ?1 AND user_id = ?2
         LIMIT 1`,
      )
      .bind(requestedProjectId, userId)
      .first<{
        id: string;
        name: string;
        color: string;
        kind: string;
        communication_profile: string;
        ai_brief: string;
      }>();
    if (foundProj) {
      resolvedProject = {
        id: foundProj.id,
        name: foundProj.name,
        color: foundProj.color,
        kind: foundProj.kind,
        communicationProfile: foundProj.communication_profile,
        aiBrief: foundProj.ai_brief,
      };
    }
  }
  const scopedProjectId = resolvedProject.id;

  const [prefs, timePrefs] = await Promise.all([
    loadUserAiPrefs(env.SESSION_KV, userId),
    opts.timezone
      ? Promise.resolve({
          timezone: opts.timezone,
          savedTimezone: opts.timezone,
          timezoneAutoDetect: true,
          workdayRolloverHour: opts.workdayRolloverHour ?? 0,
        })
      : loadUserTimePrefs(rawDb, userId),
  ]);
  const runtime = resolveAiRuntime(env, prefs);
  const temporal = buildTemporalContextSummary(timePrefs.timezone, timePrefs.workdayRolloverHour);

  const todayIso = temporal.workdayTodayIso;
  const effectiveDate =
    targetDate && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) ? targetDate : todayIso;
  const isHistoricalDate = effectiveDate < todayIso;

  const [logsUpToDate, userTasks] = await Promise.all([
    fetchWorklogsUpToDateD1(rawDb, userId, effectiveDate, 4, scopedProjectId),
    fetchUserTasksD1(rawDb, userId, undefined, 50, scopedProjectId),
  ]);

  const selectedLog = logsUpToDate.find((r) => r.date === effectiveDate) ?? null;
  const priorLogs = logsUpToDate.filter((r) => r.date < effectiveDate);
  const previousLog = priorLogs[0] ?? null;
  const relevantLogs = [selectedLog, previousLog].filter((r): r is WorklogBasicRow => Boolean(r));
  const datesCovered = logsUpToDate.map((r) => r.date);

  // Collect tasks explicitly linked to the covered worklogs (including per-task hours_spent & details)
  const coveredWorklogIds = relevantLogs.map((w) => w.id).slice(0, 10);
  const linkedTaskRows: Array<{
    worklog_id: string;
    hours_spent: number;
    task_id: string;
    provider: string;
    external_id: string;
    title: string;
    status: string;
    url: string | null;
    description: string | null;
    priority: string | null;
    due_date: string | null;
    merged_sources_json: string | null;
    metadata_json: string | null;
  }> = [];

  if (coveredWorklogIds.length > 0) {
    const placeholders = coveredWorklogIds.map((_, idx) => `?${idx + 1}`).join(", ");
    const binds: unknown[] = [...coveredWorklogIds];
    let projectClause = "";
    if (scopedProjectId) {
      binds.push(scopedProjectId);
      projectClause = ` AND t.project_id = ?${binds.length}`;
    }
    const res = await rawDb
      .prepare(
        `SELECT l.worklog_id, l.hours_spent, t.id AS task_id, t.provider, t.external_id, t.title, t.status, t.url, t.description, t.priority, t.due_date, t.merged_sources_json, t.metadata_json
         FROM worklog_task_links l
         JOIN external_tasks t ON l.task_id = t.id
         WHERE l.worklog_id IN (${placeholders})${projectClause}`,
      )
      .bind(...binds)
      .all<{
        worklog_id: string;
        hours_spent: number;
        task_id: string;
        provider: string;
        external_id: string;
        title: string;
        status: string;
        url: string | null;
        description: string | null;
        priority: string | null;
        due_date: string | null;
        merged_sources_json: string | null;
        metadata_json: string | null;
      }>();
    linkedTaskRows.push(...(res.results ?? []));
  }

  // Also detect tasks mentioned by external_id inside the covered worklog text/markdown
  // (strictly exclude private_next_note from team-facing standup context)
  const combinedWorklogText = relevantLogs
    .flatMap((w) => [w.content_markdown ?? "", w.content_text ?? ""])
    .join("\n");
  const combinedWorklogLower = combinedWorklogText.toLowerCase();

  const mentionedTasks = userTasks.filter((t) => {
    if (!t.external_id || t.external_id.length < 3) return false;
    return combinedWorklogLower.includes(t.external_id.toLowerCase());
  });

  // Compute the recent activity window around effectiveDate in the user's timezone & workday rollover
  // (prior workday — Friday if Monday — through effectiveDate)
  const effectiveDow = dayOfWeekOfDateIso(effectiveDate);
  const lookbackDays = effectiveDow === 1 ? 3 : 1; // Monday looks back to Friday; other days look back to yesterday
  const windowStartIso = shiftDateIso(effectiveDate, -lookbackDays);
  const windowBounds = workdayRangeBoundsUtc(
    windowStartIso,
    effectiveDate,
    temporal.timezone,
    temporal.workdayRolloverHour,
  );
  const windowStartSec = windowBounds.startSec;
  const windowEndSec = windowBounds.endSec;

  const toDateIsoFromTs = (ts: number | null | undefined): string | null => {
    if (!ts) return null;
    return workdayIsoInTimeZone(ts, temporal.timezone, temporal.workdayRolloverHour);
  };

  // Tasks updated within [windowStartIso..effectiveDate] (including completed/merged Jira & GitHub PRs!)
  const recentWindowTasks = userTasks.filter((t) => {
    const iso = toDateIsoFromTs(t.updated_at);
    if (!iso) return false;
    return iso >= windowStartIso && iso <= effectiveDate;
  });

  const isCompletedOrMerged = (t: { status: string; metadata_json?: string | null }): boolean => {
    const st = t.status.toLowerCase();
    if (["done", "completed", "closed", "merged", "resolved"].includes(st)) return true;
    if (t.metadata_json) {
      try {
        const m = JSON.parse(t.metadata_json) as Record<string, unknown>;
        if (m.prState === "merged" || m.prState === "closed") return true;
      } catch {
        // Ignore
      }
    }
    return false;
  };

  const recentlyCompletedOrMergedTasks = recentWindowTasks.filter(isCompletedOrMerged).slice(0, 8);
  const recentActiveWindowTasks = recentWindowTasks
    .filter((t) => !isCompletedOrMerged(t))
    .slice(0, 8);

  // Query recent personal task comments (in the standup date window) so task progress notes are included!
  const commentBinds: unknown[] = [userId, windowStartSec, windowEndSec];
  let commentProjectClause = "";
  if (scopedProjectId) {
    commentBinds.push(scopedProjectId);
    commentProjectClause = ` AND t.project_id = ?${commentBinds.length}`;
  }
  const recentCommentRows = await rawDb
    .prepare(
      `SELECT c.task_id, c.content_markdown, c.content_text, c.created_at,
              t.provider, t.external_id, t.title, t.status, t.url, t.metadata_json
       FROM task_comments c
       JOIN external_tasks t ON c.task_id = t.id
       WHERE c.user_id = ?1
         AND c.created_at >= ?2
         AND c.created_at <= ?3${commentProjectClause}
       ORDER BY c.created_at DESC
       LIMIT 16`,
    )
    .bind(...commentBinds)
    .all<{
      task_id: string;
      content_markdown: string;
      content_text: string;
      created_at: number;
      provider: string;
      external_id: string;
      title: string;
      status: string;
      url: string | null;
      metadata_json: string | null;
    }>()
    .then((r) => r.results ?? [])
    .catch(() => []);

  // Collect all task IDs we want to enrich with linked PRs, Devin sessions, and comments
  const enrichedTaskIdSet = new Set<string>([
    ...linkedTaskRows.map((t) => t.task_id),
    ...mentionedTasks.map((t) => t.id),
    ...recentlyCompletedOrMergedTasks.map((t) => t.id),
    ...recentActiveWindowTasks.map((t) => t.id),
    ...recentCommentRows.map((c) => c.task_id),
  ]);

  const enrichedTaskIds = Array.from(enrichedTaskIdSet).slice(0, 30);

  const taskPrRows: Array<{
    task_id: string;
    external_id: string;
    title: string;
    status: string;
    url: string | null;
    metadata_json: string | null;
  }> = [];
  const taskDevinRows: Array<{
    task_id: string;
    devin_session_id: string;
    title: string;
    status: string;
    status_detail: string | null;
    last_message: string | null;
    url: string | null;
    pull_requests_json: string | null;
  }> = [];
  const linkedTaskCommentRows: Array<{
    task_id: string;
    content_markdown: string;
    content_text: string;
    created_at: number;
    external_id: string;
    title: string;
  }> = [];

  if (enrichedTaskIds.length > 0) {
    const placeholders = enrichedTaskIds.map((_, idx) => `?${idx + 2}`).join(", ");
    const [prRes, devinRes, taskCommRes] = await Promise.all([
      rawDb
        .prepare(
          `SELECT p.task_id, t.external_id, t.title, t.status, t.url, t.metadata_json
           FROM task_pr_links p
           JOIN external_tasks t ON p.pr_task_id = t.id
           WHERE p.user_id = ?1 AND p.task_id IN (${placeholders})`,
        )
        .bind(userId, ...enrichedTaskIds)
        .all<{
          task_id: string;
          external_id: string;
          title: string;
          status: string;
          url: string | null;
          metadata_json: string | null;
        }>(),
      rawDb
        .prepare(
          `SELECT s.task_id, s.devin_session_id, s.title, s.status, s.status_detail, s.last_message, s.url, s.pull_requests_json, b.name AS bot_name
           FROM devin_sessions s
           LEFT JOIN devin_bots b ON s.bot_id = b.id
           WHERE s.user_id = ?1 AND s.task_id IN (${placeholders})
           ORDER BY s.updated_at DESC`,
        )
        .bind(userId, ...enrichedTaskIds)
        .all<{
          task_id: string;
          devin_session_id: string;
          title: string;
          status: string;
          status_detail: string | null;
          last_message: string | null;
          url: string | null;
          pull_requests_json: string | null;
          bot_name: string | null;
        }>(),
      rawDb
        .prepare(
          `SELECT c.task_id, c.content_markdown, c.content_text, c.created_at, t.external_id, t.title
           FROM task_comments c
           JOIN external_tasks t ON c.task_id = t.id
           WHERE c.user_id = ?1 AND c.task_id IN (${placeholders}) AND c.created_at <= ?${enrichedTaskIds.length + 2}
           ORDER BY c.created_at DESC
           LIMIT 12`,
        )
        .bind(userId, ...enrichedTaskIds, windowEndSec)
        .all<{
          task_id: string;
          content_markdown: string;
          content_text: string;
          created_at: number;
          external_id: string;
          title: string;
        }>()
        .catch(() => ({ results: [] })),
    ]);
    taskPrRows.push(...(prRes.results ?? []));
    taskDevinRows.push(
      ...(devinRes.results ?? []).map((row) => ({
        task_id: row.task_id,
        devin_session_id: row.devin_session_id,
        title: row.bot_name ? `[${row.bot_name}] ${row.title}` : row.title,
        status: row.status,
        status_detail: row.status_detail,
        last_message: row.last_message,
        url: row.url,
        pull_requests_json: row.pull_requests_json,
      })),
    );
    linkedTaskCommentRows.push(...(taskCommRes.results ?? []));
  }

  // Include board-scoped Devin Bots (auto_include_in_standup = 1) + their child sessions within the workday window
  const botStandupRows = await rawDb
    .prepare(
      scopedProjectId
        ? `SELECT s.task_id, s.devin_session_id, s.title, s.status, s.status_detail, s.last_message, s.url, s.pull_requests_json, b.name AS bot_name
           FROM devin_sessions s
           JOIN devin_bots b ON s.bot_id = b.id
           WHERE s.user_id = ?1 AND b.project_id = ?2 AND b.auto_include_in_standup = 1
             AND s.updated_at >= ?3 AND s.updated_at <= ?4
           ORDER BY s.updated_at DESC
           LIMIT 12`
        : `SELECT s.task_id, s.devin_session_id, s.title, s.status, s.status_detail, s.last_message, s.url, s.pull_requests_json, b.name AS bot_name
           FROM devin_sessions s
           JOIN devin_bots b ON s.bot_id = b.id
           WHERE s.user_id = ?1 AND b.auto_include_in_standup = 1
             AND s.updated_at >= ?2 AND s.updated_at <= ?3
           ORDER BY s.updated_at DESC
           LIMIT 12`,
    )
    .bind(
      ...(scopedProjectId
        ? [userId, scopedProjectId, windowStartSec, windowEndSec]
        : [userId, windowStartSec, windowEndSec]),
    )
    .all<{
      task_id: string | null;
      devin_session_id: string;
      title: string;
      status: string;
      status_detail: string | null;
      last_message: string | null;
      url: string | null;
      pull_requests_json: string | null;
      bot_name: string;
    }>()
    .then((r) => r.results ?? [])
    .catch(() => []);

  const seenDevinIds = new Set(taskDevinRows.map((d) => d.devin_session_id));
  for (const row of botStandupRows) {
    if (!seenDevinIds.has(row.devin_session_id)) {
      seenDevinIds.add(row.devin_session_id);
      taskDevinRows.push({
        task_id: row.task_id ?? "",
        devin_session_id: row.devin_session_id,
        title: `[${row.bot_name}] ${row.title}`,
        status: row.status,
        status_detail: row.status_detail,
        last_message: row.last_message,
        url: row.url,
        pull_requests_json: row.pull_requests_json,
      });
    }
  }

  // Deduplicate all collected work links (Jira, GitHub PRs/Issues, Devin, merged sources, inline URLs)
  const links: StandupWorkLink[] = [];
  const seenUrls = new Set<string>();
  const addLink = (link: StandupWorkLink | null) => {
    if (!link?.url?.trim()) return;
    const key = normalizeUrlKey(link.url);
    if (!key || seenUrls.has(key)) return;
    seenUrls.add(key);
    links.push(link);
  };
  const addMergedSourceLinks = (mergedSourcesJson: string | null | undefined) => {
    if (!mergedSourcesJson?.trim()) return;
    try {
      const parsed = JSON.parse(mergedSourcesJson) as Array<{
        provider?: string;
        externalId?: string;
        title?: string;
        status?: string | null;
        url?: string | null;
      }>;
      if (!Array.isArray(parsed)) return;
      for (const s of parsed) {
        if (s.url && s.provider && s.externalId && s.title) {
          addLink(
            taskToStandupLink({
              provider: s.provider,
              external_id: s.externalId,
              title: s.title,
              status: s.status ?? "merged",
              url: s.url,
            }),
          );
        }
      }
    } catch {
      // Ignore malformed JSON
    }
  };

  // 1. Explicitly linked tasks (selected day first, then previous day)
  const selectedLogId = selectedLog?.id;
  const sortedLinkedTasks = [...linkedTaskRows].sort((a, b) => {
    if (a.worklog_id === selectedLogId && b.worklog_id !== selectedLogId) return -1;
    if (b.worklog_id === selectedLogId && a.worklog_id !== selectedLogId) return 1;
    return 0;
  });
  for (const t of sortedLinkedTasks) {
    addLink(taskToStandupLink(t));
    addMergedSourceLinks(t.merged_sources_json);
  }

  // 2. Linked PRs for those tasks
  for (const pr of taskPrRows) {
    addLink(
      taskToStandupLink({
        provider: "github",
        external_id: pr.external_id,
        title: pr.title,
        status: pr.status,
        url: pr.url,
        metadata_json: pr.metadata_json,
      }),
    );
  }

  // 3. Devin sessions (& Devin-opened PRs) for those tasks
  // Always include PRs opened by Devin; only add raw Devin session URLs if no PRs exist & not a trivial Q&A chat
  let addedDevinSessionLinks = 0;
  for (const s of taskDevinRows) {
    let sessionPrCount = 0;
    if (s.pull_requests_json) {
      try {
        const prs = JSON.parse(s.pull_requests_json) as Array<{
          prUrl?: string;
          prState?: string;
        }>;
        for (const pr of prs) {
          if (pr.prUrl?.trim()) {
            sessionPrCount += 1;
            const classified = classifyUrlLink(pr.prUrl.trim());
            addLink({ ...classified, status: pr.prState ?? classified.status ?? null });
          }
        }
      } catch {
        // Ignore malformed JSON
      }
    }

    const cleanedTitle = cleanStandupLinkLabel(s.title || "");
    if (
      sessionPrCount === 0 &&
      addedDevinSessionLinks < 3 &&
      !isTrivialDevinSessionTitle(cleanedTitle)
    ) {
      const sessionUrl =
        s.url?.trim() || `https://app.devin.ai/sessions/${encodeURIComponent(s.devin_session_id)}`;
      addLink({
        provider: "devin",
        kind: "devin",
        label: cleanedTitle || s.devin_session_id,
        url: sessionUrl,
        status: s.status || null,
      });
      addedDevinSessionLinks += 1;
    }
  }

  // 4. Tasks mentioned by key, recently completed/merged Jira & GitHub PRs, and tasks with recent comments
  for (const t of [
    ...mentionedTasks,
    ...recentlyCompletedOrMergedTasks,
    ...recentActiveWindowTasks,
  ]) {
    addLink(taskToStandupLink(t));
    addMergedSourceLinks(t.merged_sources_json);
  }
  for (const c of recentCommentRows) {
    addLink(taskToStandupLink(c));
  }

  // 5. Any inline URLs / Markdown links written inside the covered worklogs & task comments
  // (strictly exclude private_next_note so private URLs are never attached to standup links)
  for (const inlineLink of extractInlineUrls([
    ...relevantLogs.flatMap((w) => [w.content_markdown ?? "", w.content_text ?? ""]),
    ...recentCommentRows.map((c) => c.content_markdown || c.content_text || ""),
  ])) {
    addLink(inlineLink);
  }

  // 6. For today's standup, include active open tasks (up to 6) for "Today" context
  const openTasksForToday = !isHistoricalDate
    ? userTasks.filter((t) => !isCompletedOrMerged(t)).slice(0, 6)
    : [];
  for (const t of openTasksForToday) {
    if (links.length < 20) {
      addLink(taskToStandupLink(t));
    }
  }

  // Build unified, deduplicated rich task context covering linked tasks (with hoursSpent),
  // mentioned tasks, recently completed/merged Jira & GitHub PRs, linked PR details, and active tasks
  const contextTaskMap = new Map<string, Record<string, unknown>>();
  const pushContextTask = (key: string, item: Record<string, unknown>) => {
    if (!contextTaskMap.has(key)) {
      contextTaskMap.set(key, item);
    }
  };
  for (const t of sortedLinkedTasks) {
    pushContextTask(t.task_id, {
      source: "linked_to_worklog",
      provider: t.provider,
      ...(isOpaqueInternalTaskId(t.external_id) ? {} : { refKey: t.external_id }),
      title: cleanStandupLinkLabel(t.title),
      status: t.status,
      priority: t.priority ?? undefined,
      dueDate: t.due_date ?? undefined,
      description: t.description ? t.description.slice(0, 260) : undefined,
      url: t.url,
      meta: summarizeTaskMeta(t.metadata_json),
    });
  }
  for (const t of recentlyCompletedOrMergedTasks) {
    pushContextTask(t.id, {
      source: "recently_completed_or_merged",
      provider: t.provider,
      ...(isOpaqueInternalTaskId(t.external_id) ? {} : { refKey: t.external_id }),
      title: cleanStandupLinkLabel(t.title),
      status: t.status,
      updatedDate: toDateIsoFromTs(t.updated_at),
      description: t.description ? t.description.slice(0, 220) : undefined,
      url: t.url ?? null,
      meta: summarizeTaskMeta(t.metadata_json),
    });
  }
  for (const t of mentionedTasks) {
    pushContextTask(t.id, {
      source: "mentioned_in_worklog",
      provider: t.provider,
      ...(isOpaqueInternalTaskId(t.external_id) ? {} : { refKey: t.external_id }),
      title: cleanStandupLinkLabel(t.title),
      status: t.status,
      description: t.description ? t.description.slice(0, 220) : undefined,
      url: t.url ?? null,
      meta: summarizeTaskMeta(t.metadata_json),
    });
  }
  for (const pr of taskPrRows) {
    pushContextTask(`pr:${pr.external_id}`, {
      source: "linked_pr",
      provider: "github",
      refKey: pr.external_id,
      title: cleanStandupLinkLabel(pr.title),
      status: pr.status,
      url: pr.url,
      meta: summarizeTaskMeta(pr.metadata_json),
    });
  }
  for (const t of [...recentActiveWindowTasks, ...openTasksForToday]) {
    pushContextTask(t.id, {
      source: "active_task",
      provider: t.provider,
      ...(isOpaqueInternalTaskId(t.external_id) ? {} : { refKey: t.external_id }),
      title: cleanStandupLinkLabel(t.title),
      status: t.status,
      priority: t.priority ?? undefined,
      dueDate: t.due_date ?? undefined,
      description: t.description ? t.description.slice(0, 220) : undefined,
      url: t.url ?? null,
      meta: summarizeTaskMeta(t.metadata_json),
    });
  }

  const relevantTasksForContext = Array.from(contextTaskMap.values()).slice(0, 20);

  // Merge & deduplicate task comments for standup progress context
  const commentContextList: Array<{
    taskId: string;
    externalId: string;
    taskTitle: string;
    date: string | null;
    localTime?: string;
    note: string;
  }> = [];
  const seenComments = new Set<string>();
  for (const c of [...recentCommentRows, ...linkedTaskCommentRows]) {
    const note = (c.content_text || c.content_markdown || "").trim();
    if (!note) continue;
    const key = `${c.task_id}:${c.created_at}:${note.slice(0, 40)}`;
    if (seenComments.has(key)) continue;
    seenComments.add(key);
    commentContextList.push({
      taskId: c.task_id,
      externalId: c.external_id,
      taskTitle: c.title,
      date: toDateIsoFromTs(c.created_at),
      localTime: formatInstantInTimeZone(c.created_at, temporal.timezone, { includeTz: true }),
      note: note.slice(0, 320),
    });
  }

  const devinContextList = taskDevinRows
    .filter((s) => !isTrivialDevinSessionTitle(s.title))
    .slice(0, 12)
    .map((s) => ({
      title: cleanStandupLinkLabel(s.title),
      status: s.status,
      statusDetail: s.status_detail ? s.status_detail.slice(0, 160) : undefined,
      lastMessage: s.last_message ? s.last_message.slice(0, 260) : undefined,
    }));

  const finalizeResult = async (
    rawStandup: string,
    provider: string,
    model: string,
  ): Promise<StandupDraftResult> => {
    const standupWithLinks = appendMissingLinksToStandup(rawStandup, links);
    const slackText = formatStandupSlackMessage({
      standup: standupWithLinks,
      links,
    });
    const result: StandupDraftResult = {
      standup: standupWithLinks,
      slackText,
      links,
      targetDate: effectiveDate,
      projectId: resolvedProject.id,
      projectName: resolvedProject.name,
      projectColor: resolvedProject.color,
      provider,
      model,
      datesCovered,
    };
    await saveStandupDraft(env.SESSION_KV, userId, result, scopedProjectId).catch(() => undefined);
    return result;
  };

  const buildDeterministic = async (): Promise<StandupDraftResult> => {
    const lines: string[] = [`${resolvedProject.name} — Daily Standup (${effectiveDate})`, ""];

    if (selectedLog) {
      if (previousLog) {
        lines.push(
          `• Previous (${previousLog.date}, ${previousLog.hours_logged}h): ${
            previousLog.content_text.trim().slice(0, 260) || "Logged work."
          }`,
        );
      }
      lines.push(
        `• ${isHistoricalDate ? `Work on ${effectiveDate}` : `Today (${effectiveDate})`} (${selectedLog.hours_logged}h): ${
          selectedLog.content_text.trim().slice(0, 320) || "Worklog recorded."
        }`,
      );
    } else if (previousLog) {
      lines.push(
        `• Yesterday / Previous (${previousLog.date}, ${previousLog.hours_logged}h): ${
          previousLog.content_text.trim().slice(0, 280) || "Logged work."
        }`,
      );
      const firstActive = relevantTasksForContext[0];
      lines.push(
        `• ${isHistoricalDate ? `Plan for ${effectiveDate}` : "Today"}: ${
          firstActive
            ? `Focus on ${String(firstActive.id ?? "")}: ${String(firstActive.title ?? "")}`
            : `No worklog recorded yet for ${effectiveDate}.`
        }`,
      );
    } else {
      lines.push(`• No worklogs found on or before ${effectiveDate}.`);
      const firstActive = relevantTasksForContext[0];
      if (firstActive) {
        lines.push(`• Focus: ${String(firstActive.id ?? "")}: ${String(firstActive.title ?? "")}`);
      }
    }

    if (recentlyCompletedOrMergedTasks.length > 0) {
      const doneSummary = recentlyCompletedOrMergedTasks
        .slice(0, 4)
        .map((t) => `${t.external_id} (${t.status}): ${t.title}`)
        .join("; ");
      lines.push(`• Completed / Merged Updates: ${doneSummary}`);
    }

    if (sortedLinkedTasks.length > 0) {
      const loggedSummary = sortedLinkedTasks
        .slice(0, 4)
        .map(
          (t) => `${t.external_id}${t.hours_spent > 0 ? ` (${t.hours_spent}h)` : ""}: ${t.title}`,
        )
        .join("; ");
      lines.push(`• Linked Tasks: ${loggedSummary}`);
    }

    if (commentContextList.length > 0) {
      const topNote = commentContextList[0];
      if (topNote) {
        lines.push(`• Task Notes (${topNote.externalId}): ${topNote.note.slice(0, 200)}`);
      }
    }

    const blocked = selectedLog?.mood === "blocked" || previousLog?.mood === "blocked";
    lines.push(`• Blockers: ${blocked ? "Flagged as blocked in daily check-in." : "None."}`);

    return finalizeResult(lines.join("\n"), "local-fts5", "deterministic-standup");
  };

  if (
    !runtime.model ||
    (logsUpToDate.length === 0 &&
      relevantTasksForContext.length === 0 &&
      commentContextList.length === 0)
  ) {
    return buildDeterministic();
  }

  try {
    const context = JSON.stringify(
      {
        targetDate: effectiveDate,
        activityWindowStart: windowStartIso,
        isHistoricalDate,
        userTimezone: temporal.timezone,
        userOffset: temporal.offsetLabel,
        workdayRolloverHour: temporal.workdayRolloverHour,
        currentLocalTime: temporal.currentLocalDateTime,
        selectedDayWorklog: selectedLog
          ? {
              date: selectedLog.date,
              hours: selectedLog.hours_logged,
              mood: selectedLog.mood,
              content: (selectedLog.content_markdown || selectedLog.content_text).slice(0, 1600),
            }
          : null,
        previousWorklogs: priorLogs.slice(0, 2).map((r) => ({
          date: r.date,
          hours: r.hours_logged,
          mood: r.mood,
          content: (r.content_markdown || r.content_text).slice(0, 900),
        })),
        tasks: relevantTasksForContext,
        recentTaskComments: commentContextList.slice(0, 12),
        devinSessions: devinContextList,
        workLinks: links.slice(0, 20),
      },
      null,
      2,
    );

    const projectToneInstruction =
      TONE_INSTRUCTIONS[defaultToneForProfile(resolvedProject.communicationProfile)];
    const res = await generateText({
      model: runtime.model,
      system:
        `Draft a clear, natural, meeting-ready standup update EXCLUSIVELY for project board "${resolvedProject.name}" (${resolvedProject.kind}) for ${effectiveDate} (${temporal.timezone}, ${temporal.offsetLabel}). ` +
        `${projectToneInstruction} ` +
        (resolvedProject.aiBrief.trim()
          ? `Project context: ${resolvedProject.aiBrief.trim().slice(0, 400)}. `
          : "") +
        `STRICT ISOLATION: Only report work belonging to "${resolvedProject.name}" from the provided JSON. Never invent items or pull from other projects. ` +
        "SPEAKABLE POINT-BY-POINT FORMAT (critical — the user will read these bullets out loud in a standup meeting AND send them in Slack):\n" +
        `1. Start with a single title line: **${resolvedProject.name} — Daily Standup (${effectiveDate})**\n` +
        (isHistoricalDate
          ? `2. Use 3 short sections with markdown bullets (- ): **Done / Shipped**, **Follow-ups / Next**, and **Blockers & Needs Review**.\n`
          : "2. Use 3 short sections with markdown bullets (- ): **Done / Shipped**, **In Progress / Today**, and **Blockers & Needs Review**.\n") +
        "3. Write ONE concise, speakable sentence per bullet — describe the actual feature, bug fix, or outcome in plain human English starting with an action verb (e.g. 'Shipped webhook signature verification and invoice tax rounding — E2E verified on staging (PRs #412, #418).'). Never cram 4 unrelated topics into one dense line.\n" +
        "4. Put real external refs (PR #number, Jira key like BILL-204) neatly in parentheses at the END of the bullet so they are easy to skip when speaking out loud while keeping full traceability for Slack readers.\n" +
        "5. NEVER output opaque internal IDs (MTG-*, TASK-*, BOT-*, DEVIN-*), internal personal bot nicknames (like 'Outcome Bot', 'Triage Bot', 'Feature Bot', 'TrackerDo'), or per-task hour math like '1h logged per linked task (19h)'. Translate every item into the real feature or engineering work it represents.\n" +
        "6. In **Blockers & Needs Review**, list concrete asks (which PRs need review/CI, what needs post-deploy verification, or who you are syncing with). Write '- None.' if there are no blockers.\n" +
        "7. Do NOT write a 'Work Links:' section or paste raw URLs — the app automatically attaches a clean clickable Work Links block below your bullets.\n" +
        "8. Keep it crisp and scannable (roughly 140–240 words total, 3–6 bullets in Done, 2–5 bullets in Today, 1–3 bullets in Blockers). Use only facts from the provided JSON.",
      prompt: `Generate my speakable, point-by-point "${resolvedProject.name}" standup update for ${effectiveDate} from this context:\n${context}`,
    });

    if (res.text.trim()) {
      return finalizeResult(res.text.trim(), runtime.resolvedProvider, runtime.modelId);
    }
    return buildDeterministic();
  } catch {
    return buildDeterministic();
  }
}

export function defaultToneForProfile(profile: CommunicationProfile | string): ProjectUpdateTone {
  switch (profile) {
    case "office_standup":
      return "office_standup";
    case "client_update":
      return "client_update";
    case "devlog":
      return "devlog";
    case "async_handoff":
      return "async_handoff";
    default:
      return "office_standup";
  }
}

const TONE_INSTRUCTIONS: Record<ProjectUpdateTone, string> = {
  office_standup:
    "Write a crisp, speakable engineering standup that sounds natural when read aloud point-by-point in a daily meeting and reads cleanly when posted to Slack.",
  client_update:
    "Write a polished, outcome-focused client progress digest: **Executive Summary**, **Milestones & Deliverables Shipped**, **Hours Invested**, **Up Next**, and **Decisions Needed**. Avoid internal jargon; emphasize business value.",
  devlog:
    "Write an engaging, concise build-in-public devlog / release note: **What Shipped**, **Technical Highlights**, and **Next Milestone**. Energetic, clear, ready to share with a community.",
  async_handoff:
    "Write a structured async handoff note for a teammate or future self: **Current State**, **Open PRs & Branches**, **Key Decisions / Gotchas**, and **Exact Next Step**.",
  blocker_escalation:
    "Write a direct, constructive blocker escalation note: **Blocker Summary**, **Business / Timeline Impact**, **What Was Tried**, and **Specific Ask / Decision Needed**.",
  weekend_resume:
    "Write a friendly personal context-resume note so you can jump right back into this project after days away: **Where You Left Off**, **Active Items**, and **Quick 15-Minute First Step**.",
};

export async function generateProjectUpdateDraft(opts: {
  env: ApiEnv;
  rawDb: D1Database;
  userId: string;
  project: ProjectRow;
  tone?: ProjectUpdateTone;
  fromDate?: string;
  toDate?: string;
  extraContext?: string;
  timezone?: string;
  workdayRolloverHour?: number;
}): Promise<ProjectUpdateDraftResult> {
  const { env, rawDb, userId, project } = opts;
  const timePrefs = opts.timezone
    ? {
        timezone: opts.timezone,
        savedTimezone: opts.timezone,
        timezoneAutoDetect: true,
        workdayRolloverHour: opts.workdayRolloverHour ?? 0,
      }
    : await loadUserTimePrefs(rawDb, userId);
  const todayIso = todayWorkdayIso(timePrefs.timezone, timePrefs.workdayRolloverHour);
  const effectiveTo =
    opts.toDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.toDate) ? opts.toDate : todayIso;
  const effectiveFrom =
    opts.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.fromDate)
      ? opts.fromDate
      : shiftDateIso(effectiveTo, -7);

  const [bindings, projectTasks, prefs] = await Promise.all([
    loadProjectBindingsWithIntegrations(rawDb, userId, project.id),
    fetchUserTasksD1(rawDb, userId, undefined, 60, project.id),
    loadUserAiPrefs(env.SESSION_KV, userId),
  ]);

  let suggestedTarget: string | null = null;
  let suggestedIntegrationId: string | null = null;
  let suggestedWorkspaceName: string | null = null;
  let commsToneOverride: ProjectUpdateTone | null = null;
  for (const b of bindings) {
    if (b.provider === "slack" && b.enabled) {
      if (!suggestedIntegrationId) {
        suggestedIntegrationId = b.integrationId;
        suggestedWorkspaceName = b.integrationDisplayName;
      }
      if (b.commsConfig.defaultChannel && !suggestedTarget) {
        suggestedTarget = b.commsConfig.defaultChannel;
      }
      if (b.commsConfig.toneOverride && !commsToneOverride) {
        commsToneOverride = b.commsConfig.toneOverride;
      }
    }
  }

  const effectiveTone: ProjectUpdateTone =
    opts.tone ?? commsToneOverride ?? defaultToneForProfile(project.communicationProfile);

  // Query hours explicitly logged to tasks belonging to THIS project in [effectiveFrom..effectiveTo]
  const hoursRes = await rawDb
    .prepare(
      `SELECT COALESCE(SUM(l.hours_spent), 0) AS total_hours,
              t.id AS task_id, t.external_id, t.title, t.status, t.url, l.hours_spent, w.date
       FROM worklog_task_links l
       JOIN worklogs w ON w.id = l.worklog_id
       JOIN external_tasks t ON t.id = l.task_id
       WHERE w.user_id = ?1
         AND t.project_id = ?2
         AND w.date >= ?3
         AND w.date <= ?4
       GROUP BY t.id, w.date
       ORDER BY w.date DESC
       LIMIT 40`,
    )
    .bind(userId, project.id, effectiveFrom, effectiveTo)
    .all<{
      total_hours: number;
      task_id: string;
      external_id: string;
      title: string;
      status: string;
      url: string | null;
      hours_spent: number;
      date: string;
    }>()
    .then((r) => r.results ?? [])
    .catch(() => []);

  const hoursLogged =
    Math.round(hoursRes.reduce((acc, r) => acc + (Number(r.hours_spent) || 0), 0) * 100) / 100;

  // Query recent comments & Devin sessions strictly belonging to this project
  const [projectComments, projectDevinSessions] = await Promise.all([
    rawDb
      .prepare(
        `SELECT c.content_text, c.content_markdown, c.created_at, t.external_id, t.title
         FROM task_comments c
         JOIN external_tasks t ON t.id = c.task_id
         WHERE c.user_id = ?1 AND t.project_id = ?2
         ORDER BY c.created_at DESC
         LIMIT 12`,
      )
      .bind(userId, project.id)
      .all<{
        content_text: string;
        content_markdown: string;
        created_at: number;
        external_id: string;
        title: string;
      }>()
      .then((r) => r.results ?? [])
      .catch(() => []),
    rawDb
      .prepare(
        `SELECT devin_session_id, title, status, last_message, url, pull_requests_json, bot_id
         FROM devin_sessions
         WHERE user_id = ?1 AND project_id = ?2
         ORDER BY updated_at DESC
         LIMIT 10`,
      )
      .bind(userId, project.id)
      .all<{
        devin_session_id: string;
        title: string;
        status: string;
        last_message: string | null;
        url: string | null;
        pull_requests_json: string | null;
        bot_id: string | null;
      }>()
      .then((r) => r.results ?? [])
      .catch(() => []),
  ]);

  const projectDevinBots = await rawDb
    .prepare(
      `SELECT id, name, kind, status, outcome_goal, needs_you_count, active_children_count
       FROM devin_bots
       WHERE user_id = ?1 AND project_id = ?2 AND auto_include_in_standup = 1
       ORDER BY updated_at DESC
       LIMIT 8`,
    )
    .bind(userId, project.id)
    .all<{
      id: string;
      name: string;
      kind: string;
      status: string;
      outcome_goal: string;
      needs_you_count: number;
      active_children_count: number;
    }>()
    .then((r) => r.results ?? [])
    .catch(() => []);
  const projectBotNameMap = new Map(projectDevinBots.map((b) => [b.id, b.name]));

  const doneSet = new Set(["done", "completed", "closed", "merged", "resolved"]);
  const doneTasks = projectTasks.filter((t) => doneSet.has(t.status.toLowerCase()));
  const inProgressTasks = projectTasks.filter((t) =>
    ["in_progress", "in_review", "review", "active"].includes(t.status.toLowerCase()),
  );
  const openTodoTasks = projectTasks.filter(
    (t) => !doneSet.has(t.status.toLowerCase()) && !inProgressTasks.includes(t),
  );

  // Deduplicated work links strictly from this project
  const links: StandupWorkLink[] = [];
  const seenUrls = new Set<string>();
  const pushLink = (link: StandupWorkLink | null) => {
    if (!link?.url?.trim()) return;
    const key = normalizeUrlKey(link.url);
    if (!key || seenUrls.has(key)) return;
    seenUrls.add(key);
    links.push(link);
  };
  for (const t of [
    ...doneTasks.slice(0, 6),
    ...inProgressTasks.slice(0, 6),
    ...openTodoTasks.slice(0, 4),
  ]) {
    pushLink(taskToStandupLink(t));
  }
  for (const d of projectDevinSessions) {
    if (d.url) {
      pushLink({
        provider: "devin",
        kind: "devin",
        label: d.title || d.devin_session_id,
        url: d.url,
        status: d.status,
      });
    }
  }

  const toneHeadingMap: Record<ProjectUpdateTone, string> = {
    office_standup: `${project.name} · Daily Standup (${effectiveTo})`,
    client_update: `${project.name} · Client Progress Digest (${effectiveFrom} → ${effectiveTo})`,
    devlog: `${project.name} · Build Devlog (${effectiveTo})`,
    async_handoff: `${project.name} · Async Handoff (${effectiveTo})`,
    blocker_escalation: `${project.name} · Blocker Escalation (${effectiveTo})`,
    weekend_resume: `${project.name} · Context Resume (${effectiveTo})`,
  };

  const buildDeterministicMarkdown = (): string => {
    const lines: string[] = [`### ${toneHeadingMap[effectiveTone]}`, ""];
    if (effectiveTone === "client_update" || hoursLogged > 0) {
      lines.push(`**Hours Logged (${effectiveFrom} → ${effectiveTo}):** ${hoursLogged}h`);
      lines.push("");
    }
    if (doneTasks.length > 0) {
      lines.push("**Shipped / Completed**");
      for (const t of doneTasks.slice(0, 6)) {
        lines.push(`- **${t.external_id}** — ${t.title}`);
      }
      lines.push("");
    }
    if (inProgressTasks.length > 0) {
      lines.push("**In Progress / In Review**");
      for (const t of inProgressTasks.slice(0, 6)) {
        lines.push(`- **${t.external_id}** (${t.status}) — ${t.title}`);
      }
      lines.push("");
    }
    if (openTodoTasks.length > 0) {
      lines.push("**Up Next**");
      for (const t of openTodoTasks.slice(0, 4)) {
        lines.push(`- **${t.external_id}** — ${t.title}`);
      }
      lines.push("");
    }
    if (projectComments.length > 0) {
      lines.push("**Recent Notes**");
      for (const c of projectComments.slice(0, 3)) {
        const note = (c.content_text || c.content_markdown)
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 180);
        lines.push(`- ${c.external_id}: ${note}`);
      }
      lines.push("");
    }
    if (projectDevinSessions.length > 0 || projectDevinBots.length > 0) {
      lines.push("**Devin Bots & AI Sessions**");
      for (const b of projectDevinBots.slice(0, 4)) {
        lines.push(
          `- Bot **${b.name}** (${b.status}${b.needs_you_count > 0 ? `, ${b.needs_you_count} Needs You` : ""})${b.outcome_goal ? `: ${b.outcome_goal.slice(0, 120)}` : ""}`,
        );
      }
      for (const s of projectDevinSessions.slice(0, 5)) {
        const botName = s.bot_id ? projectBotNameMap.get(s.bot_id) : null;
        let prSuffix = "";
        if (s.pull_requests_json) {
          try {
            const prs = JSON.parse(s.pull_requests_json) as Array<{
              prUrl?: string;
              prState?: string;
            }>;
            if (Array.isArray(prs) && prs.length > 0) {
              prSuffix = ` · PRs: ${prs.map((p) => `${p.prUrl ?? ""} (${p.prState ?? "open"})`).join(", ")}`;
            }
          } catch {
            // ignore
          }
        }
        lines.push(`- ${botName ? `[${botName}] ` : ""}[${s.status}] ${s.title}${prSuffix}`);
      }
      lines.push("");
    }
    if (doneTasks.length === 0 && inProgressTasks.length === 0 && openTodoTasks.length === 0) {
      lines.push("- No tasks recorded on this board yet for this window.");
      lines.push("");
    }
    if (opts.extraContext?.trim()) {
      lines.push(`**Additional Context:** ${opts.extraContext.trim()}`);
      lines.push("");
    }
    return appendMissingLinksToStandup(lines.join("\n").trim(), links);
  };

  const runtime = resolveAiRuntime(env, prefs);
  let markdown = "";
  let provider = "local-fts5";
  let model = "deterministic-project-update";

  if (
    runtime.model &&
    (projectTasks.length > 0 || hoursRes.length > 0 || opts.extraContext?.trim())
  ) {
    try {
      const payloadJson = JSON.stringify(
        {
          project: {
            name: project.name,
            kind: project.kind,
            communicationProfile: project.communicationProfile,
            aiBrief: project.aiBrief || null,
          },
          dateRange: { from: effectiveFrom, to: effectiveTo },
          hoursLogged,
          doneTasks: doneTasks.slice(0, 10).map((t) => ({
            id: t.external_id,
            title: t.title,
            provider: t.provider,
            url: t.url ?? null,
          })),
          inProgressTasks: inProgressTasks.slice(0, 10).map((t) => ({
            id: t.external_id,
            title: t.title,
            status: t.status,
            priority: t.priority ?? null,
            url: t.url ?? null,
          })),
          upNextTasks: openTodoTasks.slice(0, 6).map((t) => ({
            id: t.external_id,
            title: t.title,
            priority: t.priority ?? null,
          })),
          recentNotes: projectComments.slice(0, 8).map((c) => ({
            taskId: c.external_id,
            note: (c.content_text || c.content_markdown).slice(0, 240),
          })),
          devinBots: projectDevinBots.slice(0, 6),
          devinSessions: projectDevinSessions.slice(0, 8),
          extraContext: opts.extraContext?.trim() || null,
          workLinks: links.slice(0, 15),
        },
        null,
        2,
      );

      const res = await generateText({
        model: runtime.model,
        system:
          `You are drafting a project-isolated update ONLY for the board "${project.name}". ` +
          `${TONE_INSTRUCTIONS[effectiveTone]} ` +
          "Use ONLY the provided JSON facts and URLs. Never invent tasks, hours, or links. Keep under 260 words excluding links.",
        prompt: `Generate a ${effectiveTone} update for "${project.name}" from this data:\n${payloadJson}`,
      });
      if (res.text.trim()) {
        markdown = appendMissingLinksToStandup(res.text.trim(), links);
        provider = runtime.resolvedProvider;
        model = runtime.modelId;
      }
    } catch {
      // Fallback below
    }
  }

  if (!markdown) {
    markdown = buildDeterministicMarkdown();
  }

  const slackText = formatStandupSlackMessage({ standup: markdown, links });

  return {
    projectId: project.id,
    projectName: project.name,
    tone: effectiveTone,
    markdown,
    slackText,
    hoursLogged,
    taskCount: projectTasks.length,
    links,
    suggestedTarget,
    suggestedIntegrationId,
    suggestedWorkspaceName,
    provider,
    model,
    sentToSlack: false,
    approvalId: null,
  };
}
