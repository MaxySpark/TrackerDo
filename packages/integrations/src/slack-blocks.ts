import {
  formatSlackLink,
  markdownToSlackMrkdwn,
  type SlackBlock,
  type SlackViewPayload,
} from "./slack.js";

export function clipSlackText(raw: string, maxLen: number): string {
  const clean = raw.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export interface SlackApprovalCardData {
  id: string;
  kind:
    | "devin_launch"
    | "devin_bot_action"
    | "standup_post"
    | "agent_action"
    | "task_batch"
    | "leave_request"
    | "task_signoff"
    | "custom";
  status: "pending" | "approved" | "rejected" | "changes_requested" | "expired" | "cancelled";
  title: string;
  summary: string;
  requesterName: string;
  approverLabel?: string | null;
  decisionNote?: string | null;
  decidedByLabel?: string | null;
  decidedAtIso?: string | null;
  expiresAtIso?: string | null;
  executionSummary?: string | null;
  webAppUrl?: string | null;
}

const APPROVAL_KIND_LABELS: Record<SlackApprovalCardData["kind"], string> = {
  devin_launch: "Devin AI Fix",
  devin_bot_action: "Devin Bot Action",
  standup_post: "Channel Update Post",
  agent_action: "Scheduled Agent Action",
  task_batch: "Batch Tasks Import",
  leave_request: "Leave Request",
  task_signoff: "Task / PR Sign-Off",
  custom: "Approval Request",
};

const STATUS_BADGE_MAP: Record<SlackApprovalCardData["status"], string> = {
  pending: "⏳ Awaiting Approval",
  approved: "✅ Approved",
  rejected: "❌ Rejected",
  changes_requested: "✏️ Changes Requested",
  expired: "⌛ Expired",
  cancelled: "🚫 Cancelled",
};

export function buildApprovalCardBlocks(approval: SlackApprovalCardData): SlackBlock[] {
  const kindLabel = APPROVAL_KIND_LABELS[approval.kind] ?? "Approval";
  const statusLabel = STATUS_BADGE_MAP[approval.status] ?? approval.status;
  const blocks: SlackBlock[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: clipSlackText(`${kindLabel}: ${approval.title}`, 148),
        emoji: true,
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `*Status:* ${statusLabel}  ·  *Requested by:* ${clipSlackText(approval.requesterName, 60)}${approval.approverLabel ? `  ·  *Approver:* ${clipSlackText(approval.approverLabel, 60)}` : ""}`,
        },
      ],
    },
  ];

  if (approval.summary.trim()) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: clipSlackText(markdownToSlackMrkdwn(approval.summary), 2900),
      },
    });
  }

  if (approval.status === "pending") {
    const elements: SlackBlock[] = [
      {
        type: "button",
        style: "primary",
        text: {
          type: "plain_text",
          text:
            approval.kind === "devin_launch"
              ? "Approve & Launch Devin"
              : approval.kind === "standup_post"
                ? "Approve & Post"
                : "Approve",
          emoji: true,
        },
        action_id: "approval_approve",
        value: approval.id,
      },
      {
        type: "button",
        text: {
          type: "plain_text",
          text: approval.kind === "devin_launch" ? "Edit Prompt" : "Request Changes",
          emoji: true,
        },
        action_id:
          approval.kind === "devin_launch" ? "approval_edit_devin" : "approval_request_changes",
        value: approval.id,
      },
      {
        type: "button",
        style: "danger",
        text: { type: "plain_text", text: "Reject", emoji: true },
        action_id: "approval_reject",
        value: approval.id,
      },
    ];
    blocks.push({ type: "actions", block_id: `approval_actions_${approval.id}`, elements });
    if (approval.expiresAtIso) {
      blocks.push({
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `Approval ID \`${approval.id.slice(0, 8)}\` · Expires ${approval.expiresAtIso.slice(0, 16).replace("T", " ")} UTC`,
          },
        ],
      });
    }
  } else {
    const decisionParts = [`*Outcome:* ${statusLabel}`];
    if (approval.decidedByLabel) {
      decisionParts.push(`by ${approval.decidedByLabel}`);
    }
    if (approval.decidedAtIso) {
      decisionParts.push(`at ${approval.decidedAtIso.slice(0, 16).replace("T", " ")} UTC`);
    }
    const detailLines = [decisionParts.join(" ")];
    if (approval.decisionNote?.trim()) {
      detailLines.push(`*Note:* ${clipSlackText(approval.decisionNote, 500)}`);
    }
    if (approval.executionSummary?.trim()) {
      detailLines.push(`*Result:* ${clipSlackText(approval.executionSummary, 600)}`);
    }
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: detailLines.join("\n") }],
    });
  }

  return blocks;
}

