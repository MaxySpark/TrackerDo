export interface StoredOAuthCredentials {
  kind: "oauth";
  accessToken: string;
  refreshToken?: string | null;
  tokenEndpoint?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  expiresAt?: number | null;
  scope?: string | null;
  resource?: string | null;
}

export interface StoredRawHeaderCredentials {
  kind: "raw";
  headerValue: string;
  exact?: boolean;
  headerName?: string;
}

export type ParsedCredentials =
  | { kind: "none" }
  | StoredRawHeaderCredentials
  | StoredOAuthCredentials;

export interface DiscoveredMcpTool {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  readOnly?: boolean;
}

const MUTATING_MCP_TOOL_RE =
  /(?:^|[_.\-/])(create|insert|add|new|update|edit|modify|set|put|patch|delete|del|remove|rm|drop|destroy|clear|purge|archive|close|reopen|merge|send|post|publish|reply|comment|notify|dispatch|trigger|execute|exec|run|start|stop|cancel|assign|unassign|approve|reject|invite|revoke|upload|write|save|sync|import|move|rename|copy|clone|complete|finish|toggle|enable|disable|reset)(?:$|[_.\-/])/i;

const READ_ONLY_MCP_TOOL_RE =
  /^(get|list|search|find|query|read|fetch|lookup|show|view|describe|inspect|count|check|browse|whoami|me|info|status|summary|summarize|ask|resolve|discover|retrieve)(?:$|[_.\-/])|(?:[_.\-/])(list|get|search|find|query|read|info|status|summary|details|history|transcript|stats)$|^(search|query|list|whoami|ping|health)$/i;

/**
 * Classifies whether an MCP tool is safe for read-only AI Brain queries.
 * Prefers explicit MCP tool annotations (`readOnlyHint` / `destructiveHint`),
 * then falls back to strict verb allowlist/denylist matching.
 */
export function isReadOnlyMcpTool(tool: {
  name: string;
  readOnly?: boolean;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } | null;
}): boolean {
  if (tool.annotations?.destructiveHint === true) return false;
  if (typeof tool.annotations?.readOnlyHint === "boolean") {
    return tool.annotations.readOnlyHint;
  }
  if (typeof tool.readOnly === "boolean") {
    return tool.readOnly;
  }
  // Convert camelCase to snake_case before regex checks (e.g. searchDocs -> search_docs)
  const normalized = tool.name
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
  if (!normalized) return false;
  if (MUTATING_MCP_TOOL_RE.test(normalized)) return false;
  return READ_ONLY_MCP_TOOL_RE.test(normalized);
}

/**
 * Compresses an MCP JSON Schema so caching in `integrations.config_json` stays small
 * while preserving parameter names, types, enums, required keys, and concise hints.
 */
export function compactMcpInputSchema(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {
    type: typeof src.type === "string" ? src.type : "object",
  };
  if (Array.isArray(src.required)) {
    const req = src.required.filter((r): r is string => typeof r === "string").slice(0, 16);
    if (req.length > 0) out.required = req;
  }
  if (src.properties && typeof src.properties === "object" && !Array.isArray(src.properties)) {
    const compactProps: Record<string, Record<string, unknown>> = {};
    const entries = Object.entries(src.properties as Record<string, unknown>).slice(0, 16);
    for (const [key, val] of entries) {
      if (!val || typeof val !== "object" || Array.isArray(val)) continue;
      const prop = val as Record<string, unknown>;
      const next: Record<string, unknown> = {};
      if (typeof prop.type === "string") next.type = prop.type;
      if (Array.isArray(prop.enum)) next.enum = prop.enum.slice(0, 12);
      if (typeof prop.description === "string" && prop.description.trim()) {
        next.description = prop.description.trim().slice(0, 100);
      }
      if (prop.items && typeof prop.items === "object" && !Array.isArray(prop.items)) {
        const itemType = (prop.items as Record<string, unknown>).type;
        if (typeof itemType === "string") next.items = { type: itemType };
      }
      if (prop.default !== undefined && typeof prop.default !== "object") {
        next.default = prop.default;
      }
      compactProps[key] = next;
    }
    out.properties = compactProps;
  }
  return out;
}

