import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  DevinBotConnectionMode,
  DevinBotDiscoverCandidate,
  DevinBotItem,
  DevinBotKind,
  IntegrationConnection,
  ProjectSummary,
} from "@trackerdo/api-contract";
import { MarbleButton, StatusPill } from "@trackerdo/ui";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertTriangle,
  Bot,
  Check,
  GitBranch,
  Globe,
  Link2,
  Loader2,
  MessageSquare,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Webhook,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { runApi } from "../../lib/api-client.js";

const FIELD_CLASS =
  "w-full rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 py-2 text-base sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:border-[var(--accent-brand)] focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/25";

const BOT_KIND_OPTIONS: ReadonlyArray<{
  value: DevinBotKind;
  label: string;
  hint: string;
  icon: typeof Sun;
}> = [
  {
    value: "outcome_bot",
    label: "Outcome Bot",
    hint: "Long-running Devin Bot tied to a product or milestone goal.",
    icon: Sparkles,
  },
  {
    value: "ci_bot",
    label: "CI & Review Bot",
    hint: "Watches failing checks, PR reviews, or dependency updates on this board.",
    icon: GitBranch,
  },
  {
    value: "holiday_bot",
    label: "Holiday Bot",
    hint: "Persistent Devin Bot that ships queued PRs while you're away and checks in when blocked.",
    icon: Sun,
  },
  {
    value: "custom_bot",
    label: "Custom Bot",
    hint: "Any Devin Bot connected via Session URL, Native API, Slack Bridge, or Webhook.",
    icon: Bot,
  },
];

const CONNECTION_MODES: ReadonlyArray<{
  value: DevinBotConnectionMode;
  label: string;
  description: string;
  icon: typeof Link2;
}> = [
  {
    value: "devin_v3_session",
    label: "Devin Session / URL",
    description: "Paste any Devin Bot or Session URL (recommended)",
    icon: Link2,
  },
  {
    value: "devin_v3_bot_api",
    label: "Native Bot API",
    description: "Direct Devin v3 Bots API with session fallback",
    icon: Globe,
  },
  {
    value: "slack_bridge",
    label: "Slack Bridge",
    description: "Message @Devin in a board-bound Slack channel",
    icon: MessageSquare,
  },
  {
    value: "webhook",
    label: "Webhook",
    description: "Dispatch structured JSON payloads to a custom Bot webhook",
    icon: Webhook,
  },
];

export interface ConnectDevinBotDrawerProps {
  open: boolean;
  onClose: () => void;
  projects: readonly ProjectSummary[];
  defaultProjectId?: string;
  presetKind?: DevinBotKind;
  editingBot?: DevinBotItem | null;
  onSaved?: (bot: DevinBotItem) => void;
}

