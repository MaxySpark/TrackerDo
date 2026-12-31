import {
  BadRequestError,
  CurrentUser,
  ForbiddenError,
  InternalServerError,
  NotFoundError,
  type SurveyItem,
  type TeamRole,
  type TeamWorkspaceInfo,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import {
  DbService,
  managerNotes,
  member,
  organization,
  surveys,
  surveyVotes,
  teamFeedItems,
  user as userTable,
} from "@trackerdo/db";
import { and, desc, eq } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

function normalizeTeamRole(raw: string | null | undefined): TeamRole {
  if (raw === "owner" || raw === "admin" || raw === "manager") {
    return raw;
  }
  return "member";
}

function isManagerRole(role: TeamRole): boolean {
  return role === "owner" || role === "admin" || role === "manager";
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "team";
}

async function resolveUserOrgContext(
  db: DbService["Service"]["db"],
  currentUser: { id: string; activeOrganizationId: string | null; role: string },
): Promise<{
  org: { id: string; name: string; slug: string } | null;
  role: TeamRole;
}> {
  if (currentUser.activeOrganizationId) {
    const [row] = await db
      .select({
        orgId: organization.id,
        orgName: organization.name,
        orgSlug: organization.slug,
        memberRole: member.role,
      })
      .from(member)
      .innerJoin(organization, eq(member.organizationId, organization.id))
      .where(
        and(
          eq(member.userId, currentUser.id),
          eq(member.organizationId, currentUser.activeOrganizationId),
        ),
      )
      .limit(1);

    if (row) {
      return {
        org: { id: row.orgId, name: row.orgName, slug: row.orgSlug },
        role: normalizeTeamRole(row.memberRole),
      };
    }
  }

  const [fallback] = await db
    .select({
      orgId: organization.id,
      orgName: organization.name,
      orgSlug: organization.slug,
      memberRole: member.role,
    })
    .from(member)
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(eq(member.userId, currentUser.id))
    .orderBy(desc(member.createdAt))
    .limit(1);

  if (fallback) {
    return {
      org: { id: fallback.orgId, name: fallback.orgName, slug: fallback.orgSlug },
      role: normalizeTeamRole(fallback.memberRole),
    };
  }

  return {
    org: null,
    role: normalizeTeamRole(currentUser.role),
  };
}

async function buildSurveyItem(
  db: DbService["Service"]["db"],
  surveyRow: typeof surveys.$inferSelect,
  currentUserId: string,
): Promise<SurveyItem> {
  let rawOptions: Array<{ id: string; label: string }> = [];
  try {
    const parsed = JSON.parse(surveyRow.optionsJson) as unknown;
    if (Array.isArray(parsed)) {
      rawOptions = parsed.map((opt, idx) => {
        if (typeof opt === "string") {
          return { id: `opt-${idx + 1}`, label: opt };
        }
        const obj = opt as { id?: string; label?: string };
        return {
          id: obj.id ?? `opt-${idx + 1}`,
          label: obj.label ?? `Option ${idx + 1}`,
        };
      });
    }
  } catch {
    rawOptions = [];
  }

  const votes = await db.select().from(surveyVotes).where(eq(surveyVotes.surveyId, surveyRow.id));

  const counts = new Map<string, number>();
  let userVotedOptionId: string | null = null;
  for (const vote of votes) {
    counts.set(vote.optionId, (counts.get(vote.optionId) ?? 0) + 1);
    if (vote.userId === currentUserId) {
      userVotedOptionId = vote.optionId;
    }
  }

  return {
    id: surveyRow.id,
    question: surveyRow.question,
    options: rawOptions.map((opt) => ({
      id: opt.id,
      label: opt.label,
      votes: counts.get(opt.id) ?? 0,
    })),
    userVotedOptionId,
  };
}

async function buildWorkspaceInfo(
  db: DbService["Service"]["db"],
  currentUser: { id: string; activeOrganizationId: string | null; role: string },
): Promise<TeamWorkspaceInfo> {
  const ctx = await resolveUserOrgContext(db, currentUser);
  if (!ctx.org) {
    return {
      organization: null,
      role: ctx.role,
      members: [],
    };
  }

  const memberRows = await db
    .select({
      userId: userTable.id,
      name: userTable.name,
      email: userTable.email,
      role: member.role,
    })
    .from(member)
    .innerJoin(userTable, eq(member.userId, userTable.id))
    .where(eq(member.organizationId, ctx.org.id))
    .orderBy(member.createdAt);

  return {
    organization: ctx.org,
    role: ctx.role,
    members: memberRows.map((row) => ({
      userId: row.userId,
      name: row.name,
      email: row.email,
      role: normalizeTeamRole(row.role),
    })),
  };
}

export const TeamHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "team",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;

    return handlers.handleAll({
      workspace: Effect.fn(function* () {
        const currentUser = yield* CurrentUser;
        return yield* dbService
          .use((db) => buildWorkspaceInfo(db, currentUser))
          .pipe(Effect.mapError(toInternalError));
      }),

      createWorkspace: Effect.fn(function* ({ payload }) {
        const currentUser = yield* CurrentUser;
        const name = payload.name.trim();
        if (name.length < 2) {
          return yield* new BadRequestError({
            message: "Workspace name must be at least 2 characters.",
          });
        }

        const baseSlug = slugify(payload.slug?.trim() || name);

        return yield* dbService
          .use(async (db) => {
            const existingSlug = await db
              .select({ id: organization.id })
              .from(organization)
              .where(eq(organization.slug, baseSlug))
              .limit(1);

            const slug =
              existingSlug.length > 0 ? `${baseSlug}-${crypto.randomUUID().slice(0, 6)}` : baseSlug;

            const orgId = crypto.randomUUID();
            const now = new Date();

            await db.insert(organization).values({
              id: orgId,
              name,
              slug,
              createdAt: now,
            });

            await db.insert(member).values({
              id: crypto.randomUUID(),
              organizationId: orgId,
              userId: currentUser.id,
              role: "owner",
              createdAt: now,
            });

            // Seed a default weekly pulse survey so the workspace is immediately useful
            await db.insert(surveys).values({
              organizationId: orgId,
              question: "How is your sprint energy & workload balance today?",
              optionsJson: JSON.stringify([
                { id: "energized", label: "Energized & ahead" },
                { id: "steady", label: "Steady & on track" },
                { id: "stretched", label: "Stretched / need support" },
              ]),
              isActive: true,
              createdAt: now,
            });

            return buildWorkspaceInfo(db, {
              ...currentUser,
              activeOrganizationId: orgId,
            });
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      addMember: Effect.fn(function* ({ payload }) {
        const currentUser = yield* CurrentUser;
        const email = payload.email.trim().toLowerCase();
        if (!email.includes("@")) {
          return yield* new BadRequestError({ message: "Valid member email is required." });
        }

        const outcome = yield* dbService
          .use(async (db) => {
            const ctx = await resolveUserOrgContext(db, currentUser);
            if (!ctx.org) {
              return { kind: "no_org" as const };
            }
            if (!isManagerRole(ctx.role)) {
              return { kind: "forbidden" as const };
            }
            if (payload.role === "admin" && ctx.role === "manager") {
              return { kind: "forbidden" as const };
            }

            const [target] = await db
              .select()
              .from(userTable)
              .where(eq(userTable.email, email))
              .limit(1);

            if (!target) {
              return { kind: "not_found" as const };
            }

            const [existing] = await db
              .select()
              .from(member)
              .where(and(eq(member.organizationId, ctx.org.id), eq(member.userId, target.id)))
              .limit(1);

            if (existing) {
              if (existing.role === "owner" && ctx.role !== "owner") {
                return { kind: "forbidden" as const };
              }
              await db.update(member).set({ role: payload.role }).where(eq(member.id, existing.id));
            } else {
              await db.insert(member).values({
                id: crypto.randomUUID(),
                organizationId: ctx.org.id,
                userId: target.id,
                role: payload.role,
                createdAt: new Date(),
              });
            }

            return {
              kind: "ok" as const,
              value: {
                userId: target.id,
                name: target.name,
                email: target.email,
                role: normalizeTeamRole(payload.role),
              },
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (outcome.kind === "no_org") {
          return yield* new BadRequestError({ message: "Create a team workspace first." });
        }
        if (outcome.kind === "forbidden") {
          return yield* new ForbiddenError({
            message: "Manager, admin, or owner role required to manage members.",
          });
        }
        if (outcome.kind === "not_found") {
          return yield* new NotFoundError({
            message: `No registered TrackerDo user found for ${email}`,
          });
        }
        return outcome.value;
      }),

      feed: Effect.fn(function* () {
        const currentUser = yield* CurrentUser;
        return yield* dbService
          .use(async (db) => {
            const ctx = await resolveUserOrgContext(db, currentUser);
            if (!ctx.org) return [];

            const rows = await db
              .select({
                id: teamFeedItems.id,
                userName: userTable.name,
                source: teamFeedItems.source,
                summary: teamFeedItems.summary,
                hoursLogged: teamFeedItems.hoursLogged,
                mood: teamFeedItems.mood,
                createdAt: teamFeedItems.createdAt,
              })
              .from(teamFeedItems)
              .innerJoin(userTable, eq(teamFeedItems.userId, userTable.id))
              .where(eq(teamFeedItems.organizationId, ctx.org.id))
              .orderBy(desc(teamFeedItems.createdAt))
              .limit(50);

            return rows.map((row) => ({
              id: row.id,
              userName: row.userName,
              source: row.source,
              summary: row.summary,
              hoursLogged: row.hoursLogged,
              mood: row.mood,
              createdAt: row.createdAt.toISOString(),
            }));
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      postFeed: Effect.fn(function* ({ payload }) {
        const currentUser = yield* CurrentUser;
        const summary = payload.summary.trim();
        if (!summary) {
          return yield* new BadRequestError({ message: "Summary text is required." });
        }

        const outcome = yield* dbService
          .use(async (db) => {
            const ctx = await resolveUserOrgContext(db, currentUser);
            if (!ctx.org) return { kind: "no_org" as const };

            const now = new Date();
            const [inserted] = await db
              .insert(teamFeedItems)
              .values({
                organizationId: ctx.org.id,
                userId: currentUser.id,
                source: "web",
                summary,
                hoursLogged: payload.hoursLogged ?? 0,
                mood: payload.mood ?? "good",
                createdAt: now,
              })
              .returning();

            if (!inserted) throw new Error("Failed to insert team feed item");

            return {
              kind: "ok" as const,
              value: {
                id: inserted.id,
                userName: currentUser.name,
                source: inserted.source,
                summary: inserted.summary,
                hoursLogged: inserted.hoursLogged,
                mood: inserted.mood,
                createdAt: inserted.createdAt.toISOString(),
              },
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (outcome.kind === "no_org") {
          return yield* new BadRequestError({
            message: "Create or join a team workspace before sharing updates.",
          });
        }
        return outcome.value;
      }),

      surveys: Effect.fn(function* () {
        const currentUser = yield* CurrentUser;
        return yield* dbService
          .use(async (db) => {
            const ctx = await resolveUserOrgContext(db, currentUser);
            if (!ctx.org) return [];

            const rows = await db
              .select()
              .from(surveys)
              .where(and(eq(surveys.organizationId, ctx.org.id), eq(surveys.isActive, true)))
              .orderBy(desc(surveys.createdAt))
              .limit(20);

            const items: SurveyItem[] = [];
            for (const row of rows) {
              items.push(await buildSurveyItem(db, row, currentUser.id));
            }
            return items;
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      createSurvey: Effect.fn(function* ({ payload }) {
        const currentUser = yield* CurrentUser;
        const question = payload.question.trim();
        const cleanedOptions = payload.options.map((o) => o.trim()).filter(Boolean);
        if (!question || cleanedOptions.length < 2) {
          return yield* new BadRequestError({
            message: "Survey requires a question and at least 2 options.",
          });
        }

        const outcome = yield* dbService
          .use(async (db) => {
            const ctx = await resolveUserOrgContext(db, currentUser);
            if (!ctx.org) return { kind: "no_org" as const };

            const optionObjects = cleanedOptions.slice(0, 6).map((label, idx) => ({
              id: `opt-${idx + 1}`,
              label,
            }));

            const [inserted] = await db
              .insert(surveys)
              .values({
                organizationId: ctx.org.id,
                question,
                optionsJson: JSON.stringify(optionObjects),
                isActive: true,
                createdAt: new Date(),
              })
              .returning();

            if (!inserted) throw new Error("Failed to create pulse survey");
            return {
              kind: "ok" as const,
              value: await buildSurveyItem(db, inserted, currentUser.id),
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (outcome.kind === "no_org") {
          return yield* new BadRequestError({
            message: "Create or join a team workspace before creating a pulse survey.",
          });
        }
        return outcome.value;
      }),

      voteSurvey: Effect.fn(function* ({ params, payload }) {
        const currentUser = yield* CurrentUser;
        const outcome = yield* dbService
          .use(async (db) => {
            const ctx = await resolveUserOrgContext(db, currentUser);
            if (!ctx.org) return { kind: "forbidden" as const };

            const [surveyRow] = await db
              .select()
              .from(surveys)
              .where(and(eq(surveys.id, params.id), eq(surveys.organizationId, ctx.org.id)))
              .limit(1);

            if (!surveyRow) return { kind: "not_found" as const };

            await db
              .insert(surveyVotes)
              .values({
                surveyId: surveyRow.id,
                userId: currentUser.id,
                optionId: payload.optionId,
                votedAt: new Date(),
              })
              .onConflictDoUpdate({
                target: [surveyVotes.surveyId, surveyVotes.userId],
                set: {
                  optionId: payload.optionId,
                  votedAt: new Date(),
                },
              });

            return {
              kind: "ok" as const,
              value: await buildSurveyItem(db, surveyRow, currentUser.id),
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (outcome.kind === "forbidden") {
          return yield* new ForbiddenError({ message: "Team workspace membership required." });
        }
        if (outcome.kind === "not_found") {
          return yield* new NotFoundError({ message: `Survey ${params.id} not found` });
        }
        return outcome.value;
      }),

      listManagerNotes: Effect.fn(function* () {
        const currentUser = yield* CurrentUser;
        const outcome = yield* dbService
          .use(async (db) => {
            const ctx = await resolveUserOrgContext(db, currentUser);
            if (!isManagerRole(ctx.role)) {
              return { kind: "forbidden" as const };
            }
            if (!ctx.org) {
              return { kind: "ok" as const, value: [] };
            }

            const rows = await db
              .select({
                id: managerNotes.id,
                subjectUserId: managerNotes.subjectUserId,
                subjectUserName: userTable.name,
                note: managerNotes.note,
                worklogDate: managerNotes.worklogDate,
                createdAt: managerNotes.createdAt,
              })
              .from(managerNotes)
              .innerJoin(userTable, eq(managerNotes.subjectUserId, userTable.id))
              .where(eq(managerNotes.organizationId, ctx.org.id))
              .orderBy(desc(managerNotes.createdAt))
              .limit(50);

            return {
              kind: "ok" as const,
              value: rows.map((row) => ({
                id: row.id,
                subjectUserId: row.subjectUserId,
                subjectUserName: row.subjectUserName,
                note: row.note,
                worklogDate: row.worklogDate,
                createdAt: row.createdAt.toISOString(),
              })),
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (outcome.kind === "forbidden") {
          return yield* new ForbiddenError({
            message: "Manager, admin, or owner role required to view private evaluation notes.",
          });
        }
        return outcome.value;
      }),

      createManagerNote: Effect.fn(function* ({ payload }) {
        const currentUser = yield* CurrentUser;
        const noteText = payload.note.trim();
        if (!noteText) {
          return yield* new BadRequestError({ message: "Evaluation note text is required." });
        }

        const outcome = yield* dbService
          .use(async (db) => {
            const ctx = await resolveUserOrgContext(db, currentUser);
            if (!isManagerRole(ctx.role)) {
              return { kind: "forbidden" as const };
            }
            if (!ctx.org) {
              return { kind: "no_org" as const };
            }

            const [subject] = await db
              .select({
                id: userTable.id,
                name: userTable.name,
              })
              .from(member)
              .innerJoin(userTable, eq(member.userId, userTable.id))
              .where(
                and(
                  eq(member.organizationId, ctx.org.id),
                  eq(member.userId, payload.subjectUserId),
                ),
              )
              .limit(1);

            if (!subject) {
              return { kind: "bad_subject" as const };
            }

            const now = new Date();
            const [inserted] = await db
              .insert(managerNotes)
              .values({
                organizationId: ctx.org.id,
                authorUserId: currentUser.id,
                subjectUserId: subject.id,
                worklogDate: payload.worklogDate ?? null,
                note: noteText,
                createdAt: now,
                updatedAt: now,
              })
              .returning();

            if (!inserted) throw new Error("Failed to insert manager evaluation note");

            return {
              kind: "ok" as const,
              value: {
                id: inserted.id,
                subjectUserId: inserted.subjectUserId,
                subjectUserName: subject.name,
                note: inserted.note,
                worklogDate: inserted.worklogDate,
                createdAt: inserted.createdAt.toISOString(),
              },
            };
          })
          .pipe(Effect.mapError(toInternalError));

        if (outcome.kind === "forbidden") {
          return yield* new ForbiddenError({
            message: "Manager, admin, or owner role required to create private evaluation notes.",
          });
        }
        if (outcome.kind === "no_org") {
          return yield* new BadRequestError({ message: "Active team workspace required." });
        }
        if (outcome.kind === "bad_subject") {
          return yield* new BadRequestError({ message: "Subject user not found." });
        }
        return outcome.value;
      }),
    });
  }),
);
