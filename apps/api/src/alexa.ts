import type {
  AlexaActivityEvent,
  AlexaPairCodeResult,
  AlexaPrefs,
  AlexaSimulateInput,
  AlexaSimulateResult,
  AlexaStatusResult,
  AlexaUpdatePrefsInput,
  TaskPriority,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import { devinSessions, externalTasks, integrations, notifications, worklogs } from "@trackerdo/db";
import { todayWorkdayIso } from "@trackerdo/domain";
import { isLocalApiOrigin } from "@trackerdo/integrations";
import { and, desc, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  askAgenticBrain,
  loadSavedStandupDraft,
  runD1TaskFtsSearch,
  runHybridRetrieval,
} from "./ai-engine.js";
import { verifyAlexaHttpRequest } from "./alexa-security.js";
import { createAuth } from "./auth.js";
import { invalidateStatsCache } from "./cache.js";
import { getEncryptionSecret } from "./crypto.js";
import type { ApiEnv } from "./env.js";
import {
  createInAppNotification,
  dispatchTaskToDevin,
  loadUserDevinIntegration,
  syncActiveDevinSessionsCron,
} from "./integration-helpers.js";
import { ensureUserDefaultProject, resolveProjectByRef } from "./project-helpers.js";
import { loadUserTimePrefs } from "./time-prefs.js";
import { countWords, monthOfDate, sha256Hex } from "./utils.js";

const PAIR_CODE_TTL_SECONDS = 600;
const SUMMARY_CACHE_TTL_SECONDS = 90;
const OAUTH_CODE_TTL_SECONDS = 300;
const OAUTH_ACCESS_TTL_SECONDS = 3600;
const OAUTH_REFRESH_TTL_SECONDS = 60 * 60 * 24 * 30;
const DEVIN_FAST_RACE_MS = 2500;
const BRAIN_TIMEOUT_MS = 5200;
const MAX_RECENT_EVENTS = 12;

const DONE_STATUS_SET = new Set(["done", "closed", "merged", "completed", "resolved", "cancelled"]);
const ACTIVE_DEVIN_STATUS_SET = new Set([
  "working",
  "running",
  "claimed",
  "resumed",
  "blocked",
  "new",
  "pending",
]);

const ALLOWED_ALEXA_OAUTH_HOSTS = new Set([
  "pitangui.amazon.com",
  "layla.amazon.com",
  "alexa.amazon.co.jp",
  "127.0.0.1",
  "localhost",
]);

interface StoredAlexaState {
  linked: boolean;
  linkedAt: string | null;
  alexaUserIdHash: string | null;
  alexaUserIdSuffix: string | null;
  lastUsedAt: string | null;
  lastIntent: string | null;
  activePairingCode: string | null;
  pairingCodeExpiresAt: string | null;
  oauthAccessTokenHash?: string | null;
  oauthRefreshTokenHash?: string | null;
  prefs: AlexaPrefs;
  recentEvents: AlexaActivityEvent[];
}

interface PendingDevinAction {
  kind: "delegate_devin";
  taskId?: string;
  taskExternalId?: string;
  taskTitle: string;
  prompt?: string;
  extraInstructions?: string;
  createdAtMs: number;
}

interface AlexaSessionAttributes {
  pendingAction?: PendingDevinAction;
  [key: string]: unknown;
}

interface AlexaSlot {
  name?: string;
  value?: string;
  resolutions?: {
    resolutionsPerAuthority?: Array<{
      status?: { code?: string };
      values?: Array<{ value?: { name?: string; id?: string } }>;
    }>;
  };
}

interface AlexaRequestEnvelope {
  version?: string;
  session?: {
    new?: boolean;
    sessionId?: string;
    application?: { applicationId?: string };
    attributes?: AlexaSessionAttributes;
    user?: { userId?: string; accessToken?: string };
  };
  context?: {
    System?: {
      application?: { applicationId?: string };
      user?: { userId?: string; accessToken?: string };
      apiEndpoint?: string;
      apiAccessToken?: string;
    };
  };
  request?: {
    type?: string;
    requestId?: string;
    timestamp?: string;
    locale?: string;
    intent?: {
      name?: string;
      confirmationStatus?: string;
      slots?: Record<string, AlexaSlot>;
    };
    reason?: string;
  };
}

interface AlexaActionOutput {
  speechText: string;
  repromptText?: string;
  cardTitle: string;
  cardContent: string;
  shouldEndSession: boolean;
  sessionAttributes?: AlexaSessionAttributes;
  cached?: boolean;
  linkAccountCard?: boolean;
}

function stateKvKey(userId: string): string {
  return `alexa:state:${userId}`;
}

function userMapKvKey(alexaUserHash: string): string {
  return `alexa:user-map:${alexaUserHash}`;
}

function pairCodeKvKey(code: string): string {
  return `alexa:pair-code:${code}`;
}

function summaryCacheKvKey(userId: string, dateIso: string, mode: string): string {
  return `alexa:summary:${userId}:${dateIso}:${mode}`;
}

function oauthCodeKvKey(codeHash: string): string {
  return `alexa:oauth-code:${codeHash}`;
}

function oauthAccessKvKey(tokenHash: string): string {
  return `alexa:oauth-access:${tokenHash}`;
}

function oauthRefreshKvKey(tokenHash: string): string {
  return `alexa:oauth-refresh:${tokenHash}`;
}

async function resolveUserTodayIso(env: ApiEnv, userId: string): Promise<string> {
  const timePrefs = await loadUserTimePrefs(env.DB, userId);
  return todayWorkdayIso(timePrefs.timezone, timePrefs.workdayRolloverHour);
}

function defaultAlexaPrefs(): AlexaPrefs {
  return {
    requireDevinConfirmation: true,
    preferCachedSummary: true,
    summaryMode: "fast",
    skillId: null,
    deviceLabel: null,
  };
}

function defaultAlexaState(): StoredAlexaState {
  return {
    linked: false,
    linkedAt: null,
    alexaUserIdHash: null,
    alexaUserIdSuffix: null,
    lastUsedAt: null,
    lastIntent: null,
    activePairingCode: null,
    pairingCodeExpiresAt: null,
    prefs: defaultAlexaPrefs(),
    recentEvents: [],
  };
}

async function loadAlexaState(env: ApiEnv, userId: string): Promise<StoredAlexaState> {
  const defaults = defaultAlexaState();
  const raw = await env.SESSION_KV.get(stateKvKey(userId));
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredAlexaState>;
    const nowMs = Date.now();
    const pairValid =
      parsed.activePairingCode &&
      parsed.pairingCodeExpiresAt &&
      Date.parse(parsed.pairingCodeExpiresAt) > nowMs;
    return {
      linked: Boolean(parsed.linked),
      linkedAt: parsed.linkedAt ?? null,
      alexaUserIdHash: parsed.alexaUserIdHash ?? null,
      alexaUserIdSuffix: parsed.alexaUserIdSuffix ?? null,
      lastUsedAt: parsed.lastUsedAt ?? null,
      lastIntent: parsed.lastIntent ?? null,
      activePairingCode: pairValid ? (parsed.activePairingCode ?? null) : null,
      pairingCodeExpiresAt: pairValid ? (parsed.pairingCodeExpiresAt ?? null) : null,
      oauthAccessTokenHash: parsed.oauthAccessTokenHash ?? null,
      oauthRefreshTokenHash: parsed.oauthRefreshTokenHash ?? null,
      prefs: {
        requireDevinConfirmation:
          typeof parsed.prefs?.requireDevinConfirmation === "boolean"
            ? parsed.prefs.requireDevinConfirmation
            : true,
        preferCachedSummary:
          typeof parsed.prefs?.preferCachedSummary === "boolean"
            ? parsed.prefs.preferCachedSummary
            : true,
        summaryMode: parsed.prefs?.summaryMode === "standup" ? "standup" : "fast",
        skillId: parsed.prefs?.skillId ?? null,
        deviceLabel: parsed.prefs?.deviceLabel ?? null,
      },
      recentEvents: Array.isArray(parsed.recentEvents)
        ? parsed.recentEvents.slice(0, MAX_RECENT_EVENTS)
        : [],
    };
  } catch {
    return defaults;
  }
}

async function saveAlexaState(env: ApiEnv, userId: string, state: StoredAlexaState): Promise<void> {
  await env.SESSION_KV.put(stateKvKey(userId), JSON.stringify(state));
}

async function invalidateSummaryCache(env: ApiEnv, userId: string): Promise<void> {
  const today = await resolveUserTodayIso(env, userId);
  await Promise.all([
    env.SESSION_KV.delete(summaryCacheKvKey(userId, today, "fast")).catch(() => undefined),
    env.SESSION_KV.delete(summaryCacheKvKey(userId, today, "standup")).catch(() => undefined),
  ]);
}

function recordAlexaEventAsync(
  env: ApiEnv,
  ctx: ExecutionContext | undefined,
  userId: string,
  event: Omit<AlexaActivityEvent, "id" | "createdAt">,
): void {
  const run = async () => {
    const state = await loadAlexaState(env, userId);
    const nowIso = new Date().toISOString();
    const nextEvent: AlexaActivityEvent = {
      id: crypto.randomUUID(),
      intent: event.intent,
      spokenSummary: event.spokenSummary.slice(0, 180),
      latencyMs: Math.max(0, Math.round(event.latencyMs)),
      cached: event.cached,
      createdAt: nowIso,
    };
    state.lastUsedAt = nowIso;
    state.lastIntent = event.intent;
    state.recentEvents = [nextEvent, ...state.recentEvents].slice(0, MAX_RECENT_EVENTS);
    await saveAlexaState(env, userId, state);
  };
  if (ctx) {
    ctx.waitUntil(run().catch(() => undefined));
  } else {
    void run().catch(() => undefined);
  }
}

