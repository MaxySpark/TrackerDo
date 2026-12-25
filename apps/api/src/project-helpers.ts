import type {
  CommunicationProfile,
  IntegrationProvider,
  ProjectBindingRole,
  ProjectColumnLabels,
  ProjectCommsConfig,
  ProjectDevinConfig,
  ProjectFilterConfig,
  ProjectHoursBreakdownItem,
  ProjectIntegrationBinding,
  ProjectSummary,
} from "@trackerdo/api-contract";
import * as schema from "@trackerdo/db";
import {
  agentSchedules,
  approvalRequests,
  backgroundJobs,
  devinSessions,
  externalTasks,
  type IntegrationRow,
  integrations,
  type ProjectIntegrationRow,
  type ProjectRow,
  projectIntegrations,
  projects,
  slackAutoUpdates,
  worklogs,
  worklogTaskLinks,
} from "@trackerdo/db";
import { and, asc, desc, eq, isNull, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

const DONE_STATUS_SET = new Set(["done", "closed", "merged", "completed", "resolved", "cancelled"]);
const IN_PROGRESS_SET = new Set([
  "in_progress",
  "in progress",
  "in_review",
  "in review",
  "review",
  "active",
]);

export function parseJsonObject<T extends Record<string, unknown>>(
  raw: string | null | undefined,
  fallback: T,
): T {
  if (!raw?.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as T)
      : fallback;
  } catch {
    return fallback;
  }
}

export function parseStringArrayJson(raw: string | null | undefined): string[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function slugifyProjectName(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return cleaned || "board";
}

export function inferBindingRoleFromProvider(provider: IntegrationProvider): ProjectBindingRole {
  if (provider === "devin" || provider === "t3code") return "devin";
  if (provider === "slack") return "comms";
  return "source";
}

export function parseProjectColumnLabels(raw: string | null | undefined): ProjectColumnLabels {
  const obj = parseJsonObject<Record<string, unknown>>(raw, {});
  return {
    ...(typeof obj.todo === "string" && obj.todo.trim() ? { todo: obj.todo.trim() } : {}),
    ...(typeof obj.in_progress === "string" && obj.in_progress.trim()
      ? { in_progress: obj.in_progress.trim() }
      : {}),
    ...(typeof obj.in_review === "string" && obj.in_review.trim()
      ? { in_review: obj.in_review.trim() }
      : {}),
    ...(typeof obj.done === "string" && obj.done.trim() ? { done: obj.done.trim() } : {}),
  };
}

export function parseProjectFilterConfig(raw: string | null | undefined): ProjectFilterConfig {
  const obj = parseJsonObject<Record<string, unknown>>(raw, {});
  const strArr = (v: unknown): string[] | undefined =>
    Array.isArray(v)
      ? v
          .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          .map((s) => s.trim())
      : undefined;
  const numArr = (v: unknown): number[] | undefined =>
    Array.isArray(v)
      ? v.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0)
      : undefined;

  return {
    ...(strArr(obj.repos) ? { repos: strArr(obj.repos) } : {}),
    ...(strArr(obj.orgs) ? { orgs: strArr(obj.orgs) } : {}),
    ...(strArr(obj.labels) ? { labels: strArr(obj.labels) } : {}),
    ...(strArr(obj.excludeLabels) ? { excludeLabels: strArr(obj.excludeLabels) } : {}),
    ...(typeof obj.customQuery === "string" ? { customQuery: obj.customQuery } : {}),
    ...(typeof obj.includePrs === "boolean" ? { includePrs: obj.includePrs } : {}),
    ...(typeof obj.includeIssues === "boolean" ? { includeIssues: obj.includeIssues } : {}),
    ...(typeof obj.onlyAuthored === "boolean" ? { onlyAuthored: obj.onlyAuthored } : {}),
    ...(typeof obj.days === "number" && Number.isFinite(obj.days) ? { days: obj.days } : {}),
    ...(numArr(obj.boardIds) ? { boardIds: numArr(obj.boardIds) } : {}),
    ...(strArr(obj.boardNames) ? { boardNames: strArr(obj.boardNames) } : {}),
    ...(strArr(obj.projectKeys) ? { projectKeys: strArr(obj.projectKeys) } : {}),
    ...(typeof obj.onlyOpenSprints === "boolean" ? { onlyOpenSprints: obj.onlyOpenSprints } : {}),
    ...(typeof obj.onlyAssignedToMe === "boolean"
      ? { onlyAssignedToMe: obj.onlyAssignedToMe }
      : {}),
    ...(typeof obj.customJql === "string" ? { customJql: obj.customJql } : {}),
    ...(strArr(obj.taskListIds) ? { taskListIds: strArr(obj.taskListIds) } : {}),
    ...(strArr(obj.taskListNames) ? { taskListNames: strArr(obj.taskListNames) } : {}),
    ...(typeof obj.meetingFilter === "string" ? { meetingFilter: obj.meetingFilter } : {}),
    ...(typeof obj.toolName === "string" ? { toolName: obj.toolName } : {}),
    ...(typeof obj.toolArgsJson === "string" ? { toolArgsJson: obj.toolArgsJson } : {}),
    ...(typeof obj.aiBrainEnabled === "boolean" ? { aiBrainEnabled: obj.aiBrainEnabled } : {}),
  };
}

