import * as schema from "@trackerdo/db";
import {
  devinSessions,
  externalTasks,
  integrations,
  notifications,
  projects,
  taskComments,
  taskLinks,
  taskPrLinks,
  user as userTable,
  worklogs,
  worklogTaskLinks,
} from "@trackerdo/db";
import { currentMonthIsoInTimeZone, todayWorkdayIso } from "@trackerdo/domain";
import { and, desc, eq, gte, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  askAgenticBrain,
  generateProjectUpdateDraft,
  generateStandupDraft,
  runD1FtsSearch,
  runD1TaskFtsSearch,
} from "./ai-engine.js";
import { createBackgroundJob } from "./background-jobs.js";
import { invalidateStatsCache } from "./cache.js";
import type { ApiEnv } from "./env.js";
import {
  buildMcpInsufficientScopeResponse,
  buildMcpUnauthorizedResponse,
  isAllowedMcpOrigin,
  mcpCorsHeaders,
  resolveRequestOrigin,
  type VerifiedMcpToken,
  verifyMcpAccessToken,
} from "./mcp-oauth-server.js";
import {
  computeProjectHoursBreakdown,
  ensureUserDefaultProject,
  generateUniqueProjectSlug,
  listUserProjectSummaries,
  resolveProjectByRef,
} from "./project-helpers.js";
import {
  createSignedSessionMediaUploadUrl,
  SESSION_MEDIA_TTL_DAYS,
  storeSessionMediaToR2,
} from "./session-media.js";
import { buildUserTimePreferencesView, loadUserTimePrefs } from "./time-prefs.js";
import {
  computeStreak,
  countWeekdaysInMonth,
  countWords,
  isValidDateIso,
  isValidMonthIso,
  monthBounds,
  monthOfDate,
  sha256Hex,
} from "./utils.js";

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
] as const;

const SERVER_INFO = {
  name: "trackerdo-mcp",
  title: "TrackerDo",
  version: "1.0.0",
  websiteUrl: "https://trackerdo.com",
  icons: [
    {
      src: "https://app.trackerdo.com/images/trackerdo-logo.svg",
      mimeType: "image/svg+xml",
      sizes: ["any"],
    },
    {
      src: "https://app.trackerdo.com/images/trackerdo-icon-192.png",
      mimeType: "image/png",
      sizes: ["192x192"],
    },
  ],
};

const SERVER_INSTRUCTIONS = [
  "TrackerDo MCP Server gives you access to the user's TrackerDo workspace: project boards, personal and synced tasks, daily worklogs, standup drafts, full-text search, AI Brain, notifications, integrations, and coding agent sessions.",
  "Call get_me first if you need the user's timezone or current workday date.",
  "Call list_projects to see project boards (you can pass a project ID, slug, or name to project-scoped tools).",
  "Use upsert_worklog with append=true to add a progress bullet to today's worklog without overwriting existing notes.",
].join(" ");

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

interface McpToolDef {
  name: string;
  description: string;
  requiredScope: "mcp:read" | "mcp:write";
  annotations: McpToolAnnotations;
  inputSchema: Record<string, unknown>;
}

const READ_ONLY_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

const WRITE_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

const DESTRUCTIVE_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
};