function escapeSsml(text: string): string {
  return text.replace(/&/g, " and ").replace(/</g, "").replace(/>/g, "").replace(/"/g, "'");
}

/**
 * Strips Markdown, URLs, code blocks, and noisy syntax so Alexa TTS sounds natural and crisp.
 */
export function sanitizeForVoice(raw: string, maxChars = 460): string {
  let clean = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*•]\s+/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\r?\n+/g, ". ")
    .replace(/\.\s*\./g, ".")
    .replace(/\s+/g, " ")
    .trim();

  if (clean.length > maxChars) {
    const cut = clean.slice(0, maxChars - 1);
    const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(", "), cut.lastIndexOf(" "));
    clean = `${(lastStop > maxChars * 0.55 ? cut.slice(0, lastStop) : cut).trim()}.`;
  }
  return clean;
}

function getSlotValue(
  slots: Record<string, AlexaSlot> | undefined,
  ...names: string[]
): string | undefined {
  if (!slots) return undefined;
  for (const name of names) {
    const slot = slots[name];
    if (!slot) continue;
    const resolved =
      slot.resolutions?.resolutionsPerAuthority?.[0]?.status?.code === "ER_SUCCESS_MATCH"
        ? slot.resolutions.resolutionsPerAuthority[0]?.values?.[0]?.value?.name
        : undefined;
    const val = (resolved ?? slot.value ?? "").trim();
    if (val) return val;
  }
  return undefined;
}

function parsePriorityFromSpeech(raw: string | undefined): {
  priority: TaskPriority | null;
  cleanedText: string;
} {
  if (!raw) return { priority: null, cleanedText: "" };
  const text = raw.trim();
  const patterns: Array<{ re: RegExp; priority: TaskPriority }> = [
    { re: /\b(urgent|critical|blocker|p0|asap)\b/i, priority: "urgent" },
    { re: /\b(high priority|high-priority|important|p1)\b/i, priority: "high" },
    { re: /\b(medium priority|normal priority|p2)\b/i, priority: "medium" },
    { re: /\b(low priority|minor|p3)\b/i, priority: "low" },
  ];
  for (const { re, priority } of patterns) {
    if (re.test(text)) {
      const cleaned = text
        .replace(re, "")
        .replace(/\bpriority\b/i, "")
        .replace(/\s+/g, " ")
        .trim();
      return { priority, cleanedText: cleaned || text };
    }
  }
  return { priority: null, cleanedText: text };
}

function parseSpokenHours(raw: string | number | undefined): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.max(0, Math.min(24, Math.round(raw * 100) / 100)) : 0;
  }
  if (!raw) return 0;
  const trimmed = raw.trim();
  // ISO-8601 duration from AMAZON.DURATION (e.g., PT1H30M, PT45M, PT2H)
  const iso = /^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?$/i.exec(trimmed);
  if (iso && (iso[1] || iso[2])) {
    const h = Number.parseFloat(iso[1] ?? "0");
    const m = Number.parseFloat(iso[2] ?? "0");
    const total = h + m / 60;
    if (Number.isFinite(total)) return Math.max(0, Math.min(24, Math.round(total * 100) / 100));
  }
  const num = Number.parseFloat(trimmed);
  if (Number.isFinite(num)) {
    return Math.max(0, Math.min(24, Math.round(num * 100) / 100));
  }
  const wordMap: Record<string, number> = {
    half: 0.5,
    quarter: 0.25,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
  };
  const lower = trimmed.toLowerCase();
  for (const [word, val] of Object.entries(wordMap)) {
    if (lower.includes(word)) return val;
  }
  return 0;
}

function appendTipTapParagraph(existingJson: string | undefined, line: string): string {
  type Node = { type: string; text?: string; content?: Node[] };
  let content: Node[] = [];
  if (existingJson?.trim()) {
    try {
      const parsed = JSON.parse(existingJson) as { type?: string; content?: Node[] };
      if (parsed?.type === "doc" && Array.isArray(parsed.content)) {
        content = [...parsed.content];
      }
    } catch {
      // ignore malformed JSON
    }
  }
  content.push({
    type: "paragraph",
    content: [{ type: "text", text: line }],
  });
  return JSON.stringify({ type: "doc", content });
}

function isTaskOpen(status: string | null | undefined): boolean {
  const s = (status ?? "").trim().toLowerCase();
  return !DONE_STATUS_SET.has(s);
}

function priorityRank(priority: string | null | undefined): number {
  switch ((priority ?? "").toLowerCase()) {
    case "urgent":
      return 0;
    case "high":
      return 1;
    case "medium":
      return 2;
    case "low":
      return 3;
    default:
      return 4;
  }
}

async function sendProgressiveResponse(
  apiEndpoint: string | undefined,
  apiAccessToken: string | undefined,
  requestId: string | undefined,
  speechText: string,
): Promise<void> {
  if (!apiEndpoint || !apiAccessToken || !requestId) return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    await fetch(`${apiEndpoint.replace(/\/+$/, "")}/v1/directives`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiAccessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        header: { requestId },
        directive: {
          type: "VoicePlayer.Speak",
          speech: `<speak>${escapeSsml(speechText)}</speak>`,
        },
      }),
      signal: controller.signal,
    });
  } catch {
    // Progressive response is best-effort only
  } finally {
    clearTimeout(timer);
  }
}

function buildAlexaJsonResponse(output: AlexaActionOutput) {
  const speech = escapeSsml(output.speechText);
  const response: Record<string, unknown> = {
    outputSpeech: {
      type: "SSML",
      ssml: `<speak>${speech}</speak>`,
    },
    shouldEndSession: output.shouldEndSession,
  };

  if (output.repromptText && !output.shouldEndSession) {
    response.reprompt = {
      outputSpeech: {
        type: "SSML",
        ssml: `<speak>${escapeSsml(output.repromptText)}</speak>`,
      },
    };
  }

  if (output.linkAccountCard) {
    response.card = { type: "LinkAccount" };
  } else {
    response.card = {
      type: "Simple",
      title: output.cardTitle.slice(0, 120),
      content: output.cardContent.slice(0, 1800),
    };
  }

  return {
    version: "1.0",
    sessionAttributes: output.sessionAttributes ?? {},
    response,
  };
}

/**
 * Resolve TrackerDo userId from either:
 *  1) OAuth2 Account Linking accessToken (KV lookup)
 *  2) Paired Alexa userId hash (KV lookup)
 */
async function resolveUserIdFromAlexa(
  env: ApiEnv,
  alexaUserId: string | undefined,
  accessToken: string | undefined,
): Promise<string | null> {
  if (accessToken?.trim()) {
    const tokenHash = await sha256Hex(accessToken.trim());
    const raw = await env.SESSION_KV.get(oauthAccessKvKey(tokenHash));
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { userId?: string };
        if (parsed.userId) return parsed.userId;
      } catch {
        // fall through
      }
    }
  }

  if (alexaUserId?.trim()) {
    const hash = await sha256Hex(alexaUserId.trim());
    const raw = await env.SESSION_KV.get(userMapKvKey(hash));
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { userId?: string };
        if (parsed.userId) return parsed.userId;
      } catch {
        // fall through
      }
    }
  }

  return null;
}

async function handleGetSummary(
  env: ApiEnv,
  userId: string,
  prefs: AlexaPrefs,
  requestedMode?: string,
): Promise<AlexaActionOutput> {
  const today = await resolveUserTodayIso(env, userId);
  const mode =
    requestedMode?.toLowerCase().includes("standup") || prefs.summaryMode === "standup"
      ? "standup"
      : "fast";

  // Optimization: serve cached 90s summary from KV when enabled (<10ms)
  if (prefs.preferCachedSummary) {
    const cachedRaw = await env.SESSION_KV.get(summaryCacheKvKey(userId, today, mode));
    if (cachedRaw) {
      try {
        const cached = JSON.parse(cachedRaw) as { speechText: string; cardContent: string };
        if (cached.speechText) {
          return {
            speechText: cached.speechText,
            cardTitle: `TrackerDo Summary (${today})`,
            cardContent: cached.cardContent,
            shouldEndSession: true,
            cached: true,
          };
        }
      } catch {
        // fall through
      }
    }
  }

  const db = drizzle(env.DB, { schema });

  // Single parallel roundtrip across KV + D1 tables (sub-150ms, $0 LLM)
  const [savedStandup, todayWorklogRows, allTaskRows, devinRows, unreadNotifRows] =
    await Promise.all([
      mode === "standup"
        ? loadSavedStandupDraft(env.SESSION_KV, userId, today)
        : Promise.resolve(null),
      db
        .select({
          hoursLogged: worklogs.hoursLogged,
          mood: worklogs.mood,
          contentText: worklogs.contentText,
        })
        .from(worklogs)
        .where(and(eq(worklogs.userId, userId), eq(worklogs.date, today)))
        .limit(1),
      db
        .select({
          id: externalTasks.id,
          externalId: externalTasks.externalId,
          title: externalTasks.title,
          status: externalTasks.status,
          priority: externalTasks.priority,
          dueDate: externalTasks.dueDate,
        })
        .from(externalTasks)
        .where(eq(externalTasks.userId, userId))
        .orderBy(desc(externalTasks.updatedAt))
        .limit(40),
      db
        .select({
          id: devinSessions.id,
          title: devinSessions.title,
          status: devinSessions.status,
          pullRequestsJson: devinSessions.pullRequestsJson,
        })
        .from(devinSessions)
        .where(eq(devinSessions.userId, userId))
        .orderBy(desc(devinSessions.createdAt))
        .limit(10),
      db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.userId, userId), eq(notifications.isRead, false)))
        .limit(25),
    ]);

  const openTasks = allTaskRows
    .filter((t) => isTaskOpen(t.status))
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));

  const activeDevin = devinRows.filter((s) =>
    ACTIVE_DEVIN_STATUS_SET.has((s.status ?? "").toLowerCase()),
  );
  const todayLog = todayWorklogRows[0] ?? null;
  const unreadCount = unreadNotifRows.length;

  let speechText: string;
  let cardContent: string;

  if (mode === "standup" && savedStandup?.standup?.trim()) {
    speechText = `Here is your standup for today. ${sanitizeForVoice(savedStandup.standup, 420)}`;
    cardContent = savedStandup.standup;
  } else {
    const parts: string[] = [];
    if (todayLog && todayLog.hoursLogged > 0) {
      parts.push(
        `You have logged ${todayLog.hoursLogged} ${todayLog.hoursLogged === 1 ? "hour" : "hours"} today.`,
      );
    } else {
      parts.push("You have not logged any hours yet today.");
    }

    if (openTasks.length === 0) {
      parts.push("You have no open tasks.");
    } else {
      const topTitles = openTasks
        .slice(0, 3)
        .map((t) => sanitizeForVoice(t.title, 70))
        .join(", ");
      const urgentCount = openTasks.filter(
        (t) => t.priority === "urgent" || t.priority === "high",
      ).length;
      const priorityNote = urgentCount > 0 ? `, including ${urgentCount} high priority` : "";
      parts.push(
        `You have ${openTasks.length} open ${openTasks.length === 1 ? "task" : "tasks"}${priorityNote}. Top items: ${topTitles}.`,
      );
    }

    if (activeDevin.length > 0) {
      const firstDevin = activeDevin[0];
      parts.push(
        `Devin has ${activeDevin.length} active ${activeDevin.length === 1 ? "session" : "sessions"}, led by ${sanitizeForVoice(firstDevin?.title ?? "your latest task", 60)}.`,
      );
    }

    if (unreadCount > 0) {
      parts.push(
        `You also have ${unreadCount} unread ${unreadCount === 1 ? "notification" : "notifications"}.`,
      );
    }

    speechText = sanitizeForVoice(parts.join(" "), 480);
    const cardLines = [
      `Hours today: ${todayLog?.hoursLogged ?? 0}h${todayLog?.mood ? ` (${todayLog.mood})` : ""}`,
      `Open tasks: ${openTasks.length}`,
      ...openTasks
        .slice(0, 5)
        .map((t) => `• [${t.externalId}] ${t.title}${t.priority ? ` (${t.priority})` : ""}`),
      `Active Devin sessions: ${activeDevin.length}`,
      ...activeDevin.slice(0, 3).map((d) => `• ${d.title} (${d.status})`),
      `Unread notifications: ${unreadCount}`,
    ];
    cardContent = cardLines.join("\n");
  }

  await env.SESSION_KV.put(
    summaryCacheKvKey(userId, today, mode),
    JSON.stringify({ speechText, cardContent, generatedAt: new Date().toISOString() }),
    { expirationTtl: SUMMARY_CACHE_TTL_SECONDS },
  ).catch(() => undefined);

  return {
    speechText,
    cardTitle: `TrackerDo Summary (${today})`,
    cardContent,
    shouldEndSession: true,
    cached: false,
  };
}

