import * as schema from "@trackerdo/db";
import { devinBots, devinSessions, integrations } from "@trackerdo/db";
import {
  type DevinClientConfig,
  encodeT3AttachmentRef,
  fetchDevinAttachmentProxy,
  isLocalApiOrigin,
  uploadDevinAttachment,
  uploadT3CodeAttachment,
} from "@trackerdo/integrations";
import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { createAuth } from "./auth.js";
import { getEncryptionSecret } from "./crypto.js";
import { fetchDevinBotFeed } from "./devin-bots.js";
import type { ApiEnv } from "./env.js";
import {
  extractDevinClientConfig,
  fetchDevinSessionFeed,
  loadUserDevinIntegration,
  loadUserT3CodeIntegration,
} from "./integration-helpers.js";
import {
  SESSION_MEDIA_TTL_DAYS,
  storeSessionMediaToR2,
  verifySignedSessionMediaUpload,
} from "./session-media.js";

async function resolveSessionUserId(request: Request, env: ApiEnv): Promise<string | null> {
  const auth = createAuth(env);
  const session = await auth.api.getSession({ headers: request.headers });
  return session?.user?.id ?? null;
}

function feedFingerprint(feed: Awaited<ReturnType<typeof fetchDevinSessionFeed>>): string {
  const lastMsg = feed.messages[feed.messages.length - 1];
  return JSON.stringify({
    status: feed.session.status,
    statusDetail: feed.session.statusDetail,
    prs: feed.session.pullRequests.length,
    msgCount: feed.messages.length,
    lastId: lastMsg?.eventId ?? null,
    lastLen: lastMsg?.message?.length ?? 0,
    lastHead: lastMsg?.message?.slice(0, 60) ?? null,
    lastTail: lastMsg?.message?.slice(-60) ?? null,
    tokensUsed: feed.session.metadata?.tokensUsed ?? null,
    cost: feed.session.metadata?.estimatedCostUsd ?? null,
    attCount: feed.attachments.length,
  });
}

function isTerminalDevinStatus(status: string): boolean {
  const s = status.toLowerCase();
  return (
    s === "finished" || s === "stopped" || s === "completed" || s === "error" || s === "failed"
  );
}

/**
 * Handles live Server-Sent Events (SSE) push streaming, attachment proxying,
 * and file/image uploads for Devin sessions:
 * - GET  /api/v1/devin/sessions/:id/stream
 * - GET  /api/v1/devin/sessions/:id/attachment?url=...
 * - POST /api/v1/devin/sessions/:id/attachments
 */