const MCP_TOOLS: readonly McpToolDef[] = [
  {
    name: "get_me",
    description:
      "Get the authenticated TrackerDo user's profile, timezone, workday today ISO date, and workspace summary counts.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_projects",
    description:
      "List all TrackerDo project boards (e.g. Office, Freelance, Hobby Lab) with task counts, communication profiles, and AI briefs.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        includeArchived: {
          type: "boolean",
          description: "Include archived project boards (default false).",
        },
      },
    },
  },
  {
    name: "create_project",
    description: "Create a new TrackerDo project board.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "Project board name (max 80 chars)." },
        description: { type: "string", description: "Short description of the project." },
        kind: {
          type: "string",
          enum: ["office", "freelance", "hobby", "personal", "custom"],
          description: "Board category (default personal).",
        },
        communicationProfile: {
          type: "string",
          enum: ["office_standup", "client_update", "devlog", "async_handoff"],
          description: "Tone profile for standup and project update drafts.",
        },
        aiBrief: {
          type: "string",
          description: "Context brief for AI Brain and coding agents working on this board.",
        },
        color: { type: "string", description: "Hex accent color (e.g. #6647f0)." },
      },
    },
  },
  {
    name: "update_project",
    description: "Update a project board's metadata, AI brief, or archive status.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["project"],
      properties: {
        project: { type: "string", description: "Project ID, slug, or name." },
        name: { type: "string" },
        description: { type: "string" },
        kind: { type: "string", enum: ["office", "freelance", "hobby", "personal", "custom"] },
        communicationProfile: {
          type: "string",
          enum: ["office_standup", "client_update", "devlog", "async_handoff"],
        },
        aiBrief: { type: "string" },
        archived: { type: "boolean", description: "Set true to archive or false to unarchive." },
      },
    },
  },
  {
    name: "list_tasks",
    description:
      "List tasks in TrackerDo (personal and synced from GitHub, Jira, Google Tasks, MCP) with optional filters.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Optional project board ID, slug, or name to filter by.",
        },
        status: {
          type: "string",
          description: "Filter by status (e.g. todo, open, in_progress, in_review, done, closed).",
        },
        provider: {
          type: "string",
          enum: ["jira", "github", "gtasks", "mcp", "devin", "t3code", "slack", "spotify"],
          description: "Filter by task provider.",
        },
        query: { type: "string", description: "Optional keyword search across title/externalId." },
        includeArchived: {
          type: "boolean",
          description: "Include archived tasks (default false).",
        },
        openOnly: {
          type: "boolean",
          description: "Exclude completed/done/closed/cancelled tasks (default false).",
        },
        limit: { type: "number", description: "Max tasks to return (default 30, max 100)." },
      },
    },
  },
  {
    name: "get_task",
    description:
      "Get full details of a TrackerDo task by UUID or externalId (e.g. TASK-07B13B), including comments, linked PRs, and related tasks.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", description: "Task UUID or externalId (e.g. TASK-07B13B)." },
      },
    },
  },
  {
    name: "create_task",
    description: "Create a new personal task in TrackerDo.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["title"],
      properties: {
        title: { type: "string", description: "Task title." },
        description: { type: "string", description: "Detailed markdown description." },
        status: {
          type: "string",
          description: "Task status (e.g. todo, in_progress, in_review, done). Default: todo.",
        },
        priority: {
          type: "string",
          enum: ["low", "medium", "high", "urgent"],
          description: "Optional priority level.",
        },
        dueDate: { type: "string", description: "Optional due date in YYYY-MM-DD format." },
        project: {
          type: "string",
          description: "Optional project board ID, slug, or name (defaults to default board).",
        },
        url: { type: "string", description: "Optional reference URL." },
      },
    },
  },
  {
    name: "update_task",
    description:
      "Update a TrackerDo task's title, status, description, priority, dueDate, project board, or archive state.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", description: "Task UUID or externalId." },
        title: { type: "string" },
        status: { type: "string" },
        description: { type: "string" },
        priority: { type: "string", enum: ["low", "medium", "high", "urgent"] },
        dueDate: { type: "string", description: "YYYY-MM-DD or empty string to clear." },
        project: { type: "string", description: "Move task to another project ID, slug, or name." },
        url: { type: "string" },
        archived: { type: "boolean", description: "Set true to archive or false to unarchive." },
      },
    },
  },
  {
    name: "delete_task",
    description: "Permanently delete a task from TrackerDo.",
    requiredScope: "mcp:write",
    annotations: DESTRUCTIVE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", description: "Task UUID or externalId." },
      },
    },
  },
  {
    name: "add_task_comment",
    description: "Add a markdown comment or progress note to a TrackerDo task.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["task", "body"],
      properties: {
        task: { type: "string", description: "Task UUID or externalId." },
        body: { type: "string", description: "Comment content in plain text or markdown." },
      },
    },
  },
  {
    name: "link_task_pr",
    description: "Link a GitHub pull request URL to a TrackerDo task.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["task", "prUrl"],
      properties: {
        task: { type: "string", description: "Task UUID or externalId." },
        prUrl: { type: "string", description: "Pull request URL." },
        prTitle: { type: "string", description: "Optional PR title." },
        prStatus: { type: "string", description: "Optional PR status (open, merged, closed)." },
      },
    },
  },
  {
    name: "get_worklog",
    description:
      "Get the user's daily worklog for a given date (defaults to today) and optional project board, including linked tasks and carry-over note.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "YYYY-MM-DD date (defaults to user's workday today).",
        },
        project: { type: "string", description: "Optional project board ID, slug, or name." },
      },
    },
  },
  {
    name: "list_worklogs",
    description: "List recent daily worklogs within an optional date range or project board.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Start date YYYY-MM-DD." },
        to: { type: "string", description: "End date YYYY-MM-DD." },
        project: { type: "string", description: "Optional project board ID, slug, or name." },
        limit: { type: "number", description: "Max entries (default 14, max 60)." },
      },
    },
  },
  {
    name: "upsert_worklog",
    description:
      "Create or update a daily worklog entry (markdown notes, hours logged, mood, leave, private next-day note). Set append=true to append to existing notes.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "YYYY-MM-DD date (defaults to user's workday today).",
        },
        project: {
          type: "string",
          description: "Optional project board ID, slug, or name (defaults to default board).",
        },
        contentMarkdown: { type: "string", description: "Worklog notes in markdown." },
        append: {
          type: "boolean",
          description: "If true, append contentMarkdown to existing notes instead of replacing.",
        },
        hoursLogged: { type: "number", description: "Hours logged for the day (0-24)." },
        mood: {
          type: "string",
          enum: ["energized", "good", "steady", "tired", "blocked"],
        },
        leaveDuration: { type: "string", enum: ["none", "half", "full"] },
        leaveKind: { type: "string", enum: ["casual", "sick", "comp"] },
        privateNextNote: { type: "string", description: "Private carry-over note for tomorrow." },
        visibility: { type: "string", enum: ["private", "team"] },
      },
    },
  },
  {
    name: "link_task_to_worklog",
    description: "Link a TrackerDo task to a daily worklog entry with optional hours spent.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["task"],
      properties: {
        task: { type: "string", description: "Task UUID or externalId." },
        date: { type: "string", description: "YYYY-MM-DD date (defaults to workday today)." },
        project: { type: "string", description: "Optional project board ID, slug, or name." },
        hoursSpent: { type: "number", description: "Hours spent on this task (default 0)." },
      },
    },
  },
  {
    name: "get_worklog_stats",
    description:
      "Get monthly worklog statistics: total hours, logged days, streak, mood breakdown, and project hours breakdown.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        month: { type: "string", description: "YYYY-MM month (defaults to current month)." },
        project: { type: "string", description: "Optional project board ID, slug, or name." },
      },
    },
  },
  {
    name: "search_trackerdo",
    description: "Full-text search across the user's TrackerDo worklogs and tasks using D1 FTS5.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "Search query." },
        project: { type: "string", description: "Optional project board ID, slug, or name." },
        limit: { type: "number", description: "Max hits per category (default 10, max 30)." },
      },
    },
  },
  {
    name: "generate_standup",
    description:
      "Generate a standup draft or project status update for a date or project board using TrackerDo's synthesis engine.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        date: {
          type: "string",
          description: "Target date YYYY-MM-DD (defaults to workday today).",
        },
        project: { type: "string", description: "Optional project board ID, slug, or name." },
        mode: {
          type: "string",
          enum: ["standup", "project_update"],
          description: "standup (default) or project_update for multi-day devlog/client update.",
        },
        fromDate: { type: "string", description: "For project_update: start date YYYY-MM-DD." },
        toDate: { type: "string", description: "For project_update: end date YYYY-MM-DD." },
        extraContext: {
          type: "string",
          description: "Optional additional guidance for the draft.",
        },
      },
    },
  },
  {
    name: "ask_brain",
    description:
      "Ask TrackerDo's AI Brain a natural-language question over the user's worklogs, tasks, and connected knowledge.",
    requiredScope: "mcp:read",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string", description: "Question to ask TrackerDo AI Brain." },
        project: { type: "string", description: "Optional project board ID, slug, or name." },
        limit: { type: "number", description: "Max retrieval sources (default 8, max 20)." },
      },
    },
  },
  {
    name: "list_integrations",
    description:
      "List connected TrackerDo integrations (GitHub, Jira, Google Tasks, Devin, T3 Code, Slack, Spotify, external MCP servers) and their sync status.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "trigger_sync",
    description:
      "Trigger a background sync workflow for a connected integration or all connected task integrations.",
    requiredScope: "mcp:write",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    inputSchema: {
      type: "object",
      properties: {
        integrationId: { type: "string", description: "Optional specific integration UUID." },
        provider: {
          type: "string",
          enum: ["jira", "github", "gtasks", "mcp", "devin", "t3code", "slack", "spotify"],
          description: "Optional provider filter.",
        },
        project: { type: "string", description: "Optional project board ID, slug, or name." },
        fullSync: { type: "boolean", description: "Run full sync instead of incremental." },
      },
    },
  },
  {
    name: "list_notifications",
    description: "List recent TrackerDo in-app notifications.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        unreadOnly: { type: "boolean", description: "Only return unread notifications." },
        limit: { type: "number", description: "Max notifications (default 20, max 50)." },
      },
    },
  },
  {
    name: "create_notification",
    description: "Create an in-app notification or reminder for the user in TrackerDo.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["title", "body"],
      properties: {
        title: { type: "string", description: "Notification title." },
        body: { type: "string", description: "Notification body text." },
        kind: {
          type: "string",
          enum: ["briefing", "reminder", "devin", "slack", "agent", "system", "approval"],
          description: "Notification category (default reminder).",
        },
        actionUrl: { type: "string", description: "Optional relative app URL (e.g. /tasks)." },
        relatedTask: { type: "string", description: "Optional related task UUID or externalId." },
      },
    },
  },
  {
    name: "list_devin_sessions",
    description:
      "List recent coding agent sessions (Devin & T3 Code) tracked in TrackerDo, including status, PR links, and linked tasks.",
    requiredScope: "mcp:read",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string", description: "Optional project board ID, slug, or name." },
        provider: { type: "string", enum: ["devin", "t3code"] },
        limit: { type: "number", description: "Max sessions (default 15, max 50)." },
      },
    },
  },
  {
    name: "prepare_session_media_upload",
    description:
      "Mint a short-lived signed upload URL to upload verification screenshots/videos from a local T3 Code / coding agent session into TrackerDo R2 (30-day private retention). Prefer this for PNG/JPG/WebP/MP4 files via curl.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        sessionId: {
          type: "string",
          description: "TrackerDo session UUID (from list_devin_sessions).",
        },
        externalThreadId: {
          type: "string",
          description: "Optional T3 Code thread ID or Devin external session ID.",
        },
        taskId: {
          type: "string",
          description:
            "Optional TrackerDo task UUID or externalId (e.g. TASK-AF1BD0) to find its latest session.",
        },
      },
    },
  },
  {
    name: "upload_session_media",
    description:
      "Upload a verification screenshot (base64-encoded, max 4 MiB) directly to a TrackerDo coding agent session so it displays inline in TrackerDo (30-day private R2 retention). For larger images or videos, call prepare_session_media_upload and upload via curl.",
    requiredScope: "mcp:write",
    annotations: WRITE_ANNOTATIONS,
    inputSchema: {
      type: "object",
      required: ["filename", "mimeType", "dataBase64"],
      properties: {
        sessionId: {
          type: "string",
          description: "TrackerDo session UUID (from list_devin_sessions).",
        },
        externalThreadId: {
          type: "string",
          description: "Optional T3 Code thread ID or Devin external session ID.",
        },
        taskId: {
          type: "string",
          description:
            "Optional TrackerDo task UUID or externalId (e.g. TASK-AF1BD0) to find its latest session.",
        },
        filename: { type: "string", description: "Display filename (e.g. desktop-audit.png)." },
        mimeType: {
          type: "string",
          description: "MIME type (image/png, image/jpeg, image/webp, image/gif).",
        },
        dataBase64: {
          type: "string",
          description: "Raw base64 file bytes (without data: prefix, max 4 MiB decoded).",
        },
        caption: { type: "string", description: "Optional short caption for the gallery card." },
      },
    },
  },
];

const MCP_RESOURCES = [
  {
    uri: "trackerdo://me",
    name: "Current User & Time Preferences",
    description: "Authenticated user profile, timezone, and workday context.",
    mimeType: "application/json",
  },
  {
    uri: "trackerdo://today",
    name: "Today's Worklog & Open Tasks",
    description: "Current workday log, carry-over note, and active tasks.",
    mimeType: "application/json",
  },
  {
    uri: "trackerdo://projects",
    name: "Project Boards",
    description: "All active TrackerDo project boards with task counts and briefs.",
    mimeType: "application/json",
  },
  {
    uri: "trackerdo://tasks/open",
    name: "Open Tasks",
    description: "Up to 50 non-archived open tasks across the workspace.",
    mimeType: "application/json",
  },
] as const;

const MCP_PROMPTS = [
  {
    name: "daily_standup",
    description: "Generate a crisp daily standup update from TrackerDo worklogs and tasks.",
    arguments: [
      { name: "project", description: "Optional project board name or slug", required: false },
      { name: "date", description: "Optional YYYY-MM-DD date", required: false },
    ],
  },
  {
    name: "plan_my_day",
    description: "Review carry-over notes and open tasks to build a prioritized plan for today.",
    arguments: [
      { name: "project", description: "Optional project board name or slug", required: false },
    ],
  },
  {
    name: "weekly_recap",
    description:
      "Summarize the past 7 days of worklogs and completed tasks into a devlog or update.",
    arguments: [
      { name: "project", description: "Optional project board name or slug", required: false },
    ],
  },
  {
    name: "triage_tasks",
    description: "Review open tasks, flag blockers or duplicates, and suggest next priorities.",
    arguments: [
      { name: "project", description: "Optional project board name or slug", required: false },
    ],
  },
] as const;

function hasScope(token: VerifiedMcpToken, required: "mcp:read" | "mcp:write"): boolean {
  const scopes = new Set(token.scope.split(/\s+/).filter(Boolean));
  return scopes.has(required);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  return undefined;
}

function clampLimit(raw: number | undefined, fallback: number, max: number): number {
  if (raw === undefined) return fallback;
  return Math.max(1, Math.min(max, Math.floor(raw)));
}

