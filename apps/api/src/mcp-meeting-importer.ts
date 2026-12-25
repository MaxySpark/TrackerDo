import type {
  ExternalTask,
  ImportedMeetingSummary,
  ImportMeetingTasksResult,
  IntegrationProvider,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import { chunkRowsForD1, externalTasks, integrations } from "@trackerdo/db";
import {
  createMcpSession,
  hasMeetingMcpTools,
  type McpToolCallResult,
  MEETING_TASKS_VIRTUAL_TOOL,
  resolveIncrementalSince,
} from "@trackerdo/integrations";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { ApiEnv } from "./env.js";
import { ensureUserDefaultProject } from "./project-helpers.js";
import { sha256Hex } from "./utils.js";

export interface MeetingIntegrationRecord {
  id: string;
  userId: string;
  provider: IntegrationProvider;
  displayName: string;
  endpointUrl: string | null;
  toolName: string | null;
  encryptedCredentials: string | null;
  configJson: string | null;
  lastSyncedAt?: Date | string | null;
}

interface GenericMeetingActionItem {
  title: string;
  details?: string | null;
  owner?: string | null;
}

interface GenericMeetingRecord {
  id: string;
  title: string;
  date: string;
  url: string | null;
  overview: string;
  actionItems: GenericMeetingActionItem[];
}

interface DiscoveredToolMeta {
  name: string;
  description?: string;
}

function getDiscoveredTools(configJson: string | null): DiscoveredToolMeta[] {
  if (!configJson) return [];
  try {
    const parsed = JSON.parse(configJson) as { tools?: Array<{ name?: string; description?: string }> };
    return Array.isArray(parsed.tools)
      ? parsed.tools.filter((t): t is DiscoveredToolMeta => typeof t?.name === "string")
      : [];
  } catch {
    return [];
  }
}

export function isMeetingImporterEligible(
  configJson: string | null,
  toolName: string | null,
): boolean {
  if (toolName === MEETING_TASKS_VIRTUAL_TOOL) return true;
  const tools = getDiscoveredTools(configJson);
  if (!hasMeetingMcpTools(tools)) return false;
  const normalized = (toolName ?? "").trim().toLowerCase();
  return !/(list|get|search|fetch).*(task|issue|ticket|todo)/i.test(normalized);
}

function shortStableHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(5, "0").slice(0, 5);
}

function extractPayloadObject(result: McpToolCallResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = (result.content ?? [])
    .map((c) => c.text ?? "")
    .join("\n")
    .trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function readString(obj: Record<string, unknown> | null, keys: string[]): string | null {
  if (!obj) return null;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return null;
}

function normalizeGenericMeetings(payload: unknown): GenericMeetingRecord[] {
  const root = asRecord(payload);
  const rawList: unknown[] = Array.isArray(payload)
    ? payload
    : Array.isArray(root?.items)
      ? root.items
      : Array.isArray(root?.meetings)
        ? root.meetings
        : Array.isArray(root?.results)
          ? root.results
          : [];

  const out: GenericMeetingRecord[] = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = asRecord(rawList[i]);
    if (!item) continue;
    const id = readString(item, ["id", "meeting_id", "uid"]) ?? `meeting-${i + 1}`;
    const title = readString(item, ["title", "name", "subject"]) ?? "Meeting";
    const rawDate =
      readString(item, ["date", "start_time", "started_at", "created_at", "timestamp"]) ??
      new Date().toISOString();
    const url = readString(item, ["url", "link", "web_url"]);
    const overview = readString(item, ["summary", "overview", "notes", "description"]) ?? "";

    const rawActions = item.action_items ?? item.actionItems ?? item.tasks ?? [];
    const actionItems: GenericMeetingActionItem[] = Array.isArray(rawActions)
      ? rawActions
          .map((entry): GenericMeetingActionItem | null => {
            if (typeof entry === "string" && entry.trim()) {
              return { title: entry.trim() };
            }
            const rec = asRecord(entry);
            const actionTitle = readString(rec, ["title", "text", "description", "task"]);
            if (!actionTitle) return null;
            return {
              title: actionTitle,
              details: readString(rec, ["details", "notes", "context"]),
              owner: readString(rec, ["owner", "assignee"]),
            };
          })
          .filter((x): x is GenericMeetingActionItem => x !== null)
      : [];

    out.push({
      id,
      title,
      date: rawDate.slice(0, 10),
      url,
      overview,
      actionItems,
    });
  }
  return out;
}

