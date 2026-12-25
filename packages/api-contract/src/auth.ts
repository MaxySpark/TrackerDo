import { Context, Schema } from "effect";
import { HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";
import { UnauthorizedError } from "./errors.js";

export const AuthUser = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
  image: Schema.NullOr(Schema.String),
  activeOrganizationId: Schema.NullOr(Schema.String),
  role: Schema.Literals(["member", "manager", "admin"]),
  timezone: Schema.String,
  timezoneAutoDetect: Schema.Boolean,
  workdayRolloverHour: Schema.Number,
});
export type AuthUser = typeof AuthUser.Type;

export class CurrentUser extends Context.Service<CurrentUser, AuthUser>()(
  "@trackerdo/api-contract/CurrentUser",
) {}

export class SessionAuth extends HttpApiMiddleware.Service<
  SessionAuth,
  {
    provides: CurrentUser;
    requires: never;
  }
>()("@trackerdo/api-contract/SessionAuth", {
  requiredForClient: false,
  security: {
    cookie: HttpApiSecurity.apiKey({ in: "cookie", key: "better-auth.session_token" }),
  },
  error: UnauthorizedError,
}) {}
