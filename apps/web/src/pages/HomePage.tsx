import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ExternalTask, StandupDraftResult, WorklogEntry } from "@trackerdo/api-contract";
import { getZonedDateTimeParts } from "@trackerdo/domain";
import { ActionSpinner, MarbleButton, MarbleCard, StatusPill } from "@trackerdo/ui";
import { toast } from "@ui-sdk/react/toast";
import {
  ArrowRight,
  BarChart3,
  BrainCircuit,
  CalendarDays,
  CheckCircle2,
  CheckSquare,
  Clock,
  FileText,
  Flame,
  Layers,
  Plug,
  Target,
  Unlink,
  Users,
  X,
} from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { StandupDraftPanel } from "../components/StandupDraftPanel.js";
import { TaskSourceLogoTile } from "../components/TaskSourceBadge.js";
import { trackEvent } from "../lib/analytics.js";
import { runApi } from "../lib/api-client.js";
import { FEATURE_FLAGS } from "../lib/feature-flags.js";
import { formatShortExternalId } from "../lib/github-pr.js";
import { useProjectScope } from "../lib/project-scope.js";
import { useTimePreferences } from "../lib/time-preferences.js";
import { useWebMcpPageContext, useWebMcpTools } from "../lib/webmcp/index.js";

const MOOD_META: Record<
  string,
  { label: string; tone: "mint" | "blue" | "violet" | "amber" | "neutral" }
> = {
  energized: { label: "Energized", tone: "violet" },
  good: { label: "Good", tone: "mint" },
  steady: { label: "Steady", tone: "blue" },
  tired: { label: "Tired", tone: "amber" },
  blocked: { label: "Blocked", tone: "amber" },
};

function getGreeting(timezone: string): string {
  const hour = getZonedDateTimeParts(new Date(), timezone).hour;
  if (hour < 12) return "Good morning";
  if (hour < 17) return "Good afternoon";
  return "Good evening";
}

function formatMonthTitle(monthIso: string): { full: string; short: string } {
  const [y, m] = monthIso.split("-").map(Number);
  if (!y || !m) return { full: monthIso, short: monthIso };
  const d = new Date(y, m - 1, 1);
  return {
    full: d.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
    short: d.toLocaleDateString("en-US", { month: "short" }),
  };
}

function buildCalendarGrid(
  monthIso: string,
): Array<{ iso: string; day: number; inMonth: boolean }> {
  const [year, monthNum] = monthIso.split("-").map(Number);
  if (!year || !monthNum) return [];
  const firstDay = new Date(year, monthNum - 1, 1);
  const startDow = firstDay.getDay();
  const daysInMonth = new Date(year, monthNum, 0).getDate();
  const prevMonthDays = new Date(year, monthNum - 1, 0).getDate();

  const cells: Array<{ iso: string; day: number; inMonth: boolean }> = [];

  for (let i = startDow - 1; i >= 0; i--) {
    const day = prevMonthDays - i;
    const prevDate = new Date(year, monthNum - 2, day);
    const iso = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    cells.push({ iso, day, inMonth: false });
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${year}-${String(monthNum).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    cells.push({ iso, day, inMonth: true });
  }

  return cells;
}

function providerBadge(task: ExternalTask): { label: string; tone: "blue" | "mint" | "violet" } {
  const shortId = formatShortExternalId(task.externalId);
  if (task.provider === "jira") {
    return { label: `JIRA · ${shortId}`, tone: "blue" };
  }
  if (task.provider === "github") {
    return { label: `GH · ${shortId}`, tone: "mint" };
  }
  if (task.provider === "mcp") {
    return { label: `MCP · ${shortId}`, tone: "violet" };
  }
  return { label: `TASK · ${shortId}`, tone: "blue" };
}

function appendLinesToTipTapDoc(
  existingJson: string | undefined,
  existingText: string | undefined,
  newLines: string[],
): string {
  type TipTapNode = {
    type: string;
    text?: string;
    content?: TipTapNode[];
  };

  let nodes: TipTapNode[] = [];
  if (existingJson) {
    try {
      const parsed = JSON.parse(existingJson) as TipTapNode;
      if (parsed?.type === "doc" && Array.isArray(parsed.content) && parsed.content.length > 0) {
        nodes = [...parsed.content];
      }
    } catch {
      // Ignore malformed JSON and fall back to plain text below.
    }
  }

  if (nodes.length === 0 && existingText?.trim()) {
    nodes = existingText
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => ({
        type: "paragraph",
        content: [{ type: "text", text: line }],
      }));
  }

  const listItems: TipTapNode[] = newLines.map((line) => ({
    type: "listItem",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: line.replace(/^[-*•]\s+/, "") }],
      },
    ],
  }));

  const lastNode = nodes[nodes.length - 1];
  if (lastNode?.type === "bulletList" && Array.isArray(lastNode.content)) {
    nodes[nodes.length - 1] = {
      ...lastNode,
      content: [...lastNode.content, ...listItems],
    };
  } else {
    nodes.push({ type: "bulletList", content: listItems });
  }

  return JSON.stringify({ type: "doc", content: nodes });
}

