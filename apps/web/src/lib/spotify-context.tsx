import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  SpotifyControlInput,
  SpotifyStateResult,
  SpotifyUpdatePrefsInput,
} from "@trackerdo/api-contract";
import { toast } from "@ui-sdk/react/toast";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { runApi, todayIso } from "./api-client.js";
import { API_BASE_URL } from "./auth-client.js";
import { FEATURE_FLAGS } from "./feature-flags.js";

export interface FocusSprintState {
  active: boolean;
  paused: boolean;
  totalSeconds: number;
  remainingSeconds: number;
  taskId: string | null;
  taskTitle: string | null;
  startedAt: number | null;
}

export interface SpotifyTargetLinks {
  embedUrl: string | null;
  webUrl: string;
  appUri: string;
  label: string;
}

export function resolveSpotifyTargetLinks(
  uriOrUrl: string | null | undefined,
  fallbackLabel = "Spotify",
): SpotifyTargetLinks | null {
  const raw = uriOrUrl?.trim();
  if (!raw) return null;
  const uriMatch = /^spotify:(track|album|playlist|episode|show):([A-Za-z0-9]+)$/i.exec(raw);
  if (uriMatch) {
    const type = uriMatch[1]?.toLowerCase() ?? "track";
    const id = uriMatch[2] ?? "";
    return {
      embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0`,
      webUrl: `https://open.spotify.com/${type}/${id}`,
      appUri: `spotify:${type}:${id}`,
      label: fallbackLabel,
    };
  }
  try {
    const u = new URL(raw);
    if (u.hostname === "open.spotify.com" || u.hostname === "play.spotify.com") {
      const parts = u.pathname
        .split("/")
        .filter(Boolean)
        .filter((s) => !/^intl-[a-z-]+$/i.test(s) && s !== "embed");
      const type = parts[0]?.toLowerCase();
      const id = parts[1];
      if (
        type &&
        id &&
        ["track", "album", "playlist", "episode", "show"].includes(type) &&
        /^[A-Za-z0-9]+$/.test(id)
      ) {
        return {
          embedUrl: `https://open.spotify.com/embed/${type}/${id}?utm_source=generator&theme=0`,
          webUrl: `https://open.spotify.com/${type}/${id}`,
          appUri: `spotify:${type}:${id}`,
          label: fallbackLabel,
        };
      }
    }
  } catch {
    // ignore non-URL values
  }
  return null;
}

export interface SpotifyContextValue {
  state: SpotifyStateResult | undefined;
  isLoading: boolean;
  isPlaying: boolean;
  isVibing: boolean;
  hasActiveDevice: boolean;
  noDeviceFallback: boolean;
  activeTarget: SpotifyTargetLinks;
  selectTarget: (uriOrUrl?: string | null, label?: string) => void;
  playerOpen: boolean;
  setPlayerOpen: (open: boolean) => void;
  sprint: FocusSprintState;
  startFocusSprint: (opts?: {
    minutes?: number;
    taskId?: string | null;
    taskTitle?: string | null;
  }) => void;
  toggleSprintPause: () => void;
  stopFocusSprint: (opts?: { logToWorklog?: boolean }) => Promise<void>;
  controlPlayback: (input: SpotifyControlInput) => Promise<void>;
  updatePrefs: (input: SpotifyUpdatePrefsInput) => Promise<void>;
  logCurrentToWorklog: (opts?: {
    kind?: "track" | "podcast_timestamp" | "focus_sprint";
    focusMinutes?: number;
    addHoursToWorklog?: boolean;
  }) => Promise<void>;
  pauseForBreathing: () => void;
  connectSpotifyOAuthUrl: string;
  isControlling: boolean;
  isLogging: boolean;
  isSavingPrefs: boolean;
  refetchState: () => void;
}

const DEFAULT_SPRINT: FocusSprintState = {
  active: false,
  paused: false,
  totalSeconds: 25 * 60,
  remainingSeconds: 25 * 60,
  taskId: null,
  taskTitle: null,
  startedAt: null,
};

const SpotifyContext = createContext<SpotifyContextValue | null>(null);

function playCompletionChime(): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.36);
    });
  } catch {
    // Ignore audio context autoplay restrictions
  }
}

