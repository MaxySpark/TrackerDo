import type {
  ApprovalKind,
  ApprovalListResult,
  ApprovalRequestItem,
  ApprovalStatus,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import {
  type ApprovalRequestRow,
  approvalRequests,
  externalTasks,
  projects,
  slackUserLinks,
  taskComments,
  teamFeedItems,
  user as userTable,
  worklogs,
} from "@trackerdo/db";
import { todayWorkdayIso } from "@trackerdo/domain";
import {
  buildApprovalCardBlocks,
  type SlackApprovalCardData,
  sendSlackMessage,
  updateSlackMessage,
} from "@trackerdo/integrations";
import { and, desc, eq, inArray, lt, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { invalidateStatsCache } from "./cache.js";
import { sendMessageToDevinBot } from "./devin-bots.js";
import type { ApiEnv } from "./env.js";
import {
  createInAppNotification,
  dispatchSlackReminder,
  dispatchTaskToDevin,
  loadUserSlackIntegration,
  parseJsonSafe,
} from "./integration-helpers.js";
import { ensureUserDefaultProject } from "./project-helpers.js";
import { loadUserTimePrefs } from "./time-prefs.js";
import { countWords, monthOfDate, sha256Hex } from "./utils.js";

export interface ApprovalExecutionResult {
  executed: boolean;
  summary: string;
  devinSessionId?: string | null;
  devinUrl?: string | null;
  slackChannel?: string | null;
  createdTaskIds?: string[];
  leaveDate?: string | null;
}

export interface CreateApprovalParams {
  requesterUserId: string;
  projectId?: string | null;
  kind: ApprovalKind;
  title: string;
  summary?: string;
  approverUserId?: string | null;
  approverSlackUserId?: string | null;
  approverEmail?: string | null;
  targetChannel?: string | null;
  organizationId?: string | null;
  relatedTaskId?: string | null;
  payload?: Record<string, unknown>;
  expiresInHours?: number;
  skipSlackDispatch?: boolean;
}

function getWebOrigin(env: ApiEnv): string {
  return (env.WEB_APP_ORIGIN || "http://localhost:5173").replace(/\/$/, "");
}

async function resolveUserNameMap(
  rawDb: D1Database,
  userIds: string[],
): Promise<Map<string, { name: string; email: string }>> {
  const unique = Array.from(new Set(userIds.filter(Boolean)));
  const map = new Map<string, { name: string; email: string }>();
  if (unique.length === 0) return map;
  const db = drizzle(rawDb, { schema });
  const rows = await db
    .select({ id: userTable.id, name: userTable.name, email: userTable.email })
    .from(userTable);
  for (const r of rows) {
    if (unique.includes(r.id)) {
      map.set(r.id, { name: r.name, email: r.email });
    }
  }
  return map;
}

export function toApprovalCardData(
  item: ApprovalRequestItem,
  webAppUrl?: string,
): SlackApprovalCardData {
  const exec = parseJsonSafe<ApprovalExecutionResult | null>(item.executionResultJson, null);
  return {
    id: item.id,
    kind: item.kind,
    status: item.status,
    title: item.title,
    summary: item.summary,
    requesterName: item.requesterName,
    approverLabel: item.approverLabel,
    decisionNote: item.decisionNote,
    decidedByLabel: item.decidedBySlackUserId
      ? `<@${item.decidedBySlackUserId}>`
      : item.decidedByUserId
        ? "TrackerDo User"
        : null,
    decidedAtIso: item.decidedAt,
    expiresAtIso: item.expiresAt,
    executionSummary: exec?.summary ?? null,
    webAppUrl: webAppUrl ?? null,
  };
}

export async function serializeApprovalRows(
  rawDb: D1Database,
  rows: ApprovalRequestRow[],
): Promise<ApprovalRequestItem[]> {
  if (rows.length === 0) return [];
  const ids: string[] = [];
  const projectIds = new Set<string>();
  for (const r of rows) {
    ids.push(r.requesterUserId);
    if (r.approverUserId) ids.push(r.approverUserId);
    if (r.projectId) projectIds.add(r.projectId);
  }
  const db = drizzle(rawDb, { schema });
  const [userMap, projectRows] = await Promise.all([
    resolveUserNameMap(rawDb, ids),
    projectIds.size > 0
      ? db
          .select({ id: projects.id, name: projects.name, color: projects.color })
          .from(projects)
          .where(inArray(projects.id, Array.from(projectIds)))
      : Promise.resolve([]),
  ]);
  const projectMap = new Map(projectRows.map((p) => [p.id, p]));
  return rows.map((r) => {
    const req = userMap.get(r.requesterUserId);
    const appr = r.approverUserId ? userMap.get(r.approverUserId) : null;
    const proj = r.projectId ? projectMap.get(r.projectId) : null;
    const approverLabel = appr?.name
      ? appr.name
      : r.approverSlackUserId
        ? `<@${r.approverSlackUserId}>`
        : req?.name || "You";

    return {
      id: r.id,
      projectId: r.projectId ?? null,
      projectName: proj?.name ?? null,
      projectColor: proj?.color ?? null,
      requesterUserId: r.requesterUserId,
      requesterName: req?.name || "TrackerDo User",
      approverUserId: r.approverUserId ?? null,
      approverSlackUserId: r.approverSlackUserId ?? null,
      approverLabel,
      kind: r.kind,
      status: r.status,
      title: r.title,
      summary: r.summary,
      payloadJson: r.payloadJson,
      decisionNote: r.decisionNote ?? null,
      decidedByUserId: r.decidedByUserId ?? null,
      decidedBySlackUserId: r.decidedBySlackUserId ?? null,
      decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
      expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
      slackChannelId: r.slackChannelId ?? null,
      slackMessageTs: r.slackMessageTs ?? null,
      relatedTaskId: r.relatedTaskId ?? null,
      executionResultJson: r.executionResultJson ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

export async function listApprovalsForUser(
  env: ApiEnv,
  userId: string,
  projectId?: string | null,
): Promise<ApprovalListResult> {
  const db = drizzle(env.DB, { schema });
  const scopedProjectId =
    projectId && projectId !== "all" && projectId !== "inbox" ? projectId.trim() : null;
  const ownerClause = or(
    eq(approvalRequests.requesterUserId, userId),
    eq(approvalRequests.approverUserId, userId),
  );
  const rows = await db
    .select()
    .from(approvalRequests)
    .where(
      scopedProjectId
        ? and(ownerClause, eq(approvalRequests.projectId, scopedProjectId))
        : ownerClause,
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(60);

  const items = await serializeApprovalRows(env.DB, rows);
  const pendingForMe = items.filter(
    (a) =>
      a.status === "pending" &&
      (a.approverUserId === userId ||
        (!a.approverUserId && !a.approverSlackUserId && a.requesterUserId === userId)),
  );
  const requestedByMe = items.filter((a) => a.status === "pending" && a.requesterUserId === userId);
  const recentHistory = items.filter((a) => a.status !== "pending").slice(0, 25);

  return {
    pendingForMe,
    requestedByMe,
    recentHistory,
  };
}

export async function createApprovalRequest(
  env: ApiEnv,
  input: CreateApprovalParams,
): Promise<ApprovalRequestItem> {
  const db = drizzle(env.DB, { schema });
  const now = new Date();
  const expiresHours =
    typeof input.expiresInHours === "number" && Number.isFinite(input.expiresInHours)
      ? Math.min(168, Math.max(1, input.expiresInHours))
      : 24;
  const expiresAt = new Date(now.getTime() + expiresHours * 60 * 60 * 1000);

  let approverUserId = input.approverUserId ?? null;
  let approverSlackUserId = input.approverSlackUserId?.trim() || null;

  // Resolve approver by email if provided
  if (!approverUserId && input.approverEmail?.trim()) {
    const [matchedUser] = await db
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.email, input.approverEmail.trim().toLowerCase()))
      .limit(1);
    if (matchedUser) {
      approverUserId = matchedUser.id;
    }
  }

  // Resolve approver TrackerDo user from Slack user link if provided
  if (!approverUserId && approverSlackUserId) {
    const [link] = await db
      .select({ userId: slackUserLinks.userId })
      .from(slackUserLinks)
      .where(eq(slackUserLinks.slackUserId, approverSlackUserId))
      .limit(1);
    if (link) {
      approverUserId = link.userId;
    }
  }

  // Self-approval default for bot/AI/Devin/standup/agent approvals
  if (
    !approverUserId &&
    !approverSlackUserId &&
    (input.kind === "devin_launch" ||
      input.kind === "devin_bot_action" ||
      input.kind === "standup_post" ||
      input.kind === "agent_action" ||
      input.kind === "task_batch")
  ) {
    approverUserId = input.requesterUserId;
  }

  const scopedProjectId =
    input.projectId && input.projectId !== "all" && input.projectId !== "inbox"
      ? input.projectId.trim()
      : null;

  const slackConn = await loadUserSlackIntegration(env.DB, input.requesterUserId, {
    projectId: scopedProjectId,
    integrationId:
      typeof input.payload?.integrationId === "string" ? input.payload.integrationId : null,
  });
  const slackCfgMeta = slackConn
    ? parseJsonSafe<{ teamId?: string | null }>(slackConn.row.configJson, {})
    : {};

  // Look up approver Slack user ID matched to THIS target Slack workspace first
  if (!approverSlackUserId && approverUserId) {
    const candidateLinks = await db
      .select({
        integrationId: slackUserLinks.integrationId,
        slackTeamId: slackUserLinks.slackTeamId,
        slackUserId: slackUserLinks.slackUserId,
      })
      .from(slackUserLinks)
      .where(eq(slackUserLinks.userId, approverUserId))
      .orderBy(desc(slackUserLinks.lastActiveAt))
      .limit(10);
    const matched =
      (slackConn ? candidateLinks.find((l) => l.integrationId === slackConn.row.id) : undefined) ??
      (slackCfgMeta.teamId
        ? candidateLinks.find((l) => l.slackTeamId === slackCfgMeta.teamId)
        : undefined) ??
      candidateLinks[0];
    if (matched) {
      approverSlackUserId = matched.slackUserId;
    }
  }

  const [inserted] = await db
    .insert(approvalRequests)
    .values({
      requesterUserId: input.requesterUserId,
      projectId: scopedProjectId,
      approverUserId,
      approverSlackUserId,
      organizationId: input.organizationId ?? null,
      kind: input.kind,
      status: "pending",
      title: input.title.trim().slice(0, 180),
      summary: (input.summary ?? "").trim().slice(0, 3000),
      payloadJson: JSON.stringify(input.payload ?? {}),
      expiresAt,
      slackTeamId: slackCfgMeta.teamId ?? null,
      relatedTaskId: input.relatedTaskId ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();

  if (!inserted) {
    throw new Error("Failed to create approval request.");
  }

  let [serialized] = await serializeApprovalRows(env.DB, [inserted]);
  if (!serialized) {
    throw new Error("Failed to serialize approval request.");
  }

  // Dispatch interactive Block Kit card to Slack when bot token is available
  if (!input.skipSlackDispatch && slackConn?.clientConfig.token?.trim()) {
    try {
      const target =
        input.targetChannel?.trim() ||
        approverSlackUserId ||
        input.approverEmail?.trim() ||
        slackConn.clientConfig.defaultTarget?.trim() ||
        null;

      let resolvedTarget = target;
      if (!resolvedTarget) {
        const [reqUser] = await db
          .select({ email: userTable.email })
          .from(userTable)
          .where(eq(userTable.id, input.requesterUserId))
          .limit(1);
        resolvedTarget = reqUser?.email ?? null;
      }

      if (resolvedTarget) {
        const blocks = buildApprovalCardBlocks(toApprovalCardData(serialized, getWebOrigin(env)));
        const sent = await sendSlackMessage(slackConn.clientConfig, {
          target: resolvedTarget,
          text: `Approval needed: ${serialized.title}`,
          blocks,
        });

        const [updated] = await db
          .update(approvalRequests)
          .set({
            slackChannelId: sent.channel,
            slackMessageTs: sent.ts,
            updatedAt: new Date(),
          })
          .where(eq(approvalRequests.id, inserted.id))
          .returning();

        if (updated) {
          const [reserialized] = await serializeApprovalRows(env.DB, [updated]);
          if (reserialized) serialized = reserialized;
        }
      }
    } catch {
      // Slack delivery failure shouldn't break approval creation (still visible in Web & App Home)
    }
  }

  // Notify approver inside TrackerDo
  const notifyUserId = approverUserId ?? input.requesterUserId;
  await createInAppNotification(env.DB, {
    userId: notifyUserId,
    kind: "approval",
    title: `Approval needed: ${serialized.title}`,
    body: serialized.summary || `Requested by ${serialized.requesterName}`,
    actionUrl: "/integrations",
    relatedTaskId: serialized.relatedTaskId,
    metadata: { approvalId: serialized.id, kind: serialized.kind },
  }).catch(() => undefined);

  return serialized;
}

async function executeApprovedPayload(
  env: ApiEnv,
  row: ApprovalRequestRow,
  overridePrompt?: string | null,
): Promise<ApprovalExecutionResult> {
  const db = drizzle(env.DB, { schema });
  const payload = parseJsonSafe<Record<string, unknown>>(row.payloadJson, {});
  const payloadProjectId =
    row.projectId ?? (typeof payload.projectId === "string" ? payload.projectId : null);
  const payloadIntegrationId =
    typeof payload.integrationId === "string" ? payload.integrationId : null;

  if (row.kind === "devin_bot_action") {
    const botId = typeof payload.botId === "string" ? payload.botId.trim() : "";
    if (!botId) {
      return { executed: false, summary: "Missing botId on Devin Bot approval payload." };
    }
    const targetChildSessionId =
      typeof payload.targetChildSessionId === "string" && payload.targetChildSessionId.trim()
        ? payload.targetChildSessionId.trim()
        : null;
    const message =
      overridePrompt?.trim() ||
      (typeof payload.message === "string" && payload.message.trim()
        ? payload.message.trim()
        : typeof payload.defaultReply === "string" && payload.defaultReply.trim()
          ? payload.defaultReply.trim()
          : "Approved — please proceed.");
    const sent = await sendMessageToDevinBot(env.DB, row.requesterUserId, botId, {
      message,
      targetChildSessionId,
    });
    return {
      executed: true,
      summary: sent.detail,
    };
  }

  if (row.kind === "devin_launch") {
    const taskId = typeof payload.taskId === "string" ? payload.taskId : row.relatedTaskId;
    const basePrompt =
      overridePrompt?.trim() ||
      (typeof payload.prompt === "string" ? payload.prompt : "") ||
      `Investigate and fix: ${row.title}`;
    const repos = Array.isArray(payload.repos)
      ? payload.repos.filter((r): r is string => typeof r === "string")
      : undefined;
    const session = await dispatchTaskToDevin(env.DB, {
      userId: row.requesterUserId,
      projectId: payloadProjectId,
      integrationId: payloadIntegrationId,
      taskId: taskId ?? undefined,
      title: typeof payload.title === "string" ? payload.title : row.title,
      prompt: basePrompt,
      extraInstructions:
        typeof payload.extraInstructions === "string" ? payload.extraInstructions : undefined,
      repos,
    });
    return {
      executed: true,
      summary: `Launched Devin session "${session.title}"${session.url ? ` (${session.url})` : ""}.`,
      devinSessionId: session.devinSessionId,
      devinUrl: session.url,
    };
  }

  if (row.kind === "standup_post") {
    const text =
      (typeof payload.slackText === "string" && payload.slackText.trim()
        ? payload.slackText
        : typeof payload.text === "string" && payload.text.trim()
          ? payload.text
          : typeof payload.standupText === "string"
            ? payload.standupText
            : "") ||
      row.summary ||
      row.title;
    const targetChannel =
      typeof payload.targetChannel === "string" && payload.targetChannel.trim()
        ? payload.targetChannel.trim()
        : undefined;
    const alsoPostTeamFeed = Boolean(payload.alsoPostTeamFeed);

    let channelSummary = "Slack";
    const slackConn = await loadUserSlackIntegration(env.DB, row.requesterUserId, {
      projectId: payloadProjectId,
      integrationId: payloadIntegrationId,
    });
    if (slackConn && (targetChannel || slackConn.clientConfig.defaultTarget)) {
      const sent = await sendSlackMessage(slackConn.clientConfig, {
        target: targetChannel,
        text,
      });
      channelSummary = sent.resolvedTarget;
    }

    if (alsoPostTeamFeed && row.organizationId) {
      await db.insert(teamFeedItems).values({
        organizationId: row.organizationId,
        userId: row.requesterUserId,
        source: "slack",
        summary: text.slice(0, 1000),
        hoursLogged: typeof payload.hoursLogged === "number" ? payload.hoursLogged : 0,
        mood: "good",
        createdAt: new Date(),
      });
    }

    return {
      executed: true,
      summary: `Posted update to ${channelSummary}.`,
      slackChannel: channelSummary,
    };
  }

  if (row.kind === "leave_request") {
    const requesterTimePrefs = await loadUserTimePrefs(env.DB, row.requesterUserId);
    const dateIso =
      typeof payload.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payload.date)
        ? payload.date
        : todayWorkdayIso(requesterTimePrefs.timezone, requesterTimePrefs.workdayRolloverHour);
    const leaveDuration =
      payload.leaveDuration === "half" || payload.leaveDuration === "full"
        ? payload.leaveDuration
        : "full";
    const leaveKind =
      payload.leaveKind === "sick" || payload.leaveKind === "comp" ? payload.leaveKind : "casual";

    const defaultProj = await ensureUserDefaultProject(env.DB, row.requesterUserId);
    const targetProjectId = row.projectId ?? defaultProj.id;
    const [existing] = await db
      .select()
      .from(worklogs)
      .where(
        and(
          eq(worklogs.userId, row.requesterUserId),
          eq(worklogs.projectId, targetProjectId),
          eq(worklogs.date, dateIso),
        ),
      )
      .limit(1);

    const now = new Date();
    if (existing) {
      await db
        .update(worklogs)
        .set({
          leaveDuration,
          leaveKind,
          updatedAt: now,
        })
        .where(eq(worklogs.id, existing.id));
    } else {
      const note = `Approved ${leaveDuration}-day ${leaveKind} leave: ${row.title}`;
      const contentHash = await sha256Hex(note);
      await db.insert(worklogs).values({
        userId: row.requesterUserId,
        organizationId: row.organizationId ?? null,
        projectId: targetProjectId,
        date: dateIso,
        contentJson: JSON.stringify({ type: "doc", content: [] }),
        contentMarkdown: note,
        contentText: note,
        contentHash,
        wordCount: countWords(note),
        hoursLogged: 0,
        mood: "steady",
        leaveDuration,
        leaveKind,
        privateNextNote: "",
        visibility: "private",
        createdAt: now,
        updatedAt: now,
      });
    }
    await invalidateStatsCache(row.requesterUserId, monthOfDate(dateIso)).catch(() => undefined);

    return {
      executed: true,
      summary: `Marked ${dateIso} as ${leaveDuration}-day ${leaveKind} leave on Calendar.`,
      leaveDate: dateIso,
    };
  }

  if (row.kind === "task_batch") {
    const tasks = Array.isArray(payload.tasks)
      ? (payload.tasks as Array<{ title?: string; priority?: string; description?: string }>)
      : [];
    const targetProjectId =
      payloadProjectId ?? (await ensureUserDefaultProject(env.DB, row.requesterUserId)).id;
    const createdIds: string[] = [];
    const now = new Date();
    for (const item of tasks.slice(0, 20)) {
      const title = item.title?.trim();
      if (!title) continue;
      const extId = `SLK-${Math.floor(1000 + Math.random() * 9000)}`;
      const prio =
        item.priority === "low" ||
        item.priority === "medium" ||
        item.priority === "high" ||
        item.priority === "urgent"
          ? item.priority
          : "medium";
      const [insertedTask] = await db
        .insert(externalTasks)
        .values({
          userId: row.requesterUserId,
          projectId: targetProjectId,
          provider: "slack",
          externalId: extId,
          title: title.slice(0, 220),
          status: "todo",
          priority: prio,
          description: item.description?.trim() || null,
          syncedAt: now,
          updatedAt: now,
        })
        .returning({ id: externalTasks.id });
      if (insertedTask) createdIds.push(insertedTask.id);
    }
    return {
      executed: true,
      summary: `Created ${createdIds.length} approved task(s) in TrackerDo.`,
      createdTaskIds: createdIds,
    };
  }

  if (row.kind === "agent_action") {
    const actionType = typeof payload.actionType === "string" ? payload.actionType : "";
    if (actionType === "slack_reminder") {
      const sent = await dispatchSlackReminder(env.DB, {
        userId: row.requesterUserId,
        projectId: payloadProjectId,
        integrationId: payloadIntegrationId,
        target: typeof payload.target === "string" ? payload.target : undefined,
        message: typeof payload.message === "string" ? payload.message : row.summary,
        taskId: typeof payload.taskId === "string" ? payload.taskId : null,
      });
      return {
        executed: true,
        summary: `Sent scheduled agent Slack reminder to ${sent.resolvedTarget}.`,
        slackChannel: sent.resolvedTarget,
      };
    }
    if (actionType === "devin_fix") {
      const session = await dispatchTaskToDevin(env.DB, {
        userId: row.requesterUserId,
        projectId: payloadProjectId,
        integrationId: payloadIntegrationId,
        taskId: typeof payload.taskId === "string" ? payload.taskId : undefined,
        title: typeof payload.title === "string" ? payload.title : row.title,
        prompt:
          overridePrompt?.trim() ||
          (typeof payload.prompt === "string" ? payload.prompt : row.summary),
      });
      return {
        executed: true,
        summary: `Launched approved Devin session "${session.title}".`,
        devinSessionId: session.devinSessionId,
        devinUrl: session.url,
      };
    }
    if (actionType === "create_task") {
      const targetProjectId =
        payloadProjectId ?? (await ensureUserDefaultProject(env.DB, row.requesterUserId)).id;
      const now = new Date();
      const [created] = await db
        .insert(externalTasks)
        .values({
          userId: row.requesterUserId,
          projectId: targetProjectId,
          provider: "slack",
          externalId: `AGT-${Math.floor(1000 + Math.random() * 9000)}`,
          title: (typeof payload.title === "string" ? payload.title : row.title).slice(0, 220),
          status: "todo",
          priority: "medium",
          description: typeof payload.description === "string" ? payload.description : row.summary,
          syncedAt: now,
          updatedAt: now,
        })
        .returning({ id: externalTasks.id });
      return {
        executed: true,
        summary: `Created approved task "${row.title}".`,
        createdTaskIds: created ? [created.id] : [],
      };
    }
  }

  // task_signoff or custom: record approval note on linked task if present
  if (row.relatedTaskId) {
    const now = new Date();
    const noteText = `Approval "${row.title}" was approved.`;
    await db
      .insert(taskComments)
      .values({
        userId: row.requesterUserId,
        taskId: row.relatedTaskId,
        contentJson: JSON.stringify({ type: "doc", content: [] }),
        contentMarkdown: `**✅ ${noteText}**`,
        contentText: noteText,
        createdAt: now,
        updatedAt: now,
      })
      .catch(() => undefined);
  }

  return {
    executed: true,
    summary: `Approval "${row.title}" confirmed.`,
  };
}

export async function decideApprovalRequest(
  env: ApiEnv,
  input: {
    approvalId: string;
    decision: "approved" | "rejected" | "changes_requested" | "cancelled";
    deciderUserId?: string | null;
    deciderSlackUserId?: string | null;
    note?: string | null;
    overridePrompt?: string | null;
  },
): Promise<{
  item: ApprovalRequestItem;
  alreadyDecided: boolean;
  execution: ApprovalExecutionResult | null;
}> {
  const db = drizzle(env.DB, { schema });
  const [existing] = await db
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, input.approvalId))
    .limit(1);

  if (!existing) {
    throw new Error(`Approval request ${input.approvalId} not found.`);
  }

  // Authorization check
  const isRequester = Boolean(
    input.deciderUserId && existing.requesterUserId === input.deciderUserId,
  );
  const isApproverUser = Boolean(
    input.deciderUserId && existing.approverUserId === input.deciderUserId,
  );
  const isApproverSlack = Boolean(
    input.deciderSlackUserId && existing.approverSlackUserId === input.deciderSlackUserId,
  );
  const isOpenSelfApproval =
    !existing.approverUserId && !existing.approverSlackUserId && isRequester;

  if (input.decision === "cancelled") {
    if (!isRequester && !isApproverUser && !isApproverSlack) {
      throw new Error("Only the requester or approver can cancel this approval.");
    }
  } else if (!isApproverUser && !isApproverSlack && !isOpenSelfApproval && !isRequester) {
    throw new Error("You are not authorized to decide this approval request.");
  }

  if (existing.status !== "pending") {
    const [serialized] = await serializeApprovalRows(env.DB, [existing]);
    if (!serialized) throw new Error("Failed to serialize approval request.");
    return {
      item: serialized,
      alreadyDecided: true,
      execution: parseJsonSafe<ApprovalExecutionResult | null>(existing.executionResultJson, null),
    };
  }

  let execution: ApprovalExecutionResult | null = null;
  if (input.decision === "approved") {
    try {
      execution = await executeApprovedPayload(env, existing, input.overridePrompt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to execute approved action";
      execution = { executed: false, summary: `Approved, but action failed: ${msg}` };
    }
  }

  const now = new Date();
  const [updated] = await db
    .update(approvalRequests)
    .set({
      status: input.decision as ApprovalStatus,
      decisionNote: input.note?.trim() || null,
      decidedByUserId: input.deciderUserId ?? null,
      decidedBySlackUserId: input.deciderSlackUserId ?? null,
      decidedAt: now,
      executionResultJson: execution ? JSON.stringify(execution) : null,
      updatedAt: now,
    })
    .where(eq(approvalRequests.id, existing.id))
    .returning();

  const [serialized] = await serializeApprovalRows(env.DB, [updated ?? existing]);
  if (!serialized) throw new Error("Failed to serialize updated approval.");

  // Update the original Slack message in-place using the exact workspace that sent it
  const existingPayload = parseJsonSafe<Record<string, unknown>>(existing.payloadJson, {});
  const slackConn = await loadUserSlackIntegration(env.DB, existing.requesterUserId, {
    integrationId:
      typeof existingPayload.integrationId === "string" ? existingPayload.integrationId : null,
    teamId: existing.slackTeamId ?? null,
    projectId: existing.projectId ?? null,
  });
  if (slackConn?.clientConfig.token?.trim()) {
    if (existing.slackChannelId && existing.slackMessageTs) {
      const updatedBlocks = buildApprovalCardBlocks(
        toApprovalCardData(serialized, getWebOrigin(env)),
      );
      await updateSlackMessage(slackConn.clientConfig, {
        channel: existing.slackChannelId,
        ts: existing.slackMessageTs,
        text: `${serialized.title} — ${serialized.status}`,
        blocks: updatedBlocks,
      }).catch(() => undefined);
    }

    // Notify requester via Slack DM if someone else decided (matched to this workspace)
    if (input.deciderUserId !== existing.requesterUserId) {
      const reqLinks = await db
        .select({
          integrationId: slackUserLinks.integrationId,
          slackTeamId: slackUserLinks.slackTeamId,
          slackUserId: slackUserLinks.slackUserId,
        })
        .from(slackUserLinks)
        .where(eq(slackUserLinks.userId, existing.requesterUserId))
        .orderBy(desc(slackUserLinks.lastActiveAt))
        .limit(10);
      const reqLink =
        reqLinks.find((l) => l.integrationId === slackConn.row.id) ??
        (slackConn.teamId ? reqLinks.find((l) => l.slackTeamId === slackConn.teamId) : undefined) ??
        null;
      if (reqLink?.slackUserId) {
        const icon =
          input.decision === "approved"
            ? "✅"
            : input.decision === "changes_requested"
              ? "✏️"
              : "❌";
        const msgLines = [
          `${icon} Your approval request *${serialized.title}* was *${input.decision.replace("_", " ")}*.`,
        ];
        if (input.note?.trim()) msgLines.push(`> ${input.note.trim()}`);
        if (execution?.summary) msgLines.push(`_${execution.summary}_`);
        await sendSlackMessage(slackConn.clientConfig, {
          target: reqLink.slackUserId,
          text: msgLines.join("\n"),
        }).catch(() => undefined);
      }
    }
  }

  // In-app notification for requester
  await createInAppNotification(env.DB, {
    userId: existing.requesterUserId,
    kind: "approval",
    title: `Approval ${input.decision.replace("_", " ")}: ${serialized.title}`,
    body: [input.note?.trim(), execution?.summary].filter(Boolean).join(" · ") || "Updated.",
    actionUrl: "/integrations",
    relatedTaskId: serialized.relatedTaskId,
    metadata: { approvalId: serialized.id, status: serialized.status },
  }).catch(() => undefined);

  return { item: serialized, alreadyDecided: false, execution };
}

export async function expireAndRemindApprovalsCron(
  env: ApiEnv,
): Promise<{ expired: number; reminded: number }> {
  const db = drizzle(env.DB, { schema });
  const now = new Date();
  let expired = 0;
  let reminded = 0;

  // 1. Expire overdue pending approvals
  const overdue = await db
    .select()
    .from(approvalRequests)
    .where(and(eq(approvalRequests.status, "pending"), lt(approvalRequests.expiresAt, now)))
    .limit(30);

  for (const row of overdue) {
    const [updated] = await db
      .update(approvalRequests)
      .set({ status: "expired", updatedAt: now })
      .where(eq(approvalRequests.id, row.id))
      .returning();
    expired += 1;

    if (row.slackChannelId && row.slackMessageTs) {
      const slackConn = await loadUserSlackIntegration(env.DB, row.requesterUserId);
      if (slackConn?.clientConfig.token?.trim()) {
        const [serialized] = await serializeApprovalRows(env.DB, [updated ?? row]);
        if (serialized) {
          await updateSlackMessage(slackConn.clientConfig, {
            channel: row.slackChannelId,
            ts: row.slackMessageTs,
            text: `${serialized.title} — expired`,
            blocks: buildApprovalCardBlocks(toApprovalCardData(serialized, getWebOrigin(env))),
          }).catch(() => undefined);
        }
      }
    }
  }

  // 2. Send a single gentle nudge for pending approvals older than 4 hours
  const fourHoursAgo = new Date(now.getTime() - 4 * 60 * 60 * 1000);
  const stale = await db
    .select()
    .from(approvalRequests)
    .where(
      and(eq(approvalRequests.status, "pending"), lt(approvalRequests.createdAt, fourHoursAgo)),
    )
    .limit(20);

  for (const row of stale) {
    if (row.reminderSentAt) continue;
    await db
      .update(approvalRequests)
      .set({ reminderSentAt: now, updatedAt: now })
      .where(eq(approvalRequests.id, row.id));

    const slackConn = await loadUserSlackIntegration(env.DB, row.requesterUserId);
    if (slackConn?.clientConfig.token?.trim() && row.slackChannelId) {
      await sendSlackMessage(slackConn.clientConfig, {
        target: row.slackChannelId,
        threadTs: row.slackMessageTs,
        text: `⏰ Gentle reminder: *${row.title}* is still waiting for your approval.`,
      }).catch(() => undefined);
      reminded += 1;
    }
  }

  return { expired, reminded };
}