export interface McpToolCallResult {
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface McpSession {
  endpointUrl: string;
  sessionId: string | null;
  updatedCredentials: string | null;
  listTools: () => Promise<DiscoveredMcpTool[]>;
  callTool: (name: string, args?: Record<string, unknown>) => Promise<McpToolCallResult>;
}

export const MEETING_TASKS_VIRTUAL_TOOL = "__meeting_tasks__";
export const MCP_BRAIN_ONLY_TOOL = "__brain_only__";
export const MCP_AI_SYNC_TOOL = "__ai_mcp_sync__";

export interface McpSyncPlanFieldMap {
  itemsPath?: string | null;
  idField?: string | null;
  titleField?: string | null;
  statusField?: string | null;
  urlField?: string | null;
  dateField?: string | null;
  priorityField?: string | null;
}

export interface McpSyncPlanStep {
  toolName: string;
  arguments?: Record<string, unknown>;
  label?: string;
  fieldMap?: McpSyncPlanFieldMap;
}

export interface McpSyncPlan {
  version: number;
  mode: "tasks" | "brain_only";
  rationale: string;
  generatedAt: string;
  generatedBy: "ai" | "heuristic";
  steps: McpSyncPlanStep[];
}

export function getRequiredMcpToolArgs(tool: Pick<DiscoveredMcpTool, "inputSchema">): string[] {
  const req = tool.inputSchema?.required;
  if (!Array.isArray(req)) return [];
  return req.filter((r): r is string => typeof r === "string" && r.trim().length > 0);
}

export function hasMeetingMcpTools(tools: ReadonlyArray<{ name: string }>): boolean {
  const names = tools.map((t) => t.name.toLowerCase());
  const hasList = names.some((n) => /^(list|get|fetch).*meeting/.test(n));
  const hasDetails = names.some((n) => /meeting.*(summary|notes|transcript)|search.*meeting/.test(n));
  return hasList && hasDetails;
}

const DEFAULT_MCP_TIMEOUT_MS = 15_000;

function fetchWithTimeout(
  input: string | URL,
  init?: RequestInit,
  timeoutMs = DEFAULT_MCP_TIMEOUT_MS,
): Promise<Response> {
  const signal =
    init?.signal ??
    (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : undefined);
  return fetch(input, { ...init, ...(signal ? { signal } : {}) });
}

export interface CreateMcpSessionOptions {
  onCredentialsRefreshed?: (updatedRaw: string) => Promise<void> | void;
  allowLocalHttp?: boolean;
}

export function isLocalApiOrigin(urlStr: string | null | undefined): boolean {
  if (!urlStr?.trim()) return false;
  try {
    const parsed = new URL(urlStr.trim());
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

function isBlockedPrivateHost(hostname: string, allowLoopback: boolean): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) return true;

  const isLoopbackName = host === "localhost" || host.endsWith(".localhost");
  const isLoopbackIp = host === "127.0.0.1" || host === "::1" || host === "0:0:0:0:0:0:0:1";
  if (isLoopbackName || isLoopbackIp) {
    return !allowLoopback;
  }

  // Block metadata & internal-only hostnames
  if (
    host === "0.0.0.0" ||
    host === "::" ||
    host === "metadata" ||
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host.endsWith(".internal") ||
    host.endsWith(".local")
  ) {
    return true;
  }

  // IPv4 dotted quad checks (including IPv4-mapped IPv6 ::ffff:a.b.c.d)
  const ipv4Candidate = host.startsWith("::ffff:") ? host.slice(7) : host;
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4Candidate);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    if (a === 127) return !allowLoopback;
    if (a === 0) return true;
    if (a === 10) return true;
    if (a === 169 && b === 254) return true; // AWS/Cloudflare/GCP link-local & metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }

