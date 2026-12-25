import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { ActionSpinner, BrandMark, MarbleButton } from "@trackerdo/ui";
import { Button } from "@ui-sdk/react/button";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { toast } from "@ui-sdk/react/toast";
import {
  BarChart3,
  Bot,
  BrainCircuit,
  CalendarDays,
  CheckSquare,
  Clock,
  CreditCard,
  Download,
  FileEdit,
  Flame,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Search,
  SlidersHorizontal,
  Sun,
  Users,
  X,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { clearAnalyticsUser, trackEvent } from "../lib/analytics.js";
import { runApi } from "../lib/api-client.js";
import { signOut } from "../lib/auth-client.js";
import { FEATURE_FLAGS } from "../lib/feature-flags.js";
import { FontScaleControl, FontScaleMobileRow, useFontScale } from "../lib/font-scale.js";
import { loadMochiPrefs, type MochiPrefs, saveMochiPrefs } from "../lib/mochi-engine.js";
import { ProjectScopeProvider, useProjectScope } from "../lib/project-scope.js";
import { usePwaInstall } from "../lib/pwa.js";
import { SpotifyProvider } from "../lib/spotify-context.js";
import { ThemeMobileRow, ThemeToggle, useTheme } from "../lib/theme.js";
import {
  TimePreferencesControl,
  TimePreferencesMobileRow,
  TimePreferencesProvider,
  useTimePreferences,
} from "../lib/time-preferences.js";
import { LiveActivityPill, useLiveActivityQuery } from "./agents/LiveActivityPill.js";
import { getAgentActivityCounts } from "./agents/SyncActivityDrawer.js";
import { isChristmasWeek, MochiMiniAvatar } from "./mochi/MochiCatSvg.js";
import { MochiWorkBuddy } from "./mochi/MochiWorkBuddy.js";
import { NotificationBell } from "./NotificationBell.js";
import { SidebarBoardSwitcher, TopBarScopePill } from "./projects/BoardScopeSwitcher.js";
import { CreateProjectDrawer } from "./projects/CreateProjectDrawer.js";
import { QuickGuidePopover } from "./QuickGuidePopover.js";
import { QuickSearchDialog } from "./QuickSearchDialog.js";
import {
  SpotifyMobileHeaderTrigger,
  SpotifyMobileSheet,
  SpotifySidebarDock,
} from "./spotify/SpotifyMiniPlayer.js";
import { GlobalWebMcpBridge } from "./webmcp/GlobalWebMcpBridge.js";
import { WebMcpStatusTrigger } from "./webmcp/WebMcpInspectorModal.js";

interface NavItem {
  label: string;
  to: string;
  icon: typeof LayoutDashboard;
  badge?: string;
  badgeTone?: "violet" | "emerald" | "neutral";
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

const ROUTE_META: Record<string, { title: string; subtitle: string }> = {
  "/": {
    title: "Overview",
    subtitle: "Today's pulse — log quick bullets, link tasks, and draft your standup",
  },
  "/worklog": {
    title: "Daily Worklog",
    subtitle: "Write today's notes, link PRs or tickets, and log your hours",
  },
  "/calendar": {
    title: "Calendar & Leave",
    subtitle: "Track monthly attendance, logged days, and time off",
  },
  "/tasks": {
    title: "Tasks",
    subtitle: "Track personal tasks and synced work from GitHub, Jira, and Google Tasks",
  },
  "/analytics": {
    title: "Analytics & Exports",
    subtitle: "Review monthly hours, streaks, and download CSV or Excel reports",
  },
  "/brain": {
    title: "AI Brain",
    subtitle: "Ask anything across your past worklogs, tasks, and connected tools",
  },
  "/agents": {
    title: "Agents",
    subtitle: "Monitor running AI sessions and automate daily briefings",
  },
  "/team": {
    title: "Team Hub",
    subtitle: "Async standups, pulse check-ins, and manager notes",
  },
  "/integrations": {
    title: "Integrations",
    subtitle: "Connect your tools in one click to sync tasks, PRs, and Slack updates",
  },
  "/billing": {
    title: "Billing & Plan",
    subtitle: "Manage your TrackerDo Pro subscription, invoices, and Polar Customer Portal",
  },
  "/billing/success": {
    title: "Billing & Plan",
    subtitle: "Subscription confirmation and Polar billing status",
  },
};

export interface AppShellProps {
  user: {
    id: string;
    name: string;
    email: string;
    image?: string | null;
  };
  children: ReactNode;
}

function SidebarContent({
  pathname,
  user,
  streakDays,
  daysLogged,
  taskCount,
  integrationBadge,
  activeRunsCount,
  todayLogged,
  scopedBoardTag,
  showSpotifyDock = false,
  canInstallPwa,
  installingPwa,
  signingOut,
  onInstallPwa,
  onNavigate,
  onOpenQuickSearch,
  onSignOut,
}: {
  pathname: string;
  user: AppShellProps["user"];
  streakDays: number;
  daysLogged: number;
  taskCount: number;
  integrationBadge?: string;
  activeRunsCount: number;
  todayLogged: boolean;
  scopedBoardTag?: string | null;
  showSpotifyDock?: boolean;
  canInstallPwa?: boolean;
  installingPwa?: boolean;
  signingOut?: boolean;
  onInstallPwa?: () => void;
  onNavigate: (to: string) => void;
  onOpenQuickSearch: () => void;
  onSignOut: () => Promise<void>;
}) {
  const isTeamMode = FEATURE_FLAGS.team && pathname.startsWith("/team");

  const navGroups: NavGroup[] = [
    {
      title: "WORKSPACE",
      items: [
        { label: "Overview", to: "/", icon: LayoutDashboard },
        {
          label: "Daily Worklog",
          to: "/worklog",
          icon: FileEdit,
          badge: todayLogged ? "Done" : "Today",
          badgeTone: todayLogged ? "emerald" : "neutral",
        },
        {
          label: "Calendar & Leave",
          to: "/calendar",
          icon: CalendarDays,
          badge: daysLogged > 0 ? String(daysLogged) : undefined,
        },
        {
          label: "Tasks",
          to: "/tasks",
          icon: CheckSquare,
          badge: taskCount > 0 ? String(taskCount) : undefined,
        },
      ],
    },
    {
      title: "INSIGHTS",
      items: [
        { label: "Analytics", to: "/analytics", icon: BarChart3 },
        {
          label: "AI Brain",
          to: "/brain",
          icon: BrainCircuit,
        },
        {
          label: "Agents",
          to: "/agents",
          icon: Bot,
          badge: activeRunsCount > 0 ? String(activeRunsCount) : undefined,
          badgeTone: activeRunsCount > 0 ? "violet" : undefined,
        },
      ],
    },
    {
      title: FEATURE_FLAGS.team ? "TEAM & APPS" : "APPS",
      items: [
        ...(FEATURE_FLAGS.team ? [{ label: "Team Hub", to: "/team", icon: Users }] : []),
        {
          label: "Integrations",
          to: "/integrations",
          icon: Plug,
          badge: integrationBadge,
        },
        {
          label: "Billing",
          to: "/billing",
          icon: CreditCard,
        },
      ],
    },
  ];

  const initials = user.name
    .split(/\s+/)
    .map((p) => p[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="flex h-full flex-col justify-between bg-[var(--surface-sidebar)]">
      <div className="flex flex-col min-h-0 flex-1">
        {/* Aligned 56px Brand Header matching Top Bar */}
        <div className="h-14 shrink-0 px-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <Button
            type="button"
            aria-label="Go to Overview"
            onClick={() => onNavigate("/")}
            className="text-left cursor-pointer focus-visible:outline-none"
          >
            <BrandMark />
          </Button>
        </div>

        <div className="p-3 space-y-4 overflow-y-auto overscroll-contain flex-1">
          {/* Personal / Team Workspace Switcher (concentric: 6px inner + 4px padding = 10px) */}
          <div className="space-y-2">
            {FEATURE_FLAGS.team && (
              <fieldset
                aria-label="Workspace mode"
                className="grid grid-cols-2 gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1 border-0 m-0"
              >
                <Button
                  type="button"
                  aria-label="Switch to Personal workspace"
                  onClick={() => onNavigate("/")}
                  className={`rounded-[6px] py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                    !isTeamMode
                      ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  Personal
                </Button>
                <Button
                  type="button"
                  aria-label="Switch to Team workspace"
                  onClick={() => onNavigate("/team")}
                  className={`rounded-[6px] py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                    isTeamMode
                      ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  Team
                </Button>
              </fieldset>
            )}

            {/* Compact Personal Project / Board Scope Switcher */}
            {!isTeamMode && <SidebarBoardSwitcher />}
          </div>

          {/* Quick Search Overlay Trigger */}
          <Button
            type="button"
            aria-label="Open quick search"
            onClick={onOpenQuickSearch}
            className="w-full flex items-center justify-between gap-2 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2.5 pe-2 py-2 text-xs text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] transition-[border-color,color] duration-150 cursor-pointer"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <Search className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">Quick search…</span>
            </span>
            <kbd className="rounded bg-[var(--surface-card)] border border-[var(--border-default)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)] shrink-0">
              ⌘K
            </kbd>
          </Button>

          {/* Navigation Groups */}
          <nav aria-label="Workspace navigation" className="space-y-4">
            {navGroups.map((group) => (
              <div key={group.title} className="space-y-0.5">
                <div className="flex items-center justify-between px-2.5 pb-1">
                  <span className="mono-label">{group.title}</span>
                  {scopedBoardTag &&
                    (group.title === "WORKSPACE" || group.title === "INSIGHTS") && (
                      <span className="rounded px-1.5 py-0.25 font-mono text-[9px] font-semibold uppercase tracking-wide bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] truncate max-w-[100px]">
                        {scopedBoardTag}
                      </span>
                    )}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const active = pathname === item.to;
                  return (
                    <Button
                      key={item.to}
                      type="button"
                      aria-label={`Navigate to ${item.label}`}
                      onClick={() => onNavigate(item.to)}
                      aria-current={active ? "page" : undefined}
                      className={`group relative w-full flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-2.5 lg:py-2 text-[13px] transition-colors cursor-pointer ${
                        active
                          ? "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] font-semibold"
                          : "text-[var(--text-secondary)] font-medium hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      <span className="inline-flex items-center gap-2.5 min-w-0">
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            active
                              ? "text-[var(--accent-brand)]"
                              : "text-[var(--text-muted)] group-hover:text-[var(--text-primary)]"
                          }`}
                          aria-hidden="true"
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.badge && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold shrink-0 ${
                            item.badgeTone === "violet"
                              ? "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                              : item.badgeTone === "emerald"
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25"
                                : active
                                  ? "bg-[var(--accent-brand)] text-white"
                                  : "bg-[var(--surface-muted)] text-[var(--text-secondary)]"
                          }`}
                        >
                          {item.badge}
                        </span>
                      )}
                    </Button>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>
      </div>

      {/* Pinned Account & Streak Footer */}
      <div className="border-t border-[var(--border-subtle)] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2.5 bg-[var(--surface-sidebar-footer)]">
        {canInstallPwa && onInstallPwa && (
          <button
            type="button"
            disabled={installingPwa}
            aria-busy={installingPwa || undefined}
            onClick={onInstallPwa}
            className="w-full flex items-center justify-center gap-2 rounded-[8px] border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-brand-text)] active:scale-[0.98] disabled:opacity-70 transition-[background-color,transform] duration-150 cursor-pointer [-webkit-tap-highlight-color:transparent]"
          >
            {installingPwa ? (
              <ActionSpinner size="sm" />
            ) : (
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{installingPwa ? "Installing…" : "Install TrackerDo App"}</span>
          </button>
        )}

        {showSpotifyDock && <SpotifySidebarDock />}

        <ThemeMobileRow />

        <FontScaleMobileRow />

        <TimePreferencesMobileRow />

        <div className="flex items-center justify-between rounded-[8px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-3 py-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
            <Flame className="h-3.5 w-3.5 text-[var(--accent-brand)]" aria-hidden="true" />
            <span>Streak</span>
          </span>
          <span className="rounded-full bg-emerald-500/15 border border-emerald-500/25 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums">
            {streakDays} {streakDays === 1 ? "day" : "days"}
          </span>
        </div>

        {import.meta.env.DEV && <WebMcpStatusTrigger />}

        <div className="flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-2.5 min-w-0">
            {user.image ? (
              <img
                src={user.image}
                alt={user.name}
                width={32}
                height={32}
                referrerPolicy="no-referrer"
                className="h-8 w-8 shrink-0 rounded-full object-cover outline outline-1 -outline-offset-1 outline-[var(--image-outline)]"
              />
            ) : (
              <div
                aria-hidden="true"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--accent-brand)] text-white text-xs font-bold"
              >
                {initials || "TD"}
              </div>
            )}
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                {user.name}
              </div>
              <div className="truncate text-[11px] text-[var(--text-muted)]">{user.email}</div>
            </div>
          </div>
          <Button
            type="button"
            disabled={signingOut}
            aria-busy={signingOut || undefined}
            onClick={() => void onSignOut()}
            aria-label="Sign out"
            title="Sign out"
            data-agent-confirm="Sign out of your TrackerDo session?"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-70 transition-colors cursor-pointer"
          >
            {signingOut ? (
              <ActionSpinner size="md" />
            ) : (
              <LogOut className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}

const SIDEBAR_COLLAPSED_STORAGE_KEY = "trackerdo-sidebar-collapsed";

function readStoredSidebarCollapsed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function CompactDisplayControls({ className = "" }: { className?: string }) {
  const { resolvedTheme } = useTheme();
  const { scale, isDefault } = useFontScale();
  const displayClass = /\bhidden\b/.test(className) ? "" : "inline-flex";

  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Display settings (${resolvedTheme} theme, ${scale}% text size)`}
        title={`Display: ${resolvedTheme} theme · ${scale}% text size`}
        data-agent-action="display-settings-menu"
        className={`${displayClass} h-8 items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-muted)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent] ${
          isDefault ? "w-8" : "ps-2 pe-2.5"
        } ${className}`}
      >
        {resolvedTheme === "dark" ? (
          <Moon
            className="h-3.5 w-3.5 shrink-0"
            strokeWidth={1.75}
            absoluteStrokeWidth
            aria-hidden="true"
          />
        ) : (
          <Sun
            className="h-3.5 w-3.5 shrink-0"
            strokeWidth={1.75}
            absoluteStrokeWidth
            aria-hidden="true"
          />
        )}
        {!isDefault && (
          <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--accent-brand-text)]">
            {scale}%
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="z-50 w-[min(272px,calc(100vw-24px))] rounded-[14px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-3.5 overscroll-contain origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:translate-y-1 data-ending-style:scale-[0.98] motion-reduce:transition-none"
      >
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <SlidersHorizontal
              className="h-3.5 w-3.5 text-[var(--accent-brand)]"
              strokeWidth={1.75}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            <PopoverTitle className="text-xs font-bold text-[var(--text-primary)]">
              Display
            </PopoverTitle>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-[var(--text-secondary)]">Theme</span>
            <ThemeToggle />
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-2.5">
            <span className="text-xs font-medium text-[var(--text-secondary)]">Text size</span>
            <FontScaleControl />
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function AppShell(props: AppShellProps) {
  return (
    <TimePreferencesProvider>
      <ProjectScopeProvider>
        <AppShellInner {...props} />
      </ProjectScopeProvider>
    </TimePreferencesProvider>
  );
}

function AppShellInner({ user, children }: AppShellProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeProject, queryProjectId } = useProjectScope();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isRouteLoading = useRouterState({ select: (s) => s.status === "pending" });
  const mutatingCount = useIsMutating();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(readStoredSidebarCollapsed);
  const [installingPwa, setInstallingPwa] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [mochiPrefs, setMochiPrefs] = useState<MochiPrefs>(() => loadMochiPrefs());
  const { canInstall, promptInstall } = usePwaInstall();
  const showGlobalActivity = mutatingCount > 0 || isRouteLoading || signingOut;

  const openQuickSearch = useCallback(() => {
    setDrawerOpen(false);
    setQuickSearchOpen(true);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuickSearchOpen((prev) => !prev);
        return;
      }
      if (event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName?.toLowerCase();
        const editable =
          tag === "input" ||
          tag === "textarea" ||
          tag === "select" ||
          Boolean(target?.isContentEditable);
        if (!editable) {
          event.preventDefault();
          setQuickSearchOpen(true);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const setSidebarCollapsedPersisted = useCallback((next: boolean) => {
    setSidebarCollapsed(next);
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const updateMochiPrefs = useCallback((updater: (prev: MochiPrefs) => MochiPrefs) => {
    setMochiPrefs((prev) => {
      const next = updater(prev);
      saveMochiPrefs(next);
      return next;
    });
  }, []);

  const { workdayTodayIso: today, monthIso: month } = useTimePreferences();

  const statsQuery = useQuery({
    queryKey: ["worklogs", "stats", month, queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.worklogs.stats({
          query: queryProjectId ? { month, projectId: queryProjectId } : { month },
        }),
      ),
  });

  const todayLogQuery = useQuery({
    queryKey: ["worklogs", "byDate", today, queryProjectId ?? "all"],
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      try {
        return await runApi((api) =>
          api.worklogs.getByDate({
            params: { date: today },
            query: queryProjectId ? { projectId: queryProjectId } : {},
          }),
        );
      } catch {
        return null;
      }
    },
  });

  const tasksQuery = useQuery({
    queryKey: ["tasks", "list"],
    queryFn: () => runApi((api) => api.tasks.list({ query: {} })),
  });

  const integrationsQuery = useQuery({
    queryKey: ["integrations", "list"],
    queryFn: () => runApi((api) => api.integrations.list()),
  });

  const notificationsQuery = useQuery({
    queryKey: ["notifications", "list"],
    queryFn: () => runApi((api) => api.notifications.list({ query: { limit: "40" } })),
    refetchInterval: 20_000,
  });

  const liveActivityQuery = useLiveActivityQuery();
  const activeRunsCount = getAgentActivityCounts(liveActivityQuery.data).totalAgentActive;

  const stats = statsQuery.data;
  const unreadNotifications = notificationsQuery.data?.unreadCount ?? 0;
  const todayHours = stats?.dailyHours.find((d) => d.date === today)?.hours ?? 0;
  const todayLogged = todayHours > 0;
  const meta = ROUTE_META[pathname] ?? { title: "Overview", subtitle: "" };

  const scopedTaskCount = activeProject
    ? tasksQuery.data
      ? tasksQuery.data.filter((t) => t.projectId === activeProject.id).length
      : activeProject.openTaskCount + activeProject.doneTaskCount
    : (tasksQuery.data?.length ?? 0);
  const totalIntegrationsCount = integrationsQuery.data?.length ?? 0;
  const globalIntegrationsCount = (integrationsQuery.data ?? []).filter(
    (i) => (i.scope ?? "global") === "global",
  ).length;
  const integrationBadge = activeProject
    ? `${activeProject.boundIntegrationCount}${globalIntegrationsCount > 0 ? `+${globalIntegrationsCount}` : ""}`
    : totalIntegrationsCount > 0
      ? String(totalIntegrationsCount)
      : undefined;
  const scopedBoardTag = activeProject ? activeProject.name.slice(0, 12) : null;

  const primaryBottomPaths = new Set(["/", "/worklog", "/tasks", "/calendar"]);
  const isMoreRouteActive = !primaryBottomPaths.has(pathname);
  const isFixedViewportRoute = pathname === "/tasks" || pathname === "/agents";

  const handleNavigate = (to: string) => {
    setDrawerOpen(false);
    void navigate({ to });
  };

  const handleInstallPwa = async () => {
    setInstallingPwa(true);
    try {
      const installed = await promptInstall();
      if (installed) {
        setDrawerOpen(false);
        toast.success("TrackerDo installed");
      }
    } finally {
      setInstallingPwa(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await signOut();
      trackEvent("logout", {});
      clearAnalyticsUser();
      queryClient.clear();
      toast.info("Signed out");
      window.location.href = "/";
    } catch {
      setSigningOut(false);
      toast.error("Could not sign out");
    }
  };

  return (
    <SpotifyProvider>
      <GlobalWebMcpBridge
        user={user}
        pathname={pathname}
        today={today}
        todayHours={todayHours}
        todayLogged={todayLogged}
        streakDays={stats?.currentStreak ?? 0}
        daysLogged={stats?.daysLogged ?? 0}
        taskCount={tasksQuery.data?.length ?? 0}
        integrationCount={integrationsQuery.data?.length ?? 0}
        unreadNotifications={unreadNotifications}
        activeRunsCount={activeRunsCount}
        sidebarCollapsed={sidebarCollapsed}
        setSidebarCollapsed={setSidebarCollapsedPersisted}
        notificationsOpen={notificationsOpen}
        setNotificationsOpen={setNotificationsOpen}
        mochiPrefs={mochiPrefs}
        onUpdateMochiPrefs={updateMochiPrefs}
        onSignOut={handleSignOut}
      />
      <div
        className={`min-h-dvh w-full flex bg-[var(--surface-canvas)] text-[var(--text-body)] ${
          isFixedViewportRoute ? "split-pane:h-dvh split-pane:overflow-hidden" : ""
        }`}
      >
        {/* Global Top Action & Navigation Activity Bar */}
        <div
          aria-hidden="true"
          className={`pointer-events-none fixed inset-x-0 top-0 z-50 h-[2.5px] overflow-hidden transition-opacity duration-200 ${
            showGlobalActivity ? "opacity-100" : "opacity-0"
          }`}
        >
          <div className="trackerdo-activity-bar h-full w-1/2 rounded-full bg-gradient-to-r from-transparent via-[var(--accent-brand)] to-[#6ee7b7]" />
        </div>

        {/* Full-Height Flush Left Navigation Rail (Desktop, collapsible for wider Kanban view) */}
        <aside
          className={`hidden ${sidebarCollapsed ? "lg:hidden" : "lg:block"} w-[clamp(228px,15.75rem,296px)] shrink-0 border-r border-[var(--border-default)] bg-[var(--surface-sidebar)] sticky top-0 h-dvh`}
        >
          <SidebarContent
            pathname={pathname}
            user={user}
            streakDays={stats?.currentStreak ?? 0}
            daysLogged={stats?.daysLogged ?? 0}
            taskCount={scopedTaskCount}
            integrationBadge={integrationBadge}
            activeRunsCount={activeRunsCount}
            todayLogged={todayLogged}
            scopedBoardTag={scopedBoardTag}
            showSpotifyDock
            canInstallPwa={canInstall}
            installingPwa={installingPwa}
            signingOut={signingOut}
            onInstallPwa={() => void handleInstallPwa()}
            onNavigate={handleNavigate}
            onOpenQuickSearch={openQuickSearch}
            onSignOut={handleSignOut}
          />
        </aside>

        {/* Full-Width Right Workspace Column */}
        <div
          className={`flex-1 min-w-0 flex flex-col min-h-dvh overflow-x-clip ${
            isFixedViewportRoute
              ? "split-pane:min-h-0 split-pane:h-full split-pane:overflow-hidden"
              : ""
          }`}
        >
          {/* Sticky Top App Bar with Notch Safe Area */}
          <header className="sticky top-0 z-20 shrink-0 w-full max-w-full border-b border-[var(--border-default)] bg-[var(--surface-header)] backdrop-blur-md pt-[env(safe-area-inset-top)] select-none">
            <div className="h-14 px-3 sm:px-5 lg:px-6 xl:px-7 flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
                <button
                  type="button"
                  aria-label="Go to overview"
                  onClick={() => handleNavigate("/")}
                  className="lg:hidden shrink-0 cursor-pointer active:scale-95 transition-transform [-webkit-tap-highlight-color:transparent]"
                >
                  <BrandMark compact />
                </button>
                <Button
                  type="button"
                  onClick={toggleSidebarCollapsed}
                  aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                  aria-pressed={sidebarCollapsed}
                  title={sidebarCollapsed ? "Show sidebar" : "Hide sidebar for wider workspace"}
                  className="hidden lg:inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent]"
                >
                  {sidebarCollapsed ? (
                    <PanelLeftOpen
                      className="h-4 w-4"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  ) : (
                    <PanelLeftClose
                      className="h-4 w-4"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  )}
                </Button>
                <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-1">
                  <div className="min-w-0 flex flex-col justify-center">
                    <h1 className="sr-only sm:not-sr-only sm:whitespace-nowrap sm:overflow-hidden sm:text-ellipsis sm:text-sm font-bold text-[var(--text-primary)] tracking-[-0.015em] leading-tight">
                      {meta.title}
                    </h1>
                    <p
                      title={meta.subtitle}
                      className="hidden md:block truncate text-[11px] font-normal text-[var(--text-muted)] leading-snug"
                    >
                      {meta.subtitle}
                    </p>
                  </div>
                  {(!FEATURE_FLAGS.team || !pathname.startsWith("/team")) && (
                    <div
                      className={
                        sidebarCollapsed ? "inline-flex shrink-0" : "inline-flex shrink-0 lg:hidden"
                      }
                    >
                      <TopBarScopePill />
                    </div>
                  )}
                  <TimePreferencesControl />
                </div>
              </div>

              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <Button
                  type="button"
                  onClick={openQuickSearch}
                  aria-label="Open quick search"
                  title="Quick search (⌘K or /)"
                  className={`${
                    sidebarCollapsed ? "inline-flex" : "inline-flex lg:hidden"
                  } h-8 w-8 shrink-0 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-muted)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent]`}
                >
                  <Search className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </Button>
                <LiveActivityPill />
                <SpotifyMobileHeaderTrigger />
                <Button
                  type="button"
                  aria-label={mochiPrefs.enabled ? "Put Mochi buddy to sleep" : "Wake Mochi buddy"}
                  aria-pressed={mochiPrefs.enabled}
                  title={
                    mochiPrefs.enabled ? "Mochi is awake (click to nap)" : "Wake Mochi work buddy"
                  }
                  onClick={() => updateMochiPrefs((prev) => ({ ...prev, enabled: !prev.enabled }))}
                  className={`relative inline-flex h-8 w-8 sm:w-auto shrink-0 items-center justify-center sm:gap-1.5 rounded-[8px] border sm:px-2 text-xs font-medium transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent] ${
                    mochiPrefs.enabled
                      ? "border-[var(--accent-brand)]/25 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                      : "border-[var(--border-default)] bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <MochiMiniAvatar
                    sleeping={!mochiPrefs.enabled}
                    santaHat={isChristmasWeek() && mochiPrefs.festiveHat !== false}
                    className="h-[18px] w-[18px]"
                  />
                  <span className="hidden xl:inline">Mochi</span>
                  <span
                    aria-hidden="true"
                    className={`hidden sm:inline-block size-1.5 rounded-full ${
                      mochiPrefs.enabled ? "bg-emerald-500" : "bg-[var(--text-muted)]/50"
                    }`}
                  />
                </Button>

                <div
                  title={todayLogged ? `${todayHours}h logged today` : "0h logged today"}
                  className="hidden md:inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2 pe-2.5 text-xs font-semibold text-[var(--text-secondary)] tabular-nums"
                >
                  <Clock
                    className={`h-3.5 w-3.5 shrink-0 ${
                      todayLogged
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-amber-500 dark:text-amber-400"
                    }`}
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <span>
                    {todayHours}h<span className="sr-only"> logged today</span>
                  </span>
                </div>

                {pathname !== "/worklog" && (
                  <span className="hidden sm:inline-flex">
                    <MarbleButton
                      variant="primary"
                      size="sm"
                      onClick={() => void navigate({ to: "/worklog", search: { date: today } })}
                    >
                      <FileEdit
                        className="h-3.5 w-3.5"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <span>{todayLogged ? "Edit Today's Log" : "Write Today's Log"}</span>
                    </MarbleButton>
                  </span>
                )}

                <NotificationBell open={notificationsOpen} onOpenChange={setNotificationsOpen} />
                <QuickGuidePopover />

                <span
                  aria-hidden="true"
                  className="hidden sm:block h-4 w-px bg-[var(--border-default)] mx-0.5"
                />

                {/* Compact Display popover on sm–xl (13"–14" laptops); inline controls on 2xl+ */}
                <CompactDisplayControls className="hidden sm:inline-flex 2xl:hidden" />

                <FontScaleControl className="hidden 2xl:inline-flex" />

                <ThemeToggle className="hidden 2xl:inline-flex" />
              </div>
            </div>
          </header>

          {/* Fluid Workspace Content (with Mobile Bottom Tab Bar clearance) */}
          <main
            className={`flex-1 w-full scroll-pt-14 px-3.5 pt-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] sm:px-5 sm:pt-4 lg:px-6 lg:pt-4 xl:px-7 ${
              isFixedViewportRoute
                ? "lg:pb-4 split-pane:min-h-0 split-pane:flex split-pane:flex-col split-pane:overflow-hidden split-pane:pb-0"
                : "lg:pb-4"
            }`}
          >
            <div
              className={`w-full ${
                isFixedViewportRoute
                  ? "split-pane:flex-1 split-pane:min-h-0 split-pane:flex split-pane:flex-col"
                  : ""
              }`}
            >
              {children}
            </div>
          </main>
        </div>

        {/* Native-Style Mobile Bottom Tab Bar */}
        <nav
          aria-label="Mobile navigation"
          data-mobile-bottom-nav=""
          className="lg:hidden fixed inset-x-0 bottom-0 z-30 border-t border-[var(--border-default)] bg-[var(--surface-header)] backdrop-blur-md pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] select-none transition-[transform,opacity] duration-150 ease-out motion-reduce:transition-none"
        >
          <div className="grid grid-cols-5 h-16 [@media(max-height:460px)]:h-12">
            {[
              { label: "Home", to: "/", icon: LayoutDashboard },
              { label: "Worklog", to: "/worklog", icon: FileEdit, showDot: todayLogged },
              { label: "Tasks", to: "/tasks", icon: CheckSquare },
              { label: "Calendar", to: "/calendar", icon: CalendarDays },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = pathname === tab.to;
              return (
                <button
                  key={tab.to}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => handleNavigate(tab.to)}
                  className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] transition-[color,transform] duration-150 active:scale-95 cursor-pointer [-webkit-tap-highlight-color:transparent] ${
                    active ? "text-[var(--accent-brand-text)]" : "text-[var(--text-secondary)]"
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute top-0 inset-x-4 h-[2px] rounded-b-full bg-[var(--accent-brand)]"
                    />
                  )}
                  <span className="relative inline-flex">
                    <Icon
                      className="size-[21px]"
                      strokeWidth={active ? 2.2 : 1.75}
                      aria-hidden="true"
                    />
                    {tab.showDot && (
                      <span
                        aria-hidden="true"
                        className="absolute -right-1 -top-0.5 size-2 rounded-full bg-emerald-500 ring-2 ring-[var(--surface-sidebar)]"
                      />
                    )}
                  </span>
                  <span
                    className={`text-[11px] leading-none ${active ? "font-semibold" : "font-medium"}`}
                  >
                    {tab.label}
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              aria-label="Open more navigation"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
              className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] transition-[color,transform] duration-150 active:scale-95 cursor-pointer [-webkit-tap-highlight-color:transparent] ${
                isMoreRouteActive || drawerOpen
                  ? "text-[var(--accent-brand-text)]"
                  : "text-[var(--text-secondary)]"
              }`}
            >
              {isMoreRouteActive && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 inset-x-4 h-[2px] rounded-b-full bg-[var(--accent-brand)]"
                />
              )}
              <span className="relative inline-flex">
                <Menu
                  className="size-[21px]"
                  strokeWidth={isMoreRouteActive || drawerOpen ? 2.2 : 1.75}
                  aria-hidden="true"
                />
              </span>
              <span
                className={`text-[11px] leading-none ${
                  isMoreRouteActive || drawerOpen ? "font-semibold" : "font-medium"
                }`}
              >
                More
              </span>
            </button>
          </div>
        </nav>

        {/* Mobile Navigation Drawer */}
        <Drawer open={drawerOpen} onOpenChange={setDrawerOpen} side="left">
          <DrawerBackdrop className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]" />
          <DrawerContent className="fixed inset-y-0 left-0 z-50 w-[82vw] max-w-[304px] h-dvh bg-[var(--surface-sidebar)] border-r border-[var(--border-default)] pt-[env(safe-area-inset-top)] flex flex-col shadow-xl">
            <div className="sr-only">
              <DrawerTitle>Workspace navigation</DrawerTitle>
            </div>
            <div className="relative flex-1 overflow-hidden">
              <DrawerClose
                aria-label="Close navigation menu"
                className="absolute right-3 top-2.5 z-10 inline-flex size-9 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <X className="size-4" aria-hidden="true" />
              </DrawerClose>
              <SidebarContent
                pathname={pathname}
                user={user}
                streakDays={stats?.currentStreak ?? 0}
                daysLogged={stats?.daysLogged ?? 0}
                taskCount={scopedTaskCount}
                integrationBadge={integrationBadge}
                activeRunsCount={activeRunsCount}
                todayLogged={todayLogged}
                scopedBoardTag={scopedBoardTag}
                canInstallPwa={canInstall}
                installingPwa={installingPwa}
                signingOut={signingOut}
                onInstallPwa={() => void handleInstallPwa()}
                onNavigate={handleNavigate}
                onOpenQuickSearch={openQuickSearch}
                onSignOut={handleSignOut}
              />
            </div>
          </DrawerContent>
        </Drawer>

        <MochiWorkBuddy
          today={today}
          userName={user.name}
          stats={stats}
          tasks={tasksQuery.data ?? []}
          integrations={integrationsQuery.data ?? []}
          unreadNotifications={unreadNotifications}
          todayLog={todayLogQuery.data}
          todayHours={todayHours}
          todayLogged={todayLogged}
          prefs={mochiPrefs}
          onUpdatePrefs={updateMochiPrefs}
        />

        <SpotifyMobileSheet />
        <CreateProjectDrawer />
        <QuickSearchDialog
          open={quickSearchOpen}
          onOpenChange={setQuickSearchOpen}
          tasks={tasksQuery.data ?? []}
        />
      </div>
    </SpotifyProvider>
  );
}
