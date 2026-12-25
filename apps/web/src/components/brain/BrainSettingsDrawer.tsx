import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AiConfigView, AiProviderKind } from "@trackerdo/api-contract";
import { MarbleButton } from "@trackerdo/ui";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import { SlidersHorizontal, X } from "lucide-react";
import { useEffect, useState } from "react";
import { extractApiErrorMessage, runApi } from "../../lib/api-client.js";

const DRAWER_INPUT =
  "w-full h-10 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-base sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:border-[var(--accent-brand)] focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/25";

const PROVIDER_PRESETS: Array<{
  value: AiProviderKind;
  label: string;
  hint: string;
  defaultModel: string;
  defaultBaseUrl: string;
}> = [
  {
    value: "gemini",
    label: "Google Gemini",
    hint: "Cloud default with fast multi-source synthesis",
    defaultModel: "gemini-helium",
    defaultBaseUrl: "",
  },
  {
    value: "ollama",
    label: "Local Ollama",
    hint: "Local OpenAI-compatible server via /v1",
    defaultModel: "qwen2.5:7b",
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
  },
  {
    value: "openai-compat",
    label: "OpenAI-Compatible",
    hint: "Self-hosted BionicGPT, vLLM, or LM Studio endpoint",
    defaultModel: "qwen2.5:7b",
    defaultBaseUrl: "http://127.0.0.1:3000/v1",
  },
  {
    value: "local-fts5",
    label: "Full-Text Search",
    hint: "Deterministic keyword search without an external model",
    defaultModel: "d1-fts5-extractive",
    defaultBaseUrl: "",
  },
];

interface BrainSettingsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: AiConfigView | undefined;
}

export function BrainSettingsDrawer({ open, onOpenChange, config }: BrainSettingsDrawerProps) {
  const queryClient = useQueryClient();
  const [provider, setProvider] = useState<AiProviderKind>("auto");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");

  useEffect(() => {
    if (!open || !config) return;
    setProvider(config.provider);
    setModel(config.model === "d1-fts5-extractive" ? "" : config.model);
    setBaseUrl(config.baseUrl ?? "");
    setApiKey("");
  }, [config, open]);

  const updateMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.search.updateAiConfig({
          payload: {
            provider,
            model: model.trim() || undefined,
            baseUrl: baseUrl.trim() || undefined,
            apiKey: apiKey.trim() || undefined,
          },
        }),
      ),
    onSuccess: async () => {
      setApiKey("");
      onOpenChange(false);
      await queryClient.invalidateQueries({ queryKey: ["search", "ai-config"] });
      toast.success("AI provider settings saved");
    },
    onError: (err) => {
      toast.error(
        extractApiErrorMessage(err, "Unable to save AI settings. Check your inputs and try again."),
      );
    },
  });

  const effectivePreset = provider === "auto" ? (config?.resolvedProvider ?? "gemini") : provider;

  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="right">
      <DrawerBackdrop className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px] transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
      <DrawerContent className="fixed inset-y-0 right-0 z-50 w-[min(460px,95vw)] h-dvh bg-[var(--surface-card)] border-l border-[var(--border-default)] flex flex-col shadow-2xl overscroll-contain">
        <div className="shrink-0 px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <SlidersHorizontal
                className="size-4 shrink-0 text-[var(--accent-brand)]"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <DrawerTitle className="text-base font-bold text-[var(--text-primary)]">
                AI provider settings
              </DrawerTitle>
            </div>
            <DrawerDescription className="text-xs text-[var(--text-muted)] mt-1">
              Choose a cloud model, a local endpoint, or keyword-only search. Credentials stay
              encrypted on the server.
            </DrawerDescription>
          </div>
          <DrawerClose
            aria-label="Close AI provider settings"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer transition-[background-color,color] duration-150"
          >
            <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
          </DrawerClose>
        </div>

        <form
          id="brain-settings-form"
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            updateMutation.mutate();
          }}
          className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-5"
        >
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">Provider</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PROVIDER_PRESETS.map((preset) => {
                const selected = effectivePreset === preset.value;
                return (
                  <button
                    key={preset.value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setProvider(preset.value);
                      setModel(preset.defaultModel);
                      setBaseUrl(preset.defaultBaseUrl);
                    }}
                    className={`text-start rounded-[10px] border p-3 transition-[background-color,border-color] duration-150 cursor-pointer space-y-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] ${
                      selected
                        ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]"
                        : "border-[var(--border-default)] bg-[var(--surface-subtle)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      {preset.label}
                    </div>
                    <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
                      {preset.hint}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {effectivePreset !== "local-fts5" && (
            <div className="space-y-4">
              <Field name="brain-provider-model" className="space-y-1.5">
                <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                  Model ID
                </FieldLabel>
                <Input
                  name="brain-provider-model"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={effectivePreset === "gemini" ? "gemini-helium" : "qwen2.5:7b"}
                  value={model}
                  onValueChange={setModel}
                  className={DRAWER_INPUT}
                />
              </Field>

              <Field name="brain-provider-endpoint" className="space-y-1.5">
                <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                  {effectivePreset === "gemini"
                    ? "AI Gateway URL (optional)"
                    : "OpenAI-compatible base URL"}
                </FieldLabel>
                {/* autoComplete="off" + non-auth field name prevents password managers autofilling user email */}
                <Input
                  type="url"
                  name="brain-provider-endpoint"
                  autoComplete="off"
                  data-1p-ignore="true"
                  data-lpignore="true"
                  spellCheck={false}
                  placeholder={
                    effectivePreset === "ollama"
                      ? "http://127.0.0.1:11434/v1"
                      : effectivePreset === "openai-compat"
                        ? "http://127.0.0.1:3000/v1"
                        : "https://gateway.ai.cloudflare.com/..."
                  }
                  value={baseUrl}
                  onValueChange={setBaseUrl}
                  className={DRAWER_INPUT}
                />
              </Field>

              <Field name="brain-provider-secret" className="space-y-1.5">
                <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                  API key {effectivePreset === "ollama" ? "(optional for Ollama)" : ""}
                </FieldLabel>
                <Input
                  type="password"
                  name="brain-provider-secret"
                  autoComplete="new-password"
                  data-agent-secret
                  data-1p-ignore="true"
                  data-lpignore="true"
                  placeholder={
                    config?.hasApiKey
                      ? "Saved — leave blank to keep current key"
                      : effectivePreset === "gemini"
                        ? "AIzaSy..."
                        : "Optional bearer token"
                  }
                  value={apiKey}
                  onValueChange={setApiKey}
                  className={DRAWER_INPUT}
                />
                <FieldDescription className="text-[11px] text-[var(--text-muted)]">
                  Stored server-side and never sent back to the browser.
                </FieldDescription>
              </Field>
            </div>
          )}
        </form>

        <div className="shrink-0 px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--surface-sidebar-footer)] flex items-center justify-end gap-2">
          <MarbleButton variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </MarbleButton>
          <MarbleButton
            type="submit"
            form="brain-settings-form"
            variant="primary"
            size="sm"
            loading={updateMutation.isPending}
          >
            {updateMutation.isPending ? "Saving…" : "Save settings"}
          </MarbleButton>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
