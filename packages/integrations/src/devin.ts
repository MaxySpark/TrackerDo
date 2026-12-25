export interface DevinClientConfig {
  apiKey: string;
  orgId?: string | null;
  baseUrl?: string | null;
}

export interface DevinPullRequestInfo {
  prUrl: string;
  prState: string;
}

export interface DevinAttachmentInfo {
  id: string;
  url: string;
  name: string;
  contentType: string | null;
  isImage: boolean;
  fileSize?: number | null;
  width?: number | null;
  height?: number | null;
}

export interface DevinMessageInfo {
  eventId: string;
  source: "devin" | "user" | "system";
  message: string;
  createdAt: string;
  username: string | null;
  origin: string | null;
  attachments: DevinAttachmentInfo[];
}

export interface DevinSessionResponse {
  sessionId: string;
  url: string | null;
  status: string;
  statusDetail: string | null;
  title: string | null;
  pullRequests: DevinPullRequestInfo[];
  lastMessage: string | null;
  tags?: string[];
  playbookId?: string | null;
  parentSessionId?: string | null;
  childSessionIds?: string[];
  botId?: string | null;
  botName?: string | null;
  superdevinName?: string | null;
  userId?: string | null;
  requestingUserEmail?: string | null;
  serviceUserId?: string | null;
  origin?: string | null;
  automationId?: string | null;
  acuUsed?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export type DevinBotKind = "holiday_bot" | "outcome_bot" | "ci_bot" | "custom_bot";

export type DevinBotConnectionMode =
  | "devin_v3_bot_api"
  | "devin_v3_session"
  | "slack_bridge"
  | "webhook";

export interface ParsedDevinBotReference {
  externalBotId: string | null;
  botSessionId: string | null;
  botUrl: string | null;
  suggestedMode: DevinBotConnectionMode | null;
}

export interface RemoteDevinBotCandidate {
  externalBotId: string | null;
  botSessionId: string | null;
  botUrl: string | null;
  name: string;
  kind: DevinBotKind;
  connectionMode: DevinBotConnectionMode;
  status: string;
  childCount: number;
  tags: string[];
  updatedAt: string | null;
}

export interface DevinBotCapabilityResult {
  available: boolean;
  version: "v3" | "v1";
  reason: string | null;
}

export interface DevinBotDispatchPayload {
  message: string;
  title?: string;
  repos?: readonly string[];
  attachmentUrls?: string[];
  messageAsUserId?: string;
  targetChildSessionId?: string | null;
  metadata?: Record<string, unknown>;
}

export interface DevinBotDispatchResult {
  ok: true;
  mode: DevinBotConnectionMode;
  externalMessageId: string | null;
  detail: string;
  spawnedSession?: DevinSessionResponse | null;
}

export interface CreateDevinSessionRequest {
  prompt: string;
  title?: string;
  repos?: string[];
  tags?: string[];
  bypassApproval?: boolean;
  playbookId?: string;
  devinMode?: "normal" | "fast" | "lite";
  createAsUserId?: string;
}

export interface DevinPlaybookInfo {
  playbookId: string;
  title: string;
  body: string;
  macro: string | null;
  status: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface DevinPlaybookListResponse {
  available: boolean;
  version: "v3" | "v1";
  reason: string | null;
  items: DevinPlaybookInfo[];
}

export interface DevinRepositoryInfo {
  fullName: string;
  name: string;
  owner: string;
  description: string | null;
  language: string | null;
  host: string | null;
}

export interface DevinRepositoryListResponse {
  available: boolean;
  version: "v3" | "v1";
  reason: string | null;
  items: DevinRepositoryInfo[];
}

export type DevinAutomationTriggerKind =
  | "schedule"
  | "github"
  | "slack"
  | "linear"
  | "webhook"
  | "other";

export interface DevinAutomationInfo {
  id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  triggerType: DevinAutomationTriggerKind;
  triggerSummary: string;
  playbookId: string | null;
  prompt: string | null;
  repos: string[];
  createdAt: string | null;
  updatedAt: string | null;
  lastRunAt: string | null;
}

export interface DevinAutomationListResponse {
  available: boolean;
  version: "v3" | "v1";
  reason: string | null;
  items: DevinAutomationInfo[];
}

export interface CreateDevinAutomationRequest {
  name: string;
  description?: string;
  triggerType: "schedule" | "webhook" | "github" | "slack";
  cronExpression?: string;
  timezone?: string;
  prompt: string;
  playbookId?: string;
  repos?: string[];
  enabled?: boolean;
}

export interface UpdateDevinAutomationRequest {
  name?: string;
  description?: string;
  prompt?: string;
  enabled?: boolean;
}

function normalizeBearer(raw: string): string {
  const trimmed = raw.trim();
  return /^Bearer\s+/i.test(trimmed) ? trimmed : `Bearer ${trimmed}`;
}

export function resolveDevinApiVersion(cfg: DevinClientConfig): "v3" | "v1" {
  return cfg.orgId?.trim() ? "v3" : "v1";
}

function resolveDevinOrgBase(cfg: DevinClientConfig): {
  origin: string;
  orgBase: string | null;
  version: "v3" | "v1";
  headers: Record<string, string>;
} {
  const origin = (cfg.baseUrl?.trim() || "https://api.devin.ai").replace(/\/$/, "");
  const orgId = cfg.orgId?.trim() || null;
  const headers: Record<string, string> = {
    Authorization: normalizeBearer(cfg.apiKey),
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (orgId) {
    return {
      origin,
      orgBase: `${origin}/v3/organizations/${encodeURIComponent(orgId)}`,
      version: "v3",
      headers,
    };
  }
  return {
    origin,
    orgBase: null,
    version: "v1",
    headers,
  };
}

function resolveDevinBase(cfg: DevinClientConfig): {
  sessionsUrl: string;
  version: "v3" | "v1";
  headers: Record<string, string>;
} {
  const { origin, orgBase, version, headers } = resolveDevinOrgBase(cfg);
  if (orgBase) {
    return {
      sessionsUrl: `${orgBase}/sessions`,
      version,
      headers,
    };
  }

  return {
    sessionsUrl: `${origin}/v1/sessions`,
    version,
    headers,
  };
}

function extractPullRequests(raw: Record<string, unknown>): DevinPullRequestInfo[] {
  const out: DevinPullRequestInfo[] = [];
  if (Array.isArray(raw.pull_requests)) {
    for (const item of raw.pull_requests) {
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        const prUrl =
          typeof obj.pr_url === "string"
            ? obj.pr_url
            : typeof obj.url === "string"
              ? obj.url
              : null;
        if (prUrl) {
          out.push({
            prUrl,
            prState:
              typeof obj.pr_state === "string"
                ? obj.pr_state
                : typeof obj.state === "string"
                  ? obj.state
                  : "open",
          });
        }
      }
    }
  } else if (raw.pull_request && typeof raw.pull_request === "object") {
    const pr = raw.pull_request as Record<string, unknown>;
    const prUrl =
      typeof pr.url === "string" ? pr.url : typeof pr.pr_url === "string" ? pr.pr_url : null;
    if (prUrl) {
      out.push({
        prUrl,
        prState: typeof pr.state === "string" ? pr.state : "open",
      });
    }
  }
  return out;
}

function extractLastMessage(raw: Record<string, unknown>): string | null {
  if (typeof raw.last_message === "string" && raw.last_message.trim()) {
    return raw.last_message.trim();
  }
  if (Array.isArray(raw.messages) && raw.messages.length > 0) {
    const last = raw.messages[raw.messages.length - 1] as Record<string, unknown> | undefined;
    if (last && typeof last.message === "string") {
      return last.message.trim();
    }
  }
  return null;
}

function normalizeTimestamp(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const d = new Date(raw.trim());
    return Number.isNaN(d.getTime()) ? raw.trim() : d.toISOString();
  }
  return null;
}

export function normalizeDevinSession(raw: unknown): DevinSessionResponse {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const sessionId = String(obj.session_id ?? obj.id ?? "");
  const rawStatus = String(obj.status_enum ?? obj.status ?? "working").toLowerCase();
  const statusDetail = typeof obj.status_detail === "string" ? obj.status_detail : null;
  const url =
    typeof obj.url === "string" && obj.url.trim()
      ? obj.url.trim()
      : sessionId
        ? `https://app.devin.ai/sessions/${sessionId.replace(/^devin-/, "")}`
        : null;
  const title = typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : null;
  const tags = Array.isArray(obj.tags)
    ? obj.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : undefined;
  const playbookId =
    typeof obj.playbook_id === "string" && obj.playbook_id.trim() ? obj.playbook_id.trim() : null;
  const parentSessionId =
    typeof obj.parent_session_id === "string" && obj.parent_session_id.trim()
      ? obj.parent_session_id.trim()
      : typeof obj.parentSessionId === "string" && obj.parentSessionId.trim()
        ? obj.parentSessionId.trim()
        : null;
  const rawChildren = Array.isArray(obj.child_session_ids)
    ? obj.child_session_ids
    : Array.isArray(obj.childSessionIds)
      ? obj.childSessionIds
      : [];
  const childSessionIds = rawChildren
    .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    .map((id) => id.trim());
  const botId =
    typeof obj.bot_id === "string" && obj.bot_id.trim()
      ? obj.bot_id.trim()
      : typeof obj.botId === "string" && obj.botId.trim()
        ? obj.botId.trim()
        : null;
  const botName =
    typeof obj.bot_name === "string" && obj.bot_name.trim() ? obj.bot_name.trim() : null;
  const superdevinName =
    typeof obj.superdevin_name === "string" && obj.superdevin_name.trim()
      ? obj.superdevin_name.trim()
      : null;
  const userId = typeof obj.user_id === "string" && obj.user_id.trim() ? obj.user_id.trim() : null;
  const requestingUserEmail =
    typeof obj.requesting_user_email === "string" && obj.requesting_user_email.trim()
      ? obj.requesting_user_email.trim().toLowerCase()
      : null;
  const serviceUserId =
    typeof obj.service_user_id === "string" && obj.service_user_id.trim()
      ? obj.service_user_id.trim()
      : null;
  const origin = typeof obj.origin === "string" && obj.origin.trim() ? obj.origin.trim() : null;
  const automationId =
    typeof obj.automation_id === "string" && obj.automation_id.trim()
      ? obj.automation_id.trim()
      : null;
  const rawAcu =
    typeof obj.acus_consumed === "number" && obj.acus_consumed > 0
      ? obj.acus_consumed
      : typeof obj.acu_used === "number"
        ? obj.acu_used
        : typeof obj.acus_used === "number"
          ? obj.acus_used
          : typeof obj.on_demand_usage === "number"
            ? obj.on_demand_usage
            : typeof obj.acus_consumed === "number"
              ? obj.acus_consumed
              : null;
  const acuUsed = rawAcu !== null && Number.isFinite(rawAcu) ? rawAcu : null;

  return {
    sessionId,
    url,
    status: rawStatus || "working",
    statusDetail,
    title,
    pullRequests: extractPullRequests(obj),
    lastMessage: extractLastMessage(obj),
    tags,
    playbookId,
    parentSessionId,
    childSessionIds,
    botId,
    botName,
    superdevinName,
    userId,
    requestingUserEmail,
    serviceUserId,
    origin,
    automationId,
    acuUsed,
    createdAt: normalizeTimestamp(obj.created_at),
    updatedAt: normalizeTimestamp(obj.updated_at),
  };
}

async function readErrorBody(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { detail?: unknown; message?: string; error?: string };
      if (typeof parsed.detail === "string") return parsed.detail;
      if (typeof parsed.message === "string") return parsed.message;
      if (typeof parsed.error === "string") return parsed.error;
    } catch {
      // keep raw snippet
    }
    return `HTTP ${res.status}: ${text.slice(0, 220)}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function verifyDevinCredentials(cfg: DevinClientConfig): Promise<{
  ok: true;
  version: "v3" | "v1";
  orgId: string | null;
  sessionCount: number;
}> {
  const origin = (cfg.baseUrl?.trim() || "https://api.devin.ai").replace(/\/$/, "");
  const cleanKey = cfg.apiKey.trim().replace(/^Bearer\s+/i, "");
  let resolvedOrgId = cfg.orgId?.trim() || null;

  // Auto-discover orgId for cog_ enterprise/service keys if the user left orgId blank
  if (!resolvedOrgId && cleanKey.startsWith("cog_")) {
    try {
      const orgRes = await fetch(`${origin}/v3/enterprise/organizations?first=1`, {
        method: "GET",
        headers: {
          Authorization: normalizeBearer(cfg.apiKey),
          Accept: "application/json",
        },
      });
      if (orgRes.ok) {
        const orgData = (await orgRes.json().catch(() => ({}))) as {
          items?: Array<{ id?: string; org_id?: string }>;
          organizations?: Array<{ id?: string; org_id?: string }>;
        };
        const first = orgData.items?.[0] ?? orgData.organizations?.[0];
        const discovered = first?.org_id ?? first?.id ?? null;
        if (typeof discovered === "string" && discovered.trim()) {
          resolvedOrgId = discovered.trim();
        }
      }
    } catch {
      // Ignore; proceed to standard verification
    }
  }

  const { sessionsUrl, version, headers } = resolveDevinBase({
    ...cfg,
    orgId: resolvedOrgId,
  });
  const query = version === "v3" ? "?first=1" : "?limit=1";
  const res = await fetch(`${sessionsUrl}${query}`, {
    method: "GET",
    headers,
  });

  if (!res.ok) {
    const detail = await readErrorBody(res);
    if (!resolvedOrgId && cleanKey.startsWith("cog_")) {
      throw new Error(
        `Devin v3 keys (cog_...) require your Organization ID (org-...) from app.devin.ai/settings/api-keys (${detail})`,
      );
    }
    throw new Error(`Devin authentication failed (${detail})`);
  }

  const data = (await res.json().catch(() => ({}))) as {
    items?: unknown[];
    sessions?: unknown[];
    total?: number;
  };
  const count =
    typeof data.total === "number"
      ? data.total
      : Array.isArray(data.items)
        ? data.items.length
        : Array.isArray(data.sessions)
          ? data.sessions.length
          : 0;

  return { ok: true, version, orgId: resolvedOrgId, sessionCount: count };
}

export async function createDevinSession(
  cfg: DevinClientConfig,
  req: CreateDevinSessionRequest,
): Promise<DevinSessionResponse> {
  const { sessionsUrl, version, headers } = resolveDevinBase(cfg);

  const body: Record<string, unknown> = {
    prompt: req.prompt,
  };
  if (req.title?.trim()) body.title = req.title.trim();
  if (req.tags && req.tags.length > 0) body.tags = req.tags;
  if (req.playbookId?.trim()) body.playbook_id = req.playbookId.trim();

  if (version === "v3") {
    if (req.repos && req.repos.length > 0) body.repos = req.repos;
    if (typeof req.bypassApproval === "boolean") body.bypass_approval = req.bypassApproval;
    if (req.devinMode) body.devin_mode = req.devinMode;
    if (req.createAsUserId?.trim()) body.create_as_user_id = req.createAsUserId.trim();
    body.memory_enabled = true;
  } else {
    body.idempotent = false;
  }

  let res = await fetch(sessionsUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });

  // If service user lacks ImpersonateOrgSessions permission, retry cleanly without create_as_user_id
  if (!res.ok && body.create_as_user_id && (res.status === 400 || res.status === 403)) {
    const fallbackBody = { ...body };
    delete fallbackBody.create_as_user_id;
    res = await fetch(sessionsUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(fallbackBody),
    });
  }

  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin create session failed (${detail})`);
  }

  const data = (await res.json()) as unknown;
  const session = normalizeDevinSession(data);
  if (!session.sessionId) {
    throw new Error("Devin API did not return a session_id.");
  }
  return session;
}

