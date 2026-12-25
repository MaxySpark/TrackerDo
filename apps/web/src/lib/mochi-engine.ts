import type {
  ExternalTask,
  IntegrationConnection,
  WorklogEntry,
  WorklogStats,
} from "@trackerdo/api-contract";
import type { MochiExpression } from "../components/mochi/MochiCatSvg.js";

export type MochiTipCategory = "priority" | "work" | "stress" | "wellness" | "fun";

export type MochiTipAction =
  | { label: string; kind: "navigate-task"; taskId: string }
  | { label: string; kind: "navigate-route"; to: string; date?: string }
  | { label: string; kind: "log-water" }
  | { label: string; kind: "complete-break" }
  | { label: string; kind: "open-breathe" };

export interface MochiTip {
  id: string;
  category: MochiTipCategory;
  badge: string;
  expression: MochiExpression;
  message: string;
  priorityScore: number;
  action?: MochiTipAction;
}

export type MochiPositionMode = "floor" | "pinned";

export interface MochiPosition {
  mode: MochiPositionMode;
  xRatio: number;
  yRatio: number;
}

export interface MochiPrefs {
  enabled: boolean;
  roaming: boolean;
  cadence: "active" | "quiet";
  waterIntervalMin: number;
  breakIntervalMin: number;
  position: MochiPosition;
  festiveHat?: boolean;
}

export interface MochiDailyWellness {
  date: string;
  waterCups: number;
  breaksTaken: number;
  lastWaterAt: number;
  lastBreakAt: number;
  lastStressCheckAt: number;
  sessionActiveMin: number;
  recentTipIds: string[];
}

export interface MochiContext {
  today: string;
  nowMs: number;
  userName: string;
  stats: WorklogStats | undefined;
  tasks: readonly ExternalTask[];
  integrations: readonly IntegrationConnection[];
  unreadNotifications: number;
  todayLog: WorklogEntry | null | undefined;
  todayHours: number;
  todayLogged: boolean;
  prefs: MochiPrefs;
  wellness: MochiDailyWellness;
}

const PREFS_KEY = "trackerdo-mochi-prefs-v1";
const WELLNESS_KEY = "trackerdo-mochi-wellness-v1";

export const DEFAULT_MOCHI_POSITION: MochiPosition = {
  mode: "floor",
  xRatio: 0.9,
  yRatio: 1,
};

export const MOCHI_POSITION_PRESETS: Array<{
  id: "floor" | "bottom-left" | "bottom-right" | "top-right";
  label: string;
  position: MochiPosition;
  roaming?: boolean;
}> = [
  {
    id: "floor",
    label: "Floor walk",
    position: { mode: "floor", xRatio: 0.85, yRatio: 1 },
    roaming: true,
  },
  {
    id: "bottom-left",
    label: "Bottom left",
    position: { mode: "pinned", xRatio: 0.02, yRatio: 1 },
  },
  {
    id: "bottom-right",
    label: "Bottom right",
    position: { mode: "pinned", xRatio: 0.98, yRatio: 1 },
  },
  { id: "top-right", label: "Top right", position: { mode: "pinned", xRatio: 0.98, yRatio: 0.03 } },
];

export const DEFAULT_MOCHI_PREFS: MochiPrefs = {
  enabled: true,
  roaming: true,
  cadence: "active",
  waterIntervalMin: 45,
  breakIntervalMin: 60,
  position: DEFAULT_MOCHI_POSITION,
  festiveHat: true,
};

