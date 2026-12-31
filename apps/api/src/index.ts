import { TrackerDoApi } from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import { DbService, teamFeedItems } from "@trackerdo/db";
import { isLocalApiOrigin } from "@trackerdo/integrations";
import { drizzle } from "drizzle-orm/d1";
import { Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder, HttpApiScalar } from "effect/http-api";
import { runDueAgentSchedulesCron } from "./agent-runner.js";
import { handleAlexaOAuthAuthorize, handleAlexaOAuthToken, handleAlexaWebhook } from "./alexa.js";
import { expireAndRemindApprovalsCron } from "./approvals.js";
import { createAuth, getTrustedOrigins } from "./auth.js";
import {
  cleanupAuthSecurityStateCron,
  runAutoSourceSyncCron,
  runWeeklyDigestCron,
} from "./cron.js";
import { getEncryptionSecret } from "./crypto.js";
import { syncActiveDevinBotsCron } from "./devin-bots.js";
import {
  handleDevinBotStreamRequest,
  handleDevinStreamOrAttachmentRequest,
} from "./devin-stream.js";
import { type ApiEnv, AppEnv, type IngestQueueMessage, type RequestMeta } from "./env.js";
import { handleExportRequest } from "./exports.js";
import { AgentHandlers } from "./handlers/agents.js";
import { AlexaHandlers } from "./handlers/alexa.js";
import { SessionAuthLayer } from "./handlers/auth-middleware.js";
import { BillingHandlers } from "./handlers/billing.js";
import { CalendarHandlers } from "./handlers/calendar.js";
import { DevinHandlers } from "./handlers/devin.js";
import { DevinBotHandlers } from "./handlers/devin-bots.js";
import { NotificationHandlers } from "./handlers/notifications.js";
import { PreferencesHandlers } from "./handlers/preferences.js";
import { ProjectHandlers } from "./handlers/projects.js";
import { SearchHandlers } from "./handlers/search.js";
import { SlackBotHandlers } from "./handlers/slack-bot.js";
import { SpotifyHandlers } from "./handlers/spotify.js";
import { ExportHandlers, IntegrationHandlers, TaskHandlers } from "./handlers/stubs.js";
import { SystemHandlers } from "./handlers/system.js";
import { TeamHandlers } from "./handlers/team.js";
import { WorklogHandlers } from "./handlers/worklogs.js";
import { syncActiveDevinSessionsCron } from "./integration-helpers.js";
import {
  handleAuthorizationServerMetadata,
  handleMcpFavicon,
  handleMcpPreflight,
  handleOAuthAuthorize,
  handleOAuthDynamicClientRegister,
  handleOAuthRevoke,
  handleOAuthToken,
  handleProtectedResourceMetadata,
  isMcpPublicCorsPath,
} from "./mcp-oauth-server.js";
import { handleMcpRequest, handleMcpRootInfo } from "./mcp-server.js";
import {
  handleClientMetadataRequest,
  handleIntegrationOAuthRequest,
} from "./oauth-integrations.js";
import { handlePolarCheckout, handlePolarPortal, handlePolarWebhook } from "./polar.js";
import { cleanupExpiredSessionMediaCron } from "./session-media.js";
import {
  attachAuthSecurityHeaders,
  guardAuthRequest,
  handleSignupChallengeRequest,
} from "./signup-security.js";
import {
  handleSlackCommandsWebhook,
  handleSlackEventsWebhook,
  handleSlackInteractionsWebhook,
  runDueSlackAutoUpdatesCron,
  runSlackEodCheckinCron,
} from "./slack-bot.js";
import { handleUploadRequest } from "./uploads.js";
import { handleSlackWebhook, handleTeamsWebhook } from "./webhooks.js";

export { TaskSyncWorkflow } from "./workflows/task-sync.js";
export { WorklogIndexWorkflow } from "./workflows/worklog-index.js";