async function handleListTasks(
  env: ApiEnv,
  userId: string,
  priorityFilterRaw?: string,
): Promise<AlexaActionOutput> {
  const db = drizzle(env.DB, { schema });
  const { priority, cleanedText } = parsePriorityFromSpeech(priorityFilterRaw);
  const matchedProject = cleanedText
    ? await resolveProjectByRef(env.DB, userId, cleanedText)
    : null;

  const conditions = [eq(externalTasks.userId, userId)];
  if (matchedProject) {
    conditions.push(eq(externalTasks.projectId, matchedProject.id));
  }

  const rows = await db
    .select({
      externalId: externalTasks.externalId,
      title: externalTasks.title,
      status: externalTasks.status,
      priority: externalTasks.priority,
    })
    .from(externalTasks)
    .where(and(...conditions))
    .orderBy(desc(externalTasks.updatedAt))
    .limit(40);

  let open = rows
    .filter((r) => isTaskOpen(r.status))
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));

  if (priority) {
    open = open.filter((r) => r.priority === priority);
  }

  const boardSuffix = matchedProject ? ` in ${matchedProject.name}` : "";
  if (open.length === 0) {
    const label = priority ? `${priority} priority ` : "";
    return {
      speechText: `You have no open ${label}tasks${boardSuffix} right now.`,
      cardTitle: matchedProject ? `TrackerDo · ${matchedProject.name}` : "TrackerDo Tasks",
      cardContent: `No open ${label}tasks${boardSuffix} found.`,
      shouldEndSession: true,
    };
  }

  const top = open.slice(0, 5);
  const spokenList = top.map((t, i) => `${i + 1}: ${sanitizeForVoice(t.title, 70)}`).join(". ");

  const label = priority ? `${priority} priority ` : "";
  const speechText = sanitizeForVoice(
    `You have ${open.length} open ${label}${open.length === 1 ? "task" : "tasks"}${boardSuffix}. ${spokenList}.`,
    480,
  );

  return {
    speechText,
    cardTitle: `Open ${label ? `${priority?.toUpperCase()} ` : ""}Tasks${boardSuffix} (${open.length})`,
    cardContent: top.map((t) => `• [${t.externalId}] ${t.title} (${t.status})`).join("\n"),
    shouldEndSession: true,
  };
}

