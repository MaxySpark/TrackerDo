import type { AgentActionRecord, AgentCadence, AgentRunItem } from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import {
  agentRuns,
  agentSchedules,
  devinSessions,
  externalTasks,
  projects,
  taskComments,
  worklogs,
} from "@trackerdo/db";
import {
  buildTemporalContextSummary,
  formatInstantInTimeZone,
  normalizeTimeZone,
} from "@trackerdo/domain";
import { generateText, stepCountIs, tool } from "ai";
import { and, desc, eq, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";
import { loadUserAiPrefs, resolveAiRuntime } from "./ai-engine.js";
import { createApprovalRequest } from "./approvals.js";
import { delegateTaskToDevinBot } from "./devin-bots.js";
import type { ApiEnv } from "./env.js";
import {
  createInAppNotification,
  dispatchSlackReminder,
  dispatchTaskToDevin,
  loadUserDevinIntegration,
  loadUserSlackIntegration,
  parseJsonSafe,
  serializeAgentRun,
} from "./integration-helpers.js";
import { ensureUserDefaultProject } from "./project-helpers.js";
import { loadUserTimePrefs } from "./time-prefs.js";

function parseTimeHhMm(runTime: string): { hour: number; minute: number } {
  const m = /^(\d{1,2}):(\d{2})$/.exec(runTime.trim());
  if (!m) return { hour: 9, minute: 0 };
  const hour = Math.min(23, Math.max(0, Number.parseInt(m[1] ?? "9", 10)));
  const minute = Math.min(59, Math.max(0, Number.parseInt(m[2] ?? "0", 10)));
  return { hour, minute };
}

function getZonedParts(
  date: Date,
  timeZone: string,
): {
  weekday: number;
  hour: number;
  minute: number;
} {
  let safeTz = timeZone.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: safeTz }).format(date);
  } catch {
    safeTz = "UTC";
  }

  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: safeTz,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = fmt.formatToParts(date);
  const weekdayStr = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hourRaw = Number.parseInt(parts.find((p) => p.type === "hour")?.value ?? "0", 10);
  const minute = Number.parseInt(parts.find((p) => p.type === "minute")?.value ?? "0", 10);
  const weekdayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };

  return {
    weekday: weekdayMap[weekdayStr] ?? 1,
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute,
  };
}

/**
 * Computes the next scheduled UTC Date for a user schedule using IANA timezone rules.
 */
export function computeNextRunAt(opts: {
  cadence: AgentCadence;
  runTime: string;
  dayOfWeek?: number | null;
  timezone: string;
  fromDate?: Date;
}): Date {
  const base = opts.fromDate ? new Date(opts.fromDate.getTime()) : new Date();

  if (opts.cadence === "hourly") {
    const next = new Date(base.getTime());
    next.setUTCMinutes(0, 0, 0);
    next.setUTCHours(next.getUTCHours() + 1);
    return next;
  }

  const { hour, minute } = parseTimeHhMm(opts.runTime);
  const targetMinuteBucket = Math.floor(minute / 15) * 15;
  const targetDayOfWeek =
    typeof opts.dayOfWeek === "number" && opts.dayOfWeek >= 0 && opts.dayOfWeek <= 6
      ? opts.dayOfWeek
      : 1;

  // Step in 15-minute increments up to 8 days (768 steps max — tiny in Workers CPU)
  const cursor = new Date(base.getTime());
  cursor.setUTCSeconds(0, 0);
  const remainder = cursor.getUTCMinutes() % 15;
  cursor.setUTCMinutes(cursor.getUTCMinutes() + (15 - remainder));

  for (let i = 0; i < 8 * 24 * 4; i++) {
    const parts = getZonedParts(cursor, opts.timezone);
    const timeMatches =
      parts.hour === hour && Math.floor(parts.minute / 15) * 15 === targetMinuteBucket;

    if (timeMatches) {
      if (opts.cadence === "daily") return cursor;
      if (opts.cadence === "weekdays" && parts.weekday >= 1 && parts.weekday <= 5) return cursor;
      if (opts.cadence === "weekly" && parts.weekday === targetDayOfWeek) return cursor;
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 15);
  }

  return new Date(base.getTime() + 24 * 60 * 60 * 1000);
}