export function createDefaultWellness(today: string, nowMs = Date.now()): MochiDailyWellness {
  return {
    date: today,
    waterCups: 0,
    breaksTaken: 0,
    lastWaterAt: nowMs,
    lastBreakAt: nowMs,
    lastStressCheckAt: nowMs,
    sessionActiveMin: 0,
    recentTipIds: [],
  };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function parsePosition(raw: unknown): MochiPosition {
  if (!raw || typeof raw !== "object") return DEFAULT_MOCHI_POSITION;
  const obj = raw as Partial<MochiPosition>;
  const mode: MochiPositionMode = obj.mode === "pinned" ? "pinned" : "floor";
  const xRatio =
    typeof obj.xRatio === "number" && Number.isFinite(obj.xRatio)
      ? clamp01(obj.xRatio)
      : DEFAULT_MOCHI_POSITION.xRatio;
  const yRatio =
    typeof obj.yRatio === "number" && Number.isFinite(obj.yRatio)
      ? clamp01(obj.yRatio)
      : DEFAULT_MOCHI_POSITION.yRatio;
  return { mode, xRatio, yRatio };
}

export function loadMochiPrefs(): MochiPrefs {
  if (typeof window === "undefined") return DEFAULT_MOCHI_PREFS;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_MOCHI_PREFS;
    const parsed = JSON.parse(raw) as Partial<MochiPrefs>;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_MOCHI_PREFS.enabled,
      roaming: typeof parsed.roaming === "boolean" ? parsed.roaming : DEFAULT_MOCHI_PREFS.roaming,
      cadence: parsed.cadence === "quiet" ? "quiet" : "active",
      waterIntervalMin:
        typeof parsed.waterIntervalMin === "number" && parsed.waterIntervalMin >= 15
          ? parsed.waterIntervalMin
          : DEFAULT_MOCHI_PREFS.waterIntervalMin,
      breakIntervalMin:
        typeof parsed.breakIntervalMin === "number" && parsed.breakIntervalMin >= 20
          ? parsed.breakIntervalMin
          : DEFAULT_MOCHI_PREFS.breakIntervalMin,
      position: parsePosition(parsed.position),
      festiveHat: typeof parsed.festiveHat === "boolean" ? parsed.festiveHat : true,
    };
  } catch {
    return DEFAULT_MOCHI_PREFS;
  }
}

export function saveMochiPrefs(prefs: MochiPrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

export function loadMochiWellness(today: string, nowMs = Date.now()): MochiDailyWellness {
  if (typeof window === "undefined") return createDefaultWellness(today, nowMs);
  try {
    const raw = window.localStorage.getItem(WELLNESS_KEY);
    if (!raw) return createDefaultWellness(today, nowMs);
    const parsed = JSON.parse(raw) as Partial<MochiDailyWellness>;
    if (parsed.date !== today) {
      return createDefaultWellness(today, nowMs);
    }
    return {
      date: today,
      waterCups: typeof parsed.waterCups === "number" ? parsed.waterCups : 0,
      breaksTaken: typeof parsed.breaksTaken === "number" ? parsed.breaksTaken : 0,
      lastWaterAt: typeof parsed.lastWaterAt === "number" ? parsed.lastWaterAt : nowMs,
      lastBreakAt: typeof parsed.lastBreakAt === "number" ? parsed.lastBreakAt : nowMs,
      lastStressCheckAt:
        typeof parsed.lastStressCheckAt === "number" ? parsed.lastStressCheckAt : nowMs,
      sessionActiveMin: typeof parsed.sessionActiveMin === "number" ? parsed.sessionActiveMin : 0,
      recentTipIds: Array.isArray(parsed.recentTipIds)
        ? parsed.recentTipIds.filter((v): v is string => typeof v === "string").slice(-10)
        : [],
    };
  } catch {
    return createDefaultWellness(today, nowMs);
  }
}

export function saveMochiWellness(wellness: MochiDailyWellness): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WELLNESS_KEY, JSON.stringify(wellness));
  } catch {
    // ignore storage quota errors
  }
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return 999;
  return Math.round((toMs - fromMs) / 86_400_000);
}

