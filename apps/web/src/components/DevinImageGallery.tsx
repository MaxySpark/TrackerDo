import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Play,
  X,
} from "lucide-react";
import { type TouchEvent, useEffect, useRef, useState } from "react";
import { DevinVideoPlayer } from "./DevinVideoPlayer.js";

export interface DevinGalleryItem {
  id: string;
  src: string;
  originalUrl: string;
  name: string;
  kind?: "image" | "video";
  contentType?: string | null;
  width?: number | null;
  height?: number | null;
  fileSize?: number | null;
}

function formatFileSize(bytes?: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function DevinImageGallery({
  open = true,
  images,
  activeIndex,
  onSelectIndex,
  onClose,
}: {
  open?: boolean;
  images: readonly DevinGalleryItem[];
  activeIndex: number;
  onSelectIndex: (index: number) => void;
  onClose: () => void;
}) {
  const [failedIds, setFailedIds] = useState<Record<string, boolean>>({});
  const [renderedIndex, setRenderedIndex] = useState(activeIndex);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const thumbRefs = useRef<Map<number, HTMLButtonElement>>(new Map());

  useEffect(() => {
    if (open) {
      setRenderedIndex(activeIndex);
    }
  }, [open, activeIndex]);

  const count = images.length;
  const isOpen = open && count > 0;
  const effectiveIndex = open ? activeIndex : renderedIndex;
  const safeIndex = count > 0 ? ((effectiveIndex % count) + count) % count : 0;
  const active = images[safeIndex];

  const goPrev = () => {
    if (count <= 1) return;
    onSelectIndex((safeIndex - 1 + count) % count);
  };

  const goNext = () => {
    if (count <= 1) return;
    onSelectIndex((safeIndex + 1) % count);
  };

  // Capture-phase arrow navigation while open; Escape is handled natively by ui-sdk Dialog.
  useEffect(() => {
    if (!isOpen || count <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        e.target instanceof HTMLVideoElement ||
        (e.target instanceof HTMLElement && e.target.getAttribute("role") === "slider")
      ) {
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        onSelectIndex((safeIndex - 1 + count) % count);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        onSelectIndex((safeIndex + 1) % count);
      } else if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        onSelectIndex(0);
      } else if (e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        onSelectIndex(count - 1);
      }
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [isOpen, count, safeIndex, onSelectIndex]);

  useEffect(() => {
    if (!isOpen) return;
    thumbRefs.current.get(safeIndex)?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
      inline: "center",
    });
  }, [isOpen, safeIndex]);

  const dimsLabel = active?.width && active?.height ? `${active.width}×${active.height}` : null;
  const sizeLabel = formatFileSize(active?.fileSize);
  const metaCaption = [dimsLabel, sizeLabel].filter(Boolean).join(" · ");
  const hasFailed = active ? Boolean(failedIds[active.id]) : false;

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    const target = e.target;
    if (
      target instanceof Element &&
      (target.closest("[data-video-player]") ||
        target.closest("video") ||
        target.closest('[role="slider"]'))
    ) {
      touchStartRef.current = null;
      return;
    }
    const t = e.touches[0];
    if (!t) return;
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || count <= 1) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      if (dx < 0) goNext();
      else goPrev();
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogBackdrop className="fixed inset-0 m-0 h-dvh w-full max-w-none max-h-none border-0 bg-black/90 backdrop-blur-sm transition-opacity duration-200 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
      <DialogContent
        data-drawer-no-drag
        className="fixed inset-0 m-0 flex h-dvh w-full max-w-none max-h-none flex-col border-0 bg-transparent p-0 text-white outline-none overscroll-contain pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] transition-[opacity,transform] duration-200 ease-out data-starting-style:opacity-0 data-starting-style:scale-[0.985] data-ending-style:opacity-0 data-ending-style:scale-[0.985] motion-reduce:transition-none"
      >
        {active && (
          <>
            <div className="relative z-10 shrink-0 flex items-center justify-between gap-2 border-b border-white/10 bg-black/55 px-3 sm:px-5 py-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="shrink-0 rounded-full border border-transparent bg-white/12 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-white tabular-nums shadow-[0_0_0_1px_oklch(1_0_0_/_0.1)]">
                  {safeIndex + 1} / {count}
                </span>
                <div className="min-w-0">
                  <DialogTitle className="truncate text-xs sm:text-sm font-medium text-white">
                    {active.name}
                  </DialogTitle>
                  <DialogDescription className="sr-only">
                    {`Viewing ${active.kind === "video" ? "video" : "image"} ${safeIndex + 1} of ${count}${metaCaption ? `, ${metaCaption}` : ""}`}
                  </DialogDescription>
                  {metaCaption && (
                    <div
                      aria-hidden="true"
                      className="font-mono text-[11px] text-white/60 tabular-nums"
                    >
                      {metaCaption}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                {count > 1 && (
                  <span className="hidden md:inline-flex items-center gap-1 rounded-full border border-transparent bg-white/6 px-2.5 py-1 font-mono text-[11px] text-white/65 shadow-[0_0_0_1px_oklch(1_0_0_/_0.1)]">
                    ← → Navigate · Esc Close
                  </span>
                )}
                <a
                  href={active.originalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-9 sm:h-8 items-center gap-1.5 rounded-full border border-transparent bg-white/14 ps-3 pe-2.5 text-xs font-semibold text-white shadow-[0_0_0_1px_oklch(1_0_0_/_0.12)] transition-[background-color,box-shadow,transform] duration-150 ease-out hover:bg-white/22 hover:shadow-[0_0_0_1px_oklch(1_0_0_/_0.2)] active:scale-[0.98] motion-reduce:active:scale-100 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <span className="hidden sm:inline">Open original</span>
                  <span className="sm:hidden">Open</span>
                  <ExternalLink
                    className="h-3.5 w-3.5 rtl:-scale-x-100"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </a>
                <DialogClose
                  aria-label="Close gallery"
                  className="inline-flex h-9 w-9 sm:h-8 sm:w-8 items-center justify-center rounded-full border border-transparent bg-white/14 text-white shadow-[0_0_0_1px_oklch(1_0_0_/_0.12)] transition-[background-color,box-shadow,transform] duration-150 ease-out hover:bg-white/22 hover:shadow-[0_0_0_1px_oklch(1_0_0_/_0.2)] active:scale-95 motion-reduce:active:scale-100 cursor-pointer [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <X className="h-4 w-4" strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />
                </DialogClose>
              </div>
            </div>

            <div
              onTouchStart={handleTouchStart}
              onTouchEnd={handleTouchEnd}
              className="relative flex-1 min-h-0 flex items-center justify-center px-3 sm:px-14 py-3 sm:py-5 select-none"
            >
              <DialogClose
                tabIndex={-1}
                aria-label="Close image preview"
                className="absolute inset-0 cursor-default"
              />

              {count > 1 && (
                <button
                  type="button"
                  onClick={goPrev}
                  aria-label="Previous image"
                  title="Previous image (←)"
                  className="absolute left-2 sm:left-4 z-20 inline-flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-full border border-transparent bg-black/65 text-white shadow-[0_0_0_1px_oklch(1_0_0_/_0.14),0_8px_24px_rgba(0,0,0,0.45)] transition-[background-color,box-shadow,transform] duration-150 ease-out hover:bg-white/18 hover:shadow-[0_0_0_1px_oklch(1_0_0_/_0.24),0_10px_28px_rgba(0,0,0,0.55)] active:scale-95 motion-reduce:active:scale-100 cursor-pointer [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <ChevronLeft
                    className="h-5 w-5 rtl:-scale-x-100"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </button>
              )}

              <div className="relative z-10 flex max-h-full max-w-full items-center justify-center">
                {hasFailed ? (
                  <div className="flex flex-col items-center gap-3 rounded-[12px] border border-transparent bg-white/10 px-6 py-8 text-center text-white shadow-[0_0_0_1px_oklch(1_0_0_/_0.14)]">
                    {active.kind === "video" ? (
                      <Film
                        className="h-8 w-8 opacity-75"
                        strokeWidth={1.5}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                    ) : (
                      <ImageIcon
                        className="h-8 w-8 opacity-75"
                        strokeWidth={1.5}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                    )}
                    <div className="text-sm font-medium">
                      Could not load preview for {active.name}
                    </div>
                    <a
                      href={active.originalUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-full border border-transparent bg-white/18 ps-3.5 pe-3 py-1.5 text-xs font-semibold text-white shadow-[0_0_0_1px_oklch(1_0_0_/_0.14)] transition-[background-color,box-shadow] duration-150 hover:bg-white/28 [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                    >
                      Open original {active.kind === "video" ? "video" : "image"}
                      <ExternalLink
                        className="h-3.5 w-3.5 rtl:-scale-x-100"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                    </a>
                  </div>
                ) : active.kind === "video" ? (
                  <DevinVideoPlayer
                    key={active.id}
                    src={active.src}
                    originalUrl={active.originalUrl}
                    name={active.name}
                    metaCaption={metaCaption || null}
                    variant="lightbox"
                    autoPlay
                    onError={() => setFailedIds((prev) => ({ ...prev, [active.id]: true }))}
                  />
                ) : (
                  <img
                    key={active.id}
                    src={active.src}
                    alt={active.name}
                    onError={() => setFailedIds((prev) => ({ ...prev, [active.id]: true }))}
                    className="max-h-[calc(100dvh-180px)] sm:max-h-[calc(100dvh-200px)] max-w-full rounded-[10px] outline outline-1 -outline-offset-1 outline-[oklch(1_0_0_/_0.1)] shadow-2xl object-contain"
                  />
                )}
              </div>

              {count > 1 && (
                <button
                  type="button"
                  onClick={goNext}
                  aria-label="Next image"
                  title="Next image (→)"
                  className="absolute right-2 sm:right-4 z-20 inline-flex h-10 w-10 sm:h-11 sm:w-11 items-center justify-center rounded-full border border-transparent bg-black/65 text-white shadow-[0_0_0_1px_oklch(1_0_0_/_0.14),0_8px_24px_rgba(0,0,0,0.45)] transition-[background-color,box-shadow,transform] duration-150 ease-out hover:bg-white/18 hover:shadow-[0_0_0_1px_oklch(1_0_0_/_0.24),0_10px_28px_rgba(0,0,0,0.55)] active:scale-95 motion-reduce:active:scale-100 cursor-pointer [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <ChevronRight
                    className="h-5 w-5 rtl:-scale-x-100"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>

            {count > 1 && (
              <div className="relative z-10 shrink-0 border-t border-white/10 bg-black/65 px-3 sm:px-5 py-2.5">
                <div className="mx-auto flex max-w-4xl items-center justify-start sm:justify-center gap-2 overflow-x-auto no-scrollbar overscroll-x-contain py-1">
                  {images.map((img, idx) => {
                    const isSelected = idx === safeIndex;
                    return (
                      <button
                        key={img.id}
                        ref={(node) => {
                          if (node) thumbRefs.current.set(idx, node);
                          else thumbRefs.current.delete(idx);
                        }}
                        type="button"
                        onClick={() => onSelectIndex(idx)}
                        aria-label={`View ${img.kind === "video" ? "video" : "image"} ${idx + 1}: ${img.name}`}
                        aria-current={isSelected ? "true" : undefined}
                        title={`${idx + 1}. ${img.name}`}
                        className={`relative shrink-0 overflow-hidden rounded-[8px] transition-[opacity,transform,box-shadow] duration-150 ease-out cursor-pointer [-webkit-tap-highlight-color:transparent] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                          isSelected
                            ? "ring-2 ring-[var(--accent-brand)] ring-offset-2 ring-offset-black opacity-100 scale-[1.03]"
                            : "opacity-55 hover:opacity-90 border border-transparent shadow-[0_0_0_1px_oklch(1_0_0_/_0.14)]"
                        }`}
                      >
                        {img.kind === "video" ? (
                          <div className="flex h-12 w-16 sm:h-14 sm:w-20 items-center justify-center bg-zinc-900 text-white">
                            <span className="inline-flex size-7 items-center justify-center rounded-full bg-white/20">
                              <Play
                                className="size-3.5 translate-x-[1px] fill-current"
                                aria-hidden="true"
                              />
                            </span>
                          </div>
                        ) : (
                          <img
                            src={img.src}
                            alt={img.name}
                            loading="lazy"
                            className="h-12 w-16 sm:h-14 sm:w-20 object-cover outline outline-1 -outline-offset-1 outline-[oklch(1_0_0_/_0.1)]"
                          />
                        )}
                        <span className="absolute bottom-0.5 right-0.5 rounded-[6px] bg-black/70 px-1 font-mono text-[11px] text-white tabular-nums">
                          {idx + 1}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
