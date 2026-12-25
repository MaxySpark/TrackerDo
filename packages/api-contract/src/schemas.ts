import { Schema } from "effect";

export const DateIso = Schema.String;
export type DateIso = typeof DateIso.Type;

export const Mood = Schema.Literals(["energized", "good", "steady", "tired", "blocked"]);
export type Mood = typeof Mood.Type;

export const LeaveDuration = Schema.Literals(["none", "half", "full"]);
export type LeaveDuration = typeof LeaveDuration.Type;

export const LeaveKind = Schema.Literals(["casual", "sick", "comp"]);
export type LeaveKind = typeof LeaveKind.Type;

export const IntegrationProvider = Schema.Literals([
  "jira",
  "github",
  "gtasks",
  "mcp",
  "devin",
  "t3code",
  "slack",
  "spotify",
]);
export type IntegrationProvider = typeof IntegrationProvider.Type;

export const CodingAgentProvider = Schema.Literals(["devin", "t3code"]);
export type CodingAgentProvider = typeof CodingAgentProvider.Type;

export const Visibility = Schema.Literals(["private", "team", "manager_only"]);
export type Visibility = typeof Visibility.Type;

export const GitHubPrState = Schema.Literals(["open", "draft", "merged", "closed"]);
export type GitHubPrState = typeof GitHubPrState.Type;

export const GitHubCiState = Schema.Literals(["passing", "failing", "pending", "unknown"]);
export type GitHubCiState = typeof GitHubCiState.Type;

export const GitHubReviewDecision = Schema.Literals([
  "approved",
  "changes_requested",
  "review_required",
  "none",
]);
export type GitHubReviewDecision = typeof GitHubReviewDecision.Type;

export const GitHubPrSummary = Schema.Struct({
  id: Schema.String,
  externalId: Schema.String,
  repo: Schema.String,
  number: Schema.Number,
  title: Schema.String,
  state: GitHubPrState,
  url: Schema.String,
  headRef: Schema.NullOr(Schema.String),
  baseRef: Schema.NullOr(Schema.String),
  additions: Schema.Number,
  deletions: Schema.Number,
  changedFiles: Schema.Number,
  ciState: GitHubCiState,
  reviewDecision: GitHubReviewDecision,
  authorLogin: Schema.NullOr(Schema.String),
  mergedAt: Schema.NullOr(Schema.String),
  linkSource: Schema.optional(Schema.Literals(["manual", "auto", "url"])),
});
export type GitHubPrSummary = typeof GitHubPrSummary.Type;

export const TaskPriority = Schema.Literals(["low", "medium", "high", "urgent"]);
export type TaskPriority = typeof TaskPriority.Type;

export const TaskLinkRelation = Schema.Literals([
  "relates_to",
  "blocks",
  "blocked_by",
  "duplicates",
  "parent_of",
  "child_of",
]);
export type TaskLinkRelation = typeof TaskLinkRelation.Type;

export const MergedTaskSource = Schema.Struct({
  provider: IntegrationProvider,
  externalId: Schema.String,
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  mcpServerName: Schema.optional(Schema.NullOr(Schema.String)),
  mergedAt: Schema.String,
});
export type MergedTaskSource = typeof MergedTaskSource.Type;

export const LinkedTaskRelation = Schema.Struct({
  linkId: Schema.String,
  taskId: Schema.String,
  provider: IntegrationProvider,
  externalId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  url: Schema.NullOr(Schema.String),
  mcpServerName: Schema.NullOr(Schema.String),
  metadataJson: Schema.NullOr(Schema.String),
  relation: TaskLinkRelation,
  createdAt: Schema.String,
});
export type LinkedTaskRelation = typeof LinkedTaskRelation.Type;

export const ExternalTask = Schema.Struct({
  id: Schema.String,
  provider: IntegrationProvider,
  externalId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  url: Schema.NullOr(Schema.String),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  projectName: Schema.optional(Schema.NullOr(Schema.String)),
  projectColor: Schema.optional(Schema.NullOr(Schema.String)),
  projectSlug: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  priority: Schema.optional(Schema.NullOr(TaskPriority)),
  dueDate: Schema.optional(Schema.NullOr(DateIso)),
  mergedSources: Schema.optional(Schema.Array(MergedTaskSource)),
  linkedTasks: Schema.optional(Schema.Array(LinkedTaskRelation)),
  metadataJson: Schema.NullOr(Schema.String),
  mcpServerName: Schema.NullOr(Schema.String),
  sourceDate: Schema.optional(Schema.NullOr(Schema.String)),
  syncedAt: Schema.optional(Schema.String),
  archivedAt: Schema.optional(Schema.NullOr(Schema.String)),
  updatedAt: Schema.String,
  linkedDates: Schema.optional(Schema.Array(DateIso)),
  linkedPrs: Schema.optional(Schema.Array(GitHubPrSummary)),
  commentCount: Schema.optional(Schema.Number),
});
export type ExternalTask = typeof ExternalTask.Type;

export const KanbanStatus = Schema.Literals(["todo", "in_progress", "in_review", "done"]);
export type KanbanStatus = typeof KanbanStatus.Type;

