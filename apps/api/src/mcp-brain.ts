import * as schema from "@trackerdo/db";
import { integrations } from "@trackerdo/db";
import {
  createMcpSession,
  type DiscoveredMcpTool,
  discoverMcpTools,
  isReadOnlyMcpTool,
  type McpToolCallResult,
} from "@trackerdo/integrations";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { isMeetingImporterEligible } from "./mcp-meeting-importer.js";
import { sha256Hex } from "./utils.js";

export interface ConnectedBrainMcpServer {
  id: string;
  displayName: string;
  endpointUrl: string;
  toolName: string | null;
  encryptedCredentials: string | null;
  configJson: string | null;
  tools: DiscoveredMcpTool[];
  readOnlyTools: DiscoveredMcpTool[];
  isMeetingMcp: boolean;
}

export interface LiveMcpCallBudget {
  remaining: number;
  maxCalls: number;
}

interface ParsedMcpConfig {
  aiBrainEnabled?: boolean;
  tools?: DiscoveredMcpTool[];
  [key: string]: unknown;
}

const NOISY_KEYS = new Set([
  "avatar",
  "avatar_url",
  "avatarurl",
  "icon",
  "icon_url",
  "iconurl",
  "raw_html",
  "rawhtml",
  "html",
  "embedding",
  "embeddings",
  "vector",
  "vectors",
  "base64",
  "thumbnail",
  "thumbnails",
  "image_data",
  "imagedata",
]);

function parseMcpConfig(raw: string | null): ParsedMcpConfig {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as ParsedMcpConfig)
      : {};
  } catch {
    return {};
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    // Strip data-URI / huge base64 blobs
    if (/^data:[^;]+;base64,/i.test(trimmed)) return "[base64 omitted]";
    return trimmed.length > 520 ? `${trimmed.slice(0, 517)}…` : trimmed;
  }
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (depth >= 5) return "[nested]";
  if (Array.isArray(value)) {
    const items = value
      .slice(0, 20)
      .map((item) => sanitizeValue(item, depth + 1))
      .filter((item) => item !== undefined);
    return items.length > 0 ? items : undefined;
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    let kept = 0;
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (kept >= 24) break;
      if (NOISY_KEYS.has(key.toLowerCase())) continue;
      const cleaned = sanitizeValue(val, depth + 1);
      if (cleaned !== undefined) {
        out[key] = cleaned;
        kept++;
      }
    }
    return kept > 0 ? out : undefined;
  }
  return undefined;
}

/**
 * Compresses an MCP tool call result by removing noisy metadata/blobs and
 * enforcing a strict character budget so LLM input tokens remain bounded.
 */
export function compressMcpToolResult(res: McpToolCallResult, maxChars = 2800): string {
  let payload: unknown = null;

  if (res.structuredContent && typeof res.structuredContent === "object") {
    payload = sanitizeValue(res.structuredContent);
  }

  if (payload === null || payload === undefined) {
    const textBlocks = (res.content ?? [])
      .map((b) => (typeof b.text === "string" ? b.text.trim() : ""))
      .filter(Boolean);

    if (textBlocks.length === 1) {
      const single = textBlocks[0] ?? "";
      if (single.startsWith("{") || single.startsWith("[")) {
        try {
          payload = sanitizeValue(JSON.parse(single));
        } catch {
          payload = single;
        }
      } else {
        payload = single;
      }
    } else if (textBlocks.length > 1) {
      payload = textBlocks.join("\n\n");
    }
  }

  const serialized =
    typeof payload === "string"
      ? payload
      : payload === null || payload === undefined
        ? ""
        : JSON.stringify(payload);

  if (serialized.length <= maxChars) return serialized;
  return `${serialized.slice(0, maxChars - 14)}…[truncated]`;
}

/**
 * Loads connected MCP integrations opted-in to AI Brain live search (enabled by default).
 */
