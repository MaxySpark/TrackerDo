import {
  buildHeuristicMcpSyncPlan,
  type DiscoveredMcpTool,
  getRequiredMcpToolArgs,
  isReadOnlyMcpTool,
  type McpSyncPlan,
  type McpSyncPlanFieldMap,
  type McpSyncPlanStep,
} from "@trackerdo/integrations";
import { generateText } from "ai";
import { loadUserAiPrefs, resolveAiRuntime } from "./ai-engine.js";
import type { ApiEnv } from "./env.js";

function sanitizeFieldMap(raw: unknown): McpSyncPlanFieldMap | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const src = raw as Record<string, unknown>;
  const out: McpSyncPlanFieldMap = {};
  const keys: Array<keyof McpSyncPlanFieldMap> = [
    "itemsPath",
    "idField",
    "titleField",
    "statusField",
    "urlField",
    "dateField",
    "priorityField",
  ];
  for (const key of keys) {
    const val = src[key];
    if (typeof val === "string" && val.trim()) {
      out[key] = val.trim().slice(0, 80);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() || trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function generateMcpSyncPlan(
  env: ApiEnv,
  userId: string,
  serverName: string,
  tools: DiscoveredMcpTool[],
): Promise<McpSyncPlan> {
  const readOnlyTools = tools.filter((t) =>
    isReadOnlyMcpTool({ name: t.name, readOnly: t.readOnly }),
  );
  if (readOnlyTools.length === 0) {
    return {
      version: 1,
      mode: "brain_only",
      rationale:
        "This MCP server does not expose any read-only listing tools safe for background sync.",
      generatedAt: new Date().toISOString(),
      generatedBy: "heuristic",
      steps: [],
    };
  }

  const prefs = await loadUserAiPrefs(env.SESSION_KV, userId);
  const runtime = resolveAiRuntime(env, prefs);
  if (!runtime.model) {
    return buildHeuristicMcpSyncPlan(tools);
  }

  const readOnlyMap = new Map(readOnlyTools.map((t) => [t.name, t]));
  const catalog = readOnlyTools.slice(0, 40).map((t) => ({
    name: t.name,
    description: t.description.slice(0, 160),
    requiredArgs: getRequiredMcpToolArgs(t),
    inputSchema: t.inputSchema ?? undefined,
  }));

  try {
    const { text } = await generateText({
      model: runtime.model,
      temperature: 0.1,
      maxOutputTokens: 700,
      system: [
        "You configure TrackerDo's recurring background task sync for a connected MCP server.",
        "Given ONLY read-only tools from the server's tools/list catalog, decide:",
        '1. mode: "tasks" if 1-3 read-only listing tools return actionable user work items (tasks, issues, tickets, failing compliance checks/monitors, open incidents, pending reviews, alerts, action items).',
        '2. mode: "brain_only" if the server only provides lookup-by-id tools, static documentation/reference search, or requires user-specific IDs that cannot be defaulted safely.',
        "Never invent tool names. Only select tools from the provided catalog.",
        "For every selected tool, provide valid arguments satisfying all requiredArgs (if a required arg has no safe default like an arbitrary entity ID, do NOT select that tool).",
        "Return STRICT JSON only with shape:",
        '{"mode":"tasks"|"brain_only","rationale":"short 1-sentence reason","steps":[{"toolName":"exact_name","label":"short label","arguments":{},"fieldMap":{"itemsPath":null,"idField":null,"titleField":null,"statusField":null,"urlField":null,"dateField":null,"priorityField":null}}]}',
      ].join("\n"),
      prompt: `MCP Server: ${serverName}\nRead-only tools catalog:\n${JSON.stringify(catalog)}`,
    });

    const parsed = extractJsonObject(text);
    if (!parsed) {
      return buildHeuristicMcpSyncPlan(tools);
    }

    const mode = parsed.mode === "tasks" ? "tasks" : "brain_only";
    const rationale =
      typeof parsed.rationale === "string" && parsed.rationale.trim()
        ? parsed.rationale.trim().slice(0, 260)
        : mode === "tasks"
          ? "AI selected read-only actionable item listing tools."
          : "AI determined this MCP server is best used on-demand via AI Brain.";

    const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : [];
    const validatedSteps: McpSyncPlanStep[] = [];
    const seen = new Set<string>();

    for (const entry of rawSteps) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const obj = entry as Record<string, unknown>;
      const toolName = typeof obj.toolName === "string" ? obj.toolName.trim() : "";
      const tool = readOnlyMap.get(toolName);
      if (!tool || seen.has(toolName)) continue;

      const args =
        obj.arguments && typeof obj.arguments === "object" && !Array.isArray(obj.arguments)
          ? (obj.arguments as Record<string, unknown>)
          : {};
      const requiredArgs = getRequiredMcpToolArgs(tool);
      const missingRequired = requiredArgs.some(
        (key) => args[key] === undefined || args[key] === null || args[key] === "",
      );
      if (missingRequired) continue;

      seen.add(toolName);
      const fieldMap = sanitizeFieldMap(obj.fieldMap);
      validatedSteps.push({
        toolName,
        arguments: args,
        label:
          typeof obj.label === "string" && obj.label.trim()
            ? obj.label.trim().slice(0, 60)
            : toolName,
        ...(fieldMap ? { fieldMap } : {}),
      });
      if (validatedSteps.length >= 3) break;
    }

    const effectiveMode = mode === "tasks" && validatedSteps.length > 0 ? "tasks" : "brain_only";
    return {
      version: 1,
      mode: effectiveMode,
      rationale,
      generatedAt: new Date().toISOString(),
      generatedBy: "ai",
      steps: effectiveMode === "tasks" ? validatedSteps : [],
    };
  } catch {
    return buildHeuristicMcpSyncPlan(tools);
  }
}