export const CreatePersonalTaskInput = Schema.Struct({
  title: Schema.String,
  status: Schema.optional(KanbanStatus),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  priority: Schema.optional(Schema.NullOr(TaskPriority)),
  dueDate: Schema.optional(Schema.NullOr(DateIso)),
  provider: Schema.optional(IntegrationProvider),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type CreatePersonalTaskInput = typeof CreatePersonalTaskInput.Type;

export const UpdateTaskInput = Schema.Struct({
  title: Schema.optional(Schema.String),
  status: Schema.optional(KanbanStatus),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  priority: Schema.optional(Schema.NullOr(TaskPriority)),
  dueDate: Schema.optional(Schema.NullOr(DateIso)),
  archived: Schema.optional(Schema.Boolean),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type UpdateTaskInput = typeof UpdateTaskInput.Type;

export const UpdateTaskStatusInput = Schema.Struct({
  status: KanbanStatus,
});
export type UpdateTaskStatusInput = typeof UpdateTaskStatusInput.Type;

export const LinkRelatedTaskInput = Schema.Struct({
  targetTaskId: Schema.String,
  relation: Schema.optional(TaskLinkRelation),
});
export type LinkRelatedTaskInput = typeof LinkRelatedTaskInput.Type;

export const MergeTasksInput = Schema.Struct({
  sourceTaskId: Schema.String,
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.optional(KanbanStatus),
  priority: Schema.optional(Schema.NullOr(TaskPriority)),
  dueDate: Schema.optional(Schema.NullOr(DateIso)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
});
export type MergeTasksInput = typeof MergeTasksInput.Type;

export const MergeTasksResult = Schema.Struct({
  task: ExternalTask,
  mergedFromTaskId: Schema.String,
  movedComments: Schema.Number,
  movedPrLinks: Schema.Number,
  movedWorklogLinks: Schema.Number,
  movedDevinSessions: Schema.Number,
  movedTaskLinks: Schema.Number,
});
export type MergeTasksResult = typeof MergeTasksResult.Type;

export const SimilarTaskCompact = Schema.Struct({
  id: Schema.String,
  provider: IntegrationProvider,
  externalId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  url: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  priority: Schema.NullOr(TaskPriority),
  mcpServerName: Schema.NullOr(Schema.String),
  metadataJson: Schema.NullOr(Schema.String),
});
export type SimilarTaskCompact = typeof SimilarTaskCompact.Type;

export const SimilarTaskSuggestion = Schema.Struct({
  task: SimilarTaskCompact,
  score: Schema.Number,
  suggestedAction: Schema.Literals(["merge", "link"]),
  suggestedRelation: TaskLinkRelation,
  reason: Schema.String,
  matchedTerms: Schema.Array(Schema.String),
  sameSource: Schema.Boolean,
  alreadyLinked: Schema.Boolean,
});
export type SimilarTaskSuggestion = typeof SimilarTaskSuggestion.Type;

export const SimilarTaskPairSuggestion = Schema.Struct({
  primary: SimilarTaskCompact,
  secondary: SimilarTaskCompact,
  score: Schema.Number,
  suggestedAction: Schema.Literals(["merge", "link"]),
  suggestedRelation: TaskLinkRelation,
  reason: Schema.String,
  matchedTerms: Schema.Array(Schema.String),
  sameSource: Schema.Boolean,
  alreadyLinked: Schema.Boolean,
});
export type SimilarTaskPairSuggestion = typeof SimilarTaskPairSuggestion.Type;

export const TaskComment = Schema.Struct({
  id: Schema.String,
  taskId: Schema.String,
  contentJson: Schema.String,
  contentMarkdown: Schema.String,
  contentText: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type TaskComment = typeof TaskComment.Type;

export const CreateTaskCommentInput = Schema.Struct({
  contentJson: Schema.String,
  contentMarkdown: Schema.String,
  contentText: Schema.String,
});
export type CreateTaskCommentInput = typeof CreateTaskCommentInput.Type;

export const LinkedTask = Schema.Struct({
  task: ExternalTask,
  hoursSpent: Schema.Number,
  linkedAt: Schema.String,
});
export type LinkedTask = typeof LinkedTask.Type;

export const WorklogEntry = Schema.Struct({
  id: Schema.String,
  userId: Schema.String,
  organizationId: Schema.NullOr(Schema.String),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  projectName: Schema.optional(Schema.NullOr(Schema.String)),
  projectColor: Schema.optional(Schema.NullOr(Schema.String)),
  date: DateIso,
  contentJson: Schema.String,
  contentMarkdown: Schema.String,
  contentText: Schema.String,
  contentHash: Schema.String,
  wordCount: Schema.Number,
  hoursLogged: Schema.Number,
  mood: Mood,
  leaveDuration: LeaveDuration,
  leaveKind: LeaveKind,
  privateNextNote: Schema.String,
  carryOverFromYesterday: Schema.NullOr(Schema.String),
  linkedTasks: Schema.Array(LinkedTask),
  updatedAt: Schema.String,
});
export type WorklogEntry = typeof WorklogEntry.Type;

export const UpsertWorklogInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  contentJson: Schema.String,
  contentMarkdown: Schema.String,
  contentText: Schema.String,
  hoursLogged: Schema.optional(Schema.Number),
  mood: Schema.optional(Mood),
  leaveDuration: Schema.optional(LeaveDuration),
  leaveKind: Schema.optional(LeaveKind),
  privateNextNote: Schema.optional(Schema.String),
  clearCarryOver: Schema.optional(Schema.Boolean),
  organizationId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type UpsertWorklogInput = typeof UpsertWorklogInput.Type;

export const WorklogSummary = Schema.Struct({
  id: Schema.String,
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  projectName: Schema.optional(Schema.NullOr(Schema.String)),
  projectColor: Schema.optional(Schema.NullOr(Schema.String)),
  date: DateIso,
  excerpt: Schema.String,
  wordCount: Schema.Number,
  hoursLogged: Schema.Number,
  mood: Mood,
  leaveDuration: LeaveDuration,
  leaveKind: LeaveKind,
  linkedTaskCount: Schema.Number,
  updatedAt: Schema.String,
});
export type WorklogSummary = typeof WorklogSummary.Type;

export const WorklogStats = Schema.Struct({
  month: Schema.String,
  daysLogged: Schema.Number,
  targetWorkdays: Schema.Number,
  completionPercent: Schema.Number,
  currentStreak: Schema.Number,
  totalHours: Schema.Number,
  averageWords: Schema.Number,
  leaveSummary: Schema.Struct({
    sick: Schema.Number,
    casual: Schema.Number,
    comp: Schema.Number,
  }),
  dailyHours: Schema.Array(
    Schema.Struct({
      date: DateIso,
      hours: Schema.Number,
      leaveDuration: LeaveDuration,
    }),
  ),
});
export type WorklogStats = typeof WorklogStats.Type;

export const CalendarDaySummary = Schema.Struct({
  date: DateIso,
  hasEntry: Schema.Boolean,
  hoursLogged: Schema.Number,
  mood: Schema.NullOr(Mood),
  leaveDuration: LeaveDuration,
  leaveKind: LeaveKind,
  excerpt: Schema.String,
  projectColors: Schema.optional(Schema.Array(Schema.String)),
});
export type CalendarDaySummary = typeof CalendarDaySummary.Type;

export const UpdateLeaveInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  leaveDuration: LeaveDuration,
  leaveKind: LeaveKind,
});
export type UpdateLeaveInput = typeof UpdateLeaveInput.Type;

export const LinkTaskInput = Schema.Struct({
  taskId: Schema.String,
  hoursSpent: Schema.optional(Schema.Number),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type LinkTaskInput = typeof LinkTaskInput.Type;

export const LinkPrToTaskInput = Schema.Struct({
  prTaskId: Schema.optional(Schema.String),
  prUrl: Schema.optional(Schema.String),
});
export type LinkPrToTaskInput = typeof LinkPrToTaskInput.Type;

export const SyncGitHubInput = Schema.Struct({
  days: Schema.optional(Schema.Number),
  repos: Schema.optional(Schema.Array(Schema.String)),
  includeIssues: Schema.optional(Schema.Boolean),
  fullSync: Schema.optional(Schema.Boolean),
});
export type SyncGitHubInput = typeof SyncGitHubInput.Type;

export const GitHubRepoOption = Schema.Struct({
  fullName: Schema.String,
  name: Schema.String,
  owner: Schema.String,
  isPrivate: Schema.Boolean,
  pushedAt: Schema.NullOr(Schema.String),
});
export type GitHubRepoOption = typeof GitHubRepoOption.Type;

export const GitHubReposResult = Schema.Struct({
  repos: Schema.Array(GitHubRepoOption),
  cached: Schema.Boolean,
});
export type GitHubReposResult = typeof GitHubReposResult.Type;

export const SyncGitHubResult = Schema.Struct({
  integrationId: Schema.String,
  login: Schema.NullOr(Schema.String),
  prsSynced: Schema.Number,
  prsRemoved: Schema.optional(Schema.Number),
  issuesSynced: Schema.Number,
  autoLinkedCount: Schema.Number,
  syncedSince: Schema.optional(Schema.NullOr(Schema.String)),
  tasks: Schema.Array(ExternalTask),
});
export type SyncGitHubResult = typeof SyncGitHubResult.Type;

export const PruneGitHubPrsResult = Schema.Struct({
  integrationId: Schema.String,
  login: Schema.NullOr(Schema.String),
  removedCount: Schema.Number,
});
export type PruneGitHubPrsResult = typeof PruneGitHubPrsResult.Type;

export const MatchTasksInput = Schema.Struct({
  text: Schema.String,
  excludeTaskIds: Schema.optional(Schema.Array(Schema.String)),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type MatchTasksInput = typeof MatchTasksInput.Type;

export const MatchCandidate = Schema.Struct({
  task: ExternalTask,
  confidence: Schema.Number,
  matchedTerms: Schema.Array(Schema.String),
});
export type MatchCandidate = typeof MatchCandidate.Type;

export const McpToolInfo = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  readOnly: Schema.optional(Schema.Boolean),
  requiredArgs: Schema.optional(Schema.Array(Schema.String)),
});
export type McpToolInfo = typeof McpToolInfo.Type;

export const McpSyncPlanFieldMap = Schema.Struct({
  itemsPath: Schema.optional(Schema.NullOr(Schema.String)),
  idField: Schema.optional(Schema.NullOr(Schema.String)),
  titleField: Schema.optional(Schema.NullOr(Schema.String)),
  statusField: Schema.optional(Schema.NullOr(Schema.String)),
  urlField: Schema.optional(Schema.NullOr(Schema.String)),
  dateField: Schema.optional(Schema.NullOr(Schema.String)),
  priorityField: Schema.optional(Schema.NullOr(Schema.String)),
});
export type McpSyncPlanFieldMap = typeof McpSyncPlanFieldMap.Type;

export const McpSyncPlanStep = Schema.Struct({
  toolName: Schema.String,
  arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  label: Schema.optional(Schema.String),
  fieldMap: Schema.optional(McpSyncPlanFieldMap),
});
export type McpSyncPlanStep = typeof McpSyncPlanStep.Type;

export const McpSyncPlan = Schema.Struct({
  version: Schema.Number,
  mode: Schema.Literals(["tasks", "brain_only"]),
  rationale: Schema.String,
  generatedAt: Schema.String,
  generatedBy: Schema.Literals(["ai", "heuristic"]),
  steps: Schema.Array(McpSyncPlanStep),
});
export type McpSyncPlan = typeof McpSyncPlan.Type;

export const IntegrationScope = Schema.Literals(["global", "project"]);
export type IntegrationScope = typeof IntegrationScope.Type;

export const SlackConnectionMeta = Schema.Struct({
  teamId: Schema.NullOr(Schema.String),
  teamName: Schema.NullOr(Schema.String),
  deliveryMode: Schema.Literals(["bot_api", "webhook", "none"]),
  defaultTarget: Schema.NullOr(Schema.String),
  signingSecretConfigured: Schema.Boolean,
});
export type SlackConnectionMeta = typeof SlackConnectionMeta.Type;

export const IntegrationConnection = Schema.Struct({
  id: Schema.String,
  provider: IntegrationProvider,
  displayName: Schema.String,
  status: Schema.Literals(["connected", "disconnected", "error"]),
  scope: Schema.optional(IntegrationScope),
  ownerProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  boundProjectIds: Schema.optional(Schema.Array(Schema.String)),
  authMode: Schema.Literals(["oauth", "token", "none"]),
  lastSyncedAt: Schema.NullOr(Schema.String),
  endpointUrl: Schema.NullOr(Schema.String),
  toolName: Schema.NullOr(Schema.String),
  availableTools: Schema.Array(McpToolInfo),
  syncPlan: Schema.optional(Schema.NullOr(McpSyncPlan)),
  aiBrainEnabled: Schema.optional(Schema.Boolean),
  lastError: Schema.optional(Schema.NullOr(Schema.String)),
  lastErrorAt: Schema.optional(Schema.NullOr(Schema.String)),
  needsReconnect: Schema.optional(Schema.Boolean),
  slackMeta: Schema.optional(Schema.NullOr(SlackConnectionMeta)),
});
export type IntegrationConnection = typeof IntegrationConnection.Type;

export const SyncFailureItem = Schema.Struct({
  integrationId: Schema.String,
  displayName: Schema.String,
  provider: IntegrationProvider,
  error: Schema.String,
});
export type SyncFailureItem = typeof SyncFailureItem.Type;

export const SyncWorkflowStatus = Schema.Struct({
  workflowId: Schema.String,
  status: Schema.String,
  error: Schema.NullOr(Schema.String),
  integrationsProcessed: Schema.optional(Schema.Number),
  tasksSynced: Schema.optional(Schema.Number),
  failedCount: Schema.optional(Schema.Number),
  failures: Schema.optional(Schema.Array(SyncFailureItem)),
});
export type SyncWorkflowStatus = typeof SyncWorkflowStatus.Type;

export const IntegrationProvidersMeta = Schema.Struct({
  githubOAuthEnabled: Schema.Boolean,
  jiraOAuthEnabled: Schema.Boolean,
  googleOAuthEnabled: Schema.Boolean,
  slackOAuthEnabled: Schema.Boolean,
  spotifyOAuthEnabled: Schema.Boolean,
  devinOAuthEnabled: Schema.Boolean,
  devinMcpUrl: Schema.String,
  callbackBaseUrl: Schema.String,
});
export type IntegrationProvidersMeta = typeof IntegrationProvidersMeta.Type;

export const ConnectProviderInput = Schema.Struct({
  provider: Schema.Literals(["jira", "github", "gtasks", "devin", "t3code", "slack", "spotify"]),
  displayName: Schema.String,
  endpointUrl: Schema.optional(Schema.String),
  email: Schema.optional(Schema.String),
  orgId: Schema.optional(Schema.String),
  defaultTarget: Schema.optional(Schema.String),
  signingSecret: Schema.optional(Schema.String),
  token: Schema.optional(Schema.String),
  scope: Schema.optional(IntegrationScope),
  ownerProjectId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type ConnectProviderInput = typeof ConnectProviderInput.Type;

export const McpAuthHeaderFormat = Schema.Literals(["bearer", "raw"]);
export type McpAuthHeaderFormat = typeof McpAuthHeaderFormat.Type;

export const CreateMcpServerInput = Schema.Struct({
  displayName: Schema.String,
  endpointUrl: Schema.String,
  toolName: Schema.String,
  authHeader: Schema.optional(Schema.String),
  authHeaderFormat: Schema.optional(McpAuthHeaderFormat),
  scope: Schema.optional(IntegrationScope),
  ownerProjectId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type CreateMcpServerInput = typeof CreateMcpServerInput.Type;

export const StartMcpOAuthInput = Schema.Struct({
  provider: Schema.optional(Schema.Literals(["mcp", "t3code"])),
  displayName: Schema.String,
  endpointUrl: Schema.String,
  toolName: Schema.optional(Schema.String),
  scope: Schema.optional(IntegrationScope),
  ownerProjectId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type StartMcpOAuthInput = typeof StartMcpOAuthInput.Type;

export const StartMcpOAuthResult = Schema.Struct({
  requiresOAuth: Schema.Boolean,
  authUrl: Schema.NullOr(Schema.String),
  integration: Schema.NullOr(IntegrationConnection),
});
export type StartMcpOAuthResult = typeof StartMcpOAuthResult.Type;

export const ImportMeetingTasksInput = Schema.Struct({
  days: Schema.optional(Schema.Number),
  meetingQuery: Schema.optional(Schema.String),
  offset: Schema.optional(Schema.Number),
  maxMeetings: Schema.optional(Schema.Number),
  includeTranscript: Schema.optional(Schema.Boolean),
  fullSync: Schema.optional(Schema.Boolean),
});
export type ImportMeetingTasksInput = typeof ImportMeetingTasksInput.Type;

export const ImportedMeetingSummary = Schema.Struct({
  meetingId: Schema.String,
  transcriptId: Schema.NullOr(Schema.String),
  title: Schema.String,
  date: Schema.String,
  tasksExtracted: Schema.Number,
});
export type ImportedMeetingSummary = typeof ImportedMeetingSummary.Type;

export const ImportMeetingTasksResult = Schema.Struct({
  integrationId: Schema.String,
  serverName: Schema.String,
  identityName: Schema.NullOr(Schema.String),
  identityEmail: Schema.NullOr(Schema.String),
  aiProvider: Schema.String,
  aiModel: Schema.String,
  totalMeetingsFound: Schema.Number,
  meetingsScanned: Schema.Number,
  nextOffset: Schema.NullOr(Schema.Number),
  hasMore: Schema.Boolean,
  tasksImported: Schema.Number,
  syncedSince: Schema.optional(Schema.NullOr(Schema.String)),
  meetings: Schema.Array(ImportedMeetingSummary),
  tasks: Schema.Array(ExternalTask),
});
export type ImportMeetingTasksResult = typeof ImportMeetingTasksResult.Type;

export const SearchHit = Schema.Struct({
  worklogId: Schema.String,
  date: DateIso,
  snippet: Schema.String,
  score: Schema.Number,
  source: Schema.Literals(["fts5", "vector", "hybrid"]),
  hoursLogged: Schema.Number,
});
export type SearchHit = typeof SearchHit.Type;

export const AskBrainInput = Schema.Struct({
  question: Schema.String,
  limit: Schema.optional(Schema.Number),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  threadId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type AskBrainInput = typeof AskBrainInput.Type;

export const AiProviderKind = Schema.Literals([
  "auto",
  "gemini",
  "ollama",
  "openai-compat",
  "local-fts5",
]);
export type AiProviderKind = typeof AiProviderKind.Type;

export const AiConfigView = Schema.Struct({
  provider: AiProviderKind,
  resolvedProvider: Schema.Literals(["gemini", "ollama", "openai-compat", "local-fts5"]),
  model: Schema.String,
  baseUrl: Schema.NullOr(Schema.String),
  hasApiKey: Schema.Boolean,
  envGeminiConfigured: Schema.Boolean,
});
export type AiConfigView = typeof AiConfigView.Type;

export const UpdateAiConfigInput = Schema.Struct({
  provider: AiProviderKind,
  model: Schema.optional(Schema.String),
  baseUrl: Schema.optional(Schema.String),
  apiKey: Schema.optional(Schema.String),
});
export type UpdateAiConfigInput = typeof UpdateAiConfigInput.Type;

export const BrainTaskMatch = Schema.Struct({
  id: Schema.String,
  provider: IntegrationProvider,
  externalId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  url: Schema.NullOr(Schema.String),
  mcpServerName: Schema.NullOr(Schema.String),
  snippet: Schema.String,
  score: Schema.Number,
});
export type BrainTaskMatch = typeof BrainTaskMatch.Type;

export const BrainMcpSource = Schema.Struct({
  integrationId: Schema.String,
  serverName: Schema.String,
  toolName: Schema.String,
  cached: Schema.Boolean,
});
export type BrainMcpSource = typeof BrainMcpSource.Type;

export const BrainAnswer = Schema.Struct({
  question: Schema.String,
  answer: Schema.String,
  mode: Schema.Literals(["fts5", "vector", "hybrid", "agentic"]),
  provider: Schema.String,
  model: Schema.String,
  toolsUsed: Schema.Array(Schema.String),
  citations: Schema.Array(SearchHit),
  taskMatches: Schema.optional(Schema.Array(BrainTaskMatch)),
  mcpSources: Schema.optional(Schema.Array(BrainMcpSource)),
  threadId: Schema.optional(Schema.String),
  turnId: Schema.optional(Schema.String),
  createdAt: Schema.optional(Schema.String),
});
export type BrainAnswer = typeof BrainAnswer.Type;

export const BrainHistoryTurn = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  answer: Schema.String,
  mode: Schema.Literals(["fts5", "vector", "hybrid", "agentic"]),
  provider: Schema.String,
  model: Schema.String,
  toolsUsed: Schema.Array(Schema.String),
  citations: Schema.Array(SearchHit),
  taskMatches: Schema.optional(Schema.Array(BrainTaskMatch)),
  mcpSources: Schema.optional(Schema.Array(BrainMcpSource)),
  createdAt: Schema.String,
});
export type BrainHistoryTurn = typeof BrainHistoryTurn.Type;

export const BrainThread = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  turns: Schema.Array(BrainHistoryTurn),
});
export type BrainThread = typeof BrainThread.Type;

export const StandupWorkLink = Schema.Struct({
  provider: Schema.String,
  label: Schema.String,
  url: Schema.String,
  kind: Schema.optional(Schema.String),
  status: Schema.optional(Schema.NullOr(Schema.String)),
});
export type StandupWorkLink = typeof StandupWorkLink.Type;

export const StandupDraftResult = Schema.Struct({
  standup: Schema.String,
  slackText: Schema.optional(Schema.String),
  links: Schema.optional(Schema.Array(StandupWorkLink)),
  targetDate: Schema.optional(DateIso),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  projectName: Schema.optional(Schema.NullOr(Schema.String)),
  projectColor: Schema.optional(Schema.NullOr(Schema.String)),
  provider: Schema.String,
  model: Schema.String,
  datesCovered: Schema.Array(DateIso),
});
export type StandupDraftResult = typeof StandupDraftResult.Type;

export const TeamRole = Schema.Literals(["owner", "admin", "manager", "member"]);
export type TeamRole = typeof TeamRole.Type;

export const TeamMemberInfo = Schema.Struct({
  userId: Schema.String,
  name: Schema.String,
  email: Schema.String,
  role: TeamRole,
});
export type TeamMemberInfo = typeof TeamMemberInfo.Type;

export const TeamWorkspaceInfo = Schema.Struct({
  organization: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      slug: Schema.String,
    }),
  ),
  role: TeamRole,
  members: Schema.Array(TeamMemberInfo),
});
export type TeamWorkspaceInfo = typeof TeamWorkspaceInfo.Type;

export const CreateTeamWorkspaceInput = Schema.Struct({
  name: Schema.String,
  slug: Schema.optional(Schema.String),
});
export type CreateTeamWorkspaceInput = typeof CreateTeamWorkspaceInput.Type;

export const AddTeamMemberInput = Schema.Struct({
  email: Schema.String,
  role: Schema.Literals(["member", "manager", "admin"]),
});
export type AddTeamMemberInput = typeof AddTeamMemberInput.Type;

export const ShareTeamUpdateInput = Schema.Struct({
  summary: Schema.String,
  hoursLogged: Schema.optional(Schema.Number),
  mood: Schema.optional(Mood),
});
export type ShareTeamUpdateInput = typeof ShareTeamUpdateInput.Type;

export const CreateSurveyInput = Schema.Struct({
  question: Schema.String,
  options: Schema.Array(Schema.String),
});
export type CreateSurveyInput = typeof CreateSurveyInput.Type;

export const TeamFeedEntry = Schema.Struct({
  id: Schema.String,
  userName: Schema.String,
  source: Schema.Literals(["web", "slack", "teams"]),
  summary: Schema.String,
  hoursLogged: Schema.Number,
  mood: Mood,
  createdAt: Schema.String,
});
export type TeamFeedEntry = typeof TeamFeedEntry.Type;

export const SurveyOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  votes: Schema.Number,
});

export const SurveyItem = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  options: Schema.Array(SurveyOption),
  userVotedOptionId: Schema.NullOr(Schema.String),
});
export type SurveyItem = typeof SurveyItem.Type;

export const ManagerNote = Schema.Struct({
  id: Schema.String,
  subjectUserId: Schema.String,
  subjectUserName: Schema.String,
  note: Schema.String,
  worklogDate: Schema.NullOr(DateIso),
  createdAt: Schema.String,
});
export type ManagerNote = typeof ManagerNote.Type;

export const CreateManagerNoteInput = Schema.Struct({
  subjectUserId: Schema.String,
  note: Schema.String,
  worklogDate: Schema.optional(Schema.NullOr(DateIso)),
});
export type CreateManagerNoteInput = typeof CreateManagerNoteInput.Type;

// ────────────────────────────────────────────────────────────────────────────
// Devin AI Sessions
// ────────────────────────────────────────────────────────────────────────────

export const DevinPullRequest = Schema.Struct({
  prUrl: Schema.String,
  prState: Schema.String,
});
export type DevinPullRequest = typeof DevinPullRequest.Type;

export const CodingAgentSessionMetadata = Schema.Struct({
  environmentId: Schema.optional(Schema.NullOr(Schema.String)),
  environmentLabel: Schema.optional(Schema.NullOr(Schema.String)),
  t3ProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  t3ProjectTitle: Schema.optional(Schema.NullOr(Schema.String)),
  agentHarness: Schema.optional(Schema.NullOr(Schema.String)),
  providerInstanceId: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeMode: Schema.optional(Schema.NullOr(Schema.String)),
  workspaceStrategy: Schema.optional(Schema.NullOr(Schema.String)),
  tokensUsed: Schema.optional(Schema.NullOr(Schema.Number)),
  estimatedCostUsd: Schema.optional(Schema.NullOr(Schema.Number)),
});
export type CodingAgentSessionMetadata = typeof CodingAgentSessionMetadata.Type;

export const T3CodeEnvironmentItem = Schema.Struct({
  environmentId: Schema.String,
  label: Schema.String,
  isLocal: Schema.Boolean,
  status: Schema.String,
  os: Schema.NullOr(Schema.String),
});
export type T3CodeEnvironmentItem = typeof T3CodeEnvironmentItem.Type;

export const T3CodeProjectItem = Schema.Struct({
  projectId: Schema.String,
  title: Schema.String,
  workspaceRoot: Schema.NullOr(Schema.String),
  repoFullName: Schema.NullOr(Schema.String),
  environmentId: Schema.NullOr(Schema.String),
  defaultProvider: Schema.NullOr(Schema.String),
  defaultModel: Schema.NullOr(Schema.String),
});
export type T3CodeProjectItem = typeof T3CodeProjectItem.Type;

export const T3CodeModelItem = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
});
export type T3CodeModelItem = typeof T3CodeModelItem.Type;

export const T3CodeProviderItem = Schema.Struct({
  instanceId: Schema.String,
  driverKind: Schema.String,
  label: Schema.String,
  models: Schema.Array(T3CodeModelItem),
});
export type T3CodeProviderItem = typeof T3CodeProviderItem.Type;

export const T3CodeWorkspaceResult = Schema.Struct({
  connected: Schema.Boolean,
  integrationId: Schema.NullOr(Schema.String),
  integrationDisplayName: Schema.NullOr(Schema.String),
  endpointUrl: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  environments: Schema.Array(T3CodeEnvironmentItem),
  projects: Schema.Array(T3CodeProjectItem),
  providers: Schema.Array(T3CodeProviderItem),
  runtimeModes: Schema.Array(Schema.String),
  accessLevel: Schema.optional(Schema.NullOr(Schema.Literals(["full", "read_only"]))),
  unauthenticatedWarning: Schema.optional(Schema.Boolean),
  defaults: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        t3EnvironmentId: Schema.optional(Schema.NullOr(Schema.String)),
        t3ProjectId: Schema.optional(Schema.NullOr(Schema.String)),
        t3ProviderInstanceId: Schema.optional(Schema.NullOr(Schema.String)),
        t3Model: Schema.optional(Schema.NullOr(Schema.String)),
        t3RuntimeMode: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
});
export type T3CodeWorkspaceResult = typeof T3CodeWorkspaceResult.Type;

export const DevinSessionItem = Schema.Struct({
  id: Schema.String,
  provider: Schema.optional(CodingAgentProvider),
  taskId: Schema.NullOr(Schema.String),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  botId: Schema.optional(Schema.NullOr(Schema.String)),
  parentDevinSessionId: Schema.optional(Schema.NullOr(Schema.String)),
  isBotRoot: Schema.optional(Schema.Boolean),
  needsAttention: Schema.optional(Schema.Boolean),
  attentionReason: Schema.optional(Schema.NullOr(Schema.String)),
  acuUsed: Schema.optional(Schema.NullOr(Schema.Number)),
  devinSessionId: Schema.String,
  title: Schema.String,
  prompt: Schema.String,
  status: Schema.String,
  statusDetail: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  repos: Schema.Array(Schema.String),
  pullRequests: Schema.Array(DevinPullRequest),
  metadata: Schema.optional(Schema.NullOr(CodingAgentSessionMetadata)),
  lastMessage: Schema.NullOr(Schema.String),
  linkedWorklogDates: Schema.optional(Schema.Array(Schema.String)),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type DevinSessionItem = typeof DevinSessionItem.Type;

export const LinkDevinSessionWorklogInput = Schema.Struct({
  date: DateIso,
  hoursSpent: Schema.optional(Schema.Number),
  projectId: Schema.optional(Schema.String),
});
export type LinkDevinSessionWorklogInput = typeof LinkDevinSessionWorklogInput.Type;

export const LinkDevinSessionWorklogResult = Schema.Struct({
  ok: Schema.Boolean,
  date: DateIso,
  taskId: Schema.NullOr(Schema.String),
  linkedWorklogDates: Schema.Array(Schema.String),
});
export type LinkDevinSessionWorklogResult = typeof LinkDevinSessionWorklogResult.Type;

export const DevinBotKind = Schema.Literals(["holiday_bot", "outcome_bot", "ci_bot", "custom_bot"]);
export type DevinBotKind = typeof DevinBotKind.Type;

export const DevinBotConnectionMode = Schema.Literals([
  "devin_v3_bot_api",
  "devin_v3_session",
  "slack_bridge",
  "webhook",
]);
export type DevinBotConnectionMode = typeof DevinBotConnectionMode.Type;

export const DevinBotStatus = Schema.Literals(["active", "idle", "needs_you", "paused", "error"]);
export type DevinBotStatus = typeof DevinBotStatus.Type;

export const DevinBotItem = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  projectName: Schema.optional(Schema.NullOr(Schema.String)),
  projectColor: Schema.optional(Schema.NullOr(Schema.String)),
  integrationId: Schema.NullOr(Schema.String),
  integrationDisplayName: Schema.optional(Schema.NullOr(Schema.String)),
  integrationScope: Schema.optional(Schema.NullOr(Schema.Literals(["global", "project"]))),
  integrationStatus: Schema.optional(
    Schema.NullOr(Schema.Literals(["connected", "disconnected", "error"])),
  ),
  name: Schema.String,
  kind: DevinBotKind,
  connectionMode: DevinBotConnectionMode,
  externalBotId: Schema.NullOr(Schema.String),
  botSessionId: Schema.NullOr(Schema.String),
  botUrl: Schema.NullOr(Schema.String),
  outcomeGoal: Schema.String,
  slackHandle: Schema.NullOr(Schema.String),
  slackChannelId: Schema.NullOr(Schema.String),
  webhookUrl: Schema.NullOr(Schema.String),
  defaultRepos: Schema.Array(Schema.String),
  routeTags: Schema.Array(Schema.String),
  autoIngestChildren: Schema.Boolean,
  autoLinkTasks: Schema.Boolean,
  autoCreateUnmatchedTasks: Schema.Boolean,
  autoIncludeInStandup: Schema.Boolean,
  requireSlackApproval: Schema.Boolean,
  status: DevinBotStatus,
  needsYouCount: Schema.Number,
  activeChildrenCount: Schema.Number,
  openPrCount: Schema.optional(Schema.Number),
  mergedPrCount: Schema.optional(Schema.Number),
  lastMessage: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  lastSyncedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  children: Schema.optional(Schema.Array(DevinSessionItem)),
});
export type DevinBotItem = typeof DevinBotItem.Type;

export const DevinBotDetail = Schema.Struct({
  bot: DevinBotItem,
  needsYouItems: Schema.Array(DevinSessionItem),
  runningChildren: Schema.Array(DevinSessionItem),
  completedChildren: Schema.Array(DevinSessionItem),
  allChildren: Schema.Array(DevinSessionItem),
  linkedTaskTitles: Schema.Record(Schema.String, Schema.String),
});
export type DevinBotDetail = typeof DevinBotDetail.Type;

export const DevinBotDiscoverCandidate = Schema.Struct({
  externalBotId: Schema.NullOr(Schema.String),
  botSessionId: Schema.NullOr(Schema.String),
  botUrl: Schema.NullOr(Schema.String),
  name: Schema.String,
  kind: DevinBotKind,
  connectionMode: DevinBotConnectionMode,
  status: Schema.String,
  childCount: Schema.Number,
  tags: Schema.Array(Schema.String),
  updatedAt: Schema.NullOr(Schema.String),
});
export type DevinBotDiscoverCandidate = typeof DevinBotDiscoverCandidate.Type;

export const DevinBotDiscoverResult = Schema.Struct({
  connected: Schema.Boolean,
  nativeBotsAvailable: Schema.Boolean,
  version: Schema.NullOr(Schema.Literals(["v3", "v1"])),
  integrationId: Schema.NullOr(Schema.String),
  integrationDisplayName: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
  items: Schema.Array(DevinBotDiscoverCandidate),
});
export type DevinBotDiscoverResult = typeof DevinBotDiscoverResult.Type;

export const CreateDevinBotInput = Schema.Struct({
  projectId: Schema.String,
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  kind: Schema.optional(DevinBotKind),
  connectionMode: Schema.optional(DevinBotConnectionMode),
  botUrlOrId: Schema.optional(Schema.NullOr(Schema.String)),
  externalBotId: Schema.optional(Schema.NullOr(Schema.String)),
  botSessionId: Schema.optional(Schema.NullOr(Schema.String)),
  outcomeGoal: Schema.optional(Schema.String),
  slackHandle: Schema.optional(Schema.NullOr(Schema.String)),
  slackChannelId: Schema.optional(Schema.NullOr(Schema.String)),
  webhookUrl: Schema.optional(Schema.NullOr(Schema.String)),
  defaultRepos: Schema.optional(Schema.Array(Schema.String)),
  routeTags: Schema.optional(Schema.Array(Schema.String)),
  autoIngestChildren: Schema.optional(Schema.Boolean),
  autoLinkTasks: Schema.optional(Schema.Boolean),
  autoCreateUnmatchedTasks: Schema.optional(Schema.Boolean),
  autoIncludeInStandup: Schema.optional(Schema.Boolean),
  requireSlackApproval: Schema.optional(Schema.Boolean),
  setAsDefaultForBoard: Schema.optional(Schema.Boolean),
});
export type CreateDevinBotInput = typeof CreateDevinBotInput.Type;

export const UpdateDevinBotInput = Schema.Struct({
  projectId: Schema.optional(Schema.String),
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.optional(Schema.String),
  kind: Schema.optional(DevinBotKind),
  connectionMode: Schema.optional(DevinBotConnectionMode),
  botUrlOrId: Schema.optional(Schema.NullOr(Schema.String)),
  outcomeGoal: Schema.optional(Schema.String),
  slackHandle: Schema.optional(Schema.NullOr(Schema.String)),
  slackChannelId: Schema.optional(Schema.NullOr(Schema.String)),
  webhookUrl: Schema.optional(Schema.NullOr(Schema.String)),
  defaultRepos: Schema.optional(Schema.Array(Schema.String)),
  routeTags: Schema.optional(Schema.Array(Schema.String)),
  autoIngestChildren: Schema.optional(Schema.Boolean),
  autoLinkTasks: Schema.optional(Schema.Boolean),
  autoCreateUnmatchedTasks: Schema.optional(Schema.Boolean),
  autoIncludeInStandup: Schema.optional(Schema.Boolean),
  requireSlackApproval: Schema.optional(Schema.Boolean),
  status: Schema.optional(DevinBotStatus),
});
export type UpdateDevinBotInput = typeof UpdateDevinBotInput.Type;

export const SyncDevinBotResult = Schema.Struct({
  bot: DevinBotItem,
  syncedChildren: Schema.Number,
  linkedTasks: Schema.Number,
  createdTasks: Schema.Number,
  notificationsCreated: Schema.Number,
});
export type SyncDevinBotResult = typeof SyncDevinBotResult.Type;

export const SendDevinBotMessageInput = Schema.Struct({
  message: Schema.String,
  attachmentUrls: Schema.optional(Schema.Array(Schema.String)),
  targetChildSessionId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type SendDevinBotMessageInput = typeof SendDevinBotMessageInput.Type;

export const SendDevinBotMessageResult = Schema.Struct({
  ok: Schema.Boolean,
  mode: DevinBotConnectionMode,
  detail: Schema.String,
  bot: DevinBotItem,
});
export type SendDevinBotMessageResult = typeof SendDevinBotMessageResult.Type;

export const DelegateTaskToDevinBotInput = Schema.Struct({
  taskId: Schema.String,
  extraInstructions: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(Schema.String)),
  includeTaskContext: Schema.optional(Schema.Boolean),
  bypassApproval: Schema.optional(Schema.Boolean),
  confirmCrossBoardMove: Schema.optional(Schema.Boolean),
});
export type DelegateTaskToDevinBotInput = typeof DelegateTaskToDevinBotInput.Type;

export const DelegateTaskToDevinBotResult = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.Literals(["dispatched", "approval_pending"]),
  detail: Schema.String,
  approvalId: Schema.optional(Schema.NullOr(Schema.String)),
  bot: DevinBotItem,
  session: Schema.optional(Schema.NullOr(DevinSessionItem)),
});
export type DelegateTaskToDevinBotResult = typeof DelegateTaskToDevinBotResult.Type;

export const DevinRunMode = Schema.Literals(["normal", "fast", "lite"]);
export type DevinRunMode = typeof DevinRunMode.Type;

export const T3CodeRuntimeMode = Schema.Literals([
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
]);
export type T3CodeRuntimeMode = typeof T3CodeRuntimeMode.Type;

export const CreateDevinSessionInput = Schema.Struct({
  provider: Schema.optional(CodingAgentProvider),
  taskId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  title: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  extraInstructions: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(Schema.String)),
  includeTaskContext: Schema.optional(Schema.Boolean),
  bypassApproval: Schema.optional(Schema.Boolean),
  playbookId: Schema.optional(Schema.String),
  devinMode: Schema.optional(DevinRunMode),
  t3EnvironmentId: Schema.optional(Schema.String),
  t3ProjectId: Schema.optional(Schema.String),
  t3ProviderInstanceId: Schema.optional(Schema.String),
  t3DriverKind: Schema.optional(Schema.String),
  t3Model: Schema.optional(Schema.String),
  t3RuntimeMode: Schema.optional(T3CodeRuntimeMode),
  t3InteractionMode: Schema.optional(Schema.Literals(["default", "plan"])),
  t3WorkspaceStrategy: Schema.optional(Schema.Literals(["root", "worktree"])),
  captureScreenshots: Schema.optional(Schema.Boolean),
});
export type CreateDevinSessionInput = typeof CreateDevinSessionInput.Type;