export function parseProjectDevinConfig(raw: string | null | undefined): ProjectDevinConfig {
  const obj = parseJsonObject<Record<string, unknown>>(raw, {});
  const strArr = (v: unknown): string[] | undefined =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      : undefined;
  const defaultRepos = strArr(obj.defaultRepos);
  const defaultMode =
    obj.defaultMode === "normal" || obj.defaultMode === "fast" || obj.defaultMode === "lite"
      ? obj.defaultMode
      : undefined;
  const rawRouteRules =
    obj.botRouteRules && typeof obj.botRouteRules === "object"
      ? (obj.botRouteRules as Record<string, unknown>)
      : null;
  const routeRepos = rawRouteRules ? strArr(rawRouteRules.repos) : undefined;
  const routeTags = rawRouteRules ? strArr(rawRouteRules.tags) : undefined;
  const routeTitlePrefixes = rawRouteRules ? strArr(rawRouteRules.titlePrefixes) : undefined;
  const hasRouteRules =
    (routeRepos && routeRepos.length > 0) ||
    (routeTags && routeTags.length > 0) ||
    (routeTitlePrefixes && routeTitlePrefixes.length > 0);
  const t3RuntimeMode =
    obj.t3RuntimeMode === "approval-required" ||
    obj.t3RuntimeMode === "auto-accept-edits" ||
    obj.t3RuntimeMode === "auto" ||
    obj.t3RuntimeMode === "full-access"
      ? obj.t3RuntimeMode
      : obj.t3RuntimeMode === null
        ? null
        : undefined;
  return {
    ...(defaultRepos ? { defaultRepos } : {}),
    ...(typeof obj.defaultPlaybookId === "string" || obj.defaultPlaybookId === null
      ? { defaultPlaybookId: obj.defaultPlaybookId }
      : {}),
    ...(defaultMode ? { defaultMode } : {}),
    ...(typeof obj.promptContext === "string" ? { promptContext: obj.promptContext } : {}),
    ...(typeof obj.defaultBotId === "string" || obj.defaultBotId === null
      ? { defaultBotId: obj.defaultBotId }
      : {}),
    ...(hasRouteRules
      ? {
          botRouteRules: {
            ...(routeRepos ? { repos: routeRepos } : {}),
            ...(routeTags ? { tags: routeTags } : {}),
            ...(routeTitlePrefixes ? { titlePrefixes: routeTitlePrefixes } : {}),
          },
        }
      : {}),
    ...(typeof obj.t3EnvironmentId === "string" || obj.t3EnvironmentId === null
      ? { t3EnvironmentId: obj.t3EnvironmentId }
      : {}),
    ...(typeof obj.t3ProjectId === "string" || obj.t3ProjectId === null
      ? { t3ProjectId: obj.t3ProjectId }
      : {}),
    ...(typeof obj.t3ProviderInstanceId === "string" || obj.t3ProviderInstanceId === null
      ? { t3ProviderInstanceId: obj.t3ProviderInstanceId }
      : {}),
    ...(typeof obj.t3Model === "string" || obj.t3Model === null ? { t3Model: obj.t3Model } : {}),
    ...(t3RuntimeMode !== undefined ? { t3RuntimeMode } : {}),
  };
}

