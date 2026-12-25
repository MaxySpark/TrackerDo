import {
  BadRequestError,
  CurrentUser,
  InternalServerError,
  type Mood,
  type SpotifySessionLogEntry,
  type SpotifyTeamPlaylist,
  type SpotifyTeamVibeEntry,
  type SpotifyUserPrefs,
  TrackerDoApi,
} from "@trackerdo/api-contract";
import {
  DbService,
  externalTasks,
  integrations,
  member,
  user as userTable,
  worklogs,
} from "@trackerdo/db";
import { currentMonthIsoInTimeZone } from "@trackerdo/domain";
import {
  DEFAULT_SPOTIFY_FOCUS_PRESETS,
  executeSpotifyControl,
  fetchSpotifyDevices,
  fetchSpotifyOEmbed,
  fetchSpotifyPlaybackState,
  fetchSpotifyPlaylists,
  parseSpotifyLink,
  parseStoredCredentials,
  refreshSpotifyOAuthCredentials,
} from "@trackerdo/integrations";
import { and, desc, eq, gte, lte } from "drizzle-orm";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { invalidateStatsCache } from "../cache.js";
import { type ApiEnv, AppEnv } from "../env.js";
import { ensureUserDefaultProject } from "../project-helpers.js";
import {
  countWords,
  isValidDateIso,
  isValidMonthIso,
  monthBounds,
  monthOfDate,
  sha256Hex,
} from "../utils.js";

const toInternalError = (err: { message: string }) =>
  new InternalServerError({ message: err.message });

function prefsKvKey(userId: string): string {
  return `spotify:prefs:${userId}`;
}

function historyKvKey(userId: string, month: string): string {
  return `spotify:history:${userId}:${month}`;
}

function presenceKvKey(orgId: string, userId: string): string {
  return `spotify:presence:${orgId}:${userId}`;
}

function teamPlaylistKvKey(orgId: string): string {
  return `spotify:team-playlist:${orgId}`;
}

function defaultSpotifyPrefs(): SpotifyUserPrefs {
  return {
    embedUrl: DEFAULT_SPOTIFY_FOCUS_PRESETS[0]?.embedUrl ?? null,
    embedOpenUrl: DEFAULT_SPOTIFY_FOCUS_PRESETS[0]?.url ?? null,
    embedTitle: DEFAULT_SPOTIFY_FOCUS_PRESETS[0]?.label ?? "Deep Focus",
    embedImageUrl: null,
    embedUri: DEFAULT_SPOTIFY_FOCUS_PRESETS[0]?.uri ?? null,
    shareWithTeam: false,
    autoPauseOnBreathing: true,
    syncSlackStatus: false,
    focusPresets: [...DEFAULT_SPOTIFY_FOCUS_PRESETS],
  };
}

async function loadSpotifyPrefs(env: ApiEnv, userId: string): Promise<SpotifyUserPrefs> {
  const defaults = defaultSpotifyPrefs();
  const raw = await env.SESSION_KV.get(prefsKvKey(userId));
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as Partial<SpotifyUserPrefs>;
    return {
      embedUrl: parsed.embedUrl ?? defaults.embedUrl,
      embedOpenUrl: parsed.embedOpenUrl ?? defaults.embedOpenUrl,
      embedTitle: parsed.embedTitle ?? defaults.embedTitle,
      embedImageUrl: parsed.embedImageUrl ?? null,
      embedUri: parsed.embedUri ?? defaults.embedUri,
      shareWithTeam: Boolean(parsed.shareWithTeam),
      autoPauseOnBreathing:
        typeof parsed.autoPauseOnBreathing === "boolean" ? parsed.autoPauseOnBreathing : true,
      syncSlackStatus: Boolean(parsed.syncSlackStatus),
      focusPresets:
        Array.isArray(parsed.focusPresets) && parsed.focusPresets.length > 0
          ? parsed.focusPresets
          : defaults.focusPresets,
    };
  } catch {
    return defaults;
  }
}

async function saveSpotifyPrefs(
  env: ApiEnv,
  userId: string,
  prefs: SpotifyUserPrefs,
): Promise<void> {
  await env.SESSION_KV.put(prefsKvKey(userId), JSON.stringify(prefs));
}

