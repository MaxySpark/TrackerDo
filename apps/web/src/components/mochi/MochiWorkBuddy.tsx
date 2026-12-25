import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type {
  DevinSessionItem,
  ExternalTask,
  IntegrationConnection,
  StandupDraftResult,
  WorklogEntry,
  WorklogStats,
} from "@trackerdo/api-contract";
import { toast } from "@ui-sdk/react/toast";
import { RefreshCw, X } from "lucide-react";
import {
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { extractApiErrorMessage, runApi } from "../../lib/api-client.js";
import {
  buildMochiAiCoachPrompt,
  buildPriorityEarlySummaryTip,
  loadMochiWellness,
  type MochiContext,
  type MochiDailyWellness,
  type MochiPosition,
  type MochiPrefs,
  type MochiTip,
  pickNextMochiTip,
  saveMochiWellness,
} from "../../lib/mochi-engine.js";
import { useProjectScope } from "../../lib/project-scope.js";
import { useSpotify } from "../../lib/spotify-context.js";
import { useLiveActivityQuery } from "../agents/LiveActivityPill.js";
import { type MochiAiAdvice, MochiBuddyPopover } from "./MochiBuddyPopover.js";
import {
  isChristmasWeek,
  type MochiActivity,
  type MochiAgentState,
  MochiCatSvg,
  type MochiExpression,
} from "./MochiCatSvg.js";

export interface MochiWorkBuddyProps {
  today: string;
  userName: string;
  stats: WorklogStats | undefined;
  tasks: readonly ExternalTask[];
  integrations: readonly IntegrationConnection[];
  unreadNotifications: number;
  todayLog: WorklogEntry | null | undefined;
  todayHours: number;
  todayLogged: boolean;
  prefs: MochiPrefs;
  onUpdatePrefs: (updater: (prev: MochiPrefs) => MochiPrefs) => void;
}

interface StageBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  catW: number;
  catH: number;
}

interface DragState {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startX: number;
  startY: number;
  lastClientX: number;
  lastTs: number;
  dragging: boolean;
}

interface BubbleLayout {
  left: number;
  top?: number;
  bottom?: number;
  width: number;
  arrowLeft: number;
  below: boolean;
}

const CAT_DESKTOP_W = 100;
const CAT_DESKTOP_H = 96;
const CAT_MOBILE_W = 72;
const CAT_MOBILE_H = 70;
const BUBBLE_MAX_W = 268;
const WALK_SPEED_PX_PER_SEC = 48;
const DRAG_THRESHOLD_PX = 6;
const FLOOR_SNAP_DISTANCE_PX = 56;

function viewportWidth(): number {
  if (typeof document !== "undefined" && document.documentElement.clientWidth > 0) {
    return document.documentElement.clientWidth;
  }
  return typeof window !== "undefined" ? window.innerWidth : 1280;
}

function viewportHeight(): number {
  if (typeof document !== "undefined" && document.documentElement.clientHeight > 0) {
    return document.documentElement.clientHeight;
  }
  return typeof window !== "undefined" ? window.innerHeight : 800;
}

function computeStageBounds(isDesktop: boolean): StageBounds {
  const vw = viewportWidth();
  const vh = viewportHeight();
  const catW = isDesktop ? CAT_DESKTOP_W : CAT_MOBILE_W;
  const catH = isDesktop ? CAT_DESKTOP_H : CAT_MOBILE_H;
  const minX = isDesktop ? 260 : 8;
  const maxX = Math.max(minX, vw - catW - 12);
  const minY = 60;
  const bottomClearance = isDesktop ? 2 : 68;
  const maxY = Math.max(minY, vh - catH - bottomClearance);
  return { minX, maxX, minY, maxY, catW, catH };
}

function positionToCoords(
  pos: MochiPosition,
  bounds: StageBounds,
  isDesktop: boolean,
): { x: number; y: number } {
  const spanX = Math.max(0, bounds.maxX - bounds.minX);
  const spanY = Math.max(0, bounds.maxY - bounds.minY);
  if (pos.mode === "floor") {
    const ratio = isDesktop ? pos.xRatio : 1;
    return {
      x: bounds.minX + ratio * spanX,
      y: bounds.maxY,
    };
  }
  return {
    x: bounds.minX + pos.xRatio * spanX,
    y: bounds.minY + pos.yRatio * spanY,
  };
}

function computeBubbleLayout(
  x: number,
  y: number,
  bounds: StageBounds,
  isDesktop: boolean,
): BubbleLayout {
  const vw = viewportWidth();
  const vh = viewportHeight();
  const width = Math.min(BUBBLE_MAX_W, Math.max(210, vw - 24));
  const minLeft = isDesktop ? 264 : 12;
  const maxLeft = Math.max(minLeft, vw - width - 16);
  const catCenterX = x + bounds.catW / 2;
  const left = Math.round(Math.max(minLeft, Math.min(maxLeft, catCenterX - width / 2)));
  const arrowLeft = Math.round(Math.max(20, Math.min(width - 20, catCenterX - left)));
  const below = y < 210;
  if (below) {
    return {
      left,
      top: Math.min(vh - 140, Math.round(y + bounds.catH + 6)),
      width,
      arrowLeft,
      below: true,
    };
  }
  return {
    left,
    bottom: Math.round(Math.max(12, vh - y + 6)),
    width,
    arrowLeft,
    below: false,
  };
}

