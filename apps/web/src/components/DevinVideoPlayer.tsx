import {
  Download,
  ExternalLink,
  Film,
  Maximize2,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { API_BASE_URL } from "../lib/auth-client.js";

function isTrackerDoApiUrl(url: string): boolean {
  return url.startsWith("/api/") || (API_BASE_URL.length > 0 && url.startsWith(API_BASE_URL));
}

function useIsCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(pointer: coarse)").matches : false,
  );
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(pointer: coarse)");
    const onChange = () => setCoarse(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return coarse;
}

const PLAYBACK_RATES = [1, 1.25, 1.5, 2, 0.75] as const;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export interface DevinVideoPlayerProps {
  src: string;
  originalUrl?: string;
  name: string;
  metaCaption?: string | null;
  variant?: "inline" | "lightbox";
  autoPlay?: boolean;
  isUserBubble?: boolean;
  onExpand?: () => void;
  onError?: () => void;
}

export function DevinVideoPlayer({
  src,
  originalUrl,
  name,
  metaCaption,
  variant = "inline",
  autoPlay = false,
  isUserBubble = false,
  onExpand,
  onError,
}: DevinVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const sliderRef = useRef<HTMLDivElement>(null);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [muted, setMuted] = useState(false);
  const [rateIndex, setRateIndex] = useState(0);
  const [seeking, setSeeking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const isCoarsePointer = useIsCoarsePointer();
  const useCredentials = isTrackerDoApiUrl(src);

  const playbackRate = PLAYBACK_RATES[rateIndex] ?? 1;
  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.setAttribute("webkit-playsinline", "true");
    v.setAttribute("x5-playsinline", "true");
  }, []);

  useEffect(() => {
    if (!src) return;
    setFailed(false);
    setReady(false);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setBufferedPct(0);
    setAspectRatio(null);
  }, [src]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.playbackRate = playbackRate;
  }, [playbackRate]);

  const togglePlay = useCallback((e?: ReactMouseEvent) => {
    e?.stopPropagation();
    const v = videoRef.current;
    if (!v) return;
    if (v.paused || v.ended) {
      if (v.error || v.networkState === HTMLMediaElement.NETWORK_NO_SOURCE) {
        v.load();
      }
      void v.play().catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "NotAllowedError" && !v.muted) {
          v.muted = true;
          setMuted(true);
          void v.play().catch(() => undefined);
        }
      });
    } else {
      v.pause();
    }
  }, []);

  const seekTo = useCallback(
    (nextSeconds: number) => {
      const v = videoRef.current;
      if (!v) return;
      const clamped = Math.min(Math.max(0, nextSeconds), duration || v.duration || 0);
      v.currentTime = clamped;
      setCurrentTime(clamped);
    },
    [duration],
  );

  const seekBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      seekTo(v.currentTime + delta);
    },
    [seekTo],
  );

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  }, []);

  const cycleRate = useCallback(() => {
    setRateIndex((prev) => (prev + 1) % PLAYBACK_RATES.length);
  }, []);

  const requestNativeFullscreen = useCallback(() => {
    const target = containerRef.current ?? videoRef.current;
    const videoEl = videoRef.current as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | null;
    if (!target) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    if (target.requestFullscreen) {
      void target.requestFullscreen().catch(() => {
        videoEl?.webkitEnterFullscreen?.();
      });
      return;
    }
    videoEl?.webkitEnterFullscreen?.();
  }, []);

  const togglePiP = useCallback(() => {
    const v = videoRef.current;
    if (!v || !("pictureInPictureEnabled" in document) || !document.pictureInPictureEnabled) {
      return;
    }
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => undefined);
    } else if (v.requestPictureInPicture) {
      void v.requestPictureInPicture().catch(() => undefined);
    }
  }, []);

  const updateSeekFromClientX = useCallback(
    (clientX: number) => {
      const track = sliderRef.current;
      const v = videoRef.current;
      const total = duration || v?.duration || 0;
      if (!track || total <= 0) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      seekTo(ratio * total);
    },
    [duration, seekTo],
  );

  const handleSliderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setSeeking(true);
    updateSeekFromClientX(e.clientX);
  };

  const handleSliderPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!seeking) return;
    updateSeekFromClientX(e.clientX);
  };

  const handleSliderPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!seeking) return;
    setSeeking(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleSliderKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      seekBy(-5);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      seekBy(5);
    } else if (e.key === "Home") {
      e.preventDefault();
      e.stopPropagation();
      seekTo(0);
    } else if (e.key === "End") {
      e.preventDefault();
      e.stopPropagation();
      seekTo(duration);
    }
  };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === " " || e.key.toLowerCase() === "k") {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === "j") {
        e.preventDefault();
        seekBy(-10);
      } else if (e.key.toLowerCase() === "l") {
        e.preventDefault();
        seekBy(10);
      } else if (e.key.toLowerCase() === "m") {
        e.preventDefault();
        toggleMute();
      } else if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        if (variant === "inline" && onExpand) onExpand();
        else requestNativeFullscreen();
      }
    };
    el.addEventListener("keydown", onKeyDown);
    return () => el.removeEventListener("keydown", onKeyDown);
  }, [onExpand, requestNativeFullscreen, seekBy, toggleMute, togglePlay, variant]);

  if (failed) {
    return (
      <a
        href={originalUrl || src}
        target="_blank"
        rel="noreferrer"
        className={`inline-flex items-center gap-1.5 rounded-[10px] border px-3 py-2 text-xs font-medium hover:underline ${
          isUserBubble
            ? "border-white/25 bg-white/15 text-white"
            : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-primary)]"
        }`}
      >
        <Film
          className="h-3.5 w-3.5 shrink-0"
          strokeWidth={1.75}
          absoluteStrokeWidth
          aria-hidden="true"
        />
        <span className="truncate max-w-[220px]">{name}</span>
        <ExternalLink
          className="h-3 w-3 shrink-0 opacity-75 rtl:-scale-x-100"
          strokeWidth={1.75}
          absoluteStrokeWidth
          aria-hidden="true"
        />
      </a>
    );
  }

  const isLightbox = variant === "lightbox";
  const supportsPiP =
    typeof document !== "undefined" &&
    "pictureInPictureEnabled" in document &&
    Boolean(document.pictureInPictureEnabled);

  return (
    <div
      ref={containerRef}
      data-video-player=""
      className={
        isLightbox
          ? "group/player relative flex flex-col overflow-hidden rounded-[14px] bg-[#0b0d14] outline outline-1 -outline-offset-1 outline-[oklch(1_0_0_/_0.12)] shadow-2xl max-w-full"
          : `group/player overflow-hidden rounded-[12px] border border-transparent shadow-[var(--shadow-border)] ${
              isUserBubble ? "bg-black/30" : "bg-[var(--surface-card)]"
            }`
      }
    >
      {/* Video Cinema Stage */}
      <div
        className={`relative flex items-center justify-center overflow-hidden bg-[#0c0f18] select-none ${
          isLightbox ? "max-h-[calc(100dvh-180px)] sm:max-h-[calc(100dvh-200px)]" : "w-full"
        }`}
        style={
          !isLightbox && aspectRatio
            ? { aspectRatio: String(Math.min(Math.max(aspectRatio, 0.75), 2.2)) }
            : undefined
        }
      >
        <video
          ref={videoRef}
          src={src}
          crossOrigin={useCredentials ? "use-credentials" : undefined}
          controls={isCoarsePointer}
          autoPlay={autoPlay && !isCoarsePointer}
          playsInline
          preload={isCoarsePointer ? "auto" : "metadata"}
          onClick={isCoarsePointer ? (e) => e.stopPropagation() : togglePlay}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            setReady(true);
            if (Number.isFinite(v.duration)) setDuration(v.duration);
            if (v.videoWidth > 0 && v.videoHeight > 0) {
              setAspectRatio(v.videoWidth / v.videoHeight);
            }
          }}
          onTimeUpdate={(e) => {
            if (!seeking) setCurrentTime(e.currentTarget.currentTime);
          }}
          onProgress={(e) => {
            const v = e.currentTarget;
            if (v.buffered.length > 0 && v.duration > 0) {
              const end = v.buffered.end(v.buffered.length - 1);
              setBufferedPct(Math.min(100, (end / v.duration) * 100));
            }
          }}
          onError={() => {
            setFailed(true);
            onError?.();
          }}
          className={
            isLightbox
              ? "max-h-[calc(100dvh-180px)] sm:max-h-[calc(100dvh-200px)] max-w-full object-contain cursor-pointer"
              : "max-h-[400px] w-full h-full object-contain cursor-pointer"
          }
        >
          <track kind="captions" />
        </video>

        {/* Subtle Top-Right Duration Pill before playback starts (desktop custom chrome) */}
        {!isCoarsePointer && !playing && duration > 0 && (
          <span className="pointer-events-none absolute top-2.5 end-2.5 rounded-full bg-black/70 px-2 py-0.5 font-mono text-[11px] font-semibold text-white tabular-nums shadow-[0_0_0_1px_oklch(1_0_0_/_0.12)]">
            {formatTime(duration)}
          </span>
        )}

        {/* Center Play Overlay Button (desktop custom chrome; touch devices use native video controls) */}
        {!isCoarsePointer && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? `Pause ${name}` : `Play ${name}`}
            className={`absolute z-10 inline-flex h-12 w-12 items-center justify-center rounded-full border border-transparent bg-black/70 text-white shadow-[0_0_0_1px_oklch(1_0_0_/_0.2),0_12px_32px_rgba(0,0,0,0.5)] transition-[opacity,transform,background-color] duration-150 ease-out hover:bg-[var(--accent-brand)] active:scale-[0.96] motion-reduce:transition-none motion-reduce:active:scale-100 cursor-pointer [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
              playing ? "opacity-0 pointer-events-none scale-95" : "opacity-100 scale-100"
            }`}
          >
            <Play
              className="h-5 w-5 translate-x-[1.5px] fill-current"
              strokeWidth={1.75}
              absoluteStrokeWidth
              aria-hidden="true"
            />
          </button>
        )}

        {/* Bottom Floating Control Chrome (desktop; mobile touch devices use native controls) */}
        {!isCoarsePointer && (
          <div
            className={`absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-3 pt-6 pb-2.5 transition-opacity duration-150 ease-out motion-reduce:transition-none ${
              playing && !seeking
                ? "opacity-100 sm:opacity-0 sm:group-hover/player:opacity-100 sm:group-focus-within/player:opacity-100"
                : "opacity-100"
            }`}
          >
            {/* Interactive Scrub Bar */}
            <div
              ref={sliderRef}
              role="slider"
              tabIndex={0}
              aria-label={`Seek ${name}`}
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(currentTime)}
              aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}`}
              onPointerDown={handleSliderPointerDown}
              onPointerMove={handleSliderPointerMove}
              onPointerUp={handleSliderPointerUp}
              onKeyDown={handleSliderKeyDown}
              className="group/scrub relative flex h-5 w-full cursor-pointer items-center touch-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white rounded"
            >
              <div className="relative h-1 group-hover/scrub:h-1.5 w-full overflow-hidden rounded-full bg-white/20 transition-[height] duration-150 ease-out motion-reduce:transition-none">
                <div
                  className="absolute inset-y-0 start-0 rounded-full bg-white/35"
                  style={{ width: `${bufferedPct}%` }}
                />
                <div
                  className="absolute inset-y-0 start-0 rounded-full bg-[var(--accent-brand)]"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-y-1/2 -translate-x-1/2 rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.6)] transition-transform duration-150 ease-out scale-90 group-hover/scrub:scale-110 motion-reduce:transition-none"
                style={{ left: `${progressPct}%` }}
              />
            </div>

            {/* Control Row */}
            <div className="mt-1 flex items-center justify-between gap-2 text-white">
              <div className="flex items-center gap-1 min-w-0">
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label={playing ? "Pause" : "Play"}
                  title={playing ? "Pause (Space)" : "Play (Space)"}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-white hover:bg-white/15 active:scale-[0.96] transition-[background-color,transform] duration-150 ease-out motion-reduce:transition-none cursor-pointer [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-white"
                >
                  {playing ? (
                    <Pause className="h-4 w-4 fill-current" strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <Play
                      className="h-4 w-4 translate-x-[1px] fill-current"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => seekBy(-10)}
                  aria-label="Rewind 10 seconds"
                  title="Rewind 10s (J)"
                  className="hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-white/85 hover:bg-white/15 hover:text-white active:scale-[0.96] transition-[background-color,color,transform] duration-150 ease-out motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
                >
                  <RotateCcw
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </button>

                <button
                  type="button"
                  onClick={() => seekBy(10)}
                  aria-label="Forward 10 seconds"
                  title="Forward 10s (L)"
                  className="hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-white/85 hover:bg-white/15 hover:text-white active:scale-[0.96] transition-[background-color,color,transform] duration-150 ease-out motion-reduce:transition-none cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
                >
                  <RotateCw
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </button>

                <span className="ms-1 font-mono text-[11px] font-medium text-white/90 tabular-nums whitespace-nowrap">
                  {formatTime(currentTime)}
                  <span className="mx-1 text-white/45">/</span>
                  {ready ? formatTime(duration) : "--:--"}
                </span>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={cycleRate}
                  aria-label={`Playback speed ${playbackRate}x`}
                  title="Cycle playback speed"
                  className="inline-flex h-7 min-w-[36px] items-center justify-center rounded-[6px] bg-white/12 px-1.5 font-mono text-[11px] font-semibold text-white tabular-nums hover:bg-white/22 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
                >
                  {playbackRate}×
                </button>

                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={muted ? "Unmute" : "Mute"}
                  title={muted ? "Unmute (M)" : "Mute (M)"}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-white/85 hover:bg-white/15 hover:text-white transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
                >
                  {muted ? (
                    <VolumeX
                      className="h-4 w-4"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  ) : (
                    <Volume2
                      className="h-4 w-4"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  )}
                </button>

                {supportsPiP && (
                  <button
                    type="button"
                    onClick={togglePiP}
                    aria-label="Picture-in-Picture"
                    title="Picture-in-Picture"
                    className="hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-white/85 hover:bg-white/15 hover:text-white transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
                  >
                    <PictureInPicture2
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  </button>
                )}

                <button
                  type="button"
                  onClick={isLightbox || !onExpand ? requestNativeFullscreen : onExpand}
                  aria-label={isLightbox || !onExpand ? "Fullscreen" : `Expand ${name}`}
                  title={isLightbox || !onExpand ? "Fullscreen (F)" : "Expand in gallery (F)"}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[7px] text-white/85 hover:bg-white/15 hover:text-white transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-white"
                >
                  <Maximize2
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Compact Metadata Footer (inline chat cards only) */}
      {!isLightbox && (
        <div
          className={`flex items-center justify-between gap-2 border-t px-3 py-2 text-[11px] ${
            isUserBubble
              ? "border-white/15 text-white/90"
              : "border-[var(--border-subtle)] bg-[var(--surface-card)] text-[var(--text-secondary)]"
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Film
              className="h-3.5 w-3.5 shrink-0 opacity-75"
              strokeWidth={1.75}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            <span className="truncate font-medium text-[var(--text-primary)]">{name}</span>
            {metaCaption && (
              <span className="font-mono shrink-0 text-[var(--text-muted)] tabular-nums">
                {metaCaption}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <a
              href={src}
              download={name}
              title={`Download ${name}`}
              aria-label={`Download ${name}`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-colors"
            >
              <Download
                className="h-3 w-3"
                strokeWidth={1.75}
                absoluteStrokeWidth
                aria-hidden="true"
              />
            </a>
            {onExpand && (
              <button
                type="button"
                onClick={onExpand}
                title={`Expand ${name}`}
                aria-label={`Expand ${name}`}
                className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-subtle)] ps-2 pe-2.5 text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent-brand)] hover:text-[var(--accent-brand-text)] transition-colors cursor-pointer"
              >
                <Maximize2
                  className="h-3 w-3"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>Expand</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
