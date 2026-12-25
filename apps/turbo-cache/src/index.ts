export interface Env {
  TURBO_CACHE_BUCKET: R2Bucket;
  TURBO_TOKEN: string;
}

const encoder = new TextEncoder();

async function timingSafeEquals(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

async function isAuthorized(request: Request, env: Env): Promise<boolean> {
  const expected = env.TURBO_TOKEN;
  if (!expected) {
    return false;
  }
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return false;
  }
  const token = authHeader.slice("Bearer ".length).trim();
  if (!token) {
    return false;
  }
  return timingSafeEquals(token, expected);
}

function getTeamScope(url: URL): string {
  const raw = url.searchParams.get("teamId") ?? url.searchParams.get("slug") ?? "default";
  return raw.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function getArtifactKey(team: string, hash: string): string {
  return `${team}/${hash}`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/health") {
      return jsonResponse({ ok: true, service: "trackerdo-turbo-cache" });
    }

    if (!(await isAuthorized(request, env))) {
      return jsonResponse(
        { code: "unauthorized", message: "Invalid or missing bearer token" },
        401,
      );
    }

    if (pathname === "/v8/artifacts/status" && request.method === "GET") {
      return jsonResponse({ status: "enabled" });
    }

    if (pathname === "/v8/artifacts/events" && request.method === "POST") {
      return jsonResponse({});
    }

    const match = pathname.match(/^\/v8\/artifacts\/([a-zA-Z0-9_-]+)$/);
    if (!match?.[1]) {
      return jsonResponse({ code: "not_found", message: "Route not found" }, 404);
    }

    const hash = match[1];
    const team = getTeamScope(url);
    const key = getArtifactKey(team, hash);

    if (request.method === "HEAD") {
      const head = await env.TURBO_CACHE_BUCKET.head(key);
      if (!head) {
        return new Response(null, { status: 404 });
      }
      const headers = new Headers({
        "content-length": String(head.size),
      });
      if (head.customMetadata?.tag) {
        headers.set("x-artifact-tag", head.customMetadata.tag);
      }
      return new Response(null, { status: 200, headers });
    }

    if (request.method === "GET") {
      const obj = await env.TURBO_CACHE_BUCKET.get(key);
      if (!obj) {
        return jsonResponse({ code: "not_found", message: "Artifact not found" }, 404);
      }
      const headers = new Headers({
        "content-type": "application/octet-stream",
        "content-length": String(obj.size),
      });
      if (obj.customMetadata?.tag) {
        headers.set("x-artifact-tag", obj.customMetadata.tag);
      }
      if (obj.customMetadata?.duration) {
        headers.set("x-artifact-duration", obj.customMetadata.duration);
      }
      return new Response(obj.body, { status: 200, headers });
    }

    if (request.method === "PUT") {
      if (!request.body) {
        return jsonResponse({ code: "bad_request", message: "Missing artifact payload" }, 400);
      }
      const customMetadata: Record<string, string> = { team };
      const tag = request.headers.get("x-artifact-tag");
      if (tag) {
        customMetadata.tag = tag;
      }
      const duration = request.headers.get("x-artifact-duration");
      if (duration) {
        customMetadata.duration = duration;
      }

      await env.TURBO_CACHE_BUCKET.put(key, request.body, {
        httpMetadata: { contentType: "application/octet-stream" },
        customMetadata,
      });

      return jsonResponse({ urls: [`${url.origin}/v8/artifacts/${hash}`] }, 202);
    }

    return jsonResponse({ code: "method_not_allowed", message: "Method not allowed" }, 405);
  },
} satisfies ExportedHandler<Env>;