function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```/g, "").trim())
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .trim();
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") && Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

function isSafeActionUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function plainTextToParagraphNodes(plainText: string) {
  return plainText
    .split(/\r?\n/)
    .map((line) =>
      line.length > 0
        ? { type: "paragraph", content: [{ type: "text", text: line }] }
        : { type: "paragraph" },
    );
}

function textToTipTapDocJson(plainText: string): string {
  const nodes = plainText.trim() ? plainTextToParagraphNodes(plainText) : [{ type: "paragraph" }];
  return JSON.stringify({ type: "doc", content: nodes });
}

function appendTextToTipTapDocJson(
  existingJson: string | undefined,
  existingFallbackText: string | undefined,
  appendedPlainText: string,
): string {
  type TipTapNode = { type: string; text?: string; content?: TipTapNode[] };
  let existingNodes: TipTapNode[] = [];
  if (existingJson?.trim()) {
    try {
      const parsed = JSON.parse(existingJson) as { type?: string; content?: TipTapNode[] };
      if (parsed?.type === "doc" && Array.isArray(parsed.content) && parsed.content.length > 0) {
        existingNodes = [...parsed.content];
      }
    } catch {
      // Fall back to existing plain text below
    }
  }
  if (existingNodes.length === 0 && existingFallbackText?.trim()) {
    existingNodes = plainTextToParagraphNodes(existingFallbackText);
  }
  const appendedNodes = appendedPlainText.trim()
    ? plainTextToParagraphNodes(appendedPlainText)
    : [];
  const merged = [...existingNodes, ...appendedNodes];
  return JSON.stringify({
    type: "doc",
    content: merged.length > 0 ? merged : [{ type: "paragraph" }],
  });
}

async function resolveOptionalProject(
  env: ApiEnv,
  userId: string,
  ref?: string,
): Promise<schema.ProjectRow | null> {
  if (!ref?.trim()) return null;
  const trimmed = ref.trim();
  if (trimmed === "all" || trimmed === "inbox") return null;
  return resolveProjectByRef(env.DB, userId, trimmed);
}

async function findUserTask(
  db: ReturnType<typeof drizzle<typeof schema>>,
  userId: string,
  taskRef: string,
) {
  const clean = taskRef.trim();
  if (!clean) return null;
  const rows = await db
    .select()
    .from(externalTasks)
    .where(
      and(
        eq(externalTasks.userId, userId),
        or(eq(externalTasks.id, clean), eq(externalTasks.externalId, clean)),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

function serializeTask(row: schema.ExternalTaskRow) {
  return {
    id: row.id,
    externalId: row.externalId,
    provider: row.provider,
    title: row.title,
    status: row.status,
    priority: row.priority ?? null,
    dueDate: row.dueDate ?? null,
    description: row.description ?? null,
    url: row.url ?? null,
    projectId: row.projectId ?? null,
    mcpServerName: row.mcpServerName ?? null,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    syncedAt: row.syncedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeWorklog(row: schema.WorklogRow) {
  return {
    id: row.id,
    date: row.date,
    projectId: row.projectId ?? null,
    contentMarkdown: row.contentMarkdown,
    contentText: row.contentText,
    wordCount: row.wordCount,
    hoursLogged: row.hoursLogged,
    mood: row.mood,
    leaveDuration: row.leaveDuration,
    leaveKind: row.leaveKind,
    privateNextNote: row.privateNextNote,
    visibility: row.visibility,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function executeMcpTool(
  name: string,
  args: Record<string, unknown>,
  token: VerifiedMcpToken,
  env: ApiEnv,
): Promise<{
  result?: unknown;
  isError?: boolean;
  errorText?: string;
  insufficientScope?: "mcp:read" | "mcp:write";
}> {
  const toolDef = MCP_TOOLS.find((t) => t.name === name);
  if (!toolDef) {
    return { isError: true, errorText: `Unknown tool: ${name}` };
  }
  if (!hasScope(token, toolDef.requiredScope)) {
    return {
      isError: true,
      insufficientScope: toolDef.requiredScope,
      errorText: `Insufficient OAuth scope. Tool "${name}" requires "${toolDef.requiredScope}".`,
    };
  }

  const db = drizzle(env.DB, { schema });
  const userId = token.userId;

  switch (name) {
    case "get_me": {
      const [uRow] = await db
        .select({
          id: userTable.id,
          name: userTable.name,
          email: userTable.email,
          role: userTable.role,
          createdAt: userTable.createdAt,
        })
        .from(userTable)
        .where(eq(userTable.id, userId))
        .limit(1);
      if (!uRow) return { isError: true, errorText: "Authenticated user not found." };
      const timePrefs = await loadUserTimePrefs(env.DB, userId);
      const timeView = buildUserTimePreferencesView(timePrefs);
      const [projectSummaries, openTasksCount, recentWorklogs] = await Promise.all([
        listUserProjectSummaries(env.DB, userId, false),
        db
          .select({ id: externalTasks.id })
          .from(externalTasks)
          .where(and(eq(externalTasks.userId, userId), isNull(externalTasks.archivedAt))),
        db
          .select({ date: worklogs.date, hoursLogged: worklogs.hoursLogged })
          .from(worklogs)
          .where(eq(worklogs.userId, userId))
          .orderBy(desc(worklogs.date))
          .limit(14),
      ]);
      return {
        result: {
          user: {
            id: uRow.id,
            name: uRow.name,
            email: uRow.email,
            role: uRow.role,
          },
          time: timeView,
          summary: {
            activeProjects: projectSummaries.length,
            activeTasks: openTasksCount.length,
            recentWorklogDays: recentWorklogs.length,
            latestWorklogDate: recentWorklogs[0]?.date ?? null,
          },
          oauth: {
            clientName: token.clientName,
            scope: token.scope,
          },
        },
      };
    }

    case "list_projects": {
      const includeArchived = asBoolean(args.includeArchived) ?? false;
      const summaries = await listUserProjectSummaries(env.DB, userId, includeArchived);
      return { result: { projects: summaries } };
    }

    case "create_project": {
      const projectName = asString(args.name);
      if (!projectName) return { isError: true, errorText: "name is required." };
      await ensureUserDefaultProject(env.DB, userId);
      const slug = await generateUniqueProjectSlug(env.DB, userId, projectName);
      const existingCount = (
        await db.select({ id: projects.id }).from(projects).where(eq(projects.userId, userId))
      ).length;
      const now = new Date();
      const kindRaw = asString(args.kind);
      const kind =
        kindRaw === "office" ||
        kindRaw === "freelance" ||
        kindRaw === "hobby" ||
        kindRaw === "personal" ||
        kindRaw === "custom"
          ? kindRaw
          : "personal";
      const profileRaw = asString(args.communicationProfile);
      const communicationProfile =
        profileRaw === "office_standup" ||
        profileRaw === "client_update" ||
        profileRaw === "devlog" ||
        profileRaw === "async_handoff"
          ? profileRaw
          : "office_standup";

      const [created] = await db
        .insert(projects)
        .values({
          userId,
          slug,
          name: projectName.slice(0, 80),
          description: (asString(args.description) ?? "").slice(0, 500),
          kind,
          color: (asString(args.color) ?? "#6346e8").slice(0, 24),
          communicationProfile,
          aiBrief: (asString(args.aiBrief) ?? "").slice(0, 4000),
          sortOrder: existingCount,
          isDefault: false,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return { result: { project: created } };
    }

    case "update_project": {
      const ref = asString(args.project);
      if (!ref) return { isError: true, errorText: "project is required." };
      let existing = await resolveProjectByRef(env.DB, userId, ref);
      if (!existing) {
        const lowerRef = ref.toLowerCase();
        const allUserProjects = await db.select().from(projects).where(eq(projects.userId, userId));
        existing =
          allUserProjects.find(
            (p) =>
              p.id === ref ||
              p.slug.toLowerCase() === lowerRef ||
              p.name.toLowerCase() === lowerRef,
          ) ?? null;
      }
      if (!existing) return { isError: true, errorText: `Project not found: ${ref}` };

      const updates: Partial<typeof projects.$inferInsert> = { updatedAt: new Date() };
      const nextName = asString(args.name);
      if (nextName) updates.name = nextName.slice(0, 80);
      if (typeof args.description === "string")
        updates.description = args.description.slice(0, 500);
      if (typeof args.aiBrief === "string") updates.aiBrief = args.aiBrief.slice(0, 4000);
      const kindRaw = asString(args.kind);
      if (
        kindRaw === "office" ||
        kindRaw === "freelance" ||
        kindRaw === "hobby" ||
        kindRaw === "personal" ||
        kindRaw === "custom"
      ) {
        updates.kind = kindRaw;
      }
      const profileRaw = asString(args.communicationProfile);
      if (
        profileRaw === "office_standup" ||
        profileRaw === "client_update" ||
        profileRaw === "devlog" ||
        profileRaw === "async_handoff"
      ) {
        updates.communicationProfile = profileRaw;
      }
      const archived = asBoolean(args.archived);
      if (archived !== undefined) {
        updates.archivedAt = archived ? new Date() : null;
      }

      const [updated] = await db
        .update(projects)
        .set(updates)
        .where(and(eq(projects.id, existing.id), eq(projects.userId, userId)))
        .returning();
      return { result: { project: updated } };
    }

    case "list_tasks": {
      const limit = clampLimit(asNumber(args.limit), 30, 100);
      const includeArchived = asBoolean(args.includeArchived) ?? false;
      const openOnly = asBoolean(args.openOnly) ?? false;
      const statusFilter = asString(args.status)?.toLowerCase();
      const providerFilter = asString(args.provider);
      const queryRaw = asString(args.query);
      const queryFilter = queryRaw?.toLowerCase();
      const projectRef = asString(args.project);
      let projectId: string | null = null;
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        projectId = proj.id;
      }

      const conditions = [eq(externalTasks.userId, userId)];
      if (!includeArchived) conditions.push(isNull(externalTasks.archivedAt));
      if (projectId) conditions.push(eq(externalTasks.projectId, projectId));
      if (
        providerFilter === "jira" ||
        providerFilter === "github" ||
        providerFilter === "gtasks" ||
        providerFilter === "mcp" ||
        providerFilter === "devin" ||
        providerFilter === "t3code" ||
        providerFilter === "slack" ||
        providerFilter === "spotify"
      ) {
        conditions.push(eq(externalTasks.provider, providerFilter));
      }

      if (openOnly) {
        conditions.push(
          sql`lower(${externalTasks.status}) NOT IN ('done', 'completed', 'closed', 'cancelled', 'canceled', 'resolved')`,
        );
      }
      if (statusFilter) {
        conditions.push(sql`lower(${externalTasks.status}) = ${statusFilter}`);
      }
      if (queryRaw && queryFilter) {
        const escapedRaw = queryRaw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
        const escapedLower = queryFilter.replace(/[\\%_]/g, (ch) => `\\${ch}`);
        const rawLike = `%${escapedRaw}%`;
        const lowerLike = `%${escapedLower}%`;
        conditions.push(
          sql`((${externalTasks.externalId} || ' ' || ${externalTasks.title} || ' ' || coalesce(${externalTasks.description}, '') || ' ' || ${externalTasks.status}) LIKE ${rawLike} ESCAPE '\\' OR lower(${externalTasks.externalId} || ' ' || ${externalTasks.title} || ' ' || coalesce(${externalTasks.description}, '') || ' ' || ${externalTasks.status}) LIKE ${lowerLike} ESCAPE '\\')`,
        );
      }

      const whereClause = and(...conditions);
      const [rows, countRows] = await Promise.all([
        db
          .select()
          .from(externalTasks)
          .where(whereClause)
          .orderBy(desc(externalTasks.updatedAt))
          .limit(limit),
        db.select({ count: sql<number>`count(*)` }).from(externalTasks).where(whereClause),
      ]);

      return {
        result: {
          total: Number(countRows[0]?.count ?? rows.length),
          tasks: rows.map(serializeTask),
        },
      };
    }

    case "get_task": {
      const taskRef = asString(args.task);
      if (!taskRef) return { isError: true, errorText: "task is required." };
      const task = await findUserTask(db, userId, taskRef);
      if (!task) return { isError: true, errorText: `Task not found: ${taskRef}` };

      const [comments, prLinks, relatedLinks] = await Promise.all([
        db
          .select()
          .from(taskComments)
          .where(and(eq(taskComments.userId, userId), eq(taskComments.taskId, task.id)))
          .orderBy(desc(taskComments.createdAt))
          .limit(30),
        db
          .select({
            id: taskPrLinks.id,
            linkSource: taskPrLinks.linkSource,
            pr: externalTasks,
          })
          .from(taskPrLinks)
          .innerJoin(externalTasks, eq(taskPrLinks.prTaskId, externalTasks.id))
          .where(and(eq(taskPrLinks.userId, userId), eq(taskPrLinks.taskId, task.id))),
        db
          .select()
          .from(taskLinks)
          .where(
            and(
              eq(taskLinks.userId, userId),
              or(eq(taskLinks.sourceTaskId, task.id), eq(taskLinks.targetTaskId, task.id)),
            ),
          ),
      ]);

      return {
        result: {
          task: serializeTask(task),
          comments: comments.map((c) => ({
            id: c.id,
            contentMarkdown: c.contentMarkdown,
            contentText: c.contentText,
            createdAt: c.createdAt.toISOString(),
          })),
          linkedPrs: prLinks.map((p) => ({
            id: p.id,
            linkSource: p.linkSource,
            externalId: p.pr.externalId,
            title: p.pr.title,
            status: p.pr.status,
            url: p.pr.url,
          })),
          relatedLinks: relatedLinks.map((l) => ({
            id: l.id,
            relation: l.relation,
            sourceTaskId: l.sourceTaskId,
            targetTaskId: l.targetTaskId,
          })),
        },
      };
    }

    case "create_task": {
      const title = asString(args.title);
      if (!title) return { isError: true, errorText: "title is required." };
      const dueDate = asString(args.dueDate);
      if (dueDate && !isValidDateIso(dueDate)) {
        return { isError: true, errorText: "dueDate must be formatted as YYYY-MM-DD." };
      }

      let projectId: string | null = null;
      const projectRef = asString(args.project);
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        projectId = proj.id;
      } else {
        const def = await ensureUserDefaultProject(env.DB, userId);
        projectId = def.id;
      }

      const priorityRaw = asString(args.priority);
      const priority =
        priorityRaw === "low" ||
        priorityRaw === "medium" ||
        priorityRaw === "high" ||
        priorityRaw === "urgent"
          ? priorityRaw
          : null;

      const taskUrl = asString(args.url);
      if (taskUrl && !isSafeHttpUrl(taskUrl)) {
        return { isError: true, errorText: "url must be a valid http:// or https:// URL." };
      }

      const externalId = `TASK-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      const now = new Date();
      const [created] = await db
        .insert(externalTasks)
        .values({
          userId,
          projectId,
          provider: "gtasks",
          externalId,
          title: title.slice(0, 240),
          status: (asString(args.status) ?? "todo").slice(0, 40),
          description: asString(args.description) ?? null,
          priority,
          dueDate: dueDate ?? null,
          url: taskUrl ?? null,
          metadataJson: JSON.stringify({
            personal: true,
            source: "mcp",
            clientName: token.clientName,
          }),
          syncedAt: now,
          updatedAt: now,
        })
        .returning();

      return { result: { task: created ? serializeTask(created) : null } };
    }

    case "update_task": {
      const taskRef = asString(args.task);
      if (!taskRef) return { isError: true, errorText: "task is required." };
      const existing = await findUserTask(db, userId, taskRef);
      if (!existing) return { isError: true, errorText: `Task not found: ${taskRef}` };

      const updates: Partial<typeof externalTasks.$inferInsert> = { updatedAt: new Date() };
      const nextTitle = asString(args.title);
      if (nextTitle) updates.title = nextTitle.slice(0, 240);
      const nextStatus = asString(args.status);
      if (nextStatus) updates.status = nextStatus.slice(0, 40);
      if (typeof args.description === "string") {
        updates.description = args.description.trim() || null;
      }
      if (typeof args.url === "string") {
        const trimmedUrl = args.url.trim();
        if (trimmedUrl && !isSafeHttpUrl(trimmedUrl)) {
          return { isError: true, errorText: "url must be a valid http:// or https:// URL." };
        }
        updates.url = trimmedUrl || null;
      }
      const priorityRaw = asString(args.priority);
      if (
        priorityRaw === "low" ||
        priorityRaw === "medium" ||
        priorityRaw === "high" ||
        priorityRaw === "urgent"
      ) {
        updates.priority = priorityRaw;
      }
      if (typeof args.dueDate === "string") {
        const trimmedDue = args.dueDate.trim();
        if (trimmedDue && !isValidDateIso(trimmedDue)) {
          return { isError: true, errorText: "dueDate must be formatted as YYYY-MM-DD." };
        }
        updates.dueDate = trimmedDue || null;
      }
      const projectRef = asString(args.project);
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        updates.projectId = proj.id;
      }
      const archived = asBoolean(args.archived);
      if (archived !== undefined) {
        updates.archivedAt = archived ? new Date() : null;
      }

      const [updated] = await db
        .update(externalTasks)
        .set(updates)
        .where(and(eq(externalTasks.id, existing.id), eq(externalTasks.userId, userId)))
        .returning();

      return { result: { task: updated ? serializeTask(updated) : null } };
    }

    case "delete_task": {
      const taskRef = asString(args.task);
      if (!taskRef) return { isError: true, errorText: "task is required." };
      const existing = await findUserTask(db, userId, taskRef);
      if (!existing) return { isError: true, errorText: `Task not found: ${taskRef}` };
      await db
        .delete(externalTasks)
        .where(and(eq(externalTasks.id, existing.id), eq(externalTasks.userId, userId)));
      return { result: { deleted: true, id: existing.id, externalId: existing.externalId } };
    }

    case "add_task_comment": {
      const taskRef = asString(args.task);
      const body = asString(args.body);
      if (!taskRef || !body) return { isError: true, errorText: "task and body are required." };
      const existing = await findUserTask(db, userId, taskRef);
      if (!existing) return { isError: true, errorText: `Task not found: ${taskRef}` };

      const now = new Date();
      const plain = markdownToPlainText(body);
      const commentLines = plain.split(/\r?\n/);
      const commentDoc = {
        type: "doc",
        content: commentLines.map((line) =>
          line.length > 0
            ? { type: "paragraph", content: [{ type: "text", text: line }] }
            : { type: "paragraph" },
        ),
      };
      const [comment] = await db
        .insert(taskComments)
        .values({
          userId,
          taskId: existing.id,
          contentJson: JSON.stringify(commentDoc),
          contentMarkdown: body,
          contentText: plain,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      return {
        result: {
          comment: comment
            ? {
                id: comment.id,
                taskId: comment.taskId,
                contentMarkdown: comment.contentMarkdown,
                createdAt: comment.createdAt.toISOString(),
              }
            : null,
        },
      };
    }

    case "link_task_pr": {
      const taskRef = asString(args.task);
      const prUrl = asString(args.prUrl);
      if (!taskRef || !prUrl) return { isError: true, errorText: "task and prUrl are required." };
      if (!isSafeHttpUrl(prUrl)) {
        return { isError: true, errorText: "prUrl must be a valid http:// or https:// URL." };
      }
      const task = await findUserTask(db, userId, taskRef);
      if (!task) return { isError: true, errorText: `Task not found: ${taskRef}` };

      const prMatch = prUrl.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i);
      const prExternalId = prMatch ? `${prMatch[1]}#${prMatch[2]}` : `PR-${prUrl.slice(-24)}`;
      const prTitle =
        asString(args.prTitle) ?? (prMatch ? `PR #${prMatch[2]} (${prMatch[1]})` : prUrl);
      const prStatus = asString(args.prStatus) ?? "open";
      const now = new Date();

      const existingPr = await db
        .select()
        .from(externalTasks)
        .where(
          and(
            eq(externalTasks.userId, userId),
            eq(externalTasks.provider, "github"),
            eq(externalTasks.externalId, prExternalId),
          ),
        )
        .limit(1)
        .then((r) => r[0] ?? null);

      let prTaskId = existingPr?.id;
      if (!prTaskId) {
        const [insertedPr] = await db
          .insert(externalTasks)
          .values({
            userId,
            projectId: task.projectId,
            provider: "github",
            externalId: prExternalId,
            title: prTitle.slice(0, 240),
            status: prStatus.slice(0, 40),
            url: prUrl,
            metadataJson: JSON.stringify({ isPr: true, source: "mcp" }),
            syncedAt: now,
            updatedAt: now,
          })
          .returning();
        prTaskId = insertedPr?.id;
      }

      if (!prTaskId) return { isError: true, errorText: "Failed to create PR record." };

      await db
        .insert(taskPrLinks)
        .values({
          userId,
          taskId: task.id,
          prTaskId,
          linkSource: "url",
          createdAt: now,
        })
        .onConflictDoNothing();

      return {
        result: {
          linked: true,
          taskId: task.id,
          prTaskId,
          prExternalId,
          prUrl,
        },
      };
    }

    case "get_worklog": {
      const timePrefs = await loadUserTimePrefs(env.DB, userId);
      const date =
        asString(args.date) ?? todayWorkdayIso(timePrefs.timezone, timePrefs.workdayRolloverHour);
      if (!isValidDateIso(date)) {
        return { isError: true, errorText: "date must be formatted as YYYY-MM-DD." };
      }

      const projectRef = asString(args.project);
      let projectId: string;
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        projectId = proj.id;
      } else {
        const def = await ensureUserDefaultProject(env.DB, userId);
        projectId = def.id;
      }

      const [row] = await db
        .select()
        .from(worklogs)
        .where(
          and(
            eq(worklogs.userId, userId),
            eq(worklogs.projectId, projectId),
            eq(worklogs.date, date),
          ),
        )
        .limit(1);

      const [linkedTasks, priorNoteRows] = await Promise.all([
        row
          ? db
              .select({
                hoursSpent: worklogTaskLinks.hoursSpent,
                task: externalTasks,
              })
              .from(worklogTaskLinks)
              .innerJoin(externalTasks, eq(worklogTaskLinks.taskId, externalTasks.id))
              .where(eq(worklogTaskLinks.worklogId, row.id))
          : Promise.resolve([]),
        db
          .select({ privateNextNote: worklogs.privateNextNote })
          .from(worklogs)
          .where(
            and(
              eq(worklogs.userId, userId),
              eq(worklogs.projectId, projectId),
              lt(worklogs.date, date),
              ne(worklogs.privateNextNote, ""),
            ),
          )
          .orderBy(desc(worklogs.date))
          .limit(1),
      ]);
      const carryOverFromYesterday = priorNoteRows[0]?.privateNextNote?.trim() || null;

      return {
        result: {
          date,
          projectId,
          worklog: row ? serializeWorklog(row) : null,
          carryOverFromYesterday,
          linkedTasks: linkedTasks.map((l) => ({
            hoursSpent: l.hoursSpent,
            task: serializeTask(l.task),
          })),
        },
      };
    }

    case "list_worklogs": {
      const limit = clampLimit(asNumber(args.limit), 14, 60);
      const from = asString(args.from);
      const to = asString(args.to);
      if (from && !isValidDateIso(from)) {
        return { isError: true, errorText: "from must be formatted as YYYY-MM-DD." };
      }
      if (to && !isValidDateIso(to)) {
        return { isError: true, errorText: "to must be formatted as YYYY-MM-DD." };
      }

      const conditions = [eq(worklogs.userId, userId)];
      if (from) conditions.push(gte(worklogs.date, from));
      if (to) conditions.push(lte(worklogs.date, to));
      const projectRef = asString(args.project);
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        conditions.push(eq(worklogs.projectId, proj.id));
      }

      const rows = await db
        .select()
        .from(worklogs)
        .where(and(...conditions))
        .orderBy(desc(worklogs.date))
        .limit(limit);

      return {
        result: {
          count: rows.length,
          worklogs: rows.map(serializeWorklog),
        },
      };
    }

    case "upsert_worklog": {
      const timePrefs = await loadUserTimePrefs(env.DB, userId);
      const date =
        asString(args.date) ?? todayWorkdayIso(timePrefs.timezone, timePrefs.workdayRolloverHour);
      if (!isValidDateIso(date)) {
        return { isError: true, errorText: "date must be formatted as YYYY-MM-DD." };
      }

      const projectRef = asString(args.project);
      let projectId: string;
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        projectId = proj.id;
      } else {
        const def = await ensureUserDefaultProject(env.DB, userId);
        projectId = def.id;
      }

      const [existing] = await db
        .select()
        .from(worklogs)
        .where(
          and(
            eq(worklogs.userId, userId),
            eq(worklogs.projectId, projectId),
            eq(worklogs.date, date),
          ),
        )
        .limit(1);

      const append = asBoolean(args.append) ?? false;
      let nextMarkdown = existing?.contentMarkdown ?? "";
      if (typeof args.contentMarkdown === "string") {
        nextMarkdown =
          append && existing?.contentMarkdown?.trim()
            ? `${existing.contentMarkdown.trimEnd()}\n${args.contentMarkdown}`
            : args.contentMarkdown;
      }
      const nextText = markdownToPlainText(nextMarkdown);
      const contentHash = await sha256Hex(nextMarkdown);
      const wordCount = countWords(nextText);

      const hoursRaw = asNumber(args.hoursLogged);
      const hoursLogged =
        hoursRaw !== undefined ? Math.max(0, Math.min(24, hoursRaw)) : (existing?.hoursLogged ?? 0);

      const moodRaw = asString(args.mood);
      const mood =
        moodRaw === "energized" ||
        moodRaw === "good" ||
        moodRaw === "steady" ||
        moodRaw === "tired" ||
        moodRaw === "blocked"
          ? moodRaw
          : (existing?.mood ?? "good");

      const leaveDurationRaw = asString(args.leaveDuration);
      const leaveDuration =
        leaveDurationRaw === "none" || leaveDurationRaw === "half" || leaveDurationRaw === "full"
          ? leaveDurationRaw
          : (existing?.leaveDuration ?? "none");

      const leaveKindRaw = asString(args.leaveKind);
      const leaveKind =
        leaveKindRaw === "casual" || leaveKindRaw === "sick" || leaveKindRaw === "comp"
          ? leaveKindRaw
          : (existing?.leaveKind ?? "casual");

      const visibilityRaw = asString(args.visibility);
      const visibility =
        visibilityRaw === "private" || visibilityRaw === "team"
          ? visibilityRaw
          : (existing?.visibility ?? "private");

      const privateNextNote =
        typeof args.privateNextNote === "string"
          ? args.privateNextNote
          : (existing?.privateNextNote ?? "");

      const now = new Date();
      let saved: schema.WorklogRow | undefined;
      if (existing) {
        let nextContentJson: string | undefined;
        if (typeof args.contentMarkdown === "string") {
          nextContentJson = append
            ? appendTextToTipTapDocJson(
                existing.contentJson,
                existing.contentText,
                markdownToPlainText(args.contentMarkdown),
              )
            : textToTipTapDocJson(nextText);
        }
        [saved] = await db
          .update(worklogs)
          .set({
            ...(nextContentJson !== undefined ? { contentJson: nextContentJson } : {}),
            contentMarkdown: nextMarkdown,
            contentText: nextText,
            contentHash,
            wordCount,
            hoursLogged,
            mood,
            leaveDuration,
            leaveKind,
            privateNextNote,
            visibility,
            updatedAt: now,
          })
          .where(eq(worklogs.id, existing.id))
          .returning();
      } else {
        [saved] = await db
          .insert(worklogs)
          .values({
            userId,
            projectId,
            date,
            contentJson: textToTipTapDocJson(nextText),
            contentMarkdown: nextMarkdown,
            contentText: nextText,
            contentHash,
            wordCount,
            hoursLogged,
            mood,
            leaveDuration,
            leaveKind,
            privateNextNote,
            visibility,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
      }

      await invalidateStatsCache(userId, monthOfDate(date), projectId).catch(() => undefined);

      if (saved && (!existing || existing.contentHash !== contentHash)) {
        await env.INGEST_QUEUE.send({
          kind: "index_worklog",
          worklogId: saved.id,
          userId,
          date: saved.date,
          contentHash: saved.contentHash,
        }).catch(() => undefined);
      }

      return { result: { worklog: saved ? serializeWorklog(saved) : null } };
    }

    case "link_task_to_worklog": {
      const taskRef = asString(args.task);
      if (!taskRef) return { isError: true, errorText: "task is required." };
      const task = await findUserTask(db, userId, taskRef);
      if (!task) return { isError: true, errorText: `Task not found: ${taskRef}` };

      const timePrefs = await loadUserTimePrefs(env.DB, userId);
      const date =
        asString(args.date) ?? todayWorkdayIso(timePrefs.timezone, timePrefs.workdayRolloverHour);
      if (!isValidDateIso(date)) {
        return { isError: true, errorText: "date must be formatted as YYYY-MM-DD." };
      }

      let projectId: string;
      const projectRef = asString(args.project);
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        projectId = proj.id;
      } else if (task.projectId) {
        projectId = task.projectId;
      } else {
        const def = await ensureUserDefaultProject(env.DB, userId);
        projectId = def.id;
      }

      let [wl] = await db
        .select()
        .from(worklogs)
        .where(
          and(
            eq(worklogs.userId, userId),
            eq(worklogs.projectId, projectId),
            eq(worklogs.date, date),
          ),
        )
        .limit(1);

      const now = new Date();
      if (!wl) {
        [wl] = await db
          .insert(worklogs)
          .values({
            userId,
            projectId,
            date,
            contentJson: "{}",
            contentMarkdown: "",
            contentText: "",
            contentHash: await sha256Hex(""),
            wordCount: 0,
            hoursLogged: 0,
            mood: "good",
            leaveDuration: "none",
            leaveKind: "casual",
            privateNextNote: "",
            visibility: "private",
            createdAt: now,
            updatedAt: now,
          })
          .returning();
      }

      if (!wl) return { isError: true, errorText: "Failed to resolve worklog." };
      const hoursSpent = Math.max(0, Math.min(24, asNumber(args.hoursSpent) ?? 0));

      await db
        .insert(worklogTaskLinks)
        .values({
          worklogId: wl.id,
          taskId: task.id,
          hoursSpent,
          linkedAt: now,
        })
        .onConflictDoUpdate({
          target: [worklogTaskLinks.worklogId, worklogTaskLinks.taskId],
          set: { hoursSpent },
        });

      return {
        result: {
          linked: true,
          worklogId: wl.id,
          date,
          taskId: task.id,
          externalId: task.externalId,
          hoursSpent,
        },
      };
    }

    case "get_worklog_stats": {
      const timePrefs = await loadUserTimePrefs(env.DB, userId);
      const month =
        asString(args.month) ??
        currentMonthIsoInTimeZone(timePrefs.timezone, timePrefs.workdayRolloverHour);
      if (!isValidMonthIso(month)) {
        return { isError: true, errorText: "month must be formatted as YYYY-MM." };
      }

      let projectId: string | null = null;
      const projectRef = asString(args.project);
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        projectId = proj.id;
      }

      const { start, end } = monthBounds(month);
      const conditions = [
        eq(worklogs.userId, userId),
        gte(worklogs.date, start),
        lte(worklogs.date, end),
      ];
      if (projectId) conditions.push(eq(worklogs.projectId, projectId));

      const [monthRows, allDatesRows, projectBreakdown] = await Promise.all([
        db
          .select()
          .from(worklogs)
          .where(and(...conditions)),
        db
          .select({ date: worklogs.date })
          .from(worklogs)
          .where(eq(worklogs.userId, userId))
          .orderBy(desc(worklogs.date))
          .limit(90),
        computeProjectHoursBreakdown(env.DB, userId, { month }),
      ]);

      const totalHours = monthRows.reduce((sum, r) => sum + (r.hoursLogged ?? 0), 0);
      const distinctDays = new Set(monthRows.map((r) => r.date)).size;
      const moodCounts: Record<string, number> = {};
      for (const r of monthRows) {
        moodCounts[r.mood] = (moodCounts[r.mood] ?? 0) + 1;
      }
      const weekdays = countWeekdaysInMonth(month);
      const streak = computeStreak(Array.from(new Set(allDatesRows.map((r) => r.date))));

      return {
        result: {
          month,
          projectId,
          totalHours: Math.round(totalHours * 100) / 100,
          loggedDays: distinctDays,
          weekdaysInMonth: weekdays,
          currentStreakDays: streak,
          moodCounts,
          projectBreakdown,
        },
      };
    }

    case "search_trackerdo": {
      const query = asString(args.query);
      if (!query) return { isError: true, errorText: "query is required." };
      const limit = clampLimit(asNumber(args.limit), 10, 30);
      let projectId: string | null = null;
      const projectRef = asString(args.project);
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        projectId = proj.id;
      }

      const [worklogHits, taskHits] = await Promise.all([
        runD1FtsSearch(env.DB, userId, query, limit, projectId ?? undefined),
        runD1TaskFtsSearch(env.DB, userId, query, limit, projectId ?? undefined),
      ]);

      return {
        result: {
          query,
          worklogs: worklogHits,
          tasks: taskHits,
        },
      };
    }

    case "generate_standup": {
      const timePrefs = await loadUserTimePrefs(env.DB, userId);
      const mode = asString(args.mode) === "project_update" ? "project_update" : "standup";
      const projectRef = asString(args.project);
      const resolvedProject = projectRef
        ? await resolveOptionalProject(env, userId, projectRef)
        : null;
      if (projectRef && !resolvedProject) {
        return { isError: true, errorText: `Project not found: ${projectRef}` };
      }

      if (mode === "project_update") {
        const proj = resolvedProject ?? (await ensureUserDefaultProject(env.DB, userId));
        const draft = await generateProjectUpdateDraft({
          env,
          rawDb: env.DB,
          userId,
          project: proj,
          fromDate: asString(args.fromDate),
          toDate: asString(args.toDate),
          extraContext: asString(args.extraContext),
          timezone: timePrefs.timezone,
          workdayRolloverHour: timePrefs.workdayRolloverHour,
        });
        return { result: draft };
      }

      const draft = await generateStandupDraft({
        env,
        rawDb: env.DB,
        userId,
        targetDate: asString(args.date),
        projectId: resolvedProject?.id ?? null,
        timezone: timePrefs.timezone,
        workdayRolloverHour: timePrefs.workdayRolloverHour,
      });
      return { result: draft };
    }

    case "ask_brain": {
      const question = asString(args.question);
      if (!question) return { isError: true, errorText: "question is required." };
      const limit = clampLimit(asNumber(args.limit), 8, 20);
      const timePrefs = await loadUserTimePrefs(env.DB, userId);
      let projectId: string | null = null;
      const projectRef = asString(args.project);
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        projectId = proj.id;
      }

      const answer = await askAgenticBrain({
        env,
        rawDb: env.DB,
        userId,
        question,
        limit,
        projectId,
        timezone: timePrefs.timezone,
        workdayRolloverHour: timePrefs.workdayRolloverHour,
      });
      return { result: answer };
    }

    case "list_integrations": {
      const rows = await db
        .select()
        .from(integrations)
        .where(eq(integrations.userId, userId))
        .orderBy(desc(integrations.updatedAt));
      return {
        result: {
          integrations: rows.map((r) => ({
            id: r.id,
            provider: r.provider,
            displayName: r.displayName,
            status: r.status,
            scope: r.scope,
            ownerProjectId: r.ownerProjectId ?? null,
            endpointUrl: r.endpointUrl ?? null,
            lastSyncedAt: r.lastSyncedAt ? r.lastSyncedAt.toISOString() : null,
          })),
        },
      };
    }

    case "trigger_sync": {
      const integrationId = asString(args.integrationId);
      if (integrationId) {
        const [ownedIntegration] = await db
          .select({ id: integrations.id })
          .from(integrations)
          .where(and(eq(integrations.id, integrationId), eq(integrations.userId, userId)))
          .limit(1);
        if (!ownedIntegration) {
          return { isError: true, errorText: `Integration not found: ${integrationId}` };
        }
      }
      const providerRaw = asString(args.provider);
      const provider =
        providerRaw === "jira" ||
        providerRaw === "github" ||
        providerRaw === "gtasks" ||
        providerRaw === "mcp" ||
        providerRaw === "devin" ||
        providerRaw === "t3code" ||
        providerRaw === "slack" ||
        providerRaw === "spotify"
          ? providerRaw
          : undefined;
      let projectId: string | undefined;
      const projectRef = asString(args.project);
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        projectId = proj.id;
      }
      const fullSync = asBoolean(args.fullSync) ?? false;

      const job = await createBackgroundJob(env.DB, {
        userId,
        projectId: projectId ?? null,
        kind: "task_sync",
        title: provider ? `MCP Sync (${provider})` : "MCP Workspace Sync",
        sourceProvider: provider ?? null,
        integrationId: integrationId ?? null,
        status: "queued",
        stage: "Queued via TrackerDo MCP",
      });

      const instance = await env.TASK_SYNC_WORKFLOW.create({
        id: `mcp-sync-${job.id.slice(0, 12)}-${Date.now()}`,
        params: {
          userId,
          ...(provider ? { provider } : {}),
          ...(integrationId ? { integrationId } : {}),
          ...(projectId ? { projectId } : {}),
          fullSync,
          jobId: job.id,
        },
      });

      return {
        result: {
          queued: true,
          jobId: job.id,
          workflowInstanceId: instance.id,
        },
      };
    }

    case "list_notifications": {
      const unreadOnly = asBoolean(args.unreadOnly) ?? false;
      const limit = clampLimit(asNumber(args.limit), 20, 50);
      const conditions = [eq(notifications.userId, userId)];
      if (unreadOnly) conditions.push(eq(notifications.isRead, false));
      const rows = await db
        .select()
        .from(notifications)
        .where(and(...conditions))
        .orderBy(desc(notifications.createdAt))
        .limit(limit);
      return {
        result: {
          notifications: rows.map((n) => ({
            id: n.id,
            kind: n.kind,
            title: n.title,
            body: n.body,
            isRead: n.isRead,
            actionUrl: n.actionUrl ?? null,
            relatedTaskId: n.relatedTaskId ?? null,
            createdAt: n.createdAt.toISOString(),
          })),
        },
      };
    }

    case "create_notification": {
      const title = asString(args.title);
      const body = asString(args.body);
      if (!title || !body) return { isError: true, errorText: "title and body are required." };
      const kindRaw = asString(args.kind);
      const kind =
        kindRaw === "briefing" ||
        kindRaw === "reminder" ||
        kindRaw === "devin" ||
        kindRaw === "slack" ||
        kindRaw === "agent" ||
        kindRaw === "system" ||
        kindRaw === "approval"
          ? kindRaw
          : "reminder";
      let relatedTaskId: string | null = null;
      const relatedTaskRef = asString(args.relatedTask);
      if (relatedTaskRef) {
        const task = await findUserTask(db, userId, relatedTaskRef);
        if (task) relatedTaskId = task.id;
      }

      const actionUrl = asString(args.actionUrl);
      if (actionUrl && !isSafeActionUrl(actionUrl)) {
        return {
          isError: true,
          errorText: "actionUrl must be a relative path (e.g. /tasks) or an https:// URL.",
        };
      }

      const [created] = await db
        .insert(notifications)
        .values({
          userId,
          kind,
          title: title.slice(0, 160),
          body: body.slice(0, 2000),
          actionUrl: actionUrl ?? null,
          relatedTaskId,
          metadataJson: JSON.stringify({ source: "mcp", clientName: token.clientName }),
          isRead: false,
          createdAt: new Date(),
        })
        .returning();

      return {
        result: {
          notification: created
            ? {
                id: created.id,
                kind: created.kind,
                title: created.title,
                body: created.body,
                createdAt: created.createdAt.toISOString(),
              }
            : null,
        },
      };
    }

    case "list_devin_sessions": {
      const limit = clampLimit(asNumber(args.limit), 15, 50);
      const conditions = [eq(devinSessions.userId, userId)];
      const providerRaw = asString(args.provider);
      if (providerRaw === "devin" || providerRaw === "t3code") {
        conditions.push(eq(devinSessions.provider, providerRaw));
      }
      const projectRef = asString(args.project);
      if (projectRef) {
        const proj = await resolveOptionalProject(env, userId, projectRef);
        if (!proj) return { isError: true, errorText: `Project not found: ${projectRef}` };
        conditions.push(eq(devinSessions.projectId, proj.id));
      }

      const rows = await db
        .select()
        .from(devinSessions)
        .where(and(...conditions))
        .orderBy(desc(devinSessions.updatedAt))
        .limit(limit);

      return {
        result: {
          sessions: rows.map((s) => ({
            id: s.id,
            provider: s.provider,
            externalSessionId: s.devinSessionId,
            title: s.title,
            status: s.status,
            statusDetail: s.statusDetail ?? null,
            url: s.url ?? null,
            taskId: s.taskId ?? null,
            projectId: s.projectId ?? null,
            needsAttention: s.needsAttention,
            lastMessage: s.lastMessage ?? null,
            createdAt: s.createdAt.toISOString(),
            updatedAt: s.updatedAt.toISOString(),
          })),
        },
      };
    }

    case "prepare_session_media_upload":
    case "upload_session_media": {
      const sessionIdArg = asString(args.sessionId);
      const externalThreadIdArg = asString(args.externalThreadId);
      const taskRefArg = asString(args.taskId);

      let targetSession: typeof devinSessions.$inferSelect | null = null;
      if (sessionIdArg) {
        const [found] = await db
          .select()
          .from(devinSessions)
          .where(and(eq(devinSessions.id, sessionIdArg), eq(devinSessions.userId, userId)))
          .limit(1);
        targetSession = found ?? null;
      } else if (externalThreadIdArg) {
        const [found] = await db
          .select()
          .from(devinSessions)
          .where(
            and(
              eq(devinSessions.devinSessionId, externalThreadIdArg),
              eq(devinSessions.userId, userId),
            ),
          )
          .orderBy(desc(devinSessions.updatedAt))
          .limit(1);
        targetSession = found ?? null;
      } else if (taskRefArg) {
        const [taskRow] = await db
          .select({ id: externalTasks.id })
          .from(externalTasks)
          .where(
            and(
              eq(externalTasks.userId, userId),
              or(eq(externalTasks.id, taskRefArg), eq(externalTasks.externalId, taskRefArg)),
            ),
          )
          .limit(1);
        if (taskRow) {
          const [found] = await db
            .select()
            .from(devinSessions)
            .where(and(eq(devinSessions.taskId, taskRow.id), eq(devinSessions.userId, userId)))
            .orderBy(desc(devinSessions.updatedAt))
            .limit(1);
          targetSession = found ?? null;
        }
      } else {
        const [latest] = await db
          .select()
          .from(devinSessions)
          .where(eq(devinSessions.userId, userId))
          .orderBy(desc(devinSessions.updatedAt))
          .limit(1);
        targetSession = latest ?? null;
      }

      if (!targetSession) {
        return {
          isError: true,
          errorText:
            "Coding agent session not found. Call list_devin_sessions first and pass sessionId, externalThreadId, or taskId.",
        };
      }

      if (name === "prepare_session_media_upload") {
        const signed = await createSignedSessionMediaUploadUrl(env, {
          sessionRowId: targetSession.id,
          userId,
        });
        return {
          result: {
            sessionId: targetSession.id,
            title: targetSession.title,
            uploadUrl: signed.uploadUrl,
            expiresAt: signed.expiresAt,
            ttlDays: SESSION_MEDIA_TTL_DAYS,
            curlExample: `curl -sS -X POST -F "file=@/path/to/screenshot.png" "${signed.uploadUrl}"`,
          },
        };
      }

      const filename = asString(args.filename) || "screenshot.png";
      const mimeType = asString(args.mimeType) || "image/png";
      const caption = asString(args.caption) || null;
      const rawB64 = (asString(args.dataBase64) || "")
        .replace(/^data:[^;]+;base64,/i, "")
        .replace(/\s+/g, "");
      if (!rawB64) {
        return { isError: true, errorText: "dataBase64 is required." };
      }
      if (rawB64.length > 5_600_000) {
        return {
          isError: true,
          errorText:
            "Base64 payload exceeds 4 MiB MCP limit. Call prepare_session_media_upload and upload the file with curl instead.",
        };
      }
      let bytes: Uint8Array;
      try {
        const bin = atob(rawB64);
        bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) {
          bytes[i] = bin.charCodeAt(i);
        }
      } catch {
        return { isError: true, errorText: "Invalid base64 data." };
      }

      try {
        const stored = await storeSessionMediaToR2(env, {
          userId,
          sessionRowId: targetSession.id,
          bytes,
          filename,
          contentType: mimeType,
          caption,
        });
        return {
          result: {
            ok: true,
            sessionId: targetSession.id,
            id: stored.item.id,
            url: stored.item.url,
            name: stored.item.name,
            fileSize: stored.item.fileSize,
            expiresAt: stored.item.expiresAt,
            ttlDays: SESSION_MEDIA_TTL_DAYS,
            markdown: stored.markdown,
          },
        };
      } catch (err) {
        return {
          isError: true,
          errorText: err instanceof Error ? err.message : "Failed to upload session media.",
        };
      }
    }

    default:
      return { isError: true, errorText: `Tool not implemented: ${name}` };
  }
}