function shortTitle(text: string, max = 44): string {
  const clean = text.trim().replace(/\s+/g, " ");
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function normalizeStatus(status: string): "todo" | "in_progress" | "in_review" | "done" {
  const s = status.trim().toLowerCase();
  if (s === "done" || s === "closed" || s === "completed" || s === "merged" || s === "resolved") {
    return "done";
  }
  if (s === "in_review" || s === "in review" || s === "review") return "in_review";
  if (s === "in_progress" || s === "in progress" || s === "doing" || s === "active") {
    return "in_progress";
  }
  return "todo";
}

function firstName(userName: string): string {
  const part = userName.trim().split(/\s+/)[0];
  return part && part.length > 0 ? part : "friend";
}

const ROTATING_WORK_TIPS: Array<{
  id: string;
  badge: string;
  expression: MochiExpression;
  message: string;
  category: MochiTipCategory;
}> = [
  {
    id: "habit-10min-start",
    badge: "Work Tip",
    expression: "focus",
    category: "work",
    message:
      "Stuck on a big task? Commit to just 10 tiny minutes—starting is usually 80% of the battle!",
  },
  {
    id: "habit-next-note",
    badge: "Work Tip",
    expression: "happy",
    category: "work",
    message:
      "Leave yourself a 1-line Private Note for Tomorrow before logging off so morning-you starts flying!",
  },
  {
    id: "habit-batch-reviews",
    badge: "Flow Tip",
    expression: "focus",
    category: "work",
    message:
      "Batch PR reviews and Slack replies into two short windows so deep focus blocks stay purr-fectly intact.",
  },
  {
    id: "fun-posture",
    badge: "Buddy Check",
    expression: "happy",
    category: "fun",
    message:
      "Quick posture check! Uncurl your back, drop your shoulders, and give your wrists a 5-second shake.",
  },
  {
    id: "fun-water-mini",
    badge: "Hydration",
    expression: "hydrate",
    category: "wellness",
    message:
      "Even mild dehydration slows focus down. Take a refreshing sip of water with me right now!",
  },
  {
    id: "fun-cheer-small",
    badge: "Work Buddy",
    expression: "happy",
    category: "fun",
    message:
      "Tiny progress still counts as progress. One shipped commit or clear note beats waiting for perfection!",
  },
];

export function buildMochiTipPool(ctx: MochiContext): MochiTip[] {
  const tips: MochiTip[] = [];
  const name = firstName(ctx.userName);
  const hour = new Date(ctx.nowMs).getHours();
  const openTasks = ctx.tasks.filter((t) => normalizeStatus(t.status) !== "done");
  const inProgressTasks = openTasks.filter((t) => normalizeStatus(t.status) === "in_progress");
  const todoTasks = openTasks.filter((t) => normalizeStatus(t.status) === "todo");

  // 1. Overdue or due-soon tasks (Finish Early)
  const dueCandidates = openTasks
    .filter((t) => typeof t.dueDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.dueDate))
    .map((t) => ({ task: t, delta: daysBetweenIso(ctx.today, t.dueDate as string) }))
    .filter((item) => item.delta <= 2)
    .sort((a, b) => a.delta - b.delta);

  if (dueCandidates[0]) {
    const { task, delta } = dueCandidates[0];
    const whenText =
      delta < 0
        ? "is overdue"
        : delta === 0
          ? "is due today"
          : delta === 1
            ? "is due tomorrow"
            : "is due in 2 days";
    tips.push({
      id: `due-${task.id}-${ctx.today}`,
      category: "priority",
      badge: "Finish Early",
      expression: "alert",
      priorityScore: delta <= 0 ? 100 : 88,
      message: `"${shortTitle(task.title)}" ${whenText}. Knocking out the first chunk early will clear your head!`,
      action: { label: "Open task", kind: "navigate-task", taskId: task.id },
    });
  }

  // 2. Failing CI or changes-requested linked PRs
  for (const task of openTasks) {
    const urgentPr = task.linkedPrs?.find(
      (pr) =>
        pr.state === "open" &&
        (pr.ciState === "failing" || pr.reviewDecision === "changes_requested"),
    );
    if (urgentPr) {
      const reason =
        urgentPr.ciState === "failing" ? "has failing CI checks" : "has review changes requested";
      tips.push({
        id: `pr-alert-${task.id}-${urgentPr.number}`,
        category: "priority",
        badge: "PR Watch",
        expression: "alert",
        priorityScore: 94,
        message: `PR #${urgentPr.number} on "${shortTitle(task.title, 34)}" ${reason}—fixing it early speeds up merge!`,
        action: { label: "Inspect task", kind: "navigate-task", taskId: task.id },
      });
      break;
    }
  }

  // 3. Urgent / High-priority todo task to pull early
  const topPriorityTodo =
    todoTasks.find((t) => t.priority === "urgent") ?? todoTasks.find((t) => t.priority === "high");
  if (topPriorityTodo) {
    const pLabel = topPriorityTodo.priority === "urgent" ? "urgent" : "high-priority";
    tips.push({
      id: `priority-todo-${topPriorityTodo.id}`,
      category: "priority",
      badge: "Finish Early",
      expression: "focus",
      priorityScore: topPriorityTodo.priority === "urgent" ? 90 : 78,
      message: `Your ${pLabel} task "${shortTitle(topPriorityTodo.title)}" is still in To Do—tackle it while energy is fresh!`,
      action: { label: "Start task", kind: "navigate-task", taskId: topPriorityTodo.id },
    });
  }

  // 4. Yesterday carry-over note
  const carryOver = ctx.todayLog?.carryOverFromYesterday?.trim();
  if (carryOver) {
    tips.push({
      id: `carryover-${ctx.today}`,
      category: "priority",
      badge: "From Yesterday",
      expression: "talking",
      priorityScore: 84,
      message: `Yesterday's note to self: "${shortTitle(carryOver, 62)}"`,
      action: { label: "Open worklog", kind: "navigate-route", to: "/worklog", date: ctx.today },
    });
  }

  // 5. WIP overload tip
  if (inProgressTasks.length >= 4) {
    tips.push({
      id: `wip-high-${inProgressTasks.length}`,
      category: "work",
      badge: "Focus Tip",
      expression: "focus",
      priorityScore: 76,
      message: `You have ${inProgressTasks.length} tasks In Progress. Finishing one before starting another cuts context-switching stress!`,
      action: { label: "View board", kind: "navigate-route", to: "/tasks" },
    });
  }

  // 6. Stress & Energy Check from today's worklog mood
  if (ctx.todayLog?.mood === "tired" || ctx.todayLog?.mood === "blocked") {
    const moodText =
      ctx.todayLog.mood === "blocked"
        ? `Feeling blocked today, ${name}? Write down the single smallest question to unblock—or take a 3-min breather with me.`
        : `Low energy today, ${name}? Stick to 1 must-do item, sip some water, and go easy on yourself!`;
    tips.push({
      id: `mood-care-${ctx.todayLog.mood}-${ctx.today}`,
      category: "stress",
      badge: "Stress Check",
      expression: "care",
      priorityScore: 92,
      message: moodText,
      action: { label: "Take 15s breath", kind: "open-breathe" },
    });
  }

  // 7. Long work hours / late-night wrap-up check
  if (ctx.todayHours >= 8.5 || hour >= 20) {
    tips.push({
      id: `long-day-${ctx.today}`,
      category: "stress",
      badge: "Rest Check",
      expression: "care",
      priorityScore: 86,
      message:
        ctx.todayHours >= 8.5
          ? `You've logged ${ctx.todayHours}h today! Solid shift—drop a quick note for tomorrow and let your brain recharge.`
          : `Working late, ${name}? Capture your progress in your worklog and give yourself permission to wind down soon.`,
      action: { label: "Wrap up log", kind: "navigate-route", to: "/worklog", date: ctx.today },
    });
  }

  // 8. Hydration reminder timer
  const minsSinceWater = Math.floor((ctx.nowMs - ctx.wellness.lastWaterAt) / 60_000);
  if (minsSinceWater >= ctx.prefs.waterIntervalMin) {
    tips.push({
      id: `water-due-${ctx.wellness.waterCups}`,
      category: "wellness",
      badge: "Drink Water",
      expression: "hydrate",
      priorityScore: 89,
      message: `Hydration paws, ${name}! Grab a sip of water (${ctx.wellness.waterCups}/8 cups today) to keep your focus sharp.`,
      action: { label: "Drank water", kind: "log-water" },
    });
  }

  // 9. Eye & posture break timer
  const minsSinceBreak = Math.floor((ctx.nowMs - ctx.wellness.lastBreakAt) / 60_000);
  if (minsSinceBreak >= ctx.prefs.breakIntervalMin) {
    tips.push({
      id: `break-due-${ctx.wellness.breaksTaken}`,
      category: "wellness",
      badge: "Micro Break",
      expression: "care",
      priorityScore: 85,
      message:
        "20-20-20 check! Look 20ft away for 20 seconds, roll your shoulders back, and unclench your jaw.",
      action: { label: "Stretched!", kind: "complete-break" },
    });
  }

  // 10. Stress pulse check after 75 min
  const minsSinceStress = Math.floor((ctx.nowMs - ctx.wellness.lastStressCheckAt) / 60_000);
  if (minsSinceStress >= 75) {
    tips.push({
      id: `stress-pulse-${Math.floor(minsSinceStress / 30)}`,
      category: "stress",
      badge: "Stress Check",
      expression: "care",
      priorityScore: 82,
      message: `Hey ${name}, quick stress check—how are your shoulders and breath right now? Want a 15-second reset?`,
      action: { label: "Breathe with Mochi", kind: "open-breathe" },
    });
  }

  // 11. Unlogged worklog nudge in afternoon
  if (!ctx.todayLogged && hour >= 15) {
    tips.push({
      id: `unlogged-eod-${ctx.today}`,
      category: "work",
      badge: "Daily Log",
      expression: "talking",
      priorityScore: 80,
      message:
        "A 60-second worklog capture now keeps your streak alive and makes tomorrow's standup effortless!",
      action: {
        label: "Write today's log",
        kind: "navigate-route",
        to: "/worklog",
        date: ctx.today,
      },
    });
  }

  // 12. Broken / reconnect integration nudge
  const erroredIntegration = ctx.integrations.find(
    (item) => item.needsReconnect || item.status === "error",
  );
  if (erroredIntegration) {
    tips.push({
      id: `integration-err-${erroredIntegration.id}`,
      category: "work",
      badge: "Sync Alert",
      expression: "alert",
      priorityScore: 74,
      message: `${erroredIntegration.displayName} needs a quick reconnect so your tasks stay fresh.`,
      action: { label: "Integrations", kind: "navigate-route", to: "/integrations" },
    });
  }

  // 13. Streak celebration
  if ((ctx.stats?.currentStreak ?? 0) >= 3) {
    tips.push({
      id: `streak-${ctx.stats?.currentStreak}-${ctx.today}`,
      category: "fun",
      badge: "Streak Cheer",
      expression: "celebrate",
      priorityScore: 68,
      message: `Meow-velous ${ctx.stats?.currentStreak}-day logging streak, ${name}! Keep that purr-sistent momentum going!`,
    });
  }

  // 14. Rotating helpful micro-habits & fun buddy tips
  for (const item of ROTATING_WORK_TIPS) {
    tips.push({
      id: item.id,
      category: item.category,
      badge: item.badge,
      expression: item.expression,
      message: item.message,
      priorityScore: 50,
      action:
        item.id === "fun-water-mini" ? { label: "Drank water", kind: "log-water" } : undefined,
    });
  }

  return tips.sort((a, b) => b.priorityScore - a.priorityScore);
}

