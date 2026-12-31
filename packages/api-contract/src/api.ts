import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api";
import { SessionAuth } from "./auth.js";
import {
  BadRequestError,
  ForbiddenError,
  InternalServerError,
  NotFoundError,
  TooManyRequestsError,
} from "./errors.js";
import {
  AddTeamMemberInput,
  AgentRunItem,
  AgentScheduleItem,
  AiConfigView,
  AlexaPairCodeResult,
  AlexaPrefs,
  AlexaSimulateInput,
  AlexaSimulateResult,
  AlexaStatusResult,
  AlexaUpdatePrefsInput,
  AppNotification,
  ApprovalListResult,
  ApprovalRequestItem,
  AskBrainInput,
  AssignTasksToProjectInput,
  BackgroundJobItem,
  BillingStatusResult,
  BillingUrlResult,
  BrainAnswer,
  BrainThread,
  CalendarDaySummary,
  ClearBackgroundJobsInput,
  ClearBackgroundJobsResult,
  ConnectProviderInput,
  CreateAgentScheduleInput,
  CreateApprovalRequestInput,
  CreateBillingCheckoutInput,
  CreateDevinAutomationInput,
  CreateDevinBotInput,
  CreateDevinPlaybookInput,
  CreateDevinSessionInput,
  CreateManagerNoteInput,
  CreateMcpServerInput,
  CreateNotificationInput,
  CreatePersonalTaskInput,
  CreateProjectInput,
  CreateSlackAutoUpdateInput,
  CreateSurveyInput,
  CreateTaskCommentInput,
  CreateTeamWorkspaceInput,
  DateIso,
  DecideApprovalInput,
  DelegateTaskToDevinBotInput,
  DelegateTaskToDevinBotResult,
  DevinAutomationItem,
  DevinAutomationListResult,
  DevinBotDetail,
  DevinBotDiscoverResult,
  DevinBotFeed,
  DevinBotItem,
  DevinPlaybookItem,
  DevinPlaybookListResult,
  DevinRepositoriesResult,
  DevinSessionFeed,
  DevinSessionItem,
  DismissBackgroundJobResult,
  DuplicateProjectBindingInput,
  ExternalTask,
  FetchDevinScreenshotsResult,
  GitHubPrSummary,
  GitHubReposResult,
  ImportMeetingTasksInput,
  ImportMeetingTasksResult,
  IntegrationConnection,
  IntegrationProvider,
  IntegrationProvidersMeta,
  IntegrationResourcesResult,
  IntegrationScope,
  LinkDevinSessionWorklogInput,
  LinkDevinSessionWorklogResult,
  LinkedTask,
  LinkedTaskRelation,
  LinkPrToTaskInput,
  LinkRelatedTaskInput,
  LinkTaskInput,
  LiveActivitySummary,
  ManagerNote,
  MatchCandidate,
  MatchTasksInput,
  McpToolInfo,
  MergeTasksInput,
  MergeTasksResult,
  NotificationListResult,
  ProjectDetail,
  ProjectHoursBreakdownItem,
  ProjectIntegrationBinding,
  ProjectSummary,
  ProjectUpdateDraftInput,
  ProjectUpdateDraftResult,
  PruneGitHubPrsResult,
  RunAdHocAgentInput,
  RunSlackAutoUpdateResult,
  SearchHit,
  SendDevinBotMessageInput,
  SendDevinBotMessageResult,
  SendDevinMessageInput,
  SendSlackReminderInput,
  SendSlackReminderResult,
  ShareTeamUpdateInput,
  SimilarTaskPairSuggestion,
  SimilarTaskSuggestion,
  SlackAutoUpdateItem,
  SlackBotPairCodeResult,
  SlackBotPrefs,
  SlackBotSimulateInput,
  SlackBotSimulateResult,
  SlackBotStatusResult,
  SlackBotUpdatePrefsInput,
  SlackTargetsResult,
  SpotifyControlInput,
  SpotifyInsightsResult,
  SpotifyLogSessionInput,
  SpotifyLogSessionResult,
  SpotifyStateResult,
  SpotifyTeamVibesResult,
  SpotifyUpdatePrefsInput,
  SpotifyUserPrefs,
  StandupDraftResult,
  StartMcpOAuthInput,
  StartMcpOAuthResult,
  SurveyItem,
  SyncBillingInput,
  SyncDevinBotResult,
  SyncDevinOrgSessionsResult,
  SyncGitHubInput,
  SyncGitHubResult,
  SyncWorkflowStatus,
  T3CodeWorkspaceResult,
  TaskComment,
  TeamFeedEntry,
  TeamMemberInfo,
  TeamWorkspaceInfo,
  UpdateAgentScheduleInput,
  UpdateAiConfigInput,
  UpdateDevinAutomationInput,
  UpdateDevinBotInput,
  UpdateLeaveInput,
  UpdateProjectBindingInput,
  UpdateProjectInput,
  UpdateSlackAutoUpdateInput,
  UpdateTaskInput,
  UpdateTaskStatusInput,
  UpdateTeamPlaylistInput,
  UpdateUserTimePreferencesInput,
  UpsertProjectBindingInput,
  UpsertWorklogInput,
  UserTimePreferences,
  WorklogEntry,
  WorklogStats,
  WorklogSummary,
} from "./schemas.js";