async function readMcpResource(
  uri: string,
  token: VerifiedMcpToken,
  env: ApiEnv,
): Promise<{ text: string; mimeType: string } | null> {
  if (!hasScope(token, "mcp:read")) {
    return null;
  }

  switch (uri) {
    case "trackerdo://me": {
      const res = await executeMcpTool("get_me", {}, token, env);
      return { text: JSON.stringify(res.result ?? {}, null, 2), mimeType: "application/json" };
    }
    case "trackerdo://today": {
      const [wl, tasks] = await Promise.all([
        executeMcpTool("get_worklog", {}, token, env),
        executeMcpTool("list_tasks", { limit: 20, openOnly: true }, token, env),
      ]);
      return {
        text: JSON.stringify({ today: wl.result ?? null, tasks: tasks.result ?? null }, null, 2),
        mimeType: "application/json",
      };
    }
    case "trackerdo://projects": {
      const res = await executeMcpTool("list_projects", {}, token, env);
      return { text: JSON.stringify(res.result ?? {}, null, 2), mimeType: "application/json" };
    }
    case "trackerdo://tasks/open": {
      const res = await executeMcpTool("list_tasks", { limit: 50, openOnly: true }, token, env);
      return { text: JSON.stringify(res.result ?? {}, null, 2), mimeType: "application/json" };
    }
    default:
      return null;
  }
}

