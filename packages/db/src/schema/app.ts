import { relations } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { organization, user } from "./auth.js";

export const worklogs = sqliteTable(
  "worklogs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").references(() => organization.id, {
      onDelete: "set null",
    }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    date: text("date").notNull(),
    contentJson: text("content_json").notNull().default("{}"),
    contentMarkdown: text("content_markdown").notNull().default(""),
    contentText: text("content_text").notNull().default(""),
    contentHash: text("content_hash").notNull().default(""),
    wordCount: integer("word_count").notNull().default(0),
    hoursLogged: real("hours_logged").notNull().default(0),
    mood: text("mood", { enum: ["energized", "good", "steady", "tired", "blocked"] })
      .notNull()
      .default("good"),
    leaveDuration: text("leave_duration", { enum: ["none", "half", "full"] })
      .notNull()
      .default("none"),
    leaveKind: text("leave_kind", { enum: ["casual", "sick", "comp"] })
      .notNull()
      .default("casual"),
    privateNextNote: text("private_next_note").notNull().default(""),
    visibility: text("visibility", { enum: ["private", "team"] })
      .notNull()
      .default("private"),
    indexedAt: integer("indexed_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("worklogs_user_project_date_unique_idx").on(
      table.userId,
      table.projectId,
      table.date,
    ),
    index("worklogs_user_date_idx").on(table.userId, table.date),
    index("worklogs_org_date_idx").on(table.organizationId, table.date),
    index("worklogs_date_idx").on(table.date),
  ],
);

export const projects = sqliteTable(
  "projects",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    kind: text("kind", { enum: ["office", "freelance", "hobby", "personal", "custom"] })
      .notNull()
      .default("personal"),
    icon: text("icon").notNull().default("layers"),
    color: text("color").notNull().default("#6346e8"),
    communicationProfile: text("communication_profile", {
      enum: ["office_standup", "client_update", "devlog", "async_handoff"],
    })
      .notNull()
      .default("office_standup"),
    aiBrief: text("ai_brief").notNull().default(""),
    columnLabelsJson: text("column_labels_json"),
    voiceAliasesJson: text("voice_aliases_json"),
    sortOrder: integer("sort_order").notNull().default(0),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    archivedAt: integer("archived_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("projects_user_slug_unique_idx").on(table.userId, table.slug),
    index("projects_user_sort_idx").on(table.userId, table.archivedAt, table.sortOrder),
  ],
);

export const integrations = sqliteTable(
  "integrations",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").references(() => organization.id, {
      onDelete: "set null",
    }),
    provider: text("provider", {
      enum: ["jira", "github", "gtasks", "mcp", "devin", "t3code", "slack", "spotify"],
    }).notNull(),
    displayName: text("display_name").notNull(),
    status: text("status", { enum: ["connected", "disconnected", "error"] })
      .notNull()
      .default("connected"),
    scope: text("scope", { enum: ["global", "project"] })
      .notNull()
      .default("global"),
    ownerProjectId: text("owner_project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    endpointUrl: text("endpoint_url"),
    toolName: text("tool_name"),
    encryptedCredentials: text("encrypted_credentials"),
    configJson: text("config_json"),
    lastSyncedAt: integer("last_synced_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("integrations_user_provider_name_idx").on(
      table.userId,
      table.provider,
      table.displayName,
    ),
    index("integrations_user_idx").on(table.userId),
  ],
);

export const projectIntegrations = sqliteTable(
  "project_integrations",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    integrationId: text("integration_id")
      .notNull()
      .references(() => integrations.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["source", "devin", "comms", "brain_mcp"] })
      .notNull()
      .default("source"),
    label: text("label").notNull().default(""),
    filterConfigJson: text("filter_config_json"),
    devinConfigJson: text("devin_config_json"),
    commsConfigJson: text("comms_config_json"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastSyncedAt: integer("last_synced_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("project_integrations_project_idx").on(table.projectId, table.role, table.enabled),
    index("project_integrations_integration_idx").on(table.integrationId),
  ],
);