export interface SlackHomeBoardItem {
  id: string;
  name: string;
  slug: string;
}

export interface SlackHomeTaskItem {
  id: string;
  externalId: string;
  title: string;
  status: string;
  priority: string | null;
  provider: string;
  url: string | null;
  dueDate: string | null;
  projectName?: string | null;
}

export interface SlackHomeDevinItem {
  id: string;
  devinSessionId: string;
  title: string;
  status: string;
  url: string | null;
}

export interface SlackHomeAutoUpdateItem {
  id: string;
  name: string;
  targetChannel: string;
  cadence: string;
  runTime: string;
  requireApproval: boolean;
  enabled: boolean;
  projectName?: string | null;
}

export interface SlackHomeData {
  userName: string;
  todayIso: string;
  hoursToday: number;
  moodToday: string;
  streakDays: number;
  carryOverNote: string | null;
  boards?: SlackHomeBoardItem[];
  selectedBoardId?: string;
  openTasks: SlackHomeTaskItem[];
  pendingApprovalsForMe?: SlackApprovalCardData[];
  pendingApprovalsRequested?: SlackApprovalCardData[];
  activeDevinSessions: SlackHomeDevinItem[];
  autoUpdates: SlackHomeAutoUpdateItem[];
  webAppUrl: string;
}

const PRIORITY_DOT: Record<string, string> = {
  urgent: "🔴",
  high: "🟠",
  medium: "🔵",
  low: "⚪",
};