  // IPv6 private / link-local / unique-local ranges
  if (host.includes(":")) {
    if (
      host.startsWith("fe8") ||
      host.startsWith("fe9") ||
      host.startsWith("fea") ||
      host.startsWith("feb") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("ff") ||
      host.startsWith("::ffff:")
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Validates that an outbound MCP / OAuth URL uses HTTPS (or loopback HTTP in local dev)
 * and does not target loopback, cloud metadata, or private network addresses (SSRF guard).
 */
export function assertSafeExternalUrl(
  urlStr: string,
  opts?: { allowLocalHttp?: boolean; label?: string },
): URL {
  const label = opts?.label || "Endpoint URL";
  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    throw new Error(`${label} is not a valid URL.`);
  }

  const allowLocalHttp = Boolean(opts?.allowLocalHttp);
  const host = parsed.hostname.toLowerCase();
  const isLoopback =
    host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";

  if (parsed.protocol !== "https:") {
    if (!(allowLocalHttp && parsed.protocol === "http:" && isLoopback)) {
      throw new Error(
        `${label} must use https://${allowLocalHttp ? " (http:// is only allowed for localhost in local dev)" : ""}.`,
      );
    }
  }

  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not embed credentials in the URL.`);
  }

  if (isBlockedPrivateHost(parsed.hostname, allowLocalHttp)) {
    throw new Error(
      `${label} targets a private or internal network address, which is not allowed.`,
    );
  }

  return parsed;
}

/**
 * Opens a Streamable HTTP MCP session (`initialize` -> `Mcp-Session-Id` -> `notifications/initialized`)
 * with automatic OAuth token refresh (persisted immediately on rotation) and SSE/JSON response parsing.
 */
export async function createMcpSession(
  endpointUrl: string,
  rawCredentials: string | null,
  options?: CreateMcpSessionOptions,
): Promise<McpSession> {
  assertSafeExternalUrl(endpointUrl, {
    allowLocalHttp: options?.allowLocalHttp,
    label: "MCP endpoint URL",
  });
  const initialRefresh = await refreshOAuthIfNeeded(rawCredentials, {
    onRefreshed: options?.onCredentialsRefreshed,
    allowLocalHttp: options?.allowLocalHttp,
  });

  if (initialRefresh.isExpired && initialRefresh.refreshError) {
    throw new Error(initialRefresh.refreshError);
  }
  if (
    initialRefresh.isExpired &&
    initialRefresh.creds.kind === "oauth" &&
    !initialRefresh.creds.refreshToken
  ) {
    throw new Error(
      "OAuth access token expired and no refresh token is available. Reconnect this MCP server to sign in again.",
    );
  }

  let currentCreds = initialRefresh.creds;
  let currentRaw = initialRefresh.updatedRaw ?? rawCredentials;
  let latestUpdatedRaw = initialRefresh.updatedRaw;
  let hasAttemptedForcedRefresh = Boolean(initialRefresh.updatedRaw);

  const buildBaseHeaders = (includeProtocolVersion: boolean): Record<string, string> => ({
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(includeProtocolVersion && negotiatedProtocolVersion
      ? { "MCP-Protocol-Version": negotiatedProtocolVersion }
      : {}),
    ...buildAuthorizationHeader(currentCreds),
  });

  const formatMcpHttpError = (errText: string): string => {
    const trimmed = errText.trim();
    if (!trimmed) return "";
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { code?: number; message?: string; data?: unknown };
        message?: string;
      };
      if (parsed?.error?.message) {
        const codePart = typeof parsed.error.code === "number" ? `[${parsed.error.code}] ` : "";
        return `${codePart}${parsed.error.message}`.slice(0, 320);
      }
      if (typeof parsed?.message === "string" && parsed.message.trim()) {
        return parsed.message.trim().slice(0, 320);
      }
    } catch {
      // Not plain JSON — fall back to compact raw text
    }
    return trimmed.replace(/\s+/g, " ").slice(0, 260);
  };

  let sessionId: string | null = null;
  let negotiatedProtocolVersion: string | null = null;
  let lastInitError: string | null = null;
  let nextRpcId = 1;

  const PROTOCOL_VERSIONS = ["2025-06-18", "2025-11-25", "2025-03-26", "2024-11-05"] as const;

  const tryForceRefreshOnUnauthorized = async (
    reinitAfterRefresh = true,
  ): Promise<string | null> => {
    if (hasAttemptedForcedRefresh || currentCreds.kind !== "oauth") {
      return initialRefresh.refreshError;
    }
    hasAttemptedForcedRefresh = true;
    const forced = await refreshOAuthIfNeeded(currentRaw, {
      force: true,
      onRefreshed: options?.onCredentialsRefreshed,
      allowLocalHttp: options?.allowLocalHttp,
    });
    if (forced.updatedRaw) {
      currentCreds = forced.creds;
      currentRaw = forced.updatedRaw;
      latestUpdatedRaw = forced.updatedRaw;
      sessionId = null;
      negotiatedProtocolVersion = null;
      if (reinitAfterRefresh) {
        await initializeSession();
      }
      return null;
    }
    return forced.refreshError;
  };

  const initializeSession = async (): Promise<void> => {
    lastInitError = null;
    for (const candidateVersion of PROTOCOL_VERSIONS) {
      try {
        let initRes = await fetchWithTimeout(endpointUrl, {
          method: "POST",
          headers: buildBaseHeaders(false),
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: nextRpcId++,
            method: "initialize",
            params: {
              protocolVersion: candidateVersion,
              capabilities: {},
              clientInfo: { name: "TrackerDo", version: "0.1.0" },
            },
          }),
        });

        if (initRes.status === 401 && currentCreds.kind === "oauth" && !hasAttemptedForcedRefresh) {
          await initRes.text().catch(() => "");
          const refreshErr = await tryForceRefreshOnUnauthorized(false);
          if (refreshErr) {
            lastInitError = refreshErr;
            return;
          }
          initRes = await fetchWithTimeout(endpointUrl, {
            method: "POST",
            headers: buildBaseHeaders(false),
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: nextRpcId++,
              method: "initialize",
              params: {
                protocolVersion: candidateVersion,
                capabilities: {},
                clientInfo: { name: "TrackerDo", version: "0.1.0" },
              },
            }),
          });
        }

        if (initRes.ok) {
          sessionId = initRes.headers.get("mcp-session-id");
          let negotiated: string = candidateVersion;
          try {
            const initRpc = (await parseMcpResponseBody(initRes)) as {
              result?: { protocolVersion?: string };
              error?: { message?: string };
            };
            if (
              typeof initRpc?.result?.protocolVersion === "string" &&
              initRpc.result.protocolVersion.trim()
            ) {
              negotiated = initRpc.result.protocolVersion.trim();
            }
          } catch {
            // Keep candidateVersion if response body was empty/non-JSON
          }
          negotiatedProtocolVersion = negotiated;
          const postInitHeaders = buildBaseHeaders(true);
          await fetchWithTimeout(endpointUrl, {
            method: "POST",
            headers: sessionId
              ? { ...postInitHeaders, "Mcp-Session-Id": sessionId }
              : postInitHeaders,
            body: JSON.stringify({
              jsonrpc: "2.0",
              method: "notifications/initialized",
            }),
          }).catch(() => undefined);
          return;
        }

        const errBody = await initRes.text().catch(() => "");
        lastInitError = `HTTP ${initRes.status}${errBody ? `: ${formatMcpHttpError(errBody)}` : ""}`;

        // Only retry with older protocol versions when server rejected initialize with 400
        if (initRes.status !== 400) {
          return;
        }
      } catch (err) {
        lastInitError = err instanceof Error ? err.message : "initialize request failed";
        return;
      }
    }
  };

  await initializeSession();

  const requestHeaders = () => {
    const baseHeaders = buildBaseHeaders(true);
    return sessionId ? { ...baseHeaders, "Mcp-Session-Id": sessionId } : baseHeaders;
  };

  const postWithAuthRetry = async (payload: Record<string, unknown>): Promise<Response> => {
    let res = await fetchWithTimeout(endpointUrl, {
      method: "POST",
      headers: requestHeaders(),
      body: JSON.stringify(payload),
    });

    if (res.status === 401 && currentCreds.kind === "oauth" && !hasAttemptedForcedRefresh) {
      await res.text().catch(() => "");
      const refreshErr = await tryForceRefreshOnUnauthorized();
      if (refreshErr) {
        throw new Error(refreshErr);
      }
      res = await fetchWithTimeout(endpointUrl, {
        method: "POST",
        headers: requestHeaders(),
        body: JSON.stringify(payload),
      });
    }

    return res;
  };

  const listTools = async (): Promise<DiscoveredMcpTool[]> => {
    const listRes = await postWithAuthRetry({
      jsonrpc: "2.0",
      id: nextRpcId++,
      method: "tools/list",
      params: {},
    });

    if (!listRes.ok) {
      const errText = await listRes.text().catch(() => "");
      const formatted = formatMcpHttpError(errText);
      if (listRes.status === 401 || listRes.status === 403) {
        throw new Error(
          `MCP authentication failed (HTTP ${listRes.status})${formatted ? `: ${formatted}` : ""}. Reconnect this MCP server to refresh credentials.`,
        );
      }
      const initSuffix = lastInitError ? ` (initialize: ${lastInitError})` : "";
      throw new Error(
        `MCP tools/list returned HTTP ${listRes.status}${formatted ? `: ${formatted}` : ""}${initSuffix}`,
      );
    }

    const rpc = (await parseMcpResponseBody(listRes)) as {
      result?: {
        tools?: Array<{
          name?: string;
          description?: string;
          inputSchema?: Record<string, unknown>;
          annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        }>;
      };
      error?: { message?: string };
    };

    if (rpc.error) {
      throw new Error(rpc.error.message || "MCP tools/list failed");
    }

    const tools = rpc.result?.tools ?? [];
    return tools
      .filter(
        (
          t,
        ): t is {
          name: string;
          description?: string;
          inputSchema?: Record<string, unknown>;
          annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        } => typeof t.name === "string" && t.name.length > 0,
      )
      .map((t) => {
        const schema = compactMcpInputSchema(t.inputSchema);
        return {
          name: t.name,
          description: typeof t.description === "string" ? t.description.slice(0, 240) : "",
          ...(schema ? { inputSchema: schema } : {}),
          readOnly: isReadOnlyMcpTool({ name: t.name, annotations: t.annotations }),
        };
      });
  };

  const callTool = async (
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<McpToolCallResult> => {
    const res = await postWithAuthRetry({
      jsonrpc: "2.0",
      id: nextRpcId++,
      method: "tools/call",
      params: { name, arguments: args },
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const formatted = formatMcpHttpError(errText);
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `MCP tool "${name}" unauthorized (HTTP ${res.status})${formatted ? `: ${formatted}` : ""}. Reconnect this MCP server to sign in again.`,
        );
      }
      const initSuffix = lastInitError ? ` (initialize: ${lastInitError})` : "";
      throw new Error(
        `MCP tool "${name}" returned HTTP ${res.status}${formatted ? `: ${formatted}` : ""}${initSuffix}`,
      );
    }

    const rpc = (await parseMcpResponseBody(res)) as {
      result?: McpToolCallResult;
      error?: { message?: string };
    };

    if (rpc.error) {
      throw new Error(rpc.error.message || `MCP tool "${name}" failed`);
    }

    return rpc.result ?? {};
  };

  return {
    endpointUrl,
    get sessionId() {
      return sessionId;
    },
    get updatedCredentials() {
      return latestUpdatedRaw;
    },
    listTools,
    callTool,
  };
}

export interface McpOAuthDiscovery {
  requiresOAuth: boolean;
  resource: string;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  registrationEndpoint?: string;
  scopesSupported: string[];
}

export function serializeMcpAuthHeader(
  authHeader: string | null | undefined,
  format: "bearer" | "raw" = "bearer",
): string | null {
  const trimmed = authHeader?.trim();
  if (!trimmed) return null;
  if (format === "raw") {
    const payload: StoredRawHeaderCredentials = {
      kind: "raw",
      headerValue: trimmed,
      exact: true,
    };
    return JSON.stringify(payload);
  }
  return trimmed;
}

export function parseStoredCredentials(raw: string | null | undefined): ParsedCredentials {
  if (!raw?.trim()) return { kind: "none" };
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as
        | Partial<StoredOAuthCredentials>
        | Partial<StoredRawHeaderCredentials>;
      if (parsed.kind === "oauth" && typeof parsed.accessToken === "string" && parsed.accessToken) {
        return {
          kind: "oauth",
          accessToken: parsed.accessToken,
          refreshToken: parsed.refreshToken ?? null,
          tokenEndpoint: parsed.tokenEndpoint ?? null,
          clientId: parsed.clientId ?? null,
          clientSecret: parsed.clientSecret ?? null,
          expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : null,
          scope: parsed.scope ?? null,
          resource: parsed.resource ?? null,
        };
      }
      if (parsed.kind === "raw" && typeof parsed.headerValue === "string" && parsed.headerValue) {
        return {
          kind: "raw",
          headerValue: parsed.headerValue,
          ...(parsed.exact === true ? { exact: true } : {}),
          ...(typeof parsed.headerName === "string" && parsed.headerName.trim()
            ? { headerName: parsed.headerName.trim() }
            : {}),
        };
      }
    } catch {
      // Fall through to raw credential string
    }
  }
  return { kind: "raw", headerValue: trimmed };
}

export function buildAuthorizationHeader(creds: ParsedCredentials): Record<string, string> {
  if (creds.kind === "none") return {};
  if (creds.kind === "oauth") {
    return { Authorization: `Bearer ${creds.accessToken}` };
  }
  const headerName = creds.headerName?.trim() || "Authorization";
  if (creds.exact) {
    return { [headerName]: creds.headerValue };
  }
  if (
    headerName.toLowerCase() === "authorization" &&
    /^(Bearer|Basic)\s+/i.test(creds.headerValue)
  ) {
    return { Authorization: creds.headerValue };
  }
  return {
    [headerName]:
      headerName.toLowerCase() === "authorization"
        ? `Bearer ${creds.headerValue}`
        : creds.headerValue,
  };
}

export interface RefreshOAuthOptions {
  force?: boolean;
  onRefreshed?: (updatedRaw: string) => Promise<void> | void;
  allowLocalHttp?: boolean;
}

export interface RefreshOAuthResult {
  creds: ParsedCredentials;
  updatedRaw: string | null;
  refreshError: string | null;
  isExpired: boolean;
}

export async function refreshOAuthIfNeeded(
  rawCredentials: string | null | undefined,
  options?: RefreshOAuthOptions,
): Promise<RefreshOAuthResult> {
  const creds = parseStoredCredentials(rawCredentials);
  if (creds.kind !== "oauth") {
    return { creds, updatedRaw: null, refreshError: null, isExpired: false };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const isExpired =
    typeof creds.expiresAt === "number" && creds.expiresAt > 0 && creds.expiresAt <= nowSec;
  const needsRefresh =
    Boolean(creds.refreshToken) &&
    Boolean(creds.tokenEndpoint) &&
    (Boolean(options?.force) ||
      (typeof creds.expiresAt === "number" &&
        creds.expiresAt > 0 &&
        creds.expiresAt - nowSec < 90));

  if (!needsRefresh || !creds.refreshToken || !creds.tokenEndpoint) {
    return { creds, updatedRaw: null, refreshError: null, isExpired };
  }

  try {
    assertSafeExternalUrl(creds.tokenEndpoint, {
      allowLocalHttp: options?.allowLocalHttp,
      label: "OAuth token endpoint",
    });
  } catch (cause) {
    return {
      creds,
      updatedRaw: null,
      refreshError: cause instanceof Error ? cause.message : "Invalid OAuth token endpoint.",
      isExpired,
    };
  }

  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: creds.refreshToken,
  });
  if (creds.clientId) body.set("client_id", creds.clientId);
  if (creds.clientSecret) body.set("client_secret", creds.clientSecret);
  if (creds.resource) body.set("resource", creds.resource);

  let res: Response;
  try {
    res = await fetchWithTimeout(creds.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
    });
  } catch (cause) {
    return {
      creds,
      updatedRaw: null,
      refreshError: `OAuth token refresh network error: ${cause instanceof Error ? cause.message : "Could not reach token endpoint"}.`,
      isExpired,
    };
  }

  if (!res.ok) {
    let errDetail = "";
    try {
      const text = await res.text();
      if (text.trim()) {
        try {
          const parsed = JSON.parse(text) as { error?: string; error_description?: string };
          errDetail = [parsed.error, parsed.error_description].filter(Boolean).join(" — ");
        } catch {
          errDetail = text.replace(/\s+/g, " ").trim().slice(0, 140);
        }
      }
    } catch {
      // ignore
    }
    return {
      creds,
      updatedRaw: null,
      refreshError: `OAuth session expired and token refresh failed (HTTP ${res.status}${errDetail ? `: ${errDetail}` : ""}). Please reconnect this integration.`,
      isExpired,
    };
  }

  const tokenData = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };
  if (!tokenData.access_token) {
    return {
      creds,
      updatedRaw: null,
      refreshError:
        "OAuth token refresh did not return a new access token. Please reconnect this integration.",
      isExpired,
    };
  }

  const next: StoredOAuthCredentials = {
    ...creds,
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token ?? creds.refreshToken,
    expiresAt: tokenData.expires_in ? nowSec + tokenData.expires_in : creds.expiresAt,
    scope: tokenData.scope ?? creds.scope,
  };

  const updatedRaw = JSON.stringify(next);
  if (options?.onRefreshed) {
    await options.onRefreshed(updatedRaw);
  }

  return { creds: next, updatedRaw, refreshError: null, isExpired: false };
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function generatePkcePair(): Promise<{
  codeVerifier: string;
  codeChallenge: string;
  method: "S256";
}> {
  const random = new Uint8Array(32);
  crypto.getRandomValues(random);
  const codeVerifier = base64UrlEncode(random);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  const codeChallenge = base64UrlEncode(new Uint8Array(digest));
  return { codeVerifier, codeChallenge, method: "S256" };
}

/**
 * Parse either a plain JSON response or an MCP Streamable HTTP SSE (`text/event-stream`) payload.
 */
export async function parseMcpResponseBody(res: Response): Promise<unknown> {
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  const rawText = await res.text();
  if (!rawText.trim()) return {};

  if (
    contentType.includes("text/event-stream") ||
    rawText.includes("\ndata:") ||
    rawText.startsWith("event:") ||
    rawText.startsWith("data:")
  ) {
    const lines = rawText.split(/\r?\n/);
    let lastJson: unknown = null;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const parsed = JSON.parse(payload) as Record<string, unknown>;
        if (parsed && ("result" in parsed || "error" in parsed)) {
          return parsed;
        }
        lastJson = parsed;
      } catch {
        // Ignore non-JSON SSE lines
      }
    }
    if (lastJson !== null) return lastJson;
  }

  return JSON.parse(rawText) as unknown;
}

function parseWwwAuthenticateResourceMetadata(header: string | null): string | null {
  if (!header) return null;
  const match = /resource_metadata="([^"]+)"/i.exec(header);
  return match?.[1] ?? null;
}

/**
 * Probes an MCP HTTP endpoint using RFC 9728 (Protected Resource Metadata) and
 * RFC 8414 / OIDC (Authorization Server Metadata) to detect OAuth 2.1 requirements.
 */
export async function discoverMcpOAuth(
  endpointUrl: string,
  opts?: { allowLocalHttp?: boolean },
): Promise<McpOAuthDiscovery> {
  const target = assertSafeExternalUrl(endpointUrl, {
    allowLocalHttp: opts?.allowLocalHttp,
    label: "MCP endpoint URL",
  });
  const resource = target.toString();

  const probeRes = await fetchWithTimeout(resource, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-03-26",
    },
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

  if (probeRes.ok) {
    return {
      requiresOAuth: false,
      resource,
      scopesSupported: [],
    };
  }

  if (probeRes.status !== 401 && probeRes.status !== 403) {
    throw new Error(`MCP server responded with HTTP ${probeRes.status}`);
  }

  const metadataCandidates: string[] = [];
  const headerMetaUrl = parseWwwAuthenticateResourceMetadata(
    probeRes.headers.get("www-authenticate"),
  );
  if (headerMetaUrl) {
    try {
      assertSafeExternalUrl(headerMetaUrl, {
        allowLocalHttp: opts?.allowLocalHttp,
        label: "OAuth resource metadata URL",
      });
      metadataCandidates.push(headerMetaUrl);
    } catch {
      // Ignore unsafe/internal resource_metadata hints from untrusted servers
    }
  }

  const cleanPath = target.pathname.replace(/\/$/, "");
  if (cleanPath && cleanPath !== "/") {
    metadataCandidates.push(`${target.origin}/.well-known/oauth-protected-resource${cleanPath}`);
  }
  metadataCandidates.push(`${target.origin}/.well-known/oauth-protected-resource`);

  let authServerUrls: string[] = [];
  let resourceScopes: string[] = [];
  let discoveredResource = resource;

  for (const metaUrl of metadataCandidates) {
    try {
      const metaRes = await fetchWithTimeout(metaUrl, { headers: { Accept: "application/json" } });
      if (!metaRes.ok) continue;
      const meta = (await metaRes.json()) as {
        resource?: string;
        authorization_servers?: string[];
        scopes_supported?: string[];
      };
      if (meta.resource) discoveredResource = meta.resource;
      if (Array.isArray(meta.authorization_servers) && meta.authorization_servers.length > 0) {
        authServerUrls = meta.authorization_servers;
      }
      if (Array.isArray(meta.scopes_supported)) {
        resourceScopes = meta.scopes_supported;
      }
      break;
    } catch {
      // Try next well-known URL
    }
  }

  if (authServerUrls.length === 0) {
    authServerUrls = [target.origin];
  }

  for (const issuer of authServerUrls) {
    let issuerUrl: URL;
    try {
      issuerUrl = assertSafeExternalUrl(issuer, {
        allowLocalHttp: opts?.allowLocalHttp,
        label: "OAuth authorization server",
      });
    } catch {
      continue;
    }
    const issuerPath = issuerUrl.pathname.replace(/\/$/, "");
    const asCandidates = [
      ...(issuerPath && issuerPath !== "/"
        ? [
            `${issuerUrl.origin}/.well-known/oauth-authorization-server${issuerPath}`,
            `${issuerUrl.origin}/.well-known/openid-configuration${issuerPath}`,
            `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
          ]
        : []),
      `${issuerUrl.origin}/.well-known/oauth-authorization-server`,
      `${issuerUrl.origin}/.well-known/openid-configuration`,
    ];

    for (const asUrl of asCandidates) {
      try {
        const asRes = await fetchWithTimeout(asUrl, { headers: { Accept: "application/json" } });
        if (!asRes.ok) continue;
        const asMeta = (await asRes.json()) as {
          authorization_endpoint?: string;
          token_endpoint?: string;
          registration_endpoint?: string;
          scopes_supported?: string[];
        };
        if (asMeta.authorization_endpoint && asMeta.token_endpoint) {
          assertSafeExternalUrl(asMeta.authorization_endpoint, {
            allowLocalHttp: opts?.allowLocalHttp,
            label: "OAuth authorization endpoint",
          });
          assertSafeExternalUrl(asMeta.token_endpoint, {
            allowLocalHttp: opts?.allowLocalHttp,
            label: "OAuth token endpoint",
          });
          let safeRegistrationEndpoint: string | undefined;
          if (asMeta.registration_endpoint) {
            assertSafeExternalUrl(asMeta.registration_endpoint, {
              allowLocalHttp: opts?.allowLocalHttp,
              label: "OAuth registration endpoint",
            });
            safeRegistrationEndpoint = asMeta.registration_endpoint;
          }
          return {
            requiresOAuth: true,
            resource: discoveredResource,
            authorizationEndpoint: asMeta.authorization_endpoint,
            tokenEndpoint: asMeta.token_endpoint,
            registrationEndpoint: safeRegistrationEndpoint,
            scopesSupported:
              resourceScopes.length > 0 ? resourceScopes : (asMeta.scopes_supported ?? []),
          };
        }
      } catch {
        // Try next candidate
      }
    }
  }

  throw new Error(
    "This MCP server requires authentication, but did not publish OAuth 2.1 discovery metadata. Provide a Bearer token instead.",
  );
}

