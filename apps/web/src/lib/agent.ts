import { agentTools, createAgent, registerTools } from "@ui-sdk/react/agent";
import {
  attachWebMcpWindowBridge,
  getBrowserModelContexts,
  requestWebMcpConfirmation,
} from "./webmcp/index.js";

export const trackerAgent = createAgent({
  allow: (step, { signal }) => {
    if (!step.confirm) return true;
    return requestWebMcpConfirmation({
      toolName: `${step.component}.${step.action}`,
      title: `Confirm UI Action${step.label ? `: ${step.label}` : ""}`,
      description: step.confirm,
      destructive: true,
      signal,
    });
  },
});

declare global {
  interface Window {
    agent?: typeof trackerAgent;
    __TRACKERDO_AGENT__?: typeof trackerAgent;
  }
}

let activeCleanup: (() => void) | null = null;

function registerUiSdkOnNavigatorFallback(): () => void {
  const { documentContext, navigatorContext } = getBrowserModelContexts();
  if (documentContext || !navigatorContext?.registerTool) {
    return () => {};
  }

  const controller = new AbortController();
  const cleanups: Array<() => void> = [];

  for (const def of agentTools) {
    const toolName = def.name as "snapshot" | "query" | "act";
    try {
      const handle = navigatorContext.registerTool(
        {
          name: def.name,
          description: def.description,
          inputSchema: def.inputSchema as unknown as Record<string, unknown>,
          annotations: {
            readOnlyHint: toolName === "snapshot",
            consequentialHint: toolName === "act",
            untrustedContentHint: true,
          },
          execute: async (args, client) => {
            if (toolName === "snapshot") return trackerAgent.snapshot();
            if (toolName === "query") return trackerAgent.query(args as never);
            return trackerAgent.act(args as never, { signal: client?.signal });
          },
        },
        { signal: controller.signal },
      );
      cleanups.push(() => {
        try {
          if (typeof handle === "function") {
            (handle as () => void)();
          } else if (typeof navigatorContext.unregisterTool === "function") {
            navigatorContext.unregisterTool(def.name);
          }
        } catch {
          // Ignore unregister cleanup errors
        }
      });
    } catch {
      // Ignore fallback registration failure
    }
  }

  return () => {
    controller.abort();
    for (const fn of cleanups) {
      fn();
    }
  };
}

export function initWebMcp(): () => void {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }

  if (typeof window !== "undefined") {
    window.__TRACKERDO_AGENT__ = trackerAgent;
    window.agent = trackerAgent;
    attachWebMcpWindowBridge();
  }

  const unregisterUiSdkDoc = registerTools(trackerAgent, { allow: () => true });
  const unregisterUiSdkNav = registerUiSdkOnNavigatorFallback();

  const cleanup = () => {
    unregisterUiSdkDoc();
    unregisterUiSdkNav();
  };
  activeCleanup = cleanup;

  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      cleanup();
      if (activeCleanup === cleanup) activeCleanup = null;
    });
  }

  return cleanup;
}
