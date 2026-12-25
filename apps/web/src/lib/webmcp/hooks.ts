import { useEffect, useRef } from "react";
import { webMcpRegistry } from "./registry.js";
import type { WebMcpToolDefinition } from "./types.js";

export function useWebMcpTools(
  scope: string,
  tools: readonly WebMcpToolDefinition[],
  enabled = true,
): void {
  const latestToolsRef = useRef<readonly WebMcpToolDefinition[]>(tools);
  latestToolsRef.current = tools;

  const signature = enabled ? tools.map((t) => t.name).join("|") : "";

  useEffect(() => {
    if (!enabled) return;
    for (const tool of tools) {
      webMcpRegistry.updateToolHandler(tool.name, tool);
    }
  });

  useEffect(() => {
    if (!enabled || !signature) return;
    const wrapped: WebMcpToolDefinition[] = latestToolsRef.current.map((initial) => ({
      ...initial,
      confirmMessage: initial.confirmMessage
        ? (args) => {
            const current = latestToolsRef.current.find((t) => t.name === initial.name);
            const cm = current?.confirmMessage;
            if (typeof cm === "function") return cm(args);
            return cm;
          }
        : undefined,
      execute: (args, ctx) => {
        const current = latestToolsRef.current.find((t) => t.name === initial.name);
        if (!current) {
          throw new Error(`Tool "${initial.name}" is no longer mounted.`);
        }
        return current.execute(args, ctx);
      },
    }));

    return webMcpRegistry.register(scope, wrapped);
  }, [scope, signature, enabled]);
}

export function useWebMcpPageContext(
  route: string,
  title: string,
  summary: Record<string, unknown>,
): void {
  const serialized = JSON.stringify(summary);
  useEffect(() => {
    webMcpRegistry.setPageContext(route, title, JSON.parse(serialized) as Record<string, unknown>);
  }, [route, title, serialized]);
}