export function parseProjectCommsConfig(raw: string | null | undefined): ProjectCommsConfig {
  const obj = parseJsonObject<Record<string, unknown>>(raw, {});
  const routeChannelIds = Array.isArray(obj.routeChannelIds)
    ? obj.routeChannelIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : undefined;
  const validTones = new Set([
    "office_standup",
    "client_update",
    "devlog",
    "async_handoff",
    "blocker_escalation",
    "weekend_resume",
  ]);
  const toneOverride =
    typeof obj.toneOverride === "string" && validTones.has(obj.toneOverride)
      ? (obj.toneOverride as ProjectCommsConfig["toneOverride"])
      : obj.toneOverride === null
        ? null
        : undefined;
  return {
    ...(typeof obj.defaultChannel === "string" || obj.defaultChannel === null
      ? { defaultChannel: obj.defaultChannel }
      : {}),
    ...(typeof obj.slackTeamId === "string" || obj.slackTeamId === null
      ? { slackTeamId: obj.slackTeamId }
      : {}),
    ...(routeChannelIds ? { routeChannelIds } : {}),
    ...(toneOverride !== undefined ? { toneOverride } : {}),
    ...(typeof obj.requireApproval === "boolean" ? { requireApproval: obj.requireApproval } : {}),
    ...(typeof obj.includeHours === "boolean" ? { includeHours: obj.includeHours } : {}),
    ...(typeof obj.includeLinks === "boolean" ? { includeLinks: obj.includeLinks } : {}),
  };
}