export function HomePage({ userName }: { userName: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeProject, defaultProject, projects, queryProjectId, setScope } = useProjectScope();
  const { workdayTodayIso: today, monthIso: month, timezone } = useTimePreferences();

  const [quickNote, setQuickNote] = useState("");
  const [quickHours, setQuickHours] = useState<number | null>(null);
  const [quickLogProjectId, setQuickLogProjectId] = useState<string | null>(null);
  const [standupProjectId, setStandupProjectId] = useState<string | null>(null);
  const [standupOpen, setStandupOpen] = useState(false);
  const [dismissedCarryOverNote, setDismissedCarryOverNote] = useState<string | null>(null);
  const quickNoteRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (activeProject) {
      setQuickLogProjectId(activeProject.id);
      setStandupProjectId(activeProject.id);
    } else if (defaultProject) {
      setQuickLogProjectId((prev) => prev ?? defaultProject.id);
      setStandupProjectId((prev) => prev ?? defaultProject.id);
    }
  }, [activeProject, defaultProject]);

  const effectiveQuickProjectId =
    activeProject?.id ?? quickLogProjectId ?? defaultProject?.id ?? null;
  const effectiveStandupProjectId =
    activeProject?.id ?? standupProjectId ?? defaultProject?.id ?? null;
  const effectiveQuickProject =
    projects.find((p) => p.id === effectiveQuickProjectId) ??
    activeProject ??
    defaultProject ??
    null;
  const effectiveStandupProject =
    projects.find((p) => p.id === effectiveStandupProjectId) ??
    activeProject ??
    defaultProject ??
    null;

  useEffect(() => {
    const el = quickNoteRef.current;
    if (!el) return;
    if (!quickNote) {
      el.style.height = "";
      return;
    }
    if (el.scrollHeight > el.clientHeight) {
      el.style.height = `${Math.min(el.scrollHeight, 420)}px`;
    }
  }, [quickNote]);

  const statsQuery = useQuery({
    queryKey: ["worklogs", "stats", month, queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.worklogs.stats({
          query: queryProjectId ? { month, projectId: queryProjectId } : { month },
        }),
      ),
  });

  const recentQuery = useQuery({
    queryKey: ["worklogs", "list", month, queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.worklogs.list({
          query: queryProjectId ? { month, projectId: queryProjectId } : { month },
        }),
      ),
  });

  const todayAllLogsQuery = useQuery({
    queryKey: ["worklogs", "listByDate", today],
    queryFn: () => runApi((api) => api.worklogs.listByDate({ params: { date: today } })),
  });

  const todayLogQuery = useQuery({
    queryKey: ["worklogs", "byDate", today, effectiveQuickProjectId ?? "default"],
    queryFn: async () => {
      try {
        return await runApi((api) =>
          api.worklogs.getByDate({
            params: { date: today },
            query: effectiveQuickProjectId ? { projectId: effectiveQuickProjectId } : {},
          }),
        );
      } catch {
        return null;
      }
    },
  });

  const calendarQuery = useQuery({
    queryKey: ["calendar", month, queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.calendar.month({
          params: { month },
          query: queryProjectId ? { projectId: queryProjectId } : {},
        }),
      ),
  });

  const tasksQuery = useQuery({
    queryKey: ["tasks", "list", queryProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.tasks.list({
          query: queryProjectId ? { projectId: queryProjectId } : {},
        }),
      ),
  });

  const integrationsQuery = useQuery({
    queryKey: ["integrations", "list"],
    queryFn: () => runApi((api) => api.integrations.list()),
  });

  const teamWorkspaceQuery = useQuery({
    queryKey: ["team-workspace"],
    enabled: FEATURE_FLAGS.team,
    queryFn: () => runApi((api) => api.team.workspace()),
  });

  const teamOrg = teamWorkspaceQuery.data?.organization ?? null;

  const teamFeedQuery = useQuery({
    queryKey: ["team-feed"],
    enabled: FEATURE_FLAGS.team && Boolean(teamOrg),
    queryFn: () => runApi((api) => api.team.feed()),
  });

  const appendQuickCaptureMutation = useMutation({
    mutationFn: async (noteInput: string) => {
      const normalizedLines = noteInput
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (normalizedLines.length === 0) {
        throw new Error("Quick log entry cannot be empty");
      }

      const existing = todayLogQuery.data;
      const prevMd = existing?.contentMarkdown?.trim() ?? "";
      const prevText = existing?.contentText?.trim() ?? "";
      const mdBlock = normalizedLines
        .map((line) => `- ${line.replace(/^[-*•]\s+/, "")}`)
        .join("\n");
      const textBlock = normalizedLines.join("\n");
      const nextMd = prevMd ? `${prevMd}\n${mdBlock}` : mdBlock;
      const nextText = prevText ? `${prevText}\n${textBlock}` : textBlock;
      const nextJson = appendLinesToTipTapDoc(
        existing?.contentJson,
        existing?.contentText,
        normalizedLines,
      );
      const resolvedHours = quickHours ?? existing?.hoursLogged ?? 0;

      return runApi((api) =>
        api.worklogs.upsertByDate({
          params: { date: today },
          payload: {
            projectId: effectiveQuickProjectId ?? undefined,
            contentJson: nextJson,
            contentMarkdown: nextMd,
            contentText: nextText,
            hoursLogged: resolvedHours,
            mood: existing?.mood ?? "good",
            leaveDuration: existing?.leaveDuration ?? "none",
            leaveKind: existing?.leaveKind ?? "casual",
            privateNextNote: existing?.privateNextNote ?? "",
          },
        }),
      );
    },
    onSuccess: (saved) => {
      setQuickNote("");
      setQuickHours(null);
      trackEvent("worklog_saved", {
        source: "quick_capture",
        hours_logged: saved.hoursLogged,
        mood: saved.mood,
        leave_duration: saved.leaveDuration,
        is_autosave: false,
      });
      toast.success(
        `Added to today's ${effectiveQuickProject ? `${effectiveQuickProject.name} ` : ""}worklog`,
      );
      void queryClient.invalidateQueries({ queryKey: ["worklogs"] });
      void queryClient.invalidateQueries({ queryKey: ["calendar"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not save quick note");
    },
  });

  const moveCarryOverMutation = useMutation({
    mutationFn: async ({ note, append }: { note: string; append: boolean }) => {
      const existing = todayLogQuery.data;
      const prevMd = existing?.contentMarkdown?.trim() ?? "";
      const prevText = existing?.contentText?.trim() ?? "";

      if (!append) {
        return runApi((api) =>
          api.worklogs.upsertByDate({
            params: { date: today },
            payload: {
              projectId: effectiveQuickProjectId ?? undefined,
              contentJson: existing?.contentJson ?? JSON.stringify({ type: "doc", content: [] }),
              contentMarkdown: existing?.contentMarkdown ?? "",
              contentText: existing?.contentText ?? "",
              hoursLogged: existing?.hoursLogged ?? 0,
              mood: existing?.mood ?? "good",
              leaveDuration: existing?.leaveDuration ?? "none",
              leaveKind: existing?.leaveKind ?? "casual",
              privateNextNote: existing?.privateNextNote ?? "",
              clearCarryOver: true,
            },
          }),
        );
      }

      const normalizedLines = note
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const mdBlock = normalizedLines
        .map((line) => `- ${line.replace(/^[-*•]\s+/, "")}`)
        .join("\n");
      const textBlock = normalizedLines.join("\n");
      const nextMd = prevMd ? `${prevMd}\n${mdBlock}` : mdBlock;
      const nextText = prevText ? `${prevText}\n${textBlock}` : textBlock;
      const nextJson = appendLinesToTipTapDoc(
        existing?.contentJson,
        existing?.contentText,
        normalizedLines,
      );

      return runApi((api) =>
        api.worklogs.upsertByDate({
          params: { date: today },
          payload: {
            projectId: effectiveQuickProjectId ?? undefined,
            contentJson: nextJson,
            contentMarkdown: nextMd,
            contentText: nextText,
            hoursLogged: quickHours ?? existing?.hoursLogged ?? 0,
            mood: existing?.mood ?? "good",
            leaveDuration: existing?.leaveDuration ?? "none",
            leaveKind: existing?.leaveKind ?? "casual",
            privateNextNote: existing?.privateNextNote ?? "",
            clearCarryOver: true,
          },
        }),
      );
    },
    onSuccess: (saved, vars) => {
      setDismissedCarryOverNote(vars.note);
      queryClient.setQueryData<WorklogEntry | null>(
        ["worklogs", "byDate", today, effectiveQuickProjectId ?? "default"],
        {
          ...saved,
          carryOverFromYesterday: null,
        },
      );
      if (vars.append) {
        trackEvent("worklog_saved", {
          source: "quick_capture",
          hours_logged: saved.hoursLogged,
          mood: saved.mood,
          leave_duration: saved.leaveDuration,
          is_autosave: false,
        });
        toast.success("Moved yesterday's note to today's log");
      } else {
        toast.info("Dismissed yesterday's note");
      }
      void queryClient.invalidateQueries({ queryKey: ["worklogs"] });
      void queryClient.invalidateQueries({ queryKey: ["calendar", month] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not update carry-over note");
    },
  });

  const linkTaskMutation = useMutation({
    mutationFn: async (task: ExternalTask) => {
      const targetProjId = task.projectId ?? effectiveQuickProjectId ?? undefined;
      return runApi((api) =>
        api.tasks.linkToWorklog({
          params: { date: today },
          payload: { taskId: task.id, hoursSpent: 1, projectId: targetProjId },
        }),
      );
    },
    onSuccess: (_, task) => {
      trackEvent("task_linked_to_worklog", {
        source: "home",
        provider: task.provider,
      });
      toast.success(`Linked ${task.externalId} to today's log`);
      void queryClient.invalidateQueries({ queryKey: ["worklogs"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["calendar"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not link task");
    },
  });

  const unlinkTaskMutation = useMutation({
    mutationFn: (task: ExternalTask) =>
      runApi((api) =>
        api.tasks.unlinkFromWorklog({
          params: { date: today, taskId: task.id },
          query: task.projectId ? { projectId: task.projectId } : {},
        }),
      ),
    onSuccess: (_, task) => {
      toast.success(`Unlinked ${task.externalId} from today's log`);
      void queryClient.invalidateQueries({ queryKey: ["worklogs"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["calendar", month] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not unlink task");
    },
  });

  const stats = statsQuery.data;
  const recent = recentQuery.data ?? [];
  const todayLog = todayLogQuery.data;
  const tasks = tasksQuery.data ?? [];
  const integrations = integrationsQuery.data ?? [];
  const teamFeed = teamFeedQuery.data ?? [];
  const recentDailyHours = (stats?.dailyHours ?? []).slice(-7);
  const peakHours = Math.max(8, ...recentDailyHours.map((d) => d.hours));

  const calendarMap = useMemo(() => {
    const map = new Map<
      string,
      { hasEntry: boolean; leaveDuration: "none" | "half" | "full"; hoursLogged: number }
    >();
    for (const day of calendarQuery.data ?? []) {
      map.set(day.date, day);
    }
    return map;
  }, [calendarQuery.data]);

  const calendarCells = useMemo(() => buildCalendarGrid(month), [month]);
  const monthLabel = formatMonthTitle(month);

  const firstName = userName.split(/\s+/)[0] || userName;
  const todayAllLogs = todayAllLogsQuery.data ?? [];
  const todayLogsByProject = new Map(todayAllLogs.map((l) => [l.projectId ?? "", l]));
  const combinedTodayHours =
    Math.round(todayAllLogs.reduce((sum, l) => sum + l.hoursLogged, 0) * 100) / 100;
  const todaySummary = recent.find((r) => r.date === today);
  const todayHours = activeProject
    ? (todayLog?.hoursLogged ?? todaySummary?.hoursLogged ?? 0)
    : combinedTodayHours || (todayLog?.hoursLogged ?? todaySummary?.hoursLogged ?? 0);
  const todayMood = MOOD_META[todayLog?.mood ?? todaySummary?.mood ?? "good"] ?? MOOD_META.good;
  const linkedTasks = activeProject
    ? (todayLog?.linkedTasks ?? [])
    : todayAllLogs.flatMap((l) => l.linkedTasks);
  const linkedTaskIds = new Set(linkedTasks.map((l) => l.task.id));
  const upNextTasks = tasks.filter((t) => !linkedTaskIds.has(t.id)).slice(0, 5);
  const rawCarryOverNote = todayLog?.carryOverFromYesterday ?? null;
  const carryOverNote =
    rawCarryOverNote && rawCarryOverNote !== dismissedCarryOverNote ? rawCarryOverNote : null;
  const [checklistDismissed, setChecklistDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("trackerdo-onboarding-dismissed") === "1";
    } catch {
      return false;
    }
  });
  const [standupDraftedOnce, setStandupDraftedOnce] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("trackerdo-standup-drafted") === "1";
    } catch {
      return false;
    }
  });

  const isDayZero =
    !recentQuery.isLoading && recent.length === 0 && !todayLog && todayAllLogs.length === 0;

  const dismissOnboardingChecklist = () => {
    setChecklistDismissed(true);
    try {
      window.localStorage.setItem("trackerdo-onboarding-dismissed", "1");
    } catch {
      // ignore storage errors
    }
  };

  const handleQuickCapture = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = quickNote.trim();
    if (!trimmed) return;
    appendQuickCaptureMutation.mutate(trimmed);
  };

  const handleQuickNoteKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      const trimmed = quickNote.trim();
      if (!trimmed || appendQuickCaptureMutation.isPending) return;
      appendQuickCaptureMutation.mutate(trimmed);
    }
  };

  const savedStandupQuery = useQuery({
    queryKey: ["search", "standup", today, effectiveStandupProjectId ?? "default"],
    queryFn: () =>
      runApi((api) =>
        api.search.getStandup({
          query: effectiveStandupProjectId
            ? { date: today, projectId: effectiveStandupProjectId }
            : { date: today },
        }),
      ),
  });

  const savedStandup = savedStandupQuery.data ?? null;

  const hasLoggedAnyNote =
    Boolean(todayLog?.contentText?.trim()) ||
    todayAllLogs.some((l) => Boolean(l.contentText?.trim())) ||
    recent.length > 0 ||
    (stats?.daysLogged ?? 0) > 0;
  const hasConnectedSource = integrations.length > 0;
  const hasGeneratedStandup = standupDraftedOnce || Boolean(savedStandup);
  const completedOnboardingCount =
    (hasLoggedAnyNote ? 1 : 0) + (hasConnectedSource ? 1 : 0) + (hasGeneratedStandup ? 1 : 0);
  const showOnboardingChecklist =
    !checklistDismissed &&
    !recentQuery.isLoading &&
    !integrationsQuery.isLoading &&
    completedOnboardingCount < 3;

  const standupMutation = useMutation({
    mutationFn: (overrideProjectId?: string) => {
      const targetProjId = overrideProjectId ?? effectiveStandupProjectId ?? undefined;
      return runApi((api) =>
        api.search.draftStandup({
          payload: { date: today, projectId: targetProjId },
        }),
      );
    },
    onSuccess: (res, overrideProjectId) => {
      const keyProj = res.projectId ?? overrideProjectId ?? effectiveStandupProjectId ?? "default";
      queryClient.setQueryData<StandupDraftResult | null>(
        ["search", "standup", today, keyProj],
        res,
      );
      if (res.projectId) setStandupProjectId(res.projectId);
      setStandupOpen(true);
      setStandupDraftedOnce(true);
      try {
        window.localStorage.setItem("trackerdo-standup-drafted", "1");
      } catch {
        // ignore storage errors
      }
      trackEvent("ai_standup_generated", {
        source: "home",
        provider: res.provider,
      });
      toast.success(
        `${res.projectName ? `${res.projectName} standup` : "Standup"} drafted via ${res.provider}`,
      );
    },
    onError: () => {
      toast.error("Could not generate standup draft");
    },
  });

  const handleCopyStandup = () => {
    if (savedStandup) {
      setStandupOpen((v) => !v);
      return;
    }
    standupMutation.mutate(effectiveStandupProjectId ?? undefined);
  };

  useWebMcpPageContext("/", "Overview", {
    today,
    month,
    todayHours,
    daysLogged: stats?.daysLogged ?? 0,
    streakDays: stats?.currentStreak ?? 0,
    linkedTodayCount: linkedTasks.length,
    upNextCount: upNextTasks.length,
    hasCarryOver: Boolean(carryOverNote),
    standupOpen,
  });

  useWebMcpTools("page-home", [
    {
      name: "trackerdo_home_get_overview",
      title: "Get Daily Overview",
      description:
        "Returns today's worklog summary, monthly KPIs (hours, completion %, streak), carry-over note, linked today tasks, up-next tasks, and recent worklogs.",
      category: "home",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      execute: () => ({
        today,
        month,
        todayLog: todayLog
          ? {
              date: todayLog.date,
              hoursLogged: todayLog.hoursLogged,
              mood: todayLog.mood,
              leaveDuration: todayLog.leaveDuration,
              contentMarkdown: todayLog.contentMarkdown,
              privateNextNote: todayLog.privateNextNote,
            }
          : null,
        carryOverNote,
        stats: stats ?? null,
        linkedTasks: linkedTasks.map((l) => ({
          id: l.task.id,
          externalId: l.task.externalId,
          title: l.task.title,
          status: l.task.status,
          provider: l.task.provider,
        })),
        upNextTasks: upNextTasks.map((t) => ({
          id: t.id,
          externalId: t.externalId,
          title: t.title,
          status: t.status,
          provider: t.provider,
        })),
        recentWorklogs: recent.slice(0, 7).map((r) => ({
          date: r.date,
          hoursLogged: r.hoursLogged,
          mood: r.mood,
          wordCount: r.wordCount,
        })),
      }),
    },
    {
      name: "trackerdo_home_quick_log",
      title: "Quick Log to Today",
      description:
        "Appends one or more bullet lines (and optional logged hours) directly into today's worklog from the Overview page.",
      category: "home",
      inputSchema: {
        type: "object",
        properties: {
          note: {
            type: "string",
            description: "Worklog note line(s) to append to today's worklog",
          },
          hours: {
            type: "number",
            minimum: 0,
            maximum: 24,
            description: "Optional total hours logged today",
          },
        },
        required: ["note"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const note = String(args.note ?? "").trim();
        if (typeof args.hours === "number") {
          setQuickHours(args.hours);
        }
        const saved = await appendQuickCaptureMutation.mutateAsync(note);
        if (typeof args.hours === "number" && saved.hoursLogged !== args.hours) {
          const updated = await runApi((api) =>
            api.worklogs.upsertByDate({
              params: { date: today },
              payload: {
                projectId: effectiveQuickProjectId ?? undefined,
                contentJson: saved.contentJson,
                contentMarkdown: saved.contentMarkdown,
                contentText: saved.contentText,
                hoursLogged: args.hours as number,
                mood: saved.mood,
                leaveDuration: saved.leaveDuration,
                leaveKind: saved.leaveKind,
                privateNextNote: saved.privateNextNote,
              },
            }),
          );
          await queryClient.invalidateQueries({ queryKey: ["worklogs"] });
          return { ok: true, date: today, hoursLogged: updated.hoursLogged };
        }
        return { ok: true, date: today, hoursLogged: saved.hoursLogged };
      },
    },
    {
      name: "trackerdo_home_handle_carryover",
      title: "Handle Carry-Over Note",
      description:
        "Moves yesterday's private carry-over note into today's worklog (action='append') or dismisses it (action='dismiss').",
      category: "home",
      inputSchema: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["append", "dismiss"],
          },
        },
        required: ["action"],
        additionalProperties: false,
      },
      execute: async (args) => {
        if (!carryOverNote) {
          return { ok: false, error: "No carry-over note present for today." };
        }
        const append = args.action === "append";
        await moveCarryOverMutation.mutateAsync({ note: carryOverNote, append });
        return { ok: true, action: args.action };
      },
    },
    {
      name: "trackerdo_home_draft_standup",
      title: "Draft Today's Standup",
      description:
        "Generates (or reloads) today's AI Standup Draft and opens the Standup Draft panel on the Overview page.",
      category: "home",
      inputSchema: {
        type: "object",
        properties: {
          regenerate: {
            type: "boolean",
            description: "Force regenerating a fresh standup draft even if one is cached",
          },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        if (savedStandup && !args.regenerate) {
          setStandupOpen(true);
          return savedStandup;
        }
        const res = await standupMutation.mutateAsync();
        return res;
      },
    },
    {
      name: "trackerdo_home_link_task_today",
      title: "Link or Unlink Task Today",
      description: "Links or unlinks a task (by taskId or externalId) with today's worklog.",
      category: "home",
      inputSchema: {
        type: "object",
        properties: {
          taskId: {
            type: "string",
            description: "Task ID or externalId (e.g. TRK-12)",
          },
          action: {
            type: "string",
            enum: ["link", "unlink"],
            default: "link",
          },
        },
        required: ["taskId"],
        additionalProperties: false,
      },
      execute: async (args) => {
        const needle = String(args.taskId ?? "")
          .trim()
          .toLowerCase();
        const found = tasks.find(
          (t) =>
            t.id.toLowerCase() === needle ||
            t.externalId.toLowerCase() === needle ||
            formatShortExternalId(t.externalId).toLowerCase() === needle,
        );
        if (!found) {
          throw new Error(`Task "${String(args.taskId)}" not found.`);
        }
        if (args.action === "unlink") {
          await unlinkTaskMutation.mutateAsync(found);
          return { ok: true, unlinked: found.externalId };
        }
        await linkTaskMutation.mutateAsync(found);
        return { ok: true, linked: found.externalId };
      },
    },
  ]);

  return (
    <div className="space-y-5">
      {/* Compact Greeting & Actions Strip */}
      <section className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="text-sm font-semibold text-[var(--text-secondary)]">
          {getGreeting(timezone)}, <span className="text-[var(--text-primary)]">{firstName}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <MarbleButton
            variant={standupOpen && savedStandup ? "blue" : "outline"}
            size="sm"
            loading={standupMutation.isPending}
            onClick={() => handleCopyStandup()}
          >
            <FileText
              className={`h-3.5 w-3.5 ${standupOpen && savedStandup ? "text-white" : "text-[var(--accent-brand)]"}`}
              aria-hidden="true"
            />
            <span>
              {standupMutation.isPending
                ? "Drafting…"
                : savedStandup
                  ? standupOpen
                    ? "Hide Standup Draft"
                    : effectiveStandupProject
                      ? `View Draft · ${effectiveStandupProject.name}`
                      : "View Standup Draft"
                  : effectiveStandupProject
                    ? `AI Standup · ${effectiveStandupProject.name}`
                    : "AI Standup Draft"}
            </span>
            {savedStandup && !standupOpen && !standupMutation.isPending && (
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0"
              />
            )}
          </MarbleButton>
          <MarbleButton
            variant="outline"
            size="sm"
            onClick={() => void navigate({ to: "/analytics" })}
          >
            <span>Reports &amp; Export</span>
          </MarbleButton>
        </div>
      </section>

      {standupOpen && savedStandup && (
        <StandupDraftPanel
          draft={savedStandup}
          targetDate={today}
          projectId={savedStandup.projectId ?? effectiveStandupProjectId}
          allowBoardSwitch={!activeProject}
          onSelectProjectId={(nextProjId) => {
            setStandupProjectId(nextProjId);
            standupMutation.mutate(nextProjId);
          }}
          isRegenerating={standupMutation.isPending}
          onRegenerate={() => standupMutation.mutate(effectiveStandupProjectId ?? undefined)}
          onClose={() => setStandupOpen(false)}
        />
      )}

      {/* Row 1 — Compact Metric Strip (2x2 on phone, 4-up on xl) */}
      <section className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        <MarbleCard variant="white" padding="sm" className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              Today&apos;s Focus
            </span>
            <Clock className="h-4 w-4 text-[var(--text-muted)]" aria-hidden="true" />
          </div>
          <div className="flex items-baseline justify-between gap-1.5 flex-wrap">
            <span
              className="text-xl sm:text-2xl font-bold tracking-[-0.03em] text-[var(--text-primary)] tabular-nums"
              style={{ fontFamily: "var(--font-display)" }}
            >
              {todayHours}h
            </span>
            <StatusPill tone={todayHours > 0 ? (todayMood?.tone ?? "mint") : "neutral"}>
              {todayHours > 0 ? todayMood?.label : "Not logged"}
            </StatusPill>
          </div>
          <p className="text-[11px] sm:text-xs text-[var(--text-muted)]">
            {linkedTasks.length} linked {linkedTasks.length === 1 ? "task" : "tasks"} today
          </p>
        </MarbleCard>

        <MarbleCard variant="white" padding="sm" className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-secondary)]">Monthly Goal</span>
            <Target className="h-4 w-4 text-[var(--text-muted)]" aria-hidden="true" />
          </div>
          <div className="flex items-baseline justify-between gap-1.5 flex-wrap">
            <span
              className="text-xl sm:text-2xl font-bold tracking-[-0.03em] text-[var(--text-primary)] tabular-nums"
              style={{ fontFamily: "var(--font-display)" }}
            >
              {stats?.completionPercent ?? 0}%
            </span>
            <span className="text-[11px] sm:text-xs font-medium text-[var(--text-secondary)] tabular-nums">
              {stats?.daysLogged ?? 0} / {stats?.targetWorkdays ?? 22}d
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-[var(--surface-muted)] overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--accent-brand)] transition-all duration-300"
              style={{ width: `${Math.min(100, stats?.completionPercent ?? 0)}%` }}
            />
          </div>
        </MarbleCard>

        <MarbleCard variant="white" padding="sm" className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-secondary)]">Active Streak</span>
            <Flame className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
          </div>
          <div className="flex items-baseline justify-between gap-1.5 flex-wrap">
            <span
              className="text-xl sm:text-2xl font-bold tracking-[-0.03em] text-[var(--text-primary)] tabular-nums"
              style={{ fontFamily: "var(--font-display)" }}
            >
              {stats?.currentStreak ?? 0} {(stats?.currentStreak ?? 0) === 1 ? "day" : "days"}
            </span>
            <span className="text-[11px] sm:text-xs text-[var(--text-muted)] tabular-nums">
              {stats?.totalHours ?? 0}h in {monthLabel.short}
            </span>
          </div>
          <p className="text-[11px] sm:text-xs text-[var(--text-muted)]">
            Consecutive logged workdays
          </p>
        </MarbleCard>

        <MarbleCard variant="white" padding="sm" className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--text-secondary)]">Ready to Pull</span>
            <Plug className="h-4 w-4 text-[var(--accent-blue)]" aria-hidden="true" />
          </div>
          <div className="flex items-baseline justify-between gap-1.5 flex-wrap">
            <span
              className="text-xl sm:text-2xl font-bold tracking-[-0.03em] text-[var(--text-primary)] tabular-nums"
              style={{ fontFamily: "var(--font-display)" }}
            >
              {tasks.length}
            </span>
            <button
              type="button"
              onClick={() => void navigate({ to: "/integrations" })}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
            >
              <span>Manage</span>
              <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
            </button>
          </div>
          <p className="text-[11px] sm:text-xs text-[var(--text-muted)]">
            Jira, GitHub, Google Tasks &amp; MCP
          </p>
        </MarbleCard>
      </section>

      {/* Row 2 — Ultrawide-Fluid Asymmetric Workspace + Ergonomic Utility Rail */}
      <section className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_350px] xl:grid-cols-[minmax(0,1fr)_380px] 2xl:grid-cols-[minmax(0,1fr)_410px] gap-6 items-start">
        {/* Left Primary Column */}
        <div className="min-w-0 space-y-5">
          {/* Carry-Over Note Callout */}
          {carryOverNote ? (
            <div className="rounded-[12px] border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-2.5 min-w-0">
                <StatusPill tone="violet" className="self-start sm:self-auto">
                  From Yesterday
                </StatusPill>
                <p className="text-sm font-medium text-[var(--text-primary)] line-clamp-2 sm:truncate">
                  {carryOverNote}
                </p>
              </div>
              <div className="flex items-center gap-1.5 self-start sm:self-auto shrink-0">
                <MarbleButton
                  variant="outline"
                  size="sm"
                  loading={
                    moveCarryOverMutation.isPending && moveCarryOverMutation.variables?.append
                  }
                  disabled={moveCarryOverMutation.isPending}
                  onClick={() =>
                    moveCarryOverMutation.mutate({ note: carryOverNote, append: true })
                  }
                >
                  {moveCarryOverMutation.isPending && moveCarryOverMutation.variables?.append
                    ? "Moving…"
                    : "Move to Today"}
                </MarbleButton>
                <button
                  type="button"
                  disabled={moveCarryOverMutation.isPending}
                  onClick={() =>
                    moveCarryOverMutation.mutate({ note: carryOverNote, append: false })
                  }
                  aria-label="Dismiss yesterday's carry-over note"
                  title="Dismiss"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)]/70 text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors cursor-pointer"
                >
                  {moveCarryOverMutation.isPending && !moveCarryOverMutation.variables?.append ? (
                    <ActionSpinner size="xs" />
                  ) : (
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          ) : null}

          {/* Combined Dashboard: Today Across Your Boards ($better-ui concentric breakdown) */}
          {!activeProject && projects.length > 1 && (
            <MarbleCard variant="white" padding="md" className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers
                    className="h-4 w-4 text-[var(--accent-brand)]"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <div>
                    <h2 className="text-[15px] font-bold text-[var(--text-primary)]">
                      Today Across Your Boards
                    </h2>
                    <p className="text-xs text-[var(--text-muted)]">
                      Each board keeps its own isolated daily worklog and AI standup draft.
                    </p>
                  </div>
                </div>
                <StatusPill tone="violet">
                  {combinedTodayHours}h total · {projects.length} boards
                </StatusPill>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {projects.map((proj) => {
                  const boardLog = todayLogsByProject.get(proj.id);
                  const boardHours = boardLog?.hoursLogged ?? 0;
                  const boardLinked = boardLog?.linkedTasks.length ?? 0;
                  const excerpt = boardLog?.contentText?.trim();
                  return (
                    <div
                      key={proj.id}
                      className="rounded-[10px] border border-transparent bg-[var(--surface-subtle)] shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)] transition-[box-shadow,background-color] duration-150 ease-out p-3 flex flex-col justify-between gap-2.5"
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-2 min-w-0 text-xs font-bold text-[var(--text-primary)]">
                            <span
                              className="size-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: proj.color }}
                              aria-hidden="true"
                            />
                            <span className="truncate">{proj.name}</span>
                          </span>
                          <span className="font-mono text-[11px] font-semibold tabular-nums text-[var(--text-secondary)] shrink-0">
                            {boardHours}h{boardLinked > 0 ? ` · ${boardLinked} linked` : ""}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                          {excerpt || `No ${proj.name} log written today yet.`}
                        </p>
                      </div>
                      <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
                        <MarbleButton
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setScope(proj.id);
                            void navigate({ to: "/worklog", search: { date: today } });
                          }}
                        >
                          Open Log
                        </MarbleButton>
                        <MarbleButton
                          variant="primary"
                          size="sm"
                          loading={
                            standupMutation.isPending && standupMutation.variables === proj.id
                          }
                          onClick={() => {
                            setStandupProjectId(proj.id);
                            standupMutation.mutate(proj.id);
                          }}
                        >
                          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                          Draft
                        </MarbleButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            </MarbleCard>
          )}

          {/* Persistent 3-Step Getting Started Checklist (auto-checks by real data, dismissible) */}
          {showOnboardingChecklist && (
            <MarbleCard variant="white" padding="md" className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="mono-label text-[var(--accent-brand-text)]">
                    GETTING STARTED
                  </span>
                  <span className="rounded-full bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent-brand-text)] tabular-nums">
                    {completedOnboardingCount} / 3 done
                  </span>
                </div>
                <button
                  type="button"
                  onClick={dismissOnboardingChecklist}
                  className="inline-flex items-center gap-1 rounded-[6px] px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <span>Dismiss</span>
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {[
                  {
                    id: "log",
                    num: "1",
                    done: hasLoggedAnyNote,
                    title: "Log 1 note today",
                    desc: "Type a quick bullet below and press Ctrl+Enter",
                    onClick: () => {
                      quickNoteRef.current?.focus();
                      quickNoteRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
                    },
                  },
                  {
                    id: "source",
                    num: "2",
                    done: hasConnectedSource,
                    title: "Connect 1 work source",
                    desc: "Sync GitHub, Jira, Google Tasks, or Slack in 1 click",
                    onClick: () => void navigate({ to: "/integrations" }),
                  },
                  {
                    id: "standup",
                    num: "3",
                    done: hasGeneratedStandup,
                    title: "Generate your first AI Standup",
                    desc: "Draft a daily update from your real notes and tasks",
                    onClick: () => standupMutation.mutate(effectiveStandupProjectId ?? undefined),
                  },
                ].map((step) => (
                  <button
                    key={step.id}
                    type="button"
                    onClick={step.onClick}
                    className={`text-left rounded-[10px] border p-3 transition-colors cursor-pointer space-y-1 ${
                      step.done
                        ? "border-emerald-500/30 bg-emerald-500/8"
                        : "border-[var(--border-default)] bg-[var(--surface-subtle)] hover:border-[var(--accent-brand)]/50 hover:bg-[var(--accent-brand-soft)]"
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                          step.done
                            ? "bg-emerald-500 text-white"
                            : "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                        }`}
                      >
                        {step.done ? "✓" : step.num}
                      </span>
                      <span
                        className={`text-xs font-semibold ${
                          step.done
                            ? "text-emerald-800 dark:text-emerald-200 line-through decoration-emerald-500/50"
                            : "text-[var(--text-primary)]"
                        }`}
                      >
                        {step.title}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] pl-7">{step.desc}</p>
                  </button>
                ))}
              </div>
            </MarbleCard>
          )}

          {/* Hero Card: Today's Quick Log Composer */}
          <MarbleCard variant="white" padding="md" className="space-y-4">
            <div className="flex flex-wrap items-start sm:items-center justify-between gap-2.5">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[15px] font-bold text-[var(--text-primary)]">
                    Today&apos;s Quick Log
                  </h2>
                  {effectiveQuickProject && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-semibold text-[var(--text-primary)]">
                      <span
                        className="size-2 rounded-full shrink-0"
                        style={{ backgroundColor: effectiveQuickProject.color }}
                        aria-hidden="true"
                      />
                      <span>{effectiveQuickProject.name}</span>
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--text-muted)] text-pretty">
                  Capture wins, blockers, or multi-line notes into a specific board, or open the
                  full editor.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (effectiveQuickProjectId && !activeProject) {
                    setScope(effectiveQuickProjectId);
                  }
                  void navigate({ to: "/worklog", search: { date: today } });
                }}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer shrink-0 pt-0.5 sm:pt-0"
              >
                <span>Open full editor</span>
                <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
              </button>
            </div>

            {!activeProject && projects.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-[var(--text-muted)]">Log to board:</span>
                <div className="inline-flex flex-wrap items-center gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
                  {projects.map((proj) => {
                    const selected = proj.id === effectiveQuickProjectId;
                    return (
                      <button
                        key={proj.id}
                        type="button"
                        onClick={() => {
                          setQuickLogProjectId(proj.id);
                          setQuickHours(null);
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                          selected
                            ? "bg-[var(--surface-card)] text-[var(--text-primary)] font-semibold border border-transparent shadow-[var(--shadow-border)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        <span
                          className="size-2 rounded-full shrink-0"
                          style={{ backgroundColor: proj.color }}
                          aria-hidden="true"
                        />
                        <span>{proj.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <form onSubmit={handleQuickCapture} className="space-y-3">
              <div className="rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface-card)] transition-[border-color,box-shadow] focus-within:border-[var(--accent-brand)] focus-within:ring-2 focus-within:ring-[var(--accent-brand)]/20">
                <textarea
                  ref={quickNoteRef}
                  rows={6}
                  aria-label="Quick log entry"
                  placeholder={
                    "What did you ship, decide, or unblock today?\nWrite freely across multiple lines, or paste bullets and updates…"
                  }
                  value={quickNote}
                  onChange={(e) => setQuickNote(e.target.value)}
                  onKeyDown={handleQuickNoteKeyDown}
                  className="block w-full min-h-[168px] sm:min-h-[200px] max-h-[420px] resize-y bg-transparent px-3.5 sm:px-4 pt-3.5 pb-3 text-base sm:text-[15px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)]/70 px-3.5 py-2.5 rounded-b-[9px]">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-[var(--text-muted)] font-medium me-0.5">Set hours:</span>
                    {[2, 4, 6, 8].map((h) => {
                      const selected = (quickHours ?? todayHours) === h;
                      return (
                        <button
                          key={h}
                          type="button"
                          onClick={() => setQuickHours(h)}
                          className={`min-h-[34px] min-w-[40px] sm:min-h-[30px] sm:min-w-[36px] rounded-[7px] px-2.5 sm:px-2 py-1 font-medium border tabular-nums transition-colors cursor-pointer ${
                            selected
                              ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                              : "border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                          }`}
                        >
                          {h}h
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center justify-end gap-3">
                    <span className="hidden sm:inline text-[11px] text-[var(--text-muted)]">
                      Ctrl/⌘ + Enter to save
                    </span>
                    <MarbleButton
                      type="submit"
                      variant="primary"
                      size="md"
                      className="w-full sm:w-auto"
                      loading={appendQuickCaptureMutation.isPending}
                      disabled={!quickNote.trim()}
                    >
                      {appendQuickCaptureMutation.isPending ? "Saving…" : "Add to Log"}
                    </MarbleButton>
                  </div>
                </div>
              </div>

              {linkedTasks.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-[var(--text-muted)] font-medium me-0.5">Linked:</span>
                  {linkedTasks.map((linked) => {
                    const badge = providerBadge(linked.task);
                    return (
                      <span
                        key={linked.task.id}
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/12 pl-1.5 pr-1 py-0.5"
                      >
                        <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                        <button
                          type="button"
                          disabled={unlinkTaskMutation.isPending}
                          onClick={() => unlinkTaskMutation.mutate(linked.task)}
                          aria-label={`Unlink ${linked.task.externalId} from today`}
                          title={`Unlink ${linked.task.externalId}`}
                          className="inline-flex h-6 w-6 sm:h-5 sm:w-5 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-rose-500/20 hover:text-rose-600 dark:hover:text-rose-300 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {unlinkTaskMutation.isPending &&
                          unlinkTaskMutation.variables?.id === linked.task.id ? (
                            <ActionSpinner size="xs" />
                          ) : (
                            <X className="h-3 w-3" aria-hidden="true" />
                          )}
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}
            </form>

            {/* Live Today Preview OR Inline Quick-Start Checklist on Day 0 */}
            <div className="pt-3 border-t border-[var(--border-subtle)]">
              {todayLog?.contentText?.trim() ? (
                <div className="rounded-[10px] bg-[var(--surface-subtle)] border border-[var(--border-default)] p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="mono-label text-[var(--text-secondary)]">LOGGED TODAY</span>
                    <span className="text-xs text-[var(--text-muted)] tabular-nums">
                      {todayLog.wordCount} {todayLog.wordCount === 1 ? "word" : "words"}
                    </span>
                  </div>
                  <div className="max-h-[260px] sm:max-h-[320px] overflow-y-auto overscroll-contain pe-1">
                    <p className="text-sm sm:text-[15px] text-[var(--text-body)] whitespace-pre-line leading-relaxed text-pretty">
                      {todayLog.contentText.trim()}
                    </p>
                  </div>
                </div>
              ) : isDayZero ? (
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                  <span>
                    Save your first bullet above — it will appear here and power your AI Standup.
                  </span>
                  <button
                    type="button"
                    onClick={() => void navigate({ to: "/worklog", search: { date: today } })}
                    className="font-semibold text-[var(--text-primary)] hover:underline cursor-pointer"
                  >
                    Full editor
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                  <span>
                    No entry for today yet. Add a quick line above to start your check-in.
                  </span>
                  <button
                    type="button"
                    onClick={() => void navigate({ to: "/worklog", search: { date: today } })}
                    className="font-semibold text-[var(--text-primary)] hover:underline cursor-pointer"
                  >
                    Full editor
                  </button>
                </div>
              )}
            </div>
          </MarbleCard>

          {/* Side-by-Side Overview Cards: Tasks & Pull + Recent Worklogs (Always Visible) */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
            {/* Tasks & Pull Queue Card */}
            <MarbleCard
              variant="white"
              padding="md"
              className="flex flex-col justify-between gap-4"
            >
              <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2">
                    <CheckSquare
                      className="h-4 w-4 text-[var(--accent-brand)]"
                      aria-hidden="true"
                    />
                    <h2 className="text-[15px] font-bold text-[var(--text-primary)]">
                      Tasks &amp; Pull Queue
                    </h2>
                    <StatusPill tone="neutral">{tasks.length}</StatusPill>
                  </div>
                  <button
                    type="button"
                    onClick={() => void navigate({ to: "/tasks" })}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    <span>Open Tasks</span>
                    <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                  </button>
                </div>

                {linkedTasks.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="mono-label">LINKED TODAY ({linkedTasks.length})</div>
                    <div className="divide-y divide-[var(--border-subtle)] rounded-[9px] border border-emerald-500/30 bg-emerald-500/8 px-3">
                      {linkedTasks.map((linked) => {
                        const badge = providerBadge(linked.task);
                        return (
                          <div
                            key={linked.task.id}
                            className="py-2 flex items-center justify-between gap-2"
                          >
                            <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 min-w-0 flex-1">
                              <div className="inline-flex items-center gap-1.5 self-start sm:self-auto shrink-0">
                                <TaskSourceLogoTile task={linked.task} size="xs" />
                                <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                              </div>
                              <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                                {linked.task.title}
                              </span>
                            </div>
                            <MarbleButton
                              variant="ghost"
                              size="sm"
                              loading={
                                unlinkTaskMutation.isPending &&
                                unlinkTaskMutation.variables?.id === linked.task.id
                              }
                              disabled={unlinkTaskMutation.isPending}
                              onClick={() => unlinkTaskMutation.mutate(linked.task)}
                              className="shrink-0 text-rose-600 dark:text-rose-400 hover:bg-rose-500/12"
                            >
                              <Unlink className="h-3 w-3" aria-hidden="true" />
                              Unlink
                            </MarbleButton>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {upNextTasks.length === 0 ? (
                  <div className="rounded-[9px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] px-4 py-5 space-y-2.5">
                    <div className="space-y-0.5">
                      <p className="text-sm font-medium text-[var(--text-primary)]">
                        {tasks.length === 0
                          ? "No external tasks synced yet"
                          : "All synced tasks linked today"}
                      </p>
                      <p className="text-xs text-[var(--text-muted)]">
                        Pull issues &amp; PRs from Jira, GitHub, Google Tasks, or a custom MCP
                        server and link them in one click.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() => void navigate({ to: "/integrations" })}
                      >
                        <Plug className="h-3.5 w-3.5" aria-hidden="true" />
                        Connect Sources
                      </MarbleButton>
                      <MarbleButton
                        variant="ghost"
                        size="sm"
                        onClick={() => void navigate({ to: "/tasks" })}
                      >
                        View Task Inbox
                      </MarbleButton>
                    </div>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {upNextTasks.slice(0, 4).map((task) => {
                      const badge = providerBadge(task);
                      return (
                        <div
                          key={task.id}
                          className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-2.5"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 min-w-0 flex-1">
                            <div className="inline-flex items-center gap-1.5 self-start sm:self-auto shrink-0">
                              <TaskSourceLogoTile task={task} size="xs" />
                              <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
                            </div>
                            <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                              {task.title}
                            </span>
                          </div>
                          <MarbleButton
                            variant="outline"
                            size="sm"
                            loading={
                              linkTaskMutation.isPending &&
                              linkTaskMutation.variables?.id === task.id
                            }
                            disabled={linkTaskMutation.isPending}
                            onClick={() => linkTaskMutation.mutate(task)}
                            className="shrink-0"
                          >
                            + Log
                          </MarbleButton>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </MarbleCard>

            {/* Recent Worklogs Card */}
            <MarbleCard
              variant="white"
              padding="md"
              className="flex flex-col justify-between gap-4"
            >
              <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2">
                    <FileText className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
                    <h2 className="text-[15px] font-bold text-[var(--text-primary)]">
                      Recent Worklogs
                    </h2>
                    <StatusPill tone="neutral">{recent.length}</StatusPill>
                  </div>
                  <button
                    type="button"
                    onClick={() => void navigate({ to: "/worklog" })}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    <span>View all</span>
                    <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                  </button>
                </div>

                {recent.length === 0 ? (
                  <div className="rounded-[9px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] px-4 py-6 text-center space-y-1">
                    <p className="text-sm font-medium text-[var(--text-primary)]">
                      No worklogs recorded this month
                    </p>
                    <p className="text-xs text-[var(--text-muted)]">
                      Your daily entries appear here as soon as you save your first note.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {recent.slice(0, 4).map((entry) => (
                      <div
                        key={entry.id}
                        className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-[var(--text-primary)]">
                              {entry.date}
                            </span>
                            <StatusPill tone="mint">{entry.hoursLogged}h</StatusPill>
                            <StatusPill tone="neutral">{entry.mood}</StatusPill>
                            {entry.linkedTaskCount > 0 && (
                              <StatusPill tone="violet">{entry.linkedTaskCount} linked</StatusPill>
                            )}
                            {entry.leaveDuration !== "none" && (
                              <StatusPill tone="amber">
                                {entry.leaveDuration} {entry.leaveKind}
                              </StatusPill>
                            )}
                          </div>
                          <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                            {entry.excerpt || "Check-in saved without body text."}
                          </p>
                        </div>
                        <MarbleButton
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            void navigate({ to: "/worklog", search: { date: entry.date } })
                          }
                          className="shrink-0"
                        >
                          Open
                        </MarbleButton>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </MarbleCard>
          </div>

          {/* Workspace Pulse Row: Hours Velocity + Team & Connected Apps */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-stretch">
            {/* Hours & Activity Pulse */}
            <MarbleCard variant="white" padding="md" className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
                  <h2 className="text-sm font-bold text-[var(--text-primary)]">
                    Hours &amp; Activity ({monthLabel.short})
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => void navigate({ to: "/analytics" })}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                >
                  <span>Analytics</span>
                  <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                </button>
              </div>

              {recentDailyHours.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)] py-3">
                  Log your first day to unlock daily hour bars, mood trends, and CSV/Excel exports.
                </p>
              ) : (
                <div className="flex items-end gap-2 h-24 pt-2">
                  {recentDailyHours.map((item) => {
                    const pct = Math.max(14, Math.round((item.hours / peakHours) * 100));
                    return (
                      <div
                        key={item.date}
                        className="flex-1 flex flex-col items-center gap-1 min-w-0"
                      >
                        <span className="text-[11px] font-semibold text-[var(--text-secondary)] tabular-nums">
                          {item.hours}h
                        </span>
                        <div className="w-full max-w-[28px] h-14 flex items-end">
                          <div
                            className={`w-full rounded-t-[5px] ${
                              item.leaveDuration !== "none"
                                ? "bg-amber-400"
                                : "bg-[var(--accent-brand)]"
                            }`}
                            style={{ height: `${item.hours > 0 ? pct : 10}%` }}
                          />
                        </div>
                        <span className="mono-label tabular-nums">{item.date.slice(8)}</span>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="pt-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between text-xs text-[var(--text-secondary)] tabular-nums">
                <span>
                  <strong className="text-[var(--text-primary)]">{stats?.totalHours ?? 0}h</strong>{" "}
                  logged
                </span>
                <span>
                  <strong className="text-[var(--text-primary)]">{stats?.averageWords ?? 0}</strong>{" "}
                  avg words/log
                </span>
              </div>
            </MarbleCard>

            {/* Team Hub & Connected Apps (or Connected Apps when Team flag is off) */}
            <MarbleCard variant="white" padding="md" className="space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2">
                  {FEATURE_FLAGS.team ? (
                    <Users className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
                  ) : (
                    <Plug className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
                  )}
                  <h2 className="text-sm font-bold text-[var(--text-primary)]">
                    {FEATURE_FLAGS.team ? "Team Hub & Integrations" : "Connected Apps"}
                  </h2>
                </div>
                {FEATURE_FLAGS.team ? (
                  <button
                    type="button"
                    onClick={() => void navigate({ to: "/team" })}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    <span>Open Team</span>
                    <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void navigate({ to: "/integrations" })}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    <span>Manage</span>
                    <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                  </button>
                )}
              </div>

              {FEATURE_FLAGS.team ? (
                teamOrg ? (
                  <div className="rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--text-primary)] truncate">
                        {teamOrg.name}
                      </span>
                      <StatusPill tone="violet">
                        {teamWorkspaceQuery.data?.members.length ?? 1} members
                      </StatusPill>
                    </div>
                    {teamFeed[0] ? (
                      <p className="text-xs text-[var(--text-secondary)] line-clamp-2">
                        <strong className="text-[var(--text-primary)]">
                          {teamFeed[0].userName}:
                        </strong>{" "}
                        {teamFeed[0].summary}
                      </p>
                    ) : (
                      <p className="text-xs text-[var(--text-muted)]">
                        No team standup updates posted yet.
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="rounded-[9px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                    <span className="text-xs text-[var(--text-secondary)]">
                      Launch Team Hub for async standups, pulse polls &amp; private manager notes.
                    </span>
                    <MarbleButton
                      variant="outline"
                      size="sm"
                      onClick={() => void navigate({ to: "/team" })}
                      className="self-start sm:self-auto shrink-0"
                    >
                      Setup
                    </MarbleButton>
                  </div>
                )
              ) : integrations.length === 0 ? (
                <div className="rounded-[9px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <span className="text-xs text-[var(--text-secondary)]">
                    Connect GitHub, Jira, Slack, Devin, Spotify, Alexa &amp; Custom MCP servers.
                  </span>
                  <MarbleButton
                    variant="outline"
                    size="sm"
                    onClick={() => void navigate({ to: "/integrations" })}
                    className="self-start sm:self-auto shrink-0"
                  >
                    Connect
                  </MarbleButton>
                </div>
              ) : (
                <div className="rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      Synced Workspace Stack
                    </span>
                    <StatusPill tone="mint">{integrations.length} connected</StatusPill>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {integrations.slice(0, 6).map((conn) => (
                      <StatusPill
                        key={conn.id}
                        tone={conn.status === "connected" ? "mint" : "amber"}
                      >
                        {conn.displayName}
                      </StatusPill>
                    ))}
                  </div>
                </div>
              )}

              {FEATURE_FLAGS.team && (
                <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {integrations.length > 0 ? (
                      integrations.slice(0, 3).map((conn) => (
                        <StatusPill
                          key={conn.id}
                          tone={conn.status === "connected" ? "mint" : "amber"}
                        >
                          {conn.displayName}
                        </StatusPill>
                      ))
                    ) : (
                      <span className="text-xs text-[var(--text-muted)]">
                        0 integrations connected
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void navigate({ to: "/integrations" })}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    <span>Configure</span>
                    <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
                  </button>
                </div>
              )}
            </MarbleCard>
          </div>
        </div>

        {/* Right Context Rail */}
        <div className="space-y-5">
          {/* Interactive Monthly Calendar Card */}
          <MarbleCard variant="white" padding="md" className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2">
                <CalendarDays className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
                <h2 className="text-[15px] font-bold text-[var(--text-primary)]">
                  {monthLabel.full}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => void navigate({ to: "/calendar" })}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
              >
                <span>Full view</span>
                <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center">
              {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((dow) => (
                <div key={dow} className="text-[11px] font-medium text-[var(--text-muted)] py-1">
                  {dow}
                </div>
              ))}

              {calendarCells.map((cell) => {
                const dayMeta = calendarMap.get(cell.iso);
                const isToday = cell.iso === today;
                const hasEntry = Boolean(dayMeta?.hasEntry);
                const isLeave = Boolean(dayMeta && dayMeta.leaveDuration !== "none");

                return (
                  <button
                    key={cell.iso}
                    type="button"
                    onClick={() => void navigate({ to: "/worklog", search: { date: cell.iso } })}
                    className={`relative mx-auto flex w-full aspect-square max-w-[40px] sm:size-9 flex-col items-center justify-center rounded-[8px] text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                      !cell.inMonth
                        ? "text-[var(--text-muted)]/50 hover:bg-[var(--surface-hover)]"
                        : isToday
                          ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] font-bold"
                          : isLeave
                            ? "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] font-semibold hover:opacity-90"
                            : "text-[var(--text-body)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <span>{cell.day}</span>
                    {hasEntry && (
                      <span
                        aria-hidden="true"
                        className={`h-1 w-1 rounded-full mt-0.5 ${
                          isToday ? "bg-emerald-400" : "bg-emerald-500"
                        }`}
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="pt-2.5 border-t border-[var(--border-subtle)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
                Logged
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-[3px] bg-[var(--accent-brand)]/40"
                  aria-hidden="true"
                />
                Leave
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-[3px] bg-[var(--btn-primary-bg)]"
                  aria-hidden="true"
                />
                Today
              </span>
            </div>
          </MarbleCard>

          {/* Leave Summary Card */}
          <MarbleCard variant="white" padding="md" className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="inline-flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-500" aria-hidden="true" />
                <h2 className="text-sm font-bold text-[var(--text-primary)]">
                  Leave Summary ({monthLabel.short})
                </h2>
              </div>
              <button
                type="button"
                onClick={() => void navigate({ to: "/calendar" })}
                className="text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                Update
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              {[
                { label: "Casual", value: stats?.leaveSummary.casual ?? 0 },
                { label: "Sick", value: stats?.leaveSummary.sick ?? 0 },
                { label: "Comp", value: stats?.leaveSummary.comp ?? 0 },
              ].map((item) => (
                <div
                  key={item.label}
                  className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] py-2.5 px-2"
                >
                  <div className="text-lg font-bold text-[var(--text-primary)] tabular-nums">
                    {item.value}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">{item.label}</div>
                </div>
              ))}
            </div>
          </MarbleCard>

          {/* Compact AI Brain Card */}
          <MarbleCard variant="white" padding="md" className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex items-center gap-2">
                <BrainCircuit className="h-4 w-4 text-[var(--accent-brand)]" aria-hidden="true" />
                <h2 className="text-sm font-bold text-[var(--text-primary)]">AI Brain</h2>
              </div>
              <button
                type="button"
                onClick={() => void navigate({ to: "/brain" })}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
              >
                <span>Open</span>
                <ArrowRight className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
              </button>
            </div>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              Ask about any past ticket, PR, or decision and get answers cited to your logged dates.
            </p>
            <MarbleButton
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => void navigate({ to: "/brain", search: {} })}
            >
              <BrainCircuit className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ask AI Brain</span>
            </MarbleButton>
          </MarbleCard>
        </div>
      </section>
    </div>
  );
}