interface AgentContextSnapshot {
  todayIso: string;
  project: {
    id: string;
    name: string;
    kind: string;
    communicationProfile: string;
    aiBrief: string;
  } | null;
  recentWorklogs: Array<{
    date: string;
    hoursLogged: number;
    mood: string;
    leaveDuration: string;
    privateNextNote: string;
    content: string;
  }>;
  personalTaskNotes: Array<{
    taskId: string;
    externalId: string;
    taskTitle: string;
    taskStatus: string;
    note: string;
    createdAt: string;
  }>;
  activeTasks: Array<{
    id: string;
    provider: string;
    externalId: string;
    title: string;
    status: string;
    url: string | null;
    ciState: string | null;
    reviewDecision: string | null;
    repo: string | null;
  }>;
  recentDevinSessions: Array<{
    id: string;
    title: string;
    status: string;
    url: string | null;
  }>;
  capabilities: {
    devinConnected: boolean;
    slackConnected: boolean;
    slackDefaultTarget: string | null;
  };
}

async function gatherUserAgentContext(
  rawDb: D1Database,
  userId: string,
  projectId?: string | null,
  scheduleTimezone?: string | null,
): Promise<AgentContextSnapshot> {
  const db = drizzle(rawDb, { schema });
  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;
  const userTimePrefs = await loadUserTimePrefs(rawDb, userId, scheduleTimezone);
  const effectiveTz = normalizeTimeZone(scheduleTimezone || userTimePrefs.timezone);
  const temporal = buildTemporalContextSummary(effectiveTz, userTimePrefs.workdayRolloverHour);

  const taskConditions = [eq(externalTasks.userId, userId)];
  if (scopedProjectId) taskConditions.push(eq(externalTasks.projectId, scopedProjectId));

  const commentConditions = [eq(taskComments.userId, userId)];
  if (scopedProjectId) commentConditions.push(eq(externalTasks.projectId, scopedProjectId));

  const devinConditions = [eq(devinSessions.userId, userId)];
  if (scopedProjectId) devinConditions.push(eq(devinSessions.projectId, scopedProjectId));

  const [projectRows, logRows, taskRows, commentRows, sessionRows, devinConn, slackConn] =
    await Promise.all([
      scopedProjectId
        ? db
            .select()
            .from(projects)
            .where(and(eq(projects.id, scopedProjectId), eq(projects.userId, userId)))
            .limit(1)
        : Promise.resolve([]),
      db
        .select()
        .from(worklogs)
        .where(
          scopedProjectId
            ? and(eq(worklogs.userId, userId), eq(worklogs.projectId, scopedProjectId))
            : eq(worklogs.userId, userId),
        )
        .orderBy(desc(worklogs.date))
        .limit(10),
      db
        .select()
        .from(externalTasks)
        .where(and(...taskConditions))
        .orderBy(desc(externalTasks.updatedAt))
        .limit(40),
      db
        .select({
          taskId: taskComments.taskId,
          contentMarkdown: taskComments.contentMarkdown,
          contentText: taskComments.contentText,
          createdAt: taskComments.createdAt,
          taskExternalId: externalTasks.externalId,
          taskTitle: externalTasks.title,
          taskStatus: externalTasks.status,
        })
        .from(taskComments)
        .innerJoin(externalTasks, eq(taskComments.taskId, externalTasks.id))
        .where(and(...commentConditions))
        .orderBy(desc(taskComments.createdAt))
        .limit(20),
      db
        .select()
        .from(devinSessions)
        .where(and(...devinConditions))
        .orderBy(desc(devinSessions.updatedAt))
        .limit(10),
      loadUserDevinIntegration(rawDb, userId, { projectId: scopedProjectId }),
      loadUserSlackIntegration(rawDb, userId, { projectId: scopedProjectId }),
    ]);

  const activeProject = projectRows[0] ?? null;

  const activeTasks = taskRows
    .filter((t) => {
      const s = t.status.toLowerCase();
      return !["done", "completed", "closed", "merged", "resolved"].includes(s);
    })
    .slice(0, 25)
    .map((t) => {
      const meta = parseJsonSafe<Record<string, unknown>>(t.metadataJson, {});
      return {
        id: t.id,
        provider: t.provider,
        externalId: t.externalId,
        title: t.title,
        status: t.status,
        url: t.url,
        ciState: typeof meta.ciState === "string" ? meta.ciState : null,
        reviewDecision: typeof meta.reviewDecision === "string" ? meta.reviewDecision : null,
        repo: typeof meta.repo === "string" ? meta.repo : null,
      };
    });

  return {
    todayIso: temporal.workdayTodayIso,
    project: activeProject
      ? {
          id: activeProject.id,
          name: activeProject.name,
          kind: activeProject.kind,
          communicationProfile: activeProject.communicationProfile,
          aiBrief: activeProject.aiBrief,
        }
      : null,
    recentWorklogs: logRows.map((w) => ({
      date: w.date,
      hoursLogged: w.hoursLogged,
      mood: w.mood,
      leaveDuration: w.leaveDuration,
      privateNextNote: w.privateNextNote.trim().slice(0, 400),
      content: w.contentText.trim().slice(0, 600),
    })),
    personalTaskNotes: commentRows.map((c) => ({
      taskId: c.taskId,
      externalId: c.taskExternalId,
      taskTitle: c.taskTitle,
      taskStatus: c.taskStatus,
      note: (c.contentMarkdown || c.contentText || "").trim().slice(0, 400),
      createdAt: formatInstantInTimeZone(c.createdAt, effectiveTz, { includeTz: true }),
    })),
    activeTasks,
    recentDevinSessions: sessionRows.map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status,
      url: s.url,
    })),
    capabilities: {
      devinConnected: Boolean(devinConn),
      slackConnected: Boolean(slackConn),
      slackDefaultTarget: slackConn?.clientConfig.defaultTarget ?? null,
    },
  };
}