export async function registerDynamicOAuthClient(
  registrationEndpoint: string,
  redirectUri: string,
  clientName = "TrackerDo",
  opts?: { allowLocalHttp?: boolean },
): Promise<{ clientId: string; clientSecret: string | null }> {
  assertSafeExternalUrl(registrationEndpoint, {
    allowLocalHttp: opts?.allowLocalHttp,
    label: "OAuth registration endpoint",
  });
  const res = await fetchWithTimeout(registrationEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(
      `Dynamic OAuth client registration failed (${res.status}): ${errBody.slice(0, 180)}`,
    );
  }

  const data = (await res.json()) as { client_id?: string; client_secret?: string };
  if (!data.client_id) {
    throw new Error("OAuth registration endpoint did not return a client_id");
  }

  return {
    clientId: data.client_id,
    clientSecret: data.client_secret ?? null,
  };
}

/**
 * Performs MCP Streamable HTTP session handshake (`initialize` -> `tools/list`)
 * and returns the available tools exposed by the server.
 */
export async function discoverMcpTools(
  endpointUrl: string,
  rawCredentials: string | null,
  options?: CreateMcpSessionOptions,
): Promise<DiscoveredMcpTool[]> {
  const session = await createMcpSession(endpointUrl, rawCredentials, options);
  return session.listTools();
}