export const FetchDevinScreenshotsResult = Schema.Struct({
  ok: Schema.Boolean,
  session: DevinSessionItem,
  localPathsDetected: Schema.Number,
  expiresAt: Schema.String,
});
export type FetchDevinScreenshotsResult = typeof FetchDevinScreenshotsResult.Type;

export const SyncDevinOrgSessionsResult = Schema.Struct({
  imported: Schema.Number,
  updated: Schema.Number,
  totalRemote: Schema.Number,
  sessions: Schema.Array(DevinSessionItem),
});
export type SyncDevinOrgSessionsResult = typeof SyncDevinOrgSessionsResult.Type;

export const DevinPlaybookItem = Schema.Struct({
  playbookId: Schema.String,
  title: Schema.String,
  body: Schema.String,
  macro: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  createdAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(Schema.String),
});
export type DevinPlaybookItem = typeof DevinPlaybookItem.Type;

export const DevinPlaybookListResult = Schema.Struct({
  connected: Schema.Boolean,
  available: Schema.Boolean,
  version: Schema.NullOr(Schema.Literals(["v3", "v1"])),
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  integrationDisplayName: Schema.optional(Schema.NullOr(Schema.String)),
  orgId: Schema.optional(Schema.NullOr(Schema.String)),
  reason: Schema.NullOr(Schema.String),
  items: Schema.Array(DevinPlaybookItem),
});
export type DevinPlaybookListResult = typeof DevinPlaybookListResult.Type;