function countDoneTasks(tasks: readonly ExternalTask[]): number {
  let count = 0;
  for (const task of tasks) {
    const s = task.status.trim().toLowerCase();
    if (s === "done" || s === "closed" || s === "completed" || s === "merged" || s === "resolved") {
      count += 1;
    }
  }
  return count;
}

function isWaitingDevinStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s === "blocked" || s === "waiting" || s === "needs_input" || s === "paused";
}

export function MochiWorkBuddy({
  today,
  userName,
  stats,
  tasks,
  integrations,
  unreadNotifications,
  todayLog,
  todayHours,
  todayLogged,
  prefs,
  onUpdatePrefs,
}: MochiWorkBuddyProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { activeProject } = useProjectScope();
  const spotify = useSpotify();
  const liveActivityQuery = useLiveActivityQuery();
  const liveActivity = liveActivityQuery.data;

  const runningCount = liveActivity?.runningCount ?? 0;
  const waitingCount = liveActivity?.waitingCount ?? 0;
  const activeJobs = useMemo(
    () =>
      (liveActivity?.jobs ?? []).filter(
        (j) => j.status === "queued" || j.status === "running" || j.status === "waiting",
      ),
    [liveActivity?.jobs],
  );
  const waitingSessions = useMemo(
    () => (liveActivity?.devinSessions ?? []).filter((s) => isWaitingDevinStatus(s.status)),
    [liveActivity?.devinSessions],
  );
  const agentState: MochiAgentState =
    runningCount > 0 ? "running" : waitingCount > 0 ? "waiting" : "idle";
  const isFestiveSeason = isChristmasWeek();
  const santaHat = isFestiveSeason && prefs.festiveHat !== false;
  const connectedIntegrationsCount = useMemo(
    () => integrations.filter((i) => i.status === "connected").length,
    [integrations],
  );

  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1024px)").matches : true,
  );
  const [reducedMotion, setReducedMotion] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  const [tabHidden, setTabHidden] = useState<boolean>(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );

  const [wellness, setWellness] = useState<MochiDailyWellness>(() => loadMochiWellness(today));
  const [activity, setActivity] = useState<MochiActivity>("idle");
  const [expression, setExpression] = useState<MochiExpression>("happy");
  const [facing, setFacing] = useState<1 | -1>(1);
  const [isDragging, setIsDragging] = useState(false);
  const [dragTiltDeg, setDragTiltDeg] = useState(0);
  const [activeTip, setActiveTip] = useState<MochiTip | null>(null);
  const [bubbleVisible, setBubbleVisible] = useState(false);
  const [bubbleLayout, setBubbleLayout] = useState<BubbleLayout>(() => {
    const b = computeStageBounds(true);
    const c = positionToCoords(prefs.position, b, true);
    return computeBubbleLayout(c.x, c.y, b, true);
  });
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [popoverPlacement, setPopoverPlacement] = useState<{
    side: "top" | "bottom";
    align: "start" | "end";
  }>({ side: "top", align: "end" });
  const [breathingOpen, setBreathingOpen] = useState(false);
  const [aiAdvice, setAiAdvice] = useState<MochiAiAdvice | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const moverRef = useRef<HTMLDivElement | null>(null);
  const boundsRef = useRef<StageBounds>(computeStageBounds(isDesktop));
  const coordsRef = useRef<{ x: number; y: number }>(
    positionToCoords(prefs.position, boundsRef.current, isDesktop),
  );
  const dragRef = useRef<DragState | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);
  const rafIdRef = useRef<number | null>(null);
  const hoveredRef = useRef<boolean>(false);
  const popoverOpenRef = useRef<boolean>(false);
  popoverOpenRef.current = popoverOpen;
  const bubbleTimerRef = useRef<number | null>(null);
  const actionTimerRef = useRef<number | null>(null);
  const prevDoneCountRef = useRef<number | null>(null);
  const prevTodayLoggedRef = useRef<boolean | null>(null);

  const mochiCtx = useMemo<MochiContext>(
    () => ({
      today,
      nowMs: Date.now(),
      userName,
      stats,
      tasks,
      integrations,
      unreadNotifications,
      todayLog,
      todayHours,
      todayLogged,
      prefs,
      wellness,
    }),
    [
      today,
      userName,
      stats,
      tasks,
      integrations,
      unreadNotifications,
      todayLog,
      todayHours,
      todayLogged,
      prefs,
      wellness,
    ],
  );

  const mochiCtxRef = useRef<MochiContext>(mochiCtx);
  mochiCtxRef.current = mochiCtx;

  useEffect(() => {
    setWellness((prev) => {
      if (prev.date === today) return prev;
      const fresh = loadMochiWellness(today);
      saveMochiWellness(fresh);
      return fresh;
    });
  }, [today]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mqDesktop = window.matchMedia("(min-width: 1024px)");
    const mqMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onDesktop = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    const onMotion = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    const onVisibility = () => setTabHidden(document.hidden);

    mqDesktop.addEventListener("change", onDesktop);
    mqMotion.addEventListener("change", onMotion);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      mqDesktop.removeEventListener("change", onDesktop);
      mqMotion.removeEventListener("change", onMotion);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  const syncBubbleLayoutNow = useCallback(() => {
    const { x, y } = coordsRef.current;
    const vw = viewportWidth();
    setBubbleLayout(computeBubbleLayout(x, y, boundsRef.current, isDesktop));
    setPopoverPlacement({
      side: y < 340 ? "bottom" : "top",
      align: x + boundsRef.current.catW / 2 < vw / 2 ? "start" : "end",
    });
  }, [isDesktop]);

  const applyCoords = useCallback((x: number, y: number) => {
    coordsRef.current = { x, y };
    if (moverRef.current) {
      moverRef.current.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    }
  }, []);

  const stopWalkLoop = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (moverRef.current) {
      moverRef.current.dataset.mochiMoving = "false";
    }
    setActivity((curr) => (curr === "walk" ? "idle" : curr));
  }, []);

  useEffect(() => {
    if (!prefs.enabled) {
      stopWalkLoop();
      return;
    }
    const syncLayout = () => {
      const nextBounds = computeStageBounds(isDesktop);
      boundsRef.current = nextBounds;
      if (dragRef.current?.dragging) return;
      const target = positionToCoords(prefs.position, nextBounds, isDesktop);
      applyCoords(target.x, target.y);
      setBubbleLayout(computeBubbleLayout(target.x, target.y, nextBounds, isDesktop));
      setPopoverPlacement({
        side: target.y < 340 ? "bottom" : "top",
        align: target.x + nextBounds.catW / 2 < viewportWidth() / 2 ? "start" : "end",
      });
    };

    syncLayout();
    window.addEventListener("resize", syncLayout);
    return () => window.removeEventListener("resize", syncLayout);
  }, [prefs.enabled, prefs.position, isDesktop, applyCoords, stopWalkLoop]);

  const clearBubbleTimer = useCallback(() => {
    if (bubbleTimerRef.current !== null) {
      window.clearTimeout(bubbleTimerRef.current);
      bubbleTimerRef.current = null;
    }
  }, []);

  const scheduleBubbleAutoHide = useCallback(() => {
    clearBubbleTimer();
    bubbleTimerRef.current = window.setTimeout(() => {
      if (!hoveredRef.current) {
        setBubbleVisible(false);
        setExpression((curr) => (curr === "talking" ? "happy" : curr));
      }
    }, 14_000);
  }, [clearBubbleTimer]);

  const triggerTemporaryActivity = useCallback(
    (nextActivity: MochiActivity, durationMs: number) => {
      if (actionTimerRef.current !== null) window.clearTimeout(actionTimerRef.current);
      setActivity(nextActivity);
      actionTimerRef.current = window.setTimeout(() => {
        setActivity((curr) => (curr === nextActivity ? "idle" : curr));
      }, durationMs);
    },
    [],
  );

  const presentTip = useCallback(
    (tip: MochiTip, options?: { celebrate?: boolean }) => {
      stopWalkLoop();
      setActiveTip(tip);
      setExpression(tip.expression);
      syncBubbleLayoutNow();
      setBubbleVisible(true);
      scheduleBubbleAutoHide();

      setWellness((prev) => {
        const next: MochiDailyWellness = {
          ...prev,
          recentTipIds: [...prev.recentTipIds.filter((id) => id !== tip.id), tip.id].slice(-10),
        };
        saveMochiWellness(next);
        return next;
      });

      if (options?.celebrate) {
        triggerTemporaryActivity("cheer", 3000);
      }
    },
    [stopWalkLoop, syncBubbleLayoutNow, scheduleBubbleAutoHide, triggerTemporaryActivity],
  );

  // Autonomous low-power desktop 4-foot floor strolling
  useEffect(() => {
    const canWalk =
      prefs.enabled &&
      isDesktop &&
      prefs.roaming &&
      prefs.position.mode === "floor" &&
      agentState === "idle" &&
      !reducedMotion &&
      !tabHidden &&
      !popoverOpen &&
      !isDragging;

    if (!canWalk) {
      stopWalkLoop();
      return;
    }

    let waitTimer: number | null = null;
    let cancelled = false;

    const scheduleNextStroll = () => {
      if (cancelled) return;
      const delayMs = 7_500 + Math.floor(Math.random() * 6_500);
      waitTimer = window.setTimeout(() => {
        if (cancelled) return;
        if (
          hoveredRef.current ||
          bubbleVisible ||
          popoverOpen ||
          dragRef.current?.dragging ||
          document.hidden
        ) {
          scheduleNextStroll();
          return;
        }
        const bounds = boundsRef.current;
        const spanX = bounds.maxX - bounds.minX;
        if (spanX < 100) {
          scheduleNextStroll();
          return;
        }

        const currentX = coordsRef.current.x;
        const minStride = 130;
        const maxStride = Math.min(420, spanX);
        const rel = (currentX - bounds.minX) / spanX;
        const dir = rel > 0.68 ? -1 : rel < 0.32 ? 1 : Math.random() < 0.5 ? -1 : 1;
        const dist = minStride + Math.random() * Math.max(40, maxStride - minStride);
        const targetX = Math.max(bounds.minX, Math.min(bounds.maxX, currentX + dir * dist));

        if (Math.abs(targetX - currentX) < 36) {
          scheduleNextStroll();
          return;
        }

        setFacing(targetX >= currentX ? 1 : -1);
        setActivity("walk");
        setExpression((curr) => (curr === "sleepy" ? "happy" : curr));

        if (moverRef.current) {
          moverRef.current.dataset.mochiMoving = "true";
        }

        let lastTs = performance.now();

        const step = (ts: number) => {
          if (cancelled || hoveredRef.current || dragRef.current?.dragging || document.hidden) {
            stopWalkLoop();
            scheduleNextStroll();
            return;
          }
          const dt = Math.min(0.05, (ts - lastTs) / 1000);
          lastTs = ts;

          const remaining = targetX - coordsRef.current.x;
          if (Math.abs(remaining) <= 1.5) {
            applyCoords(targetX, boundsRef.current.maxY);
            stopWalkLoop();
            scheduleNextStroll();
            return;
          }

          const slowFactor = Math.min(1, Math.max(0.35, Math.abs(remaining) / 28));
          const delta = Math.sign(remaining) * WALK_SPEED_PX_PER_SEC * slowFactor * dt;
          const nextX =
            Math.abs(delta) >= Math.abs(remaining) ? targetX : coordsRef.current.x + delta;
          applyCoords(nextX, boundsRef.current.maxY);

          rafIdRef.current = window.requestAnimationFrame(step);
        };

        rafIdRef.current = window.requestAnimationFrame(step);
      }, delayMs);
    };

    scheduleNextStroll();

    return () => {
      cancelled = true;
      if (waitTimer !== null) window.clearTimeout(waitTimer);
      stopWalkLoop();
    };
  }, [
    prefs.enabled,
    prefs.roaming,
    prefs.position.mode,
    agentState,
    isDesktop,
    reducedMotion,
    tabHidden,
    popoverOpen,
    isDragging,
    bubbleVisible,
    applyCoords,
    stopWalkLoop,
  ]);

  useEffect(() => {
    if (!prefs.enabled || tabHidden) return;
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setWellness((prev) => {
        const next: MochiDailyWellness = {
          ...prev,
          sessionActiveMin: prev.sessionActiveMin + 1,
        };
        saveMochiWellness(next);
        return next;
      });
    }, 60_000);
    return () => window.clearInterval(id);
  }, [prefs.enabled, tabHidden]);

  useEffect(() => {
    if (!prefs.enabled || tabHidden) return;

    const initialDelay = prefs.cadence === "active" ? 4_500 : 18_000;
    const greetTimer = window.setTimeout(() => {
      if (document.hidden || popoverOpenRef.current || dragRef.current?.dragging) return;
      const tip = pickNextMochiTip({ ...mochiCtxRef.current, nowMs: Date.now() });
      presentTip(tip);
    }, initialDelay);

    const intervalMs = prefs.cadence === "active" ? 110_000 : 260_000;
    const periodicTimer = window.setInterval(() => {
      if (
        document.hidden ||
        popoverOpenRef.current ||
        hoveredRef.current ||
        dragRef.current?.dragging
      ) {
        return;
      }
      const tip = pickNextMochiTip({ ...mochiCtxRef.current, nowMs: Date.now() });
      presentTip(tip);
    }, intervalMs);

    return () => {
      window.clearTimeout(greetTimer);
      window.clearInterval(periodicTimer);
    };
  }, [prefs.enabled, prefs.cadence, tabHidden, presentTip]);

  useEffect(() => {
    if (!prefs.enabled) return;
    const doneCount = countDoneTasks(tasks);
    if (prevDoneCountRef.current !== null && doneCount > prevDoneCountRef.current) {
      presentTip(
        {
          id: `celebrate-task-${doneCount}-${Date.now()}`,
          category: "fun",
          badge: "Nice Ship!",
          expression: "celebrate",
          priorityScore: 100,
          message:
            "Purr-fect finish! Another task checked off—take a quick sip of water to celebrate!",
          action: { label: "Drank water", kind: "log-water" },
        },
        { celebrate: true },
      );
    }
    prevDoneCountRef.current = doneCount;
  }, [tasks, prefs.enabled, presentTip]);

  useEffect(() => {
    if (!prefs.enabled) return;
    if (prevTodayLoggedRef.current === false && todayLogged) {
      presentTip(
        {
          id: `celebrate-worklog-${today}`,
          category: "fun",
          badge: "Logged!",
          expression: "celebrate",
          priorityScore: 98,
          message: "Yay! Today's worklog is saved and your streak is glowing!",
        },
        { celebrate: true },
      );
    }
    prevTodayLoggedRef.current = todayLogged;
  }, [todayLogged, today, prefs.enabled, presentTip]);

  useEffect(() => {
    return () => {
      clearBubbleTimer();
      if (actionTimerRef.current !== null) window.clearTimeout(actionTimerRef.current);
      stopWalkLoop();
    };
  }, [clearBubbleTimer, stopWalkLoop]);

  const handleTriggerPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      stopWalkLoop();
      dragRef.current = {
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startX: coordsRef.current.x,
        startY: coordsRef.current.y,
        lastClientX: e.clientX,
        lastTs: performance.now(),
        dragging: false,
      };
    },
    [stopWalkLoop],
  );

  const handleTriggerPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;

      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;

      if (!drag.dragging) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        drag.dragging = true;
        suppressNextClickRef.current = true;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore if capture is unavailable
        }
        setIsDragging(true);
        setPopoverOpen(false);
        setBubbleVisible(false);
        setActivity("carried");
        setExpression("surprised");
        if (moverRef.current) {
          moverRef.current.dataset.mochiMoving = "true";
        }
      }

      const bounds = boundsRef.current;
      const nextX = Math.max(bounds.minX, Math.min(bounds.maxX, drag.startX + dx));
      const nextY = Math.max(bounds.minY, Math.min(bounds.maxY, drag.startY + dy));
      applyCoords(nextX, nextY);

      const now = performance.now();
      const dt = Math.max(8, now - drag.lastTs);
      const vx = (e.clientX - drag.lastClientX) / dt;
      drag.lastClientX = e.clientX;
      drag.lastTs = now;

      if (!reducedMotion) {
        setDragTiltDeg(Math.max(-14, Math.min(14, -vx * 12)));
      }
      if (Math.abs(vx) > 0.15) {
        setFacing(vx > 0 ? 1 : -1);
      }
    },
    [applyCoords, reducedMotion],
  );

  const finishDrag = useCallback(
    (e: ReactPointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;

      if (!drag.dragging) return;

      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore release errors
      }

      setDragTiltDeg(0);
      if (moverRef.current) {
        moverRef.current.dataset.mochiMoving = "false";
      }

      const bounds = boundsRef.current;
      const spanX = Math.max(1, bounds.maxX - bounds.minX);
      const spanY = Math.max(1, bounds.maxY - bounds.minY);
      const { x, y } = coordsRef.current;
      const nearFloor = isDesktop && bounds.maxY - y <= FLOOR_SNAP_DISTANCE_PX;

      const finalY = nearFloor ? bounds.maxY : y;
      applyCoords(x, finalY);
      setBubbleLayout(computeBubbleLayout(x, finalY, bounds, isDesktop));
      setPopoverPlacement({
        side: finalY < 340 ? "bottom" : "top",
        align: x + bounds.catW / 2 < viewportWidth() / 2 ? "start" : "end",
      });

      const nextPosition: MochiPosition = {
        mode: nearFloor ? "floor" : "pinned",
        xRatio: Math.max(0, Math.min(1, (x - bounds.minX) / spanX)),
        yRatio: nearFloor ? 1 : Math.max(0, Math.min(1, (finalY - bounds.minY) / spanY)),
      };

      onUpdatePrefs((prev) => ({
        ...prev,
        position: nextPosition,
      }));

      setIsDragging(false);
      setExpression("happy");
      triggerTemporaryActivity("land", 460);

      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 60);
    },
    [isDesktop, applyCoords, onUpdatePrefs, triggerTemporaryActivity],
  );

  const handleTriggerClick = useCallback(
    (e: ReactMouseEvent<HTMLButtonElement>) => {
      if (suppressNextClickRef.current) {
        e.preventDefault();
        e.stopPropagation();
        suppressNextClickRef.current = false;
        return;
      }
      stopWalkLoop();
      if (!activeTip) {
        setActiveTip(pickNextMochiTip({ ...mochiCtxRef.current, nowMs: Date.now() }));
      }
    },
    [activeTip, stopWalkLoop],
  );

  const handleTriggerDoubleClick = useCallback(() => {
    setPopoverOpen(false);
    presentTip(
      {
        id: `pet-purr-${Date.now()}`,
        category: "fun",
        badge: "Purrrr~",
        expression: "celebrate",
        priorityScore: 95,
        message: "Purrrr~ Thanks for the head pats! Let's crush the next task together!",
      },
      { celebrate: true },
    );
  }, [presentTip]);

  const handleLogWater = useCallback(() => {
    const now = Date.now();
    setWellness((prev) => {
      const next: MochiDailyWellness = {
        ...prev,
        waterCups: prev.waterCups + 1,
        lastWaterAt: now,
      };
      saveMochiWellness(next);
      return next;
    });
    presentTip(
      {
        id: `water-yay-${now}`,
        category: "fun",
        badge: "Hydrated!",
        expression: "celebrate",
        priorityScore: 95,
        message: `Refreshing! That's ${wellness.waterCups + 1}/8 cups today—your brain says thank you!`,
      },
      { celebrate: true },
    );
  }, [presentTip, wellness.waterCups]);

  const handleLogBreak = useCallback(() => {
    const now = Date.now();
    setWellness((prev) => {
      const next: MochiDailyWellness = {
        ...prev,
        breaksTaken: prev.breaksTaken + 1,
        lastBreakAt: now,
        lastStressCheckAt: now,
      };
      saveMochiWellness(next);
      return next;
    });
    presentTip(
      {
        id: `break-yay-${now}`,
        category: "fun",
        badge: "Recharged",
        expression: "happy",
        priorityScore: 92,
        message: "Way to reset! Calm shoulders make the hardest bugs way easier to crack.",
      },
      { celebrate: true },
    );
  }, [presentTip]);

  const handleRunTipAction = useCallback(
    (tip: MochiTip) => {
      const action = tip.action;
      if (!action) return;
      if (action.kind === "log-water") {
        handleLogWater();
        return;
      }
      if (action.kind === "complete-break") {
        handleLogBreak();
        return;
      }
      if (action.kind === "open-breathe") {
        setBubbleVisible(false);
        setBreathingOpen(true);
        setPopoverOpen(true);
        setExpression("care");
        return;
      }
      if (action.kind === "navigate-task") {
        setPopoverOpen(false);
        setBubbleVisible(false);
        void navigate({
          to: "/tasks",
          search: { taskId: action.taskId, tab: "details" },
        });
        return;
      }
      if (action.kind === "navigate-route") {
        setPopoverOpen(false);
        setBubbleVisible(false);
        if (action.to === "/worklog") {
          void navigate({ to: "/worklog", search: { date: action.date ?? today } });
        } else {
          void navigate({ to: action.to as "/" });
        }
      }
    },
    [handleLogWater, handleLogBreak, navigate, today],
  );

  const handleShowFinishEarly = useCallback(() => {
    const tip = buildPriorityEarlySummaryTip({ ...mochiCtxRef.current, nowMs: Date.now() });
    presentTip(tip);
  }, [presentTip]);

  const handleNextTip = useCallback(() => {
    const tip = pickNextMochiTip(
      { ...mochiCtxRef.current, nowMs: Date.now() },
      { excludeId: activeTip?.id },
    );
    presentTip(tip);
  }, [activeTip?.id, presentTip]);

  const handleAskAi = useCallback(async () => {
    setAiLoading(true);
    setAiError(null);
    setExpression("focus");
    try {
      const prompt = buildMochiAiCoachPrompt({ ...mochiCtxRef.current, nowMs: Date.now() });
      const res = await runApi((api) =>
        api.search.ask({
          payload: {
            question: prompt,
            limit: 6,
          },
        }),
      );
      setAiAdvice({
        text: res.answer.trim(),
        provider: res.provider,
        model: res.model,
      });
      setExpression("happy");
    } catch {
      setAiError("Mochi couldn't reach AI Brain right now—local priority tips still work!");
      setExpression("care");
    } finally {
      setAiLoading(false);
    }
  }, []);

  const approveSessionMutation = useMutation({
    mutationFn: (session: DevinSessionItem) =>
      runApi((api) =>
        api.devin.sendMessage({
          params: { id: session.id },
          payload: { message: "Approved — please proceed." },
        }),
      ),
    onSuccess: (_updated, session) => {
      toast.success(`Approved & resumed: ${session.title}`);
      void queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      void queryClient.invalidateQueries({ queryKey: ["devin"] });
      presentTip(
        {
          id: `approved-${session.id}-${Date.now()}`,
          category: "fun",
          badge: "Approved!",
          expression: "celebrate",
          priorityScore: 98,
          message: `Approved "${session.title}" — Devin is back on it!`,
        },
        { celebrate: true },
      );
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Could not send approval to Devin"));
    },
  });

  const closeSessionMutation = useMutation({
    mutationFn: (session: DevinSessionItem) =>
      runApi((api) => api.devin.closeSession({ params: { id: session.id } })),
    onSuccess: (_closed, session) => {
      toast.info(`Closed Devin session: ${session.title}`);
      void queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      void queryClient.invalidateQueries({ queryKey: ["devin"] });
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Could not close Devin session"));
    },
  });

  const syncSourcesMutation = useMutation({
    mutationFn: () => runApi((api) => api.integrations.triggerSync({ payload: {} })),
    onSuccess: () => {
      toast.success("Sync started across connected sources");
      void queryClient.invalidateQueries({ queryKey: ["agents", "activity"] });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: ["integrations"] });
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Could not start source sync"));
    },
  });

  const draftStandupMutation = useMutation({
    mutationFn: () =>
      runApi((api) =>
        api.search.draftStandup({
          payload: {
            date: today,
            projectId: activeProject?.id ?? undefined,
          },
        }),
      ),
    onSuccess: (res) => {
      queryClient.setQueryData<StandupDraftResult | null>(
        ["search", "standup", today, res.projectId ?? activeProject?.id ?? "all"],
        res,
      );
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(res.standup).catch(() => undefined);
      }
      toast.success("Standup drafted & copied to clipboard");
      setPopoverOpen(false);
      void navigate({ to: "/worklog", search: { date: today } });
    },
    onError: (err) => {
      toast.error(extractApiErrorMessage(err, "Could not draft standup"));
    },
  });

  const showBubble = bubbleVisible && activeTip !== null && !popoverOpen && !isDragging;

  useEffect(() => {
    if (showBubble) {
      syncBubbleLayoutNow();
    }
  }, [showBubble, syncBubbleLayoutNow]);

  if (!prefs.enabled) {
    return null;
  }

  const catW = isDesktop ? CAT_DESKTOP_W : CAT_MOBILE_W;
  const catH = isDesktop ? CAT_DESKTOP_H : CAT_MOBILE_H;

  const effectiveExpression: MochiExpression =
    expression === "happy" && agentState === "running"
      ? "focus"
      : expression === "happy" && agentState === "waiting"
        ? "alert"
        : expression;

  const catGraphic = (
    <div
      className="mochi-tilt w-full h-full"
      style={{ transform: dragTiltDeg !== 0 ? `rotate(${dragTiltDeg.toFixed(1)}deg)` : undefined }}
    >
      <div className="mochi-flip w-full h-full" style={{ transform: `scaleX(${facing})` }}>
        <MochiCatSvg
          expression={effectiveExpression}
          activity={activity}
          talking={showBubble}
          listening={spotify.isVibing}
          agentState={agentState}
          santaHat={santaHat}
          className="w-full h-full"
        />
      </div>
    </div>
  );

  // Viewport-clamped speech bubble rendered directly in the fixed stage (impossible to clip off-screen)
  const speechBubble = showBubble && activeTip && (
    <div
      role="status"
      aria-live="polite"
      data-mochi-bubble=""
      onMouseEnter={() => {
        hoveredRef.current = true;
        clearBubbleTimer();
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        scheduleBubbleAutoHide();
      }}
      style={{
        left: bubbleLayout.left,
        top: bubbleLayout.top,
        bottom: bubbleLayout.bottom,
        width: bubbleLayout.width,
      }}
      className="mochi-bubble pointer-events-auto fixed z-30 rounded-[14px] border border-transparent bg-[var(--surface-card)] shadow-[var(--toast-shadow)] p-3 text-left"
    >
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--accent-brand-text)]">
          Mochi · {activeTip.badge}
        </span>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={handleNextTip}
            aria-label="Next tip from Mochi"
            title="Next tip"
            className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => {
              clearBubbleTimer();
              setBubbleVisible(false);
              setExpression("happy");
            }}
            aria-label="Dismiss Mochi tip"
            title="Dismiss"
            className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      <p className="text-[12px] text-[var(--text-primary)] leading-snug">{activeTip.message}</p>

      {activeTip.action && (
        <div className="mt-2 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleRunTipAction(activeTip)}
            className="inline-flex h-7 items-center rounded-[7px] bg-[var(--accent-brand)] px-2.5 text-[11px] font-semibold text-white hover:bg-[var(--accent-brand-hover)] transition-colors cursor-pointer"
          >
            {activeTip.action.label}
          </button>
        </div>
      )}

      {/* Dynamic pointer tail always aimed straight at Mochi's center */}
      <span
        aria-hidden="true"
        style={{ left: bubbleLayout.arrowLeft - 6 }}
        className={`absolute h-3 w-3 rotate-45 rounded-[2px] bg-[var(--surface-card)] ${
          bubbleLayout.below
            ? "-top-1.5 border-l border-t border-[var(--border-default)]"
            : "-bottom-1.5 border-r border-b border-[var(--border-default)]"
        }`}
      />
    </div>
  );

  return (
    <div
      data-mochi-stage={isDesktop ? "desktop" : "mobile"}
      data-mochi-mode={prefs.position.mode}
      data-mochi-paused={tabHidden ? "true" : "false"}
      className="mochi-stage pointer-events-none fixed inset-0 z-30"
    >
      {speechBubble}
      <div
        ref={moverRef}
        data-mochi-moving="false"
        className="mochi-mover absolute top-0 left-0 inline-flex flex-col items-center"
      >
        <MochiBuddyPopover
          open={popoverOpen}
          onOpenChange={(next) => {
            if (next) {
              syncBubbleLayoutNow();
              stopWalkLoop();
              setBubbleVisible(false);
            } else {
              setBreathingOpen(false);
            }
            setPopoverOpen(next);
          }}
          expression={effectiveExpression}
          prefs={prefs}
          wellness={wellness}
          activeTip={activeTip}
          listeningLabel={
            spotify.isVibing
              ? spotify.state?.nowPlaying?.name ||
                spotify.state?.prefs.embedTitle ||
                "Spotify Focus"
              : null
          }
          onOpenSpotify={() => {
            setPopoverOpen(false);
            spotify.setPlayerOpen(true);
          }}
          agentState={agentState}
          runningCount={runningCount}
          activeJobs={activeJobs}
          waitingSessions={waitingSessions}
          approvingSessionId={
            approveSessionMutation.isPending ? (approveSessionMutation.variables?.id ?? null) : null
          }
          closingSessionId={
            closeSessionMutation.isPending ? (closeSessionMutation.variables?.id ?? null) : null
          }
          onApproveSession={(session) => approveSessionMutation.mutate(session)}
          onOpenSessionChat={(session) => {
            setPopoverOpen(false);
            void navigate({ to: "/agents", search: { tab: "devin", sessionId: session.id } });
          }}
          onCloseSession={(session) => closeSessionMutation.mutate(session)}
          onOpenLiveRuns={() => {
            setPopoverOpen(false);
            void navigate({ to: "/agents", search: { tab: "live" } });
          }}
          canSyncSources={connectedIntegrationsCount > 0}
          syncLoading={syncSourcesMutation.isPending}
          onSyncSources={() => syncSourcesMutation.mutate()}
          standupLoading={draftStandupMutation.isPending}
          onDraftStandup={() => draftStandupMutation.mutate()}
          isFestiveSeason={isFestiveSeason}
          santaHat={santaHat}
          onToggleSantaHat={() =>
            onUpdatePrefs((prev) => ({
              ...prev,
              festiveHat: prev.festiveHat === false,
            }))
          }
          breathingOpen={breathingOpen}
          onBreathingOpenChange={(next) => {
            setBreathingOpen(next);
            if (next) spotify.pauseForBreathing();
          }}
          aiAdvice={aiAdvice}
          aiLoading={aiLoading}
          aiError={aiError}
          onAskAi={() => void handleAskAi()}
          onShowFinishEarly={handleShowFinishEarly}
          onNextTip={handleNextTip}
          onLogWater={handleLogWater}
          onLogBreak={handleLogBreak}
          onToggleRoaming={() =>
            onUpdatePrefs((prev) => ({
              ...prev,
              roaming: !prev.roaming,
              position: !prev.roaming
                ? { ...prev.position, mode: "floor", yRatio: 1 }
                : prev.position,
            }))
          }
          onToggleCadence={() =>
            onUpdatePrefs((prev) => ({
              ...prev,
              cadence: prev.cadence === "active" ? "quiet" : "active",
            }))
          }
          onSelectPositionPreset={(position, roaming) => {
            stopWalkLoop();
            onUpdatePrefs((prev) => ({
              ...prev,
              position,
              roaming: typeof roaming === "boolean" ? roaming : prev.roaming,
            }));
            setExpression("happy");
            triggerTemporaryActivity("land", 460);
          }}
          onSleep={() => {
            setPopoverOpen(false);
            setBubbleVisible(false);
            onUpdatePrefs((prev) => ({ ...prev, enabled: false }));
          }}
          onRunTipAction={handleRunTipAction}
          triggerWidth={catW}
          triggerHeight={catH}
          popoverSide={popoverPlacement.side}
          popoverAlign={popoverPlacement.align}
          isDragging={isDragging}
          onTriggerClick={handleTriggerClick}
          onTriggerDoubleClick={handleTriggerDoubleClick}
          onTriggerPointerDown={handleTriggerPointerDown}
          onTriggerPointerMove={handleTriggerPointerMove}
          onTriggerPointerUp={finishDrag}
          onTriggerPointerCancel={finishDrag}
          onTriggerMouseEnter={() => {
            hoveredRef.current = true;
            if (activity === "walk") stopWalkLoop();
          }}
          onTriggerMouseLeave={() => {
            hoveredRef.current = false;
          }}
          triggerContent={catGraphic}
        />
      </div>
    </div>
  );
}