export const externalTasks = sqliteTable(
  "external_tasks",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    integrationId: text("integration_id").references(() => integrations.id, {
      onDelete: "set null",
    }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    projectIntegrationId: text("project_integration_id").references(() => projectIntegrations.id, {
      onDelete: "set null",
    }),
    provider: text("provider", {
      enum: ["jira", "github", "gtasks", "mcp", "devin", "t3code", "slack", "spotify"],
    }).notNull(),
    externalId: text("external_id").notNull(),
    title: text("title").notNull(),
    status: text("status").notNull().default("open"),
    url: text("url"),
    description: text("description"),
    priority: text("priority", { enum: ["low", "medium", "high", "urgent"] }),
    dueDate: text("due_date"),
    mergedSourcesJson: text("merged_sources_json"),
    metadataJson: text("metadata_json"),
    mcpServerName: text("mcp_server_name"),
    archivedAt: integer("archived_at", { mode: "timestamp" }),
    syncedAt: integer("synced_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("external_tasks_user_provider_ext_idx").on(
      table.userId,
      table.provider,
      table.externalId,
    ),
    index("external_tasks_user_provider_idx").on(table.userId, table.provider),
    index("external_tasks_user_archived_idx").on(table.userId, table.archivedAt),
    index("external_tasks_user_project_idx").on(table.userId, table.projectId, table.archivedAt),
  ],
);

export const worklogTaskLinks = sqliteTable(
  "worklog_task_links",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    worklogId: text("worklog_id")
      .notNull()
      .references(() => worklogs.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => externalTasks.id, { onDelete: "cascade" }),
    hoursSpent: real("hours_spent").notNull().default(0),
    linkedAt: integer("linked_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("worklog_task_links_unique_idx").on(table.worklogId, table.taskId),
    index("worklog_task_links_worklog_idx").on(table.worklogId),
  ],
);

export const taskPrLinks = sqliteTable(
  "task_pr_links",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => externalTasks.id, { onDelete: "cascade" }),
    prTaskId: text("pr_task_id")
      .notNull()
      .references(() => externalTasks.id, { onDelete: "cascade" }),
    linkSource: text("link_source", { enum: ["manual", "auto", "url"] })
      .notNull()
      .default("manual"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("task_pr_links_unique_idx").on(table.taskId, table.prTaskId),
    index("task_pr_links_user_task_idx").on(table.userId, table.taskId),
    index("task_pr_links_pr_idx").on(table.prTaskId),
  ],
);

export const taskLinks = sqliteTable(
  "task_links",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sourceTaskId: text("source_task_id")
      .notNull()
      .references(() => externalTasks.id, { onDelete: "cascade" }),
    targetTaskId: text("target_task_id")
      .notNull()
      .references(() => externalTasks.id, { onDelete: "cascade" }),
    relation: text("relation", {
      enum: ["relates_to", "blocks", "blocked_by", "duplicates", "parent_of", "child_of"],
    })
      .notNull()
      .default("relates_to"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("task_links_pair_unique_idx").on(table.sourceTaskId, table.targetTaskId),
    index("task_links_user_source_idx").on(table.userId, table.sourceTaskId),
    index("task_links_user_target_idx").on(table.userId, table.targetTaskId),
  ],
);

export const taskComments = sqliteTable(
  "task_comments",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    taskId: text("task_id")
      .notNull()
      .references(() => externalTasks.id, { onDelete: "cascade" }),
    contentJson: text("content_json").notNull().default("{}"),
    contentMarkdown: text("content_markdown").notNull().default(""),
    contentText: text("content_text").notNull().default(""),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("task_comments_user_task_idx").on(table.userId, table.taskId, table.createdAt)],
);

export const managerNotes = sqliteTable(
  "manager_notes",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    subjectUserId: text("subject_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    worklogDate: text("worklog_date"),
    note: text("note").notNull(),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("manager_notes_org_subject_idx").on(table.organizationId, table.subjectUserId)],
);

export const surveys = sqliteTable(
  "surveys",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    question: text("question").notNull(),
    optionsJson: text("options_json").notNull(),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("surveys_org_idx").on(table.organizationId)],
);

