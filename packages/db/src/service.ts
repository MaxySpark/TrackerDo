import { type DrizzleD1Database, drizzle } from "drizzle-orm/d1";
import { Context, Effect, Layer, Schema } from "effect";
import * as schema from "./schema/index.js";

export type TrackerDoDb = DrizzleD1Database<typeof schema>;

export class DbError extends Schema.TaggedError<DbError>()("DbError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class DbService extends Context.Service<
  DbService,
  {
    readonly db: TrackerDoDb;
    readonly raw: D1Database;
    readonly use: <A>(fn: (db: TrackerDoDb) => Promise<A>) => Effect.Effect<A, DbError>;
  }
>()("@trackerdo/db/DbService") {
  static readonly fromD1 = (d1: D1Database) =>
    Layer.succeed(
      DbService,
      (() => {
        const db = drizzle(d1, { schema });
        return DbService.of({
          db,
          raw: d1,
          use: <A>(fn: (client: TrackerDoDb) => Promise<A>) =>
            Effect.tryPromise({
              try: () => fn(db),
              catch: (cause) =>
                new DbError({
                  message: cause instanceof Error ? cause.message : "Database operation failed",
                  cause,
                }),
            }),
        });
      })(),
    );
}