export function SpotifyProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [playerOpen, setPlayerOpen] = useState(false);
  const [noDeviceFallback, setNoDeviceFallback] = useState(false);
  const [targetOverride, setTargetOverride] = useState<SpotifyTargetLinks | null>(null);
  const [sprint, setSprint] = useState<FocusSprintState>(DEFAULT_SPRINT);
  const [tabHidden, setTabHidden] = useState(() =>
    typeof document !== "undefined" ? document.hidden : false,
  );
  const completionHandledRef = useRef(false);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVis = () => setTabHidden(document.hidden);
    const onFocus = () => {
      void queryClient.invalidateQueries({ queryKey: ["spotify", "state"] });
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onFocus);
    };
  }, [queryClient]);

  const sprintTaskTitle = sprint.active ? (sprint.taskTitle ?? undefined) : undefined;

  const stateQuery = useQuery({
    queryKey: ["spotify", "state"],
    queryFn: () =>
      runApi((api) =>
        api.spotify.state({
          query: sprintTaskTitle ? { taskTitle: sprintTaskTitle } : {},
        }),
      ),
    staleTime: 8_000,
    refetchInterval: (query) => {
      if (tabHidden) return false;
      const data = query.state.data;
      if (data?.authMode === "oauth") return data.nowPlaying?.isPlaying ? 10_000 : 25_000;
      return false;
    },
  });

  const controlMutation = useMutation({
    mutationFn: (payload: SpotifyControlInput) => runApi((api) => api.spotify.control({ payload })),
    onSuccess: (_data, variables) => {
      setNoDeviceFallback(false);
      if (variables.action === "transfer") {
        const target = stateQuery.data?.devices.find((d) => d.id === variables.deviceId);
        toast.success(target ? `Switched playback to ${target.name}` : "Switched Spotify device");
      }
      window.setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: ["spotify", "state"] });
      }, 450);
    },
    onError: (err, variables) => {
      const msg = err instanceof Error ? err.message : "Spotify playback command failed";
      if (/volume_control_disallow|cannot control.*volume/i.test(msg)) {
        toast.info("This Spotify device doesn't allow remote volume control");
        return;
      }
      if (/no active.*device|premium is required|404|403/i.test(msg)) {
        if (variables.uri) {
          const parsed = resolveSpotifyTargetLinks(variables.uri);
          if (parsed) setTargetOverride(parsed);
        }
        setNoDeviceFallback(true);
        setPlayerOpen(true);
        toast.info("No active Spotify device — open Spotify Web or the Spotify App");
        return;
      }
      toast.error(msg);
    },
  });

  const prefsMutation = useMutation({
    mutationFn: (payload: SpotifyUpdatePrefsInput) =>
      runApi((api) => api.spotify.updatePrefs({ payload })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["spotify", "state"] });
      if (FEATURE_FLAGS.team) {
        void queryClient.invalidateQueries({ queryKey: ["spotify", "team-vibes"] });
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not update Spotify preferences");
    },
  });

  const logSessionMutation = useMutation({
    mutationFn: (
      payload: Parameters<typeof runApi>[0] extends never
        ? never
        : {
            date: string;
            kind: "track" | "podcast_timestamp" | "focus_sprint";
            trackName: string;
            artists?: string;
            playlistName?: string;
            externalUrl?: string | null;
            timestampSec?: number;
            focusMinutes?: number;
            taskId?: string | null;
            taskTitle?: string | null;
            appendToWorklog?: boolean;
            addHoursToWorklog?: boolean;
          },
    ) => runApi((api) => api.spotify.logSession({ payload })),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["worklogs"] });
      void queryClient.invalidateQueries({ queryKey: ["spotify", "insights"] });
      if (FEATURE_FLAGS.team) {
        void queryClient.invalidateQueries({ queryKey: ["spotify", "team-vibes"] });
      }
      if (res.worklogUpdated) {
        toast.success("Logged to today's worklog");
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not log Spotify session");
    },
  });

  const state = stateQuery.data;
  const isPlaying = Boolean(state?.nowPlaying?.isPlaying);
  const hasActiveDevice = Boolean(
    (state?.devices.length ?? 0) > 0 || (state?.nowPlaying && !state.nowPlaying.recentlyPlayed),
  );
  const isVibing = isPlaying || (sprint.active && !sprint.paused);

  useEffect(() => {
    if (hasActiveDevice) {
      setNoDeviceFallback(false);
    }
  }, [hasActiveDevice]);

  const activeTarget = useMemo<SpotifyTargetLinks>(() => {
    if (targetOverride) return targetOverride;
    const npLinks = resolveSpotifyTargetLinks(
      state?.nowPlaying?.uri ?? state?.nowPlaying?.externalUrl,
      state?.nowPlaying?.name || "Now Playing",
    );
    if (npLinks) return npLinks;
    const prefLinks = resolveSpotifyTargetLinks(
      state?.prefs.embedUri ?? state?.prefs.embedOpenUrl,
      state?.prefs.embedTitle || "Focus Playlist",
    );
    if (prefLinks) return prefLinks;
    return {
      embedUrl: state?.prefs.embedUrl ?? null,
      webUrl: "https://open.spotify.com",
      appUri: "spotify:",
      label: "Spotify",
    };
  }, [targetOverride, state]);

  const selectTarget = useCallback((uriOrUrl?: string | null, label?: string) => {
    if (uriOrUrl) {
      const parsed = resolveSpotifyTargetLinks(uriOrUrl, label || "Spotify");
      if (parsed) setTargetOverride(parsed);
    }
    setNoDeviceFallback(true);
    setPlayerOpen(true);
  }, []);

  const logCurrentToWorklog = useCallback(
    async (opts?: {
      kind?: "track" | "podcast_timestamp" | "focus_sprint";
      focusMinutes?: number;
      addHoursToWorklog?: boolean;
    }) => {
      const np = state?.nowPlaying;
      const trackName = np?.name || state?.prefs.embedTitle || "Deep Focus Playlist";
      const artists = np?.artists || "Spotify Focus";
      const externalUrl = np?.externalUrl ?? state?.prefs.embedOpenUrl ?? null;
      const kind = opts?.kind ?? (np?.itemType === "episode" ? "podcast_timestamp" : "track");
      const timestampSec = np && np.progressMs > 0 ? Math.floor(np.progressMs / 1000) : 0;

      await logSessionMutation.mutateAsync({
        date: todayIso(),
        kind,
        trackName,
        artists,
        playlistName: state?.prefs.embedTitle ?? undefined,
        externalUrl,
        timestampSec,
        focusMinutes: opts?.focusMinutes ?? 0,
        taskId: sprint.taskId,
        taskTitle: sprint.taskTitle,
        appendToWorklog: true,
        addHoursToWorklog: Boolean(opts?.addHoursToWorklog),
      });
    },
    [state, sprint.taskId, sprint.taskTitle, logSessionMutation],
  );

  // Focus Sprint countdown tick
  useEffect(() => {
    if (!sprint.active || sprint.paused) return;
    const id = window.setInterval(() => {
      setSprint((prev) => {
        if (!prev.active || prev.paused) return prev;
        if (prev.remainingSeconds <= 1) {
          return { ...prev, remainingSeconds: 0, active: false, paused: false };
        }
        return { ...prev, remainingSeconds: prev.remainingSeconds - 1 };
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [sprint.active, sprint.paused]);

  // Handle sprint completion side-effects cleanly once
  useEffect(() => {
    if (sprint.active) {
      completionHandledRef.current = false;
      return;
    }
    if (sprint.startedAt && sprint.remainingSeconds === 0 && !completionHandledRef.current) {
      completionHandledRef.current = true;
      playCompletionChime();
      const completedMins = Math.max(1, Math.round(sprint.totalSeconds / 60));
      toast.success(
        sprint.taskTitle
          ? `${completedMins}m Focus Sprint done on "${sprint.taskTitle}"!`
          : `${completedMins}m Focus Sprint complete!`,
      );
      if (state?.authMode === "oauth" && state.canControlPlayback && state.nowPlaying?.isPlaying) {
        void controlMutation.mutateAsync({ action: "pause" }).catch(() => undefined);
      }
      void logCurrentToWorklog({
        kind: "focus_sprint",
        focusMinutes: completedMins,
        addHoursToWorklog: true,
      }).catch(() => undefined);
    }
  }, [sprint, state, controlMutation, logCurrentToWorklog]);

  const startFocusSprint = useCallback(
    (opts?: { minutes?: number; taskId?: string | null; taskTitle?: string | null }) => {
      const minutes = Math.max(5, Math.min(120, opts?.minutes ?? 25));
      const totalSeconds = minutes * 60;
      completionHandledRef.current = false;
      setSprint({
        active: true,
        paused: false,
        totalSeconds,
        remainingSeconds: totalSeconds,
        taskId: opts?.taskId ?? null,
        taskTitle: opts?.taskTitle ?? null,
        startedAt: Date.now(),
      });

      if (state?.authMode === "oauth" && state.canControlPlayback && hasActiveDevice) {
        const uri = state.prefs.embedUri;
        void controlMutation
          .mutateAsync(uri ? { action: "play_uri", uri } : { action: "play" })
          .catch(() => {
            setPlayerOpen(true);
          });
      } else {
        setPlayerOpen(true);
      }

      toast.info(
        opts?.taskTitle
          ? `Started ${minutes}m Focus Sprint on "${opts.taskTitle}"`
          : `Started ${minutes}m Focus Sprint`,
      );
    },
    [state, hasActiveDevice, controlMutation],
  );

  const toggleSprintPause = useCallback(() => {
    setSprint((prev) => {
      if (!prev.active) return prev;
      const nextPaused = !prev.paused;
      if (state?.authMode === "oauth" && state.canControlPlayback) {
        void controlMutation
          .mutateAsync({ action: nextPaused ? "pause" : "play" })
          .catch(() => undefined);
      }
      return { ...prev, paused: nextPaused };
    });
  }, [state, controlMutation]);

  const stopFocusSprint = useCallback(
    async (opts?: { logToWorklog?: boolean }) => {
      const elapsedSec = Math.max(0, sprint.totalSeconds - sprint.remainingSeconds);
      const elapsedMin = Math.max(1, Math.round(elapsedSec / 60));
      const shouldLog = Boolean(opts?.logToWorklog) && elapsedSec >= 30;
      setSprint(DEFAULT_SPRINT);
      if (shouldLog) {
        await logCurrentToWorklog({
          kind: "focus_sprint",
          focusMinutes: elapsedMin,
          addHoursToWorklog: true,
        });
      }
    },
    [sprint, logCurrentToWorklog],
  );

  const pauseForBreathing = useCallback(() => {
    if (!state?.prefs.autoPauseOnBreathing) return;
    if (state.authMode === "oauth" && state.canControlPlayback && state.nowPlaying?.isPlaying) {
      void controlMutation.mutateAsync({ action: "pause" }).catch(() => undefined);
    }
  }, [state, controlMutation]);

  const controlPlayback = useCallback(
    async (input: SpotifyControlInput) => {
      if (state?.authMode === "oauth" && !hasActiveDevice && input.action !== "transfer") {
        if (input.uri) {
          const parsed = resolveSpotifyTargetLinks(input.uri);
          if (parsed) setTargetOverride(parsed);
        }
        setNoDeviceFallback(true);
        setPlayerOpen(true);
        toast.info("No active Spotify device — open Spotify Web or the Spotify App");
        return;
      }
      const fallbackDeviceId =
        !input.deviceId &&
        input.action !== "transfer" &&
        state?.devices.length &&
        !state.devices.some((d) => d.isActive)
          ? state.devices[0]?.id
          : undefined;
      await controlMutation.mutateAsync(
        fallbackDeviceId ? { ...input, deviceId: fallbackDeviceId } : input,
      );
    },
    [state?.authMode, state?.devices, hasActiveDevice, controlMutation],
  );

  const updatePrefs = useCallback(
    async (input: SpotifyUpdatePrefsInput) => {
      setTargetOverride(null);
      await prefsMutation.mutateAsync(input);
    },
    [prefsMutation],
  );

  const refetchState = useCallback(() => {
    void stateQuery.refetch();
  }, [stateQuery]);

  // Expose lightweight WebMCP / agent bridge on window for agentic control
  useEffect(() => {
    if (typeof window === "undefined") return;
    (window as unknown as Record<string, unknown>).__TRACKERDO_SPOTIFY__ = {
      getState: () => state ?? null,
      getSprint: () => sprint,
      startFocusSprint,
      stopFocusSprint,
      controlPlayback,
      logCurrentToWorklog,
      openPlayer: () => setPlayerOpen(true),
    };
    return () => {
      delete (window as unknown as Record<string, unknown>).__TRACKERDO_SPOTIFY__;
    };
  }, [state, sprint, startFocusSprint, stopFocusSprint, controlPlayback, logCurrentToWorklog]);

  const value = useMemo<SpotifyContextValue>(
    () => ({
      state,
      isLoading: stateQuery.isLoading,
      isPlaying,
      isVibing,
      hasActiveDevice,
      noDeviceFallback,
      activeTarget,
      selectTarget,
      playerOpen,
      setPlayerOpen,
      sprint,
      startFocusSprint,
      toggleSprintPause,
      stopFocusSprint,
      controlPlayback,
      updatePrefs,
      logCurrentToWorklog,
      pauseForBreathing,
      connectSpotifyOAuthUrl: `${API_BASE_URL}/api/v1/integrations/oauth/spotify/start`,
      isControlling: controlMutation.isPending,
      isLogging: logSessionMutation.isPending,
      isSavingPrefs: prefsMutation.isPending,
      refetchState,
    }),
    [
      state,
      stateQuery.isLoading,
      isPlaying,
      isVibing,
      hasActiveDevice,
      noDeviceFallback,
      activeTarget,
      selectTarget,
      playerOpen,
      sprint,
      startFocusSprint,
      toggleSprintPause,
      stopFocusSprint,
      controlPlayback,
      updatePrefs,
      logCurrentToWorklog,
      pauseForBreathing,
      controlMutation.isPending,
      logSessionMutation.isPending,
      prefsMutation.isPending,
      refetchState,
    ],
  );

  return <SpotifyContext.Provider value={value}>{children}</SpotifyContext.Provider>;
}

export function useSpotify(): SpotifyContextValue {
  const ctx = useContext(SpotifyContext);
  if (!ctx) {
    throw new Error("useSpotify must be used inside SpotifyProvider");
  }
  return ctx;
}
