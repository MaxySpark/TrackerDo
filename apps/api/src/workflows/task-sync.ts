import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type {
  IntegrationProvider,
  ProjectFilterConfig,
  SyncFailureItem,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import {
  chunkRowsForD1,
  externalTasks,
  integrations,
  projectIntegrations,
  user as userTable,
} from "@trackerdo/db";
import { todayWorkdayIso } from "@trackerdo/domain";
import { fetchTasksWithRefresh } from "@trackerdo/integrations";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Effect } from "effect";
import {
  completeBackgroundJob,
  createBackgroundJob,
  failBackgroundJob,
  updateBackgroundJob,
} from "../background-jobs.js";
import type { ApiEnv, TaskSyncWorkflowParams } from "../env.js";
import {
  autoLinkGitHubPrsToCreatedWorklog,
  autoMergeSyncedPrsWithDevinTasks,
  createInAppNotification,
  mergeConfigJsonError,
  mergeTaskMetadataPreservingUserFlags,
  parseJsonSafe,
  pruneNonAuthoredGitHubPrs,
  recordIntegrationSyncError,
} from "../integration-helpers.js";
import { importMeetingTasksFromMcp, isMeetingImporterEligible } from "../mcp-meeting-importer.js";
import { ensureUserDefaultProject, parseProjectFilterConfig } from "../project-helpers.js";
import { loadUserTimePrefs } from "../time-prefs.js";

interface SyncUnit {
  unitKey: string;
  integrationId: string;
  bindingId: string | null;
  projectId: string;
  provider: IntegrationProvider;
  displayName: string;
  endpointUrl: string | null;
  toolName: string | null;
  configJson: string | null;
  filterConfig: ProjectFilterConfig | null;
  lastSyncedAt: string | null;
}