const TASK_LIKE_TOOL_NAME_RE =
  /(list|get|search|fetch|find|query).*(task|issue|ticket|todo|work|item|pr|check|monitor|control|incident|risk|alert|finding|review|action|approval|request)/i;

const TASK_LIKE_TOOL_TEXT_RE =
  /(task|issue|ticket|todo|check|monitor|control|incident|risk|alert|finding|review|action item|approval|workflow)/i;

const LIST_LIKE_TOOL_NAME_RE = /^(list|get|fetch|find|query|search)(?:$|[_.\-/])/i;

function isSafeZeroArgReadOnlyTool(tool: DiscoveredMcpTool): boolean {
  return (
    isReadOnlyMcpTool({ name: tool.name, readOnly: tool.readOnly }) &&
    getRequiredMcpToolArgs(tool).length === 0
  );
}

export function pickDefaultTaskTool(tools: DiscoveredMcpTool[]): string {
  if (tools.length === 0) return MCP_BRAIN_ONLY_TOOL;
  if (hasMeetingMcpTools(tools)) return MEETING_TASKS_VIRTUAL_TOOL;

  const safeTools = tools.filter(isSafeZeroArgReadOnlyTool);
  const preferredSafe = safeTools.find((t) => TASK_LIKE_TOOL_NAME_RE.test(t.name));
  if (preferredSafe) return preferredSafe.name;

  const secondarySafe = safeTools.find((t) =>
    TASK_LIKE_TOOL_TEXT_RE.test(`${t.name} ${t.description}`),
  );
  if (secondarySafe) return secondarySafe.name;

  const listSafe = safeTools.find((t) => LIST_LIKE_TOOL_NAME_RE.test(t.name));
  if (listSafe) return listSafe.name;

  if (safeTools.length > 0 && safeTools[0]) {
    return safeTools[0].name;
  }

  return MCP_BRAIN_ONLY_TOOL;
}