export const CreateDevinPlaybookInput = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  macro: Schema.optional(Schema.String),
});
export type CreateDevinPlaybookInput = typeof CreateDevinPlaybookInput.Type;

export const DevinAutomationTriggerType = Schema.Literals([
  "schedule",
  "github",
  "slack",
  "linear",
  "webhook",
  "other",
]);
export type DevinAutomationTriggerType = typeof DevinAutomationTriggerType.Type;

export const DevinAutomationItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  triggerType: DevinAutomationTriggerType,
  triggerSummary: Schema.String,
  playbookId: Schema.NullOr(Schema.String),
  prompt: Schema.NullOr(Schema.String),
  repos: Schema.Array(Schema.String),
  createdAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.NullOr(Schema.String),
  lastRunAt: Schema.NullOr(Schema.String),
});
export type DevinAutomationItem = typeof DevinAutomationItem.Type;

export const DevinAutomationListResult = Schema.Struct({
  connected: Schema.Boolean,
  available: Schema.Boolean,
  version: Schema.NullOr(Schema.Literals(["v3", "v1"])),
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  integrationDisplayName: Schema.optional(Schema.NullOr(Schema.String)),
  orgId: Schema.optional(Schema.NullOr(Schema.String)),
  reason: Schema.NullOr(Schema.String),
  items: Schema.Array(DevinAutomationItem),
});
export type DevinAutomationListResult = typeof DevinAutomationListResult.Type;

export const CreateDevinAutomationInput = Schema.Struct({
  name: Schema.String,
  description: Schema.optional(Schema.String),
  triggerType: Schema.Literals(["schedule", "webhook", "github", "slack"]),
  cronExpression: Schema.optional(Schema.String),
  timezone: Schema.optional(Schema.String),
  prompt: Schema.String,
  playbookId: Schema.optional(Schema.String),
  repos: Schema.optional(Schema.Array(Schema.String)),
  enabled: Schema.optional(Schema.Boolean),
});
export type CreateDevinAutomationInput = typeof CreateDevinAutomationInput.Type;

export const UpdateDevinAutomationInput = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  enabled: Schema.optional(Schema.Boolean),
});
export type UpdateDevinAutomationInput = typeof UpdateDevinAutomationInput.Type;

export const DevinRepositorySource = Schema.Literals([
  "devin",
  "github",
  "project_default",
  "history",
]);
export type DevinRepositorySource = typeof DevinRepositorySource.Type;

export const DevinRepositoryOption = Schema.Struct({
  fullName: Schema.String,
  name: Schema.String,
  owner: Schema.String,
  source: DevinRepositorySource,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  language: Schema.optional(Schema.NullOr(Schema.String)),
  isPrivate: Schema.optional(Schema.Boolean),
});
export type DevinRepositoryOption = typeof DevinRepositoryOption.Type;

export const DevinRepositoriesResult = Schema.Struct({
  items: Schema.Array(DevinRepositoryOption),
  defaultRepos: Schema.Array(Schema.String),
  sources: Schema.Array(Schema.String),
  filteredByBoard: Schema.optional(Schema.Boolean),
  warning: Schema.NullOr(Schema.String),
});
export type DevinRepositoriesResult = typeof DevinRepositoriesResult.Type;

// ────────────────────────────────────────────────────────────────────────────
// Background Jobs & Live Runs Activity
// ────────────────────────────────────────────────────────────────────────────

export const BackgroundJobKind = Schema.Literals([
  "task_sync",
  "github_sync",
  "meeting_import",
  "worklog_index",
  "devin_sync",
  "devin_bot_sync",
  "agent_run",
  "export",
]);
export type BackgroundJobKind = typeof BackgroundJobKind.Type;

export const BackgroundJobStatus = Schema.Literals([
  "queued",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
]);
export type BackgroundJobStatus = typeof BackgroundJobStatus.Type;

export const BackgroundJobItem = Schema.Struct({
  id: Schema.String,
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  kind: BackgroundJobKind,
  title: Schema.String,
  sourceProvider: Schema.NullOr(Schema.String),
  integrationId: Schema.NullOr(Schema.String),
  externalRunId: Schema.NullOr(Schema.String),
  status: BackgroundJobStatus,
  stage: Schema.NullOr(Schema.String),
  progressCurrent: Schema.NullOr(Schema.Number),
  progressTotal: Schema.NullOr(Schema.Number),
  resultSummary: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  actionUrl: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  updatedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
});
export type BackgroundJobItem = typeof BackgroundJobItem.Type;

