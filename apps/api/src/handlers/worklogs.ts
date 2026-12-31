import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  type LinkedTask,
  NotFoundError,
  TrackerDoApi,
  type WorklogEntry,
  type WorklogStats,
} from "@trackerdo/api-contract";
import {
  DbService,
  externalTasks,
  member,
  projects,
  worklogs,
  worklogTaskLinks,
} from "@trackerdo/db";
import { currentMonthIsoInTimeZone } from "@trackerdo/domain";
import { resolveTaskSourceDate } from "@trackerdo/integrations";
import { and, desc, eq, gte, lt, lte, ne } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { getCachedStats, invalidateStatsCache, putCachedStats } from "../cache.js";
import { AppEnv } from "../env.js";
import { ensureUserDefaultProject } from "../project-helpers.js";
import {
  computeStreak,
  countWeekdaysInMonth,
  countWords,
  isValidDateIso,
  isValidMonthIso,
  makeExcerpt,
  monthBounds,
  monthOfDate,
  sha256Hex,
} from "../utils.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

function normalizeScopedProjectId(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === "all" || trimmed === "inbox") return null;
  return trimmed;
}

const LEAVE_SEVERITY: Record<"none" | "half" | "full", number> = {
  none: 0,
  half: 1,
  full: 2,
};

async function fetchLinkedTasks(
  db: DbService["Service"]["db"],
  worklogId: string,
): Promise<LinkedTask[]> {
  const rows = await db
    .select({
      hoursSpent: worklogTaskLinks.hoursSpent,
      linkedAt: worklogTaskLinks.linkedAt,
      task: externalTasks,
    })
    .from(worklogTaskLinks)
    .innerJoin(externalTasks, eq(worklogTaskLinks.taskId, externalTasks.id))
    .where(eq(worklogTaskLinks.worklogId, worklogId));

  return rows.map((row) => ({
    hoursSpent: row.hoursSpent,
    linkedAt: row.linkedAt.toISOString(),
    task: {
      id: row.task.id,
      provider: row.task.provider,
      externalId: row.task.externalId,
      title: row.task.title,
      status: row.task.status,
      url: row.task.url,
      projectId: row.task.projectId ?? null,
      metadataJson: row.task.metadataJson,
      mcpServerName: row.task.mcpServerName,
      sourceDate: resolveTaskSourceDate(row.task),
      syncedAt: row.task.syncedAt.toISOString(),
      updatedAt: row.task.updatedAt.toISOString(),
    },
  }));
}

async function fetchCarryOverRecord(
  db: DbService["Service"]["db"],
  userId: string,
  projectId: string,
  date: string,
): Promise<{ id: string; note: string } | null> {
  const prior = await db
    .select({
      id: worklogs.id,
      privateNextNote: worklogs.privateNextNote,
    })
    .from(worklogs)
    .where(
      and(
        eq(worklogs.userId, userId),
        eq(worklogs.projectId, projectId),
        lt(worklogs.date, date),
        ne(worklogs.privateNextNote, ""),
      ),
    )
    .orderBy(desc(worklogs.date))
    .limit(1);

  const row = prior[0];
  const note = row?.privateNextNote?.trim();
  return row && note ? { id: row.id, note } : null;
}

async function fetchCarryOverNote(
  db: DbService["Service"]["db"],
  userId: string,
  projectId: string,
  date: string,
): Promise<string | null> {
  const rec = await fetchCarryOverRecord(db, userId, projectId, date);
  return rec ? rec.note : null;
}

async function clearPriorCarryOverNotes(
  db: DbService["Service"]["db"],
  userId: string,
  projectId: string,
  date: string,
): Promise<void> {
  await db
    .update(worklogs)
    .set({ privateNextNote: "" })
    .where(
      and(
        eq(worklogs.userId, userId),
        eq(worklogs.projectId, projectId),
        lt(worklogs.date, date),
        ne(worklogs.privateNextNote, ""),
      ),
    );
}

async function resolveTargetProject(
  rawDb: D1Database,
  db: DbService["Service"]["db"],
  userId: string,
  requestedProjectId?: string | null,
) {
  const defaultProj = await ensureUserDefaultProject(rawDb, userId);
  const scoped = normalizeScopedProjectId(requestedProjectId);
  if (!scoped || scoped === defaultProj.id) return defaultProj;
  const [found] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, scoped), eq(projects.userId, userId)))
    .limit(1);
  return found ?? defaultProj;
}

