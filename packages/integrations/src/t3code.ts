import type {
  DevinAttachmentInfo,
  DevinMessageInfo,
  DevinPullRequestInfo,
  DevinSessionResponse,
} from "./devin.js";
import {
  assertSafeExternalUrl,
  buildAuthorizationHeader,
  createMcpSession,
  type McpToolCallResult,
  parseStoredCredentials,
} from "./mcp-oauth.js";

export interface T3CodeClientConfig {
  endpointUrl: string;
  rawCredentials: string | null;
  onCredentialsRefreshed?: (updatedRaw: string) => Promise<void> | void;
  allowLocalHttp?: boolean;
}

export interface T3CodeEnvironmentInfo {
  environmentId: string;
  label: string;
  isLocal: boolean;
  status: string;
  os: string | null;
}

export interface T3CodeProjectInfo {
  projectId: string;
  title: string;
  workspaceRoot: string | null;
  repoFullName: string | null;
  environmentId: string | null;
  defaultProvider: string | null;
  defaultModel: string | null;
}

export interface T3CodeModelOption {
  id: string;
  label: string;
}

export interface T3CodeProviderInfo {
  instanceId: string;
  driverKind: string;
  label: string;
  models: T3CodeModelOption[];
}

export interface T3CodeDiscoveryResult {
  endpointUrl: string;
  environments: T3CodeEnvironmentInfo[];
  projects: T3CodeProjectInfo[];
  providers: T3CodeProviderInfo[];
  runtimeModes: string[];
  toolNames: string[];
}

export interface T3CodeSessionMetadata {
  environmentId?: string | null;
  environmentLabel?: string | null;
  t3ProjectId?: string | null;
  t3ProjectTitle?: string | null;
  agentHarness?: string | null;
  providerInstanceId?: string | null;
  model?: string | null;
  runtimeMode?: string | null;
  workspaceStrategy?: string | null;
  tokensUsed?: number | null;
  estimatedCostUsd?: number | null;
}

export interface CreateT3CodeThreadRequest {
  prompt: string;
  title: string;
  environmentId?: string | null;
  projectId?: string | null;
  scratch?: boolean;
  providerInstanceId?: string | null;
  driverKind?: string | null;
  model?: string | null;
  runtimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access" | null;
  interactionMode?: "plan" | "default" | null;
  workspaceStrategy?: "root" | "worktree" | null;
  clientRequestId?: string;
}

export interface T3CodeNormalizedThread {
  session: DevinSessionResponse;
  metadata: T3CodeSessionMetadata;
  messages: DevinMessageInfo[];
  attachments: DevinAttachmentInfo[];
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function pickString(obj: Record<string, unknown> | null, keys: readonly string[]): string | null {
  if (!obj) return null;
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

function pickNumber(obj: Record<string, unknown> | null, keys: readonly string[]): number | null {
  if (!obj) return null;
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

function normalizeIsoTimestamp(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const d = new Date(raw.trim());
    if (!Number.isNaN(d.getTime())) return d.toISOString();
    return raw.trim();
  }
  return new Date().toISOString();
}

export function extractMcpToolPayload(result: McpToolCallResult, toolName: string): unknown {
  const rec = asRecord(result);
  const structured = rec?.structuredContent;
  const textParts = Array.isArray(result.content)
    ? result.content
        .map((c) => (typeof c.text === "string" ? c.text : ""))
        .filter((s) => s.trim().length > 0)
    : [];
  const joinedText = textParts.join("\n").trim();

  if (result.isError) {
    const errObj = asRecord(structured);
    const errMsg =
      pickString(errObj, ["message", "error", "detail"]) ||
      joinedText ||
      `T3 Code MCP tool "${toolName}" returned an error.`;
    throw new Error(errMsg);
  }

  if (structured !== undefined && structured !== null) {
    return structured;
  }

  if (joinedText) {
    try {
      return JSON.parse(joinedText) as unknown;
    } catch {
      return { text: joinedText };
    }
  }

  return {};
}

export function normalizeT3CodeEndpointUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/\/mcp$/i.test(trimmed)) return trimmed;
  return `${trimmed}/mcp`;
}

export function normalizeT3ThreadStatus(rawStatus: unknown, needsInput?: boolean): string {
  if (needsInput) return "blocked";
  const s = typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "";
  if (!s) return "working";
  if (
    s === "needs_input" ||
    s === "waiting" ||
    s === "waiting_for_input" ||
    s === "awaiting_approval" ||
    s === "pending_request" ||
    s === "blocked"
  ) {
    return "blocked";
  }
  if (s === "running" || s === "working" || s === "starting" || s === "queued" || s === "active") {
    return "working";
  }
  if (
    s === "completed" ||
    s === "done" ||
    s === "finished" ||
    s === "settled" ||
    s === "archived"
  ) {
    return "finished";
  }
  if (s === "idle" || s === "ready" || s === "sleeping" || s === "paused") {
    return "sleeping";
  }
  if (s === "failed" || s === "error") {
    return "error";
  }
  if (s === "cancelled" || s === "canceled" || s === "interrupted" || s === "stopped") {
    return "stopped";
  }
  return s;
}

