import * as schema from "@trackerdo/db";
import { mcpOauthRefreshTokens, mcpOauthUsedCodes } from "@trackerdo/db";
import { assertSafeExternalUrl } from "@trackerdo/integrations";
import { and, eq, gt, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createAuth } from "./auth.js";
import type { ApiEnv } from "./env.js";
import { sha256Hex } from "./utils.js";

const MCP_SCOPES = ["mcp:read", "mcp:write"] as const;
const DEFAULT_SCOPE = "mcp:read mcp:write";

const CLIENT_TTL_SECONDS = 60 * 60 * 24 * 180; // 180 days
const CIMD_CACHE_TTL_SECONDS = 60 * 5; // 5 minutes
const CIMD_MAX_BYTES = 64 * 1024; // 64 KB
const DCR_MAX_REDIRECT_URIS = 10;
const DCR_RATE_LIMIT_MAX = 30;
const DCR_RATE_LIMIT_WINDOW_SECONDS = 60 * 10; // 10 minutes
const CONSENT_TTL_SECONDS = 60 * 10; // 10 minutes
const AUTH_CODE_TTL_SECONDS = 60 * 5; // 5 minutes
const ACCESS_TOKEN_TTL_SECONDS = 60 * 60; // 1 hour
const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days

interface RegisteredMcpClient {
  clientId: string;
  clientName: string;
  clientUri?: string | null;
  logoUri?: string | null;
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: "none" | "client_secret_post" | "client_secret_basic";
  clientSecretHash?: string | null;
  scope: string;
  createdAt: number;
  source: "dcr" | "cimd";
}

interface PendingConsentRecord {
  userId: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  scope: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  resource?: string | null;
  createdAt: string;
}

interface StoredAuthCode {
  jti: string;
  userId: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  scope: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  resource?: string | null;
  exp: number;
  createdAt: string;
}

export interface VerifiedMcpToken {
  userId: string;
  clientId: string;
  clientName: string;
  scope: string;
  resource?: string | null;
  issuedAt: string;
}

interface StoredRefreshToken {
  userId: string;
  clientId: string;
  clientName: string;
  scope: string;
  resource?: string | null;
  issuedAt: string;
}

export function mcpCorsHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID",
    "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate",
    "Access-Control-Max-Age": "86400",
  });
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      headers.set(k, v);
    }
  }
  return headers;
}

/**
 * Validates the Origin header for Streamable HTTP MCP requests per the MCP specification
 * (mitigates DNS rebinding and untrusted non-HTTPS/sandboxed-iframe origins).
 * Non-browser MCP clients (Claude Desktop, Cursor, VS Code, Devin, CLI) omit Origin.
 */
export function isAllowedMcpOrigin(request: Request): boolean {
  const rawOrigin = request.headers.get("Origin")?.trim();
  if (!rawOrigin) return true;
  if (rawOrigin.toLowerCase() === "null") return false;
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol === "https:") {
      return Boolean(parsed.hostname);
    }
    if (parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase();
      return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    }
    return false;
  } catch {
    return false;
  }
}

export function isMcpPublicCorsPath(pathname: string): boolean {
  return (
    pathname === "/mcp" ||
    pathname === "/mcp/" ||
    pathname.startsWith("/.well-known/oauth-protected-resource") ||
    pathname.startsWith("/.well-known/oauth-authorization-server") ||
    pathname === "/.well-known/openid-configuration" ||
    pathname === "/oauth/register" ||
    pathname === "/oauth/token" ||
    pathname === "/oauth/revoke"
  );
}

export function handleMcpPreflight(): Response {
  return new Response(null, { status: 204, headers: mcpCorsHeaders() });
}

function jsonWithMcpCors(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = mcpCorsHeaders({
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), { status, headers });
}

function oauthError(
  error: string,
  errorDescription?: string,
  status = 400,
  extraHeaders?: Record<string, string>,
): Response {
  return jsonWithMcpCors(
    {
      error,
      ...(errorDescription ? { error_description: errorDescription } : {}),
    },
    status,
    { "Cache-Control": "no-store", Pragma: "no-cache", ...extraHeaders },
  );
}

export function resolveRequestOrigin(request: Request, env?: ApiEnv): string {
  const url = new URL(request.url);
  // In local `wrangler dev`, custom_domain routes rewrite request.url to `http://<custom-domain>`
  // even when the local server is bound to loopback. Prefer a loopback Host header or loopback BETTER_AUTH_URL.
  if (url.protocol === "http:") {
    const rawHost = request.headers.get("Host")?.trim();
    if (rawHost && /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(rawHost)) {
      return `http://${rawHost}`;
    }
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return url.origin;
    }
    if (env?.BETTER_AUTH_URL) {
      try {
        const configured = new URL(env.BETTER_AUTH_URL);
        if (configured.hostname === "127.0.0.1" || configured.hostname === "localhost") {
          return configured.origin;
        }
      } catch {
        // ignore invalid BETTER_AUTH_URL
      }
    }
  }
  return url.origin;
}

function clientKvKey(clientId: string): string {
  return `mcp:oauth:client:${clientId}`;
}

function cimdCacheKvKey(clientIdHash: string): string {
  return `mcp:oauth:cimd:${clientIdHash}`;
}

function dcrRateLimitKvKey(ipHash: string): string {
  return `mcp:oauth:dcr_rl:${ipHash}`;
}

function consentKvKey(nonce: string): string {
  return `mcp:oauth:consent:${nonce}`;
}

function accessTokenKvKey(tokenHash: string): string {
  return `mcp:oauth:at:${tokenHash}`;
}

