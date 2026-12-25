import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  IntegrationConnection,
  ProjectIntegrationBinding,
  ProjectSummary,
} from "@trackerdo/api-contract";
import { ActionSpinner, MarbleButton } from "@trackerdo/ui";
import { toast } from "@ui-sdk/react/toast";
import { Copy, Filter, Globe2, Link2, Lock, Plus, RefreshCw, Unlink } from "lucide-react";
import { useState } from "react";
import { extractApiErrorMessage, runApi } from "../../lib/api-client.js";
import { useProjectScope } from "../../lib/project-scope.js";
import { ProviderGlyph } from "../IntegrationControls.js";
import { type BindingDrawerMode, BindingFilterDrawer } from "./BindingFilterDrawer.js";

function summarizeBindingFilters(b: ProjectIntegrationBinding): string {
  const parts: string[] = [];
  const f = b.filterConfig;
  if (b.provider === "github") {
    if (f.repos?.length) parts.push(`${f.repos.length} repo${f.repos.length === 1 ? "" : "s"}`);
    if (f.orgs?.length) parts.push(`org: ${f.orgs.join(", ")}`);
    if (f.labels?.length) parts.push(`labels: ${f.labels.join(", ")}`);
    if (f.customQuery) parts.push(`query: ${f.customQuery}`);
    if (parts.length === 0) parts.push("All repositories");
  } else if (b.provider === "jira") {
    if (f.boardNames?.length) parts.push(`Boards: ${f.boardNames.join(", ")}`);
    else if (f.boardIds?.length) parts.push(`${f.boardIds.length} Jira board(s)`);
    if (f.projectKeys?.length) parts.push(`Keys: ${f.projectKeys.join(", ")}`);
    if (f.onlyOpenSprints) parts.push("Open sprints");
    if (f.customJql) parts.push("Custom JQL");
    if (parts.length === 0) parts.push("All Jira issues");
  } else if (b.provider === "gtasks") {
    if (f.taskListNames?.length) parts.push(f.taskListNames.join(", "));
    else if (f.taskListIds?.length) parts.push(`${f.taskListIds.length} list(s)`);
    else parts.push("Primary task list");
  } else if (b.provider === "devin") {
    if (b.devinConfig.defaultRepos?.length) {
      parts.push(`Repos: ${b.devinConfig.defaultRepos.join(", ")}`);
    }
    if (b.devinConfig.defaultMode) parts.push(`Mode: ${b.devinConfig.defaultMode}`);
    if (b.devinConfig.defaultPlaybookId) parts.push("Default playbook");
    if (parts.length === 0) parts.push("Board Devin org");
  } else if (b.provider === "slack") {
    if (b.commsConfig.defaultChannel) parts.push(`Channel: ${b.commsConfig.defaultChannel}`);
    if (b.commsConfig.slackTeamId) parts.push(`Workspace: ${b.commsConfig.slackTeamId}`);
    if (b.commsConfig.routeChannelIds?.length) {
      parts.push(`Routes ${b.commsConfig.routeChannelIds.length} ch`);
    }
    if (b.commsConfig.requireApproval) parts.push("DM approval");
    if (parts.length === 0) parts.push("Board Slack routing");
  } else if (b.provider === "mcp") {
    if (f.meetingFilter) parts.push(`Filter: ${f.meetingFilter}`);
    if (f.toolName) parts.push(`Tool: ${f.toolName}`);
    if (f.aiBrainEnabled !== false) parts.push("AI Brain");
    if (parts.length === 0) parts.push("MCP bound");
  }
  return parts.join(" · ");
}