export class TaskSyncWorkflow extends WorkflowEntrypoint<ApiEnv, TaskSyncWorkflowParams> {
  override async run(event: WorkflowEvent<TaskSyncWorkflowParams>, step: WorkflowStep) {
    const {
      userId,
      provider,
      integrationId,
      projectId,
      bindingId,
      fullSync,
      jobId: existingJobId,
    } = event.payload;
    const db = drizzle(this.env.DB, { schema });

    // Load only non-secret metadata so credentials are never serialized into Workflow step outputs
    // AND retries always read freshly rotated OAuth tokens from D1.
    const syncUnits = await step.do("load-sync-units", async (): Promise<SyncUnit[]> => {
      const defaultProj = await ensureUserDefaultProject(this.env.DB, userId);

      // 1. Load active project_integrations bindings matching filters
      const bindConds = [
        eq(projectIntegrations.userId, userId),
        eq(projectIntegrations.enabled, true),
      ];
      if (projectId && projectId !== "all" && projectId !== "inbox") {
        bindConds.push(eq(projectIntegrations.projectId, projectId));
      }
      if (bindingId) {
        bindConds.push(eq(projectIntegrations.id, bindingId));
      }
      if (integrationId) {
        bindConds.push(eq(projectIntegrations.integrationId, integrationId));
      }

      const boundRows = await db
        .select({
          binding: projectIntegrations,
          integration: integrations,
        })
        .from(projectIntegrations)
        .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
        .where(and(...bindConds));

      const units: SyncUnit[] = [];
      const boundIntegrationIds = new Set<string>();

      for (const row of boundRows) {
        if (
          row.integration.provider === "devin" ||
          row.integration.provider === "slack" ||
          row.integration.provider === "spotify"
        ) {
          continue;
        }
        if (provider && row.integration.provider !== provider) continue;
        boundIntegrationIds.add(row.integration.id);
        units.push({
          unitKey: `bind-${row.binding.id}`,
          integrationId: row.integration.id,
          bindingId: row.binding.id,
          projectId: row.binding.projectId,
          provider: row.integration.provider,
          displayName: row.binding.label || row.integration.displayName,
          endpointUrl: row.integration.endpointUrl,
          toolName: row.integration.toolName,
          configJson: row.integration.configJson,
          filterConfig: parseProjectFilterConfig(row.binding.filterConfigJson),
          lastSyncedAt: row.binding.lastSyncedAt ? row.binding.lastSyncedAt.toISOString() : null,
        });
      }

      // 2. If syncing globally (no projectId/bindingId filter), also include unbound integrations into Default Board
      if (!projectId && !bindingId) {
        const intConds = [eq(integrations.userId, userId)];
        if (provider) intConds.push(eq(integrations.provider, provider));
        if (integrationId) intConds.push(eq(integrations.id, integrationId));
        const allInts = await db
          .select()
          .from(integrations)
          .where(and(...intConds));
        for (const intRow of allInts) {
          if (boundIntegrationIds.has(intRow.id)) continue;
          if (
            intRow.provider === "devin" ||
            intRow.provider === "slack" ||
            intRow.provider === "spotify"
          ) {
            continue;
          }
          units.push({
            unitKey: `int-${intRow.id}`,
            integrationId: intRow.id,
            bindingId: null,
            projectId: intRow.ownerProjectId ?? defaultProj.id,
            provider: intRow.provider,
            displayName: intRow.displayName,
            endpointUrl: intRow.endpointUrl,
            toolName: intRow.toolName,
            configJson: intRow.configJson,
            filterConfig: null,
            lastSyncedAt: intRow.lastSyncedAt ? intRow.lastSyncedAt.toISOString() : null,
          });
        }
      }

      return units;
    });

    const jobId = await step.do("init-background-job", async () => {
      if (existingJobId) {
        await updateBackgroundJob(this.env.DB, existingJobId, {
          status: "running",
          stage:
            syncUnits.length > 0
              ? `Syncing ${syncUnits.length} source${syncUnits.length === 1 ? "" : "s"}…`
              : "No syncable sources connected",
          progressCurrent: 0,
          progressTotal: syncUnits.length,
        }).catch(() => undefined);
        return existingJobId;
      }
      const created = await createBackgroundJob(this.env.DB, {
        userId,
        projectId: projectId && projectId !== "all" && projectId !== "inbox" ? projectId : null,
        kind: "task_sync",
        title: provider
          ? `Sync ${provider.toUpperCase()} tasks`
          : `Sync sources (${syncUnits.length})`,
        sourceProvider: provider ?? "all",
        integrationId: integrationId ?? null,
        externalRunId: event.instanceId,
        status: "running",
        stage:
          syncUnits.length > 0
            ? `Syncing ${syncUnits.length} source${syncUnits.length === 1 ? "" : "s"}…`
            : "No syncable sources connected",
        progressCurrent: 0,
        progressTotal: syncUnits.length,
        actionUrl: "/tasks",
      }).catch(() => null);
      return created?.id ?? null;
    });

    let totalSynced = 0;
    let processedIndex = 0;
    const failures: SyncFailureItem[] = [];

    for (const unit of syncUnits) {
      processedIndex += 1;
      if (jobId) {
        await step.do(`job-progress-${unit.unitKey}`, async () => {
          await updateBackgroundJob(this.env.DB, jobId, {
            status: "running",
            stage: `Syncing ${unit.displayName} (${processedIndex}/${syncUnits.length})…`,
            progressCurrent: processedIndex - 1,
            progressTotal: syncUnits.length,
          }).catch(() => undefined);
        });
      }

      if (
        unit.provider === "mcp" &&
        unit.endpointUrl &&
        isMeetingImporterEligible(unit.configJson, unit.toolName)
      ) {
        const importedCount = await step.do(
          `import-meeting-mcp-${unit.unitKey}`,
          {
            retries: { limit: 1, delay: "3 seconds", backoff: "exponential" },
            timeout: "3 minutes",
          },
          async () => {
            try {
              const [freshRow] = await db
                .select()
                .from(integrations)
                .where(eq(integrations.id, unit.integrationId))
                .limit(1);
              if (!freshRow?.endpointUrl) {
                return { ok: false as const, error: "MCP integration no longer exists." };
              }

              const [userRow] = await db
                .select({ name: userTable.name, email: userTable.email })
                .from(userTable)
                .where(eq(userTable.id, userId))
                .limit(1);

              const res = await importMeetingTasksFromMcp({
                env: this.env,
                rawDb: this.env.DB,
                userId,
                projectId: unit.projectId,
                projectIntegrationId: unit.bindingId,
                fallbackUserName: userRow?.name ?? null,
                fallbackUserEmail: userRow?.email ?? null,
                integration: {
                  id: freshRow.id,
                  userId: freshRow.userId,
                  provider: freshRow.provider,
                  displayName: freshRow.displayName,
                  endpointUrl: freshRow.endpointUrl,
                  toolName: freshRow.toolName,
                  encryptedCredentials: freshRow.encryptedCredentials,
                  configJson: freshRow.configJson,
                  lastSyncedAt: unit.lastSyncedAt
                    ? new Date(unit.lastSyncedAt)
                    : freshRow.lastSyncedAt,
                },
                days: unit.filterConfig?.days ?? 30,
                meetingQuery: unit.filterConfig?.meetingFilter?.trim() || undefined,
                maxMeetings: 6,
                includeTranscript: true,
                fullSync,
                advanceWatermark: true,
              });

              // Tag imported meeting tasks with this project
              for (const t of res.tasks) {
                await db
                  .update(externalTasks)
                  .set({
                    projectId: unit.projectId,
                    projectIntegrationId: unit.bindingId,
                  })
                  .where(and(eq(externalTasks.id, t.id), eq(externalTasks.userId, userId)))
                  .catch(() => undefined);
              }
              if (unit.bindingId) {
                await db
                  .update(projectIntegrations)
                  .set({ lastSyncedAt: new Date(), updatedAt: new Date() })
                  .where(eq(projectIntegrations.id, unit.bindingId))
                  .catch(() => undefined);
              }
              return { ok: true as const, count: res.tasksImported };
            } catch (err) {
              return {
                ok: false as const,
                error: err instanceof Error ? err.message : "Meeting MCP import failed",
              };
            }
          },
        );

        if (!importedCount.ok) {
          failures.push({
            integrationId: unit.integrationId,
            displayName: unit.displayName,
            provider: unit.provider,
            error: importedCount.error,
          });
          await step.do(`mark-error-${unit.unitKey}`, async () => {
            await recordIntegrationSyncError(this.env.DB, unit.integrationId, importedCount.error);
          });
          continue;
        }

        totalSynced += importedCount.count;
        continue;
      }

      const pulled = await step.do(
        `fetch-${unit.provider}-${unit.unitKey}`,
        {
          retries: { limit: 1, delay: "2 seconds", backoff: "exponential" },
          timeout: "45 seconds",
        },
        async () => {
          const [freshRow] = await db
            .select()
            .from(integrations)
            .where(eq(integrations.id, unit.integrationId))
            .limit(1);
          if (!freshRow) {
            return { ok: false as const, error: "Integration no longer exists." };
          }

          const result = await Effect.runPromise(
            fetchTasksWithRefresh({
              id: freshRow.id,
              provider: freshRow.provider,
              displayName: unit.displayName,
              endpointUrl: freshRow.endpointUrl,
              toolName: freshRow.toolName,
              credentials: freshRow.encryptedCredentials,
              configJson: freshRow.configJson,
              filterConfig: unit.filterConfig,
              lastSyncedAt: unit.lastSyncedAt ? new Date(unit.lastSyncedAt) : null,
              fullSync,
              onCredentialsRefreshed: async (updatedRaw) => {
                await db
                  .update(integrations)
                  .set({ encryptedCredentials: updatedRaw, updatedAt: new Date() })
                  .where(eq(integrations.id, freshRow.id));
              },
            }).pipe(
              Effect.map((out) => ({
                ok: true as const,
                tasks: out.tasks,
                hasUpdatedCredentials: Boolean(out.updatedCredentials),
                githubLogin: out.githubLogin ?? null,
              })),
              Effect.catchTag("ConnectorError", (err) =>
                Effect.succeed({ ok: false as const, error: err.message }),
              ),
            ),
          );
          return result;
        },
      );

      if (!pulled.ok) {
        failures.push({
          integrationId: unit.integrationId,
          displayName: unit.displayName,
          provider: unit.provider,
          error: pulled.error,
        });
        await step.do(`mark-error-${unit.unitKey}`, async () => {
          await recordIntegrationSyncError(this.env.DB, unit.integrationId, pulled.error);
        });
        continue;
      }

      const upsertedCount = await step.do(`upsert-tasks-${unit.unitKey}`, async () => {
        const now = new Date();
        const existingMetaByExtId = new Map<string, string | null>();
        if (unit.provider === "github") {
          const existingGithubRows = await db
            .select({
              externalId: externalTasks.externalId,
              metadataJson: externalTasks.metadataJson,
            })
            .from(externalTasks)
            .where(and(eq(externalTasks.userId, userId), eq(externalTasks.provider, "github")));
          for (const r of existingGithubRows) {
            existingMetaByExtId.set(r.externalId, r.metadataJson);
          }
        }

        const upsertedGithubTasks: Array<{
          id: string;
          projectId: string | null;
          provider: string;
          externalId: string;
          url: string | null;
          metadataJson: string | null;
          sourceDate: string | null;
        }> = [];

        // 13 columns inserted per row -> chunkRowsForD1 enforces D1's 100 bound-param limit.
        const batches = chunkRowsForD1(pulled.tasks, 13);
        for (const batch of batches) {
          for (const task of batch) {
            const parsedSource = task.sourceDate ? new Date(task.sourceDate) : null;
            const effectiveUpdatedAt =
              parsedSource && !Number.isNaN(parsedSource.getTime()) ? parsedSource : now;
            const effectiveMetaJson =
              task.provider === "github"
                ? mergeTaskMetadataPreservingUserFlags(
                    existingMetaByExtId.get(task.externalId),
                    task.metadataJson,
                  )
                : task.metadataJson;
            const [savedRow] = await db
              .insert(externalTasks)
              .values({
                userId,
                integrationId: unit.integrationId,
                projectId: unit.projectId,
                projectIntegrationId: unit.bindingId,
                provider: task.provider,
                externalId: task.externalId,
                title: task.title,
                status: task.status,
                url: task.url,
                metadataJson: effectiveMetaJson,
                mcpServerName: task.mcpServerName,
                syncedAt: now,
                updatedAt: effectiveUpdatedAt,
              })
              .onConflictDoUpdate({
                target: [externalTasks.userId, externalTasks.provider, externalTasks.externalId],
                set: {
                  integrationId: unit.integrationId,
                  // Preserve manual project moves while updating binding-sourced tasks when explicitly scoped
                  ...(unit.bindingId
                    ? { projectId: unit.projectId, projectIntegrationId: unit.bindingId }
                    : {}),
                  title: task.title,
                  status: task.status,
                  url: task.url,
                  metadataJson: effectiveMetaJson,
                  mcpServerName: task.mcpServerName,
                  syncedAt: now,
                  updatedAt: effectiveUpdatedAt,
                },
              })
              .returning({
                id: externalTasks.id,
                projectId: externalTasks.projectId,
                provider: externalTasks.provider,
                externalId: externalTasks.externalId,
                url: externalTasks.url,
                metadataJson: externalTasks.metadataJson,
              });

            if (savedRow && savedRow.provider === "github") {
              upsertedGithubTasks.push({
                ...savedRow,
                sourceDate: task.sourceDate ?? null,
              });
            }
          }
        }

        if (unit.provider === "github" && upsertedGithubTasks.length > 0) {
          await autoMergeSyncedPrsWithDevinTasks(this.env.DB, userId, upsertedGithubTasks).catch(
            () => 0,
          );
          await autoLinkGitHubPrsToCreatedWorklog(this.env.DB, userId, upsertedGithubTasks).catch(
            () => 0,
          );
        }

        const [freshRow] = await db
          .select({ configJson: integrations.configJson })
          .from(integrations)
          .where(eq(integrations.id, unit.integrationId))
          .limit(1);

        const existingCfg = parseJsonSafe<Record<string, unknown>>(
          freshRow?.configJson ?? unit.configJson,
          {},
        );
        const resolvedGithubLogin =
          unit.provider === "github"
            ? (pulled.githubLogin ??
              (typeof existingCfg.login === "string" && existingCfg.login.trim()
                ? existingCfg.login.trim()
                : null))
            : null;

        if (unit.provider === "github" && unit.filterConfig?.onlyAuthored !== false) {
          await pruneNonAuthoredGitHubPrs(this.env.DB, userId, resolvedGithubLogin);
        }

        await db
          .update(integrations)
          .set({
            status: "connected",
            lastSyncedAt: now,
            configJson: mergeConfigJsonError(
              freshRow?.configJson ?? unit.configJson,
              null,
              resolvedGithubLogin ? { login: resolvedGithubLogin } : undefined,
            ),
            updatedAt: now,
          })
          .where(eq(integrations.id, unit.integrationId));

        if (unit.bindingId) {
          await db
            .update(projectIntegrations)
            .set({ lastSyncedAt: now, updatedAt: now })
            .where(eq(projectIntegrations.id, unit.bindingId));
        }

        return pulled.tasks.length;
      });

      totalSynced += upsertedCount;
    }

    if (totalSynced > 0) {
      await step.do("invalidate-alexa-summary-cache", async () => {
        const timePrefs = await loadUserTimePrefs(this.env.DB, userId);
        const today = todayWorkdayIso(timePrefs.timezone, timePrefs.workdayRolloverHour);
        await Promise.all([
          this.env.SESSION_KV.delete(`alexa:summary:${userId}:${today}:fast`).catch(
            () => undefined,
          ),
          this.env.SESSION_KV.delete(`alexa:summary:${userId}:${today}:standup`).catch(
            () => undefined,
          ),
        ]);
      });
    }

    if (failures.length > 0) {
      await step.do("notify-sync-failures", async () => {
        const names = failures.map((f) => f.displayName).join(", ");
        const details = failures.map((f) => `- **${f.displayName}**: ${f.error}`).join("\n");
        await createInAppNotification(this.env.DB, {
          userId,
          kind: "system",
          title: `Sync needs attention: ${names}`,
          body: `${totalSynced > 0 ? `Synced ${totalSynced} item(s), but ` : ""}${failures.length === 1 ? "1 source failed" : `${failures.length} sources failed`}:\n${details}`,
          actionUrl: "/integrations",
        }).catch(() => undefined);
      });
    } else if (totalSynced > 0) {
      await step.do("notify-sync-complete", async () => {
        await createInAppNotification(this.env.DB, {
          userId,
          kind: "system",
          title: `Sync complete (${totalSynced} ${totalSynced === 1 ? "item" : "items"} updated)`,
          body: `Pulled ${totalSynced} latest ${totalSynced === 1 ? "task/PR" : "tasks/PRs"} across ${syncUnits.length} ${syncUnits.length === 1 ? "source" : "sources"}.`,
          actionUrl: "/tasks",
        }).catch(() => undefined);
      });
    }

    if (jobId) {
      await step.do("finalize-background-job", async () => {
        if (failures.length > 0 && totalSynced === 0) {
          const errText = failures.map((f) => `${f.displayName}: ${f.error}`).join("; ");
          await failBackgroundJob(this.env.DB, jobId, errText).catch(() => undefined);
        } else {
          const summary =
            failures.length > 0
              ? `Synced ${totalSynced} item(s); ${failures.length} source(s) failed (${failures.map((f) => f.displayName).join(", ")}).`
              : `Synced ${totalSynced} item${totalSynced === 1 ? "" : "s"} across ${syncUnits.length} source${syncUnits.length === 1 ? "" : "s"}.`;
          await completeBackgroundJob(this.env.DB, jobId, summary, {
            progressCurrent: syncUnits.length,
            progressTotal: syncUnits.length,
            actionUrl: failures.length > 0 ? "/integrations" : "/tasks",
          }).catch(() => undefined);
        }
      });
    }

    return {
      userId,
      integrationsProcessed: syncUnits.length,
      tasksSynced: totalSynced,
      failedCount: failures.length,
      failures,
    };
  }
}
