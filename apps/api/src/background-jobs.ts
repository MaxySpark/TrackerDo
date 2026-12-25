import type {
  BackgroundJobItem,
  BackgroundJobKind,
  BackgroundJobStatus,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import { type BackgroundJobRow, backgroundJobs } from "@trackerdo/db";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

const STALE_RUNNING_MS = 15 * 60_000;

export function serializeBackgroundJob(row: BackgroundJobRow): BackgroundJobItem {
  return {
    id: row.id,
    projectId: row.projectId ?? null,
    kind: row.kind,
    title: row.title,
    sourceProvider: row.sourceProvider ?? null,
    integrationId: row.integrationId ?? null,
    externalRunId: row.externalRunId ?? null,
    status: row.status,
    stage: row.stage ?? null,
    progressCurrent: typeof row.progressCurrent === "number" ? row.progressCurrent : null,
    progressTotal: typeof row.progressTotal === "number" ? row.progressTotal : null,
    resultSummary: row.resultSummary ?? null,
    error: row.error ?? null,
    actionUrl: row.actionUrl ?? null,
    startedAt: row.startedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export async function createBackgroundJob(
  rawDb: D1Database,
  input: {
    id?: string;
    userId: string;
    projectId?: string | null;
    kind: BackgroundJobKind;
    title: string;
    sourceProvider?: string | null;
    integrationId?: string | null;
    externalRunId?: string | null;
    status?: BackgroundJobStatus;
    stage?: string | null;
    progressCurrent?: number | null;
    progressTotal?: number | null;
    actionUrl?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<BackgroundJobItem> {
  const db = drizzle(rawDb, { schema });
  const now = new Date();
  const [created] = await db
    .insert(backgroundJobs)
    .values({
      ...(input.id ? { id: input.id } : {}),
      userId: input.userId,
      projectId: input.projectId ?? null,
      kind: input.kind,
      title: input.title.trim().slice(0, 160),
      sourceProvider: input.sourceProvider ?? null,
      integrationId: input.integrationId ?? null,
      externalRunId: input.externalRunId ?? null,
      status: input.status ?? "running",
      stage: input.stage?.trim().slice(0, 200) ?? null,
      progressCurrent: input.progressCurrent ?? null,
      progressTotal: input.progressTotal ?? null,
      actionUrl: input.actionUrl ?? null,
      metadataJson: input.metadata ? JSON.stringify(input.metadata) : null,
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
    })
    .returning();

  if (!created) throw new Error("Failed to create background job");
  return serializeBackgroundJob(created);
}

export async function updateBackgroundJob(
  rawDb: D1Database,
  jobId: string,
  patch: {
    status?: BackgroundJobStatus;
    stage?: string | null;
    progressCurrent?: number | null;
    progressTotal?: number | null;
    resultSummary?: string | null;
    error?: string | null;
    actionUrl?: string | null;
    finishedAt?: Date | null;
  },
): Promise<void> {
  const db = drizzle(rawDb, { schema });
  const now = new Date();
  const updateSet: Partial<typeof backgroundJobs.$inferInsert> = {
    updatedAt: now,
  };
  if (patch.status !== undefined) updateSet.status = patch.status;
  if (patch.stage !== undefined) updateSet.stage = patch.stage ? patch.stage.slice(0, 200) : null;
  if (patch.progressCurrent !== undefined) updateSet.progressCurrent = patch.progressCurrent;
  if (patch.progressTotal !== undefined) updateSet.progressTotal = patch.progressTotal;
  if (patch.resultSummary !== undefined) {
    updateSet.resultSummary = patch.resultSummary ? patch.resultSummary.slice(0, 500) : null;
  }
  if (patch.error !== undefined) updateSet.error = patch.error ? patch.error.slice(0, 600) : null;
  if (patch.actionUrl !== undefined) updateSet.actionUrl = patch.actionUrl;
  if (patch.finishedAt !== undefined) updateSet.finishedAt = patch.finishedAt;

  await db.update(backgroundJobs).set(updateSet).where(eq(backgroundJobs.id, jobId));
}

export async function completeBackgroundJob(
  rawDb: D1Database,
  jobId: string,
  resultSummary: string,
  extra?: {
    progressCurrent?: number | null;
    progressTotal?: number | null;
    actionUrl?: string | null;
  },
): Promise<void> {
  await updateBackgroundJob(rawDb, jobId, {
    status: "completed",
    stage: "Completed",
    resultSummary,
    error: null,
    finishedAt: new Date(),
    ...(extra?.progressCurrent !== undefined ? { progressCurrent: extra.progressCurrent } : {}),
    ...(extra?.progressTotal !== undefined ? { progressTotal: extra.progressTotal } : {}),
    ...(extra?.actionUrl !== undefined ? { actionUrl: extra.actionUrl } : {}),
  });
}

export async function failBackgroundJob(
  rawDb: D1Database,
  jobId: string,
  error: string,
): Promise<void> {
  await updateBackgroundJob(rawDb, jobId, {
    status: "failed",
    stage: "Failed",
    error,
    finishedAt: new Date(),
  });
}

export async function listUserBackgroundJobs(
  rawDb: D1Database,
  userId: string,
  limit = 40,
  projectId?: string | null,
): Promise<BackgroundJobItem[]> {
  const db = drizzle(rawDb, { schema });
  const staleCutoff = new Date(Date.now() - STALE_RUNNING_MS);

  // Mark abandoned in-flight rows (e.g., Worker isolate reset mid-sync) as failed so pills never stay stuck forever
  await db
    .update(backgroundJobs)
    .set({
      status: "failed",
      stage: "Timed out",
      error: "Background job exceeded expected execution time without reporting completion.",
      updatedAt: new Date(),
      finishedAt: new Date(),
    })
    .where(
      and(
        eq(backgroundJobs.userId, userId),
        inArray(backgroundJobs.status, ["queued", "running"]),
        lt(backgroundJobs.updatedAt, staleCutoff),
      ),
    )
    .catch(() => undefined);

  const conditions = [eq(backgroundJobs.userId, userId)];
  if (projectId && projectId !== "all") {
    conditions.push(eq(backgroundJobs.projectId, projectId));
  }

  const rows = await db
    .select()
    .from(backgroundJobs)
    .where(and(...conditions))
    .orderBy(desc(backgroundJobs.startedAt))
    .limit(limit);

  return rows.map(serializeBackgroundJob);
}