export async function loadConnectedBrainMcpServers(
  rawDb: D1Database,
  userId: string,
  projectId?: string | null,
): Promise<ConnectedBrainMcpServer[]> {
  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;

  const rows = scopedProjectId
    ? await rawDb
        .prepare(
          `SELECT i.id, i.display_name, i.endpoint_url, i.tool_name, i.encrypted_credentials, i.config_json, pi.filter_config_json
           FROM integrations i
           INNER JOIN project_integrations pi ON pi.integration_id = i.id
           WHERE i.user_id = ?1 AND i.provider = 'mcp' AND i.status = 'connected'
             AND pi.project_id = ?2 AND pi.enabled = 1
           ORDER BY i.created_at DESC
           LIMIT 12`,
        )
        .bind(userId, scopedProjectId)
        .all<{
          id: string;
          display_name: string;
          endpoint_url: string | null;
          tool_name: string | null;
          encrypted_credentials: string | null;
          config_json: string | null;
          filter_config_json?: string | null;
        }>()
    : await rawDb
        .prepare(
          `SELECT id, display_name, endpoint_url, tool_name, encrypted_credentials, config_json
           FROM integrations
           WHERE user_id = ?1 AND provider = 'mcp' AND status = 'connected'
           ORDER BY created_at DESC
           LIMIT 12`,
        )
        .bind(userId)
        .all<{
          id: string;
          display_name: string;
          endpoint_url: string | null;
          tool_name: string | null;
          encrypted_credentials: string | null;
          config_json: string | null;
          filter_config_json?: string | null;
        }>();

  const servers: ConnectedBrainMcpServer[] = [];
  for (const row of rows.results ?? []) {
    if (!row.endpoint_url?.trim()) continue;
    const cfg = parseMcpConfig(row.config_json);
    if (cfg.aiBrainEnabled === false) continue;
    if (row.filter_config_json) {
      try {
        const f = JSON.parse(row.filter_config_json) as { aiBrainEnabled?: boolean };
        if (f.aiBrainEnabled === false) continue;
      } catch {
        // ignore
      }
    }

    const rawTools = Array.isArray(cfg.tools) ? cfg.tools : [];
    const tools: DiscoveredMcpTool[] = rawTools
      .filter((t): t is DiscoveredMcpTool => typeof t?.name === "string" && t.name.length > 0)
      .map((t) => ({
        name: t.name,
        description: typeof t.description === "string" ? t.description : "",
        ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}),
        readOnly: isReadOnlyMcpTool({ name: t.name, readOnly: t.readOnly }),
      }));

    const readOnlyTools = tools.filter((t) => t.readOnly === true);
    servers.push({
      id: row.id,
      displayName: row.display_name,
      endpointUrl: row.endpoint_url,
      toolName: row.tool_name,
      encryptedCredentials: row.encrypted_credentials,
      configJson: row.config_json,
      tools,
      readOnlyTools,
      isMeetingMcp: isMeetingImporterEligible(row.config_json, row.tool_name),
    });
  }

  return servers;
}

/**
 * Produces a compact ~30-60 token catalog of connected MCP servers and their read-only tools
 * so the LLM knows what external data exists without bloating the prompt with full JSON schemas.
 */
export function buildCompactMcpCatalog(servers: readonly ConnectedBrainMcpServer[]): string {
  if (servers.length === 0) return "";
  return servers
    .slice(0, 8)
    .map((s) => {
      const toolList =
        s.readOnlyTools.length > 0
          ? s.readOnlyTools
              .slice(0, 10)
              .map((t) => t.name)
              .join(", ")
          : s.tools.length === 0
            ? "(tools not yet cached — call getMcpToolSchema to inspect)"
            : "(no read-only tools)";
      return `- [serverId="${s.id}"] ${s.displayName}: ${toolList}`;
    })
    .join("\n");
}

function findServer(
  servers: readonly ConnectedBrainMcpServer[],
  serverIdOrName: string,
): ConnectedBrainMcpServer | null {
  const needle = serverIdOrName.trim().toLowerCase();
  if (!needle) return null;
  return (
    servers.find((s) => s.id.toLowerCase() === needle) ??
    servers.find((s) => s.displayName.toLowerCase() === needle) ??
    servers.find((s) => s.displayName.toLowerCase().includes(needle)) ??
    null
  );
}