export function buildAppHomeView(data: SlackHomeData): SlackViewPayload {
  const boards = data.boards ?? [];
  const selectedBoardId = data.selectedBoardId || "all";
  const selectedBoard = boards.find((b) => b.id === selectedBoardId) ?? null;

  const blocks: SlackBlock[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: clipSlackText(
          selectedBoard
            ? `TrackerDo · ${selectedBoard.name} · ${data.todayIso}`
            : `TrackerDo · ${data.todayIso}`,
          148,
        ),
        emoji: true,
      },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `Welcome back, *${clipSlackText(data.userName, 60)}*!  ·  *${data.hoursToday}h* logged today  ·  Mood: *${data.moodToday}*  ·  🔥 *${data.streakDays}d* streak`,
      },
      accessory: {
        type: "button",
        text: { type: "plain_text", text: "Open Web App", emoji: true },
        url: data.webAppUrl,
        action_id: "home_open_web",
      },
    },
    {
      type: "actions",
      block_id: "home_quick_actions",
      elements: [
        {
          type: "button",
          style: "primary",
          text: { type: "plain_text", text: "+ Add Task", emoji: true },
          action_id: "home_open_add_task",
          value: "open",
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Log Work", emoji: true },
          action_id: "home_open_log_work",
          value: "open",
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Draft Standup", emoji: true },
          action_id: "home_draft_standup",
          value: "draft",
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Sync Sources", emoji: true },
          action_id: "home_sync_sources",
          value: "sync",
        },
      ],
    },
  ];

  if (boards.length > 1) {
    const boardOptions = [
      {
        text: { type: "plain_text", text: "All Boards", emoji: true },
        value: "all",
      },
      ...boards.slice(0, 25).map((b) => ({
        text: { type: "plain_text", text: clipSlackText(b.name, 70), emoji: true },
        value: b.id,
      })),
    ];
    const initialBoardOption =
      boardOptions.find((o) => o.value === selectedBoardId) ?? boardOptions[0];

    blocks.push({
      type: "section",
      block_id: "home_board_selector",
      text: {
        type: "mrkdwn",
        text: selectedBoard
          ? `*Board:* ${clipSlackText(selectedBoard.name, 60)}  (\`#${selectedBoard.slug}\`)`
          : "*Board:* All Boards",
      },
      accessory: {
        type: "static_select",
        action_id: "home_select_board",
        placeholder: { type: "plain_text", text: "Switch board" },
        initial_option: initialBoardOption,
        options: boardOptions,
      },
    });
  }

  if (data.carryOverNote?.trim()) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `📝 *Carry-over note:* ${clipSlackText(data.carryOverNote, 260)}`,
        },
      ],
    });
  }

  blocks.push({ type: "divider" });

  // Open Tasks Section
  blocks.push({
    type: "section",
    text: {
      type: "mrkdwn",
      text: selectedBoard
        ? `*📋 ${clipSlackText(selectedBoard.name, 60)} — Open Tasks (${data.openTasks.length})*`
        : `*📋 Open Tasks (${data.openTasks.length})*`,
    },
  });

  if (data.openTasks.length === 0) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: selectedBoard
            ? `No open tasks in *${clipSlackText(selectedBoard.name, 60)}*. Click *+ Add Task* or run \`/trackerdo add #${selectedBoard.slug} <title>\`.`
            : "No open tasks right now. Click *+ Add Task* or run `/trackerdo add <title>`.",
        },
      ],
    });
  } else {
    for (const task of data.openTasks.slice(0, 8)) {
      const dot = PRIORITY_DOT[task.priority ?? "medium"] ?? "🔵";
      const label = task.url
        ? formatSlackLink(task.url, `${task.externalId} — ${task.title}`)
        : `*${clipSlackText(task.externalId, 28)}* — ${clipSlackText(task.title, 110)}`;
      const meta = [
        !selectedBoard && task.projectName ? task.projectName : null,
        task.provider.toUpperCase(),
        task.status.replace(/[_-]+/g, " "),
        task.dueDate ? `Due ${task.dueDate}` : null,
      ]
        .filter(Boolean)
        .join(" · ");

      blocks.push({
        type: "section",
        text: {
          type: "mrkdwn",
          text: `${dot} ${label}\n_${meta}_`,
        },
        accessory: {
          type: "overflow",
          action_id: "task_overflow_action",
          options: [
            {
              text: { type: "plain_text", text: "✅ Mark Done", emoji: true },
              value: `done:${task.id}`,
            },
            {
              text: { type: "plain_text", text: "🚀 Move to In Progress", emoji: true },
              value: `in_progress:${task.id}`,
            },
            {
              text: { type: "plain_text", text: "👀 Move to In Review", emoji: true },
              value: `in_review:${task.id}`,
            },
            {
              text: { type: "plain_text", text: "🤖 Fix with Devin", emoji: true },
              value: `devin:${task.id}`,
            },
          ],
        },
      });
    }
  }

  // Active Devin Sessions
  if (data.activeDevinSessions.length > 0) {
    blocks.push({ type: "divider" });
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*🤖 Active Devin Sessions (${data.activeDevinSessions.length})*`,
      },
    });
    for (const session of data.activeDevinSessions.slice(0, 4)) {
      const link = session.url
        ? formatSlackLink(session.url, clipSlackText(session.title, 90))
        : clipSlackText(session.title, 90);
      blocks.push({
        type: "section",
        text: {
          type: "mrkdwn",
          text: `• ${link}  _(${session.status === "blocked" ? "Waiting for you" : session.status})_`,
        },
      });
    }
  }

  // Auto-Post Channel Rules
  if (data.autoUpdates.length > 0) {
    blocks.push({ type: "divider" });
    const lines = data.autoUpdates.slice(0, 4).map((rule) => {
      const state = rule.enabled ? "🟢" : "⏸️";
      const boardLabel = rule.projectName ? ` [${clipSlackText(rule.projectName, 24)}]` : "";
      return `${state} *${clipSlackText(rule.name, 40)}*${boardLabel} → \`${rule.targetChannel}\` (${rule.cadence} ${rule.runTime})`;
    });
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*📣 Scheduled Channel Updates*\n${lines.join("\n")}`,
      },
    });
  }

  return {
    type: "home",
    blocks: blocks.slice(0, 95),
  };
}

export function buildAddTaskModal(defaults?: {
  title?: string;
  description?: string;
  priority?: "low" | "medium" | "high" | "urgent";
  dueDate?: string;
  sourcePermalink?: string;
  channelId?: string;
  boards?: Array<{ id: string; name: string }>;
  defaultProjectId?: string | null;
}): SlackViewPayload {
  const priorityValue = defaults?.priority ?? "medium";
  const priorityLabels: Record<string, string> = {
    low: "Low",
    medium: "Medium",
    high: "High",
    urgent: "Urgent",
  };
  const boards = defaults?.boards ?? [];
  const blocks: SlackBlock[] = [
    {
      type: "input",
      block_id: "task_title_block",
      label: { type: "plain_text", text: "Task Title" },
      element: {
        type: "plain_text_input",
        action_id: "task_title",
        initial_value: defaults?.title ? clipSlackText(defaults.title, 200) : undefined,
        placeholder: { type: "plain_text", text: "e.g. Fix OAuth token refresh timeout" },
      },
    },
  ];

  if (boards.length > 0) {
    const boardOptions = boards.slice(0, 50).map((b) => ({
      text: { type: "plain_text", text: clipSlackText(b.name, 72) },
      value: b.id,
    }));
    const initialBoard =
      boardOptions.find((o) => o.value === defaults?.defaultProjectId) ?? boardOptions[0];
    blocks.push({
      type: "input",
      block_id: "task_project_block",
      label: { type: "plain_text", text: "Board" },
      element: {
        type: "static_select",
        action_id: "task_project",
        initial_option: initialBoard,
        options: boardOptions,
      },
    });
  }

  blocks.push(
    {
      type: "input",
      block_id: "task_priority_block",
      label: { type: "plain_text", text: "Priority" },
      element: {
        type: "static_select",
        action_id: "task_priority",
        initial_option: {
          text: { type: "plain_text", text: priorityLabels[priorityValue] ?? "Medium" },
          value: priorityValue,
        },
        options: [
          { text: { type: "plain_text", text: "Low" }, value: "low" },
          { text: { type: "plain_text", text: "Medium" }, value: "medium" },
          { text: { type: "plain_text", text: "High" }, value: "high" },
          { text: { type: "plain_text", text: "Urgent" }, value: "urgent" },
        ],
      },
    },
    {
      type: "input",
      block_id: "task_due_block",
      optional: true,
      label: { type: "plain_text", text: "Due Date" },
      element: {
        type: "datepicker",
        action_id: "task_due",
        ...(defaults?.dueDate ? { initial_date: defaults.dueDate } : {}),
      },
    },
    {
      type: "input",
      block_id: "task_desc_block",
      optional: true,
      label: { type: "plain_text", text: "Notes / Context" },
      element: {
        type: "plain_text_input",
        action_id: "task_desc",
        multiline: true,
        initial_value: defaults?.description
          ? clipSlackText(defaults.description, 1500)
          : undefined,
        placeholder: { type: "plain_text", text: "Optional details, links, or acceptance notes" },
      },
    },
    {
      type: "input",
      block_id: "task_options_block",
      optional: true,
      label: { type: "plain_text", text: "Options" },
      element: {
        type: "checkboxes",
        action_id: "task_options",
        options: [
          {
            text: { type: "plain_text", text: "Link to today's worklog" },
            value: "link_today",
          },
        ],
      },
    },
  );

  return {
    type: "modal",
    callback_id: "modal_add_task",
    private_metadata: JSON.stringify({
      sourcePermalink: defaults?.sourcePermalink ?? null,
      channelId: defaults?.channelId ?? null,
    }),
    title: { type: "plain_text", text: "Add TrackerDo Task", emoji: true },
    submit: { type: "plain_text", text: "Create Task", emoji: true },
    close: { type: "plain_text", text: "Cancel", emoji: true },
    blocks,
  };
}

export function buildLogWorkModal(
  defaults: {
    dateIso: string;
    note?: string;
    hours?: number;
    mood?: string;
    channelId?: string;
    boards?: Array<{ id: string; name: string }>;
    defaultProjectId?: string | null;
  },
  openTasks: Array<{ id: string; externalId: string; title: string; projectName?: string | null }>,
): SlackViewPayload {
  const moodValue = defaults.mood || "good";
  const moodLabels: Record<string, string> = {
    energized: "⚡ Energized",
    good: "😊 Good",
    steady: "🎯 Steady",
    tired: "😴 Tired",
    blocked: "🚧 Blocked",
  };

  const blocks: SlackBlock[] = [
    {
      type: "input",
      block_id: "log_date_block",
      label: { type: "plain_text", text: "Date" },
      element: {
        type: "datepicker",
        action_id: "log_date",
        initial_date: defaults.dateIso,
      },
    },
  ];

  const boards = defaults.boards ?? [];
  if (boards.length > 1) {
    const boardOptions = boards.slice(0, 50).map((b) => ({
      text: { type: "plain_text", text: clipSlackText(b.name, 72) },
      value: b.id,
    }));
    const initialBoard =
      boardOptions.find((o) => o.value === defaults.defaultProjectId) ?? boardOptions[0];
    blocks.push({
      type: "input",
      block_id: "log_project_block",
      label: { type: "plain_text", text: "Board" },
      element: {
        type: "static_select",
        action_id: "log_project",
        initial_option: initialBoard,
        options: boardOptions,
      },
    });
  }

  blocks.push(
    {
      type: "input",
      block_id: "log_hours_block",
      label: { type: "plain_text", text: "Hours to Add" },
      element: {
        type: "plain_text_input",
        action_id: "log_hours",
        initial_value: defaults.hours && defaults.hours > 0 ? String(defaults.hours) : "1",
        placeholder: { type: "plain_text", text: "e.g. 1.5" },
      },
    },
    {
      type: "input",
      block_id: "log_mood_block",
      label: { type: "plain_text", text: "Mood" },
      element: {
        type: "static_select",
        action_id: "log_mood",
        initial_option: {
          text: { type: "plain_text", text: moodLabels[moodValue] ?? "😊 Good", emoji: true },
          value: moodValue,
        },
        options: Object.entries(moodLabels).map(([value, label]) => ({
          text: { type: "plain_text", text: label, emoji: true },
          value,
        })),
      },
    },
    {
      type: "input",
      block_id: "log_note_block",
      label: { type: "plain_text", text: "What did you work on?" },
      element: {
        type: "plain_text_input",
        action_id: "log_note",
        multiline: true,
        initial_value: defaults.note ? clipSlackText(defaults.note, 2000) : undefined,
        placeholder: { type: "plain_text", text: "Shipped multi-board support, reviewed PR #42…" },
      },
    },
  );

  if (openTasks.length > 0) {
    blocks.push({
      type: "input",
      block_id: "log_task_block",
      optional: true,
      label: { type: "plain_text", text: "Link Task (Optional)" },
      element: {
        type: "static_select",
        action_id: "log_task",
        placeholder: { type: "plain_text", text: "Choose a task to link" },
        options: openTasks.slice(0, 30).map((t) => ({
          text: {
            type: "plain_text",
            text: clipSlackText(
              t.projectName
                ? `[${t.projectName}] ${t.externalId} — ${t.title}`
                : `${t.externalId} — ${t.title}`,
              72,
            ),
          },
          value: t.id,
        })),
      },
    });
  }

  blocks.push({
    type: "input",
    block_id: "log_tomorrow_block",
    optional: true,
    label: { type: "plain_text", text: "Private Note for Tomorrow (Optional)" },
    element: {
      type: "plain_text_input",
      action_id: "log_tomorrow",
      placeholder: { type: "plain_text", text: "Follow up on staging deploy…" },
    },
  });

  return {
    type: "modal",
    callback_id: "modal_log_work",
    private_metadata: JSON.stringify({ channelId: defaults.channelId ?? null }),
    title: { type: "plain_text", text: "Log Work", emoji: true },
    submit: { type: "plain_text", text: "Save Worklog", emoji: true },
    close: { type: "plain_text", text: "Cancel", emoji: true },
    blocks,
  };
}

export function buildRequestApprovalModal(
  openTasks: Array<{ id: string; externalId: string; title: string }>,
  defaults?: { dateIso?: string; channelId?: string },
): SlackViewPayload {
  const blocks: SlackBlock[] = [
    {
      type: "input",
      block_id: "appr_kind_block",
      label: { type: "plain_text", text: "Approval Type" },
      element: {
        type: "static_select",
        action_id: "appr_kind",
        initial_option: {
          text: { type: "plain_text", text: "Task / PR Sign-Off" },
          value: "task_signoff",
        },
        options: [
          { text: { type: "plain_text", text: "Task / PR Sign-Off" }, value: "task_signoff" },
          {
            text: { type: "plain_text", text: "Leave / Time-Off Request" },
            value: "leave_request",
          },
          { text: { type: "plain_text", text: "General Approval" }, value: "custom" },
        ],
      },
    },
    {
      type: "input",
      block_id: "appr_approver_block",
      label: { type: "plain_text", text: "Approver (Teammate / Manager)" },
      element: {
        type: "users_select",
        action_id: "appr_approver",
        placeholder: { type: "plain_text", text: "Select who should approve" },
      },
    },
    {
      type: "input",
      block_id: "appr_title_block",
      label: { type: "plain_text", text: "Title" },
      element: {
        type: "plain_text_input",
        action_id: "appr_title",
        placeholder: {
          type: "plain_text",
          text: "e.g. Deploy v2.4 to prod / Half-day leave Friday",
        },
      },
    },
    {
      type: "input",
      block_id: "appr_summary_block",
      optional: true,
      label: { type: "plain_text", text: "Details / Context" },
      element: {
        type: "plain_text_input",
        action_id: "appr_summary",
        multiline: true,
        placeholder: {
          type: "plain_text",
          text: "Add context, links, or leave date/type details…",
        },
      },
    },
    {
      type: "input",
      block_id: "appr_leave_date_block",
      optional: true,
      label: { type: "plain_text", text: "Leave Date (Only for Leave Request)" },
      element: {
        type: "datepicker",
        action_id: "appr_leave_date",
        ...(defaults?.dateIso ? { initial_date: defaults.dateIso } : {}),
      },
    },
    {
      type: "input",
      block_id: "appr_leave_duration_block",
      optional: true,
      label: { type: "plain_text", text: "Leave Duration & Type (Only for Leave Request)" },
      element: {
        type: "static_select",
        action_id: "appr_leave_duration",
        placeholder: { type: "plain_text", text: "Optional: choose leave duration" },
        options: [
          { text: { type: "plain_text", text: "Full Day · Casual" }, value: "full:casual" },
          { text: { type: "plain_text", text: "Half Day · Casual" }, value: "half:casual" },
          { text: { type: "plain_text", text: "Full Day · Sick" }, value: "full:sick" },
          { text: { type: "plain_text", text: "Half Day · Sick" }, value: "half:sick" },
          { text: { type: "plain_text", text: "Full Day · Comp Off" }, value: "full:comp" },
        ],
      },
    },
  ];

  if (openTasks.length > 0) {
    blocks.push({
      type: "input",
      block_id: "appr_task_block",
      optional: true,
      label: { type: "plain_text", text: "Related Task (Optional)" },
      element: {
        type: "static_select",
        action_id: "appr_task",
        placeholder: { type: "plain_text", text: "Link a TrackerDo task" },
        options: openTasks.slice(0, 30).map((t) => ({
          text: { type: "plain_text", text: clipSlackText(`${t.externalId} — ${t.title}`, 72) },
          value: t.id,
        })),
      },
    });
  }

  return {
    type: "modal",
    callback_id: "modal_request_approval",
    private_metadata: JSON.stringify({ channelId: defaults?.channelId ?? null }),
    title: { type: "plain_text", text: "Request Approval", emoji: true },
    submit: { type: "plain_text", text: "Send Request", emoji: true },
    close: { type: "plain_text", text: "Cancel", emoji: true },
    blocks,
  };
}

export function buildDecisionReasonModal(
  approvalId: string,
  decision: "rejected" | "changes_requested",
): SlackViewPayload {
  const isReject = decision === "rejected";
  return {
    type: "modal",
    callback_id: "modal_approval_decision_reason",
    private_metadata: JSON.stringify({ approvalId, decision }),
    title: {
      type: "plain_text",
      text: isReject ? "Reject Approval" : "Request Changes",
      emoji: true,
    },
    submit: {
      type: "plain_text",
      text: isReject ? "Confirm Reject" : "Send Feedback",
      emoji: true,
    },
    close: { type: "plain_text", text: "Cancel", emoji: true },
    blocks: [
      {
        type: "input",
        block_id: "decision_note_block",
        optional: isReject,
        label: {
          type: "plain_text",
          text: isReject ? "Reason (Optional)" : "What changes are needed?",
        },
        element: {
          type: "plain_text_input",
          action_id: "decision_note",
          multiline: true,
          placeholder: { type: "plain_text", text: "Share context for the requester…" },
        },
      },
    ],
  };
}

export function buildEditDevinApprovalModal(
  approvalId: string,
  currentPrompt: string,
): SlackViewPayload {
  return {
    type: "modal",
    callback_id: "modal_edit_devin_approval",
    private_metadata: JSON.stringify({ approvalId }),
    title: { type: "plain_text", text: "Edit Devin Prompt", emoji: true },
    submit: { type: "plain_text", text: "Approve & Launch", emoji: true },
    close: { type: "plain_text", text: "Cancel", emoji: true },
    blocks: [
      {
        type: "input",
        block_id: "devin_prompt_block",
        label: { type: "plain_text", text: "Instructions for Devin AI" },
        element: {
          type: "plain_text_input",
          action_id: "devin_prompt",
          multiline: true,
          initial_value: clipSlackText(currentPrompt, 2800),
        },
      },
    ],
  };
}

export function buildTaskCreatedBlocks(task: {
  id: string;
  externalId: string;
  title: string;
  priority: string | null;
  status: string;
  dueDate: string | null;
  projectName?: string | null;
  webAppUrl?: string | null;
}): SlackBlock[] {
  const dot = PRIORITY_DOT[task.priority ?? "medium"] ?? "🔵";
  const metaParts = [
    task.projectName ? `Board: *${clipSlackText(task.projectName, 40)}*` : null,
    `Priority: *${task.priority ?? "medium"}*`,
    `Status: *${task.status}*`,
    task.dueDate ? `Due: *${task.dueDate}*` : null,
  ].filter(Boolean);

  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `✅ *Task Added:* ${dot} \`${task.externalId}\` — *${clipSlackText(task.title, 200)}*\n${metaParts.join("  ·  ")}`,
      },
    },
    {
      type: "actions",
      block_id: `task_created_${task.id}`,
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Mark In Progress", emoji: true },
          action_id: "task_quick_status",
          value: `in_progress:${task.id}`,
        },
        {
          type: "button",
          style: "primary",
          text: { type: "plain_text", text: "Mark Done", emoji: true },
          action_id: "task_quick_status",
          value: `done:${task.id}`,
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Fix with Devin", emoji: true },
          action_id: "task_quick_devin",
          value: task.id,
        },
      ],
    },
  ];
}

