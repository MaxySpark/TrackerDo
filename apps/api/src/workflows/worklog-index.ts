import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import * as schema from "@trackerdo/db";
import { worklogs } from "@trackerdo/db";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  completeBackgroundJob,
  createBackgroundJob,
  failBackgroundJob,
} from "../background-jobs.js";
import type { ApiEnv, WorklogIndexWorkflowParams } from "../env.js";
import { indexWorklogRecord, ragHashKey } from "../rag-store.js";

export class WorklogIndexWorkflow extends WorkflowEntrypoint<ApiEnv, WorklogIndexWorkflowParams> {
  override async run(event: WorkflowEvent<WorklogIndexWorkflowParams>, step: WorkflowStep) {
    const { worklogId, userId, date, contentHash } = event.payload;
    const db = drizzle(this.env.DB, { schema });

    const alreadyIndexed = await step.do("check-hash-dedup", async () => {
      const existing = await this.env.SESSION_KV.get(ragHashKey(worklogId));
      return existing !== null && existing === contentHash;
    });

    if (alreadyIndexed) {
      return {
        worklogId,
        skipped: true,
        reason: "unchanged_content_hash",
        chunksIndexed: 0,
      };
    }

    const jobId = await step.do("create-index-job", async () => {
      const created = await createBackgroundJob(this.env.DB, {
        userId,
        kind: "worklog_index",
        title: `Index worklog for AI Brain (${date})`,
        sourceProvider: "brain",
        externalRunId: event.instanceId,
        status: "running",
        stage: "Embedding worklog chunks…",
        actionUrl: `/worklog?date=${encodeURIComponent(date)}`,
      }).catch(() => null);
      return created?.id ?? null;
    });

    const row = await step.do("load-worklog", async () => {
      const [found] = await db
        .select()
        .from(worklogs)
        .where(and(eq(worklogs.id, worklogId), eq(worklogs.userId, userId)))
        .limit(1);
      if (!found) return null;
      return {
        id: found.id,
        userId: found.userId,
        organizationId: found.organizationId,
        visibility: found.visibility,
        date: found.date,
        hoursLogged: found.hoursLogged,
        contentHash: found.contentHash,
        contentText: found.contentText,
        contentMarkdown: found.contentMarkdown,
      };
    });

    if (!row) {
      if (jobId) {
        await step.do("fail-missing-worklog-job", async () => {
          await failBackgroundJob(this.env.DB, jobId, "Worklog entry no longer exists.").catch(
            () => undefined,
          );
        });
      }
      return {
        worklogId,
        skipped: true,
        reason: "not_found",
        chunksIndexed: 0,
      };
    }

    const result = await step.do("embed-and-upsert-chunks", async () => {
      try {
        const indexed = await indexWorklogRecord(this.env.SESSION_KV, {
          worklogId: row.id,
          userId: row.userId,
          organizationId: row.organizationId,
          visibility: row.visibility,
          date: row.date,
          hoursLogged: row.hoursLogged,
          contentHash: row.contentHash,
          contentText: row.contentText,
          contentMarkdown: row.contentMarkdown,
        });

        await db.update(worklogs).set({ indexedAt: new Date() }).where(eq(worklogs.id, row.id));

        if (jobId) {
          await completeBackgroundJob(
            this.env.DB,
            jobId,
            indexed.skipped
              ? "Skipped — worklog already up to date."
              : `Indexed ${indexed.chunksIndexed} semantic chunk${indexed.chunksIndexed === 1 ? "" : "s"} for AI Brain.`,
          ).catch(() => undefined);
        }

        return indexed;
      } catch (err) {
        if (jobId) {
          await failBackgroundJob(
            this.env.DB,
            jobId,
            err instanceof Error ? err.message : "Worklog indexing failed",
          ).catch(() => undefined);
        }
        throw err;
      }
    });

    return {
      worklogId,
      skipped: result.skipped,
      chunksIndexed: result.chunksIndexed,
    };
  }
}
