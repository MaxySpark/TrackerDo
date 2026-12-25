import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "@ui-sdk/react/toast";
import { runApi, todayIso } from "../../lib/api-client.js";
import { FEATURE_FLAGS } from "../../lib/feature-flags.js";
import { useFontScale } from "../../lib/font-scale.js";
import { loadMochiWellness, type MochiPrefs, saveMochiWellness } from "../../lib/mochi-engine.js";
import { useProjectScope } from "../../lib/project-scope.js";
import { useSpotify } from "../../lib/spotify-context.js";
import { type ThemeMode, useTheme } from "../../lib/theme.js";
import { useTimePreferences } from "../../lib/time-preferences.js";
import { useWebMcpTools, webMcpRegistry } from "../../lib/webmcp/index.js";

const ALL_ROUTES = [
  "/",
  "/worklog",
  "/calendar",
  "/tasks",
  "/analytics",
  "/brain",
  "/agents",
  "/team",
  "/integrations",
  "/billing",
] as const;

type ValidRoute = (typeof ALL_ROUTES)[number];

const VALID_ROUTES: readonly ValidRoute[] = FEATURE_FLAGS.team
  ? ALL_ROUTES
  : ALL_ROUTES.filter((route): route is ValidRoute => route !== "/team");

export interface GlobalWebMcpBridgeProps {
  user: {
    id: string;
    name: string;
    email: string;
  };
  pathname: string;
  today: string;
  todayHours: number;
  todayLogged: boolean;
  streakDays: number;
  daysLogged: number;
  taskCount: number;
  integrationCount: number;
  unreadNotifications: number;
  activeRunsCount: number;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  notificationsOpen: boolean;
  setNotificationsOpen: (open: boolean) => void;
  mochiPrefs: MochiPrefs;
  onUpdateMochiPrefs: (updater: (prev: MochiPrefs) => MochiPrefs) => void;
  onSignOut: () => Promise<void>;
}

