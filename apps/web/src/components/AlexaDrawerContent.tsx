import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AlexaSimulateIntent,
  AlexaSimulateResult,
  AlexaSummaryMode,
} from "@trackerdo/api-contract";
import { MarbleButton, StatusPill } from "@trackerdo/ui";
import { DrawerClose, DrawerDescription, DrawerTitle } from "@ui-sdk/react/drawer";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Mic,
  Play,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { extractApiErrorMessage, runApi } from "../lib/api-client.js";
import {
  COMPACT_INPUT_CLASS,
  FIELD_INPUT_CLASS,
  formatRelativeSyncTime,
  IntegrationSelect,
  IntegrationSwitch,
  type SelectOption,
} from "./IntegrationControls.js";

const IS_DEV = import.meta.env.DEV;

const SUMMARY_MODE_OPTIONS: SelectOption[] = [
  { value: "fast", label: "Fast D1 Snapshot ($0 LLM, <150ms)" },
  { value: "standup", label: "Saved Standup Draft (voice-sanitized)" },
];

const SIMULATOR_INTENT_OPTIONS: SelectOption[] = [
  { value: "GetSummaryIntent", label: "Get Daily Summary" },
  { value: "ListTasksIntent", label: "List Open Tasks" },
  { value: "AddTaskIntent", label: "Add New Task" },
  { value: "CompleteTaskIntent", label: "Complete Task" },
  { value: "LogWorkIntent", label: "Log Work Hours" },
  { value: "SyncSourcesIntent", label: "Sync Connected Sources" },
  { value: "DelegateToDevinIntent", label: "Delegate Task to Devin" },
  { value: "DevinStatusIntent", label: "Check Devin Status" },
  { value: "AskBrainIntent", label: "Ask TrackerDo Brain" },
];