function buildPromptMessages(name: string, args: Record<string, unknown>) {
  const project = asString(args.project);
  const date = asString(args.date);
  const scopeHint = project ? ` for project board "${project}"` : "";

  switch (name) {
    case "daily_standup":
      return {
        description: "Generate a daily standup update from TrackerDo",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Use TrackerDo MCP tools (generate_standup, get_worklog, list_tasks) to prepare my daily standup${scopeHint}${date ? ` for ${date}` : ""}. Keep it concise with Yesterday, Today, and Blockers.`,
            },
          },
        ],
      };
    case "plan_my_day":
      return {
        description: "Plan today's priorities using TrackerDo tasks and carry-over notes",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Call get_me, get_worklog, and list_tasks${scopeHint} to review my carry-over notes and open tasks, then propose a focused top-3 plan for today.`,
            },
          },
        ],
      };
    case "weekly_recap":
      return {
        description: "Summarize the past 7 days of TrackerDo activity",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Call list_worklogs (last 7 days) and list_tasks${scopeHint} to write a clear weekly recap highlighting shipped work, hours logged, and next week's focus.`,
            },
          },
        ],
      };
    case "triage_tasks":
      return {
        description: "Triage open TrackerDo tasks",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Call list_tasks${scopeHint} to inspect my open tasks, identify stale or blocked items, and suggest which tasks should be prioritized, updated, or archived.`,
            },
          },
        ],
      };
    default:
      return null;
  }
}

async function handleJsonRpcMessage(
  msg: JsonRpcRequest,
  token: VerifiedMcpToken,
  env: ApiEnv,
): Promise<{
  response: JsonRpcResponse | null;
  sessionId?: string;
  protocolVersion?: string;
  insufficientScope?: { scope: "mcp:read" | "mcp:write"; detail: string };
}> {
  const id = msg.id ?? null;
  const isNotification = msg.id === undefined;

  if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return {
      response: {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      },
    };
  }

  const params =
    msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
      ? (msg.params as Record<string, unknown>)
      : {};

  // Handle notifications (no response body expected)
  if (isNotification && msg.method.startsWith("notifications/")) {
    return { response: null };
  }

  switch (msg.method) {
    case "initialize": {
      const requestedVersion = asString(params.protocolVersion);
      const protocolVersion =
        requestedVersion &&
        (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requestedVersion)
          ? requestedVersion
          : SUPPORTED_PROTOCOL_VERSIONS[0];
      const sessionId = `td_mcp_${crypto.randomUUID()}`;
      return {
        sessionId,
        protocolVersion,
        response: {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
            instructions: SERVER_INSTRUCTIONS,
          },
        },
      };
    }

    case "ping":
      return { response: { jsonrpc: "2.0", id, result: {} } };

    case "tools/list":
      return {
        response: {
          jsonrpc: "2.0",
          id,
          result: {
            tools: MCP_TOOLS.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              annotations: t.annotations,
            })),
          },
        },
      };

    case "tools/call": {
      const toolName = asString(params.name);
      if (!toolName) {
        return {
          response: {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "Missing required parameter: name" },
          },
        };
      }
      const toolArgs =
        params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};

      try {
        const execResult = await executeMcpTool(toolName, toolArgs, token, env);
        if (execResult.insufficientScope) {
          return {
            insufficientScope: {
              scope: execResult.insufficientScope,
              detail:
                execResult.errorText ??
                `Tool "${toolName}" requires OAuth scope "${execResult.insufficientScope}".`,
            },
            response: {
              jsonrpc: "2.0",
              id,
              result: {
                content: [
                  { type: "text", text: execResult.errorText ?? "Insufficient OAuth scope" },
                ],
                isError: true,
              },
            },
          };
        }
        if (execResult.isError) {
          return {
            response: {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: execResult.errorText ?? "Tool execution failed" }],
                isError: true,
              },
            },
          };
        }
        const structured =
          execResult.result && typeof execResult.result === "object"
            ? (execResult.result as Record<string, unknown>)
            : { value: execResult.result };
        return {
          response: {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
              structuredContent: structured,
            },
          },
        };
      } catch (err) {
        return {
          response: {
            jsonrpc: "2.0",
            id,
            result: {
              content: [
                {
                  type: "text",
                  text: err instanceof Error ? err.message : "Internal tool error",
                },
              ],
              isError: true,
            },
          },
        };
      }
    }

    case "resources/list":
      return {
        response: {
          jsonrpc: "2.0",
          id,
          result: { resources: MCP_RESOURCES },
        },
      };

    case "resources/read": {
      const uri = asString(params.uri);
      if (!uri) {
        return {
          response: {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "Missing required parameter: uri" },
          },
        };
      }
      if (!hasScope(token, "mcp:read")) {
        return {
          insufficientScope: {
            scope: "mcp:read",
            detail: `Reading resource "${uri}" requires OAuth scope "mcp:read".`,
          },
          response: {
            jsonrpc: "2.0",
            id,
            error: { code: -32002, message: 'Insufficient OAuth scope. Requires "mcp:read".' },
          },
        };
      }
      const content = await readMcpResource(uri, token, env);
      if (!content) {
        return {
          response: {
            jsonrpc: "2.0",
            id,
            error: { code: -32002, message: `Resource not found: ${uri}` },
          },
        };
      }
      return {
        response: {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [{ uri, mimeType: content.mimeType, text: content.text }],
          },
        },
      };
    }

    case "prompts/list":
      return {
        response: {
          jsonrpc: "2.0",
          id,
          result: { prompts: MCP_PROMPTS },
        },
      };

    case "prompts/get": {
      const promptName = asString(params.name);
      if (!promptName) {
        return {
          response: {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "Missing required parameter: name" },
          },
        };
      }
      const promptArgs =
        params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const built = buildPromptMessages(promptName, promptArgs);
      if (!built) {
        return {
          response: {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `Unknown prompt: ${promptName}` },
          },
        };
      }
      return {
        response: {
          jsonrpc: "2.0",
          id,
          result: built,
        },
      };
    }

    default:
      if (isNotification) return { response: null };
      return {
        response: {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${msg.method}` },
        },
      };
  }
}