export const DismissBackgroundJobResult = Schema.Struct({
  ok: Schema.Boolean,
  id: Schema.String,
});
export type DismissBackgroundJobResult = typeof DismissBackgroundJobResult.Type;

export const ClearBackgroundJobsInput = Schema.Struct({
  status: Schema.optional(Schema.Literals(["failed", "finished"])),
  projectId: Schema.optional(Schema.String),
});
export type ClearBackgroundJobsInput = typeof ClearBackgroundJobsInput.Type;

export const ClearBackgroundJobsResult = Schema.Struct({
  ok: Schema.Boolean,
  deleted: Schema.Number,
});
export type ClearBackgroundJobsResult = typeof ClearBackgroundJobsResult.Type;

export const LiveActivitySummary = Schema.Struct({
  runningCount: Schema.Number,
  waitingCount: Schema.Number,
  activeJobCount: Schema.Number,
  activeDevinCount: Schema.Number,
  devinConnected: Schema.Boolean,
  devinApiVersion: Schema.NullOr(Schema.Literals(["v3", "v1"])),
  jobs: Schema.Array(BackgroundJobItem),
  devinSessions: Schema.Array(DevinSessionItem),
  devinBots: Schema.optional(Schema.Array(DevinBotItem)),
  botNeedsYouCount: Schema.optional(Schema.Number),
  recentAgentRuns: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      scheduleId: Schema.NullOr(Schema.String),
      trigger: Schema.Literals(["scheduled", "manual"]),
      status: Schema.Literals(["running", "completed", "failed"]),
      summary: Schema.String,
      provider: Schema.String,
      model: Schema.String,
      error: Schema.NullOr(Schema.String),
      startedAt: Schema.String,
      finishedAt: Schema.NullOr(Schema.String),
    }),
  ),
});
export type LiveActivitySummary = typeof LiveActivitySummary.Type;

export const SendDevinMessageInput = Schema.Struct({
  message: Schema.String,
  attachmentUrls: Schema.optional(Schema.Array(Schema.String)),
  t3SendMode: Schema.optional(Schema.Literals(["auto", "queue", "steer", "restart"])),
  captureScreenshots: Schema.optional(Schema.Boolean),
});
export type SendDevinMessageInput = typeof SendDevinMessageInput.Type;

export const DevinAttachment = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  name: Schema.String,
  contentType: Schema.NullOr(Schema.String),
  isImage: Schema.Boolean,
  fileSize: Schema.optional(Schema.NullOr(Schema.Number)),
  width: Schema.optional(Schema.NullOr(Schema.Number)),
  height: Schema.optional(Schema.NullOr(Schema.Number)),
});
export type DevinAttachment = typeof DevinAttachment.Type;

export const DevinMessage = Schema.Struct({
  eventId: Schema.String,
  source: Schema.Literals(["devin", "user", "system"]),
  message: Schema.String,
  createdAt: Schema.String,
  username: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.String),
  attachments: Schema.Array(DevinAttachment),
});
export type DevinMessage = typeof DevinMessage.Type;

export const DevinSessionFeed = Schema.Struct({
  session: DevinSessionItem,
  messages: Schema.Array(DevinMessage),
  attachments: Schema.Array(DevinAttachment),
});
export type DevinSessionFeed = typeof DevinSessionFeed.Type;

export const DevinBotFeed = Schema.Struct({
  bot: DevinBotItem,
  messages: Schema.Array(DevinMessage),
  attachments: Schema.Array(DevinAttachment),
  children: Schema.Array(DevinSessionItem),
});
export type DevinBotFeed = typeof DevinBotFeed.Type;

// ────────────────────────────────────────────────────────────────────────────
// In-App Notifications
// ────────────────────────────────────────────────────────────────────────────

export const NotificationKind = Schema.Literals([
  "briefing",
  "reminder",
  "devin",
  "slack",
  "agent",
  "system",
  "approval",
]);
export type NotificationKind = typeof NotificationKind.Type;

export const AppNotification = Schema.Struct({
  id: Schema.String,
  kind: NotificationKind,
  title: Schema.String,
  body: Schema.String,
  actionUrl: Schema.NullOr(Schema.String),
  relatedTaskId: Schema.NullOr(Schema.String),
  metadataJson: Schema.NullOr(Schema.String),
  isRead: Schema.Boolean,
  readAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type AppNotification = typeof AppNotification.Type;

export const NotificationListResult = Schema.Struct({
  items: Schema.Array(AppNotification),
  unreadCount: Schema.Number,
});
export type NotificationListResult = typeof NotificationListResult.Type;

export const CreateNotificationInput = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  kind: Schema.optional(NotificationKind),
  actionUrl: Schema.optional(Schema.NullOr(Schema.String)),
  relatedTaskId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type CreateNotificationInput = typeof CreateNotificationInput.Type;

// ────────────────────────────────────────────────────────────────────────────
// Scheduled Autonomous Agents & Slack Reminders
// ────────────────────────────────────────────────────────────────────────────

export const AgentCadence = Schema.Literals(["daily", "weekdays", "weekly", "hourly"]);
export type AgentCadence = typeof AgentCadence.Type;

export const AgentScheduleItem = Schema.Struct({
  id: Schema.String,
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  description: Schema.String,
  prompt: Schema.String,
  cadence: AgentCadence,
  runTime: Schema.String,
  dayOfWeek: Schema.NullOr(Schema.Number),
  timezone: Schema.String,
  enabled: Schema.Boolean,
  allowInAppNotify: Schema.Boolean,
  allowSlackReminder: Schema.Boolean,
  allowDevinFix: Schema.Boolean,
  targetDevinBotId: Schema.optional(Schema.NullOr(Schema.String)),
  allowCreateTask: Schema.Boolean,
  requireSlackApproval: Schema.optional(Schema.Boolean),
  slackTarget: Schema.NullOr(Schema.String),
  lastRunAt: Schema.NullOr(Schema.String),
  nextRunAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type AgentScheduleItem = typeof AgentScheduleItem.Type;

export const CreateAgentScheduleInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.String,
  description: Schema.optional(Schema.String),
  prompt: Schema.String,
  cadence: Schema.optional(AgentCadence),
  runTime: Schema.optional(Schema.String),
  dayOfWeek: Schema.optional(Schema.NullOr(Schema.Number)),
  timezone: Schema.optional(Schema.String),
  enabled: Schema.optional(Schema.Boolean),
  allowInAppNotify: Schema.optional(Schema.Boolean),
  allowSlackReminder: Schema.optional(Schema.Boolean),
  allowDevinFix: Schema.optional(Schema.Boolean),
  targetDevinBotId: Schema.optional(Schema.NullOr(Schema.String)),
  allowCreateTask: Schema.optional(Schema.Boolean),
  requireSlackApproval: Schema.optional(Schema.Boolean),
  slackTarget: Schema.optional(Schema.NullOr(Schema.String)),
});
export type CreateAgentScheduleInput = typeof CreateAgentScheduleInput.Type;

export const UpdateAgentScheduleInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  cadence: Schema.optional(AgentCadence),
  runTime: Schema.optional(Schema.String),
  dayOfWeek: Schema.optional(Schema.NullOr(Schema.Number)),
  timezone: Schema.optional(Schema.String),
  enabled: Schema.optional(Schema.Boolean),
  allowInAppNotify: Schema.optional(Schema.Boolean),
  allowSlackReminder: Schema.optional(Schema.Boolean),
  allowDevinFix: Schema.optional(Schema.Boolean),
  targetDevinBotId: Schema.optional(Schema.NullOr(Schema.String)),
  allowCreateTask: Schema.optional(Schema.Boolean),
  requireSlackApproval: Schema.optional(Schema.Boolean),
  slackTarget: Schema.optional(Schema.NullOr(Schema.String)),
});
export type UpdateAgentScheduleInput = typeof UpdateAgentScheduleInput.Type;

export const AgentActionRecord = Schema.Struct({
  kind: Schema.Literals([
    "notification",
    "slack_reminder",
    "devin_session",
    "devin_bot_delegation",
    "task_created",
    "approval_requested",
  ]),
  title: Schema.String,
  detail: Schema.String,
  targetUrl: Schema.NullOr(Schema.String),
});
export type AgentActionRecord = typeof AgentActionRecord.Type;

export const AgentRunItem = Schema.Struct({
  id: Schema.String,
  scheduleId: Schema.NullOr(Schema.String),
  trigger: Schema.Literals(["scheduled", "manual"]),
  status: Schema.Literals(["running", "completed", "failed"]),
  summary: Schema.String,
  actions: Schema.Array(AgentActionRecord),
  provider: Schema.String,
  model: Schema.String,
  error: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
});
export type AgentRunItem = typeof AgentRunItem.Type;

export const RunAdHocAgentInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  prompt: Schema.String,
  allowInAppNotify: Schema.optional(Schema.Boolean),
  allowSlackReminder: Schema.optional(Schema.Boolean),
  allowDevinFix: Schema.optional(Schema.Boolean),
  allowCreateTask: Schema.optional(Schema.Boolean),
  requireSlackApproval: Schema.optional(Schema.Boolean),
  slackTarget: Schema.optional(Schema.NullOr(Schema.String)),
});
export type RunAdHocAgentInput = typeof RunAdHocAgentInput.Type;

export const SendSlackReminderInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  target: Schema.optional(Schema.String),
  message: Schema.String,
  taskId: Schema.optional(Schema.String),
  includeTaskLink: Schema.optional(Schema.Boolean),
  includeLinkedPrs: Schema.optional(Schema.Boolean),
  includeDevinSessions: Schema.optional(Schema.Boolean),
  prIds: Schema.optional(Schema.Array(Schema.String)),
  devinSessionIds: Schema.optional(Schema.Array(Schema.String)),
  sendAsDm: Schema.optional(Schema.Boolean),
  contextLabel: Schema.optional(Schema.String),
});
export type SendSlackReminderInput = typeof SendSlackReminderInput.Type;

export const SendSlackReminderResult = Schema.Struct({
  ok: Schema.Boolean,
  channel: Schema.String,
  resolvedTarget: Schema.String,
  deliveryMode: Schema.Literals(["bot_api", "webhook"]),
  formattedText: Schema.optional(Schema.String),
});
export type SendSlackReminderResult = typeof SendSlackReminderResult.Type;

export const SlackTargetOptionSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(["channel", "user"]),
  handle: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
});
export type SlackTargetOptionSchema = typeof SlackTargetOptionSchema.Type;

export const SlackWorkspaceSummary = Schema.Struct({
  integrationId: Schema.String,
  displayName: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  teamName: Schema.NullOr(Schema.String),
  deliveryMode: Schema.Literals(["bot_api", "webhook", "none"]),
  scope: IntegrationScope,
  ownerProjectId: Schema.NullOr(Schema.String),
  boundProjectIds: Schema.Array(Schema.String),
  defaultTarget: Schema.NullOr(Schema.String),
  linked: Schema.Boolean,
  slackDisplayName: Schema.NullOr(Schema.String),
  signingSecretConfigured: Schema.Boolean,
});
export type SlackWorkspaceSummary = typeof SlackWorkspaceSummary.Type;

export const SlackTargetsResult = Schema.Struct({
  connected: Schema.Boolean,
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  integrationDisplayName: Schema.optional(Schema.NullOr(Schema.String)),
  teamId: Schema.optional(Schema.NullOr(Schema.String)),
  teamName: Schema.optional(Schema.NullOr(Schema.String)),
  isProjectBound: Schema.optional(Schema.Boolean),
  defaultTarget: Schema.NullOr(Schema.String),
  selfEmail: Schema.optional(Schema.NullOr(Schema.String)),
  deliveryMode: Schema.optional(Schema.Literals(["bot_api", "webhook", "none"])),
  channels: Schema.Array(SlackTargetOptionSchema),
  users: Schema.Array(SlackTargetOptionSchema),
  availableWorkspaces: Schema.optional(Schema.Array(SlackWorkspaceSummary)),
});
export type SlackTargetsResult = typeof SlackTargetsResult.Type;

export const SpotifyNowPlaying = Schema.Struct({
  isPlaying: Schema.Boolean,
  itemType: Schema.Literals(["track", "episode"]),
  id: Schema.String,
  name: Schema.String,
  artists: Schema.String,
  albumName: Schema.String,
  albumImageUrl: Schema.NullOr(Schema.String),
  durationMs: Schema.Number,
  progressMs: Schema.Number,
  uri: Schema.String,
  externalUrl: Schema.String,
  deviceId: Schema.NullOr(Schema.String),
  deviceName: Schema.NullOr(Schema.String),
  volumePercent: Schema.NullOr(Schema.Number),
  contextUri: Schema.NullOr(Schema.String),
  recentlyPlayed: Schema.Boolean,
});
export type SpotifyNowPlaying = typeof SpotifyNowPlaying.Type;