async function loadSpotifyHistory(
  env: ApiEnv,
  userId: string,
  month: string,
): Promise<SpotifySessionLogEntry[]> {
  const raw = await env.SESSION_KV.get(historyKvKey(userId, month));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as SpotifySessionLogEntry[]) : [];
  } catch {
    return [];
  }
}

function formatTimestampMmSs(totalSec: number): string {
  const safe = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function appendLineToTipTapJson(existingJson: string | undefined, line: string): string {
  type Node = { type: string; text?: string; content?: Node[] };
  let content: Node[] = [];
  if (existingJson?.trim()) {
    try {
      const parsed = JSON.parse(existingJson) as { type?: string; content?: Node[] };
      if (parsed?.type === "doc" && Array.isArray(parsed.content)) {
        content = [...parsed.content];
      }
    } catch {
      // fall through to clean doc
    }
  }
  content.push({
    type: "paragraph",
    content: [{ type: "text", text: line }],
  });
  return JSON.stringify({ type: "doc", content });
}

async function resolveSpotifyAccessToken(
  db: DbService["Service"]["db"],
  env: ApiEnv,
  userId: string,
): Promise<{
  integrationId: string;
  displayName: string;
  authMode: "oauth" | "embed";
  product: "premium" | "free" | "open" | "unknown";
  accessToken: string | null;
} | null> {
  const rows = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.userId, userId), eq(integrations.provider, "spotify")))
    .orderBy(desc(integrations.updatedAt))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  let product: "premium" | "free" | "open" | "unknown" = "unknown";
  let configAuthMode: "oauth" | "embed" = "embed";
  if (row.configJson) {
    try {
      const cfg = JSON.parse(row.configJson) as {
        authMode?: string;
        product?: string;
      };
      if (cfg.authMode === "oauth" || cfg.authMode === "token") {
        configAuthMode = "oauth";
      }
      if (cfg.product === "premium" || cfg.product === "free" || cfg.product === "open") {
        product = cfg.product;
      }
    } catch {
      // ignore malformed config
    }
  }

  const parsedCreds = parseStoredCredentials(row.encryptedCredentials);
  if (!parsedCreds) {
    return {
      integrationId: row.id,
      displayName: row.displayName,
      authMode: "embed",
      product,
      accessToken: null,
    };
  }

  if (parsedCreds.kind === "oauth") {
    const refreshed = await refreshSpotifyOAuthCredentials(
      parsedCreds,
      env.SPOTIFY_CLIENT_ID,
      env.SPOTIFY_CLIENT_SECRET,
    );
    if (refreshed.refreshed) {
      await db
        .update(integrations)
        .set({
          encryptedCredentials: JSON.stringify(refreshed.credentials),
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, row.id));
    }
    return {
      integrationId: row.id,
      displayName: row.displayName,
      authMode: "oauth",
      product,
      accessToken: refreshed.credentials.accessToken,
    };
  }

  const rawToken =
    parsedCreds.kind === "raw" ? parsedCreds.headerValue.replace(/^Bearer\s+/i, "").trim() : "";
  return {
    integrationId: row.id,
    displayName: row.displayName,
    authMode: rawToken ? configAuthMode : "embed",
    product,
    accessToken: rawToken || null,
  };
}

async function resolveUserOrgId(
  db: DbService["Service"]["db"],
  userId: string,
  activeOrganizationId: string | null | undefined,
): Promise<string | null> {
  if (activeOrganizationId) return activeOrganizationId;
  const rows = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId))
    .limit(1);
  return rows[0]?.organizationId ?? null;
}