function extractRepoFullNameFromIdentity(identity: unknown): string | null {
  const rec = asRecord(identity);
  if (!rec) return null;
  const owner = pickString(rec, ["owner"]);
  const name = pickString(rec, ["name"]);
  if (owner && name) return `${owner}/${name}`;
  const locatorObj = asRecord(rec.locator);
  const candidate =
    pickString(rec, [
      "fullName",
      "repoFullName",
      "displayName",
      "canonicalKey",
      "slug",
      "canonicalName",
      "locator",
      "remoteUrl",
    ]) ??
    pickString(locatorObj, ["remoteUrl", "url", "fullName"]) ??
    pickString(asRecord(rec.upstream), ["fullName", "locator", "url"]) ??
    pickString(asRecord(rec.origin), ["fullName", "locator", "url"]);
  if (!candidate) return null;
  const ghMatch = candidate.match(/github\.com[:/]([^/\s]+\/[^/\s.]+?)(?:\.git)?(?:[/?#]|$)/i);
  if (ghMatch?.[1]) return ghMatch[1];
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(candidate)) return candidate;
  return null;
}

function formatHarnessLabel(driverKind: string | null | undefined): string {
  const k = (driverKind ?? "").trim().toLowerCase();
  if (!k) return "T3 Code";
  if (k.includes("claude")) return "Claude Code";
  if (k.includes("codex") || k.includes("openai")) return "Codex";
  if (k.includes("opencode")) return "OpenCode";
  if (k.includes("antigravity")) return "Antigravity";
  if (k.includes("grok")) return "Grok Build";
  if (k.includes("kiro")) return "Kiro";
  return driverKind?.trim() || "T3 Code";
}

function unwrapThreadLink(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const mdMatch = trimmed.match(/^\[[^\]]*\]\(([^)]+)\)$/);
  const extracted = mdMatch?.[1]?.trim() ?? trimmed;
  if (/^(https?:\/\/|t3-thread:\/\/)/i.test(extracted)) {
    return extracted;
  }
  return null;
}

function parseModelSelectionMeta(raw: unknown): {
  providerInstanceId: string | null;
  agentHarness: string | null;
  model: string | null;
} {
  const rec = asRecord(raw);
  if (!rec) return { providerInstanceId: null, agentHarness: null, model: null };
  const instanceId = pickString(rec, ["instanceId", "providerInstanceId", "provider"]);
  const driverKind = pickString(rec, ["driverKind", "provider", "harness"]) ?? instanceId;
  const model = pickString(rec, ["model", "modelId"]);
  return {
    providerInstanceId: instanceId,
    agentHarness: driverKind ? formatHarnessLabel(driverKind) : null,
    model,
  };
}

function extractPrsFromRaw(raw: unknown): DevinPullRequestInfo[] {
  const out: DevinPullRequestInfo[] = [];
  const seen = new Set<string>();
  const pushPr = (url: string | null, state: string | null) => {
    if (!url || !/^https?:\/\//i.test(url)) return;
    const key = url.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ prUrl: url, prState: (state || "open").toLowerCase() });
  };

  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    const rec = asRecord(node);
    if (!rec) return;
    const url = pickString(rec, ["url", "prUrl", "pr_url", "htmlUrl", "html_url"]);
    if (url && /\/pull\/\d+/i.test(url)) {
      pushPr(url, pickString(rec, ["state", "prState", "pr_state", "status"]));
    }
    for (const key of ["pullRequests", "pull_requests", "linkedPullRequests"]) {
      if (Array.isArray(rec[key])) walk(rec[key]);
    }
  };
  walk(raw);
  return out;
}