export async function handleDevinStreamOrAttachmentRequest(
  request: Request,
  env: ApiEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  const streamMatch = /^\/api\/v1\/devin\/sessions\/([^/]+)\/stream$/.exec(path);
  const proxyMatch = /^\/api\/v1\/devin\/sessions\/([^/]+)\/attachment$/.exec(path);
  const uploadMatch = /^\/api\/v1\/devin\/sessions\/([^/]+)\/attachments$/.exec(path);
  const mediaUploadMatch = /^\/api\/v1\/devin\/sessions\/([^/]+)\/media-upload$/.exec(path);

  if (!streamMatch && !proxyMatch && !uploadMatch && !mediaUploadMatch) {
    return null;
  }

  // ── 0. On-Demand Session Screenshot / Media Upload into TrackerDo R2 (Signed URL or Auth Cookie) ──
  if (mediaUploadMatch && request.method === "POST") {
    const targetSessionId = decodeURIComponent((mediaUploadMatch[1] ?? "").trim());
    if (!targetSessionId) {
      return Response.json({ error: "Session ID is required" }, { status: 400 });
    }
    const db = drizzle(env.DB, { schema });
    const [targetSession] = await db
      .select()
      .from(devinSessions)
      .where(eq(devinSessions.id, targetSessionId))
      .limit(1);

    if (!targetSession) {
      return Response.json({ error: "Coding agent session not found" }, { status: 404 });
    }

    const expParam = url.searchParams.get("exp");
    const sigParam = url.searchParams.get("sig");
    if (expParam || sigParam) {
      const verified = await verifySignedSessionMediaUpload(env, {
        sessionRowId: targetSession.id,
        userId: targetSession.userId,
        expRaw: expParam,
        sigRaw: sigParam,
      });
      if (!verified.ok) {
        return Response.json({ error: verified.error || "Invalid upload token" }, { status: 401 });
      }
    } else {
      const authedUserId = await resolveSessionUserId(request, env);
      if (!authedUserId || authedUserId !== targetSession.userId) {
        return Response.json(
          { error: "Authentication or valid signed upload URL required" },
          { status: 401 },
        );
      }
    }

    try {
      let bytes: ArrayBuffer;
      let filename =
        url.searchParams.get("name")?.trim() ||
        request.headers.get("X-Filename")?.trim() ||
        "screenshot.png";
      let contentType = "";
      let caption: string | null = url.searchParams.get("caption")?.trim() || null;

      const reqContentType = (request.headers.get("content-type") ?? "").toLowerCase();
      if (reqContentType.includes("multipart/form-data")) {
        const formData = await request.formData();
        const file = formData.get("file");
        if (!file || typeof file === "string") {
          return Response.json({ error: "Multipart 'file' field is required" }, { status: 400 });
        }
        filename = file.name || filename;
        contentType = (file.type || "").toLowerCase();
        bytes = await file.arrayBuffer();
        const captionField = formData.get("caption");
        if (typeof captionField === "string" && captionField.trim()) {
          caption = captionField.trim();
        }
      } else if (reqContentType.startsWith("image/") || reqContentType.startsWith("video/")) {
        contentType = reqContentType.split(";")[0]?.trim() ?? "";
        bytes = await request.arrayBuffer();
      } else {
        return Response.json(
          { error: "Expected multipart/form-data with 'file' or raw image/*/video/* body." },
          { status: 400 },
        );
      }

      const stored = await storeSessionMediaToR2(env, {
        userId: targetSession.userId,
        sessionRowId: targetSession.id,
        bytes,
        filename,
        contentType,
        caption,
      });

      return Response.json(
        {
          ok: true,
          id: stored.item.id,
          url: stored.item.url,
          name: stored.item.name,
          contentType: stored.item.contentType,
          isImage: stored.item.isImage,
          fileSize: stored.item.fileSize,
          expiresAt: stored.item.expiresAt,
          ttlDays: SESSION_MEDIA_TTL_DAYS,
          markdown: stored.markdown,
        },
        { status: 201 },
      );
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Failed to store session screenshot" },
        { status: 400 },
      );
    }
  }

  const userId = await resolveSessionUserId(request, env);
  if (!userId) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const sessionRowId = (streamMatch?.[1] ?? proxyMatch?.[1] ?? uploadMatch?.[1] ?? "").trim();
  const db = drizzle(env.DB, { schema });
  const [sessionRow] = await db
    .select()
    .from(devinSessions)
    .where(and(eq(devinSessions.id, sessionRowId), eq(devinSessions.userId, userId)))
    .limit(1);

  if (!sessionRow) {
    return Response.json({ error: "Coding agent session not found" }, { status: 404 });
  }

  // ── 1. Authenticated Devin Attachment / Image / Video Proxy (supports Range + HEAD streaming) ──
  if (proxyMatch && (request.method === "GET" || request.method === "HEAD")) {
    const targetUrl = url.searchParams.get("url")?.trim();
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return Response.json({ error: "Valid attachment url is required" }, { status: 400 });
    }
    const devinConn = await loadUserDevinIntegration(env.DB, userId, {
      integrationId: sessionRow.integrationId,
      projectId: sessionRow.projectId,
    });

    // Build ordered list of candidate Devin credentials (primary session integration,
    // bot integration if different, plus any other connected Devin integration for this user)
    // so attachments from v3 Bot child sessions or multi-org accounts always resolve.
    const candidateConfigs: Array<{ id: string; cfg: DevinClientConfig }> = [];
    const seenConfigIds = new Set<string>();
    const pushConfig = (id: string, cfg: DevinClientConfig | null) => {
      if (!cfg || seenConfigIds.has(id)) return;
      seenConfigIds.add(id);
      candidateConfigs.push({ id, cfg });
    };
    if (devinConn) {
      pushConfig(devinConn.row.id, devinConn.clientConfig);
    }

    if (sessionRow.botId) {
      const [botRow] = await db
        .select({ integrationId: devinBots.integrationId })
        .from(devinBots)
        .where(eq(devinBots.id, sessionRow.botId))
        .limit(1);
      if (botRow?.integrationId && !seenConfigIds.has(botRow.integrationId)) {
        const botConn = await loadUserDevinIntegration(env.DB, userId, {
          integrationId: botRow.integrationId,
        });
        if (botConn) pushConfig(botConn.row.id, botConn.clientConfig);
      }
    }

    const otherDevinInts = await db
      .select()
      .from(integrations)
      .where(and(eq(integrations.userId, userId), eq(integrations.provider, "devin")))
      .orderBy(desc(integrations.updatedAt))
      .limit(6);
    for (const row of otherDevinInts) {
      if (!seenConfigIds.has(row.id)) {
        pushConfig(row.id, extractDevinClientConfig(row));
      }
    }

    if (candidateConfigs.length === 0) {
      return Response.json({ error: "Devin is not connected" }, { status: 400 });
    }

    try {
      const rangeHeader = request.headers.get("Range");
      let upstream: Response | null = null;
      for (const candidate of candidateConfigs) {
        const res = await fetchDevinAttachmentProxy(
          candidate.cfg,
          targetUrl,
          rangeHeader,
          sessionRow.devinSessionId,
        );
        upstream = res;
        if (res.ok || res.status === 206) break;
      }
      if (!upstream || (!upstream.ok && upstream.status !== 206)) {
        const status = upstream?.status ?? 502;
        return Response.json({ error: `Attachment fetch failed (${status})` }, { status });
      }
      const headers = new Headers();
      const rawCt = (upstream.headers.get("Content-Type") || "").trim();
      const lowerUrlPath = targetUrl.split(/[?#]/)[0]?.toLowerCase() ?? "";
      let inferredCt =
        !rawCt || rawCt.startsWith("application/octet-stream")
          ? lowerUrlPath.endsWith(".png")
            ? "image/png"
            : lowerUrlPath.endsWith(".jpg") || lowerUrlPath.endsWith(".jpeg")
              ? "image/jpeg"
              : lowerUrlPath.endsWith(".webp")
                ? "image/webp"
                : lowerUrlPath.endsWith(".gif")
                  ? "image/gif"
                  : lowerUrlPath.endsWith(".svg")
                    ? "image/svg+xml"
                    : lowerUrlPath.endsWith(".mp4") || lowerUrlPath.endsWith(".m4v")
                      ? "video/mp4"
                      : lowerUrlPath.endsWith(".webm")
                        ? "video/webm"
                        : lowerUrlPath.endsWith(".mov")
                          ? "video/quicktime"
                          : lowerUrlPath.endsWith(".ogv") || lowerUrlPath.endsWith(".ogg")
                            ? "video/ogg"
                            : rawCt || "application/octet-stream"
          : rawCt;

      let responseBody: BodyInit | null = upstream.body;
      // If Devin/S3 returned application/octet-stream for a recording (e.g. rec-<uuid> without extension),
      // sniff the first chunk's magic bytes so HTML5 <video> gets the exact video/mp4 or video/webm MIME type.
      if (
        (inferredCt === "application/octet-stream" || !inferredCt) &&
        upstream.body &&
        /(?:^|[/_-])rec-[0-9a-f]{6,}/i.test(lowerUrlPath)
      ) {
        const reader = upstream.body.getReader();
        const firstRead = await reader.read();
        const firstChunk = firstRead.value;
        if (firstChunk && firstChunk.byteLength >= 4) {
          // WebM / Matroska EBML header: 0x1A 0x45 0xDF 0xA3
          if (
            firstChunk[0] === 0x1a &&
            firstChunk[1] === 0x45 &&
            firstChunk[2] === 0xdf &&
            firstChunk[3] === 0xa3
          ) {
            inferredCt = "video/webm";
          } else if (
            firstChunk.byteLength >= 8 &&
            firstChunk[4] === 0x66 && // f
            firstChunk[5] === 0x74 && // t
            firstChunk[6] === 0x79 && // y
            firstChunk[7] === 0x70 // p
          ) {
            inferredCt = "video/mp4";
          } else {
            inferredCt = "video/mp4";
          }
        }
        if (request.method === "HEAD") {
          await reader.cancel().catch(() => undefined);
          responseBody = null;
        } else {
          responseBody = new ReadableStream<Uint8Array>({
            start(controller) {
              if (firstChunk) controller.enqueue(firstChunk);
              if (firstRead.done) controller.close();
            },
            async pull(controller) {
              const { value, done } = await reader.read();
              if (value) controller.enqueue(value);
              if (done) controller.close();
            },
            cancel(reason) {
              return reader.cancel(reason);
            },
          });
        }
      }

      headers.set("Content-Type", inferredCt);
      headers.set("Content-Disposition", "inline");
      const contentLength = upstream.headers.get("Content-Length");
      if (contentLength) headers.set("Content-Length", contentLength);
      const contentRange = upstream.headers.get("Content-Range");
      if (contentRange) headers.set("Content-Range", contentRange);
      const acceptRanges = upstream.headers.get("Accept-Ranges");
      headers.set("Accept-Ranges", acceptRanges || "bytes");
      headers.set("Cache-Control", "private, max-age=300");
      if (request.method === "HEAD") {
        if (responseBody instanceof ReadableStream) {
          await responseBody.cancel().catch(() => undefined);
        }
        return new Response(null, {
          status: upstream.status === 206 ? 206 : 200,
          headers,
        });
      }
      return new Response(responseBody, {
        status: upstream.status === 206 ? 206 : 200,
        headers,
      });
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Attachment proxy failed" },
        { status: 502 },
      );
    }
  }

  // ── 2. Upload Image / Video / File Attachment to Coding Agent (Devin or T3 Code) ──
  if (uploadMatch && request.method === "POST") {
    try {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!file || typeof file === "string") {
        return Response.json({ error: "Multipart 'file' field is required" }, { status: 400 });
      }
      const bytes = await file.arrayBuffer();
      const isVideo = (file.type || "").startsWith("video/");
      const maxBytes = isVideo ? 25 * 1024 * 1024 : 10 * 1024 * 1024;
      if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
        return Response.json(
          { error: `File must be between 1 byte and ${isVideo ? "25 MB" : "10 MB"}.` },
          { status: 400 },
        );
      }

      if (sessionRow.provider === "t3code") {
        const t3Conn = await loadUserT3CodeIntegration(env.DB, userId, {
          integrationId: sessionRow.integrationId,
          projectId: sessionRow.projectId,
          security: {
            encryptionSecret: getEncryptionSecret(env),
            allowLocalHttp: isLocalApiOrigin(env.BETTER_AUTH_URL),
          },
        });
        if (!t3Conn) {
          return Response.json({ error: "T3 Code is not connected" }, { status: 400 });
        }
        const uploaded = await uploadT3CodeAttachment(
          t3Conn.clientConfig,
          bytes,
          file.name || "attachment.png",
          file.type || "application/octet-stream",
        );
        return Response.json({
          url: encodeT3AttachmentRef(uploaded),
          attachmentId: uploaded.id,
          name: uploaded.name,
          isImage: uploaded.type === "image",
          isVideo,
          contentType: uploaded.mimeType,
        });
      }

      const devinConn = await loadUserDevinIntegration(env.DB, userId, {
        integrationId: sessionRow.integrationId,
        projectId: sessionRow.projectId,
      });
      if (!devinConn) {
        return Response.json({ error: "Devin is not connected" }, { status: 400 });
      }
      const uploaded = await uploadDevinAttachment(
        devinConn.clientConfig,
        bytes,
        file.name || "attachment.png",
        file.type || "application/octet-stream",
      );
      return Response.json({
        url: uploaded.url,
        name: file.name || "attachment",
        isImage: (file.type || "").startsWith("image/"),
        isVideo,
        contentType: file.type || null,
      });
    } catch (err) {
      return Response.json(
        {
          error:
            err instanceof Error
              ? err.message
              : `Failed to upload attachment to ${sessionRow.provider === "t3code" ? "T3 Code" : "Devin"}`,
        },
        { status: 400 },
      );
    }
  }

  // ── 3. Real-Time SSE Push Stream for Devin Session Updates & Messages ──
  if (streamMatch && request.method === "GET") {
    const encoder = new TextEncoder();
    const maxCyclesParam = Number.parseInt(url.searchParams.get("maxCycles") ?? "12", 10);
    const maxCycles = Number.isFinite(maxCyclesParam)
      ? Math.min(20, Math.max(1, maxCyclesParam))
      : 12;
    const intervalMsParam = Number.parseInt(url.searchParams.get("intervalMs") ?? "4000", 10);
    const intervalMs = Number.isFinite(intervalMsParam)
      ? Math.min(15000, Math.max(1000, intervalMsParam))
      : 4000;

    let cancelled = false;
    request.signal.addEventListener("abort", () => {
      cancelled = true;
    });

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const sendEvent = (event: string, data: unknown) => {
          if (cancelled) return;
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };
        const sendComment = (comment: string) => {
          if (cancelled) return;
          controller.enqueue(encoder.encode(`: ${comment}\n\n`));
        };

        const t3Security = {
          encryptionSecret: getEncryptionSecret(env),
          allowLocalHttp: isLocalApiOrigin(env.BETTER_AUTH_URL),
        };

        try {
          const initial = await fetchDevinSessionFeed(env.DB, userId, sessionRowId, t3Security);
          let lastFp = feedFingerprint(initial);
          sendEvent("snapshot", initial);

          if (isTerminalDevinStatus(initial.session.status)) {
            sendEvent("done", { status: initial.session.status });
            controller.close();
            return;
          }

          for (let cycle = 0; cycle < maxCycles && !cancelled; cycle++) {
            await new Promise((resolve) => setTimeout(resolve, intervalMs));
            if (cancelled) break;

            try {
              const latest = await fetchDevinSessionFeed(env.DB, userId, sessionRowId, t3Security);
              const fp = feedFingerprint(latest);
              if (fp !== lastFp) {
                lastFp = fp;
                sendEvent("update", latest);
              } else {
                sendComment("ping");
              }
              if (isTerminalDevinStatus(latest.session.status)) {
                sendEvent("done", { status: latest.session.status });
                break;
              }
            } catch (pollErr) {
              sendEvent("warning", {
                message: pollErr instanceof Error ? pollErr.message : "Transient agent poll error",
              });
            }
          }
        } catch (err) {
          sendEvent("error", {
            message: err instanceof Error ? err.message : "Stream failed",
          });
        } finally {
          if (!cancelled) {
            try {
              controller.close();
            } catch {
              // already closed
            }
          }
        }
      },
      cancel() {
        cancelled = true;
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  }

  return null;
}