export function buildStandupPreviewBlocks(input: {
  dateIso: string;
  formattedMrkdwn: string;
  approvalId?: string | null;
  postToken?: string | null;
  targetChannel?: string | null;
  boardName?: string | null;
}): SlackBlock[] {
  const blocks: SlackBlock[] = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: clipSlackText(
          input.boardName
            ? `Standup Draft · ${input.boardName} · ${input.dateIso}`
            : `Standup Draft · ${input.dateIso}`,
          148,
        ),
        emoji: true,
      },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: clipSlackText(input.formattedMrkdwn, 2900),
      },
    },
  ];

  if (input.postToken) {
    blocks.push({
      type: "actions",
      block_id: `standup_direct_${input.postToken.slice(0, 12)}`,
      elements: [
        {
          type: "button",
          style: "primary",
          text: {
            type: "plain_text",
            text: clipSlackText(
              input.targetChannel ? `Post to ${input.targetChannel}` : "Post to Slack",
              70,
            ),
            emoji: true,
          },
          action_id: "standup_post_now",
          value: input.postToken,
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Dismiss", emoji: true },
          action_id: "standup_dismiss",
          value: input.postToken,
        },
      ],
    });
  } else if (input.approvalId) {
    blocks.push({
      type: "actions",
      block_id: `standup_preview_${input.approvalId}`,
      elements: [
        {
          type: "button",
          style: "primary",
          text: {
            type: "plain_text",
            text: clipSlackText(
              input.targetChannel ? `Approve & Post to ${input.targetChannel}` : "Approve & Post",
              70,
            ),
            emoji: true,
          },
          action_id: "approval_approve",
          value: input.approvalId,
        },
        {
          type: "button",
          style: "danger",
          text: { type: "plain_text", text: "Discard", emoji: true },
          action_id: "approval_reject",
          value: input.approvalId,
        },
      ],
    });
  }

  return blocks;
}

