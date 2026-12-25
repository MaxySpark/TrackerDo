import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type {
  ExternalTask,
  LeaveDuration,
  LeaveKind,
  Mood,
  StandupDraftResult,
} from "@trackerdo/api-contract";
import {
  CompactRichNoteEditor,
  type EditorPayload,
  type PrEmbedAttrs,
  SlackWorklogEditor,
  type TaskChipAttrs,
} from "@trackerdo/editor";
import { MarbleButton, MarbleCard, StatusPill } from "@trackerdo/ui";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { toast } from "@ui-sdk/react/toast";
import {
  ArrowRight,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  Cpu,
  FileText,
  Layers,
  Link2,
  Lock,
  Plug,
  Search,
  Unlink,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { StandupDraftPanel } from "../components/StandupDraftPanel.js";
import { TaskSourceLogoTile } from "../components/TaskSourceBadge.js";
import { trackEvent } from "../lib/analytics.js";
import { runApi, todayIso } from "../lib/api-client.js";
import { formatShortExternalId, taskToPrEmbedAttrs } from "../lib/github-pr.js";
import { useProjectScope } from "../lib/project-scope.js";
import { useTimePreferences } from "../lib/time-preferences.js";
import { markdownToPlainText, markdownToTipTapJson } from "../lib/webmcp/content.js";
import { useWebMcpPageContext, useWebMcpTools } from "../lib/webmcp/index.js";

const FIELD_INPUT =
  "w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] focus:ring-2 focus:ring-[var(--accent-brand)]/20";

const MOODS: { value: Mood; label: string }[] = [
  { value: "energized", label: "Energized" },
  { value: "good", label: "Good" },
  { value: "steady", label: "Steady" },
  { value: "tired", label: "Tired" },
  { value: "blocked", label: "Blocked" },
];

const LEAVE_DURATIONS: { value: LeaveDuration; label: string }[] = [
  { value: "none", label: "Working" },
  { value: "half", label: "Half day" },
  { value: "full", label: "Full day" },
];

const LEAVE_KINDS: { value: LeaveKind; label: string }[] = [
  { value: "casual", label: "Casual" },
  { value: "sick", label: "Sick" },
  { value: "comp", label: "Comp off" },
];

function formatHumanDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function providerPill(task: ExternalTask): { label: string; tone: "blue" | "mint" | "violet" } {
  const shortId = formatShortExternalId(task.externalId);
  if (task.provider === "jira") return { label: `JIRA · ${shortId}`, tone: "blue" };
  if (task.provider === "github") return { label: `GH · ${shortId}`, tone: "violet" };
  if (task.provider === "gtasks") return { label: `GTASK · ${shortId}`, tone: "mint" };
  if (task.provider === "devin") return { label: `AGENT · ${shortId.slice(0, 14)}`, tone: "mint" };
  return { label: `MCP · ${shortId}`, tone: "violet" };
}

function shiftDateIso(dateIso: string, deltaDays: number): string {
  const ms = Date.parse(`${dateIso}T00:00:00Z`);
  if (!Number.isFinite(ms)) return todayIso();
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

export function WorklogPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const search = useSearch({ from: "/worklog" });
  const { activeProject, defaultProject, projects, setScope } = useProjectScope();
  const { workdayTodayIso: activeToday } = useTimePreferences();
  const initialDate =
    typeof search.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(search.date)
      ? search.date
      : activeToday;

  const [date, setDate] = useState(initialDate);
  const month = date.slice(0, 7);

  const isDigestView = !activeProject && projects.length > 1;
  const activeWorklogProjectId = activeProject?.id ?? defaultProject?.id ?? null;
  const activeWorklogProject = activeProject ?? defaultProject ?? null;

  useEffect(() => {
    if (
      typeof search.date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(search.date) &&
      search.date !== date
    ) {
      setDate(search.date);
    }
  }, [search.date, date]);

  const [docPayload, setDocPayload] = useState<EditorPayload>({
    contentJson: "{}",
    contentMarkdown: "",
    contentText: "",
    wordCount: 0,
  });
  const [hoursStr, setHoursStr] = useState("8");
  const [mood, setMood] = useState<Mood>("good");
  const [leaveDuration, setLeaveDuration] = useState<LeaveDuration>("none");
  const [leaveKind, setLeaveKind] = useState<LeaveKind>("casual");
  const [privateNextNote, setPrivateNextNote] = useState("");
  const [saveStatus, setSaveStatus] = useState<"idle" | "dirty" | "saving" | "saved" | "error">(
    "idle",
  );
  const [hydratedKey, setHydratedKey] = useState<string>("");
  const [showMatches, setShowMatches] = useState(true);
  const [taskSearch, setTaskSearch] = useState("");
  const [showAllQueue, setShowAllQueue] = useState(false);
  const [standupOpen, setStandupOpen] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const matchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyRef = useRef(false);
  const lastHydratedTargetRef = useRef<string>("");

  const dayAllLogsQuery = useQuery({
    queryKey: ["worklogs", "listByDate", date],
    queryFn: () => runApi((api) => api.worklogs.listByDate({ params: { date } })),
  });

  const entryQuery = useQuery({
    queryKey: ["worklogs", "byDate", date, activeWorklogProjectId ?? "default"],
    queryFn: async () => {
      try {
        return await runApi((api) =>
          api.worklogs.getByDate({
            params: { date },
            query: activeWorklogProjectId ? { projectId: activeWorklogProjectId } : {},
          }),
        );
      } catch {
        return null;
      }
    },
  });

  const calQuery = useQuery({
    queryKey: ["calendar", month, activeWorklogProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.calendar.month({
          params: { month },
          query: activeWorklogProjectId ? { projectId: activeWorklogProjectId } : {},
        }),
      ),
  });

  const tasksQuery = useQuery({
    queryKey: ["tasks", "list", activeWorklogProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.tasks.list({
          query: activeWorklogProjectId ? { projectId: activeWorklogProjectId } : {},
        }),
      ),
  });

  const devinSessionsQuery = useQuery({
    queryKey: ["devin", "sessions", activeWorklogProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.devin.listSessions({
          query: activeWorklogProjectId ? { projectId: activeWorklogProjectId } : {},
        }),
      ),
  });

  const devinBotsQuery = useQuery({
    queryKey: ["devin-bots", activeWorklogProjectId ?? "all"],
    queryFn: () =>
      runApi((api) =>
        api.devinBots.list({
          query: activeWorklogProjectId ? { projectId: activeWorklogProjectId } : {},
        }),
      ),
  });

  const botNameById = new Map((devinBotsQuery.data ?? []).map((b) => [b.id, b.name]));

  const allTasks = tasksQuery.data ?? [];
  const linkedTasks = entryQuery.data?.linkedTasks ?? [];
  const linkedTaskIds = linkedTasks.map((lt) => lt.task.id);
  const linkedIdSet = new Set(linkedTaskIds);
  const availableTasks = allTasks.filter((t) => !linkedIdSet.has(t.id));
  const availableAgentSessions = (devinSessionsQuery.data ?? []).filter((s) => {
    if (s.isBotRoot) return false;
    if (s.taskId && linkedIdSet.has(s.taskId)) return false;
    if ((s.linkedWorklogDates ?? []).includes(date)) return false;
    return true;
  });
  const quickTaskChips: TaskChipAttrs[] = allTasks.map((t) => ({
    provider: t.provider === "gtasks" || t.provider === "spotify" ? "mcp" : t.provider,
    externalId: formatShortExternalId(t.externalId),
    title: t.title,
    status: t.status,
    taskId: t.id,
    searchText: `${t.externalId} ${t.metadataJson ?? ""}`,
  }));
  const quickPrEmbeds: PrEmbedAttrs[] = allTasks
    .map(taskToPrEmbedAttrs)
    .filter((pr): pr is PrEmbedAttrs => Boolean(pr));

  const taskSearchTerms = taskSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const searchedTasks =
    taskSearchTerms.length === 0
      ? []
      : allTasks.filter((task) => {
          const shortId = formatShortExternalId(task.externalId);
          const haystack =
            `${task.provider} ${task.externalId} ${shortId} ${task.title} ${task.status} ${task.metadataJson ?? ""}`.toLowerCase();
          return taskSearchTerms.every((term) => haystack.includes(term));
        });

  const matchMutation = useMutation({
    mutationFn: (text: string) =>
      runApi((api) =>
        api.tasks.match({
          payload: {
            text,
            excludeTaskIds: linkedTaskIds,
            projectId: activeWorklogProjectId ?? undefined,
          },
        }),
      ),
  });

  const activeMatches = (matchMutation.data ?? []).filter((c) => !linkedIdSet.has(c.task.id));
  const matchConfidenceByTaskId = new Map(activeMatches.map((c) => [c.task.id, c.confidence]));

  const linkTaskMutation = useMutation({
    mutationFn: async (taskId: string) => {
      if (!entryQuery.data) {
        const parsedHours = Number.parseFloat(hoursStr);
        await runApi((api) =>
          api.worklogs.upsertByDate({
            params: { date },
            payload: {
              projectId: activeWorklogProjectId ?? undefined,
              contentJson: docPayload.contentJson,
              contentMarkdown: docPayload.contentMarkdown,
              contentText: docPayload.contentText,
              hoursLogged: Number.isFinite(parsedHours) ? parsedHours : 0,
              mood,
              leaveDuration,
              leaveKind,
              privateNextNote,
            },
          }),
        );
      }
      return runApi((api) =>
        api.tasks.linkToWorklog({
          params: { date },
          payload: {
            taskId,
            hoursSpent: 1,
            projectId: activeWorklogProjectId ?? undefined,
          },
        }),
      );
    },
    onSuccess: async (linked) => {
      trackEvent("task_linked_to_worklog", {
        source: "worklog",
        provider: linked.task.provider,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["devin-bots"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      ]);
      toast.success(`Linked ${formatShortExternalId(linked.task.externalId)} to ${date}`);
      if (docPayload.contentText.trim()) {
        matchMutation.mutate(docPayload.contentText);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to link task");
    },
  });

  const linkAgentSessionMutation = useMutation({
    mutationFn: async (sessionId: string) => {
      if (!entryQuery.data) {
        const parsedHours = Number.parseFloat(hoursStr);
        await runApi((api) =>
          api.worklogs.upsertByDate({
            params: { date },
            payload: {
              projectId: activeWorklogProjectId ?? undefined,
              contentJson: docPayload.contentJson,
              contentMarkdown: docPayload.contentMarkdown,
              contentText: docPayload.contentText,
              hoursLogged: Number.isFinite(parsedHours) ? parsedHours : 0,
              mood,
              leaveDuration,
              leaveKind,
              privateNextNote,
            },
          }),
        );
      }
      return runApi((api) =>
        api.devin.linkToWorklog({
          params: { id: sessionId },
          payload: {
            date,
            hoursSpent: 1,
            projectId: activeWorklogProjectId ?? undefined,
          },
        }),
      );
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["devin-bots"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      ]);
      toast.success(`Linked AgentBot work to ${date} (included in AI Draft)`);
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to link AgentBot work");
    },
  });

  const unlinkTaskMutation = useMutation({
    mutationFn: ({ taskId, externalId }: { taskId: string; externalId: string }) =>
      runApi((api) =>
        api.tasks.unlinkFromWorklog({
          params: { date, taskId },
          query: activeWorklogProjectId ? { projectId: activeWorklogProjectId } : {},
        }),
      ).then(() => externalId),
    onSuccess: async (externalId) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
        queryClient.invalidateQueries({ queryKey: ["devin-bots"] }),
        queryClient.invalidateQueries({ queryKey: ["agents", "activity"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      ]);
      toast.success(`Unlinked ${externalId} from ${date}`);
      if (docPayload.contentText.trim()) {
        matchMutation.mutate(docPayload.contentText);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to unlink task");
    },
  });

  useEffect(() => {
    if (entryQuery.isLoading) return;
    const targetKey = `${date}:${activeWorklogProjectId ?? "default"}`;
    const targetChanged = lastHydratedTargetRef.current !== targetKey;
    // Do not clobber unsaved edits when linked tasks refetch on the same date + board
    if (!targetChanged && dirtyRef.current) return;

    if (debounceRef.current) clearTimeout(debounceRef.current);
    dirtyRef.current = false;
    lastHydratedTargetRef.current = targetKey;

    const entry = entryQuery.data;
    if (entry) {
      setDocPayload({
        contentJson: entry.contentJson,
        contentMarkdown: entry.contentMarkdown,
        contentText: entry.contentText,
        wordCount: entry.wordCount,
      });
      setHoursStr(String(entry.hoursLogged));
      setMood(entry.mood);
      setLeaveDuration(entry.leaveDuration);
      setLeaveKind(entry.leaveKind);
      setPrivateNextNote(entry.privateNextNote);
      setSaveStatus("saved");
      setHydratedKey(`${targetKey}:${entry.updatedAt}`);
    } else {
      setDocPayload({
        contentJson: "{}",
        contentMarkdown: "",
        contentText: "",
        wordCount: 0,
      });
      setHoursStr("0");
      setMood("good");
      setLeaveDuration("none");
      setLeaveKind("casual");
      setPrivateNextNote("");
      setSaveStatus("idle");
      setHydratedKey(`${targetKey}:empty`);
    }
  }, [date, activeWorklogProjectId, entryQuery.data, entryQuery.isLoading]);

  const saveMutation = useMutation({
    mutationFn: (opts: { notify: boolean }) => {
      const parsedHours = Number.parseFloat(hoursStr);
      const hoursLogged = Number.isFinite(parsedHours) ? Math.max(0, Math.min(24, parsedHours)) : 0;
      return runApi((api) =>
        api.worklogs.upsertByDate({
          params: { date },
          payload: {
            projectId: activeWorklogProjectId ?? undefined,
            contentJson: docPayload.contentJson,
            contentMarkdown: docPayload.contentMarkdown,
            contentText: docPayload.contentText,
            hoursLogged,
            mood,
            leaveDuration,
            leaveKind,
            privateNextNote,
          },
        }),
      ).then((saved) => ({ saved, notify: opts.notify }));
    },
    onMutate: () => {
      setSaveStatus("saving");
    },
    onSuccess: async ({ saved, notify }) => {
      dirtyRef.current = false;
      setSaveStatus("saved");
      trackEvent("worklog_saved", {
        source: "editor",
        hours_logged: saved.hoursLogged,
        mood: saved.mood,
        leave_duration: saved.leaveDuration,
        is_autosave: !notify,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
        queryClient.invalidateQueries({ queryKey: ["calendar"] }),
      ]);
      if (notify) {
        toast.success(
          `Saved ${activeWorklogProject ? `${activeWorklogProject.name} ` : ""}worklog for ${date}`,
        );
      }
    },
    onError: (err) => {
      setSaveStatus("error");
      toast.error(err instanceof Error ? err.message : "Failed to save worklog");
    },
  });

  const saveMutateRef = useRef(saveMutation.mutate);
  saveMutateRef.current = saveMutation.mutate;

  const scheduleAutoSave = useCallback(() => {
    dirtyRef.current = true;
    setSaveStatus("dirty");
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      if (dirtyRef.current) {
        saveMutateRef.current({ notify: false });
      }
    }, 1200);
  }, []);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      if (matchDebounceRef.current) clearTimeout(matchDebounceRef.current);
    };
  }, []);

  const matchMutateRef = useRef(matchMutation.mutate);
  matchMutateRef.current = matchMutation.mutate;

  useEffect(() => {
    const trimmed = docPayload.contentText.trim();
    if (!trimmed || availableTasks.length === 0) return;
    if (matchDebounceRef.current) clearTimeout(matchDebounceRef.current);
    matchDebounceRef.current = setTimeout(() => {
      matchMutateRef.current(trimmed);
    }, 800);
    return () => {
      if (matchDebounceRef.current) clearTimeout(matchDebounceRef.current);
    };
  }, [docPayload.contentText, availableTasks.length]);

  const savedStandupQuery = useQuery({
    queryKey: ["search", "standup", date, activeWorklogProjectId ?? "default"],
    queryFn: () =>
      runApi((api) =>
        api.search.getStandup({
          query: activeWorklogProjectId ? { date, projectId: activeWorklogProjectId } : { date },
        }),
      ),
  });

  const savedStandup = savedStandupQuery.data ?? null;

  const standupMutation = useMutation({
    mutationFn: async (input: string | { targetDate: string; projectId?: string | null }) => {
      const targetDate = typeof input === "string" ? input : input.targetDate;
      const targetProjectId =
        typeof input === "string"
          ? activeWorklogProjectId
          : (input.projectId ?? activeWorklogProjectId);
      if (dirtyRef.current) {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        await saveMutation.mutateAsync({ notify: false });
      }
      return runApi((api) =>
        api.search.draftStandup({
          payload: {
            date: targetDate,
            projectId: targetProjectId ?? undefined,
          },
        }),
      );
    },
    onSuccess: (res, input) => {
      const targetDate = typeof input === "string" ? input : input.targetDate;
      const keyProj =
        res.projectId ??
        (typeof input === "string" ? activeWorklogProjectId : input.projectId) ??
        "default";
      queryClient.setQueryData<StandupDraftResult | null>(
        ["search", "standup", targetDate, keyProj],
        res,
      );
      setStandupOpen(true);
      trackEvent("ai_standup_generated", {
        source: "worklog",
        provider: res.provider,
      });
      toast.success(
        `${res.projectName ? `${res.projectName} standup` : "Standup"} drafted for ${res.targetDate ?? targetDate} via ${res.provider}`,
      );
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not generate standup draft");
    },
  });

  const openBoardForEditing = async (nextProjId: string) => {
    if (dirtyRef.current) {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      await saveMutation.mutateAsync({ notify: false }).catch(() => undefined);
    }
    setStandupOpen(false);
    matchMutation.reset();
    setScope(nextProjId);
  };

  const handleStandupButtonClick = () => {
    if (savedStandup) {
      setStandupOpen((v) => !v);
      return;
    }
    standupMutation.mutate(date);
  };

  const handleSaveNow = () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    saveMutation.mutate({ notify: true });
  };

  const selectDate = (nextDate: string) => {
    setDate(nextDate);
    setShowAllQueue(false);
    setStandupOpen(false);
    matchMutation.reset();
    void navigate({ to: "/worklog", search: { date: nextDate }, replace: true });
  };

  const [yearNum, monthNum] = month.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(yearNum ?? 2026, monthNum ?? 12, 0)).getUTCDate();
  const firstDow = new Date(Date.UTC(yearNum ?? 2026, (monthNum ?? 12) - 1, 1)).getUTCDay();
  const calByDate = new Map((calQuery.data ?? []).map((item) => [item.date, item]));
  const miniDays = Array.from({ length: daysInMonth }, (_, i) => {
    const day = i + 1;
    const iso = `${month}-${String(day).padStart(2, "0")}`;
    return { day, iso, info: calByDate.get(iso) };
  });

  const carryOver = entryQuery.data?.carryOverFromYesterday;

  useWebMcpPageContext("/worklog", "Daily Worklog", {
    date,
    month,
    hoursLogged: Number.parseFloat(hoursStr) || 0,
    mood,
    leaveDuration,
    leaveKind,
    wordCount: docPayload.wordCount,
    saveStatus,
    linkedTaskCount: linkedTasks.length,
    standupOpen,
  });

  useWebMcpTools("page-worklog", [
    {
      name: "trackerdo_worklog_get",
      title: "Read Worklog Entry",
      description:
        "Reads the currently viewed worklog (or a specific YYYY-MM-DD date) including Markdown content, hours, mood, leave status, private next-day note, linked tasks, and matched task suggestions.",
      category: "worklog",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "Optional YYYY-MM-DD date (defaults to currently open date)",
          },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const targetDate =
          typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date.trim())
            ? args.date.trim()
            : date;
        if (targetDate === date) {
          return {
            date,
            contentMarkdown: docPayload.contentMarkdown,
            contentText: docPayload.contentText,
            wordCount: docPayload.wordCount,
            hoursLogged: Number.parseFloat(hoursStr) || 0,
            mood,
            leaveDuration,
            leaveKind,
            privateNextNote,
            carryOverFromYesterday: carryOver ?? null,
            saveStatus,
            linkedTasks: linkedTasks.map((lt) => ({
              id: lt.task.id,
              externalId: lt.task.externalId,
              title: lt.task.title,
              provider: lt.task.provider,
            })),
            suggestedMatches: activeMatches.slice(0, 6).map((m) => ({
              id: m.task.id,
              externalId: m.task.externalId,
              title: m.task.title,
              confidence: m.confidence,
            })),
          };
        }
        try {
          return await runApi((api) =>
            api.worklogs.getByDate({
              params: { date: targetDate },
              query: activeWorklogProjectId ? { projectId: activeWorklogProjectId } : {},
            }),
          );
        } catch {
          return { date: targetDate, exists: false };
        }
      },
    },
    {
      name: "trackerdo_worklog_select_date",
      title: "Select Worklog Date",
      description:
        "Switches the Worklog editor to a specific YYYY-MM-DD date or shifts by deltaDays (e.g. -1 for yesterday, 1 for tomorrow).",
      category: "worklog",
      annotations: { idempotentHint: true },
      inputSchema: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "Exact YYYY-MM-DD date to open",
          },
          deltaDays: {
            type: "integer",
            description: "Relative day offset from the currently open date",
          },
        },
        additionalProperties: false,
      },
      execute: (args) => {
        let nextDate = date;
        if (typeof args.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(args.date.trim())) {
          nextDate = args.date.trim();
        } else if (typeof args.deltaDays === "number") {
          nextDate = shiftDateIso(date, Math.trunc(args.deltaDays));
        }
        selectDate(nextDate);
        return { ok: true, date: nextDate };
      },
    },
    {
      name: "trackerdo_worklog_update",
      title: "Update & Save Worklog",
      description:
        "Replaces or appends Markdown content in the active Worklog editor, optionally updates hoursLogged, mood, leaveDuration, leaveKind, and privateNextNote, and saves immediately.",
      category: "worklog",
      inputSchema: {
        type: "object",
        properties: {
          contentMarkdown: {
            type: "string",
            description: "Full Markdown content to replace the worklog body",
          },
          appendMarkdown: {
            type: "string",
            description: "Markdown lines to append to the existing worklog body",
          },
          hoursLogged: {
            type: "number",
            minimum: 0,
            maximum: 24,
          },
          mood: {
            type: "string",
            enum: ["energized", "good", "steady", "tired", "blocked"],
          },
          leaveDuration: {
            type: "string",
            enum: ["none", "half", "full"],
          },
          leaveKind: {
            type: "string",
            enum: ["casual", "sick", "comp"],
          },
          privateNextNote: {
            type: "string",
            description: "Private note to carry over to tomorrow",
          },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        if (debounceRef.current) clearTimeout(debounceRef.current);
        let nextMd = docPayload.contentMarkdown;
        if (typeof args.contentMarkdown === "string") {
          nextMd = args.contentMarkdown;
        } else if (typeof args.appendMarkdown === "string" && args.appendMarkdown.trim()) {
          nextMd = nextMd.trim()
            ? `${nextMd.trim()}\n${args.appendMarkdown.trim()}`
            : args.appendMarkdown.trim();
        }
        const nextJson =
          nextMd !== docPayload.contentMarkdown
            ? markdownToTipTapJson(nextMd)
            : docPayload.contentJson;
        const nextText =
          nextMd !== docPayload.contentMarkdown
            ? markdownToPlainText(nextMd)
            : docPayload.contentText;
        const nextWordCount = nextText.trim() ? nextText.trim().split(/\s+/).length : 0;

        const nextHours =
          typeof args.hoursLogged === "number"
            ? Math.max(0, Math.min(24, args.hoursLogged))
            : Number.parseFloat(hoursStr) || 0;
        const nextMood =
          args.mood === "energized" ||
          args.mood === "good" ||
          args.mood === "steady" ||
          args.mood === "tired" ||
          args.mood === "blocked"
            ? (args.mood as Mood)
            : mood;
        const nextLeaveDuration =
          args.leaveDuration === "none" ||
          args.leaveDuration === "half" ||
          args.leaveDuration === "full"
            ? (args.leaveDuration as LeaveDuration)
            : leaveDuration;
        const nextLeaveKind =
          args.leaveKind === "casual" || args.leaveKind === "sick" || args.leaveKind === "comp"
            ? (args.leaveKind as LeaveKind)
            : leaveKind;
        const nextPrivate =
          typeof args.privateNextNote === "string" ? args.privateNextNote : privateNextNote;

        const saved = await runApi((api) =>
          api.worklogs.upsertByDate({
            params: { date },
            payload: {
              projectId: activeWorklogProjectId ?? undefined,
              contentJson: nextJson,
              contentMarkdown: nextMd,
              contentText: nextText,
              hoursLogged: nextHours,
              mood: nextMood,
              leaveDuration: nextLeaveDuration,
              leaveKind: nextLeaveKind,
              privateNextNote: nextPrivate,
            },
          }),
        );

        dirtyRef.current = false;
        setDocPayload({
          contentJson: saved.contentJson,
          contentMarkdown: saved.contentMarkdown,
          contentText: saved.contentText,
          wordCount: nextWordCount,
        });
        setHoursStr(String(saved.hoursLogged));
        setMood(saved.mood);
        setLeaveDuration(saved.leaveDuration);
        setLeaveKind(saved.leaveKind);
        setPrivateNextNote(saved.privateNextNote);
        setSaveStatus("saved");
        setHydratedKey(`${date}:${saved.updatedAt}:${Date.now()}`);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["worklogs"] }),
          queryClient.invalidateQueries({ queryKey: ["calendar", month] }),
        ]);
        toast.success(`Saved worklog for ${date}`);
        return {
          ok: true,
          date: saved.date,
          hoursLogged: saved.hoursLogged,
          mood: saved.mood,
          wordCount: saved.wordCount,
        };
      },
    },
    {
      name: "trackerdo_worklog_link_task",
      title: "Link or Unlink Worklog Task",
      description:
        "Links or unlinks a task (by taskId or externalId) with the currently open worklog date.",
      category: "worklog",
      inputSchema: {
        type: "object",
        properties: {
          taskId: {
            type: "string",
            description: "Task ID or externalId",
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
        const found = allTasks.find(
          (t) =>
            t.id.toLowerCase() === needle ||
            t.externalId.toLowerCase() === needle ||
            formatShortExternalId(t.externalId).toLowerCase() === needle,
        );
        if (!found) {
          throw new Error(`Task "${String(args.taskId)}" not found.`);
        }
        if (args.action === "unlink") {
          await unlinkTaskMutation.mutateAsync({ taskId: found.id, externalId: found.externalId });
          return { ok: true, date, unlinked: found.externalId };
        }
        await linkTaskMutation.mutateAsync(found.id);
        return { ok: true, date, linked: found.externalId };
      },
    },
    {
      name: "trackerdo_worklog_draft_standup",
      title: "Draft Worklog Standup",
      description:
        "Generates or displays the AI Standup Draft for the currently viewed worklog date, or saves edited standup text.",
      category: "worklog",
      inputSchema: {
        type: "object",
        properties: {
          regenerate: {
            type: "boolean",
            description: "Force generating a new standup draft",
          },
          saveText: {
            type: "string",
            description: "Optional edited standup text to save for this date",
          },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const saveText = typeof args.saveText === "string" ? args.saveText.trim() : "";
        if (saveText) {
          const updated = await runApi((api) =>
            api.search.saveStandup({
              payload: {
                date,
                standup: saveText,
                projectId: activeWorklogProjectId ?? undefined,
              },
            }),
          );
          queryClient.setQueryData(
            ["search", "standup", date, activeWorklogProjectId ?? "default"],
            updated,
          );
          setStandupOpen(true);
          toast.success("Standup draft saved");
          return updated;
        }
        if (savedStandup && !args.regenerate) {
          setStandupOpen(true);
          return savedStandup;
        }
        return await standupMutation.mutateAsync(date);
      },
    },
    {
      name: "trackerdo_worklog_send_standup_to_slack",
      title: "Send Standup to Slack",
      description:
        "Posts the current worklog date's standup draft to a Slack channel or DM (requires user confirmation).",
      category: "worklog",
      annotations: { consequentialHint: true },
      confirmMessage: (args) =>
        `Send the ${date} standup draft to Slack${args.target ? ` (${String(args.target)})` : ""}?`,
      inputSchema: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: "Optional Slack channel name/ID or 'me' for DM",
          },
          message: {
            type: "string",
            description: "Optional custom standup text (defaults to current saved draft)",
          },
        },
        additionalProperties: false,
      },
      execute: async (args) => {
        const message =
          typeof args.message === "string" && args.message.trim()
            ? args.message.trim()
            : savedStandup?.slackText?.trim() || savedStandup?.standup?.trim() || "";
        if (!message) {
          throw new Error(
            "No standup draft available yet. Call trackerdo_worklog_draft_standup first.",
          );
        }
        const target = typeof args.target === "string" ? args.target.trim() : "";
        const res = await runApi((api) =>
          api.agents.sendSlackReminder({
            payload: {
              target: target || undefined,
              message,
              sendAsDm: target.toLowerCase() === "me" ? true : undefined,
              contextLabel: "standup",
            },
          }),
        );
        await queryClient.invalidateQueries({ queryKey: ["notifications"] });
        toast.success(`Standup sent to Slack (${res.resolvedTarget})`);
        return res;
      },
    },
  ]);

  const dayLogsByProject = new Map(
    (dayAllLogsQuery.data ?? []).map((entry) => [entry.projectId ?? "", entry]),
  );
  const combinedDayHours = (dayAllLogsQuery.data ?? []).reduce(
    (sum, item) => sum + item.hoursLogged,
    0,
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div
            title={date}
            className="inline-flex items-center gap-2 rounded-full border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-3 py-1 text-xs font-semibold text-[var(--text-primary)] tabular-nums"
          >
            {formatHumanDate(date)}
          </div>
          {isDigestView ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)] tabular-nums">
              <Layers
                className="size-3.5 shrink-0 text-[var(--accent-brand)]"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>All Boards · {Math.round(combinedDayHours * 10) / 10}h</span>
            </span>
          ) : activeWorklogProject ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-2.5 py-1 text-xs font-semibold text-[var(--text-primary)]">
              <span
                className="size-2 rounded-full shrink-0"
                style={{ backgroundColor: activeWorklogProject.color }}
                aria-hidden="true"
              />
              <span>{activeWorklogProject.name}</span>
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isDigestView && (
            <MarbleButton
              variant={standupOpen && savedStandup ? "blue" : "outline"}
              size="sm"
              loading={standupMutation.isPending}
              onClick={handleStandupButtonClick}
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
                      : activeWorklogProject
                        ? `View Draft · ${activeWorklogProject.name}`
                        : date === activeToday
                          ? "View Standup Draft"
                          : `View Draft (${date})`
                    : activeWorklogProject
                      ? `AI Draft · ${activeWorklogProject.name}`
                      : date === activeToday
                        ? "AI Standup Draft"
                        : `AI Draft (${date})`}
              </span>
              {savedStandup && !standupOpen && !standupMutation.isPending && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-emerald-500 shrink-0"
                />
              )}
            </MarbleButton>
          )}
          <MarbleButton
            variant="outline"
            size="sm"
            aria-label="Previous day"
            onClick={() => selectDate(shiftDateIso(date, -1))}
          >
            <ChevronLeft className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </MarbleButton>
          <MarbleButton variant="outline" size="sm" onClick={() => selectDate(activeToday)}>
            Today
          </MarbleButton>
          <MarbleButton
            variant="outline"
            size="sm"
            aria-label="Next day"
            onClick={() => selectDate(shiftDateIso(date, 1))}
          >
            <ChevronRight className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </MarbleButton>
        </div>
      </div>

      {standupOpen && savedStandup && !isDigestView && (
        <StandupDraftPanel
          draft={savedStandup}
          targetDate={date}
          projectId={activeWorklogProjectId}
          isRegenerating={standupMutation.isPending}
          onRegenerate={() => standupMutation.mutate(date)}
          onClose={() => setStandupOpen(false)}
        />
      )}

      {isDigestView ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-card)] px-4 py-3">
            <div className="space-y-0.5">
              <div className="text-sm font-bold text-[var(--text-primary)]">
                All Boards Worklog Digest · {date}
              </div>
              <p className="text-xs text-[var(--text-muted)]">
                Read-only view across every board. Pick any board below to edit or draft an isolated
                AI standup without mixing projects.
              </p>
            </div>
            <StatusPill tone="violet">{Math.round(combinedDayHours * 10) / 10}h total</StatusPill>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {projects.map((proj) => {
              const entry = dayLogsByProject.get(proj.id);
              return (
                <MarbleCard key={proj.id} variant="white" padding="md" className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="size-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: proj.color }}
                        aria-hidden="true"
                      />
                      <span className="text-sm font-bold text-[var(--text-primary)] truncate">
                        {proj.name}
                      </span>
                      <StatusPill tone={entry && entry.hoursLogged > 0 ? "mint" : "neutral"}>
                        {entry?.hoursLogged ?? 0}h
                      </StatusPill>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <MarbleButton
                        variant="outline"
                        size="sm"
                        onClick={() => void openBoardForEditing(proj.id)}
                      >
                        Edit Log
                      </MarbleButton>
                      <MarbleButton
                        variant="primary"
                        size="sm"
                        onClick={() => {
                          setScope(proj.id);
                          setStandupOpen(true);
                          standupMutation.mutate({ targetDate: date, projectId: proj.id });
                        }}
                      >
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        Draft
                      </MarbleButton>
                    </div>
                  </div>
                  <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3 text-xs text-[var(--text-body)] whitespace-pre-line leading-relaxed min-h-[72px]">
                    {entry?.contentText?.trim() || (
                      <span className="text-[var(--text-muted)]">
                        No worklog written for {proj.name} on {date}.
                      </span>
                    )}
                  </div>
                  {entry && entry.linkedTasks.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {entry.linkedTasks.map(({ task }) => (
                        <StatusPill key={task.id} tone="blue">
                          {formatShortExternalId(task.externalId)} · {task.title.slice(0, 32)}
                        </StatusPill>
                      ))}
                    </div>
                  )}
                </MarbleCard>
              );
            })}
          </div>
        </div>
      ) : (
        <>
          {carryOver && (
            <div className="rounded-[12px] border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-4 py-3">
              <div className="flex items-center gap-1.5">
                <CornerDownRight
                  className="h-3.5 w-3.5 text-[var(--accent-brand)] rtl:-scale-x-100"
                  aria-hidden="true"
                />
                <span className="mono-label text-[var(--accent-brand-text)]">
                  CARRIED OVER FROM PREVIOUS DAY
                </span>
              </div>
              <p className="text-sm text-[var(--text-body)] mt-1">{carryOver}</p>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_370px] 2xl:grid-cols-[minmax(0,1fr)_400px] gap-6 items-start">
            <div className="min-w-0 space-y-5">
              <SlackWorklogEditor
                entryKey={hydratedKey || date}
                initialJson={docPayload.contentJson}
                initialText={docPayload.contentText}
                saveStatus={saveStatus}
                quickTasks={quickTaskChips}
                linkedTaskIds={linkedTaskIds}
                onInsertTask={(task) => {
                  if (task.taskId && !linkedIdSet.has(task.taskId)) {
                    linkTaskMutation.mutate(task.taskId);
                  }
                }}
                quickPrs={quickPrEmbeds}
                onInsertPr={(pr) => {
                  if (pr.taskId && !linkedIdSet.has(pr.taskId)) {
                    linkTaskMutation.mutate(pr.taskId);
                  }
                }}
                onChange={(next) => {
                  setDocPayload(next);
                  scheduleAutoSave();
                }}
                onSaveNow={handleSaveNow}
              />
              <p className="px-1 -mt-2 text-[11px] text-[var(--text-muted)]">
                Tip: Type{" "}
                <kbd className="font-mono font-semibold text-[var(--text-secondary)]">/</kbd> for
                checklists &amp; code blocks, or{" "}
                <kbd className="font-mono font-semibold text-[var(--text-secondary)]">@</kbd> to
                insert a task or PR chip.
              </p>

              <MarbleCard variant="white" padding="md" className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Link2
                      className="h-4 w-4 text-[var(--accent-brand)]"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <span className="text-sm font-bold text-[var(--text-primary)]">
                      {activeMatches.length > 0
                        ? `${activeMatches.length} matching external ${
                            activeMatches.length === 1 ? "task" : "tasks"
                          } detected`
                        : "External Tasks & Auto-Match"}
                    </span>
                    {allTasks.length > 0 && (
                      <StatusPill tone="neutral">{allTasks.length} synced</StatusPill>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <MarbleButton
                      variant={docPayload.contentText.trim() ? "outline" : "ghost"}
                      size="sm"
                      title="Scans today's notes for matching tasks and PRs"
                      loading={matchMutation.isPending}
                      disabled={!docPayload.contentText.trim()}
                      onClick={() => matchMutation.mutate(docPayload.contentText)}
                    >
                      {matchMutation.isPending ? "Matching…" : "Auto-match"}
                    </MarbleButton>
                    <MarbleButton
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowMatches((prev) => !prev)}
                    >
                      {showMatches ? "Hide" : "Show"}
                    </MarbleButton>
                    <button
                      type="button"
                      onClick={() => void navigate({ to: "/tasks" })}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                    >
                      <span>Tasks</span>
                      <ArrowRight
                        className="h-3 w-3 rtl:-scale-x-100"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>

                {linkedTasks.length > 0 && (
                  <div className="space-y-2">
                    <div className="mono-label">
                      LINKED TO {date} ({linkedTasks.length})
                    </div>
                    <div className="space-y-2">
                      {linkedTasks.map(({ task }) => {
                        const pill = providerPill(task);
                        return (
                          <div
                            key={task.id}
                            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-[10px] border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-[var(--text-primary)]"
                          >
                            <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 sm:gap-2 min-w-0">
                              <TaskSourceLogoTile task={task} size="xs" />
                              <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
                              <span className="truncate">{task.title}</span>
                            </div>
                            <MarbleButton
                              variant="danger"
                              size="sm"
                              loading={
                                unlinkTaskMutation.isPending &&
                                unlinkTaskMutation.variables?.taskId === task.id
                              }
                              disabled={unlinkTaskMutation.isPending}
                              aria-label={`Unlink ${task.externalId} from ${date}`}
                              onClick={() =>
                                unlinkTaskMutation.mutate({
                                  taskId: task.id,
                                  externalId: task.externalId,
                                })
                              }
                              className="self-start sm:self-auto shrink-0"
                            >
                              <Unlink className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                              Unlink
                            </MarbleButton>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {showMatches && (
                  <div className="space-y-3">
                    {allTasks.length > 0 && (
                      <div className="relative">
                        <Search
                          className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                          strokeWidth={1.5}
                          aria-hidden="true"
                        />
                        <Input
                          type="text"
                          aria-label={`Search synced tasks to link to ${date}`}
                          value={taskSearch}
                          onValueChange={setTaskSearch}
                          placeholder={`Search ${allTasks.length} synced tasks by title, ID, or source to link to ${date}…`}
                          className="h-10 sm:h-9 w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] pl-8 pr-9 text-base sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent-brand)] focus:bg-[var(--surface-card)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brand)]/20"
                        />
                        {taskSearch && (
                          <button
                            type="button"
                            aria-label="Clear task search"
                            onClick={() => setTaskSearch("")}
                            className="absolute right-1.5 top-1/2 inline-flex size-7 sm:size-6 -translate-y-1/2 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    )}

                    {taskSearchTerms.length > 0 ? (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="mono-label tabular-nums">
                            MATCHING TASKS ({searchedTasks.length} OF {allTasks.length})
                          </span>
                          <button
                            type="button"
                            onClick={() => setTaskSearch("")}
                            className="text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                          >
                            Clear
                          </button>
                        </div>

                        {searchedTasks.length > 0 ? (
                          <div className="max-h-72 overflow-y-auto overscroll-contain space-y-2 pr-0.5">
                            {searchedTasks.map((task) => {
                              const pill = providerPill(task);
                              const isLinked = linkedIdSet.has(task.id);
                              const confidence = matchConfidenceByTaskId.get(task.id);
                              return (
                                <div
                                  key={task.id}
                                  className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[10px] border px-3.5 py-2.5 ${
                                    isLinked
                                      ? "border-emerald-500/35 bg-emerald-500/10"
                                      : "border-[var(--border-default)] bg-[var(--surface-subtle)]"
                                  }`}
                                >
                                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 sm:gap-2.5 min-w-0">
                                    <TaskSourceLogoTile task={task} size="xs" />
                                    <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
                                    <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                                      {task.title}
                                    </span>
                                    {typeof confidence === "number" && (
                                      <span className="mono-label shrink-0 tabular-nums">
                                        {Math.round(confidence * 100)}% MATCH
                                      </span>
                                    )}
                                  </div>
                                  {isLinked ? (
                                    <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                                      <StatusPill tone="mint">
                                        <Check
                                          className="h-3 w-3"
                                          strokeWidth={2}
                                          aria-hidden="true"
                                        />
                                        Linked
                                      </StatusPill>
                                      <MarbleButton
                                        variant="danger"
                                        size="sm"
                                        loading={
                                          unlinkTaskMutation.isPending &&
                                          unlinkTaskMutation.variables?.taskId === task.id
                                        }
                                        disabled={unlinkTaskMutation.isPending}
                                        aria-label={`Unlink ${task.externalId} from ${date}`}
                                        onClick={() =>
                                          unlinkTaskMutation.mutate({
                                            taskId: task.id,
                                            externalId: task.externalId,
                                          })
                                        }
                                      >
                                        <Unlink
                                          className="h-3.5 w-3.5"
                                          strokeWidth={2}
                                          aria-hidden="true"
                                        />
                                        Unlink
                                      </MarbleButton>
                                    </div>
                                  ) : (
                                    <MarbleButton
                                      variant={typeof confidence === "number" ? "blue" : "outline"}
                                      size="sm"
                                      loading={
                                        linkTaskMutation.isPending &&
                                        linkTaskMutation.variables === task.id
                                      }
                                      disabled={linkTaskMutation.isPending}
                                      onClick={() => linkTaskMutation.mutate(task.id)}
                                      className="self-start sm:self-auto shrink-0"
                                    >
                                      <Link2
                                        className="h-3.5 w-3.5"
                                        strokeWidth={2}
                                        aria-hidden="true"
                                      />
                                      Link
                                    </MarbleButton>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3.5 py-3">
                            <p className="text-xs text-[var(--text-secondary)]">
                              No synced tasks match{" "}
                              <span className="font-semibold text-[var(--text-primary)]">
                                “{taskSearch.trim()}”
                              </span>
                              .
                            </p>
                            <MarbleButton
                              variant="outline"
                              size="sm"
                              onClick={() => setTaskSearch("")}
                              className="self-start sm:self-auto shrink-0"
                            >
                              Clear search
                            </MarbleButton>
                          </div>
                        )}
                      </div>
                    ) : activeMatches.length > 0 ? (
                      <div className="space-y-2.5">
                        <div className="space-y-2">
                          {activeMatches.map((candidate) => {
                            const pill = providerPill(candidate.task);
                            return (
                              <div
                                key={candidate.task.id}
                                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3.5 py-2.5"
                              >
                                <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                                  <TaskSourceLogoTile task={candidate.task} size="xs" />
                                  <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
                                  <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                    {candidate.task.title}
                                  </span>
                                  <span className="mono-label tabular-nums">
                                    {Math.round(candidate.confidence * 100)}% MATCH
                                  </span>
                                </div>
                                <MarbleButton
                                  variant="blue"
                                  size="sm"
                                  loading={
                                    linkTaskMutation.isPending &&
                                    linkTaskMutation.variables === candidate.task.id
                                  }
                                  disabled={linkTaskMutation.isPending}
                                  onClick={() => linkTaskMutation.mutate(candidate.task.id)}
                                  className="self-start sm:self-auto shrink-0"
                                >
                                  <Link2
                                    className="h-3.5 w-3.5"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                  Link
                                </MarbleButton>
                              </div>
                            );
                          })}
                        </div>

                        {availableTasks.length > activeMatches.length && (
                          <div className="space-y-2 pt-1 border-t border-[var(--border-subtle)]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="mono-label tabular-nums">
                                OTHER SYNCED TASKS ({availableTasks.length - activeMatches.length})
                              </span>
                              <button
                                type="button"
                                onClick={() => setShowAllQueue((prev) => !prev)}
                                className="text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                              >
                                {showAllQueue ? "Hide list" : "Browse all"}
                              </button>
                            </div>
                            {showAllQueue && (
                              <div className="max-h-64 overflow-y-auto overscroll-contain space-y-2 pr-0.5">
                                {availableTasks
                                  .filter((task) => !matchConfidenceByTaskId.has(task.id))
                                  .map((task) => {
                                    const pill = providerPill(task);
                                    return (
                                      <div
                                        key={task.id}
                                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3.5 py-2.5"
                                      >
                                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 sm:gap-2.5 min-w-0">
                                          <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
                                          <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                                            {task.title}
                                          </span>
                                        </div>
                                        <MarbleButton
                                          variant="outline"
                                          size="sm"
                                          loading={
                                            linkTaskMutation.isPending &&
                                            linkTaskMutation.variables === task.id
                                          }
                                          disabled={linkTaskMutation.isPending}
                                          onClick={() => linkTaskMutation.mutate(task.id)}
                                          className="self-start sm:self-auto shrink-0"
                                        >
                                          <Link2
                                            className="h-3.5 w-3.5"
                                            strokeWidth={2}
                                            aria-hidden="true"
                                          />
                                          Link
                                        </MarbleButton>
                                      </div>
                                    );
                                  })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    ) : availableTasks.length > 0 ? (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="mono-label tabular-nums">
                            READY TO LINK FROM YOUR TASK QUEUE ({availableTasks.length})
                          </span>
                          {availableTasks.length > 4 && (
                            <button
                              type="button"
                              onClick={() => setShowAllQueue((prev) => !prev)}
                              className="text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                            >
                              {showAllQueue ? "Show fewer" : `Show all ${availableTasks.length}`}
                            </button>
                          )}
                        </div>
                        <div
                          className={
                            showAllQueue
                              ? "max-h-72 overflow-y-auto overscroll-contain space-y-2 pr-0.5"
                              : "space-y-2"
                          }
                        >
                          {(showAllQueue ? availableTasks : availableTasks.slice(0, 4)).map(
                            (task) => {
                              const pill = providerPill(task);
                              return (
                                <div
                                  key={task.id}
                                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3.5 py-2.5"
                                >
                                  <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 sm:gap-2.5 min-w-0">
                                    <StatusPill tone={pill.tone}>{pill.label}</StatusPill>
                                    <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                                      {task.title}
                                    </span>
                                  </div>
                                  <MarbleButton
                                    variant="outline"
                                    size="sm"
                                    loading={
                                      linkTaskMutation.isPending &&
                                      linkTaskMutation.variables === task.id
                                    }
                                    disabled={linkTaskMutation.isPending}
                                    onClick={() => linkTaskMutation.mutate(task.id)}
                                    className="self-start sm:self-auto shrink-0"
                                  >
                                    <Link2
                                      className="h-3.5 w-3.5"
                                      strokeWidth={2}
                                      aria-hidden="true"
                                    />
                                    Link
                                  </MarbleButton>
                                </div>
                              );
                            },
                          )}
                        </div>
                      </div>
                    ) : allTasks.length > 0 ? (
                      <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                        All {allTasks.length} synced tasks are already linked to {date}.
                      </div>
                    ) : (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--surface-subtle)] px-3.5 py-3">
                        <p className="text-xs text-[var(--text-secondary)]">
                          Connect Jira, GitHub, Google Tasks, or a custom MCP server to auto-detect
                          and link tickets directly as you write.
                        </p>
                        <MarbleButton
                          variant="outline"
                          size="sm"
                          onClick={() => void navigate({ to: "/integrations" })}
                          className="shrink-0"
                        >
                          <Plug className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                          Connect sources
                        </MarbleButton>
                      </div>
                    )}
                    {availableAgentSessions.length > 0 && (
                      <div className="space-y-2 pt-2.5 border-t border-[var(--border-subtle)]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 mono-label tabular-nums">
                            <Bot
                              className="h-3.5 w-3.5 text-[var(--accent-brand)]"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            AGENTBOT &amp; DEVIN WORK ({availableAgentSessions.length})
                          </span>
                          <span className="text-[11px] text-[var(--text-muted)]">
                            Link so AI Draft summarizes it
                          </span>
                        </div>
                        <div className="space-y-2">
                          {availableAgentSessions.slice(0, 5).map((sess) => {
                            const botLabel = sess.botId ? botNameById.get(sess.botId) : null;
                            const prCount = sess.pullRequests.length;
                            return (
                              <div
                                key={sess.id}
                                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3.5 py-2.5"
                              >
                                <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 sm:gap-2 min-w-0">
                                  <StatusPill tone={botLabel ? "violet" : "mint"}>
                                    {botLabel ? (
                                      <Bot className="h-3 w-3" aria-hidden="true" />
                                    ) : (
                                      <Cpu className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    {botLabel ?? "Devin"}
                                  </StatusPill>
                                  <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                                    {sess.title}
                                  </span>
                                  {prCount > 0 && (
                                    <span className="shrink-0 rounded-full bg-[var(--surface-card)] border border-[var(--border-default)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-secondary)]">
                                      {prCount} PR{prCount === 1 ? "" : "s"}
                                    </span>
                                  )}
                                </div>
                                <MarbleButton
                                  variant="outline"
                                  size="sm"
                                  loading={
                                    linkAgentSessionMutation.isPending &&
                                    linkAgentSessionMutation.variables === sess.id
                                  }
                                  disabled={linkAgentSessionMutation.isPending}
                                  onClick={() => linkAgentSessionMutation.mutate(sess.id)}
                                  className="self-start sm:self-auto shrink-0"
                                >
                                  <Link2
                                    className="h-3.5 w-3.5"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                  Link
                                </MarbleButton>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </MarbleCard>

              <MarbleCard variant="white" padding="md" className="space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    <Lock className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
                    <span className="mono-label">PRIVATE NOTE FOR TOMORROW</span>
                  </div>
                  <StatusPill tone="neutral">PRIVATE · EXCLUDED FROM STANDUP</StatusPill>
                </div>
                <CompactRichNoteEditor
                  entryKey={`tomorrow:${hydratedKey || date}`}
                  initialMarkdown={privateNextNote}
                  placeholder="First thing tomorrow: merge PR, verify staging metrics, reply to design…"
                  ariaLabel="Private note for tomorrow morning"
                  onChange={(md) => {
                    setPrivateNextNote(md);
                    scheduleAutoSave();
                  }}
                />
              </MarbleCard>
            </div>

            <div className="space-y-4">
              <MarbleCard variant="white" padding="md" className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="mono-label">MINI CALENDAR · {month}</span>
                  <MarbleButton
                    variant="ghost"
                    size="sm"
                    onClick={() => void navigate({ to: "/calendar" })}
                  >
                    Full view
                  </MarbleButton>
                </div>

                <div className="grid grid-cols-7 gap-1 text-center">
                  {[
                    { id: "sun", label: "S" },
                    { id: "mon", label: "M" },
                    { id: "tue", label: "T" },
                    { id: "wed", label: "W" },
                    { id: "thu", label: "T" },
                    { id: "fri", label: "F" },
                    { id: "sat", label: "S" },
                  ].map((d) => (
                    <div key={d.id} className="mono-label py-0.5">
                      {d.label}
                    </div>
                  ))}
                  {Array.from({ length: firstDow }, (_, idx) => `pad-${month}-${idx}`).map(
                    (padId) => (
                      <div key={padId} className="h-8" />
                    ),
                  )}
                  {miniDays.map(({ day, iso, info }) => {
                    const selected = iso === date;
                    const hasEntry = Boolean(info?.hasEntry);
                    const hasLeave = Boolean(info && info.leaveDuration !== "none");
                    return (
                      <Button
                        key={iso}
                        aria-label={`Open worklog for ${iso}`}
                        onClick={() => selectDate(iso)}
                        className={`relative h-9 sm:h-8 rounded-[7px] text-xs font-semibold tabular-nums flex flex-col items-center justify-center cursor-pointer transition-colors ${
                          selected
                            ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                            : hasLeave
                              ? "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                              : hasEntry
                                ? "bg-emerald-500/15 text-[var(--text-primary)] hover:bg-emerald-500/25"
                                : "text-[var(--text-body)] hover:bg-[var(--surface-hover)]"
                        }`}
                      >
                        <span>{day}</span>
                        {hasEntry && (
                          <span
                            aria-hidden="true"
                            className={`h-1 w-1 rounded-full ${
                              selected ? "bg-emerald-400" : "bg-emerald-500"
                            }`}
                          />
                        )}
                      </Button>
                    );
                  })}
                </div>
              </MarbleCard>

              <MarbleCard variant="white" padding="md" className="space-y-4">
                <div className="mono-label">DAILY CHECK-IN</div>

                <Field name="hours-logged" className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel className="text-xs font-bold text-[var(--text-primary)]">
                      Hours worked
                    </FieldLabel>
                    <div className="flex items-center gap-1">
                      {[4, 6, 8, 10].map((h) => (
                        <button
                          key={h}
                          type="button"
                          onClick={() => {
                            setHoursStr(String(h));
                            scheduleAutoSave();
                          }}
                          className={`min-h-[30px] sm:min-h-[26px] rounded-[6px] border px-2 text-[11px] font-semibold tabular-nums transition-colors cursor-pointer ${
                            Number.parseFloat(hoursStr) === h
                              ? "border-[var(--accent-brand)] bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                              : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                          }`}
                        >
                          {h}h
                        </button>
                      ))}
                    </div>
                  </div>
                  <Input
                    type="number"
                    step="0.5"
                    min="0"
                    max="24"
                    value={hoursStr}
                    onValueChange={(val) => {
                      setHoursStr(val);
                      scheduleAutoSave();
                    }}
                    className={FIELD_INPUT}
                  />
                </Field>

                <div className="space-y-2">
                  <div className="text-xs font-bold text-[var(--text-primary)]">Daily mood</div>
                  <div className="flex flex-wrap gap-1.5">
                    {MOODS.map((item) => (
                      <MarbleButton
                        key={item.value}
                        variant={mood === item.value ? "primary" : "outline"}
                        size="sm"
                        onClick={() => {
                          setMood(item.value);
                          scheduleAutoSave();
                        }}
                      >
                        {item.label}
                      </MarbleButton>
                    ))}
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
                  <div className="text-xs font-bold text-[var(--text-primary)]">Leave status</div>
                  <div className="flex flex-wrap gap-1.5">
                    {LEAVE_DURATIONS.map((item) => (
                      <MarbleButton
                        key={item.value}
                        variant={leaveDuration === item.value ? "primary" : "outline"}
                        size="sm"
                        onClick={() => {
                          setLeaveDuration(item.value);
                          scheduleAutoSave();
                        }}
                      >
                        {item.label}
                      </MarbleButton>
                    ))}
                  </div>

                  {leaveDuration !== "none" && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {LEAVE_KINDS.map((kind) => (
                        <MarbleButton
                          key={kind.value}
                          variant={leaveKind === kind.value ? "blue" : "outline"}
                          size="sm"
                          onClick={() => {
                            setLeaveKind(kind.value);
                            scheduleAutoSave();
                          }}
                        >
                          {kind.label}
                        </MarbleButton>
                      ))}
                    </div>
                  )}
                </div>
              </MarbleCard>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