async function handleAddTask(
  env: ApiEnv,
  ctx: ExecutionContext | undefined,
  userId: string,
  rawTitle: string | undefined,
  rawPriority?: string,
): Promise<AlexaActionOutput> {
  const { priority: parsedFromTitle, cleanedText } = parsePriorityFromSpeech(rawTitle);
  const { priority: parsedExplicit } = parsePriorityFromSpeech(rawPriority);
  const priority = parsedExplicit ?? parsedFromTitle;
  let title = cleanedText.trim();

  if (!title) {
    return {
      speechText: "What task would you like me to add? For example, say add task fix login bug.",
      repromptText: "Tell me the title of the task you want to add.",
      cardTitle: "Add Task",
      cardContent: "No task title heard.",
      shouldEndSession: false,
    };
  }

  // Optional natural project routing: "fix deploy to office" or "buy resistors in hobby"
  let targetProject = null;
  const projectSuffixMatch = /^(.*?)\s+(?:to|in|on|for)\s+([a-z0-9][a-z0-9\s_-]{1,32})$/i.exec(
    title,
  );
  if (projectSuffixMatch?.[1] && projectSuffixMatch?.[2]) {
    const candidate = await resolveProjectByRef(env.DB, userId, projectSuffixMatch[2].trim());
    if (candidate) {
      targetProject = candidate;
      title = projectSuffixMatch[1].trim() || title;
    }
  }
  if (!targetProject) {
    targetProject = await ensureUserDefaultProject(env.DB, userId);
  }

  const db = drizzle(env.DB, { schema });
  const now = new Date();
  const createdIso = now.toISOString();
  const externalId = `TASK-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

  await db.insert(externalTasks).values({
    userId,
    projectId: targetProject.id,
    integrationId: null,
    provider: "gtasks",
    externalId,
    title,
    status: "todo",
    priority,
    metadataJson: JSON.stringify({
      kind: "personal",
      source: "alexa",
      createdAt: createdIso,
      sourceDate: createdIso,
    }),
    syncedAt: now,
    updatedAt: now,
  });

  if (ctx) {
    ctx.waitUntil(invalidateSummaryCache(env, userId));
  } else {
    await invalidateSummaryCache(env, userId);
  }

  const priorityPhrase = priority ? ` with ${priority} priority` : "";
  const boardPhrase = targetProject.isDefault ? "" : ` in ${targetProject.name}`;
  return {
    speechText: sanitizeForVoice(
      `Added task ${title}${priorityPhrase}${boardPhrase} to TrackerDo.`,
    ),
    cardTitle: `Task Added (${externalId})`,
    cardContent: `${title}\nBoard: ${targetProject.name}${priority ? `\nPriority: ${priority}` : ""}\nSource: Alexa Voice`,
    shouldEndSession: true,
  };
}

async function findBestTaskMatch(
  env: ApiEnv,
  userId: string,
  query: string,
  openOnly = true,
): Promise<{
  id: string;
  externalId: string;
  title: string;
  status: string;
} | null> {
  const ftsHits = await runD1TaskFtsSearch(env.DB, userId, query, 8);
  const preferred = openOnly ? ftsHits.filter((h) => isTaskOpen(h.status)) : ftsHits;
  const topHit = preferred[0] ?? ftsHits[0];
  if (topHit) {
    return {
      id: topHit.id,
      externalId: topHit.externalId,
      title: topHit.title,
      status: topHit.status,
    };
  }

  // Fallback token overlap match over recent tasks when FTS5 punctuation/stemming misses
  const db = drizzle(env.DB, { schema });
  const recent = await db
    .select({
      id: externalTasks.id,
      externalId: externalTasks.externalId,
      title: externalTasks.title,
      status: externalTasks.status,
    })
    .from(externalTasks)
    .where(eq(externalTasks.userId, userId))
    .orderBy(desc(externalTasks.updatedAt))
    .limit(50);

  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return null;

  let best: { row: (typeof recent)[number]; score: number } | null = null;
  for (const row of recent) {
    if (openOnly && !isTaskOpen(row.status)) continue;
    const hay = `${row.externalId} ${row.title}`.toLowerCase();
    let score = 0;
    for (const tok of tokens) {
      if (hay.includes(tok)) score += 1;
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { row, score };
    }
  }
  return best?.row ?? null;
}

async function handleCompleteTask(
  env: ApiEnv,
  ctx: ExecutionContext | undefined,
  userId: string,
  query: string | undefined,
): Promise<AlexaActionOutput> {
  const trimmed = query?.trim();
  if (!trimmed) {
    return {
      speechText: "Which task would you like me to mark as done?",
      repromptText: "Say the name of the task to complete.",
      cardTitle: "Complete Task",
      cardContent: "No task specified.",
      shouldEndSession: false,
    };
  }

  const matched = await findBestTaskMatch(env, userId, trimmed, true);
  if (!matched) {
    return {
      speechText: sanitizeForVoice(`I could not find an open task matching ${trimmed}.`),
      cardTitle: "Task Not Found",
      cardContent: `No open task matched "${trimmed}".`,
      shouldEndSession: true,
    };
  }

  const db = drizzle(env.DB, { schema });
  await db
    .update(externalTasks)
    .set({ status: "done", updatedAt: new Date() })
    .where(and(eq(externalTasks.id, matched.id), eq(externalTasks.userId, userId)));

  if (ctx) {
    ctx.waitUntil(invalidateSummaryCache(env, userId));
  } else {
    await invalidateSummaryCache(env, userId);
  }

  return {
    speechText: sanitizeForVoice(`Marked ${matched.title} as done.`),
    cardTitle: `Task Completed (${matched.externalId})`,
    cardContent: `${matched.title}\nStatus: done`,
    shouldEndSession: true,
  };
}

function extractHoursFromNote(rawNote: string): { hours: number; cleanedNote: string } {
  const trimmed = rawNote.trim();
  if (!trimmed) return { hours: 0, cleanedNote: "" };

  // Match patterns like "2 hours on X", "1.5 hrs working on X", "two hours for X", "30 minutes on X"
  const numWord =
    "(?:half|quarter|one|two|three|four|five|six|seven|eight|nine|ten|\\d+(?:\\.\\d+)?)";
  const hrRe = new RegExp(
    `^(${numWord})\\s*(?:h|hr|hrs|hour|hours)\\b(?:\\s+(?:working\\s+on|on|for|about))?\\s*(.*)$`,
    "i",
  );
  const hrMatch = hrRe.exec(trimmed);
  if (hrMatch?.[1]) {
    const parsed = parseSpokenHours(hrMatch[1]);
    if (parsed > 0) {
      return { hours: parsed, cleanedNote: (hrMatch[2] ?? "").trim() };
    }
  }

  const minRe =
    /^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minute|minutes)\b(?:\s+(?:working\s+on|on|for|about))?\s*(.*)$/i;
  const minMatch = minRe.exec(trimmed);
  if (minMatch?.[1]) {
    const mins = Number.parseFloat(minMatch[1]);
    if (Number.isFinite(mins) && mins > 0) {
      const hrs = Math.max(0.05, Math.min(24, Math.round((mins / 60) * 100) / 100));
      return { hours: hrs, cleanedNote: (minMatch[2] ?? "").trim() };
    }
  }

  return { hours: 0, cleanedNote: trimmed };
}

async function handleLogWork(
  env: ApiEnv,
  ctx: ExecutionContext | undefined,
  userId: string,
  rawHours: string | number | undefined,
  rawNote: string | undefined,
): Promise<AlexaActionOutput> {
  let hours = parseSpokenHours(rawHours);
  let note = rawNote?.trim() ?? "";

  if (hours <= 0 && note) {
    const extracted = extractHoursFromNote(note);
    if (extracted.hours > 0) {
      hours = extracted.hours;
      note = extracted.cleanedNote;
    }
  }

  if (!note && hours <= 0) {
    return {
      speechText: "Tell me what you worked on or how many hours to log.",
      repromptText: "For example, say log 2 hours working on the API.",
      cardTitle: "Log Work",
      cardContent: "No worklog note or hours heard.",
      shouldEndSession: false,
    };
  }

  const today = await resolveUserTodayIso(env, userId);
  const db = drizzle(env.DB, { schema });
  const defaultProj = await ensureUserDefaultProject(env.DB, userId);
  const targetProjectId = defaultProj.id;
  const now = new Date();
  const [existing] = await db
    .select()
    .from(worklogs)
    .where(
      and(
        eq(worklogs.userId, userId),
        eq(worklogs.projectId, targetProjectId),
        eq(worklogs.date, today),
      ),
    )
    .limit(1);

  const line = note
    ? hours > 0
      ? `[Alexa · ${hours}h] ${note}`
      : `[Alexa] ${note}`
    : `[Alexa] Logged ${hours}h`;

  const nextJson = appendTipTapParagraph(existing?.contentJson, line);
  const nextMarkdown = existing?.contentMarkdown?.trim()
    ? `${existing.contentMarkdown.trim()}\n- ${line}`
    : `- ${line}`;
  const nextText = existing?.contentText?.trim() ? `${existing.contentText.trim()}\n${line}` : line;
  const nextHours = Math.min(24, Math.round(((existing?.hoursLogged ?? 0) + hours) * 100) / 100);
  const nextWordCount = countWords(nextText);
  const nextHash = await sha256Hex(`${nextText}|${nextHours}`);

  let worklogId: string;
  if (existing) {
    worklogId = existing.id;
    await db
      .update(worklogs)
      .set({
        contentJson: nextJson,
        contentMarkdown: nextMarkdown,
        contentText: nextText,
        contentHash: nextHash,
        wordCount: nextWordCount,
        hoursLogged: nextHours,
        updatedAt: now,
      })
      .where(eq(worklogs.id, existing.id));
  } else {
    worklogId = crypto.randomUUID();
    await db.insert(worklogs).values({
      id: worklogId,
      userId,
      projectId: targetProjectId,
      date: today,
      contentJson: nextJson,
      contentMarkdown: nextMarkdown,
      contentText: nextText,
      contentHash: nextHash,
      wordCount: nextWordCount,
      hoursLogged: nextHours,
      mood: "good",
      createdAt: now,
      updatedAt: now,
    });
  }

  const bgWork = Promise.all([
    invalidateSummaryCache(env, userId),
    invalidateStatsCache(userId, monthOfDate(today)).catch(() => undefined),
    env.INGEST_QUEUE.send({
      kind: "index_worklog",
      worklogId,
      userId,
      date: today,
      contentHash: nextHash,
    }).catch(() => undefined),
  ]);
  if (ctx) {
    ctx.waitUntil(bgWork);
  } else {
    await bgWork;
  }

  const hoursPhrase = hours > 0 ? `${hours} ${hours === 1 ? "hour" : "hours"}` : "your update";
  const notePhrase = note ? ` for ${note}` : "";
  return {
    speechText: sanitizeForVoice(
      `Logged ${hoursPhrase}${notePhrase} to today's worklog. Your total today is now ${nextHours} ${nextHours === 1 ? "hour" : "hours"}.`,
    ),
    cardTitle: `Worklog Updated (${today})`,
    cardContent: `${line}\nTotal hours today: ${nextHours}h`,
    shouldEndSession: true,
  };
}

/**
 * Executes Devin delegation with a 2.5-second fast-race window + ctx.waitUntil background safety.
 * Guarantees Alexa NEVER hits the 8-second timeout while still giving immediate confirmation
 * whenever Devin responds quickly.
 */
async function executeDevinDispatch(
  env: ApiEnv,
  ctx: ExecutionContext | undefined,
  userId: string,
  action: PendingDevinAction,
): Promise<AlexaActionOutput> {
  const devinConn = await loadUserDevinIntegration(env.DB, userId);
  if (!devinConn) {
    return {
      speechText:
        "Devin is not connected to your TrackerDo account yet. Connect Devin in the Integrations page first.",
      cardTitle: "Devin Not Connected",
      cardContent: "Open TrackerDo → Integrations → Devin AI to connect your Devin API key.",
      shouldEndSession: true,
    };
  }

  const dispatchPromise = dispatchTaskToDevin(env.DB, {
    userId,
    taskId: action.taskId,
    title: action.taskTitle,
    prompt: action.prompt,
    extraInstructions: action.extraInstructions ?? "Delegated via Amazon Alexa voice command.",
    includeTaskContext: true,
  })
    .then(async (session) => {
      await invalidateSummaryCache(env, userId);
      return { ok: true as const, session };
    })
    .catch(async (cause) => {
      const msg = cause instanceof Error ? cause.message : "Failed to start Devin session";
      await createInAppNotification(env.DB, {
        userId,
        kind: "devin",
        title: `Alexa → Devin delegation failed: ${action.taskTitle}`,
        body: msg,
        relatedTaskId: action.taskId ?? null,
      }).catch(() => undefined);
      return { ok: false as const, error: msg };
    });

  if (ctx) {
    ctx.waitUntil(dispatchPromise);
  }

  const raceResult = await Promise.race([
    dispatchPromise,
    new Promise<{ ok: "pending" }>((resolve) =>
      setTimeout(() => resolve({ ok: "pending" }), DEVIN_FAST_RACE_MS),
    ),
  ]);

  if (raceResult.ok === "pending") {
    return {
      speechText: sanitizeForVoice(
        `Got it. I am spinning up a Devin session for ${action.taskTitle} now. You will get a notification in TrackerDo as soon as it is live.`,
      ),
      cardTitle: "Devin Delegation Queued",
      cardContent: `Task: ${action.taskTitle}${action.taskExternalId ? ` (${action.taskExternalId})` : ""}\nStatus: Starting in background`,
      shouldEndSession: true,
    };
  }

  if (!raceResult.ok) {
    return {
      speechText: sanitizeForVoice(
        `Sorry, I could not start the Devin session for ${action.taskTitle}. ${raceResult.error}`,
      ),
      cardTitle: "Devin Delegation Failed",
      cardContent: `${action.taskTitle}\nError: ${raceResult.error}`,
      shouldEndSession: true,
    };
  }

  return {
    speechText: sanitizeForVoice(`Done! Devin has started working on ${raceResult.session.title}.`),
    cardTitle: "Delegated to Devin",
    cardContent: `Session: ${raceResult.session.title}\nStatus: ${raceResult.session.status}${raceResult.session.url ? `\nURL: ${raceResult.session.url}` : ""}`,
    shouldEndSession: true,
  };
}

