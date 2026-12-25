import { createAuth } from "./auth.js";
import type { ApiEnv } from "./env.js";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB
const MAX_VIDEO_BYTES = 25 * 1024 * 1024; // 25 MiB

const MIME_TO_EXT: Record<string, string> = {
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

const EXT_TO_MIME: Record<string, string> = {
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

const SAFE_SEGMENT = /^[a-zA-Z0-9._-]+$/;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export async function handleUploadRequest(request: Request, env: ApiEnv): Promise<Response | null> {
  const url = new URL(request.url);

  // POST /api/v1/uploads/image (or /media) — upload a personal screenshot/image or video into R2
  if (
    request.method === "POST" &&
    (url.pathname === "/api/v1/uploads/image" ||
      url.pathname === "/api/v1/uploads/image/" ||
      url.pathname === "/api/v1/uploads/media" ||
      url.pathname === "/api/v1/uploads/media/")
  ) {
    const auth = createAuth(env);
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.user) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }

    let bytes: ArrayBuffer;
    let contentType = "";

    const reqContentType = (request.headers.get("content-type") ?? "").toLowerCase();
    if (reqContentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("file");
      if (!file || typeof file === "string") {
        return jsonResponse({ error: "Missing 'file' field in form data." }, 400);
      }
      contentType = (file.type || "").toLowerCase();
      bytes = await file.arrayBuffer();
    } else if (reqContentType.startsWith("image/") || reqContentType.startsWith("video/")) {
      contentType = reqContentType.split(";")[0]?.trim() ?? "";
      bytes = await request.arrayBuffer();
    } else {
      return jsonResponse(
        { error: "Expected multipart/form-data with 'file' or raw image/*/video/* body." },
        400,
      );
    }

    const ext = MIME_TO_EXT[contentType];
    if (!ext) {
      return jsonResponse(
        {
          error: `Unsupported media type "${contentType || "unknown"}". Allowed: PNG, JPEG, WebP, GIF, MP4, WebM, MOV.`,
        },
        400,
      );
    }

    const isVideo = contentType.startsWith("video/");
    const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (bytes.byteLength === 0) {
      return jsonResponse({ error: "Uploaded file is empty." }, 400);
    }
    if (bytes.byteLength > maxBytes) {
      return jsonResponse(
        { error: `${isVideo ? "Video" : "Image"} exceeds ${isVideo ? "25 MB" : "5 MB"} limit.` },
        413,
      );
    }

    const filename = `${crypto.randomUUID()}.${ext}`;
    const key = `uploads/${session.user.id}/${filename}`;

    await env.ASSETS_BUCKET.put(key, bytes, {
      httpMetadata: {
        contentType,
        cacheControl: "private, max-age=31536000, immutable",
      },
      customMetadata: {
        userId: session.user.id,
      },
    });

    const publicUrl = `${url.origin}/api/v1/uploads/${encodeURIComponent(session.user.id)}/${encodeURIComponent(filename)}`;

    return jsonResponse(
      {
        url: publicUrl,
        key,
        contentType,
        size: bytes.byteLength,
      },
      201,
    );
  }

  // GET / HEAD /api/v1/uploads/:userId/:filename
  // or /api/v1/uploads/session-media/:userId/:sessionId/:filename — stream private media from R2
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    url.pathname.startsWith("/api/v1/uploads/")
  ) {
    const rest = url.pathname.slice("/api/v1/uploads/".length);
    const parts = rest.split("/").filter(Boolean);

    let userId = "";
    let filename = "";
    let key = "";
    let isSessionMedia = false;

    if (parts.length === 2) {
      userId = decodeURIComponent(parts[0] ?? "");
      filename = decodeURIComponent(parts[1] ?? "");
      if (!SAFE_SEGMENT.test(userId) || !SAFE_SEGMENT.test(filename)) {
        return jsonResponse({ error: "Invalid upload identifier." }, 400);
      }
      key = `uploads/${userId}/${filename}`;
    } else if (parts.length === 4 && parts[0] === "session-media") {
      userId = decodeURIComponent(parts[1] ?? "");
      const sessionId = decodeURIComponent(parts[2] ?? "");
      filename = decodeURIComponent(parts[3] ?? "");
      if (
        !SAFE_SEGMENT.test(userId) ||
        !SAFE_SEGMENT.test(sessionId) ||
        !SAFE_SEGMENT.test(filename)
      ) {
        return jsonResponse({ error: "Invalid session media identifier." }, 400);
      }
      key = `session-media/${userId}/${sessionId}/${filename}`;
      isSessionMedia = true;
    } else {
      return jsonResponse({ error: "Invalid upload path." }, 400);
    }

    const auth = createAuth(env);
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.user) {
      return jsonResponse({ error: "Unauthorized" }, 401);
    }
    if (session.user.id !== userId) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }

    const rangeHeader = request.headers.get("Range");
    const head = await env.ASSETS_BUCKET.head(key);
    if (!head) {
      return jsonResponse({ error: "Media not found." }, 404);
    }

    if (isSessionMedia) {
      const expiresAtRaw = head.customMetadata?.expiresAt;
      if (expiresAtRaw) {
        const expMs = Date.parse(expiresAtRaw);
        if (Number.isFinite(expMs) && expMs <= Date.now()) {
          await env.ASSETS_BUCKET.delete(key).catch(() => undefined);
          return jsonResponse({ error: "Screenshot expired after 30 days." }, 410);
        }
      }
    }

    const cacheControl = isSessionMedia
      ? "private, max-age=86400"
      : "private, max-age=31536000, immutable";
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";
    const contentType =
      head.httpMetadata?.contentType ?? EXT_TO_MIME[ext] ?? "application/octet-stream";

    if (request.method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Content-Length": String(head.size),
          "Accept-Ranges": "bytes",
          "Cache-Control": cacheControl,
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    if (rangeHeader) {
      const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
      if (match?.[1]) {
        const start = Number.parseInt(match[1], 10);
        const end = match[2]
          ? Math.min(head.size - 1, Number.parseInt(match[2], 10))
          : head.size - 1;
        if (Number.isFinite(start) && start >= 0 && start < head.size && end >= start) {
          const length = end - start + 1;
          const partial = await env.ASSETS_BUCKET.get(key, { range: { offset: start, length } });
          if (partial) {
            return new Response(partial.body, {
              status: 206,
              headers: {
                "Content-Type": contentType,
                "Content-Length": String(length),
                "Content-Range": `bytes ${start}-${end}/${head.size}`,
                "Accept-Ranges": "bytes",
                "Cache-Control": cacheControl,
                "X-Content-Type-Options": "nosniff",
              },
            });
          }
        }
      }
    }

    const obj = await env.ASSETS_BUCKET.get(key);
    if (!obj) {
      return jsonResponse({ error: "Media not found." }, 404);
    }

    return new Response(obj.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(obj.size),
        "Accept-Ranges": "bytes",
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return null;
}