function pickToolByPattern(tools: DiscoveredToolMeta[], pattern: RegExp): string | null {
  return tools.find((t) => pattern.test(t.name))?.name ?? null;
}

/**
 * Generic schema-driven Meeting MCP importer.
 * Discovers read-only meeting list and summary tools from the connected MCP server's
 * advertised tool catalog and imports extracted action items as external tasks.
 */
export async function importMeetingTasksFromMcp(opts: {
  env: ApiEnv;
  rawDb: D1Database;
  userId: string;
  projectId?: string | null;
  projectIntegrationId?: string | null;
  fallbackUserName?: string | null;
  fallbackUserEmail?: string | null;
  integration: MeetingIntegrationRecord;
  days?: number;
  meetingQuery?: string;
  offset?: number;
  maxMeetings?: number;
  includeTranscript?: boolean;
  fullSync?: boolean;
  advanceWatermark?: boolean;
}): Promise<ImportMeetingTasksResult> {
  const { rawDb, userId, integration } = opts;
  if (!integration.endpointUrl) {
    throw new Error("MCP integration is missing endpointUrl.");
  }

  const sinceIso = resolveIncrementalSince(integration.lastSyncedAt, opts.fullSync);
  const startOffset = Math.max(0, Math.round(opts.offset ?? 0));
  const batchSize = Math.min(12, Math.max(1, Math.round(opts.maxMeetings ?? 5)));
  const meetingQuery = (opts.meetingQuery ?? "").trim().toLowerCase();
  const discoveredTools = getDiscoveredTools(integration.configJson);

  const db = drizzle(rawDb, { schema });
  const session = await createMcpSession(integration.endpointUrl, integration.encryptedCredentials, {
    onCredentialsRefreshed: async (updatedRaw) => {
      await db
        .update(integrations)
        .set({ encryptedCredentials: updatedRaw, updatedAt: new Date() })
        .where(eq(integrations.id, integration.id));
    },
  });

  const listToolName =
    pickToolByPattern(discoveredTools, /^(list|get|fetch).*meeting/i) ?? "list_meetings";

  let meetings: GenericMeetingRecord[] = [];
  try {
    const listRes = await session.callTool(listToolName, {});
    if (!listRes.isError) {
      meetings = normalizeGenericMeetings(extractPayloadObject(listRes));
    }
  } catch {
    meetings = [];
  }

  if (meetingQuery) {
    meetings = meetings.filter(
      (m) =>
        m.title.toLowerCase().includes(meetingQuery) ||
        m.overview.toLowerCase().includes(meetingQuery),
    );
  }

  const totalMeetingsFound = meetings.length;
  const slice = meetings.slice(startOffset, startOffset + batchSize);
  const targetProjectId =
    opts.projectId !== undefined
      ? opts.projectId
      : (await ensureUserDefaultProject(rawDb, userId)).id;

  const now = new Date();
  const importedSummaries: ImportedMeetingSummary[] = [];
  const rowsToInsert: Array<typeof externalTasks.$inferInsert> = [];
  const returnedTasks: ExternalTask[] = [];

  for (const m of slice) {
    let extractedCount = 0;
    for (const action of m.actionItems.slice(0, 10)) {
      const stableId = `mcp-mtg-${shortStableHash(`${integration.id}:${m.id}:${action.title}`)}`;
      const externalId = `MTG-${shortStableHash(`${m.id}:${action.title}`)}`;
      const metadataJson = JSON.stringify({
        meetingId: m.id,
        meetingTitle: m.title,
        meetingDate: m.date,
      });
      const description =
        action.details ??
        (m.overview ? `From meeting: ${m.title}\n\n${m.overview}` : `From meeting: ${m.title}`);
      const taskRow: typeof externalTasks.$inferInsert = {
        id: stableId,
        userId,
        projectId: targetProjectId,
        integrationId: integration.id,
        projectIntegrationId: opts.projectIntegrationId ?? null,
        provider: "mcp",
        externalId,
        title: action.title.slice(0, 160),
        description,
        url: m.url,
        status: "todo",
        priority: "medium",
        dueDate: null,
        mergedSourcesJson: null,
        metadataJson,
        mcpServerName: integration.displayName,
        syncedAt: now,
        archivedAt: null,
        updatedAt: now,
      };
      rowsToInsert.push(taskRow);
      returnedTasks.push({
        id: stableId,
        provider: "mcp",
        externalId,
        title: taskRow.title,
        description,
        url: taskRow.url ?? null,
        status: "todo",
        priority: "medium",
        dueDate: null,
        projectId: targetProjectId,
        metadataJson,
        mcpServerName: integration.displayName,
        syncedAt: now.toISOString(),
        archivedAt: null,
        updatedAt: now.toISOString(),
        linkedDates: [],
        linkedPrs: [],
        commentCount: 0,
        mergedSources: [],
        linkedTasks: [],
      });
      extractedCount += 1;
    }

    importedSummaries.push({
      meetingId: m.id,
      transcriptId: null,
      title: m.title,
      date: m.date,
      tasksExtracted: extractedCount,
    });
  }

  for (const chunk of chunkRowsForD1(rowsToInsert, 12)) {
    for (const row of chunk) {
      await db
        .insert(externalTasks)
        .values(row)
        .onConflictDoUpdate({
          target: externalTasks.id,
          set: {
            title: row.title,
            description: row.description,
            url: row.url,
            syncedAt: now,
          },
        });
    }
  }

  if (opts.advanceWatermark !== false) {
    await db
      .update(integrations)
      .set({ lastSyncedAt: now, updatedAt: now })
      .where(eq(integrations.id, integration.id))
      .catch(() => undefined);
  }

  const nextOffset = startOffset + slice.length < totalMeetingsFound ? startOffset + slice.length : null;

  return {
    integrationId: integration.id,
    serverName: integration.displayName,
    identityName: opts.fallbackUserName ?? null,
    identityEmail: opts.fallbackUserEmail ?? null,
    aiProvider: "generic-mcp",
    aiModel: "schema-driven",
    totalMeetingsFound,
    meetingsScanned: slice.length,
    nextOffset,
    hasMore: nextOffset !== null,
    tasksImported: returnedTasks.length,
    syncedSince: sinceIso ?? null,
    meetings: importedSummaries,
    tasks: returnedTasks,
  };
}

