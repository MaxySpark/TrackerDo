import { Button } from "@ui-sdk/react/button";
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
import { Minus, Plus, RotateCcw, Type, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

export const FONT_SCALE_STORAGE_KEY = "trackerdo-font-scale";
export const FONT_SCALE_MIN = 80;
export const FONT_SCALE_MAX = 130;
export const FONT_SCALE_STEP = 5;
export const FONT_SCALE_DEFAULT = 100;

export const FONT_SCALE_PRESETS = [
  { value: 85, label: "Compact" },
  { value: 95, label: "Small" },
  { value: 100, label: "Default" },
  { value: 110, label: "Large" },
  { value: 120, label: "XL" },
] as const;

export function clampFontScale(value: number): number {
  if (!Number.isFinite(value)) return FONT_SCALE_DEFAULT;
  const snapped = Math.round(value / FONT_SCALE_STEP) * FONT_SCALE_STEP;
  return Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, snapped));
}

function readStoredFontScale(): number {
  if (typeof window === "undefined") return FONT_SCALE_DEFAULT;
  try {
    const raw = window.localStorage.getItem(FONT_SCALE_STORAGE_KEY);
    if (!raw) return FONT_SCALE_DEFAULT;
    const parsed = Number.parseFloat(raw);
    if (Number.isFinite(parsed)) {
      return clampFontScale(parsed);
    }
  } catch {
    // ignore storage errors
  }
  return FONT_SCALE_DEFAULT;
}

function applyFontScaleToDocument(scale: number): void {
  if (typeof document === "undefined") return;
  const clamped = clampFontScale(scale);
  document.documentElement.style.setProperty("--app-font-scale", String(clamped / 100));
  document.documentElement.dataset.fontScale = String(clamped);
}

interface FontScaleContextValue {
  scale: number;
  setScale: (next: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetScale: () => void;
  canZoomIn: boolean;
  canZoomOut: boolean;
  isDefault: boolean;
}

const FontScaleContext = createContext<FontScaleContextValue>({
  scale: FONT_SCALE_DEFAULT,
  setScale: () => {},
  zoomIn: () => {},
  zoomOut: () => {},
  resetScale: () => {},
  canZoomIn: true,
  canZoomOut: true,
  isDefault: true,
});

declare global {
  interface Window {
    __TRACKERDO_FONT_SCALE__?: {
      getScale: () => number;
      setScale: (next: number) => void;
      zoomIn: () => void;
      zoomOut: () => void;
      resetScale: () => void;
    };
  }
}

export function FontScaleProvider({ children }: { children: ReactNode }) {
  const [scale, setScaleState] = useState<number>(readStoredFontScale);

  const setScale = useCallback((next: number) => {
    setScaleState(clampFontScale(next));
  }, []);

  const zoomIn = useCallback(() => {
    setScaleState((prev) => clampFontScale(prev + FONT_SCALE_STEP));
  }, []);

  const zoomOut = useCallback(() => {
    setScaleState((prev) => clampFontScale(prev - FONT_SCALE_STEP));
  }, []);

  const resetScale = useCallback(() => {
    setScaleState(FONT_SCALE_DEFAULT);
  }, []);

  useEffect(() => {
    applyFontScaleToDocument(scale);
    try {
      window.localStorage.setItem(FONT_SCALE_STORAGE_KEY, String(scale));
    } catch {
      // ignore storage errors
    }
  }, [scale]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== FONT_SCALE_STORAGE_KEY) return;
      if (event.newValue === null) {
        setScaleState(FONT_SCALE_DEFAULT);
        return;
      }
      const parsed = Number.parseFloat(event.newValue);
      if (Number.isFinite(parsed)) {
        setScaleState(clampFontScale(parsed));
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    window.__TRACKERDO_FONT_SCALE__ = {
      getScale: () => scale,
      setScale,
      zoomIn,
      zoomOut,
      resetScale,
    };
    return () => {
      delete window.__TRACKERDO_FONT_SCALE__;
    };
  }, [scale, setScale, zoomIn, zoomOut, resetScale]);

