import type { DevinAttachment, DevinMessage } from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import { devinSessions } from "@trackerdo/db";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { getEncryptionSecret } from "./crypto.js";
import type { ApiEnv } from "./env.js";

export const SESSION_MEDIA_TTL_DAYS = 30;
export const SESSION_MEDIA_TTL_MS = SESSION_MEDIA_TTL_DAYS * 24 * 60 * 60 * 1000;
export const SESSION_MEDIA_SIGNED_URL_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const SESSION_MEDIA_FETCH_TTL_MS = 30 * 60 * 1000; // 30 minutes
export const MAX_MEDIA_PER_SESSION = 16;
export const MAX_SESSION_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_SESSION_VIDEO_BYTES = 25 * 1024 * 1024; // 25 MiB
export const SESSION_MEDIA_R2_PREFIX = "session-media/";

export const SESSION_MEDIA_MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/ogg": "ogv",
};

export const SESSION_MEDIA_EXT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  ogg: "video/ogg",
};

export interface StoredSessionMediaItem {
  id: string;
  name: string;
  url: string;
  key: string;
  contentType: string;
  isImage: boolean;
  fileSize: number;
  caption?: string | null;
  uploadedAt: string;
  expiresAt: string;
}

const SCREENSHOT_REQUEST_RE =
  /\b(screenshots?|screen\s*shots?|screen\s*captures?|visual\s+(?:proof|check|verification|diff|evidence)|capture\s+(?:a\s+|the\s+)?(?:screenshot|image|ui|screen|view)|give\s+(?:me\s+)?(?:a\s+)?(?:screenshot|image|pic)|show\s+(?:me\s+)?(?:a\s+)?(?:screenshot|visual)|attach\s+(?:a\s+)?(?:screenshot|image|video|recording))\b/i;

export function promptRequestsScreenshots(text: string | null | undefined): boolean {
  if (!text) return false;
  return SCREENSHOT_REQUEST_RE.test(text);
}