export async function getDevinSession(
  cfg: DevinClientConfig,
  sessionId: string,
): Promise<DevinSessionResponse> {
  const { sessionsUrl, headers } = resolveDevinBase(cfg);
  const res = await fetch(`${sessionsUrl}/${encodeURIComponent(sessionId)}`, {
    method: "GET",
    headers,
  });

  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin get session failed (${detail})`);
  }

  const data = (await res.json()) as unknown;
  const session = normalizeDevinSession(data);
  return {
    ...session,
    sessionId: session.sessionId || sessionId,
  };
}

export interface SendDevinMessageOptions {
  messageAsUserId?: string | null;
  attachmentUrls?: string[];
}

export async function sendDevinMessage(
  cfg: DevinClientConfig,
  sessionId: string,
  message: string,
  options?: SendDevinMessageOptions,
): Promise<{ ok: true; impersonated: boolean }> {
  const { sessionsUrl, version, headers } = resolveDevinBase(cfg);
  const path =
    version === "v3"
      ? `${sessionsUrl}/${encodeURIComponent(sessionId)}/messages`
      : `${sessionsUrl}/${encodeURIComponent(sessionId)}/message`;

  const attachmentUrls = (options?.attachmentUrls ?? []).map((u) => u.trim()).filter(Boolean);
  const messageAsUserId =
    version === "v3" && options?.messageAsUserId?.trim() ? options.messageAsUserId.trim() : null;

  const basePayload: Record<string, unknown> =
    version === "v3"
      ? {
          message,
          ...(attachmentUrls.length > 0 ? { attachment_urls: attachmentUrls } : {}),
        }
      : {
          message: [message, ...attachmentUrls.map((u) => `ATTACHMENT:"${u}"`)]
            .filter(Boolean)
            .join("\n"),
        };

  const payload = messageAsUserId
    ? { ...basePayload, message_as_user_id: messageAsUserId }
    : basePayload;

  let res = await fetch(path, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  let impersonated = Boolean(messageAsUserId);

  // If the service user key lacks ImpersonateOrgSessions, retry cleanly without message_as_user_id
  if (!res.ok && messageAsUserId && (res.status === 400 || res.status === 403)) {
    impersonated = false;
    res = await fetch(path, {
      method: "POST",
      headers,
      body: JSON.stringify(basePayload),
    });
  }

  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin send message failed (${detail})`);
  }

  return { ok: true, impersonated };
}

export async function closeDevinSession(
  cfg: DevinClientConfig,
  sessionId: string,
): Promise<{ ok: true; method: "archive" | "terminate" }> {
  const { sessionsUrl, version, headers } = resolveDevinBase(cfg);
  const encodedId = encodeURIComponent(sessionId);

  if (version === "v3") {
    // Prefer /archive so Devin sleeps cleanly and preserves session history
    const archiveRes = await fetch(`${sessionsUrl}/${encodedId}/archive`, {
      method: "POST",
      headers,
    });
    if (archiveRes.ok) {
      return { ok: true, method: "archive" };
    }
    // Fall back to DELETE terminate if /archive is unsupported or unavailable
    if (archiveRes.status !== 404 && archiveRes.status !== 405 && archiveRes.status !== 501) {
      const detail = await readErrorBody(archiveRes);
      throw new Error(`Devin archive session failed (${detail})`);
    }
  }

  const delRes = await fetch(`${sessionsUrl}/${encodedId}`, {
    method: "DELETE",
    headers,
  });
  if (!delRes.ok && delRes.status !== 404) {
    const detail = await readErrorBody(delRes);
    throw new Error(`Devin terminate session failed (${detail})`);
  }
  return { ok: true, method: "terminate" };
}