async function handleDelegateToDevin(
  env: ApiEnv,
  ctx: ExecutionContext | undefined,
  userId: string,
  prefs: AlexaPrefs,
  rawQuery: string | undefined,
  extraInstructions?: string,
): Promise<AlexaActionOutput> {
  const query = rawQuery?.trim();
  if (!query) {
    return {
      speechText: "Which task would you like me to delegate to Devin?",
      repromptText: "Tell me the name of the task to hand off to Devin.",
      cardTitle: "Delegate to Devin",
      cardContent: "No task specified for Devin.",
      shouldEndSession: false,
    };
  }

  // Fast pre-check before asking confirmation so we don't waste a voice turn if Devin isn't linked
  const [devinConn, matched] = await Promise.all([
    loadUserDevinIntegration(env.DB, userId),
    findBestTaskMatch(env, userId, query, true),
  ]);

  if (!devinConn) {
    return {
      speechText:
        "Devin is not connected yet. Open TrackerDo Integrations to add your Devin API key first.",
      cardTitle: "Devin Not Connected",
      cardContent: "Connect Devin AI in TrackerDo → Integrations.",
      shouldEndSession: true,
    };
  }

  const pendingAction: PendingDevinAction = matched
    ? {
        kind: "delegate_devin",
        taskId: matched.id,
        taskExternalId: matched.externalId,
        taskTitle: matched.title,
        extraInstructions: extraInstructions?.trim() || undefined,
        createdAtMs: Date.now(),
      }
    : {
        kind: "delegate_devin",
        taskTitle: query,
        prompt: query,
        extraInstructions: extraInstructions?.trim() || undefined,
        createdAtMs: Date.now(),
      };

  if (prefs.requireDevinConfirmation) {
    const promptMsg = matched
      ? `I found task ${sanitizeForVoice(matched.title, 100)}. Should I delegate it to Devin?`
      : `I did not find an existing task matching ${sanitizeForVoice(query, 80)}, so I can start a new Devin session with that instruction. Should I go ahead?`;
    return {
      speechText: promptMsg,
      repromptText: "Say yes to delegate to Devin, or no to cancel.",
      cardTitle: "Confirm Devin Delegation",
      cardContent: matched
        ? `Matched task: [${matched.externalId}] ${matched.title}\nSay "Yes" to start Devin.`
        : `Ad-hoc Devin task: ${query}\nSay "Yes" to start Devin.`,
      shouldEndSession: false,
      sessionAttributes: { pendingAction },
    };
  }

  return executeDevinDispatch(env, ctx, userId, pendingAction);
}

async function handleDevinStatus(env: ApiEnv, userId: string): Promise<AlexaActionOutput> {
  const db = drizzle(env.DB, { schema });
  const rows = await db
    .select({
      title: devinSessions.title,
      status: devinSessions.status,
      pullRequestsJson: devinSessions.pullRequestsJson,
      createdAt: devinSessions.createdAt,
    })
    .from(devinSessions)
    .where(eq(devinSessions.userId, userId))
    .orderBy(desc(devinSessions.createdAt))
    .limit(10);

  if (rows.length === 0) {
    return {
      speechText: "You do not have any Devin sessions yet.",
      cardTitle: "Devin Status",
      cardContent: "No Devin sessions found.",
      shouldEndSession: true,
    };
  }

  const active = rows.filter((r) => ACTIVE_DEVIN_STATUS_SET.has((r.status ?? "").toLowerCase()));
  if (active.length === 0) {
    const latest = rows[0];
    return {
      speechText: sanitizeForVoice(
        `Devin has no active sessions right now. The most recent session was ${latest?.title ?? "untitled"}, which is ${latest?.status ?? "finished"}.`,
      ),
      cardTitle: "Devin Status",
      cardContent: rows
        .slice(0, 5)
        .map((r) => `• ${r.title} — ${r.status}`)
        .join("\n"),
      shouldEndSession: true,
    };
  }

  const summaryItems = active
    .slice(0, 3)
    .map((r) => `${sanitizeForVoice(r.title, 65)} is ${r.status}`)
    .join(". ");

  return {
    speechText: sanitizeForVoice(
      `Devin has ${active.length} active ${active.length === 1 ? "session" : "sessions"}. ${summaryItems}.`,
      460,
    ),
    cardTitle: `Active Devin Sessions (${active.length})`,
    cardContent: active.map((r) => `• ${r.title} (${r.status})`).join("\n"),
    shouldEndSession: true,
  };
}

async function handleAskBrain(
  env: ApiEnv,
  userId: string,
  question: string | undefined,
  progressiveCtx?: { apiEndpoint?: string; apiAccessToken?: string; requestId?: string },
): Promise<AlexaActionOutput> {
  const trimmed = question?.trim();
  if (!trimmed) {
    return {
      speechText: "What would you like to ask your TrackerDo brain?",
      repromptText: "Ask me anything about your tasks or worklogs.",
      cardTitle: "Ask TrackerDo Brain",
      cardContent: "No question heard.",
      shouldEndSession: false,
    };
  }

  if (progressiveCtx) {
    void sendProgressiveResponse(
      progressiveCtx.apiEndpoint,
      progressiveCtx.apiAccessToken,
      progressiveCtx.requestId,
      "Checking your TrackerDo workspace.",
    );
  }

  // Race full Agentic Brain against a strict 5.2s timeout so Alexa never times out at 8s
  const brainPromise = askAgenticBrain({
    env,
    rawDb: env.DB,
    userId,
    question: trimmed,
    limit: 5,
  })
    .then((res) => ({ kind: "brain" as const, res }))
    .catch(() => ({ kind: "error" as const }));

  const timeoutPromise = new Promise<{ kind: "timeout" }>((resolve) =>
    setTimeout(() => resolve({ kind: "timeout" }), BRAIN_TIMEOUT_MS),
  );

  const winner = await Promise.race([brainPromise, timeoutPromise]);
  if (winner.kind === "brain" && winner.res.answer.trim()) {
    return {
      speechText: sanitizeForVoice(winner.res.answer, 460),
      cardTitle: `TrackerDo Brain: ${trimmed.slice(0, 60)}`,
      cardContent: winner.res.answer.slice(0, 1800),
      shouldEndSession: true,
    };
  }

  // Ultra-fast local FTS5 fallback
  const [hits, tasks] = await Promise.all([
    runHybridRetrieval(env.DB, env.SESSION_KV, userId, trimmed, 3).catch(() => []),
    runD1TaskFtsSearch(env.DB, userId, trimmed, 3).catch(() => []),
  ]);

  if (tasks.length === 0 && hits.length === 0) {
    return {
      speechText: sanitizeForVoice(`I could not find anything in TrackerDo about ${trimmed}.`),
      cardTitle: "TrackerDo Brain",
      cardContent: `No matches for "${trimmed}".`,
      shouldEndSession: true,
    };
  }

  const lines: string[] = [];
  if (tasks[0]) {
    lines.push(`Top matching task is ${tasks[0].title}, currently ${tasks[0].status}.`);
  }
  if (hits[0]) {
    lines.push(`From your worklog on ${hits[0].date}: ${hits[0].snippet}`);
  }
  const speech = sanitizeForVoice(lines.join(" "), 450);
  return {
    speechText: speech,
    cardTitle: `Quick Search: ${trimmed.slice(0, 60)}`,
    cardContent: lines.join("\n"),
    shouldEndSession: true,
  };
}

async function handlePairAccount(
  env: ApiEnv,
  alexaUserId: string | undefined,
  rawCode: string | undefined,
): Promise<AlexaActionOutput> {
  if (!alexaUserId?.trim()) {
    return {
      speechText:
        "I could not identify your Alexa account. Please try again from your Echo device.",
      cardTitle: "Pairing Error",
      cardContent: "Missing Alexa user ID.",
      shouldEndSession: true,
    };
  }

  const normalizedCode = (rawCode ?? "").replace(/\D+/g, "");
  if (normalizedCode.length !== 6) {
    return {
      speechText:
        "Please tell me the 6 digit pairing code shown on your TrackerDo Integrations page.",
      repromptText: "Say pair code followed by your 6 digit number.",
      cardTitle: "Link TrackerDo",
      cardContent: "Generate a 6-digit pairing code in TrackerDo → Integrations → Amazon Alexa.",
      shouldEndSession: false,
    };
  }

  const rawEntry = await env.SESSION_KV.get(pairCodeKvKey(normalizedCode));
  if (!rawEntry) {
    return {
      speechText:
        "That pairing code is invalid or expired. Generate a fresh code in TrackerDo Integrations and try again.",
      cardTitle: "Invalid Pairing Code",
      cardContent: `Code ${normalizedCode} was not found or expired.`,
      shouldEndSession: true,
    };
  }

  let userId: string | null = null;
  try {
    const parsed = JSON.parse(rawEntry) as { userId?: string };
    userId = parsed.userId ?? null;
  } catch {
    userId = null;
  }

  if (!userId) {
    return {
      speechText:
        "That pairing code could not be verified. Please generate a new one in TrackerDo.",
      cardTitle: "Pairing Error",
      cardContent: "Invalid pairing record.",
      shouldEndSession: true,
    };
  }

  const alexaHash = await sha256Hex(alexaUserId.trim());
  const nowIso = new Date().toISOString();
  const state = await loadAlexaState(env, userId);

  // Clean up any previous Alexa user mapping for this TrackerDo user
  if (state.alexaUserIdHash && state.alexaUserIdHash !== alexaHash) {
    await env.SESSION_KV.delete(userMapKvKey(state.alexaUserIdHash)).catch(() => undefined);
  }

  state.linked = true;
  state.linkedAt = nowIso;
  state.alexaUserIdHash = alexaHash;
  state.alexaUserIdSuffix = alexaUserId.trim().slice(-6);
  state.activePairingCode = null;
  state.pairingCodeExpiresAt = null;
  state.lastUsedAt = nowIso;
  state.lastIntent = "PairAccountIntent";

  await Promise.all([
    env.SESSION_KV.put(userMapKvKey(alexaHash), JSON.stringify({ userId, linkedAt: nowIso })),
    saveAlexaState(env, userId, state),
    env.SESSION_KV.delete(pairCodeKvKey(normalizedCode)),
  ]);

  return {
    speechText:
      "Your Alexa device is now linked to TrackerDo! You can ask for your daily summary, add tasks, log work, or delegate tasks to Devin.",
    cardTitle: "TrackerDo Linked",
    cardContent: "Alexa voice control is now active for your TrackerDo account.",
    shouldEndSession: true,
  };
}