async function persistDiscoveredTools(
  rawDb: D1Database,
  server: ConnectedBrainMcpServer,
  tools: DiscoveredMcpTool[],
  updatedCredentials?: string | null,
): Promise<void> {
  const db = drizzle(rawDb, { schema });
  const prev = parseMcpConfig(server.configJson);
  const nextCfg = JSON.stringify({ ...prev, tools });
  await db
    .update(integrations)
    .set({
      configJson: nextCfg,
      ...(updatedCredentials ? { encryptedCredentials: updatedCredentials } : {}),
      updatedAt: new Date(),
    })
    .where(eq(integrations.id, server.id));
  server.configJson = nextCfg;
  server.tools = tools;
  server.readOnlyTools = tools.filter((t) =>
    isReadOnlyMcpTool({ name: t.name, readOnly: t.readOnly }),
  );
}

/**
 * Step 1 of the 2-meta-tool pattern: fetches a single MCP tool's compact cached inputSchema
 * on demand. Lazily refreshes from `tools/list` once if an older integration has no schema cached.
 */
export async function getMcpToolSchemaForBrain(opts: {
  rawDb: D1Database;
  servers: ConnectedBrainMcpServer[];
  serverId: string;
  toolName?: string;
}): Promise<
  | {
      ok: true;
      integrationId: string;
      serverName: string;
      tools: Array<{
        name: string;
        description: string;
        readOnly: boolean;
        inputSchema?: Record<string, unknown>;
      }>;
    }
  | { ok: false; error: string }
> {
  const server = findServer(opts.servers, opts.serverId);
  if (!server) {
    return {
      ok: false,
      error: `MCP server "${opts.serverId}" not found or disabled for AI Brain search.`,
    };
  }

  const requestedName = opts.toolName?.trim();
  const cachedMatch = requestedName
    ? server.tools.find((t) => t.name.toLowerCase() === requestedName.toLowerCase())
    : undefined;

  // Lazily discover once if tools or schemas were never cached on this server
  const needsRefresh =
    server.tools.length === 0 || (Boolean(requestedName) && !cachedMatch?.inputSchema);

  if (needsRefresh) {
    try {
      const db = drizzle(opts.rawDb, { schema });
      let refreshedCreds: string | null = null;
      const discovered = await discoverMcpTools(server.endpointUrl, server.encryptedCredentials, {
        onCredentialsRefreshed: async (updatedRaw) => {
          refreshedCreds = updatedRaw;
          await db
            .update(integrations)
            .set({ encryptedCredentials: updatedRaw, updatedAt: new Date() })
            .where(eq(integrations.id, server.id));
        },
      });
      await persistDiscoveredTools(opts.rawDb, server, discovered, refreshedCreds);
    } catch (err) {
      if (server.tools.length === 0) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to inspect MCP server tools.",
        };
      }
    }
  }

  if (requestedName) {
    const found = server.tools.find((t) => t.name.toLowerCase() === requestedName.toLowerCase());
    if (!found) {
      return {
        ok: false,
        error: `Tool "${requestedName}" was not found on MCP server "${server.displayName}". Available read-only tools: ${server.readOnlyTools.map((t) => t.name).join(", ") || "none"}.`,
      };
    }
    const readOnly = isReadOnlyMcpTool({ name: found.name, readOnly: found.readOnly });
    if (!readOnly) {
      return {
        ok: false,
        error: `Tool "${found.name}" on "${server.displayName}" is not read-only and is blocked for AI Brain queries.`,
      };
    }
    return {
      ok: true,
      integrationId: server.id,
      serverName: server.displayName,
      tools: [
        {
          name: found.name,
          description: found.description,
          readOnly: true,
          ...(found.inputSchema ? { inputSchema: found.inputSchema } : {}),
        },
      ],
    };
  }

  return {
    ok: true,
    integrationId: server.id,
    serverName: server.displayName,
    tools: server.readOnlyTools.slice(0, 12).map((t) => ({
      name: t.name,
      description: t.description.slice(0, 140),
      readOnly: true,
      ...(t.inputSchema ? { inputSchema: t.inputSchema } : {}),
    })),
  };
}

