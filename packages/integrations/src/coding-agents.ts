import type { T3CodeSessionMetadata } from "./t3code.js";

export type CodingAgentProvider = "devin" | "t3code";

export interface CodingAgentCapabilities {
  provider: CodingAgentProvider;
  label: string;
  interactiveChat: boolean;
  attachments: boolean;
  playbooks: boolean;
  automations: boolean;
  bots: boolean;
  multiEnvironment: boolean;
  modelSelection: boolean;
  costUnit: "acu" | "tokens";
}

export type CodingAgentSessionMetadata = T3CodeSessionMetadata;

export function getCodingAgentCapabilities(provider: CodingAgentProvider): CodingAgentCapabilities {
  if (provider === "t3code") {
    return {
      provider: "t3code",
      label: "T3 Code",
      interactiveChat: true,
      attachments: false,
      playbooks: false,
      automations: false,
      bots: false,
      multiEnvironment: true,
      modelSelection: true,
      costUnit: "tokens",
    };
  }
  return {
    provider: "devin",
    label: "Devin",
    interactiveChat: true,
    attachments: true,
    playbooks: true,
    automations: true,
    bots: true,
    multiEnvironment: false,
    modelSelection: false,
    costUnit: "acu",
  };
}

export function formatCodingAgentProviderLabel(
  provider: CodingAgentProvider,
  meta?: CodingAgentSessionMetadata | null,
): string {
  if (provider === "t3code") {
    const parts = ["T3 Code"];
    if (meta?.agentHarness?.trim() && meta.agentHarness.trim().toLowerCase() !== "t3 code") {
      parts.push(meta.agentHarness.trim());
    }
    if (meta?.environmentLabel?.trim()) {
      parts.push(meta.environmentLabel.trim());
    }
    return parts.join(" · ");
  }
  return "Devin";
}