type SyncableAlexaSource = "github" | "jira" | "gtasks" | "mcp" | "devin";

function normalizeSyncSourceSlot(raw: string | undefined): SyncableAlexaSource | undefined {
  const s = raw?.trim().toLowerCase() ?? "";
  if (!s || s === "all" || s === "everything" || s === "sources" || s === "tasks") {
    return undefined;
  }
  if (s.includes("git") || s.includes("pr") || s.includes("pull")) return "github";
  if (s.includes("jira") || s.includes("ticket")) return "jira";
  if (s.includes("google") || s.includes("gtask")) return "gtasks";
  if (s.includes("mcp") || s.includes("meeting")) return "mcp";
  if (s.includes("devin")) return "devin";
  return undefined;
}

function sourceDisplayLabel(provider: string): string {
  switch (provider) {
    case "github":
      return "GitHub";
    case "jira":
      return "Jira";
    case "gtasks":
      return "Google Tasks";
    case "mcp":
      return "Custom MCP";
    case "devin":
      return "Devin";
    default:
      return provider;
  }
}

async function handleSyncSources(
  env: ApiEnv,
  ctx: ExecutionContext | undefined,
  userId: string,
  rawSource?: string,
): Promise<AlexaActionOutput> {
  const target = normalizeSyncSourceSlot(rawSource);

  if (target === "devin") {
    const devinConn = await loadUserDevinIntegration(env.DB, userId);
    if (!devinConn) {
      return {
        speechText: "Devin is not connected yet. Connect Devin in TrackerDo Integrations first.",
        cardTitle: "Sync Devin",
        cardContent: "Devin integration is not connected.",
        shouldEndSession: true,
      };
    }
    const bg = Promise.all([
      syncActiveDevinSessionsCron(env.DB, {
        encryptionSecret: getEncryptionSecret(env),
        allowLocalHttp: isLocalApiOrigin(env.BETTER_AUTH_URL),
      }).catch(() => undefined),
      invalidateSummaryCache(env, userId),
    ]);
    if (ctx) {
      ctx.waitUntil(bg);
    } else {
      await bg;
    }
    return {
      speechText: "Refreshing your active Devin sessions now.",
      cardTitle: "Syncing Devin",
      cardContent: "Refreshing active Devin session statuses in the background.",
      shouldEndSession: true,
    };
  }

  const db = drizzle(env.DB, { schema });
  const syncableProviders = target ? [target] : (["github", "jira", "gtasks", "mcp"] as const);
  const connectedRows = await db
    .select({
      id: integrations.id,
      provider: integrations.provider,
      displayName: integrations.displayName,
    })
    .from(integrations)
    .where(
      and(
        eq(integrations.userId, userId),
        eq(integrations.status, "connected"),
        inArray(integrations.provider, [...syncableProviders]),
      ),
    );

  if (connectedRows.length === 0) {
    const label = target ? sourceDisplayLabel(target) : "any external task sources";
    return {
      speechText: `You do not have ${label} connected yet. Connect them in TrackerDo Integrations first.`,
      cardTitle: "No Sources to Sync",
      cardContent: `No connected ${label} found.`,
      shouldEndSession: true,
    };
  }

  const workflowId = `alexa-sync-${userId.slice(0, 8)}-${crypto.randomUUID().slice(0, 8)}`;
  await env.TASK_SYNC_WORKFLOW.create({
    id: workflowId,
    params: {
      userId,
      provider: target,
      fullSync: false,
    },
  });

  if (ctx) {
    ctx.waitUntil(invalidateSummaryCache(env, userId));
  } else {
    await invalidateSummaryCache(env, userId);
  }

  const uniqueNames = Array.from(new Set(connectedRows.map((r) => sourceDisplayLabel(r.provider))));
  const listPhrase =
    uniqueNames.length === 1
      ? uniqueNames[0]
      : `${uniqueNames.slice(0, -1).join(", ")} and ${uniqueNames[uniqueNames.length - 1]}`;

  return {
    speechText: sanitizeForVoice(
      `Syncing ${listPhrase} now. Your latest tasks will be ready in a few seconds.`,
    ),
    cardTitle: "Source Sync Queued",
    cardContent: `Workflow: ${workflowId}\nSources: ${connectedRows.map((r) => r.displayName).join(", ")}\nMode: Incremental`,
    shouldEndSession: true,
  };
}

/**
 * Main Alexa Custom Skill HTTPS webhook endpoint: POST /api/v1/webhooks/alexa
 */
export async function handleAlexaWebhook(
  request: Request,
  env: ApiEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  const startedAt = Date.now();
  const rawBuffer = await request.arrayBuffer();
  const rawBytes = new Uint8Array(rawBuffer);

  let envelope: AlexaRequestEnvelope;
  try {
    const text = new TextDecoder().decode(rawBytes);
    envelope = JSON.parse(text) as AlexaRequestEnvelope;
  } catch {
    return Response.json({ error: "Invalid Alexa JSON payload" }, { status: 400 });
  }

  const applicationId =
    envelope.session?.application?.applicationId ??
    envelope.context?.System?.application?.applicationId;

  const verification = await verifyAlexaHttpRequest({
    request,
    rawBody: rawBytes,
    timestamp: envelope.request?.timestamp,
    applicationId,
    env,
  });

  if (!verification.ok) {
    console.warn("[alexa] request rejected", {
      reason: verification.reason,
      certUrl: request.headers.get("SignatureCertChainUrl"),
      hasSig256: Boolean(request.headers.get("Signature-256")),
      hasSig: Boolean(request.headers.get("Signature")),
      timestamp: envelope.request?.timestamp,
      reqType: envelope.request?.type,
      applicationId,
    });
    return Response.json(
      { error: verification.reason ?? "Invalid Alexa request signature" },
      { status: 400 },
    );
  }

  const reqType = envelope.request?.type ?? "";
  if (reqType === "SessionEndedRequest") {
    return Response.json({ version: "1.0", response: { shouldEndSession: true } });
  }

  const alexaUserId = envelope.session?.user?.userId ?? envelope.context?.System?.user?.userId;
  const accessToken =
    envelope.session?.user?.accessToken ?? envelope.context?.System?.user?.accessToken;
  const intentName = reqType === "IntentRequest" ? (envelope.request?.intent?.name ?? "") : reqType;
  const slots = envelope.request?.intent?.slots;
  const sessionAttrs: AlexaSessionAttributes = envelope.session?.attributes ?? {};

  // Allow pairing even before the user is linked!
  if (intentName === "PairAccountIntent") {
    const codeSlot = getSlotValue(slots, "code", "pairingCode", "pin");
    const output = await handlePairAccount(env, alexaUserId, codeSlot);
    return Response.json(buildAlexaJsonResponse(output));
  }

  const userId = await resolveUserIdFromAlexa(env, alexaUserId, accessToken);
  if (!userId) {
    const output: AlexaActionOutput = {
      speechText:
        "Hi from Tracker Buddy! To connect your account, open TrackerDo Integrations, generate an Alexa code, and say: Alexa, ask tracker buddy to link code, followed by your 6 digits.",
      repromptText: "Say link code followed by your 6 digit code from TrackerDo.",
      cardTitle: "Link TrackerDo Account",
      cardContent:
        "Generate a 6-digit code in TrackerDo → Integrations → Amazon Alexa, then say: Alexa, ask tracker buddy to link code <6 digits>.",
      shouldEndSession: false,
      linkAccountCard: true,
    };
    return Response.json(buildAlexaJsonResponse(output));
  }

  const state = await loadAlexaState(env, userId);

  // Optional per-user Skill ID guard
  if (
    state.prefs.skillId?.trim() &&
    applicationId &&
    applicationId !== state.prefs.skillId.trim()
  ) {
    return Response.json({ error: "Alexa Skill ID mismatch" }, { status: 400 });
  }

  const progressiveCtx = {
    apiEndpoint: envelope.context?.System?.apiEndpoint,
    apiAccessToken: envelope.context?.System?.apiAccessToken,
    requestId: envelope.request?.requestId,
  };

  let output: AlexaActionOutput;

  switch (intentName) {
    case "LaunchRequest": {
      output = {
        speechText:
          "Hi from Tracker Buddy! You can ask for your task summary, add a task, log work hours, check Devin status, or delegate a task to Devin. What would you like to do?",
        repromptText: "Try saying task summary, or delegate a task to Devin.",
        cardTitle: "Tracker Buddy · TrackerDo",
        cardContent:
          "Try: Task summary • List my tasks • Add task <title> • Log work <hours> hours on <note> • Delegate <task> to Devin • Devin status",
        shouldEndSession: false,
      };
      break;
    }

    case "GetSummaryIntent": {
      const modeSlot = getSlotValue(slots, "mode", "summaryType");
      output = await handleGetSummary(env, userId, state.prefs, modeSlot);
      break;
    }

    case "ListTasksIntent": {
      const prioritySlot = getSlotValue(slots, "priority");
      output = await handleListTasks(env, userId, prioritySlot);
      break;
    }

    case "AddTaskIntent": {
      const titleSlot = getSlotValue(slots, "taskTitle", "title", "task", "query");
      const prioritySlot = getSlotValue(slots, "priority");
      output = await handleAddTask(env, ctx, userId, titleSlot, prioritySlot);
      break;
    }

    case "CompleteTaskIntent": {
      const taskSlot = getSlotValue(slots, "taskTitle", "title", "task", "query");
      output = await handleCompleteTask(env, ctx, userId, taskSlot);
      break;
    }

    case "LogWorkIntent": {
      const hoursSlot = getSlotValue(slots, "hours", "duration");
      const noteSlot = getSlotValue(slots, "note", "workNote", "activity", "query");
      output = await handleLogWork(env, ctx, userId, hoursSlot, noteSlot);
      break;
    }

    case "SyncSourcesIntent": {
      const sourceSlot = getSlotValue(slots, "source", "provider");
      output = await handleSyncSources(env, ctx, userId, sourceSlot);
      break;
    }

    case "DelegateToDevinIntent": {
      const taskSlot = getSlotValue(slots, "taskTitle", "task", "query", "title");
      const extraSlot = getSlotValue(slots, "instructions", "extraInstructions");
      output = await handleDelegateToDevin(env, ctx, userId, state.prefs, taskSlot, extraSlot);
      break;
    }

    case "DevinStatusIntent": {
      output = await handleDevinStatus(env, userId);
      break;
    }

    case "AskBrainIntent": {
      const qSlot = getSlotValue(slots, "question", "query");
      output = await handleAskBrain(env, userId, qSlot, progressiveCtx);
      break;
    }

    case "AMAZON.YesIntent": {
      const pending = sessionAttrs.pendingAction;
      if (pending && pending.kind === "delegate_devin") {
        output = await executeDevinDispatch(env, ctx, userId, pending);
      } else {
        output = {
          speechText:
            "What would you like me to do? You can ask for your summary or delegate a task to Devin.",
          repromptText: "Try saying get my summary.",
          cardTitle: "TrackerDo",
          cardContent: "No pending action to confirm.",
          shouldEndSession: false,
        };
      }
      break;
    }

    case "AMAZON.NoIntent": {
      if (sessionAttrs.pendingAction) {
        output = {
          speechText: "Okay, cancelled. I did not send anything to Devin.",
          cardTitle: "Cancelled",
          cardContent: "Devin delegation cancelled.",
          shouldEndSession: true,
        };
      } else {
        output = {
          speechText: "Okay, let me know if you need anything else.",
          cardTitle: "TrackerDo",
          cardContent: "Session ended.",
          shouldEndSession: true,
        };
      }
      break;
    }

    case "AMAZON.HelpIntent": {
      output = {
        speechText:
          "With TrackerDo, you can say: get my summary, list my tasks, add task fix login bug, log 2 hours working on API, check Devin status, or delegate the OAuth task to Devin.",
        repromptText: "What would you like to do?",
        cardTitle: "TrackerDo Voice Help",
        cardContent:
          "Commands:\n• Get my summary\n• List my tasks\n• Add task <title>\n• Complete task <title>\n• Log <hours> hours <note>\n• Delegate <task> to Devin\n• Check Devin status\n• Ask TrackerDo <question>",
        shouldEndSession: false,
      };
      break;
    }

    case "AMAZON.CancelIntent":
    case "AMAZON.StopIntent":
    case "AMAZON.NavigateHomeIntent": {
      output = {
        speechText: "Goodbye from TrackerDo.",
        cardTitle: "TrackerDo",
        cardContent: "Session ended.",
        shouldEndSession: true,
      };
      break;
    }

    default: {
      output = {
        speechText:
          "Sorry, I did not catch that. Try saying: my summary, list my tasks, add task, log work, or delegate a task to Devin.",
        repromptText: "Try saying my summary, or list my tasks.",
        cardTitle: "TrackerDo Voice Commands",
        cardContent:
          "Try saying:\n• My summary / task summary\n• List my tasks\n• Add task <title>\n• Complete task <title>\n• Log work <hours> hours on <note>\n• Delegate <task> to Devin\n• Devin status",
        shouldEndSession: false,
      };
      break;
    }
  }

  const latencyMs = Date.now() - startedAt;
  recordAlexaEventAsync(env, ctx, userId, {
    intent: intentName || "Unknown",
    spokenSummary: output.speechText,
    latencyMs,
    cached: Boolean(output.cached),
  });

  return Response.json(buildAlexaJsonResponse(output));
}

