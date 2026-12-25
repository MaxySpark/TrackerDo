import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  ProjectSummary,
  ProjectUpdateDraftResult,
  ProjectUpdateTone,
} from "@trackerdo/api-contract";
import { ActionSpinner, MarbleButton } from "@trackerdo/ui";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import { Check, Copy, Send, ShieldCheck, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { extractApiErrorMessage, runApi } from "../../lib/api-client.js";

const TONE_OPTIONS: Array<{ value: ProjectUpdateTone; label: string }> = [
  { value: "office_standup", label: "Office Standup" },
  { value: "client_update", label: "Client Digest" },
  { value: "devlog", label: "Indie Devlog" },
  { value: "async_handoff", label: "Async Handoff" },
  { value: "blocker_escalation", label: "Blocker Escalation" },
  { value: "weekend_resume", label: "Weekend Resume" },
];

function defaultToneFromProject(project: ProjectSummary): ProjectUpdateTone {
  switch (project.communicationProfile) {
    case "office_standup":
      return "office_standup";
    case "client_update":
      return "client_update";
    case "devlog":
      return "devlog";
    case "async_handoff":
      return "async_handoff";
    default:
      return "office_standup";
  }
}

export function ProjectUpdateComposer({ project }: { project: ProjectSummary }) {
  const [tone, setTone] = useState<ProjectUpdateTone>(() => defaultToneFromProject(project));
  const [extraContext, setExtraContext] = useState("");
  const [draft, setDraft] = useState<ProjectUpdateDraftResult | null>(null);
  const [viewMode, setViewMode] = useState<"markdown" | "slack">("markdown");
  const [selectedIntegrationId, setSelectedIntegrationId] = useState("");
  const [targetChannelOverride, setTargetChannelOverride] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setTone(defaultToneFromProject(project));
    setDraft(null);
    setSelectedIntegrationId("");
    setTargetChannelOverride("");
  }, [project]);

  const slackTargetsQuery = useQuery({
    queryKey: ["agents", "slack-targets", project.id, selectedIntegrationId || "auto"],
    queryFn: () =>
      runApi((api) =>
        api.agents.listSlackTargets({
          query: {
            projectId: project.id,
            ...(selectedIntegrationId ? { integrationId: selectedIntegrationId } : {}),
          },
        }),
      ),
  });

  const slackTargets = slackTargetsQuery.data;

  const draftMutation = useMutation({
    mutationFn: (opts?: { sendToSlack?: boolean; requireApproval?: boolean }) =>
      runApi((api) =>
        api.projects.draftUpdate({
          params: { id: project.id },
          payload: {
            tone,
            extraContext: extraContext.trim() || undefined,
            sendToSlack: opts?.sendToSlack,
            integrationId: selectedIntegrationId || slackTargets?.integrationId || undefined,
            targetChannel: targetChannelOverride.trim() || undefined,
            requireApproval: opts?.requireApproval,
          },
        }),
      ),
    onSuccess: (res, vars) => {
      setDraft(res);
      if (vars?.sendToSlack && vars.requireApproval && res.approvalId) {
        toast.success("Sent to Slack DM for your approval before posting");
      } else if (vars?.sendToSlack && res.sentToSlack) {
        toast.success(`Posted ${project.name} update to Slack`);
      } else {
        toast.success(`Drafted ${project.name} update`);
      }
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Could not draft project update"));
    },
  });

  const handleCopy = async () => {
    if (!draft) return;
    const text = viewMode === "slack" ? draft.slackText : draft.markdown;
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopied(true);
    toast.success("Copied to clipboard");
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <section className="rounded-[12px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="size-2.5 rounded-full shrink-0"
            style={{ backgroundColor: project.color }}
            aria-hidden="true"
          />
          <h2 className="text-sm font-bold text-[var(--text-primary)] truncate">
            Audience update · {project.name}
          </h2>
        </div>
      </div>

      {/* Tone Pills */}
      <fieldset aria-label="Update format" className="flex flex-wrap gap-1.5 border-0 p-0 m-0">
        {TONE_OPTIONS.map((opt) => {
          const active = tone === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => setTone(opt.value)}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-[background-color,color] duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] ${
                active
                  ? "bg-[var(--accent-brand)] text-white"
                  : "bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </fieldset>

      {/* Optional extra note + Generate CTA */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          draftMutation.mutate({});
        }}
        className="flex flex-col sm:flex-row gap-2"
      >
        <Field name="update-extra-context" className="flex-1 min-w-0">
          <FieldLabel className="sr-only">Optional context for this update</FieldLabel>
          <Input
            type="text"
            autoComplete="off"
            value={extraContext}
            onValueChange={setExtraContext}
            placeholder="Optional note, e.g. Mention Friday demo or Stripe migration delay…"
            className="w-full h-10 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-base sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none focus-visible:border-[var(--accent-brand)] focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]/25"
          />
        </Field>
        <MarbleButton
          type="submit"
          variant="primary"
          size="md"
          disabled={draftMutation.isPending}
          className="shrink-0"
        >
          {draftMutation.isPending ? (
            <ActionSpinner size="sm" />
          ) : (
            <Sparkles className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          )}
          <span>{draftMutation.isPending ? "Drafting…" : "Draft update"}</span>
        </MarbleButton>
      </form>

      {draft && (
        <div className="space-y-3 pt-1">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="inline-flex rounded-[8px] bg-[var(--surface-muted)] p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("markdown")}
                className={`rounded-[6px] px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                  viewMode === "markdown"
                    ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                Markdown
              </button>
              <button
                type="button"
                onClick={() => setViewMode("slack")}
                className={`rounded-[6px] px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                  viewMode === "slack"
                    ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                Slack Format
              </button>
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              {draft.taskCount} board task(s) · {draft.hoursLogged}h logged
              {draft.suggestedTarget ? ` · Target: ${draft.suggestedTarget}` : ""}
            </div>
          </div>

          <pre className="whitespace-pre-wrap rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3.5 text-xs leading-relaxed text-[var(--text-primary)] font-sans max-h-72 overflow-y-auto overscroll-contain">
            {viewMode === "slack" ? draft.slackText : draft.markdown}
          </pre>

          <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mono-label">SLACK TARGET</span>
                {slackTargets?.connected && slackTargets.integrationDisplayName ? (
                  <span className="rounded-full border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)]">
                    {slackTargets.integrationDisplayName}
                    {slackTargets.isProjectBound ? " · Board" : ""}
                  </span>
                ) : (
                  <span className="text-[11px] text-amber-600 dark:text-amber-400">
                    {(slackTargets?.availableWorkspaces?.length ?? 0) > 0
                      ? "No Slack workspace bound to this board — pick one below"
                      : "Slack not connected"}
                  </span>
                )}
              </div>
              {slackTargets?.deliveryMode === "webhook" && (
                <span className="font-mono text-[10px] uppercase text-[var(--text-muted)]">
                  Incoming Webhook
                </span>
              )}
            </div>

            {((slackTargets?.availableWorkspaces?.length ?? 0) > 1 ||
              (slackTargets?.connected && slackTargets.deliveryMode === "bot_api")) && (
              <div className="flex flex-wrap items-center gap-2">
                {(slackTargets?.availableWorkspaces?.length ?? 0) > 1 && (
                  <select
                    aria-label="Slack workspace for project update"
                    value={selectedIntegrationId || slackTargets?.integrationId || ""}
                    onChange={(e) => {
                      setSelectedIntegrationId(e.target.value);
                      setTargetChannelOverride("");
                    }}
                    className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
                  >
                    {!slackTargets?.connected && (
                      <option value="">Choose a Slack workspace…</option>
                    )}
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
                )}
                {slackTargets?.connected && slackTargets.deliveryMode === "bot_api" && (
                  <input
                    type="text"
                    aria-label="Target Slack channel override"
                    value={targetChannelOverride}
                    onChange={(e) => setTargetChannelOverride(e.target.value)}
                    placeholder={
                      draft.suggestedTarget || slackTargets.defaultTarget
                        ? `Channel (default: ${draft.suggestedTarget || slackTargets.defaultTarget})`
                        : "#channel or @teammate"
                    }
                    className="flex-1 min-w-[160px] rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
                  />
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <MarbleButton variant="outline" size="sm" onClick={() => void handleCopy()}>
              {copied ? (
                <Check className="size-3.5 text-emerald-500" strokeWidth={2} />
              ) : (
                <Copy className="size-3.5" strokeWidth={1.75} />
              )}
              <span>{copied ? "Copied" : "Copy"}</span>
            </MarbleButton>
            <MarbleButton
              variant="outline"
              size="sm"
              disabled={draftMutation.isPending || !slackTargets?.connected}
              onClick={() => draftMutation.mutate({ sendToSlack: true, requireApproval: true })}
            >
              <ShieldCheck className="size-3.5" strokeWidth={1.75} />
              <span>DM Approval Gate</span>
            </MarbleButton>
            <MarbleButton
              variant="primary"
              size="sm"
              disabled={draftMutation.isPending || !slackTargets?.connected}
              onClick={() => draftMutation.mutate({ sendToSlack: true, requireApproval: false })}
            >
              <Send className="size-3.5" strokeWidth={1.75} />
              <span>
                {slackTargets?.integrationDisplayName
                  ? `Send to ${slackTargets.integrationDisplayName}`
                  : "Send to Project Slack"}
              </span>
            </MarbleButton>
          </div>
        </div>
      )}
    </section>
  );
}