function getAuthCodeSecret(env: ApiEnv): string {
  return (
    env.BETTER_AUTH_SECRET?.trim() || "trackerdo-local-dev-secret-change-in-production-32chars"
  );
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function isValidPkceVerifier(verifier: string): boolean {
  return /^[A-Za-z0-9\-._~]{43,128}$/.test(verifier);
}

function isValidPkceChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9\-_]{43,128}$/.test(challenge);
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecodeBytes(encoded: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padded =
      encoded.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (encoded.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importAuthCodeHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`trackerdo-mcp-auth-code:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signAuthCode(payload: StoredAuthCode, secret: string): Promise<string> {
  const payloadB64 = base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importAuthCodeHmacKey(secret);
  const sig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)),
  );
  return `tdmc_${payloadB64}.${base64UrlEncodeBytes(sig)}`;
}

async function verifyAuthCode(code: string, secret: string): Promise<StoredAuthCode | null> {
  if (!code.startsWith("tdmc_")) return null;
  const body = code.slice(5);
  const dotIdx = body.indexOf(".");
  if (dotIdx <= 0 || dotIdx === body.length - 1) return null;
  const payloadB64 = body.slice(0, dotIdx);
  const sigB64 = body.slice(dotIdx + 1);
  const sigBytes = base64UrlDecodeBytes(sigB64);
  if (!sigBytes) return null;
  const key = await importAuthCodeHmacKey(secret);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes,
    new TextEncoder().encode(payloadB64),
  );
  if (!valid) return null;
  const payloadBytes = base64UrlDecodeBytes(payloadB64);
  if (!payloadBytes) return null;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as StoredAuthCode;
    if (!parsed?.jti || !parsed?.userId || !parsed?.exp) return null;
    if (Math.floor(Date.now() / 1000) > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function randomToken(prefix: string): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let base64 = "";
  for (const b of bytes) {
    base64 += String.fromCharCode(b);
  }
  const encoded = btoa(base64).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `${prefix}${encoded}`;
}

async function computeS256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const bytes = new Uint8Array(digest);
  let bin = "";
  for (const b of bytes) {
    bin += String.fromCharCode(b);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

const BLOCKED_REDIRECT_PROTOCOLS = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
  "ftp:",
  "mailto:",
  "tel:",
]);

function isValidRedirectUri(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (BLOCKED_REDIRECT_PROTOCOLS.has(protocol)) {
    return false;
  }
  if (protocol === "https:") {
    return Boolean(parsed.hostname);
  }
  if (protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  }
  // Allow native desktop / IDE custom URI schemes (e.g. cursor://, vscode://, claude://)
  return /^[a-z][a-z0-9+.-]*:$/.test(protocol);
}

function normalizeScope(raw?: string | null): string {
  const parts = (raw ?? "")
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = parts.filter((s): s is (typeof MCP_SCOPES)[number] =>
    (MCP_SCOPES as readonly string[]).includes(s),
  );
  if (allowed.length === 0) return DEFAULT_SCOPE;
  return Array.from(new Set(allowed)).join(" ");
}

function sanitizeMetadataHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  try {
    const parsed = assertSafeExternalUrl(trimmed, {
      allowLocalHttp: false,
      label: "Client metadata URL",
    });
    return parsed.toString();
  } catch {
    return null;
  }
}

function isValidCimdClientIdUrl(raw: string): boolean {
  try {
    const parsed = assertSafeExternalUrl(raw, {
      allowLocalHttp: false,
      label: "CIMD client_id",
    });
    // Per MCP 2025-11-25 CIMD spec: must have a non-root path, no fragment, and no dot-segments
    if (parsed.hash) return false;
    if (!parsed.pathname || parsed.pathname === "/") return false;
    if (parsed.pathname.split("/").some((seg) => seg === "." || seg === "..")) return false;
    return true;
  } catch {
    return false;
  }
}

async function readResponseTextWithLimit(
  res: Response,
  maxBytes: number,
  controller: AbortController,
): Promise<string | null> {
  if (!res.body) {
    const text = await res.text();
    return text.length > maxBytes ? null : text;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let result = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => undefined);
        return null;
      }
      result += decoder.decode(value, { stream: true });
    }
    result += decoder.decode();
    return result;
  } finally {
    reader.releaseLock();
  }
}

async function resolveClient(
  env: ApiEnv,
  clientId: string,
  options?: { allowRemoteCimdFetch?: boolean },
): Promise<RegisteredMcpClient | null> {
  const cleanId = clientId.trim();
  if (!cleanId) return null;

  const stored = await env.SESSION_KV.get(clientKvKey(cleanId));
  if (stored) {
    try {
      return JSON.parse(stored) as RegisteredMcpClient;
    } catch {
      return null;
    }
  }

  // OAuth 2.1 Client ID Metadata Document (CIMD): HTTPS URL client_id
  if (cleanId.startsWith("https://") && isValidCimdClientIdUrl(cleanId)) {
    const cacheKey = cimdCacheKvKey(await sha256Hex(cleanId));
    const cached = await env.SESSION_KV.get(cacheKey);
    if (cached) {
      try {
        return JSON.parse(cached) as RegisteredMcpClient;
      } catch {
        // Fall through to live fetch
      }
    }

    if (options?.allowRemoteCimdFetch === false) {
      return null;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(cleanId, {
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal: controller.signal,
      });
      if (res.status < 200 || res.status >= 300) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }

      const contentLength = Number(res.headers.get("Content-Length") ?? "0");
      if (Number.isFinite(contentLength) && contentLength > CIMD_MAX_BYTES) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      const rawText = await readResponseTextWithLimit(res, CIMD_MAX_BYTES, controller);
      if (rawText === null) {
        return null;
      }
      let doc: Record<string, unknown> | null = null;
      try {
        doc = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        return null;
      }
      if (!doc || doc.client_id !== cleanId || !Array.isArray(doc.redirect_uris)) {
        return null;
      }
      const redirectUris = doc.redirect_uris
        .filter((u): u is string => typeof u === "string" && isValidRedirectUri(u))
        .slice(0, DCR_MAX_REDIRECT_URIS);
      if (redirectUris.length === 0) return null;
      const client: RegisteredMcpClient = {
        clientId: cleanId,
        clientName:
          typeof doc.client_name === "string" && doc.client_name.trim()
            ? doc.client_name.trim().slice(0, 120)
            : new URL(cleanId).hostname,
        clientUri: sanitizeMetadataHttpsUrl(doc.client_uri),
        logoUri: sanitizeMetadataHttpsUrl(doc.logo_uri),
        redirectUris,
        grantTypes: ["authorization_code", "refresh_token"],
        responseTypes: ["code"],
        tokenEndpointAuthMethod: "none",
        scope: DEFAULT_SCOPE,
        createdAt: Math.floor(Date.now() / 1000),
        source: "cimd",
      };
      await env.SESSION_KV.put(cacheKey, JSON.stringify(client), {
        expirationTtl: CIMD_CACHE_TTL_SECONDS,
      }).catch(() => undefined);
      return client;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const TRACKERDO_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none" role="img" aria-label="TrackerDo logo"><rect width="128" height="128" rx="30" fill="#6647f0"/><path d="M30 46H56" stroke="#6ee7b7" stroke-width="14" stroke-linecap="round"/><path d="M30 74L48 92L98 38" stroke="#ffffff" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export function handleMcpFavicon(): Response {
  return new Response(TRACKERDO_ICON_SVG, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=86400",
    },
  });
}

function renderConsentHtml(opts: {
  clientName: string;
  redirectHost: string;
  userName: string;
  userEmail: string;
  scopes: string[];
  consentNonce: string;
  authorizeActionUrl: string;
}): string {
  const readIconSvg = `<svg class="scope-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>`;
  const writeIconSvg = `<svg class="scope-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/></svg>`;

  const scopeItems = opts.scopes
    .map((scope) => {
      const isWrite = scope === "mcp:write";
      const desc = isWrite
        ? "Create and update tasks, worklogs, projects, comments, notifications, and sync jobs"
        : "Read your profile, project boards, tasks, worklogs, standups, search, and AI Brain";
      const icon = isWrite ? writeIconSvg : readIconSvg;
      return `<li><div class="scope-head">${icon}<span class="scope-pill">${escapeHtml(scope)}</span></div><span class="scope-desc">${escapeHtml(desc)}</span></li>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <title>Authorize ${escapeHtml(opts.clientName)} — TrackerDo MCP</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f8f9fa;
      --card: #ffffff;
      --ink: #090c1d;
      --muted: #525866;
      --border: #e5e7ef;
      --accent: #6647f0;
      --accent-hover: #5535e0;
      --danger-bg: #fff5f5;
      --danger-ink: #b91c1c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      background: radial-gradient(circle at top right, rgba(102, 71, 240, 0.08), transparent 45%), var(--bg);
      color: var(--ink);
      display: grid;
      place-items: center;
      padding: 20px;
      -webkit-font-smoothing: antialiased;
    }
    .card {
      width: 100%;
      max-width: 456px;
      background: var(--card);
      border: 1px solid transparent;
      border-radius: 24px;
      box-shadow:
        0 0 0 1px rgba(9, 12, 29, 0.06),
        0 2px 4px rgba(9, 12, 29, 0.03),
        0 16px 40px -8px rgba(9, 12, 29, 0.09);
      padding: 24px;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 20px;
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      font-weight: 700;
      font-size: 16px;
      letter-spacing: -0.015em;
      color: var(--ink);
    }
    .brand-icon {
      width: 32px;
      height: 32px;
      flex-shrink: 0;
      display: block;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--accent);
      background: rgba(102, 71, 240, 0.09);
      padding: 5px 10px;
      border-radius: 9999px;
      white-space: nowrap;
    }
    h1 {
      margin: 0 0 8px;
      font-size: 21px;
      font-weight: 700;
      line-height: 1.25;
      letter-spacing: -0.02em;
      text-wrap: balance;
    }
    .subtitle {
      margin: 0 0 18px;
      color: var(--muted);
      font-size: 14px;
      line-height: 1.5;
    }
    .subtitle strong {
      color: var(--ink);
      font-weight: 600;
    }
    .account {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 14px;
      border-radius: 14px;
      background: var(--bg);
      border: 1px solid var(--border);
      margin-bottom: 14px;
      font-size: 13px;
    }
    .account-meta {
      min-width: 0;
    }
    .account strong {
      display: block;
      font-size: 14px;
      font-weight: 600;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .account span {
      display: block;
      color: var(--muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .status-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      font-weight: 600;
      color: var(--ink);
      background: #ffffff;
      border: 1px solid var(--border);
      border-radius: 9999px;
      padding: 3px 9px;
    }
    .status-dot {
      width: 6px;
      height: 6px;
      border-radius: 9999px;
      background: #10b981;
    }
    .scopes {
      list-style: none;
      margin: 0 0 20px;
      padding: 0;
      display: grid;
      gap: 10px;
    }
    .scopes li {
      display: grid;
      gap: 6px;
      padding: 12px 14px;
      border-radius: 14px;
      border: 1px solid var(--border);
      background: #ffffff;
    }
    .scope-head {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      color: var(--accent);
    }
    .scope-icon {
      flex-shrink: 0;
    }
    .scope-pill {
      display: inline-block;
      width: fit-content;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      font-weight: 600;
      color: var(--ink);
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 9999px;
      padding: 2px 8px;
    }
    .scope-desc {
      font-size: 13px;
      line-height: 1.45;
      color: var(--muted);
    }
    .actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    button {
      height: 44px;
      border-radius: 9999px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      border: 1px solid transparent;
      -webkit-tap-highlight-color: transparent;
      transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
    }
    button:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
    .btn-deny {
      background: #ffffff;
      color: var(--ink);
      border-color: var(--border);
    }
    .btn-approve {
      background: var(--accent);
      color: #ffffff;
      box-shadow: 0 1px 2px rgba(102, 71, 240, 0.25);
    }
    @media (hover: hover) {
      .btn-deny:hover {
        background: var(--danger-bg);
        color: var(--danger-ink);
        border-color: #fecaca;
      }
      .btn-approve:hover {
        background: var(--accent-hover);
      }
    }
    .foot {
      margin: 14px 0 0;
      font-size: 12px;
      color: var(--muted);
      text-align: center;
      line-height: 1.4;
    }
    .foot code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
      color: var(--ink);
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="header">
      <div class="brand">
        <svg class="brand-icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="32" height="32" fill="none" role="img" aria-label="TrackerDo logo">
          <rect width="128" height="128" rx="30" fill="#6647f0" />
          <path d="M30 46H56" stroke="#6ee7b7" stroke-width="14" stroke-linecap="round" />
          <path d="M30 74L48 92L98 38" stroke="#ffffff" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span>TrackerDo</span>
      </div>
      <div class="badge">MCP OAuth 2.1</div>
    </div>
    <h1>Authorize ${escapeHtml(opts.clientName)}?</h1>
    <p class="subtitle">
      <strong>${escapeHtml(opts.clientName)}</strong> wants to connect to your TrackerDo workspace via Model Context Protocol (MCP).
    </p>
    <div class="account">
      <div class="account-meta">
        <strong>${escapeHtml(opts.userName || "TrackerDo User")}</strong>
        <span>${escapeHtml(opts.userEmail)}</span>
      </div>
      <span class="status-pill"><span class="status-dot" aria-hidden="true"></span>Signed in</span>
    </div>
    <ul class="scopes">
      ${scopeItems}
    </ul>
    <form method="POST" action="${escapeHtml(opts.authorizeActionUrl)}" class="actions">
      <input type="hidden" name="consent_nonce" value="${escapeHtml(opts.consentNonce)}" />
      <button type="submit" name="decision" value="deny" class="btn-deny">Deny</button>
      <button type="submit" name="decision" value="approve" class="btn-approve">Approve</button>
    </form>
    <p class="foot">
      Redirecting to <code>${escapeHtml(opts.redirectHost)}</code> after approval.
    </p>
  </main>
</body>
</html>`;
}

export function buildMcpUnauthorizedResponse(
  request: Request,
  env?: ApiEnv,
  errorDesc?: string,
): Response {
  const origin = resolveRequestOrigin(request, env);
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource/mcp`;
  const parts = [`Bearer resource_metadata="${metadataUrl}"`, `scope="${DEFAULT_SCOPE}"`];
  if (errorDesc) {
    parts.push(`error="invalid_token"`, `error_description="${errorDesc.replace(/"/g, "'")}"`);
  }
  return jsonWithMcpCors(
    {
      error: "unauthorized",
      error_description: errorDesc ?? "Bearer access token required for TrackerDo MCP.",
    },
    401,
    {
      "WWW-Authenticate": parts.join(", "),
      "Cache-Control": "no-store",
    },
  );
}

