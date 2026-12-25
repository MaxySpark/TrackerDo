import * as schema from "@trackerdo/db";
import {
  integrations,
  projectIntegrations,
  slackUserLinks,
  user as userTable,
} from "@trackerdo/db";
import {
  assertSafeExternalUrl,
  type DiscoveredMcpTool,
  discoverMcpTools,
  discoverT3CodeWorkspace,
  fetchGitHubViewerLogin,
  fetchSpotifyProfile,
  getSlackUserInfo,
  isLocalApiOrigin,
  resolveValidMcpTool,
  SPOTIFY_OAUTH_SCOPES,
  type StoredOAuthCredentials,
  sendSlackMessage,
} from "@trackerdo/integrations";
import { and, eq, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createAuth } from "./auth.js";
import { encryptCredential, getEncryptionSecret } from "./crypto.js";
import type { ApiEnv } from "./env.js";
import { ensureUserDefaultProject, inferBindingRoleFromProvider } from "./project-helpers.js";

export interface McpOAuthPendingState {
  userId: string;
  organizationId: string | null;
  provider?: "mcp" | "t3code";
  displayName: string;
  endpointUrl: string;
  preferredToolName: string | null;
  resource: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret: string | null;
  codeVerifier: string;
  redirectUri: string;
  scope?: "global" | "project";
  ownerProjectId?: string | null;
}

type OAuthProvider = "github" | "jira" | "gtasks" | "slack" | "spotify";

interface ProviderOAuthPendingState {
  userId: string;
  organizationId: string | null;
  provider: OAuthProvider;
  redirectUri: string;
  displayName?: string | null;
  scope?: "global" | "project";
  ownerProjectId?: string | null;
}