export const surveyVotes = sqliteTable(
  "survey_votes",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    surveyId: text("survey_id")
      .notNull()
      .references(() => surveys.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    optionId: text("option_id").notNull(),
    votedAt: integer("voted_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("survey_votes_survey_user_unique_idx").on(table.surveyId, table.userId)],
);

export const teamFeedItems = sqliteTable(
  "team_feed_items",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    source: text("source", { enum: ["web", "slack", "teams"] })
      .notNull()
      .default("web"),
    summary: text("summary").notNull(),
    hoursLogged: real("hours_logged").notNull().default(0),
    mood: text("mood", { enum: ["energized", "good", "steady", "tired", "blocked"] })
      .notNull()
      .default("good"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("team_feed_org_created_idx").on(table.organizationId, table.createdAt)],
);

export const devinBots = sqliteTable(
  "devin_bots",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    integrationId: text("integration_id").references(() => integrations.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    kind: text("kind", {
      enum: ["holiday_bot", "outcome_bot", "ci_bot", "custom_bot"],
    })
      .notNull()
      .default("outcome_bot"),
    connectionMode: text("connection_mode", {
      enum: ["devin_v3_bot_api", "devin_v3_session", "slack_bridge", "webhook"],
    })
      .notNull()
      .default("devin_v3_session"),
    externalBotId: text("external_bot_id"),
    botSessionId: text("bot_session_id"),
    botUrl: text("bot_url"),
    outcomeGoal: text("outcome_goal").notNull().default(""),
    slackHandle: text("slack_handle"),
    slackChannelId: text("slack_channel_id"),
    webhookUrl: text("webhook_url"),
    defaultReposJson: text("default_repos_json"),
    routeTagsJson: text("route_tags_json"),
    autoIngestChildren: integer("auto_ingest_children", { mode: "boolean" })
      .notNull()
      .default(true),
    autoLinkTasks: integer("auto_link_tasks", { mode: "boolean" }).notNull().default(true),
    autoCreateUnmatchedTasks: integer("auto_create_unmatched_tasks", { mode: "boolean" })
      .notNull()
      .default(false),
    autoIncludeInStandup: integer("auto_include_in_standup", { mode: "boolean" })
      .notNull()
      .default(true),
    requireSlackApproval: integer("require_slack_approval", { mode: "boolean" })
      .notNull()
      .default(false),
    status: text("status", {
      enum: ["active", "idle", "needs_you", "paused", "error"],
    })
      .notNull()
      .default("active"),
    needsYouCount: integer("needs_you_count").notNull().default(0),
    activeChildrenCount: integer("active_children_count").notNull().default(0),
    lastMessage: text("last_message"),
    lastError: text("last_error"),
    lastSyncedAt: integer("last_synced_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("devin_bots_user_project_idx").on(table.userId, table.projectId, table.status),
    index("devin_bots_user_integration_idx").on(table.userId, table.integrationId),
    index("devin_bots_external_idx").on(table.userId, table.externalBotId),
    index("devin_bots_session_idx").on(table.userId, table.botSessionId),
  ],
);

export const devinSessions = sqliteTable(
  "devin_sessions",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    integrationId: text("integration_id").references(() => integrations.id, {
      onDelete: "set null",
    }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    botId: text("bot_id").references(() => devinBots.id, {
      onDelete: "set null",
    }),
    parentDevinSessionId: text("parent_devin_session_id"),
    isBotRoot: integer("is_bot_root", { mode: "boolean" }).notNull().default(false),
    needsAttention: integer("needs_attention", { mode: "boolean" }).notNull().default(false),
    attentionReason: text("attention_reason"),
    acuUsed: real("acu_used"),
    taskId: text("task_id").references(() => externalTasks.id, {
      onDelete: "set null",
    }),
    provider: text("provider", { enum: ["devin", "t3code"] })
      .notNull()
      .default("devin"),
    devinSessionId: text("devin_session_id").notNull(),
    title: text("title").notNull(),
    prompt: text("prompt").notNull(),
    status: text("status").notNull().default("working"),
    statusDetail: text("status_detail"),
    url: text("url"),
    reposJson: text("repos_json"),
    pullRequestsJson: text("pull_requests_json"),
    metadataJson: text("metadata_json"),
    lastMessage: text("last_message"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("devin_sessions_user_task_idx").on(table.userId, table.taskId, table.createdAt),
    index("devin_sessions_user_created_idx").on(table.userId, table.createdAt),
    index("devin_sessions_user_project_idx").on(table.userId, table.projectId, table.createdAt),
    index("devin_sessions_user_bot_idx").on(table.userId, table.botId, table.updatedAt),
    index("devin_sessions_parent_idx").on(table.userId, table.parentDevinSessionId),
    index("devin_sessions_user_provider_idx").on(table.userId, table.provider, table.createdAt),
  ],
);

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: ["briefing", "reminder", "devin", "slack", "agent", "system", "approval"],
    })
      .notNull()
      .default("reminder"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    actionUrl: text("action_url"),
    relatedTaskId: text("related_task_id").references(() => externalTasks.id, {
      onDelete: "set null",
    }),
    metadataJson: text("metadata_json"),
    isRead: integer("is_read", { mode: "boolean" }).notNull().default(false),
    readAt: integer("read_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("notifications_user_read_idx").on(table.userId, table.isRead, table.createdAt),
    index("notifications_user_created_idx").on(table.userId, table.createdAt),
  ],
);

export const agentSchedules = sqliteTable(
  "agent_schedules",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    prompt: text("prompt").notNull(),
    cadence: text("cadence", { enum: ["daily", "weekdays", "weekly", "hourly"] })
      .notNull()
      .default("daily"),
    runTime: text("run_time").notNull().default("09:00"),
    dayOfWeek: integer("day_of_week"),
    timezone: text("timezone").notNull().default("UTC"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    allowInAppNotify: integer("allow_in_app_notify", { mode: "boolean" }).notNull().default(true),
    allowSlackReminder: integer("allow_slack_reminder", { mode: "boolean" })
      .notNull()
      .default(false),
    allowDevinFix: integer("allow_devin_fix", { mode: "boolean" }).notNull().default(false),
    targetDevinBotId: text("target_devin_bot_id").references(() => devinBots.id, {
      onDelete: "set null",
    }),
    allowCreateTask: integer("allow_create_task", { mode: "boolean" }).notNull().default(false),
    requireSlackApproval: integer("require_slack_approval", { mode: "boolean" })
      .notNull()
      .default(false),
    slackTarget: text("slack_target"),
    lastRunAt: integer("last_run_at", { mode: "timestamp" }),
    nextRunAt: integer("next_run_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("agent_schedules_user_enabled_idx").on(table.userId, table.enabled),
    index("agent_schedules_due_idx").on(table.enabled, table.nextRunAt),
    index("agent_schedules_user_project_idx").on(table.userId, table.projectId, table.enabled),
  ],
);

export const agentRuns = sqliteTable(
  "agent_runs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    scheduleId: text("schedule_id").references(() => agentSchedules.id, {
      onDelete: "set null",
    }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    trigger: text("trigger", { enum: ["scheduled", "manual"] })
      .notNull()
      .default("manual"),
    status: text("status", { enum: ["running", "completed", "failed"] })
      .notNull()
      .default("completed"),
    summary: text("summary").notNull().default(""),
    actionsJson: text("actions_json").notNull().default("[]"),
    provider: text("provider").notNull().default("local-fts5"),
    model: text("model").notNull().default("deterministic-agent"),
    error: text("error"),
    startedAt: integer("started_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    finishedAt: integer("finished_at", { mode: "timestamp" }),
  },
  (table) => [
    index("agent_runs_user_started_idx").on(table.userId, table.startedAt),
    index("agent_runs_schedule_started_idx").on(table.scheduleId, table.startedAt),
  ],
);

export const backgroundJobs = sqliteTable(
  "background_jobs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: [
        "task_sync",
        "github_sync",
        "meeting_import",
        "worklog_index",
        "devin_sync",
        "devin_bot_sync",
        "agent_run",
        "export",
      ],
    }).notNull(),
    title: text("title").notNull(),
    sourceProvider: text("source_provider"),
    integrationId: text("integration_id").references(() => integrations.id, {
      onDelete: "set null",
    }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    externalRunId: text("external_run_id"),
    status: text("status", {
      enum: ["queued", "running", "waiting", "completed", "failed", "cancelled"],
    })
      .notNull()
      .default("queued"),
    stage: text("stage"),
    progressCurrent: integer("progress_current"),
    progressTotal: integer("progress_total"),
    resultSummary: text("result_summary"),
    error: text("error"),
    actionUrl: text("action_url"),
    metadataJson: text("metadata_json"),
    startedAt: integer("started_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    finishedAt: integer("finished_at", { mode: "timestamp" }),
  },
  (table) => [
    index("background_jobs_user_started_idx").on(table.userId, table.startedAt),
    index("background_jobs_user_status_idx").on(table.userId, table.status, table.updatedAt),
    index("background_jobs_external_run_idx").on(table.externalRunId),
  ],
);