/**
 * RFC 6750 §3.1 + MCP 2025-11-25 step-up authorization response when a bearer token
 * lacks the OAuth scope required for a tool or resource.
 */
export function buildMcpInsufficientScopeResponse(
  request: Request,
  env: ApiEnv | undefined,
  requiredScope: string,
  errorDesc?: string,
): Response {
  const origin = resolveRequestOrigin(request, env);
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource/mcp`;
  const desc = errorDesc ?? `Access token requires scope "${requiredScope}".`;
  const wwwAuth = [
    `Bearer error="insufficient_scope"`,
    `scope="${requiredScope}"`,
    `resource_metadata="${metadataUrl}"`,
    `error_description="${desc.replace(/"/g, "'")}"`,
  ].join(", ");
  return jsonWithMcpCors(
    {
      error: "insufficient_scope",
      error_description: desc,
      required_scope: requiredScope,
    },
    403,
    {
      "WWW-Authenticate": wwwAuth,
      "Cache-Control": "no-store",
    },
  );
}

function normalizeResourceUri(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
    return `${parsed.origin.toLowerCase()}${pathname}`;
  } catch {
    return null;
  }
}

export async function verifyMcpAccessToken(
  request: Request,
  env: ApiEnv,
): Promise<VerifiedMcpToken | null> {
  const authHeader = request.headers.get("Authorization")?.trim() ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const raw = await env.SESSION_KV.get(accessTokenKvKey(tokenHash));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as VerifiedMcpToken;
    if (!parsed?.userId) return null;
    if (parsed.resource) {
      const tokenResource = normalizeResourceUri(parsed.resource);
      const expectedResource = normalizeResourceUri(`${resolveRequestOrigin(request, env)}/mcp`);
      if (!tokenResource || !expectedResource || tokenResource !== expectedResource) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

export function handleProtectedResourceMetadata(request: Request, env?: ApiEnv): Response {
  const origin = resolveRequestOrigin(request, env);
  return jsonWithMcpCors(
    {
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      bearer_methods_supported: ["header"],
      scopes_supported: [...MCP_SCOPES],
      resource_name: "TrackerDo MCP Server",
      resource_documentation: "https://trackerdo.com",
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
}

export function handleAuthorizationServerMetadata(request: Request, env?: ApiEnv): Response {
  const origin = resolveRequestOrigin(request, env);
  return jsonWithMcpCors(
    {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: [...MCP_SCOPES],
      client_id_metadata_document_supported: true,
    },
    200,
    { "Cache-Control": "public, max-age=300" },
  );
}

export async function handleOAuthDynamicClientRegister(
  request: Request,
  env: ApiEnv,
): Promise<Response> {
  if (request.method !== "POST") {
    return oauthError("invalid_request", "Method not allowed", 405);
  }

  // Lightweight per-IP rate limiting on public DCR to protect shared KV quotas
  const clientIp =
    request.headers.get("CF-Connecting-IP")?.trim() ||
    request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
    "";
  if (clientIp && clientIp !== "127.0.0.1" && clientIp !== "::1") {
    const rlKey = dcrRateLimitKvKey(await sha256Hex(clientIp));
    const currentCount = Number((await env.SESSION_KV.get(rlKey)) ?? "0");
    if (Number.isFinite(currentCount) && currentCount >= DCR_RATE_LIMIT_MAX) {
      return oauthError(
        "too_many_requests",
        "Dynamic client registration rate limit exceeded. Try again later.",
        429,
        { "Retry-After": String(DCR_RATE_LIMIT_WINDOW_SECONDS) },
      );
    }
    await env.SESSION_KV.put(
      rlKey,
      String((Number.isFinite(currentCount) ? currentCount : 0) + 1),
      {
        expirationTtl: DCR_RATE_LIMIT_WINDOW_SECONDS,
      },
    ).catch(() => undefined);
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") {
    return oauthError("invalid_client_metadata", "Expected JSON object body", 400);
  }

  const rawRedirectUris = body.redirect_uris;
  if (
    !Array.isArray(rawRedirectUris) ||
    rawRedirectUris.length === 0 ||
    rawRedirectUris.length > DCR_MAX_REDIRECT_URIS
  ) {
    return oauthError(
      "invalid_redirect_uri",
      `redirect_uris must be an array of 1 to ${DCR_MAX_REDIRECT_URIS} valid URIs`,
      400,
    );
  }

  const redirectUris: string[] = [];
  for (const uri of rawRedirectUris) {
    if (typeof uri !== "string" || !isValidRedirectUri(uri)) {
      return oauthError("invalid_redirect_uri", `Invalid redirect_uri: ${String(uri)}`, 400);
    }
    redirectUris.push(uri.trim());
  }

  const rawAuthMethod =
    typeof body.token_endpoint_auth_method === "string"
      ? body.token_endpoint_auth_method.trim()
      : "none";
  const tokenEndpointAuthMethod: RegisteredMcpClient["tokenEndpointAuthMethod"] =
    rawAuthMethod === "client_secret_post" || rawAuthMethod === "client_secret_basic"
      ? rawAuthMethod
      : "none";

  const clientName =
    typeof body.client_name === "string" && body.client_name.trim()
      ? body.client_name.trim().slice(0, 120)
      : "MCP Client";
  const clientUri = sanitizeMetadataHttpsUrl(body.client_uri);
  const logoUri = sanitizeMetadataHttpsUrl(body.logo_uri);
  const scope = normalizeScope(typeof body.scope === "string" ? body.scope : DEFAULT_SCOPE);

  const clientId = randomToken("td_mcp_cli_");
  let clientSecret: string | undefined;
  let clientSecretHash: string | null = null;
  if (tokenEndpointAuthMethod !== "none") {
    clientSecret = randomToken("td_mcp_sec_");
    clientSecretHash = await sha256Hex(clientSecret);
  }

  const createdAt = Math.floor(Date.now() / 1000);
  const record: RegisteredMcpClient = {
    clientId,
    clientName,
    clientUri,
    logoUri,
    redirectUris,
    grantTypes: ["authorization_code", "refresh_token"],
    responseTypes: ["code"],
    tokenEndpointAuthMethod,
    clientSecretHash,
    scope,
    createdAt,
    source: "dcr",
  };

  await env.SESSION_KV.put(clientKvKey(clientId), JSON.stringify(record), {
    expirationTtl: CLIENT_TTL_SECONDS,
  });

  return jsonWithMcpCors(
    {
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: createdAt,
      client_name: clientName,
      ...(clientUri ? { client_uri: clientUri } : {}),
      ...(logoUri ? { logo_uri: logoUri } : {}),
      redirect_uris: redirectUris,
      grant_types: record.grantTypes,
      response_types: record.responseTypes,
      token_endpoint_auth_method: tokenEndpointAuthMethod,
      scope,
    },
    201,
    { "Cache-Control": "no-store" },
  );
}

export async function handleOAuthAuthorize(
  request: Request,
  env: ApiEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  const auth = createAuth(env, request, ctx);
  const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);

  if (request.method === "GET") {
    const url = new URL(request.url);
    const responseType = url.searchParams.get("response_type")?.trim() ?? "";
    const clientId = url.searchParams.get("client_id")?.trim() ?? "";
    const redirectUriRaw = url.searchParams.get("redirect_uri")?.trim() ?? "";
    const codeChallenge = url.searchParams.get("code_challenge")?.trim() ?? "";
    const codeChallengeMethod = url.searchParams.get("code_challenge_method")?.trim() ?? "";
    const state = url.searchParams.get("state") ?? "";
    const scope = normalizeScope(url.searchParams.get("scope"));
    const resource = url.searchParams.get("resource")?.trim() || null;

    if (!clientId) {
      return oauthError("invalid_request", "Missing client_id", 400);
    }

    if (!redirectUriRaw || !isValidRedirectUri(redirectUriRaw)) {
      return oauthError("invalid_redirect_uri", "Missing or invalid redirect_uri", 400);
    }

    if (!session?.user?.id) {
      const webOrigin = (env.WEB_APP_ORIGIN || "https://app.trackerdo.com").replace(/\/+$/, "");
      const returnUrl = `${resolveRequestOrigin(request, env)}${url.pathname}${url.search}`;
      const returnTo = encodeURIComponent(returnUrl);
      return Response.redirect(`${webOrigin}/?next=${returnTo}`, 302);
    }

    const client = await resolveClient(env, clientId);
    if (!client) {
      return oauthError("invalid_client", "Unknown or unregistered client_id", 400);
    }

    if (!client.redirectUris.includes(redirectUriRaw)) {
      return oauthError(
        "invalid_redirect_uri",
        "redirect_uri does not match any registered redirect URI for this client",
        400,
      );
    }

    const redirectBackWithError = (errCode: string, desc: string) => {
      const target = new URL(redirectUriRaw);
      target.searchParams.set("error", errCode);
      target.searchParams.set("error_description", desc);
      if (state) target.searchParams.set("state", state);
      return Response.redirect(target.toString(), 302);
    };

    if (responseType !== "code") {
      return redirectBackWithError(
        "unsupported_response_type",
        "Only response_type=code is supported",
      );
    }

    if (!codeChallenge || codeChallengeMethod !== "S256" || !isValidPkceChallenge(codeChallenge)) {
      return redirectBackWithError(
        "invalid_request",
        "PKCE with a valid S256 code_challenge is required",
      );
    }

    const expectedResource = normalizeResourceUri(`${resolveRequestOrigin(request, env)}/mcp`);
    let normalizedResource: string | null = null;
    if (resource) {
      normalizedResource = normalizeResourceUri(resource);
      if (!normalizedResource || !expectedResource || normalizedResource !== expectedResource) {
        return redirectBackWithError(
          "invalid_target",
          "The requested resource does not match this TrackerDo MCP server",
        );
      }
    }

    const consentNonce = randomToken("td_consent_");
    const pending: PendingConsentRecord = {
      userId: session.user.id,
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri: redirectUriRaw,
      scope,
      state,
      codeChallenge,
      codeChallengeMethod: "S256",
      resource: normalizedResource,
      createdAt: new Date().toISOString(),
    };

    await env.SESSION_KV.put(consentKvKey(consentNonce), JSON.stringify(pending), {
      expirationTtl: CONSENT_TTL_SECONDS,
    });

    const redirectHost = (() => {
      try {
        const parsed = new URL(redirectUriRaw);
        return parsed.protocol === "http:" || parsed.protocol === "https:"
          ? parsed.host
          : parsed.protocol.replace(/:$/, "");
      } catch {
        return redirectUriRaw;
      }
    })();

    const html = renderConsentHtml({
      clientName: client.clientName,
      redirectHost,
      userName: session.user.name ?? "",
      userEmail: session.user.email ?? "",
      scopes: scope.split(" "),
      consentNonce,
      authorizeActionUrl: `${resolveRequestOrigin(request, env)}/oauth/authorize`,
    });

    return new Response(html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy":
          "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'none'",
      },
    });
  }

  if (request.method === "POST") {
    if (!session?.user?.id) {
      return oauthError("access_denied", "Authentication session expired. Please retry.", 401);
    }

    const expectedOrigin = resolveRequestOrigin(request, env);
    const reqOrigin = request.headers.get("Origin")?.trim();
    if (reqOrigin && reqOrigin !== expectedOrigin) {
      return oauthError("access_denied", "Cross-origin consent submission is not allowed", 403);
    }

    const contentType = request.headers.get("Content-Type") ?? "";
    let consentNonce = "";
    let decision = "";
    if (contentType.includes("application/x-www-form-urlencoded")) {
      const form = new URLSearchParams(await request.text());
      consentNonce = (form.get("consent_nonce") ?? "").trim();
      decision = (form.get("decision") ?? "").trim();
    } else if (contentType.includes("multipart/form-data")) {
      const form = await request.formData().catch(() => null);
      consentNonce = String(form?.get("consent_nonce") ?? "").trim();
      decision = String(form?.get("decision") ?? "").trim();
    } else {
      return oauthError("invalid_request", "Unsupported Content-Type for consent submission", 415);
    }

    if (!consentNonce) {
      return oauthError("invalid_request", "Missing consent_nonce", 400);
    }

    const rawPending = await env.SESSION_KV.get(consentKvKey(consentNonce));
    await env.SESSION_KV.delete(consentKvKey(consentNonce)).catch(() => undefined);
    if (!rawPending) {
      return oauthError("invalid_request", "Authorization request expired. Please restart.", 400);
    }

    let pending: PendingConsentRecord;
    try {
      pending = JSON.parse(rawPending) as PendingConsentRecord;
    } catch {
      return oauthError("invalid_request", "Malformed authorization request", 400);
    }

    if (pending.userId !== session.user.id) {
      return oauthError("access_denied", "Session user mismatch", 403);
    }

    const redirectTarget = new URL(pending.redirectUri);
    if (decision !== "approve") {
      redirectTarget.searchParams.set("error", "access_denied");
      redirectTarget.searchParams.set("error_description", "User denied the authorization request");
      if (pending.state) redirectTarget.searchParams.set("state", pending.state);
      return Response.redirect(redirectTarget.toString(), 302);
    }

    const storedCode: StoredAuthCode = {
      jti: randomToken("jti_"),
      userId: pending.userId,
      clientId: pending.clientId,
      clientName: pending.clientName,
      redirectUri: pending.redirectUri,
      scope: pending.scope,
      codeChallenge: pending.codeChallenge,
      codeChallengeMethod: pending.codeChallengeMethod,
      resource: pending.resource,
      exp: Math.floor(Date.now() / 1000) + AUTH_CODE_TTL_SECONDS,
      createdAt: new Date().toISOString(),
    };

    const rawCode = await signAuthCode(storedCode, getAuthCodeSecret(env));

    redirectTarget.searchParams.set("code", rawCode);
    if (pending.state) {
      redirectTarget.searchParams.set("state", pending.state);
    }
    return Response.redirect(redirectTarget.toString(), 302);
  }

  return oauthError("invalid_request", "Method not allowed", 405);
}

export async function handleOAuthToken(request: Request, env: ApiEnv): Promise<Response> {
  if (request.method !== "POST") {
    return oauthError("invalid_request", "Method not allowed", 405);
  }

  const contentType = request.headers.get("Content-Type") ?? "";
  let grantType = "";
  let code = "";
  let redirectUri = "";
  let codeVerifier = "";
  let refreshToken = "";
  let clientId = "";
  let clientSecret = "";
  let resource: string | null = null;

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams(await request.text());
    grantType = (form.get("grant_type") ?? "").trim();
    code = (form.get("code") ?? "").trim();
    redirectUri = (form.get("redirect_uri") ?? "").trim();
    codeVerifier = (form.get("code_verifier") ?? "").trim();
    refreshToken = (form.get("refresh_token") ?? "").trim();
    clientId = (form.get("client_id") ?? "").trim();
    clientSecret = (form.get("client_secret") ?? "").trim();
    resource = form.get("resource")?.trim() || null;
  } else {
    const body = (await request.json().catch(() => null)) as Record<string, string> | null;
    grantType = (body?.grant_type ?? "").trim();
    code = (body?.code ?? "").trim();
    redirectUri = (body?.redirect_uri ?? "").trim();
    codeVerifier = (body?.code_verifier ?? "").trim();
    refreshToken = (body?.refresh_token ?? "").trim();
    clientId = (body?.client_id ?? "").trim();
    clientSecret = (body?.client_secret ?? "").trim();
    resource = body?.resource?.trim() || null;
  }

  const authHeader = request.headers.get("Authorization") ?? "";
  if (authHeader.startsWith("Basic ")) {
    try {
      const decoded = atob(authHeader.slice(6).trim());
      const colonIdx = decoded.indexOf(":");
      if (colonIdx > 0) {
        if (!clientId) clientId = decodeURIComponent(decoded.slice(0, colonIdx));
        if (!clientSecret) clientSecret = decodeURIComponent(decoded.slice(colonIdx + 1));
      }
    } catch {
      // Ignore malformed Basic auth header
    }
  }

  const expectedResource = normalizeResourceUri(`${resolveRequestOrigin(request, env)}/mcp`);
  let requestedResource: string | null = null;
  if (resource) {
    requestedResource = normalizeResourceUri(resource);
    if (!requestedResource || !expectedResource || requestedResource !== expectedResource) {
      return oauthError(
        "invalid_target",
        "The requested resource does not match this TrackerDo MCP server",
        400,
      );
    }
  }

  const db = drizzle(env.DB, { schema });
  const nowEpoch = Math.floor(Date.now() / 1000);

  let userId = "";
  let clientName = "MCP Client";
  let scope = DEFAULT_SCOPE;
  let effectiveResource = requestedResource;

  if (grantType === "authorization_code") {
    if (!code || !codeVerifier) {
      return oauthError("invalid_request", "Missing code or code_verifier", 400);
    }
    if (!clientId) {
      return oauthError("invalid_request", "Missing client_id", 400);
    }
    if (!redirectUri) {
      return oauthError("invalid_request", "Missing redirect_uri", 400);
    }

    const stored = await verifyAuthCode(code, getAuthCodeSecret(env));
    if (!stored) {
      return oauthError("invalid_grant", "Authorization code is invalid or expired", 400);
    }

    // Atomically mark single-use authorization code as consumed in D1
    const insertedUsedCode = await db
      .insert(mcpOauthUsedCodes)
      .values({ jti: stored.jti, expiresAt: stored.exp + 60 })
      .onConflictDoNothing()
      .returning({ jti: mcpOauthUsedCodes.jti });
    if (insertedUsedCode.length === 0) {
      return oauthError("invalid_grant", "Authorization code has already been used", 400);
    }

    if (clientId !== stored.clientId) {
      return oauthError("invalid_grant", "client_id mismatch", 400);
    }

    if (redirectUri !== stored.redirectUri) {
      return oauthError("invalid_grant", "redirect_uri mismatch", 400);
    }

    const storedResource = stored.resource
      ? (normalizeResourceUri(stored.resource) ?? stored.resource)
      : null;
    if (storedResource && requestedResource && storedResource !== requestedResource) {
      return oauthError(
        "invalid_target",
        "resource parameter does not match authorization request",
        400,
      );
    }

    const client = await resolveClient(env, stored.clientId);
    if (!client) {
      return oauthError("invalid_client", "Unknown or expired client registration", 401);
    }
    if (client.tokenEndpointAuthMethod !== "none") {
      if (!clientSecret || !client.clientSecretHash) {
        return oauthError("invalid_client", "Missing client_secret", 401);
      }
      const providedHash = await sha256Hex(clientSecret);
      if (!timingSafeEqualStr(providedHash, client.clientSecretHash)) {
        return oauthError("invalid_client", "Invalid client_secret", 401);
      }
    }

    if (!isValidPkceVerifier(codeVerifier)) {
      return oauthError("invalid_grant", "Invalid PKCE code_verifier format", 400);
    }
    const computedChallenge = await computeS256Challenge(codeVerifier);
    if (!timingSafeEqualStr(computedChallenge, stored.codeChallenge)) {
      return oauthError("invalid_grant", "PKCE code_verifier verification failed", 400);
    }

    userId = stored.userId;
    clientId = stored.clientId;
    clientName = stored.clientName;
    scope = stored.scope;
    effectiveResource = stored.resource ?? effectiveResource;
  } else if (grantType === "refresh_token") {
    if (!refreshToken) {
      return oauthError("invalid_request", "Missing refresh_token", 400);
    }

    const oldRefreshHash = await sha256Hex(refreshToken);

    const [candidate] = await db
      .select()
      .from(mcpOauthRefreshTokens)
      .where(
        and(
          eq(mcpOauthRefreshTokens.tokenHash, oldRefreshHash),
          gt(mcpOauthRefreshTokens.expiresAt, nowEpoch),
        ),
      )
      .limit(1);

    if (!candidate) {
      return oauthError("invalid_grant", "Refresh token is invalid or expired", 400);
    }

    if (clientId && clientId !== candidate.clientId) {
      return oauthError("invalid_grant", "client_id mismatch", 400);
    }
    if (candidate.resource) {
      const normalizedCandidate = normalizeResourceUri(candidate.resource);
      if (!normalizedCandidate || (expectedResource && normalizedCandidate !== expectedResource)) {
        return oauthError("invalid_target", "Refresh token resource binding is invalid", 400);
      }
      if (requestedResource && normalizedCandidate !== requestedResource) {
        return oauthError("invalid_target", "resource parameter does not match refresh token", 400);
      }
    }
    const effectiveClientId = clientId || candidate.clientId;

    const client = await resolveClient(env, effectiveClientId);
    if (!client) {
      return oauthError("invalid_client", "Unknown or expired client registration", 401);
    }
    if (client.tokenEndpointAuthMethod !== "none") {
      if (!clientSecret || !client.clientSecretHash) {
        return oauthError("invalid_client", "Missing client_secret", 401);
      }
      const providedHash = await sha256Hex(clientSecret);
      if (!timingSafeEqualStr(providedHash, client.clientSecretHash)) {
        return oauthError("invalid_client", "Invalid client_secret", 401);
      }
    }

    // Atomically consume the old refresh token in D1 so concurrent or repeated uses fail
    const [consumed] = await db
      .delete(mcpOauthRefreshTokens)
      .where(
        and(
          eq(mcpOauthRefreshTokens.tokenHash, oldRefreshHash),
          gt(mcpOauthRefreshTokens.expiresAt, nowEpoch),
        ),
      )
      .returning();

    if (!consumed) {
      return oauthError("invalid_grant", "Refresh token has already been used or expired", 400);
    }

    userId = consumed.userId;
    clientId = consumed.clientId;
    clientName = consumed.clientName;
    scope = consumed.scope;
    effectiveResource = consumed.resource
      ? (normalizeResourceUri(consumed.resource) ?? consumed.resource)
      : effectiveResource;
  } else {
    return oauthError(
      "unsupported_grant_type",
      "Supported grant_types: authorization_code, refresh_token",
      400,
    );
  }

  const newAccessToken = randomToken("tdm_at_");
  const newRefreshToken = randomToken("tdm_rt_");
  const [accessHash, refreshHash] = await Promise.all([
    sha256Hex(newAccessToken),
    sha256Hex(newRefreshToken),
  ]);
  const issuedAt = new Date().toISOString();

  const boundResource =
    effectiveResource || expectedResource || `${resolveRequestOrigin(request, env)}/mcp`;
  const accessRecord: VerifiedMcpToken = {
    userId,
    clientId,
    clientName,
    scope,
    resource: boundResource,
    issuedAt,
  };
  const refreshRecord: StoredRefreshToken = {
    userId,
    clientId,
    clientName,
    scope,
    resource: boundResource,
    issuedAt,
  };

  const refreshExpiresAt = nowEpoch + REFRESH_TOKEN_TTL_SECONDS;
  await Promise.all([
    env.SESSION_KV.put(accessTokenKvKey(accessHash), JSON.stringify(accessRecord), {
      expirationTtl: ACCESS_TOKEN_TTL_SECONDS,
    }),
    db.insert(mcpOauthRefreshTokens).values({
      tokenHash: refreshHash,
      userId: refreshRecord.userId,
      clientId: refreshRecord.clientId,
      clientName: refreshRecord.clientName,
      scope: refreshRecord.scope,
      resource: refreshRecord.resource ?? null,
      issuedAt: refreshRecord.issuedAt,
      expiresAt: refreshExpiresAt,
    }),
    // Opportunistically prune expired D1 rows
    db
      .delete(mcpOauthUsedCodes)
      .where(lt(mcpOauthUsedCodes.expiresAt, nowEpoch))
      .catch(() => undefined),
    db
      .delete(mcpOauthRefreshTokens)
      .where(
        and(
          eq(mcpOauthRefreshTokens.userId, userId),
          lt(mcpOauthRefreshTokens.expiresAt, nowEpoch),
        ),
      )
      .catch(() => undefined),
  ]);

  return jsonWithMcpCors(
    {
      access_token: newAccessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: newRefreshToken,
      scope,
    },
    200,
    { "Cache-Control": "no-store", Pragma: "no-cache" },
  );
}