export function shouldRequestScreenshots(
  explicitFlag: boolean | undefined,
  promptText: string | null | undefined,
): boolean {
  if (explicitFlag === true) return true;
  if (explicitFlag === false) return false;
  return promptRequestsScreenshots(promptText);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function signSessionMediaPayload(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

function canonicalSignPayload(sessionRowId: string, userId: string, expMs: number): string {
  return `trackerdo:session-media:v1:${sessionRowId}:${userId}:${expMs}`;
}

export async function createSignedSessionMediaUploadUrl(
  env: ApiEnv,
  opts: {
    sessionRowId: string;
    userId: string;
    ttlMs?: number;
    apiOrigin?: string;
  },
): Promise<{ uploadUrl: string; expiresAt: string; expMs: number }> {
  const secret = getEncryptionSecret(env);
  if (!secret) {
    throw new Error("Server signing secret is not configured.");
  }
  const ttlMs = opts.ttlMs ?? SESSION_MEDIA_SIGNED_URL_TTL_MS;
  const expMs = Date.now() + ttlMs;
  const sig = await signSessionMediaPayload(
    secret,
    canonicalSignPayload(opts.sessionRowId, opts.userId, expMs),
  );
  const baseOrigin = (opts.apiOrigin || env.BETTER_AUTH_URL || "https://api.trackerdo.com").replace(
    /\/+$/,
    "",
  );
  const uploadUrl = `${baseOrigin}/api/v1/devin/sessions/${encodeURIComponent(opts.sessionRowId)}/media-upload?exp=${expMs}&sig=${sig}`;
  return {
    uploadUrl,
    expiresAt: new Date(expMs).toISOString(),
    expMs,
  };
}

export async function verifySignedSessionMediaUpload(
  env: ApiEnv,
  opts: {
    sessionRowId: string;
    userId: string;
    expRaw: string | null;
    sigRaw: string | null;
  },
): Promise<{ ok: boolean; error?: string }> {
  if (!opts.expRaw || !opts.sigRaw) {
    return { ok: false, error: "Missing upload signature parameters." };
  }
  const expMs = Number.parseInt(opts.expRaw, 10);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) {
    return { ok: false, error: "Upload URL has expired. Request a new screenshot upload link." };
  }
  const secret = getEncryptionSecret(env);
  if (!secret) {
    return { ok: false, error: "Server signing secret is not configured." };
  }
  const expected = await signSessionMediaPayload(
    secret,
    canonicalSignPayload(opts.sessionRowId, opts.userId, expMs),
  );
  if (!constantTimeEqual(expected, opts.sigRaw.trim().toLowerCase())) {
    return { ok: false, error: "Invalid upload signature." };
  }
  return { ok: true };
}

export function buildScreenshotUploadInstruction(
  signedUploadUrl: string,
  opts?: { isFetchOnly?: boolean; localImagePaths?: string[] },
): string {
  if (opts?.isFetchOnly) {
    const pathsBlock =
      opts.localImagePaths && opts.localImagePaths.length > 0
        ? `\nReferenced image paths in this thread:\n${opts.localImagePaths.map((p) => `- ${p}`).join("\n")}\n`
        : "";
    return [
      "[TrackerDo Fetch Screenshots Request]",
      "Please upload any verification or test screenshots you already captured in this thread to TrackerDo so they are visible in the web app (no code edits needed).",
      pathsBlock.trimEnd(),
      `Upload each image/video file using:\n  curl -sS -X POST -F "file=@<local_file_path>" "${signedUploadUrl}"`,
      'The endpoint returns JSON with `{ "url", "markdown" }`. Reply briefly with the returned `markdown` image lines (stored privately in TrackerDo for 30 days).',
    ]
      .filter(Boolean)
      .join("\n");
  }

  return [
    "[TrackerDo Screenshot Upload]",
    `When you capture verification screenshots for this request, upload each PNG/JPG/WebP/MP4 to TrackerDo using:\n  curl -sS -X POST -F "file=@<local_file_path>" "${signedUploadUrl}"`,
    "(If the TrackerDo MCP server is connected, you can alternatively call `upload_session_media`.)",
    'The endpoint returns JSON with `{ "url", "markdown" }`. Include the returned `markdown` image lines in your reply so the screenshots render inline in TrackerDo (stored privately for 30 days). Only upload verification screenshots — do not upload source code files.',
  ].join("\n");
}

export function extractLocalImagePathsFromMessages(messages: readonly DevinMessage[]): string[] {
  const found = new Set<string>();
  const pattern =
    /(?:file:\/\/(?:localhost)?)?((?:\/(?:Users|home|tmp|var|opt|root|workspace|workspaces|mnt|private)\/|[a-zA-Z]:[\\/])[^\s)"'<>`]+?\.(?:png|jpe?g|webp|gif|mp4|webm))/gi;
  for (const msg of messages) {
    if (!msg.message) continue;
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null = pattern.exec(msg.message);
    while (match !== null) {
      let path = (match[1] ?? "").trim();
      try {
        path = decodeURIComponent(path);
      } catch {
        // Keep raw path
      }
      if (path) {
        found.add(path);
        if (found.size >= 8) return Array.from(found);
      }
      match = pattern.exec(msg.message);
    }
  }
  return Array.from(found);
}

export function readActiveSessionMedia(
  metadata: Record<string, unknown> | null | undefined,
  nowMs = Date.now(),
): StoredSessionMediaItem[] {
  if (!metadata || !Array.isArray(metadata.uploadedMedia)) return [];
  const items: StoredSessionMediaItem[] = [];
  for (const raw of metadata.uploadedMedia) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id : "";
    const url = typeof rec.url === "string" ? rec.url : "";
    const name = typeof rec.name === "string" ? rec.name : "";
    const key = typeof rec.key === "string" ? rec.key : "";
    const contentType = typeof rec.contentType === "string" ? rec.contentType : "image/png";
    const expiresAt = typeof rec.expiresAt === "string" ? rec.expiresAt : "";
    if (!id || !url || !name) continue;
    if (expiresAt) {
      const expMs = Date.parse(expiresAt);
      if (Number.isFinite(expMs) && expMs <= nowMs) continue;
    }
    items.push({
      id,
      name,
      url,
      key,
      contentType,
      isImage:
        typeof rec.isImage === "boolean"
          ? rec.isImage
          : contentType.toLowerCase().startsWith("image/"),
      fileSize: typeof rec.fileSize === "number" ? rec.fileSize : 0,
      caption: typeof rec.caption === "string" ? rec.caption : null,
      uploadedAt:
        typeof rec.uploadedAt === "string" ? rec.uploadedAt : new Date(nowMs).toISOString(),
      expiresAt: expiresAt || new Date(nowMs + SESSION_MEDIA_TTL_MS).toISOString(),
    });
  }
  return items;
}

export function toDevinAttachment(item: StoredSessionMediaItem): DevinAttachment {
  return {
    id: item.id,
    url: item.url,
    name: item.caption?.trim() ? item.caption.trim() : item.name,
    contentType: item.contentType,
    isImage: item.isImage,
    fileSize: item.fileSize > 0 ? item.fileSize : null,
    width: null,
    height: null,
  };
}

/**
 * Merges active R2-stored session screenshots into T3 Code feed messages & top-level
 * attachments so they appear seamlessly in TrackerDo's inline Screenshot Grid & Lightbox.
 */
export function mergeSessionMediaIntoFeed(
  messages: DevinMessage[],
  storedMedia: readonly StoredSessionMediaItem[],
): { messages: DevinMessage[]; attachments: DevinAttachment[] } {
  if (storedMedia.length === 0) {
    return { messages, attachments: [] };
  }

  const allAttachments = storedMedia.map(toDevinAttachment);
  const attachedIds = new Set<string>();

  const enrichedMessages = messages.map((msg) => {
    const matched: DevinAttachment[] = [];
    for (const item of storedMedia) {
      if (msg.message.includes(item.url) || msg.message.includes(item.id)) {
        matched.push(toDevinAttachment(item));
        attachedIds.add(item.id);
      }
    }
    if (matched.length === 0) return msg;
    const existingIds = new Set(msg.attachments.map((a) => a.id));
    const deduped = matched.filter((a) => !existingIds.has(a.id));
    return {
      ...msg,
      attachments: [...msg.attachments, ...deduped],
    };
  });

  // Any uploaded screenshots not explicitly pasted into a message text still attach to
  // the latest assistant message (so the user sees them inline right inside the conversation).
  const unreferenced = storedMedia
    .filter((item) => !attachedIds.has(item.id))
    .map(toDevinAttachment);

  if (unreferenced.length > 0 && enrichedMessages.length > 0) {
    let targetIdx = -1;
    for (let i = enrichedMessages.length - 1; i >= 0; i -= 1) {
      if (enrichedMessages[i]?.source === "devin") {
        targetIdx = i;
        break;
      }
    }
    if (targetIdx === -1) {
      targetIdx = enrichedMessages.length - 1;
    }
    const target = enrichedMessages[targetIdx];
    if (target) {
      const existingIds = new Set(target.attachments.map((a) => a.id));
      enrichedMessages[targetIdx] = {
        ...target,
        attachments: [...target.attachments, ...unreferenced.filter((a) => !existingIds.has(a.id))],
      };
    }
  }

  return {
    messages: enrichedMessages,
    attachments: allAttachments,
  };
}

function sanitizeDisplayFilename(rawName: string, fallbackExt: string): string {
  const base = rawName.split(/[\\/]/).pop()?.trim() ?? "";
  const cleaned = base
    .replace(/[^a-zA-Z0-9._ -]/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return `screenshot.${fallbackExt}`;
  return cleaned.slice(0, 120);
}

export function inferMediaContentType(
  rawType: string | null | undefined,
  filename: string,
): string {
  const normalized = (rawType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalized && SESSION_MEDIA_MIME_TO_EXT[normalized]) {
    return normalized;
  }
  const ext = filename.split(".").pop()?.toLowerCase() ?? "";
  return SESSION_MEDIA_EXT_TO_MIME[ext] ?? normalized;
}

export async function storeSessionMediaToR2(
  env: ApiEnv,
  input: {
    userId: string;
    sessionRowId: string;
    bytes: ArrayBuffer | Uint8Array;
    filename: string;
    contentType?: string | null;
    caption?: string | null;
    apiOrigin?: string;
  },
): Promise<{
  item: StoredSessionMediaItem;
  markdown: string;
}> {
  const byteArray = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes);
  const contentType = inferMediaContentType(input.contentType, input.filename);
  const ext = SESSION_MEDIA_MIME_TO_EXT[contentType];
  if (!ext) {
    throw new Error(
      `Unsupported media type "${contentType || "unknown"}". Allowed: PNG, JPEG, WebP, GIF, MP4, WebM, MOV.`,
    );
  }

  const isVideo = contentType.startsWith("video/");
  const isImage = contentType.startsWith("image/");
  const maxBytes = isVideo ? MAX_SESSION_VIDEO_BYTES : MAX_SESSION_IMAGE_BYTES;
  if (byteArray.byteLength === 0) {
    throw new Error("Uploaded media file is empty.");
  }
  if (byteArray.byteLength > maxBytes) {
    throw new Error(`${isVideo ? "Video" : "Image"} exceeds ${isVideo ? "25 MB" : "10 MB"} limit.`);
  }

  const db = drizzle(env.DB, { schema });
  const [sessionRow] = await db
    .select()
    .from(devinSessions)
    .where(and(eq(devinSessions.id, input.sessionRowId), eq(devinSessions.userId, input.userId)))
    .limit(1);

  if (!sessionRow) {
    throw new Error("Coding agent session not found.");
  }

  let parsedMeta: Record<string, unknown> = {};
  if (sessionRow.metadataJson) {
    try {
      const obj = JSON.parse(sessionRow.metadataJson);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsedMeta = obj as Record<string, unknown>;
      }
    } catch {
      parsedMeta = {};
    }
  }

  const nowMs = Date.now();
  const activeExisting = readActiveSessionMedia(parsedMeta, nowMs);
  if (activeExisting.length >= MAX_MEDIA_PER_SESSION) {
    throw new Error(`Session already reached the ${MAX_MEDIA_PER_SESSION}-screenshot limit.`);
  }

  const id = crypto.randomUUID();
  const storedFilename = `${id}.${ext}`;
  const key = `${SESSION_MEDIA_R2_PREFIX}${input.userId}/${input.sessionRowId}/${storedFilename}`;
  const uploadedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_MEDIA_TTL_MS).toISOString();
  const displayName = sanitizeDisplayFilename(input.filename, ext);

  await env.ASSETS_BUCKET.put(key, byteArray, {
    httpMetadata: {
      contentType,
      cacheControl: "private, max-age=86400",
    },
    customMetadata: {
      userId: input.userId,
      sessionId: input.sessionRowId,
      expiresAt,
      originalName: displayName,
    },
  });

  const baseOrigin = (
    input.apiOrigin ||
    env.BETTER_AUTH_URL ||
    "https://api.trackerdo.com"
  ).replace(/\/+$/, "");
  const mediaUrl = `${baseOrigin}/api/v1/uploads/session-media/${encodeURIComponent(input.userId)}/${encodeURIComponent(input.sessionRowId)}/${encodeURIComponent(storedFilename)}`;

  const item: StoredSessionMediaItem = {
    id,
    name: displayName,
    url: mediaUrl,
    key,
    contentType,
    isImage,
    fileSize: byteArray.byteLength,
    caption: input.caption?.trim() || null,
    uploadedAt,
    expiresAt,
  };

  const nextMeta = {
    ...parsedMeta,
    uploadedMedia: [...activeExisting, item],
  };

  await db
    .update(devinSessions)
    .set({
      metadataJson: JSON.stringify(nextMeta),
      updatedAt: new Date(nowMs),
    })
    .where(eq(devinSessions.id, sessionRow.id));

  return {
    item,
    markdown: `![${item.caption || item.name}](${item.url})`,
  };
}

/**
 * Deletes expired R2 session media objects (>30 days old) in bounded batches.
 * Triggered automatically on Worker Cron ticks.
 */
export async function cleanupExpiredSessionMediaCron(
  env: ApiEnv,
): Promise<{ scanned: number; deleted: number }> {
  const nowMs = Date.now();
  const listed = await env.ASSETS_BUCKET.list({
    prefix: SESSION_MEDIA_R2_PREFIX,
    limit: 100,
    include: ["customMetadata"],
  });

  const expiredKeys: string[] = [];
  for (const obj of listed.objects) {
    const expStr = obj.customMetadata?.expiresAt;
    if (expStr) {
      const expMs = Date.parse(expStr);
      if (Number.isFinite(expMs) && expMs <= nowMs) {
        expiredKeys.push(obj.key);
        continue;
      }
    }
    if (obj.uploaded && nowMs - obj.uploaded.getTime() >= SESSION_MEDIA_TTL_MS) {
      expiredKeys.push(obj.key);
    }
  }

  if (expiredKeys.length > 0) {
    await env.ASSETS_BUCKET.delete(expiredKeys);
  }

  return {
    scanned: listed.objects.length,
    deleted: expiredKeys.length,
  };
}