export function resolveValidMcpTool(
  currentTool: string | null | undefined,
  tools: DiscoveredMcpTool[],
): string {
  const trimmed = currentTool?.trim() || "";
  if (trimmed === MCP_BRAIN_ONLY_TOOL || trimmed === MCP_AI_SYNC_TOOL) {
    return trimmed;
  }
  if (trimmed === MEETING_TASKS_VIRTUAL_TOOL && hasMeetingMcpTools(tools)) {
    return trimmed;
  }
  if (trimmed && tools.some((t) => t.name === trimmed)) {
    return trimmed;
  }
  if (trimmed && tools.length === 0) {
    return trimmed;
  }
  return pickDefaultTaskTool(tools);
}

export function buildHeuristicMcpSyncPlan(tools: DiscoveredMcpTool[]): McpSyncPlan {
  const safeTools = tools.filter(isSafeZeroArgReadOnlyTool);
  const scored = safeTools
    .map((tool) => {
      let score = 0;
      if (TASK_LIKE_TOOL_NAME_RE.test(tool.name)) score += 6;
      else if (TASK_LIKE_TOOL_TEXT_RE.test(`${tool.name} ${tool.description}`)) score += 4;
      if (LIST_LIKE_TOOL_NAME_RE.test(tool.name)) score += 2;
      if (/(detail|by_id|single|whoami|me|profile|health|ping)/i.test(tool.name)) score -= 5;
      return { tool, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const generatedAt = new Date().toISOString();
  if (scored.length === 0) {
    return {
      version: 1,
      mode: "brain_only",
      rationale:
        "No zero-argument read-only task or check listing tools were found. Kept active for AI Brain live queries.",
      generatedAt,
      generatedBy: "heuristic",
      steps: [],
    };
  }

  return {
    version: 1,
    mode: "tasks",
    rationale: `Selected ${scored.length} read-only listing ${scored.length === 1 ? "tool" : "tools"} matching actionable work items.`,
    generatedAt,
    generatedBy: "heuristic",
    steps: scored.map(({ tool }) => ({
      toolName: tool.name,
      arguments: {},
      label: tool.name,
    })),
  };
}