export const SpotifyHandlers = HttpApiBuilder.group(
  TrackerDoApi,
  "spotify",
  Effect.fn(function* (handlers) {
    const dbService = yield* DbService;
    const appEnv = yield* AppEnv;

    return handlers.handleAll({
      state: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const env = appEnv.env;
        const oauthConfigured = Boolean(env.SPOTIFY_CLIENT_ID && env.SPOTIFY_CLIENT_SECRET);

        return yield* dbService
          .use(async (db) => {
            const prefs = await loadSpotifyPrefs(env, user.id);
            let conn: Awaited<ReturnType<typeof resolveSpotifyAccessToken>> = null;
            let tokenError: string | null = null;
            let needsReconnect = false;

            try {
              conn = await resolveSpotifyAccessToken(db, env, user.id);
            } catch (err) {
              tokenError =
                err instanceof Error ? err.message : "Spotify session needs reconnection.";
              needsReconnect = true;
            }

            if (!conn?.accessToken) {
              const hasSavedEmbed = Boolean(conn || prefs.embedOpenUrl);
              return {
                connected: Boolean(conn),
                oauthConfigured,
                authMode: conn
                  ? ("embed" as const)
                  : hasSavedEmbed
                    ? ("embed" as const)
                    : ("none" as const),
                displayName: conn?.displayName ?? null,
                product: conn?.product ?? ("unknown" as const),
                canControlPlayback: false,
                needsReconnect,
                error: tokenError,
                nowPlaying: null,
                playlists: [],
                devices: [],
                prefs,
              };
            }

            let nowPlaying = null;
            let playlists: Awaited<ReturnType<typeof fetchSpotifyPlaylists>> = [];
            let devices: Awaited<ReturnType<typeof fetchSpotifyDevices>> = [];

            try {
              const [np, pl, dv] = await Promise.all([
                fetchSpotifyPlaybackState(conn.accessToken),
                fetchSpotifyPlaylists(conn.accessToken),
                fetchSpotifyDevices(conn.accessToken),
              ]);
              nowPlaying = np;
              playlists = pl;
              devices = dv;
            } catch (err) {
              tokenError = err instanceof Error ? err.message : "Could not read Spotify playback.";
              if (/expired|401|reconnect/i.test(tokenError)) {
                needsReconnect = true;
              }
            }

            // Update opt-in Team Listening Room presence (5m TTL)
            if (prefs.shareWithTeam && nowPlaying && !nowPlaying.recentlyPlayed) {
              const orgId = await resolveUserOrgId(db, user.id, user.activeOrganizationId);
              if (orgId) {
                const entry: SpotifyTeamVibeEntry = {
                  userId: user.id,
                  userName: user.name,
                  trackName: nowPlaying.name,
                  artists: nowPlaying.artists,
                  albumImageUrl: nowPlaying.albumImageUrl,
                  externalUrl: nowPlaying.externalUrl,
                  isPlaying: nowPlaying.isPlaying,
                  taskTitle: query.taskTitle?.trim() || null,
                  updatedAt: new Date().toISOString(),
                };
                await env.SESSION_KV.put(presenceKvKey(orgId, user.id), JSON.stringify(entry), {
                  expirationTtl: 300,
                });
              }
            }

            return {
              connected: true,
              oauthConfigured,
              authMode: "oauth" as const,
              displayName: conn.displayName,
              product: conn.product,
              canControlPlayback: conn.product === "premium" || conn.product === "unknown",
              needsReconnect,
              error: tokenError,
              nowPlaying,
              playlists,
              devices,
              prefs,
            };
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      control: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const env = appEnv.env;

        const conn = yield* dbService
          .use((db) => resolveSpotifyAccessToken(db, env, user.id))
          .pipe(Effect.mapError(toInternalError));

        if (!conn?.accessToken) {
          return yield* new BadRequestError({
            message:
              "Connect your Spotify account via OAuth for remote playback control, or use the built-in Embed Focus Player.",
          });
        }

        const accessToken = conn.accessToken;
        yield* Effect.tryPromise({
          try: () =>
            executeSpotifyControl(accessToken, {
              action: payload.action,
              positionMs: payload.positionMs,
              volumePercent: payload.volumePercent,
              deviceId: payload.deviceId,
              uri: payload.uri,
            }),
          catch: (cause) =>
            new BadRequestError({
              message:
                cause instanceof Error ? cause.message : "Could not control Spotify playback.",
            }),
        });

        return { ok: true };
      }),

      updatePrefs: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const env = appEnv.env;

        const current = yield* Effect.tryPromise({
          try: () => loadSpotifyPrefs(env, user.id),
          catch: () => new InternalServerError({ message: "Could not load Spotify preferences." }),
        });

        let next: SpotifyUserPrefs = {
          ...current,
          shareWithTeam:
            typeof payload.shareWithTeam === "boolean"
              ? payload.shareWithTeam
              : current.shareWithTeam,
          autoPauseOnBreathing:
            typeof payload.autoPauseOnBreathing === "boolean"
              ? payload.autoPauseOnBreathing
              : current.autoPauseOnBreathing,
          syncSlackStatus:
            typeof payload.syncSlackStatus === "boolean"
              ? payload.syncSlackStatus
              : current.syncSlackStatus,
        };

        if (payload.activePresetId) {
          const preset = next.focusPresets.find((p) => p.id === payload.activePresetId);
          if (preset) {
            next = {
              ...next,
              embedUrl: preset.embedUrl,
              embedOpenUrl: preset.url,
              embedTitle: preset.label,
              embedUri: preset.uri,
              embedImageUrl: null,
            };
          }
        }

        if (payload.spotifyUrl !== undefined) {
          const raw = payload.spotifyUrl?.trim() ?? "";
          if (!raw) {
            next = {
              ...next,
              embedUrl: null,
              embedOpenUrl: null,
              embedTitle: null,
              embedImageUrl: null,
              embedUri: null,
            };
          } else {
            const parsed = parseSpotifyLink(raw);
            if (!parsed) {
              return yield* new BadRequestError({
                message:
                  "Enter a valid Spotify track, playlist, album, or podcast URL (e.g. https://open.spotify.com/playlist/...).",
              });
            }
            const oembed = yield* Effect.tryPromise({
              try: () => fetchSpotifyOEmbed(parsed.openUrl),
              catch: () => new BadRequestError({ message: "skip" }),
            }).pipe(Effect.orElseSucceed(() => null));

            next = {
              ...next,
              embedUrl: parsed.embedUrl,
              embedOpenUrl: parsed.openUrl,
              embedTitle: oembed?.title ?? `Spotify ${parsed.type}`,
              embedImageUrl: oembed?.thumbnailUrl ?? null,
              embedUri: parsed.uri,
            };
          }
        }

        yield* Effect.tryPromise({
          try: () => saveSpotifyPrefs(env, user.id, next),
          catch: () => new InternalServerError({ message: "Could not save Spotify preferences." }),
        });

        // If user enabled team sharing in embed mode, publish a live focus presence ping
        if (next.shareWithTeam && next.embedTitle) {
          yield* dbService
            .use(async (db) => {
              const orgId = await resolveUserOrgId(db, user.id, user.activeOrganizationId);
              if (!orgId) return;
              const entry: SpotifyTeamVibeEntry = {
                userId: user.id,
                userName: user.name,
                trackName: next.embedTitle ?? "Focus Playlist",
                artists: "Spotify Focus",
                albumImageUrl: next.embedImageUrl,
                externalUrl: next.embedOpenUrl,
                isPlaying: true,
                taskTitle: null,
                updatedAt: new Date().toISOString(),
              };
              await env.SESSION_KV.put(presenceKvKey(orgId, user.id), JSON.stringify(entry), {
                expirationTtl: 300,
              });
            })
            .pipe(Effect.orElseSucceed(() => undefined));
        } else if (!next.shareWithTeam) {
          yield* dbService
            .use(async (db) => {
              const orgId = await resolveUserOrgId(db, user.id, user.activeOrganizationId);
              if (orgId) {
                await env.SESSION_KV.delete(presenceKvKey(orgId, user.id));
              }
            })
            .pipe(Effect.orElseSucceed(() => undefined));
        }

        return next;
      }),

      logSession: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const env = appEnv.env;

        if (!isValidDateIso(payload.date)) {
          return yield* new BadRequestError({
            message: "Invalid date format (expected YYYY-MM-DD).",
          });
        }

        const trackName = payload.trackName.trim();
        if (!trackName) {
          return yield* new BadRequestError({ message: "trackName is required." });
        }

        const artists = payload.artists?.trim() || "Spotify";
        const focusMinutes = Math.max(0, Math.round(payload.focusMinutes ?? 0));
        const taskTitle = payload.taskTitle?.trim() || null;
        const month = monthOfDate(payload.date);

        let noteLine = "";
        if (payload.kind === "focus_sprint") {
          const minsLabel = focusMinutes > 0 ? `${focusMinutes}m` : "Focus";
          const taskPart = taskTitle ? ` on "${taskTitle}"` : "";
          noteLine = `🎧 ${minsLabel} Focus Sprint${taskPart} — Soundtrack: ${trackName} (${artists})`;
        } else if (payload.kind === "podcast_timestamp") {
          const ts = formatTimestampMmSs(payload.timestampSec ?? 0);
          noteLine = `🎙️ Podcast note: ${trackName} (${artists}) @ ${ts}`;
        } else {
          noteLine = `🎵 Soundtrack: ${trackName} — ${artists}`;
        }
        if (payload.externalUrl?.trim()) {
          noteLine = `${noteLine} (${payload.externalUrl.trim()})`;
        }

        const entry: SpotifySessionLogEntry = {
          id: crypto.randomUUID(),
          date: payload.date,
          kind: payload.kind,
          trackName,
          artists,
          playlistName: payload.playlistName?.trim() || null,
          externalUrl: payload.externalUrl?.trim() || null,
          focusMinutes,
          taskTitle,
          loggedAt: new Date().toISOString(),
        };

        // Persist session in monthly KV log (capped at latest 120 items per month)
        const existingHistory = yield* Effect.tryPromise({
          try: () => loadSpotifyHistory(env, user.id, month),
          catch: () => new InternalServerError({ message: "Could not read Spotify history." }),
        });
        const nextHistory = [entry, ...existingHistory].slice(0, 120);
        yield* Effect.tryPromise({
          try: () => env.SESSION_KV.put(historyKvKey(user.id, month), JSON.stringify(nextHistory)),
          catch: () => new InternalServerError({ message: "Could not save Spotify history." }),
        });

        let worklogUpdated = false;
        const shouldAppend = payload.appendToWorklog !== false;
        if (shouldAppend) {
          worklogUpdated = yield* dbService
            .use(async (db) => {
              const defaultProj = await ensureUserDefaultProject(appEnv.env.DB, user.id);
              let targetProjectId = defaultProj.id;
              if (payload.taskId?.trim()) {
                const [linkedTask] = await db
                  .select({ projectId: externalTasks.projectId })
                  .from(externalTasks)
                  .where(
                    and(
                      eq(externalTasks.id, payload.taskId.trim()),
                      eq(externalTasks.userId, user.id),
                    ),
                  )
                  .limit(1);
                if (linkedTask?.projectId) targetProjectId = linkedTask.projectId;
              }
              const existingRows = await db
                .select()
                .from(worklogs)
                .where(
                  and(
                    eq(worklogs.userId, user.id),
                    eq(worklogs.projectId, targetProjectId),
                    eq(worklogs.date, payload.date),
                  ),
                )
                .limit(1);
              const existing = existingRows[0];
              const extraHours =
                payload.addHoursToWorklog && focusMinutes > 0
                  ? Math.round((focusMinutes / 60) * 100) / 100
                  : 0;

              if (existing) {
                const nextText = existing.contentText.trim()
                  ? `${existing.contentText.trimEnd()}\n${noteLine}`
                  : noteLine;
                const nextMarkdown = existing.contentMarkdown.trim()
                  ? `${existing.contentMarkdown.trimEnd()}\n\n${noteLine}`
                  : noteLine;
                const nextJson = appendLineToTipTapJson(existing.contentJson, noteLine);
                const nextHours = Math.round((existing.hoursLogged + extraHours) * 100) / 100;
                const nextHash = await sha256Hex(`${nextMarkdown}|${nextHours}|${existing.mood}`);
                await db
                  .update(worklogs)
                  .set({
                    contentJson: nextJson,
                    contentMarkdown: nextMarkdown,
                    contentText: nextText,
                    contentHash: nextHash,
                    wordCount: countWords(nextText),
                    hoursLogged: nextHours,
                    updatedAt: new Date(),
                  })
                  .where(eq(worklogs.id, existing.id));
              } else {
                const nextJson = appendLineToTipTapJson(undefined, noteLine);
                const nextHash = await sha256Hex(`${noteLine}|${extraHours}|good`);
                await db.insert(worklogs).values({
                  userId: user.id,
                  organizationId: user.activeOrganizationId ?? null,
                  projectId: targetProjectId,
                  date: payload.date,
                  contentJson: nextJson,
                  contentMarkdown: noteLine,
                  contentText: noteLine,
                  contentHash: nextHash,
                  wordCount: countWords(noteLine),
                  hoursLogged: extraHours,
                  mood: "good",
                  leaveDuration: "none",
                  leaveKind: "casual",
                  privateNextNote: "",
                  visibility: "private",
                });
              }

              await invalidateStatsCache(user.id, month);
              return true;
            })
            .pipe(Effect.mapError(toInternalError));
        }

        // Update Team Listening Room presence if opted in
        yield* dbService
          .use(async (db) => {
            const prefs = await loadSpotifyPrefs(env, user.id);
            if (!prefs.shareWithTeam) return;
            const orgId = await resolveUserOrgId(db, user.id, user.activeOrganizationId);
            if (!orgId) return;
            const vibe: SpotifyTeamVibeEntry = {
              userId: user.id,
              userName: user.name,
              trackName,
              artists,
              albumImageUrl: prefs.embedImageUrl,
              externalUrl: entry.externalUrl,
              isPlaying: true,
              taskTitle,
              updatedAt: new Date().toISOString(),
            };
            await env.SESSION_KV.put(presenceKvKey(orgId, user.id), JSON.stringify(vibe), {
              expirationTtl: 300,
            });
          })
          .pipe(Effect.orElseSucceed(() => undefined));

        return {
          ok: true,
          worklogUpdated,
          noteLine,
        };
      }),

      insights: Effect.fn(function* ({ query }) {
        const user = yield* CurrentUser;
        const env = appEnv.env;
        const month =
          query.month && isValidMonthIso(query.month)
            ? query.month
            : currentMonthIsoInTimeZone(user.timezone, user.workdayRolloverHour);

        return yield* dbService
          .use(async (db) => {
            const sessions = await loadSpotifyHistory(env, user.id, month);
            const { start, end } = monthBounds(month);

            const monthLogs = await db
              .select({
                date: worklogs.date,
                hoursLogged: worklogs.hoursLogged,
                mood: worklogs.mood,
              })
              .from(worklogs)
              .where(
                and(
                  eq(worklogs.userId, user.id),
                  gte(worklogs.date, start),
                  lte(worklogs.date, end),
                ),
              );

            const logByDate = new Map(monthLogs.map((l) => [l.date, l]));
            const uniqueDates = new Set<string>();
            let totalFocusMinutes = 0;
            let totalSprints = 0;

            const trackAgg = new Map<
              string,
              {
                name: string;
                artists: string;
                count: number;
                focusMinutes: number;
                externalUrl: string | null;
              }
            >();

            for (const s of sessions) {
              uniqueDates.add(s.date);
              totalFocusMinutes += s.focusMinutes;
              if (s.kind === "focus_sprint") totalSprints += 1;
              const key = `${s.trackName.toLowerCase()}::${s.artists.toLowerCase()}`;
              const prev = trackAgg.get(key);
              if (prev) {
                prev.count += 1;
                prev.focusMinutes += s.focusMinutes;
                if (!prev.externalUrl && s.externalUrl) prev.externalUrl = s.externalUrl;
              } else {
                trackAgg.set(key, {
                  name: s.trackName,
                  artists: s.artists,
                  count: 1,
                  focusMinutes: s.focusMinutes,
                  externalUrl: s.externalUrl,
                });
              }
            }

            let sumHours = 0;
            let matchedDays = 0;
            const moodCounts = new Map<Mood, number>();
            for (const date of uniqueDates) {
              const wl = logByDate.get(date);
              if (!wl) continue;
              matchedDays += 1;
              sumHours += wl.hoursLogged;
              moodCounts.set(wl.mood, (moodCounts.get(wl.mood) ?? 0) + 1);
            }

            let topMood: Mood | null = null;
            let topMoodCount = 0;
            for (const [m, count] of moodCounts.entries()) {
              if (count > topMoodCount) {
                topMood = m;
                topMoodCount = count;
              }
            }

            const topSoundtracks = Array.from(trackAgg.values())
              .sort((a, b) => b.focusMinutes - a.focusMinutes || b.count - a.count)
              .slice(0, 5);

            return {
              month,
              totalFocusMinutes,
              totalSprints,
              loggedSoundtrackDays: uniqueDates.size,
              avgHoursOnSoundtrackDays:
                matchedDays > 0 ? Math.round((sumHours / matchedDays) * 10) / 10 : 0,
              topMoodOnSoundtrackDays: topMood,
              topSoundtracks,
              recentSessions: sessions.slice(0, 8),
            };
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      teamVibes: Effect.fn(function* () {
        const user = yield* CurrentUser;
        const env = appEnv.env;

        return yield* dbService
          .use(async (db) => {
            const orgId = await resolveUserOrgId(db, user.id, user.activeOrganizationId);
            if (!orgId) {
              return {
                organizationId: null,
                vibes: [],
                teamPlaylist: null,
              };
            }

            const members = await db
              .select({
                userId: member.userId,
                name: userTable.name,
              })
              .from(member)
              .innerJoin(userTable, eq(member.userId, userTable.id))
              .where(eq(member.organizationId, orgId));

            const vibeResults = await Promise.all(
              members.map(async (m) => {
                const raw = await env.SESSION_KV.get(presenceKvKey(orgId, m.userId));
                if (!raw) return null;
                try {
                  return JSON.parse(raw) as SpotifyTeamVibeEntry;
                } catch {
                  return null;
                }
              }),
            );

            const vibes = vibeResults
              .filter((v): v is SpotifyTeamVibeEntry => v !== null)
              .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

            let teamPlaylist: SpotifyTeamPlaylist | null = null;
            const rawPlaylist = await env.SESSION_KV.get(teamPlaylistKvKey(orgId));
            if (rawPlaylist) {
              try {
                teamPlaylist = JSON.parse(rawPlaylist) as SpotifyTeamPlaylist;
              } catch {
                teamPlaylist = null;
              }
            }

            return {
              organizationId: orgId,
              vibes,
              teamPlaylist,
            };
          })
          .pipe(Effect.mapError(toInternalError));
      }),

      setTeamPlaylist: Effect.fn(function* ({ payload }) {
        const user = yield* CurrentUser;
        const env = appEnv.env;

        const orgId = yield* dbService
          .use((db) => resolveUserOrgId(db, user.id, user.activeOrganizationId))
          .pipe(Effect.mapError(toInternalError));

        if (!orgId) {
          return yield* new BadRequestError({
            message: "Create or join a team workspace before setting a Team Focus Playlist.",
          });
        }

        const raw = payload.spotifyUrl?.trim() ?? "";
        if (!raw) {
          yield* Effect.tryPromise({
            try: () => env.SESSION_KV.delete(teamPlaylistKvKey(orgId)),
            catch: () => new InternalServerError({ message: "Could not clear team playlist." }),
          });
        } else {
          const parsed = parseSpotifyLink(raw);
          if (!parsed) {
            return yield* new BadRequestError({
              message: "Provide a valid Spotify playlist, album, track, or episode URL.",
            });
          }
          const oembed = yield* Effect.tryPromise({
            try: () => fetchSpotifyOEmbed(parsed.openUrl),
            catch: () => new BadRequestError({ message: "skip" }),
          }).pipe(Effect.orElseSucceed(() => null));

          const saved: SpotifyTeamPlaylist = {
            title: payload.title?.trim() || oembed?.title || "Team Focus Playlist",
            openUrl: parsed.openUrl,
            embedUrl: parsed.embedUrl,
            imageUrl: oembed?.thumbnailUrl ?? null,
            updatedByName: user.name,
            updatedAt: new Date().toISOString(),
          };
          yield* Effect.tryPromise({
            try: () => env.SESSION_KV.put(teamPlaylistKvKey(orgId), JSON.stringify(saved)),
            catch: () => new InternalServerError({ message: "Could not save team playlist." }),
          });
        }

        return yield* dbService
          .use(async (db) => {
            const members = await db
              .select({ userId: member.userId })
              .from(member)
              .where(eq(member.organizationId, orgId));

            const vibes = (
              await Promise.all(
                members.map(async (m) => {
                  const r = await env.SESSION_KV.get(presenceKvKey(orgId, m.userId));
                  if (!r) return null;
                  try {
                    return JSON.parse(r) as SpotifyTeamVibeEntry;
                  } catch {
                    return null;
                  }
                }),
              )
            ).filter((v): v is SpotifyTeamVibeEntry => v !== null);

            const rawPl = await env.SESSION_KV.get(teamPlaylistKvKey(orgId));
            const teamPlaylist = rawPl ? (JSON.parse(rawPl) as SpotifyTeamPlaylist) : null;
            return { organizationId: orgId, vibes, teamPlaylist };
          })
          .pipe(Effect.mapError(toInternalError));
      }),
    });
  }),
);