function parseThreadMessages(raw: unknown): DevinMessageInfo[] {
  const rec = asRecord(raw);
  const rawItems = Array.isArray(rec?.items)
    ? rec.items
    : Array.isArray(rec?.messages)
      ? rec.messages
      : Array.isArray(rec?.entries)
        ? rec.entries
        : Array.isArray(raw)
          ? raw
          : [];

  const messages: DevinMessageInfo[] = [];
  for (let i = 0; i < rawItems.length; i++) {
    const item = asRecord(rawItems[i]);
    if (!item) continue;
    const typeRaw = (pickString(item, ["type"]) ?? "").toLowerCase();
    const createdByRaw = (pickString(item, ["createdBy"]) ?? "").toLowerCase();
    const roleRaw = (
      pickString(item, ["role", "actor", "source", "author", "kind"]) ?? ""
    ).toLowerCase();
    const source: "devin" | "user" | "system" =
      typeRaw === "user_message" ||
      createdByRaw === "user" ||
      roleRaw === "user" ||
      roleRaw === "human"
        ? "user"
        : typeRaw === "system_message" ||
            typeRaw === "tool_call" ||
            createdByRaw === "system" ||
            roleRaw === "system" ||
            roleRaw === "tool"
          ? "system"
          : "devin";

    const text =
      pickString(item, ["text", "message", "content", "summary", "body"]) ??
      (Array.isArray(item.parts)
        ? item.parts
            .map((p) => pickString(asRecord(p), ["text", "content"]) ?? "")
            .filter(Boolean)
            .join("\n")
        : null);
    if (!text) continue;

    const eventId = pickString(item, ["itemId", "id", "messageId", "eventId"]) ?? `t3-msg-${i + 1}`;
    const createdAt = normalizeIsoTimestamp(
      item.createdAt ?? item.timestamp ?? item.updatedAt ?? item.created_at,
    );
    messages.push({
      eventId,
      source,
      message: text,
      createdAt,
      username: source === "user" ? pickString(item, ["username", "authorName"]) : null,
      origin: "t3code",
      attachments: [],
    });
  }
  return messages;
}

function normalizeThreadObject(
  raw: unknown,
  fallbackId?: string,
  extraMeta?: Partial<T3CodeSessionMetadata>,
): T3CodeNormalizedThread {
  const root = asRecord(raw) ?? {};
  const thread = asRecord(root.thread) ?? root;
  const sessionId =
    pickString(thread, ["threadId", "id", "sessionId"]) ??
    pickString(root, ["threadId", "id"]) ??
    fallbackId ??
    "";
  const pendingRequests = Array.isArray(thread.pendingRequests)
    ? thread.pendingRequests
    : Array.isArray(root.pendingRequests)
      ? root.pendingRequests
      : [];
  const pendingRequestCount =
    pickNumber(thread, ["pendingRequestCount"]) ?? pickNumber(root, ["pendingRequestCount"]) ?? 0;
  const needsInput =
    Boolean(
      thread.needsInput ??
        thread.needs_input ??
        thread.waitingForInput ??
        root.needsInput ??
        root.waitingForInput,
    ) ||
    pendingRequests.length > 0 ||
    pendingRequestCount > 0;

  const rawStatus =
    pickString(thread, ["status", "runStatus", "workState", "state"]) ??
    pickString(root, ["status", "runStatus", "workState"]);
  const status = normalizeT3ThreadStatus(rawStatus, needsInput);

  const nestedModelMeta = parseModelSelectionMeta(thread.modelSelection ?? root.modelSelection);
  const topLevelModelMeta = parseModelSelectionMeta(thread);
  const modelMeta = {
    providerInstanceId: nestedModelMeta.providerInstanceId ?? topLevelModelMeta.providerInstanceId,
    agentHarness: nestedModelMeta.agentHarness ?? topLevelModelMeta.agentHarness,
    model: nestedModelMeta.model ?? topLevelModelMeta.model,
  };
  const environmentId =
    pickString(thread, ["environmentId"]) ??
    pickString(root, ["environmentId"]) ??
    extraMeta?.environmentId ??
    null;
  const environmentLabel =
    pickString(thread, ["environmentLabel"]) ??
    pickString(root, ["environmentLabel"]) ??
    extraMeta?.environmentLabel ??
    null;
  const t3ProjectId =
    pickString(thread, ["projectId"]) ??
    pickString(root, ["projectId"]) ??
    extraMeta?.t3ProjectId ??
    null;
  const t3ProjectTitle =
    pickString(thread, ["projectTitle", "projectName"]) ??
    pickString(root, ["projectTitle", "projectName"]) ??
    extraMeta?.t3ProjectTitle ??
    null;

  const messages = parseThreadMessages(root);
  const lastMsgObj = messages.length > 0 ? messages[messages.length - 1] : null;
  const lastMessage =
    pickString(thread, ["lastMessage", "summary", "snippet"]) ??
    pickString(root, ["lastMessage", "summary"]) ??
    lastMsgObj?.message ??
    null;

  const usageObj = asRecord(thread.usage ?? root.usage);
  const tokensUsed =
    pickNumber(usageObj, ["totalTokens", "tokens", "inputTokens"]) ??
    pickNumber(thread, ["tokensUsed", "totalTokens"]) ??
    extraMeta?.tokensUsed ??
    null;
  const estimatedCostUsd =
    pickNumber(usageObj, ["estimatedCostUsd", "costUsd", "cost"]) ??
    pickNumber(thread, ["estimatedCostUsd", "costUsd"]) ??
    extraMeta?.estimatedCostUsd ??
    null;

  const link = unwrapThreadLink(
    pickString(thread, ["link", "url"]) ?? pickString(root, ["link", "url"]),
  );
  const title =
    pickString(thread, ["title", "name"]) ?? pickString(root, ["title", "name"]) ?? null;
  const statusDetail =
    pickString(thread, ["statusDetail", "attentionReason", "error"]) ??
    (needsInput ? "T3 Code thread is waiting for your input" : null);

  const metadata: T3CodeSessionMetadata = {
    environmentId,
    environmentLabel,
    t3ProjectId,
    t3ProjectTitle,
    agentHarness: modelMeta.agentHarness ?? extraMeta?.agentHarness ?? null,
    providerInstanceId: modelMeta.providerInstanceId ?? extraMeta?.providerInstanceId ?? null,
    model: modelMeta.model ?? extraMeta?.model ?? null,
    runtimeMode: pickString(thread, ["runtimeMode"]) ?? extraMeta?.runtimeMode ?? null,
    workspaceStrategy:
      pickString(thread, ["workspaceStrategy"]) ?? extraMeta?.workspaceStrategy ?? null,
    tokensUsed,
    estimatedCostUsd,
  };

  return {
    session: {
      sessionId,
      url: link,
      status,
      statusDetail,
      title,
      pullRequests: extractPrsFromRaw(root),
      lastMessage,
      createdAt: normalizeIsoTimestamp(thread.createdAt ?? root.createdAt),
      updatedAt: normalizeIsoTimestamp(thread.updatedAt ?? root.updatedAt),
    },
    metadata,
    messages,
    attachments: [],
  };
}