export class SystemGroup extends HttpApiGroup.make("system")
  .add(
    HttpApiEndpoint.get("health", "/health", {
      success: Schema.Struct({
        ok: Schema.Boolean,
        service: Schema.String,
        timestamp: Schema.String,
      }),
    }),
    HttpApiEndpoint.get("authProviders", "/auth-providers", {
      success: Schema.Struct({
        google: Schema.Boolean,
        github: Schema.Boolean,
        email: Schema.Boolean,
        emailVerificationRequired: Schema.Boolean,
        turnstileSiteKey: Schema.NullOr(Schema.String),
      }),
    }),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "System",
      description: "Health & operational endpoints",
    }),
  ) {}

export class WorklogGroup extends HttpApiGroup.make("worklogs")
  .add(
    HttpApiEndpoint.get("list", "/", {
      query: {
        month: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
      },
      success: Schema.Array(WorklogSummary),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("stats", "/stats", {
      query: {
        month: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
      },
      success: WorklogStats,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("listByDate", "/:date/all", {
      params: {
        date: DateIso,
      },
      success: Schema.Array(WorklogEntry),
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("getByDate", "/:date", {
      params: {
        date: DateIso,
      },
      query: {
        projectId: Schema.optional(Schema.String),
      },
      success: WorklogEntry,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("upsertByDate", "/:date", {
      params: {
        date: DateIso,
      },
      payload: UpsertWorklogInput,
      success: WorklogEntry,
      error: [BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/worklogs")
  .annotateMerge(
    OpenApi.annotations({
      title: "Worklogs",
      description: "Daily worklog CRUD, check-in metadata, and monthly progress stats",
    }),
  ) {}

export class CalendarGroup extends HttpApiGroup.make("calendar")
  .add(
    HttpApiEndpoint.get("month", "/:month", {
      params: {
        month: Schema.String,
      },
      query: {
        projectId: Schema.optional(Schema.String),
      },
      success: Schema.Array(CalendarDaySummary),
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("setLeave", "/:date/leave", {
      params: {
        date: DateIso,
      },
      payload: UpdateLeaveInput,
      success: CalendarDaySummary,
      error: [BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/calendar") {}

export class TaskGroup extends HttpApiGroup.make("tasks")
  .add(
    HttpApiEndpoint.get("list", "/", {
      query: {
        provider: Schema.optional(IntegrationProvider),
        archived: Schema.optional(Schema.Literals(["exclude", "only", "all"])),
        projectId: Schema.optional(Schema.String),
      },
      success: Schema.Array(ExternalTask),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("create", "/", {
      payload: CreatePersonalTaskInput,
      success: ExternalTask,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("update", "/:taskId", {
      params: {
        taskId: Schema.String,
      },
      payload: UpdateTaskInput,
      success: ExternalTask,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("updateStatus", "/:taskId/status", {
      params: {
        taskId: Schema.String,
      },
      payload: UpdateTaskStatusInput,
      success: ExternalTask,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.delete("remove", "/:taskId", {
      params: {
        taskId: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("linkTask", "/:taskId/links", {
      params: {
        taskId: Schema.String,
      },
      payload: LinkRelatedTaskInput,
      success: LinkedTaskRelation,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.delete("unlinkTask", "/:taskId/links/:relatedTaskId", {
      params: {
        taskId: Schema.String,
        relatedTaskId: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("merge", "/:taskId/merge", {
      params: {
        taskId: Schema.String,
      },
      payload: MergeTasksInput,
      success: MergeTasksResult,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("similarPairs", "/similar-pairs", {
      query: {
        limit: Schema.optional(Schema.String),
      },
      success: Schema.Array(SimilarTaskPairSuggestion),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("similarForTask", "/:taskId/similar", {
      params: {
        taskId: Schema.String,
      },
      query: {
        limit: Schema.optional(Schema.String),
      },
      success: Schema.Array(SimilarTaskSuggestion),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.get("listComments", "/:taskId/comments", {
      params: {
        taskId: Schema.String,
      },
      success: Schema.Array(TaskComment),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("addComment", "/:taskId/comments", {
      params: {
        taskId: Schema.String,
      },
      payload: CreateTaskCommentInput,
      success: TaskComment,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.delete("deleteComment", "/:taskId/comments/:commentId", {
      params: {
        taskId: Schema.String,
        commentId: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("match", "/match", {
      payload: MatchTasksInput,
      success: Schema.Array(MatchCandidate),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("linkToWorklog", "/worklogs/:date/links", {
      params: {
        date: DateIso,
      },
      payload: LinkTaskInput,
      success: LinkedTask,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.delete("unlinkFromWorklog", "/worklogs/:date/links/:taskId", {
      params: {
        date: DateIso,
        taskId: Schema.String,
      },
      query: {
        projectId: Schema.optional(Schema.String),
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("linkPrToTask", "/:taskId/prs", {
      params: {
        taskId: Schema.String,
      },
      payload: LinkPrToTaskInput,
      success: GitHubPrSummary,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.delete("unlinkPrFromTask", "/:taskId/prs/:prTaskId", {
      params: {
        taskId: Schema.String,
        prTaskId: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/tasks") {}

export class IntegrationGroup extends HttpApiGroup.make("integrations")
  .add(
    HttpApiEndpoint.get("list", "/", {
      success: Schema.Array(IntegrationConnection),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("providers", "/providers", {
      success: IntegrationProvidersMeta,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("connectProvider", "/connect", {
      payload: ConnectProviderInput,
      success: IntegrationConnection,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("createMcp", "/mcp", {
      payload: CreateMcpServerInput,
      success: IntegrationConnection,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("startMcpOAuth", "/mcp/oauth/start", {
      payload: StartMcpOAuthInput,
      success: StartMcpOAuthResult,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("discoverMcpTools", "/:id/discover", {
      params: {
        id: Schema.String,
      },
      success: Schema.Struct({
        tools: Schema.Array(McpToolInfo),
        selectedTool: Schema.NullOr(Schema.String),
      }),
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("planMcpSync", "/:id/plan-sync", {
      params: {
        id: Schema.String,
      },
      success: IntegrationConnection,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("updateTool", "/:id/tool", {
      params: {
        id: Schema.String,
      },
      payload: Schema.Struct({
        toolName: Schema.String,
      }),
      success: IntegrationConnection,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("setBrainSearch", "/:id/brain-search", {
      params: {
        id: Schema.String,
      },
      payload: Schema.Struct({
        enabled: Schema.Boolean,
      }),
      success: IntegrationConnection,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("importMeetingTasks", "/:id/import-meetings", {
      params: {
        id: Schema.String,
      },
      payload: ImportMeetingTasksInput,
      success: ImportMeetingTasksResult,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("listGitHubRepos", "/:id/github-repos", {
      params: {
        id: Schema.String,
      },
      success: GitHubReposResult,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("listResources", "/:id/resources", {
      params: {
        id: Schema.String,
      },
      success: IntegrationResourcesResult,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("updateScope", "/:id/scope", {
      params: {
        id: Schema.String,
      },
      payload: Schema.Struct({
        scope: IntegrationScope,
        ownerProjectId: Schema.optional(Schema.NullOr(Schema.String)),
      }),
      success: IntegrationConnection,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("syncGitHub", "/:id/sync-github", {
      params: {
        id: Schema.String,
      },
      payload: SyncGitHubInput,
      success: SyncGitHubResult,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("pruneGitHubPrs", "/:id/prune-github-prs", {
      params: {
        id: Schema.String,
      },
      success: PruneGitHubPrsResult,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: {
        id: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("triggerSync", "/sync", {
      payload: Schema.Struct({
        provider: Schema.optional(IntegrationProvider),
        integrationId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        bindingId: Schema.optional(Schema.String),
        fullSync: Schema.optional(Schema.Boolean),
      }),
      success: Schema.Struct({
        queued: Schema.Boolean,
        workflowId: Schema.String,
      }),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("syncStatus", "/sync/:workflowId", {
      params: {
        workflowId: Schema.String,
      },
      success: SyncWorkflowStatus,
      error: [NotFoundError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/integrations") {}

export class SearchGroup extends HttpApiGroup.make("search")
  .add(
    HttpApiEndpoint.get("query", "/", {
      query: {
        q: Schema.String,
        limit: Schema.optional(Schema.String),
      },
      success: Schema.Array(SearchHit),
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("ask", "/ask", {
      payload: AskBrainInput,
      success: BrainAnswer,
      error: [BadRequestError, TooManyRequestsError, InternalServerError],
    }),
    HttpApiEndpoint.get("listHistory", "/history", {
      query: {
        projectId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.String),
      },
      success: Schema.Array(BrainThread),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.delete("deleteHistoryThread", "/history/:threadId", {
      params: { threadId: Schema.String },
      success: Schema.Struct({
        deleted: Schema.Boolean,
        id: Schema.String,
      }),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.delete("clearHistory", "/history", {
      query: {
        projectId: Schema.optional(Schema.String),
      },
      success: Schema.Struct({
        cleared: Schema.Number,
      }),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("aiConfig", "/ai-config", {
      success: AiConfigView,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.put("updateAiConfig", "/ai-config", {
      payload: UpdateAiConfigInput,
      success: AiConfigView,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("getStandup", "/standup", {
      query: {
        date: Schema.optional(DateIso),
        projectId: Schema.optional(Schema.String),
      },
      success: Schema.NullOr(StandupDraftResult),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("draftStandup", "/standup", {
      payload: Schema.Struct({
        date: Schema.optional(DateIso),
        projectId: Schema.optional(Schema.NullOr(Schema.String)),
      }),
      success: StandupDraftResult,
      error: [TooManyRequestsError, InternalServerError],
    }),
    HttpApiEndpoint.put("saveStandup", "/standup", {
      payload: Schema.Struct({
        date: DateIso,
        standup: Schema.String,
        projectId: Schema.optional(Schema.NullOr(Schema.String)),
      }),
      success: StandupDraftResult,
      error: [BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/search") {}

export class ExportGroup extends HttpApiGroup.make("exports")
  .add(
    HttpApiEndpoint.get("download", "/", {
      query: {
        format: Schema.Literals(["csv", "xlsx"]),
        from: Schema.optional(DateIso),
        to: Schema.optional(DateIso),
        projectId: Schema.optional(Schema.String),
      },
      success: Schema.String.pipe(
        HttpApiSchema.asText({
          contentType: "text/csv; charset=utf-8",
        }),
      ),
      error: [BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/exports") {}

export class TeamGroup extends HttpApiGroup.make("team")
  .add(
    HttpApiEndpoint.get("workspace", "/workspace", {
      success: TeamWorkspaceInfo,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("createWorkspace", "/workspace", {
      payload: CreateTeamWorkspaceInput,
      success: TeamWorkspaceInfo,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("addMember", "/members", {
      payload: AddTeamMemberInput,
      success: TeamMemberInfo,
      error: [BadRequestError, ForbiddenError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.get("feed", "/feed", {
      success: Schema.Array(TeamFeedEntry),
      error: [ForbiddenError, InternalServerError],
    }),
    HttpApiEndpoint.post("postFeed", "/feed", {
      payload: ShareTeamUpdateInput,
      success: TeamFeedEntry,
      error: [BadRequestError, ForbiddenError, InternalServerError],
    }),
    HttpApiEndpoint.get("surveys", "/surveys", {
      success: Schema.Array(SurveyItem),
      error: [ForbiddenError, InternalServerError],
    }),
    HttpApiEndpoint.post("createSurvey", "/surveys", {
      payload: CreateSurveyInput,
      success: SurveyItem,
      error: [BadRequestError, ForbiddenError, InternalServerError],
    }),
    HttpApiEndpoint.post("voteSurvey", "/surveys/:id/vote", {
      params: {
        id: Schema.String,
      },
      payload: Schema.Struct({
        optionId: Schema.String,
      }),
      success: SurveyItem,
      error: [NotFoundError, ForbiddenError, InternalServerError],
    }),
    HttpApiEndpoint.get("listManagerNotes", "/manager-notes", {
      success: Schema.Array(ManagerNote),
      error: [ForbiddenError, InternalServerError],
    }),
    HttpApiEndpoint.post("createManagerNote", "/manager-notes", {
      payload: CreateManagerNoteInput,
      success: ManagerNote,
      error: [ForbiddenError, BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/team") {}

export class DevinGroup extends HttpApiGroup.make("devin")
  .add(
    HttpApiEndpoint.get("listSessions", "/sessions", {
      query: {
        taskId: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
        provider: Schema.optional(Schema.String),
      },
      success: Schema.Array(DevinSessionItem),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("createSession", "/sessions", {
      payload: CreateDevinSessionInput,
      success: DevinSessionItem,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("refreshSession", "/sessions/:id/refresh", {
      params: {
        id: Schema.String,
      },
      success: DevinSessionItem,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.get("getFeed", "/sessions/:id/feed", {
      params: {
        id: Schema.String,
      },
      success: DevinSessionFeed,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("sendMessage", "/sessions/:id/message", {
      params: {
        id: Schema.String,
      },
      payload: SendDevinMessageInput,
      success: DevinSessionItem,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("closeSession", "/sessions/:id/close", {
      params: {
        id: Schema.String,
      },
      success: DevinSessionItem,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("fetchScreenshots", "/sessions/:id/fetch-screenshots", {
      params: {
        id: Schema.String,
      },
      success: FetchDevinScreenshotsResult,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("linkToWorklog", "/sessions/:id/worklog", {
      params: {
        id: Schema.String,
      },
      payload: LinkDevinSessionWorklogInput,
      success: LinkDevinSessionWorklogResult,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.delete("unlinkFromWorklog", "/sessions/:id/worklog/:date", {
      params: {
        id: Schema.String,
        date: DateIso,
      },
      query: {
        projectId: Schema.optional(Schema.String),
      },
      success: LinkDevinSessionWorklogResult,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("syncOrgSessions", "/sessions/sync-org", {
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
      },
      success: SyncDevinOrgSessionsResult,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("listPlaybooks", "/playbooks", {
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
      },
      success: DevinPlaybookListResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("listRepositories", "/repositories", {
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
        refresh: Schema.optional(Schema.String),
        unfiltered: Schema.optional(Schema.String),
      },
      success: DevinRepositoriesResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("getT3CodeWorkspace", "/t3code/workspace", {
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
        environmentId: Schema.optional(Schema.String),
        refresh: Schema.optional(Schema.String),
      },
      success: T3CodeWorkspaceResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("createPlaybook", "/playbooks", {
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
      },
      payload: CreateDevinPlaybookInput,
      success: DevinPlaybookItem,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("listAutomations", "/automations", {
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
      },
      success: DevinAutomationListResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("createAutomation", "/automations", {
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
      },
      payload: CreateDevinAutomationInput,
      success: DevinAutomationItem,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("updateAutomation", "/automations/:id", {
      params: {
        id: Schema.String,
      },
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
      },
      payload: UpdateDevinAutomationInput,
      success: DevinAutomationItem,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.delete("deleteAutomation", "/automations/:id", {
      params: {
        id: Schema.String,
      },
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/devin") {}

export class DevinBotGroup extends HttpApiGroup.make("devinBots")
  .add(
    HttpApiEndpoint.get("list", "/", {
      query: {
        projectId: Schema.optional(Schema.String),
        includeChildren: Schema.optional(Schema.String),
      },
      success: Schema.Array(DevinBotItem),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("discover", "/discover", {
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
      },
      success: DevinBotDiscoverResult,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("create", "/", {
      payload: CreateDevinBotInput,
      success: DevinBotItem,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.get("getById", "/:id", {
      params: {
        id: Schema.String,
      },
      success: DevinBotDetail,
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.put("update", "/:id", {
      params: {
        id: Schema.String,
      },
      payload: UpdateDevinBotInput,
      success: DevinBotItem,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: {
        id: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("sync", "/:id/sync", {
      params: {
        id: Schema.String,
      },
      success: SyncDevinBotResult,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.get("getFeed", "/:id/feed", {
      params: {
        id: Schema.String,
      },
      success: DevinBotFeed,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("sendMessage", "/:id/message", {
      params: {
        id: Schema.String,
      },
      payload: SendDevinBotMessageInput,
      success: SendDevinBotMessageResult,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("delegateTask", "/:id/delegate-task", {
      params: {
        id: Schema.String,
      },
      payload: DelegateTaskToDevinBotInput,
      success: DelegateTaskToDevinBotResult,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/devin/bots") {}

export class NotificationGroup extends HttpApiGroup.make("notifications")
  .add(
    HttpApiEndpoint.get("list", "/", {
      query: {
        unreadOnly: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.String),
      },
      success: NotificationListResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("create", "/", {
      payload: CreateNotificationInput,
      success: AppNotification,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("markRead", "/:id/read", {
      params: {
        id: Schema.String,
      },
      payload: Schema.Struct({
        isRead: Schema.optional(Schema.Boolean),
      }),
      success: AppNotification,
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.put("markAllRead", "/read-all", {
      success: Schema.Struct({
        ok: Schema.Boolean,
        updated: Schema.Number,
      }),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: {
        id: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/notifications") {}

export class AgentGroup extends HttpApiGroup.make("agents")
  .add(
    HttpApiEndpoint.get("listSchedules", "/schedules", {
      query: {
        projectId: Schema.optional(Schema.String),
      },
      success: Schema.Array(AgentScheduleItem),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("createSchedule", "/schedules", {
      payload: CreateAgentScheduleInput,
      success: AgentScheduleItem,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("updateSchedule", "/schedules/:id", {
      params: {
        id: Schema.String,
      },
      payload: UpdateAgentScheduleInput,
      success: AgentScheduleItem,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.delete("deleteSchedule", "/schedules/:id", {
      params: {
        id: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("runSchedule", "/schedules/:id/run", {
      params: {
        id: Schema.String,
      },
      success: AgentRunItem,
      error: [NotFoundError, TooManyRequestsError, InternalServerError],
    }),
    HttpApiEndpoint.post("runAdHoc", "/run", {
      payload: RunAdHocAgentInput,
      success: AgentRunItem,
      error: [BadRequestError, TooManyRequestsError, InternalServerError],
    }),
    HttpApiEndpoint.get("listRuns", "/runs", {
      query: {
        scheduleId: Schema.optional(Schema.String),
        limit: Schema.optional(Schema.String),
      },
      success: Schema.Array(AgentRunItem),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("sendSlackReminder", "/slack/remind", {
      payload: SendSlackReminderInput,
      success: SendSlackReminderResult,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("listSlackTargets", "/slack/targets", {
      query: {
        projectId: Schema.optional(Schema.String),
        integrationId: Schema.optional(Schema.String),
      },
      success: SlackTargetsResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("liveActivity", "/activity", {
      query: {
        limit: Schema.optional(Schema.String),
        projectId: Schema.optional(Schema.String),
      },
      success: LiveActivitySummary,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("cancelJob", "/jobs/:id/cancel", {
      params: {
        id: Schema.String,
      },
      success: BackgroundJobItem,
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.delete("dismissJob", "/jobs/:id", {
      params: {
        id: Schema.String,
      },
      success: DismissBackgroundJobResult,
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("clearJobs", "/jobs/clear", {
      payload: ClearBackgroundJobsInput,
      success: ClearBackgroundJobsResult,
      error: [InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/agents") {}

export class SpotifyGroup extends HttpApiGroup.make("spotify")
  .add(
    HttpApiEndpoint.get("state", "/state", {
      query: {
        taskTitle: Schema.optional(Schema.String),
      },
      success: SpotifyStateResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("control", "/control", {
      payload: SpotifyControlInput,
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("updatePrefs", "/prefs", {
      payload: SpotifyUpdatePrefsInput,
      success: SpotifyUserPrefs,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("logSession", "/log-session", {
      payload: SpotifyLogSessionInput,
      success: SpotifyLogSessionResult,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("insights", "/insights", {
      query: {
        month: Schema.optional(Schema.String),
      },
      success: SpotifyInsightsResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("teamVibes", "/team-vibes", {
      success: SpotifyTeamVibesResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.put("setTeamPlaylist", "/team-playlist", {
      payload: UpdateTeamPlaylistInput,
      success: SpotifyTeamVibesResult,
      error: [BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/spotify")
  .annotateMerge(
    OpenApi.annotations({
      title: "Spotify",
      description: "Spotify playback, focus sessions, soundtrack insights, and team listening room",
    }),
  ) {}

export class AlexaGroup extends HttpApiGroup.make("alexa")
  .add(
    HttpApiEndpoint.get("status", "/status", {
      success: AlexaStatusResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("createPairCode", "/pair-code", {
      success: AlexaPairCodeResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.put("updatePrefs", "/prefs", {
      payload: AlexaUpdatePrefsInput,
      success: AlexaPrefs,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("unlink", "/unlink", {
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("simulate", "/simulate", {
      payload: AlexaSimulateInput,
      success: AlexaSimulateResult,
      error: [BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/alexa")
  .annotateMerge(
    OpenApi.annotations({
      title: "Alexa",
      description: "Amazon Alexa voice control pairing, preferences, and voice command simulation",
    }),
  ) {}

export class SlackBotGroup extends HttpApiGroup.make("slackBot")
  .add(
    HttpApiEndpoint.get("status", "/status", {
      query: {
        integrationId: Schema.optional(Schema.String),
      },
      success: SlackBotStatusResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("createPairCode", "/pair-code", {
      success: SlackBotPairCodeResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.put("updatePrefs", "/prefs", {
      payload: SlackBotUpdatePrefsInput,
      success: SlackBotPrefs,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("unlink", "/unlink", {
      query: {
        integrationId: Schema.optional(Schema.String),
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("simulate", "/simulate", {
      payload: SlackBotSimulateInput,
      success: SlackBotSimulateResult,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("listApprovals", "/approvals", {
      query: {
        projectId: Schema.optional(Schema.String),
      },
      success: ApprovalListResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("createApproval", "/approvals", {
      payload: CreateApprovalRequestInput,
      success: ApprovalRequestItem,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("decideApproval", "/approvals/:id/decide", {
      params: {
        id: Schema.String,
      },
      payload: DecideApprovalInput,
      success: ApprovalRequestItem,
      error: [BadRequestError, ForbiddenError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.get("listAutoUpdates", "/auto-updates", {
      query: {
        projectId: Schema.optional(Schema.String),
      },
      success: Schema.Array(SlackAutoUpdateItem),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("createAutoUpdate", "/auto-updates", {
      payload: CreateSlackAutoUpdateInput,
      success: SlackAutoUpdateItem,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("updateAutoUpdate", "/auto-updates/:id", {
      params: {
        id: Schema.String,
      },
      payload: UpdateSlackAutoUpdateInput,
      success: SlackAutoUpdateItem,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.delete("deleteAutoUpdate", "/auto-updates/:id", {
      params: {
        id: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("runAutoUpdateNow", "/auto-updates/:id/run-now", {
      params: {
        id: Schema.String,
      },
      success: RunSlackAutoUpdateResult,
      error: [BadRequestError, NotFoundError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/slack-bot")
  .annotateMerge(
    OpenApi.annotations({
      title: "Slack Bot",
      description:
        "Interactive Slack Bot pairing, preferences, unified approval engine, automatic channel updates, and local simulator",
    }),
  ) {}

export class ProjectGroup extends HttpApiGroup.make("projects")
  .add(
    HttpApiEndpoint.get("list", "/", {
      query: {
        includeArchived: Schema.optional(Schema.String),
      },
      success: Schema.Array(ProjectSummary),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("create", "/", {
      payload: CreateProjectInput,
      success: ProjectDetail,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.get("hoursBreakdown", "/hours-breakdown", {
      query: {
        month: Schema.optional(Schema.String),
        date: Schema.optional(DateIso),
      },
      success: Schema.Array(ProjectHoursBreakdownItem),
      error: [InternalServerError],
    }),
    HttpApiEndpoint.get("get", "/:idOrSlug", {
      params: {
        idOrSlug: Schema.String,
      },
      success: ProjectDetail,
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.put("update", "/:id", {
      params: {
        id: Schema.String,
      },
      payload: UpdateProjectInput,
      success: ProjectDetail,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: {
        id: Schema.String,
      },
      success: Schema.Struct({
        ok: Schema.Boolean,
        movedTasksToProjectId: Schema.NullOr(Schema.String),
      }),
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("createBinding", "/:id/bindings", {
      params: {
        id: Schema.String,
      },
      payload: UpsertProjectBindingInput,
      success: ProjectIntegrationBinding,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.put("updateBinding", "/:id/bindings/:bindingId", {
      params: {
        id: Schema.String,
        bindingId: Schema.String,
      },
      payload: UpdateProjectBindingInput,
      success: ProjectIntegrationBinding,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.delete("removeBinding", "/:id/bindings/:bindingId", {
      params: {
        id: Schema.String,
        bindingId: Schema.String,
      },
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("duplicateBinding", "/:id/bindings/:bindingId/duplicate", {
      params: {
        id: Schema.String,
        bindingId: Schema.String,
      },
      payload: DuplicateProjectBindingInput,
      success: ProjectIntegrationBinding,
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("sync", "/:id/sync", {
      params: {
        id: Schema.String,
      },
      payload: Schema.Struct({
        fullSync: Schema.optional(Schema.Boolean),
        bindingId: Schema.optional(Schema.String),
      }),
      success: Schema.Struct({
        queued: Schema.Boolean,
        workflowId: Schema.String,
      }),
      error: [NotFoundError, InternalServerError],
    }),
    HttpApiEndpoint.post("draftUpdate", "/:id/draft-update", {
      params: {
        id: Schema.String,
      },
      payload: ProjectUpdateDraftInput,
      success: ProjectUpdateDraftResult,
      error: [NotFoundError, BadRequestError, TooManyRequestsError, InternalServerError],
    }),
    HttpApiEndpoint.post("assignTasks", "/:id/assign-tasks", {
      params: {
        id: Schema.String,
      },
      payload: AssignTasksToProjectInput,
      success: Schema.Struct({
        ok: Schema.Boolean,
        updatedCount: Schema.Number,
      }),
      error: [NotFoundError, BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/projects")
  .annotateMerge(
    OpenApi.annotations({
      title: "Projects",
      description:
        "Personal project boards, scoped/duplicated integrations, and audience-aware updates",
    }),
  ) {}

export class PreferencesGroup extends HttpApiGroup.make("preferences")
  .add(
    HttpApiEndpoint.get("getTime", "/time", {
      success: UserTimePreferences,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.put("updateTime", "/time", {
      payload: UpdateUserTimePreferencesInput,
      success: UserTimePreferences,
      error: [BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/preferences")
  .annotateMerge(
    OpenApi.annotations({
      title: "Preferences",
      description: "User timezone and workday rollover hour preferences",
    }),
  ) {}

export class BillingGroup extends HttpApiGroup.make("billing")
  .add(
    HttpApiEndpoint.get("status", "/status", {
      success: BillingStatusResult,
      error: [InternalServerError],
    }),
    HttpApiEndpoint.post("checkout", "/checkout", {
      payload: CreateBillingCheckoutInput,
      success: BillingUrlResult,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("portal", "/portal", {
      success: BillingUrlResult,
      error: [BadRequestError, InternalServerError],
    }),
    HttpApiEndpoint.post("sync", "/sync", {
      payload: SyncBillingInput,
      success: BillingStatusResult,
      error: [BadRequestError, InternalServerError],
    }),
  )
  .middleware(SessionAuth)
  .prefix("/api/v1/billing")
  .annotateMerge(
    OpenApi.annotations({
      title: "Billing",
      description: "Polar subscription status, checkout sessions, customer portal, and state sync",
    }),
  ) {}

export class TrackerDoApi extends HttpApi.make("trackerdo-api")
  .add(SystemGroup)
  .add(PreferencesGroup)
  .add(BillingGroup)
  .add(WorklogGroup)
  .add(CalendarGroup)
  .add(TaskGroup)
  .add(IntegrationGroup)
  .add(ProjectGroup)
  .add(SearchGroup)
  .add(ExportGroup)
  .add(TeamGroup)
  .add(DevinGroup)
  .add(DevinBotGroup)
  .add(NotificationGroup)
  .add(AgentGroup)
  .add(SpotifyGroup)
  .add(AlexaGroup)
  .add(SlackBotGroup)
  .annotateMerge(
    OpenApi.annotations({
      title: "TrackerDo API",
      version: "0.2.0",
      description:
        "Schema-first Effect HttpApi for TrackerDo daily worklogs, tasks, Devin, Slack, notifications, and autonomous agents",
    }),
  ) {}
