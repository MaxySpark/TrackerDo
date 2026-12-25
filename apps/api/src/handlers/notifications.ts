import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  NotFoundError,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import { DbService, devinSessions, notifications } from "@trackerdo/db";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import {
  extractDevinSessionIdFromMetadata,
  normalizeNotificationActionUrl,
  serializeNotification,
} from "../integration-helpers.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

export const NotificationHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "notifications",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;

    return handlers.handleAll({
      list: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const unreadOnly = query.unreadOnly === "true" || query.unreadOnly === "1";
        const parsedLimit = query.limit ? Number.parseInt(query.limit, 10) : 50;
        const limit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(1, parsedLimit)) : 50;

        return yield* dbService
          .use(async (db) => {
            const conditions = [eq(notifications.userId, user.id)];
            if (unreadOnly) {
              conditions.push(eq(notifications.isRead, false));
            }
            const [rows, unreadRows] = await Promise.all([
              db
                .select()
                .from(notifications)
                .where(and(...conditions))
                .orderBy(desc(notifications.createdAt))
                .limit(limit),
              db
                .select({ id: notifications.id })
                .from(notifications)
                .where(and(eq(notifications.userId, user.id), eq(notifications.isRead, false))),
            ]);

            const missingDevinSessionIds = Array.from(
              new Set(
                rows
                  .filter((r) => r.kind === "devin" && !r.relatedTaskId)
                  .map((r) => extractDevinSessionIdFromMetadata(r.metadataJson))
                  .filter((id): id is string => Boolean(id)),
              ),
            );

            const taskIdByDevinSession = new Map<string, string>();
            if (missingDevinSessionIds.length > 0) {
              const matchedSessions = await db
                .select({
                  devinSessionId: devinSessions.devinSessionId,
                  taskId: devinSessions.taskId,
                })
                .from(devinSessions)
                .where(
                  and(
                    eq(devinSessions.userId, user.id),
                    inArray(devinSessions.devinSessionId, missingDevinSessionIds),
                  ),
                );
              for (const s of matchedSessions) {
                if (s.taskId) {
                  taskIdByDevinSession.set(s.devinSessionId, s.taskId);
                }
              }
            }

            return {
              items: rows.map((row) => {
                if (row.kind === "devin" && !row.relatedTaskId) {
                  const devinSessionId = extractDevinSessionIdFromMetadata(row.metadataJson);
                  const resolvedTaskId = devinSessionId
                    ? (taskIdByDevinSession.get(devinSessionId) ?? null)
                    : null;
                  if (resolvedTaskId) {
                    return serializeNotification({ ...row, relatedTaskId: resolvedTaskId });
                  }
                }
                return serializeNotification(row);
              }),
              unreadCount: unreadRows.length,
            };
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      create: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const title = payload.title.trim();
        const body = payload.body.trim();
        if (!title || !body) {
          return yield* new BadRequestError({
            message: "Notification title and body are required.",
          });
        }

        return yield* dbService
          .use(async (db) => {
            const kind = payload.kind ?? "reminder";
            const [created] = await db
              .insert(notifications)
              .values({
                userId: user.id,
                kind,
                title: title.slice(0, 180),
                body: body.slice(0, 4000),
                actionUrl: normalizeNotificationActionUrl({
                  actionUrl: payload.actionUrl,
                  relatedTaskId: payload.relatedTaskId,
                  kind,
                }),
                relatedTaskId: payload.relatedTaskId ?? null,
                metadataJson: null,
                isRead: false,
                readAt: null,
                createdAt: new Date(),
              })
              .returning();
            if (!created) throw new Error("Failed to create notification");
            return serializeNotification(created);
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      markRead: Effect.fn(function* ({ params, payload }) {
        const user = yield* CurrentUser;
        const isRead = payload.isRead ?? true;

        const updated = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .update(notifications)
              .set({
                isRead,
                readAt: isRead ? new Date() : null,
              })
              .where(and(eq(notifications.id, params.id), eq(notifications.userId, user.id)))
              .returning();
            return row ? serializeNotification(row) : null;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!updated) {
          return yield* new NotFoundError({ message: `Notification ${params.id} not found` });
        }
        return updated;
      }),

      markAllRead: Effect.fn(function* () {
        const user = yield* CurrentUser;
        return yield* dbService
          .use(async (db) => {
            const updatedRows = await db
              .update(notifications)
              .set({ isRead: true, readAt: new Date() })
              .where(and(eq(notifications.userId, user.id), eq(notifications.isRead, false)))
              .returning({ id: notifications.id });
            return { ok: true, updated: updatedRows.length };
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      remove: Effect.fn(function* ({ params }) {
        const user = yield* CurrentUser;
        const deleted = yield* dbService
          .use(async (db) => {
            const rows = await db
              .delete(notifications)
              .where(and(eq(notifications.id, params.id), eq(notifications.userId, user.id)))
              .returning({ id: notifications.id });
            return rows.length > 0;
          })
          .pipe(Effect.mapError(toInternalError));

        if (!deleted) {
          return yield* new NotFoundError({ message: `Notification ${params.id} not found` });
        }
        return { ok: true };
      }),
    });
  }),
);