// ─── Authenticated TrackerDo API Helpers (used by AlexaHandlers) ──────────────

function resolveApiBaseUrl(env: ApiEnv): string {
  return (env.BETTER_AUTH_URL || "https://api.trackerdo.com").replace(/\/+$/, "");
}

export async function getAlexaStatusForUser(
  env: ApiEnv,
  userId: string,
): Promise<AlexaStatusResult> {
  const [state, devinConn] = await Promise.all([
    loadAlexaState(env, userId),
    loadUserDevinIntegration(env.DB, userId).catch(() => null),
  ]);
  const apiBase = resolveApiBaseUrl(env);
  return {
    linked: state.linked,
    linkedAt: state.linkedAt,
    alexaUserIdSuffix: state.alexaUserIdSuffix,
    lastUsedAt: state.lastUsedAt,
    lastIntent: state.lastIntent,
    devinConnected: Boolean(devinConn),
    activePairingCode: state.activePairingCode,
    pairingCodeExpiresAt: state.pairingCodeExpiresAt,
    webhookUrl: `${apiBase}/api/v1/webhooks/alexa`,
    oauthAuthorizeUrl: `${apiBase}/oauth/alexa/authorize`,
    oauthTokenUrl: `${apiBase}/oauth/alexa/token`,
    prefs: state.prefs,
    recentEvents: state.recentEvents,
  };
}

export async function generateAlexaPairCodeForUser(
  env: ApiEnv,
  userId: string,
): Promise<AlexaPairCodeResult> {
  const state = await loadAlexaState(env, userId);

  // Clean up any previous unexpired code for this user
  if (state.activePairingCode) {
    await env.SESSION_KV.delete(pairCodeKvKey(state.activePairingCode)).catch(() => undefined);
  }

  const randomBytes = new Uint32Array(1);
  crypto.getRandomValues(randomBytes);
  const codeNum = 100_000 + ((randomBytes[0] ?? 0) % 900_000);
  const code = String(codeNum);
  const expiresAt = new Date(Date.now() + PAIR_CODE_TTL_SECONDS * 1000).toISOString();

  state.activePairingCode = code;
  state.pairingCodeExpiresAt = expiresAt;

  await Promise.all([
    env.SESSION_KV.put(
      pairCodeKvKey(code),
      JSON.stringify({ userId, createdAt: new Date().toISOString(), expiresAt }),
      { expirationTtl: PAIR_CODE_TTL_SECONDS },
    ),
    saveAlexaState(env, userId, state),
  ]);

  return {
    code,
    expiresAt,
    expiresInSeconds: PAIR_CODE_TTL_SECONDS,
    voicePrompt: `Alexa, ask tracker buddy to link code ${code}`,
  };
}

export async function updateAlexaPrefsForUser(
  env: ApiEnv,
  userId: string,
  input: AlexaUpdatePrefsInput,
): Promise<AlexaPrefs> {
  const state = await loadAlexaState(env, userId);
  const nextPrefs: AlexaPrefs = {
    requireDevinConfirmation:
      typeof input.requireDevinConfirmation === "boolean"
        ? input.requireDevinConfirmation
        : state.prefs.requireDevinConfirmation,
    preferCachedSummary:
      typeof input.preferCachedSummary === "boolean"
        ? input.preferCachedSummary
        : state.prefs.preferCachedSummary,
    summaryMode: input.summaryMode ?? state.prefs.summaryMode,
    skillId: input.skillId !== undefined ? input.skillId?.trim() || null : state.prefs.skillId,
    deviceLabel:
      input.deviceLabel !== undefined ? input.deviceLabel?.trim() || null : state.prefs.deviceLabel,
  };
  state.prefs = nextPrefs;
  await Promise.all([saveAlexaState(env, userId, state), invalidateSummaryCache(env, userId)]);
  return nextPrefs;
}

export async function unlinkAlexaForUser(env: ApiEnv, userId: string): Promise<void> {
  const state = await loadAlexaState(env, userId);
  const deletions: Array<Promise<unknown>> = [invalidateSummaryCache(env, userId)];

  if (state.alexaUserIdHash) {
    deletions.push(env.SESSION_KV.delete(userMapKvKey(state.alexaUserIdHash)));
  }
  if (state.activePairingCode) {
    deletions.push(env.SESSION_KV.delete(pairCodeKvKey(state.activePairingCode)));
  }
  if (state.oauthAccessTokenHash) {
    deletions.push(env.SESSION_KV.delete(oauthAccessKvKey(state.oauthAccessTokenHash)));
  }
  if (state.oauthRefreshTokenHash) {
    deletions.push(env.SESSION_KV.delete(oauthRefreshKvKey(state.oauthRefreshTokenHash)));
  }

  state.linked = false;
  state.linkedAt = null;
  state.alexaUserIdHash = null;
  state.alexaUserIdSuffix = null;
  state.activePairingCode = null;
  state.pairingCodeExpiresAt = null;
  state.oauthAccessTokenHash = null;
  state.oauthRefreshTokenHash = null;

  deletions.push(saveAlexaState(env, userId, state));
  await Promise.all(deletions.map((p) => p.catch(() => undefined)));
}

/**
 * In-app simulator so users can test any voice command directly from the Integrations UI.
 */