export async function handleOAuthRevoke(request: Request, env: ApiEnv): Promise<Response> {
  if (request.method !== "POST") {
    return oauthError("invalid_request", "Method not allowed", 405);
  }

  const contentType = request.headers.get("Content-Type") ?? "";
  let token = "";
  let clientId = "";
  let clientSecret = "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams(await request.text());
    token = (form.get("token") ?? "").trim();
    clientId = (form.get("client_id") ?? "").trim();
    clientSecret = (form.get("client_secret") ?? "").trim();
  } else {
    const body = (await request.json().catch(() => null)) as Record<string, string> | null;
    token = (body?.token ?? "").trim();
    clientId = (body?.client_id ?? "").trim();
    clientSecret = (body?.client_secret ?? "").trim();
  }

  const authHeader = request.headers.get("Authorization") ?? "";
  if (authHeader.startsWith("Basic ")) {
    try {
      const decoded = atob(authHeader.slice(6).trim());
      const colonIdx = decoded.indexOf(":");
      if (colonIdx > 0) {
        if (!clientId) clientId = decodeURIComponent(decoded.slice(0, colonIdx));
        if (!clientSecret) clientSecret = decodeURIComponent(decoded.slice(colonIdx + 1));
      }
    } catch {
      // Ignore malformed Basic auth header
    }
  }

  if (token && clientId) {
    // CIMD clients are always public (tokenEndpointAuthMethod === "none"), so
    // revocation never needs an unauthenticated outbound metadata fetch.
    const client = await resolveClient(env, clientId, { allowRemoteCimdFetch: false });
    if (client && client.tokenEndpointAuthMethod !== "none") {
      if (!clientSecret || !client.clientSecretHash) {
        return oauthError("invalid_client", "Missing client_secret", 401);
      }
      const providedHash = await sha256Hex(clientSecret);
      if (!timingSafeEqualStr(providedHash, client.clientSecretHash)) {
        return oauthError("invalid_client", "Invalid client_secret", 401);
      }
    }
  }

  if (token) {
    const tokenHash = await sha256Hex(token);
    const db = drizzle(env.DB, { schema });
    await Promise.all([
      env.SESSION_KV.delete(accessTokenKvKey(tokenHash)).catch(() => undefined),
      db
        .delete(mcpOauthRefreshTokens)
        .where(eq(mcpOauthRefreshTokens.tokenHash, tokenHash))
        .catch(() => undefined),
    ]);
  }

  // RFC 7009: always return 200 OK even if token was already invalid/unknown
  return jsonWithMcpCors({ revoked: true }, 200, { "Cache-Control": "no-store" });
}
