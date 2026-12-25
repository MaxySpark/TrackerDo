import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { StandupDraftResult, StandupWorkLink } from "@trackerdo/api-contract";
import { MarbleButton, MarbleCard, StatusPill } from "@trackerdo/ui";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertCircle,
  Check,
  Copy,
  Cpu,
  ExternalLink,
  Eye,
  FileText,
  GitPullRequest,
  Link2,
  Pencil,
  Plug,
  RefreshCw,
  Send,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { extractApiErrorMessage, runApi } from "../lib/api-client.js";
import { useProjectScope } from "../lib/project-scope.js";
import { RichMessageMarkdown } from "./DevinMarkdown.js";

interface StandupDraftPanelProps {
  draft: StandupDraftResult;
  targetDate: string;
  projectId?: string | null;
  allowBoardSwitch?: boolean;
  onSelectProjectId?: (nextProjectId: string) => void;
  isRegenerating?: boolean;
  onRegenerate?: () => void;
  onDraftSaved?: (updated: StandupDraftResult) => void;
  onClose?: () => void;
}

function linkPillMeta(link: StandupWorkLink): {
  tag: string;
  toneClass: string;
  icon: "pr" | "devin" | "link";
} {
  const p = link.provider.toLowerCase();
  if (p === "jira") {
    return {
      tag: "JIRA",
      toneClass:
        "border-[var(--accent-blue)]/30 bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]",
      icon: "link",
    };
  }
  if (p === "github") {
    return {
      tag: link.kind === "pr" ? "GH PR" : "GITHUB",
      toneClass:
        "border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]",
      icon: link.kind === "pr" ? "pr" : "link",
    };
  }
  if (p === "devin") {
    return {
      tag: "DEVIN",
      toneClass: "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300",
      icon: "devin",
    };
  }
  return {
    tag: p === "gtasks" ? "GTASK" : p === "mcp" ? "MEETING" : "LINK",
    toneClass:
      "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]",
    icon: "link",
  };
}