const ALEXA_INTERACTION_MODEL = {
  interactionModel: {
    languageModel: {
      invocationName: "tracker buddy",
      intents: [
        { name: "AMAZON.CancelIntent", samples: [] },
        { name: "AMAZON.HelpIntent", samples: [] },
        { name: "AMAZON.StopIntent", samples: [] },
        {
          name: "AMAZON.YesIntent",
          samples: ["yes", "yes delegate it", "yes go ahead", "confirm", "do it"],
        },
        {
          name: "AMAZON.NoIntent",
          samples: ["no", "no cancel", "never mind", "skip it"],
        },
        { name: "AMAZON.FallbackIntent", samples: [] },
        { name: "AMAZON.NavigateHomeIntent", samples: [] },
        {
          name: "PairAccountIntent",
          slots: [{ name: "code", type: "AMAZON.NUMBER" }],
          samples: [
            "pair code {code}",
            "pair with code {code}",
            "pair {code}",
            "link code {code}",
            "link with code {code}",
            "link my account with code {code}",
            "connect code {code}",
            "code {code}",
          ],
        },
        {
          name: "GetSummaryIntent",
          slots: [{ name: "mode", type: "SUMMARY_MODE" }],
          samples: [
            "summary",
            "my summary",
            "task summary",
            "tasks summary",
            "daily summary",
            "today's summary",
            "work summary",
            "standup",
            "my standup",
            "daily standup",
            "{mode}",
            "my {mode}",
            "for my summary",
            "for summary",
            "for task summary",
            "for my task summary",
            "for daily summary",
            "for {mode}",
            "for my {mode}",
            "get my summary",
            "get summary",
            "get task summary",
            "give me my summary",
            "give me my daily summary",
            "give me task summary",
            "give me a summary",
            "give me my {mode}",
            "read my {mode}",
            "what is my summary",
            "what is on my plate today",
            "what do I have today",
            "brief me for today",
            "briefing",
          ],
        },
        {
          name: "ListTasksIntent",
          slots: [{ name: "priority", type: "PRIORITY_TYPE" }],
          samples: [
            "tasks",
            "my tasks",
            "open tasks",
            "list tasks",
            "list my tasks",
            "show my tasks",
            "what are my tasks",
            "what are my open tasks",
            "read my tasks",
            "{priority} tasks",
            "{priority} priority tasks",
            "list my {priority} tasks",
            "show my {priority} tasks",
            "what are my {priority} priority tasks",
          ],
        },
        {
          name: "AddTaskIntent",
          slots: [{ name: "taskTitle", type: "AMAZON.SearchQuery" }],
          samples: [
            "add a task {taskTitle}",
            "add task {taskTitle}",
            "create a task {taskTitle}",
            "create task {taskTitle}",
            "remind me to {taskTitle}",
          ],
        },
        {
          name: "CompleteTaskIntent",
          slots: [{ name: "taskTitle", type: "AMAZON.SearchQuery" }],
          samples: [
            "complete task {taskTitle}",
            "mark {taskTitle} as done",
            "finish task {taskTitle}",
            "close task {taskTitle}",
          ],
        },
        {
          name: "LogWorkIntent",
          slots: [
            { name: "hours", type: "AMAZON.NUMBER" },
            { name: "note", type: "AMAZON.SearchQuery" },
          ],
          samples: [
            "log {hours} hours",
            "add {hours} hours",
            "log work {note}",
            "log hours {note}",
            "add to my worklog {note}",
            "record work {note}",
            "update my worklog {note}",
          ],
        },
        {
          name: "SyncSourcesIntent",
          slots: [{ name: "source", type: "SOURCE_PROVIDER" }],
          samples: [
            "sync",
            "sync now",
            "sync all",
            "sync sources",
            "sync my sources",
            "sync tasks",
            "sync my tasks",
            "refresh my tasks",
            "refresh tasks",
            "pull latest tasks",
            "sync {source}",
            "sync my {source}",
            "refresh {source}",
          ],
        },
        {
          name: "DelegateToDevinIntent",
          slots: [{ name: "taskTitle", type: "AMAZON.SearchQuery" }],
          samples: [
            "delegate {taskTitle} to devin",
            "send {taskTitle} to devin",
            "assign {taskTitle} to devin",
            "have devin work on {taskTitle}",
            "ask devin to {taskTitle}",
            "hand off {taskTitle} to devin",
          ],
        },
        {
          name: "DevinStatusIntent",
          samples: [
            "devin",
            "devin status",
            "devin update",
            "devin updates",
            "devin sessions",
            "what is devin working on",
            "what is devin doing",
            "check devin status",
            "check on devin",
            "how is devin doing",
            "list my devin sessions",
          ],
        },
        {
          name: "AskBrainIntent",
          slots: [{ name: "question", type: "AMAZON.SearchQuery" }],
          samples: [
            "ask brain {question}",
            "search {question}",
            "find {question}",
            "what did I do about {question}",
          ],
        },
      ],
      types: [
        {
          name: "PRIORITY_TYPE",
          values: [
            { name: { value: "urgent", synonyms: ["critical", "p0", "blocker"] } },
            { name: { value: "high", synonyms: ["important", "p1"] } },
            { name: { value: "medium", synonyms: ["normal", "p2"] } },
            { name: { value: "low", synonyms: ["minor", "p3"] } },
          ],
        },
        {
          name: "SUMMARY_MODE",
          values: [
            {
              name: {
                value: "summary",
                synonyms: [
                  "daily summary",
                  "task summary",
                  "tasks summary",
                  "work summary",
                  "today's summary",
                  "briefing",
                  "overview",
                  "status",
                ],
              },
            },
            {
              name: { value: "standup", synonyms: ["stand up", "standup draft", "daily standup"] },
            },
          ],
        },
        {
          name: "SOURCE_PROVIDER",
          values: [
            { name: { value: "github", synonyms: ["git hub", "pull requests", "prs"] } },
            { name: { value: "jira", synonyms: ["jira cloud", "tickets"] } },
            { name: { value: "gtasks", synonyms: ["google tasks", "google"] } },
            { name: { value: "mcp", synonyms: ["meetings", "custom mcp"] } },
            { name: { value: "devin", synonyms: ["devin sessions"] } },
            { name: { value: "all", synonyms: ["everything", "all sources"] } },
          ],
        },
      ],
    },
  },
};