function withCorsHeaders(request: Request, response: Response, env: ApiEnv): Response {
  const origin = request.headers.get("Origin");
  const trusted = getTrustedOrigins(env);
  const headers = new Headers(response.headers);
  if (!headers.has("X-Content-Type-Options")) {
    headers.set("X-Content-Type-Options", "nosniff");
  }
  if (!headers.has("Referrer-Policy")) {
    headers.set("Referrer-Policy", "no-referrer");
  }
  if (!headers.has("X-Frame-Options")) {
    headers.set("X-Frame-Options", "DENY");
  }
  if (origin && trusted.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set(
      "Access-Control-Expose-Headers",
      "Content-Disposition, Content-Range, Accept-Ranges, Content-Length, X-TrackerDo-Cache, X-TrackerDo-Export-Cache, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset",
    );
    headers.set("Vary", "Origin");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function handlePreflight(request: Request, env: ApiEnv): Response {
  const origin = request.headers.get("Origin");
  const trusted = getTrustedOrigins(env);
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, Range, X-Requested-With, X-Timezone, X-TrackerDo-Webhook-Secret, X-TrackerDo-Signup-Challenge, X-TrackerDo-Signup-Nonce, X-TrackerDo-Signup-HP, X-TrackerDo-Turnstile-Token, X-Captcha-Response, traceparent, tracestate, b3",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  });
  if (origin && trusted.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  return new Response(null, { status: 204, headers });
}

function buildApiHandler(env: ApiEnv, ctx: ExecutionContext, meta: RequestMeta) {
  const appEnvLayer = Layer.succeed(AppEnv, AppEnv.of({ env, ctx, meta }));
  const dbLayer = DbService.fromD1(env.DB);
  const baseDeps = Layer.mergeAll(appEnvLayer, dbLayer);

  const authMiddlewareLayer = SessionAuthLayer.pipe(Layer.provide(appEnvLayer));

  const apiRoutes = HttpApiBuilder.layer(TrackerDoApi, {
    openapiPath: "/openapi.json",
  }).pipe(
    Layer.provide([
      SystemHandlers,
      PreferencesHandlers,
      BillingHandlers,
      WorklogHandlers,
      CalendarHandlers,
      SearchHandlers,
      TaskHandlers,
      IntegrationHandlers,
      ProjectHandlers,
      ExportHandlers,
      TeamHandlers,
      DevinHandlers,
      DevinBotHandlers,
      NotificationHandlers,
      AgentHandlers,
      SpotifyHandlers,
      AlexaHandlers,
      SlackBotHandlers,
    ]),
    Layer.provide(authMiddlewareLayer),
    Layer.provide(baseDeps),
  );

  const docsRoute = HttpApiScalar.layer(TrackerDoApi, {
    path: "/docs",
  });

  const allRoutes = Layer.mergeAll(apiRoutes, docsRoute).pipe(
    Layer.provide(HttpServer.layerServices),
  );

  return HttpRouter.toWebHandler(allRoutes);
}

export default {
  async fetch(request: Request, env: ApiEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      if (isMcpPublicCorsPath(url.pathname)) {
        return handleMcpPreflight();
      }
      return handlePreflight(request, env);
    }

    // TrackerDo MCP Server (mcp.trackerdo.com/mcp) & OAuth 2.1 Discovery / Auth / Token endpoints
    if (
      request.method === "GET" &&
      (url.pathname === "/.well-known/oauth-protected-resource" ||
        url.pathname === "/.well-known/oauth-protected-resource/mcp")
    ) {
      return handleProtectedResourceMetadata(request, env);
    }
    if (
      request.method === "GET" &&
      (url.pathname === "/.well-known/oauth-authorization-server" ||
        url.pathname === "/.well-known/oauth-authorization-server/mcp" ||
        url.pathname === "/.well-known/openid-configuration")
    ) {
      return handleAuthorizationServerMetadata(request, env);
    }
    if (url.pathname === "/oauth/register") {
      return handleOAuthDynamicClientRegister(request, env);
    }
    if (url.pathname === "/oauth/authorize") {
      return handleOAuthAuthorize(request, env, ctx);
    }
    if (url.pathname === "/oauth/token") {
      return handleOAuthToken(request, env);
    }
    if (url.pathname === "/oauth/revoke") {
      return handleOAuthRevoke(request, env);
    }
    if (url.pathname === "/mcp" || url.pathname === "/mcp/") {
      return handleMcpRequest(request, env);
    }
    if (
      request.method === "GET" &&
      (url.pathname === "/favicon.svg" || url.pathname === "/favicon.ico")
    ) {
      return handleMcpFavicon();
    }
    if (request.method === "GET" && url.pathname === "/" && url.hostname.startsWith("mcp.")) {
      return handleMcpRootInfo(request, env);
    }

    if (request.method === "GET" && url.pathname === "/robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
        },
      });
    }

    // Mount Better Auth under /api/auth/* with anti-bot, anti-crawler, and KV rate limiting
    if (url.pathname === "/api/auth/signup-challenge") {
      const challengeRes = await handleSignupChallengeRequest(request, env);
      return withCorsHeaders(request, challengeRes, env);
    }

    if (url.pathname.startsWith("/api/auth")) {
      const { blockedResponse, rateLimit } = await guardAuthRequest(request, env, url.pathname);
      if (blockedResponse) {
        return withCorsHeaders(request, blockedResponse, env);
      }
      const auth = createAuth(env, request, ctx);
      const authRes = await auth.handler(request);
      return withCorsHeaders(request, attachAuthSecurityHeaders(authRes, rateLimit), env);
    }

    // OAuth 2.1 Client ID Metadata Document (CIMD) for remote MCP servers
    if (request.method === "GET" && url.pathname === "/oauth/client-metadata.json") {
      return handleClientMetadataRequest(request, env);
    }

    // Browser OAuth redirect & callback endpoints for GitHub, Jira, Google Tasks & Remote MCP 2.1
    if (
      url.pathname.startsWith("/api/v1/integrations/oauth/") ||
      url.pathname === "/api/v1/integrations/mcp/oauth/callback"
    ) {
      const oauthRes = await handleIntegrationOAuthRequest(request, env);
      if (oauthRes) {
        return withCorsHeaders(request, oauthRes, env);
      }
    }

    // Stream binary .xlsx and RFC-4180 .csv exports cached in R2
    if (url.pathname === "/api/v1/exports" || url.pathname === "/api/v1/exports/") {
      const exportRes = await handleExportRequest(request, env);
      return withCorsHeaders(request, exportRes, env);
    }

    // Live SSE push stream, attachment proxy & attachment upload for Devin sessions & bots
    if (url.pathname.startsWith("/api/v1/devin/bots/")) {
      const botStreamRes = await handleDevinBotStreamRequest(request, env);
      if (botStreamRes) {
        return withCorsHeaders(request, botStreamRes, env);
      }
    }
    if (url.pathname.startsWith("/api/v1/devin/sessions/")) {
      const devinRes = await handleDevinStreamOrAttachmentRequest(request, env);
      if (devinRes) {
        return withCorsHeaders(request, devinRes, env);
      }
    }

    // Authenticated personal image uploads & private R2 streaming
    if (url.pathname.startsWith("/api/v1/uploads/")) {
      const uploadRes = await handleUploadRequest(request, env);
      if (uploadRes) {
        return withCorsHeaders(request, uploadRes, env);
      }
    }

    // Interactive Slack Bot App (Events API, Slash Commands, Interactivity & Shortcuts)
    if (url.pathname === "/api/v1/slack/events") {
      return handleSlackEventsWebhook(request, env, ctx);
    }
    if (url.pathname === "/api/v1/slack/commands") {
      return handleSlackCommandsWebhook(request, env, ctx);
    }
    if (url.pathname === "/api/v1/slack/interactions") {
      return handleSlackInteractionsWebhook(request, env, ctx);
    }

    // Polar Checkout, Customer Portal & public Webhooks
    if (url.pathname === "/api/polar/checkout") {
      const checkoutRes = await handlePolarCheckout(request, env);
      return withCorsHeaders(request, checkoutRes, env);
    }
    if (url.pathname === "/api/polar/portal") {
      const portalRes = await handlePolarPortal(request, env);
      return withCorsHeaders(request, portalRes, env);
    }
    if (url.pathname === "/api/polar/webhook") {
      return handlePolarWebhook(request, env);
    }

    // Slack, MS Teams & Amazon Alexa webhooks
    if (url.pathname === "/api/v1/webhooks/slack") {
      const webhookRes = await handleSlackWebhook(request, env);
      return withCorsHeaders(request, webhookRes, env);
    }
    if (url.pathname === "/api/v1/webhooks/teams") {
      const webhookRes = await handleTeamsWebhook(request, env);
      return withCorsHeaders(request, webhookRes, env);
    }
    if (url.pathname === "/api/v1/webhooks/alexa") {
      return handleAlexaWebhook(request, env, ctx);
    }

    // Amazon Alexa OAuth 2.0 Account Linking endpoints
    if (url.pathname === "/oauth/alexa/authorize") {
      return handleAlexaOAuthAuthorize(request, env, ctx);
    }
    if (url.pathname === "/oauth/alexa/token") {
      return handleAlexaOAuthToken(request, env);
    }

    const meta: RequestMeta = {};
    const { handler, dispose } = buildApiHandler(env, ctx, meta);
    try {
      const res = await handler(request);
      const finalHeaders = new Headers(res.headers);
      if (meta.cacheStatus) {
        finalHeaders.set("X-TrackerDo-Cache", meta.cacheStatus);
      }
      const responseWithMeta = new Response(res.body, {
        status: res.status,
        statusText: res.statusText,
        headers: finalHeaders,
      });
      return withCorsHeaders(request, responseWithMeta, env);
    } finally {
      ctx.waitUntil(dispose());
    }
  },

  async queue(batch: MessageBatch<IngestQueueMessage>, env: ApiEnv): Promise<void> {
    const db = drizzle(env.DB, { schema });

    for (const message of batch.messages) {
      const body = message.body;
      try {
        if (body.kind === "index_worklog") {
          const workflowId = `idx-${body.worklogId.slice(0, 12)}-${body.contentHash.slice(0, 16)}`;
          try {
            await env.WORKLOG_INDEX_WORKFLOW.create({
              id: workflowId,
              params: {
                worklogId: body.worklogId,
                userId: body.userId,
                date: body.date,
                contentHash: body.contentHash,
              },
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : "";
            // Duplicate instance ID means this exact contentHash was already enqueued
            if (!msg.toLowerCase().includes("already exists")) {
              throw err;
            }
          }
          message.ack();
        } else if (body.kind === "team_feed_ingest") {
          await db
            .insert(teamFeedItems)
            .values({
              id: body.itemId,
              organizationId: body.organizationId,
              userId: body.userId,
              source: body.source,
              summary: body.summary,
              hoursLogged: body.hoursLogged,
              mood: body.mood,
              createdAt: new Date(),
            })
            .onConflictDoNothing();
          message.ack();
        } else {
          message.ack();
        }
      } catch {
        message.retry();
      }
    }
  },

  async scheduled(
    controller: ScheduledController,
    env: ApiEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await Promise.all([
          runDueAgentSchedulesCron(env),
          syncActiveDevinSessionsCron(env.DB, {
            encryptionSecret: getEncryptionSecret(env),
            allowLocalHttp: isLocalApiOrigin(env.BETTER_AUTH_URL),
          }),
          syncActiveDevinBotsCron(env.DB),
          runAutoSourceSyncCron(env),
          expireAndRemindApprovalsCron(env),
          runDueSlackAutoUpdatesCron(env),
          runSlackEodCheckinCron(env),
          cleanupExpiredSessionMediaCron(env),
          cleanupAuthSecurityStateCron(env),
        ]);
        if (controller.cron === "0 17 * * FRI") {
          await runWeeklyDigestCron(env);
        }
      })(),
    );
  },
};