export function BoardIntegrationsSection({
  connections,
  onAddAnotherAccount,
}: {
  connections: readonly IntegrationConnection[];
  onAddAnotherAccount: (provider: "github" | "jira" | "gtasks" | "devin" | "slack") => void;
}) {
  const queryClient = useQueryClient();
  const { activeProject, projects, defaultProject } = useProjectScope();
  const [drawerMode, setDrawerMode] = useState<BindingDrawerMode | null>(null);
  const [quickBindProjectId, setQuickBindProjectId] = useState<string>("");

  const projectDetailQuery = useQuery({
    queryKey: ["projects", "detail", activeProject?.id ?? "none"],
    enabled: Boolean(activeProject),
    queryFn: () =>
      runApi((api) =>
        api.projects.get({
          params: { idOrSlug: activeProject?.id ?? "" },
        }),
      ),
  });

  const removeBindingMutation = useMutation({
    mutationFn: ({ projectId, bindingId }: { projectId: string; bindingId: string }) =>
      runApi((api) =>
        api.projects.removeBinding({
          params: { id: projectId, bindingId },
        }),
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["integrations"] }),
      ]);
      toast.success("Unbound integration from this board");
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Failed to unbind integration"));
    },
  });

  const syncBindingMutation = useMutation({
    mutationFn: ({ projectId, bindingId }: { projectId: string; bindingId: string }) =>
      runApi((api) =>
        api.projects.sync({
          params: { id: projectId },
          payload: { bindingId },
        }),
      ),
    onSuccess: () => {
      toast.success("Queued scoped sync for this binding");
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Failed to trigger binding sync"));
    },
  });

  const updateScopeMutation = useMutation({
    mutationFn: ({
      integrationId,
      scope,
      ownerProjectId,
    }: {
      integrationId: string;
      scope: "global" | "project";
      ownerProjectId?: string | null;
    }) =>
      runApi((api) =>
        api.integrations.updateScope({
          params: { id: integrationId },
          payload: { scope, ownerProjectId },
        }),
      ),
    onSuccess: async (updated) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["integrations"] }),
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
      ]);
      toast.success(
        updated.scope === "global"
          ? `${updated.displayName} is now Global (Shared)`
          : `${updated.displayName} is now Project-Private`,
      );
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Could not update integration scope"));
    },
  });

  const nonSpotifyConnections = connections.filter((c) => c.provider !== "spotify");
  const bindings = projectDetailQuery.data?.bindings ?? [];
  const boundIntegrationIds = new Set(bindings.map((b) => b.integrationId));

  // Hide multi-board binding controls until the user actually has multiple boards
  if (projects.length < 2) {
    return null;
  }

  // SCOPED BOARD VIEW
  if (activeProject) {
    const reusableGlobalAccounts = nonSpotifyConnections.filter(
      (c) => (c.scope ?? "global") === "global" && !boundIntegrationIds.has(c.id),
    );

    return (
      <>
        <section className="space-y-3 rounded-[14px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="size-2.5 rounded-full shrink-0"
                style={{ backgroundColor: activeProject.color }}
                aria-hidden="true"
              />
              <h2 className="text-sm font-bold text-[var(--text-primary)] truncate">
                Bound to {activeProject.name}
              </h2>
              <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-secondary)]">
                {bindings.length} bound
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(["github", "jira", "devin", "slack"] as const).map((prov) => (
                <button
                  key={prov}
                  type="button"
                  onClick={() => onAddAnotherAccount(prov)}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <Plus className="size-3" strokeWidth={2} aria-hidden="true" />
                  <span className="capitalize">{prov}</span>
                </button>
              ))}
            </div>
          </div>

          {projectDetailQuery.isLoading ? (
            <div className="text-xs text-[var(--text-muted)] py-2">Loading board bindings…</div>
          ) : bindings.length === 0 ? (
            <div className="rounded-[10px] border border-dashed border-[var(--border-default)] bg-[var(--surface-subtle)] p-3.5 text-xs text-[var(--text-secondary)]">
              No integrations bound to <strong>{activeProject.name}</strong> yet.{" "}
              {reusableGlobalAccounts.length > 0
                ? "Reuse a shared account below with custom repo/board filters, or connect a new private account above."
                : "Connect an account above to sync tasks and updates directly into this board."}
            </div>
          ) : (
            <div className="space-y-2">
              {bindings.map((b) => (
                <div
                  key={b.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[8px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)]">
                      <ProviderGlyph provider={b.provider} className="size-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                          {b.label || b.integrationDisplayName}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.25 font-mono text-[10px] font-semibold ${
                            b.integrationScope === "project"
                              ? "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                              : "bg-sky-500/12 text-sky-700 dark:text-sky-300"
                          }`}
                        >
                          {b.integrationScope === "project" ? (
                            <>
                              <Lock className="size-2.5" strokeWidth={2} />
                              PRIVATE
                            </>
                          ) : (
                            <>
                              <Globe2 className="size-2.5" strokeWidth={2} />
                              SHARED · FILTERED
                            </>
                          )}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] mt-0.5 truncate">
                        {summarizeBindingFilters(b)}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <MarbleButton
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setDrawerMode({ kind: "edit", project: activeProject, binding: b })
                      }
                    >
                      <Filter className="size-3" strokeWidth={1.75} aria-hidden="true" />
                      <span>Filters</span>
                    </MarbleButton>
                    <MarbleButton
                      variant="outline"
                      size="sm"
                      title="Duplicate this integration to another board (no re-auth)"
                      onClick={() =>
                        setDrawerMode({
                          kind: "duplicate",
                          sourceProject: activeProject,
                          binding: b,
                          projects,
                        })
                      }
                    >
                      <Copy className="size-3" strokeWidth={1.75} aria-hidden="true" />
                      <span>Duplicate</span>
                    </MarbleButton>
                    {(b.provider === "github" ||
                      b.provider === "jira" ||
                      b.provider === "gtasks" ||
                      b.provider === "mcp") && (
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        disabled={syncBindingMutation.isPending}
                        onClick={() =>
                          syncBindingMutation.mutate({
                            projectId: activeProject.id,
                            bindingId: b.id,
                          })
                        }
                      >
                        {syncBindingMutation.isPending ? (
                          <ActionSpinner size="sm" />
                        ) : (
                          <RefreshCw className="size-3" strokeWidth={1.75} aria-hidden="true" />
                        )}
                        <span>Sync</span>
                      </MarbleButton>
                    )}
                    <button
                      type="button"
                      aria-label={`Unbind ${b.label}`}
                      title="Unbind from this board"
                      disabled={removeBindingMutation.isPending}
                      onClick={() =>
                        removeBindingMutation.mutate({
                          projectId: activeProject.id,
                          bindingId: b.id,
                        })
                      }
                      className="inline-flex size-8 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-muted)] hover:text-rose-600 hover:border-rose-500/35 transition-colors cursor-pointer"
                    >
                      <Unlink className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {reusableGlobalAccounts.length > 0 && (
            <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
              <div className="mono-label">
                REUSE SHARED GLOBAL ACCOUNTS IN {activeProject.name.toUpperCase()}
              </div>
              <div className="flex flex-wrap gap-2">
                {reusableGlobalAccounts.map((acc) => (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() =>
                      setDrawerMode({ kind: "bind", project: activeProject, integration: acc })
                    }
                    className="inline-flex items-center gap-2 rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2.5 pe-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent-brand)] hover:bg-[var(--accent-brand-soft)] transition-colors cursor-pointer"
                  >
                    <ProviderGlyph provider={acc.provider} className="size-3.5" />
                    <span>{acc.displayName}</span>
                    <span className="inline-flex items-center gap-0.5 text-[11px] text-[var(--accent-brand-text)]">
                      <Link2 className="size-3" strokeWidth={2} />
                      Bind &amp; Filter
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        <BindingFilterDrawer mode={drawerMode} onClose={() => setDrawerMode(null)} />
      </>
    );
  }

  // GLOBAL (ALL BOARDS) DIRECTORY STRIP
  if (nonSpotifyConnections.length === 0) return null;

  const targetProj: ProjectSummary | undefined =
    projects.find((p) => p.id === quickBindProjectId) ?? defaultProject ?? projects[0];

  return (
    <>
      <section className="space-y-3 rounded-[14px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[var(--text-primary)]">
              Account Scope &amp; Multi-Board Bindings
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Reuse any Global account across multiple boards with independent repo/Jira-board
              filters, or lock an account as Private to one board.
            </p>
          </div>
          {projects.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-semibold text-[var(--text-muted)]">Bind to:</span>
              <select
                aria-label="Choose board to bind integration into"
                value={targetProj?.id ?? ""}
                onChange={(e) => setQuickBindProjectId(e.target.value)}
                className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)]"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {nonSpotifyConnections.map((conn) => {
            const isPrivate = conn.scope === "project";
            const boundIds = conn.boundProjectIds ?? [];
            const boundBoards = projects.filter((p) => boundIds.includes(p.id));
            return (
              <div
                key={conn.id}
                className="flex items-center justify-between gap-2.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2.5"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <ProviderGlyph provider={conn.provider} className="size-4 shrink-0" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                        {conn.displayName}
                      </span>
                      <span
                        className={`rounded-full px-1.5 py-0.25 font-mono text-[9px] font-semibold uppercase ${
                          isPrivate
                            ? "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                            : "bg-sky-500/12 text-sky-700 dark:text-sky-300"
                        }`}
                      >
                        {isPrivate ? "Private" : "Global"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 mt-0.5">
                      {boundBoards.length > 0 ? (
                        boundBoards.map((b) => (
                          <span
                            key={b.id}
                            className="inline-flex items-center gap-1 text-[10px] text-[var(--text-muted)]"
                          >
                            <span
                              className="size-1.5 rounded-full"
                              style={{ backgroundColor: b.color }}
                            />
                            {b.name}
                          </span>
                        ))
                      ) : (
                        <span className="text-[10px] text-[var(--text-muted)]">
                          Unbound (falls back to Default Board)
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={updateScopeMutation.isPending}
                    onClick={() =>
                      updateScopeMutation.mutate({
                        integrationId: conn.id,
                        scope: isPrivate ? "global" : "project",
                        ownerProjectId: isPrivate ? null : (targetProj?.id ?? null),
                      })
                    }
                    className="rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    title={isPrivate ? "Make Global (Shared)" : "Lock to one board"}
                  >
                    {isPrivate ? "Make Global" : "Make Private"}
                  </button>
                  {targetProj && (
                    <button
                      type="button"
                      onClick={() =>
                        setDrawerMode({
                          kind: "bind",
                          project: targetProj,
                          integration: conn,
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-[7px] bg-[var(--accent-brand-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:opacity-90 cursor-pointer"
                    >
                      <Filter className="size-3" strokeWidth={1.75} />
                      Bind
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <BindingFilterDrawer mode={drawerMode} onClose={() => setDrawerMode(null)} />
    </>
  );
}