async function ensureOAuthProjectBinding(
  rawDb: D1Database,
  userId: string,
  integrationRow: {
    id: string;
    provider: typeof integrations.$inferSelect.provider;
    displayName: string;
  },
  ownerProjectId: string | null,
  opts?: { slackTeamId?: string | null },
): Promise<void> {
  if (integrationRow.provider === "spotify") return;
  const defaultProj = await ensureUserDefaultProject(rawDb, userId);
  const bindProjectId = ownerProjectId ?? defaultProj.id;
  const db = drizzle(rawDb, { schema });
  const existing = await db
    .select({
      id: projectIntegrations.id,
      commsConfigJson: projectIntegrations.commsConfigJson,
    })
    .from(projectIntegrations)
    .where(
      and(
        eq(projectIntegrations.userId, userId),
        eq(projectIntegrations.projectId, bindProjectId),
        eq(projectIntegrations.integrationId, integrationRow.id),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    if (integrationRow.provider === "slack" && opts?.slackTeamId?.trim() && existing[0]) {
      let prevComms: Record<string, unknown> = {};
      if (existing[0].commsConfigJson) {
        try {
          prevComms = JSON.parse(existing[0].commsConfigJson) as Record<string, unknown>;
        } catch {
          prevComms = {};
        }
      }
      if (!prevComms.slackTeamId) {
        await db
          .update(projectIntegrations)
          .set({
            commsConfigJson: JSON.stringify({
              ...prevComms,
              slackTeamId: opts.slackTeamId.trim(),
            }),
            updatedAt: new Date(),
          })
          .where(eq(projectIntegrations.id, existing[0].id));
      }
    }
    return;
  }
  const now = new Date();
  await db.insert(projectIntegrations).values({
    userId,
    projectId: bindProjectId,
    integrationId: integrationRow.id,
    role: inferBindingRoleFromProvider(integrationRow.provider),
    label: integrationRow.displayName,
    commsConfigJson:
      integrationRow.provider === "slack" && opts?.slackTeamId?.trim()
        ? JSON.stringify({ slackTeamId: opts.slackTeamId.trim() })
        : null,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  });
}

export function mcpOAuthStateKey(state: string): string {
  return `oauth:mcp:${state}`;
}

function providerOAuthStateKey(state: string): string {
  return `oauth:provider:${state}`;
}

function getApiBaseUrl(request: Request, env: ApiEnv): string {
  if (env.BETTER_AUTH_URL?.trim()) {
    return env.BETTER_AUTH_URL.replace(/\/$/, "");
  }
  return new URL(request.url).origin;
}

function getWebOrigin(env: ApiEnv): string {
  return (env.WEB_APP_ORIGIN || "http://localhost:5173").replace(/\/$/, "");
}

export function isPublicHttpsUrl(raw: string | undefined | null): boolean {
  if (!raw?.trim()) return false;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns a publicly reachable HTTPS Client ID Metadata Document (CIMD) URL
 * when configured (either via OAUTH_CLIENT_METADATA_URL or a public HTTPS BETTER_AUTH_URL).
 * Returns null on localhost/HTTP where remote OAuth servers (like Devin) cannot fetch CIMD.
 */
export function resolveOAuthClientMetadataUrl(env: ApiEnv): string | null {
  const explicit = env.OAUTH_CLIENT_METADATA_URL?.trim();
  if (explicit && isPublicHttpsUrl(explicit)) {
    return explicit;
  }
  const apiBase = env.BETTER_AUTH_URL?.trim().replace(/\/$/, "");
  if (apiBase && isPublicHttpsUrl(apiBase)) {
    return `${apiBase}/oauth/client-metadata.json`;
  }
  return null;
}

/**
 * Serves an MCP-compliant OAuth 2.1 Client ID Metadata Document (CIMD) at
 * `GET /oauth/client-metadata.json` for providers with `client_id_metadata_document_supported: true`.
 */
export function handleClientMetadataRequest(request: Request, env: ApiEnv): Response {
  const apiBase = getApiBaseUrl(request, env);
  const clientId = resolveOAuthClientMetadataUrl(env) ?? `${apiBase}/oauth/client-metadata.json`;
  const redirectUris = Array.from(
    new Set([
      `${apiBase}/api/v1/integrations/mcp/oauth/callback`,
      "http://127.0.0.1:8787/api/v1/integrations/mcp/oauth/callback",
      "http://localhost:8787/api/v1/integrations/mcp/oauth/callback",
    ]),
  );

  return Response.json(
    {
      client_id: clientId,
      client_name: "TrackerDo",
      client_uri: getWebOrigin(env),
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}

function redirectToIntegrations(env: ApiEnv, params: Record<string, string>): Response {
  const qs = new URLSearchParams(params);
  return Response.redirect(`${getWebOrigin(env)}/integrations?${qs.toString()}`, 302);
}

async function resolveSessionUser(request: Request, env: ApiEnv) {
  const auth = createAuth(env);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return null;
  const activeOrganizationId =
    (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
  return {
    id: session.user.id,
    activeOrganizationId,
  };
}

async function handleProviderOAuthStart(
  request: Request,
  env: ApiEnv,
  provider: OAuthProvider,
): Promise<Response> {
  const user = await resolveSessionUser(request, env);
  if (!user) {
    return redirectToIntegrations(env, {
      oauth_error: "Please sign in before connecting a source.",
    });
  }

  const apiBase = getApiBaseUrl(request, env);
  const rawRedirectUri = `${apiBase}/api/v1/integrations/oauth/${provider}/callback`;
  // Spotify enforces RFC 8252 loopback IP literals (127.0.0.1) and rejects http://localhost
  const redirectUri =
    provider === "spotify"
      ? rawRedirectUri.replace(/^http:\/\/localhost(?=[:/]|$)/i, "http://127.0.0.1")
      : rawRedirectUri;
  const state = crypto.randomUUID();

  const reqUrl = new URL(request.url);
  const rawDisplayName = reqUrl.searchParams.get("displayName")?.trim() || null;
  const rawOwnerProjectId = reqUrl.searchParams.get("ownerProjectId")?.trim() || null;
  const ownerProjectId =
    provider === "spotify"
      ? null
      : rawOwnerProjectId && rawOwnerProjectId !== "all" && rawOwnerProjectId !== "inbox"
        ? rawOwnerProjectId
        : null;
  const rawScope = reqUrl.searchParams.get("scope");
  const scope: "global" | "project" =
    provider === "spotify"
      ? "global"
      : rawScope === "project" && ownerProjectId
        ? "project"
        : "global";

  const pending: ProviderOAuthPendingState = {
    userId: user.id,
    organizationId: user.activeOrganizationId,
    provider,
    redirectUri,
    displayName: rawDisplayName,
    scope,
    ownerProjectId,
  };

  if (provider === "github") {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
      return redirectToIntegrations(env, {
        oauth_error:
          "GitHub OAuth is not configured on this server (set GITHUB_CLIENT_ID & GITHUB_CLIENT_SECRET) — use a Personal Access Token instead.",
      });
    }
    await env.SESSION_KV.put(providerOAuthStateKey(state), JSON.stringify(pending), {
      expirationTtl: 600,
    });
    const authUrl = new URL("https://github.com/login/oauth/authorize");
    authUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", "repo read:user");
    authUrl.searchParams.set("state", state);
    return Response.redirect(authUrl.toString(), 302);
  }

  if (provider === "jira") {
    if (!env.ATLASSIAN_CLIENT_ID || !env.ATLASSIAN_CLIENT_SECRET) {
      return redirectToIntegrations(env, {
        oauth_error:
          "Atlassian OAuth is not configured on this server (set ATLASSIAN_CLIENT_ID & ATLASSIAN_CLIENT_SECRET) — use a Jira API Token instead.",
      });
    }
    await env.SESSION_KV.put(providerOAuthStateKey(state), JSON.stringify(pending), {
      expirationTtl: 600,
    });
    const authUrl = new URL("https://auth.atlassian.com/authorize");
    authUrl.searchParams.set("audience", "api.atlassian.com");
    authUrl.searchParams.set("client_id", env.ATLASSIAN_CLIENT_ID);
    authUrl.searchParams.set("scope", "read:jira-work read:jira-user offline_access");
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("prompt", "consent");
    return Response.redirect(authUrl.toString(), 302);
  }

  if (provider === "slack") {
    if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET) {
      return redirectToIntegrations(env, {
        oauth_error:
          "Slack OAuth is not configured on this server (set SLACK_CLIENT_ID & SLACK_CLIENT_SECRET) — use a Slack Bot Token or Incoming Webhook instead.",
      });
    }
    await env.SESSION_KV.put(providerOAuthStateKey(state), JSON.stringify(pending), {
      expirationTtl: 600,
    });
    const authUrl = new URL("https://slack.com/oauth/v2/authorize");
    authUrl.searchParams.set("client_id", env.SLACK_CLIENT_ID);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set(
      "scope",
      "app_mentions:read,channels:read,chat:write,commands,groups:read,im:history,im:read,im:write,users:read,users:read.email",
    );
    authUrl.searchParams.set("state", state);
    return Response.redirect(authUrl.toString(), 302);
  }

  if (provider === "spotify") {
    if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) {
      return redirectToIntegrations(env, {
        oauth_error:
          "Spotify OAuth is not configured on this server (set SPOTIFY_CLIENT_ID & SPOTIFY_CLIENT_SECRET) — you can still paste any Spotify playlist URL to use the built-in Focus Embed Player.",
      });
    }
    await env.SESSION_KV.put(providerOAuthStateKey(state), JSON.stringify(pending), {
      expirationTtl: 600,
    });
    const authUrl = new URL("https://accounts.spotify.com/authorize");
    authUrl.searchParams.set("client_id", env.SPOTIFY_CLIENT_ID);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", SPOTIFY_OAUTH_SCOPES);
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("show_dialog", "false");
    return Response.redirect(authUrl.toString(), 302);
  }

  // Google Tasks
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return redirectToIntegrations(env, {
      oauth_error:
        "Google OAuth is not configured on this server (set GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET) — use an access token instead.",
    });
  }
  await env.SESSION_KV.put(providerOAuthStateKey(state), JSON.stringify(pending), {
    expirationTtl: 600,
  });
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", "https://www.googleapis.com/auth/tasks.readonly");
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");
  authUrl.searchParams.set("state", state);
  return Response.redirect(authUrl.toString(), 302);
}

async function handleProviderOAuthCallback(
  request: Request,
  env: ApiEnv,
  provider: OAuthProvider,
): Promise<Response> {
  const url = new URL(request.url);
  const errorParam = url.searchParams.get("error");
  if (errorParam) {
    return redirectToIntegrations(env, {
      oauth_error: url.searchParams.get("error_description") || errorParam,
    });
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code) {
    return redirectToIntegrations(env, { oauth_error: "Missing OAuth code." });
  }

  let pending: ProviderOAuthPendingState | null = null;
  if (state) {
    const stateRaw = await env.SESSION_KV.get(providerOAuthStateKey(state));
    if (!stateRaw) {
      return redirectToIntegrations(env, {
        oauth_error: "OAuth session expired. Please try again.",
      });
    }
    await env.SESSION_KV.delete(providerOAuthStateKey(state));
    pending = JSON.parse(stateRaw) as ProviderOAuthPendingState;
    if (pending.provider !== provider) {
      return redirectToIntegrations(env, { oauth_error: "OAuth provider mismatch." });
    }
  } else if (provider !== "slack") {
    return redirectToIntegrations(env, { oauth_error: "Missing OAuth code or state." });
  }

  const db = drizzle(env.DB, { schema });
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    if (provider === "github") {
      if (!pending) return redirectToIntegrations(env, { oauth_error: "Missing OAuth state." });
      const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          client_id: env.GITHUB_CLIENT_ID,
          client_secret: env.GITHUB_CLIENT_SECRET,
          code,
          redirect_uri: pending.redirectUri,
        }),
      });
      const tokenJson = (await tokenRes.json()) as {
        access_token?: string;
        scope?: string;
        error_description?: string;
      };
      if (!tokenJson.access_token) {
        throw new Error(tokenJson.error_description || "GitHub did not return an access token");
      }
      const creds: StoredOAuthCredentials = {
        kind: "oauth",
        accessToken: tokenJson.access_token,
        scope: tokenJson.scope ?? null,
      };
      const githubLogin = await fetchGitHubViewerLogin({
        Authorization: `Bearer ${tokenJson.access_token}`,
      });
      const githubConfigJson = JSON.stringify({
        authMode: "oauth",
        login: githubLogin,
        days: 30,
        includeIssues: true,
      });
      const githubDisplayName = pending.displayName?.trim() || "GitHub Issues & PRs";
      const githubOwnerProjectId = pending.ownerProjectId ?? null;
      const githubScope = pending.scope ?? (githubOwnerProjectId ? "project" : "global");
      const [savedGitHub] = await db
        .insert(integrations)
        .values({
          userId: pending.userId,
          organizationId: pending.organizationId,
          provider: "github",
          displayName: githubDisplayName,
          status: "connected",
          scope: githubScope,
          ownerProjectId: githubOwnerProjectId,
          endpointUrl: "https://api.github.com/graphql",
          encryptedCredentials: JSON.stringify(creds),
          configJson: githubConfigJson,
        })
        .onConflictDoUpdate({
          target: [integrations.userId, integrations.provider, integrations.displayName],
          set: {
            status: "connected",
            scope: githubScope,
            ownerProjectId: githubOwnerProjectId,
            endpointUrl: "https://api.github.com/graphql",
            encryptedCredentials: JSON.stringify(creds),
            configJson: githubConfigJson,
            updatedAt: new Date(),
          },
        })
        .returning({
          id: integrations.id,
          provider: integrations.provider,
          displayName: integrations.displayName,
        });
      if (savedGitHub) {
        await ensureOAuthProjectBinding(env.DB, pending.userId, savedGitHub, githubOwnerProjectId);
      }
      return redirectToIntegrations(env, { connected: "github", name: githubDisplayName });
    }

    if (provider === "jira") {
      if (!pending) return redirectToIntegrations(env, { oauth_error: "Missing OAuth state." });
      const tokenRes = await fetch("https://auth.atlassian.com/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          client_id: env.ATLASSIAN_CLIENT_ID,
          client_secret: env.ATLASSIAN_CLIENT_SECRET,
          code,
          redirect_uri: pending.redirectUri,
        }),
      });
      const tokenJson = (await tokenRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
        error_description?: string;
      };
      if (!tokenJson.access_token) {
        throw new Error(tokenJson.error_description || "Atlassian did not return an access token");
      }

      // Resolve Jira Cloud site & cloudId
      let cloudId: string | null = null;
      let siteUrl: string | null = null;
      let siteName = "Jira Cloud";
      const resList = await fetch("https://api.atlassian.com/oauth/token/accessible-resources", {
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
          Accept: "application/json",
        },
      });
      if (resList.ok) {
        const sites = (await resList.json()) as Array<{ id: string; url: string; name?: string }>;
        if (sites[0]) {
          cloudId = sites[0].id;
          siteUrl = sites[0].url;
          siteName = sites[0].name ? `Jira · ${sites[0].name}` : "Jira Cloud";
        }
      }

      const creds: StoredOAuthCredentials = {
        kind: "oauth",
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token ?? null,
        tokenEndpoint: "https://auth.atlassian.com/oauth/token",
        clientId: env.ATLASSIAN_CLIENT_ID ?? null,
        clientSecret: env.ATLASSIAN_CLIENT_SECRET ?? null,
        expiresAt: tokenJson.expires_in ? nowSec + tokenJson.expires_in : null,
        scope: tokenJson.scope ?? null,
      };
      const jiraDisplayName = pending.displayName?.trim() || siteName;
      const jiraOwnerProjectId = pending.ownerProjectId ?? null;
      const jiraScope = pending.scope ?? (jiraOwnerProjectId ? "project" : "global");
      const [savedJira] = await db
        .insert(integrations)
        .values({
          userId: pending.userId,
          organizationId: pending.organizationId,
          provider: "jira",
          displayName: jiraDisplayName,
          status: "connected",
          scope: jiraScope,
          ownerProjectId: jiraOwnerProjectId,
          endpointUrl: siteUrl,
          encryptedCredentials: JSON.stringify(creds),
          configJson: JSON.stringify({ authMode: "oauth", cloudId }),
        })
        .onConflictDoUpdate({
          target: [integrations.userId, integrations.provider, integrations.displayName],
          set: {
            status: "connected",
            scope: jiraScope,
            ownerProjectId: jiraOwnerProjectId,
            endpointUrl: siteUrl,
            encryptedCredentials: JSON.stringify(creds),
            configJson: JSON.stringify({ authMode: "oauth", cloudId }),
            updatedAt: new Date(),
          },
        })
        .returning({
          id: integrations.id,
          provider: integrations.provider,
          displayName: integrations.displayName,
        });
      if (savedJira) {
        await ensureOAuthProjectBinding(env.DB, pending.userId, savedJira, jiraOwnerProjectId);
      }
      return redirectToIntegrations(env, { connected: "jira", name: jiraDisplayName });
    }

    if (provider === "slack") {
      const formParams = new URLSearchParams({
        client_id: env.SLACK_CLIENT_ID ?? "",
        client_secret: env.SLACK_CLIENT_SECRET ?? "",
        code,
      });
      if (pending?.redirectUri) {
        formParams.set("redirect_uri", pending.redirectUri);
      }

      const tokenRes = await fetch("https://slack.com/api/oauth.v2.access", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: formParams.toString(),
      });
      const tokenJson = (await tokenRes.json()) as {
        ok?: boolean;
        access_token?: string;
        scope?: string;
        bot_user_id?: string;
        authed_user?: { id?: string };
        team?: { id?: string; name?: string };
        error?: string;
      };
      if (!tokenJson.ok || !tokenJson.access_token) {
        throw new Error(tokenJson.error || "Slack OAuth did not return an access_token");
      }

      const slackCfg = { token: tokenJson.access_token };
      const userInfo = tokenJson.authed_user?.id
        ? await getSlackUserInfo(slackCfg, tokenJson.authed_user.id).catch(() => null)
        : null;

      // Resolve TrackerDo user: OAuth state -> active session cookie -> matching Slack email
      let targetUserId = pending?.userId ?? null;
      let targetOrgId = pending?.organizationId ?? null;
      if (!targetUserId) {
        const sessionUser = await resolveSessionUser(request, env);
        if (sessionUser) {
          targetUserId = sessionUser.id;
          targetOrgId = sessionUser.activeOrganizationId;
        }
      }
      if (!targetUserId && userInfo?.email) {
        const [matched] = await db
          .select({ id: userTable.id })
          .from(userTable)
          .where(eq(userTable.email, userInfo.email.toLowerCase().trim()))
          .limit(1);
        if (matched) {
          targetUserId = matched.id;
        }
      }

      if (!targetUserId) {
        return redirectToIntegrations(env, {
          oauth_error:
            "Please sign in to TrackerDo first (or sign up with your Slack email), then click Add to Slack.",
        });
      }

      const creds: StoredOAuthCredentials = {
        kind: "oauth",
        accessToken: tokenJson.access_token,
        refreshToken: null,
        tokenEndpoint: null,
        clientId: env.SLACK_CLIENT_ID ?? null,
        clientSecret: env.SLACK_CLIENT_SECRET ?? null,
        expiresAt: null,
        scope: tokenJson.scope ?? null,
      };
      const displayName =
        pending?.displayName?.trim() ||
        (tokenJson.team?.name ? `Slack (${tokenJson.team.name})` : "Slack");
      const slackOwnerProjectId = pending?.ownerProjectId ?? null;
      const slackScope = pending?.scope ?? (slackOwnerProjectId ? "project" : "global");
      const slackCfgJson = JSON.stringify({
        authMode: "oauth",
        teamId: tokenJson.team?.id ?? null,
        teamName: tokenJson.team?.name ?? null,
        botUserId: tokenJson.bot_user_id ?? null,
        authedUserId: tokenJson.authed_user?.id ?? null,
      });
      const [savedIntegration] = await db
        .insert(integrations)
        .values({
          userId: targetUserId,
          organizationId: targetOrgId,
          provider: "slack",
          displayName,
          status: "connected",
          scope: slackScope,
          ownerProjectId: slackOwnerProjectId,
          endpointUrl: "https://slack.com/api",
          encryptedCredentials: JSON.stringify(creds),
          configJson: slackCfgJson,
        })
        .onConflictDoUpdate({
          target: [integrations.userId, integrations.provider, integrations.displayName],
          set: {
            status: "connected",
            scope: slackScope,
            ownerProjectId: slackOwnerProjectId,
            encryptedCredentials: JSON.stringify(creds),
            configJson: slackCfgJson,
            updatedAt: new Date(),
          },
        })
        .returning({
          id: integrations.id,
          provider: integrations.provider,
          displayName: integrations.displayName,
        });
      if (savedIntegration) {
        await ensureOAuthProjectBinding(
          env.DB,
          targetUserId,
          savedIntegration,
          slackOwnerProjectId,
          { slackTeamId: tokenJson.team?.id ?? null },
        );
      }

      // Only remove a legacy Incoming Webhook row if it belongs to the SAME board scope and is NOT bound to other boards,
      // so installing Slack OAuth for Board A never deletes an intentional Incoming Webhook configured for Board B.
      if (savedIntegration?.id) {
        const otherSlackRows = await db
          .select({
            id: integrations.id,
            ownerProjectId: integrations.ownerProjectId,
            endpointUrl: integrations.endpointUrl,
            configJson: integrations.configJson,
          })
          .from(integrations)
          .where(
            and(
              eq(integrations.userId, targetUserId),
              eq(integrations.provider, "slack"),
              ne(integrations.id, savedIntegration.id),
            ),
          );
        const targetBindProjectId =
          slackOwnerProjectId ?? (await ensureUserDefaultProject(env.DB, targetUserId)).id;
        for (const oldRow of otherSlackRows) {
          const isWebhook = Boolean(
            oldRow.endpointUrl?.includes("hooks.slack.com") ||
              oldRow.configJson?.includes("hooks.slack.com") ||
              oldRow.configJson?.includes('"authMode":"webhook"'),
          );
          if (!isWebhook) continue;
          const sameOwnerScope = (oldRow.ownerProjectId ?? null) === slackOwnerProjectId;
          if (!sameOwnerScope) continue;
          const oldBindings = await db
            .select({ projectId: projectIntegrations.projectId })
            .from(projectIntegrations)
            .where(
              and(
                eq(projectIntegrations.userId, targetUserId),
                eq(projectIntegrations.integrationId, oldRow.id),
              ),
            );
          const boundToOtherProject = oldBindings.some((b) => b.projectId !== targetBindProjectId);
          if (!boundToOtherProject) {
            await db
              .delete(integrations)
              .where(eq(integrations.id, oldRow.id))
              .catch(() => undefined);
          }
        }
      }

      // Auto-link the installing Slack user immediately so App Home & /trackerdo work right away
      if (tokenJson.team?.id && tokenJson.authed_user?.id) {
        const now = new Date();
        await db
          .insert(slackUserLinks)
          .values({
            userId: targetUserId,
            integrationId: savedIntegration?.id ?? null,
            slackTeamId: tokenJson.team.id,
            slackUserId: tokenJson.authed_user.id,
            slackEmail: userInfo?.email?.toLowerCase().trim() ?? null,
            slackDisplayName: userInfo?.displayName ?? null,
            linkedAt: now,
            lastActiveAt: now,
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [slackUserLinks.slackTeamId, slackUserLinks.slackUserId],
            set: {
              userId: targetUserId,
              integrationId: savedIntegration?.id ?? null,
              slackEmail: userInfo?.email?.toLowerCase().trim() ?? null,
              slackDisplayName: userInfo?.displayName ?? null,
              lastActiveAt: now,
              updatedAt: now,
            },
          })
          .catch(() => undefined);

        // Send instant welcome DM so the user immediately sees TrackerDo inside Slack
        await sendSlackMessage(slackCfg, {
          target: tokenJson.authed_user.id,
          text: "🎉 *TrackerDo is connected and auto-configured!* Open the *Home* tab above for your dashboard, type `/trackerdo help`, or reply here anytime to add tasks, log work, or ask AI Brain.",
        }).catch(() => undefined);
      }

      return redirectToIntegrations(env, { connected: "slack", name: displayName });
    }

    if (provider === "spotify") {
      if (!pending) return redirectToIntegrations(env, { oauth_error: "Missing OAuth state." });
      const clientId = env.SPOTIFY_CLIENT_ID ?? "";
      const clientSecret = env.SPOTIFY_CLIENT_SECRET ?? "";
      const tokenRes = await fetch("https://accounts.spotify.com/api/token", {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: pending.redirectUri,
        }).toString(),
      });
      const tokenJson = (await tokenRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        scope?: string;
        error_description?: string;
        error?: string;
      };
      if (!tokenJson.access_token) {
        throw new Error(
          tokenJson.error_description ||
            tokenJson.error ||
            "Spotify did not return an access token",
        );
      }

      const profile = await fetchSpotifyProfile(tokenJson.access_token).catch(() => ({
        id: "spotify",
        displayName: "Spotify",
        email: null,
        product: "unknown" as const,
        imageUrl: null,
      }));

      const creds: StoredOAuthCredentials = {
        kind: "oauth",
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token ?? null,
        tokenEndpoint: "https://accounts.spotify.com/api/token",
        clientId: clientId || null,
        clientSecret: clientSecret || null,
        expiresAt: tokenJson.expires_in ? nowSec + tokenJson.expires_in : null,
        scope: tokenJson.scope ?? null,
      };
      const displayName =
        profile.displayName && profile.displayName !== "Spotify"
          ? `Spotify (${profile.displayName})`
          : "Spotify";
      const configJson = JSON.stringify({
        authMode: "oauth",
        spotifyUserId: profile.id,
        spotifyDisplayName: profile.displayName,
        product: profile.product,
        avatarUrl: profile.imageUrl,
      });

      await db
        .insert(integrations)
        .values({
          userId: pending.userId,
          organizationId: pending.organizationId,
          provider: "spotify",
          displayName,
          status: "connected",
          endpointUrl: "https://api.spotify.com/v1",
          encryptedCredentials: JSON.stringify(creds),
          configJson,
        })
        .onConflictDoUpdate({
          target: [integrations.userId, integrations.provider, integrations.displayName],
          set: {
            status: "connected",
            endpointUrl: "https://api.spotify.com/v1",
            encryptedCredentials: JSON.stringify(creds),
            configJson,
            updatedAt: new Date(),
          },
        });
      return redirectToIntegrations(env, { connected: "spotify", name: displayName });
    }

    // Google Tasks
    if (!pending) return redirectToIntegrations(env, { oauth_error: "Missing OAuth state." });
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: env.GOOGLE_CLIENT_ID ?? "",
        client_secret: env.GOOGLE_CLIENT_SECRET ?? "",
        code,
        redirect_uri: pending.redirectUri,
      }).toString(),
    });
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
      error_description?: string;
    };
    if (!tokenJson.access_token) {
      throw new Error(tokenJson.error_description || "Google did not return an access token");
    }

    const creds: StoredOAuthCredentials = {
      kind: "oauth",
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token ?? null,
      tokenEndpoint: "https://oauth2.googleapis.com/token",
      clientId: env.GOOGLE_CLIENT_ID ?? null,
      clientSecret: env.GOOGLE_CLIENT_SECRET ?? null,
      expiresAt: tokenJson.expires_in ? nowSec + tokenJson.expires_in : null,
      scope: tokenJson.scope ?? null,
    };
    const gtasksDisplayName = pending.displayName?.trim() || "Google Tasks";
    const gtasksOwnerProjectId = pending.ownerProjectId ?? null;
    const gtasksScope = pending.scope ?? (gtasksOwnerProjectId ? "project" : "global");
    const [savedGtasks] = await db
      .insert(integrations)
      .values({
        userId: pending.userId,
        organizationId: pending.organizationId,
        provider: "gtasks",
        displayName: gtasksDisplayName,
        status: "connected",
        scope: gtasksScope,
        ownerProjectId: gtasksOwnerProjectId,
        endpointUrl:
          "https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false&maxResults=30",
        encryptedCredentials: JSON.stringify(creds),
        configJson: JSON.stringify({ authMode: "oauth" }),
      })
      .onConflictDoUpdate({
        target: [integrations.userId, integrations.provider, integrations.displayName],
        set: {
          status: "connected",
          scope: gtasksScope,
          ownerProjectId: gtasksOwnerProjectId,
          encryptedCredentials: JSON.stringify(creds),
          configJson: JSON.stringify({ authMode: "oauth" }),
          updatedAt: new Date(),
        },
      })
      .returning({
        id: integrations.id,
        provider: integrations.provider,
        displayName: integrations.displayName,
      });
    if (savedGtasks) {
      await ensureOAuthProjectBinding(env.DB, pending.userId, savedGtasks, gtasksOwnerProjectId);
    }
    return redirectToIntegrations(env, { connected: "gtasks", name: gtasksDisplayName });
  } catch (err) {
    return redirectToIntegrations(env, {
      oauth_error: err instanceof Error ? err.message : "OAuth callback failed",
    });
  }
}