export async function listDevinSessions(
  cfg: DevinClientConfig,
  limit = 20,
): Promise<DevinSessionResponse[]> {
  const { sessionsUrl, version, headers } = resolveDevinBase(cfg);
  const query = version === "v3" ? `?first=${limit}` : `?limit=${limit}`;
  const res = await fetch(`${sessionsUrl}${query}`, {
    method: "GET",
    headers,
  });
  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin list sessions failed (${detail})`);
  }
  const data = (await res.json()) as { items?: unknown[]; sessions?: unknown[] } | unknown[];
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.sessions)
        ? data.sessions
        : [];
  return list.map(normalizeDevinSession).filter((s) => Boolean(s.sessionId));
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)(?:[?#].*)?$/i;
const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|ogv|ogg)(?:[?#].*)?$/i;
const DEVIN_RECORDING_RE = /(?:^|[/_-])rec-[0-9a-f]{6,}/i;
const VIDEO_PATH_HINT_RE = /\/attachments\/.*(recording|screencast|screen[-_]?record|video)/i;

export function isLikelyVideoUrl(
  url: string,
  contentType?: string | null,
  name?: string | null,
): boolean {
  if (contentType?.toLowerCase().startsWith("video/")) return true;
  if (VIDEO_EXT_RE.test(url)) return true;
  if (name && VIDEO_EXT_RE.test(name)) return true;
  if (DEVIN_RECORDING_RE.test(url) || (name && DEVIN_RECORDING_RE.test(name))) return true;
  if (VIDEO_PATH_HINT_RE.test(url)) return true;
  return false;
}

function isLikelyImageUrl(url: string, contentType?: string | null, name?: string | null): boolean {
  if (isLikelyVideoUrl(url, contentType, name)) return false;
  if (contentType?.toLowerCase().startsWith("image/")) return true;
  if (IMAGE_EXT_RE.test(url)) return true;
  if (name && IMAGE_EXT_RE.test(name)) return true;
  if (/\/attachments\/.*(screenshot|image|img)/i.test(url)) return true;
  return false;
}

function fileNameFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const seg = parsed.pathname.split("/").filter(Boolean).pop();
    return seg ? decodeURIComponent(seg).slice(0, 80) : "attachment";
  } catch {
    return "attachment";
  }
}

export function extractAttachmentsFromMessageText(text: string): DevinAttachmentInfo[] {
  const seen = new Set<string>();
  const results: DevinAttachmentInfo[] = [];

  const pushAttachment = (opts: {
    url: string;
    name?: string | null;
    contentType?: string | null;
    isImage?: boolean;
    fileSize?: number | null;
    width?: number | null;
    height?: number | null;
  }) => {
    const url = opts.url.trim();
    if (!/^https?:\/\//i.test(url) || seen.has(url)) return;
    seen.add(url);
    results.push({
      id: `att-${results.length + 1}-${url.slice(-12)}`,
      url,
      name: opts.name?.trim() || fileNameFromUrl(url),
      contentType: opts.contentType ?? null,
      isImage: opts.isImage ?? isLikelyImageUrl(url, opts.contentType),
      fileSize: typeof opts.fileSize === "number" ? opts.fileSize : null,
      width: typeof opts.width === "number" ? opts.width : null,
      height: typeof opts.height === "number" ? opts.height : null,
    });
  };

  // 1. Devin v3 JSON attachment lines: ATTACHMENT:{"url":"https://app.devin.ai/attachments/...","fileSize":...,"width":2560,"height":1920}
  for (const m of text.matchAll(/ATTACHMENT:\s*(\{[^\n]+\})/g)) {
    const rawJson = m[1];
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson) as {
        url?: string;
        file_url?: string;
        name?: string;
        filename?: string;
        contentType?: string;
        content_type?: string;
        fileSize?: number;
        file_size?: number;
        width?: number;
        height?: number;
      };
      const url = parsed.url ?? parsed.file_url;
      if (typeof url === "string") {
        const ct = parsed.contentType ?? parsed.content_type ?? null;
        const name = parsed.name ?? parsed.filename ?? null;
        const isVideo = isLikelyVideoUrl(url, ct, name);
        pushAttachment({
          url,
          name,
          contentType: ct ?? (isVideo ? inferVideoMimeFromName(name ?? url) : null),
          isImage:
            !isVideo &&
            (typeof parsed.width === "number" ||
              typeof parsed.height === "number" ||
              isLikelyImageUrl(url, ct, name)),
          fileSize: parsed.fileSize ?? parsed.file_size ?? null,
          width: parsed.width ?? null,
          height: parsed.height ?? null,
        });
      }
    } catch {
      // Fallback regex if JSON object is malformed
      const urlMatch = /"url"\s*:\s*"([^"]+)"/.exec(rawJson);
      if (urlMatch?.[1]) {
        pushAttachment({ url: urlMatch[1] });
      }
    }
  }

  // 2. Devin plain quoted ATTACHMENT:"https://..." syntax
  for (const m of text.matchAll(/ATTACHMENT:\s*"([^"]+)"/g)) {
    if (m[1]) pushAttachment({ url: m[1] });
  }

  // 3. Markdown images ![alt](https://...)
  for (const m of text.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)) {
    if (m[2]) {
      pushAttachment({
        url: m[2],
        name: m[1] || null,
        contentType: "image/*",
        isImage: true,
      });
    }
  }

  return results;
}

function normalizeMessageTimestamp(raw: unknown): string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

function normalizeMessageSource(raw: unknown, origin?: unknown): "devin" | "user" | "system" {
  const s = String(raw ?? "")
    .toLowerCase()
    .trim();
  if (s === "system") return "system";
  if (s.includes("user") || s === "human" || s === "client" || s === "initial_prompt") {
    return "user";
  }
  if (s === "devin" || s.includes("devin") || s === "assistant") return "devin";
  const orig = String(origin ?? "")
    .toLowerCase()
    .trim();
  if (orig === "api" || orig === "web" || orig === "slack") return "user";
  return "devin";
}

function normalizeDevinMessage(raw: unknown, idx: number): DevinMessageInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const text = String(obj.message ?? obj.content ?? obj.text ?? "").trim();
  if (!text) return null;

  const eventId = String(obj.event_id ?? obj.id ?? `msg-${idx + 1}`);
  const source = normalizeMessageSource(obj.source ?? obj.type ?? obj.role, obj.origin);
  const createdAt = normalizeMessageTimestamp(obj.created_at ?? obj.timestamp);
  const username = typeof obj.username === "string" && obj.username.trim() ? obj.username : null;
  const origin = typeof obj.origin === "string" && obj.origin.trim() ? obj.origin : null;

  const attachments = extractAttachmentsFromMessageText(text);
  if (Array.isArray(obj.attachments)) {
    const existingUrls = new Set(attachments.map((a) => a.url));
    for (const att of obj.attachments) {
      if (att && typeof att === "object") {
        const a = att as Record<string, unknown>;
        const url =
          typeof a.url === "string" ? a.url : typeof a.file_url === "string" ? a.file_url : null;
        if (url && !existingUrls.has(url)) {
          existingUrls.add(url);
          const contentType =
            typeof a.content_type === "string"
              ? a.content_type
              : typeof a.mime_type === "string"
                ? a.mime_type
                : null;
          attachments.push({
            id: String(a.id ?? a.attachment_id ?? `att-${attachments.length + 1}`),
            url,
            name: String(a.name ?? a.filename ?? fileNameFromUrl(url)),
            contentType,
            isImage: isLikelyImageUrl(url, contentType),
          });
        }
      }
    }
  }

  return {
    eventId,
    source,
    message: text,
    createdAt,
    username,
    origin,
    attachments,
  };
}

export async function listDevinSessionMessages(
  cfg: DevinClientConfig,
  sessionId: string,
  limit = 100,
): Promise<DevinMessageInfo[]> {
  const { sessionsUrl, version, headers } = resolveDevinBase(cfg);

  if (version === "v3") {
    const res = await fetch(
      `${sessionsUrl}/${encodeURIComponent(sessionId)}/messages?first=${limit}`,
      { method: "GET", headers },
    );
    if (res.ok) {
      const data = (await res.json()) as { items?: unknown[]; messages?: unknown[] } | unknown[];
      const rawList = Array.isArray(data)
        ? data
        : Array.isArray(data.items)
          ? data.items
          : Array.isArray(data.messages)
            ? data.messages
            : [];
      return rawList
        .map((item, idx) => normalizeDevinMessage(item, idx))
        .filter((m): m is DevinMessageInfo => m !== null);
    }
  }

  // Fallback for v1 or if /messages is unavailable: read messages array on session object
  const res = await fetch(`${sessionsUrl}/${encodeURIComponent(sessionId)}`, {
    method: "GET",
    headers,
  });
  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin list messages failed (${detail})`);
  }
  const data = (await res.json()) as { messages?: unknown[] };
  return (Array.isArray(data.messages) ? data.messages : [])
    .map((item, idx) => normalizeDevinMessage(item, idx))
    .filter((m): m is DevinMessageInfo => m !== null);
}