export function AlexaGlyph({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 1.5C6.201 1.5 1.5 6.201 1.5 12c0 4.389 2.697 8.146 6.524 9.71.232.094.476-.081.476-.332v-1.89c0-.84-.592-1.564-1.409-1.768A6.12 6.12 0 0 1 5.875 12c0-3.383 2.742-6.125 6.125-6.125S18.125 8.617 18.125 12c0 3.272-2.569 5.946-5.801 6.115a.34.34 0 0 0-.324.34v2.067c0 .201.17.36.372.347 5.652-.348 10.128-4.155 10.128-8.869 0-5.799-4.701-10.5-10.5-10.5Z" />
    </svg>
  );
}

export function AlexaTile({ size = "md" }: { size?: "sm" | "md" }) {
  const box = size === "sm" ? "size-9 rounded-[9px]" : "size-10 rounded-[10px]";
  const icon = size === "sm" ? "size-[18px]" : "size-5";
  return (
    <div
      className={`inline-flex shrink-0 items-center justify-center border border-transparent shadow-[var(--shadow-border)] bg-[#00CAFF]/14 text-[#00A8E8] dark:bg-[#00CAFF]/18 dark:text-[#38D4FF] ${box}`}
    >
      <AlexaGlyph className={icon} />
    </div>
  );
}

