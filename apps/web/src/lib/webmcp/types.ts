export interface WebMcpJsonSchemaProperty {
  type?: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description?: string;
  enum?: readonly (string | number | boolean)[];
  items?: WebMcpJsonSchemaProperty;
  properties?: Record<string, WebMcpJsonSchemaProperty>;
  required?: readonly string[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
}

export interface WebMcpInputSchema {
  type: "object";
  properties: Record<string, WebMcpJsonSchemaProperty>;
  required?: readonly string[];
  additionalProperties?: boolean;
}

export interface WebMcpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  consequentialHint?: boolean;
  untrustedContentHint?: boolean;
}

export interface WebMcpExecuteContext {
  signal?: AbortSignal;
}

export type WebMcpCategory =
  | "global"
  | "auth"
  | "home"
  | "worklog"
  | "calendar"
  | "tasks"
  | "analytics"
  | "brain"
  | "agents"
  | "team"
  | "integrations";

export interface WebMcpToolDefinition<
  TInput extends Record<string, unknown> = Record<string, unknown>,
> {
  name: string;
  title: string;
  description: string;
  category: WebMcpCategory;
  inputSchema: WebMcpInputSchema;
  annotations?: WebMcpToolAnnotations;
  confirmMessage?: string | ((args: TInput) => string | null | undefined);
  execute: (args: TInput, ctx: WebMcpExecuteContext) => Promise<unknown> | unknown;
}

export interface WebMcpToolSummary {
  name: string;
  title: string;
  description: string;
  category: WebMcpCategory;
  scope: string;
  inputSchema: WebMcpInputSchema;
  annotations: WebMcpToolAnnotations;
  requiresConfirm: boolean;
}

export interface WebMcpPageContext {
  route: string;
  title: string;
  summary: Record<string, unknown>;
  updatedAt: string;
}

export interface WebMcpCallLogEntry {
  id: string;
  tool: string;
  scope: string;
  source: "browser-webmcp" | "console-bridge" | "inspector";
  timestamp: string;
  durationMs: number;
  ok: boolean;
  cancelled?: boolean;
  argsPreview: string;
  resultPreview?: string;
  error?: string;
}

export interface WebMcpToolCallResult {
  ok: boolean;
  tool: string;
  result?: unknown;
  error?: string;
  cancelled?: boolean;
  durationMs: number;
}

export interface BrowserModelContextToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: WebMcpToolAnnotations;
  execute: (
    args: Record<string, unknown>,
    client?: { signal?: AbortSignal },
  ) => Promise<unknown> | unknown;
}

export interface BrowserModelContextLike {
  registerTool?: (
    tool: BrowserModelContextToolDescriptor,
    options?: { signal?: AbortSignal },
  ) => unknown;
  unregisterTool?: (name: string) => void;
  provideContext?: (options: { tools: BrowserModelContextToolDescriptor[] }) => void;
}