/**
 * Step 2 of the 2-meta-tool pattern: executes a verified read-only MCP tool with:
 * - strict read-only guard
 * - short-TTL KV caching (cache hits do not consume live call budget)
 * - per-question live MCP call budget
 * - aggressive payload trimming to cap LLM token cost
 */
export async function callReadOnlyMcpToolCached(opts: {
  kv: KVNamespace;
  rawDb: D1Database;
  userId: string;
  servers: ConnectedBrainMcpServer[];
  serverId: string;
  toolName: string;
  args: Record<string, unknown>;
  budget: LiveMcpCallBudget;
}): Promise<
  | {
      ok: true;
      integrationId: string;
      serverName: string;
      toolName: string;
      cached: boolean;
      result: string;
    }
  | { ok: false; error: string }
> {
  const server = findServer(opts.servers, opts.serverId);
  if (!server) {
    return {
      ok: false,
      error: `MCP server "${opts.serverId}" not found or disabled for AI Brain search.`,
    };
  }

  const toolName = opts.toolName.trim();
  if (!toolName) {
    return { ok: false, error: "toolName is required." };
  }

  const cachedTool = server.tools.find((t) => t.name.toLowerCase() === toolName.toLowerCase());
  const effectiveToolName = cachedTool?.name ?? toolName;
  const readOnly = isReadOnlyMcpTool({
    name: effectiveToolName,
    readOnly: cachedTool?.readOnly,
  });

  if (!readOnly) {
    return {
      ok: false,
      error: `Blocked "${effectiveToolName}" on "${server.displayName}": AI Brain can only call read-only MCP tools.`,
    };
  }

  // Deterministic KV cache lookup
  const argHash = (await sha256Hex(stableStringify(opts.args))).slice(0, 24);
  const cacheKey = `mcp:brain:cache:${opts.userId}:${server.id}:${effectiveToolName}:${argHash}`;

  try {
    const cachedRaw = await opts.kv.get(cacheKey);
    if (cachedRaw !== null) {
      return {
        ok: true,
        integrationId: server.id,
        serverName: server.displayName,
        toolName: effectiveToolName,
        cached: true,
        result: cachedRaw,
      };
    }
  } catch {
    // Ignore KV cache read error and proceed live
  }

  if (opts.budget.remaining <= 0) {
    return {
      ok: false,
      error: `Live MCP call budget (${opts.budget.maxCalls}) reached for this question. Answer using the evidence already retrieved.`,
    };
  }
  opts.budget.remaining -= 1;

  try {
    const db = drizzle(opts.rawDb, { schema });
    const session = await createMcpSession(server.endpointUrl, server.encryptedCredentials, {
      onCredentialsRefreshed: async (updatedRaw) => {
        server.encryptedCredentials = updatedRaw;
        await db
          .update(integrations)
          .set({ encryptedCredentials: updatedRaw, updatedAt: new Date() })
          .where(eq(integrations.id, server.id));
      },
    });

    const callRes = await session.callTool(effectiveToolName, opts.args);
    if (callRes.isError) {
      const errText = compressMcpToolResult(callRes, 400);
      return {
        ok: false,
        error: errText || `MCP tool "${effectiveToolName}" returned an error.`,
      };
    }

    const compressed = compressMcpToolResult(callRes, 2800);
    const isHistoricalSummary = /summary|transcript/i.test(effectiveToolName);
    const ttlSeconds = isHistoricalSummary ? 1800 : 300;

    try {
      await opts.kv.put(cacheKey, compressed, { expirationTtl: ttlSeconds });
    } catch {
      // Non-fatal cache write failure
    }

    return {
      ok: true,
      integrationId: server.id,
      serverName: server.displayName,
      toolName: effectiveToolName,
      cached: false,
      result: compressed,
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : `Failed to execute "${effectiveToolName}" on "${server.displayName}".`,
    };
  }
}
