import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type {
  ExternalTask,
  ImportedMeetingSummary,
  ImportMeetingTasksResult,
  IntegrationConnection,
  IntegrationProvider,
  McpAuthHeaderFormat,
  SyncGitHubResult,
} from "@trackerdo/api-contract";
import { EmptyStateCard, MarbleButton, MarbleCard, StatusPill } from "@trackerdo/ui";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  GitPullRequest,
  History,
  KeyRound,
  Mic,
  Plug,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { AlexaDrawerContent, AlexaTile } from "../components/AlexaDrawerContent.js";
import { useLiveActivityQuery } from "../components/agents/LiveActivityPill.js";
import {
  getAgentActivityCounts,
  openSyncActivityDrawer,
} from "../components/agents/SyncActivityDrawer.js";
import {
  COMPACT_INPUT_CLASS,
  FIELD_INPUT_CLASS,
  formatEndpointHost,
  formatRelativeSyncTime,
  IntegrationSelect,
  IntegrationSwitch,
  ProviderTile,
  SecretFieldInput,
  type SelectOption,
} from "../components/IntegrationControls.js";
import { BoardIntegrationsSection } from "../components/projects/BoardIntegrationsSection.js";
import { SlackBotDrawerContent } from "../components/SlackBotDrawerContent.js";
import { trackEvent } from "../lib/analytics.js";
import { runApi } from "../lib/api-client.js";
import { API_BASE_URL } from "../lib/auth-client.js";
import { FEATURE_FLAGS } from "../lib/feature-flags.js";
import { useProjectScope } from "../lib/project-scope.js";
import { useWebMcpPageContext, useWebMcpTools, webMcpRegistry } from "../lib/webmcp/index.js";

const IS_DEV = import.meta.env.DEV;

type NativeProviderKey = "github" | "jira" | "gtasks" | "devin" | "t3code" | "slack" | "spotify";
type ViewFilter = "all" | "connected" | "available" | "mcp";

type ActiveDrawer =
  | { kind: "native"; provider: NativeProviderKey }
  | { kind: "new-mcp" }
  | { kind: "mcp-settings"; connectionId: string }
  | { kind: "alexa" }
  | { kind: "slack-bot"; integrationId?: string | null }
  | null;

interface MeetingImportProgress {
  integrationId: string;
  scanned: number;
  totalFound: number;
  tasksImported: number;
}

interface NativeProviderSpec {
  key: NativeProviderKey;
  tier: "core" | "advanced";
  name: string;
  category: string;
  description: string;
  capabilities: string[];
  oauthEnabled: boolean;
  tokenLabel: string;
  tokenPlaceholder: string;
  tokenCreateUrl: string;
  tokenCreateLabel: string;
  secondaryTokenUrl?: string;
  secondaryTokenLabel?: string;
  oauthAppCreateUrl?: string;
  needsSiteUrl?: boolean;
  needsEmail?: boolean;
  needsOrgId?: boolean;
  needsDefaultTarget?: boolean;
  optionalBaseUrlLabel?: string;
  optionalBaseUrlPlaceholder?: string;
  isDevin?: boolean;
}

const GITHUB_WINDOW_OPTIONS: SelectOption[] = [
  { value: "7", label: "Last 7 days" },
  { value: "14", label: "Last 14 days" },
  { value: "30", label: "Last 30 days" },
  { value: "60", label: "Last 60 days" },
  { value: "90", label: "Last 90 days" },
];

const MEETING_WINDOW_OPTIONS: SelectOption[] = [
  { value: "7", label: "Last 7 days" },
  { value: "14", label: "Last 14 days" },
  { value: "30", label: "Last 30 days" },
  { value: "60", label: "Last 60 days" },
  { value: "90", label: "Last 90 days" },
  { value: "180", label: "Last 6 months" },
  { value: "365", label: "All (Last 365 days)" },
];

function isRawAuthMcpEndpoint(url: string): boolean {
  return /^https?:\/\/mcp\.(?:[a-z0-9-]+\.)?sprinto\.com(?:\/|$)/i.test(url.trim());
}

function authModeLabel(mode: IntegrationConnection["authMode"]): string {
  if (mode === "oauth") return "OAuth 2.1";
  if (mode === "token") return "API Key";
  return "Open";
}

function providerShortName(provider: IntegrationProvider): string {
  switch (provider) {
    case "github":
      return "GitHub";
    case "jira":
      return "Jira Cloud";
    case "gtasks":
      return "Google Tasks";
    case "devin":
      return "Devin AI";
    case "t3code":
      return "T3 Code";
    case "slack":
      return "Slack";
    case "spotify":
      return "Spotify";
    case "mcp":
      return "Custom MCP";
  }
}