  const value = useMemo<FontScaleContextValue>(
    () => ({
      scale,
      setScale,
      zoomIn,
      zoomOut,
      resetScale,
      canZoomIn: scale < FONT_SCALE_MAX,
      canZoomOut: scale > FONT_SCALE_MIN,
      isDefault: scale === FONT_SCALE_DEFAULT,
    }),
    [scale, setScale, zoomIn, zoomOut, resetScale],
  );

  return <FontScaleContext.Provider value={value}>{children}</FontScaleContext.Provider>;
}

export function useFontScale() {
  return useContext(FontScaleContext);
}

export function FontScaleControl({ className = "" }: { className?: string }) {
  const { scale, setScale, zoomIn, zoomOut, resetScale, canZoomIn, canZoomOut, isDefault } =
    useFontScale();
  const displayClass = /\bhidden\b/.test(className) ? "" : "inline-flex";

  return (
    <fieldset
      aria-label="Font size zoom"
      className={`${displayClass} items-center gap-0.5 rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-muted)] p-0.5 m-0 ${className}`}
    >
      <Button
        type="button"
        onClick={zoomOut}
        disabled={!canZoomOut}
        aria-label="Zoom out font size"
        title="Decrease text size"
        data-agent-action="font-scale-zoom-out"
        className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
      >
        <Minus className="h-3.5 w-3.5" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
      </Button>

      <Popover>
        <PopoverTrigger
          aria-label={`Font size ${scale} percent, open text size controls`}
          title={`Text size ${scale}% (click for presets & slider)`}
          data-agent-action="font-scale-menu"
          className={`inline-flex h-7 sm:h-6 min-w-[2.75rem] items-center justify-center rounded-[6px] px-1.5 text-[11px] font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] transition-colors cursor-pointer ${
            isDefault
              ? "text-[var(--text-secondary)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)]"
              : "bg-[var(--surface-card)] text-[var(--accent-brand-text)] shadow-[var(--shadow-border)]"
          }`}
        >
          {scale}%
        </PopoverTrigger>
        <PopoverContent
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="z-50 w-[min(284px,calc(100vw-24px))] rounded-[14px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--toast-shadow)] p-3.5 overscroll-contain origin-(--transform-origin) transition-[opacity,transform] duration-150 ease-out data-starting-style:opacity-0 data-starting-style:translate-y-1 data-starting-style:scale-[0.98] data-ending-style:opacity-0 data-ending-style:translate-y-1 data-ending-style:scale-[0.98] motion-reduce:transition-none"
        >
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]">
                  <Type
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <PopoverTitle className="text-[13px] font-bold text-[var(--text-primary)] leading-tight">
                      App Text Size
                    </PopoverTitle>
                    <span className="rounded-full bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--text-primary)] tabular-nums">
                      {scale}%
                    </span>
                  </div>
                  <PopoverDescription className="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5">
                    Saved locally for this machine
                  </PopoverDescription>
                </div>
              </div>
              <PopoverClose
                aria-label="Close text size controls"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <X
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              </PopoverClose>
            </div>

            <div className="space-y-1.5">
              <Slider
                value={scale}
                min={FONT_SCALE_MIN}
                max={FONT_SCALE_MAX}
                step={FONT_SCALE_STEP}
                format={(v) => `${v}%`}
                onValueChange={(next) => {
                  if (typeof next === "number") setScale(next);
                }}
                className="w-full"
              >
                <SliderControl className="relative flex h-6 w-full items-center touch-none select-none cursor-pointer">
                  <SliderTrack className="relative h-1.5 w-full rounded-full bg-[var(--surface-muted)]">
                    <SliderIndicator className="h-full rounded-full bg-[var(--accent-brand)]" />
                    <SliderThumb
                      aria-label="Text size percentage"
                      className="top-1/2 -translate-y-1/2 -translate-x-1/2 h-4 w-4 rounded-full border border-transparent bg-[var(--surface-card)] shadow-[0_0_0_2px_var(--accent-brand),0_1px_3px_oklch(0_0_0_/_0.25)] transition-transform data-dragging:scale-110 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--accent-brand)]"
                    />
                  </SliderTrack>
                </SliderControl>
              </Slider>
              <div className="flex items-center justify-between text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                <span>{FONT_SCALE_MIN}%</span>
                <span>100%</span>
                <span>{FONT_SCALE_MAX}%</span>
              </div>
            </div>

            <div className="grid grid-cols-5 gap-1">
              {FONT_SCALE_PRESETS.map((preset) => {
                const active = scale === preset.value;
                return (
                  <Button
                    key={preset.value}
                    type="button"
                    onClick={() => setScale(preset.value)}
                    aria-pressed={active}
                    title={`${preset.label} (${preset.value}%)`}
                    className={`inline-flex flex-col items-center justify-center rounded-[7px] py-1.5 text-[11px] font-semibold tabular-nums transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--accent-brand)] text-white shadow-[0_1px_2px_oklch(0_0_0_/_0.18)]"
                        : "bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {preset.value}%
                  </Button>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
              <div className="inline-flex items-center gap-1">
                <Button
                  type="button"
                  onClick={zoomOut}
                  disabled={!canZoomOut}
                  aria-label="Zoom out 5 percent"
                  className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-transparent bg-[var(--surface-subtle)] px-2 text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <Minus
                    className="h-3 w-3"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <span>Smaller</span>
                </Button>
                <Button
                  type="button"
                  onClick={zoomIn}
                  disabled={!canZoomIn}
                  aria-label="Zoom in 5 percent"
                  className="inline-flex h-7 items-center gap-1 rounded-[7px] border border-transparent bg-[var(--surface-subtle)] px-2 text-xs font-medium text-[var(--text-primary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <Plus
                    className="h-3 w-3"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <span>Larger</span>
                </Button>
              </div>
              <Button
                type="button"
                onClick={resetScale}
                disabled={isDefault}
                aria-label="Reset font size to 100%"
                data-agent-action="font-scale-reset"
                className="inline-flex h-7 items-center gap-1 rounded-[7px] px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <RotateCcw
                  className="h-3 w-3"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>Reset</span>
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>

      <Button
        type="button"
        onClick={zoomIn}
        disabled={!canZoomIn}
        aria-label="Zoom in font size"
        title="Increase text size"
        data-agent-action="font-scale-zoom-in"
        className="inline-flex h-7 w-7 sm:h-6 sm:w-6 items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
      >
        <Plus className="h-3.5 w-3.5" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
      </Button>
    </fieldset>
  );
}

export function FontScaleMobileRow() {
  const { scale, zoomIn, zoomOut, resetScale, canZoomIn, canZoomOut, isDefault } = useFontScale();

  return (
    <div className="lg:hidden flex items-center justify-between gap-2 rounded-[8px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] px-3 py-2">
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
        <Type
          className="h-3.5 w-3.5 text-[var(--accent-brand)]"
          strokeWidth={1.75}
          absoluteStrokeWidth
          aria-hidden="true"
        />
        <span>Text size</span>
      </span>
      <div className="inline-flex items-center gap-0.5 rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-muted)] p-0.5">
        <Button
          type="button"
          onClick={zoomOut}
          disabled={!canZoomOut}
          aria-label="Zoom out font size"
          className="inline-flex h-8 w-8 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <Minus
            className="h-3.5 w-3.5"
            strokeWidth={1.75}
            absoluteStrokeWidth
            aria-hidden="true"
          />
        </Button>
        <Button
          type="button"
          onClick={resetScale}
          disabled={isDefault}
          aria-label={
            isDefault ? `Font size ${scale} percent` : `Reset font size from ${scale}% to 100%`
          }
          title={isDefault ? "Default size (100%)" : "Tap to reset to 100%"}
          className={`inline-flex h-8 min-w-[3rem] items-center justify-center rounded-[6px] px-1.5 text-[11px] font-semibold tabular-nums transition-colors ${
            isDefault
              ? "text-[var(--text-secondary)]"
              : "bg-[var(--surface-card)] text-[var(--accent-brand-text)] shadow-[var(--shadow-border)] cursor-pointer"
          }`}
        >
          {scale}%
        </Button>
        <Button
          type="button"
          onClick={zoomIn}
          disabled={!canZoomIn}
          aria-label="Zoom in font size"
          className="inline-flex h-8 w-8 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