export async function discoverT3CodeWorkspace(
  cfg: T3CodeClientConfig,
  environmentId?: string | null,
): Promise<T3CodeDiscoveryResult> {
  const endpointUrl = normalizeT3CodeEndpointUrl(cfg.endpointUrl);
  const session = await createMcpSession(endpointUrl, cfg.rawCredentials, {
    onCredentialsRefreshed: cfg.onCredentialsRefreshed,
    allowLocalHttp: cfg.allowLocalHttp,
  });

  const tools = await session.listTools();
  const toolNames = tools.map((t) => t.name);
  const toolSet = new Set(toolNames);

  const envArgs = environmentId?.trim() ? { environmentId: environmentId.trim() } : {};

  const [linksRaw, projectsRaw, capsRaw] = await Promise.all([
    toolSet.has("t3_environment_links")
      ? session
          .callTool("t3_environment_links", {})
          .then((r) => extractMcpToolPayload(r, "t3_environment_links"))
          .catch(() => null)
      : Promise.resolve(null),
    toolSet.has("t3_project_list")
      ? session
          .callTool("t3_project_list", { ...envArgs, limit: 100 })
          .then((r) => extractMcpToolPayload(r, "t3_project_list"))
          .catch(() => null)
      : Promise.resolve(null),
    toolSet.has("orchestrator_capabilities")
      ? session
          .callTool("orchestrator_capabilities", envArgs)
          .then((r) => extractMcpToolPayload(r, "orchestrator_capabilities"))
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  // 1. Environments (primary host + peer-linked PCs)
  const environments: T3CodeEnvironmentInfo[] = [];
  const linksObj = asRecord(linksRaw);
  const rawLinks = Array.isArray(linksObj?.links)
    ? linksObj.links
    : Array.isArray(linksObj?.environments)
      ? linksObj.environments
      : Array.isArray(linksRaw)
        ? linksRaw
        : [];
  const seenEnvIds = new Set<string>();
  for (const item of rawLinks) {
    const rec = asRecord(item);
    if (!rec) continue;
    const envId = pickString(rec, ["environmentId", "id"]);
    if (!envId || seenEnvIds.has(envId)) continue;
    seenEnvIds.add(envId);
    const label = pickString(rec, ["label", "name", "hostname"]) ?? envId;
    environments.push({
      environmentId: envId,
      label,
      isLocal: Boolean(rec.isLocal ?? rec.local),
      status: pickString(rec, ["status", "state"]) ?? "connected",
      os: pickString(asRecord(rec.platform), ["os"]) ?? pickString(rec, ["os"]),
    });
  }
  if (!environments.some((e) => e.isLocal)) {
    const primaryEnvId = pickString(linksObj, ["environmentId"]) ?? "";
    environments.unshift({
      environmentId: primaryEnvId,
      label: "Primary Host (Connected T3 Code)",
      isLocal: true,
      status: "connected",
      os: null,
    });
  }

  // 2. Projects
  const projects: T3CodeProjectInfo[] = [];
  const projObj = asRecord(projectsRaw);
  const rawProjects = Array.isArray(projObj?.projects)
    ? projObj.projects
    : Array.isArray(projectsRaw)
      ? projectsRaw
      : [];
  for (const item of rawProjects) {
    const rec = asRecord(item);
    if (!rec) continue;
    const projectId = pickString(rec, ["id", "projectId"]);
    if (!projectId) continue;
    const defaultSel = parseModelSelectionMeta(rec.defaultModelSelection);
    projects.push({
      projectId,
      title: pickString(rec, ["title", "name"]) ?? projectId,
      workspaceRoot: pickString(rec, ["workspaceRoot", "path"]),
      repoFullName: extractRepoFullNameFromIdentity(rec.repositoryIdentity),
      environmentId: environmentId?.trim() || null,
      defaultProvider: defaultSel.providerInstanceId,
      defaultModel: defaultSel.model,
    });
  }

  // 3. Providers & models (Claude Code, Codex, OpenCode, etc.)
  const providers: T3CodeProviderInfo[] = [];
  const capsObj = asRecord(capsRaw);
  const rawProviders = Array.isArray(capsObj?.providers)
    ? capsObj.providers
    : Array.isArray(capsObj?.instances)
      ? capsObj.instances
      : [];
  for (const item of rawProviders) {
    const rec = asRecord(item);
    if (!rec) continue;
    const constraints = Array.isArray(rec.constraints) ? rec.constraints : [];
    const isDisabled =
      rec.canRunChildTask === false &&
      constraints.some((c) => /disabled/i.test(typeof c === "string" ? c : ""));
    if (isDisabled) continue;
    const instanceId = pickString(rec, ["instanceId", "providerInstanceId", "id", "provider"]);
    if (!instanceId) continue;
    const driverKind = pickString(rec, ["driverKind", "provider", "kind"]) ?? instanceId;
    const label =
      pickString(rec, ["label", "name", "displayName"]) ?? formatHarnessLabel(driverKind);
    const rawModels = Array.isArray(rec.models) ? rec.models : [];
    const models: T3CodeModelOption[] = [];
    for (const m of rawModels) {
      if (typeof m === "string" && m.trim()) {
        models.push({ id: m.trim(), label: m.trim() });
      } else {
        const mRec = asRecord(m);
        const mId = pickString(mRec, ["id", "model", "slug", "name"]);
        if (mId) {
          models.push({
            id: mId,
            label: pickString(mRec, ["label", "displayName", "name"]) ?? mId,
          });
        }
      }
    }
    providers.push({ instanceId, driverKind, label, models });
  }

  const runtimeModeSet = new Set<string>();
  if (Array.isArray(capsObj?.runtimeModes)) {
    for (const m of capsObj.runtimeModes) {
      if (typeof m === "string" && m.trim()) runtimeModeSet.add(m.trim());
    }
  }
  for (const item of rawProviders) {
    const rec = asRecord(item);
    if (Array.isArray(rec?.runtimeModes)) {
      for (const m of rec.runtimeModes) {
        if (typeof m === "string" && m.trim()) runtimeModeSet.add(m.trim());
      }
    }
  }
  const runtimeModes =
    runtimeModeSet.size > 0
      ? Array.from(runtimeModeSet)
      : ["approval-required", "auto-accept-edits", "auto", "full-access"];

  return {
    endpointUrl,
    environments,
    projects,
    providers,
    runtimeModes,
    toolNames,
  };
}

export async function verifyT3CodeCredentials(cfg: T3CodeClientConfig): Promise<{
  ok: true;
  discovery: T3CodeDiscoveryResult;
}> {
  const discovery = await discoverT3CodeWorkspace(cfg);
  const hasCoreTool = discovery.toolNames.some(
    (name) =>
      name === "t3_thread_launch" ||
      name === "t3_thread_list" ||
      name === "t3_project_list" ||
      name === "orchestrator_capabilities",
  );
  if (!hasCoreTool && discovery.toolNames.length === 0) {
    throw new Error(
      "Connected to MCP server, but no T3 Code tools were found. Ensure T3 Code's /mcp endpoint is running and granted access.",
    );
  }
  return { ok: true, discovery };
}

export async function createT3CodeThread(
  cfg: T3CodeClientConfig,
  req: CreateT3CodeThreadRequest,
): Promise<T3CodeNormalizedThread> {
  const endpointUrl = normalizeT3CodeEndpointUrl(cfg.endpointUrl);
  const session = await createMcpSession(endpointUrl, cfg.rawCredentials, {
    onCredentialsRefreshed: cfg.onCredentialsRefreshed,
    allowLocalHttp: cfg.allowLocalHttp,
  });

  const args: Record<string, unknown> = {
    title: req.title.trim().slice(0, 240) || "TrackerDo Task",
    message: req.prompt,
    clientRequestId: req.clientRequestId || `trackerdo-${crypto.randomUUID()}`,
  };

  if (req.environmentId?.trim()) {
    args.environmentId = req.environmentId.trim();
  }
  if (req.projectId?.trim()) {
    args.projectId = req.projectId.trim();
  } else if (req.scratch !== false) {
    args.scratch = true;
  }

  const resolvedInstanceId = req.providerInstanceId?.trim() || req.driverKind?.trim() || "";
  const resolvedModel = req.model?.trim() || "";
  if (resolvedInstanceId && resolvedModel) {
    args.modelSelection = {
      instanceId: resolvedInstanceId,
      model: resolvedModel,
    };
  }

  if (req.runtimeMode) {
    args.runtimeMode = req.runtimeMode;
  }
  if (req.interactionMode) {
    args.interactionMode = req.interactionMode;
  }
  if (req.workspaceStrategy && req.projectId?.trim()) {
    args.workspaceStrategy =
      req.workspaceStrategy === "worktree"
        ? { type: "worktree", startFromOrigin: true }
        : { type: "root" };
  }

  const rawRes = await session.callTool("t3_thread_launch", args);
  const payload = extractMcpToolPayload(rawRes, "t3_thread_launch");
  const normalized = normalizeThreadObject(payload, undefined, {
    environmentId: req.environmentId ?? null,
    t3ProjectId: req.projectId ?? null,
    providerInstanceId: req.providerInstanceId ?? null,
    agentHarness: formatHarnessLabel(req.driverKind ?? req.providerInstanceId),
    model: req.model ?? null,
    runtimeMode: req.runtimeMode ?? null,
    workspaceStrategy: req.workspaceStrategy ?? null,
  });

  if (!normalized.session.sessionId) {
    throw new Error("T3 Code did not return a threadId from t3_thread_launch.");
  }

  return normalized;
}

export async function getT3CodeThread(
  cfg: T3CodeClientConfig,
  threadId: string,
  opts?: { environmentId?: string | null; includePullRequests?: boolean },
): Promise<T3CodeNormalizedThread> {
  const endpointUrl = normalizeT3CodeEndpointUrl(cfg.endpointUrl);
  const session = await createMcpSession(endpointUrl, cfg.rawCredentials, {
    onCredentialsRefreshed: cfg.onCredentialsRefreshed,
    allowLocalHttp: cfg.allowLocalHttp,
  });

  const baseArgs: Record<string, unknown> = { threadId };
  if (opts?.environmentId?.trim()) {
    baseArgs.environmentId = opts.environmentId.trim();
  }

  const [readRes, prsRes] = await Promise.all([
    session.callTool("t3_thread_read", {
      ...baseArgs,
      view: "messages",
      limit: 40,
      maxCharsPerItem: 4000,
    }),
    opts?.includePullRequests !== false
      ? session
          .callTool("list_thread_pull_requests", baseArgs)
          .then((r) => extractMcpToolPayload(r, "list_thread_pull_requests"))
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const payload = extractMcpToolPayload(readRes, "t3_thread_read");
  const normalized = normalizeThreadObject(payload, threadId, {
    environmentId: opts?.environmentId ?? null,
  });

  if (prsRes) {
    const extraPrs = extractPrsFromRaw(prsRes);
    const seen = new Set(normalized.session.pullRequests.map((p) => p.prUrl.toLowerCase()));
    for (const pr of extraPrs) {
      if (!seen.has(pr.prUrl.toLowerCase())) {
        seen.add(pr.prUrl.toLowerCase());
        normalized.session.pullRequests.push(pr);
      }
    }
  }

  // Enrich blocked statusDetail by checking whether T3 Code has a pending user question vs command approval
  if (normalized.session.status === "blocked") {
    try {
      const pendingRaw = await session.callTool("t3_pending_request", {
        ...baseArgs,
        action: "list",
      });
      const pendingPayload = asRecord(extractMcpToolPayload(pendingRaw, "t3_pending_request"));
      const pendingList = Array.isArray(pendingPayload?.requests)
        ? pendingPayload.requests
        : Array.isArray(pendingPayload?.items)
          ? pendingPayload.items
          : [];
      if (pendingList.length > 0) {
        const firstRec = asRecord(pendingList[0]);
        const reqId = pickString(firstRec, ["requestId", "id"]);
        const summary = pickString(firstRec, ["question", "prompt", "title", "summary"]);
        if (summary) {
          normalized.session.statusDetail = summary.slice(0, 220);
        } else if (reqId) {
          const detailRaw = await session
            .callTool("t3_pending_request", { ...baseArgs, action: "read", requestId: reqId })
            .then((r) => asRecord(extractMcpToolPayload(r, "t3_pending_request")))
            .catch(() => null);
          const qText = pickString(detailRaw, ["question", "prompt", "title", "message"]);
          if (qText) {
            normalized.session.statusDetail = qText.slice(0, 220);
          }
        }
      } else {
        const rawThread = asRecord(asRecord(payload)?.thread) ?? asRecord(payload);
        const pendingCount = pickNumber(rawThread, ["pendingRequestCount"]) ?? 0;
        if (pendingCount > 0) {
          normalized.session.statusDetail = "Command approval required in T3 Code";
        }
      }
    } catch {
      // Best-effort enrichment only
    }
  }

  return normalized;
}

export async function listT3CodeThreads(
  cfg: T3CodeClientConfig,
  opts?: { environmentId?: string | null; projectId?: string | null; limit?: number },
): Promise<T3CodeNormalizedThread[]> {
  const endpointUrl = normalizeT3CodeEndpointUrl(cfg.endpointUrl);
  const session = await createMcpSession(endpointUrl, cfg.rawCredentials, {
    onCredentialsRefreshed: cfg.onCredentialsRefreshed,
    allowLocalHttp: cfg.allowLocalHttp,
  });

  const args: Record<string, unknown> = {
    limit: Math.min(50, Math.max(1, opts?.limit ?? 25)),
  };
  if (opts?.environmentId?.trim()) {
    args.environmentId = opts.environmentId.trim();
  }
  if (opts?.projectId?.trim()) {
    args.projectId = opts.projectId.trim();
  } else {
    args.allProjects = true;
  }

  const rawRes = await session.callTool("t3_thread_list", args);
  const payload = extractMcpToolPayload(rawRes, "t3_thread_list");
  const obj = asRecord(payload);
  const rows = Array.isArray(obj?.threads)
    ? obj.threads
    : Array.isArray(obj?.items)
      ? obj.items
      : Array.isArray(payload)
        ? payload
        : [];

  return rows
    .map((row) =>
      normalizeThreadObject(row, undefined, { environmentId: opts?.environmentId ?? null }),
    )
    .filter((t) => Boolean(t.session.sessionId));
}

export interface T3CodeUploadedAttachment {
  type: "image" | "file";
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
}

export function encodeT3AttachmentRef(att: T3CodeUploadedAttachment): string {
  const qs = new URLSearchParams({
    type: att.type,
    name: att.name,
    mime: att.mimeType,
    size: String(att.sizeBytes),
  });
  return `t3-attachment://${encodeURIComponent(att.id)}?${qs.toString()}`;
}

export function parseT3AttachmentRef(raw: string): T3CodeUploadedAttachment | null {
  if (!raw.startsWith("t3-attachment://")) return null;
  try {
    const u = new URL(raw);
    const id = decodeURIComponent(u.hostname || u.pathname.replace(/^\/+/, "")).trim();
    if (!id) return null;
    const type: "image" | "file" = u.searchParams.get("type") === "image" ? "image" : "file";
    const name = u.searchParams.get("name")?.trim() || "attachment";
    const mimeType = u.searchParams.get("mime")?.trim() || "application/octet-stream";
    const sizeBytes = Number.parseInt(u.searchParams.get("size") ?? "0", 10);
    return {
      type,
      id,
      name,
      mimeType,
      sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0,
    };
  } catch {
    return null;
  }
}

export async function uploadT3CodeAttachment(
  cfg: T3CodeClientConfig,
  bytes: ArrayBuffer,
  filename: string,
  mimeType: string,
): Promise<T3CodeUploadedAttachment> {
  const endpointUrl = normalizeT3CodeEndpointUrl(cfg.endpointUrl);
  const session = await createMcpSession(endpointUrl, cfg.rawCredentials, {
    onCredentialsRefreshed: cfg.onCredentialsRefreshed,
    allowLocalHttp: cfg.allowLocalHttp,
  });

  const normalizedMime = mimeType.trim() || "application/octet-stream";
  const attType: "image" | "file" = normalizedMime.startsWith("image/") ? "image" : "file";
  const safeName = filename.trim() || "attachment";

  const prepRaw = await session.callTool("t3_attachment_prepare_upload", {
    upload: {
      type: attType,
      name: safeName,
      mimeType: normalizedMime,
      sizeBytes: bytes.byteLength,
    },
  });
  const prep = asRecord(extractMcpToolPayload(prepRaw, "t3_attachment_prepare_upload"));
  const attachmentId = pickString(prep, ["attachmentId", "id"]);
  const uploadUrlRaw = pickString(prep, ["uploadUrl", "url"]);
  const relativeUrl = pickString(prep, ["relativeUrl"]);
  if (!attachmentId || (!uploadUrlRaw && !relativeUrl)) {
    throw new Error("T3 Code did not return an attachmentId and upload URL.");
  }

  const targetUploadUrl = uploadUrlRaw
    ? uploadUrlRaw
    : new URL(relativeUrl as string, endpointUrl).toString();
  assertSafeExternalUrl(targetUploadUrl, {
    allowLocalHttp: cfg.allowLocalHttp,
    label: "T3 Code attachment upload URL",
  });

  const activeCreds = parseStoredCredentials(session.updatedCredentials ?? cfg.rawCredentials);
  const sameOrigin = new URL(targetUploadUrl).origin === new URL(endpointUrl).origin;
  const headers: Record<string, string> = {
    "Content-Type": normalizedMime,
    ...(sameOrigin ? buildAuthorizationHeader(activeCreds) : {}),
  };

  const uploadRes = await fetch(targetUploadUrl, {
    method: "POST",
    headers,
    body: bytes,
    signal:
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(25_000)
        : undefined,
  });
  if (!uploadRes.ok) {
    const errText = await uploadRes.text().catch(() => "");
    throw new Error(
      `T3 Code attachment upload failed (HTTP ${uploadRes.status})${errText ? `: ${errText.slice(0, 140)}` : ""}`,
    );
  }

  return {
    type: attType,
    id: attachmentId,
    name: safeName,
    mimeType: normalizedMime,
    sizeBytes: bytes.byteLength,
  };
}

export async function sendT3CodeMessage(
  cfg: T3CodeClientConfig,
  threadId: string,
  message: string,
  opts?: {
    environmentId?: string | null;
    attachments?: readonly T3CodeUploadedAttachment[];
    mode?: "auto" | "queue" | "steer" | "restart";
  },
): Promise<{ ok: true }> {
  const endpointUrl = normalizeT3CodeEndpointUrl(cfg.endpointUrl);
  const session = await createMcpSession(endpointUrl, cfg.rawCredentials, {
    onCredentialsRefreshed: cfg.onCredentialsRefreshed,
    allowLocalHttp: cfg.allowLocalHttp,
  });

  if (opts?.attachments && opts.attachments.length > 0) {
    const attArgs: Record<string, unknown> = {
      threadId,
      clientRequestId: `trackerdo-att-${crypto.randomUUID()}`,
      attachments: opts.attachments.slice(0, 8),
    };
    if (message.trim()) {
      attArgs.message = message;
    }
    const attRes = await session.callTool("t3_thread_send_attachments", attArgs);
    extractMcpToolPayload(attRes, "t3_thread_send_attachments");
    return { ok: true };
  }

  const args: Record<string, unknown> = {
    threadId,
    message,
  };
  if (opts?.environmentId?.trim()) {
    args.environmentId = opts.environmentId.trim();
  }
  if (opts?.mode) {
    args.mode = opts.mode;
  }

  const rawRes = await session.callTool("t3_thread_send", args);
  extractMcpToolPayload(rawRes, "t3_thread_send");
  return { ok: true };
}

export async function closeT3CodeThread(
  cfg: T3CodeClientConfig,
  threadId: string,
  opts?: { environmentId?: string | null },
): Promise<{ ok: true; method: "archive" | "interrupt" }> {
  const endpointUrl = normalizeT3CodeEndpointUrl(cfg.endpointUrl);
  const session = await createMcpSession(endpointUrl, cfg.rawCredentials, {
    onCredentialsRefreshed: cfg.onCredentialsRefreshed,
    allowLocalHttp: cfg.allowLocalHttp,
  });

  const baseArgs: Record<string, unknown> = { threadId };
  if (opts?.environmentId?.trim()) {
    baseArgs.environmentId = opts.environmentId.trim();
  }

  // Interrupt any running turn first (track whether remote interrupt succeeded)
  let interrupted = false;
  let interruptError: unknown = null;
  try {
    const interruptRes = await session.callTool("t3_thread_interrupt", baseArgs);
    extractMcpToolPayload(interruptRes, "t3_thread_interrupt");
    interrupted = true;
  } catch (err) {
    interruptError = err;
  }

  // Archive the thread so it stays cleanly closed in T3 Code
  try {
    const archiveRes = await session.callTool("t3_thread_organize", {
      ...baseArgs,
      action: "archive",
    });
    extractMcpToolPayload(archiveRes, "t3_thread_organize");
    return { ok: true, method: "archive" };
  } catch (archiveErr) {
    if (interrupted) {
      return { ok: true, method: "interrupt" };
    }
    const archiveMsg = archiveErr instanceof Error ? archiveErr.message : String(archiveErr);
    const interruptMsg =
      interruptError instanceof Error ? interruptError.message : String(interruptError ?? "");
    throw new Error(
      `Failed to close T3 Code thread: archive failed (${archiveMsg})${interruptMsg ? `; interrupt failed (${interruptMsg})` : ""}`,
    );
  }
}