export function ConnectDevinBotDrawer({
  open,
  onClose,
  projects,
  defaultProjectId,
  presetKind,
  editingBot,
  onSaved,
}: ConnectDevinBotDrawerProps) {
  const queryClient = useQueryClient();
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const initialProjectId = useMemo(() => {
    if (editingBot?.projectId) return editingBot.projectId;
    if (defaultProjectId && defaultProjectId !== "all" && defaultProjectId !== "inbox") {
      return defaultProjectId;
    }
    return projects[0]?.id ?? "";
  }, [editingBot, defaultProjectId, projects]);

  const [projectId, setProjectId] = useState(initialProjectId);
  const [integrationId, setIntegrationId] = useState<string>(editingBot?.integrationId ?? "");
  const [name, setName] = useState(editingBot?.name ?? "");
  const [kind, setKind] = useState<DevinBotKind>(editingBot?.kind ?? presetKind ?? "outcome_bot");
  const [connectionMode, setConnectionMode] = useState<DevinBotConnectionMode>(
    editingBot?.connectionMode ?? "devin_v3_session",
  );
  const [botUrl, setBotUrl] = useState(editingBot?.botUrl ?? editingBot?.botSessionId ?? "");
  const [externalBotId, setExternalBotId] = useState(editingBot?.externalBotId ?? "");
  const [botSessionId, setBotSessionId] = useState(editingBot?.botSessionId ?? "");
  const [outcomeGoal, setOutcomeGoal] = useState(editingBot?.outcomeGoal ?? "");
  const [slackChannelId, setSlackChannelId] = useState(editingBot?.slackChannelId ?? "");
  const [slackHandle, setSlackHandle] = useState(editingBot?.slackHandle ?? "@Devin");
  const [webhookUrl, setWebhookUrl] = useState(editingBot?.webhookUrl ?? "");
  const [autoIngestChildren, setAutoIngestChildren] = useState(
    editingBot?.autoIngestChildren ?? true,
  );
  const [autoIncludeInStandup, setAutoIncludeInStandup] = useState(
    editingBot?.autoIncludeInStandup ?? true,
  );
  const [autoCreateUnmatchedTasks, setAutoCreateUnmatchedTasks] = useState(
    editingBot?.autoCreateUnmatchedTasks ?? false,
  );
  const [requireSlackApproval, setRequireSlackApproval] = useState(
    editingBot?.requireSlackApproval ?? false,
  );
  const [discovered, setDiscovered] = useState<DevinBotDiscoverCandidate[]>([]);
  const [discoverHint, setDiscoverHint] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setProjectId(initialProjectId);
    setIntegrationId(editingBot?.integrationId ?? "");
    setName(
      editingBot?.name ??
        (presetKind === "holiday_bot"
          ? "Devin Holiday Bot"
          : presetKind === "ci_bot"
            ? "CI & Review Bot"
            : ""),
    );
    setKind(editingBot?.kind ?? presetKind ?? "holiday_bot");
    setConnectionMode(editingBot?.connectionMode ?? "devin_v3_session");
    setBotUrl(editingBot?.botUrl ?? editingBot?.botSessionId ?? "");
    setExternalBotId(editingBot?.externalBotId ?? "");
    setBotSessionId(editingBot?.botSessionId ?? "");
    setOutcomeGoal(editingBot?.outcomeGoal ?? "");
    setSlackChannelId(editingBot?.slackChannelId ?? "");
    setSlackHandle(editingBot?.slackHandle ?? "@Devin");
    setWebhookUrl(editingBot?.webhookUrl ?? "");
    setAutoIngestChildren(editingBot?.autoIngestChildren ?? true);
    setAutoIncludeInStandup(editingBot?.autoIncludeInStandup ?? true);
    setAutoCreateUnmatchedTasks(editingBot?.autoCreateUnmatchedTasks ?? false);
    setRequireSlackApproval(editingBot?.requireSlackApproval ?? false);
    setDiscovered([]);
    setDiscoverHint(null);
    setNameError(null);
  }, [open, editingBot, initialProjectId, presetKind]);

  const integrationsQuery = useQuery<readonly IntegrationConnection[]>({
    queryKey: ["integrations"],
    queryFn: () => runApi((api) => api.integrations.list()),
    enabled: open,
  });

  const devinIntegrations = useMemo(
    () => (integrationsQuery.data ?? []).filter((i) => i.provider === "devin"),
    [integrationsQuery.data],
  );

  // Auto-select board's project-private Devin account (or single global account) when project changes
  useEffect(() => {
    if (!open || editingBot) return;
    const privateForBoard = devinIntegrations.find(
      (i) => i.scope === "project" && i.ownerProjectId === projectId,
    );
    if (privateForBoard) {
      setIntegrationId(privateForBoard.id);
      return;
    }
    if (!integrationId && devinIntegrations.length === 1 && devinIntegrations[0]) {
      setIntegrationId(devinIntegrations[0].id);
    }
  }, [open, editingBot, projectId, devinIntegrations, integrationId]);

  const discoverMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.devinBots.discover({
          query: {
            projectId: projectId || undefined,
            integrationId: integrationId || undefined,
          },
        }),
      ),
    onSuccess: (res) => {
      setDiscovered([...res.items]);
      setDiscoverHint(
        res.items.length > 0
          ? `Found ${res.items.length} candidate bots (${res.nativeBotsAvailable ? "Native Bot API" : "Inferred from v3 Sessions"}).`
          : (res.reason ?? "No existing Bots found yet — paste a Bot or Session URL below."),
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to discover Devin Bots.");
    },
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new Error("Enter a name for this Devin Bot.");
      if (!projectId) throw new Error("Select a Project Board for this Bot.");

      if (editingBot) {
        return runApi((api) =>
          api.devinBots.update({
            params: { id: editingBot.id },
            payload: {
              projectId,
              integrationId: integrationId || null,
              name: name.trim(),
              kind,
              connectionMode,
              botUrlOrId: botUrl.trim() || botSessionId.trim() || externalBotId.trim() || null,
              outcomeGoal: outcomeGoal.trim(),
              slackChannelId: slackChannelId.trim() || null,
              slackHandle: slackHandle.trim() || null,
              webhookUrl: webhookUrl.trim() || null,
              autoIngestChildren,
              autoIncludeInStandup,
              autoCreateUnmatchedTasks,
              requireSlackApproval,
            },
          }),
        );
      }

      return runApi((api) =>
        api.devinBots.create({
          payload: {
            projectId,
            integrationId: integrationId || undefined,
            name: name.trim(),
            kind,
            connectionMode,
            botUrlOrId: botUrl.trim() || undefined,
            externalBotId: externalBotId.trim() || undefined,
            botSessionId: botSessionId.trim() || undefined,
            outcomeGoal: outcomeGoal.trim(),
            slackChannelId: slackChannelId.trim() || undefined,
            slackHandle: slackHandle.trim() || undefined,
            webhookUrl: webhookUrl.trim() || undefined,
            autoIngestChildren,
            autoIncludeInStandup,
            autoCreateUnmatchedTasks,
            requireSlackApproval,
          },
        }),
      );
    },
    onSuccess: (saved) => {
      if (saved.lastError) {
        toast.error(`${saved.name} saved, but sync reported: ${saved.lastError}`);
      } else {
        toast.success(editingBot ? `Updated ${saved.name}` : `Connected ${saved.name} to board`);
      }
      void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
      void queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      onSaved?.(saved);
      onClose();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Unable to save Devin Bot.");
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setNameError("Enter a name for this Devin Bot.");
      nameInputRef.current?.focus();
      return;
    }
    setNameError(null);
    saveMutation.mutate();
  };

  return (
    <Drawer
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      side="right"
    >
      <DrawerBackdrop className="fixed inset-0 m-0 z-40 bg-black/45" />
      <DrawerContent className="fixed inset-y-0 end-0 m-0 z-50 flex h-dvh w-full max-w-[560px] flex-col border-s border-[var(--border-default)] bg-[var(--surface-card)] shadow-2xl overscroll-contain">
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]">
              <Bot className="h-5 w-5" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <DrawerTitle className="truncate text-base font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
                {editingBot ? `Configure ${editingBot.name}` : "Connect Devin Bot"}
              </DrawerTitle>
              <DrawerDescription className="text-xs text-[var(--text-secondary)]">
                Bind a persistent Devin Bot strictly to one Project Board and Devin account.
              </DrawerDescription>
            </div>
          </div>
          <DrawerClose
            aria-label="Close connect bot drawer"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
          >
            <X className="h-4 w-4" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
          </DrawerClose>
        </div>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          {/* Scrollable Body */}
          <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
            {editingBot?.lastError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[12px] border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800 dark:text-amber-200"
              >
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span className="min-w-0 break-words">{editingBot.lastError}</span>
              </div>
            )}

            {/* Board + Credential Firewall */}
            <div className="rounded-[14px] border border-transparent bg-[var(--surface-subtle)] p-4 shadow-[var(--shadow-border)]">
              <div className="mb-3 flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-brand-text)]">
                <ShieldCheck
                  className="h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>Project Board &amp; Credential Isolation</span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    Project Board
                  </span>
                  <select
                    name="projectId"
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className={FIELD_CLASS}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    Bound Devin Account
                  </span>
                  <select
                    name="integrationId"
                    value={integrationId}
                    onChange={(e) => setIntegrationId(e.target.value)}
                    className={FIELD_CLASS}
                  >
                    <option value="">Use board&apos;s bound Devin integration</option>
                    {devinIntegrations.map((i) => {
                      const ownerName =
                        i.scope === "project" && i.ownerProjectId
                          ? (projects.find((p) => p.id === i.ownerProjectId)?.name ?? "Board")
                          : null;
                      const scopeTag = ownerName ? ` (Private · ${ownerName})` : " (Global)";
                      return (
                        <option key={i.id} value={i.id}>
                          {(i.displayName || i.toolName || `Devin (${i.id.slice(0, 6)})`) +
                            scopeTag}
                        </option>
                      );
                    })}
                  </select>
                </label>
              </div>
              <p className="mt-2.5 text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                Fail-closed firewall: all syncs, messages, and task delegations authenticate only
                with this Bot&apos;s bound Devin account — never another org&apos;s key.
              </p>
            </div>

            {/* Bot Kind */}
            <div className="space-y-2">
              <span className="text-xs font-semibold text-[var(--text-secondary)]">Bot Type</span>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {BOT_KIND_OPTIONS.map((opt) => {
                  const Icon = opt.icon;
                  const active = kind === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setKind(opt.value);
                        if (!name.trim() && opt.value === "holiday_bot") {
                          setName("Devin Holiday Bot");
                          setNameError(null);
                        }
                      }}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-[12px] border p-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40 ${
                        active
                          ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)]"
                          : "border-[var(--border-subtle)] bg-[var(--surface-card)] hover:bg-[var(--surface-subtle)]"
                      }`}
                    >
                      <Icon
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          active ? "text-[var(--accent-brand)]" : "text-[var(--text-muted)]"
                        }`}
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                          {opt.label}
                        </div>
                        <div className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-[var(--text-secondary)]">
                          {opt.hint}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Name & Outcome Goal */}
            <div className="space-y-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">Bot Name</span>
                <input
                  ref={nameInputRef}
                  type="text"
                  name="botName"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    if (nameError && e.target.value.trim()) setNameError(null);
                  }}
                  aria-invalid={Boolean(nameError)}
                  aria-describedby={nameError ? "devin-bot-name-error" : undefined}
                  placeholder="Hobby Lab Holiday Bot"
                  className={FIELD_CLASS}
                />
                {nameError && (
                  <p
                    id="devin-bot-name-error"
                    role="alert"
                    className="text-xs text-rose-600 dark:text-rose-400"
                  >
                    {nameError}
                  </p>
                )}
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">
                  Outcome Goal
                </span>
                <textarea
                  rows={3}
                  name="outcomeGoal"
                  value={outcomeGoal}
                  onChange={(e) => setOutcomeGoal(e.target.value)}
                  placeholder="Keep main green, triage open PRs, and ship queued tasks…"
                  className={`${FIELD_CLASS} resize-none`}
                />
              </label>
            </div>

            {/* Connection Mode */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--text-secondary)]">
                  Connection Mode
                </span>
                {(connectionMode === "devin_v3_session" ||
                  connectionMode === "devin_v3_bot_api") && (
                  <button
                    type="button"
                    onClick={() => discoverMutation.mutate()}
                    disabled={discoverMutation.isPending}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--accent-brand-text)] transition-opacity hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                  >
                    {discoverMutation.isPending ? (
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                    ) : (
                      <Search
                        className="h-3 w-3"
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                    )}
                    Auto-Discover from Devin
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {CONNECTION_MODES.map((m) => {
                  const Icon = m.icon;
                  const active = connectionMode === m.value;
                  return (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => setConnectionMode(m.value)}
                      className={`flex cursor-pointer items-start gap-2.5 rounded-[10px] border px-3 py-2.5 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40 ${
                        active
                          ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                          : "border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <Icon
                        className="mt-0.5 h-3.5 w-3.5 shrink-0"
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <div className="truncate text-xs font-semibold">{m.label}</div>
                        <div className="text-[11px] leading-snug text-[var(--text-muted)]">
                          {m.description}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div role="status" className="min-h-[1rem]">
                {discoverHint && (
                  <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                    {discoverHint}
                  </p>
                )}
              </div>

              {discovered.length > 0 && (
                <div className="space-y-1.5 rounded-[14px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2">
                  {discovered.map((cand) => (
                    <button
                      key={`${cand.connectionMode}-${cand.externalBotId ?? cand.botSessionId ?? cand.name}`}
                      type="button"
                      onClick={() => {
                        if (!name.trim()) setName(cand.name);
                        setBotUrl(cand.botUrl ?? "");
                        setExternalBotId(cand.externalBotId ?? "");
                        setBotSessionId(cand.botSessionId ?? "");
                        setConnectionMode(cand.connectionMode);
                        toast.success(`Selected ${cand.name}`);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 text-start text-xs transition-colors hover:border-[var(--accent-brand)]/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-[var(--text-primary)]">
                          {cand.name}
                        </div>
                        <div className="truncate font-mono text-[11px] text-[var(--text-muted)]">
                          {cand.botSessionId || cand.externalBotId} · {cand.childCount} child runs
                        </div>
                      </div>
                      <StatusPill tone="violet">
                        {cand.connectionMode === "devin_v3_bot_api" ? "NATIVE" : "SESSION"}
                      </StatusPill>
                    </button>
                  ))}
                </div>
              )}

              {(connectionMode === "devin_v3_session" || connectionMode === "devin_v3_bot_api") && (
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    Devin Bot or Session URL / ID
                  </span>
                  <input
                    type="text"
                    name="botUrl"
                    value={botUrl}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setBotUrl(nextVal);
                      setExternalBotId("");
                      setBotSessionId("");
                      if (
                        /\/bots\/[^/?#]+/i.test(nextVal) &&
                        connectionMode === "devin_v3_session"
                      ) {
                        setConnectionMode("devin_v3_bot_api");
                      }
                    }}
                    placeholder="https://app.devin.ai/bots/… or https://app.devin.ai/sessions/devin-…"
                    className={`${FIELD_CLASS} font-mono`}
                  />
                  {botUrl.trim() && /\/bots\/([^/?#]+)/i.test(botUrl) && (
                    <p className="text-[11.5px] leading-relaxed text-[var(--accent-brand-text)]">
                      Detected Devin Bot URL — TrackerDo tracks matching child runs and PRs on the
                      selected Devin account, opens this Bot directly in Devin, and starts tracked
                      runs (or uses Slack Bridge) when you message or delegate tasks.
                    </p>
                  )}
                </label>
              )}

              {connectionMode === "slack_bridge" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      Slack Channel ID
                    </span>
                    <input
                      type="text"
                      name="slackChannelId"
                      value={slackChannelId}
                      onChange={(e) => setSlackChannelId(e.target.value)}
                      placeholder="C0123456789"
                      className={`${FIELD_CLASS} font-mono`}
                    />
                  </label>
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      Bot Mention Handle
                    </span>
                    <input
                      type="text"
                      name="slackHandle"
                      value={slackHandle}
                      onChange={(e) => setSlackHandle(e.target.value)}
                      placeholder="@Devin"
                      className={FIELD_CLASS}
                    />
                  </label>
                </div>
              )}

              {connectionMode === "webhook" && (
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    Webhook Endpoint URL
                  </span>
                  <input
                    type="url"
                    name="webhookUrl"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://hooks.example.com/devin-bot"
                    className={`${FIELD_CLASS} font-mono`}
                  />
                </label>
              )}
            </div>

            {/* Automation Toggles */}
            <div className="space-y-1.5 rounded-[14px] border border-transparent bg-[var(--surface-subtle)] p-3.5 shadow-[var(--shadow-border)]">
              <div className="px-2 pb-1 font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)]">
                Sync, Standups &amp; Guardrails
              </div>
              {[
                {
                  id: "toggle-auto-ingest",
                  label: "Sync child sessions and PRs automatically",
                  checked: autoIngestChildren,
                  onChange: setAutoIngestChildren,
                },
                {
                  id: "toggle-auto-standup",
                  label: "Include Bot PRs in board AI Standups and Project Updates",
                  checked: autoIncludeInStandup,
                  onChange: setAutoIncludeInStandup,
                },
                {
                  id: "toggle-auto-create-task",
                  label: "Create a Kanban card on this board for unmatched Bot PRs",
                  checked: autoCreateUnmatchedTasks,
                  onChange: setAutoCreateUnmatchedTasks,
                },
                {
                  id: "toggle-slack-approval",
                  label: "Require Slack approval before delegating tasks to this Bot",
                  checked: requireSlackApproval,
                  onChange: setRequireSlackApproval,
                },
              ].map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 rounded-[8px] px-2 py-2 transition-colors hover:bg-[var(--surface-card)]"
                >
                  <label
                    htmlFor={item.id}
                    className="cursor-pointer text-xs leading-snug text-[var(--text-primary)]"
                  >
                    {item.label}
                  </label>
                  <button
                    id={item.id}
                    type="button"
                    role="switch"
                    aria-checked={item.checked}
                    onClick={() => item.onChange(!item.checked)}
                    className={`relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/40 ${
                      item.checked ? "bg-[var(--accent-brand)]" : "bg-[var(--border-strong)]"
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                        item.checked ? "translate-x-[20px]" : "translate-x-[3px]"
                      }`}
                    />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Footer */}
          <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-5 py-3.5 sm:px-6">
            <MarbleButton type="button" variant="outline" size="sm" onClick={onClose}>
              Cancel
            </MarbleButton>
            <MarbleButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={saveMutation.isPending}
            >
              {saveMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Check
                  className="h-3.5 w-3.5"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              )}
              {editingBot ? "Save Changes" : "Connect Bot"}
            </MarbleButton>
          </div>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
