import * as schema from "@trackerdo/db";
import { member, organization, user as userTable } from "@trackerdo/db";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { ApiEnv } from "./env.js";

type MoodValue = "energized" | "good" | "steady" | "tired" | "blocked";

function parseMoodFromText(text: string, fallback?: string): MoodValue {
  const candidate = fallback?.toLowerCase().trim();
  if (
    candidate === "energized" ||
    candidate === "good" ||
    candidate === "steady" ||
    candidate === "tired" ||
    candidate === "blocked"
  ) {
    return candidate;
  }
  const lower = text.toLowerCase();
  if (lower.includes("#blocked") || lower.includes("blocked")) return "blocked";
  if (lower.includes("#energized")) return "energized";
  if (lower.includes("#tired")) return "tired";
  if (lower.includes("#steady")) return "steady";
  return "good";
}

function parseHoursFromText(text: string, fallback?: number): number {
  if (
    typeof fallback === "number" &&
    Number.isFinite(fallback) &&
    fallback >= 0 &&
    fallback <= 24
  ) {
    return fallback;
  }
  const match = text.match(/\b(\d{1,2}(?:\.\d{1,2})?)\s*h(?:rs?|ours?)?\b/i);
  if (match?.[1]) {
    const val = Number.parseFloat(match[1]);
    if (Number.isFinite(val) && val >= 0 && val <= 24) return val;
  }
  return 0;
}

function verifyWebhookSecret(request: Request, env: ApiEnv): boolean {
  const expected = env.WEBHOOK_SECRET;
  if (!expected) return true;
  const provided =
    request.headers.get("X-TrackerDo-Webhook-Secret") ||
    request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  return provided === expected;
}

async function resolveOrgAndAuthor(
  env: ApiEnv,
  orgSlug: string | undefined,
  userEmail: string | undefined,
): Promise<{ organizationId: string; userId: string } | null> {
  const db = drizzle(env.DB, { schema });

  const [org] = orgSlug
    ? await db.select().from(organization).where(eq(organization.slug, orgSlug)).limit(1)
    : await db.select().from(organization).limit(1);

  if (!org) return null;

  if (userEmail) {
    const [foundUser] = await db
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.email, userEmail.toLowerCase().trim()))
      .limit(1);
    if (foundUser) {
      return { organizationId: org.id, userId: foundUser.id };
    }
  }

  const [firstMember] = await db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, org.id))
    .limit(1);

  if (!firstMember) return null;
  return { organizationId: org.id, userId: firstMember.userId };
}

export async function handleSlackWebhook(request: Request, env: ApiEnv): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }
  if (!verifyWebhookSecret(request, env)) {
    return Response.json({ error: "Invalid webhook secret" }, { status: 401 });
  }

  const contentType = request.headers.get("Content-Type") ?? "";
  let text = "";
  let organizationSlug: string | undefined;
  let userEmail: string | undefined;
  let hoursLogged: number | undefined;
  let mood: string | undefined;

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams(await request.text());
    text = (form.get("text") ?? "").trim();
    organizationSlug =
      (form.get("organization_slug") ?? form.get("team_domain") ?? "").trim() || undefined;
    userEmail = (form.get("user_email") ?? "").trim() || undefined;
    const rawHours = form.get("hours");
    if (rawHours) hoursLogged = Number.parseFloat(rawHours);
    mood = form.get("mood") ?? undefined;
  } else {
    const body = (await request.json().catch(() => null)) as {
      text?: string;
      organizationSlug?: string;
      userEmail?: string;
      hoursLogged?: number;
      mood?: string;
    } | null;
    if (!body) {
      return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
    }
    text = (body.text ?? "").trim();
    organizationSlug = body.organizationSlug?.trim() || undefined;
    userEmail = body.userEmail?.trim() || undefined;
    hoursLogged = body.hoursLogged;
    mood = body.mood;
  }

  if (!text) {
    return Response.json({ error: "Slack /worklog text is required" }, { status: 400 });
  }

  const target = await resolveOrgAndAuthor(env, organizationSlug, userEmail);
  if (!target) {
    return Response.json(
      { error: "No matching team workspace found for Slack webhook." },
      { status: 404 },
    );
  }

  const itemId = crypto.randomUUID();
  const resolvedHours = parseHoursFromText(text, hoursLogged);
  const resolvedMood = parseMoodFromText(text, mood);

  await env.INGEST_QUEUE.send({
    kind: "team_feed_ingest",
    itemId,
    organizationId: target.organizationId,
    userId: target.userId,
    source: "slack",
    summary: text,
    hoursLogged: resolvedHours,
    mood: resolvedMood,
  });

  return Response.json(
    {
      response_type: "in_channel",
      queued: true,
      itemId,
      source: "slack",
      text: `Logged to TrackerDo Team Feed (${resolvedHours}h · ${resolvedMood}).`,
    },
    { status: 202 },
  );
}

export async function handleTeamsWebhook(request: Request, env: ApiEnv): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }
  if (!verifyWebhookSecret(request, env)) {
    return Response.json({ error: "Invalid webhook secret" }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    text?: string;
    organizationSlug?: string;
    from?: { name?: string; email?: string };
    userEmail?: string;
    hoursLogged?: number;
    mood?: string;
  } | null;

  if (!body?.text?.trim()) {
    return Response.json({ error: "MS Teams message text is required" }, { status: 400 });
  }

  // Strip optional HTML mention tags from MS Teams Outgoing Webhook text
  const cleanText = body.text
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const target = await resolveOrgAndAuthor(
    env,
    body.organizationSlug?.trim() || undefined,
    body.userEmail ?? body.from?.email,
  );

  if (!target) {
    return Response.json(
      { error: "No matching team workspace found for MS Teams webhook." },
      { status: 404 },
    );
  }

  const itemId = crypto.randomUUID();
  const resolvedHours = parseHoursFromText(cleanText, body.hoursLogged);
  const resolvedMood = parseMoodFromText(cleanText, body.mood);

  await env.INGEST_QUEUE.send({
    kind: "team_feed_ingest",
    itemId,
    organizationId: target.organizationId,
    userId: target.userId,
    source: "teams",
    summary: cleanText,
    hoursLogged: resolvedHours,
    mood: resolvedMood,
  });

  return Response.json(
    {
      type: "message",
      queued: true,
      itemId,
      source: "teams",
      text: `TrackerDo captured your MS Teams update (${resolvedHours}h · ${resolvedMood}).`,
    },
    { status: 202 },
  );
}