/**
 * Generic read-only helper used by TrackerDo AI Brain to query connected meeting MCP servers.
 */
export async function searchConnectedMeetingMcp(opts: {
  rawDb: D1Database;
  kv?: KVNamespace;
  userId: string;
  query: string;
  days?: number;
}): Promise<{
  cached: boolean;
  connectedServerIds: Array<{ id: string; name: string }>;
  connectedServers: string[];
  identity: { name: string | null; email: string | null };
  recentSummaries: Array<{
    server: string;
    title: string;
    date: string;
    overview: string;
    actionItems: GenericMeetingActionItem[];
  }>;
  transcriptMatches: Array<{
    server: string;
    text: string;
  }>;
}> {
  const { rawDb, kv, userId, query } = opts;
  const days = Math.min(30, Math.max(1, Math.round(opts.days ?? 14)));

  const rows = await rawDb
    .prepare(
      `SELECT id, display_name, endpoint_url, tool_name, encrypted_credentials, config_json
       FROM integrations
       WHERE user_id = ?1 AND provider = 'mcp' AND status = 'connected'`,
    )
    .bind(userId)
    .all<{
      id: string;
      display_name: string;
      endpoint_url: string | null;
      tool_name: string | null;
      encrypted_credentials: string | null;
      config_json: string | null;
    }>();

  const meetingMcps = (rows.results ?? []).filter((r) => {
    if (!r.endpoint_url || !isMeetingImporterEligible(r.config_json, r.tool_name)) return false;
    if (r.config_json) {
      try {
        const cfg = JSON.parse(r.config_json) as { aiBrainEnabled?: boolean };
        if (cfg.aiBrainEnabled === false) return false;
      } catch {
        // Ignore malformed JSON
      }
    }
    return true;
  });

  const connectedServerIds = meetingMcps.map((m) => ({ id: m.id, name: m.display_name }));
  const connectedServers = meetingMcps.map((m) => m.display_name);

  const normalizedQuery = query.trim().toLowerCase();
  const cacheKey = kv
    ? `mcp:meeting:search:${userId}:${(await sha256Hex(`${connectedServerIds.map((s) => s.id).join(",")}|${days}|${normalizedQuery}`)).slice(0, 24)}`
    : null;

  if (kv && cacheKey) {
    try {
      const cachedRaw = await kv.get(cacheKey);
      if (cachedRaw) {
        const parsed = JSON.parse(cachedRaw) as {
          identity: { name: string | null; email: string | null };
          recentSummaries: Array<{
            server: string;
            title: string;
            date: string;
            overview: string;
            actionItems: GenericMeetingActionItem[];
          }>;
          transcriptMatches: Array<{ server: string; text: string }>;
        };
        return {
          cached: true,
          connectedServerIds,
          connectedServers,
          ...parsed,
        };
      }
    } catch {
      // Ignore cache error
    }
  }

  const db = drizzle(rawDb, { schema });
  const recentSummaries: Array<{
    server: string;
    title: string;
    date: string;
    overview: string;
    actionItems: GenericMeetingActionItem[];
  }> = [];
  const transcriptMatches: Array<{ server: string; text: string }> = [];

  for (const mcp of meetingMcps) {
    if (!mcp.endpoint_url) continue;
    try {
      const tools = getDiscoveredTools(mcp.config_json);
      const session = await createMcpSession(mcp.endpoint_url, mcp.encrypted_credentials, {
        onCredentialsRefreshed: async (updatedRaw) => {
          await db
            .update(integrations)
            .set({ encryptedCredentials: updatedRaw, updatedAt: new Date() })
            .where(eq(integrations.id, mcp.id));
        },
      });

      const searchTool = pickToolByPattern(tools, /^search.*meeting/i);
      if (searchTool && query.trim()) {
        try {
          const searchRes = await session.callTool(searchTool, { query: query.trim() });
          const textBlock = (searchRes.content ?? [])
            .map((c) => c.text ?? "")
            .join("\n")
            .trim();
          if (textBlock) {
            transcriptMatches.push({
              server: mcp.display_name,
              text: textBlock.slice(0, 2200),
            });
          }
        } catch {
          // Optional
        }
      }

      const listTool = pickToolByPattern(tools, /^(list|get|fetch).*meeting/i);
      if (listTool) {
        const listRes = await session.callTool(listTool, {});
        const meetings = normalizeGenericMeetings(extractPayloadObject(listRes));
        for (const m of meetings.slice(0, 2)) {
          recentSummaries.push({
            server: mcp.display_name,
            title: m.title,
            date: m.date,
            overview: m.overview.slice(0, 600),
            actionItems: m.actionItems.slice(0, 10),
          });
        }
      }
    } catch {
      // Skip unreachable MCP server gracefully
    }
  }

  const payload = {
    identity: { name: null, email: null },
    recentSummaries,
    transcriptMatches,
  };

  if (kv && cacheKey && connectedServers.length > 0) {
    await kv.put(cacheKey, JSON.stringify(payload), { expirationTtl: 300 }).catch(() => undefined);
  }

  return {
    cached: false,
    connectedServerIds,
    connectedServers,
    ...payload,
  };
}
