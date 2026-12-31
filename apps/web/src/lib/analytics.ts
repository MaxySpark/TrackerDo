/**
 * Google Tag Manager / GA4 analytics helper for TrackerDo Web App.
 *
 * Pushes structured, non-PII events onto `window.dataLayer` for GTM container
 * `GTM-WG8HFKC2`. Standard GA4 recommended event names (`sign_up`, `login`,
 * `page_view`, etc.) are used wherever applicable.
 */

export type AnalyticsParamValue = string | number | boolean | null | undefined;
export type AnalyticsParams = Record<string, AnalyticsParamValue>;

export interface AnalyticsEventMap {
  page_view: {
    page_path: string;
    page_location: string;
    page_title: string;
    authenticated: boolean;
  };
  user_identified: {
    user_id: string;
  };
  sign_up: {
    method: "email" | "google";
  };
  login: {
    method: "email" | "google";
  };
  logout: Record<string, never>;
  auth_oauth_started: {
    provider: "google";
    auth_mode: "signin" | "signup";
  };
  password_reset_requested: {
    is_resend: boolean;
  };
  password_reset_completed: Record<string, never>;
  verification_email_resent: Record<string, never>;
  worklog_saved: {
    source: "editor" | "quick_capture";
    hours_logged: number;
    mood: string;
    leave_duration: string;
    is_autosave: boolean;
  };
  leave_updated: {
    leave_duration: "none" | "half" | "full";
    leave_kind: "casual" | "sick" | "comp";
  };
  task_created: {
    status: string;
  };
  task_status_changed: {
    to_status: string;
  };
  task_linked_to_worklog: {
    source: "home" | "worklog" | "tasks";
    provider: string;
  };
  integration_connected: {
    provider: string;
    auth_type: "token" | "oauth" | "mcp";
  };
  integration_synced: {
    provider: string;
    full_sync?: boolean;
    items_synced?: number;
  };
  ai_brain_asked: {
    provider: string;
    citations_count: number;
  };
  ai_standup_generated: {
    source: "home" | "brain" | "worklog" | "calendar";
    provider: string;
  };
  export_downloaded: {
    format: "csv" | "xlsx";
    cache_status: string;
  };
  devin_session_started: {
    include_task_context: boolean;
    repos_count: number;
  };
  agent_schedule_created: {
    cadence: string;
    allow_slack: boolean;
    allow_devin: boolean;
  };
  agent_run_triggered: {
    trigger: "manual" | "ad_hoc";
    actions_count: number;
  };
  team_org_created: Record<string, never>;
}

export type AnalyticsEventName = keyof AnalyticsEventMap;

declare global {
  interface Window {
    dataLayer?: Array<Record<string, unknown> | IArguments>;
    gtag?: (...args: unknown[]) => void;
  }
}

const PENDING_OAUTH_KEY = "trackerdo:pending-oauth-auth";
const NEW_USER_WINDOW_MS = 2 * 60 * 1000;

let identifiedUserId: string | null = null;
let lastTrackedPageKey: string | null = null;

function pushDataLayer(payload: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  try {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push(payload);
  } catch {
    // Ignore storage/analytics runtime errors so UX is never disrupted.
  }
}

function cleanParams(params?: AnalyticsParams): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  if (!params) return out;
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export function trackEvent<K extends AnalyticsEventName>(
  event: K,
  params: AnalyticsEventMap[K],
): void {
  pushDataLayer({
    event,
    ...cleanParams(params as AnalyticsParams),
  });
}

export function trackPageView(pagePath: string, authenticated: boolean): void {
  if (typeof window === "undefined") return;
  const pageKey = `${authenticated ? "auth" : "anon"}:${pagePath}`;
  if (pageKey === lastTrackedPageKey) return;
  lastTrackedPageKey = pageKey;

  trackEvent("page_view", {
    page_path: pagePath,
    page_location: window.location.href,
    page_title: document.title || "TrackerDo",
    authenticated,
  });
}

export function identifyAnalyticsUser(userId: string): void {
  if (!userId || identifiedUserId === userId) return;
  identifiedUserId = userId;
  trackEvent("user_identified", { user_id: userId });
}

export function clearAnalyticsUser(): void {
  identifiedUserId = null;
  lastTrackedPageKey = null;
  pushDataLayer({ user_id: null });
}

export function markPendingOAuthAuth(provider: "google", intent: "signin" | "signup"): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      PENDING_OAUTH_KEY,
      JSON.stringify({ provider, intent, ts: Date.now() }),
    );
  } catch {
    // Ignore sessionStorage restrictions (e.g. private browsing).
  }
}

export function consumePendingOAuthAuth(user: {
  id: string;
  createdAt?: string | Date | number | null;
}): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.sessionStorage.getItem(PENDING_OAUTH_KEY);
    if (!raw) return;
    window.sessionStorage.removeItem(PENDING_OAUTH_KEY);

    const parsed = JSON.parse(raw) as {
      provider?: string;
      intent?: "signin" | "signup";
      ts?: number;
    };
    if (parsed.ts && Date.now() - parsed.ts > 15 * 60 * 1000) return;

    const method = parsed.provider === "google" ? "google" : "google";
    let isNewSignup = parsed.intent === "signup";
    if (user.createdAt) {
      const createdMs = new Date(user.createdAt).getTime();
      if (Number.isFinite(createdMs)) {
        isNewSignup = Date.now() - createdMs <= NEW_USER_WINDOW_MS;
      }
    }

    trackEvent(isNewSignup ? "sign_up" : "login", { method });
  } catch {
    // Ignore malformed storage entries.
  }
}