export async function listDevinSessionAttachments(
  cfg: DevinClientConfig,
  sessionId: string,
): Promise<DevinAttachmentInfo[]> {
  const { sessionsUrl, version, headers } = resolveDevinBase(cfg);
  if (version !== "v3") return [];

  try {
    const res = await fetch(`${sessionsUrl}/${encodeURIComponent(sessionId)}/attachments`, {
      method: "GET",
      headers,
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { items?: unknown[]; attachments?: unknown[] } | unknown[];
    const list = Array.isArray(data)
      ? data
      : Array.isArray(data.items)
        ? data.items
        : Array.isArray(data.attachments)
          ? data.attachments
          : [];
    const out: DevinAttachmentInfo[] = [];
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const uuid = typeof obj.uuid === "string" ? obj.uuid : null;
      const rawName =
        typeof obj.name === "string"
          ? obj.name
          : typeof obj.filename === "string"
            ? obj.filename
            : null;
      const url =
        typeof obj.url === "string"
          ? obj.url
          : typeof obj.file_url === "string"
            ? obj.file_url
            : typeof obj.download_url === "string"
              ? obj.download_url
              : uuid && rawName
                ? `https://app.devin.ai/attachments/${encodeURIComponent(uuid)}/${encodeURIComponent(rawName)}`
                : null;
      if (!url) continue;
      const contentType =
        typeof obj.content_type === "string"
          ? obj.content_type
          : typeof obj.mime_type === "string"
            ? obj.mime_type
            : null;
      out.push({
        id: String(obj.id ?? obj.attachment_id ?? uuid ?? `sess-att-${i + 1}`),
        url,
        name: rawName ?? fileNameFromUrl(url),
        contentType,
        isImage: isLikelyImageUrl(url, contentType),
        fileSize:
          typeof obj.file_size === "number"
            ? obj.file_size
            : typeof obj.fileSize === "number"
              ? obj.fileSize
              : null,
        width: typeof obj.width === "number" ? obj.width : null,
        height: typeof obj.height === "number" ? obj.height : null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function uploadDevinAttachment(
  cfg: DevinClientConfig,
  fileBytes: ArrayBuffer,
  fileName: string,
  contentType: string,
): Promise<{ url: string }> {
  const origin = (cfg.baseUrl?.trim() || "https://api.devin.ai").replace(/\/$/, "");
  const orgId = cfg.orgId?.trim() || null;
  const uploadUrl = orgId
    ? `${origin}/v3/organizations/${encodeURIComponent(orgId)}/attachments`
    : `${origin}/v1/attachments`;

  const form = new FormData();
  form.append(
    "file",
    new Blob([fileBytes], { type: contentType || "application/octet-stream" }),
    fileName,
  );

  const res = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      Authorization: normalizeBearer(cfg.apiKey),
    },
    body: form,
  });

  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin attachment upload failed (${detail})`);
  }

  const rawText = (await res.text()).trim();
  if (!rawText) {
    throw new Error("Devin attachment upload returned an empty response.");
  }
  try {
    const parsed = JSON.parse(rawText) as string | { url?: string; file_url?: string };
    if (typeof parsed === "string" && parsed.startsWith("http")) {
      return { url: parsed };
    }
    if (parsed && typeof parsed === "object") {
      const u = parsed.url ?? parsed.file_url;
      if (typeof u === "string" && u.startsWith("http")) return { url: u };
    }
  } catch {
    // Plain URL string response
    if (rawText.startsWith("http")) {
      return { url: rawText.replace(/^"|"$/g, "") };
    }
  }

  throw new Error("Devin attachment upload did not return a valid file URL.");
}

interface DevinMemberRecord {
  user_id?: string;
  id?: string;
  email?: string;
  name?: string;
  full_name?: string;
  display_name?: string;
}

function extractDevinMembers(data: unknown): DevinMemberRecord[] {
  if (Array.isArray(data)) return data as DevinMemberRecord[];
  if (!data || typeof data !== "object") return [];
  const obj = data as { items?: unknown[]; users?: unknown[]; members?: unknown[] };
  if (Array.isArray(obj.items)) return obj.items as DevinMemberRecord[];
  if (Array.isArray(obj.users)) return obj.users as DevinMemberRecord[];
  if (Array.isArray(obj.members)) return obj.members as DevinMemberRecord[];
  return [];
}

function matchMemberByEmailOrName(
  list: DevinMemberRecord[],
  cleanEmail: string,
  cleanName: string,
): string | null {
  if (cleanEmail) {
    const emailMatch = list.find((u) => u.email?.trim().toLowerCase() === cleanEmail);
    if (emailMatch) return emailMatch.user_id ?? emailMatch.id ?? null;
  }
  if (cleanName) {
    const nameMatch = list.find((u) => {
      const candidate = (u.name ?? u.full_name ?? u.display_name ?? "").trim().toLowerCase();
      return Boolean(candidate) && (candidate === cleanName || candidate.includes(cleanName));
    });
    if (nameMatch) return nameMatch.user_id ?? nameMatch.id ?? null;
  }
  return null;
}

export async function lookupDevinUserIdByEmail(
  cfg: DevinClientConfig,
  email: string,
  name?: string | null,
): Promise<string | null> {
  // Personal API keys (apk_user_...) already authenticate natively as that human Devin user.
  if (cfg.apiKey.trim().startsWith("apk_user_")) return null;

  const orgId = cfg.orgId?.trim();
  const cleanEmail = email.trim().toLowerCase();
  const cleanName = (name ?? "").trim().toLowerCase();
  if (!cleanEmail && !cleanName) return null;

  const origin = (cfg.baseUrl?.trim() || "https://api.devin.ai").replace(/\/$/, "");
  const headers = {
    Authorization: normalizeBearer(cfg.apiKey),
    Accept: "application/json",
  };

  // 1. Try targeted email queries on org + enterprise endpoints
  const emailCandidates: string[] = [];
  if (cleanEmail) {
    if (orgId) {
      emailCandidates.push(
        `${origin}/v3/organizations/${encodeURIComponent(orgId)}/members/users?email=${encodeURIComponent(cleanEmail)}&first=10`,
      );
    }
    emailCandidates.push(
      `${origin}/v3/enterprise/members/users?email=${encodeURIComponent(cleanEmail)}&first=10`,
    );
  }

  for (const url of emailCandidates) {
    try {
      const res = await fetch(url, { method: "GET", headers });
      if (!res.ok) continue;
      const list = extractDevinMembers(await res.json());
      const matched = matchMemberByEmailOrName(list, cleanEmail, cleanName);
      if (matched) return matched;
      if (list.length === 1 && list[0]) {
        const only = list[0].user_id ?? list[0].id ?? null;
        if (only) return only;
      }
    } catch {
      // try next candidate
    }
  }

  // 2. Fallback: list org/enterprise members and match by email or full name
  if (cleanName) {
    const listCandidates: string[] = [];
    if (orgId) {
      listCandidates.push(
        `${origin}/v3/organizations/${encodeURIComponent(orgId)}/members/users?first=100`,
      );
    }
    listCandidates.push(`${origin}/v3/enterprise/members/users?first=100`);

    for (const url of listCandidates) {
      try {
        const res = await fetch(url, { method: "GET", headers });
        if (!res.ok) continue;
        const list = extractDevinMembers(await res.json());
        const matched = matchMemberByEmailOrName(list, cleanEmail, cleanName);
        if (matched) return matched;
      } catch {
        // try next candidate
      }
    }
  }

  return null;
}

function inferVideoMimeFromName(raw: string): string | null {
  const clean = raw.split(/[?#]/)[0]?.toLowerCase() ?? "";
  if (clean.endsWith(".mp4") || clean.endsWith(".m4v")) return "video/mp4";
  if (clean.endsWith(".webm")) return "video/webm";
  if (clean.endsWith(".mov")) return "video/quicktime";
  if (clean.endsWith(".ogv") || clean.endsWith(".ogg")) return "video/ogg";
  return null;
}

async function fetchFollowingPresignedRedirect(
  url: string,
  authHeaders: Record<string, string>,
  rangeHeader?: string | null,
): Promise<Response> {
  let currentUrl = url;
  for (let hop = 0; hop < 4; hop++) {
    const parsed = new URL(currentUrl);
    const isDevinHost =
      parsed.hostname === "api.devin.ai" ||
      parsed.hostname === "app.devin.ai" ||
      parsed.hostname.endsWith(".devin.ai");
    const headers: Record<string, string> = isDevinHost ? { ...authHeaders } : {};
    if (rangeHeader) headers.Range = rangeHeader;

    const res = await fetch(currentUrl, {
      method: "GET",
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (location) {
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
    }
    return res;
  }
  return new Response("Too many redirects", { status: 502 });
}

export async function fetchDevinAttachmentProxy(
  cfg: DevinClientConfig,
  targetUrl: string,
  rangeHeader?: string | null,
  sessionId?: string | null,
): Promise<Response> {
  const parsed = new URL(targetUrl);
  const configuredOrigin = new URL(
    (cfg.baseUrl?.trim() || "https://api.devin.ai").replace(/\/$/, ""),
  ).origin;
  const isDevinOrigin =
    parsed.origin === configuredOrigin ||
    parsed.hostname === "api.devin.ai" ||
    parsed.hostname === "app.devin.ai" ||
    parsed.hostname.endsWith(".devin.ai");

  if (!isDevinOrigin) {
    return fetch(parsed.toString(), {
      method: "GET",
      headers: rangeHeader ? { Range: rangeHeader } : undefined,
    });
  }

  const authHeaders = { Authorization: normalizeBearer(cfg.apiKey) };
  const candidates: string[] = [];
  const pushCandidate = (u: string) => {
    if (u && !candidates.includes(u)) candidates.push(u);
  };

  // Map https://app.devin.ai/attachments/{uuid}/{name} (or /attachments/{uuid}) -> authenticated API download URLs first!
  const attMatchWithName = /\/attachments\/([^/]+)\/([^/?#]+)$/.exec(parsed.pathname);
  const attMatchUuidOnly = !attMatchWithName
    ? /\/attachments\/([^/?#]+)$/.exec(parsed.pathname)
    : null;
  const uuid = attMatchWithName?.[1] ?? attMatchUuidOnly?.[1] ?? null;
  const name = attMatchWithName?.[2] ?? null;

  if (uuid) {
    const orgId = cfg.orgId?.trim();
    const cleanSid = sessionId?.trim() || null;
    const sidVariants = cleanSid
      ? Array.from(
          new Set([
            cleanSid,
            cleanSid.startsWith("devin-") ? cleanSid.slice(6) : `devin-${cleanSid}`,
          ]),
        )
      : [];

    if (orgId) {
      const encOrg = encodeURIComponent(orgId);
      if (name) {
        pushCandidate(`${configuredOrigin}/v3/organizations/${encOrg}/attachments/${uuid}/${name}`);
        pushCandidate(
          `${configuredOrigin}/v3beta1/organizations/${encOrg}/attachments/${uuid}/${name}`,
        );
        for (const sid of sidVariants) {
          pushCandidate(
            `${configuredOrigin}/v3/organizations/${encOrg}/sessions/${encodeURIComponent(sid)}/attachments/${uuid}/${name}`,
          );
        }
      }
      pushCandidate(`${configuredOrigin}/v3/organizations/${encOrg}/attachments/${uuid}`);
      pushCandidate(`${configuredOrigin}/v3beta1/organizations/${encOrg}/attachments/${uuid}`);
      for (const sid of sidVariants) {
        pushCandidate(
          `${configuredOrigin}/v3/organizations/${encOrg}/sessions/${encodeURIComponent(sid)}/attachments/${uuid}`,
        );
      }
    }
    if (name) {
      pushCandidate(`${configuredOrigin}/v1/attachments/${uuid}/${name}`);
    }
    pushCandidate(`${configuredOrigin}/v1/attachments/${uuid}`);
  }

  pushCandidate(parsed.toString());

  let lastResponse: Response | null = null;
  for (const candidate of candidates) {
    try {
      const res = await fetchFollowingPresignedRedirect(candidate, authHeaders, rangeHeader);
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      // If a v3 endpoint returns a JSON envelope containing a presigned download_url, follow it
      if (res.ok && ct.includes("application/json")) {
        const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        const presigned =
          typeof json?.download_url === "string"
            ? json.download_url
            : typeof json?.url === "string"
              ? json.url
              : typeof json?.signed_url === "string"
                ? json.signed_url
                : null;
        if (presigned && /^https?:\/\//i.test(presigned)) {
          const binaryRes = await fetchFollowingPresignedRedirect(
            presigned,
            authHeaders,
            rangeHeader,
          );
          const binCt = (binaryRes.headers.get("content-type") ?? "").toLowerCase();
          if ((binaryRes.ok || binaryRes.status === 206) && !binCt.includes("text/html")) {
            return binaryRes;
          }
        }
        lastResponse = res;
        continue;
      }
      // Skip SPA HTML pages returned by app.devin.ai when unauthenticated
      if ((res.ok || res.status === 206) && !ct.includes("text/html")) {
        return res;
      }
      lastResponse = res;
    } catch {
      // Try next candidate URL
    }
  }

  return lastResponse ?? new Response("Attachment unavailable", { status: 404 });
}

// ────────────────────────────────────────────────────────────────────────────
// Devin Playbooks & Automations (Devin v3 Org API + v1 Playbook fallback)
// ────────────────────────────────────────────────────────────────────────────

function normalizeDevinPlaybook(raw: unknown): DevinPlaybookInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const playbookId = String(obj.playbook_id ?? obj.id ?? "").trim();
  if (!playbookId) return null;
  const title =
    typeof obj.title === "string" && obj.title.trim()
      ? obj.title.trim()
      : typeof obj.name === "string" && obj.name.trim()
        ? obj.name.trim()
        : playbookId;
  const body =
    typeof obj.body === "string"
      ? obj.body
      : typeof obj.content === "string"
        ? obj.content
        : typeof obj.prompt === "string"
          ? obj.prompt
          : "";
  const macro = typeof obj.macro === "string" && obj.macro.trim() ? obj.macro.trim() : null;
  const status = typeof obj.status === "string" && obj.status.trim() ? obj.status.trim() : null;
  return {
    playbookId,
    title,
    body,
    macro,
    status,
    createdAt: normalizeTimestamp(obj.created_at),
    updatedAt: normalizeTimestamp(obj.updated_at),
  };
}

export async function listDevinPlaybooks(
  cfg: DevinClientConfig,
  limit = 50,
): Promise<DevinPlaybookListResponse> {
  const { origin, orgBase, version, headers } = resolveDevinOrgBase(cfg);
  const url = orgBase
    ? `${orgBase}/playbooks?first=${limit}`
    : `${origin}/v1/playbooks?limit=${limit}`;

  const res = await fetch(url, { method: "GET", headers });
  if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
    const detail = await readErrorBody(res);
    return {
      available: false,
      version,
      reason: res.status === 410 ? detail : `Devin Playbooks unavailable for this key (${detail}).`,
      items: [],
    };
  }
  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin list playbooks failed (${detail})`);
  }

  const data = (await res.json().catch(() => ({}))) as
    | { items?: unknown[]; playbooks?: unknown[] }
    | unknown[];
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.playbooks)
        ? data.playbooks
        : [];
  const items = list
    .map(normalizeDevinPlaybook)
    .filter((item): item is DevinPlaybookInfo => Boolean(item));
  return { available: true, version, reason: null, items };
}