function buildDeterministicBriefing(ctx: AgentContextSnapshot, scheduleName: string): string {
  const sections: string[] = [];
  const projectLabel = ctx.project ? ` · ${ctx.project.name}` : "";
  sections.push(`### ${scheduleName}${projectLabel} (${ctx.todayIso})`);

  const carryOvers = ctx.recentWorklogs.filter((w) => w.privateNextNote.length > 0).slice(0, 3);
  if (carryOvers.length > 0) {
    sections.push(
      "**From Your Personal Carry-Over Notes**\n" +
        carryOvers.map((w) => `- [${w.date}] ${w.privateNextNote}`).join("\n"),
    );
  }

  if (ctx.personalTaskNotes.length > 0) {
    sections.push(
      "**Recent Personal Task Notes**\n" +
        ctx.personalTaskNotes
          .slice(0, 5)
          .map(
            (n) =>
              `- **${n.externalId}** (${n.taskTitle}): ${n.note.replace(/\s+/g, " ").slice(0, 160)}`,
          )
          .join("\n"),
    );
  }

  const failingPrs = ctx.activeTasks.filter((t) => t.ciState === "failing");
  if (failingPrs.length > 0) {
    sections.push(
      "**Needs Attention (Failing CI)**\n" +
        failingPrs.map((t) => `- ${t.externalId}: ${t.title}`).join("\n"),
    );
  }

  if (ctx.activeTasks.length > 0) {
    sections.push(
      "**Open Priorities & To-Do**\n" +
        ctx.activeTasks
          .slice(0, 6)
          .map((t) => `- [${t.status}] **${t.externalId}** — ${t.title}`)
          .join("\n"),
    );
  } else {
    sections.push(
      "**Open Priorities & To-Do**\n- Your board is clear! Add a task or log today's plan.",
    );
  }

  if (ctx.recentDevinSessions.length > 0) {
    sections.push(
      "**Devin Sessions**\n" +
        ctx.recentDevinSessions
          .slice(0, 3)
          .map((s) => `- [${s.status}] ${s.title}${s.url ? ` (${s.url})` : ""}`)
          .join("\n"),
    );
  }

  return sections.join("\n\n");
}

export interface ExecuteAgentRunOptions {
  env: ApiEnv;
  rawDb: D1Database;
  userId: string;
  projectId?: string | null;
  scheduleId?: string | null;
  scheduleName?: string;
  trigger: "scheduled" | "manual";
  prompt: string;
  allowInAppNotify: boolean;
  allowSlackReminder: boolean;
  allowDevinFix: boolean;
  targetDevinBotId?: string | null;
  allowCreateTask: boolean;
  requireSlackApproval?: boolean;
  slackTarget?: string | null;
  timezone?: string | null;
}

