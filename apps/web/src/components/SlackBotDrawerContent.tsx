import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SlackAutoUpdateCadence,
  SlackAutoUpdateFormat,
  SlackAutoUpdateItem,
  SlackAutoUpdateLeaveBehavior,
  SlackBotSimulateResult,
  SlackBotUpdatePrefsInput,
} from "@trackerdo/api-contract";
import { MarbleButton, StatusPill } from "@trackerdo/ui";
import { DrawerClose, DrawerDescription, DrawerTitle } from "@ui-sdk/react/drawer";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import {
  Bot,
  CalendarClock,
  Check,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  MessageSquare,
  Play,
  Plus,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { extractApiErrorMessage, getActiveTimePreferences, runApi } from "../lib/api-client.js";
import { useProjectScope } from "../lib/project-scope.js";
import {
  COMPACT_INPUT_CLASS,
  FIELD_INPUT_CLASS,
  IntegrationSelect,
  IntegrationSwitch,
  type SelectOption,
} from "./IntegrationControls.js";

const IS_DEV = import.meta.env.DEV;

const DETECTED_TZ = getActiveTimePreferences().timezone;

const FORMAT_OPTIONS: SelectOption[] = [
  { value: "standup", label: "Morning Standup (AI + Work Links)" },
  { value: "eod_summary", label: "End-of-Day Worklog Wrap-Up" },
  { value: "weekly_digest", label: "Weekly Work Recap" },
];

const CADENCE_OPTIONS: SelectOption[] = [
  { value: "weekdays", label: "Weekdays (Mon–Fri)" },
  { value: "daily", label: "Every Day" },
  { value: "weekly", label: "Weekly" },
];

const LEAVE_OPTIONS: SelectOption[] = [
  { value: "skip", label: "Skip posting when on full leave" },
  { value: "post_ooo", label: "Post crisp Out-of-Office notice" },
];

const SIM_PRESETS: SelectOption[] = [
  { value: "boards", label: "/trackerdo boards — List boards & #slug shortcuts" },
  { value: "update", label: "/trackerdo update — Fast daily snapshot" },
  { value: "add Fix Slack OAuth timeout !high", label: "/trackerdo add — Add high-priority task" },
  { value: "log 2h Built multi-board Slack bot #energized", label: "/trackerdo log — Log 2h work" },
  { value: "standup", label: "/trackerdo standup — Draft standup with 1-click post" },
  {
    value: "autopost #daily-standup 09:30 weekdays",
    label: "/trackerdo autopost — Schedule channel update",
  },
  { value: "focus 25m Slack integration", label: "/trackerdo focus — Start 25m sprint" },
  { value: "tasks", label: "/trackerdo tasks — List open tasks" },
  { value: "help", label: "/trackerdo help — Command guide" },
];

function SwitchRow({
  label,
  description,
  checked,
  onCheckedChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2.5">
      <div className="min-w-0 space-y-0.5">
        <div className="text-xs font-medium text-[var(--text-primary)]">{label}</div>
        <div className="text-[11px] text-[var(--text-muted)] leading-snug">{description}</div>
      </div>
      <div className="shrink-0 pt-0.5">
        <IntegrationSwitch
          label={label}
          hideLabel
          checked={checked}
          onCheckedChange={onCheckedChange}
        />
      </div>
    </div>
  );
}

export function SlackBotDrawerContent({
  initialIntegrationId,
  onOpenConnect,
}: {
  initialIntegrationId?: string | null;
  onOpenConnect?: (integrationId?: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("setup");
  const [selectedIntegrationId, setSelectedIntegrationId] = useState<string>(
    initialIntegrationId ?? "",
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [signingSecretInput, setSigningSecretInput] = useState("");
  const [defaultChannelInput, setDefaultChannelInput] = useState("");
  const [eodTimeInput, setEodTimeInput] = useState("17:30");
  const [eodTzInput, setEodTzInput] = useState(DETECTED_TZ);

  const { activeProject, projects } = useProjectScope();
  const projectQuery = activeProject ? { projectId: activeProject.id } : {};

  const [ruleName, setRuleName] = useState("Morning Standup");
  const [ruleChannel, setRuleChannel] = useState("#daily-standup");
  const [useCustomChannel, setUseCustomChannel] = useState(false);
  const [ruleProjectId, setRuleProjectId] = useState<string>(activeProject?.id ?? "all");
  const [ruleIntegrationId, setRuleIntegrationId] = useState<string>(
    initialIntegrationId ? initialIntegrationId : "auto",
  );
  const [ruleFormat, setRuleFormat] = useState<SlackAutoUpdateFormat>("standup");
  const [ruleCadence, setRuleCadence] = useState<SlackAutoUpdateCadence>("weekdays");
  const [ruleTime, setRuleTime] = useState("09:30");
  const [ruleTimezone, setRuleTimezone] = useState(DETECTED_TZ);
  const [ruleSkipIfEmpty, setRuleSkipIfEmpty] = useState(true);
  const [ruleLeaveBehavior, setRuleLeaveBehavior] = useState<SlackAutoUpdateLeaveBehavior>("skip");
  const [lastPreviewText, setLastPreviewText] = useState<string | null>(null);

  const [simMode, setSimMode] = useState<"command" | "dm" | "app_home">("command");
  const [simText, setSimText] = useState("update");
  const [simResult, setSimResult] = useState<SlackBotSimulateResult | null>(null);

  useEffect(() => {
    setSelectedIntegrationId(initialIntegrationId ?? "");
    setRuleIntegrationId(initialIntegrationId ? initialIntegrationId : "auto");
  }, [initialIntegrationId]);

  useEffect(() => {
    setRuleProjectId(activeProject?.id ?? "all");
  }, [activeProject?.id]);

  const statusQuery = useQuery({
    queryKey: ["slack-bot", "status", selectedIntegrationId || "default"],
    queryFn: () =>
      runApi((c) =>
        c.slackBot.status({
          query: selectedIntegrationId ? { integrationId: selectedIntegrationId } : {},
        }),
      ),
  });

  const autoUpdatesQuery = useQuery({
    queryKey: ["slack-bot", "auto-updates", activeProject?.id ?? "all"],
    queryFn: () => runApi((c) => c.slackBot.listAutoUpdates({ query: projectQuery })),
  });

  const effectiveRuleTargetQuery = useMemo(() => {
    const q: { projectId?: string; integrationId?: string } = {};
    if (ruleProjectId && ruleProjectId !== "all") q.projectId = ruleProjectId;
    if (ruleIntegrationId && ruleIntegrationId !== "auto") q.integrationId = ruleIntegrationId;
    return q;
  }, [ruleProjectId, ruleIntegrationId]);

  const targetsQuery = useQuery({
    queryKey: ["agents", "slack-targets", ruleProjectId, ruleIntegrationId],
    queryFn: () => runApi((c) => c.agents.listSlackTargets({ query: effectiveRuleTargetQuery })),
  });

  const boardOptions: SelectOption[] = useMemo(
    () => [
      { value: "all", label: "All Boards" },
      ...projects.map((p) => ({ value: p.id, label: `${p.name} (#${p.slug})` })),
    ],
    [projects],
  );

  const boardNameById = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);

  const status = statusQuery.data;
  const workspaces = status?.workspaces ?? [];
  const activeWorkspaceId = selectedIntegrationId || status?.selectedIntegrationId || "";
  const workspaceNameById = useMemo(
    () =>
      new Map(
        workspaces.map((w) => [
          w.integrationId,
          w.teamName && !w.displayName.includes(w.teamName)
            ? `${w.displayName} (${w.teamName})`
            : w.displayName,
        ]),
      ),
    [workspaces],
  );
  const workspaceSelectOptions: SelectOption[] = useMemo(
    () => [
      { value: "auto", label: "Auto (use selected board's bound Slack)" },
      ...workspaces.map((w) => ({
        value: w.integrationId,
        label: `${workspaceNameById.get(w.integrationId) ?? w.displayName}${w.deliveryMode === "webhook" ? " · Webhook" : ""}`,
      })),
    ],
    [workspaces, workspaceNameById],
  );

  useEffect(() => {
    if (!status) return;
    setDefaultChannelInput(status.prefs.defaultChannel ?? "");
    setEodTimeInput(status.prefs.eodCheckinTime || "17:30");
    setEodTzInput(status.prefs.eodCheckinTimezone || DETECTED_TZ);
  }, [status]);

  const copyValue = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      toast.success("Copied to clipboard");
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600);
    } catch {
      toast.error("Could not copy to clipboard");
    }
  };

  const downloadManifest = () => {
    if (!status?.manifestYaml) return;
    const blob = new Blob([status.manifestYaml], { type: "text/yaml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "trackerdo-slack-app-manifest.yaml";
    a.click();
    URL.revokeObjectURL(url);
  };

  const pairCodeMutation = useMutation({
    mutationFn: () => runApi((c) => c.slackBot.createPairCode()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["slack-bot", "status"] });
      toast.success("6-digit Slack pairing code generated (valid 10 min)");
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, "Could not generate pairing code")),
  });

  const updatePrefsMutation = useMutation({
    mutationFn: (payload: SlackBotUpdatePrefsInput) =>
      runApi((c) =>
        c.slackBot.updatePrefs({
          payload: {
            ...payload,
            ...(activeWorkspaceId ? { integrationId: activeWorkspaceId } : {}),
          },
        }),
      ),
    onSuccess: () => {
      setSigningSecretInput("");
      void queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
      void queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.success("Slack bot preferences saved");
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, "Could not save preferences")),
  });

  const unlinkMutation = useMutation({
    mutationFn: () =>
      runApi((c) =>
        c.slackBot.unlink({
          query: activeWorkspaceId ? { integrationId: activeWorkspaceId } : {},
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
      toast.success("Unlinked Slack user");
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, "Could not unlink Slack user")),
  });

  const createAutoUpdateMutation = useMutation({
    mutationFn: () =>
      runApi((c) =>
        c.slackBot.createAutoUpdate({
          payload: {
            projectId: ruleProjectId === "all" ? null : ruleProjectId,
            integrationId: ruleIntegrationId === "auto" ? null : ruleIntegrationId,
            name: ruleName.trim() || `Update → ${ruleChannel.trim()}`,
            targetChannel: ruleChannel.trim(),
            format: ruleFormat,
            cadence: ruleCadence,
            runTime: ruleTime.trim() || "09:30",
            timezone: ruleTimezone.trim() || DETECTED_TZ,
            requireApproval: false,
            skipIfEmpty: ruleSkipIfEmpty,
            onLeaveBehavior: ruleLeaveBehavior,
            enabled: true,
          },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
      toast.success("Automatic channel update scheduled");
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, "Could not create auto-update rule")),
  });

  const toggleAutoUpdateMutation = useMutation({
    mutationFn: (rule: SlackAutoUpdateItem) =>
      runApi((c) =>
        c.slackBot.updateAutoUpdate({
          params: { id: rule.id },
          payload: { enabled: !rule.enabled },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, "Could not update rule")),
  });

  const deleteAutoUpdateMutation = useMutation({
    mutationFn: (id: string) => runApi((c) => c.slackBot.deleteAutoUpdate({ params: { id } })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
      toast.success("Auto-update rule deleted");
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, "Could not delete rule")),
  });

  const runAutoUpdateMutation = useMutation({
    mutationFn: (id: string) => runApi((c) => c.slackBot.runAutoUpdateNow({ params: { id } })),
    onSuccess: (res) => {
      setLastPreviewText(res.previewText);
      void queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
      if (res.posted) {
        toast.success(`Posted update to ${res.targetChannel}`);
      } else if (res.approvalId) {
        toast.success("Approval card queued for review");
      } else if (res.skippedReason) {
        toast.info(`Preview ready (${res.skippedReason})`);
      }
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, "Could not run channel update")),
  });

  const simulateMutation = useMutation({
    mutationFn: () =>
      runApi((c) =>
        c.slackBot.simulate({
          payload: {
            mode: simMode,
            text: simMode === "app_home" ? undefined : simText,
          },
        }),
      ),
    onSuccess: (res) => {
      setSimResult(res);
      void queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["worklogs"] });
    },
    onError: (err) => toast.error(extractApiErrorMessage(err, "Simulation failed")),
  });

  const autoRules = autoUpdatesQuery.data ?? [];
  const channelOptions: SelectOption[] = (targetsQuery.data?.channels ?? []).map((ch) => ({
    value: ch.handle || ch.id,
    label: ch.label,
  }));

  return (
    <>
      <div className="shrink-0 px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="size-10 rounded-[10px] bg-[#4A154B] text-white flex items-center justify-center shrink-0">
            <Bot className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <DrawerTitle className="text-base font-bold text-[var(--text-primary)] tracking-[-0.02em]">
                Slack App & Auto-Post
              </DrawerTitle>
              <StatusPill
                tone={
                  status?.deliveryMode === "bot_api"
                    ? "mint"
                    : status?.deliveryMode === "webhook"
                      ? "amber"
                      : "neutral"
                }
              >
                {status?.deliveryMode === "bot_api"
                  ? "Slack App"
                  : status?.deliveryMode === "webhook"
                    ? "Webhook Only"
                    : "Not Installed"}
              </StatusPill>
            </div>
            <DrawerDescription className="text-xs text-[var(--text-secondary)] leading-relaxed">
              Multi-board App Home dashboard, /trackerdo commands, and scheduled channel
              auto-updates.
            </DrawerDescription>
          </div>
        </div>
        <DrawerClose
          aria-label="Close Slack Bot drawer"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
        >
          <X className="size-4" strokeWidth={2} aria-hidden="true" />
        </DrawerClose>
      </div>

      <Tabs
        value={activeTab}
        onValueChange={(next) => {
          if (next) setActiveTab(next);
        }}
        className="flex-1 flex flex-col min-h-0"
      >
        <div className="shrink-0 px-5 pt-3 pb-2 border-b border-[var(--border-subtle)]">
          <TabsList
            aria-label="Slack Bot sections"
            className={`grid ${IS_DEV ? "grid-cols-3" : "grid-cols-2"} gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1`}
          >
            {[
              { id: "setup", label: "Setup" },
              {
                id: "autopost",
                label: autoRules.length > 0 ? `Auto-Post (${autoRules.length})` : "Auto-Post",
              },
              ...(IS_DEV ? [{ id: "sim", label: "Simulator" }] : []),
            ].map((t) => (
              <TabsTab
                key={t.id}
                value={t.id}
                className="rounded-[6px] border border-transparent px-2 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors cursor-pointer text-center data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:font-semibold data-selected:shadow-[var(--shadow-border)]"
              >
                {t.label}
              </TabsTab>
            ))}
          </TabsList>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-4 space-y-4">
          {workspaces.length > 0 && (
            <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="mono-label">SLACK WORKSPACE ({workspaces.length} CONNECTED)</div>
                {workspaces.length > 1 ? (
                  <IntegrationSelect
                    ariaLabel="Select Slack workspace"
                    value={activeWorkspaceId}
                    options={workspaces.map((w) => ({
                      value: w.integrationId,
                      label: `${workspaceNameById.get(w.integrationId) ?? w.displayName}${w.scope === "project" ? " · Private" : " · Global"}`,
                    }))}
                    onChange={(v) => {
                      if (v) setSelectedIntegrationId(v);
                    }}
                  />
                ) : (
                  <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                    {workspaceNameById.get(workspaces[0]?.integrationId ?? "") ??
                      workspaces[0]?.displayName}
                  </div>
                )}
              </div>
              {onOpenConnect && (
                <MarbleButton variant="outline" size="sm" onClick={() => onOpenConnect(null)}>
                  <Plus className="size-3.5" aria-hidden="true" />
                  Add Workspace
                </MarbleButton>
              )}
            </div>
          )}

          <TabsPanel value="setup" className="space-y-4 outline-none">
            <div
              className={`rounded-[12px] border border-transparent p-4 space-y-3 shadow-[var(--shadow-border)] ${
                status?.deliveryMode === "webhook" ? "bg-amber-500/8" : "bg-[var(--surface-subtle)]"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="mono-label">
                  {status?.deliveryMode === "webhook"
                    ? "UPGRADE FROM INCOMING WEBHOOK"
                    : "1-CLICK ADD TO SLACK"}
                </div>
                <StatusPill
                  tone={
                    status?.deliveryMode === "bot_api"
                      ? "mint"
                      : status?.deliveryMode === "webhook"
                        ? "amber"
                        : "violet"
                  }
                >
                  {status?.deliveryMode === "bot_api"
                    ? "Slack App Active"
                    : status?.deliveryMode === "webhook"
                      ? "Webhook Only"
                      : "Auto-Configure"}
                </StatusPill>
              </div>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                {status?.deliveryMode === "webhook"
                  ? "Your current Slack connection uses an Incoming Webhook (outbound alerts only). Click Add to Slack to upgrade in 1 click — it replaces the webhook and unlocks multi-board App Home, /trackerdo commands, DMs, and channel auto-post."
                  : status?.deliveryMode === "bot_api"
                    ? `Connected to ${status.slackTeamName || "your Slack workspace"}${status.slackDisplayName ? ` as ${status.slackDisplayName}` : ""}. Multi-board App Home, /trackerdo commands, DMs, and channel auto-updates are ready.`
                    : "Install the official TrackerDo Slack App into your workspace in one click. Your account, boards, App Home, and /trackerdo commands auto-configure immediately."}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {status?.oauthConfigured && status.oauthInstallUrl ? (
                  <a
                    href={(() => {
                      const u = new URL(status.oauthInstallUrl);
                      if (activeProject) {
                        u.searchParams.set("scope", "project");
                        u.searchParams.set("ownerProjectId", activeProject.id);
                        u.searchParams.set("displayName", `Slack — ${activeProject.name}`);
                      }
                      return u.toString();
                    })()}
                    className="inline-flex h-9 items-center gap-2 rounded-[8px] bg-[#4A154B] ps-3 pe-3.5 text-xs font-semibold text-white hover:bg-[#3b103c] transition-colors shadow-[0_1px_2px_oklch(0_0_0_/_0.14)]"
                  >
                    <ExternalLink
                      className="size-3.5 rtl:-scale-x-100"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    {status.deliveryMode === "webhook"
                      ? "Upgrade to Slack App (Add to Slack)"
                      : status.deliveryMode === "bot_api"
                        ? "Add / Connect Workspace via Slack"
                        : "Add to Slack"}
                  </a>
                ) : (
                  onOpenConnect && (
                    <MarbleButton
                      variant="primary"
                      size="sm"
                      onClick={() => onOpenConnect(activeWorkspaceId || null)}
                    >
                      Connect Slack Bot Token
                    </MarbleButton>
                  )
                )}
                {onOpenConnect && (
                  <MarbleButton
                    variant="outline"
                    size="sm"
                    onClick={() => onOpenConnect(activeWorkspaceId || null)}
                  >
                    {status?.deliveryMode === "webhook" ? "Manage Webhook / Token" : "Manage Token"}
                  </MarbleButton>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <div className="mono-label">DEFAULT CHANNEL</div>
              <Field className="space-y-1">
                <FieldLabel className="text-xs font-medium text-[var(--text-primary)]">
                  Default Target Channel
                </FieldLabel>
                <Input
                  type="text"
                  value={defaultChannelInput}
                  onValueChange={setDefaultChannelInput}
                  placeholder="#daily-standup"
                  className={FIELD_INPUT_CLASS}
                />
              </Field>
              <MarbleButton
                variant="outline"
                size="sm"
                loading={updatePrefsMutation.isPending}
                onClick={() =>
                  updatePrefsMutation.mutate({
                    defaultChannel: defaultChannelInput.trim() || null,
                  })
                }
              >
                <ShieldCheck className="size-3.5" aria-hidden="true" />
                Save Default Channel
              </MarbleButton>
            </div>

            <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="mono-label">SLACK USER LINKING</div>
                <StatusPill tone={status?.linked ? "mint" : "neutral"}>
                  {status?.linked
                    ? `Linked (${status.slackDisplayName || status.slackUserId})`
                    : "Auto-Match Email"}
                </StatusPill>
              </div>
              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                The installer links automatically on OAuth. If your Slack email differs from your
                TrackerDo email, run <code>/trackerdo link &lt;code&gt;</code> in Slack so App Home
                and &ldquo;DM Myself&rdquo; route straight to your Slack account.
              </p>
              {status?.activePairingCode && (
                <div className="flex items-center justify-between gap-2 rounded-[8px] bg-[var(--surface-card)] border border-[var(--border-default)] px-3 py-2">
                  <code className="text-sm font-mono font-bold tracking-wider text-[var(--text-primary)]">
                    /trackerdo link {status.activePairingCode}
                  </code>
                  <MarbleButton
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void copyValue("pair", `/trackerdo link ${status.activePairingCode}`)
                    }
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                  </MarbleButton>
                </div>
              )}
              <div className="flex items-center gap-2">
                <MarbleButton
                  variant="outline"
                  size="sm"
                  loading={pairCodeMutation.isPending}
                  onClick={() => pairCodeMutation.mutate()}
                >
                  <KeyRound className="size-3.5" aria-hidden="true" />
                  Generate 6-Digit Code
                </MarbleButton>
                {status?.linked && (
                  <MarbleButton
                    variant="ghost"
                    size="sm"
                    loading={unlinkMutation.isPending}
                    onClick={() => unlinkMutation.mutate()}
                  >
                    Unlink
                  </MarbleButton>
                )}
              </div>
            </div>

            <details className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3.5 space-y-3">
              <summary className="cursor-pointer text-xs font-semibold text-[var(--text-primary)] select-none">
                Advanced: Custom Slack App &amp; Self-Host Setup
              </summary>
              <div className="pt-3 space-y-3">
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  Only needed if you are self-hosting TrackerDo or connecting your own custom Slack
                  App.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {status?.manifestCreateUrl && (
                    <a
                      href={status.manifestCreateUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-[var(--btn-primary-bg)] ps-2.5 pe-3 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] transition-colors"
                    >
                      <ExternalLink
                        className="size-3.5 rtl:-scale-x-100"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      Create Slack App from Manifest
                    </a>
                  )}
                  <MarbleButton
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      status?.manifestYaml && void copyValue("manifest", status.manifestYaml)
                    }
                  >
                    {copiedKey === "manifest" ? (
                      <Check className="size-3.5" aria-hidden="true" />
                    ) : (
                      <Copy className="size-3.5" aria-hidden="true" />
                    )}
                    Copy YAML
                  </MarbleButton>
                  <MarbleButton variant="outline" size="sm" onClick={downloadManifest}>
                    <Download className="size-3.5" aria-hidden="true" />
                    Download
                  </MarbleButton>
                </div>

                <Field className="space-y-1">
                  <FieldLabel className="text-xs font-medium text-[var(--text-primary)]">
                    Custom Signing Secret{" "}
                    {status?.prefs.signingSecretConfigured ? "(Configured)" : ""}
                  </FieldLabel>
                  <Input
                    type="password"
                    value={signingSecretInput}
                    onValueChange={setSigningSecretInput}
                    placeholder={
                      status?.prefs.signingSecretConfigured
                        ? "•••••••• (enter new secret to replace)"
                        : "From Slack App → Basic Information → Signing Secret"
                    }
                    className={FIELD_INPUT_CLASS}
                  />
                  <FieldDescription className="text-[11px] text-[var(--text-muted)]">
                    Optional per-workspace override for verifying inbound commands from a custom
                    Slack App.
                  </FieldDescription>
                </Field>
                <MarbleButton
                  variant="outline"
                  size="sm"
                  loading={updatePrefsMutation.isPending}
                  onClick={() =>
                    updatePrefsMutation.mutate({
                      signingSecret: signingSecretInput.trim() || null,
                    })
                  }
                >
                  Save Signing Secret
                </MarbleButton>

                {status && (
                  <div className="space-y-1.5 pt-1">
                    <div className="mono-label">WEBHOOK ENDPOINTS (AUTO-INCLUDED IN MANIFEST)</div>
                    {[
                      { key: "events", label: "Events API", url: status.eventsUrl },
                      { key: "commands", label: "Slash Command", url: status.commandsUrl },
                      {
                        key: "interactions",
                        label: "Interactivity",
                        url: status.interactionsUrl,
                      },
                      { key: "oauth", label: "OAuth Redirect", url: status.oauthRedirectUrl },
                    ].map((ep) => (
                      <div
                        key={ep.key}
                        className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="text-[10px] font-semibold text-[var(--text-muted)] uppercase">
                            {ep.label}
                          </div>
                          <div className="text-[11px] font-mono text-[var(--text-primary)] truncate">
                            {ep.url}
                          </div>
                        </div>
                        <MarbleButton
                          variant="ghost"
                          size="sm"
                          onClick={() => void copyValue(ep.key, ep.url)}
                        >
                          {copiedKey === ep.key ? (
                            <Check className="size-3" />
                          ) : (
                            <Copy className="size-3" />
                          )}
                        </MarbleButton>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </details>
            {status && (
              <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
                <div className="mono-label">BOT PREFERENCES</div>
                <SwitchRow
                  label="Enable Slack App Home Dashboard"
                  description="Publishes live board switcher, open tasks, KPIs & quick actions on App Home."
                  checked={status.prefs.enableAppHome}
                  onCheckedChange={(checked) =>
                    updatePrefsMutation.mutate({ enableAppHome: checked })
                  }
                />
                <SwitchRow
                  label="Enable DM & @mention AI Brain chat"
                  description="Answer questions and parse natural language tasks/worklogs in Slack DMs."
                  checked={status.prefs.enableDmBrain}
                  onCheckedChange={(checked) =>
                    updatePrefsMutation.mutate({ enableDmBrain: checked })
                  }
                />
                <SwitchRow
                  label="End-of-Day Worklog Check-In DM"
                  description="Gentle once-a-day Slack DM if you haven't logged hours yet."
                  checked={status.prefs.eodCheckinEnabled}
                  onCheckedChange={(checked) =>
                    updatePrefsMutation.mutate({ eodCheckinEnabled: checked })
                  }
                />
                {status.prefs.eodCheckinEnabled && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <Field className="space-y-1">
                      <FieldLabel className="text-[11px] font-medium text-[var(--text-primary)]">
                        Check-in time (24h)
                      </FieldLabel>
                      <Input
                        type="text"
                        value={eodTimeInput}
                        onValueChange={setEodTimeInput}
                        placeholder="17:30"
                        className={COMPACT_INPUT_CLASS}
                      />
                    </Field>
                    <Field className="space-y-1">
                      <FieldLabel className="text-[11px] font-medium text-[var(--text-primary)]">
                        Timezone
                      </FieldLabel>
                      <Input
                        type="text"
                        value={eodTzInput}
                        onValueChange={setEodTzInput}
                        placeholder="Asia/Kolkata"
                        className={COMPACT_INPUT_CLASS}
                      />
                    </Field>
                    <div className="col-span-2">
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          updatePrefsMutation.mutate({
                            eodCheckinTime: eodTimeInput,
                            eodCheckinTimezone: eodTzInput,
                          })
                        }
                      >
                        Save EOD Time
                      </MarbleButton>
                    </div>
                  </div>
                )}
              </div>
            )}
          </TabsPanel>

          <TabsPanel value="autopost" className="space-y-4 outline-none">
            <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="mono-label">NEW AUTOMATIC CHANNEL UPDATE</div>
                <CalendarClock className="size-4 text-[var(--text-muted)]" aria-hidden="true" />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <Field className="space-y-1">
                  <FieldLabel className="text-[11px] font-medium text-[var(--text-primary)]">
                    Rule Name
                  </FieldLabel>
                  <Input
                    type="text"
                    value={ruleName}
                    onValueChange={setRuleName}
                    placeholder="Morning Standup"
                    className={COMPACT_INPUT_CLASS}
                  />
                </Field>
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-[var(--text-primary)]">
                      Target Channel
                    </span>
                    {channelOptions.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setUseCustomChannel((prev) => !prev)}
                        className="text-[10px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                      >
                        {useCustomChannel ? "Pick from list" : "Type channel"}
                      </button>
                    )}
                  </div>
                  {channelOptions.length > 0 && !useCustomChannel ? (
                    <IntegrationSelect
                      ariaLabel="Target Slack channel"
                      value={channelOptions.some((o) => o.value === ruleChannel) ? ruleChannel : ""}
                      options={channelOptions}
                      placeholder={ruleChannel || "Choose a Slack channel…"}
                      onChange={(v) => {
                        if (v) setRuleChannel(v);
                      }}
                    />
                  ) : (
                    <Input
                      type="text"
                      aria-label="Target channel name"
                      value={ruleChannel}
                      onValueChange={setRuleChannel}
                      placeholder="#daily-standup"
                      className={COMPACT_INPUT_CLASS}
                    />
                  )}
                </div>
              </div>

              {projects.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[var(--text-primary)]">Board</div>
                  <IntegrationSelect
                    ariaLabel="Board scope"
                    value={ruleProjectId}
                    options={boardOptions}
                    onChange={(v) => setRuleProjectId(v || "all")}
                  />
                </div>
              )}

              {workspaces.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[var(--text-primary)]">
                    Slack Workspace
                  </div>
                  <IntegrationSelect
                    ariaLabel="Target Slack workspace"
                    value={ruleIntegrationId}
                    options={workspaceSelectOptions}
                    onChange={(v) => setRuleIntegrationId(v || "auto")}
                  />
                  {targetsQuery.data?.connected && targetsQuery.data.integrationDisplayName ? (
                    <div className="text-[10px] text-[var(--text-muted)]">
                      Will post via{" "}
                      <span className="font-semibold text-[var(--text-secondary)]">
                        {targetsQuery.data.integrationDisplayName}
                      </span>
                      {targetsQuery.data.isProjectBound ? " (board-bound)" : " (global default)"}
                    </div>
                  ) : !targetsQuery.isLoading && !targetsQuery.data?.connected ? (
                    <div className="text-[10px] text-amber-600 dark:text-amber-400">
                      This board has no Slack workspace bound yet — select a workspace above or bind
                      one in Integrations.
                    </div>
                  ) : null}
                </div>
              )}

              <div className="space-y-1">
                <div className="text-[11px] font-medium text-[var(--text-primary)]">
                  Update Format
                </div>
                <IntegrationSelect
                  ariaLabel="Update format"
                  value={ruleFormat}
                  options={FORMAT_OPTIONS}
                  onChange={(v) => setRuleFormat(v as SlackAutoUpdateFormat)}
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-1 space-y-1">
                  <div className="text-[11px] font-medium text-[var(--text-primary)]">Cadence</div>
                  <IntegrationSelect
                    ariaLabel="Cadence"
                    value={ruleCadence}
                    options={CADENCE_OPTIONS}
                    onChange={(v) => setRuleCadence(v as SlackAutoUpdateCadence)}
                  />
                </div>
                <Field className="space-y-1">
                  <FieldLabel className="text-[11px] font-medium text-[var(--text-primary)]">
                    Time (24h)
                  </FieldLabel>
                  <Input
                    type="text"
                    value={ruleTime}
                    onValueChange={setRuleTime}
                    placeholder="09:30"
                    className={COMPACT_INPUT_CLASS}
                  />
                </Field>
                <Field className="space-y-1">
                  <FieldLabel className="text-[11px] font-medium text-[var(--text-primary)]">
                    Timezone
                  </FieldLabel>
                  <Input
                    type="text"
                    value={ruleTimezone}
                    onValueChange={setRuleTimezone}
                    placeholder="Asia/Kolkata"
                    className={COMPACT_INPUT_CLASS}
                  />
                </Field>
              </div>

              <div className="space-y-1">
                <div className="text-[11px] font-medium text-[var(--text-primary)]">
                  When on Full Leave
                </div>
                <IntegrationSelect
                  ariaLabel="Leave behavior"
                  value={ruleLeaveBehavior}
                  options={LEAVE_OPTIONS}
                  onChange={(v) => setRuleLeaveBehavior(v as SlackAutoUpdateLeaveBehavior)}
                />
              </div>

              <SwitchRow
                label="Skip posting on empty days"
                description="Never posts a blank update to a public channel; nudges you privately instead."
                checked={ruleSkipIfEmpty}
                onCheckedChange={setRuleSkipIfEmpty}
              />

              <MarbleButton
                variant="primary"
                size="sm"
                loading={createAutoUpdateMutation.isPending}
                onClick={() => createAutoUpdateMutation.mutate()}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                Add Scheduled Channel Update
              </MarbleButton>
            </div>

            <div className="space-y-2.5">
              <div className="mono-label">SCHEDULED RULES ({autoRules.length})</div>
              {autoRules.length === 0 ? (
                <div className="rounded-[10px] border border-dashed border-[var(--border-default)] p-4 text-center text-xs text-[var(--text-muted)]">
                  No automatic channel updates yet. Add one above or run{" "}
                  <code>/trackerdo autopost #daily-standup 09:30 weekdays</code>.
                </div>
              ) : (
                autoRules.map((rule) => (
                  <div
                    key={rule.id}
                    className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-card)] p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-semibold text-[var(--text-primary)]">
                            {rule.name} → <span className="font-mono">{rule.targetChannel}</span>
                          </span>
                          {rule.projectId && boardNameById.get(rule.projectId) && (
                            <StatusPill tone="violet">
                              {boardNameById.get(rule.projectId)}
                            </StatusPill>
                          )}
                          {rule.integrationId && workspaceNameById.get(rule.integrationId) && (
                            <StatusPill tone="blue">
                              {workspaceNameById.get(rule.integrationId)}
                            </StatusPill>
                          )}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {rule.format} · {rule.cadence} at {rule.runTime} ({rule.timezone})
                        </div>
                      </div>
                      <StatusPill tone={rule.enabled ? "mint" : "neutral"}>
                        {rule.enabled ? "Active" : "Paused"}
                      </StatusPill>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        loading={runAutoUpdateMutation.isPending}
                        onClick={() => runAutoUpdateMutation.mutate(rule.id)}
                      >
                        <Send className="size-3 rtl:-scale-x-100" aria-hidden="true" />
                        Run / Preview Now
                      </MarbleButton>
                      <MarbleButton
                        variant="ghost"
                        size="sm"
                        onClick={() => toggleAutoUpdateMutation.mutate(rule)}
                      >
                        {rule.enabled ? "Pause" : "Resume"}
                      </MarbleButton>
                      <MarbleButton
                        variant="ghost"
                        size="sm"
                        onClick={() => deleteAutoUpdateMutation.mutate(rule.id)}
                      >
                        <Trash2 className="size-3 text-rose-500" aria-hidden="true" />
                      </MarbleButton>
                    </div>
                  </div>
                ))
              )}
            </div>

            {lastPreviewText && (
              <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3 space-y-1">
                <div className="mono-label">LAST GENERATED PREVIEW</div>
                <pre className="text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap font-sans leading-relaxed">
                  {lastPreviewText}
                </pre>
              </div>
            )}
          </TabsPanel>

          {IS_DEV && (
            <TabsPanel value="sim" className="space-y-4 outline-none">
              <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="mono-label">LOCAL SLACK BOT SIMULATOR</div>
                  <Sparkles className="size-4 text-[var(--accent-brand-text)]" aria-hidden="true" />
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  Test slash commands, approval cards, task creation, work logging, and App Home
                  live against your TrackerDo database without ngrok or a public Slack app.
                </p>

                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-[var(--text-primary)]">
                    Simulation Mode
                  </div>
                  <IntegrationSelect
                    ariaLabel="Simulation mode"
                    value={simMode}
                    options={[
                      { value: "command", label: "Slash Command (/trackerdo …)" },
                      { value: "dm", label: "Direct Message / AI Brain Chat" },
                      { value: "app_home", label: "App Home Dashboard Preview" },
                    ]}
                    onChange={(v) => setSimMode(v as "command" | "dm" | "app_home")}
                  />
                </div>

                {simMode !== "app_home" && (
                  <>
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-[var(--text-primary)]">
                        Quick Preset
                      </div>
                      <IntegrationSelect
                        ariaLabel="Quick preset command"
                        value={SIM_PRESETS.some((p) => p.value === simText) ? simText : ""}
                        options={SIM_PRESETS}
                        placeholder="Choose a preset command…"
                        onChange={(v) => {
                          if (v) setSimText(v);
                        }}
                      />
                    </div>
                    <Field className="space-y-1">
                      <FieldLabel className="text-[11px] font-medium text-[var(--text-primary)]">
                        Command / Message Text
                      </FieldLabel>
                      <Input
                        type="text"
                        value={simText}
                        onValueChange={setSimText}
                        placeholder="add Fix checkout timeout !high"
                        className={FIELD_INPUT_CLASS}
                      />
                    </Field>
                  </>
                )}

                <MarbleButton
                  variant="primary"
                  size="sm"
                  loading={simulateMutation.isPending}
                  onClick={() => simulateMutation.mutate()}
                >
                  <Play className="size-3.5 translate-x-px" aria-hidden="true" />
                  Run Simulation
                </MarbleButton>
              </div>

              {simResult && (
                <div className="rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-card)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                      <MessageSquare className="size-3.5 text-[var(--accent-brand-text)]" />
                      Bot Reply
                    </div>
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      {simResult.latencyMs}ms
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] whitespace-pre-wrap leading-relaxed">
                    {simResult.responseText}
                  </p>
                  <details className="text-[11px]">
                    <summary className="cursor-pointer font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                      Inspect Block Kit JSON
                    </summary>
                    <pre className="mt-2 max-h-56 overflow-auto overscroll-contain rounded-[8px] bg-[var(--surface-subtle)] p-2.5 font-mono text-[10px] text-[var(--text-secondary)]">
                      {simResult.blocksJson}
                    </pre>
                  </details>
                </div>
              )}
            </TabsPanel>
          )}
        </div>
      </Tabs>
    </>
  );
}