export async function simulateAlexaCommandForUser(
  env: ApiEnv,
  ctx: ExecutionContext | undefined,
  userId: string,
  input: AlexaSimulateInput,
): Promise<AlexaSimulateResult> {
  const startedAt = Date.now();
  const state = await loadAlexaState(env, userId);

  let sessionAttrs: AlexaSessionAttributes = {};
  if (input.sessionAttributesJson?.trim()) {
    try {
      const parsed = JSON.parse(input.sessionAttributesJson) as AlexaSessionAttributes;
      if (parsed && typeof parsed === "object") {
        sessionAttrs = parsed;
      }
    } catch {
      sessionAttrs = {};
    }
  }

  let output: AlexaActionOutput;
  switch (input.intent) {
    case "GetSummaryIntent":
      output = await handleGetSummary(env, userId, state.prefs, input.query);
      break;
    case "ListTasksIntent":
      output = await handleListTasks(env, userId, input.priority ?? input.query);
      break;
    case "AddTaskIntent":
      output = await handleAddTask(
        env,
        ctx,
        userId,
        input.taskTitle ?? input.query,
        input.priority,
      );
      break;
    case "CompleteTaskIntent":
      output = await handleCompleteTask(env, ctx, userId, input.taskTitle ?? input.query);
      break;
    case "LogWorkIntent":
      output = await handleLogWork(env, ctx, userId, input.hours, input.note ?? input.query);
      break;
    case "SyncSourcesIntent":
      output = await handleSyncSources(env, ctx, userId, input.query);
      break;
    case "DelegateToDevinIntent":
      output = await handleDelegateToDevin(
        env,
        ctx,
        userId,
        state.prefs,
        input.taskTitle ?? input.query,
        input.note,
      );
      break;
    case "DevinStatusIntent":
      output = await handleDevinStatus(env, userId);
      break;
    case "AskBrainIntent":
      output = await handleAskBrain(env, userId, input.query ?? input.note);
      break;
    case "AMAZON.YesIntent":
      if (sessionAttrs.pendingAction?.kind === "delegate_devin") {
        output = await executeDevinDispatch(env, ctx, userId, sessionAttrs.pendingAction);
      } else {
        output = {
          speechText: "There is no pending action to confirm.",
          cardTitle: "TrackerDo",
          cardContent: "No pending confirmation.",
          shouldEndSession: true,
        };
      }
      break;
    case "AMAZON.NoIntent":
      output = {
        speechText: "Okay, cancelled.",
        cardTitle: "Cancelled",
        cardContent: "Action cancelled.",
        shouldEndSession: true,
      };
      break;
  }

  const latencyMs = Date.now() - startedAt;
  recordAlexaEventAsync(env, ctx, userId, {
    intent: input.intent,
    spokenSummary: output.speechText,
    latencyMs,
    cached: Boolean(output.cached),
  });

  const nextAttrs =
    output.sessionAttributes && Object.keys(output.sessionAttributes).length > 0
      ? JSON.stringify(output.sessionAttributes)
      : null;

  return {
    intent: input.intent,
    speechText: output.speechText,
    cardTitle: output.cardTitle,
    cardContent: output.cardContent,
    shouldEndSession: output.shouldEndSession,
    latencyMs,
    cached: Boolean(output.cached),
    pendingConfirmation: Boolean(output.sessionAttributes?.pendingAction),
    sessionAttributesJson: nextAttrs,
  };
}

// ─── OAuth 2.0 Account Linking for Alexa Skill Store / Multi-User ────────────

function isAllowedAlexaRedirectUri(raw: string | null): URL | null {
  if (!raw?.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_ALEXA_OAUTH_HOSTS.has(host)) return null;
    if (host !== "127.0.0.1" && host !== "localhost" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function handleAlexaOAuthAuthorize(
  request: Request,
  env: ApiEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  if (request.method !== "GET") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  const url = new URL(request.url);
  const clientId = url.searchParams.get("client_id")?.trim() ?? "";
  const redirectUriRaw = url.searchParams.get("redirect_uri");
  const stateParam = url.searchParams.get("state") ?? "";
  const responseType = url.searchParams.get("response_type") ?? "code";

  if (responseType !== "code") {
    return Response.json({ error: "Unsupported response_type" }, { status: 400 });
  }

  const redirectUri = isAllowedAlexaRedirectUri(redirectUriRaw);
  if (!redirectUri) {
    return Response.json({ error: "Invalid Alexa redirect_uri" }, { status: 400 });
  }

  if (env.ALEXA_OAUTH_CLIENT_ID?.trim() && clientId !== env.ALEXA_OAUTH_CLIENT_ID.trim()) {
    return Response.json({ error: "Invalid client_id" }, { status: 400 });
  }

  const auth = createAuth(env, request, ctx);
  const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);

  if (!session?.user?.id) {
    const webOrigin = (env.WEB_APP_ORIGIN || "https://app.trackerdo.com").replace(/\/+$/, "");
    const returnTo = encodeURIComponent(request.url);
    return Response.redirect(`${webOrigin}/auth?next=${returnTo}`, 302);
  }

  const rawCode = `${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "")}`;
  const codeHash = await sha256Hex(rawCode);
  await env.SESSION_KV.put(
    oauthCodeKvKey(codeHash),
    JSON.stringify({
      userId: session.user.id,
      clientId,
      redirectUri: redirectUri.toString(),
      createdAt: new Date().toISOString(),
    }),
    { expirationTtl: OAUTH_CODE_TTL_SECONDS },
  );

  redirectUri.searchParams.set("code", rawCode);
  if (stateParam) {
    redirectUri.searchParams.set("state", stateParam);
  }
  return Response.redirect(redirectUri.toString(), 302);
}

export async function handleAlexaOAuthToken(request: Request, env: ApiEnv): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  const contentType = request.headers.get("Content-Type") ?? "";
  let grantType = "";
  let code = "";
  let refreshToken = "";
  let clientId = "";
  let clientSecret = "";

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const form = new URLSearchParams(await request.text());
    grantType = (form.get("grant_type") ?? "").trim();
    code = (form.get("code") ?? "").trim();
    refreshToken = (form.get("refresh_token") ?? "").trim();
    clientId = (form.get("client_id") ?? "").trim();
    clientSecret = (form.get("client_secret") ?? "").trim();
  } else {
    const body = (await request.json().catch(() => null)) as Record<string, string> | null;
    grantType = (body?.grant_type ?? "").trim();
    code = (body?.code ?? "").trim();
    refreshToken = (body?.refresh_token ?? "").trim();
    clientId = (body?.client_id ?? "").trim();
    clientSecret = (body?.client_secret ?? "").trim();
  }

  // Also support HTTP Basic client authentication (standard Alexa Account Linking default)
  const authHeader = request.headers.get("Authorization") ?? "";
  if (authHeader.startsWith("Basic ")) {
    try {
      const decoded = atob(authHeader.slice(6).trim());
      const colonIdx = decoded.indexOf(":");
      if (colonIdx > 0) {
        if (!clientId) clientId = decoded.slice(0, colonIdx);
        if (!clientSecret) clientSecret = decoded.slice(colonIdx + 1);
      }
    } catch {
      // ignore malformed Basic header
    }
  }

  if (env.ALEXA_OAUTH_CLIENT_ID?.trim() && clientId !== env.ALEXA_OAUTH_CLIENT_ID.trim()) {
    return Response.json({ error: "invalid_client" }, { status: 401 });
  }
  if (
    env.ALEXA_OAUTH_CLIENT_SECRET?.trim() &&
    clientSecret !== env.ALEXA_OAUTH_CLIENT_SECRET.trim()
  ) {
    return Response.json({ error: "invalid_client" }, { status: 401 });
  }

  let userId: string | null = null;

  if (grantType === "authorization_code") {
    if (!code) {
      return Response.json(
        { error: "invalid_request", error_description: "Missing code" },
        { status: 400 },
      );
    }
    const codeHash = await sha256Hex(code);
    const raw = await env.SESSION_KV.get(oauthCodeKvKey(codeHash));
    if (!raw) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    await env.SESSION_KV.delete(oauthCodeKvKey(codeHash)).catch(() => undefined);
    try {
      const parsed = JSON.parse(raw) as { userId?: string };
      userId = parsed.userId ?? null;
    } catch {
      userId = null;
    }
  } else if (grantType === "refresh_token") {
    if (!refreshToken) {
      return Response.json(
        { error: "invalid_request", error_description: "Missing refresh_token" },
        { status: 400 },
      );
    }
    const refreshHash = await sha256Hex(refreshToken);
    const raw = await env.SESSION_KV.get(oauthRefreshKvKey(refreshHash));
    if (!raw) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    try {
      const parsed = JSON.parse(raw) as { userId?: string };
      userId = parsed.userId ?? null;
    } catch {
      userId = null;
    }
  } else {
    return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
  }

  if (!userId) {
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  }

  const newAccessToken = `tda_${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "")}`;
  const newRefreshToken = `tdr_${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "")}`;
  const [accessHash, refreshHash] = await Promise.all([
    sha256Hex(newAccessToken),
    sha256Hex(newRefreshToken),
  ]);

  const nowIso = new Date().toISOString();
  const state = await loadAlexaState(env, userId);
  if (state.oauthAccessTokenHash) {
    await env.SESSION_KV.delete(oauthAccessKvKey(state.oauthAccessTokenHash)).catch(
      () => undefined,
    );
  }
  if (state.oauthRefreshTokenHash && grantType === "refresh_token") {
    await env.SESSION_KV.delete(oauthRefreshKvKey(state.oauthRefreshTokenHash)).catch(
      () => undefined,
    );
  }

  state.linked = true;
  state.linkedAt = state.linkedAt ?? nowIso;
  state.oauthAccessTokenHash = accessHash;
  state.oauthRefreshTokenHash = refreshHash;

  await Promise.all([
    env.SESSION_KV.put(oauthAccessKvKey(accessHash), JSON.stringify({ userId, issuedAt: nowIso }), {
      expirationTtl: OAUTH_ACCESS_TTL_SECONDS,
    }),
    env.SESSION_KV.put(
      oauthRefreshKvKey(refreshHash),
      JSON.stringify({ userId, issuedAt: nowIso }),
      { expirationTtl: OAUTH_REFRESH_TTL_SECONDS },
    ),
    saveAlexaState(env, userId, state),
  ]);

  return Response.json(
    {
      access_token: newAccessToken,
      refresh_token: newRefreshToken,
      token_type: "Bearer",
      expires_in: OAUTH_ACCESS_TTL_SECONDS,
    },
    {
      headers: {
        "Cache-Control": "no-store",
        Pragma: "no-cache",
      },
    },
  );
}