export function GlobalWebMcpBridge({
  user,
  pathname,
  today,
  todayHours,
  todayLogged,
  streakDays,
  daysLogged,
  taskCount,
  integrationCount,
  unreadNotifications,
  activeRunsCount,
  sidebarCollapsed,
  setSidebarCollapsed,
  notificationsOpen,
  setNotificationsOpen,
  mochiPrefs,
  onUpdateMochiPrefs,
  onSignOut,
}: GlobalWebMcpBridgeProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { theme, resolvedTheme, setTheme } = useTheme();
  const { scale, setScale, resetScale } = useFontScale();
  const spotify = useSpotify();
  const projectScope = useProjectScope();
  const timePrefs = useTimePreferences();

  useWebMcpTools("global-shell", [
    {
      name: "trackerdo_get_workspace_context",
      title: "Get Workspace Context",
      description:
        "Returns the signed-in user's current route, active page context, today's date and logged hours, streak, counts, appearance settings, Mochi status, and Spotify focus state.",
      category: "global",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        user: { name: user.name, email: user.email },
        route: pathname,
        pageContext: webMcpRegistry.getPageContext(),
        today,
        todayHours,
        todayLogged,
        streakDays,
        daysLogged,
        counts: {
          tasks: taskCount,
          integrations: integrationCount,
          unreadNotifications,
          activeRuns: activeRunsCount,
        },
        appearance: {
          theme,
          resolvedTheme,
          fontScalePercent: scale,
          sidebarCollapsed,
        },
        timePreferences: {
          timezone: timePrefs.timezone,
          timezoneAutoDetect: timePrefs.timezoneAutoDetect,
          workdayRolloverHour: timePrefs.workdayRolloverHour,
          offsetLabel: timePrefs.offsetLabel,
          calendarTodayIso: timePrefs.calendarTodayIso,
          workdayTodayIso: timePrefs.workdayTodayIso,
          isInRolloverWindow: timePrefs.isInRolloverWindow,
        },
        notificationsDrawerOpen: notificationsOpen,
        mochi: {
          enabled: mochiPrefs.enabled,
          wellness: loadMochiWellness(today),
        },
        spotify: {
          connected: Boolean(spotify.state?.connected),
          authMode: spotify.state?.authMode ?? "embed",
          isPlaying: spotify.isPlaying,
          nowPlaying: spotify.state?.nowPlaying ?? null,
          sprint: spotify.sprint,
        },
        projectScope: {
          scope: projectScope.scope,
          activeProject: projectScope.activeProject
            ? {
                id: projectScope.activeProject.id,
                slug: projectScope.activeProject.slug,
                name: projectScope.activeProject.name,
                kind: projectScope.activeProject.kind,
                isDefault: projectScope.activeProject.isDefault,
              }
            : null,
          projects: projectScope.projects.map((p) => ({
            id: p.id,
            slug: p.slug,
            name: p.name,
            kind: p.kind,
            isDefault: p.isDefault,
            openTaskCount: p.openTaskCount,
          })),
        },
        features: FEATURE_FLAGS,
        availableRoutes: VALID_ROUTES,
      }),
    },
    {
      name: "trackerdo_get_time_preferences",
      title: "Get Timezone & Workday Rollover Preferences",
      description:
        "Returns the signed-in user's preferred IANA timezone, auto-detect flag, workday rollover hour (0-6), and current active workday date.",
      category: "global",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        timezone: timePrefs.timezone,
        savedTimezone: timePrefs.savedTimezone,
        browserTimezone: timePrefs.browserTimezone,
        timezoneAutoDetect: timePrefs.timezoneAutoDetect,
        workdayRolloverHour: timePrefs.workdayRolloverHour,
        offsetLabel: timePrefs.offsetLabel,
        shortTzName: timePrefs.shortTzName,
        calendarTodayIso: timePrefs.calendarTodayIso,
        workdayTodayIso: timePrefs.workdayTodayIso,
        isInRolloverWindow: timePrefs.isInRolloverWindow,
      }),
    },
    {
      name: "trackerdo_update_time_preferences",
      title: "Update Timezone & Workday Rollover Preferences",
      description:
        "Updates the user's preferred IANA timezone (e.g. Asia/Kolkata, America/Los_Angeles), timezoneAutoDetect boolean, and/or workdayRolloverHour (integer 0 to 6, where 0 is midnight and 4 means work before 4 AM counts toward the previous workday).",
      category: "global",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          timezone: {
            type: "string",
            description: "Valid IANA timezone name, e.g. Asia/Kolkata or America/New_York",
          },
          timezoneAutoDetect: {
            type: "boolean",
            description: "Whether to automatically sync timezone from the browser",
          },
          workdayRolloverHour: {
            type: "integer",
            minimum: 0,
            maximum: 6,
            description: "Hour (0-6) when a new workday starts (0 = midnight, 4 = 4:00 AM)",
          },
        },
        additionalProperties: false,
      },
      execute: async (raw) => {
        const input = raw as {
          timezone?: string;
          timezoneAutoDetect?: boolean;
          workdayRolloverHour?: number;
        };
        const updated = await timePrefs.updatePreferences({
          ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
          ...(input.timezoneAutoDetect !== undefined
            ? { timezoneAutoDetect: input.timezoneAutoDetect }
            : {}),
          ...(input.workdayRolloverHour !== undefined
            ? { workdayRolloverHour: input.workdayRolloverHour }
            : {}),
        });
        if (!updated) {
          return { ok: false, error: "Could not update time preferences." };
        }
        return { ok: true, preferences: updated };
      },
    },
    {
      name: "trackerdo_switch_project_board",
      title: "Switch Active Project Board Scope",
      description:
        "Switches the active TrackerDo project board scope to 'all' or a specific project board by ID, slug, or name.",
      category: "global",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          board: {
            type: "string",
            description: "'all' or a project ID, slug, or name",
          },
        },
        required: ["board"],
        additionalProperties: false,
      },
      execute: (args) => {
        const raw = String(args.board ?? "").trim();
        const lower = raw.toLowerCase();
        if (lower === "all" || lower === "global") {
          projectScope.setScope("all");
          return { ok: true, scope: "all", label: "All Boards" };
        }
        const match = projectScope.projects.find(
          (p) => p.id === raw || p.slug.toLowerCase() === lower || p.name.toLowerCase() === lower,
        );
        if (!match) {
          throw new Error(`Project board "${raw}" not found.`);
        }
        projectScope.setScope(match.id);
        return { ok: true, scope: match.id, label: match.name };
      },
    },
    {
      name: "trackerdo_navigate",
      title: "Navigate Page",
      description: `Navigates the TrackerDo app to any page route (${VALID_ROUTES.join(", ")}) with optional route parameters.`,
      category: "global",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          route: {
            type: "string",
            enum: VALID_ROUTES,
            description: "Target TrackerDo route path",
          },
          date: {
            type: "string",
            description: "Optional YYYY-MM-DD date when navigating to /worklog",
          },
          taskId: {
            type: "string",
            description: "Optional taskId to open in the Task Detail Drawer on /tasks",
          },
          tab: {
            type: "string",
            description:
              "Optional tab: 'details'|'devin' for /tasks, or 'live'|'devin'|'automations'|'schedules' for /agents",
          },
          sessionId: {
            type: "string",
            description: "Optional Devin sessionId to open on /tasks or /agents",
          },
        },
        required: ["route"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const route = String(args.route) as ValidRoute;
        if (!VALID_ROUTES.includes(route)) {
          throw new Error(`Invalid route "${route}". Allowed: ${VALID_ROUTES.join(", ")}`);
        }
        if (route === "/worklog") {
          const date =
            typeof args.date === "string" && args.date.trim() ? args.date.trim() : undefined;
          await navigate({ to: "/worklog", search: date ? { date } : {} });
        } else if (route === "/tasks") {
          const taskId = typeof args.taskId === "string" ? args.taskId : undefined;
          const tab = args.tab === "devin" || args.tab === "details" ? args.tab : undefined;
          const sessionId = typeof args.sessionId === "string" ? args.sessionId : undefined;
          await navigate({ to: "/tasks", search: { taskId, tab, sessionId } });
        } else if (route === "/agents") {
          const tab =
            args.tab === "live" ||
            args.tab === "devin" ||
            args.tab === "automations" ||
            args.tab === "schedules"
              ? args.tab
              : undefined;
          const sessionId = typeof args.sessionId === "string" ? args.sessionId : undefined;
          await navigate({ to: "/agents", search: { tab, sessionId } });
        } else {
          await navigate({ to: route });
        }
        return { ok: true, route };
      },
    },
    {
      name: "trackerdo_set_appearance",
      title: "Update Appearance",
      description:
        "Changes TrackerDo color theme (light, dark, system), app text zoom percentage (80 to 130 in steps of 5), or desktop sidebar collapsed state.",
      category: "global",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          theme: {
            type: "string",
            enum: ["light", "dark", "system"],
            description: "Color theme mode",
          },
          fontScale: {
            type: "number",
            minimum: 80,
            maximum: 130,
            description: "App text zoom percentage (80-130)",
          },
          resetFontScale: {
            type: "boolean",
            description: "Reset text zoom to 100%",
          },
          sidebarCollapsed: {
            type: "boolean",
            description: "Collapse or expand the desktop left sidebar",
          },
        },
        additionalProperties: false,
      },
      execute: (args) => {
        if (args.theme === "light" || args.theme === "dark" || args.theme === "system") {
          setTheme(args.theme as ThemeMode);
        }
        if (args.resetFontScale === true) {
          resetScale();
        } else if (typeof args.fontScale === "number") {
          setScale(args.fontScale);
        }
        if (typeof args.sidebarCollapsed === "boolean") {
          setSidebarCollapsed(args.sidebarCollapsed);
        }
        return {
          ok: true,
          theme: args.theme ?? theme,
          fontScale: args.resetFontScale ? 100 : (args.fontScale ?? scale),
          sidebarCollapsed:
            typeof args.sidebarCollapsed === "boolean" ? args.sidebarCollapsed : sidebarCollapsed,
        };
      },
    },
    {
      name: "trackerdo_manage_notifications",
      title: "Manage Notifications",
      description:
        "Lists in-app notifications, opens/closes the Notifications drawer, creates a self-reminder notification, marks one notification read, or marks all read.",
      category: "global",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "list",
              "open_drawer",
              "close_drawer",
              "create_reminder",
              "mark_read",
              "mark_all_read",
            ],
            description: "Notification operation to perform",
          },
          unreadOnly: {
            type: "boolean",
            description: "For 'list': return only unread notifications",
          },
          notificationId: {
            type: "string",
            description: "For 'mark_read': notification ID",
          },
          title: {
            type: "string",
            description: "For 'create_reminder': reminder title",
          },
          body: {
            type: "string",
            description: "For 'create_reminder': reminder body text",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const action = String(args.action);
        if (action === "open_drawer") {
          setNotificationsOpen(true);
          return { ok: true, open: true };
        }
        if (action === "close_drawer") {
          setNotificationsOpen(false);
          return { ok: true, open: false };
        }
        if (action === "list") {
          const data = await runApi((api) =>
            api.notifications.list({
              query: {
                unreadOnly: args.unreadOnly ? "true" : undefined,
                limit: "40",
              },
            }),
          );
          return {
            unreadCount: data.unreadCount,
            items: data.items.slice(0, 20).map((n) => ({
              id: n.id,
              kind: n.kind,
              title: n.title,
              body: n.body,
              isRead: n.isRead,
              createdAt: n.createdAt,
            })),
          };
        }
        if (action === "create_reminder") {
          const title = typeof args.title === "string" ? args.title.trim() : "";
          const body = typeof args.body === "string" ? args.body.trim() : "";
          if (!title) throw new Error("Reminder title is required");
          const created = await runApi((api) =>
            api.notifications.create({
              payload: { title, body: body || title, kind: "reminder" },
            }),
          );
          await queryClient.invalidateQueries({ queryKey: ["notifications"] });
          toast.success(`Reminder saved: ${created.title}`);
          return { ok: true, notification: created };
        }
        if (action === "mark_read") {
          const id = typeof args.notificationId === "string" ? args.notificationId.trim() : "";
          if (!id) throw new Error("notificationId is required");
          const updated = await runApi((api) =>
            api.notifications.markRead({ params: { id }, payload: { isRead: true } }),
          );
          await queryClient.invalidateQueries({ queryKey: ["notifications"] });
          return { ok: true, notification: updated };
        }
        if (action === "mark_all_read") {
          const res = await runApi((api) => api.notifications.markAllRead());
          await queryClient.invalidateQueries({ queryKey: ["notifications"] });
          toast.success("All notifications marked read");
          return res;
        }
        throw new Error(`Unsupported notifications action "${action}"`);
      },
    },
    {
      name: "trackerdo_control_spotify",
      title: "Control Spotify & Focus Sprint",
      description:
        "Reads Spotify playback/focus state, controls playback (play/pause/next/previous/volume), starts/pauses/stops Pomodoro Focus Sprints, opens the player, or logs current track/sprint to today's worklog.",
      category: "global",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "get_state",
              "play",
              "pause",
              "next",
              "previous",
              "set_volume",
              "open_player",
              "close_player",
              "start_focus_sprint",
              "toggle_sprint_pause",
              "stop_focus_sprint",
              "log_current_to_worklog",
            ],
          },
          volumePercent: {
            type: "number",
            minimum: 0,
            maximum: 100,
            description: "For 'set_volume': volume 0-100",
          },
          minutes: {
            type: "number",
            minimum: 5,
            maximum: 120,
            description: "For 'start_focus_sprint': duration in minutes (default 25)",
          },
          taskId: {
            type: "string",
            description: "Optional taskId to associate with a focus sprint",
          },
          taskTitle: {
            type: "string",
            description: "Optional task title for a focus sprint",
          },
          logToWorklog: {
            type: "boolean",
            description: "For 'stop_focus_sprint': also log sprint time to today's worklog",
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const action = String(args.action);
        if (action === "get_state") {
          return {
            connected: Boolean(spotify.state?.connected),
            authMode: spotify.state?.authMode ?? "embed",
            isPlaying: spotify.isPlaying,
            nowPlaying: spotify.state?.nowPlaying ?? null,
            sprint: spotify.sprint,
            playerOpen: spotify.playerOpen,
          };
        }
        if (action === "open_player") {
          spotify.setPlayerOpen(true);
          return { ok: true, playerOpen: true };
        }
        if (action === "close_player") {
          spotify.setPlayerOpen(false);
          return { ok: true, playerOpen: false };
        }
        if (action === "start_focus_sprint") {
          const minutes = typeof args.minutes === "number" ? args.minutes : 25;
          spotify.startFocusSprint({
            minutes,
            taskId: typeof args.taskId === "string" ? args.taskId : null,
            taskTitle: typeof args.taskTitle === "string" ? args.taskTitle : null,
          });
          return { ok: true, startedMinutes: minutes };
        }
        if (action === "toggle_sprint_pause") {
          spotify.toggleSprintPause();
          return { ok: true, paused: !spotify.sprint.paused };
        }
        if (action === "stop_focus_sprint") {
          await spotify.stopFocusSprint({ logToWorklog: Boolean(args.logToWorklog) });
          return { ok: true, stopped: true };
        }
        if (action === "log_current_to_worklog") {
          await spotify.logCurrentToWorklog({ kind: "track", addHoursToWorklog: false });
          return { ok: true, logged: true };
        }
        if (action === "play" || action === "pause" || action === "next" || action === "previous") {
          await spotify.controlPlayback({ action });
          return { ok: true, action };
        }
        if (action === "set_volume") {
          const volumePercent =
            typeof args.volumePercent === "number" ? Math.round(args.volumePercent) : 50;
          await spotify.controlPlayback({ action: "volume", volumePercent });
          return { ok: true, volumePercent };
        }
        throw new Error(`Unsupported Spotify action "${action}"`);
      },
    },
    {
      name: "trackerdo_control_mochi",
      title: "Control Mochi Buddy",
      description:
        "Reads Mochi cat buddy status & daily wellness counters, wakes or puts Mochi to sleep, or logs a glass of water / stretch break.",
      category: "global",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["get_status", "wake", "sleep", "log_water", "log_break"],
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      execute: (args) => {
        const action = String(args.action);
        const dateKey = todayIso();
        const wellness = loadMochiWellness(dateKey);

        if (action === "get_status") {
          return { enabled: mochiPrefs.enabled, wellness };
        }
        if (action === "wake") {
          onUpdateMochiPrefs((prev) => ({ ...prev, enabled: true }));
          return { ok: true, enabled: true };
        }
        if (action === "sleep") {
          onUpdateMochiPrefs((prev) => ({ ...prev, enabled: false }));
          return { ok: true, enabled: false };
        }
        if (action === "log_water") {
          const next = {
            ...wellness,
            waterCups: wellness.waterCups + 1,
            lastWaterAt: Date.now(),
          };
          saveMochiWellness(next);
          toast.success(`Logged water (${next.waterCups} today)`);
          return { ok: true, wellness: next };
        }
        if (action === "log_break") {
          const next = {
            ...wellness,
            breaksTaken: wellness.breaksTaken + 1,
            lastBreakAt: Date.now(),
          };
          saveMochiWellness(next);
          toast.success(`Logged micro-break (${next.breaksTaken} today)`);
          return { ok: true, wellness: next };
        }
        throw new Error(`Unsupported Mochi action "${action}"`);
      },
    },
    {
      name: "trackerdo_sign_out",
      title: "Sign Out",
      description: "Signs the user out of their current TrackerDo session.",
      category: "global",
      annotations: { consequentialHint: true },
      confirmMessage: "Sign out of your current TrackerDo session?",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: async () => {
        await onSignOut();
        return { ok: true, signedOut: true };
      },
    },
  ]);

  return null;
}