export function serializeProjectBinding(
  row: ProjectIntegrationRow,
  integration: IntegrationRow,
): ProjectIntegrationBinding {
  return {
    id: row.id,
    projectId: row.projectId,
    integrationId: row.integrationId,
    provider: integration.provider,
    integrationDisplayName: integration.displayName,
    integrationScope: integration.scope,
    integrationStatus: integration.status,
    role: row.role,
    label: row.label || integration.displayName,
    filterConfig: parseProjectFilterConfig(row.filterConfigJson),
    devinConfig: parseProjectDevinConfig(row.devinConfigJson),
    commsConfig: parseProjectCommsConfig(row.commsConfigJson),
    enabled: Boolean(row.enabled),
    lastSyncedAt: row.lastSyncedAt ? row.lastSyncedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Guarantees every user always has a renameable Default Board and safely adopts any
 * legacy/unassigned rows (`project_id IS NULL`) so zero data is ever lost or orphaned.
 */
export async function ensureUserDefaultProject(
  rawDb: D1Database,
  userId: string,
): Promise<ProjectRow> {
  const db = drizzle(rawDb, { schema });
  const existing = await db
    .select()
    .from(projects)
    .where(and(eq(projects.userId, userId), isNull(projects.archivedAt)))
    .orderBy(desc(projects.isDefault), asc(projects.sortOrder), asc(projects.createdAt));

  let defaultProj = existing.find((p) => p.isDefault) ?? existing[0] ?? null;

  if (!defaultProj) {
    const now = new Date();
    const defaultId = `proj-default-${userId}`;
    await db
      .insert(projects)
      .values({
        id: defaultId,
        userId,
        slug: "default",
        name: "Default Board",
        description: "Your default workspace board. Rename or customize anytime.",
        kind: "personal",
        icon: "layers",
        color: "#6346e8",
        communicationProfile: "office_standup",
        aiBrief: "",
        sortOrder: 0,
        isDefault: true,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    const [loaded] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.userId, userId), eq(projects.id, defaultId)))
      .limit(1);

    if (loaded) {
      defaultProj = loaded;
    } else {
      const [fallback] = await db
        .select()
        .from(projects)
        .where(eq(projects.userId, userId))
        .orderBy(desc(projects.isDefault), asc(projects.createdAt))
        .limit(1);
      if (!fallback) {
        throw new Error("Could not initialize default project board.");
      }
      defaultProj = fallback;
    }

    // Safely adopt any pre-existing unassigned data into the Default Board
    await Promise.all([
      db
        .update(worklogs)
        .set({ projectId: defaultProj.id })
        .where(and(eq(worklogs.userId, userId), isNull(worklogs.projectId)))
        .catch(() => undefined),
      db
        .update(externalTasks)
        .set({ projectId: defaultProj.id })
        .where(and(eq(externalTasks.userId, userId), isNull(externalTasks.projectId)))
        .catch(() => undefined),
      db
        .update(devinSessions)
        .set({ projectId: defaultProj.id })
        .where(and(eq(devinSessions.userId, userId), isNull(devinSessions.projectId)))
        .catch(() => undefined),
      db
        .update(agentSchedules)
        .set({ projectId: defaultProj.id })
        .where(and(eq(agentSchedules.userId, userId), isNull(agentSchedules.projectId)))
        .catch(() => undefined),
      db
        .update(backgroundJobs)
        .set({ projectId: defaultProj.id })
        .where(and(eq(backgroundJobs.userId, userId), isNull(backgroundJobs.projectId)))
        .catch(() => undefined),
      db
        .update(approvalRequests)
        .set({ projectId: defaultProj.id })
        .where(
          and(eq(approvalRequests.requesterUserId, userId), isNull(approvalRequests.projectId)),
        )
        .catch(() => undefined),
      db
        .update(slackAutoUpdates)
        .set({ projectId: defaultProj.id })
        .where(and(eq(slackAutoUpdates.userId, userId), isNull(slackAutoUpdates.projectId)))
        .catch(() => undefined),
    ]);

    // Auto-bind any existing non-Spotify integrations to the newly initialized Default Board
    const userInts = await db.select().from(integrations).where(eq(integrations.userId, userId));
    for (const row of userInts) {
      if (row.provider === "spotify") continue;
      await db
        .insert(projectIntegrations)
        .values({
          id: `pbind-default-${row.id}`,
          userId,
          projectId: defaultProj.id,
          integrationId: row.id,
          role: inferBindingRoleFromProvider(row.provider),
          label: row.displayName,
          enabled: true,
          lastSyncedAt: row.lastSyncedAt ?? null,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        })
        .onConflictDoNothing()
        .catch(() => undefined);
    }
  } else if (!defaultProj.isDefault) {
    await db
      .update(projects)
      .set({ isDefault: true, updatedAt: new Date() })
      .where(eq(projects.id, defaultProj.id))
      .catch(() => undefined);
    defaultProj = { ...defaultProj, isDefault: true };
  }

  return defaultProj;
}

export async function generateUniqueProjectSlug(
  rawDb: D1Database,
  userId: string,
  desiredNameOrSlug: string,
  excludeProjectId?: string,
): Promise<string> {
  const db = drizzle(rawDb, { schema });
  const base = slugifyProjectName(desiredNameOrSlug);
  const existing = await db
    .select({ id: projects.id, slug: projects.slug })
    .from(projects)
    .where(eq(projects.userId, userId));

  const taken = new Set(
    existing.filter((r) => r.id !== excludeProjectId).map((r) => r.slug.toLowerCase()),
  );
  if (!taken.has(base)) return base;

  for (let i = 2; i < 100; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${crypto.randomUUID().slice(0, 6)}`;
}

export async function computeProjectHoursBreakdown(
  rawDb: D1Database,
  userId: string,
  opts?: { month?: string; date?: string },
): Promise<ProjectHoursBreakdownItem[]> {
  const db = drizzle(rawDb, { schema });
  const projectRows = await db.select().from(projects).where(eq(projects.userId, userId));
  const projMap = new Map(projectRows.map((p) => [p.id, p]));

  const conditions = [eq(worklogs.userId, userId)];
  if (opts?.date && /^\d{4}-\d{2}-\d{2}$/.test(opts.date)) {
    conditions.push(eq(worklogs.date, opts.date));
  } else if (opts?.month && /^\d{4}-\d{2}$/.test(opts.month)) {
    conditions.push(like(worklogs.date, `${opts.month}-%`));
  }

  const rows = await db
    .select({
      hoursSpent: worklogTaskLinks.hoursSpent,
      taskId: externalTasks.id,
      projectId: externalTasks.projectId,
    })
    .from(worklogTaskLinks)
    .innerJoin(worklogs, eq(worklogTaskLinks.worklogId, worklogs.id))
    .innerJoin(externalTasks, eq(worklogTaskLinks.taskId, externalTasks.id))
    .where(and(...conditions));

  const defaultProj = projectRows.find((p) => p.isDefault) ?? projectRows[0] ?? null;

  const agg = new Map<string, { projectId: string | null; hours: number; tasks: Set<string> }>();
  for (const r of rows) {
    const resolvedProjectId = r.projectId ?? defaultProj?.id ?? null;
    const key = resolvedProjectId ?? "__default__";
    const cur = agg.get(key) ?? {
      projectId: resolvedProjectId,
      hours: 0,
      tasks: new Set<string>(),
    };
    cur.hours += Number(r.hoursSpent ?? 0);
    cur.tasks.add(r.taskId);
    agg.set(key, cur);
  }

  const result: ProjectHoursBreakdownItem[] = [];
  for (const entry of agg.values()) {
    const proj = entry.projectId ? projMap.get(entry.projectId) : defaultProj;
    result.push({
      projectId: entry.projectId,
      projectName: proj?.name ?? "Default Board",
      projectColor: proj?.color ?? "#6346e8",
      hoursLogged: Math.round(entry.hours * 100) / 100,
      taskCount: entry.tasks.size,
    });
  }

  result.sort((a, b) => b.hoursLogged - a.hoursLogged || b.taskCount - a.taskCount);
  return result;
}

export async function listUserProjectSummaries(
  rawDb: D1Database,
  userId: string,
  includeArchived = false,
): Promise<ProjectSummary[]> {
  await ensureUserDefaultProject(rawDb, userId);
  const db = drizzle(rawDb, { schema });

  const projConditions = [eq(projects.userId, userId)];
  if (!includeArchived) {
    projConditions.push(isNull(projects.archivedAt));
  }

  const currentMonth = new Date().toISOString().slice(0, 7);

  const [projRows, taskRows, bindingRows, devinRows, approvalRows, hoursList] = await Promise.all([
    db
      .select()
      .from(projects)
      .where(and(...projConditions))
      .orderBy(desc(projects.isDefault), asc(projects.sortOrder), asc(projects.createdAt)),
    db
      .select({
        projectId: externalTasks.projectId,
        status: externalTasks.status,
      })
      .from(externalTasks)
      .where(and(eq(externalTasks.userId, userId), isNull(externalTasks.archivedAt))),
    db
      .select({
        projectId: projectIntegrations.projectId,
        enabled: projectIntegrations.enabled,
      })
      .from(projectIntegrations)
      .where(eq(projectIntegrations.userId, userId)),
    db
      .select({
        projectId: devinSessions.projectId,
        status: devinSessions.status,
      })
      .from(devinSessions)
      .where(eq(devinSessions.userId, userId)),
    db
      .select({
        projectId: approvalRequests.projectId,
        status: approvalRequests.status,
      })
      .from(approvalRequests)
      .where(
        and(eq(approvalRequests.requesterUserId, userId), eq(approvalRequests.status, "pending")),
      ),
    computeProjectHoursBreakdown(rawDb, userId, { month: currentMonth }),
  ]);

  const openMap = new Map<string, number>();
  const inProgMap = new Map<string, number>();
  const doneMap = new Map<string, number>();
  for (const t of taskRows) {
    if (!t.projectId) continue;
    const s = t.status.trim().toLowerCase();
    if (DONE_STATUS_SET.has(s)) {
      doneMap.set(t.projectId, (doneMap.get(t.projectId) ?? 0) + 1);
    } else {
      openMap.set(t.projectId, (openMap.get(t.projectId) ?? 0) + 1);
      if (IN_PROGRESS_SET.has(s)) {
        inProgMap.set(t.projectId, (inProgMap.get(t.projectId) ?? 0) + 1);
      }
    }
  }

  const bindMap = new Map<string, number>();
  for (const b of bindingRows) {
    if (!b.enabled) continue;
    bindMap.set(b.projectId, (bindMap.get(b.projectId) ?? 0) + 1);
  }

  const activeDevinStatuses = new Set(["working", "running", "blocked", "waiting", "queued"]);
  const devinMap = new Map<string, number>();
  for (const d of devinRows) {
    if (!d.projectId) continue;
    if (activeDevinStatuses.has(d.status.trim().toLowerCase())) {
      devinMap.set(d.projectId, (devinMap.get(d.projectId) ?? 0) + 1);
    }
  }

  const approvalMap = new Map<string, number>();
  for (const a of approvalRows) {
    if (!a.projectId) continue;
    approvalMap.set(a.projectId, (approvalMap.get(a.projectId) ?? 0) + 1);
  }

  const hoursMap = new Map<string, number>();
  for (const h of hoursList) {
    if (h.projectId) hoursMap.set(h.projectId, h.hoursLogged);
  }

  return projRows.map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    description: p.description,
    kind: p.kind,
    icon: p.icon,
    color: p.color,
    communicationProfile: p.communicationProfile as CommunicationProfile,
    aiBrief: p.aiBrief,
    columnLabels: parseProjectColumnLabels(p.columnLabelsJson),
    voiceAliases: parseStringArrayJson(p.voiceAliasesJson),
    sortOrder: p.sortOrder,
    isDefault: Boolean(p.isDefault),
    archivedAt: p.archivedAt ? p.archivedAt.toISOString() : null,
    openTaskCount: openMap.get(p.id) ?? 0,
    inProgressTaskCount: inProgMap.get(p.id) ?? 0,
    doneTaskCount: doneMap.get(p.id) ?? 0,
    boundIntegrationCount: bindMap.get(p.id) ?? 0,
    activeDevinCount: devinMap.get(p.id) ?? 0,
    pendingApprovalCount: approvalMap.get(p.id) ?? 0,
    hoursThisMonth: hoursMap.get(p.id) ?? 0,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  }));
}

/**
 * Resolves a project by ID, slug, name, or voice/Slack alias (e.g., "office", "freelance", "hobby").
 */
export async function resolveProjectByRef(
  rawDb: D1Database,
  userId: string,
  ref: string | null | undefined,
): Promise<ProjectRow | null> {
  const clean = ref?.trim();
  if (!clean) return null;
  const db = drizzle(rawDb, { schema });
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.userId, userId), isNull(projects.archivedAt)));

  const lower = clean.replace(/^#/, "").toLowerCase();
  for (const p of rows) {
    if (p.id === clean || p.slug.toLowerCase() === lower || p.name.toLowerCase() === lower) {
      return p;
    }
    const aliases = parseStringArrayJson(p.voiceAliasesJson).map((a) => a.toLowerCase());
    if (aliases.includes(lower)) return p;
  }
  // Fuzzy prefix/contains match for voice/Slack convenience
  for (const p of rows) {
    if (p.name.toLowerCase().includes(lower) || p.slug.toLowerCase().includes(lower)) {
      return p;
    }
  }
  return null;
}

/**
 * Resolves which project a Slack command/message belongs to based on:
 * 1) Explicit `#project-slug` tag in command text
 * 2) Matching Slack channel/team in `project_integrations` (`comms_config_json`)
 * 3) User's Default Board fallback
 */
export async function resolveProjectFromSlackContext(
  rawDb: D1Database,
  userId: string,
  opts: { text?: string; slackTeamId?: string | null; slackChannelId?: string | null },
): Promise<{ project: ProjectRow; cleanedText: string; explicitMatch: boolean }> {
  const rawText = opts.text ?? "";
  const tagMatch = /(?:^|\s)#([a-z0-9][a-z0-9_-]{1,32})\b/i.exec(rawText);
  if (tagMatch?.[1]) {
    const tagged = await resolveProjectByRef(rawDb, userId, tagMatch[1]);
    if (tagged) {
      const cleanedText = rawText.replace(tagMatch[0], " ").replace(/\s+/g, " ").trim();
      return { project: tagged, cleanedText, explicitMatch: true };
    }
  }

  const db = drizzle(rawDb, { schema });
  if (opts.slackTeamId || opts.slackChannelId) {
    const commsBindings = await db
      .select()
      .from(projectIntegrations)
      .where(
        and(
          eq(projectIntegrations.userId, userId),
          eq(projectIntegrations.role, "comms"),
          eq(projectIntegrations.enabled, true),
        ),
      );

    // 1. Exact channel match first
    if (opts.slackChannelId) {
      for (const b of commsBindings) {
        const cfg = parseProjectCommsConfig(b.commsConfigJson);
        const channels = [cfg.defaultChannel, ...(cfg.routeChannelIds ?? [])]
          .filter((c): c is string => Boolean(c?.trim()))
          .map((c) => c.trim().replace(/^#/, "").toLowerCase());
        if (channels.includes(opts.slackChannelId.trim().replace(/^#/, "").toLowerCase())) {
          const [proj] = await db
            .select()
            .from(projects)
            .where(and(eq(projects.id, b.projectId), isNull(projects.archivedAt)))
            .limit(1);
          if (proj) return { project: proj, cleanedText: rawText, explicitMatch: false };
        }
      }
    }

    // 2. Workspace (slackTeamId) match second
    if (opts.slackTeamId) {
      for (const b of commsBindings) {
        const cfg = parseProjectCommsConfig(b.commsConfigJson);
        if (cfg.slackTeamId && cfg.slackTeamId === opts.slackTeamId) {
          const [proj] = await db
            .select()
            .from(projects)
            .where(and(eq(projects.id, b.projectId), isNull(projects.archivedAt)))
            .limit(1);
          if (proj) return { project: proj, cleanedText: rawText, explicitMatch: false };
        }
      }
    }
  }

  const def = await ensureUserDefaultProject(rawDb, userId);
  return { project: def, cleanedText: rawText, explicitMatch: false };
}

export async function loadProjectBindingsWithIntegrations(
  rawDb: D1Database,
  userId: string,
  projectId: string,
): Promise<ProjectIntegrationBinding[]> {
  const db = drizzle(rawDb, { schema });
  const rows = await db
    .select({
      binding: projectIntegrations,
      integration: integrations,
    })
    .from(projectIntegrations)
    .innerJoin(integrations, eq(projectIntegrations.integrationId, integrations.id))
    .where(
      and(eq(projectIntegrations.userId, userId), eq(projectIntegrations.projectId, projectId)),
    )
    .orderBy(asc(projectIntegrations.createdAt));

  return rows.map((r) => serializeProjectBinding(r.binding, r.integration));
}