export const SpotifyPlaylistItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  uri: Schema.String,
  externalUrl: Schema.String,
  embedUrl: Schema.String,
  imageUrl: Schema.NullOr(Schema.String),
  trackCount: Schema.Number,
  ownerName: Schema.NullOr(Schema.String),
});
export type SpotifyPlaylistItem = typeof SpotifyPlaylistItem.Type;

export const SpotifyDeviceItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  type: Schema.String,
  isActive: Schema.Boolean,
  volumePercent: Schema.NullOr(Schema.Number),
});
export type SpotifyDeviceItem = typeof SpotifyDeviceItem.Type;

export const SpotifyFocusPreset = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  url: Schema.String,
  embedUrl: Schema.String,
  uri: Schema.String,
});
export type SpotifyFocusPreset = typeof SpotifyFocusPreset.Type;

export const SpotifyUserPrefs = Schema.Struct({
  embedUrl: Schema.NullOr(Schema.String),
  embedOpenUrl: Schema.NullOr(Schema.String),
  embedTitle: Schema.NullOr(Schema.String),
  embedImageUrl: Schema.NullOr(Schema.String),
  embedUri: Schema.NullOr(Schema.String),
  shareWithTeam: Schema.Boolean,
  autoPauseOnBreathing: Schema.Boolean,
  syncSlackStatus: Schema.Boolean,
  focusPresets: Schema.Array(SpotifyFocusPreset),
});
export type SpotifyUserPrefs = typeof SpotifyUserPrefs.Type;

export const SpotifyStateResult = Schema.Struct({
  connected: Schema.Boolean,
  oauthConfigured: Schema.Boolean,
  authMode: Schema.Literals(["oauth", "embed", "none"]),
  displayName: Schema.NullOr(Schema.String),
  product: Schema.Literals(["premium", "free", "open", "unknown"]),
  canControlPlayback: Schema.Boolean,
  needsReconnect: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  nowPlaying: Schema.NullOr(SpotifyNowPlaying),
  playlists: Schema.Array(SpotifyPlaylistItem),
  devices: Schema.Array(SpotifyDeviceItem),
  prefs: SpotifyUserPrefs,
});
export type SpotifyStateResult = typeof SpotifyStateResult.Type;

export const SpotifyControlInput = Schema.Struct({
  action: Schema.Literals([
    "play",
    "pause",
    "next",
    "previous",
    "seek",
    "volume",
    "transfer",
    "play_uri",
  ]),
  positionMs: Schema.optional(Schema.Number),
  volumePercent: Schema.optional(Schema.Number),
  deviceId: Schema.optional(Schema.String),
  uri: Schema.optional(Schema.String),
});
export type SpotifyControlInput = typeof SpotifyControlInput.Type;

export const SpotifyUpdatePrefsInput = Schema.Struct({
  spotifyUrl: Schema.optional(Schema.NullOr(Schema.String)),
  shareWithTeam: Schema.optional(Schema.Boolean),
  autoPauseOnBreathing: Schema.optional(Schema.Boolean),
  syncSlackStatus: Schema.optional(Schema.Boolean),
  activePresetId: Schema.optional(Schema.String),
});
export type SpotifyUpdatePrefsInput = typeof SpotifyUpdatePrefsInput.Type;

export const SpotifyLogSessionInput = Schema.Struct({
  date: DateIso,
  kind: Schema.Literals(["track", "podcast_timestamp", "focus_sprint"]),
  trackName: Schema.String,
  artists: Schema.optional(Schema.String),
  playlistName: Schema.optional(Schema.String),
  externalUrl: Schema.optional(Schema.NullOr(Schema.String)),
  timestampSec: Schema.optional(Schema.Number),
  focusMinutes: Schema.optional(Schema.Number),
  taskId: Schema.optional(Schema.NullOr(Schema.String)),
  taskTitle: Schema.optional(Schema.NullOr(Schema.String)),
  appendToWorklog: Schema.optional(Schema.Boolean),
  addHoursToWorklog: Schema.optional(Schema.Boolean),
});
export type SpotifyLogSessionInput = typeof SpotifyLogSessionInput.Type;

export const SpotifyLogSessionResult = Schema.Struct({
  ok: Schema.Boolean,
  worklogUpdated: Schema.Boolean,
  noteLine: Schema.String,
});
export type SpotifyLogSessionResult = typeof SpotifyLogSessionResult.Type;

export const SpotifySessionLogEntry = Schema.Struct({
  id: Schema.String,
  date: DateIso,
  kind: Schema.Literals(["track", "podcast_timestamp", "focus_sprint"]),
  trackName: Schema.String,
  artists: Schema.String,
  playlistName: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
  focusMinutes: Schema.Number,
  taskTitle: Schema.NullOr(Schema.String),
  loggedAt: Schema.String,
});
export type SpotifySessionLogEntry = typeof SpotifySessionLogEntry.Type;

export const SpotifyInsightsResult = Schema.Struct({
  month: Schema.String,
  totalFocusMinutes: Schema.Number,
  totalSprints: Schema.Number,
  loggedSoundtrackDays: Schema.Number,
  avgHoursOnSoundtrackDays: Schema.Number,
  topMoodOnSoundtrackDays: Schema.NullOr(Mood),
  topSoundtracks: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      artists: Schema.String,
      count: Schema.Number,
      focusMinutes: Schema.Number,
      externalUrl: Schema.NullOr(Schema.String),
    }),
  ),
  recentSessions: Schema.Array(SpotifySessionLogEntry),
});
export type SpotifyInsightsResult = typeof SpotifyInsightsResult.Type;

