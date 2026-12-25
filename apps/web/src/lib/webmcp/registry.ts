import { requestWebMcpConfirmation } from "./confirm.js";
import type {
  BrowserModelContextLike,
  WebMcpCallLogEntry,
  WebMcpPageContext,
  WebMcpToolCallResult,
  WebMcpToolDefinition,
  WebMcpToolSummary,
} from "./types.js";

interface RegisteredToolEntry {
  scope: string;
  def: WebMcpToolDefinition;
  abortController: AbortController;
  cleanupNative: () => void;
}

type RegistryListener = () => void;
type InspectorListener = (open: boolean) => void;

const MAX_CALL_LOG = 40;

function truncatePreview(value: unknown, maxLen = 220): string {
  try {
    const raw = typeof value === "string" ? value : JSON.stringify(value);
    if (!raw) return "";
    return raw.length > maxLen ? `${raw.slice(0, maxLen)}…` : raw;
  } catch {
    return "[unserializable]";
  }
}

export function getBrowserModelContexts(): {
  documentContext: BrowserModelContextLike | null;
  navigatorContext: BrowserModelContextLike | null;
} {
  if (typeof window === "undefined") {
    return { documentContext: null, navigatorContext: null };
  }
  const docCtx =
    typeof document !== "undefined"
      ? ((document as unknown as { modelContext?: BrowserModelContextLike }).modelContext ?? null)
      : null;
  const navCtx =
    typeof navigator !== "undefined"
      ? ((navigator as unknown as { modelContext?: BrowserModelContextLike }).modelContext ?? null)
      : null;

  return {
    documentContext: docCtx && typeof docCtx.registerTool === "function" ? docCtx : null,
    navigatorContext:
      navCtx && navCtx !== docCtx && typeof navCtx.registerTool === "function" ? navCtx : null,
  };
}

class TrackerDoWebMcpRegistry {
  private readonly tools = new Map<string, RegisteredToolEntry>();
  private readonly listeners = new Set<RegistryListener>();
  private readonly inspectorListeners = new Set<InspectorListener>();
  private inspectorOpen = false;
  private callLog: WebMcpCallLogEntry[] = [];
  private pageContext: WebMcpPageContext = {
    route: typeof window !== "undefined" ? window.location.pathname : "/",
    title: "TrackerDo",
    summary: {},
    updatedAt: new Date().toISOString(),
  };
  private logSeq = 1;