function normalizeDevinRepository(raw: unknown): DevinRepositoryInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rawFull =
    (typeof obj.repo_full_name === "string" && obj.repo_full_name.trim()) ||
    (typeof obj.full_name === "string" && obj.full_name.trim()) ||
    (typeof obj.repo_path === "string" && obj.repo_path.trim()) ||
    (typeof obj.repo_name === "string" && obj.repo_name.trim()) ||
    (typeof obj.name === "string" && obj.name.trim()) ||
    "";
  const cleaned = rawFull
    .replace(/^https?:\/\/[^/]+\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
  if (!cleaned) return null;

  const parts = cleaned.split("/").filter(Boolean);
  const owner = parts.length >= 2 ? (parts[0] ?? "") : "";
  const name =
    (typeof obj.repo_name === "string" && obj.repo_name.trim()) ||
    (parts.length >= 2 ? parts.slice(1).join("/") || cleaned : cleaned);

  return {
    fullName: cleaned,
    name,
    owner,
    description:
      typeof obj.repo_description === "string" && obj.repo_description.trim()
        ? obj.repo_description.trim()
        : typeof obj.description === "string" && obj.description.trim()
          ? obj.description.trim()
          : null,
    language:
      typeof obj.repo_language === "string" && obj.repo_language.trim()
        ? obj.repo_language.trim()
        : typeof obj.language === "string" && obj.language.trim()
          ? obj.language.trim()
          : null,
    host:
      typeof obj.git_connection_host === "string" && obj.git_connection_host.trim()
        ? obj.git_connection_host.trim()
        : null,
  };
}

export async function listDevinRepositories(
  cfg: DevinClientConfig,
  limit = 100,
): Promise<DevinRepositoryListResponse> {
  const { orgBase, version, headers } = resolveDevinOrgBase(cfg);
  if (!orgBase) {
    return {
      available: false,
      version,
      reason: "Devin v3 Organization API key (cog_...) is required to list Devin org repositories.",
      items: [],
    };
  }

  const collected: DevinRepositoryInfo[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;

  for (let page = 0; page < 2; page++) {
    const params = new URLSearchParams({
      first: String(Math.min(100, Math.max(1, limit))),
      load_indexing_status: "false",
    });
    if (cursor) params.set("after", cursor);

    const res = await fetch(`${orgBase}/repositories?${params.toString()}`, {
      method: "GET",
      headers,
    });
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      if (collected.length > 0) break;
      const detail = await readErrorBody(res);
      return {
        available: false,
        version,
        reason: `Devin repositories endpoint unavailable for this key (${detail}).`,
        items: [],
      };
    }
    if (!res.ok) {
      if (collected.length > 0) break;
      const detail = await readErrorBody(res);
      throw new Error(`Devin list repositories failed (${detail})`);
    }

    const data = (await res.json().catch(() => ({}))) as
      | {
          items?: unknown[];
          repositories?: unknown[];
          has_next_page?: boolean;
          end_cursor?: string | null;
        }
      | unknown[];

    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(data.items)
        ? data.items
        : Array.isArray(data.repositories)
          ? data.repositories
          : [];

    for (const entry of rawList) {
      const normalized = normalizeDevinRepository(entry);
      if (!normalized) continue;
      const key = normalized.fullName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(normalized);
    }

    if (
      !Array.isArray(data) &&
      data.has_next_page &&
      typeof data.end_cursor === "string" &&
      data.end_cursor.trim()
    ) {
      cursor = data.end_cursor.trim();
    } else {
      break;
    }
  }

  return { available: true, version, reason: null, items: collected };
}

export async function createDevinPlaybook(
  cfg: DevinClientConfig,
  req: { title: string; body: string; macro?: string },
): Promise<DevinPlaybookInfo> {
  const { origin, orgBase, headers } = resolveDevinOrgBase(cfg);
  const url = orgBase ? `${orgBase}/playbooks` : `${origin}/v1/playbooks`;
  const payload: Record<string, unknown> = {
    title: req.title.trim(),
    body: req.body.trim(),
  };
  if (req.macro?.trim()) {
    payload.macro = req.macro.trim();
  }

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin create playbook failed (${detail})`);
  }
  const data = (await res.json().catch(() => ({}))) as unknown;
  const parsed = normalizeDevinPlaybook(data);
  if (!parsed) {
    throw new Error("Devin API did not return a valid playbook.");
  }
  return parsed;
}

function collectConditionRepos(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectConditionRepos(item, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (typeof obj.field === "string" && obj.field.toLowerCase().includes("repository")) {
    if (typeof obj.value === "string" && obj.value.includes("/")) {
      out.add(obj.value.trim());
    } else if (Array.isArray(obj.value)) {
      for (const v of obj.value) {
        if (typeof v === "string" && v.includes("/")) out.add(v.trim());
      }
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") collectConditionRepos(val, out);
  }
}

function classifyAutomationTrigger(raw: Record<string, unknown>): {
  triggerType: DevinAutomationTriggerKind;
  triggerSummary: string;
} {
  const triggerList = Array.isArray(raw.triggers)
    ? raw.triggers.filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
    : [];
  const triggerObj =
    raw.trigger && typeof raw.trigger === "object"
      ? (raw.trigger as Record<string, unknown>)
      : (triggerList[0] ?? null);
  const rawType = String(
    triggerObj?.event_type ??
      triggerObj?.type ??
      raw.trigger_type ??
      raw.event_type ??
      raw.kind ??
      "",
  ).toLowerCase();

  if (
    rawType.includes("schedule") ||
    rawType.includes("cron") ||
    raw.cron ||
    triggerObj?.cron ||
    triggerObj?.cron_expression
  ) {
    const cron = String(
      triggerObj?.cron ?? triggerObj?.cron_expression ?? raw.cron ?? raw.schedule ?? "",
    ).trim();
    const tz = String(triggerObj?.timezone ?? raw.timezone ?? "").trim();
    return {
      triggerType: "schedule",
      triggerSummary: cron ? `Schedule (${cron}${tz ? ` · ${tz}` : ""})` : "Scheduled trigger",
    };
  }
  if (rawType.includes("github") || rawType.includes("pr") || rawType.includes("pull_request")) {
    return {
      triggerType: "github",
      triggerSummary: rawType ? `GitHub (${rawType.replace(/^github:/, "")})` : "GitHub event",
    };
  }
  if (rawType.includes("slack") || rawType.includes("teams")) {
    return {
      triggerType: "slack",
      triggerSummary: rawType.includes("teams") ? "MS Teams mention" : "Slack event trigger",
    };
  }
  if (rawType.includes("linear")) {
    return { triggerType: "linear", triggerSummary: "Linear issue trigger" };
  }
  if (rawType.includes("webhook") || rawType.includes("http")) {
    return { triggerType: "webhook", triggerSummary: "Custom webhook trigger" };
  }
  return {
    triggerType: "other",
    triggerSummary: rawType ? rawType.replace(/_/g, " ") : "Event trigger",
  };
}

function normalizeDevinAutomation(raw: unknown): DevinAutomationInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = String(obj.automation_id ?? obj.id ?? "").trim();
  if (!id) return null;
  const name =
    typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim()
      : typeof obj.title === "string" && obj.title.trim()
        ? obj.title.trim()
        : `Automation ${id.slice(0, 8)}`;
  const description =
    typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : null;
  const enabled =
    typeof obj.enabled === "boolean"
      ? obj.enabled
      : typeof obj.is_enabled === "boolean"
        ? obj.is_enabled
        : String(obj.status ?? "active").toLowerCase() !== "disabled";

  const { triggerType, triggerSummary } = classifyAutomationTrigger(obj);
  const actionsList = Array.isArray(obj.actions)
    ? obj.actions.filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
    : [];
  const actionObj =
    obj.action && typeof obj.action === "object"
      ? (obj.action as Record<string, unknown>)
      : (actionsList[0] ?? null);
  const actionSessionObj =
    actionObj?.session && typeof actionObj.session === "object"
      ? (actionObj.session as Record<string, unknown>)
      : null;

  const playbookId =
    typeof obj.playbook_id === "string" && obj.playbook_id.trim()
      ? obj.playbook_id.trim()
      : typeof actionObj?.playbook_id === "string" && actionObj.playbook_id.trim()
        ? actionObj.playbook_id.trim()
        : typeof actionSessionObj?.playbook_id === "string" && actionSessionObj.playbook_id.trim()
          ? actionSessionObj.playbook_id.trim()
          : null;
  const prompt =
    typeof obj.prompt === "string" && obj.prompt.trim()
      ? obj.prompt.trim()
      : typeof actionObj?.prompt === "string" && actionObj.prompt.trim()
        ? actionObj.prompt.trim()
        : null;

  const repoSet = new Set<string>();
  const rawRepos = [
    ...(Array.isArray(obj.repos) ? obj.repos : []),
    ...(Array.isArray(actionObj?.repos) ? actionObj.repos : []),
    ...(Array.isArray(actionSessionObj?.repos) ? actionSessionObj.repos : []),
  ];
  for (const r of rawRepos) {
    if (typeof r === "string" && r.trim().length > 0) repoSet.add(r.trim());
  }
  if (repoSet.size === 0 && Array.isArray(obj.triggers)) {
    collectConditionRepos(obj.triggers, repoSet);
  }
  const repos = Array.from(repoSet);

  const lastInv =
    obj.last_invocation && typeof obj.last_invocation === "object"
      ? (obj.last_invocation as Record<string, unknown>)
      : null;

  return {
    id,
    name,
    description,
    enabled,
    triggerType,
    triggerSummary,
    playbookId,
    prompt,
    repos,
    createdAt: normalizeTimestamp(obj.created_at),
    updatedAt: normalizeTimestamp(obj.updated_at),
    lastRunAt: normalizeTimestamp(obj.last_run_at ?? obj.last_triggered_at ?? lastInv?.fired_at),
  };
}

export async function listDevinAutomations(
  cfg: DevinClientConfig,
  limit = 50,
): Promise<DevinAutomationListResponse> {
  const { orgBase, version, headers } = resolveDevinOrgBase(cfg);
  if (!orgBase) {
    return {
      available: false,
      version,
      reason:
        "Devin Automations require a Devin v3 Organization API key (cog_...) with an Organization ID.",
      items: [],
    };
  }

  const res = await fetch(`${orgBase}/automations?first=${limit}`, { method: "GET", headers });
  if (res.status === 401 || res.status === 403 || res.status === 404) {
    const detail = await readErrorBody(res);
    return {
      available: false,
      version,
      reason: `Devin Automations are not accessible with this API key (${detail}). Use a v3 service user with Automations permissions, or use TrackerDo Schedules below.`,
      items: [],
    };
  }
  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin list automations failed (${detail})`);
  }

  const data = (await res.json().catch(() => ({}))) as
    | { items?: unknown[]; automations?: unknown[] }
    | unknown[];
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.automations)
        ? data.automations
        : [];
  const items = list
    .map(normalizeDevinAutomation)
    .filter((item): item is DevinAutomationInfo => Boolean(item));
  return { available: true, version, reason: null, items };
}