export async function executeAgentRun(opts: ExecuteAgentRunOptions): Promise<AgentRunItem> {
  const db = drizzle(opts.rawDb, { schema });
  const startedAt = new Date();
  const runTitle = opts.scheduleName?.trim() || "Personal Agent Update";
  const scopedProjectId =
    opts.projectId && opts.projectId !== "all" && opts.projectId !== "inbox"
      ? opts.projectId.trim()
      : null;

  const [initialRun] = await db
    .insert(agentRuns)
    .values({
      scheduleId: opts.scheduleId ?? null,
      userId: opts.userId,
      trigger: opts.trigger,
      status: "running",
      summary: "",
      actionsJson: "[]",
      provider: "local-fts5",
      model: "deterministic-agent",
      startedAt,
    })
    .returning();

  if (!initialRun) throw new Error("Failed to initialize agent run");

  const actions: AgentActionRecord[] = [];
  let summary = "";
  let provider = "local-fts5";
  let model = "deterministic-agent";
  let notifiedSelf = false;

  try {
    const [ctx, prefs] = await Promise.all([
      gatherUserAgentContext(opts.rawDb, opts.userId, scopedProjectId, opts.timezone),
      loadUserAiPrefs(opts.env.SESSION_KV, opts.userId),
    ]);
    const runtime = resolveAiRuntime(opts.env, prefs);

    if (runtime.model) {
      provider = runtime.resolvedProvider;
      model = runtime.modelId;

      const aiResult = await generateText({
        model: runtime.model,
        stopWhen: stepCountIs(6),
        system:
          "You are TrackerDo Personal Autonomous Agent. You review the user's past personal notes, " +
          "worklog carry-overs, task comments, open tasks, GitHub PRs, and Devin sessions to produce a crisp, actionable overall briefing and execute allowed actions.\n" +
          (ctx.project
            ? `STRICT BOARD SCOPE: You are operating exclusively on the "${ctx.project.name}" board (${ctx.project.kind}). ${ctx.project.aiBrief ? `Board AI Brief: ${ctx.project.aiBrief}\n` : ""}`
            : "") +
          `Permissions for this run: allowInAppNotify=${opts.allowInAppNotify}, allowSlackReminder=${opts.allowSlackReminder}, allowDevinFix=${opts.allowDevinFix}, allowCreateTask=${opts.allowCreateTask}.\n` +
          `Connected integrations: slack=${ctx.capabilities.slackConnected} (defaultTarget=${opts.slackTarget || ctx.capabilities.slackDefaultTarget || "none"}), devin=${ctx.capabilities.devinConnected}.\n` +
          "PRIVACY GUARDRAIL: Entries in recentWorklogs[].privateNextNote are strictly private carry-over reminders for the user alone. NEVER include or paraphrase privateNextNote contents in external Slack reminders (sendSlackReminder) sent to channels or teammates — only surface them in the user's own private briefing or in-app notification.\n" +
          "Only invoke tools that are permitted AND relevant to the user's prompt. Always finish with a clear, structured Markdown briefing summarizing what to do next and what actions you took.",
        prompt:
          `User Agent Instructions:\n${opts.prompt}\n\n` +
          `Workspace Context JSON:\n${JSON.stringify(ctx, null, 2)}`,
        tools: {
          sendInAppNotification: tool({
            description:
              "Send a persistent in-app notification or briefing to the user's TrackerDo Notification Bell.",
            inputSchema: z.object({
              title: z.string().describe("Concise headline (max 120 chars)"),
              body: z.string().describe("Actionable notification or briefing summary"),
              kind: z.enum(["briefing", "reminder", "agent", "devin", "slack"]).optional(),
              actionUrl: z
                .string()
                .optional()
                .describe("App route like /tasks, /worklog, or /agents"),
              relatedTaskId: z.string().optional(),
            }),
            execute: async ({ title, body, kind, actionUrl, relatedTaskId }) => {
              if (!opts.allowInAppNotify) {
                return { ok: false, error: "In-app notifications are disabled for this schedule." };
              }
              const created = await createInAppNotification(opts.rawDb, {
                userId: opts.userId,
                title,
                body,
                kind: kind ?? "briefing",
                actionUrl: actionUrl ?? "/agents",
                relatedTaskId: relatedTaskId ?? null,
                metadata: { agentRunId: initialRun.id },
              });
              notifiedSelf = true;
              actions.push({
                kind: "notification",
                title: created.title,
                detail: created.body.slice(0, 180),
                targetUrl: created.actionUrl,
              });
              return { ok: true, notificationId: created.id };
            },
          }),
          sendSlackReminder: tool({
            description:
              "Send a Slack reminder to a teammate (@handle or email) or channel (#channel) using the user's connected Slack integration.",
            inputSchema: z.object({
              target: z
                .string()
                .optional()
                .describe(
                  "Slack @handle, email, #channel, or channel ID. Omit to use default target.",
                ),
              message: z.string().describe("Clear, polite reminder text"),
              taskId: z.string().optional().describe("Optional TrackerDo task ID for context"),
            }),
            execute: async ({ target, message, taskId }) => {
              if (!opts.allowSlackReminder) {
                return { ok: false, error: "Slack reminders are disabled for this schedule." };
              }
              if (!ctx.capabilities.slackConnected) {
                return { ok: false, error: "Slack is not connected in Integrations." };
              }
              if (opts.requireSlackApproval) {
                const appr = await createApprovalRequest(opts.env, {
                  requesterUserId: opts.userId,
                  approverUserId: opts.userId,
                  projectId: scopedProjectId,
                  kind: "agent_action",
                  title: `Send Slack reminder (${runTitle})`,
                  summary: message,
                  relatedTaskId: taskId ?? null,
                  payload: {
                    actionType: "slack_reminder",
                    projectId: scopedProjectId,
                    target: target || opts.slackTarget || undefined,
                    message,
                    taskId: taskId ?? null,
                  },
                });
                actions.push({
                  kind: "approval_requested",
                  title: `Approval queued: Slack reminder`,
                  detail: `Awaiting Slack approval (${appr.id.slice(0, 8)})`,
                  targetUrl: "/integrations",
                });
                return { ok: true, awaitingApproval: true, approvalId: appr.id };
              }
              const sent = await dispatchSlackReminder(opts.rawDb, {
                userId: opts.userId,
                projectId: scopedProjectId,
                target: target || opts.slackTarget || undefined,
                message,
                taskId: taskId ?? null,
              });
              actions.push({
                kind: "slack_reminder",
                title: `Slack reminder → ${sent.resolvedTarget}`,
                detail: message.slice(0, 180),
                targetUrl: null,
              });
              return sent;
            },
          }),
          dispatchDevinFix: tool({
            description:
              "Launch an autonomous Devin AI session to investigate and fix a specific task from the user's board.",
            inputSchema: z.object({
              taskId: z.string().describe("TrackerDo task ID from activeTasks"),
              extraInstructions: z.string().optional(),
              repos: z.array(z.string()).optional(),
            }),
            execute: async ({ taskId, extraInstructions, repos }) => {
              if (!opts.allowDevinFix) {
                return { ok: false, error: "Devin dispatch is disabled for this schedule." };
              }
              if (!ctx.capabilities.devinConnected) {
                return { ok: false, error: "Devin is not connected in Integrations." };
              }
              if (opts.requireSlackApproval) {
                const appr = await createApprovalRequest(opts.env, {
                  requesterUserId: opts.userId,
                  approverUserId: opts.userId,
                  projectId: scopedProjectId,
                  kind: "agent_action",
                  title: `Launch Devin fix (${runTitle})`,
                  summary: extraInstructions || `Run Devin AI on task ${taskId}`,
                  relatedTaskId: taskId,
                  payload: {
                    actionType: "devin_fix",
                    projectId: scopedProjectId,
                    taskId,
                    prompt: extraInstructions || `Investigate and fix task ${taskId}`,
                    repos,
                  },
                });
                actions.push({
                  kind: "approval_requested",
                  title: "Approval queued: Devin fix",
                  detail: `Awaiting Slack approval (${appr.id.slice(0, 8)})`,
                  targetUrl: "/integrations",
                });
                return { ok: true, awaitingApproval: true, approvalId: appr.id };
              }
              const session = await dispatchTaskToDevin(opts.rawDb, {
                userId: opts.userId,
                projectId: scopedProjectId,
                taskId,
                extraInstructions,
                repos,
                includeTaskContext: true,
              });
              actions.push({
                kind: "devin_session",
                title: `Devin: ${session.title}`,
                detail: `Session ${session.devinSessionId} (${session.status})`,
                targetUrl: session.url,
              });
              return {
                ok: true,
                sessionId: session.devinSessionId,
                url: session.url,
                status: session.status,
              };
            },
          }),
          delegateToDevinBot: tool({
            description:
              "Delegate a Kanban task to this Project Board's persistent Devin Bot (e.g., Holiday Bot) instead of starting a standalone session.",
            inputSchema: z.object({
              taskId: z.string().describe("TrackerDo task ID on the same board"),
              botId: z.string().optional().describe("Optional explicit Devin Bot ID"),
              extraInstructions: z.string().optional(),
            }),
            execute: async ({ taskId, botId, extraInstructions }) => {
              if (!opts.allowDevinFix) {
                return { ok: false, error: "Devin delegation is disabled for this schedule." };
              }
              const resolvedBotId = botId?.trim() || opts.targetDevinBotId?.trim() || "";
              if (!resolvedBotId) {
                return { ok: false, error: "No target Devin Bot configured for this schedule." };
              }
              const res = await delegateTaskToDevinBot(opts.rawDb, opts.userId, resolvedBotId, {
                taskId,
                extraInstructions,
                includeTaskContext: true,
                forceRequireApproval: Boolean(opts.requireSlackApproval),
              });
              actions.push({
                kind:
                  res.status === "approval_pending" ? "approval_requested" : "devin_bot_delegation",
                title: `Devin Bot: ${res.bot.name}`,
                detail: res.detail,
                targetUrl: `/agents?tab=bots&botId=${encodeURIComponent(res.bot.id)}`,
              });
              return res;
            },
          }),
          createPersonalTask: tool({
            description:
              "Create a new personal follow-up task on the user's Kanban board from forgotten notes or action items.",
            inputSchema: z.object({
              title: z.string().describe("Actionable task title"),
              status: z.enum(["todo", "in_progress"]).optional(),
            }),
            execute: async ({ title, status }) => {
              if (!opts.allowCreateTask) {
                return { ok: false, error: "Task creation is disabled for this schedule." };
              }
              if (opts.requireSlackApproval) {
                const appr = await createApprovalRequest(opts.env, {
                  requesterUserId: opts.userId,
                  approverUserId: opts.userId,
                  projectId: scopedProjectId,
                  kind: "agent_action",
                  title: `Create task: ${title.trim()}`,
                  summary: `Scheduled agent "${runTitle}" wants to add task "${title.trim()}".`,
                  payload: {
                    actionType: "create_task",
                    projectId: scopedProjectId,
                    title: title.trim(),
                  },
                });
                actions.push({
                  kind: "approval_requested",
                  title: `Approval queued: ${title.trim()}`,
                  detail: `Awaiting Slack approval (${appr.id.slice(0, 8)})`,
                  targetUrl: "/integrations",
                });
                return { ok: true, awaitingApproval: true, approvalId: appr.id };
              }
              const targetProjectId =
                scopedProjectId ?? (await ensureUserDefaultProject(opts.rawDb, opts.userId)).id;
              const now = new Date();
              const createdIso = now.toISOString();
              const externalId = `AGT-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
              const [created] = await db
                .insert(externalTasks)
                .values({
                  userId: opts.userId,
                  projectId: targetProjectId,
                  integrationId: null,
                  provider: "gtasks",
                  externalId,
                  title: title.trim(),
                  status: status ?? "todo",
                  url: null,
                  metadataJson: JSON.stringify({
                    kind: "personal",
                    createdAt: createdIso,
                    sourceDate: createdIso,
                    createdByAgentRunId: initialRun.id,
                  }),
                  mcpServerName: null,
                  syncedAt: now,
                  updatedAt: now,
                })
                .returning();
              if (!created) return { ok: false, error: "Insert failed" };
              actions.push({
                kind: "task_created",
                title: `Created task ${created.externalId}`,
                detail: created.title,
                targetUrl: "/tasks",
              });
              return { ok: true, id: created.id, externalId: created.externalId };
            },
          }),
        },
      });

      summary = aiResult.text.trim() || buildDeterministicBriefing(ctx, runTitle);
    } else {
      summary = buildDeterministicBriefing(ctx, runTitle);
    }

    // Guarantee delivery of the overall update as an in-app notification if allowed & not already sent
    if (opts.allowInAppNotify && !notifiedSelf) {
      const created = await createInAppNotification(opts.rawDb, {
        userId: opts.userId,
        kind: "briefing",
        title: `${runTitle} — Overall Update`,
        body: summary.slice(0, 1500),
        actionUrl: "/agents",
        metadata: { agentRunId: initialRun.id, scheduleId: opts.scheduleId ?? null },
      });
      actions.push({
        kind: "notification",
        title: created.title,
        detail: "Delivered overall briefing to your in-app Notification Center.",
        targetUrl: "/agents",
      });
    }

    // In deterministic mode, also send a Slack digest if explicitly enabled with a target
    if (
      !runtime.model &&
      opts.allowSlackReminder &&
      ctx.capabilities.slackConnected &&
      (opts.slackTarget?.trim() || ctx.capabilities.slackDefaultTarget)
    ) {
      try {
        const sent = await dispatchSlackReminder(opts.rawDb, {
          userId: opts.userId,
          projectId: scopedProjectId,
          target: opts.slackTarget || undefined,
          message: summary.slice(0, 2800),
        });
        actions.push({
          kind: "slack_reminder",
          title: `Slack update → ${sent.resolvedTarget}`,
          detail: "Sent scheduled summary reminder via Slack.",
          targetUrl: null,
        });
      } catch (slackErr) {
        actions.push({
          kind: "slack_reminder",
          title: "Slack reminder failed",
          detail: slackErr instanceof Error ? slackErr.message : "Slack delivery error",
          targetUrl: null,
        });
      }
    }

    const finishedAt = new Date();
    const [completed] = await db
      .update(agentRuns)
      .set({
        status: "completed",
        summary,
        actionsJson: JSON.stringify(actions),
        provider,
        model,
        finishedAt,
      })
      .where(eq(agentRuns.id, initialRun.id))
      .returning();

    if (opts.scheduleId) {
      const [sched] = await db
        .select()
        .from(agentSchedules)
        .where(eq(agentSchedules.id, opts.scheduleId))
        .limit(1);
      if (sched) {
        const nextRunAt = computeNextRunAt({
          cadence: sched.cadence,
          runTime: sched.runTime,
          dayOfWeek: sched.dayOfWeek,
          timezone: sched.timezone,
          fromDate: finishedAt,
        });
        await db
          .update(agentSchedules)
          .set({ lastRunAt: finishedAt, nextRunAt, updatedAt: finishedAt })
          .where(eq(agentSchedules.id, sched.id));
      }
    }

    return serializeAgentRun(completed ?? initialRun);
  } catch (err) {
    const finishedAt = new Date();
    const errorMessage = err instanceof Error ? err.message : "Agent execution failed";
    const [failed] = await db
      .update(agentRuns)
      .set({
        status: "failed",
        summary: summary || `Agent run failed: ${errorMessage}`,
        actionsJson: JSON.stringify(actions),
        provider,
        model,
        error: errorMessage,
        finishedAt,
      })
      .where(eq(agentRuns.id, initialRun.id))
      .returning();

    return serializeAgentRun(failed ?? initialRun);
  }
}

/**
 * Evaluates all enabled user agent schedules whose nextRunAt <= now and runs them.
 * Called every 15 minutes from the Worker's scheduled() handler.
 */
export async function runDueAgentSchedulesCron(
  env: ApiEnv,
): Promise<{ checked: number; executed: number }> {
  const db = drizzle(env.DB, { schema });
  const now = new Date();

  const dueSchedules = await db
    .select()
    .from(agentSchedules)
    .where(and(eq(agentSchedules.enabled, true), lte(agentSchedules.nextRunAt, now)))
    .limit(20);

  let executed = 0;
  for (const sched of dueSchedules) {
    await executeAgentRun({
      env,
      rawDb: env.DB,
      userId: sched.userId,
      projectId: sched.projectId ?? null,
      scheduleId: sched.id,
      scheduleName: sched.name,
      trigger: "scheduled",
      prompt: sched.prompt,
      allowInAppNotify: Boolean(sched.allowInAppNotify),
      allowSlackReminder: Boolean(sched.allowSlackReminder),
      allowDevinFix: Boolean(sched.allowDevinFix),
      targetDevinBotId: sched.targetDevinBotId ?? null,
      allowCreateTask: Boolean(sched.allowCreateTask),
      requireSlackApproval: Boolean(sched.requireSlackApproval),
      slackTarget: sched.slackTarget,
      timezone: sched.timezone,
    }).catch(() => undefined);
    executed += 1;
  }

  return { checked: dueSchedules.length, executed };
}
