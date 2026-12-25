import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type {
  AgentCadence,
  AgentScheduleItem,
  DevinSessionItem,
  IntegrationConnection,
} from "@trackerdo/api-contract";
import {
  EmptyStateCard,
  MarbleButton,
  MarbleCard,
  StatusPill,
  useAgentsWorkspaceMode,
} from "@trackerdo/ui";
import { Input } from "@ui-sdk/react/input";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { toast } from "@ui-sdk/react/toast";
import {
  Activity,
  ArrowRight,
  Bell,
  Bot,
  CalendarClock,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  MessageSquare,
  Pause,
  Play,
  Plus,
  Send,
  Trash2,
  Zap,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  AgentChatWorkspace,
  OpenChatsStatusPill,
} from "../components/agents/AgentChatWorkspace.js";
import { DevinAutomationsTab } from "../components/agents/DevinAutomationsTab.js";
import { DevinBotsTab } from "../components/agents/DevinBotsTab.js";
import { DevinPlaybooksTab } from "../components/agents/DevinPlaybooksTab.js";
import { useLiveActivityQuery } from "../components/agents/LiveActivityPill.js";
import { LiveRunsTab } from "../components/agents/LiveRunsTab.js";
import { getAgentActivityCounts } from "../components/agents/SyncActivityDrawer.js";
import { trackEvent } from "../lib/analytics.js";
import { getActiveTimePreferences, runApi } from "../lib/api-client.js";
import { useProjectScope } from "../lib/project-scope.js";
import { useWebMcpPageContext, useWebMcpTools } from "../lib/webmcp/index.js";

const FIELD_INPUT =
  "w-full h-10 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20";

const DETECTED_TZ = getActiveTimePreferences().timezone;

const AGENT_PRESETS: Array<{
  name: string;
  description: string;
  cadence: AgentCadence;
  runTime: string;
  prompt: string;
  allowInAppNotify: boolean;
  allowSlackReminder: boolean;
  allowDevinFix: boolean;
  allowCreateTask: boolean;
}> = [
  {
    name: "Morning Overall Briefing & To-Do",
    description:
      "Reviews past personal notes, carry-over notes, task comments, open PRs, and Kanban tasks to deliver your daily priority plan.",
    cadence: "daily",
    runTime: "09:00",
    prompt:
      "Review my past personal notes (worklog next-day notes and task comments), open Kanban tasks, and active GitHub PRs. Give me a crisp overall morning update with my Top 3 priorities, any forgotten commitments from my notes, and send it as an in-app notification.",
    allowInAppNotify: true,
    allowSlackReminder: false,
    allowDevinFix: false,
    allowCreateTask: true,
  },
  {
    name: "EOD Follow-up & Slack Reminders",
    description:
      "Checks personal notes and tasks for people waiting on updates and sends polite Slack reminders or a self check-in.",
    cadence: "weekdays",
    runTime: "17:30",
    prompt:
      "Scan my recent personal task notes and daily worklogs for pending follow-ups or reminders owed to teammates. Send a concise Slack reminder if a teammate or channel needs an update, and send me an in-app wrap-up notification of anything still open.",
    allowInAppNotify: true,
    allowSlackReminder: true,
    allowDevinFix: false,
    allowCreateTask: false,
  },
  {
    name: "Failing PR & Blocker Triage (Devin)",
    description:
      "Spots failing CI Pull Requests or blocked bugs and notifies you or dispatches Devin to investigate.",
    cadence: "weekdays",
    runTime: "10:30",
    prompt:
      "Check my open GitHub PRs and tasks for failing CI checks or blocked issues mentioned in my task comments. Summarize blockers in an in-app notification, and if Devin is connected and a clear bug task is flagged, start a Devin session to fix it.",
    allowInAppNotify: true,
    allowSlackReminder: false,
    allowDevinFix: true,
    allowCreateTask: false,
  },
];

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function cadenceLabel(sched: AgentScheduleItem): string {
  if (sched.cadence === "hourly") return "Every hour";
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  if (sched.cadence === "weekly") {
    return `Weekly (${days[sched.dayOfWeek ?? 1]}) at ${sched.runTime}`;
  }
  if (sched.cadence === "weekdays") return `Weekdays at ${sched.runTime}`;
  return `Daily at ${sched.runTime}`;
}

function useCanDockDesktop(): boolean {
  const [canDock, setCanDock] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1280px) and (min-height: 600px)").matches
      : true,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1280px) and (min-height: 600px)");
    const onChange = (ev: MediaQueryListEvent) => setCanDock(ev.matches);
    setCanDock(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return canDock;
}

