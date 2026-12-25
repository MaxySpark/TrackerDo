export {
  requestWebMcpConfirmation,
  resolveCurrentWebMcpConfirm,
  subscribeWebMcpConfirm,
  type WebMcpConfirmationRequest,
} from "./confirm.js";
export { useWebMcpPageContext, useWebMcpTools } from "./hooks.js";
export {
  attachWebMcpWindowBridge,
  getBrowserModelContexts,
  type TrackerDoWebMcpWindowApi,
  webMcpRegistry,
} from "./registry.js";
export type {
  BrowserModelContextLike,
  BrowserModelContextToolDescriptor,
  WebMcpCallLogEntry,
  WebMcpCategory,
  WebMcpExecuteContext,
  WebMcpInputSchema,
  WebMcpJsonSchemaProperty,
  WebMcpPageContext,
  WebMcpToolAnnotations,
  WebMcpToolCallResult,
  WebMcpToolDefinition,
  WebMcpToolSummary,
} from "./types.js";
