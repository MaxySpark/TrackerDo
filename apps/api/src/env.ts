import { Context } from "effect";

export interface TaskSyncWorkflowParams {
  userId: string;
  provider?: "jira" | "github" | "gtasks" | "mcp" | "devin" | "t3code" | "slack" | "spotify";
  integrationId?: string;
  projectId?: string;
  bindingId?: string;
  fullSync?: boolean;
  jobId?: string;
}

export interface WorklogIndexWorkflowParams {
  worklogId: string;
  userId: string;
  date: string;
  contentHash: string;
  jobId?: string;
}

export type IngestQueueMessage =
  | {
      kind: "index_worklog";
      worklogId: string;
      userId: string;
      date: string;
      contentHash: string;
    }
  | {
      kind: "team_feed_ingest";
      itemId: string;
      organizationId: string;
      userId: string;
      source: "slack" | "teams";
      summary: string;
      hoursLogged: number;
      mood: "energized" | "good" | "steady" | "tired" | "blocked";
    };

export interface ApiEnv {
  DB: D1Database;
  SESSION_KV: KVNamespace;
  ASSETS_BUCKET: R2Bucket;
  INGEST_QUEUE: Queue<IngestQueueMessage>;
  TASK_SYNC_WORKFLOW: Workflow<TaskSyncWorkflowParams>;
  WORKLOG_INDEX_WORKFLOW: Workflow<WorklogIndexWorkflowParams>;
  EMAIL?: SendEmail;
  AUTH_EDGE_LIMITER?: RateLimit;
  SIGNUP_EDGE_LIMITER?: RateLimit;
  BETTER_AUTH_URL: string;
  BETTER_AUTH_SECRET: string;
  CREDENTIALS_ENCRYPTION_KEY?: string;
  WEB_APP_ORIGIN: string;
  WEBHOOK_SECRET?: string;
  AI_GATEWAY_URL?: string;
  AI_PROVIDER?: string;
  AI_MODEL?: string;
  AI_BASE_URL?: string;
  AI_API_KEY?: string;
  GOOGLE_GENERATIVE_AI_API_KEY?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ATLASSIAN_CLIENT_ID?: string;
  ATLASSIAN_CLIENT_SECRET?: string;
  SLACK_CLIENT_ID?: string;
  SLACK_CLIENT_SECRET?: string;
  SLACK_SIGNING_SECRET?: string;
  SLACK_ALLOW_UNSIGNED_DEV?: string;
  SPOTIFY_CLIENT_ID?: string;
  SPOTIFY_CLIENT_SECRET?: string;
  ALEXA_SKILL_ID?: string;
  ALEXA_OAUTH_CLIENT_ID?: string;
  ALEXA_OAUTH_CLIENT_SECRET?: string;
  ALEXA_ALLOW_UNSIGNED_DEV?: string;
  OAUTH_CLIENT_METADATA_URL?: string;
  EMAIL_FROM_ADDRESS?: string;
  EMAIL_FROM_NAME?: string;
  FOUNDER_NOTIFY_EMAIL?: string;
  FOUNDER_NOTIFY_SLACK_WEBHOOK_URL?: string;
  REQUIRE_EMAIL_VERIFICATION?: string;
  VERIFY_EMAIL_MX?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  SIGNUP_POW_DIFFICULTY?: string;
  SIGNUP_CHALLENGE_MIN_MS?: string;
  SIGNUP_CHALLENGE_RATE_LIMIT_MAX?: string;
  SIGNUP_RATE_LIMIT_IP_BURST?: string;
  SIGNUP_RATE_LIMIT_IP_DAILY?: string;
  SIGNUP_RATE_LIMIT_GLOBAL_BURST?: string;
  AI_RATE_LIMIT_USER_BURST?: string;
  AI_RATE_LIMIT_USER_DAILY?: string;
  POLAR_ACCESS_TOKEN?: string;
  POLAR_WEBHOOK_SECRET?: string;
  POLAR_ENVIRONMENT?: string;
  POLAR_PRODUCT_PRO_MONTHLY_ID?: string;
  POLAR_PRODUCT_PRO_YEARLY_ID?: string;
}

export interface RequestMeta {
  cacheStatus?: "HIT" | "MISS";
}

export class AppEnv extends Context.Service<
  AppEnv,
  {
    readonly env: ApiEnv;
    readonly ctx: ExecutionContext;
    readonly meta: RequestMeta;
  }
>()("@trackerdo/api/AppEnv") {}