export function AlexaDrawerContent() {
  const queryClient = useQueryClient();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [skillIdDraft, setSkillIdDraft] = useState("");
  const [simIntent, setSimIntent] = useState<AlexaSimulateIntent>("GetSummaryIntent");
  const [simQuery, setSimQuery] = useState("");
  const [simHours, setSimHours] = useState("1.5");
  const [simResult, setSimResult] = useState<AlexaSimulateResult | null>(null);

  const statusQuery = useQuery({
    queryKey: ["alexa", "status"],
    queryFn: () => runApi((api) => api.alexa.status()),
  });

  const status = statusQuery.data;
  const savedSkillId = status?.prefs.skillId ?? null;

  useEffect(() => {
    setSkillIdDraft(savedSkillId ?? "");
  }, [savedSkillId]);

  const copyValue = async (key: string, value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast.success(`Copied ${label}`);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      toast.error("Could not access clipboard");
    }
  };

  const downloadInteractionModel = () => {
    const blob = new Blob([JSON.stringify(ALEXA_INTERACTION_MODEL, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "trackerdo-alexa-interaction-model.json";
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Downloaded Alexa interaction model JSON");
  };

  const pairCodeMutation = useMutation({
    mutationFn: () => runApi((api) => api.alexa.createPairCode()),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["alexa", "status"] });
      toast.success(`Pairing code ${res.code} generated (valid 10m)`);
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Failed to generate pairing code"));
    },
  });

  const updatePrefsMutation = useMutation({
    mutationFn: (payload: {
      requireDevinConfirmation?: boolean;
      preferCachedSummary?: boolean;
      summaryMode?: AlexaSummaryMode;
      skillId?: string | null;
    }) => runApi((api) => api.alexa.updatePrefs({ payload })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["alexa", "status"] });
      toast.success("Alexa preferences saved");
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Failed to update Alexa preferences"));
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: () => runApi((api) => api.alexa.unlink()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["alexa", "status"] });
      toast.success("Alexa device unlinked");
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Failed to unlink Alexa"));
    },
  });

  const simulateMutation = useMutation({
    mutationFn: (payload: {
      intent: AlexaSimulateIntent;
      query?: string;
      taskTitle?: string;
      hours?: number;
      note?: string;
      sessionAttributesJson?: string;
    }) => runApi((api) => api.alexa.simulate({ payload })),
    onSuccess: (res) => {
      setSimResult(res);
      void queryClient.invalidateQueries({ queryKey: ["alexa", "status"] });
      if (
        res.intent === "AddTaskIntent" ||
        res.intent === "CompleteTaskIntent" ||
        res.intent === "DelegateToDevinIntent" ||
        res.intent === "AMAZON.YesIntent"
      ) {
        void queryClient.invalidateQueries({ queryKey: ["tasks"] });
        void queryClient.invalidateQueries({ queryKey: ["devin"] });
      }
      if (res.intent === "LogWorkIntent") {
        void queryClient.invalidateQueries({ queryKey: ["worklogs"] });
      }
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Voice simulation failed"));
    },
  });

  const runSimulator = () => {
    const trimmed = simQuery.trim();
    const hoursNum = Number.parseFloat(simHours);
    simulateMutation.mutate({
      intent: simIntent,
      query: trimmed || undefined,
      taskTitle:
        simIntent === "AddTaskIntent" ||
        simIntent === "CompleteTaskIntent" ||
        simIntent === "DelegateToDevinIntent"
          ? trimmed || undefined
          : undefined,
      hours: simIntent === "LogWorkIntent" && Number.isFinite(hoursNum) ? hoursNum : undefined,
      note: simIntent === "LogWorkIntent" ? trimmed || undefined : undefined,
    });
  };

  const needsQueryInput =
    simIntent === "AddTaskIntent" ||
    simIntent === "CompleteTaskIntent" ||
    simIntent === "LogWorkIntent" ||
    simIntent === "DelegateToDevinIntent" ||
    simIntent === "AskBrainIntent";

  const queryPlaceholder =
    simIntent === "AddTaskIntent"
      ? "e.g. high priority fix OAuth redirect bug"
      : simIntent === "DelegateToDevinIntent"
        ? "e.g. OAuth redirect bug"
        : simIntent === "CompleteTaskIntent"
          ? "e.g. OAuth redirect bug"
          : simIntent === "LogWorkIntent"
            ? "e.g. shipped Alexa voice integration"
            : "e.g. what did I work on this week?";

  return (
    <>
      <div className="shrink-0 px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <AlexaTile />
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <DrawerTitle className="text-base font-bold text-[var(--text-primary)] tracking-[-0.02em]">
                Amazon Alexa Voice Control
              </DrawerTitle>
              <StatusPill tone="blue">Beta · Self-Hosted Skill</StatusPill>
              <StatusPill tone={status?.linked ? "mint" : "neutral"}>
                {status?.linked ? "Paired" : "Not paired"}
              </StatusPill>
            </div>
            <DrawerDescription className="text-xs text-[var(--text-secondary)] leading-relaxed">
              Hear quick daily summaries, add tasks, log hours, and check coding agent status from
              any Echo device using your custom Alexa skill.
            </DrawerDescription>
          </div>
        </div>
        <DrawerClose
          aria-label="Close Alexa drawer"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
        >
          <X className="size-4" strokeWidth={2} aria-hidden="true" />
        </DrawerClose>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 space-y-5">
        {/* Readiness & Linked Status */}
        <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  {status?.linked ? "Echo account linked" : "Ready to pair your Echo"}
                </span>
                {status?.devinConnected ? (
                  <StatusPill tone="violet">
                    <Sparkles className="size-3" strokeWidth={2} aria-hidden="true" />
                    Devin Ready
                  </StatusPill>
                ) : (
                  <StatusPill tone="amber">Connect Devin to delegate</StatusPill>
                )}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                {status?.linked
                  ? `Linked ${formatRelativeSyncTime(status.linkedAt).relative}${status.alexaUserIdSuffix ? ` · ID …${status.alexaUserIdSuffix}` : ""}`
                  : "Pair in 30 seconds with a 6-digit voice code or Alexa OAuth Account Linking."}
              </div>
            </div>
            {status?.linked && (
              <MarbleButton
                variant="danger"
                size="sm"
                data-agent-confirm="Unlink your Amazon Alexa device from TrackerDo?"
                loading={unlinkMutation.isPending}
                onClick={() => unlinkMutation.mutate()}
              >
                <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                Unlink
              </MarbleButton>
            )}
          </div>
        </div>

        {/* Step 1: 6-Digit Voice Pairing Code */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="mono-label">1. QUICK VOICE PAIRING (PERSONAL)</div>
            <MarbleButton
              variant="primary"
              size="sm"
              loading={pairCodeMutation.isPending}
              onClick={() => pairCodeMutation.mutate()}
            >
              <KeyRound className="size-3.5" strokeWidth={2} aria-hidden="true" />
              {status?.activePairingCode ? "Regenerate Code" : "Generate 6-Digit Code"}
            </MarbleButton>
          </div>

          {status?.activePairingCode ? (
            <div className="rounded-[10px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="font-mono text-2xl font-bold tracking-[0.22em] text-[var(--accent-brand-text)] tabular-nums">
                  {status.activePairingCode}
                </div>
                <MarbleButton
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    copyValue(
                      "pair-phrase",
                      `Alexa, ask tracker buddy to link code ${status.activePairingCode}`,
                      "voice pairing phrase",
                    )
                  }
                >
                  {copiedKey === "pair-phrase" ? (
                    <Check
                      className="size-3.5 text-emerald-500"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  )}
                  Copy phrase
                </MarbleButton>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                Say:{" "}
                <span className="font-medium text-[var(--text-primary)]">
                  “Alexa, ask tracker buddy to link code {status.activePairingCode}”
                </span>
              </p>
            </div>
          ) : (
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              Generate a one-time 6-digit code and speak it to Alexa after enabling your skill in
              the setup instructions below.
            </p>
          )}
        </section>

        {/* Step 2: Voice Optimization & Safety Preferences */}
        {status && (
          <section className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
            <div className="mono-label">2. VOICE PREFERENCES & OPTIMIZATIONS</div>

            <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] p-3.5 space-y-3">
              <div className="space-y-1">
                <IntegrationSwitch
                  checked={status.prefs.requireDevinConfirmation}
                  label="Voice confirmation before Devin"
                  disabled={updatePrefsMutation.isPending}
                  onCheckedChange={(checked) =>
                    updatePrefsMutation.mutate({ requireDevinConfirmation: checked })
                  }
                />
                <p className="text-[11px] text-[var(--text-muted)]">
                  Ask “Should I delegate this to Devin?” before launching a Devin session.
                </p>
              </div>

              <div className="h-px bg-[var(--border-subtle)]" />

              <div className="space-y-1">
                <IntegrationSwitch
                  checked={status.prefs.preferCachedSummary}
                  label="90-second edge KV summary cache"
                  disabled={updatePrefsMutation.isPending}
                  onCheckedChange={(checked) =>
                    updatePrefsMutation.mutate({ preferCachedSummary: checked })
                  }
                />
                <p className="text-[11px] text-[var(--text-muted)]">
                  Serve repeat summary requests in under 10ms with zero D1 or LLM cost.
                </p>
              </div>

              <div className="h-px bg-[var(--border-subtle)]" />

              <div className="space-y-1.5">
                <span className="text-xs font-medium text-[var(--text-primary)]">
                  Default Summary Mode
                </span>
                <IntegrationSelect
                  ariaLabel="Default Alexa summary mode"
                  value={status.prefs.summaryMode}
                  options={SUMMARY_MODE_OPTIONS}
                  disabled={updatePrefsMutation.isPending}
                  onChange={(next) =>
                    updatePrefsMutation.mutate({ summaryMode: next as AlexaSummaryMode })
                  }
                />
              </div>
            </div>
          </section>
        )}

        {/* Dev-only Voice Command Simulator & Alexa Developer Console Setup */}
        {IS_DEV && (
          <section className="space-y-3 pt-2 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <div className="mono-label">3. VOICE COMMAND SIMULATOR</div>
              <StatusPill tone="blue">
                <Mic className="size-3" strokeWidth={2} aria-hidden="true" />
                Live API
              </StatusPill>
            </div>

            <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] p-3.5 space-y-3">
              <IntegrationSelect
                ariaLabel="Select Alexa voice command to simulate"
                value={simIntent}
                options={SIMULATOR_INTENT_OPTIONS}
                onChange={(next) => {
                  setSimIntent(next as AlexaSimulateIntent);
                  setSimResult(null);
                }}
              />

              {simIntent === "LogWorkIntent" && (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-[var(--text-secondary)] shrink-0">
                    Hours:
                  </span>
                  <Input
                    type="number"
                    step="0.25"
                    min="0"
                    max="24"
                    value={simHours}
                    onChange={(e) => setSimHours(e.target.value)}
                    className={`${COMPACT_INPUT_CLASS} max-w-[110px]`}
                  />
                </div>
              )}

              {needsQueryInput && (
                <Input
                  value={simQuery}
                  onChange={(e) => setSimQuery(e.target.value)}
                  placeholder={queryPlaceholder}
                  className={FIELD_INPUT_CLASS}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      runSimulator();
                    }
                  }}
                />
              )}

              <MarbleButton
                variant="primary"
                size="sm"
                className="w-full justify-center"
                loading={simulateMutation.isPending}
                onClick={runSimulator}
              >
                <Play className="size-3.5 translate-x-px" strokeWidth={2} aria-hidden="true" />
                {simulateMutation.isPending ? "Running voice intent…" : "Test Voice Command"}
              </MarbleButton>

              {simResult && (
                <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                      {simResult.cardTitle}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] tabular-nums">
                        <Zap
                          className="size-2.5 text-amber-500"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        {simResult.latencyMs}ms
                      </span>
                      {simResult.cached && <StatusPill tone="mint">KV HIT</StatusPill>}
                    </div>
                  </div>
                  <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                    “{simResult.speechText}”
                  </p>
                  {simResult.cardContent && (
                    <pre className="whitespace-pre-wrap rounded-[6px] bg-[var(--surface-subtle)] p-2 font-mono text-[11px] text-[var(--text-secondary)] leading-relaxed">
                      {simResult.cardContent}
                    </pre>
                  )}

                  {simResult.pendingConfirmation && simResult.sessionAttributesJson && (
                    <div className="flex items-center gap-2 pt-1">
                      <MarbleButton
                        variant="primary"
                        size="sm"
                        loading={
                          simulateMutation.isPending &&
                          simulateMutation.variables?.intent === "AMAZON.YesIntent"
                        }
                        disabled={simulateMutation.isPending}
                        onClick={() =>
                          simulateMutation.mutate({
                            intent: "AMAZON.YesIntent",
                            sessionAttributesJson: simResult.sessionAttributesJson ?? undefined,
                          })
                        }
                      >
                        <CheckCircle2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                        Say “Yes”
                      </MarbleButton>
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        loading={
                          simulateMutation.isPending &&
                          simulateMutation.variables?.intent === "AMAZON.NoIntent"
                        }
                        disabled={simulateMutation.isPending}
                        onClick={() =>
                          simulateMutation.mutate({
                            intent: "AMAZON.NoIntent",
                            sessionAttributesJson: simResult.sessionAttributesJson ?? undefined,
                          })
                        }
                      >
                        Say “No”
                      </MarbleButton>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Collapsible Amazon Developer Console Setup (available in prod & dev) */}
        {status && (
          <details className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3.5 space-y-3">
            <summary className="cursor-pointer text-xs font-semibold text-[var(--text-primary)] select-none">
              Skill setup instructions (Amazon Developer Console &amp; Skill ID)
            </summary>

            <div className="pt-3 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  Create a private custom Alexa Skill pointing to your TrackerDo endpoint, then
                  return above to pair with a 6-digit code.
                </span>
                <a
                  href="https://developer.amazon.com/alexa/console/ask"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--accent-brand-text)] hover:underline"
                >
                  Open Console
                  <ExternalLink
                    className="size-3 rtl:-scale-x-100"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </a>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                    HTTPS Skill Endpoint
                  </span>
                  <button
                    type="button"
                    onClick={() => copyValue("webhook", status.webhookUrl, "Alexa webhook URL")}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    {copiedKey === "webhook" ? (
                      <Check
                        className="size-3 text-emerald-500"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy className="size-3" strokeWidth={2} aria-hidden="true" />
                    )}
                    Copy
                  </button>
                </div>
                <div className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-secondary)] break-all">
                  {status.webhookUrl}
                </div>
              </div>

              <Field className="space-y-1.5">
                <FieldLabel className="text-xs font-medium text-[var(--text-primary)]">
                  Restrict to Alexa Skill ID (optional)
                </FieldLabel>
                <div className="flex items-center gap-2">
                  <Input
                    value={skillIdDraft}
                    onChange={(e) => setSkillIdDraft(e.target.value)}
                    placeholder="amzn1.ask.skill.xxxxxxxx-xxxx-..."
                    className={COMPACT_INPUT_CLASS}
                  />
                  <MarbleButton
                    variant="outline"
                    size="sm"
                    loading={updatePrefsMutation.isPending}
                    onClick={() =>
                      updatePrefsMutation.mutate({ skillId: skillIdDraft.trim() || null })
                    }
                  >
                    Save
                  </MarbleButton>
                </div>
                <FieldDescription className="text-[11px] text-[var(--text-muted)]">
                  Optional security lock: reject requests from any other Alexa Skill ID.
                </FieldDescription>
              </Field>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                    Optional OAuth 2.0 Account Linking
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      copyValue(
                        "oauth",
                        `Authorization URI: ${status.oauthAuthorizeUrl}\nAccess Token URI: ${status.oauthTokenUrl}`,
                        "OAuth URLs",
                      )
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    {copiedKey === "oauth" ? (
                      <Check
                        className="size-3 text-emerald-500"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                    ) : (
                      <Copy className="size-3" strokeWidth={2} aria-hidden="true" />
                    )}
                    Copy URLs
                  </button>
                </div>
                <div className="rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-muted)] space-y-0.5 break-all">
                  <div>Auth: {status.oauthAuthorizeUrl}</div>
                  <div>Token: {status.oauthTokenUrl}</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <MarbleButton
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    copyValue(
                      "model-json",
                      JSON.stringify(ALEXA_INTERACTION_MODEL, null, 2),
                      "Interaction Model JSON",
                    )
                  }
                >
                  {copiedKey === "model-json" ? (
                    <Check
                      className="size-3.5 text-emerald-500"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  ) : (
                    <Copy className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  )}
                  Copy Interaction Model JSON
                </MarbleButton>
                <MarbleButton variant="ghost" size="sm" onClick={downloadInteractionModel}>
                  <Download className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  Download JSON
                </MarbleButton>
              </div>

              <div className="flex items-start gap-2 text-[11px] text-[var(--text-muted)]">
                <ShieldCheck
                  className="size-3.5 shrink-0 mt-0.5 text-emerald-500"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span>
                  Choose “My development endpoint is a sub-domain of a domain that has a wildcard
                  certificate from a certificate authority” in Alexa Console → Endpoint.
                </span>
              </div>
            </div>
          </details>
        )}

        {/* Recent Voice Activity */}
        {status && status.recentEvents.length > 0 && (
          <section className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
            <div className="mono-label">RECENT VOICE ACTIVITY ({status.recentEvents.length})</div>
            <div className="space-y-1.5">
              {status.recentEvents.slice(0, 6).map((evt) => (
                <div
                  key={evt.id}
                  className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-mono font-semibold text-[var(--text-primary)]">
                      {evt.intent}
                    </span>
                    <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] tabular-nums">
                      {evt.cached && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-px font-mono text-emerald-700 dark:text-emerald-300">
                          CACHED
                        </span>
                      )}
                      <span>{evt.latencyMs}ms</span>
                      <span>·</span>
                      <span>{formatRelativeSyncTime(evt.createdAt).relative}</span>
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                    {evt.spokenSummary}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