export async function handleMcpRequest(request: Request, env: ApiEnv): Promise<Response> {
  if (!isAllowedMcpOrigin(request)) {
    return new Response(
      JSON.stringify({
        error: "forbidden_origin",
        error_description: "Disallowed Origin header for MCP Streamable HTTP endpoint.",
      }),
      {
        status: 403,
        headers: mcpCorsHeaders({ "Content-Type": "application/json; charset=utf-8" }),
      },
    );
  }

  const token = await verifyMcpAccessToken(request, env);
  if (!token) {
    return buildMcpUnauthorizedResponse(request, env);
  }

  if (request.method === "DELETE") {
    return new Response(null, { status: 200, headers: mcpCorsHeaders() });
  }

  if (request.method === "GET") {
    return new Response(
      JSON.stringify({
        error: "method_not_allowed",
        message: "Use POST /mcp with JSON-RPC 2.0 payloads (Streamable HTTP stateless mode).",
      }),
      {
        status: 405,
        headers: mcpCorsHeaders({
          "Content-Type": "application/json; charset=utf-8",
          Allow: "POST, DELETE, OPTIONS",
        }),
      },
    );
  }

  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: mcpCorsHeaders({ Allow: "POST, DELETE, OPTIONS" }),
    });
  }

  const protocolHeader = request.headers.get("MCP-Protocol-Version")?.trim();
  if (
    protocolHeader &&
    !(SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(protocolHeader)
  ) {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32600,
          message: `Unsupported MCP-Protocol-Version header: ${protocolHeader}. Supported: ${SUPPORTED_PROTOCOL_VERSIONS.join(", ")}`,
        },
      }),
      {
        status: 400,
        headers: mcpCorsHeaders({ "Content-Type": "application/json; charset=utf-8" }),
      },
    );
  }

  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON" },
      }),
      {
        status: 400,
        headers: mcpCorsHeaders({ "Content-Type": "application/json; charset=utf-8" }),
      },
    );
  }

  const incomingSessionId = request.headers.get("Mcp-Session-Id")?.trim() || undefined;

  if (Array.isArray(parsed)) {
    // JSON-RPC batching was removed in MCP 2025-06-18 (retained only for legacy 2025-03-26/2024-11-05)
    if (protocolHeader === "2025-11-25" || protocolHeader === "2025-06-18") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32600,
            message: `JSON-RPC batch requests are not supported in MCP protocol version ${protocolHeader}.`,
          },
        }),
        {
          status: 400,
          headers: mcpCorsHeaders({ "Content-Type": "application/json; charset=utf-8" }),
        },
      );
    }

    if (parsed.length === 0) {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request: empty batch" },
        }),
        {
          status: 400,
          headers: mcpCorsHeaders({ "Content-Type": "application/json; charset=utf-8" }),
        },
      );
    }

    const responses: JsonRpcResponse[] = [];
    let sessionId = incomingSessionId;
    let negotiatedVersion = protocolHeader;
    for (const item of parsed) {
      const handled = await handleJsonRpcMessage(
        (item && typeof item === "object" ? item : {}) as JsonRpcRequest,
        token,
        env,
      );
      if (handled.sessionId) sessionId = handled.sessionId;
      if (handled.protocolVersion) negotiatedVersion = handled.protocolVersion;
      if (handled.response) responses.push(handled.response);
    }

    const extraHeaders: Record<string, string> = {};
    if (sessionId) extraHeaders["Mcp-Session-Id"] = sessionId;
    if (negotiatedVersion) extraHeaders["MCP-Protocol-Version"] = negotiatedVersion;

    if (responses.length === 0) {
      return new Response(null, {
        status: 202,
        headers: mcpCorsHeaders(extraHeaders),
      });
    }

    return new Response(JSON.stringify(responses), {
      status: 200,
      headers: mcpCorsHeaders({
        "Content-Type": "application/json; charset=utf-8",
        ...extraHeaders,
      }),
    });
  }

  const handled = await handleJsonRpcMessage(
    (parsed && typeof parsed === "object" ? parsed : {}) as JsonRpcRequest,
    token,
    env,
  );
  if (handled.insufficientScope) {
    return buildMcpInsufficientScopeResponse(
      request,
      env,
      handled.insufficientScope.scope,
      handled.insufficientScope.detail,
    );
  }

  const sessionId = handled.sessionId ?? incomingSessionId;
  const negotiatedVersion = handled.protocolVersion ?? protocolHeader;
  const extraHeaders: Record<string, string> = {};
  if (sessionId) extraHeaders["Mcp-Session-Id"] = sessionId;
  if (negotiatedVersion) extraHeaders["MCP-Protocol-Version"] = negotiatedVersion;

  if (!handled.response) {
    return new Response(null, {
      status: 202,
      headers: mcpCorsHeaders(extraHeaders),
    });
  }

  return new Response(JSON.stringify(handled.response), {
    status: 200,
    headers: mcpCorsHeaders({
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    }),
  });
}

export function handleMcpRootInfo(request: Request, env: ApiEnv): Response {
  const origin = resolveRequestOrigin(request, env);
  return new Response(
    JSON.stringify(
      {
        name: SERVER_INFO.name,
        version: SERVER_INFO.version,
        mcp_endpoint: `${origin}/mcp`,
        oauth_protected_resource: `${origin}/.well-known/oauth-protected-resource/mcp`,
        oauth_authorization_server: `${origin}/.well-known/oauth-authorization-server`,
        tools_count: MCP_TOOLS.length,
        docs: "https://trackerdo.com",
      },
      null,
      2,
    ),
    {
      status: 200,
      headers: mcpCorsHeaders({ "Content-Type": "application/json; charset=utf-8" }),
    },
  );
}