export async function createDevinAutomation(
  cfg: DevinClientConfig,
  req: CreateDevinAutomationRequest,
): Promise<DevinAutomationInfo> {
  const { orgBase, headers } = resolveDevinOrgBase(cfg);
  if (!orgBase) {
    throw new Error(
      "Devin Automations require a Devin v3 Organization API key (cog_...) with Organization ID.",
    );
  }

  const trigger: Record<string, unknown> =
    req.triggerType === "schedule"
      ? {
          type: "schedule",
          cron: req.cronExpression?.trim() || "0 9 * * 1-5",
          timezone: req.timezone?.trim() || "UTC",
        }
      : { type: req.triggerType };

  const payload: Record<string, unknown> = {
    name: req.name.trim(),
    enabled: req.enabled ?? true,
    trigger,
    prompt: req.prompt.trim(),
  };
  if (req.description?.trim()) payload.description = req.description.trim();
  if (req.playbookId?.trim()) payload.playbook_id = req.playbookId.trim();
  if (req.repos && req.repos.length > 0) payload.repos = req.repos;

  const res = await fetch(`${orgBase}/automations`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin create automation failed (${detail})`);
  }
  const data = (await res.json().catch(() => ({}))) as unknown;
  const parsed = normalizeDevinAutomation(data);
  if (!parsed) {
    throw new Error("Devin API did not return a valid automation.");
  }
  return parsed;
}

export async function updateDevinAutomation(
  cfg: DevinClientConfig,
  automationId: string,
  req: UpdateDevinAutomationRequest,
): Promise<DevinAutomationInfo> {
  const { orgBase, headers } = resolveDevinOrgBase(cfg);
  if (!orgBase) {
    throw new Error("Devin Automations require a Devin v3 Organization API key.");
  }
  const payload: Record<string, unknown> = {};
  if (req.name !== undefined) payload.name = req.name.trim();
  if (req.description !== undefined) payload.description = req.description.trim();
  if (req.prompt !== undefined) payload.prompt = req.prompt.trim();
  if (typeof req.enabled === "boolean") payload.enabled = req.enabled;

  const res = await fetch(`${orgBase}/automations/${encodeURIComponent(automationId)}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin update automation failed (${detail})`);
  }
  const data = (await res.json().catch(() => ({}))) as unknown;
  const parsed = normalizeDevinAutomation(data);
  if (!parsed) {
    throw new Error("Devin API did not return a valid automation.");
  }
  return parsed;
}

export async function deleteDevinAutomation(
  cfg: DevinClientConfig,
  automationId: string,
): Promise<{ ok: true }> {
  const { orgBase, headers } = resolveDevinOrgBase(cfg);
  if (!orgBase) {
    throw new Error("Devin Automations require a Devin v3 Organization API key.");
  }
  const res = await fetch(`${orgBase}/automations/${encodeURIComponent(automationId)}`, {
    method: "DELETE",
    headers,
  });
  if (!res.ok && res.status !== 404) {
    const detail = await readErrorBody(res);
    throw new Error(`Devin delete automation failed (${detail})`);
  }
  return { ok: true };
}

// ────────────────────────────────────────────────────────────────────────────
// Devin Bots (Holiday Bot, Outcome Bots, Parent/Child Orchestrators)
// ────────────────────────────────────────────────────────────────────────────

export function parseDevinBotReference(
  rawUrlOrId: string | null | undefined,
): ParsedDevinBotReference {
  const input = (rawUrlOrId ?? "").trim();
  if (!input) {
    return { externalBotId: null, botSessionId: null, botUrl: null, suggestedMode: null };
  }

  // Full URL forms: https://app.devin.ai/bots/<id> or https://app.devin.ai/sessions/<id>
  if (/^https?:\/\//i.test(input)) {
    try {
      const parsed = new URL(input);
      const botChatMatch = parsed.pathname.match(/\/bots\/chats\/([^/?#]+)/i);
      if (botChatMatch?.[1]) {
        const externalBotId = decodeURIComponent(botChatMatch[1]).trim();
        const childParam = parsed.searchParams.get("child")?.trim() || null;
        return {
          externalBotId,
          botSessionId: childParam,
          botUrl: input,
          suggestedMode: "devin_v3_bot_api",
        };
      }
      const botMatch = parsed.pathname.match(/\/bots\/([^/?#]+)/i);
      if (botMatch?.[1]) {
        const externalBotId = decodeURIComponent(botMatch[1]).trim();
        return {
          externalBotId,
          botSessionId: null,
          botUrl: input,
          suggestedMode: "devin_v3_bot_api",
        };
      }
      const sessionMatch = parsed.pathname.match(/\/sessions\/([^/?#]+)/i);
      if (sessionMatch?.[1]) {
        const rawSid = decodeURIComponent(sessionMatch[1]).trim();
        const botSessionId = rawSid.startsWith("devin-") ? rawSid : `devin-${rawSid}`;
        return {
          externalBotId: null,
          botSessionId,
          botUrl: input,
          suggestedMode: "devin_v3_session",
        };
      }
      return {
        externalBotId: null,
        botSessionId: null,
        botUrl: input,
        suggestedMode: "webhook",
      };
    } catch {
      // Fall through to raw ID parsing
    }
  }

  if (/^bot[-_]/i.test(input)) {
    return {
      externalBotId: input,
      botSessionId: null,
      botUrl: `https://app.devin.ai/bots/${encodeURIComponent(input)}`,
      suggestedMode: "devin_v3_bot_api",
    };
  }

  if (/^devin-/i.test(input) || /^[a-f0-9]{16,64}$/i.test(input)) {
    const botSessionId = input.startsWith("devin-") ? input : `devin-${input}`;
    return {
      externalBotId: null,
      botSessionId,
      botUrl: `https://app.devin.ai/sessions/${encodeURIComponent(botSessionId.replace(/^devin-/, ""))}`,
      suggestedMode: "devin_v3_session",
    };
  }

  return {
    externalBotId: input,
    botSessionId: null,
    botUrl: null,
    suggestedMode: null,
  };
}

export async function probeDevinBotsCapability(
  cfg: DevinClientConfig,
): Promise<DevinBotCapabilityResult> {
  const { orgBase, version, headers } = resolveDevinOrgBase(cfg);
  if (!orgBase) {
    return {
      available: false,
      version,
      reason: "Native Devin Bots API requires a Devin v3 Organization key (orgId).",
    };
  }
  try {
    const res = await fetch(`${orgBase}/bots?first=1`, {
      method: "GET",
      headers,
    });
    if (res.status === 404 || res.status === 403 || res.status === 405 || res.status === 501) {
      return {
        available: false,
        version,
        reason: `Native /bots endpoint unavailable on this account (HTTP ${res.status}); using v3 parent/child sessions.`,
      };
    }
    if (!res.ok) {
      const detail = await readErrorBody(res);
      return {
        available: false,
        version,
        reason: detail,
      };
    }
    return { available: true, version, reason: null };
  } catch (err) {
    return {
      available: false,
      version,
      reason: err instanceof Error ? err.message : "Failed to probe Devin Bots capability",
    };
  }
}

export async function discoverRemoteDevinBots(cfg: DevinClientConfig): Promise<{
  nativeBotsAvailable: boolean;
  version: "v3" | "v1";
  reason: string | null;
  items: RemoteDevinBotCandidate[];
}> {
  const { orgBase, version, headers } = resolveDevinOrgBase(cfg);
  const candidates: RemoteDevinBotCandidate[] = [];
  const seenKeys = new Set<string>();
  let nativeBotsAvailable = false;
  let reason: string | null = null;

  if (orgBase) {
    try {
      const botRes = await fetch(`${orgBase}/bots?first=30`, {
        method: "GET",
        headers,
      });
      if (botRes.ok) {
        nativeBotsAvailable = true;
        const data = (await botRes.json().catch(() => ({}))) as {
          items?: unknown[];
          bots?: unknown[];
        };
        const rawBots = Array.isArray(data.items)
          ? data.items
          : Array.isArray(data.bots)
            ? data.bots
            : Array.isArray(data)
              ? data
              : [];
        for (const item of rawBots) {
          if (!item || typeof item !== "object") continue;
          const obj = item as Record<string, unknown>;
          const extId = String(obj.bot_id ?? obj.id ?? "").trim();
          const sessionId =
            typeof obj.session_id === "string" && obj.session_id.trim()
              ? obj.session_id.trim()
              : typeof obj.root_session_id === "string" && obj.root_session_id.trim()
                ? obj.root_session_id.trim()
                : null;
          if (!extId && !sessionId) continue;
          const name = String(obj.name ?? obj.title ?? extId ?? "Devin Bot").trim();
          const lowerName = name.toLowerCase();
          const tags = Array.isArray(obj.tags)
            ? obj.tags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
            : [];
          const isHoliday =
            lowerName.includes("holiday") || tags.some((t) => t.toLowerCase().includes("holiday"));
          const key = `bot:${extId || sessionId}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          candidates.push({
            externalBotId: extId || null,
            botSessionId: sessionId,
            botUrl:
              typeof obj.url === "string" && obj.url.trim()
                ? obj.url.trim()
                : extId
                  ? `https://app.devin.ai/bots/${encodeURIComponent(extId)}`
                  : null,
            name,
            kind: isHoliday ? "holiday_bot" : "outcome_bot",
            connectionMode: "devin_v3_bot_api",
            status: String(obj.status ?? "active").toLowerCase(),
            childCount: Array.isArray(obj.child_session_ids) ? obj.child_session_ids.length : 0,
            tags,
            updatedAt: normalizeTimestamp(obj.updated_at),
          });
        }
      } else if (botRes.status === 404 || botRes.status === 403) {
        reason = `Native /bots endpoint unavailable (HTTP ${botRes.status}); showing parent/orchestrator sessions.`;
      }
    } catch {
      // Fall back to session discovery
    }
  }

  // Also infer Bot orchestrators from org sessions (sessions with children or bot/holiday tags)
  try {
    const sessions = await listDevinSessions(cfg, 40);
    for (const s of sessions) {
      const tags = s.tags ?? [];
      const titleLower = (s.title ?? "").toLowerCase();
      const childCount = s.childSessionIds?.length ?? 0;
      const hasBotSignal =
        childCount > 0 ||
        Boolean(s.botId) ||
        tags.some((t) => /bot|holiday|orchestrator/i.test(t)) ||
        titleLower.includes("holiday bot") ||
        titleLower.includes("bot:");
      if (!hasBotSignal) continue;

      const key = `session:${s.sessionId}`;
      if (seenKeys.has(key)) continue;
      if (s.botId && seenKeys.has(`bot:${s.botId}`)) continue;
      seenKeys.add(key);

      const isHoliday =
        titleLower.includes("holiday") || tags.some((t) => t.toLowerCase().includes("holiday"));
      candidates.push({
        externalBotId: s.botId ?? null,
        botSessionId: s.sessionId,
        botUrl: s.url,
        name: s.title || `Devin Bot (${s.sessionId.slice(0, 10)})`,
        kind: isHoliday ? "holiday_bot" : "outcome_bot",
        connectionMode: "devin_v3_session",
        status: s.status,
        childCount,
        tags,
        updatedAt: s.updatedAt ?? s.createdAt ?? null,
      });
    }
  } catch (err) {
    if (!reason) {
      reason = err instanceof Error ? err.message : "Failed to list Devin sessions";
    }
  }

  return {
    nativeBotsAvailable,
    version,
    reason,
    items: candidates,
  };
}

