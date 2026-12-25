import {
  BadRequestError,
  type CalendarDaySummary,
  CurrentUser,
  InternalServerError,
  type Mood,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import { DbService, projects, worklogs } from "@trackerdo/db";
import { and, eq, gte, lte } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { invalidateStatsCache } from "../cache.js";
import { AppEnv } from "../env.js";
import { ensureUserDefaultProject } from "../project-helpers.js";
import {
  isValidDateIso,
  isValidMonthIso,
  makeExcerpt,
  monthBounds,
  monthOfDate,
} from "../utils.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

function normalizeProjectId(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed === "all" || trimmed === "inbox") return null;
  return trimmed;
}

const LEAVE_SEVERITY: Record<"none" | "half" | "full", number> = {
  none: 0,
  half: 1,
  full: 2,
};

export const CalendarHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "calendar",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      month: Effect.fn(function* ({ params, query }) {
        const user = yield* CurrentUser;
        if (!isValidMonthIso(params.month)) {
          return yield* new BadRequestError({
            message: `Invalid month "${params.month}". Expected YYYY-MM.`,
          });
        }

        const scopedProjectId = normalizeProjectId(query.projectId);
        const { start, end } = monthBounds(params.month);
        return yield* dbService
          .use(async (db): Promise<CalendarDaySummary[]> => {
            const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const userProjects = await db
              .select({ id: projects.id, color: projects.color })
              .from(projects)
              .where(eq(projects.userId, user.id));
            const colorMap = new Map(userProjects.map((p) => [p.id, p.color]));

            const conditions = [
              eq(worklogs.userId, user.id),
              gte(worklogs.date, start),
              lte(worklogs.date, end),
            ];
            if (scopedProjectId) {
              conditions.push(eq(worklogs.projectId, scopedProjectId));
            }
            const rows = await db
              .select()
              .from(worklogs)
              .where(and(...conditions))
              .orderBy(worklogs.date);

            const byDate = new Map<
              string,
              {
                hasEntry: boolean;
                hoursLogged: number;
                mood: Mood | null;
                leaveDuration: "none" | "half" | "full";
                leaveKind: "casual" | "sick" | "comp";
                excerpts: string[];
                projectColors: Set<string>;
              }
            >();

            for (const row of rows) {
              const cur = byDate.get(row.date) ?? {
                hasEntry: false,
                hoursLogged: 0,
                mood: null,
                leaveDuration: "none",
                leaveKind: "casual",
                excerpts: [],
                projectColors: new Set<string>(),
              };
              const rowHasEntry = row.wordCount > 0 || row.hoursLogged > 0;
              if (rowHasEntry) {
                cur.hasEntry = true;
                if (!cur.mood) cur.mood = row.mood;
                const projColor =
                  colorMap.get(row.projectId ?? defaultProj.id) ?? defaultProj.color;
                cur.projectColors.add(projColor);
              }
              cur.hoursLogged += row.hoursLogged;
              if (LEAVE_SEVERITY[row.leaveDuration] > LEAVE_SEVERITY[cur.leaveDuration]) {
                cur.leaveDuration = row.leaveDuration;
                cur.leaveKind = row.leaveKind;
              }
              const ex = makeExcerpt(row.contentText || row.contentMarkdown, 80);
              if (ex) cur.excerpts.push(ex);
              byDate.set(row.date, cur);
            }

            return Array.from(byDate.entries())
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([date, agg]) => ({
                date,
                hasEntry: agg.hasEntry,
                hoursLogged: Math.round(agg.hoursLogged * 100) / 100,
                mood: agg.mood,
                leaveDuration: agg.leaveDuration,
                leaveKind: agg.leaveKind,
                excerpt: agg.excerpts.join(" · ").slice(0, 120),
                projectColors: Array.from(agg.projectColors),
              }));
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      setLeave: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        if (!isValidDateIso(params.date)) {
          return yield* new BadRequestError({
            message: `Invalid date "${params.date}". Expected YYYY-MM-DD.`,
          });
        }

        const { summary, projectId } = yield* dbService
          .use(async (db): Promise<{ summary: CalendarDaySummary; projectId: string }> => {
            const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
            const scoped = normalizeProjectId(payload.projectId);
            const targetProjectId = scoped ?? defaultProj.id;
            const now = new Date();
            const existing = await db
              .select()
              .from(worklogs)
              .where(
                and(
                  eq(worklogs.userId, user.id),
                  eq(worklogs.projectId, targetProjectId),
                  eq(worklogs.date, params.date),
                ),
              )
              .limit(1);

            const prev = existing[0];
            let savedRow: typeof worklogs.$inferSelect;

            if (prev) {
              const updated = await db
                .update(worklogs)
                .set({
                  leaveDuration: payload.leaveDuration,
                  leaveKind: payload.leaveKind,
                  updatedAt: now,
                })
                .where(eq(worklogs.id, prev.id))
                .returning();
              const row = updated[0];
              if (!row) throw new Error("Failed to update leave");
              savedRow = row;
            } else {
              const inserted = await db
                .insert(worklogs)
                .values({
                  userId: user.id,
                  organizationId: user.activeOrganizationId ?? null,
                  projectId: targetProjectId,
                  date: params.date,
                  leaveDuration: payload.leaveDuration,
                  leaveKind: payload.leaveKind,
                  createdAt: now,
                  updatedAt: now,
                })
                .returning();
              const row = inserted[0];
              if (!row) throw new Error("Failed to create leave entry");
              savedRow = row;
            }

            return {
              projectId: targetProjectId,
              summary: {
                date: savedRow.date,
                hasEntry: savedRow.wordCount > 0 || savedRow.hoursLogged > 0,
                hoursLogged: savedRow.hoursLogged,
                mood: savedRow.wordCount > 0 || savedRow.hoursLogged > 0 ? savedRow.mood : null,
                leaveDuration: savedRow.leaveDuration,
                leaveKind: savedRow.leaveKind,
                excerpt: makeExcerpt(savedRow.contentText || savedRow.contentMarkdown, 100),
                projectColors: [defaultProj.color],
              },
            };
          })
          .pipe(Effect.mapError(toInternalError));

        yield* Effect.tryPromise({
          try: () => invalidateStatsCache(user.id, monthOfDate(params.date), projectId),
          catch: () => undefined,
        }).pipe(Effect.orElseSucceed(() => undefined));

        return summary;
      }),
    });
  }),
);