export const WorklogHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "worklogs",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      list: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const month = query.month;
        if (month && !isValidMonthIso(month)) {
          return yield* new InternalServerError({
            message: "Invalid month query format. Expected YYYY-MM.",
          });
        }
        const scopedProjectId = normalizeScopedProjectId(query.projectId);

        const rows = yield* dbService
          .use(async (db) => {
            const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const userProjects = await db
              .select({
                id: projects.id,
                name: projects.name,
                color: projects.color,
              })
              .from(projects)
              .where(eq(projects.userId, user.id));
            const projMap = new Map(userProjects.map((p) => [p.id, p]));

            const conditions = [eq(worklogs.userId, user.id)];
            if (scopedProjectId) {
              conditions.push(eq(worklogs.projectId, scopedProjectId));
            }
            if (month) {
              const { start, end } = monthBounds(month);
              conditions.push(gte(worklogs.date, start), lte(worklogs.date, end));
            }
            const entries = await db
              .select()
              .from(worklogs)
              .where(and(...conditions))
              .orderBy(desc(worklogs.date), desc(worklogs.updatedAt))
              .limit(90);

            const summaries = [];
            for (const entry of entries) {
              const links = await db
                .select({ id: worklogTaskLinks.id })
                .from(worklogTaskLinks)
                .where(eq(worklogTaskLinks.worklogId, entry.id));

              const effectiveProjId = entry.projectId ?? defaultProj.id;
              const proj = projMap.get(effectiveProjId) ?? defaultProj;

              summaries.push({
                id: entry.id,
                projectId: effectiveProjId,
                projectName: proj.name,
                projectColor: proj.color,
                date: entry.date,
                excerpt: makeExcerpt(entry.contentText || entry.contentMarkdown),
                wordCount: entry.wordCount,
                hoursLogged: entry.hoursLogged,
                mood: entry.mood,
                leaveDuration: entry.leaveDuration,
                leaveKind: entry.leaveKind,
                linkedTaskCount: links.length,
                updatedAt: entry.updatedAt.toISOString(),
              });
            }
            return summaries;
          })
          .pipe(Effect.mapError(toInternalError));

        return rows;
      }),

      stats: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const month =
          query.month && isValidMonthIso(query.month)
            ? query.month
            : currentMonthIsoInTimeZone(user.timezone, user.workdayRolloverHour);
        const scopedProjectId = normalizeScopedProjectId(query.projectId);

        const cached = yield* Effect.tryPromise({
          try: () => getCachedStats(user.id, month, scopedProjectId),
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));

        if (cached) {
          appEnv.meta.cacheStatus = "HIT";
          return cached;
        }

        const { start, end } = monthBounds(month);
        const computed = yield* dbService
          .use(async (db): Promise<WorklogStats> => {
            await ensureUserDefaultProject(appEnv.env.DB, user.id);

            const monthConds = [
              eq(worklogs.userId, user.id),
              gte(worklogs.date, start),
              lte(worklogs.date, end),
            ];
            const recentConds = [eq(worklogs.userId, user.id)];
            if (scopedProjectId) {
              monthConds.push(eq(worklogs.projectId, scopedProjectId));
              recentConds.push(eq(worklogs.projectId, scopedProjectId));
            }

            const [monthRows, recentLogged] = await Promise.all([
              db
                .select()
                .from(worklogs)
                .where(and(...monthConds))
                .orderBy(worklogs.date),
              db
                .select({
                  date: worklogs.date,
                  wordCount: worklogs.wordCount,
                  hoursLogged: worklogs.hoursLogged,
                })
                .from(worklogs)
                .where(and(...recentConds))
                .orderBy(desc(worklogs.date))
                .limit(240),
            ]);

            // Aggregate by unique date so Combined All Boards sums hours without double-counting days/leaves
            const byDate = new Map<
              string,
              {
                hours: number;
                words: number;
                leaveDuration: "none" | "half" | "full";
                leaveKind: "casual" | "sick" | "comp";
              }
            >();

            for (const row of monthRows) {
              const cur = byDate.get(row.date) ?? {
                hours: 0,
                words: 0,
                leaveDuration: "none",
                leaveKind: "casual",
              };
              cur.hours += row.hoursLogged;
              cur.words += row.wordCount;
              if (LEAVE_SEVERITY[row.leaveDuration] > LEAVE_SEVERITY[cur.leaveDuration]) {
                cur.leaveDuration = row.leaveDuration;
                cur.leaveKind = row.leaveKind;
              }
              byDate.set(row.date, cur);
            }

            const uniqueLoggedDatesDesc: string[] = [];
            const seenLoggedDates = new Set<string>();
            for (const r of recentLogged) {
              if ((r.wordCount > 0 || r.hoursLogged > 0) && !seenLoggedDates.has(r.date)) {
                seenLoggedDates.add(r.date);
                uniqueLoggedDatesDesc.push(r.date);
              }
            }

            let daysLogged = 0;
            let totalHours = 0;
            let totalWords = 0;
            const leaveSummary = { sick: 0, casual: 0, comp: 0 };
            const dailyHours: Array<{
              date: string;
              hours: number;
              leaveDuration: "none" | "half" | "full";
            }> = [];

            const sortedDates = Array.from(byDate.keys()).sort();
            for (const d of sortedDates) {
              const agg = byDate.get(d);
              if (!agg) continue;
              const roundedHours = Math.round(agg.hours * 100) / 100;
              totalHours += roundedHours;
              totalWords += agg.words;
              if (agg.words > 0 || agg.hours > 0) {
                daysLogged += 1;
              }
              if (agg.leaveDuration !== "none") {
                const weight = agg.leaveDuration === "full" ? 1 : 0.5;
                leaveSummary[agg.leaveKind] += weight;
              }
              dailyHours.push({
                date: d,
                hours: roundedHours,
                leaveDuration: agg.leaveDuration,
              });
            }

            const targetWorkdays = countWeekdaysInMonth(month);
            const completionPercent =
              targetWorkdays > 0
                ? Math.min(100, Math.round((daysLogged / targetWorkdays) * 100))
                : 0;

            return {
              month,
              daysLogged,
              targetWorkdays,
              completionPercent,
              currentStreak: computeStreak(uniqueLoggedDatesDesc),
              totalHours: Math.round(totalHours * 100) / 100,
              averageWords: daysLogged > 0 ? Math.round(totalWords / daysLogged) : 0,
              leaveSummary,
              dailyHours,
            };
          })
          .pipe(Effect.mapError(toInternalError));

        appEnv.meta.cacheStatus = "MISS";
        yield* Effect.tryPromise({
          try: () => putCachedStats(user.id, month, computed, scopedProjectId),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));

        return computed;
      }),

      listByDate: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        if (!isValidDateIso(params.date)) {
          return yield* new BadRequestError({
            message: `Invalid date "${params.date}". Expected YYYY-MM-DD.`,
          });
        }

        return yield* dbService
          .use(async (db): Promise<WorklogEntry[]> => {
            const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const [userProjects, rows] = await Promise.all([
              db
                .select({
                  id: projects.id,
                  name: projects.name,
                  color: projects.color,
                  sortOrder: projects.sortOrder,
                })
                .from(projects)
                .where(eq(projects.userId, user.id)),
              db
                .select()
                .from(worklogs)
                .where(and(eq(worklogs.userId, user.id), eq(worklogs.date, params.date))),
            ]);
            const projMap = new Map(userProjects.map((p) => [p.id, p]));

            const entries: WorklogEntry[] = [];
            for (const row of rows) {
              const effectiveProjId = row.projectId ?? defaultProj.id;
              const proj = projMap.get(effectiveProjId) ?? defaultProj;
              const [linkedTasks, carryOverFromYesterday] = await Promise.all([
                fetchLinkedTasks(db, row.id),
                fetchCarryOverNote(db, user.id, effectiveProjId, params.date),
              ]);
              entries.push({
                id: row.id,
                userId: row.userId,
                organizationId: row.organizationId,
                projectId: effectiveProjId,
                projectName: proj.name,
                projectColor: proj.color,
                date: row.date,
                contentJson: row.contentJson,
                contentMarkdown: row.contentMarkdown,
                contentText: row.contentText,
                contentHash: row.contentHash,
                wordCount: row.wordCount,
                hoursLogged: row.hoursLogged,
                mood: row.mood,
                leaveDuration: row.leaveDuration,
                leaveKind: row.leaveKind,
                privateNextNote: row.privateNextNote,
                carryOverFromYesterday,
                linkedTasks,
                updatedAt: row.updatedAt.toISOString(),
              });
            }

            entries.sort((a, b) => {
              const pa = projMap.get(a.projectId ?? "")?.sortOrder ?? 999;
              const pb = projMap.get(b.projectId ?? "")?.sortOrder ?? 999;
              return pa - pb;
            });
            return entries;
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      getByDate: Effect.fn(function* ({ params, query }) {
        const user = yield* CurrentUser;
        if (!isValidDateIso(params.date)) {
          return yield* new BadRequestError({
            message: `Invalid date "${params.date}". Expected YYYY-MM-DD.`,
          });
        }

        const found = yield* dbService
          .use(async (db): Promise<WorklogEntry | null> => {
            const targetProj = await resolveTargetProject(
              appEnv.env.DB,
              db,
              user.id,
              query.projectId,
            );
            const rows = await db
              .select()
              .from(worklogs)
              .where(
                and(
                  eq(worklogs.userId, user.id),
                  eq(worklogs.projectId, targetProj.id),
                  eq(worklogs.date, params.date),
                ),
              )
              .limit(1);

            const row = rows[0];
            if (!row) return null;

            const [linkedTasks, carryOverFromYesterday] = await Promise.all([
              fetchLinkedTasks(db, row.id),
              fetchCarryOverNote(db, user.id, targetProj.id, params.date),
            ]);

            return {
              id: row.id,
              userId: row.userId,
              organizationId: row.organizationId,
              projectId: targetProj.id,
              projectName: targetProj.name,
              projectColor: targetProj.color,
              date: row.date,
              contentJson: row.contentJson,
              contentMarkdown: row.contentMarkdown,
              contentText: row.contentText,
              contentHash: row.contentHash,
              wordCount: row.wordCount,
              hoursLogged: row.hoursLogged,
              mood: row.mood,
              leaveDuration: row.leaveDuration,
              leaveKind: row.leaveKind,
              privateNextNote: row.privateNextNote,
              carryOverFromYesterday,
              linkedTasks,
              updatedAt: row.updatedAt.toISOString(),
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (!found) {
          return yield* new NotFoundError({
            message: `No worklog found for ${params.date}`,
          });
        }

        return found;
      }),

      upsertByDate: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        if (!isValidDateIso(params.date)) {
          return yield* new BadRequestError({
            message: `Invalid date "${params.date}". Expected YYYY-MM-DD.`,
          });
        }

        const hours = payload.hoursLogged ?? 0;
        if (!Number.isFinite(hours) || hours < 0 || hours > 24) {
          return yield* new BadRequestError({
            message: "hoursLogged must be a finite number between 0 and 24.",
          });
        }
        if (payload.contentJson.length > 250_000) {
          return yield* new BadRequestError({
            message: "Worklog contentJson exceeds maximum allowed size.",
          });
        }
        if (payload.contentMarkdown.length > 100_000 || payload.contentText.length > 100_000) {
          return yield* new BadRequestError({
            message: "Worklog text content exceeds maximum allowed size.",
          });
        }
        if (payload.privateNextNote && payload.privateNextNote.length > 4_000) {
          return yield* new BadRequestError({
            message: "Private carry-over note cannot exceed 4,000 characters.",
          });
        }

        const wordCount = countWords(payload.contentText || payload.contentMarkdown);
        const contentHash = yield* Effect.promise(() =>
          sha256Hex(
            JSON.stringify({
              projectId: payload.projectId ?? null,
              contentMarkdown: payload.contentMarkdown,
              contentText: payload.contentText,
              hoursLogged: hours,
              mood: payload.mood ?? "good",
              leaveDuration: payload.leaveDuration ?? "none",
              leaveKind: payload.leaveKind ?? "casual",
              privateNextNote: payload.privateNextNote ?? "",
            }),
          ),
        );

        const { entry, shouldIndex, projectId } = yield* dbService
          .use(
            async (
              db,
            ): Promise<{ entry: WorklogEntry; shouldIndex: boolean; projectId: string }> => {
              const targetProj = await resolveTargetProject(
                appEnv.env.DB,
                db,
                user.id,
                payload.projectId,
              );
              let verifiedOrgId: string | null | undefined;
              if (payload.organizationId !== undefined) {
                if (payload.organizationId === null || payload.organizationId === "") {
                  verifiedOrgId = null;
                } else if (payload.organizationId === user.activeOrganizationId) {
                  verifiedOrgId = user.activeOrganizationId;
                } else {
                  const [membership] = await db
                    .select({ organizationId: member.organizationId })
                    .from(member)
                    .where(
                      and(
                        eq(member.organizationId, payload.organizationId),
                        eq(member.userId, user.id),
                      ),
                    )
                    .limit(1);
                  verifiedOrgId = membership ? membership.organizationId : null;
                }
              }
              const now = new Date();
              const existing = await db
                .select()
                .from(worklogs)
                .where(
                  and(
                    eq(worklogs.userId, user.id),
                    eq(worklogs.projectId, targetProj.id),
                    eq(worklogs.date, params.date),
                  ),
                )
                .limit(1);

              const prev = existing[0];
              const hashChanged = !prev || prev.contentHash !== contentHash;
              let savedRow: typeof worklogs.$inferSelect;

              if (prev) {
                const updated = await db
                  .update(worklogs)
                  .set({
                    contentJson: payload.contentJson,
                    contentMarkdown: payload.contentMarkdown,
                    contentText: payload.contentText,
                    contentHash,
                    wordCount,
                    hoursLogged: payload.hoursLogged ?? prev.hoursLogged,
                    mood: payload.mood ?? prev.mood,
                    leaveDuration: payload.leaveDuration ?? prev.leaveDuration,
                    leaveKind: payload.leaveKind ?? prev.leaveKind,
                    privateNextNote: payload.privateNextNote ?? prev.privateNextNote,
                    organizationId:
                      verifiedOrgId !== undefined ? verifiedOrgId : prev.organizationId,
                    updatedAt: now,
                  })
                  .where(eq(worklogs.id, prev.id))
                  .returning();
                const row = updated[0];
                if (!row) throw new Error("Failed to update worklog row");
                savedRow = row;
              } else {
                const inserted = await db
                  .insert(worklogs)
                  .values({
                    userId: user.id,
                    organizationId:
                      verifiedOrgId !== undefined
                        ? verifiedOrgId
                        : (user.activeOrganizationId ?? null),
                    projectId: targetProj.id,
                    date: params.date,
                    contentJson: payload.contentJson,
                    contentMarkdown: payload.contentMarkdown,
                    contentText: payload.contentText,
                    contentHash,
                    wordCount,
                    hoursLogged: hours,
                    mood: payload.mood ?? "good",
                    leaveDuration: payload.leaveDuration ?? "none",
                    leaveKind: payload.leaveKind ?? "casual",
                    privateNextNote: payload.privateNextNote ?? "",
                    createdAt: now,
                    updatedAt: now,
                  })
                  .returning();
                const row = inserted[0];
                if (!row) throw new Error("Failed to insert worklog row");
                savedRow = row;
              }

              if (payload.clearCarryOver) {
                await clearPriorCarryOverNotes(db, user.id, targetProj.id, params.date);
              }

              const [linkedTasks, carryOverFromYesterday] = await Promise.all([
                fetchLinkedTasks(db, savedRow.id),
                fetchCarryOverNote(db, user.id, targetProj.id, params.date),
              ]);

              return {
                shouldIndex: hashChanged,
                projectId: targetProj.id,
                entry: {
                  id: savedRow.id,
                  userId: savedRow.userId,
                  organizationId: savedRow.organizationId,
                  projectId: targetProj.id,
                  projectName: targetProj.name,
                  projectColor: targetProj.color,
                  date: savedRow.date,
                  contentJson: savedRow.contentJson,
                  contentMarkdown: savedRow.contentMarkdown,
                  contentText: savedRow.contentText,
                  contentHash: savedRow.contentHash,
                  wordCount: savedRow.wordCount,
                  hoursLogged: savedRow.hoursLogged,
                  mood: savedRow.mood,
                  leaveDuration: savedRow.leaveDuration,
                  leaveKind: savedRow.leaveKind,
                  privateNextNote: savedRow.privateNextNote,
                  carryOverFromYesterday,
                  linkedTasks,
                  updatedAt: savedRow.updatedAt.toISOString(),
                },
              };
            },
          )
          .pipe(Effect.mapError(toInternalError));

        yield* Effect.tryPromise({
          try: () => invalidateStatsCache(user.id, monthOfDate(params.date), projectId),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));

        if (shouldIndex) {
          yield* Effect.tryPromise({
            try: () =>
              appEnv.env.INGEST_QUEUE.send({
                kind: "index_worklog",
                worklogId: entry.id,
                userId: user.id,
                date: entry.date,
                contentHash: entry.contentHash,
              }),
            catch: () => undefined,
          }).pipe(Effect.orElseSucceed(() => undefined));
        }

        return entry;
      }),
    });
  }),
);