export function validateSafeWebhookUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid webhook URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Bot webhook URLs must use HTTPS.");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::" ||
    (host.includes(":") &&
      (host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd"))) ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
  ) {
    throw new Error("Bot webhook URLs cannot target private, loopback, or link-local hosts.");
  }
  return parsed;
}

export function deriveCandidateDevinSessionIds(
  botSessionId?: string | null,
  externalBotId?: string | null,
  preferRawV3 = false,
): string[] {
  const candidates: string[] = [];
  const push = (val: string | null | undefined) => {
    const clean = val?.trim();
    if (clean && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };
  const sid = botSessionId?.trim();
  if (sid) {
    if (preferRawV3 && sid.startsWith("devin-")) {
      push(sid.slice("devin-".length));
      push(sid);
    } else {
      push(sid);
    }
  }
  const ext = externalBotId?.trim();
  if (ext) {
    if (ext.startsWith("devin-")) {
      if (preferRawV3) {
        push(ext.slice("devin-".length));
        push(ext);
      } else {
        push(ext);
        push(ext.slice("devin-".length));
      }
    } else if (/^[a-f0-9]{16,64}$/i.test(ext)) {
      if (preferRawV3) {
        push(ext);
        push(`devin-${ext}`);
      } else {
        push(`devin-${ext}`);
        push(ext);
      }
    } else {
      push(ext);
    }
  }
  return candidates;
}

export interface ResolvedRemoteDevinBot {
  found: boolean;
  transport: "devin_v3_bot_api" | "devin_v3_session" | null;
  resolvedSessionId: string | null;
  parent: DevinSessionResponse | null;
  childSessionIds: string[];
  attempts: string[];
}

export async function resolveRemoteDevinBot(
  cfg: DevinClientConfig,
  ref: { parentSessionId?: string | null; externalBotId?: string | null },
): Promise<ResolvedRemoteDevinBot> {
  const { orgBase, headers } = resolveDevinOrgBase(cfg);
  const attempts: string[] = [];
  const externalBotId = ref.externalBotId?.trim() || null;
  const parentSessionId = ref.parentSessionId?.trim() || null;

  // 1. Try native v3 Bots endpoint if externalBotId and v3 orgBase are available
  if (externalBotId && orgBase) {
    try {
      const res = await fetch(`${orgBase}/bots/${encodeURIComponent(externalBotId)}`, {
        method: "GET",
        headers,
      });
      if (res.ok) {
        const raw = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const rootSid =
          typeof raw.session_id === "string" && raw.session_id.trim()
            ? raw.session_id.trim()
            : typeof raw.root_session_id === "string" && raw.root_session_id.trim()
              ? raw.root_session_id.trim()
              : null;
        const childSessionIds = Array.isArray(raw.child_session_ids)
          ? raw.child_session_ids.filter(
              (id): id is string => typeof id === "string" && Boolean(id.trim()),
            )
          : [];
        const normalized = normalizeDevinSession({
          ...raw,
          session_id: rootSid ?? externalBotId,
          title: raw.name ?? raw.title,
          url:
            typeof raw.url === "string" && raw.url.trim()
              ? raw.url.trim()
              : `https://app.devin.ai/bots/${encodeURIComponent(externalBotId)}`,
        });
        return {
          found: true,
          transport: "devin_v3_bot_api",
          resolvedSessionId: rootSid,
          parent: normalized,
          childSessionIds,
          attempts,
        };
      }
      attempts.push(`GET /bots/${externalBotId} -> HTTP ${res.status}`);
    } catch (err) {
      attempts.push(
        `GET /bots/${externalBotId} -> ${err instanceof Error ? err.message : "network error"}`,
      );
    }
  }

  // 2. Try Devin Sessions API across derived session ID candidates (prefix-free hex first in v3)
  const candidates = deriveCandidateDevinSessionIds(
    parentSessionId,
    externalBotId,
    Boolean(orgBase),
  );
  for (const cid of candidates) {
    try {
      const session = await getDevinSession(cfg, cid);
      return {
        found: true,
        transport: "devin_v3_session",
        resolvedSessionId: session.sessionId || cid,
        parent: session,
        childSessionIds: session.childSessionIds ?? [],
        attempts,
      };
    } catch (err) {
      attempts.push(
        `GET /sessions/${cid} -> ${err instanceof Error ? err.message : "lookup failed"}`,
      );
    }
  }

  return {
    found: false,
    transport: null,
    resolvedSessionId: null,
    parent: null,
    childSessionIds: [],
    attempts,
  };
}

export async function listDevinBotMessages(
  cfg: DevinClientConfig,
  bot: { externalBotId?: string | null; botSessionId?: string | null },
  limit = 100,
): Promise<{
  messages: DevinMessageInfo[];
  attachments: DevinAttachmentInfo[];
  resolvedSessionId: string | null;
}> {
  const { orgBase, headers } = resolveDevinOrgBase(cfg);
  const externalBotId = bot.externalBotId?.trim() || null;

  if (externalBotId && orgBase) {
    try {
      const res = await fetch(
        `${orgBase}/bots/${encodeURIComponent(externalBotId)}/messages?first=${limit}`,
        { method: "GET", headers },
      );
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as
          | { items?: unknown[]; messages?: unknown[] }
          | unknown[];
        const rawList = Array.isArray(data)
          ? data
          : Array.isArray(data.items)
            ? data.items
            : Array.isArray(data.messages)
              ? data.messages
              : [];
        const messages = rawList
          .map((item, idx) => normalizeDevinMessage(item, idx))
          .filter((m): m is DevinMessageInfo => m !== null);
        const attachments: DevinAttachmentInfo[] = [];
        for (const m of messages) {
          attachments.push(...m.attachments);
        }
        return { messages, attachments, resolvedSessionId: bot.botSessionId?.trim() || null };
      }
    } catch {
      // Fall through to session messages
    }
  }

  const candidates = deriveCandidateDevinSessionIds(
    bot.botSessionId,
    externalBotId,
    Boolean(orgBase),
  );
  for (const cid of candidates) {
    try {
      const [messages, attachments] = await Promise.all([
        listDevinSessionMessages(cfg, cid, limit),
        listDevinSessionAttachments(cfg, cid).catch(() => []),
      ]);
      return { messages, attachments, resolvedSessionId: cid };
    } catch {
      // Try next candidate
    }
  }

  return { messages: [], attachments: [], resolvedSessionId: null };
}

export interface FetchDevinBotChildrenRef {
  parentSessionId?: string | null;
  externalBotId?: string | null;
  botRecordId?: string | null;
  botName?: string | null;
  botKind?: DevinBotKind | null;
  ownerDevinUserId?: string | null;
  ownedSessionIds?: ReadonlySet<string>;
  routeTags?: readonly string[];
  defaultRepos?: readonly string[];
  includeAllOrgSessions?: boolean;
}

