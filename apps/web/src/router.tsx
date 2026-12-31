import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  useRouterState,
} from "@tanstack/react-router";
import { BrandMark } from "@trackerdo/ui";
import { toast } from "@ui-sdk/react/toast";
import { useEffect } from "react";
import { AppShell } from "./components/AppShell.js";
import { consumePendingOAuthAuth, identifyAnalyticsUser, trackPageView } from "./lib/analytics.js";
import { useSession } from "./lib/auth-client.js";
import { FEATURE_FLAGS } from "./lib/feature-flags.js";
import { dismissPwaSplash } from "./lib/pwa.js";
import { AgentsPage } from "./pages/AgentsPage.js";
import { AnalyticsPage } from "./pages/AnalyticsPage.js";
import { AuthPage, resolveSafeNextUrl } from "./pages/AuthPage.js";
import { BillingPage } from "./pages/BillingPage.js";
import { BrainPage } from "./pages/BrainPage.js";
import { CalendarPage } from "./pages/CalendarPage.js";
import { HomePage } from "./pages/HomePage.js";
import { IntegrationsPage } from "./pages/IntegrationsPage.js";
import { TasksPage } from "./pages/TasksPage.js";
import { TeamPage } from "./pages/TeamPage.js";
import { WorklogPage } from "./pages/WorklogPage.js";

function RootComponent() {
  const session = useSession();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const authUser = session.data?.user ?? null;

  useEffect(() => {
    if (session.isPending) return;
    dismissPwaSplash();
    if (authUser) {
      identifyAnalyticsUser(authUser.id);
      consumePendingOAuthAuth(authUser);

      if (pathname === "/verify-email" && typeof window !== "undefined") {
        const params = new URLSearchParams(window.location.search);
        if (params.get("verified") === "1") {
          toast.success("Email verified — welcome to TrackerDo!");
        }
        window.history.replaceState({}, "", "/");
        void router.navigate({ to: "/", replace: true });
        return;
      }

      // If an already-signed-in user was bounced here with ?next=https://mcp.trackerdo.com/oauth/...
      // redirect once back to the OAuth consent flow (with a short sessionStorage loop guard).
      const safeNext = resolveSafeNextUrl();
      if (safeNext && typeof window !== "undefined") {
        try {
          const parsedNext = new URL(safeNext);
          if (parsedNext.pathname.startsWith("/oauth/")) {
            const guardKey = `td_oauth_next:${safeNext}`;
            const lastAttempt = Number(window.sessionStorage.getItem(guardKey) ?? "0");
            if (!Number.isFinite(lastAttempt) || Date.now() - lastAttempt > 30_000) {
              window.sessionStorage.setItem(guardKey, String(Date.now()));
              window.location.assign(safeNext);
              return;
            }
          }
        } catch {
          // Ignore malformed next URL
        }
      }
    }
    trackPageView(pathname, Boolean(authUser));
  }, [session.isPending, authUser, pathname]);

  if (session.isPending) {
    return (
      <div className="min-h-dvh bg-[var(--surface-canvas)] flex flex-col items-center justify-center gap-5 px-6">
        <BrandMark />
        <output
          className="block w-full max-w-xs space-y-2.5"
          aria-busy="true"
          aria-label="Loading workspace"
        >
          <div className="h-2.5 w-3/4 mx-auto rounded-full bg-[var(--surface-muted)] animate-pulse" />
          <div className="h-2.5 w-1/2 mx-auto rounded-full bg-[var(--surface-muted)] animate-pulse" />
        </output>
      </div>
    );
  }

  if (
    pathname === "/reset-password" ||
    pathname === "/forgot-password" ||
    pathname === "/verify-email" ||
    !session.data?.user
  ) {
    return (
      <AuthPage
        isSignedIn={Boolean(session.data?.user)}
        onAuthenticated={async () => {
          await session.refetch();
        }}
      />
    );
  }

  return (
    <AppShell user={session.data.user}>
      <Outlet />
    </AppShell>
  );
}

function HomeRouteComponent() {
  const session = useSession();
  return <HomePage userName={session.data?.user?.name ?? "there"} />;
}

const rootRoute = createRootRoute({
  component: RootComponent,
});

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomeRouteComponent,
});

const worklogRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/worklog",
  validateSearch: (search: Record<string, unknown>): { date?: string } => ({
    date: typeof search.date === "string" ? search.date : undefined,
  }),
  component: WorklogPage,
});

const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calendar",
  component: CalendarPage,
});

const tasksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/tasks",
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    taskId?: string;
    tab?: "details" | "devin";
    sessionId?: string;
  } => ({
    taskId: typeof search.taskId === "string" && search.taskId.trim() ? search.taskId : undefined,
    tab: search.tab === "devin" || search.tab === "details" ? search.tab : undefined,
    sessionId:
      typeof search.sessionId === "string" && search.sessionId.trim()
        ? search.sessionId
        : undefined,
  }),
  component: TasksPage,
});

const integrationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/integrations",
  component: IntegrationsPage,
});

const billingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/billing",
  component: BillingPage,
});

const billingSuccessRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/billing/success",
  validateSearch: (search: Record<string, unknown>): { checkout_id?: string } => ({
    checkout_id:
      typeof search.checkout_id === "string" && search.checkout_id.trim()
        ? search.checkout_id
        : undefined,
  }),
  component: BillingPage,
});

const analyticsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/analytics",
  component: AnalyticsPage,
});

const brainRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/brain",
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    q?: string;
    thread?: string;
    tab?: "ask" | "updates" | "duplicates";
  } => ({
    q: typeof search.q === "string" && search.q.trim() ? search.q : undefined,
    thread: typeof search.thread === "string" && search.thread.trim() ? search.thread : undefined,
    tab:
      search.tab === "ask" || search.tab === "updates" || search.tab === "duplicates"
        ? search.tab
        : undefined,
  }),
  component: BrainPage,
});

const agentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/agents",
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    tab?: "live" | "bots" | "devin" | "automations" | "schedules";
    sessionId?: string;
    sessionId2?: string;
    botId?: string;
  } => ({
    tab:
      search.tab === "live" ||
      search.tab === "bots" ||
      search.tab === "devin" ||
      search.tab === "automations" ||
      search.tab === "schedules"
        ? search.tab
        : undefined,
    sessionId:
      typeof search.sessionId === "string" && search.sessionId.trim()
        ? search.sessionId
        : undefined,
    sessionId2:
      typeof search.sessionId2 === "string" && search.sessionId2.trim()
        ? search.sessionId2
        : undefined,
    botId: typeof search.botId === "string" && search.botId.trim() ? search.botId : undefined,
  }),
  component: AgentsPage,
});

function TeamRouteComponent() {
  if (!FEATURE_FLAGS.team) {
    return <Navigate to="/" replace />;
  }
  return <TeamPage />;
}

const teamRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/team",
  component: TeamRouteComponent,
});

const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/forgot-password",
  component: () => null,
});

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset-password",
  component: () => null,
});

const verifyEmailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/verify-email",
  component: () => null,
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  worklogRoute,
  calendarRoute,
  tasksRoute,
  integrationsRoute,
  billingRoute,
  billingSuccessRoute,
  analyticsRoute,
  brainRoute,
  agentsRoute,
  teamRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  verifyEmailRoute,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