export function AgentsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const routeSearch = useSearch({ from: "/agents" });
  const { activeProject, projects } = useProjectScope();
  const canDockDesktop = useCanDockDesktop();

  const [activeTab, setActiveTab] = useState<
    "live" | "bots" | "devin" | "automations" | "schedules"
  >(() => routeSearch.tab ?? "live");
  const [chatMode, setChatMode] = useAgentsWorkspaceMode("agents-chat", "docked");
  const [openChatSessionIds, setOpenChatSessionIds] = useState<string[]>(() =>
    [routeSearch.sessionId, routeSearch.sessionId2]
      .filter((id): id is string => Boolean(id))
      .filter((id, idx, arr) => arr.indexOf(id) === idx)
      .slice(0, 2),
  );
  const selectedDevinSessionId = openChatSessionIds[0] ?? null;
  const [selectedBotId, setSelectedBotId] = useState<string | null>(
    () => routeSearch.botId ?? null,
  );
  const [selectedDevinIntegrationId, setSelectedDevinIntegrationId] = useState<string>("");

  // Reset manual Devin account override when switching project boards
  const activeProjectIdForReset = activeProject?.id ?? "all";
  useEffect(() => {
    if (activeProjectIdForReset) {
      setSelectedDevinIntegrationId("");
    }
  }, [activeProjectIdForReset]);

  useEffect(() => {
    if (routeSearch.tab && routeSearch.tab !== activeTab) {
      setActiveTab(routeSearch.tab);
    }
    if (routeSearch.sessionId || routeSearch.sessionId2) {
      const next = [routeSearch.sessionId, routeSearch.sessionId2]
        .filter((id): id is string => Boolean(id))
        .filter((id, idx, arr) => arr.indexOf(id) === idx)
        .slice(0, 2);
      setOpenChatSessionIds((prev) =>
        prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next,
      );
    }
    if (routeSearch.botId) {
      setSelectedBotId(routeSearch.botId);
    }
  }, [
    routeSearch.tab,
    routeSearch.sessionId,
    routeSearch.sessionId2,
    routeSearch.botId,
    activeTab,
  ]);

  const handleTabChange = (next: string | null) => {
    if (
      next === "live" ||
      next === "bots" ||
      next === "devin" ||
      next === "automations" ||
      next === "schedules"
    ) {
      setActiveTab(next);
      void navigate({
        to: "/agents",
        search: {
          tab: next,
          sessionId: openChatSessionIds[0] ?? undefined,
          sessionId2: openChatSessionIds[1] ?? undefined,
          botId: next === "bots" ? (selectedBotId ?? undefined) : undefined,
        },
        replace: true,
      });
    }
  };

  const liveActivityQuery = useLiveActivityQuery(activeProject?.id);

  // New schedule form state
  const [showCreator, setShowCreator] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const [cadence, setCadence] = useState<AgentCadence>("daily");
  const [runTime, setRunTime] = useState("09:00");
  const [dayOfWeek, setDayOfWeek] = useState<number>(1);
  const [timezone, setTimezone] = useState(DETECTED_TZ);
  const [allowInAppNotify, setAllowInAppNotify] = useState(true);
  const [allowSlackReminder, setAllowSlackReminder] = useState(false);
  const [allowDevinFix, setAllowDevinFix] = useState(false);
  const [allowCreateTask, setAllowCreateTask] = useState(false);
  const [requireSlackApproval, setRequireSlackApproval] = useState(false);
  const [slackTarget, setSlackTarget] = useState("");

  // Ad-hoc agent prompt
  const [adHocPrompt, setAdHocPrompt] = useState(
    "Review my past personal notes, worklog carry-overs, and open tasks. Give me an overall update of what to do today and send me an in-app notification.",
  );
  const [adHocSlack, setAdHocSlack] = useState(false);
  const [adHocDevin, setAdHocDevin] = useState(false);

  // Quick Slack reminder form
  const [quickSlackTarget, setQuickSlackTarget] = useState("");
  const [quickSlackMsg, setQuickSlackMsg] = useState("");

  // Quick Self Notification form
  const [selfTitle, setSelfTitle] = useState("");
  const [selfBody, setSelfBody] = useState("");

  const schedulesQuery = useQuery({
    queryKey: ["agents", "schedules", activeProject?.id ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.agents.listSchedules({
          query: activeProject ? { projectId: activeProject.id } : {},
        }),
      ),
  });

  const runsQuery = useQuery({
    queryKey: ["agents", "runs"],
    queryFn: () => runApi((api) => api.agents.listRuns({ query: { limit: "20" } })),
  });

  const integrationsQuery = useQuery({
    queryKey: ["integrations", "list"],
    queryFn: () => runApi((api) => api.integrations.list()),
  });

  const slackTargetsQuery = useQuery({
    queryKey: ["agents", "slack-targets", activeProject?.id ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.agents.listSlackTargets({
          query: activeProject ? { projectId: activeProject.id } : {},
        }),
      ),
  });

  const devinSessionsQuery = useQuery({
    queryKey: ["devin", "sessions", activeProject?.id ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.devin.listSessions({
          query: activeProject ? { projectId: activeProject.id } : {},
        }),
      ),
  });

  const createScheduleMutation = useMutation({
    mutationFn: (payload: {
      name: string;
      description?: string;
      prompt: string;
      cadence: AgentCadence;
      runTime: string;
      dayOfWeek?: number | null;
      timezone: string;
      allowInAppNotify: boolean;
      allowSlackReminder: boolean;
      allowDevinFix: boolean;
      allowCreateTask: boolean;
      requireSlackApproval?: boolean;
      slackTarget?: string | null;
    }) =>
      runApi((api) =>
        api.agents.createSchedule({
          payload: {
            ...payload,
            projectId: activeProject?.id,
          },
        }),
      ),
    onSuccess: async (created) => {
      trackEvent("agent_schedule_created", {
        cadence: created.cadence,
        allow_slack: created.allowSlackReminder,
        allow_devin: created.allowDevinFix,
      });
      setShowCreator(false);
      setName("");
      setDescription("");
      setPrompt("");
      setSlackTarget("");
      await queryClient.invalidateQueries({ queryKey: ["agents", "schedules"] });
      toast.success(`Scheduled agent "${created.name}"`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not create schedule");
    },
  });

  const toggleScheduleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      runApi((api) => api.agents.updateSchedule({ params: { id }, payload: { enabled } })),
    onSuccess: async (updated) => {
      await queryClient.invalidateQueries({ queryKey: ["agents", "schedules"] });
      toast.info(updated.enabled ? `Resumed "${updated.name}"` : `Paused "${updated.name}"`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not update schedule");
    },
  });

  const deleteScheduleMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.agents.deleteSchedule({ params: { id } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["agents", "schedules"] });
      toast.success("Schedule removed");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete schedule");
    },
  });

  const runScheduleMutation = useMutation({
    mutationFn: (id: string) => runApi((api) => api.agents.runSchedule({ params: { id } })),
    onSuccess: async (run) => {
      trackEvent("agent_run_triggered", {
        trigger: "manual",
        actions_count: run.actions.length,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agents", "runs"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "schedules"] }),
        queryClient.invalidateQueries({ queryKey: ["notifications"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["devin"] }),
      ]);
      toast.success(
        `Agent finished (${run.actions.length} ${run.actions.length === 1 ? "action" : "actions"} taken)`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Agent run failed");
    },
  });

  const runAdHocMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.agents.runAdHoc({
          payload: {
            prompt: adHocPrompt.trim(),
            allowInAppNotify: true,
            allowSlackReminder: adHocSlack,
            allowDevinFix: adHocDevin,
            allowCreateTask: true,
            slackTarget: quickSlackTarget.trim() || undefined,
          },
        }),
      ),
    onSuccess: async (run) => {
      trackEvent("agent_run_triggered", {
        trigger: "ad_hoc",
        actions_count: run.actions.length,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["agents", "runs"] }),
        queryClient.invalidateQueries({ queryKey: ["notifications"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["devin"] }),
      ]);
      toast.success(
        `Agent completed (${run.actions.length} ${run.actions.length === 1 ? "action" : "actions"})`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Agent run failed");
    },
  });

  const sendSlackMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.agents.sendSlackReminder({
          payload: {
            target: quickSlackTarget.trim() || undefined,
            message: quickSlackMsg.trim(),
          },
        }),
      ),
    onSuccess: (res) => {
      setQuickSlackMsg("");
      toast.success(`Slack reminder sent to ${res.resolvedTarget}`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to send Slack reminder");
    },
  });

  const selfNotifyMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.notifications.create({
          payload: {
            title: selfTitle.trim(),
            body: selfBody.trim(),
            kind: "reminder",
            actionUrl: "/agents",
          },
        }),
      ),
    onSuccess: async () => {
      setSelfTitle("");
      setSelfBody("");
      await queryClient.invalidateQueries({ queryKey: ["notifications"] });
      toast.success("In-app notification delivered to your bell!");
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not send notification");
    },
  });

  const connected = integrationsQuery.data ?? [];
  const allDevinIntegrations = useMemo<readonly IntegrationConnection[]>(
    () => connected.filter((c) => c.provider === "devin"),
    [connected],
  );
  const boardDevinIntegrations = useMemo<readonly IntegrationConnection[]>(() => {
    if (!activeProject) return allDevinIntegrations;
    const bound = allDevinIntegrations.filter(
      (c) =>
        c.ownerProjectId === activeProject.id ||
        (c.boundProjectIds ?? []).includes(activeProject.id),
    );
    return bound.length > 0 ? bound : allDevinIntegrations;
  }, [activeProject, allDevinIntegrations]);
  const devinConnected = allDevinIntegrations.length > 0;
  const slackConnected = connected.some((c) => c.provider === "slack");
  const schedules = schedulesQuery.data ?? [];
  const runs = runsQuery.data ?? [];
  const devinSessions =
    (liveActivityQuery.data?.devinSessions?.length ?? 0) > 0
      ? (liveActivityQuery.data?.devinSessions ?? [])
      : (devinSessionsQuery.data ?? []);
  const slackTargets = slackTargetsQuery.data;
  const activeRunBadgeCount = getAgentActivityCounts(liveActivityQuery.data).totalAgentActive;
  const openChatSessions = useMemo(() => {
    const resolved: DevinSessionItem[] = [];
    for (const id of openChatSessionIds) {
      const match = devinSessions.find((s) => s.id === id || s.devinSessionId === id);
      if (match && !resolved.some((r) => r.id === match.id)) {
        resolved.push(match);
      }
    }
    return resolved.slice(0, 2);
  }, [openChatSessionIds, devinSessions]);

  const syncChatSearch = useCallback(
    (nextIds: readonly string[]) => {
      void navigate({
        to: "/agents",
        search: {
          tab: activeTab,
          sessionId: nextIds[0] ?? undefined,
          sessionId2: nextIds[1] ?? undefined,
          botId: activeTab === "bots" ? (selectedBotId ?? undefined) : undefined,
        },
        replace: true,
      });
    },
    [activeTab, navigate, selectedBotId],
  );

  const openDevinSessionDrawer = useCallback(
    (session: DevinSessionItem) => {
      setOpenChatSessionIds((prev) => {
        if (prev.includes(session.id)) return prev;
        const second = prev[1];
        const next = second ? [session.id, second] : [session.id];
        syncChatSearch(next);
        return next;
      });
    },
    [syncChatSearch],
  );

  const openSecondDevinSession = useCallback(
    (session: DevinSessionItem) => {
      setOpenChatSessionIds((prev) => {
        const first = prev[0];
        if (!first) {
          const next = [session.id];
          syncChatSearch(next);
          return next;
        }
        if (first === session.id || prev[1] === session.id) return prev;
        const next = [first, session.id];
        syncChatSearch(next);
        return next;
      });
      // Give 2 side-by-side chats plenty of room if currently in narrow Side Peek
      if (chatMode === "side") {
        setChatMode("center");
      }
    },
    [chatMode, setChatMode, syncChatSearch],
  );

  const replaceChatSessionAt = useCallback(
    (slotIndex: 0 | 1, session: DevinSessionItem) => {
      setOpenChatSessionIds((prev) => {
        const next = [...prev];
        next[slotIndex] = session.id;
        const deduped = next.filter((id, i, arr) => arr.indexOf(id) === i).slice(0, 2);
        syncChatSearch(deduped);
        return deduped;
      });
    },
    [syncChatSearch],
  );

  const swapChatSessions = useCallback(() => {
    setOpenChatSessionIds((prev) => {
      const [first, second] = prev;
      if (!first || !second) return prev;
      const next = [second, first];
      syncChatSearch(next);
      return next;
    });
  }, [syncChatSearch]);

  const closeChatSessionAt = useCallback(
    (slotIndex: 0 | 1) => {
      setOpenChatSessionIds((prev) => {
        const next = prev.filter((_, i) => i !== slotIndex);
        syncChatSearch(next);
        return next;
      });
    },
    [syncChatSearch],
  );

  const closeDevinSessionDrawer = useCallback(() => {
    setOpenChatSessionIds([]);
    syncChatSearch([]);
  }, [syncChatSearch]);

  const isDockedDesktop = chatMode === "docked" && openChatSessions.length > 0 && canDockDesktop;

  const handleCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim()) return;
    createScheduleMutation.mutate({
      name: name.trim(),
      description: description.trim() || undefined,
      prompt: prompt.trim(),
      cadence,
      runTime,
      dayOfWeek: cadence === "weekly" ? dayOfWeek : null,
      timezone: timezone.trim() || "UTC",
      allowInAppNotify,
      allowSlackReminder,
      allowDevinFix,
      allowCreateTask,
      requireSlackApproval,
      slackTarget: slackTarget.trim() || null,
    });
  };

  useWebMcpPageContext("/agents", "Agents & Live Runs", {
    activeTab,
    devinConnected,
    slackConnected,
    activeRunBadgeCount,
    devinSessionsCount: devinSessions.length,
    schedulesCount: schedules.length,
    selectedDevinSessionId,
  });

  useWebMcpTools("page-agents", [
    {
      name: "trackerdo_agents_switch_tab",
      title: "Switch Agents Tab",
      description:
        "Switches the Agents Hub tab between live, bots, devin, automations, and schedules.",
      category: "agents",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          tab: { type: "string", enum: ["live", "bots", "devin", "automations", "schedules"] },
        },
        required: ["tab"],
        additionalProperties: false,
      },
      execute: (args) => {
        const next = String(args.tab);
        handleTabChange(next);
        return { ok: true, tab: next };
      },
    },
    {
      name: "list_devin_bots",
      title: "List Devin Bots",
      description:
        "List connected project-scoped Devin Bots (e.g., Holiday Bot, Outcome Bot) for the active board or all boards.",
      category: "agents",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "Optional Project Board ID" },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const pid =
          typeof args.projectId === "string" && args.projectId.trim()
            ? args.projectId.trim()
            : activeProject?.id;
        return runApi((api) =>
          api.devinBots.list({
            query: pid ? { projectId: pid } : {},
          }),
        );
      },
    },
    {
      name: "get_devin_bot_status",
      title: "Get Devin Bot Status & Child Sessions",
      description:
        "Fetch detailed status, Needs You queue, child sessions, and linked PRs for a specific Devin Bot.",
      category: "agents",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          botId: { type: "string", description: "Devin Bot ID" },
        },
        required: ["botId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const id = String(args.botId);
        return runApi((api) => api.devinBots.getById({ params: { id } }));
      },
    },
    {
      name: "sync_devin_bot",
      title: "Sync Devin Bot",
      description:
        "Trigger a fail-closed sync of a Devin Bot's child sessions, PRs, and Needs You alerts.",
      category: "agents",
      annotations: { idempotentHint: false },
      inputSchema: {
        type: "object",
        properties: {
          botId: { type: "string", description: "Devin Bot ID" },
        },
        required: ["botId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const id = String(args.botId);
        const res = await runApi((api) => api.devinBots.sync({ params: { id } }));
        void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
        return res;
      },
    },
    {
      name: "send_devin_bot_message",
      title: "Send Message to Devin Bot",
      description:
        "Send a persistent message to a Devin Bot or reply to unblock a waiting child session. Requires confirm=true.",
      category: "agents",
      annotations: { destructiveHint: false, idempotentHint: false },
      inputSchema: {
        type: "object",
        properties: {
          botId: { type: "string" },
          message: { type: "string" },
          targetChildSessionId: { type: "string" },
          confirm: {
            type: "boolean",
            description: "Must be true to confirm dispatching an external message to the Bot.",
          },
        },
        required: ["botId", "message", "confirm"],
        additionalProperties: false,
      },
      execute: async (args) => {
        if (args.confirm !== true) {
          return {
            ok: false,
            requiresConfirmation: true,
            message: "Set confirm=true to dispatch this message to the Devin Bot.",
          };
        }
        const res = await runApi((api) =>
          api.devinBots.sendMessage({
            params: { id: String(args.botId) },
            payload: {
              message: String(args.message),
              targetChildSessionId:
                typeof args.targetChildSessionId === "string" && args.targetChildSessionId.trim()
                  ? args.targetChildSessionId.trim()
                  : undefined,
            },
          }),
        );
        void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
        return res;
      },
    },
    {
      name: "delegate_task_to_devin_bot",
      title: "Delegate Kanban Task to Devin Bot",
      description:
        "Delegate a Kanban task to a board's Devin Bot with full project/PR/comment context. Requires confirm=true.",
      category: "agents",
      annotations: { destructiveHint: false, idempotentHint: false },
      inputSchema: {
        type: "object",
        properties: {
          botId: { type: "string" },
          taskId: { type: "string" },
          extraInstructions: { type: "string" },
          confirm: {
            type: "boolean",
            description: "Must be true to confirm delegating this task to the Devin Bot.",
          },
        },
        required: ["botId", "taskId", "confirm"],
        additionalProperties: false,
      },
      execute: async (args) => {
        if (args.confirm !== true) {
          return {
            ok: false,
            requiresConfirmation: true,
            message: "Set confirm=true to delegate this Kanban task to the Devin Bot.",
          };
        }
        const res = await runApi((api) =>
          api.devinBots.delegateTask({
            params: { id: String(args.botId) },
            payload: {
              taskId: String(args.taskId),
              extraInstructions:
                typeof args.extraInstructions === "string" && args.extraInstructions.trim()
                  ? args.extraInstructions.trim()
                  : undefined,
              includeTaskContext: true,
            },
          }),
        );
        void queryClient.invalidateQueries({ queryKey: ["devin-bots"] });
        return res;
      },
    },
    {
      name: "trackerdo_agents_get_live_runs",
      title: "Get Live Runs & Activity",
      description:
        "Returns active/recent background jobs, Devin sessions, and running/waiting counts.",
      category: "agents",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        runningCount: liveActivityQuery.data?.runningCount ?? 0,
        waitingCount: liveActivityQuery.data?.waitingCount ?? 0,
        jobs: liveActivityQuery.data?.jobs ?? [],
        devinSessions,
      }),
    },
    {
      name: "trackerdo_agents_trigger_sync",
      title: "Trigger Live Sync or Cancel Job",
      description:
        "Triggers sync-all sources, imports Devin org sessions, or cancels a stuck background job.",
      category: "agents",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["sync_all", "sync_devin_org", "cancel_job"] },
          jobId: { type: "string", description: "Required when action='cancel_job'" },
        },
        required: ["action"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const action = String(args.action);
        if (action === "sync_devin_org") {
          const res = await runApi((api) =>
            api.devin.syncOrgSessions({
              query: activeProject ? { projectId: activeProject.id } : {},
            }),
          );
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
            queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
          ]);
          toast.success(`Synced ${res.totalRemote} Devin sessions`);
          return res;
        }
        if (action === "cancel_job") {
          const id = String(args.jobId ?? "");
          if (!id) throw new Error("jobId is required to cancel a background job.");
          const cancelled = await runApi((api) => api.agents.cancelJob({ params: { id } }));
          await queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
          return cancelled;
        }
        const started = await runApi((api) => api.integrations.triggerSync({ payload: {} }));
        await queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
        toast.info("Background sync started");
        return started;
      },
    },
    {
      name: "trackerdo_agents_list_devin",
      title: "List Devin Sessions, Playbooks & Automations",
      description: "Lists tracked Devin sessions, Devin playbooks, and Devin automations.",
      category: "agents",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: async () => {
        if (!devinConnected) {
          return { connected: false, sessions: [], playbooks: [], automations: [] };
        }
        const [playbooks, automations] = await Promise.all([
          runApi((api) =>
            api.devin.listPlaybooks({
              query: activeProject ? { projectId: activeProject.id } : {},
            }),
          ),
          runApi((api) =>
            api.devin.listAutomations({
              query: activeProject ? { projectId: activeProject.id } : {},
            }),
          ),
        ]);
        return {
          connected: true,
          sessions: devinSessions,
          playbooks: playbooks.items,
          automations: automations.items,
        };
      },
    },
    {
      name: "trackerdo_agents_open_devin_session",
      title: "Open or Close Devin Session Drawer",
      description:
        "Opens the live DevinSessionPanel slide-over drawer for a session ID, or closes it.",
      category: "agents",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          sessionId: { type: "string", description: "Devin session ID" },
          close: { type: "boolean", default: false },
        },
        additionalProperties: false,
      },
      execute: (args) => {
        if (args.close === true) {
          closeDevinSessionDrawer();
          return { ok: true, open: false };
        }
        const needle = String(args.sessionId ?? "").trim();
        const found = devinSessions.find((s) => s.id === needle || s.devinSessionId === needle);
        if (!found) throw new Error(`Devin session "${needle}" not found.`);
        openDevinSessionDrawer(found);
        return { ok: true, open: true, sessionId: found.id, title: found.title };
      },
    },
    {
      name: "trackerdo_agents_launch_devin",
      title: "Launch Devin Session",
      description:
        "Starts a new Devin AI session with prompt, optional playbookId, repos, and mode (requires confirmation).",
      category: "agents",
      annotations: { consequentialHint: true },
      confirmMessage: (args) =>
        `Launch a new Devin AI session${args.title ? ` ("${String(args.title)}")` : ""}?`,
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string" },
          prompt: { type: "string" },
          playbookId: { type: "string" },
          repos: { type: "array", items: { type: "string" } },
        },
        required: ["prompt"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const created = await runApi((api) =>
          api.devin.createSession({
            payload: {
              title: typeof args.title === "string" ? args.title.trim() || undefined : undefined,
              prompt: String(args.prompt ?? "").trim(),
              playbookId:
                typeof args.playbookId === "string"
                  ? args.playbookId.trim() || undefined
                  : undefined,
              repos: Array.isArray(args.repos)
                ? args.repos.map((r) => String(r).trim()).filter(Boolean)
                : undefined,
            },
          }),
        );
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
          queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        ]);
        openDevinSessionDrawer(created);
        toast.success(`Devin started "${created.title}"`);
        return created;
      },
    },
    {
      name: "trackerdo_agents_close_devin",
      title: "Close Devin Session",
      description: "Archives/closes an active Devin session (requires confirmation).",
      category: "agents",
      annotations: { destructiveHint: true, consequentialHint: true },
      confirmMessage: (args) => `Close/archive Devin session ${String(args.sessionId)}?`,
      inputSchema: {
        type: "object",
        properties: {
          sessionId: { type: "string" },
        },
        required: ["sessionId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const id = String(args.sessionId);
        const closed = await runApi((api) => api.devin.closeSession({ params: { id } }));
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
          queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        ]);
        toast.success("Devin session closed");
        return closed;
      },
    },
    {
      name: "trackerdo_agents_create_playbook",
      title: "Create Devin Playbook",
      description: "Creates a new reusable Devin Playbook.",
      category: "agents",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string" },
          body: { type: "string" },
          macro: { type: "string" },
        },
        required: ["title", "body"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const created = await runApi((api) =>
          api.devin.createPlaybook({
            query: activeProject ? { projectId: activeProject.id } : {},
            payload: {
              title: String(args.title).trim(),
              body: String(args.body).trim(),
              macro: typeof args.macro === "string" ? args.macro.trim() || undefined : undefined,
            },
          }),
        );
        await queryClient.invalidateQueries({ queryKey: ["devin", "playbooks"] });
        toast.success(`Created Devin playbook "${created.title}"`);
        return created;
      },
    },
    {
      name: "trackerdo_agents_list_schedules",
      title: "List Personal Agent Schedules & Runs",
      description: "Returns all scheduled autonomous personal agents and their recent run logs.",
      category: "agents",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({ schedules, recentRuns: runs }),
    },
    {
      name: "trackerdo_agents_create_schedule",
      title: "Create Personal Agent Schedule",
      description:
        "Creates a scheduled autonomous personal agent (daily, weekdays, weekly, or hourly).",
      category: "agents",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string" },
          prompt: { type: "string" },
          description: { type: "string" },
          cadence: {
            type: "string",
            enum: ["hourly", "daily", "weekdays", "weekly"],
            default: "daily",
          },
          runTime: { type: "string", default: "09:00", description: "HH:MM in 24h format" },
          dayOfWeek: { type: "integer", minimum: 0, maximum: 6 },
          timezone: { type: "string" },
          allowInAppNotify: { type: "boolean", default: true },
          allowSlackReminder: { type: "boolean", default: false },
          allowDevinFix: { type: "boolean", default: false },
          allowCreateTask: { type: "boolean", default: false },
        },
        required: ["name", "prompt"],
        additionalProperties: false,
      },
      execute: async (args) => {
        handleTabChange("schedules");
        return await createScheduleMutation.mutateAsync({
          name: String(args.name).trim(),
          description:
            typeof args.description === "string" ? args.description.trim() || undefined : undefined,
          prompt: String(args.prompt).trim(),
          cadence: (args.cadence as AgentCadence | undefined) ?? "daily",
          runTime: typeof args.runTime === "string" ? args.runTime : "09:00",
          dayOfWeek: typeof args.dayOfWeek === "number" ? args.dayOfWeek : null,
          timezone:
            typeof args.timezone === "string" && args.timezone.trim()
              ? args.timezone.trim()
              : DETECTED_TZ,
          allowInAppNotify: args.allowInAppNotify !== false,
          allowSlackReminder: Boolean(args.allowSlackReminder),
          allowDevinFix: Boolean(args.allowDevinFix),
          allowCreateTask: Boolean(args.allowCreateTask),
        });
      },
    },
    {
      name: "trackerdo_agents_manage_schedule",
      title: "Pause, Resume, Run, or Delete Agent Schedule",
      description:
        "Enables, pauses, runs immediately, or deletes a personal agent schedule (deleting requires confirmation).",
      category: "agents",
      confirmMessage: (args) =>
        args.action === "delete"
          ? `Permanently delete agent schedule ${String(args.scheduleId)}?`
          : null,
      annotations: { destructiveHint: true, consequentialHint: true },
      inputSchema: {
        type: "object",
        properties: {
          scheduleId: { type: "string" },
          action: { type: "string", enum: ["enable", "pause", "run_now", "delete"] },
        },
        required: ["scheduleId", "action"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const id = String(args.scheduleId);
        const action = String(args.action);
        if (action === "delete") {
          await deleteScheduleMutation.mutateAsync(id);
          return { ok: true, deletedId: id };
        }
        if (action === "run_now") {
          return await runScheduleMutation.mutateAsync(id);
        }
        return await toggleScheduleMutation.mutateAsync({ id, enabled: action === "enable" });
      },
    },
    {
      name: "trackerdo_agents_run_adhoc",
      title: "Run Ad-Hoc Personal Agent",
      description:
        "Runs an ad-hoc personal agent prompt against your tasks, notes, and PRs. Requires confirmation if Slack or Devin actions are enabled.",
      category: "agents",
      confirmMessage: (args) =>
        args.allowSlackReminder || args.allowDevinFix
          ? "Run this ad-hoc agent with Slack/Devin external actions enabled?"
          : null,
      inputSchema: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          allowSlackReminder: { type: "boolean", default: false },
          allowDevinFix: { type: "boolean", default: false },
          slackTarget: { type: "string" },
        },
        required: ["prompt"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const promptText = String(args.prompt).trim();
        setAdHocPrompt(promptText);
        setAdHocSlack(Boolean(args.allowSlackReminder));
        setAdHocDevin(Boolean(args.allowDevinFix));
        const run = await runApi((api) =>
          api.agents.runAdHoc({
            payload: {
              prompt: promptText,
              allowInAppNotify: true,
              allowSlackReminder: Boolean(args.allowSlackReminder),
              allowDevinFix: Boolean(args.allowDevinFix),
              allowCreateTask: true,
              slackTarget:
                typeof args.slackTarget === "string"
                  ? args.slackTarget.trim() || undefined
                  : undefined,
            },
          }),
        );
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["agents", "runs"] }),
          queryClient.invalidateQueries({ queryKey: ["notifications"] }),
          queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        ]);
        return run;
      },
    },
    {
      name: "trackerdo_agents_send_slack_reminder",
      title: "Send Slack Reminder",
      description:
        "Sends a quick Slack reminder message to a channel or DM (requires confirmation).",
      category: "agents",
      annotations: { consequentialHint: true },
      confirmMessage: (args) =>
        `Send Slack message${args.target ? ` to ${String(args.target)}` : ""}: "${String(args.message ?? "").slice(0, 120)}"?`,
      inputSchema: {
        type: "object",
        properties: {
          message: { type: "string" },
          target: { type: "string", description: "Optional Slack channel name/ID or 'me'" },
        },
        required: ["message"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const target = typeof args.target === "string" ? args.target.trim() : "";
        const res = await runApi((api) =>
          api.agents.sendSlackReminder({
            payload: {
              target: target || undefined,
              message: String(args.message).trim(),
              sendAsDm: target.toLowerCase() === "me" ? true : undefined,
            },
          }),
        );
        toast.success(`Slack reminder sent to ${res.resolvedTarget}`);
        return res;
      },
    },
  ]);

  return (
    <>
      <div
        className={
          isDockedDesktop
            ? "flex gap-4 split-pane:flex-1 split-pane:min-h-0 split-pane:h-full split-pane:pb-3 overflow-hidden"
            : "flex flex-col gap-4 split-pane:flex-1 split-pane:min-h-0 split-pane:h-full"
        }
      >
        <div className="flex flex-col gap-4 min-w-0 flex-1 @container/agents split-pane:min-h-0 split-pane:h-full">
          {/* Concentric @ui-sdk/react Tabs Hub + Compact Controls */}
          <Tabs
            value={activeTab}
            onValueChange={handleTabChange}
            className="flex flex-col gap-4 split-pane:flex-1 split-pane:min-h-0"
          >
            <div className="shrink-0 flex flex-col @[920px]/agents:flex-row @[920px]/agents:items-center justify-between gap-2.5">
              <div className="w-full @[920px]/agents:w-auto min-w-0 overflow-x-auto no-scrollbar -mx-1 px-1">
                <TabsList
                  aria-label="Agents workspace sections"
                  className="inline-flex items-center gap-0.5 @[680px]/agents:gap-1 rounded-[12px] bg-[var(--surface-muted)] p-1 min-w-max"
                >
                  <TabsTab
                    value="live"
                    data-agent-action="agents-tab-live"
                    className="inline-flex items-center gap-1 @[680px]/agents:gap-2 rounded-[8px] border border-transparent px-1.5 @[560px]/agents:px-2 @[680px]/agents:ps-2.5 @[680px]/agents:pe-3 py-1.5 @[680px]/agents:py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] transition-[background-color,color,box-shadow] duration-150 ease-out cursor-pointer"
                  >
                    <Activity
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <span>Live Runs</span>
                    {activeRunBadgeCount > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-brand)] px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                        {activeRunBadgeCount}
                      </span>
                    )}
                  </TabsTab>

                  <TabsTab
                    value="bots"
                    data-agent-action="agents-tab-bots"
                    className="inline-flex items-center gap-1 @[680px]/agents:gap-2 rounded-[8px] border border-transparent px-1.5 @[560px]/agents:px-2 @[680px]/agents:ps-2.5 @[680px]/agents:pe-3 py-1.5 @[680px]/agents:py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] transition-[background-color,color,box-shadow] duration-150 ease-out cursor-pointer"
                  >
                    <Bot
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <span>
                      <span className="hidden @[680px]/agents:inline">Devin </span>Bots
                    </span>
                    {(liveActivityQuery.data?.botNeedsYouCount ?? 0) > 0 ? (
                      <span className="inline-flex items-center rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white tabular-nums">
                        {liveActivityQuery.data?.botNeedsYouCount}
                      </span>
                    ) : (liveActivityQuery.data?.devinBots?.length ?? 0) > 0 ? (
                      <span className="rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)] tabular-nums">
                        {liveActivityQuery.data?.devinBots?.length}
                      </span>
                    ) : null}
                  </TabsTab>

                  <TabsTab
                    value="devin"
                    data-agent-action="agents-tab-devin"
                    className="inline-flex items-center gap-1 @[680px]/agents:gap-2 rounded-[8px] border border-transparent px-1.5 @[560px]/agents:px-2 @[680px]/agents:ps-2.5 @[680px]/agents:pe-3 py-1.5 @[680px]/agents:py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] transition-[background-color,color,box-shadow] duration-150 ease-out cursor-pointer"
                  >
                    <Cpu
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <span>
                      <span className="hidden @[680px]/agents:inline">Devin &amp; </span>Playbooks
                    </span>
                    {devinSessions.length > 0 && (
                      <span className="rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)] tabular-nums">
                        {devinSessions.length}
                      </span>
                    )}
                  </TabsTab>

                  <TabsTab
                    value="automations"
                    data-agent-action="agents-tab-automations"
                    className="inline-flex items-center gap-1 @[680px]/agents:gap-2 rounded-[8px] border border-transparent px-1.5 @[560px]/agents:px-2 @[680px]/agents:ps-2.5 @[680px]/agents:pe-3 py-1.5 @[680px]/agents:py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] transition-[background-color,color,box-shadow] duration-150 ease-out cursor-pointer"
                  >
                    <Zap
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <span>
                      <span className="hidden @[680px]/agents:inline">Devin </span>Automations
                    </span>
                  </TabsTab>

                  <TabsTab
                    value="schedules"
                    data-agent-action="agents-tab-schedules"
                    className="inline-flex items-center gap-1 @[680px]/agents:gap-2 rounded-[8px] border border-transparent px-1.5 @[560px]/agents:px-2 @[680px]/agents:ps-2.5 @[680px]/agents:pe-3 py-1.5 @[680px]/agents:py-2 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] data-selected:bg-[var(--surface-card)] data-selected:text-[var(--text-primary)] data-selected:shadow-[var(--shadow-border)] transition-[background-color,color,box-shadow] duration-150 ease-out cursor-pointer"
                  >
                    <CalendarClock
                      className="h-3.5 w-3.5 shrink-0"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    <span>Schedules</span>
                    {schedules.length > 0 && (
                      <span className="rounded-full bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)] tabular-nums">
                        {schedules.length}
                      </span>
                    )}
                  </TabsTab>
                </TabsList>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {!isDockedDesktop && (
                  <OpenChatsStatusPill
                    openSessions={openChatSessions}
                    mode={chatMode}
                    onOpenWide={() => setChatMode(chatMode === "center" ? "full" : "center")}
                  />
                )}
                <MarbleButton
                  variant="outline"
                  size="sm"
                  aria-label={`Devin ${devinConnected ? "connected" : "not connected"}, Slack ${slackConnected ? "connected" : "not connected"}`}
                  onClick={() => void navigate({ to: "/integrations" })}
                >
                  <Cpu
                    className="h-3.5 w-3.5 shrink-0"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <span className="inline-flex items-center gap-1.5">
                    <span>Devin</span>
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${devinConnected ? "bg-emerald-500" : "bg-[var(--text-muted)]/50"}`}
                    />
                    <span className="text-[var(--text-muted)]" aria-hidden="true">
                      ·
                    </span>
                    <span>Slack</span>
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${slackConnected ? "bg-emerald-500" : "bg-[var(--text-muted)]/50"}`}
                    />
                  </span>
                </MarbleButton>
                {activeTab === "schedules" && (
                  <MarbleButton
                    variant="primary"
                    size="sm"
                    onClick={() => setShowCreator((v) => !v)}
                  >
                    <Plus
                      className="h-3.5 w-3.5"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                    {showCreator ? "Close Builder" : "New Scheduled Agent"}
                  </MarbleButton>
                )}
              </div>
            </div>

            <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)]">
              <span>
                {activeTab === "live"
                  ? "Live runs across your coding sessions, source syncs, and background tasks."
                  : activeTab === "bots"
                    ? "Connect long-running Devin Bots tied to an outcome or CI pipeline on a board."
                    : activeTab === "devin"
                      ? "Browse reusable Devin playbooks and launch scoped coding sessions."
                      : activeTab === "automations"
                        ? "Configure event-driven Devin Automations triggered by PRs, alerts, or webhooks."
                        : "Schedule recurring personal briefings, Slack nudges, and follow-ups."}
              </span>
              {!devinConnected &&
                (activeTab === "bots" || activeTab === "devin" || activeTab === "automations") && (
                  <MarbleButton
                    variant="primary"
                    size="sm"
                    onClick={() => void navigate({ to: "/integrations" })}
                  >
                    Connect Devin or T3 Code
                  </MarbleButton>
                )}
            </div>

            <TabsPanel
              value="live"
              className="focus:outline-none split-pane:flex-1 split-pane:min-h-0 split-pane:[&:not([hidden])]:flex split-pane:[&:not([hidden])]:flex-col"
            >
              <LiveRunsTab
                activity={liveActivityQuery.data}
                isLoading={liveActivityQuery.isLoading}
                onRefresh={() => void liveActivityQuery.refetch()}
                onOpenDevinSession={openDevinSessionDrawer}
                onOpenSecondDevinSession={openSecondDevinSession}
                openChatSessionIds={openChatSessionIds}
                onOpenBot={(botId) => {
                  setSelectedBotId(botId);
                  setActiveTab("bots");
                  void navigate({
                    to: "/agents",
                    search: { tab: "bots", botId },
                    replace: true,
                  });
                }}
                onSwitchTab={handleTabChange}
              />
            </TabsPanel>

            <TabsPanel
              value="bots"
              className="focus:outline-none column-scroll split-pane:flex-1 split-pane:min-h-0 split-pane:overflow-y-auto split-pane:overscroll-contain split-pane:scroll-py-2 split-pane:-mx-1 split-pane:px-1 split-pane:pt-0.5 split-pane:pb-16"
            >
              <DevinBotsTab
                activeProjectId={activeProject?.id ?? "all"}
                projects={projects}
                initialBotId={selectedBotId ?? undefined}
                onSelectBotId={(botId) => {
                  setSelectedBotId(botId);
                  void navigate({
                    to: "/agents",
                    search: {
                      tab: "bots",
                      botId: botId ?? undefined,
                    },
                    replace: true,
                  });
                }}
              />
            </TabsPanel>

            <TabsPanel
              value="devin"
              className="focus:outline-none split-pane:flex-1 split-pane:min-h-0 split-pane:[&:not([hidden])]:flex split-pane:[&:not([hidden])]:flex-col"
            >
              <DevinPlaybooksTab
                devinConnected={devinConnected}
                devinIntegrations={boardDevinIntegrations}
                selectedIntegrationId={selectedDevinIntegrationId}
                onSelectIntegrationId={setSelectedDevinIntegrationId}
                sessions={devinSessions}
                onOpenSession={openDevinSessionDrawer}
                onOpenSecondSession={openSecondDevinSession}
                openChatSessionIds={openChatSessionIds}
              />
            </TabsPanel>

            <TabsPanel
              value="automations"
              className="focus:outline-none column-scroll split-pane:flex-1 split-pane:min-h-0 split-pane:overflow-y-auto split-pane:overscroll-contain split-pane:scroll-py-2 split-pane:-mx-1 split-pane:px-1 split-pane:pt-0.5 split-pane:pb-16"
            >
              <DevinAutomationsTab
                devinConnected={devinConnected}
                devinIntegrations={boardDevinIntegrations}
                selectedIntegrationId={selectedDevinIntegrationId}
                onSelectIntegrationId={setSelectedDevinIntegrationId}
                onSwitchToSchedules={() => handleTabChange("schedules")}
              />
            </TabsPanel>

            <TabsPanel
              value="schedules"
              className="focus:outline-none split-pane:flex-1 split-pane:min-h-0 split-pane:[&:not([hidden])]:flex split-pane:[&:not([hidden])]:flex-col"
            >
              {/* Main Fluid Asymmetric Grid */}
              <div className="grid grid-cols-1 @[920px]/agents:grid-cols-[minmax(0,1fr)_350px] @[1120px]/agents:grid-cols-[minmax(0,1fr)_390px] gap-5 items-start split-pane:flex-1 split-pane:min-h-0 column-scroll split-pane:overflow-y-auto split-pane:overscroll-contain split-pane:scroll-py-2 split-pane:-mx-1 split-pane:px-1 split-pane:pt-0.5 split-pane:pb-12 split-pane:@[920px]/agents:items-stretch split-pane:@[920px]/agents:overflow-hidden split-pane:@[920px]/agents:mx-0 split-pane:@[920px]/agents:px-0 split-pane:@[920px]/agents:pt-0 split-pane:@[920px]/agents:pb-0">
                {/* Left Primary Column: Presets, Builder, Schedules, Recent Runs */}
                <div className="space-y-6 min-w-0 column-scroll split-pane:@[920px]/agents:h-full split-pane:@[920px]/agents:min-h-0 split-pane:@[920px]/agents:overflow-y-auto split-pane:@[920px]/agents:overscroll-contain split-pane:@[920px]/agents:scroll-py-2 split-pane:@[920px]/agents:-mx-1 split-pane:@[920px]/agents:px-1 split-pane:@[920px]/agents:pt-0.5 split-pane:@[920px]/agents:pb-16">
                  {/* Templates */}
                  <section className="space-y-2.5">
                    <div className="mono-label">TEMPLATES</div>
                    <div className="grid grid-cols-1 @[560px]/agents:grid-cols-2 @[820px]/agents:grid-cols-3 gap-3">
                      {AGENT_PRESETS.map((preset) => (
                        <MarbleCard
                          key={preset.name}
                          variant="white"
                          padding="sm"
                          className="flex flex-col justify-between gap-3"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <StatusPill tone="violet">
                                {preset.cadence.toUpperCase()} · {preset.runTime}
                              </StatusPill>
                              {((preset.allowSlackReminder && !slackConnected) ||
                                (preset.allowDevinFix && !devinConnected)) && (
                                <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">
                                  Needs{" "}
                                  {[
                                    preset.allowSlackReminder && !slackConnected ? "Slack" : null,
                                    preset.allowDevinFix && !devinConnected ? "Devin" : null,
                                  ]
                                    .filter(Boolean)
                                    .join(" & ")}
                                </span>
                              )}
                            </div>
                            <h2 className="text-sm font-bold text-[var(--text-primary)]">
                              {preset.name}
                            </h2>
                            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                              {preset.description}
                            </p>
                          </div>
                          <MarbleButton
                            variant="outline"
                            size="sm"
                            disabled={createScheduleMutation.isPending}
                            onClick={() =>
                              createScheduleMutation.mutate({
                                ...preset,
                                timezone: DETECTED_TZ,
                                dayOfWeek: null,
                              })
                            }
                          >
                            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                            Enable preset
                          </MarbleButton>
                        </MarbleCard>
                      ))}
                    </div>
                  </section>

                  {/* Custom Schedule Builder */}
                  {showCreator && (
                    <MarbleCard variant="white" padding="md" className="space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h2 className="text-base font-bold text-[var(--text-primary)]">
                            Configure Scheduled Agent
                          </h2>
                        </div>
                        <StatusPill tone="blue">Runs every 15m</StatusPill>
                      </div>

                      <form onSubmit={handleCreateSubmit} className="space-y-4">
                        <div className="grid grid-cols-1 @[520px]/agents:grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label
                              htmlFor="agent-name"
                              className="text-xs font-semibold text-[var(--text-primary)]"
                            >
                              Agent Name
                            </label>
                            <Input
                              id="agent-name"
                              type="text"
                              required
                              placeholder="e.g. Morning Standup & Notes Digest"
                              value={name}
                              onValueChange={setName}
                              className={FIELD_INPUT}
                            />
                          </div>
                          <div className="space-y-1">
                            <label
                              htmlFor="agent-desc"
                              className="text-xs font-semibold text-[var(--text-primary)]"
                            >
                              Short Description (optional)
                            </label>
                            <Input
                              id="agent-desc"
                              type="text"
                              placeholder="What does this agent handle?"
                              value={description}
                              onValueChange={setDescription}
                              className={FIELD_INPUT}
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 @[640px]/agents:grid-cols-3 gap-3">
                          <div className="space-y-1">
                            <label
                              htmlFor="agent-cadence"
                              className="text-xs font-semibold text-[var(--text-primary)]"
                            >
                              Cadence
                            </label>
                            <select
                              id="agent-cadence"
                              value={cadence}
                              onChange={(e) => setCadence(e.target.value as AgentCadence)}
                              className={FIELD_INPUT}
                            >
                              <option value="daily">Every day</option>
                              <option value="weekdays">Weekdays (Mon–Fri)</option>
                              <option value="weekly">Weekly</option>
                              <option value="hourly">Every hour</option>
                            </select>
                          </div>

                          {cadence !== "hourly" && (
                            <div className="space-y-1">
                              <label
                                htmlFor="agent-time"
                                className="text-xs font-semibold text-[var(--text-primary)]"
                              >
                                Run Time (24h)
                              </label>
                              <input
                                id="agent-time"
                                type="time"
                                value={runTime}
                                onChange={(e) => setRunTime(e.target.value)}
                                className={`min-w-0 ${FIELD_INPUT}`}
                              />
                            </div>
                          )}

                          {cadence === "weekly" && (
                            <div className="space-y-1">
                              <label
                                htmlFor="agent-dow"
                                className="text-xs font-semibold text-[var(--text-primary)]"
                              >
                                Day of Week
                              </label>
                              <select
                                id="agent-dow"
                                value={dayOfWeek}
                                onChange={(e) => setDayOfWeek(Number(e.target.value))}
                                className={FIELD_INPUT}
                              >
                                <option value={1}>Monday</option>
                                <option value={2}>Tuesday</option>
                                <option value={3}>Wednesday</option>
                                <option value={4}>Thursday</option>
                                <option value={5}>Friday</option>
                                <option value={6}>Saturday</option>
                                <option value={0}>Sunday</option>
                              </select>
                            </div>
                          )}

                          <div className="space-y-1">
                            <label
                              htmlFor="agent-tz"
                              className="text-xs font-semibold text-[var(--text-primary)]"
                            >
                              Timezone
                            </label>
                            <Input
                              id="agent-tz"
                              type="text"
                              value={timezone}
                              onValueChange={setTimezone}
                              placeholder="Asia/Kolkata"
                              className={FIELD_INPUT}
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label
                            htmlFor="agent-prompt"
                            className="text-xs font-semibold text-[var(--text-primary)]"
                          >
                            Agent Instructions
                          </label>
                          <textarea
                            id="agent-prompt"
                            rows={3}
                            required
                            value={prompt}
                            onChange={(e) => setPrompt(e.target.value)}
                            placeholder="Tell the agent what to check (past personal notes, task comments, PRs) and what actions to take..."
                            className="w-full rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                          />
                        </div>

                        <div className="space-y-2">
                          <div className="mono-label">ALLOWED AGENT ACTIONS</div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                            <label className="flex min-h-[42px] sm:min-h-0 items-center gap-2.5 rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={allowInAppNotify}
                                onChange={(e) => setAllowInAppNotify(e.target.checked)}
                                className="h-4 w-4 shrink-0 accent-[var(--accent-brand)]"
                              />
                              <span className="font-medium text-[var(--text-primary)]">
                                Send In-App Notification
                              </span>
                            </label>
                            <label className="flex min-h-[42px] sm:min-h-0 items-center gap-2.5 rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={allowSlackReminder}
                                onChange={(e) => setAllowSlackReminder(e.target.checked)}
                                className="h-4 w-4 shrink-0 accent-[var(--accent-brand)]"
                              />
                              <span className="font-medium text-[var(--text-primary)]">
                                Send Slack Reminders {!slackConnected ? "(Connect Slack)" : ""}
                              </span>
                            </label>
                            <label className="flex min-h-[42px] sm:min-h-0 items-center gap-2.5 rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={allowDevinFix}
                                onChange={(e) => setAllowDevinFix(e.target.checked)}
                                className="h-4 w-4 shrink-0 accent-[var(--accent-brand)]"
                              />
                              <span className="font-medium text-[var(--text-primary)]">
                                Dispatch Devin Fix {!devinConnected ? "(Connect Devin)" : ""}
                              </span>
                            </label>
                            <label className="flex min-h-[42px] sm:min-h-0 items-center gap-2.5 rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={allowCreateTask}
                                onChange={(e) => setAllowCreateTask(e.target.checked)}
                                className="h-4 w-4 shrink-0 accent-[var(--accent-brand)]"
                              />
                              <span className="font-medium text-[var(--text-primary)]">
                                Create Follow-Up Kanban Tasks
                              </span>
                            </label>
                            <label className="sm:col-span-2 flex min-h-[42px] sm:min-h-0 items-center gap-2.5 rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={requireSlackApproval}
                                onChange={(e) => setRequireSlackApproval(e.target.checked)}
                                className="h-4 w-4 shrink-0 accent-[var(--accent-brand)]"
                              />
                              <span className="font-medium text-[var(--text-primary)]">
                                Require Slack Approval before executing actions (Devin / Slack /
                                Tasks)
                              </span>
                            </label>
                          </div>
                        </div>

                        {allowSlackReminder && (
                          <div className="space-y-1">
                            <label
                              htmlFor="agent-slack-target"
                              className="text-xs font-semibold text-[var(--text-primary)]"
                            >
                              Default Slack Recipient or Channel (optional)
                            </label>
                            <Input
                              id="agent-slack-target"
                              type="text"
                              placeholder="@teammate, alice@company.com, or #engineering"
                              value={slackTarget}
                              onValueChange={setSlackTarget}
                              className={FIELD_INPUT}
                            />
                          </div>
                        )}

                        <div className="flex justify-end gap-2">
                          <MarbleButton
                            type="button"
                            variant="outline"
                            onClick={() => setShowCreator(false)}
                          >
                            Cancel
                          </MarbleButton>
                          <MarbleButton
                            type="submit"
                            variant="primary"
                            loading={createScheduleMutation.isPending}
                            disabled={!name.trim() || !prompt.trim()}
                          >
                            <CalendarClock className="h-4 w-4" aria-hidden="true" />
                            {createScheduleMutation.isPending ? "Saving…" : "Save Schedule"}
                          </MarbleButton>
                        </div>
                      </form>
                    </MarbleCard>
                  )}

                  {/* Active Schedules */}
                  <section className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="mono-label">SCHEDULED AGENTS ({schedules.length})</div>
                      <span className="text-xs text-[var(--text-muted)]">
                        Checked automatically every 15 minutes
                      </span>
                    </div>

                    {schedules.length === 0 ? (
                      <EmptyStateCard
                        icon={<Bot className="h-6 w-6" aria-hidden="true" />}
                        eyebrow="AUTONOMOUS SCHEDULES"
                        title="No scheduled agents yet"
                        description="Pick a 1-click template above or build a custom schedule to automatically get daily briefings from your past notes, send Slack reminders, or trigger Devin."
                        primaryAction={
                          <MarbleButton
                            variant="primary"
                            size="sm"
                            onClick={() => setShowCreator(true)}
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            Create first schedule
                          </MarbleButton>
                        }
                      />
                    ) : (
                      <div className="space-y-3">
                        {schedules.map((sched) => (
                          <MarbleCard
                            key={sched.id}
                            variant="white"
                            padding="md"
                            className="space-y-3"
                          >
                            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                              <div className="space-y-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <StatusPill tone={sched.enabled ? "mint" : "neutral"}>
                                    {sched.enabled ? "ACTIVE" : "PAUSED"}
                                  </StatusPill>
                                  <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--text-secondary)]">
                                    <Clock className="h-3 w-3 text-[var(--accent-brand)]" />
                                    {cadenceLabel(sched)} ({sched.timezone})
                                  </span>
                                </div>
                                <h3 className="text-sm font-bold text-[var(--text-primary)]">
                                  {sched.name}
                                </h3>
                                {sched.description && (
                                  <p className="text-xs text-[var(--text-secondary)]">
                                    {sched.description}
                                  </p>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                <MarbleButton
                                  variant="primary"
                                  size="sm"
                                  loading={
                                    runScheduleMutation.isPending &&
                                    runScheduleMutation.variables === sched.id
                                  }
                                  disabled={runScheduleMutation.isPending}
                                  onClick={() => runScheduleMutation.mutate(sched.id)}
                                >
                                  <Play
                                    className="h-3.5 w-3.5 translate-x-[1.5px]"
                                    aria-hidden="true"
                                  />
                                  {runScheduleMutation.isPending &&
                                  runScheduleMutation.variables === sched.id
                                    ? "Running…"
                                    : "Run Now"}
                                </MarbleButton>
                                <MarbleButton
                                  variant="outline"
                                  size="sm"
                                  className="w-9 sm:w-8 !px-0"
                                  loading={
                                    toggleScheduleMutation.isPending &&
                                    toggleScheduleMutation.variables?.id === sched.id
                                  }
                                  disabled={toggleScheduleMutation.isPending}
                                  onClick={() =>
                                    toggleScheduleMutation.mutate({
                                      id: sched.id,
                                      enabled: !sched.enabled,
                                    })
                                  }
                                  title={sched.enabled ? "Pause schedule" : "Resume schedule"}
                                  aria-label={sched.enabled ? "Pause schedule" : "Resume schedule"}
                                >
                                  {sched.enabled ? (
                                    <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                                  ) : (
                                    <Play
                                      className="h-3.5 w-3.5 translate-x-[1.5px]"
                                      aria-hidden="true"
                                    />
                                  )}
                                </MarbleButton>
                                <MarbleButton
                                  variant="danger"
                                  size="sm"
                                  className="w-9 sm:w-8 !px-0"
                                  loading={
                                    deleteScheduleMutation.isPending &&
                                    deleteScheduleMutation.variables === sched.id
                                  }
                                  disabled={deleteScheduleMutation.isPending}
                                  onClick={() => deleteScheduleMutation.mutate(sched.id)}
                                  aria-label={`Delete ${sched.name}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                </MarbleButton>
                              </div>
                            </div>

                            <p className="rounded-[9px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)] leading-relaxed">
                              {sched.prompt}
                            </p>

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {sched.allowInAppNotify && (
                                  <StatusPill tone="violet">In-App Bell</StatusPill>
                                )}
                                {sched.allowSlackReminder && (
                                  <StatusPill tone="mint">
                                    Slack{sched.slackTarget ? ` (${sched.slackTarget})` : ""}
                                  </StatusPill>
                                )}
                                {sched.allowDevinFix && (
                                  <StatusPill tone="blue">Devin Fix</StatusPill>
                                )}
                                {sched.allowCreateTask && (
                                  <StatusPill tone="amber">Auto-Task</StatusPill>
                                )}
                              </div>
                              <div className="font-mono">
                                Next: {formatDateTime(sched.nextRunAt)} · Last:{" "}
                                {formatDateTime(sched.lastRunAt)}
                              </div>
                            </div>
                          </MarbleCard>
                        ))}
                      </div>
                    )}
                  </section>

                  {/* Recent Agent Runs */}
                  <section className="space-y-3">
                    <div className="mono-label">RECENT RUNS ({runs.length})</div>
                    {runs.length === 0 ? (
                      <div className="rounded-[14px] border border-dashed border-[var(--border-default)] bg-[var(--surface-card)] p-6 text-center text-xs text-[var(--text-muted)]">
                        Click <strong>Run Now</strong> on any schedule or run an on-demand briefing
                        on the right to see your agent output and actions here.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {runs.map((run) => (
                          <MarbleCard
                            key={run.id}
                            variant="white"
                            padding="md"
                            className="space-y-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 flex-wrap">
                                <StatusPill
                                  tone={
                                    run.status === "completed"
                                      ? "mint"
                                      : run.status === "failed"
                                        ? "amber"
                                        : "blue"
                                  }
                                >
                                  {run.status === "completed" && (
                                    <CheckCircle2 className="h-3 w-3 mr-1" aria-hidden="true" />
                                  )}
                                  {run.status.toUpperCase()}
                                </StatusPill>
                                <StatusPill tone="neutral">{run.trigger.toUpperCase()}</StatusPill>
                                <span className="font-mono text-[11px] text-[var(--text-muted)] break-all sm:break-normal">
                                  {run.provider}/{run.model}
                                </span>
                              </div>
                              <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                                {formatDateTime(run.startedAt)}
                              </span>
                            </div>

                            <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3.5 text-xs leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap break-words">
                              {run.summary}
                            </div>

                            {run.actions.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="mono-label">
                                  ACTIONS EXECUTED ({run.actions.length})
                                </div>
                                <div className="flex flex-wrap gap-2">
                                  {run.actions.map((act) => (
                                    <div
                                      key={`${run.id}-${act.kind}-${act.title}`}
                                      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                                      title={act.detail}
                                    >
                                      <CheckCircle2
                                        className="h-3 w-3 text-[var(--accent-brand)] shrink-0"
                                        aria-hidden="true"
                                      />
                                      <span className="truncate">{act.title}</span>
                                      {act.targetUrl && /^https?:\/\//i.test(act.targetUrl) && (
                                        <a
                                          href={act.targetUrl}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="text-[var(--accent-blue)] hover:underline"
                                        >
                                          <ExternalLink
                                            className="h-3 w-3 rtl:-scale-x-100"
                                            aria-hidden="true"
                                          />
                                        </a>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </MarbleCard>
                        ))}
                      </div>
                    )}
                  </section>
                </div>

                {/* Right Side Rail: On-Demand Agent, Slack Reminder, Self Notify, Devin Sessions */}
                <div className="space-y-4 min-w-0 column-scroll split-pane:@[920px]/agents:h-full split-pane:@[920px]/agents:min-h-0 split-pane:@[920px]/agents:overflow-y-auto split-pane:@[920px]/agents:overscroll-contain split-pane:@[920px]/agents:scroll-py-2 split-pane:@[920px]/agents:-mx-1 split-pane:@[920px]/agents:px-1 split-pane:@[920px]/agents:pt-0.5 split-pane:@[920px]/agents:pb-16">
                  {/* Run On-Demand Agent */}
                  <MarbleCard variant="white" padding="md" className="space-y-3">
                    <div className="flex items-center gap-2">
                      <Bot className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
                      <h2 className="text-sm font-bold text-[var(--text-primary)]">
                        Run Briefing Now
                      </h2>
                    </div>
                    <textarea
                      rows={4}
                      value={adHocPrompt}
                      onChange={(e) => setAdHocPrompt(e.target.value)}
                      className="w-full rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-brand)]"
                    />
                    <div className="flex flex-wrap gap-3 text-xs">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={adHocSlack}
                          onChange={(e) => setAdHocSlack(e.target.checked)}
                        />
                        <span>Allow Slack</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={adHocDevin}
                          onChange={(e) => setAdHocDevin(e.target.checked)}
                        />
                        <span>Allow Devin</span>
                      </label>
                    </div>
                    <MarbleButton
                      variant="primary"
                      className="w-full justify-center"
                      loading={runAdHocMutation.isPending}
                      disabled={!adHocPrompt.trim()}
                      onClick={() => runAdHocMutation.mutate()}
                    >
                      <Bot className="h-4 w-4" aria-hidden="true" />
                      {runAdHocMutation.isPending ? "Running Agent…" : "Run Agent & Notify Me"}
                    </MarbleButton>
                  </MarbleCard>

                  {/* Direct Slack Reminder Card */}
                  <MarbleCard variant="white" padding="md" className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <MessageSquare className="h-4 w-4 text-emerald-500" aria-hidden="true" />
                        <h2 className="text-sm font-bold text-[var(--text-primary)]">
                          Remind Someone on Slack
                        </h2>
                      </div>
                      <StatusPill tone={slackConnected ? "mint" : "neutral"}>
                        {slackConnected ? "Ready" : "Offline"}
                      </StatusPill>
                    </div>

                    {!slackConnected ? (
                      <div className="space-y-2 text-xs text-[var(--text-secondary)]">
                        <p>
                          Connect Slack with a Bot Token or Incoming Webhook to ping teammates or
                          channels directly from TrackerDo.
                        </p>
                        <MarbleButton
                          variant="outline"
                          size="sm"
                          onClick={() => void navigate({ to: "/integrations" })}
                        >
                          <span>Connect Slack</span>
                          <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                        </MarbleButton>
                      </div>
                    ) : (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!quickSlackMsg.trim()) return;
                          sendSlackMutation.mutate();
                        }}
                        className="space-y-2.5"
                      >
                        <Input
                          type="text"
                          placeholder={
                            slackTargets?.defaultTarget
                              ? `Target (default: ${slackTargets.defaultTarget})`
                              : "@teammate, email@co.com, or #channel"
                          }
                          value={quickSlackTarget}
                          onValueChange={setQuickSlackTarget}
                          className={FIELD_INPUT}
                        />
                        {slackTargets &&
                          (slackTargets.users.length > 0 || slackTargets.channels.length > 0) && (
                            <div className="flex flex-wrap gap-1.5">
                              {slackTargets.channels.slice(0, 4).map((ch) => (
                                <button
                                  key={ch.id}
                                  type="button"
                                  onClick={() => setQuickSlackTarget(ch.label)}
                                  className="rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1 sm:px-2 sm:py-0.5 text-[11px] font-mono text-[var(--text-secondary)] hover:border-[var(--accent-brand)] cursor-pointer"
                                >
                                  {ch.label}
                                </button>
                              ))}
                              {slackTargets.users.slice(0, 4).map((u) => (
                                <button
                                  key={u.id}
                                  type="button"
                                  onClick={() => setQuickSlackTarget(u.handle || u.email || u.id)}
                                  className="rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1 sm:px-2 sm:py-0.5 text-[11px] font-mono text-[var(--text-secondary)] hover:border-[var(--accent-brand)] cursor-pointer"
                                >
                                  {u.handle || u.label}
                                </button>
                              ))}
                            </div>
                          )}
                        <textarea
                          rows={2}
                          placeholder="Hey! Quick reminder to review the auth PR before EOD."
                          value={quickSlackMsg}
                          onChange={(e) => setQuickSlackMsg(e.target.value)}
                          className="w-full rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                        />
                        <MarbleButton
                          type="submit"
                          variant="blue"
                          size="sm"
                          className="w-full justify-center"
                          loading={sendSlackMutation.isPending}
                          disabled={!quickSlackMsg.trim()}
                        >
                          <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                          {sendSlackMutation.isPending ? "Sending…" : "Send Slack Reminder"}
                        </MarbleButton>
                      </form>
                    )}
                  </MarbleCard>

                  {/* Send Self In-App Notification */}
                  <MarbleCard variant="white" padding="md" className="space-y-3">
                    <div className="flex items-center gap-2">
                      <Bell className="h-4 w-4 text-amber-500" aria-hidden="true" />
                      <h2 className="text-sm font-bold text-[var(--text-primary)]">
                        Notify Myself in TrackerDo
                      </h2>
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!selfTitle.trim() || !selfBody.trim()) return;
                        selfNotifyMutation.mutate();
                      }}
                      className="space-y-2"
                    >
                      <Input
                        type="text"
                        placeholder="Reminder title"
                        value={selfTitle}
                        onValueChange={setSelfTitle}
                        className={FIELD_INPUT}
                      />
                      <textarea
                        rows={2}
                        placeholder="What should you remember later?"
                        value={selfBody}
                        onChange={(e) => setSelfBody(e.target.value)}
                        className="w-full rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-card)] p-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                      />
                      <MarbleButton
                        type="submit"
                        variant="outline"
                        size="sm"
                        className="w-full justify-center"
                        loading={selfNotifyMutation.isPending}
                        disabled={!selfTitle.trim() || !selfBody.trim()}
                      >
                        <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                        Send Self Notification
                      </MarbleButton>
                    </form>
                  </MarbleCard>

                  {/* Recent Devin Sessions */}
                  <MarbleCard variant="white" padding="md" className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Cpu className="h-4 w-4 text-[var(--accent-blue)]" aria-hidden="true" />
                        <h2 className="text-sm font-bold text-[var(--text-primary)]">
                          Recent Devin Fixes ({devinSessions.length})
                        </h2>
                      </div>
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() => void navigate({ to: "/tasks" })}
                      >
                        <span>Tasks</span>
                        <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                      </MarbleButton>
                    </div>
                    {devinSessions.length === 0 ? (
                      <p className="text-xs text-[var(--text-muted)]">
                        Open any task on the Kanban board and click <strong>Fix with Devin</strong>{" "}
                        to launch an autonomous coding session with full task &amp; comment context.
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {devinSessions.slice(0, 5).map((s) => (
                          <div
                            key={s.id}
                            className="rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-2.5 space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <StatusPill
                                tone={
                                  s.status === "finished"
                                    ? "mint"
                                    : s.status === "blocked" || s.status === "error"
                                      ? "amber"
                                      : "blue"
                                }
                              >
                                {s.status.toUpperCase()}
                              </StatusPill>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => openDevinSessionDrawer(s)}
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                                >
                                  Live Chat
                                </button>
                                {s.url && (
                                  <a
                                    href={s.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent-blue)] hover:underline"
                                  >
                                    Open Devin
                                    <ExternalLink
                                      className="h-3 w-3 rtl:-scale-x-100"
                                      aria-hidden="true"
                                    />
                                  </a>
                                )}
                              </div>
                            </div>
                            <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                              {s.title}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </MarbleCard>
                </div>
              </div>
            </TabsPanel>
          </Tabs>
        </div>

        {/* Non-Modal Docked Chat Workspace on xl+ Desktop (no backdrop, page stays interactive) */}
        {isDockedDesktop && (
          <AgentChatWorkspace
            allSessions={devinSessions}
            openSessions={openChatSessions}
            mode={chatMode}
            isDocked
            onModeChange={setChatMode}
            onAddSecondSession={openSecondDevinSession}
            onReplaceSessionAt={replaceChatSessionAt}
            onSwapSessions={swapChatSessions}
            onCloseSessionAt={closeChatSessionAt}
            onCloseAll={closeDevinSessionDrawer}
          />
        )}
      </div>

      {/* Adaptive Overlay Chat Workspace (Side Peek / Wide 2-Chat / Full Workspace) */}
      {!isDockedDesktop && openChatSessions.length > 0 && (
        <AgentChatWorkspace
          allSessions={devinSessions}
          openSessions={openChatSessions}
          mode={chatMode}
          isDocked={false}
          onModeChange={setChatMode}
          onAddSecondSession={openSecondDevinSession}
          onReplaceSessionAt={replaceChatSessionAt}
          onSwapSessions={swapChatSessions}
          onCloseSessionAt={closeChatSessionAt}
          onCloseAll={closeDevinSessionDrawer}
        />
      )}
    </>
  );
}