function botFeedFingerprint(feed: Awaited<ReturnType<typeof fetchDevinBotFeed>>): string {
  const lastMsg = feed.messages[feed.messages.length - 1];
  return JSON.stringify({
    status: feed.bot.status,
    needsYou: feed.bot.needsYouCount,
    activeChildren: feed.bot.activeChildrenCount,
    childSummary: feed.children.map((c) => `${c.id}:${c.status}:${c.pullRequests.length}`),
    msgCount: feed.messages.length,
    lastId: lastMsg?.eventId ?? null,
    lastText: lastMsg?.message?.slice(0, 80) ?? null,
    attCount: feed.attachments.length,
  });
}

/**
 * Live Server-Sent Events (SSE) push stream for Devin Bots:
 * - GET /api/v1/devin/bots/:id/stream
 */
export async function handleDevinBotStreamRequest(
  request: Request,
  env: ApiEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  const streamMatch = /^\/api\/v1\/devin\/bots\/([^/]+)\/stream$/.exec(url.pathname);
  if (!streamMatch || request.method !== "GET") {
    return null;
  }

  const userId = await resolveSessionUserId(request, env);
  if (!userId) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }

  const botId = (streamMatch[1] ?? "").trim();
  const db = drizzle(env.DB, { schema });
  const [botRow] = await db
    .select()
    .from(devinBots)
    .where(and(eq(devinBots.id, botId), eq(devinBots.userId, userId)))
    .limit(1);

  if (!botRow) {
    return Response.json({ error: "Devin Bot not found" }, { status: 404 });
  }

  const encoder = new TextEncoder();
  const maxCycles = 18;
  const intervalMs = 3000;
  let cancelled = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const sendEvent = (event: string, data: unknown) => {
        if (cancelled) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      const sendComment = (comment: string) => {
        if (cancelled) return;
        controller.enqueue(encoder.encode(`: ${comment}\n\n`));
      };

      try {
        const initial = await fetchDevinBotFeed(env.DB, userId, botId);
        let lastFp = botFeedFingerprint(initial);
        sendEvent("snapshot", initial);

        if (initial.bot.status === "paused") {
          sendEvent("done", { status: initial.bot.status });
          controller.close();
          return;
        }

        for (let cycle = 0; cycle < maxCycles && !cancelled; cycle++) {
          await new Promise((resolve) => setTimeout(resolve, intervalMs));
          if (cancelled) break;

          try {
            const latest = await fetchDevinBotFeed(env.DB, userId, botId);
            const fp = botFeedFingerprint(latest);
            if (fp !== lastFp) {
              lastFp = fp;
              sendEvent("update", latest);
            } else {
              sendComment("ping");
            }
          } catch (pollErr) {
            sendEvent("warning", {
              message: pollErr instanceof Error ? pollErr.message : "Transient Bot poll error",
            });
          }
        }
      } catch (err) {
        sendEvent("error", {
          message: err instanceof Error ? err.message : "Bot stream failed",
        });
      } finally {
        if (!cancelled) {
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      }
    },
    cancel() {
      cancelled = true;
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