export function buildFocusSprintBlocks(input: {
  minutes: number;
  taskTitle?: string | null;
  taskId?: string | null;
}): SlackBlock[] {
  const hours = Math.round((input.minutes / 60) * 100) / 100;
  return [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `🎯 *Focus Sprint Started (${input.minutes}m)*${input.taskTitle ? `\nWorking on: *${clipSlackText(input.taskTitle, 140)}*` : ""}\nTap below when done to log *${hours}h* straight into today's TrackerDo worklog.`,
      },
    },
    {
      type: "actions",
      block_id: `focus_sprint_${Date.now()}`,
      elements: [
        {
          type: "button",
          style: "primary",
          text: { type: "plain_text", text: `✅ Complete & Log ${hours}h`, emoji: true },
          action_id: "focus_complete_log",
          value: JSON.stringify({
            minutes: input.minutes,
            taskId: input.taskId ?? null,
            taskTitle: input.taskTitle ?? null,
          }),
        },
      ],
    },
  ];
}

export function buildHelpBlocks(): SlackBlock[] {
  return [
    {
      type: "header",
      text: { type: "plain_text", text: "TrackerDo Slack Bot — Quick Commands", emoji: true },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: [
          "• `/trackerdo boards` — List your boards & `#board-slug` shortcuts",
          "• `/trackerdo add [#board] [title] [!high|!urgent] [due:YYYY-MM-DD]` — Add a task (leave empty for modal)",
          "• `/trackerdo log [#board] [2.5h note #energized]` — Log work hours & notes (leave empty for modal)",
          "• `/trackerdo update` — Fast daily snapshot (hours, streak, open tasks)",
          "• `/trackerdo standup [#board] [YYYY-MM-DD]` — Draft AI standup with clickable links & 1-click post",
          "• `/trackerdo autopost [#channel] [#board] [HH:mm] [weekdays|daily|weekly]` — Schedule automatic channel updates",
          "• `/trackerdo tasks [#board] [urgent|high]` — List open tasks with quick status actions",
          "• `/trackerdo done <task query>` — Mark a task completed",
          "• `/trackerdo devin [#board] <task query>` — Launch a Devin AI fix directly",
          "• `/trackerdo focus [25m|50m] [task]` — Start a focus sprint & log when finished",
          "• `/trackerdo tomorrow <note>` — Save a private carry-over note for tomorrow",
          "• `/trackerdo ask [#board] <question>` — Ask TrackerDo AI Brain (worklogs, tasks, MCPs)",
          "• `/trackerdo sync` — Trigger background sync for Jira, GitHub, Google Tasks & MCPs",
          "• `/trackerdo link <6-digit-code>` — Pair your Slack user if emails don't match",
        ].join("\n"),
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: "💡 *Tip:* Open the *TrackerDo App Home* tab to switch boards and manage tasks with zero commands, right-click `⋮` any message for shortcuts, or DM TrackerDo directly!",
        },
      ],
    },
  ];
}