export function pickNextMochiTip(
  ctx: MochiContext,
  options?: { category?: MochiTipCategory; excludeId?: string },
): MochiTip {
  const pool = buildMochiTipPool(ctx);
  const filteredByCategory = options?.category
    ? pool.filter((tip) => tip.category === options.category)
    : pool;
  const candidates = filteredByCategory.length > 0 ? filteredByCategory : pool;

  const recentSet = new Set(ctx.wellness.recentTipIds);
  if (options?.excludeId) recentSet.add(options.excludeId);

  const fresh = candidates.find((tip) => !recentSet.has(tip.id));
  if (fresh) return fresh;

  const notCurrent = candidates.find((tip) => tip.id !== options?.excludeId);
  return (
    notCurrent ??
    candidates[0] ?? {
      id: "fallback-water",
      category: "wellness",
      badge: "Hydration",
      expression: "hydrate",
      priorityScore: 50,
      message: "Take a quick sip of water and roll your shoulders back—you're doing great!",
      action: { label: "Drank water", kind: "log-water" },
    }
  );
}

export function buildPriorityEarlySummaryTip(ctx: MochiContext): MochiTip {
  const pool = buildMochiTipPool(ctx);
  const priorityTip = pool.find((t) => t.category === "priority");
  if (priorityTip) return priorityTip;

  const openTasks = ctx.tasks.filter((t) => normalizeStatus(t.status) !== "done");
  const firstOpen = openTasks[0];
  if (firstOpen) {
    return {
      id: `early-first-${firstOpen.id}`,
      category: "priority",
      badge: "Finish Early",
      expression: "focus",
      priorityScore: 80,
      message: `No urgent fire drills! Finish "${shortTitle(firstOpen.title)}" early to clear your board ahead of schedule.`,
      action: { label: "Open task", kind: "navigate-task", taskId: firstOpen.id },
    };
  }

  return {
    id: `early-clear-${ctx.today}`,
    category: "fun",
    badge: "All Clear",
    expression: "celebrate",
    priorityScore: 70,
    message:
      "Your priority queue looks super clean! Great time to tackle deep creative work or take a well-earned sip of water.",
    action: { label: "Drank water", kind: "log-water" },
  };
}

export function buildMochiAiCoachPrompt(ctx: MochiContext): string {
  const openTasks = ctx.tasks
    .filter((t) => normalizeStatus(t.status) !== "done")
    .slice(0, 6)
    .map(
      (t) =>
        `${t.title} [${t.status}${t.priority ? `, ${t.priority}` : ""}${t.dueDate ? `, due ${t.dueDate}` : ""}]`,
    )
    .join("; ");

  return [
    `Today is ${ctx.today}. Give me 2 very concise, friendly work-buddy coaching bullets (under 45 words total):`,
    "(1) What should I finish early today based on my recent worklogs and open tasks?",
    "(2) One quick habit or energy tip to improve my workday.",
    openTasks ? `Current open tasks: ${openTasks}.` : "No open external tasks synced right now.",
    ctx.todayLog?.mood ? `My logged mood today: ${ctx.todayLog.mood}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