export const SpotifyTeamVibeEntry = Schema.Struct({
  userId: Schema.String,
  userName: Schema.String,
  trackName: Schema.String,
  artists: Schema.String,
  albumImageUrl: Schema.NullOr(Schema.String),
  externalUrl: Schema.NullOr(Schema.String),
  isPlaying: Schema.Boolean,
  taskTitle: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type SpotifyTeamVibeEntry = typeof SpotifyTeamVibeEntry.Type;

export const SpotifyTeamPlaylist = Schema.Struct({
  title: Schema.String,
  openUrl: Schema.String,
  embedUrl: Schema.String,
  imageUrl: Schema.NullOr(Schema.String),
  updatedByName: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type SpotifyTeamPlaylist = typeof SpotifyTeamPlaylist.Type;

export const SpotifyTeamVibesResult = Schema.Struct({
  organizationId: Schema.NullOr(Schema.String),
  vibes: Schema.Array(SpotifyTeamVibeEntry),
  teamPlaylist: Schema.NullOr(SpotifyTeamPlaylist),
});
export type SpotifyTeamVibesResult = typeof SpotifyTeamVibesResult.Type;

export const UpdateTeamPlaylistInput = Schema.Struct({
  spotifyUrl: Schema.NullOr(Schema.String),
  title: Schema.optional(Schema.String),
});
export type UpdateTeamPlaylistInput = typeof UpdateTeamPlaylistInput.Type;

export const AlexaSummaryMode = Schema.Literals(["fast", "standup"]);
export type AlexaSummaryMode = typeof AlexaSummaryMode.Type;

export const AlexaActivityEvent = Schema.Struct({
  id: Schema.String,
  intent: Schema.String,
  spokenSummary: Schema.String,
  latencyMs: Schema.Number,
  cached: Schema.Boolean,
  createdAt: Schema.String,
});
export type AlexaActivityEvent = typeof AlexaActivityEvent.Type;

export const AlexaPrefs = Schema.Struct({
  requireDevinConfirmation: Schema.Boolean,
  preferCachedSummary: Schema.Boolean,
  summaryMode: AlexaSummaryMode,
  skillId: Schema.NullOr(Schema.String),
  deviceLabel: Schema.NullOr(Schema.String),
});
export type AlexaPrefs = typeof AlexaPrefs.Type;

export const AlexaStatusResult = Schema.Struct({
  linked: Schema.Boolean,
  linkedAt: Schema.NullOr(Schema.String),
  alexaUserIdSuffix: Schema.NullOr(Schema.String),
  lastUsedAt: Schema.NullOr(Schema.String),
  lastIntent: Schema.NullOr(Schema.String),
  devinConnected: Schema.Boolean,
  activePairingCode: Schema.NullOr(Schema.String),
  pairingCodeExpiresAt: Schema.NullOr(Schema.String),
  webhookUrl: Schema.String,
  oauthAuthorizeUrl: Schema.String,
  oauthTokenUrl: Schema.String,
  prefs: AlexaPrefs,
  recentEvents: Schema.Array(AlexaActivityEvent),
});
export type AlexaStatusResult = typeof AlexaStatusResult.Type;

export const AlexaPairCodeResult = Schema.Struct({
  code: Schema.String,
  expiresAt: Schema.String,
  expiresInSeconds: Schema.Number,
  voicePrompt: Schema.String,
});
export type AlexaPairCodeResult = typeof AlexaPairCodeResult.Type;

export const AlexaUpdatePrefsInput = Schema.Struct({
  requireDevinConfirmation: Schema.optional(Schema.Boolean),
  preferCachedSummary: Schema.optional(Schema.Boolean),
  summaryMode: Schema.optional(AlexaSummaryMode),
  skillId: Schema.optional(Schema.NullOr(Schema.String)),
  deviceLabel: Schema.optional(Schema.NullOr(Schema.String)),
});
export type AlexaUpdatePrefsInput = typeof AlexaUpdatePrefsInput.Type;

export const AlexaSimulateIntent = Schema.Literals([
  "GetSummaryIntent",
  "ListTasksIntent",
  "AddTaskIntent",
  "CompleteTaskIntent",
  "LogWorkIntent",
  "SyncSourcesIntent",
  "DelegateToDevinIntent",
  "DevinStatusIntent",
  "AskBrainIntent",
  "AMAZON.YesIntent",
  "AMAZON.NoIntent",
]);
export type AlexaSimulateIntent = typeof AlexaSimulateIntent.Type;

export const AlexaSimulateInput = Schema.Struct({
  intent: AlexaSimulateIntent,
  query: Schema.optional(Schema.String),
  taskTitle: Schema.optional(Schema.String),
  priority: Schema.optional(Schema.String),
  hours: Schema.optional(Schema.Number),
  note: Schema.optional(Schema.String),
  sessionAttributesJson: Schema.optional(Schema.String),
});
export type AlexaSimulateInput = typeof AlexaSimulateInput.Type;

export const AlexaSimulateResult = Schema.Struct({
  intent: Schema.String,
  speechText: Schema.String,
  cardTitle: Schema.String,
  cardContent: Schema.String,
  shouldEndSession: Schema.Boolean,
  latencyMs: Schema.Number,
  cached: Schema.Boolean,
  pendingConfirmation: Schema.Boolean,
  sessionAttributesJson: Schema.NullOr(Schema.String),
});
export type AlexaSimulateResult = typeof AlexaSimulateResult.Type;

// ────────────────────────────────────────────────────────────────────────────
// Interactive Slack Bot, Unified Approval Engine & Auto-Post Channel Updates
// ────────────────────────────────────────────────────────────────────────────

export const ApprovalKind = Schema.Literals([
  "devin_launch",
  "devin_bot_action",
  "standup_post",
  "agent_action",
  "task_batch",
  "leave_request",
  "task_signoff",
  "custom",
]);
export type ApprovalKind = typeof ApprovalKind.Type;

export const ApprovalStatus = Schema.Literals([
  "pending",
  "approved",
  "rejected",
  "changes_requested",
  "expired",
  "cancelled",
]);
export type ApprovalStatus = typeof ApprovalStatus.Type;

export const ApprovalRequestItem = Schema.Struct({
  id: Schema.String,
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  projectName: Schema.optional(Schema.NullOr(Schema.String)),
  projectColor: Schema.optional(Schema.NullOr(Schema.String)),
  requesterUserId: Schema.String,
  requesterName: Schema.String,
  approverUserId: Schema.NullOr(Schema.String),
  approverSlackUserId: Schema.NullOr(Schema.String),
  approverLabel: Schema.NullOr(Schema.String),
  kind: ApprovalKind,
  status: ApprovalStatus,
  title: Schema.String,
  summary: Schema.String,
  payloadJson: Schema.String,
  decisionNote: Schema.NullOr(Schema.String),
  decidedByUserId: Schema.NullOr(Schema.String),
  decidedBySlackUserId: Schema.NullOr(Schema.String),
  decidedAt: Schema.NullOr(Schema.String),
  expiresAt: Schema.NullOr(Schema.String),
  slackChannelId: Schema.NullOr(Schema.String),
  slackMessageTs: Schema.NullOr(Schema.String),
  relatedTaskId: Schema.NullOr(Schema.String),
  executionResultJson: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ApprovalRequestItem = typeof ApprovalRequestItem.Type;

export const ApprovalListResult = Schema.Struct({
  pendingForMe: Schema.Array(ApprovalRequestItem),
  requestedByMe: Schema.Array(ApprovalRequestItem),
  recentHistory: Schema.Array(ApprovalRequestItem),
});
export type ApprovalListResult = typeof ApprovalListResult.Type;

export const CreateApprovalRequestInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  kind: ApprovalKind,
  title: Schema.String,
  summary: Schema.optional(Schema.String),
  approverSlackUserId: Schema.optional(Schema.NullOr(Schema.String)),
  approverEmail: Schema.optional(Schema.NullOr(Schema.String)),
  targetChannel: Schema.optional(Schema.NullOr(Schema.String)),
  relatedTaskId: Schema.optional(Schema.NullOr(Schema.String)),
  payloadJson: Schema.optional(Schema.String),
  expiresInHours: Schema.optional(Schema.Number),
});
export type CreateApprovalRequestInput = typeof CreateApprovalRequestInput.Type;

export const DecideApprovalInput = Schema.Struct({
  decision: Schema.Literals(["approved", "rejected", "changes_requested", "cancelled"]),
  note: Schema.optional(Schema.String),
  overridePrompt: Schema.optional(Schema.String),
});
export type DecideApprovalInput = typeof DecideApprovalInput.Type;

export const SlackAutoUpdateFormat = Schema.Literals(["standup", "eod_summary", "weekly_digest"]);
export type SlackAutoUpdateFormat = typeof SlackAutoUpdateFormat.Type;

export const SlackAutoUpdateCadence = Schema.Literals(["daily", "weekdays", "weekly"]);
export type SlackAutoUpdateCadence = typeof SlackAutoUpdateCadence.Type;

export const SlackAutoUpdateLeaveBehavior = Schema.Literals(["skip", "post_ooo"]);
export type SlackAutoUpdateLeaveBehavior = typeof SlackAutoUpdateLeaveBehavior.Type;

export const SlackAutoUpdateItem = Schema.Struct({
  id: Schema.String,
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  communicationProfile: Schema.optional(
    Schema.Literals(["office_standup", "client_update", "devlog", "async_handoff"]),
  ),
  name: Schema.String,
  targetChannel: Schema.String,
  format: SlackAutoUpdateFormat,
  cadence: SlackAutoUpdateCadence,
  runTime: Schema.String,
  dayOfWeek: Schema.NullOr(Schema.Number),
  timezone: Schema.String,
  requireApproval: Schema.Boolean,
  skipIfEmpty: Schema.Boolean,
  onLeaveBehavior: SlackAutoUpdateLeaveBehavior,
  alsoPostTeamFeed: Schema.Boolean,
  enabled: Schema.Boolean,
  lastRunAt: Schema.NullOr(Schema.String),
  nextRunAt: Schema.NullOr(Schema.String),
  lastStatus: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type SlackAutoUpdateItem = typeof SlackAutoUpdateItem.Type;

export const CreateSlackAutoUpdateInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  communicationProfile: Schema.optional(
    Schema.Literals(["office_standup", "client_update", "devlog", "async_handoff"]),
  ),
  name: Schema.String,
  targetChannel: Schema.String,
  format: Schema.optional(SlackAutoUpdateFormat),
  cadence: Schema.optional(SlackAutoUpdateCadence),
  runTime: Schema.optional(Schema.String),
  dayOfWeek: Schema.optional(Schema.NullOr(Schema.Number)),
  timezone: Schema.optional(Schema.String),
  requireApproval: Schema.optional(Schema.Boolean),
  skipIfEmpty: Schema.optional(Schema.Boolean),
  onLeaveBehavior: Schema.optional(SlackAutoUpdateLeaveBehavior),
  alsoPostTeamFeed: Schema.optional(Schema.Boolean),
  enabled: Schema.optional(Schema.Boolean),
});
export type CreateSlackAutoUpdateInput = typeof CreateSlackAutoUpdateInput.Type;

export const UpdateSlackAutoUpdateInput = Schema.Struct({
  projectId: Schema.optional(Schema.NullOr(Schema.String)),
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  communicationProfile: Schema.optional(
    Schema.Literals(["office_standup", "client_update", "devlog", "async_handoff"]),
  ),
  name: Schema.optional(Schema.String),
  targetChannel: Schema.optional(Schema.String),
  format: Schema.optional(SlackAutoUpdateFormat),
  cadence: Schema.optional(SlackAutoUpdateCadence),
  runTime: Schema.optional(Schema.String),
  dayOfWeek: Schema.optional(Schema.NullOr(Schema.Number)),
  timezone: Schema.optional(Schema.String),
  requireApproval: Schema.optional(Schema.Boolean),
  skipIfEmpty: Schema.optional(Schema.Boolean),
  onLeaveBehavior: Schema.optional(SlackAutoUpdateLeaveBehavior),
  alsoPostTeamFeed: Schema.optional(Schema.Boolean),
  enabled: Schema.optional(Schema.Boolean),
});
export type UpdateSlackAutoUpdateInput = typeof UpdateSlackAutoUpdateInput.Type;

export const RunSlackAutoUpdateResult = Schema.Struct({
  ok: Schema.Boolean,
  posted: Schema.Boolean,
  approvalId: Schema.NullOr(Schema.String),
  targetChannel: Schema.String,
  previewText: Schema.String,
  skippedReason: Schema.NullOr(Schema.String),
});
export type RunSlackAutoUpdateResult = typeof RunSlackAutoUpdateResult.Type;

export const SlackBotPrefs = Schema.Struct({
  requireDevinApproval: Schema.Boolean,
  requireStandupApproval: Schema.Boolean,
  requireAgentApproval: Schema.Boolean,
  enableAppHome: Schema.Boolean,
  enableDmBrain: Schema.Boolean,
  eodCheckinEnabled: Schema.Boolean,
  eodCheckinTime: Schema.String,
  eodCheckinTimezone: Schema.String,
  defaultChannel: Schema.NullOr(Schema.String),
  signingSecretConfigured: Schema.Boolean,
});
export type SlackBotPrefs = typeof SlackBotPrefs.Type;

export const SlackBotActivityEvent = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  summary: Schema.String,
  latencyMs: Schema.Number,
  createdAt: Schema.String,
});
export type SlackBotActivityEvent = typeof SlackBotActivityEvent.Type;

export const SlackBotStatusResult = Schema.Struct({
  slackConnected: Schema.Boolean,
  selectedIntegrationId: Schema.optional(Schema.NullOr(Schema.String)),
  oauthConfigured: Schema.Boolean,
  oauthInstallUrl: Schema.String,
  deliveryMode: Schema.Literals(["bot_api", "webhook", "none"]),
  linked: Schema.Boolean,
  linkedAt: Schema.NullOr(Schema.String),
  slackTeamId: Schema.NullOr(Schema.String),
  slackTeamName: Schema.NullOr(Schema.String),
  slackUserId: Schema.NullOr(Schema.String),
  slackDisplayName: Schema.NullOr(Schema.String),
  slackEmail: Schema.NullOr(Schema.String),
  activePairingCode: Schema.NullOr(Schema.String),
  pairingCodeExpiresAt: Schema.NullOr(Schema.String),
  pendingApprovalsCount: Schema.Number,
  autoUpdatesCount: Schema.Number,
  eventsUrl: Schema.String,
  commandsUrl: Schema.String,
  interactionsUrl: Schema.String,
  oauthRedirectUrl: Schema.String,
  manifestYaml: Schema.String,
  manifestCreateUrl: Schema.String,
  prefs: SlackBotPrefs,
  recentEvents: Schema.Array(SlackBotActivityEvent),
  workspaces: Schema.optional(Schema.Array(SlackWorkspaceSummary)),
});
export type SlackBotStatusResult = typeof SlackBotStatusResult.Type;

export const SlackBotPairCodeResult = Schema.Struct({
  code: Schema.String,
  expiresAt: Schema.String,
  expiresInSeconds: Schema.Number,
  slackCommand: Schema.String,
});
export type SlackBotPairCodeResult = typeof SlackBotPairCodeResult.Type;

export const SlackBotUpdatePrefsInput = Schema.Struct({
  integrationId: Schema.optional(Schema.NullOr(Schema.String)),
  requireDevinApproval: Schema.optional(Schema.Boolean),
  requireStandupApproval: Schema.optional(Schema.Boolean),
  requireAgentApproval: Schema.optional(Schema.Boolean),
  enableAppHome: Schema.optional(Schema.Boolean),
  enableDmBrain: Schema.optional(Schema.Boolean),
  eodCheckinEnabled: Schema.optional(Schema.Boolean),
  eodCheckinTime: Schema.optional(Schema.String),
  eodCheckinTimezone: Schema.optional(Schema.String),
  defaultChannel: Schema.optional(Schema.NullOr(Schema.String)),
  signingSecret: Schema.optional(Schema.NullOr(Schema.String)),
});
export type SlackBotUpdatePrefsInput = typeof SlackBotUpdatePrefsInput.Type;

export const SlackBotSimulateInput = Schema.Struct({
  mode: Schema.Literals(["command", "dm", "app_home"]),
  text: Schema.optional(Schema.String),
  channelName: Schema.optional(Schema.String),
});
export type SlackBotSimulateInput = typeof SlackBotSimulateInput.Type;

export const SlackBotSimulateResult = Schema.Struct({
  ok: Schema.Boolean,
  mode: Schema.String,
  responseText: Schema.String,
  blocksJson: Schema.String,
  createdApprovalId: Schema.NullOr(Schema.String),
  createdTaskId: Schema.NullOr(Schema.String),
  latencyMs: Schema.Number,
});
export type SlackBotSimulateResult = typeof SlackBotSimulateResult.Type;

// ────────────────────────────────────────────────────────────────────────────
// Personal Projects / Boards, Scoped Integrations & Audience Communication
// ────────────────────────────────────────────────────────────────────────────

export const ProjectKind = Schema.Literals(["office", "freelance", "hobby", "personal", "custom"]);
export type ProjectKind = typeof ProjectKind.Type;

export const CommunicationProfile = Schema.Literals([
  "office_standup",
  "client_update",
  "devlog",
  "async_handoff",
]);
export type CommunicationProfile = typeof CommunicationProfile.Type;

export const ProjectUpdateTone = Schema.Literals([
  "office_standup",
  "client_update",
  "devlog",
  "async_handoff",
  "blocker_escalation",
  "weekend_resume",
]);
export type ProjectUpdateTone = typeof ProjectUpdateTone.Type;

export const ProjectBindingRole = Schema.Literals(["source", "devin", "comms", "brain_mcp"]);
export type ProjectBindingRole = typeof ProjectBindingRole.Type;

export const ProjectColumnLabels = Schema.Struct({
  todo: Schema.optional(Schema.String),
  in_progress: Schema.optional(Schema.String),
  in_review: Schema.optional(Schema.String),
  done: Schema.optional(Schema.String),
});
export type ProjectColumnLabels = typeof ProjectColumnLabels.Type;

export const ProjectFilterConfig = Schema.Struct({
  // GitHub filters
  repos: Schema.optional(Schema.Array(Schema.String)),
  orgs: Schema.optional(Schema.Array(Schema.String)),
  labels: Schema.optional(Schema.Array(Schema.String)),
  excludeLabels: Schema.optional(Schema.Array(Schema.String)),
  customQuery: Schema.optional(Schema.String),
  includePrs: Schema.optional(Schema.Boolean),
  includeIssues: Schema.optional(Schema.Boolean),
  onlyAuthored: Schema.optional(Schema.Boolean),
  days: Schema.optional(Schema.Number),
  // Jira multi-board & JQL filters
  boardIds: Schema.optional(Schema.Array(Schema.Number)),
  boardNames: Schema.optional(Schema.Array(Schema.String)),
  projectKeys: Schema.optional(Schema.Array(Schema.String)),
  onlyOpenSprints: Schema.optional(Schema.Boolean),
  onlyAssignedToMe: Schema.optional(Schema.Boolean),
  customJql: Schema.optional(Schema.String),
  // Google Tasks list filters
  taskListIds: Schema.optional(Schema.Array(Schema.String)),
  taskListNames: Schema.optional(Schema.Array(Schema.String)),
  // Custom / Meeting MCP overrides
  meetingFilter: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  toolArgsJson: Schema.optional(Schema.String),
  aiBrainEnabled: Schema.optional(Schema.Boolean),
});
export type ProjectFilterConfig = typeof ProjectFilterConfig.Type;

export const ProjectDevinBotRouteRules = Schema.Struct({
  repos: Schema.optional(Schema.Array(Schema.String)),
  tags: Schema.optional(Schema.Array(Schema.String)),
  titlePrefixes: Schema.optional(Schema.Array(Schema.String)),
});
export type ProjectDevinBotRouteRules = typeof ProjectDevinBotRouteRules.Type;

export const ProjectDevinConfig = Schema.Struct({
  defaultRepos: Schema.optional(Schema.Array(Schema.String)),
  defaultPlaybookId: Schema.optional(Schema.NullOr(Schema.String)),
  defaultMode: Schema.optional(DevinRunMode),
  promptContext: Schema.optional(Schema.String),
  defaultBotId: Schema.optional(Schema.NullOr(Schema.String)),
  botRouteRules: Schema.optional(ProjectDevinBotRouteRules),
  t3EnvironmentId: Schema.optional(Schema.NullOr(Schema.String)),
  t3ProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  t3ProviderInstanceId: Schema.optional(Schema.NullOr(Schema.String)),
  t3Model: Schema.optional(Schema.NullOr(Schema.String)),
  t3RuntimeMode: Schema.optional(Schema.NullOr(T3CodeRuntimeMode)),
});
export type ProjectDevinConfig = typeof ProjectDevinConfig.Type;

export const ProjectCommsConfig = Schema.Struct({
  defaultChannel: Schema.optional(Schema.NullOr(Schema.String)),
  slackTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  routeChannelIds: Schema.optional(Schema.Array(Schema.String)),
  toneOverride: Schema.optional(Schema.NullOr(ProjectUpdateTone)),
  requireApproval: Schema.optional(Schema.Boolean),
  includeHours: Schema.optional(Schema.Boolean),
  includeLinks: Schema.optional(Schema.Boolean),
});
export type ProjectCommsConfig = typeof ProjectCommsConfig.Type;

export const ProjectIntegrationBinding = Schema.Struct({
  id: Schema.String,
  projectId: Schema.String,
  integrationId: Schema.String,
  provider: IntegrationProvider,
  integrationDisplayName: Schema.String,
  integrationScope: IntegrationScope,
  integrationStatus: Schema.Literals(["connected", "disconnected", "error"]),
  role: ProjectBindingRole,
  label: Schema.String,
  filterConfig: ProjectFilterConfig,
  devinConfig: ProjectDevinConfig,
  commsConfig: ProjectCommsConfig,
  enabled: Schema.Boolean,
  lastSyncedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ProjectIntegrationBinding = typeof ProjectIntegrationBinding.Type;

export const ProjectSummary = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  kind: ProjectKind,
  icon: Schema.String,
  color: Schema.String,
  communicationProfile: CommunicationProfile,
  aiBrief: Schema.String,
  columnLabels: ProjectColumnLabels,
  voiceAliases: Schema.Array(Schema.String),
  sortOrder: Schema.Number,
  isDefault: Schema.Boolean,
  archivedAt: Schema.NullOr(Schema.String),
  openTaskCount: Schema.Number,
  inProgressTaskCount: Schema.Number,
  doneTaskCount: Schema.Number,
  boundIntegrationCount: Schema.Number,
  activeDevinCount: Schema.Number,
  pendingApprovalCount: Schema.Number,
  hoursThisMonth: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ProjectSummary = typeof ProjectSummary.Type;

export const ProjectDetail = Schema.Struct({
  project: ProjectSummary,
  bindings: Schema.Array(ProjectIntegrationBinding),
});
export type ProjectDetail = typeof ProjectDetail.Type;

export const CreateProjectInput = Schema.Struct({
  name: Schema.String,
  slug: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  kind: Schema.optional(ProjectKind),
  icon: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  communicationProfile: Schema.optional(CommunicationProfile),
  aiBrief: Schema.optional(Schema.String),
  columnLabels: Schema.optional(ProjectColumnLabels),
  voiceAliases: Schema.optional(Schema.Array(Schema.String)),
  isDefault: Schema.optional(Schema.Boolean),
});
export type CreateProjectInput = typeof CreateProjectInput.Type;

export const UpdateProjectInput = Schema.Struct({
  name: Schema.optional(Schema.String),
  slug: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  kind: Schema.optional(ProjectKind),
  icon: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  communicationProfile: Schema.optional(CommunicationProfile),
  aiBrief: Schema.optional(Schema.String),
  columnLabels: Schema.optional(ProjectColumnLabels),
  voiceAliases: Schema.optional(Schema.Array(Schema.String)),
  sortOrder: Schema.optional(Schema.Number),
  isDefault: Schema.optional(Schema.Boolean),
  archived: Schema.optional(Schema.Boolean),
});
export type UpdateProjectInput = typeof UpdateProjectInput.Type;

export const UpsertProjectBindingInput = Schema.Struct({
  integrationId: Schema.String,
  role: Schema.optional(ProjectBindingRole),
  label: Schema.optional(Schema.String),
  filterConfig: Schema.optional(ProjectFilterConfig),
  devinConfig: Schema.optional(ProjectDevinConfig),
  commsConfig: Schema.optional(ProjectCommsConfig),
  enabled: Schema.optional(Schema.Boolean),
});
export type UpsertProjectBindingInput = typeof UpsertProjectBindingInput.Type;

export const UpdateProjectBindingInput = Schema.Struct({
  role: Schema.optional(ProjectBindingRole),
  label: Schema.optional(Schema.String),
  filterConfig: Schema.optional(ProjectFilterConfig),
  devinConfig: Schema.optional(ProjectDevinConfig),
  commsConfig: Schema.optional(ProjectCommsConfig),
  enabled: Schema.optional(Schema.Boolean),
});
export type UpdateProjectBindingInput = typeof UpdateProjectBindingInput.Type;

export const DuplicateProjectBindingInput = Schema.Struct({
  targetProjectId: Schema.String,
  label: Schema.optional(Schema.String),
  filterConfig: Schema.optional(ProjectFilterConfig),
  devinConfig: Schema.optional(ProjectDevinConfig),
  commsConfig: Schema.optional(ProjectCommsConfig),
});
export type DuplicateProjectBindingInput = typeof DuplicateProjectBindingInput.Type;

export const AssignTasksToProjectInput = Schema.Struct({
  taskIds: Schema.Array(Schema.String),
});
export type AssignTasksToProjectInput = typeof AssignTasksToProjectInput.Type;

export const ProviderResourceOption = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals([
    "github_repo",
    "jira_board",
    "jira_project",
    "gtasks_list",
    "slack_channel",
  ]),
  subtitle: Schema.NullOr(Schema.String),
  metaJson: Schema.optional(Schema.NullOr(Schema.String)),
});
export type ProviderResourceOption = typeof ProviderResourceOption.Type;

export const IntegrationResourcesResult = Schema.Struct({
  integrationId: Schema.String,
  provider: IntegrationProvider,
  resources: Schema.Array(ProviderResourceOption),
  warning: Schema.NullOr(Schema.String),
});
export type IntegrationResourcesResult = typeof IntegrationResourcesResult.Type;

export const ProjectUpdateDraftInput = Schema.Struct({
  tone: Schema.optional(ProjectUpdateTone),
  fromDate: Schema.optional(DateIso),
  toDate: Schema.optional(DateIso),
  extraContext: Schema.optional(Schema.String),
  sendToSlack: Schema.optional(Schema.Boolean),
  integrationId: Schema.optional(Schema.String),
  targetChannel: Schema.optional(Schema.String),
  requireApproval: Schema.optional(Schema.Boolean),
});
export type ProjectUpdateDraftInput = typeof ProjectUpdateDraftInput.Type;

export const ProjectUpdateDraftResult = Schema.Struct({
  projectId: Schema.String,
  projectName: Schema.String,
  tone: ProjectUpdateTone,
  markdown: Schema.String,
  slackText: Schema.String,
  hoursLogged: Schema.Number,
  taskCount: Schema.Number,
  links: Schema.Array(StandupWorkLink),
  suggestedTarget: Schema.NullOr(Schema.String),
  suggestedIntegrationId: Schema.optional(Schema.NullOr(Schema.String)),
  suggestedWorkspaceName: Schema.optional(Schema.NullOr(Schema.String)),
  provider: Schema.String,
  model: Schema.String,
  sentToSlack: Schema.Boolean,
  approvalId: Schema.NullOr(Schema.String),
});
export type ProjectUpdateDraftResult = typeof ProjectUpdateDraftResult.Type;

export const ProjectHoursBreakdownItem = Schema.Struct({
  projectId: Schema.NullOr(Schema.String),
  projectName: Schema.String,
  projectColor: Schema.String,
  hoursLogged: Schema.Number,
  taskCount: Schema.Number,
});
export type ProjectHoursBreakdownItem = typeof ProjectHoursBreakdownItem.Type;

export const UserTimePreferences = Schema.Struct({
  timezone: Schema.String,
  savedTimezone: Schema.NullOr(Schema.String),
  timezoneAutoDetect: Schema.Boolean,
  workdayRolloverHour: Schema.Number,
  offsetLabel: Schema.String,
  shortTzName: Schema.String,
  calendarTodayIso: DateIso,
  workdayTodayIso: DateIso,
  isInRolloverWindow: Schema.Boolean,
});
export type UserTimePreferences = typeof UserTimePreferences.Type;

export const UpdateUserTimePreferencesInput = Schema.Struct({
  timezone: Schema.optional(Schema.String),
  timezoneAutoDetect: Schema.optional(Schema.Boolean),
  workdayRolloverHour: Schema.optional(Schema.Number),
});
export type UpdateUserTimePreferencesInput = typeof UpdateUserTimePreferencesInput.Type;

// ────────────────────────────────────────────────────────────────────────────
// Polar Billing & Subscriptions
// ────────────────────────────────────────────────────────────────────────────

export const BillingPlanKind = Schema.Literals(["trial", "pro", "free"]);
export type BillingPlanKind = typeof BillingPlanKind.Type;

export const BillingSubscriptionStatus = Schema.Literals([
  "trialing",
  "active",
  "canceled",
  "past_due",
  "revoked",
  "incomplete",
  "none",
]);
export type BillingSubscriptionStatus = typeof BillingSubscriptionStatus.Type;

export const BillingInterval = Schema.Literals(["month", "year"]);
export type BillingInterval = typeof BillingInterval.Type;

export const BillingPlanOption = Schema.Struct({
  key: Schema.Literals(["monthly", "yearly"]),
  name: Schema.String,
  productId: Schema.NullOr(Schema.String),
  interval: BillingInterval,
  priceCents: Schema.Number,
  currency: Schema.String,
  savingsPercent: Schema.Number,
});
export type BillingPlanOption = typeof BillingPlanOption.Type;

export const BillingStatusResult = Schema.Struct({
  configured: Schema.Boolean,
  environment: Schema.Literals(["sandbox", "production"]),
  plan: BillingPlanKind,
  status: BillingSubscriptionStatus,
  hasActiveAccess: Schema.Boolean,
  isTrialActive: Schema.Boolean,
  trialDaysTotal: Schema.Number,
  trialDaysRemaining: Schema.Number,
  trialEndsAt: Schema.NullOr(Schema.String),
  billingInterval: Schema.NullOr(BillingInterval),
  polarCustomerId: Schema.NullOr(Schema.String),
  polarSubscriptionId: Schema.NullOr(Schema.String),
  polarProductId: Schema.NullOr(Schema.String),
  cancelAtPeriodEnd: Schema.Boolean,
  currentPeriodStart: Schema.NullOr(Schema.String),
  currentPeriodEnd: Schema.NullOr(Schema.String),
  lastOrderId: Schema.NullOr(Schema.String),
  lastOrderAmountCents: Schema.NullOr(Schema.Number),
  lastOrderCurrency: Schema.NullOr(Schema.String),
  lastSyncedAt: Schema.NullOr(Schema.String),
  plans: Schema.Array(BillingPlanOption),
});
export type BillingStatusResult = typeof BillingStatusResult.Type;

export const CreateBillingCheckoutInput = Schema.Struct({
  plan: Schema.optional(Schema.Literals(["monthly", "yearly"])),
  productId: Schema.optional(Schema.String),
  theme: Schema.optional(Schema.Literals(["light", "dark"])),
});
export type CreateBillingCheckoutInput = typeof CreateBillingCheckoutInput.Type;

export const BillingUrlResult = Schema.Struct({
  url: Schema.String,
  checkoutId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type BillingUrlResult = typeof BillingUrlResult.Type;

export const SyncBillingInput = Schema.Struct({
  checkoutId: Schema.optional(Schema.String),
});
export type SyncBillingInput = typeof SyncBillingInput.Type;
