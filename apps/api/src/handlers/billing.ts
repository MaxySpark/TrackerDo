import { errors } from "@polar-sh/sdk/2026-10";
import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import { billingAccounts, DbService } from "@trackerdo/db";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AppEnv } from "../env.js";
import {
  createPolarCheckoutSession,
  createPolarPortalSession,
  getUserBillingStatus,
  isPolarConfigured,
  resolveProductIds,
  syncUserBillingFromPolar,
} from "../polar.js";

const toInternalError = (err: unknown) =>
  new InternalServerError({
    message: err instanceof Error ? err.message : "Polar billing request failed",
  });

export const BillingHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "billing",
  Effect.fn(function* (handlers) {
    const appEnv = yield* AppEnv;
    const dbService = yield* DbService;

    return handlers.handleAll({
      status: Effect.fn(function* () {
        const currentUser = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => getUserBillingStatus(appEnv.env, currentUser.id),
          catch: toInternalError,
        });
      }),

      checkout: Effect.fn(function* ({ payload }) {
        const currentUser = yield* CurrentUser;
        if (!isPolarConfigured(appEnv.env)) {
          return yield* new BadRequestError({
            message: "Polar billing is not configured on this server yet.",
          });
        }

        const requested = payload.productId?.trim()
          ? [payload.productId.trim()]
          : [payload.plan ?? "monthly"];
        const productIds = resolveProductIds(appEnv.env, requested);
        if (productIds.length === 0) {
          return yield* new BadRequestError({
            message: "No Polar product ID is configured for the selected plan.",
          });
        }

        const result = yield* Effect.tryPromise({
          try: () =>
            createPolarCheckoutSession(appEnv.env, {
              products: productIds,
              user: {
                id: currentUser.id,
                email: currentUser.email,
                name: currentUser.name,
              },
              theme: payload.theme,
            }),
          catch: toInternalError,
        });

        return {
          url: result.url,
          checkoutId: result.checkoutId,
        };
      }),

      portal: Effect.fn(function* () {
        const currentUser = yield* CurrentUser;
        if (!isPolarConfigured(appEnv.env)) {
          return yield* new BadRequestError({
            message: "Polar billing is not configured on this server yet.",
          });
        }

        const acct = yield* dbService
          .use(async (db) => {
            const [row] = await db
              .select({ polarCustomerId: billingAccounts.polarCustomerId })
              .from(billingAccounts)
              .where(eq(billingAccounts.userId, currentUser.id))
              .limit(1);
            return row ?? null;
          })
          .pipe(Effect.mapError(toInternalError));

        const result = yield* Effect.tryPromise({
          try: () =>
            createPolarPortalSession(appEnv.env, {
              userId: currentUser.id,
              polarCustomerId: acct?.polarCustomerId ?? null,
            }),
          catch: (err) => {
            if (err instanceof errors.ResourceNotFound) {
              return new BadRequestError({
                message:
                  "No Polar subscription exists for your account yet. Start a Pro plan first.",
              });
            }
            return toInternalError(err);
          },
        });

        return {
          url: result.url,
          checkoutId: null,
        };
      }),

      sync: Effect.fn(function* ({ payload }) {
        const currentUser = yield* CurrentUser;
        return yield* Effect.tryPromise({
          try: () => syncUserBillingFromPolar(appEnv.env, currentUser.id, payload.checkoutId),
          catch: toInternalError,
        });
      }),
    });
  }),
);