  subscribe(listener: RegistryListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeInspector(listener: InspectorListener): () => void {
    this.inspectorListeners.add(listener);
    listener(this.inspectorOpen);
    return () => {
      this.inspectorListeners.delete(listener);
    };
  }

  setInspectorOpen(open: boolean): void {
    this.inspectorOpen = open;
    for (const listener of this.inspectorListeners) {
      listener(open);
    }
  }

  toggleInspector(): void {
    this.setInspectorOpen(!this.inspectorOpen);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("trackerdo:webmcp-tools-changed", {
          detail: { count: this.tools.size, route: this.pageContext.route },
        }),
      );
    }
  }

  setPageContext(route: string, title: string, summary: Record<string, unknown>): void {
    this.pageContext = {
      route,
      title,
      summary,
      updatedAt: new Date().toISOString(),
    };
    this.emit();
  }

  getPageContext(): WebMcpPageContext {
    return this.pageContext;
  }

  getCallLog(): WebMcpCallLogEntry[] {
    return this.callLog;
  }

  clearCallLog(): void {
    this.callLog = [];
    this.emit();
  }

  getBrowserSupport(): {
    documentModelContext: boolean;
    navigatorModelContext: boolean;
    activeApi: "document.modelContext" | "navigator.modelContext" | "dual" | "console-bridge";
  } {
    const { documentContext, navigatorContext } = getBrowserModelContexts();
    const d = Boolean(documentContext);
    const n = Boolean(navigatorContext);
    return {
      documentModelContext: d,
      navigatorModelContext: n,
      activeApi:
        d && n
          ? "dual"
          : d
            ? "document.modelContext"
            : n
              ? "navigator.modelContext"
              : "console-bridge",
    };
  }

  listTools(): WebMcpToolSummary[] {
    return Array.from(this.tools.values()).map(({ scope, def }) => ({
      name: def.name,
      title: def.title,
      description: def.description,
      category: def.category,
      scope,
      inputSchema: def.inputSchema,
      annotations: {
        untrustedContentHint: true,
        ...def.annotations,
      },
      requiresConfirm: Boolean(def.confirmMessage),
    }));
  }

  updateToolHandler(name: string, nextDef: WebMcpToolDefinition): void {
    const existing = this.tools.get(name);
    if (!existing) return;
    existing.def = nextDef;
  }

  register(scope: string, defs: readonly WebMcpToolDefinition[]): () => void {
    const registeredNames: string[] = [];

    for (const def of defs) {
      const existing = this.tools.get(def.name);
      if (existing) {
        existing.cleanupNative();
        this.tools.delete(def.name);
      }

      const abortController = new AbortController();
      const { documentContext, navigatorContext } = getBrowserModelContexts();
      const cleanups: Array<() => void> = [];

      const nativeDescriptor = {
        name: def.name,
        description: def.description,
        inputSchema: def.inputSchema as unknown as Record<string, unknown>,
        annotations: {
          untrustedContentHint: true,
          ...def.annotations,
          ...(def.confirmMessage ? { consequentialHint: true } : {}),
        },
        execute: async (rawArgs: Record<string, unknown>, client?: { signal?: AbortSignal }) => {
          const outcome = await this.invoke(def.name, rawArgs ?? {}, {
            source: "browser-webmcp",
            signal: client?.signal,
          });
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(outcome.ok ? outcome.result : { error: outcome.error }),
              },
            ],
            structuredContent: outcome.ok ? outcome.result : { ok: false, error: outcome.error },
            isError: !outcome.ok,
          };
        },
      };

      const registerOn = (ctx: BrowserModelContextLike | null) => {
        if (!ctx?.registerTool) return;
        try {
          const handle = ctx.registerTool(nativeDescriptor, { signal: abortController.signal });
          cleanups.push(() => {
            try {
              if (typeof handle === "function") {
                (handle as () => void)();
              } else if (
                handle &&
                typeof handle === "object" &&
                "unregister" in handle &&
                typeof (handle as { unregister?: unknown }).unregister === "function"
              ) {
                (handle as { unregister: () => void }).unregister();
              } else if (typeof ctx.unregisterTool === "function") {
                ctx.unregisterTool(def.name);
              }
            } catch {
              // Ignore browser unregister errors during SPA unmount
            }
          });
        } catch {
          // Ignore browser registration errors if host rejects duplicate/unsupported options
        }
      };

      registerOn(documentContext);
      registerOn(navigatorContext);

      const cleanupNative = () => {
        abortController.abort();
        for (const fn of cleanups) {
          fn();
        }
      };

      this.tools.set(def.name, {
        scope,
        def,
        abortController,
        cleanupNative,
      });
      registeredNames.push(def.name);
    }

    this.emit();

    return () => {
      let changed = false;
      for (const name of registeredNames) {
        const entry = this.tools.get(name);
        if (entry && entry.scope === scope) {
          entry.cleanupNative();
          this.tools.delete(name);
          changed = true;
        }
      }
      if (changed) {
        this.emit();
      }
    };
  }

  async invoke(
    name: string,
    rawArgs: Record<string, unknown> = {},
    options: {
      source?: WebMcpCallLogEntry["source"];
      signal?: AbortSignal;
    } = {},
  ): Promise<WebMcpToolCallResult> {
    const started = performance.now();
    const source = options.source ?? "console-bridge";
    const entry = this.tools.get(name);

    if (!entry) {
      const available = Array.from(this.tools.keys());
      return {
        ok: false,
        tool: name,
        error: `Unknown WebMCP tool "${name}". Active tools: ${available.join(", ")}`,
        durationMs: Math.round(performance.now() - started),
      };
    }

    const { def, scope } = entry;
    const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};

    const requiredFields = def.inputSchema.required ?? [];
    for (const field of requiredFields) {
      const val = args[field];
      if (val === undefined || val === null || val === "") {
        const error = `Missing required parameter "${field}" for ${name}`;
        this.recordLog({
          tool: name,
          scope,
          source,
          durationMs: Math.round(performance.now() - started),
          ok: false,
          argsPreview: truncatePreview(args),
          error,
        });
        return {
          ok: false,
          tool: name,
          error,
          durationMs: Math.round(performance.now() - started),
        };
      }
    }

    const confirmText =
      typeof def.confirmMessage === "function" ? def.confirmMessage(args) : def.confirmMessage;

    if (confirmText) {
      const approved = await requestWebMcpConfirmation({
        toolName: def.name,
        title: `Confirm: ${def.title}`,
        description: confirmText,
        destructive: Boolean(def.annotations?.destructiveHint),
        confirmLabel: def.annotations?.destructiveHint ? "Confirm & Proceed" : "Approve Action",
        signal: options.signal,
      });

      if (!approved) {
        const durationMs = Math.round(performance.now() - started);
        const error = `User declined confirmation for "${def.title}"`;
        this.recordLog({
          tool: name,
          scope,
          source,
          durationMs,
          ok: false,
          cancelled: true,
          argsPreview: truncatePreview(args),
          error,
        });
        return {
          ok: false,
          tool: name,
          cancelled: true,
          error,
          durationMs,
        };
      }
    }

    try {
      const result = await def.execute(args, { signal: options.signal });
      const durationMs = Math.round(performance.now() - started);
      this.recordLog({
        tool: name,
        scope,
        source,
        durationMs,
        ok: true,
        argsPreview: truncatePreview(args),
        resultPreview: truncatePreview(result),
      });
      return {
        ok: true,
        tool: name,
        result,
        durationMs,
      };
    } catch (err) {
      const durationMs = Math.round(performance.now() - started);
      const error = err instanceof Error ? err.message : String(err);
      this.recordLog({
        tool: name,
        scope,
        source,
        durationMs,
        ok: false,
        argsPreview: truncatePreview(args),
        error,
      });
      return {
        ok: false,
        tool: name,
        error,
        durationMs,
      };
    }
  }

  private recordLog(item: Omit<WebMcpCallLogEntry, "id" | "timestamp">): void {
    this.callLog = [
      {
        ...item,
        id: `call-${this.logSeq++}`,
        timestamp: new Date().toISOString(),
      },
      ...this.callLog,
    ].slice(0, MAX_CALL_LOG);
    this.emit();
  }
}