export function IntegrationsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeProject, projects } = useProjectScope();
  const liveActivityQuery = useLiveActivityQuery(activeProject?.id);
  const syncCounts = getAgentActivityCounts(liveActivityQuery.data);

  const [viewFilter, setViewFilter] = useState<ViewFilter>("all");
  const [drawer, setDrawer] = useState<ActiveDrawer>(null);
  const [manualTokenExpanded, setManualTokenExpanded] = useState(false);
  const [disconnectTarget, setDisconnectTarget] = useState<IntegrationConnection | null>(null);
  const [syncingTargetId, setSyncingTargetId] = useState<string | "all" | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [providerAccountLabel, setProviderAccountLabel] = useState("");
  const [providerScope, setProviderScope] = useState<"global" | "project">("global");
  const [providerSiteUrl, setProviderSiteUrl] = useState("");
  const [providerEmail, setProviderEmail] = useState("");
  const [providerOrgId, setProviderOrgId] = useState("");
  const [providerDefaultTarget, setProviderDefaultTarget] = useState("");
  const [providerSigningSecret, setProviderSigningSecret] = useState("");
  const [providerToken, setProviderToken] = useState("");
  const [mcpMode, setMcpMode] = useState<"oauth" | "token">("oauth");
  const [mcpAuthFormat, setMcpAuthFormat] = useState<McpAuthHeaderFormat>("bearer");
  const mcpAuthFormatManualRef = useRef(false);
  const [mcpScope, setMcpScope] = useState<"global" | "project">("global");
  const [displayName, setDisplayName] = useState("");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [toolName, setToolName] = useState("");
  const [authHeader, setAuthHeader] = useState("");
  const [meetingFilter, setMeetingFilter] = useState("");
  const [meetingDays, setMeetingDays] = useState(30);
  const [includeTranscript, setIncludeTranscript] = useState(true);
  const [meetingFullSync, setMeetingFullSync] = useState(false);
  const [importProgress, setImportProgress] = useState<MeetingImportProgress | null>(null);
  const [lastMeetingImport, setLastMeetingImport] = useState<ImportMeetingTasksResult | null>(null);
  const stopImportRef = useRef(false);
  const [ghSelectedRepo, setGhSelectedRepo] = useState("__all__");
  const [ghDays, setGhDays] = useState(30);
  const [ghIncludeIssues, setGhIncludeIssues] = useState(true);
  const [ghFullSync, setGhFullSync] = useState(false);
  const [lastGitHubSync, setLastGitHubSync] = useState<SyncGitHubResult | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connectedProvider = params.get("connected");
    const connectedName = params.get("name");
    const oauthError = params.get("oauth_error");

    if (connectedProvider) {
      toast.success(
        connectedName
          ? `Connected "${connectedName}" via OAuth!`
          : `Connected ${connectedProvider.toUpperCase()} via OAuth!`,
      );
      void queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
      void queryClient.invalidateQueries({ queryKey: ["project-bindings"] });
      if (connectedProvider === "slack") {
        void queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
        void queryClient.invalidateQueries({ queryKey: ["agents", "slack-targets"] });
      }
      window.history.replaceState({}, "", "/integrations");
    } else if (oauthError) {
      toast.error(oauthError);
      window.history.replaceState({}, "", "/integrations");
    }
  }, [queryClient]);

  const integrationsQuery = useQuery({
    queryKey: ["integrations", "list"],
    queryFn: () => runApi((api) => api.integrations.list()),
  });

  const providersMetaQuery = useQuery({
    queryKey: ["integrations", "providers"],
    queryFn: () => runApi((api) => api.integrations.providers()),
  });

  const alexaStatusQuery = useQuery({
    queryKey: ["alexa", "status"],
    queryFn: () => runApi((api) => api.alexa.status()),
  });

  const slackBotStatusQuery = useQuery({
    queryKey: ["slack-bot", "status", "default"],
    queryFn: () => runApi((api) => api.slackBot.status({ query: {} })),
  });

  const resetNativeForm = () => {
    setProviderSiteUrl("");
    setProviderEmail("");
    setProviderOrgId("");
    setProviderDefaultTarget("");
    setProviderSigningSecret("");
    setProviderToken("");
  };

  const defaultProviderLabel = (provider: NativeProviderKey): string =>
    provider === "github"
      ? "GitHub Issues & PRs"
      : provider === "jira"
        ? "Jira Cloud"
        : provider === "devin"
          ? "Devin AI"
          : provider === "t3code"
            ? "T3 Code"
            : provider === "slack"
              ? "Slack"
              : provider === "spotify"
                ? "Spotify Focus"
                : "Google Tasks";

  const openNativeDrawer = (
    provider: NativeProviderKey,
    opts?: {
      existing?: IntegrationConnection;
      presetLabel?: string;
      presetScope?: "global" | "project";
      expandManualToken?: boolean;
    },
  ) => {
    resetNativeForm();
    setManualTokenExpanded(Boolean(opts?.expandManualToken || opts?.existing));
    if (opts?.existing) {
      setProviderAccountLabel(opts.existing.displayName);
      if (provider === "slack" && opts.existing.slackMeta?.defaultTarget) {
        setProviderDefaultTarget(opts.existing.slackMeta.defaultTarget);
      }
      setProviderScope(
        provider === "spotify"
          ? "global"
          : opts.existing.scope === "project"
            ? "project"
            : "global",
      );
    } else if (opts?.presetLabel !== undefined) {
      setProviderAccountLabel(opts.presetLabel);
      setProviderScope(
        provider === "spotify"
          ? "global"
          : (opts.presetScope ?? (activeProject ? "project" : "global")),
      );
    } else {
      setProviderAccountLabel(
        provider !== "spotify" && activeProject
          ? `${providerShortName(provider)} — ${activeProject.name}`
          : "",
      );
      setProviderScope(provider !== "spotify" && activeProject ? "project" : "global");
    }
    setDrawer({ kind: "native", provider });
  };

  const openNewMcpDrawer = () => {
    setDisplayName("");
    setEndpointUrl("");
    setToolName("");
    setAuthHeader("");
    setMcpMode("oauth");
    setMcpAuthFormat("bearer");
    mcpAuthFormatManualRef.current = false;
    setMcpScope(activeProject ? "project" : "global");
    setDrawer({ kind: "new-mcp" });
  };

  const copyValue = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
      toast.success("Copied to clipboard");
      setTimeout(() => {
        setCopiedText((cur) => (cur === text ? null : cur));
      }, 1800);
    } catch {
      toast.error("Could not copy to clipboard");
    }
  };

  const connectNativeMutation = useMutation({
    mutationFn: (provider: NativeProviderKey) => {
      const defaultLabel =
        provider === "github"
          ? "GitHub Issues & PRs"
          : provider === "jira"
            ? "Jira Cloud"
            : provider === "devin"
              ? "Devin AI"
              : provider === "t3code"
                ? "T3 Code"
                : provider === "slack"
                  ? "Slack"
                  : provider === "spotify"
                    ? "Spotify Focus"
                    : "Google Tasks";
      const label = providerAccountLabel.trim() || defaultLabel;
      const effectiveScope =
        provider === "spotify" ? "global" : activeProject ? providerScope : "global";
      return runApi((api) =>
        api.integrations.connectProvider({
          payload: {
            provider,
            displayName: label,
            scope: effectiveScope,
            ownerProjectId: effectiveScope === "project" && activeProject ? activeProject.id : null,
            endpointUrl: providerSiteUrl.trim() || undefined,
            email: providerEmail.trim() || undefined,
            orgId: providerOrgId.trim() || undefined,
            defaultTarget: providerDefaultTarget.trim() || undefined,
            signingSecret:
              provider === "slack" ? providerSigningSecret.trim() || undefined : undefined,
            token: providerToken.trim() || undefined,
          },
        }),
      );
    },
    onSuccess: async (created) => {
      trackEvent("integration_connected", {
        provider: created.provider,
        auth_type: "token",
      });
      setDrawer(null);
      setProviderAccountLabel("");
      setProviderScope("global");
      resetNativeForm();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["integrations", "list"] }),
        queryClient.invalidateQueries({ queryKey: ["projects"] }),
        queryClient.invalidateQueries({ queryKey: ["slack-bot"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "slack-targets"] }),
        queryClient.invalidateQueries({ queryKey: ["spotify", "state"] }),
      ]);
      toast.success(`Connected ${created.displayName}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to connect provider");
    },
  });

  const t3CodeOAuthMutation = useMutation({
    mutationFn: (opts: {
      displayName: string;
      endpointUrl: string;
      scope: "global" | "project";
      ownerProjectId: string | null;
    }) =>
      runApi((api) =>
        api.integrations.startMcpOAuth({
          payload: {
            provider: "t3code",
            displayName: opts.displayName.trim() || "T3 Code",
            endpointUrl: opts.endpointUrl.trim(),
            scope: opts.scope,
            ownerProjectId: opts.ownerProjectId,
          },
        }),
      ),
    onSuccess: async (res) => {
      if (res.requiresOAuth && res.authUrl) {
        trackEvent("integration_connected", { provider: "t3code", auth_type: "oauth" });
        toast.info("Redirecting to T3 Code OAuth approval…");
        window.location.href = res.authUrl;
        return;
      }
      trackEvent("integration_connected", { provider: "t3code", auth_type: "mcp" });
      setDrawer(null);
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.success("Connected T3 Code workspace!");
    },
    onError: (err) => {
      toast.error(
        err instanceof Error
          ? `${err.message} — verify your T3 Connect /mcp URL or connect with a Bearer token.`
          : "Could not start T3 Code OAuth login",
      );
    },
  });

  const devinMcpLoginMutation = useMutation({
    mutationFn: (opts?: {
      displayName?: string;
      scope?: "global" | "project";
      ownerProjectId?: string | null;
    }) => {
      const baseLabel = opts?.displayName?.trim() || "Devin AI";
      const mcpLabel = /\(mcp\)$/i.test(baseLabel) ? baseLabel : `${baseLabel} (MCP)`;
      return runApi((api) =>
        api.integrations.startMcpOAuth({
          payload: {
            displayName: mcpLabel,
            endpointUrl: meta?.devinMcpUrl || "https://mcp.devin.ai/mcp",
            scope: opts?.scope ?? "global",
            ownerProjectId: opts?.ownerProjectId ?? null,
          },
        }),
      );
    },
    onSuccess: async (res) => {
      if (res.requiresOAuth && res.authUrl) {
        trackEvent("integration_connected", { provider: "devin", auth_type: "oauth" });
        toast.info("Redirecting to Devin OAuth login…");
        window.location.href = res.authUrl;
        return;
      }
      trackEvent("integration_connected", { provider: "devin", auth_type: "mcp" });
      setDrawer(null);
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.success("Connected Devin MCP!");
    },
    onError: (err) => {
      toast.error(
        err instanceof Error
          ? `${err.message} — you can also connect Devin with an API Key.`
          : "Could not start Devin OAuth login",
      );
      openNativeDrawer("devin");
    },
  });

  const startMcpOAuthMutation = useMutation({
    mutationFn: () => {
      const effectiveScope = activeProject ? mcpScope : "global";
      return runApi((api) =>
        api.integrations.startMcpOAuth({
          payload: {
            displayName:
              displayName.trim() ||
              (() => {
                try {
                  return new URL(endpointUrl.trim()).hostname;
                } catch {
                  return "Remote MCP";
                }
              })(),
            endpointUrl: endpointUrl.trim(),
            toolName: toolName.trim() || undefined,
            scope: effectiveScope,
            ownerProjectId: effectiveScope === "project" && activeProject ? activeProject.id : null,
          },
        }),
      );
    },
    onSuccess: async (res) => {
      if (res.requiresOAuth && res.authUrl) {
        trackEvent("integration_connected", { provider: "mcp", auth_type: "oauth" });
        toast.info("Redirecting to MCP OAuth login…");
        window.location.href = res.authUrl;
        return;
      }
      trackEvent("integration_connected", { provider: "mcp", auth_type: "mcp" });
      setDrawer(null);
      setDisplayName("");
      setEndpointUrl("");
      setToolName("");
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.success(
        `Connected "${res.integration?.displayName ?? "MCP server"}" (${
          res.integration?.availableTools.length ?? 0
        } tools discovered)`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not start MCP OAuth login");
    },
  });

  const createMcpMutation = useMutation({
    mutationFn: () => {
      const effectiveScope = activeProject ? mcpScope : "global";
      const trimmedAuth = authHeader.trim();
      return runApi((api) =>
        api.integrations.createMcp({
          payload: {
            displayName: displayName.trim(),
            endpointUrl: endpointUrl.trim(),
            toolName: toolName.trim(),
            authHeader: trimmedAuth || undefined,
            authHeaderFormat: trimmedAuth ? mcpAuthFormat : undefined,
            scope: effectiveScope,
            ownerProjectId: effectiveScope === "project" && activeProject ? activeProject.id : null,
          },
        }),
      );
    },
    onSuccess: async (created) => {
      trackEvent("integration_connected", {
        provider: created.provider,
        auth_type: "mcp",
      });
      setDrawer(null);
      setDisplayName("");
      setEndpointUrl("");
      setToolName("");
      setAuthHeader("");
      setMcpAuthFormat("bearer");
      mcpAuthFormatManualRef.current = false;
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
      await queryClient.invalidateQueries({ queryKey: ["project-bindings"] });
      toast.success(
        created.availableTools.length > 0
          ? `Registered MCP server "${created.displayName}" (${created.availableTools.length} ${created.availableTools.length === 1 ? "tool" : "tools"} discovered)`
          : `Registered MCP server "${created.displayName}"`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to register MCP server");
    },
  });

  const discoverToolsMutation = useMutation({
    mutationFn: (id: string) =>
      runApi((api) => api.integrations.discoverMcpTools({ params: { id } })),
    onSuccess: async (res) => {
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.success(
        `Discovered ${res.tools.length} MCP ${res.tools.length === 1 ? "tool" : "tools"}`,
      );
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.error(err instanceof Error ? err.message : "Failed to discover MCP tools");
    },
  });

  const planMcpSyncMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.integrations.planMcpSync({ params: { id } })),
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      const plan = updated.syncPlan;
      if (plan?.mode === "tasks" && plan.steps.length > 0) {
        toast.success(
          `Configured Smart Sync (${plan.steps.length} ${plan.steps.length === 1 ? "tool" : "tools"}) for "${updated.displayName}"`,
        );
      } else {
        toast.success(`Configured "${updated.displayName}" as AI Brain only (no background sync)`);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to auto-detect MCP sync plan");
    },
  });

  const reconnectMcpOAuthMutation = useMutation({
    mutationFn: (conn: IntegrationConnection) => {
      if (!conn.endpointUrl) {
        throw new Error("MCP endpoint URL is missing.");
      }
      return runApi((api) =>
        api.integrations.startMcpOAuth({
          payload: {
            displayName: conn.displayName,
            endpointUrl: conn.endpointUrl as string,
            toolName: conn.toolName ?? undefined,
          },
        }),
      );
    },
    onSuccess: async (res) => {
      if (res.requiresOAuth && res.authUrl) {
        toast.info("Redirecting to MCP OAuth login…");
        window.location.href = res.authUrl;
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.success(`Reconnected "${res.integration?.displayName ?? "MCP server"}"`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not restart MCP OAuth login");
    },
  });

  const updateToolMutation = useMutation({
    mutationFn: ({ id, nextTool }: { id: string; nextTool: string }) =>
      runApi((api) =>
        api.integrations.updateTool({
          params: { id },
          payload: { toolName: nextTool },
        }),
      ),
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.success(
        updated.toolName === "__brain_only__"
          ? "Set to AI Brain only (task sync skipped)"
          : updated.toolName === "__ai_mcp_sync__"
            ? "Switched to Smart AI Sync Plan"
            : updated.toolName === "__meeting_tasks__"
              ? "Switched to Meeting Summary + Transcript AI"
              : `Switched sync tool to "${updated.toolName}"`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update tool");
    },
  });

  const setBrainSearchMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      runApi((api) =>
        api.integrations.setBrainSearch({
          params: { id },
          payload: { enabled },
        }),
      ),
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.success(
        updated.aiBrainEnabled !== false
          ? `AI Brain live search enabled for "${updated.displayName}"`
          : `AI Brain live search paused for "${updated.displayName}"`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to update AI Brain setting");
    },
  });

  const importMeetingsMutation = useMutation({
    mutationFn: async (id: string) => {
      stopImportRef.current = false;
      let offset = 0;
      let totalScanned = 0;
      let totalFound = 0;
      const taskMap = new Map<string, ExternalTask>();
      const allMeetings: ImportedMeetingSummary[] = [];
      let lastRes: ImportMeetingTasksResult | null = null;

      setImportProgress({
        integrationId: id,
        scanned: 0,
        totalFound: 0,
        tasksImported: 0,
      });

      for (let batch = 0; batch < 40; batch++) {
        if (stopImportRef.current) break;

        const res = await runApi((api) =>
          api.integrations.importMeetingTasks({
            params: { id },
            payload: {
              days: meetingDays,
              meetingQuery: meetingFilter.trim() || undefined,
              offset,
              maxMeetings: 5,
              includeTranscript,
              fullSync: meetingFullSync || undefined,
            },
          }),
        );

        lastRes = res;
        totalFound = res.totalMeetingsFound;
        totalScanned += res.meetingsScanned;
        for (const m of res.meetings) allMeetings.push(m);
        for (const t of res.tasks) taskMap.set(t.id, t);

        setImportProgress({
          integrationId: id,
          scanned: totalScanned,
          totalFound,
          tasksImported: taskMap.size,
        });

        void queryClient.invalidateQueries({ queryKey: ["tasks"] });

        if (!res.hasMore || res.nextOffset === null || res.meetingsScanned === 0) {
          break;
        }
        offset = res.nextOffset;
      }

      if (!lastRes) {
        throw new Error("No meetings matched the selected window.");
      }

      return {
        ...lastRes,
        totalMeetingsFound: totalFound,
        meetingsScanned: totalScanned,
        tasksImported: taskMap.size,
        meetings: allMeetings,
        tasks: Array.from(taskMap.values()),
      };
    },
    onSettled: () => {
      setImportProgress(null);
      stopImportRef.current = false;
    },
    onSuccess: async (res) => {
      setLastMeetingImport(res);
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.success(
        `Imported ${res.tasksImported} ${res.tasksImported === 1 ? "task" : "tasks"} from ${res.meetingsScanned} ${res.serverName} ${res.meetingsScanned === 1 ? "meeting" : "meetings"}`,
      );
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.error(err instanceof Error ? err.message : "Failed to import meeting tasks");
    },
  });

  const syncGitHubMutation = useMutation({
    mutationFn: (id: string) => {
      const repos = ghSelectedRepo && ghSelectedRepo !== "__all__" ? [ghSelectedRepo.trim()] : [];
      return runApi((api) =>
        api.integrations.syncGitHub({
          params: { id },
          payload: {
            days: ghDays,
            repos: repos.length > 0 ? repos : undefined,
            includeIssues: ghIncludeIssues,
            fullSync: ghFullSync || undefined,
          },
        }),
      );
    },
    onSuccess: async (res) => {
      trackEvent("integration_synced", {
        provider: "github",
        full_sync: ghFullSync,
        items_synced: res.prsSynced + res.issuesSynced,
      });
      setLastGitHubSync(res);
      await queryClient.invalidateQueries({ queryKey: ["tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      const removedSuffix =
        res.prsRemoved && res.prsRemoved > 0
          ? ` · removed ${res.prsRemoved} non-authored ${res.prsRemoved === 1 ? "PR" : "PRs"}`
          : "";
      toast.success(
        `Synced ${res.prsSynced} PRs & ${res.issuesSynced} issues${res.login ? ` for @${res.login}` : ""}${res.autoLinkedCount > 0 ? ` (${res.autoLinkedCount} auto-linked)` : ""}${removedSuffix}`,
      );
    },
    onError: (err) => {
      void queryClient.invalidateQueries({ queryKey: ["integrations", "list"] });
      toast.error(err instanceof Error ? err.message : "Failed to sync GitHub PRs");
    },
  });

  const pruneGitHubPrsMutation = useMutation({
    mutationFn: (id: string) =>
      runApi((api) => api.integrations.pruneGitHubPrs({ params: { id } })),
    onSuccess: async (res) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
      ]);
      if (res.removedCount > 0) {
        toast.success(
          `Removed ${res.removedCount} ${res.removedCount === 1 ? "PR" : "PRs"} not authored by ${res.login ? `@${res.login}` : "you"}`,
        );
      } else {
        toast.info("No non-authored GitHub PRs found on your board.");
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to clean up GitHub PRs");
    },
  });

  const syncMutation = useMutation({
    mutationFn: async ({
      provider,
      integrationId,
      targetId,
    }: {
      provider?: IntegrationProvider;
      integrationId?: string;
      targetId: string | "all";
    }) => {
      setSyncingTargetId(targetId);
      const started = await runApi((api) =>
        api.integrations.triggerSync({
          payload: {
            ...(provider ? { provider } : {}),
            ...(integrationId ? { integrationId } : {}),
          },
        }),
      );

      // Poll workflow status until terminal state so the UI reflects real sync results & errors
      let finalStatus: {
        status: string;
        error: string | null;
        tasksSynced?: number;
        failedCount?: number;
        failures?: ReadonlyArray<{ displayName: string; error: string }>;
      } | null = null;

      for (let attempt = 0; attempt < 35; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 1200 : 2000));
        try {
          const check = await runApi((api) =>
            api.integrations.syncStatus({ params: { workflowId: started.workflowId } }),
          );
          finalStatus = check;
          if (
            check.status === "complete" ||
            check.status === "errored" ||
            check.status === "terminated"
          ) {
            break;
          }
        } catch {
          // Workflow may still be initializing; keep polling briefly
        }
      }

      return { workflowId: started.workflowId, finalStatus };
    },
    onSettled: () => {
      setSyncingTargetId(null);
    },
    onSuccess: async ({ workflowId, finalStatus }, vars) => {
      trackEvent("integration_synced", {
        provider: vars.provider ?? "all",
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["integrations", "list"] }),
        queryClient.invalidateQueries({ queryKey: ["notifications"] }),
      ]);

      if (!finalStatus) {
        toast.info(`Sync still running in background (${workflowId.slice(0, 12)})`);
        return;
      }

      if (finalStatus.status === "errored" || finalStatus.status === "terminated") {
        toast.error(finalStatus.error || "Background sync workflow failed.");
        return;
      }

      const failures = finalStatus.failures ?? [];
      if (failures.length > 0) {
        const first = failures[0];
        const summary =
          failures.length === 1 && first
            ? `${first.displayName}: ${first.error}`
            : `${failures.length} sources failed (${failures.map((f) => f.displayName).join(", ")}). See details below.`;
        toast.error(summary);
        return;
      }

      const count = finalStatus.tasksSynced ?? 0;
      toast.success(
        count > 0
          ? `Sync complete — pulled ${count} ${count === 1 ? "item" : "items"}`
          : "Sync complete — already up to date",
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to start sync");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.integrations.remove({ params: { id } })),
    onSuccess: async (_res, deletedId) => {
      setDisconnectTarget(null);
      setDrawer((cur) =>
        cur?.kind === "mcp-settings" && cur.connectionId === deletedId ? null : cur,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["integrations", "list"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "slack-targets"] }),
        queryClient.invalidateQueries({ queryKey: ["spotify", "state"] }),
      ]);
      toast.success("Integration disconnected");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to disconnect integration");
    },
  });

  const handleMcpSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!endpointUrl.trim()) return;
    if (mcpMode === "oauth") {
      startMcpOAuthMutation.mutate();
    } else {
      if (!displayName.trim()) {
        toast.error("Please enter a display name for this MCP server.");
        return;
      }
      createMcpMutation.mutate();
    }
  };

  const connected = integrationsQuery.data ?? [];
  const meta = providersMetaQuery.data;

  useWebMcpPageContext("/integrations", "Integrations", {
    viewFilter,
    drawerKind: drawer?.kind ?? null,
    connectedCount: connected.length,
    alexaLinked: Boolean(alexaStatusQuery.data?.linked),
    slackBotLinked: Boolean(slackBotStatusQuery.data?.linked),
  });

  useWebMcpTools("page-integrations", [
    {
      name: "trackerdo_integrations_list",
      title: "List Integrations",
      description:
        "Returns all connected integrations (provider, displayName, authMode, status, lastSyncedAt, aiBrainEnabled — never exposes tokens/secrets) plus Alexa and Slack Bot status.",
      category: "integrations",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        viewFilter,
        connections: connected.map((c) => ({
          id: c.id,
          provider: c.provider,
          displayName: c.displayName,
          status: c.status,
          authMode: c.authMode,
          endpointUrl: c.endpointUrl,
          toolName: c.toolName,
          aiBrainEnabled: c.aiBrainEnabled,
          lastSyncedAt: c.lastSyncedAt,
          availableToolsCount: c.availableTools.length,
        })),
        alexa: alexaStatusQuery.data
          ? { linked: alexaStatusQuery.data.linked, prefs: alexaStatusQuery.data.prefs }
          : null,
        slackBot: slackBotStatusQuery.data
          ? {
              linked: slackBotStatusQuery.data.linked,
              slackUserId: slackBotStatusQuery.data.slackUserId,
              prefs: slackBotStatusQuery.data.prefs,
            }
          : null,
      }),
    },
    {
      name: "trackerdo_integrations_set_filter",
      title: "Filter Integrations Grid",
      description: "Changes the Integrations page filter (all, connected, available, mcp).",
      category: "integrations",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          filter: { type: "string", enum: ["all", "connected", "available", "mcp"] },
        },
        required: ["filter"],
        additionalProperties: false,
      },
      execute: (args) => {
        const next = args.filter as ViewFilter;
        setViewFilter(next);
        return { ok: true, filter: next };
      },
    },
    {
      name: "trackerdo_integrations_open_drawer",
      title: "Open or Close Integration Drawer",
      description:
        "Opens a provider configuration drawer (github, jira, gtasks, devin, slack, spotify, new-mcp, mcp-settings, alexa, slack-bot) or closes it.",
      category: "integrations",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          target: {
            type: "string",
            enum: [
              "github",
              "jira",
              "gtasks",
              "devin",
              "slack",
              "spotify",
              "new-mcp",
              "mcp-settings",
              "alexa",
              "slack-bot",
              "close",
            ],
          },
          connectionId: {
            type: "string",
            description: "Required when target='mcp-settings'",
          },
        },
        required: ["target"],
        additionalProperties: false,
      },
      execute: (args) => {
        const target = String(args.target);
        if (target === "close") {
          setDrawer(null);
          return { ok: true, drawer: null };
        }
        if (target === "new-mcp") {
          openNewMcpDrawer();
          return { ok: true, drawer: "new-mcp" };
        }
        if (target === "alexa" || target === "slack-bot") {
          setDrawer({ kind: target });
          return { ok: true, drawer: target };
        }
        if (target === "mcp-settings") {
          const connectionId = String(args.connectionId ?? "");
          if (!connectionId) throw new Error("connectionId is required for mcp-settings.");
          setDrawer({ kind: "mcp-settings", connectionId });
          return { ok: true, drawer: "mcp-settings", connectionId };
        }
        openNativeDrawer(target as NativeProviderKey);
        return { ok: true, drawer: target };
      },
    },
    {
      name: "trackerdo_integrations_sync",
      title: "Sync Integration or All Sources",
      description:
        "Triggers a background sync for all sources, a specific provider/integrationId, or a GitHub PR sync.",
      category: "integrations",
      inputSchema: {
        type: "object",
        properties: {
          provider: {
            type: "string",
            enum: ["github", "jira", "gtasks", "mcp"],
          },
          integrationId: { type: "string" },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const integrationId =
          typeof args.integrationId === "string" ? args.integrationId.trim() : undefined;
        const provider = args.provider as IntegrationProvider | undefined;
        await syncMutation.mutateAsync({
          provider,
          integrationId,
          targetId: integrationId ?? provider ?? "all",
        });
        return { ok: true, provider: provider ?? "all", integrationId: integrationId ?? null };
      },
    },
    {
      name: "trackerdo_integrations_mcp_controls",
      title: "Manage Custom MCP Server",
      description:
        "Discovers MCP tools, changes the active sync tool, or toggles AI Brain live search for an MCP server.",
      category: "integrations",
      inputSchema: {
        type: "object",
        properties: {
          connectionId: { type: "string" },
          action: { type: "string", enum: ["discover_tools", "set_sync_tool", "set_brain_search"] },
          toolName: { type: "string", description: "Required for set_sync_tool" },
          brainEnabled: { type: "boolean", description: "Required for set_brain_search" },
        },
        required: ["connectionId", "action"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const id = String(args.connectionId);
        const action = String(args.action);
        if (action === "discover_tools") {
          return await discoverToolsMutation.mutateAsync(id);
        }
        if (action === "set_sync_tool") {
          const nextTool = String(args.toolName ?? "").trim();
          if (!nextTool) throw new Error("toolName is required.");
          return await updateToolMutation.mutateAsync({ id, nextTool });
        }
        return await setBrainSearchMutation.mutateAsync({
          id,
          enabled: Boolean(args.brainEnabled),
        });
      },
    },
    {
      name: "trackerdo_integrations_disconnect",
      title: "Disconnect Integration",
      description: "Disconnects an existing integration connection (requires user confirmation).",
      category: "integrations",
      annotations: { destructiveHint: true, consequentialHint: true },
      confirmMessage: (args) => {
        const found = connected.find((c) => c.id === String(args.connectionId));
        return `Disconnect integration "${found?.displayName ?? String(args.connectionId)}"?`;
      },
      inputSchema: {
        type: "object",
        properties: {
          connectionId: { type: "string" },
        },
        required: ["connectionId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const id = String(args.connectionId);
        await deleteMutation.mutateAsync(id);
        return { ok: true, disconnectedId: id };
      },
    },
    {
      name: "trackerdo_integrations_slack_approvals",
      title: "Manage Slack Approvals & Auto-Updates",
      description:
        "Lists pending approval requests, decides an approval (requires confirmation), or lists/runs/deletes scheduled Slack Auto-Updates.",
      category: "integrations",
      confirmMessage: (args) => {
        const act = String(args.action ?? "");
        if (act === "decide_approval") {
          return `Mark approval ${String(args.approvalId)} as ${String(args.decision)}?`;
        }
        if (act === "run_auto_update") {
          return `Run Slack auto-update ${String(args.autoUpdateId)} right now?`;
        }
        if (act === "delete_auto_update") {
          return `Permanently delete Slack auto-update ${String(args.autoUpdateId)}?`;
        }
        return null;
      },
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "list_approvals",
              "decide_approval",
              "list_auto_updates",
              "run_auto_update",
              "delete_auto_update",
            ],
          },
          approvalId: { type: "string" },
          decision: { type: "string", enum: ["approved", "rejected", "changes_requested"] },
          note: { type: "string" },
          autoUpdateId: { type: "string" },
        },
        required: ["action"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const action = String(args.action);
        if (action === "list_approvals") {
          return await runApi((api) =>
            api.slackBot.listApprovals({
              query: activeProject ? { projectId: activeProject.id } : {},
            }),
          );
        }
        if (action === "decide_approval") {
          const id = String(args.approvalId ?? "");
          const decision = args.decision as "approved" | "rejected" | "changes_requested";
          const res = await runApi((api) =>
            api.slackBot.decideApproval({
              params: { id },
              payload: {
                decision,
                note: typeof args.note === "string" ? args.note.trim() || undefined : undefined,
              },
            }),
          );
          await queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
          return res;
        }
        if (action === "list_auto_updates") {
          return await runApi((api) =>
            api.slackBot.listAutoUpdates({
              query: activeProject ? { projectId: activeProject.id } : {},
            }),
          );
        }
        if (action === "run_auto_update") {
          const id = String(args.autoUpdateId ?? "");
          return await runApi((api) => api.slackBot.runAutoUpdateNow({ params: { id } }));
        }
        const id = String(args.autoUpdateId ?? "");
        const res = await runApi((api) => api.slackBot.deleteAutoUpdate({ params: { id } }));
        await queryClient.invalidateQueries({ queryKey: ["slack-bot"] });
        return res;
      },
    },
    {
      name: "trackerdo_integrations_simulate",
      title: "Simulate Alexa or Slack Bot Command",
      description:
        "Runs a local simulation against the Alexa Voice Simulator or Slack Bot Simulator.",
      category: "integrations",
      inputSchema: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["alexa", "slack"] },
          input: {
            type: "string",
            description: "Query/command text (e.g. Slack '/trackerdo tasks' or Alexa question)",
          },
          alexaIntent: {
            type: "string",
            enum: [
              "GetSummaryIntent",
              "ListTasksIntent",
              "AddTaskIntent",
              "CompleteTaskIntent",
              "LogWorkIntent",
              "SyncSourcesIntent",
              "DelegateToDevinIntent",
              "DevinStatusIntent",
              "AskBrainIntent",
            ],
            default: "GetSummaryIntent",
          },
          slackMode: {
            type: "string",
            enum: ["command", "dm", "app_home"],
            default: "command",
          },
        },
        required: ["target"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const input = typeof args.input === "string" ? args.input.trim() : "";
        if (args.target === "alexa") {
          setDrawer({ kind: "alexa" });
          const intent = (
            typeof args.alexaIntent === "string" ? args.alexaIntent : "GetSummaryIntent"
          ) as
            | "GetSummaryIntent"
            | "ListTasksIntent"
            | "AddTaskIntent"
            | "CompleteTaskIntent"
            | "LogWorkIntent"
            | "SyncSourcesIntent"
            | "DelegateToDevinIntent"
            | "DevinStatusIntent"
            | "AskBrainIntent";
          return await runApi((api) =>
            api.alexa.simulate({
              payload: {
                intent,
                query: input || undefined,
                taskTitle: intent === "AddTaskIntent" ? input || undefined : undefined,
              },
            }),
          );
        }
        setDrawer({ kind: "slack-bot" });
        const mode =
          args.slackMode === "dm" || args.slackMode === "app_home" ? args.slackMode : "command";
        return await runApi((api) =>
          api.slackBot.simulate({ payload: { mode, text: input || undefined } }),
        );
      },
    },
  ]);

  const nativeProviders: NativeProviderSpec[] = useMemo(
    () => [
      {
        key: "github",
        tier: "core",
        name: "GitHub",
        category: "CODE & PRS",
        description:
          "Pull PRs authored by you (open, draft & merged) plus assigned issues with auto-linking.",
        capabilities: ["PR CI & reviews", "Auto ticket link", "Incremental sync"],
        oauthEnabled: Boolean(meta?.githubOAuthEnabled),
        tokenLabel: "Personal Access Token (repo + read:user)",
        tokenPlaceholder: "ghp_xxxxxxxxxxxxxxxxxxxx",
        tokenCreateUrl:
          "https://github.com/settings/tokens/new?description=TrackerDo%20PR%20%26%20Issue%20Sync&scopes=repo,read:user",
        tokenCreateLabel: "Generate GitHub Token",
        secondaryTokenUrl: "https://github.com/settings/personal-access-tokens/new",
        secondaryTokenLabel: "Fine-grained PAT",
        oauthAppCreateUrl: "https://github.com/settings/applications/new",
      },
      {
        key: "jira",
        tier: "core",
        name: "Jira Cloud",
        category: "ISSUE TRACKER",
        description:
          "Sync assigned sprint tickets via Atlassian OAuth or API token into your task board.",
        capabilities: ["Sprint tickets", "Worklog linking", "Incremental sync"],
        oauthEnabled: Boolean(meta?.jiraOAuthEnabled),
        tokenLabel: "Atlassian API Token",
        tokenPlaceholder: "ATATT3xFfGF0...",
        tokenCreateUrl: "https://id.atlassian.com/manage-profile/security/api-tokens",
        tokenCreateLabel: "Generate Atlassian Token",
        needsSiteUrl: true,
        needsEmail: true,
      },
      {
        key: "gtasks",
        tier: "core",
        name: "Google Tasks",
        category: "PERSONAL TASKS",
        description:
          "Import open personal and engineering tasks directly from your Google task lists.",
        capabilities: ["Task lists", "Due dates", "One-click link"],
        oauthEnabled: Boolean(meta?.googleOAuthEnabled),
        tokenLabel: "Google OAuth Access Token",
        tokenPlaceholder: "ya29.a0...",
        tokenCreateUrl:
          "https://developers.google.com/oauthplayground/?scope=https://www.googleapis.com/auth/tasks.readonly",
        tokenCreateLabel: "Generate Google Token",
      },
      {
        key: "slack",
        tier: "core",
        name: "Slack",
        category: "BOT, ALERTS & AUTO-UPDATES",
        description:
          "Interactive Slack Bot (/trackerdo commands, worklogs, tasks), DM reminders, and scheduled channel auto-updates.",
        capabilities: ["Interactive Bot", "DM reminders", "Channel auto-post"],
        oauthEnabled: Boolean(meta?.slackOAuthEnabled),
        tokenLabel: "Slack Bot Token (xoxb-...) or Incoming Webhook URL",
        tokenPlaceholder: "xoxb-... or https://hooks.slack.com/services/...",
        tokenCreateUrl: "https://api.slack.com/apps",
        tokenCreateLabel: "Create / Open Slack App",
        needsDefaultTarget: true,
      },
      {
        key: "spotify",
        tier: "core",
        name: "Spotify Focus",
        category: "FOCUS & AUDIO",
        description: FEATURE_FLAGS.team
          ? "Live Now Playing & playback control in the sidebar, Focus Sprints, Mochi headphones, soundtrack analytics, and Team Listening Room."
          : "Live Now Playing & playback control in the sidebar, Focus Sprints, Mochi headphones, and soundtrack analytics.",
        capabilities: ["Sidebar mini-player", "Focus Sprints", "Worklog soundtrack"],
        oauthEnabled: Boolean(meta?.spotifyOAuthEnabled),
        tokenLabel: "Spotify Playlist / Track URL (or Web API Token)",
        tokenPlaceholder: "https://open.spotify.com/playlist/37i9dQZF1DWZeKCadgRdKQ",
        tokenCreateUrl: "https://developer.spotify.com/dashboard",
        tokenCreateLabel: "Spotify Developer Dashboard",
        oauthAppCreateUrl: "https://developer.spotify.com/dashboard/create",
      },
      {
        key: "devin",
        tier: "advanced",
        name: "Devin AI",
        category: "AI CODING AGENT",
        description:
          "Dispatch Devin directly from any Kanban task with full PR & personal note context.",
        capabilities: ["Fix with Devin", "Live chat stream", "PR tracking"],
        oauthEnabled: Boolean(meta?.devinOAuthEnabled),
        tokenLabel: "Devin API Key (cog_... or apk_...)",
        tokenPlaceholder: "cog_xxxxxxxxxxxxxxxxxxxx",
        tokenCreateUrl: "https://app.devin.ai/settings/api-keys",
        tokenCreateLabel: "Generate Devin API Key",
        secondaryTokenUrl: "https://docs.devin.ai/api-reference/overview",
        secondaryTokenLabel: "API Docs",
        needsOrgId: true,
        optionalBaseUrlLabel: "Custom Devin API Base URL (optional)",
        optionalBaseUrlPlaceholder: "https://api.devin.ai",
        isDevin: true,
      },
      {
        key: "t3code",
        tier: "advanced",
        name: "T3 Code",
        category: "AI CODING AGENT · MULTI-PC",
        description:
          "Run Claude Code, Codex, and local coding agents across your laptops via T3 Connect.",
        capabilities: ["Claude Code & Codex", "Multi-PC environments", "Live thread stream"],
        oauthEnabled: true,
        tokenLabel: "Bearer Token (optional — leave blank for OAuth or local open server)",
        tokenPlaceholder: "Optional Bearer token",
        tokenCreateUrl: "https://t3.codes",
        tokenCreateLabel: "Open T3 Code Docs",
        optionalBaseUrlLabel: "T3 Code MCP URL (required — e.g. https://<your-env>/mcp)",
        optionalBaseUrlPlaceholder: "https://my-laptop.t3connect.dev/mcp",
      },
    ],
    [meta],
  );

  const connectedByProvider = useMemo(() => {
    const map = new Map<IntegrationProvider, IntegrationConnection>();
    for (const c of connected) {
      if (!map.has(c.provider)) map.set(c.provider, c);
    }
    return map;
  }, [connected]);

  const githubConnectionId = connectedByProvider.get("github")?.id ?? null;

  const githubReposQuery = useQuery({
    queryKey: ["integrations", "github-repos", githubConnectionId],
    queryFn: () =>
      runApi((api) =>
        api.integrations.listGitHubRepos({
          params: { id: githubConnectionId as string },
        }),
      ),
    enabled: Boolean(githubConnectionId),
    staleTime: 5 * 60_000,
  });

  const githubRepoOptions = useMemo<SelectOption[]>(() => {
    const repos = githubReposQuery.data?.repos ?? [];
    const allLabel = githubReposQuery.isLoading
      ? "All repositories (loading…)"
      : repos.length > 0
        ? `All repositories (${repos.length})`
        : "All repositories";
    return [
      { value: "__all__", label: allLabel },
      ...repos.map((r) => ({
        value: r.fullName,
        label: r.isPrivate ? `${r.fullName} · Private` : r.fullName,
      })),
    ];
  }, [githubReposQuery.data, githubReposQuery.isLoading]);

  const mcpConnections = useMemo(() => connected.filter((c) => c.provider === "mcp"), [connected]);

  const availableNativeProviders = useMemo(
    () => nativeProviders.filter((p) => !connectedByProvider.has(p.key)),
    [nativeProviders, connectedByProvider],
  );

  const latestSyncIso = useMemo(() => {
    let latest: string | null = null;
    for (const c of connected) {
      if (c.lastSyncedAt && (!latest || c.lastSyncedAt > latest)) {
        latest = c.lastSyncedAt;
      }
    }
    return latest;
  }, [connected]);

  const latestSyncMeta = formatRelativeSyncTime(latestSyncIso);

  const visibleActiveConnections = useMemo(() => {
    if (viewFilter === "available") return [];
    if (viewFilter === "mcp") return mcpConnections;
    return connected;
  }, [viewFilter, connected, mcpConnections]);

  const visibleDirectoryProviders = useMemo(() => {
    if (viewFilter === "connected" || viewFilter === "mcp") return [];
    return availableNativeProviders;
  }, [viewFilter, availableNativeProviders]);

  const visibleCoreDirectoryProviders = useMemo(
    () => visibleDirectoryProviders.filter((p) => p.tier === "core"),
    [visibleDirectoryProviders],
  );

  const visibleAdvancedDirectoryProviders = useMemo(
    () => visibleDirectoryProviders.filter((p) => p.tier === "advanced"),
    [visibleDirectoryProviders],
  );

  const alexaLinked = Boolean(alexaStatusQuery.data?.linked);
  const slackBotStatus = slackBotStatusQuery.data;
  const totalConnectedCount = connected.length + (alexaLinked ? 1 : 0);
  const totalAvailableCount = availableNativeProviders.length + 1 + (alexaLinked ? 0 : 1);

  const showDirectorySection = viewFilter === "all" || viewFilter === "available";
  const showActiveSection =
    viewFilter === "all" || viewFilter === "connected" || viewFilter === "mcp";

  const drawerNativeSpec =
    drawer?.kind === "native"
      ? (nativeProviders.find((p) => p.key === drawer.provider) ?? null)
      : null;
  const drawerProviderConnections = useMemo(
    () => (drawerNativeSpec ? connected.filter((c) => c.provider === drawerNativeSpec.key) : []),
    [connected, drawerNativeSpec],
  );
  const effectiveNativeLabel = drawerNativeSpec
    ? providerAccountLabel.trim() || defaultProviderLabel(drawerNativeSpec.key)
    : "";
  const drawerNativeExactMatch = useMemo(() => {
    if (!drawerNativeSpec) return null;
    if (drawerNativeSpec.key === "spotify") {
      return drawerProviderConnections[0] ?? null;
    }
    const target = effectiveNativeLabel.toLowerCase();
    return (
      drawerProviderConnections.find((c) => c.displayName.trim().toLowerCase() === target) ?? null
    );
  }, [drawerNativeSpec, drawerProviderConnections, effectiveNativeLabel]);
  const drawerMcpConn =
    drawer?.kind === "mcp-settings"
      ? (connected.find((c) => c.id === drawer.connectionId) ?? null)
      : null;

  const isDrawerOpen = drawer !== null;

  const startNativeOAuth = (prov: NativeProviderSpec) => {
    const label = providerAccountLabel.trim() || defaultProviderLabel(prov.key);
    const effectiveScope: "global" | "project" =
      prov.key === "spotify" ? "global" : activeProject ? providerScope : "global";
    const ownerProjectId = effectiveScope === "project" && activeProject ? activeProject.id : null;

    if (prov.isDevin) {
      devinMcpLoginMutation.mutate({
        displayName: label,
        scope: effectiveScope,
        ownerProjectId,
      });
      return;
    }
    if (prov.key === "t3code") {
      const endpoint = providerSiteUrl.trim();
      if (!endpoint) {
        if (drawer?.kind !== "native" || drawer.provider !== "t3code") {
          openNativeDrawer("t3code");
        } else {
          toast.error("Paste your T3 Code MCP URL above first (e.g. https://<your-host>/mcp).");
        }
        return;
      }
      t3CodeOAuthMutation.mutate({
        displayName: label,
        endpointUrl: endpoint,
        scope: effectiveScope,
        ownerProjectId,
      });
      return;
    }
    const url = new URL(`${API_BASE_URL}/api/v1/integrations/oauth/${prov.key}/start`);
    if (prov.key !== "spotify") {
      if (providerAccountLabel.trim()) {
        url.searchParams.set("displayName", providerAccountLabel.trim());
      }
      url.searchParams.set("scope", effectiveScope);
      if (ownerProjectId) {
        url.searchParams.set("ownerProjectId", ownerProjectId);
      }
    }
    window.location.href = url.toString();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        {/* Concentric: 6px item + 4px padding = 10px */}
        <SegmentedControl<ViewFilter>
          aria-label="Filter integrations"
          value={viewFilter}
          onValueChange={(next) => {
            if (next) setViewFilter(next);
          }}
          className="inline-flex w-full lg:w-auto overflow-x-auto no-scrollbar rounded-[10px] bg-[var(--surface-muted)] p-1"
        >
          <SegmentedControlIndicator className="rounded-[6px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)]" />
          {[
            { value: "all" as const, label: "All", count: null },
            { value: "connected" as const, label: "Connected", count: totalConnectedCount },
            {
              value: "available" as const,
              label: "Available",
              count: totalAvailableCount,
            },
            { value: "mcp" as const, label: "Custom MCP", count: mcpConnections.length },
          ].map((tab) => (
            <SegmentedControlItem
              key={tab.value}
              value={tab.value}
              className="inline-flex flex-1 md:flex-initial items-center justify-center gap-1.5 rounded-[6px] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] whitespace-nowrap transition-colors cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] data-checked:font-semibold data-checked:text-[var(--text-primary)] hover:text-[var(--text-primary)]"
            >
              <span>{tab.label}</span>
              {tab.count !== null && (
                <span className="rounded-full bg-[var(--surface-subtle)] px-1.5 py-px font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  {tab.count}
                </span>
              )}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>

        <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--text-secondary)] tabular-nums me-1">
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`size-2 rounded-full ${
                  connected.length > 0 ? "bg-emerald-500" : "bg-[var(--border-strong)]"
                }`}
              />
              <span className="font-medium text-[var(--text-primary)]">{totalConnectedCount}</span>
              <span>connected</span>
            </span>
            {latestSyncIso && (
              <>
                <span className="text-[var(--border-strong)]" aria-hidden="true">
                  ·
                </span>
                <span title={latestSyncMeta.exact}>{latestSyncMeta.relative}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <MarbleButton variant="outline" size="sm" onClick={openSyncActivityDrawer}>
              {syncCounts.runningSyncCount > 0 ? (
                <RefreshCw
                  className="size-3.5 animate-spin motion-reduce:animate-none text-[var(--accent-blue)]"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              ) : (
                <History
                  className="size-3.5"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              )}
              <span>Sync log</span>
              {syncCounts.failedSyncCount > 0 && (
                <span className="rounded-full bg-amber-500/18 px-1.5 py-px font-mono text-[10px] font-bold text-amber-700 dark:text-amber-300 tabular-nums">
                  {syncCounts.failedSyncCount}
                </span>
              )}
            </MarbleButton>
            <MarbleButton variant="outline" size="sm" onClick={openNewMcpDrawer}>
              <Plus className="size-3.5" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
              Add MCP Server
            </MarbleButton>
            <MarbleButton
              variant="primary"
              size="sm"
              disabled={connected.length === 0 || syncMutation.isPending}
              onClick={() => syncMutation.mutate({ targetId: "all" })}
            >
              <RefreshCw
                className={`size-3.5 ${syncingTargetId === "all" ? "animate-spin" : ""}`}
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              {syncingTargetId === "all" ? "Syncing…" : "Sync all"}
            </MarbleButton>
          </div>
        </div>
      </div>
      <BoardIntegrationsSection
        connections={connected}
        onAddAnotherAccount={(prov) => {
          const existingCount = connected.filter((c) => c.provider === prov).length;
          const baseLabel = activeProject
            ? `${providerShortName(prov)} — ${activeProject.name}`
            : `${providerShortName(prov)} (Account ${existingCount + 1})`;
          openNativeDrawer(prov, {
            presetLabel: baseLabel,
            presetScope: activeProject ? "project" : "global",
          });
        }}
      />

      {showActiveSection && (
        <section className="space-y-3" aria-label="Active connections">
          {(integrationsQuery.isLoading ||
            visibleActiveConnections.length > 0 ||
            (alexaLinked && viewFilter !== "mcp") ||
            viewFilter === "connected" ||
            viewFilter === "mcp") && (
            <div className="flex items-center justify-between gap-2">
              <div className="mono-label">
                {viewFilter === "mcp"
                  ? `CUSTOM MCP SERVERS (${visibleActiveConnections.length})`
                  : `CONNECTED (${totalConnectedCount})`}
              </div>
              {viewFilter === "mcp" && visibleActiveConnections.length > 0 && (
                <MarbleButton variant="ghost" size="sm" onClick={openNewMcpDrawer}>
                  <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  New endpoint
                </MarbleButton>
              )}
            </div>
          )}

          {integrationsQuery.isLoading ? (
            <div className="space-y-3">
              {[0, 1].map((idx) => (
                <MarbleCard key={idx} variant="white" padding="md" className="animate-pulse">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className="size-10 rounded-[10px] bg-[var(--surface-muted)]" />
                      <div className="space-y-2">
                        <div className="h-4 w-36 rounded bg-[var(--surface-muted)]" />
                        <div className="h-3 w-52 rounded bg-[var(--surface-subtle)]" />
                      </div>
                    </div>
                    <div className="h-8 w-24 rounded-[8px] bg-[var(--surface-muted)]" />
                  </div>
                </MarbleCard>
              ))}
            </div>
          ) : visibleActiveConnections.length === 0 && !(alexaLinked && viewFilter !== "mcp") ? (
            viewFilter === "connected" ? (
              <EmptyStateCard
                icon={
                  <Plug
                    className="size-5 text-[var(--accent-brand)]"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                }
                eyebrow="NO ACTIVE CONNECTIONS"
                title="No sources connected yet"
                description="Connect GitHub, Jira Cloud, Google Tasks, Slack, Devin AI, or any OAuth 2.1 remote MCP server to start syncing tasks and alerts."
                primaryAction={
                  <MarbleButton variant="primary" onClick={() => setViewFilter("all")}>
                    Browse Integrations
                    <ArrowRight
                      className="size-3.5 rtl:-scale-x-100"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                  </MarbleButton>
                }
                secondaryAction={
                  <MarbleButton variant="outline" onClick={openNewMcpDrawer}>
                    <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
                    Add Custom MCP
                  </MarbleButton>
                }
              />
            ) : viewFilter === "mcp" ? (
              <EmptyStateCard
                icon={
                  <Plug
                    className="size-5 text-[var(--accent-brand)]"
                    strokeWidth={2}
                    aria-hidden="true"
                  />
                }
                eyebrow="CUSTOM MCP"
                title="Connect any remote MCP server"
                description="Supports OAuth 2.1 + PKCE + Dynamic Client Registration or Bearer token auth with automatic tools/list discovery and Meeting Task Import."
                primaryAction={
                  <MarbleButton variant="primary" onClick={openNewMcpDrawer}>
                    <Plus className="size-4" strokeWidth={2} aria-hidden="true" />
                    Connect MCP Server
                  </MarbleButton>
                }
              />
            ) : null
          ) : (
            <div className="space-y-3">
              {visibleActiveConnections.map((conn) => {
                const supportsMeetings =
                  conn.provider === "mcp" &&
                  conn.availableTools.some((t) => t.name === "list_meetings");
                const isThisImported = lastMeetingImport?.integrationId === conn.id;
                const isThisImporting = importProgress?.integrationId === conn.id;
                const isThisSyncing = syncingTargetId === conn.id || syncingTargetId === "all";
                const syncMeta = formatRelativeSyncTime(conn.lastSyncedAt);
                const hostLabel = formatEndpointHost(conn.endpointUrl);
                const isNative = conn.provider !== "mcp";
                const isSlack = conn.provider === "slack";
                const isSlackWebhookOnly =
                  isSlack &&
                  (conn.slackMeta
                    ? conn.slackMeta.deliveryMode === "webhook"
                    : Boolean(conn.endpointUrl?.includes("hooks.slack.com")));
                const slackWorkspaceSummary = isSlack
                  ? (slackBotStatus?.workspaces?.find((w) => w.integrationId === conn.id) ?? null)
                  : null;
                const canSync = !isSlack && conn.provider !== "spotify";

                const progressPercent =
                  importProgress && importProgress.totalFound > 0
                    ? Math.min(
                        100,
                        Math.round((importProgress.scanned / importProgress.totalFound) * 100),
                      )
                    : null;

                return (
                  <MarbleCard key={conn.id} variant="white" padding="md" className="space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3.5">
                      <div className="flex items-start gap-3 min-w-0">
                        <ProviderTile provider={conn.provider} />
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="text-[15px] font-bold text-[var(--text-primary)] tracking-[-0.015em] truncate">
                              {conn.displayName}
                            </h2>
                            {isSlackWebhookOnly ? (
                              <StatusPill tone="amber">
                                <AlertTriangle
                                  className="size-3"
                                  strokeWidth={2}
                                  aria-hidden="true"
                                />
                                Webhook Only
                              </StatusPill>
                            ) : (
                              <StatusPill tone={conn.status === "connected" ? "mint" : "amber"}>
                                {conn.status === "connected" ? (
                                  <CheckCircle2
                                    className="size-3"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <AlertTriangle
                                    className="size-3"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                )}
                                {conn.status === "connected"
                                  ? isSlack
                                    ? "Slack App"
                                    : "Connected"
                                  : conn.status === "error"
                                    ? "Needs attention"
                                    : "Disconnected"}
                              </StatusPill>
                            )}
                            <StatusPill tone={conn.authMode === "oauth" ? "violet" : "neutral"}>
                              {isSlackWebhookOnly
                                ? "Incoming Webhook"
                                : authModeLabel(conn.authMode)}
                            </StatusPill>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--text-secondary)]">
                            <span className="font-medium text-[var(--text-muted)]">
                              {providerShortName(conn.provider)}
                            </span>
                            {isSlack && conn.slackMeta?.teamName && (
                              <>
                                <span className="text-[var(--border-strong)]" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-medium text-[var(--text-primary)]">
                                  Workspace: {conn.slackMeta.teamName}
                                </span>
                              </>
                            )}
                            {isSlack && slackWorkspaceSummary?.slackDisplayName ? (
                              <>
                                <span className="text-[var(--border-strong)]" aria-hidden="true">
                                  ·
                                </span>
                                <span className="text-[var(--text-secondary)]">
                                  Linked as {slackWorkspaceSummary.slackDisplayName}
                                </span>
                              </>
                            ) : isSlack && conn.slackMeta?.defaultTarget ? (
                              <>
                                <span className="text-[var(--border-strong)]" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                                  Default: {conn.slackMeta.defaultTarget}
                                </span>
                              </>
                            ) : hostLabel ? (
                              <>
                                <span className="text-[var(--border-strong)]" aria-hidden="true">
                                  ·
                                </span>
                                <span
                                  className="font-mono text-[11px] text-[var(--text-secondary)] truncate max-w-[280px] sm:max-w-[360px]"
                                  title={conn.endpointUrl ?? undefined}
                                >
                                  {hostLabel}
                                </span>
                              </>
                            ) : null}
                            {isSlack && !isSlackWebhookOnly && slackBotStatus ? (
                              <>
                                <span className="text-[var(--border-strong)]" aria-hidden="true">
                                  ·
                                </span>
                                <span className="tabular-nums">
                                  {slackBotStatus.autoUpdatesCount} auto-post rule
                                  {slackBotStatus.autoUpdatesCount === 1 ? "" : "s"}
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="text-[var(--border-strong)]" aria-hidden="true">
                                  ·
                                </span>
                                <span className="tabular-nums" title={syncMeta.exact}>
                                  {syncMeta.relative}
                                </span>
                              </>
                            )}
                            {conn.provider === "mcp" && conn.availableTools.length > 0 && (
                              <>
                                <span className="text-[var(--border-strong)]" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-mono text-[11px] text-[var(--accent-brand-text)]">
                                  {conn.toolName === "__meeting_tasks__"
                                    ? "Auto: Meeting AI"
                                    : conn.toolName === "__ai_mcp_sync__"
                                      ? `Smart Sync (${conn.syncPlan?.steps.length ?? 0} tools)`
                                      : conn.toolName === "__brain_only__"
                                        ? "AI Brain only"
                                        : conn.toolName || `${conn.availableTools.length} tools`}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        {isSlack ? (
                          <>
                            <MarbleButton
                              variant={isSlackWebhookOnly ? "outline" : "primary"}
                              size="sm"
                              onClick={() =>
                                setDrawer({ kind: "slack-bot", integrationId: conn.id })
                              }
                            >
                              <Sparkles className="size-3.5" strokeWidth={2} aria-hidden="true" />
                              Bot &amp; Auto-Post
                            </MarbleButton>
                            <MarbleButton
                              variant="outline"
                              size="sm"
                              onClick={() => openNativeDrawer("slack", { existing: conn })}
                            >
                              <KeyRound className="size-3.5" strokeWidth={2} aria-hidden="true" />
                              Credentials
                            </MarbleButton>
                            <MarbleButton
                              variant="ghost"
                              size="sm"
                              title="Connect another Slack workspace bot for a different board"
                              onClick={() => {
                                const slackCount = connected.filter(
                                  (c) => c.provider === "slack",
                                ).length;
                                openNativeDrawer("slack", {
                                  presetLabel: activeProject
                                    ? `Slack — ${activeProject.name}`
                                    : `Slack Workspace ${slackCount + 1}`,
                                  presetScope: activeProject ? "project" : "global",
                                });
                              }}
                            >
                              <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
                              Add Workspace
                            </MarbleButton>
                          </>
                        ) : (
                          <>
                            {canSync && (
                              <MarbleButton
                                variant="outline"
                                size="sm"
                                disabled={syncMutation.isPending}
                                onClick={() =>
                                  syncMutation.mutate({
                                    provider: conn.provider,
                                    integrationId: conn.id,
                                    targetId: conn.id,
                                  })
                                }
                              >
                                <RefreshCw
                                  className={`size-3.5 ${isThisSyncing ? "animate-spin" : ""}`}
                                  strokeWidth={2}
                                  aria-hidden="true"
                                />
                                {isThisSyncing ? "Syncing…" : "Sync"}
                              </MarbleButton>
                            )}

                            <MarbleButton
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                if (isNative) {
                                  openNativeDrawer(conn.provider as NativeProviderKey, {
                                    existing: conn,
                                  });
                                } else {
                                  setDrawer({ kind: "mcp-settings", connectionId: conn.id });
                                }
                              }}
                            >
                              <Settings className="size-3.5" strokeWidth={2} aria-hidden="true" />
                              {isNative ? "Configure" : "Tools"}
                            </MarbleButton>
                          </>
                        )}

                        <MarbleButton
                          variant="danger"
                          size="sm"
                          aria-label={`Disconnect ${conn.displayName}`}
                          title={`Disconnect ${conn.displayName}`}
                          data-agent-confirm={`Disconnect ${conn.displayName}?`}
                          onClick={() => setDisconnectTarget(conn)}
                          className="w-9 sm:w-8 !px-0"
                        >
                          <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                        </MarbleButton>
                      </div>
                    </div>
                    {isSlackWebhookOnly && (
                      <div className="rounded-[10px] border border-transparent bg-amber-500/8 shadow-[var(--shadow-border)] px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-0.5 min-w-0">
                          <div className="text-xs font-semibold text-[var(--text-primary)]">
                            Upgrade to the TrackerDo Slack App (1-Click)
                          </div>
                          <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                            Your current connection is an Incoming Webhook (outbound alerts only).
                            Connect the Slack App to unlock App Home, <code>/trackerdo</code>{" "}
                            commands, interactive approvals, and scheduled channel auto-updates.
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <a
                            href={`${API_BASE_URL}/api/v1/integrations/oauth/slack/start`}
                            className="inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-[#4A154B] ps-2.5 pe-3 text-xs font-semibold text-white hover:bg-[#3b103c] transition-colors whitespace-nowrap shadow-[0_1px_2px_oklch(0_0_0_/_0.14)]"
                          >
                            <ExternalLink
                              className="size-3.5"
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            Add to Slack
                          </a>
                        </div>
                      </div>
                    )}
                    {conn.status === "error" && (
                      <div
                        role="alert"
                        className="rounded-[10px] border border-amber-500/30 bg-amber-500/8 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <AlertTriangle
                            className="size-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-xs font-medium text-[var(--text-primary)] break-words">
                              {conn.lastError ||
                                "The last sync failed. Click Sync to retry and inspect the latest error."}
                            </p>
                            {conn.lastErrorAt && (
                              <p
                                className="text-[11px] text-[var(--text-muted)] tabular-nums"
                                title={formatRelativeSyncTime(conn.lastErrorAt).exact}
                              >
                                Last failed{" "}
                                {formatRelativeSyncTime(conn.lastErrorAt).relative.replace(
                                  /^Synced\s+/i,
                                  "",
                                )}
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {conn.provider === "mcp" &&
                          conn.authMode === "oauth" &&
                          conn.endpointUrl ? (
                            <MarbleButton
                              variant="primary"
                              size="sm"
                              loading={
                                reconnectMcpOAuthMutation.isPending &&
                                reconnectMcpOAuthMutation.variables?.id === conn.id
                              }
                              disabled={reconnectMcpOAuthMutation.isPending}
                              onClick={() => reconnectMcpOAuthMutation.mutate(conn)}
                            >
                              <ExternalLink
                                className="size-3.5"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                              {reconnectMcpOAuthMutation.isPending
                                ? "Connecting…"
                                : "Reconnect OAuth"}
                            </MarbleButton>
                          ) : isNative && conn.needsReconnect ? (
                            <MarbleButton
                              variant="primary"
                              size="sm"
                              onClick={() => openNativeDrawer(conn.provider as NativeProviderKey)}
                            >
                              <KeyRound className="size-3.5" strokeWidth={2} aria-hidden="true" />
                              Reconnect
                            </MarbleButton>
                          ) : null}
                        </div>
                      </div>
                    )}
                    {conn.provider === "github" && (
                      <div className="border-t border-[var(--border-subtle)] pt-3.5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="inline-flex items-center gap-2">
                            <GitPullRequest
                              className="size-4 text-[var(--accent-brand)]"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                              PR &amp; Issue Sync
                            </span>
                          </div>
                          <span className="mono-label">REPO-PREFIXED IDS · AUTO-LINKING</span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_156px_auto] gap-2.5 items-center">
                          <IntegrationSelect
                            ariaLabel="Filter GitHub repository"
                            value={ghSelectedRepo}
                            options={githubRepoOptions}
                            placeholder="All repositories"
                            onChange={setGhSelectedRepo}
                          />
                          <IntegrationSelect
                            ariaLabel="GitHub lookback window"
                            value={String(ghDays)}
                            options={GITHUB_WINDOW_OPTIONS}
                            onChange={(next) => setGhDays(Number(next))}
                          />
                          <MarbleButton
                            variant="primary"
                            size="sm"
                            className="w-full sm:w-auto h-10 sm:h-9"
                            loading={
                              syncGitHubMutation.isPending &&
                              syncGitHubMutation.variables === conn.id
                            }
                            disabled={syncGitHubMutation.isPending}
                            onClick={() => syncGitHubMutation.mutate(conn.id)}
                          >
                            <GitPullRequest
                              className="size-3.5"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            {syncGitHubMutation.isPending ? "Syncing PRs…" : "Sync PRs & Issues"}
                          </MarbleButton>
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
                          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                            <IntegrationSwitch
                              checked={ghIncludeIssues}
                              onCheckedChange={setGhIncludeIssues}
                              label="Include assigned open GitHub Issues"
                            />
                            <IntegrationSwitch
                              checked={ghFullSync}
                              onCheckedChange={setGhFullSync}
                              label="Full resync (ignore last sync cursor)"
                            />
                          </div>
                          <MarbleButton
                            variant="outline"
                            size="sm"
                            loading={
                              pruneGitHubPrsMutation.isPending &&
                              pruneGitHubPrsMutation.variables === conn.id
                            }
                            disabled={pruneGitHubPrsMutation.isPending}
                            onClick={() => pruneGitHubPrsMutation.mutate(conn.id)}
                          >
                            <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                            {pruneGitHubPrsMutation.isPending
                              ? "Cleaning up…"
                              : "Remove others' PRs"}
                          </MarbleButton>
                        </div>

                        {lastGitHubSync && lastGitHubSync.integrationId === conn.id && (
                          <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
                            <span className="text-xs font-medium text-[var(--text-primary)] tabular-nums">
                              Synced <strong>{lastGitHubSync.prsSynced}</strong> PRs &amp;{" "}
                              <strong>{lastGitHubSync.issuesSynced}</strong> issues
                              {lastGitHubSync.login ? ` for @${lastGitHubSync.login}` : ""}
                              {lastGitHubSync.autoLinkedCount > 0
                                ? ` · ${lastGitHubSync.autoLinkedCount} auto-linked`
                                : ""}
                              {lastGitHubSync.prsRemoved && lastGitHubSync.prsRemoved > 0
                                ? ` · ${lastGitHubSync.prsRemoved} non-authored removed`
                                : ""}
                            </span>
                            <MarbleButton
                              variant="outline"
                              size="sm"
                              onClick={() => void navigate({ to: "/tasks" })}
                            >
                              View in Tasks
                              <ArrowRight
                                className="size-3.5 rtl:-scale-x-100"
                                strokeWidth={2}
                                aria-hidden="true"
                              />
                            </MarbleButton>
                          </div>
                        )}
                      </div>
                    )}
                    {supportsMeetings && (
                      <div className="border-t border-[var(--border-subtle)] pt-3.5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="inline-flex items-center gap-2">
                            <CalendarDays
                              className="size-4 text-[var(--accent-brand)]"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                              Meeting Task Importer
                            </span>
                          </div>
                          <span className="mono-label">AUTO-MATCHES YOUR NAME</span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_172px_auto] gap-2.5 items-center">
                          <Input
                            aria-label="Filter meetings by title"
                            placeholder="Filter by meeting title (optional, blank for all)"
                            value={meetingFilter}
                            onValueChange={setMeetingFilter}
                            className={COMPACT_INPUT_CLASS}
                          />
                          <IntegrationSelect
                            ariaLabel="Meeting lookback window"
                            value={String(meetingDays)}
                            options={MEETING_WINDOW_OPTIONS}
                            onChange={(next) => setMeetingDays(Number(next))}
                          />
                          {isThisImporting ? (
                            <MarbleButton
                              variant="outline"
                              size="sm"
                              className="w-full sm:w-auto h-10 sm:h-9"
                              onClick={() => {
                                stopImportRef.current = true;
                              }}
                            >
                              <Square className="size-3" strokeWidth={2} aria-hidden="true" />
                              Stop import
                            </MarbleButton>
                          ) : (
                            <MarbleButton
                              variant="primary"
                              size="sm"
                              className="w-full sm:w-auto h-10 sm:h-9"
                              disabled={importMeetingsMutation.isPending}
                              onClick={() => importMeetingsMutation.mutate(conn.id)}
                            >
                              <Download className="size-3.5" strokeWidth={2} aria-hidden="true" />
                              Import My Tasks
                            </MarbleButton>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                          <IntegrationSwitch
                            checked={includeTranscript}
                            onCheckedChange={setIncludeTranscript}
                            label="Extract personal tasks & commitments from transcripts"
                          />
                          <IntegrationSwitch
                            checked={meetingFullSync}
                            onCheckedChange={setMeetingFullSync}
                            label="Full resync"
                          />
                        </div>

                        {isThisImporting && importProgress && (
                          <div className="rounded-[10px] border border-[var(--accent-brand)]/25 bg-[var(--accent-brand-soft)] px-3.5 py-2.5 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium text-[var(--accent-brand-text)] tabular-nums">
                              <span>
                                Scanning {importProgress.scanned}
                                {importProgress.totalFound > 0
                                  ? ` / ${importProgress.totalFound}`
                                  : ""}{" "}
                                meetings…
                              </span>
                              <span className="font-mono text-[11px]">
                                {importProgress.tasksImported}{" "}
                                {importProgress.tasksImported === 1 ? "task" : "tasks"} found
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-card)]/70">
                              <div
                                className="h-full rounded-full bg-[var(--accent-brand)] transition-[width] duration-300 ease-out"
                                style={{
                                  width:
                                    progressPercent !== null
                                      ? `${Math.max(8, progressPercent)}%`
                                      : "35%",
                                }}
                              />
                            </div>
                          </div>
                        )}

                        {isThisImported && lastMeetingImport && !isThisImporting && (
                          <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] p-3.5 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-medium text-[var(--text-primary)] tabular-nums">
                                Imported <strong>{lastMeetingImport.tasksImported}</strong> tasks
                                for {lastMeetingImport.identityName || "you"} from{" "}
                                {lastMeetingImport.meetingsScanned} of{" "}
                                {lastMeetingImport.totalMeetingsFound}{" "}
                                {lastMeetingImport.totalMeetingsFound === 1
                                  ? "meeting"
                                  : "meetings"}{" "}
                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                  ({lastMeetingImport.aiProvider}/{lastMeetingImport.aiModel})
                                </span>
                              </span>
                              <MarbleButton
                                variant="outline"
                                size="sm"
                                onClick={() => void navigate({ to: "/tasks" })}
                              >
                                View in Tasks
                                <ArrowRight
                                  className="size-3.5 rtl:-scale-x-100"
                                  strokeWidth={2}
                                  aria-hidden="true"
                                />
                              </MarbleButton>
                            </div>
                            {lastMeetingImport.tasks.length > 0 && (
                              <ul className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2 text-xs text-[var(--text-secondary)]">
                                {lastMeetingImport.tasks.slice(0, 6).map((t) => (
                                  <li key={t.id} className="flex items-center gap-2 min-w-0">
                                    <span className="font-mono text-[11px] font-semibold text-[var(--accent-brand-text)] shrink-0">
                                      {t.externalId}
                                    </span>
                                    <span className="truncate text-[var(--text-primary)] flex-1">
                                      {t.title}
                                    </span>
                                    <span className="font-mono text-[11px] uppercase text-[var(--text-muted)] shrink-0">
                                      {t.status.replace("_", " ")}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </MarbleCard>
                );
              })}
              {alexaLinked && viewFilter !== "mcp" && (
                <MarbleCard variant="white" padding="md">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
                    <div className="flex items-start gap-3 min-w-0">
                      <AlexaTile />
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h2 className="text-[15px] font-bold text-[var(--text-primary)] tracking-[-0.015em] truncate">
                            Amazon Alexa
                          </h2>
                          <StatusPill tone="mint">
                            <CheckCircle2 className="size-3" strokeWidth={2} aria-hidden="true" />
                            Paired
                          </StatusPill>
                          <StatusPill tone="blue">Voice Skill</StatusPill>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)]">
                          Hands-free summaries, tasks, worklog & Devin delegation from Echo devices.
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() => setDrawer({ kind: "alexa" })}
                      >
                        <Mic className="size-3.5" strokeWidth={2} aria-hidden="true" />
                        Manage Alexa
                      </MarbleButton>
                    </div>
                  </div>
                </MarbleCard>
              )}
            </div>
          )}
        </section>
      )}
      {showDirectorySection && (
        <section className="space-y-6" aria-label="Available integrations">
          {visibleCoreDirectoryProviders.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="mono-label">
                  QUICK SETUP · WORK &amp; FOCUS ({visibleCoreDirectoryProviders.length})
                </div>
                <span className="text-xs text-[var(--text-muted)] hidden sm:inline">
                  Connect your daily tools in one click
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {visibleCoreDirectoryProviders.map((prov) => {
                  const isSlack = prov.key === "slack";
                  return (
                    <MarbleCard
                      key={prov.key}
                      variant="white"
                      padding="md"
                      className="flex flex-col justify-between gap-4 transition-[box-shadow] duration-150 ease-out hover:shadow-[var(--shadow-border-hover)]"
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <ProviderTile provider={prov.key} />
                            <div className="min-w-0">
                              <h2 className="text-[15px] font-bold text-[var(--text-primary)] tracking-[-0.015em] truncate">
                                {prov.name}
                              </h2>
                              <div className="text-[11px] text-[var(--text-muted)] truncate">
                                {prov.category}
                              </div>
                            </div>
                          </div>
                          <StatusPill tone={prov.oauthEnabled ? "mint" : "neutral"}>
                            {prov.oauthEnabled ? "1-Click" : "Available"}
                          </StatusPill>
                        </div>

                        <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                          {prov.description}
                        </p>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {prov.capabilities.map((cap) => (
                            <span
                              key={cap}
                              className="rounded-md bg-[var(--surface-subtle)] border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                            >
                              {cap}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
                        <div className="flex items-center gap-2 flex-wrap">
                          {isSlack ? (
                            <>
                              {prov.oauthEnabled ? (
                                <MarbleButton
                                  variant="primary"
                                  size="sm"
                                  onClick={() => startNativeOAuth(prov)}
                                >
                                  <ExternalLink
                                    className="size-3.5 rtl:-scale-x-100"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                  Add to Slack
                                </MarbleButton>
                              ) : (
                                <MarbleButton
                                  variant="primary"
                                  size="sm"
                                  onClick={() =>
                                    openNativeDrawer("slack", { expandManualToken: true })
                                  }
                                >
                                  <KeyRound
                                    className="size-3.5"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                  Connect
                                </MarbleButton>
                              )}
                              <MarbleButton
                                variant="outline"
                                size="sm"
                                onClick={() => setDrawer({ kind: "slack-bot" })}
                              >
                                <Sparkles className="size-3.5" strokeWidth={2} aria-hidden="true" />
                                Bot &amp; Auto-Post
                              </MarbleButton>
                            </>
                          ) : prov.oauthEnabled ? (
                            <>
                              <MarbleButton
                                variant="primary"
                                size="sm"
                                onClick={() => startNativeOAuth(prov)}
                              >
                                <ExternalLink
                                  className="size-3.5 rtl:-scale-x-100"
                                  strokeWidth={2}
                                  aria-hidden="true"
                                />
                                Connect
                              </MarbleButton>
                              <MarbleButton
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  openNativeDrawer(prov.key, { expandManualToken: true })
                                }
                              >
                                <KeyRound className="size-3.5" strokeWidth={2} aria-hidden="true" />
                                API Key
                              </MarbleButton>
                            </>
                          ) : (
                            <MarbleButton
                              variant="primary"
                              size="sm"
                              onClick={() =>
                                openNativeDrawer(prov.key, { expandManualToken: true })
                              }
                            >
                              <KeyRound className="size-3.5" strokeWidth={2} aria-hidden="true" />
                              Connect
                            </MarbleButton>
                          )}
                        </div>

                        {!isSlack && !prov.oauthEnabled && (
                          <a
                            href={prov.tokenCreateUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-[6px] ps-2 pe-1.5 py-1 text-xs font-medium text-[var(--accent-brand-text)] hover:bg-[var(--accent-brand-soft)] transition-colors whitespace-nowrap"
                            title={`Open ${prov.name} to generate a token`}
                          >
                            <span>Get token</span>
                            <ExternalLink
                              className="size-3 rtl:-scale-x-100"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                          </a>
                        )}
                      </div>
                    </MarbleCard>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="mono-label">AI AGENTS, VOICE &amp; CUSTOM</div>
              <span className="text-xs text-[var(--text-muted)] hidden sm:inline">
                Optional coding agents, Echo voice control, and custom endpoints
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {visibleAdvancedDirectoryProviders.map((prov) => (
                <MarbleCard
                  key={prov.key}
                  variant="white"
                  padding="md"
                  className="flex flex-col justify-between gap-4 transition-[box-shadow] duration-150 ease-out hover:shadow-[var(--shadow-border-hover)]"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <ProviderTile provider={prov.key} />
                        <div className="min-w-0">
                          <h2 className="text-[15px] font-bold text-[var(--text-primary)] tracking-[-0.015em] truncate">
                            {prov.name}
                          </h2>
                          <div className="text-[11px] text-[var(--text-muted)] truncate">
                            {prov.category}
                          </div>
                        </div>
                      </div>
                      <StatusPill tone="neutral">Optional</StatusPill>
                    </div>

                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      {prov.description}
                    </p>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {prov.capabilities.map((cap) => (
                        <span
                          key={cap}
                          className="rounded-md bg-[var(--surface-subtle)] border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                        >
                          {cap}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
                    <div className="flex items-center gap-2 flex-wrap">
                      {prov.key === "t3code" ? (
                        <MarbleButton
                          variant="primary"
                          size="sm"
                          onClick={() => openNativeDrawer("t3code")}
                        >
                          <ExternalLink
                            className="size-3.5 rtl:-scale-x-100"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          Connect
                        </MarbleButton>
                      ) : prov.oauthEnabled ? (
                        <>
                          <MarbleButton
                            variant="primary"
                            size="sm"
                            disabled={prov.isDevin && devinMcpLoginMutation.isPending}
                            onClick={() => startNativeOAuth(prov)}
                          >
                            <ExternalLink
                              className="size-3.5 rtl:-scale-x-100"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            {prov.isDevin
                              ? devinMcpLoginMutation.isPending
                                ? "Connecting…"
                                : "Login with Devin"
                              : "Connect"}
                          </MarbleButton>
                          <MarbleButton
                            variant="outline"
                            size="sm"
                            onClick={() => openNativeDrawer(prov.key, { expandManualToken: true })}
                          >
                            <KeyRound className="size-3.5" strokeWidth={2} aria-hidden="true" />
                            API Key
                          </MarbleButton>
                        </>
                      ) : (
                        <MarbleButton
                          variant="primary"
                          size="sm"
                          onClick={() => openNativeDrawer(prov.key, { expandManualToken: true })}
                        >
                          <KeyRound className="size-3.5" strokeWidth={2} aria-hidden="true" />
                          Connect
                        </MarbleButton>
                      )}
                    </div>

                    <a
                      href={prov.tokenCreateUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-[6px] ps-2 pe-1.5 py-1 text-xs font-medium text-[var(--accent-brand-text)] hover:bg-[var(--accent-brand-soft)] transition-colors whitespace-nowrap"
                      title={
                        prov.key === "t3code"
                          ? "Open T3 Code documentation"
                          : `Open ${prov.name} to generate a token`
                      }
                    >
                      <span>{prov.key === "t3code" ? "Docs" : "Get token"}</span>
                      <ExternalLink
                        className="size-3 rtl:-scale-x-100"
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                    </a>
                  </div>
                </MarbleCard>
              ))}
              <MarbleCard
                variant="white"
                padding="md"
                className="flex flex-col justify-between gap-4 transition-[box-shadow] duration-150 ease-out hover:shadow-[var(--shadow-border-hover)]"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <ProviderTile provider="mcp" />
                      <div className="min-w-0">
                        <h2 className="text-[15px] font-bold text-[var(--text-primary)] tracking-[-0.015em] truncate">
                          Remote MCP Server
                        </h2>
                        <div className="text-[11px] text-[var(--text-muted)] truncate">
                          Custom tool server
                        </div>
                      </div>
                    </div>
                    <StatusPill tone={mcpConnections.length > 0 ? "violet" : "neutral"}>
                      {mcpConnections.length > 0 ? `${mcpConnections.length} active` : "Advanced"}
                    </StatusPill>
                  </div>

                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Connect any compatible remote MCP server (such as meeting notes or compliance
                    tools) to pull tasks and search from AI Brain.
                  </p>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {["1-click OAuth", "Auto tool discovery", "Meeting importer"].map((cap) => (
                      <span
                        key={cap}
                        className="rounded-md bg-[var(--surface-subtle)] border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                      >
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
                  <MarbleButton variant="primary" size="sm" onClick={openNewMcpDrawer}>
                    <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
                    Add MCP Server
                  </MarbleButton>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">HTTP / SSE</span>
                </div>
              </MarbleCard>

              {!alexaLinked && (
                <MarbleCard
                  variant="white"
                  padding="md"
                  className="flex flex-col justify-between gap-4 transition-[box-shadow] duration-150 ease-out hover:shadow-[var(--shadow-border-hover)]"
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <AlexaTile />
                        <div className="min-w-0">
                          <h2 className="text-[15px] font-bold text-[var(--text-primary)] tracking-[-0.015em] truncate">
                            Amazon Alexa
                          </h2>
                          <div className="text-[11px] text-[var(--text-muted)] truncate">
                            Voice assistant
                          </div>
                        </div>
                      </div>
                      <StatusPill tone="blue">Voice Skill</StatusPill>
                    </div>

                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      Control TrackerDo hands-free from any Echo device: hear daily summaries, add
                      tasks, log hours, and check coding agent status.
                    </p>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {["Daily summary", "Voice tasks & worklog", "Agent status"].map((cap) => (
                        <span
                          key={cap}
                          className="rounded-md bg-[var(--surface-subtle)] border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                        >
                          {cap}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
                    <MarbleButton
                      variant="primary"
                      size="sm"
                      onClick={() => setDrawer({ kind: "alexa" })}
                    >
                      <Mic className="size-3.5" strokeWidth={2} aria-hidden="true" />
                      Setup Alexa
                    </MarbleButton>
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      Voice Skill
                    </span>
                  </div>
                </MarbleCard>
              )}

              <MarbleCard
                variant="white"
                padding="md"
                className="flex flex-col justify-between gap-4 transition-[box-shadow] duration-150 ease-out hover:shadow-[var(--shadow-border-hover)]"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand)] shadow-[var(--shadow-border)]">
                        <Sparkles className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
                      </span>
                      <div className="min-w-0">
                        <h2 className="text-[15px] font-bold text-[var(--text-primary)] tracking-[-0.015em] truncate">
                          Browser Agents (WebMCP)
                        </h2>
                        <div className="text-[11px] text-[var(--text-muted)] truncate">
                          ChatGPT Site Tools · Gemini in Chrome
                        </div>
                      </div>
                    </div>
                    <StatusPill tone="mint">Built-in</StatusPill>
                  </div>

                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Lets browser AI assistants read your current page, log work, and manage tasks
                    with confirmation guardrails—no setup or API keys required.
                  </p>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {["Chrome & ChatGPT", "Route-aware tools", "Safe confirmations"].map((cap) => (
                      <span
                        key={cap}
                        className="rounded-md bg-[var(--surface-subtle)] border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                      >
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-[var(--border-subtle)]">
                  <MarbleButton
                    variant="outline"
                    size="sm"
                    onClick={() => webMcpRegistry.setInspectorOpen(true)}
                  >
                    <Wrench className="size-3.5" strokeWidth={2} aria-hidden="true" />
                    Open Tools Inspector
                  </MarbleButton>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    Ctrl+Shift+M
                  </span>
                </div>
              </MarbleCard>
            </div>
          </div>
        </section>
      )}
      <Drawer
        open={isDrawerOpen}
        onOpenChange={(next) => {
          if (!next) setDrawer(null);
        }}
        side="right"
      >
        <DrawerBackdrop className="fixed inset-0 z-40 bg-black/45 transition-opacity duration-200 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
        <DrawerContent className="fixed inset-y-0 end-0 z-50 w-full max-w-[460px] h-dvh bg-[var(--surface-card)] border-s border-[var(--border-default)] shadow-2xl flex flex-col overscroll-contain outline-none">
          {drawer?.kind === "native" && drawerNativeSpec && (
            <>
              <div className="shrink-0 px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <ProviderTile provider={drawerNativeSpec.key} />
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <DrawerTitle className="text-base font-bold text-[var(--text-primary)] tracking-[-0.02em]">
                        {drawerNativeExactMatch
                          ? `Update ${drawerNativeExactMatch.displayName}`
                          : drawerProviderConnections.length > 0
                            ? `Add ${drawerNativeSpec.name} Account`
                            : `Connect ${drawerNativeSpec.name}`}
                      </DrawerTitle>
                      {drawerNativeExactMatch ? (
                        <StatusPill tone="amber">Updates Existing</StatusPill>
                      ) : drawerProviderConnections.length > 0 ? (
                        <StatusPill tone="mint">New Account</StatusPill>
                      ) : null}
                    </div>
                    <DrawerDescription className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      {drawerNativeSpec.description}
                    </DrawerDescription>
                  </div>
                </div>
                <DrawerClose
                  aria-label="Close integration drawer"
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <X className="size-4" strokeWidth={2} aria-hidden="true" />
                </DrawerClose>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 space-y-5">
                {drawerNativeSpec.key !== "spotify" &&
                  (drawerProviderConnections.length > 0 || projects.length >= 2) && (
                    <div className="space-y-3 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3.5">
                      <Field name={`${drawerNativeSpec.key}-label`} className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Account Label
                          </FieldLabel>
                          <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-[var(--text-muted)]">
                            Applies to OAuth &amp; Token
                          </span>
                        </div>
                        <Input
                          type="text"
                          placeholder={
                            activeProject
                              ? `e.g. ${drawerNativeSpec.name} — ${activeProject.name}`
                              : `e.g. ${drawerNativeSpec.name} — Work`
                          }
                          value={providerAccountLabel}
                          onValueChange={setProviderAccountLabel}
                          className={FIELD_INPUT_CLASS}
                        />
                      </Field>
                      {activeProject && projects.length >= 2 && (
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-[var(--text-secondary)]">
                            Account Scope
                          </span>
                          <div className="inline-flex rounded-[8px] bg-[var(--surface-muted)] p-0.5">
                            <button
                              type="button"
                              onClick={() => setProviderScope("global")}
                              className={`rounded-[6px] px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                                providerScope === "global"
                                  ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs"
                                  : "text-[var(--text-secondary)]"
                              }`}
                            >
                              Global (Shared)
                            </button>
                            <button
                              type="button"
                              onClick={() => setProviderScope("project")}
                              className={`rounded-[6px] px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                                providerScope === "project"
                                  ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs"
                                  : "text-[var(--text-secondary)]"
                              }`}
                            >
                              Private to {activeProject.name}
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Crystal-clear New vs Replace status callout */}
                      {drawerNativeExactMatch ? (
                        <div className="rounded-[8px] border border-amber-500/25 bg-amber-500/8 px-3 py-2 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-[11px] text-[var(--text-primary)] leading-relaxed">
                              Matches existing <strong>{drawerNativeExactMatch.displayName}</strong>{" "}
                              (via {authModeLabel(drawerNativeExactMatch.authMode)}). Submitting
                              will <strong>update its credentials</strong>. Change the label above
                              to add a separate account instead.
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                setProviderAccountLabel(
                                  activeProject
                                    ? `${providerShortName(drawerNativeSpec.key)} — ${activeProject.name}`
                                    : `${providerShortName(drawerNativeSpec.key)} (Account ${drawerProviderConnections.length + 1})`,
                                )
                              }
                              className="text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                            >
                              + Add as a separate account instead
                            </button>
                            <MarbleButton
                              variant="danger"
                              size="sm"
                              data-agent-confirm={`Disconnect ${drawerNativeExactMatch.displayName}?`}
                              onClick={() => setDisconnectTarget(drawerNativeExactMatch)}
                            >
                              <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                              Disconnect
                            </MarbleButton>
                          </div>
                        </div>
                      ) : drawerProviderConnections.length > 0 ? (
                        <div className="rounded-[8px] border border-emerald-500/25 bg-emerald-500/8 px-3 py-2 flex items-start gap-2">
                          <CheckCircle2
                            className="size-3.5 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          <p className="text-[11px] text-[var(--text-primary)] leading-relaxed">
                            Creates a <strong>separate new account</strong> (
                            <span className="font-mono">{effectiveNativeLabel}</span>). Your
                            existing{" "}
                            {drawerProviderConnections.map((c) => c.displayName).join(", ")}{" "}
                            {drawerProviderConnections.length === 1 ? "connection" : "connections"}{" "}
                            will stay untouched.
                          </p>
                        </div>
                      ) : null}
                    </div>
                  )}

                {drawerNativeSpec.key === "spotify" && drawerNativeExactMatch && (
                  <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] p-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        {drawerNativeExactMatch.displayName} ·{" "}
                        {authModeLabel(drawerNativeExactMatch.authMode)}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        {formatRelativeSyncTime(drawerNativeExactMatch.lastSyncedAt).relative}
                      </div>
                    </div>
                    <MarbleButton
                      variant="danger"
                      size="sm"
                      data-agent-confirm={`Disconnect ${drawerNativeExactMatch.displayName}?`}
                      onClick={() => setDisconnectTarget(drawerNativeExactMatch)}
                    >
                      <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                      Disconnect
                    </MarbleButton>
                  </div>
                )}

                {drawerNativeSpec.oauthEnabled ? (
                  <div className="space-y-4">
                    {drawerNativeSpec.key === "t3code" && (
                      <Field name="t3code-base-top" className="space-y-1.5">
                        <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                          T3 Code MCP URL (required)
                        </FieldLabel>
                        <Input
                          type="url"
                          required
                          placeholder={drawerNativeSpec.optionalBaseUrlPlaceholder}
                          value={providerSiteUrl}
                          onValueChange={setProviderSiteUrl}
                          className={FIELD_INPUT_CLASS}
                        />
                        <FieldDescription className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                          In T3 Code, open <strong>Settings → Sharing &amp; access</strong> (or run{" "}
                          <code className="font-mono">t3 mcp url</code>) and paste your HTTPS{" "}
                          <code className="font-mono">/mcp</code> URL. Grant{" "}
                          <strong>Supervised</strong> or <strong>Full access</strong> on the OAuth
                          screen to launch threads.
                        </FieldDescription>
                      </Field>
                    )}

                    <MarbleButton
                      variant="blue"
                      className="w-full"
                      disabled={
                        (drawerNativeSpec.isDevin && devinMcpLoginMutation.isPending) ||
                        (drawerNativeSpec.key === "t3code" &&
                          (t3CodeOAuthMutation.isPending || !providerSiteUrl.trim()))
                      }
                      onClick={() => startNativeOAuth(drawerNativeSpec)}
                    >
                      <ExternalLink
                        className="size-4 rtl:-scale-x-100"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      {drawerNativeSpec.isDevin
                        ? devinMcpLoginMutation.isPending
                          ? "Redirecting to Devin…"
                          : drawerNativeExactMatch
                            ? `Reconnect "${drawerNativeExactMatch.displayName}" via Devin OAuth`
                            : drawerProviderConnections.length > 0
                              ? `Add "${effectiveNativeLabel}" via Devin OAuth`
                              : "Login with Devin OAuth"
                        : drawerNativeSpec.key === "t3code"
                          ? t3CodeOAuthMutation.isPending
                            ? "Connecting to T3 Code…"
                            : drawerNativeExactMatch
                              ? `Reconnect "${drawerNativeExactMatch.displayName}" via T3 Code OAuth`
                              : drawerProviderConnections.length > 0
                                ? `Add "${effectiveNativeLabel}" via T3 Code OAuth`
                                : "Continue with T3 Code OAuth"
                          : drawerNativeSpec.key === "slack"
                            ? drawerNativeExactMatch
                              ? `Reconnect "${drawerNativeExactMatch.displayName}" via Slack`
                              : drawerProviderConnections.length > 0
                                ? `Add "${effectiveNativeLabel}" to Slack`
                                : "Add to Slack"
                            : drawerNativeExactMatch
                              ? `Reconnect "${drawerNativeExactMatch.displayName}" via OAuth`
                              : drawerProviderConnections.length > 0
                                ? `Add "${effectiveNativeLabel}" via OAuth`
                                : `Continue with ${drawerNativeSpec.name} OAuth`}
                    </MarbleButton>

                    <button
                      type="button"
                      aria-expanded={manualTokenExpanded}
                      onClick={() => setManualTokenExpanded((prev) => !prev)}
                      className="w-full flex items-center justify-between gap-2 rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2">
                        <KeyRound
                          className="size-3.5 shrink-0"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        <span>
                          {drawerNativeSpec.key === "slack"
                            ? "Or connect manually with a bot token / webhook"
                            : drawerNativeSpec.key === "t3code"
                              ? "Or connect manually with a bearer token"
                              : "Or connect manually with an API token"}
                        </span>
                      </span>
                      <ChevronDown
                        className={`size-3.5 shrink-0 transition-transform duration-150 ${
                          manualTokenExpanded ? "rotate-180" : ""
                        }`}
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                ) : IS_DEV ? (
                  <details className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs">
                    <summary className="flex items-center gap-2 font-medium text-[var(--text-secondary)] cursor-pointer select-none list-none">
                      <ShieldCheck
                        className="size-3.5 shrink-0 text-[var(--text-muted)]"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      <span>
                        {drawerNativeSpec.isDevin
                          ? "Want 1-click Devin OAuth? (Requires HTTPS deployment)"
                          : `Want 1-click ${drawerNativeSpec.name} OAuth? View callback URL`}
                      </span>
                    </summary>
                    <div className="mt-2.5 pt-2.5 border-t border-[var(--border-subtle)] space-y-2 text-[11px] text-[var(--text-secondary)]">
                      {drawerNativeSpec.isDevin ? (
                        <p className="leading-relaxed">
                          Devin browser OAuth (CIMD) requires a public HTTPS URL via{" "}
                          <code className="font-mono text-[var(--text-primary)]">
                            OAUTH_CLIENT_METADATA_URL
                          </code>
                          . Locally, connect directly using your Devin API Key below.
                        </p>
                      ) : (
                        <>
                          <p className="leading-relaxed">
                            Add {drawerNativeSpec.name} OAuth client credentials in your API env
                            using this callback URL:
                          </p>
                          <div className="flex items-center gap-1.5 rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-card)] ps-3 pe-1 py-1">
                            <code className="font-mono text-[11px] text-[var(--text-primary)] truncate flex-1">
                              {`${meta?.callbackBaseUrl ?? `${API_BASE_URL}/api/v1/integrations`}/oauth/${drawerNativeSpec.key}/callback`}
                            </code>
                            <button
                              type="button"
                              aria-label="Copy OAuth callback URL"
                              onClick={() =>
                                void copyValue(
                                  `${meta?.callbackBaseUrl ?? `${API_BASE_URL}/api/v1/integrations`}/oauth/${drawerNativeSpec.key}/callback`,
                                )
                              }
                              className="inline-flex size-7 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                            >
                              {copiedText ===
                              `${meta?.callbackBaseUrl ?? `${API_BASE_URL}/api/v1/integrations`}/oauth/${drawerNativeSpec.key}/callback` ? (
                                <Check
                                  className="size-3.5 text-emerald-600"
                                  strokeWidth={2}
                                  aria-hidden="true"
                                />
                              ) : (
                                <Copy className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
                              )}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </details>
                ) : null}
                {(!drawerNativeSpec.oauthEnabled || manualTokenExpanded) && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <a
                        href={drawerNativeSpec.tokenCreateUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 font-semibold text-[var(--accent-brand-text)] hover:underline"
                      >
                        <ExternalLink
                          className="size-3.5 shrink-0 rtl:-scale-x-100"
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                        <span>{drawerNativeSpec.tokenCreateLabel}</span>
                      </a>
                      <div className="flex items-center gap-3 text-[11px]">
                        {drawerNativeSpec.secondaryTokenUrl && (
                          <a
                            href={drawerNativeSpec.secondaryTokenUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                          >
                            <span>{drawerNativeSpec.secondaryTokenLabel}</span>
                            <ExternalLink
                              className="size-3 rtl:-scale-x-100"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                          </a>
                        )}
                        {drawerNativeSpec.oauthAppCreateUrl && !drawerNativeSpec.oauthEnabled && (
                          <a
                            href={drawerNativeSpec.oauthAppCreateUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                          >
                            <span>New OAuth App</span>
                            <ExternalLink
                              className="size-3 rtl:-scale-x-100"
                              strokeWidth={1.5}
                              aria-hidden="true"
                            />
                          </a>
                        )}
                      </div>
                    </div>
                    <form
                      id="native-integration-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (
                          drawerNativeSpec.key === "t3code"
                            ? !providerSiteUrl.trim()
                            : !providerToken.trim()
                        ) {
                          return;
                        }
                        connectNativeMutation.mutate(drawerNativeSpec.key);
                      }}
                      className="space-y-4"
                    >
                      {drawerNativeSpec.needsSiteUrl && (
                        <Field name={`${drawerNativeSpec.key}-site`} className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Jira Site URL
                          </FieldLabel>
                          <Input
                            type="url"
                            required
                            placeholder="https://your-org.atlassian.net"
                            value={providerSiteUrl}
                            onValueChange={setProviderSiteUrl}
                            className={FIELD_INPUT_CLASS}
                          />
                        </Field>
                      )}

                      {drawerNativeSpec.needsEmail && (
                        <Field name={`${drawerNativeSpec.key}-email`} className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Atlassian Account Email
                          </FieldLabel>
                          <Input
                            type="email"
                            required
                            placeholder="you@company.com"
                            value={providerEmail}
                            onValueChange={setProviderEmail}
                            className={FIELD_INPUT_CLASS}
                          />
                        </Field>
                      )}

                      {drawerNativeSpec.needsOrgId && (
                        <Field name={`${drawerNativeSpec.key}-org`} className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Devin Organization ID (optional)
                          </FieldLabel>
                          <Input
                            type="text"
                            placeholder="org_xxxxxxxxxxxx"
                            value={providerOrgId}
                            onValueChange={setProviderOrgId}
                            className={FIELD_INPUT_CLASS}
                          />
                          <FieldDescription className="text-[11px] text-[var(--text-muted)]">
                            For v3 <code className="font-mono">cog_</code> keys (auto-discovered if
                            left blank); leave blank for v1 keys.
                          </FieldDescription>
                        </Field>
                      )}

                      {drawerNativeSpec.optionalBaseUrlLabel &&
                        drawerNativeSpec.key !== "t3code" && (
                          <Field name={`${drawerNativeSpec.key}-base`} className="space-y-1.5">
                            <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                              {drawerNativeSpec.optionalBaseUrlLabel}
                            </FieldLabel>
                            <Input
                              type="url"
                              placeholder={drawerNativeSpec.optionalBaseUrlPlaceholder}
                              value={providerSiteUrl}
                              onValueChange={setProviderSiteUrl}
                              className={FIELD_INPUT_CLASS}
                            />
                          </Field>
                        )}

                      {drawerNativeSpec.needsDefaultTarget && (
                        <Field name={`${drawerNativeSpec.key}-target`} className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Default Channel or Recipient (optional)
                          </FieldLabel>
                          <Input
                            type="text"
                            placeholder="#engineering or @teammate"
                            value={providerDefaultTarget}
                            onValueChange={setProviderDefaultTarget}
                            className={FIELD_INPUT_CLASS}
                          />
                        </Field>
                      )}

                      <Field name={`${drawerNativeSpec.key}-token`} className="space-y-1.5">
                        <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                          {drawerNativeSpec.tokenLabel}
                        </FieldLabel>
                        <SecretFieldInput
                          required={drawerNativeSpec.key !== "t3code"}
                          value={providerToken}
                          onValueChange={setProviderToken}
                          placeholder={drawerNativeSpec.tokenPlaceholder}
                          toggleLabel={`Toggle ${drawerNativeSpec.name} token visibility`}
                        />
                        <FieldDescription className="text-[11px] text-[var(--text-muted)]">
                          Stored server-side and never returned in API responses.
                        </FieldDescription>
                      </Field>

                      {drawerNativeSpec.key === "slack" && (
                        <Field name="slack-signing-secret" className="space-y-1.5">
                          <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                            Signing Secret (optional, for custom Slack Apps)
                          </FieldLabel>
                          <SecretFieldInput
                            value={providerSigningSecret}
                            onValueChange={setProviderSigningSecret}
                            placeholder="Only needed if using your own Slack App for /trackerdo commands"
                            toggleLabel="Toggle Slack signing secret visibility"
                          />
                          <FieldDescription className="text-[11px] text-[var(--text-muted)]">
                            Leave blank for outbound-only bot tokens or webhooks. For custom Slack
                            Apps in separate workspaces, paste Basic Information → Signing Secret to
                            verify inbound commands.
                          </FieldDescription>
                        </Field>
                      )}
                    </form>
                  </div>
                )}
              </div>

              <div className="shrink-0 px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--surface-card)] flex items-center justify-end gap-2">
                <DrawerClose className="inline-flex h-9 sm:h-8 items-center justify-center rounded-[8px] border border-transparent bg-[var(--surface-card)] px-3 text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] hover:shadow-[var(--shadow-border-hover)] transition-[background-color,box-shadow] duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]">
                  {drawerNativeSpec.oauthEnabled && !manualTokenExpanded ? "Close" : "Cancel"}
                </DrawerClose>
                {(!drawerNativeSpec.oauthEnabled || manualTokenExpanded) && (
                  <MarbleButton
                    type="submit"
                    form="native-integration-form"
                    variant="primary"
                    size="sm"
                    loading={connectNativeMutation.isPending}
                    disabled={
                      drawerNativeSpec.key === "t3code"
                        ? !providerSiteUrl.trim()
                        : !providerToken.trim()
                    }
                  >
                    {connectNativeMutation.isPending
                      ? "Saving…"
                      : drawerNativeExactMatch
                        ? `Update ${drawerNativeExactMatch.displayName}`
                        : drawerProviderConnections.length > 0
                          ? `Add New ${drawerNativeSpec.name} Account`
                          : `Save ${drawerNativeSpec.name}`}
                  </MarbleButton>
                )}
              </div>
            </>
          )}
          {drawer?.kind === "new-mcp" && (
            <>
              <div className="shrink-0 px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <ProviderTile provider="mcp" />
                  <div className="min-w-0 space-y-0.5">
                    <DrawerTitle className="text-base font-bold text-[var(--text-primary)] tracking-[-0.02em]">
                      Connect Custom MCP Server
                    </DrawerTitle>
                    <DrawerDescription className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      Supports OAuth 2.1 + PKCE + Dynamic Client Registration with automatic{" "}
                      <code className="font-mono">tools/list</code> discovery.
                    </DrawerDescription>
                  </div>
                </div>
                <DrawerClose
                  aria-label="Close MCP drawer"
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <X className="size-4" strokeWidth={2} aria-hidden="true" />
                </DrawerClose>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 space-y-5">
                {/* Concentric: 6px item + 4px padding = 10px */}
                <SegmentedControl<"oauth" | "token">
                  aria-label="MCP authentication mode"
                  value={mcpMode}
                  onValueChange={(next) => {
                    if (next) setMcpMode(next);
                  }}
                  className="grid grid-cols-2 rounded-[10px] bg-[var(--surface-muted)] p-1"
                >
                  <SegmentedControlIndicator className="rounded-[6px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)]" />
                  <SegmentedControlItem
                    value="oauth"
                    className="rounded-[6px] py-1.5 text-xs font-medium text-[var(--text-secondary)] text-center transition-colors cursor-pointer select-none [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] data-checked:font-semibold data-checked:text-[var(--text-primary)] hover:text-[var(--text-primary)]"
                  >
                    OAuth 2.1 Login
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    value="token"
                    className="rounded-[6px] py-1.5 text-xs font-medium text-[var(--text-secondary)] text-center transition-colors cursor-pointer select-none [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] data-checked:font-semibold data-checked:text-[var(--text-primary)] hover:text-[var(--text-primary)]"
                  >
                    API Key / Token
                  </SegmentedControlItem>
                </SegmentedControl>

                <form id="new-mcp-form" onSubmit={handleMcpSubmit} className="space-y-4">
                  <Field name="mcp-name" className="space-y-1.5">
                    <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                      Server display name
                    </FieldLabel>
                    <Input
                      required={mcpMode === "token"}
                      placeholder={
                        activeProject ? `My MCP — ${activeProject.name}` : "My Remote MCP"
                      }
                      value={displayName}
                      onValueChange={setDisplayName}
                      className={FIELD_INPUT_CLASS}
                    />
                  </Field>

                  {activeProject && (
                    <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3 text-xs">
                      <span className="font-semibold text-[var(--text-secondary)]">
                        Server Scope
                      </span>
                      <div className="inline-flex rounded-[8px] bg-[var(--surface-muted)] p-0.5">
                        <button
                          type="button"
                          onClick={() => setMcpScope("global")}
                          className={`rounded-[6px] px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                            mcpScope === "global"
                              ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          Global (Shared)
                        </button>
                        <button
                          type="button"
                          onClick={() => setMcpScope("project")}
                          className={`rounded-[6px] px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                            mcpScope === "project"
                              ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs"
                              : "text-[var(--text-secondary)]"
                          }`}
                        >
                          Private to {activeProject.name}
                        </button>
                      </div>
                    </div>
                  )}

                  <Field name="mcp-url" className="space-y-1.5">
                    <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                      MCP endpoint URL
                    </FieldLabel>
                    <Input
                      type="url"
                      required
                      placeholder="https://mcp.example.com/mcp"
                      value={endpointUrl}
                      onValueChange={(next) => {
                        setEndpointUrl(next);
                        if (!mcpAuthFormatManualRef.current) {
                          setMcpAuthFormat(isRawAuthMcpEndpoint(next) ? "raw" : "bearer");
                        }
                      }}
                      className={FIELD_INPUT_CLASS}
                    />
                  </Field>

                  {mcpMode === "token" && (
                    <Field name="mcp-tool" className="space-y-1.5">
                      <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                        MCP tool name (optional)
                      </FieldLabel>
                      <Input
                        placeholder="list_tasks"
                        value={toolName}
                        onValueChange={setToolName}
                        className={FIELD_INPUT_CLASS}
                      />
                      <FieldDescription className="text-[11px] text-[var(--text-muted)]">
                        Leave blank to auto-detect from{" "}
                        <code className="font-mono">tools/list</code>.
                      </FieldDescription>
                    </Field>
                  )}

                  {mcpMode === "token" && (
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[var(--text-primary)]">
                            Authorization header format
                          </span>
                          {isRawAuthMcpEndpoint(endpointUrl) && mcpAuthFormat === "raw" && (
                            <span className="inline-flex items-center rounded-full bg-[var(--accent-brand-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-brand-text)]">
                              Sprinto detected
                            </span>
                          )}
                        </div>
                        <SegmentedControl<McpAuthHeaderFormat>
                          aria-label="Authorization header format"
                          value={mcpAuthFormat}
                          onValueChange={(next) => {
                            if (!next) return;
                            mcpAuthFormatManualRef.current = true;
                            setMcpAuthFormat(next);
                          }}
                          className="grid grid-cols-2 rounded-[10px] bg-[var(--surface-muted)] p-1"
                        >
                          <SegmentedControlIndicator className="rounded-[6px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)]" />
                          <SegmentedControlItem
                            value="bearer"
                            className="rounded-[6px] py-1.5 text-xs font-medium text-[var(--text-secondary)] text-center transition-colors cursor-pointer select-none [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] data-checked:font-semibold data-checked:text-[var(--text-primary)] hover:text-[var(--text-primary)]"
                          >
                            Bearer Token
                          </SegmentedControlItem>
                          <SegmentedControlItem
                            value="raw"
                            className="rounded-[6px] py-1.5 text-xs font-medium text-[var(--text-secondary)] text-center transition-colors cursor-pointer select-none [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] data-checked:font-semibold data-checked:text-[var(--text-primary)] hover:text-[var(--text-primary)]"
                          >
                            Raw API Key
                          </SegmentedControlItem>
                        </SegmentedControl>
                      </div>

                      <Field name="mcp-auth" className="space-y-1.5">
                        <FieldLabel className="block text-xs font-semibold text-[var(--text-primary)]">
                          {mcpAuthFormat === "raw"
                            ? "Developer API key (optional)"
                            : "Bearer token (optional)"}
                        </FieldLabel>
                        <SecretFieldInput
                          value={authHeader}
                          onValueChange={setAuthHeader}
                          placeholder={
                            mcpAuthFormat === "raw"
                              ? "Paste raw developer key (e.g. Sprinto UUID)"
                              : "Paste token (Bearer prefix added automatically)"
                          }
                          toggleLabel="Toggle MCP authorization header visibility"
                        />
                        <div className="flex items-center gap-1.5 rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
                          <KeyRound
                            className="size-3.5 shrink-0 text-[var(--text-muted)]"
                            strokeWidth={1.5}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            {mcpAuthFormat === "raw"
                              ? "Authorization: <developer-key>"
                              : "Authorization: Bearer <token>"}
                          </span>
                        </div>
                        <FieldDescription className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                          {mcpAuthFormat === "raw"
                            ? 'Sent verbatim without a "Bearer" prefix — required for Sprinto Developer API keys. Stored server-side in D1.'
                            : 'Prepends "Bearer " unless already included. Stored server-side in D1 and never returned in API responses.'}
                        </FieldDescription>
                      </Field>
                    </div>
                  )}
                </form>
              </div>

              <div className="shrink-0 px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--surface-card)] flex items-center justify-end gap-2">
                <DrawerClose className="inline-flex h-9 sm:h-8 items-center justify-center rounded-[8px] border border-transparent bg-[var(--surface-card)] px-3 text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] hover:shadow-[var(--shadow-border-hover)] transition-[background-color,box-shadow] duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]">
                  Cancel
                </DrawerClose>
                <MarbleButton
                  type="submit"
                  form="new-mcp-form"
                  variant="primary"
                  size="sm"
                  loading={startMcpOAuthMutation.isPending || createMcpMutation.isPending}
                  disabled={!endpointUrl.trim()}
                >
                  {mcpMode === "oauth" ? (
                    <>
                      <ExternalLink
                        className="size-3.5 rtl:-scale-x-100"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      {startMcpOAuthMutation.isPending
                        ? "Discovering OAuth…"
                        : "Connect & Login (OAuth 2.1)"}
                    </>
                  ) : (
                    <>
                      <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
                      {createMcpMutation.isPending ? "Registering…" : "Add MCP Server"}
                    </>
                  )}
                </MarbleButton>
              </div>
            </>
          )}
          {drawer?.kind === "mcp-settings" && drawerMcpConn && (
            <>
              <div className="shrink-0 px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <ProviderTile provider="mcp" />
                  <div className="min-w-0 space-y-0.5">
                    <DrawerTitle className="text-base font-bold text-[var(--text-primary)] tracking-[-0.02em] truncate">
                      {drawerMcpConn.displayName}
                    </DrawerTitle>
                    <DrawerDescription className="font-mono text-[11px] text-[var(--text-secondary)] truncate">
                      {drawerMcpConn.endpointUrl}
                    </DrawerDescription>
                  </div>
                </div>
                <DrawerClose
                  aria-label="Close MCP settings"
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <X className="size-4" strokeWidth={2} aria-hidden="true" />
                </DrawerClose>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 space-y-5">
                <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] p-3.5 flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <StatusPill tone={drawerMcpConn.status === "connected" ? "mint" : "amber"}>
                        {drawerMcpConn.status === "connected"
                          ? "Connected"
                          : drawerMcpConn.status === "error"
                            ? "Needs attention"
                            : "Disconnected"}
                      </StatusPill>
                      <StatusPill tone={drawerMcpConn.authMode === "oauth" ? "violet" : "neutral"}>
                        {authModeLabel(drawerMcpConn.authMode)}
                      </StatusPill>
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums pt-1">
                      {formatRelativeSyncTime(drawerMcpConn.lastSyncedAt).relative}
                    </div>
                  </div>
                  <MarbleButton
                    variant="outline"
                    size="sm"
                    loading={discoverToolsMutation.isPending}
                    onClick={() => discoverToolsMutation.mutate(drawerMcpConn.id)}
                  >
                    <Wrench className="size-3.5" strokeWidth={2} aria-hidden="true" />
                    {discoverToolsMutation.isPending ? "Refreshing…" : "Refresh tools"}
                  </MarbleButton>
                </div>

                {drawerMcpConn.status === "error" && (
                  <div
                    role="alert"
                    className="rounded-[10px] border border-amber-500/30 bg-amber-500/8 p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle
                        className="size-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      <p className="text-xs text-[var(--text-primary)] leading-relaxed break-words">
                        {drawerMcpConn.lastError ||
                          "The last sync failed. Retry syncing or reconnect OAuth."}
                      </p>
                    </div>
                    {drawerMcpConn.authMode === "oauth" && drawerMcpConn.endpointUrl && (
                      <MarbleButton
                        variant="primary"
                        size="sm"
                        disabled={reconnectMcpOAuthMutation.isPending}
                        onClick={() => reconnectMcpOAuthMutation.mutate(drawerMcpConn)}
                      >
                        <ExternalLink className="size-3.5" strokeWidth={2} aria-hidden="true" />
                        {reconnectMcpOAuthMutation.isPending
                          ? "Connecting…"
                          : "Reconnect via OAuth 2.1"}
                      </MarbleButton>
                    )}
                  </div>
                )}

                {drawerMcpConn.availableTools.length > 0 && (
                  <div className="space-y-3.5">
                    <div className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] p-3.5 space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-xs font-semibold text-[var(--text-primary)]">
                            Smart task sync planner
                          </div>
                          <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                            Inspects read-only tool schemas once to pick actionable work tools (or
                            mark as AI Brain only).
                          </p>
                        </div>
                        <MarbleButton
                          variant="outline"
                          size="sm"
                          loading={planMcpSyncMutation.isPending}
                          onClick={() => planMcpSyncMutation.mutate(drawerMcpConn.id)}
                        >
                          <Sparkles
                            className="size-3.5"
                            strokeWidth={2}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          {planMcpSyncMutation.isPending
                            ? "Planning…"
                            : drawerMcpConn.syncPlan
                              ? "Re-plan"
                              : "Auto-detect"}
                        </MarbleButton>
                      </div>

                      {drawerMcpConn.syncPlan && (
                        <div className="rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2.5 space-y-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <StatusPill
                              tone={drawerMcpConn.syncPlan.mode === "tasks" ? "violet" : "neutral"}
                            >
                              {drawerMcpConn.syncPlan.mode === "tasks"
                                ? `Tasks · ${drawerMcpConn.syncPlan.steps.length} ${drawerMcpConn.syncPlan.steps.length === 1 ? "tool" : "tools"}`
                                : "AI Brain only"}
                            </StatusPill>
                            <StatusPill tone="mint">
                              {drawerMcpConn.syncPlan.generatedBy === "ai" ? "AI planned" : "Auto"}
                            </StatusPill>
                          </div>
                          <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                            {drawerMcpConn.syncPlan.rationale}
                          </p>
                          {drawerMcpConn.syncPlan.steps.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {drawerMcpConn.syncPlan.steps.map((step) => (
                                <span
                                  key={step.toolName}
                                  className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-primary)]"
                                >
                                  {step.toolName}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        Active sync tool override
                      </div>
                      <IntegrationSelect
                        ariaLabel={`Select sync tool for ${drawerMcpConn.displayName}`}
                        value={drawerMcpConn.toolName ?? "__brain_only__"}
                        placeholder="Select sync tool"
                        options={[
                          {
                            value: "__brain_only__",
                            label: "No task sync (AI Brain only)",
                            description: "Skip background task pulling; query live in AI Brain",
                          },
                          ...(drawerMcpConn.syncPlan &&
                          drawerMcpConn.syncPlan.mode === "tasks" &&
                          drawerMcpConn.syncPlan.steps.length > 0
                            ? [
                                {
                                  value: "__ai_mcp_sync__",
                                  label: `Smart AI Sync Plan (${drawerMcpConn.syncPlan.steps.length} ${drawerMcpConn.syncPlan.steps.length === 1 ? "tool" : "tools"})`,
                                  description: drawerMcpConn.syncPlan.steps
                                    .map((s) => s.toolName)
                                    .join(", "),
                                },
                              ]
                            : []),
                          ...(drawerMcpConn.availableTools.some((t) => t.name === "list_meetings")
                            ? [
                                {
                                  value: "__meeting_tasks__",
                                  label: "Auto: Meeting Summary + Transcript AI",
                                  description: "Extracts your action items across meetings",
                                },
                              ]
                            : []),
                          ...drawerMcpConn.availableTools.map((t) => ({
                            value: t.name,
                            label: t.name,
                            description: [
                              t.requiredArgs?.length
                                ? `Requires: ${t.requiredArgs.join(", ")}`
                                : null,
                              t.description || null,
                            ]
                              .filter(Boolean)
                              .join(" · "),
                          })),
                        ]}
                        onChange={(nextTool) =>
                          updateToolMutation.mutate({
                            id: drawerMcpConn.id,
                            nextTool,
                          })
                        }
                      />
                    </div>
                  </div>
                )}

                <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3.5 space-y-1.5">
                  <IntegrationSwitch
                    checked={drawerMcpConn.aiBrainEnabled !== false}
                    disabled={setBrainSearchMutation.isPending}
                    label="Allow AI Brain live search (read-only tools)"
                    onCheckedChange={(enabled) =>
                      setBrainSearchMutation.mutate({
                        id: drawerMcpConn.id,
                        enabled,
                      })
                    }
                  />
                  <p className="text-[11px] text-[var(--text-muted)] leading-relaxed ps-11">
                    Lets AI Brain query read-only tools on demand when local worklogs and synced
                    tasks do not answer a question. Responses are cached to keep costs low.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="mono-label">
                    DISCOVERED TOOLS ({drawerMcpConn.availableTools.length})
                  </div>
                  {drawerMcpConn.availableTools.length === 0 ? (
                    <div className="rounded-[10px] border border-dashed border-[var(--border-strong)] p-4 text-xs text-[var(--text-secondary)]">
                      No tools cached yet. Click <strong>Refresh tools</strong> above to query{" "}
                      <code className="font-mono">tools/list</code>.
                    </div>
                  ) : (
                    <ul className="divide-y divide-[var(--border-subtle)] rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] overflow-hidden">
                      {drawerMcpConn.availableTools.map((tool) => {
                        const isSelected = drawerMcpConn.toolName === tool.name;
                        const isInPlan =
                          drawerMcpConn.toolName === "__ai_mcp_sync__" &&
                          Boolean(
                            drawerMcpConn.syncPlan?.steps.some((s) => s.toolName === tool.name),
                          );
                        return (
                          <li key={tool.name} className="px-3.5 py-2.5 space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <code className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                                {tool.name}
                              </code>
                              <div className="flex items-center gap-1.5 shrink-0">
                                {tool.requiredArgs && tool.requiredArgs.length > 0 && (
                                  <StatusPill tone="neutral">Args required</StatusPill>
                                )}
                                {tool.readOnly && <StatusPill tone="mint">Read-only</StatusPill>}
                                {(isSelected || isInPlan) && (
                                  <StatusPill tone="violet">
                                    {isInPlan ? "In Plan" : "Active"}
                                  </StatusPill>
                                )}
                              </div>
                            </div>
                            {tool.description && (
                              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                                {tool.description}
                              </p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>

              <div className="shrink-0 px-5 py-3.5 border-t border-[var(--border-subtle)] bg-[var(--surface-card)] flex items-center justify-between gap-2">
                <MarbleButton
                  variant="danger"
                  size="sm"
                  data-agent-confirm={`Disconnect ${drawerMcpConn.displayName}?`}
                  onClick={() => setDisconnectTarget(drawerMcpConn)}
                >
                  <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  Disconnect
                </MarbleButton>
                <DrawerClose className="inline-flex h-9 sm:h-8 items-center justify-center rounded-[8px] border border-transparent bg-[var(--btn-primary-bg)] px-3 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] shadow-[0_1px_2px_oklch(0_0_0_/_0.14)] transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]">
                  Done
                </DrawerClose>
              </div>
            </>
          )}
          {drawer?.kind === "alexa" && <AlexaDrawerContent />}
          {drawer?.kind === "slack-bot" && (
            <SlackBotDrawerContent
              initialIntegrationId={drawer.integrationId ?? null}
              onOpenConnect={(targetIntegrationId) => {
                const existing = targetIntegrationId
                  ? connected.find((c) => c.id === targetIntegrationId)
                  : undefined;
                if (existing) {
                  openNativeDrawer("slack", { existing, expandManualToken: true });
                } else {
                  const slackCount = connected.filter((c) => c.provider === "slack").length;
                  openNativeDrawer("slack", {
                    presetLabel: activeProject
                      ? `Slack — ${activeProject.name}`
                      : `Slack Workspace ${slackCount + 1}`,
                    presetScope: activeProject ? "project" : "global",
                    expandManualToken: true,
                  });
                }
              }}
            />
          )}
        </DrawerContent>
      </Drawer>
      <AlertDialog
        open={disconnectTarget !== null}
        onOpenChange={(next) => {
          if (!next) setDisconnectTarget(null);
        }}
      >
        <AlertDialogBackdrop className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
        <AlertDialogContent className="fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-[16px] border border-transparent bg-[var(--surface-card)] p-5 shadow-[var(--shadow-border),0_20px_50px_-12px_rgba(15,23,42,0.35)] dark:shadow-[var(--shadow-border),0_24px_56px_-12px_rgba(0,0,0,0.65)] space-y-4 outline-none transition-[opacity,transform] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none">
          {disconnectTarget && (
            <>
              <div className="flex items-start gap-3">
                <ProviderTile provider={disconnectTarget.provider} size="sm" />
                <div className="min-w-0 space-y-1">
                  <AlertDialogTitle className="text-base font-bold text-[var(--text-primary)] tracking-[-0.02em]">
                    Disconnect {disconnectTarget.displayName}?
                  </AlertDialogTitle>
                  <AlertDialogDescription className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    Stored credentials will be removed and automatic syncing will stop. Tasks and
                    worklog links already imported into TrackerDo will stay intact.
                  </AlertDialogDescription>
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <AlertDialogClose className="inline-flex h-9 sm:h-8 items-center justify-center rounded-[8px] border border-transparent bg-[var(--surface-card)] px-3 text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] hover:shadow-[var(--shadow-border-hover)] transition-[background-color,box-shadow] duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)]">
                  Cancel
                </AlertDialogClose>
                <MarbleButton
                  variant="danger"
                  size="sm"
                  loading={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate(disconnectTarget.id)}
                >
                  <Trash2 className="size-3.5" strokeWidth={2} aria-hidden="true" />
                  {deleteMutation.isPending ? "Disconnecting…" : "Disconnect"}
                </MarbleButton>
              </div>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