export const slackUserLinks = sqliteTable(
  "slack_user_links",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    integrationId: text("integration_id").references(() => integrations.id, {
      onDelete: "set null",
    }),
    slackTeamId: text("slack_team_id").notNull(),
    slackUserId: text("slack_user_id").notNull(),
    slackEmail: text("slack_email"),
    slackDisplayName: text("slack_display_name"),
    dmChannelId: text("dm_channel_id"),
    prefsJson: text("prefs_json").notNull().default("{}"),
    linkedAt: integer("linked_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    lastActiveAt: integer("last_active_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    uniqueIndex("slack_user_links_team_user_unique_idx").on(table.slackTeamId, table.slackUserId),
    index("slack_user_links_user_idx").on(table.userId),
  ],
);

export const approvalRequests = sqliteTable(
  "approval_requests",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    requesterUserId: text("requester_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    approverUserId: text("approver_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    approverSlackUserId: text("approver_slack_user_id"),
    organizationId: text("organization_id").references(() => organization.id, {
      onDelete: "set null",
    }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    kind: text("kind", {
      enum: [
        "devin_launch",
        "devin_bot_action",
        "standup_post",
        "agent_action",
        "task_batch",
        "leave_request",
        "task_signoff",
        "custom",
      ],
    }).notNull(),
    status: text("status", {
      enum: ["pending", "approved", "rejected", "changes_requested", "expired", "cancelled"],
    })
      .notNull()
      .default("pending"),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    payloadJson: text("payload_json").notNull().default("{}"),
    decisionNote: text("decision_note"),
    decidedByUserId: text("decided_by_user_id"),
    decidedBySlackUserId: text("decided_by_slack_user_id"),
    decidedAt: integer("decided_at", { mode: "timestamp" }),
    expiresAt: integer("expires_at", { mode: "timestamp" }),
    slackTeamId: text("slack_team_id"),
    slackChannelId: text("slack_channel_id"),
    slackMessageTs: text("slack_message_ts"),
    relatedTaskId: text("related_task_id").references(() => externalTasks.id, {
      onDelete: "set null",
    }),
    executionResultJson: text("execution_result_json"),
    reminderSentAt: integer("reminder_sent_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("approval_requests_requester_status_idx").on(
      table.requesterUserId,
      table.status,
      table.createdAt,
    ),
    index("approval_requests_approver_status_idx").on(
      table.approverUserId,
      table.status,
      table.createdAt,
    ),
    index("approval_requests_status_expires_idx").on(table.status, table.expiresAt),
    index("approval_requests_project_status_idx").on(
      table.projectId,
      table.status,
      table.createdAt,
    ),
  ],
);

export const slackAutoUpdates = sqliteTable(
  "slack_auto_updates",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: text("project_id").references(() => projects.id, {
      onDelete: "set null",
    }),
    integrationId: text("integration_id").references(() => integrations.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    targetChannel: text("target_channel").notNull(),
    communicationProfile: text("communication_profile", {
      enum: ["office_standup", "client_update", "devlog", "async_handoff"],
    })
      .notNull()
      .default("office_standup"),
    format: text("format", { enum: ["standup", "eod_summary", "weekly_digest"] })
      .notNull()
      .default("standup"),
    cadence: text("cadence", { enum: ["daily", "weekdays", "weekly"] })
      .notNull()
      .default("weekdays"),
    runTime: text("run_time").notNull().default("09:30"),
    dayOfWeek: integer("day_of_week"),
    timezone: text("timezone").notNull().default("UTC"),
    requireApproval: integer("require_approval", { mode: "boolean" }).notNull().default(false),
    skipIfEmpty: integer("skip_if_empty", { mode: "boolean" }).notNull().default(true),
    onLeaveBehavior: text("on_leave_behavior", { enum: ["skip", "post_ooo"] })
      .notNull()
      .default("skip"),
    alsoPostTeamFeed: integer("also_post_team_feed", { mode: "boolean" }).notNull().default(false),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastRunAt: integer("last_run_at", { mode: "timestamp" }),
    nextRunAt: integer("next_run_at", { mode: "timestamp" }),
    lastStatus: text("last_status"),
    lastError: text("last_error"),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("slack_auto_updates_user_enabled_idx").on(table.userId, table.enabled),
    index("slack_auto_updates_due_idx").on(table.enabled, table.nextRunAt),
  ],
);

export const mcpOauthRefreshTokens = sqliteTable(
  "mcp_oauth_refresh_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    scope: text("scope").notNull(),
    resource: text("resource"),
    issuedAt: text("issued_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [
    index("mcp_oauth_refresh_tokens_user_idx").on(table.userId),
    index("mcp_oauth_refresh_tokens_expires_idx").on(table.expiresAt),
  ],
);

export const mcpOauthUsedCodes = sqliteTable(
  "mcp_oauth_used_codes",
  {
    jti: text("jti").primaryKey(),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [index("mcp_oauth_used_codes_expires_idx").on(table.expiresAt)],
);

export const billingAccounts = sqliteTable(
  "billing_accounts",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    polarCustomerId: text("polar_customer_id"),
    polarSubscriptionId: text("polar_subscription_id"),
    polarProductId: text("polar_product_id"),
    plan: text("plan", { enum: ["trial", "pro", "free"] })
      .notNull()
      .default("trial"),
    billingInterval: text("billing_interval", { enum: ["month", "year"] }),
    status: text("status", {
      enum: ["trialing", "active", "canceled", "past_due", "revoked", "incomplete", "none"],
    })
      .notNull()
      .default("trialing"),
    cancelAtPeriodEnd: integer("cancel_at_period_end", { mode: "boolean" })
      .notNull()
      .default(false),
    currentPeriodStart: integer("current_period_start", { mode: "timestamp" }),
    currentPeriodEnd: integer("current_period_end", { mode: "timestamp" }),
    lastOrderId: text("last_order_id"),
    lastOrderAmountCents: integer("last_order_amount_cents"),
    lastOrderCurrency: text("last_order_currency"),
    lastSyncedAt: integer("last_synced_at", { mode: "timestamp" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [
    index("billing_accounts_polar_customer_idx").on(table.polarCustomerId),
    index("billing_accounts_polar_subscription_idx").on(table.polarSubscriptionId),
  ],
);

export const polarWebhookEvents = sqliteTable(
  "polar_webhook_events",
  {
    webhookId: text("webhook_id").primaryKey(),
    eventType: text("event_type").notNull(),
    payloadSummary: text("payload_summary"),
    processedAt: integer("processed_at", { mode: "timestamp" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("polar_webhook_events_processed_idx").on(table.processedAt)],
);

export const worklogsRelations = relations(worklogs, ({ one, many }) => ({
  user: one(user, { fields: [worklogs.userId], references: [user.id] }),
  organization: one(organization, {
    fields: [worklogs.organizationId],
    references: [organization.id],
  }),
  taskLinks: many(worklogTaskLinks),
}));

export const worklogTaskLinksRelations = relations(worklogTaskLinks, ({ one }) => ({
  worklog: one(worklogs, { fields: [worklogTaskLinks.worklogId], references: [worklogs.id] }),
  task: one(externalTasks, { fields: [worklogTaskLinks.taskId], references: [externalTasks.id] }),
}));

export type WorklogRow = typeof worklogs.$inferSelect;
export type NewWorklogRow = typeof worklogs.$inferInsert;
export type ProjectRow = typeof projects.$inferSelect;
export type NewProjectRow = typeof projects.$inferInsert;
export type ProjectIntegrationRow = typeof projectIntegrations.$inferSelect;
export type NewProjectIntegrationRow = typeof projectIntegrations.$inferInsert;
export type IntegrationRow = typeof integrations.$inferSelect;
export type NewIntegrationRow = typeof integrations.$inferInsert;
export type ExternalTaskRow = typeof externalTasks.$inferSelect;
export type NewExternalTaskRow = typeof externalTasks.$inferInsert;
export type WorklogTaskLinkRow = typeof worklogTaskLinks.$inferSelect;
export type TaskPrLinkRow = typeof taskPrLinks.$inferSelect;
export type TaskLinkRow = typeof taskLinks.$inferSelect;
export type TaskCommentRow = typeof taskComments.$inferSelect;
export type ManagerNoteRow = typeof managerNotes.$inferSelect;
export type SurveyRow = typeof surveys.$inferSelect;
export type TeamFeedItemRow = typeof teamFeedItems.$inferSelect;
export type DevinBotRow = typeof devinBots.$inferSelect;
export type NewDevinBotRow = typeof devinBots.$inferInsert;
export type DevinSessionRow = typeof devinSessions.$inferSelect;
export type NotificationRow = typeof notifications.$inferSelect;
export type AgentScheduleRow = typeof agentSchedules.$inferSelect;
export type AgentRunRow = typeof agentRuns.$inferSelect;
export type BackgroundJobRow = typeof backgroundJobs.$inferSelect;
export type SlackUserLinkRow = typeof slackUserLinks.$inferSelect;
export type ApprovalRequestRow = typeof approvalRequests.$inferSelect;
export type SlackAutoUpdateRow = typeof slackAutoUpdates.$inferSelect;
export type BillingAccountRow = typeof billingAccounts.$inferSelect;
export type NewBillingAccountRow = typeof billingAccounts.$inferInsert;
export type PolarWebhookEventRow = typeof polarWebhookEvents.$inferSelect;
