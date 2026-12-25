import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { Input } from "@ui-sdk/react/input";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from "@ui-sdk/react/popover";
import {
  Slider,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/react/slider";
import { toast } from "@ui-sdk/react/toast";
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  Clock,
  Disc3,
  ExternalLink,
  Globe,
  Headphones,
  Laptop,
  Pause,
  Play,
  Podcast,
  RefreshCw,
  SkipBack,
  SkipForward,
  Smartphone,
  Speaker,
  Square,
  Users,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { FEATURE_FLAGS } from "../../lib/feature-flags.js";
import { useSpotify } from "../../lib/spotify-context.js";

function formatMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function SpotifyGlyph({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.58 14.42a.75.75 0 0 1-1.03.25c-2.82-1.72-6.37-2.11-10.56-1.15a.75.75 0 1 1-.33-1.46c4.58-1.05 8.5-.6 11.67 1.33.36.22.47.68.25 1.03Zm1.22-2.72a.94.94 0 0 1-1.29.31c-3.23-1.98-8.15-2.56-11.97-1.4a.94.94 0 0 1-.54-1.8c4.36-1.32 9.78-.68 13.49 1.6.44.27.58.85.31 1.29Zm.11-2.84C14.04 8.56 7.66 8.35 3.96 9.47a1.12 1.12 0 1 1-.65-2.15c4.25-1.29 11.3-1.04 15.76 1.61a1.12 1.12 0 0 1-1.16 1.93Z" />
    </svg>
  );
}

function DeviceTypeIcon({ type, className = "size-3.5" }: { type: string; className?: string }) {
  const t = type.toLowerCase();
  if (t.includes("phone")) {
    return (
      <Smartphone className={className} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
    );
  }
  if (t.includes("computer") || t.includes("laptop")) {
    return (
      <Laptop className={className} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
    );
  }
  return (
    <Speaker className={className} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
  );
}

function SpotifyControllerBody({ onClose }: { onClose?: () => void }) {
  const {
    state,
    isPlaying,
    hasActiveDevice,
    noDeviceFallback,
    activeTarget,
    selectTarget,
    sprint,
    startFocusSprint,
    toggleSprintPause,
    stopFocusSprint,
    controlPlayback,
    updatePrefs,
    logCurrentToWorklog,
    connectSpotifyOAuthUrl,
    isControlling,
    isLogging,
    isSavingPrefs,
    refetchState,
  } = useSpotify();

  const [urlInput, setUrlInput] = useState("");
  const [liveProgressMs, setLiveProgressMs] = useState(0);
  const [devicesOpen, setDevicesOpen] = useState(false);

  const np = state?.nowPlaying ?? null;
  const prefs = state?.prefs;
  const isOAuth = state?.authMode === "oauth";
  const devices = state?.devices ?? [];
  const activeDevice = devices.find((d) => d.isActive) ?? devices[0] ?? null;
  const serverVolume = activeDevice?.volumePercent ?? np?.volumePercent ?? null;
  const [draftVolume, setDraftVolume] = useState<number>(serverVolume ?? 50);
  const lastNonZeroVolumeRef = useRef<number>(serverVolume && serverVolume > 0 ? serverVolume : 50);

  useEffect(() => {
    if (typeof serverVolume === "number") {
      setDraftVolume(serverVolume);
      if (serverVolume > 0) {
        lastNonZeroVolumeRef.current = serverVolume;
      }
    }
  }, [serverVolume]);

  const commitVolume = (nextVol: number, deviceId?: string) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextVol)));
    setDraftVolume(clamped);
    if (clamped > 0) lastNonZeroVolumeRef.current = clamped;
    void controlPlayback({
      action: "volume",
      volumePercent: clamped,
      ...(deviceId ? { deviceId } : activeDevice?.id ? { deviceId: activeDevice.id } : {}),
    });
  };

  useEffect(() => {
    setLiveProgressMs(np?.progressMs ?? 0);
  }, [np?.progressMs]);

  useEffect(() => {
    if (!np?.isPlaying || !np.durationMs) return;
    const id = window.setInterval(() => {
      setLiveProgressMs((prev) => Math.min(np.durationMs, prev + 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [np?.isPlaying, np?.durationMs]);

  const handleSaveUrl = async (e: FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    await updatePrefs({ spotifyUrl: urlInput.trim() });
    setUrlInput("");
    toast.success("Focus soundtrack updated");
  };

  const progressPct =
    np && np.durationMs > 0 ? Math.min(100, (liveProgressMs / np.durationMs) * 100) : 0;

  const activePresetId = prefs?.focusPresets.find((p) => p.url === prefs.embedOpenUrl)?.id ?? null;

  return (
    <div className="space-y-3">
      {/* Top Status Bar */}
      <div className="flex items-center justify-between gap-2 px-1 pt-0.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
            <SpotifyGlyph className="size-3.5" />
          </span>
          <div className="min-w-0">
            <div className="text-xs font-bold text-[var(--text-primary)] tracking-[-0.015em] truncate">
              {isOAuth ? state?.displayName || "Spotify" : "Spotify Focus"}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] truncate">
              {isOAuth
                ? state?.canControlPlayback
                  ? "Spotify Connect ready"
                  : "Free account · Now Playing sync"
                : "Connect Spotify OAuth for live playback"}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {isOAuth && (
            <button
              type="button"
              onClick={refetchState}
              aria-label="Refresh Spotify status"
              className="inline-flex size-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <RefreshCw
                className="size-3.5"
                strokeWidth={1.75}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Spotify player"
              className="inline-flex size-7 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              <X className="size-3.5" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Hero Now Playing Surface (concentric 12px inside 20px popover with 8px padding) */}
      <div className="rounded-[12px] bg-[var(--surface-subtle)] p-2.5 space-y-2.5">
        {np ? (
          <>
            <div className="flex items-center gap-3 min-w-0">
              {np.albumImageUrl ? (
                <img
                  src={np.albumImageUrl}
                  alt={np.albumName || np.name}
                  width={52}
                  height={52}
                  className="size-[52px] shrink-0 rounded-[8px] object-cover outline outline-1 -outline-offset-1 outline-[var(--image-outline)]"
                />
              ) : (
                <div className="flex size-[52px] shrink-0 items-center justify-center rounded-[8px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  <Disc3
                    className="size-6"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  {np.itemType === "episode" && (
                    <Podcast
                      className="size-3.5 shrink-0 text-[var(--accent-brand)]"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  )}
                  <a
                    href={np.externalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate text-[13px] font-semibold text-[var(--text-primary)] hover:underline"
                  >
                    {np.name}
                  </a>
                </div>
                <div className="truncate text-xs text-[var(--text-secondary)]">{np.artists}</div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                  <span>
                    {np.recentlyPlayed
                      ? "Recently played"
                      : np.deviceName
                        ? np.deviceName
                        : isPlaying
                          ? "Playing"
                          : "Paused"}
                  </span>
                  {np.volumePercent !== null && (
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <Volume2
                        className="size-3 rtl:-scale-x-100"
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      {np.volumePercent}%
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Progress bar */}
            {np.durationMs > 0 && (
              <div className="space-y-1">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-[width] duration-300"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  <span>{formatMs(liveProgressMs)}</span>
                  <span>{formatMs(np.durationMs)}</span>
                </div>
              </div>
            )}

            {/* Transport Controls (LTR playback icons never flip) */}
            {state?.canControlPlayback && hasActiveDevice && (
              <div className="flex items-center justify-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={isControlling}
                  onClick={() => void controlPlayback({ action: "previous" })}
                  aria-label="Previous track"
                  data-agent-action="spotify-previous"
                  className="inline-flex size-8 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent]"
                >
                  <SkipBack
                    className="size-4"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </button>
                <button
                  type="button"
                  disabled={isControlling}
                  onClick={() => void controlPlayback({ action: isPlaying ? "pause" : "play" })}
                  aria-label={isPlaying ? "Pause Spotify" : "Play Spotify"}
                  data-agent-action="spotify-toggle-play"
                  className="inline-flex size-9 items-center justify-center rounded-full bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-40 active:scale-95 transition-[background-color,transform] duration-150 cursor-pointer [-webkit-tap-highlight-color:transparent]"
                >
                  {isPlaying ? (
                    <Pause
                      className="size-4 fill-current"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  ) : (
                    <Play
                      className="size-4 fill-current translate-x-[1.5px]"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  )}
                </button>
                <button
                  type="button"
                  disabled={isControlling}
                  onClick={() => void controlPlayback({ action: "next" })}
                  aria-label="Next track"
                  data-agent-action="spotify-next"
                  className="inline-flex size-8 items-center justify-center rounded-[8px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent]"
                >
                  <SkipForward
                    className="size-4"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              {prefs?.embedImageUrl ? (
                <img
                  src={prefs.embedImageUrl}
                  alt={prefs.embedTitle || "Spotify playlist"}
                  width={44}
                  height={44}
                  className="size-11 shrink-0 rounded-[8px] object-cover outline outline-1 -outline-offset-1 outline-[var(--image-outline)]"
                />
              ) : (
                <div className="flex size-11 shrink-0 items-center justify-center rounded-[8px] bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                  <Headphones
                    className="size-5"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </div>
              )}
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                  {prefs?.embedTitle || "Pick a Focus Soundtrack"}
                </div>
                <div className="truncate text-[11px] text-[var(--text-muted)]">
                  Connect Spotify or open in Spotify Web / App
                </div>
              </div>
            </div>
            {prefs?.embedOpenUrl && (
              <a
                href={prefs.embedOpenUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Open in Spotify"
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-[7px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <ExternalLink
                  className="size-3.5"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              </a>
            )}
          </div>
        )}

        {/* Spotify Connect Device Switcher when devices are available */}
        {isOAuth && devices.length > 0 && (
          <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-1.5 space-y-1.5">
            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                aria-expanded={devicesOpen}
                data-agent-action="spotify-toggle-devices"
                onClick={() => {
                  const next = !devicesOpen;
                  setDevicesOpen(next);
                  if (next) refetchState();
                }}
                className="flex flex-1 min-w-0 items-center justify-between gap-2 rounded-[7px] px-2 py-1 text-left text-[11px] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span
                    aria-hidden="true"
                    className={`size-1.5 shrink-0 rounded-full ${
                      activeDevice?.isActive ? "bg-emerald-500" : "bg-amber-400"
                    }`}
                  />
                  <DeviceTypeIcon
                    type={activeDevice?.type ?? "Speaker"}
                    className="size-3.5 shrink-0 text-[var(--text-secondary)]"
                  />
                  <span className="truncate font-semibold text-[var(--text-primary)]">
                    {activeDevice?.name ?? "Select device"}
                  </span>
                </span>
                <span className="inline-flex items-center gap-1 shrink-0 text-[11px] font-medium text-[var(--text-muted)]">
                  <span>{devices.length > 1 ? `Switch (${devices.length})` : "Devices"}</span>
                  <ChevronDown
                    className={`size-3 transition-transform duration-150 ${devicesOpen ? "rotate-180" : ""}`}
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </span>
              </button>
              <a
                href={activeTarget.webUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="Open in Spotify Web"
                aria-label="Open in Spotify Web"
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors"
              >
                <Globe
                  className="size-3.5"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              </a>
            </div>

            {state?.canControlPlayback && typeof serverVolume === "number" && (
              <div
                data-drawer-no-drag
                className="flex items-center gap-2 border-t border-[var(--border-subtle)] px-1.5 pt-1.5"
              >
                <button
                  type="button"
                  disabled={isControlling}
                  onClick={() =>
                    commitVolume(draftVolume > 0 ? 0 : lastNonZeroVolumeRef.current || 50)
                  }
                  aria-label={draftVolume === 0 ? "Unmute Spotify device" : "Mute Spotify device"}
                  data-agent-action="spotify-toggle-mute"
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent]"
                >
                  {draftVolume === 0 ? (
                    <VolumeX
                      className="size-3.5 rtl:-scale-x-100"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  ) : draftVolume < 50 ? (
                    <Volume1
                      className="size-3.5 rtl:-scale-x-100"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  ) : (
                    <Volume2
                      className="size-3.5 rtl:-scale-x-100"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  )}
                </button>
                <Slider
                  value={draftVolume}
                  min={0}
                  max={100}
                  step={1}
                  disabled={isControlling}
                  onValueChange={(val) => {
                    const next = Array.isArray(val) ? (val[0] ?? 0) : val;
                    setDraftVolume(next);
                  }}
                  onValueCommit={(val) => {
                    const next = Array.isArray(val) ? (val[0] ?? 0) : val;
                    commitVolume(next);
                  }}
                  className="flex-1 min-w-0"
                >
                  <SliderControl className="relative flex h-6 w-full touch-none select-none items-center cursor-pointer">
                    <SliderTrack className="relative h-1.5 w-full rounded-full bg-[var(--surface-muted)]">
                      <SliderIndicator className="absolute inset-y-0 rounded-full bg-emerald-500" />
                      <SliderThumb
                        aria-label={`Volume for ${activeDevice?.name ?? "Spotify device"}`}
                        className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 rtl:translate-x-1/2 size-3.5 rounded-full bg-[var(--btn-primary-bg)] border-2 border-[var(--surface-card)] shadow-[var(--shadow-border)] transition-transform duration-100 data-[dragging]:scale-115 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--accent-brand)]"
                      />
                    </SliderTrack>
                  </SliderControl>
                </Slider>
                <span className="w-8 shrink-0 text-right font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  {draftVolume}%
                </span>
              </div>
            )}

            {devicesOpen && (
              <div className="border-t border-[var(--border-subtle)] pt-1.5 space-y-1 max-h-36 overflow-y-auto overscroll-contain">
                {devices.map((device) => (
                  <button
                    key={device.id}
                    type="button"
                    disabled={isControlling || !state?.canControlPlayback}
                    onClick={() => {
                      if (!device.isActive) {
                        void controlPlayback({ action: "transfer", deviceId: device.id });
                      }
                      setDevicesOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 text-left text-xs transition-colors cursor-pointer disabled:opacity-50 ${
                      device.isActive
                        ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-semibold"
                        : "text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <DeviceTypeIcon type={device.type} className="size-3.5 shrink-0" />
                      <span className="truncate">{device.name}</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 shrink-0 font-mono text-[11px] tabular-nums">
                      {typeof device.volumePercent === "number" && (
                        <span className="text-[var(--text-muted)]">{device.volumePercent}%</span>
                      )}
                      {device.isActive ? (
                        <span className="inline-flex items-center gap-0.5">
                          <Check
                            className="size-3"
                            strokeWidth={2.5}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span>Active</span>
                        </span>
                      ) : (
                        <span className="text-[var(--text-muted)]">{device.type}</span>
                      )}
                    </span>
                  </button>
                ))}
                <div className="flex items-center justify-between gap-2 px-2 pt-1 text-[11px] text-[var(--text-muted)]">
                  <span>Open Spotify elsewhere to see more</span>
                  <button
                    type="button"
                    onClick={refetchState}
                    className="font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
                  >
                    Refresh
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* No-active-device launcher: Spotify Web / Spotify App */}
        {isOAuth && (!hasActiveDevice || noDeviceFallback) && (
          <div className="rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                No active Spotify device
              </span>
              <button
                type="button"
                onClick={refetchState}
                className="font-mono text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline cursor-pointer"
              >
                Re-check
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-[9px] bg-[var(--surface-muted)] p-0.5">
              <a
                href={activeTarget.webUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1.5 rounded-[7px] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-card)] hover:shadow-[var(--shadow-border)] transition-all"
              >
                <Globe
                  className="size-3 shrink-0"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>Spotify Web</span>
              </a>
              <a
                href={activeTarget.appUri}
                className="inline-flex items-center justify-center gap-1.5 rounded-[7px] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-card)] hover:shadow-[var(--shadow-border)] transition-all"
              >
                <Laptop
                  className="size-3 shrink-0"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>Open App</span>
              </a>
            </div>
          </div>
        )}
      </div>

      {/* Focus Sprint Bar */}
      <div className="rounded-[12px] border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/70 p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <Clock
              className="size-3.5 shrink-0 text-[var(--accent-brand)]"
              strokeWidth={2}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
              {sprint.active
                ? sprint.taskTitle
                  ? `Focus · ${sprint.taskTitle}`
                  : "Focus Sprint"
                : "Focus Sprint"}
            </span>
          </div>
          {sprint.active ? (
            <span className="rounded-full bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)] tabular-nums">
              {formatCountdown(sprint.remainingSeconds)}
            </span>
          ) : (
            <span className="text-[11px] text-[var(--text-muted)]">Auto-logs to worklog</span>
          )}
        </div>

        {sprint.active ? (
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={toggleSprintPause}
              className="inline-flex items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] ps-2.5 pe-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
            >
              {sprint.paused ? (
                <Play
                  className="size-3.5 translate-x-[1px]"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              ) : (
                <Pause
                  className="size-3.5"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              )}
              <span>{sprint.paused ? "Resume" : "Pause"}</span>
            </button>
            <button
              type="button"
              onClick={() => void stopFocusSprint({ logToWorklog: true })}
              className="inline-flex items-center justify-center gap-1.5 rounded-[8px] border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] ps-2.5 pe-3 py-1.5 text-xs font-semibold text-[var(--accent-brand-text)] hover:opacity-90 transition-opacity cursor-pointer"
            >
              <Square className="size-3" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
              <span>Finish &amp; Log</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              data-agent-action="spotify-start-sprint-25"
              onClick={() => startFocusSprint({ minutes: 25 })}
              className="rounded-[8px] border border-[var(--accent-brand)]/30 bg-[var(--accent-brand-soft)] px-2 py-1.5 text-xs font-semibold text-[var(--accent-brand-text)] hover:opacity-90 transition-opacity cursor-pointer tabular-nums"
            >
              25m Sprint
            </button>
            <button
              type="button"
              data-agent-action="spotify-start-sprint-50"
              onClick={() => startFocusSprint({ minutes: 50 })}
              className="rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer tabular-nums"
            >
              50m Deep
            </button>
            <button
              type="button"
              disabled={isLogging}
              data-agent-action="spotify-log-worklog"
              onClick={() => void logCurrentToWorklog()}
              className="inline-flex items-center justify-center gap-1 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] ps-2 pe-2.5 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-40 transition-colors cursor-pointer"
            >
              <BookmarkPlus
                className="size-3.5 shrink-0"
                strokeWidth={2}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              <span className="truncate">{np?.itemType === "episode" ? "Timestamp" : "Log"}</span>
            </button>
          </div>
        )}
      </div>

      {/* Concentric Focus Presets Switcher (10px outer, 4px pad -> 6px pills) */}
      {prefs && prefs.focusPresets.length > 0 && (
        <div className="space-y-1.5">
          <div className="grid grid-cols-3 gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1">
            {prefs.focusPresets.map((preset) => {
              const active = activePresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={isSavingPrefs}
                  onClick={() => {
                    void updatePrefs({ activePresetId: preset.id });
                    if (isOAuth && state?.canControlPlayback && hasActiveDevice) {
                      void controlPlayback({ action: "play_uri", uri: preset.uri });
                    } else {
                      selectTarget(preset.uri, preset.label);
                    }
                  }}
                  className={`rounded-[6px] px-2 py-1 text-[11px] font-semibold transition-all cursor-pointer truncate ${
                    active
                      ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* User's Spotify Playlists when OAuth Connected */}
      {isOAuth && state && state.playlists.length > 0 && (
        <div className="space-y-1">
          <div className="mono-label px-1">YOUR PLAYLISTS</div>
          <div className="max-h-32 overflow-y-auto overscroll-contain space-y-1 pe-0.5">
            {state.playlists.map((pl) => (
              <button
                key={pl.id}
                type="button"
                onClick={() => {
                  if (state.canControlPlayback && hasActiveDevice) {
                    void controlPlayback({ action: "play_uri", uri: pl.uri });
                  } else {
                    selectTarget(pl.uri, pl.name);
                  }
                }}
                className="w-full flex items-center justify-between gap-2 rounded-[8px] px-2 py-1.5 text-left text-xs hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
              >
                <span className="truncate font-medium text-[var(--text-primary)]">{pl.name}</span>
                <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                  {pl.trackCount}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Custom Spotify Playlist / Track / Podcast URL Input */}
      <form onSubmit={(e) => void handleSaveUrl(e)} className="flex items-center gap-1.5">
        <Input
          aria-label="Spotify playlist, track, or podcast URL"
          placeholder="Paste Spotify playlist/track URL…"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          className="h-8 flex-1 min-w-0 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
        />
        <button
          type="submit"
          disabled={isSavingPrefs || !urlInput.trim()}
          className="h-8 shrink-0 rounded-[8px] bg-[var(--btn-primary-bg)] px-2.5 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-40 transition-colors cursor-pointer"
        >
          Load
        </button>
      </form>

      {/* Compact Footer Preferences & OAuth Link */}
      {(FEATURE_FLAGS.team || (!isOAuth && state?.oauthConfigured)) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2 px-0.5 text-[11px]">
          {FEATURE_FLAGS.team && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-pressed={Boolean(prefs?.shareWithTeam)}
                onClick={() => void updatePrefs({ shareWithTeam: !prefs?.shareWithTeam })}
                className={`inline-flex items-center gap-1 rounded-full border ps-2 pe-2.5 py-0.5 font-medium transition-colors cursor-pointer ${
                  prefs?.shareWithTeam
                    ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                    : "border-[var(--border-default)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Users className="size-3" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
                <span>Team Vibes</span>
              </button>
            </div>
          )}

          {!isOAuth && state?.oauthConfigured && (
            <a
              href={connectSpotifyOAuthUrl}
              className="font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
            >
              Connect Spotify →
            </a>
          )}
        </div>
      )}
    </div>
  );
}

function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1024px)").matches : true,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return isDesktop;
}

export function SpotifySidebarDock() {
  const isDesktop = useIsDesktop();
  const {
    state,
    isPlaying,
    isVibing,
    hasActiveDevice,
    playerOpen,
    setPlayerOpen,
    sprint,
    controlPlayback,
    isControlling,
  } = useSpotify();

  const np = state?.nowPlaying ?? null;
  const prefs = state?.prefs;
  const title = np?.name || prefs?.embedTitle || "Spotify Focus";
  const subtitle = sprint.active
    ? `Sprint · ${formatCountdown(sprint.remainingSeconds)}`
    : np
      ? np.artists
      : state?.authMode === "oauth"
        ? "Open Spotify to play"
        : "Focus playlists & timer";
  const coverUrl = np?.albumImageUrl || prefs?.embedImageUrl || null;
  const progressPct =
    sprint.active && sprint.totalSeconds > 0
      ? Math.min(100, ((sprint.totalSeconds - sprint.remainingSeconds) / sprint.totalSeconds) * 100)
      : np && np.durationMs > 0
        ? Math.min(100, (np.progressMs / np.durationMs) * 100)
        : 0;

  return (
    <Popover
      open={isDesktop && playerOpen}
      onOpenChange={(next) => {
        if (isDesktop) setPlayerOpen(next);
      }}
    >
      {/* Concentric better-ui mini-player: 14px outer = 8px inner cover + 6px padding */}
      <div className="rounded-[14px] p-1.5 border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] hover:shadow-[var(--shadow-border-hover)] transition-shadow duration-150 space-y-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <PopoverTrigger
            aria-label="Open Spotify focus player"
            data-agent-action="open-spotify-player"
            className="flex flex-1 min-w-0 items-center gap-2 text-left rounded-[8px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-brand)] cursor-pointer"
          >
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={title}
                width={38}
                height={38}
                className="size-[38px] shrink-0 rounded-[8px] object-cover outline outline-1 -outline-offset-1 outline-[var(--image-outline)]"
              />
            ) : (
              <div
                className={`flex size-[38px] shrink-0 items-center justify-center rounded-[8px] ${
                  isVibing
                    ? "bg-emerald-500/16 text-emerald-600 dark:text-emerald-400"
                    : "bg-[var(--surface-muted)] text-[var(--text-secondary)]"
                }`}
              >
                <SpotifyGlyph className="size-[18px]" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="truncate text-xs font-semibold text-[var(--text-primary)] leading-tight">
                  {title}
                </span>
                {isVibing && (
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-emerald-500"
                  />
                )}
              </div>
              <div className="truncate text-[11px] text-[var(--text-muted)] leading-snug tabular-nums">
                {subtitle}
              </div>
            </div>
          </PopoverTrigger>

          <div className="flex items-center gap-0.5 shrink-0">
            {state?.authMode === "oauth" && state.canControlPlayback && hasActiveDevice ? (
              <>
                <button
                  type="button"
                  disabled={isControlling}
                  onClick={() => void controlPlayback({ action: isPlaying ? "pause" : "play" })}
                  aria-label={isPlaying ? "Pause Spotify" : "Play Spotify"}
                  className="inline-flex size-7 items-center justify-center rounded-full bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-40 active:scale-95 transition-[background-color,transform] duration-150 cursor-pointer [-webkit-tap-highlight-color:transparent]"
                >
                  {isPlaying ? (
                    <Pause
                      className="size-3 fill-current"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  ) : (
                    <Play
                      className="size-3 fill-current translate-x-[1px]"
                      strokeWidth={2}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  )}
                </button>
                <button
                  type="button"
                  disabled={isControlling}
                  onClick={() => void controlPlayback({ action: "next" })}
                  aria-label="Next track"
                  className="inline-flex size-6 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent]"
                >
                  <SkipForward
                    className="size-3.5"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setPlayerOpen(!playerOpen)}
                aria-label="Open Spotify player"
                className="inline-flex size-7 items-center justify-center rounded-full bg-[var(--surface-muted)] text-[var(--text-primary)] hover:bg-[var(--surface-hover)] active:scale-95 transition-[background-color,transform] duration-150 cursor-pointer [-webkit-tap-highlight-color:transparent]"
              >
                <Play
                  className="size-3 fill-current translate-x-[1px]"
                  strokeWidth={2}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              </button>
            )}
          </div>
        </div>

        {(progressPct > 0 || sprint.active) && (
          <div className="h-[3px] w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${
                sprint.active ? "bg-[var(--accent-brand)]" : "bg-emerald-500"
              }`}
              style={{ width: `${Math.max(4, progressPct)}%` }}
            />
          </div>
        )}
      </div>

      {/* Concentric outer popover: 20px = 12px hero + 8px padding */}
      <PopoverContent
        side="right"
        align="end"
        sideOffset={12}
        collisionPadding={12}
        className="z-50 w-[min(348px,calc(100vw-24px))] max-h-[min(640px,calc(100dvh-32px))] overflow-y-auto overscroll-contain rounded-[20px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-2 origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:scale-[0.97] data-ending-style:opacity-0 data-ending-style:scale-[0.97] motion-reduce:transition-none"
      >
        <div className="sr-only">
          <PopoverTitle>Spotify Focus Player</PopoverTitle>
          <PopoverDescription>
            Playback controls, focus sprint timer, and playlists
          </PopoverDescription>
        </div>
        <PopoverClose className="sr-only">Close</PopoverClose>
        <SpotifyControllerBody onClose={() => setPlayerOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

export function SpotifyMobileHeaderTrigger() {
  const { isVibing, sprint, playerOpen, setPlayerOpen } = useSpotify();

  return (
    <button
      type="button"
      onClick={() => setPlayerOpen(!playerOpen)}
      aria-label="Open Spotify focus player"
      aria-expanded={playerOpen}
      data-agent-action="open-spotify-mobile"
      className={`lg:hidden relative inline-flex h-8 shrink-0 items-center justify-center rounded-[8px] border text-xs font-medium transition-colors cursor-pointer [-webkit-tap-highlight-color:transparent] ${
        sprint.active ? "gap-1.5 px-2" : "w-8 px-0"
      } ${
        isVibing
          ? "border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
          : "border-[var(--border-default)] bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
      }`}
    >
      <SpotifyGlyph className="size-3.5 shrink-0" />
      {sprint.active && (
        <span className="font-mono text-[11px] font-semibold tabular-nums">
          {formatCountdown(sprint.remainingSeconds)}
        </span>
      )}
      {isVibing && (
        <span
          aria-hidden="true"
          className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-emerald-500 ring-2 ring-[var(--surface-header)]"
        />
      )}
    </button>
  );
}

export function SpotifyMobileSheet() {
  const isDesktop = useIsDesktop();
  const { playerOpen, setPlayerOpen } = useSpotify();
  const open = !isDesktop && playerOpen;

  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (!isDesktop) setPlayerOpen(next);
      }}
      side="bottom"
      driver="pointer"
    >
      <DrawerBackdrop className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px]" />
      <DrawerContent
        data-bottom-sheet=""
        className="fixed inset-x-0 bottom-0 z-50 mx-auto w-full max-w-[540px] max-h-[85dvh] flex flex-col rounded-t-[20px] border-t border-[var(--border-default)] bg-[var(--surface-card)] text-[var(--text-body)] shadow-2xl"
      >
        <div
          aria-hidden="true"
          className="mx-auto mt-2.5 mb-1.5 h-1 w-10 shrink-0 rounded-full bg-[var(--border-strong)]"
        />
        <div className="sr-only">
          <DrawerTitle>Spotify Focus Player</DrawerTitle>
        </div>
        <DrawerClose className="sr-only">Close</DrawerClose>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pt-1 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <SpotifyControllerBody onClose={() => setPlayerOpen(false)} />
        </div>
      </DrawerContent>
    </Drawer>
  );
}