async function handleMcpOAuthCallback(request: Request, env: ApiEnv): Promise<Response> {
  const url = new URL(request.url);
  const errorParam = url.searchParams.get("error");
  if (errorParam) {
    return redirectToIntegrations(env, {
      oauth_error: url.searchParams.get("error_description") || errorParam,
    });
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) {
    return redirectToIntegrations(env, { oauth_error: "Missing MCP OAuth code or state." });
  }

  const stateRaw = await env.SESSION_KV.get(mcpOAuthStateKey(state));
  if (!stateRaw) {
    return redirectToIntegrations(env, {
      oauth_error: "MCP OAuth session expired. Please retry connecting.",
    });
  }
  await env.SESSION_KV.delete(mcpOAuthStateKey(state));

  const pending = JSON.parse(stateRaw) as McpOAuthPendingState;
  const activeUser = await resolveSessionUser(request, env);
  if (!activeUser || activeUser.id !== pending.userId) {
    return redirectToIntegrations(env, {
      oauth_error:
        "OAuth session mismatch. Please sign in to the same TrackerDo account and try connecting again.",
    });
  }

  const allowLocalHttp = isLocalApiOrigin(env.BETTER_AUTH_URL);
  const nowSec = Math.floor(Date.now() / 1000);

  try {
    assertSafeExternalUrl(pending.tokenEndpoint, {
      allowLocalHttp,
      label: "OAuth token endpoint",
    });
    assertSafeExternalUrl(pending.endpointUrl, {
      allowLocalHttp,
      label: "MCP endpoint URL",
    });

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: pending.redirectUri,
      client_id: pending.clientId,
      code_verifier: pending.codeVerifier,
      resource: pending.resource,
    });
    if (pending.clientSecret) {
      body.set("client_secret", pending.clientSecret);
    }

    const tokenRes = await fetch(pending.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: body.toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text().catch(() => "");
      throw new Error(`MCP token exchange failed (${tokenRes.status}): ${errText.slice(0, 180)}`);
    }

    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      scope?: string;
    };
    if (!tokenJson.access_token) {
      throw new Error("MCP OAuth server did not return an access_token");
    }

    const creds: StoredOAuthCredentials = {
      kind: "oauth",
      accessToken: tokenJson.access_token,
      refreshToken: tokenJson.refresh_token ?? null,
      tokenEndpoint: pending.tokenEndpoint,
      clientId: pending.clientId,
      clientSecret: pending.clientSecret,
      expiresAt: tokenJson.expires_in ? nowSec + tokenJson.expires_in : null,
      scope: tokenJson.scope ?? null,
      resource: pending.resource,
    };
    const serializedCreds = JSON.stringify(creds);

    // Discover MCP tools immediately so user can pick any exposed tool
    let discoveredTools: DiscoveredMcpTool[] = [];
    try {
      discoveredTools = await discoverMcpTools(pending.endpointUrl, serializedCreds, {
        allowLocalHttp,
      });
    } catch {
      discoveredTools = [];
    }

    const selectedTool = resolveValidMcpTool(pending.preferredToolName, discoveredTools);

    const db = drizzle(env.DB, { schema });
    const mcpOwnerProjectId = pending.ownerProjectId ?? null;
    const mcpScope = pending.scope ?? (mcpOwnerProjectId ? "project" : "global");

    // If connecting T3 Code via MCP PKCE OAuth, store as native `t3code` coding-agent provider
    if (pending.provider === "t3code") {
      const discovery = await discoverT3CodeWorkspace({
        endpointUrl: pending.endpointUrl,
        rawCredentials: serializedCreds,
        allowLocalHttp,
      }).catch(() => null);
      const toolNames = discovery?.toolNames ?? discoveredTools.map((t) => t.name);
      const accessLevel =
        toolNames.length > 0
          ? toolNames.includes("t3_thread_launch")
            ? "full"
            : "read_only"
          : null;
      const t3ConfigJson = JSON.stringify({
        authMode: "oauth",
        endpointUrl: pending.endpointUrl,
        environments: discovery?.environments ?? [],
        projects: discovery?.projects ?? [],
        providers: discovery?.providers ?? [],
        runtimeModes: discovery?.runtimeModes ?? [],
        toolNames,
        accessLevel,
        unauthenticatedWarning: false,
      });
      const encryptedCreds = await encryptCredential(serializedCreds, getEncryptionSecret(env));
      const [savedT3] = await db
        .insert(integrations)
        .values({
          userId: pending.userId,
          organizationId: pending.organizationId,
          provider: "t3code",
          displayName: pending.displayName,
          status: "connected",
          scope: mcpScope,
          ownerProjectId: mcpOwnerProjectId,
          endpointUrl: pending.endpointUrl,
          encryptedCredentials: encryptedCreds,
          configJson: t3ConfigJson,
        })
        .onConflictDoUpdate({
          target: [integrations.userId, integrations.provider, integrations.displayName],
          set: {
            status: "connected",
            scope: mcpScope,
            ownerProjectId: mcpOwnerProjectId,
            endpointUrl: pending.endpointUrl,
            encryptedCredentials: encryptedCreds,
            configJson: t3ConfigJson,
            updatedAt: new Date(),
          },
        })
        .returning({
          id: integrations.id,
          provider: integrations.provider,
          displayName: integrations.displayName,
        });
      if (savedT3) {
        await ensureOAuthProjectBinding(env.DB, pending.userId, savedT3, mcpOwnerProjectId);
      }
      return redirectToIntegrations(env, {
        connected: "t3code",
        name: pending.displayName,
      });
    }

    const configJson = JSON.stringify({
      authMode: "oauth",
      tools: discoveredTools,
    });

    const [savedMcp] = await db
      .insert(integrations)
      .values({
        userId: pending.userId,
        organizationId: pending.organizationId,
        provider: "mcp",
        displayName: pending.displayName,
        status: "connected",
        scope: mcpScope,
        ownerProjectId: mcpOwnerProjectId,
        endpointUrl: pending.endpointUrl,
        toolName: selectedTool,
        encryptedCredentials: serializedCreds,
        configJson,
      })
      .onConflictDoUpdate({
        target: [integrations.userId, integrations.provider, integrations.displayName],
        set: {
          status: "connected",
          scope: mcpScope,
          ownerProjectId: mcpOwnerProjectId,
          endpointUrl: pending.endpointUrl,
          toolName: selectedTool,
          encryptedCredentials: serializedCreds,
          configJson,
          updatedAt: new Date(),
        },
      })
      .returning({
        id: integrations.id,
        provider: integrations.provider,
        displayName: integrations.displayName,
      });

    // If this was a Devin MCP OAuth login, also register Devin as a native Devin provider
    // using the chosen Account Label (never overwriting other Devin accounts!)
    const isDevinMcp = /mcp\.devin\.ai/i.test(pending.endpointUrl);
    if (isDevinMcp) {
      const nativeDevinName =
        pending.displayName.replace(/\s*\(MCP\)\s*$/i, "").trim() || "Devin AI";
      const [savedDevin] = await db
        .insert(integrations)
        .values({
          userId: pending.userId,
          organizationId: pending.organizationId,
          provider: "devin",
          displayName: nativeDevinName,
          status: "connected",
          scope: mcpScope,
          ownerProjectId: mcpOwnerProjectId,
          endpointUrl: "https://api.devin.ai",
          encryptedCredentials: serializedCreds,
          configJson: JSON.stringify({
            authMode: "oauth",
            baseUrl: "https://api.devin.ai",
          }),
        })
        .onConflictDoUpdate({
          target: [integrations.userId, integrations.provider, integrations.displayName],
          set: {
            status: "connected",
            scope: mcpScope,
            ownerProjectId: mcpOwnerProjectId,
            endpointUrl: "https://api.devin.ai",
            encryptedCredentials: serializedCreds,
            configJson: JSON.stringify({
              authMode: "oauth",
              baseUrl: "https://api.devin.ai",
            }),
            updatedAt: new Date(),
          },
        })
        .returning({
          id: integrations.id,
          provider: integrations.provider,
          displayName: integrations.displayName,
        });
      if (savedDevin) {
        await ensureOAuthProjectBinding(env.DB, pending.userId, savedDevin, mcpOwnerProjectId);
      }
      return redirectToIntegrations(env, {
        connected: "devin",
        name: nativeDevinName,
      });
    }

    if (savedMcp) {
      await ensureOAuthProjectBinding(env.DB, pending.userId, savedMcp, mcpOwnerProjectId);
    }

    return redirectToIntegrations(env, {
      connected: "mcp",
      name: pending.displayName,
    });
  } catch (err) {
    return redirectToIntegrations(env, {
      oauth_error: err instanceof Error ? err.message : "MCP OAuth connection failed",
    });
  }
}

export async function handleIntegrationOAuthRequest(
  request: Request,
  env: ApiEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "GET" && path === "/api/v1/integrations/mcp/oauth/callback") {
    return handleMcpOAuthCallback(request, env);
  }

  const startMatch =
    /^\/api\/v1\/integrations\/oauth\/(github|jira|gtasks|slack|spotify)\/start$/.exec(path);
  if (request.method === "GET" && startMatch) {
    return handleProviderOAuthStart(request, env, startMatch[1] as OAuthProvider);
  }

  const cbMatch =
    /^\/api\/v1\/integrations\/oauth\/(github|jira|gtasks|slack|spotify)\/callback$/.exec(path);
  if (request.method === "GET" && cbMatch) {
    return handleProviderOAuthCallback(request, env, cbMatch[1] as OAuthProvider);
  }

  return null;
}