export async function fetchDevinBotChildren(
  cfg: DevinClientConfig,
  parentOrBotRef: string | FetchDevinBotChildrenRef,
  limit = 20,
): Promise<{
  parent: DevinSessionResponse | null;
  children: DevinSessionResponse[];
  resolvedSessionId: string | null;
  resolvedTransport: "devin_v3_bot_api" | "devin_v3_session" | null;
  foundRemote: boolean;
  hybridMode: boolean;
  diagnostic: string | null;
}> {
  const safeLimit = Math.max(1, Math.min(limit, 30));
  const ref: FetchDevinBotChildrenRef =
    typeof parentOrBotRef === "string"
      ? { parentSessionId: parentOrBotRef.trim() || null }
      : parentOrBotRef;
  const parentSessionId = ref.parentSessionId?.trim() || null;
  const externalBotId = ref.externalBotId?.trim() || null;
  const botRecordId = ref.botRecordId?.trim() || null;
  const botNameLower = (ref.botName ?? "").trim().toLowerCase();
  const routeTagsLower = (ref.routeTags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  const defaultReposLower = (ref.defaultRepos ?? [])
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  const isV3 = Boolean(cfg.orgId?.trim());

  const resolved = await resolveRemoteDevinBot(cfg, { parentSessionId, externalBotId });
  let parent = resolved.parent;
  let resolvedSessionId = resolved.resolvedSessionId;
  let foundRemote = resolved.found;
  const resolvedTransport = resolved.transport;

  const childMap = new Map<string, DevinSessionResponse>();
  const childIds = resolved.childSessionIds.slice(0, safeLimit);

  // Fetch explicit child_session_ids in small bounded batches to respect Worker subrequest limits
  const batchSize = 5;
  for (let i = 0; i < childIds.length; i += batchSize) {
    const chunk = childIds.slice(i, i + batchSize);
    const results = await Promise.allSettled(chunk.map((cid) => getDevinSession(cfg, cid)));
    for (const r of results) {
      if (r.status === "fulfilled" && r.value.sessionId) {
        childMap.set(r.value.sessionId, r.value);
      }
    }
  }

  // Scan recent org sessions for parent/bot/tag/bot_name/superdevin_name/repo matches
  const candidateIds = new Set(
    deriveCandidateDevinSessionIds(resolvedSessionId ?? parentSessionId, externalBotId, isV3),
  );
  let listErr: unknown = null;
  let recentSessions: DevinSessionResponse[] = [];
  try {
    recentSessions = await listDevinSessions(cfg, 60);

    // Determine current TrackerDo user's Devin user_id so teammates' org sessions never leak in.
    // Falls back to inferring user_id from sessions already created by this user in TrackerDo.
    let resolvedOwnerDevinUserId = ref.ownerDevinUserId?.trim() || null;
    const normalizedOwnedIds = new Set<string>();
    if (ref.ownedSessionIds) {
      for (const id of ref.ownedSessionIds) {
        normalizedOwnedIds.add(id);
        normalizedOwnedIds.add(id.replace(/^devin-/, ""));
      }
    }
    if (!resolvedOwnerDevinUserId && normalizedOwnedIds.size > 0) {
      for (const s of recentSessions) {
        const cleanSid = s.sessionId.replace(/^devin-/, "");
        if (
          (normalizedOwnedIds.has(s.sessionId) || normalizedOwnedIds.has(cleanSid)) &&
          s.userId &&
          !s.serviceUserId &&
          !s.userId.startsWith("service-user-")
        ) {
          resolvedOwnerDevinUserId = s.userId;
          break;
        }
      }
    }

    const belongsToOtherHumanUser = (s: DevinSessionResponse): boolean => {
      if (!resolvedOwnerDevinUserId) return false;
      if (!s.userId) return false;
      if (s.userId === resolvedOwnerDevinUserId) return false;
      // Treat different human user_ids (and unrelated org-wide service users) as non-owned
      return true;
    };

    for (const s of recentSessions) {
      const cleanSid = s.sessionId.replace(/^devin-/, "");
      const isDirectMatch =
        candidateIds.has(s.sessionId) ||
        candidateIds.has(cleanSid) ||
        Boolean(externalBotId && s.url?.includes(externalBotId));
      if (isDirectMatch) {
        if (!parent) {
          parent = s;
          resolvedSessionId = s.sessionId;
          foundRemote = true;
        }
        continue;
      }

      const cleanParent = s.parentSessionId?.replace(/^devin-/, "") ?? null;
      const matchesParent = Boolean(
        s.parentSessionId &&
          (candidateIds.has(s.parentSessionId) || (cleanParent && candidateIds.has(cleanParent))),
      );
      const matchesBotId = Boolean(externalBotId && s.botId && s.botId === externalBotId);

      const sessionTagsLower = (s.tags ?? []).map((t) => t.trim().toLowerCase());
      const matchesTrackedBotTag = Boolean(
        (botRecordId && sessionTagsLower.includes(`bot:${botRecordId.toLowerCase()}`)) ||
          (externalBotId && sessionTagsLower.includes(`bot-ext:${externalBotId.toLowerCase()}`)),
      );
      const matchesRouteTag =
        routeTagsLower.length > 0 && routeTagsLower.some((tag) => sessionTagsLower.includes(tag));

      const sessionBotNames = [s.botName, s.superdevinName]
        .filter((v): v is string => Boolean(v?.trim()))
        .map((v) => v.trim().toLowerCase());
      const matchesBotName =
        sessionBotNames.length > 0 &&
        ((botNameLower &&
          sessionBotNames.some(
            (n) => n === botNameLower || n.includes(botNameLower) || botNameLower.includes(n),
          )) ||
          (ref.botKind === "holiday_bot" && sessionBotNames.some((n) => n.includes("holiday"))));

      const titleLower = (s.title ?? "").toLowerCase();
      const matchesRepo =
        defaultReposLower.length > 0 &&
        defaultReposLower.some(
          (repo) =>
            titleLower.includes(repo) ||
            s.pullRequests.some((pr) => pr.prUrl.toLowerCase().includes(`/${repo}/`)),
        );

      const isExplicitBotChild = matchesParent || matchesBotId || matchesTrackedBotTag;
      if (!isExplicitBotChild && belongsToOtherHumanUser(s)) {
        continue;
      }

      if (
        (isExplicitBotChild || matchesRouteTag || matchesBotName || matchesRepo) &&
        !childMap.has(s.sessionId)
      ) {
        childMap.set(s.sessionId, s);
        foundRemote = true;
      }
    }
  } catch (err) {
    listErr = err;
  }

  // If the Devin API key itself failed on listDevinSessions AND direct lookup failed, fail loudly.
  if (listErr && !foundRemote && childMap.size === 0) {
    throw listErr instanceof Error ? listErr : new Error(String(listErr));
  }

  // When Cognition's public REST API doesn't expose /bots/{id} (404) or /sessions/{botId} (403/404),
  // but listDevinSessions succeeded (200 OK), operate cleanly in Hybrid Bot mode instead of erroring.
  const isBotUrlWithoutRestEndpoint = Boolean(externalBotId && !parentSessionId && !listErr);
  const diagnostic = resolved.attempts.length > 0 ? resolved.attempts.slice(0, 3).join("; ") : null;

  if (!foundRemote && childMap.size === 0 && parentSessionId && !isBotUrlWithoutRestEndpoint) {
    throw new Error(
      `Could not find Devin session "${parentSessionId}" via the selected Devin API key (${diagnostic ?? "not found"}). Verify you selected the right Devin account/org.`,
    );
  }

  return {
    parent,
    children: Array.from(childMap.values()).slice(0, safeLimit),
    resolvedSessionId,
    resolvedTransport,
    foundRemote: foundRemote || isBotUrlWithoutRestEndpoint,
    hybridMode: isBotUrlWithoutRestEndpoint && !resolved.found,
    diagnostic,
  };
}

export async function dispatchMessageToDevinBot(
  cfg: DevinClientConfig | null,
  bot: {
    id?: string;
    connectionMode: DevinBotConnectionMode;
    externalBotId?: string | null;
    botSessionId?: string | null;
    webhookUrl?: string | null;
    slackHandle?: string | null;
    slackChannelId?: string | null;
    defaultRepos?: readonly string[];
    outcomeGoal?: string | null;
    name: string;
  },
  payload: DevinBotDispatchPayload,
  slackSender?: (
    channelId: string,
    text: string,
  ) => Promise<{ ok: boolean; ts?: string; error?: string }>,
): Promise<DevinBotDispatchResult> {
  const targetChildId = payload.targetChildSessionId?.trim() || null;

  // If targeting a specific child session directly, always dispatch via Devin session API
  if (targetChildId) {
    if (!cfg) {
      throw new Error(
        "Bot Devin integration credentials are required to reply to a child session.",
      );
    }
    await sendDevinMessage(cfg, targetChildId, payload.message, {
      messageAsUserId: payload.messageAsUserId,
      attachmentUrls: payload.attachmentUrls,
    });
    return {
      ok: true,
      mode: "devin_v3_session",
      externalMessageId: targetChildId,
      detail: `Sent reply to child session ${targetChildId}`,
    };
  }

  if (bot.connectionMode === "webhook") {
    const webhookUrl = bot.webhookUrl?.trim();
    if (!webhookUrl) {
      throw new Error(`Bot "${bot.name}" is in webhook mode but has no webhook URL configured.`);
    }
    const safeUrl = validateSafeWebhookUrl(webhookUrl);
    const res = await fetch(safeUrl.toString(), {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        botName: bot.name,
        message: payload.message,
        attachmentUrls: payload.attachmentUrls ?? [],
        metadata: payload.metadata ?? {},
        sentAt: new Date().toISOString(),
      }),
    });
    if (!res.ok) {
      throw new Error(`Bot webhook dispatch failed (HTTP ${res.status})`);
    }
    return {
      ok: true,
      mode: "webhook",
      externalMessageId: null,
      detail: `Dispatched webhook payload to ${bot.name}`,
    };
  }

  if (bot.connectionMode === "slack_bridge") {
    const channelId = bot.slackChannelId?.trim();
    if (!channelId || !slackSender) {
      throw new Error(
        `Bot "${bot.name}" is in Slack Bridge mode; configure a Slack channel and connect Slack to this board.`,
      );
    }
    const handle = bot.slackHandle?.trim();
    const formatted = handle
      ? `${handle.startsWith("@") ? handle : `@${handle}`} ${payload.message}`
      : payload.message;
    const result = await slackSender(channelId, formatted);
    if (!result.ok) {
      throw new Error(`Slack bridge dispatch failed (${result.error ?? "unknown error"})`);
    }
    return {
      ok: true,
      mode: "slack_bridge",
      externalMessageId: result.ts ?? null,
      detail: `Dispatched to ${handle || bot.name} in Slack channel ${channelId}`,
    };
  }

  if (!cfg) {
    throw new Error(
      `Bot "${bot.name}" has no active Devin account credentials bound. Reconnect its Devin integration to send messages.`,
    );
  }

  const attempts: string[] = [];
  const externalBotId = bot.externalBotId?.trim() || null;

  // 1. Try native v3 Bots messages endpoint whenever an externalBotId is present (especially in bot_api mode or when botSessionId is unset)
  if (externalBotId && (bot.connectionMode === "devin_v3_bot_api" || !bot.botSessionId?.trim())) {
    const { orgBase, headers } = resolveDevinOrgBase(cfg);
    if (orgBase) {
      const body: Record<string, unknown> = { message: payload.message };
      if (payload.messageAsUserId?.trim()) {
        body.message_as_user_id = payload.messageAsUserId.trim();
      }
      if (payload.attachmentUrls && payload.attachmentUrls.length > 0) {
        body.attachment_urls = payload.attachmentUrls;
      }
      try {
        const res = await fetch(`${orgBase}/bots/${encodeURIComponent(externalBotId)}/messages`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        if (res.ok) {
          return {
            ok: true,
            mode: "devin_v3_bot_api",
            externalMessageId: externalBotId,
            detail: `Sent message to Devin Bot ${bot.name} via v3 Bots API`,
          };
        }
        const detail = await readErrorBody(res);
        attempts.push(`POST /bots/${externalBotId}/messages -> HTTP ${res.status} (${detail})`);
      } catch (err) {
        attempts.push(
          `POST /bots/${externalBotId}/messages -> ${err instanceof Error ? err.message : "network error"}`,
        );
      }
    }
  }

  // 2. Try persistent session IDs (explicit botSessionId first, then derived candidates)
  const isV3 = Boolean(cfg.orgId?.trim());
  const sessionCandidates = deriveCandidateDevinSessionIds(bot.botSessionId, externalBotId, isV3);
  for (const sid of sessionCandidates) {
    try {
      await sendDevinMessage(cfg, sid, payload.message, {
        messageAsUserId: payload.messageAsUserId,
        attachmentUrls: payload.attachmentUrls,
      });
      return {
        ok: true,
        mode: "devin_v3_session",
        externalMessageId: sid,
        detail: `Sent message to persistent Bot session ${sid}`,
      };
    } catch (err) {
      attempts.push(
        `POST /sessions/${sid}/messages -> ${err instanceof Error ? err.message : "failed"}`,
      );
    }
  }

  // 3. Hybrid fallback: if Slack channel + sender are configured on this Bot, route via Slack Bridge
  if (bot.slackChannelId?.trim() && slackSender) {
    const handle = bot.slackHandle?.trim();
    const formatted = handle
      ? `${handle.startsWith("@") ? handle : `@${handle}`} ${payload.message}`
      : payload.message;
    const slackRes = await slackSender(bot.slackChannelId.trim(), formatted);
    if (slackRes.ok) {
      return {
        ok: true,
        mode: "slack_bridge",
        externalMessageId: slackRes.ts ?? null,
        detail: `Dispatched to ${handle || bot.name} via Slack Bridge`,
      };
    }
  }

  // 4. Hybrid fallback for app.devin.ai/bots/<id> (Cognition does not yet expose public REST /bots/{id}/messages):
  // Launch a Bot-tagged Devin session on this Bot's bound Devin account and track it under this Bot's Child Runs.
  const tags = ["trackerdo", "devin-bot"];
  if (bot.id?.trim()) tags.push(`bot:${bot.id.trim()}`);
  if (externalBotId) tags.push(`bot-ext:${externalBotId}`);
  const explicitRepos = (payload.repos ?? []).map((r) => r.trim()).filter(Boolean);
  const defaultRepos = (bot.defaultRepos ?? []).map((r) => r.trim()).filter(Boolean);
  const repos = Array.from(new Set(explicitRepos.length > 0 ? explicitRepos : defaultRepos));
  const fullPrompt = [
    bot.outcomeGoal?.trim() ? `Bot Outcome Goal (${bot.name}):\n${bot.outcomeGoal.trim()}` : null,
    payload.message,
  ]
    .filter(Boolean)
    .join("\n\n");

  const spawned = await createDevinSession(cfg, {
    title: payload.title?.trim() || `${bot.name}: ${payload.message.slice(0, 72)}`,
    prompt: fullPrompt,
    repos: repos.length > 0 ? repos : undefined,
    tags,
    createAsUserId: payload.messageAsUserId ?? undefined,
  });

  return {
    ok: true,
    mode: "devin_v3_session",
    externalMessageId: spawned.sessionId,
    spawnedSession: spawned,
    detail: `Started new tracked child run (${spawned.sessionId.slice(0, 12)}) under ${bot.name}`,
  };
}