export const webMcpRegistry = new TrackerDoWebMcpRegistry();

export interface TrackerDoWebMcpWindowApi {
  listTools: () => WebMcpToolSummary[];
  callTool: (name: string, args?: Record<string, unknown>) => Promise<WebMcpToolCallResult>;
  getPageContext: () => WebMcpPageContext;
  getCallLog: () => WebMcpCallLogEntry[];
  getBrowserSupport: () => ReturnType<TrackerDoWebMcpRegistry["getBrowserSupport"]>;
  openInspector: () => void;
  closeInspector: () => void;
}

declare global {
  interface Window {
    __TRACKERDO_WEBMCP__?: TrackerDoWebMcpWindowApi;
  }
}

export function attachWebMcpWindowBridge(): void {
  if (typeof window === "undefined") return;
  window.__TRACKERDO_WEBMCP__ = {
    listTools: () => webMcpRegistry.listTools(),
    callTool: (name, args) => webMcpRegistry.invoke(name, args ?? {}, { source: "console-bridge" }),
    getPageContext: () => webMcpRegistry.getPageContext(),
    getCallLog: () => webMcpRegistry.getCallLog(),
    getBrowserSupport: () => webMcpRegistry.getBrowserSupport(),
    openInspector: () => webMcpRegistry.setInspectorOpen(true),
    closeInspector: () => webMcpRegistry.setInspectorOpen(false),
  };
}