export function StandupDraftPanel({
  draft,
  targetDate,
  projectId,
  allowBoardSwitch = false,
  onSelectProjectId,
  isRegenerating = false,
  onRegenerate,
  onDraftSaved,
  onClose,
}: StandupDraftPanelProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeProject, defaultProject, projects } = useProjectScope();
  const effectiveProjectId =
    projectId !== undefined
      ? projectId
      : (draft.projectId ?? activeProject?.id ?? defaultProject?.id);
  const resolvedProject =
    projects.find((p) => p.id === effectiveProjectId) ?? activeProject ?? defaultProject ?? null;
  const boardName = draft.projectName ?? resolvedProject?.name ?? null;
  const boardColor = draft.projectColor ?? resolvedProject?.color ?? "#6647f0";

  const [editableText, setEditableText] = useState(draft.standup);
  const [isEditing, setIsEditing] = useState(false);
  const [copiedMode, setCopiedMode] = useState<"full" | "points" | null>(null);
  const [slackOpen, setSlackOpen] = useState(false);
  const [slackOverride, setSlackOverride] = useState<{
    projectId: string | null | undefined;
    integrationId: string;
  } | null>(null);
  const slackIntegrationId =
    slackOverride && slackOverride.projectId === effectiveProjectId
      ? slackOverride.integrationId
      : "";
  const [slackTarget, setSlackTarget] = useState("");
  const [slackError, setSlackError] = useState<string | null>(null);
  const [lastSentTarget, setLastSentTarget] = useState<string | null>(null);

  const effectiveDate = draft.targetDate || targetDate;

  useEffect(() => {
    setEditableText(draft.standup);
    setIsEditing(false);
  }, [draft]);

  const slackTargetsQuery = useQuery({
    queryKey: [
      "agents",
      "slack-targets",
      effectiveProjectId ?? "all",
      slackIntegrationId || "auto",
    ],
    queryFn: () =>
      runApi((api) =>
        api.agents.listSlackTargets({
          query: {
            ...(effectiveProjectId ? { projectId: effectiveProjectId } : {}),
            ...(slackIntegrationId ? { integrationId: slackIntegrationId } : {}),
          },
        }),
      ),
  });

  const saveEditMutation = useMutation({
    mutationFn: (nextText: string) =>
      runApi((api) =>
        api.search.saveStandup({
          payload: {
            date: effectiveDate,
            standup: nextText,
            projectId: effectiveProjectId ?? undefined,
          },
        }),
      ),
    onSuccess: (updated) => {
      queryClient.setQueryData(
        ["search", "standup", effectiveDate, effectiveProjectId ?? "all"],
        updated,
      );
      onDraftSaved?.(updated);
      setIsEditing(false);
      toast.success("Standup draft saved");
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Could not save standup edits"));
    },
  });

  const sendToSlackMutation = useMutation({
    mutationFn: () => {
      const deliveryMode = slackTargetsQuery.data?.deliveryMode;
      const trimmedTarget = deliveryMode === "webhook" ? "" : slackTarget.trim();
      const unchanged = editableText.trim() === draft.standup.trim();
      const payloadMessage =
        unchanged && draft.slackText?.trim() ? draft.slackText.trim() : editableText.trim();
      return runApi((api) =>
        api.agents.sendSlackReminder({
          payload: {
            projectId: effectiveProjectId ?? undefined,
            integrationId: slackIntegrationId || slackTargetsQuery.data?.integrationId || undefined,
            target: trimmedTarget || undefined,
            message: payloadMessage,
            sendAsDm:
              deliveryMode === "bot_api" && trimmedTarget.toLowerCase() === "me" ? true : undefined,
            contextLabel: "standup",
          },
        }),
      );
    },
    onMutate: () => {
      setSlackError(null);
    },
    onSuccess: async (res) => {
      setSlackError(null);
      setLastSentTarget(res.resolvedTarget);
      setSlackOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      toast.success(`Standup sent to Slack (${res.resolvedTarget})`);
    },
    onError: (err) => {
      const msg = extractApiErrorMessage(err, "Failed to send standup to Slack");
      setSlackError(msg);
      toast.error(msg);
    },
  });

  const links = draft.links ?? [];
  const slackTargets = slackTargetsQuery.data;
  const hasUnsavedChanges = editableText.trim() !== draft.standup.trim();

  const stripWorkLinks = (text: string) => {
    const match = /(?:^|\n)\s*(?:#{1,3}\s*)?(?:\*{1,2})?Work Links:?(?:\*{1,2})?\s*(?:\n|$)/i.exec(
      text,
    );
    return match ? text.slice(0, match.index).trim() : text.trim();
  };

  const handleCopy = async (mode: "full" | "points") => {
    try {
      const payload = mode === "points" ? stripWorkLinks(editableText) : editableText.trim();
      await navigator.clipboard.writeText(payload);
      setCopiedMode(mode);
      toast.success(
        mode === "points"
          ? "Copied meeting speaking points to clipboard"
          : "Copied full standup draft with links",
      );
      setTimeout(() => setCopiedMode(null), 1800);
    } catch {
      toast.error("Could not copy to clipboard");
    }
  };

  const handleTriggerSend = () => {
    if (!editableText.trim() || sendToSlackMutation.isPending) return;
    sendToSlackMutation.mutate();
  };

  return (
    <MarbleCard variant="white" padding="md" className="space-y-3.5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <FileText
            className="h-4 w-4 text-[var(--accent-brand)] shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          {boardName && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]">
              <span
                className="size-2 rounded-full shrink-0"
                style={{ backgroundColor: boardColor }}
                aria-hidden="true"
              />
              <span className="truncate max-w-[160px]">{boardName}</span>
            </span>
          )}
          <span className="mono-label">Standup draft · {effectiveDate}</span>
          {draft.datesCovered.length > 0 && (
            <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              {draft.datesCovered.length === 1
                ? `Log: ${draft.datesCovered[0]}`
                : `Logs: ${draft.datesCovered.slice(0, 2).join(", ")}`}
            </span>
          )}
          {lastSentTarget && (
            <StatusPill tone="mint">
              <Check className="h-3 w-3" aria-hidden="true" />
              Sent to {lastSentTarget}
            </StatusPill>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <MarbleButton
            variant="outline"
            size="sm"
            loading={saveEditMutation.isPending}
            onClick={() => {
              if (isEditing && hasUnsavedChanges && editableText.trim()) {
                saveEditMutation.mutate(editableText.trim());
              } else {
                setIsEditing((v) => !v);
              }
            }}
          >
            {isEditing ? (
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {isEditing
                ? saveEditMutation.isPending
                  ? "Saving…"
                  : hasUnsavedChanges
                    ? "Save & Preview"
                    : "Rich View"
                : "Edit"}
            </span>
          </MarbleButton>

          <MarbleButton
            variant="outline"
            size="sm"
            title="Copy only the point-by-point meeting bullets (without Work Links)"
            onClick={() => void handleCopy("points")}
          >
            {copiedMode === "points" ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {copiedMode === "points" ? "Copied Points" : "Copy Points"}
          </MarbleButton>

          <MarbleButton
            variant="outline"
            size="sm"
            title="Copy full standup draft including Work Links"
            onClick={() => void handleCopy("full")}
          >
            {copiedMode === "full" ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {copiedMode === "full" ? "Copied Full" : "Copy Full"}
          </MarbleButton>

          {onRegenerate && (
            <MarbleButton
              variant="outline"
              size="sm"
              disabled={isRegenerating}
              onClick={onRegenerate}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRegenerating ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {isRegenerating ? "Drafting…" : "Regenerate"}
            </MarbleButton>
          )}

          <MarbleButton
            variant={slackOpen ? "blue" : "primary"}
            size="sm"
            onClick={() => {
              setSlackError(null);
              setSlackOpen((v) => !v);
            }}
          >
            <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
            Send to Slack
          </MarbleButton>

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              title="Hide draft (saved — won't auto-regenerate)"
              aria-label="Hide standup draft"
              className="inline-flex size-8 items-center justify-center rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Per-Board Standup Switcher (shown on Combined Dashboard / Calendar so drafts never mix) */}
      {allowBoardSwitch && onSelectProjectId && projects.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-[var(--surface-muted)] p-1">
          <div className="flex flex-wrap items-center gap-1">
            {projects.map((proj) => {
              const selected = proj.id === effectiveProjectId;
              return (
                <button
                  key={proj.id}
                  type="button"
                  disabled={isRegenerating}
                  onClick={() => onSelectProjectId(proj.id)}
                  className={`inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    selected
                      ? "bg-[var(--surface-card)] text-[var(--text-primary)] font-semibold border border-transparent shadow-[var(--shadow-border)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span
                    className="size-2 rounded-full shrink-0"
                    style={{ backgroundColor: proj.color }}
                    aria-hidden="true"
                  />
                  <span>{proj.name}</span>
                </button>
              );
            })}
          </div>
          <span className="px-2 font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
            Isolated per board
          </span>
        </div>
      )}

      {/* Collapsible Send-to-Slack Strip (positioned immediately below header so it is never off-screen) */}
      {slackOpen && (
        <div className="rounded-[10px] border border-[var(--accent-blue)]/30 bg-[var(--surface-subtle)] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="mono-label">POST STANDUP TO SLACK</span>
              {slackTargets?.integrationDisplayName && (
                <span className="rounded-full border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)]">
                  {slackTargets.integrationDisplayName}
                  {slackTargets.isProjectBound ? " · Board" : ""}
                </span>
              )}
              {slackTargets?.deliveryMode === "bot_api" && (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                  DM &amp; CHANNELS
                </span>
              )}
              {slackTargets?.deliveryMode === "webhook" && (
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                  INCOMING WEBHOOK
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setSlackOpen(false)}
              className="text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              Close
            </button>
          </div>

          {(slackTargets?.availableWorkspaces?.length ?? 0) > 1 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label
                htmlFor="standup-slack-workspace"
                className="font-semibold text-[var(--text-secondary)] shrink-0"
              >
                Workspace:
              </label>
              <select
                id="standup-slack-workspace"
                value={slackIntegrationId || slackTargets?.integrationId || ""}
                onChange={(e) => {
                  setSlackOverride({
                    projectId: effectiveProjectId,
                    integrationId: e.target.value,
                  });
                  setSlackTarget("");
                }}
                className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
              >
                {!slackTargets?.connected && <option value="">Choose a Slack workspace…</option>}
                {(slackTargets?.availableWorkspaces ?? []).map((ws) => (
                  <option key={ws.integrationId} value={ws.integrationId}>
                    {ws.displayName}
                    {ws.teamName && !ws.displayName.includes(ws.teamName)
                      ? ` (${ws.teamName})`
                      : ""}
                    {ws.deliveryMode === "webhook" ? " · Webhook" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          {slackTargetsQuery.isLoading ? (
            <p className="text-xs text-[var(--text-muted)]">Checking Slack connection…</p>
          ) : slackTargetsQuery.isError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-rose-500/30 bg-rose-500/8 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              <span>
                {extractApiErrorMessage(
                  slackTargetsQuery.error,
                  "Could not check Slack integration.",
                )}
              </span>
              <MarbleButton
                variant="outline"
                size="sm"
                onClick={() => void slackTargetsQuery.refetch()}
              >
                Retry
              </MarbleButton>
            </div>
          ) : !slackTargets?.connected ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <p className="text-xs text-[var(--text-secondary)]">
                {(slackTargets?.availableWorkspaces?.length ?? 0) > 0
                  ? `No Slack workspace is bound to ${boardName ?? "this board"} yet. Pick one above or bind a Slack workspace to this board in Integrations.`
                  : "Connect Slack in Integrations to share standup drafts directly to channels or Slack DMs."}
              </p>
              <MarbleButton
                variant="outline"
                size="sm"
                onClick={() => void navigate({ to: "/integrations" })}
                className="shrink-0 self-start sm:self-auto"
              >
                <Plug className="h-3.5 w-3.5" aria-hidden="true" />
                {(slackTargets?.availableWorkspaces?.length ?? 0) > 0
                  ? "Bind Slack to Board"
                  : "Connect Slack"}
              </MarbleButton>
            </div>
          ) : slackTargets.deliveryMode === "webhook" ? (
            <div className="space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <p className="text-xs text-[var(--text-secondary)]">
                  Ready to post this formatted standup (with clickable Jira, GitHub &amp; work
                  links) to your connected Slack Webhook channel.
                </p>
                <MarbleButton
                  type="button"
                  variant="blue"
                  size="sm"
                  loading={sendToSlackMutation.isPending}
                  disabled={!editableText.trim()}
                  onClick={handleTriggerSend}
                  className="shrink-0 self-start sm:self-auto"
                >
                  <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                  {sendToSlackMutation.isPending ? "Sending…" : "Send to Slack Now"}
                </MarbleButton>
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                Want to pick channels or send direct Slack DMs? Add a Slack Bot Token in{" "}
                <button
                  type="button"
                  onClick={() => void navigate({ to: "/integrations" })}
                  className="font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                >
                  Integrations
                </button>
                .
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <Input
                  type="text"
                  aria-label="Slack channel or DM recipient"
                  placeholder={
                    slackTargets.defaultTarget
                      ? `Recipient (default: ${slackTargets.defaultTarget}) — or type "me" for your DM`
                      : '#standup, @teammate, email@company.com, or "me" for your DM'
                  }
                  value={slackTarget}
                  onValueChange={setSlackTarget}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleTriggerSend();
                    }
                  }}
                  className="flex-1 h-9 sm:h-8 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                />
                <MarbleButton
                  type="button"
                  variant="blue"
                  size="sm"
                  loading={sendToSlackMutation.isPending}
                  disabled={!editableText.trim()}
                  onClick={handleTriggerSend}
                  className="shrink-0"
                >
                  <Send className="h-3 w-3 rtl:-scale-x-100" aria-hidden="true" />
                  {sendToSlackMutation.isPending ? "Sending…" : "Send Now"}
                </MarbleButton>
              </div>

              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setSlackTarget("me")}
                  className={`rounded-full border px-2.5 py-1 sm:px-2 sm:py-0.5 font-mono text-[11px] font-semibold transition cursor-pointer ${
                    slackTarget.trim().toLowerCase() === "me"
                      ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                      : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--accent-brand)]"
                  }`}
                >
                  DM Myself
                </button>
                {slackTargets.channels.slice(0, 5).map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => setSlackTarget(ch.label)}
                    className={`rounded-full border px-2.5 py-1 sm:px-2 sm:py-0.5 font-mono text-[11px] transition cursor-pointer ${
                      slackTarget.trim() === ch.label
                        ? "border-[var(--accent-blue)] bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]"
                        : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--accent-brand)]"
                    }`}
                  >
                    {ch.label}
                  </button>
                ))}
                {slackTargets.users.slice(0, 4).map((u) => {
                  const val = u.handle || u.email || u.id;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => setSlackTarget(val)}
                      className={`rounded-full border px-2.5 py-1 sm:px-2 sm:py-0.5 font-mono text-[11px] transition cursor-pointer ${
                        slackTarget.trim() === val
                          ? "border-[var(--accent-blue)] bg-[var(--accent-blue-soft)] text-[var(--accent-blue)]"
                          : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--accent-brand)]"
                      }`}
                    >
                      {u.handle || u.label}
                    </button>
                  );
                })}
              </div>

              <p className="text-[11px] text-[var(--text-muted)]">
                Links render as clickable Slack titles. Pick DM Myself or a teammate to deliver as a
                Slack DM.
              </p>
            </div>
          )}

          {slackError && (
            <div className="flex items-start gap-2 rounded-[8px] border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{slackError}</span>
            </div>
          )}
        </div>
      )}

      {/* Rich Formatted Preview (default) OR Raw Markdown Editor */}
      {isEditing ? (
        <div className="space-y-2">
          <textarea
            rows={Math.min(14, Math.max(6, editableText.split("\n").length + 1))}
            aria-label={`Edit standup draft for ${effectiveDate}`}
            value={editableText}
            onChange={(e) => setEditableText(e.target.value)}
            className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3.5 py-3 font-sans text-sm leading-relaxed text-[var(--text-body)] focus:border-[var(--accent-brand)] focus:bg-[var(--surface-card)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brand)]/20 resize-y"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--text-muted)]">
              Markdown supported — changes are saved for {effectiveDate}.
            </span>
            <div className="flex items-center gap-1.5">
              <MarbleButton
                variant="ghost"
                size="sm"
                onClick={() => {
                  setEditableText(draft.standup);
                  setIsEditing(false);
                }}
              >
                Cancel
              </MarbleButton>
              <MarbleButton
                variant="primary"
                size="sm"
                loading={saveEditMutation.isPending}
                disabled={!editableText.trim()}
                onClick={() => {
                  if (hasUnsavedChanges) {
                    saveEditMutation.mutate(editableText.trim());
                  } else {
                    setIsEditing(false);
                  }
                }}
              >
                {saveEditMutation.isPending ? "Saving…" : "Save & Preview"}
              </MarbleButton>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-4 py-3.5">
          <RichMessageMarkdown content={editableText} />
        </div>
      )}

      {/* Collected Work Links */}
      {links.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <Link2 className="h-3 w-3 text-[var(--accent-brand)]" aria-hidden="true" />
            <span className="mono-label">WORK LINKS INCLUDED ({links.length})</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {links.map((link) => {
              const meta = linkPillMeta(link);
              return (
                <a
                  key={link.url}
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                  title={link.url}
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition hover:opacity-85 ${meta.toneClass}`}
                >
                  {meta.icon === "pr" ? (
                    <GitPullRequest className="h-3 w-3 shrink-0" aria-hidden="true" />
                  ) : meta.icon === "devin" ? (
                    <Cpu className="h-3 w-3 shrink-0" aria-hidden="true" />
                  ) : (
                    <ExternalLink
                      className="h-3 w-3 shrink-0 rtl:-scale-x-100"
                      aria-hidden="true"
                    />
                  )}
                  <span className="font-mono text-[11px] uppercase opacity-80 shrink-0">
                    {meta.tag}
                  </span>
                  <span className="truncate max-w-[240px]">{link.label}</span>
                  {link.status && (
                    <span className="font-mono text-[11px] uppercase opacity-75 shrink-0">
                      · {link.status}
                    </span>
                  )}
                </a>
              );
            })}
          </div>
        </div>
      )}
    </MarbleCard>
  );
}
