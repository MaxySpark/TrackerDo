import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import {
  AlertCircle,
  Check,
  Code2,
  Copy,
  Download,
  Maximize2,
  RefreshCw,
  Workflow,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { InitializeConfig, Mermaid } from "mermaid";
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTheme } from "../lib/theme.js";

const MERMAID_LANG_RE = /^(?:mermaid|mmd)$/i;
const RAW_FLOWCHART_HEADER_RE = /^(?:flowchart|graph)\s+(?:TB|TD|BT|RL|LR)\b/i;
const FLOWCHART_EDGE_RE = /(?:-->|---|-\.->|==>|--o|--x|<-->|-\.-)/;

/**
 * Strips leading `%%` comments and `%%{init:...}%%` directives to inspect the actual diagram declaration.
 */
function getFirstDeclarationLine(code: string): string {
  const lines = code.replace(/\r\n?/g, "\n").split("\n");
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (!trimmed) continue;
    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---") inFrontmatter = false;
      continue;
    }
    if (trimmed.startsWith("%%")) continue;
    return trimmed;
  }
  return "";
}

/**
 * Returns true when a fenced code block should render as a Mermaid diagram.
 * Supports explicit ```mermaid / ```mmd fences plus untagged flowchart blocks.
 */
export function isMermaidCodeBlock(language: string, code: string): boolean {
  const normalizedLang = language.trim().toLowerCase();
  if (MERMAID_LANG_RE.test(normalizedLang)) {
    return code.trim().length > 0;
  }
  if (!normalizedLang) {
    const first = getFirstDeclarationLine(code);
    if (RAW_FLOWCHART_HEADER_RE.test(first) && FLOWCHART_EDGE_RE.test(code)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns a clean human-readable badge label for the Mermaid diagram type.
 */
export function detectMermaidDiagramLabel(code: string): string {
  const first = getFirstDeclarationLine(code).toLowerCase();
  if (first.startsWith("flowchart") || first.startsWith("graph")) return "Flowchart";
  if (first.startsWith("sequencediagram")) return "Sequence";
  if (first.startsWith("statediagram")) return "State";
  if (first.startsWith("classdiagram")) return "Class";
  if (first.startsWith("erdiagram")) return "ER Diagram";
  if (first.startsWith("gantt")) return "Gantt";
  if (first.startsWith("pie")) return "Pie Chart";
  if (first.startsWith("gitgraph")) return "Git Graph";
  if (first.startsWith("mindmap")) return "Mindmap";
  if (first.startsWith("timeline")) return "Timeline";
  if (first.startsWith("journey")) return "Journey";
  if (first.startsWith("quadrantchart")) return "Quadrant";
  if (first.startsWith("xychart")) return "XY Chart";
  return "Mermaid";
}

interface CachedDiagram {
  svg: string;
  width: number;
  height: number;
  diagramType: string;
}

const MAX_CACHE_ENTRIES = 64;
const diagramCache = new Map<string, CachedDiagram>();

function getCachedDiagram(key: string): CachedDiagram | undefined {
  const hit = diagramCache.get(key);
  if (!hit) return undefined;
  diagramCache.delete(key);
  diagramCache.set(key, hit);
  return hit;
}

function setCachedDiagram(key: string, value: CachedDiagram): void {
  if (diagramCache.has(key)) {
    diagramCache.delete(key);
  } else if (diagramCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = diagramCache.keys().next().value;
    if (oldest !== undefined) diagramCache.delete(oldest);
  }
  diagramCache.set(key, value);
}

let mermaidInstancePromise: Promise<Mermaid> | null = null;

function getMermaidInstance(): Promise<Mermaid> {
  if (!mermaidInstancePromise) {
    mermaidInstancePromise = import("mermaid").then((mod) => {
      const instance = mod.createMermaid();
      instance.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        linkSchemes: ["http", "https", "mailto"],
      });
      return instance;
    });
  }
  return mermaidInstancePromise;
}

function buildMermaidConfig(resolvedTheme: "light" | "dark"): InitializeConfig {
  const isDark = resolvedTheme === "dark";
  return {
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    linkSchemes: ["http", "https", "mailto"],
    theme: "base",
    fontFamily: '"Instrument Sans", ui-sans-serif, system-ui, -apple-system, sans-serif',
    flowchart: {
      curve: "basis",
      padding: 14,
      nodeSpacing: 42,
      rankSpacing: 46,
      useMaxWidth: true,
    },
    themeVariables: isDark
      ? {
          darkMode: true,
          background: "transparent",
          fontFamily: '"Instrument Sans", ui-sans-serif, system-ui, -apple-system, sans-serif',
          fontSize: "13px",
          primaryColor: "#231d47",
          primaryTextColor: "#f3f5fa",
          primaryBorderColor: "#8b72ff",
          secondaryColor: "#13263d",
          secondaryTextColor: "#f3f5fa",
          secondaryBorderColor: "#58b4ff",
          tertiaryColor: "#171b29",
          tertiaryTextColor: "#dce1ed",
          tertiaryBorderColor: "#323a54",
          lineColor: "#8c96ae",
          textColor: "#f3f5fa",
          nodeTextColor: "#f3f5fa",
          mainBkg: "#171b29",
          nodeBorder: "#8b72ff",
          clusterBkg: "#121520",
          clusterBorder: "#323a54",
          edgeLabelBackground: "#121520",
          flowchartEdgeLabelColor: "#dce1ed",
          titleColor: "#f3f5fa",
          actorBkg: "#171b29",
          actorBorder: "#8b72ff",
          actorTextColor: "#f3f5fa",
          signalColor: "#aeb7cc",
          signalTextColor: "#f3f5fa",
          noteBkgColor: "#231d47",
          noteTextColor: "#f3f5fa",
          noteBorderColor: "#8b72ff",
        }
      : {
          darkMode: false,
          background: "transparent",
          fontFamily: '"Instrument Sans", ui-sans-serif, system-ui, -apple-system, sans-serif',
          fontSize: "13px",
          primaryColor: "#efecfd",
          primaryTextColor: "#141722",
          primaryBorderColor: "#6346e8",
          secondaryColor: "#e8f4ff",
          secondaryTextColor: "#141722",
          secondaryBorderColor: "#0066b8",
          tertiaryColor: "#eff1f5",
          tertiaryTextColor: "#262a37",
          tertiaryBorderColor: "#c2c9d6",
          lineColor: "#596070",
          textColor: "#141722",
          nodeTextColor: "#141722",
          mainBkg: "#f8f9fb",
          nodeBorder: "#6346e8",
          clusterBkg: "#eff1f5",
          clusterBorder: "#c2c9d6",
          edgeLabelBackground: "#f8f9fb",
          flowchartEdgeLabelColor: "#262a37",
          titleColor: "#141722",
          actorBkg: "#f8f9fb",
          actorBorder: "#6346e8",
          actorTextColor: "#141722",
          signalColor: "#3f4554",
          signalTextColor: "#141722",
          noteBkgColor: "#efecfd",
          noteTextColor: "#141722",
          noteBorderColor: "#6346e8",
        },
  };
}

let renderCounter = 0;

/**
 * Safely parses and sanitizes a Mermaid SVG string into a DOM node without `dangerouslySetInnerHTML`.
 */
function parseSanitizedSvg(svgMarkup: string): SVGSVGElement | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(svgMarkup, "text/html");
  const svg = doc.body.querySelector("svg");
  if (!svg) return null;

  for (const dangerous of svg.querySelectorAll("script, iframe, object, embed")) {
    dangerous.remove();
  }
  const allElements = [svg, ...Array.from(svg.querySelectorAll("*"))];
  for (const el of allElements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
      } else if (
        (name === "href" || name === "xlink:href" || name === "src") &&
        (val.startsWith("javascript:") || val.startsWith("data:text/html"))
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }

  return svg;
}

function SvgCanvas({
  svg,
  naturalWidth,
  zoom,
  fitToContainer,
}: {
  svg: string;
  naturalWidth: number;
  zoom: number;
  fitToContainer: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const parsed = parseSanitizedSvg(svg);
    if (!parsed) {
      host.replaceChildren();
      return;
    }

    const imported = document.importNode(parsed, true);
    imported.setAttribute("role", "img");
    imported.style.display = "block";
    imported.style.height = "auto";
    imported.style.marginInline = "auto";

    if (fitToContainer && zoom === 1) {
      imported.style.width = naturalWidth > 0 ? `${Math.round(naturalWidth)}px` : "100%";
      imported.style.maxWidth = "100%";
    } else if (naturalWidth > 0) {
      const targetWidth = Math.max(160, Math.round(naturalWidth * zoom));
      imported.style.width = `${targetWidth}px`;
      imported.style.maxWidth = "none";
    } else {
      imported.style.width = `${Math.round(100 * zoom)}%`;
      imported.style.maxWidth = zoom > 1 ? "none" : "100%";
    }

    host.replaceChildren(imported);
    return () => {
      host.replaceChildren();
    };
  }, [svg, naturalWidth, zoom, fitToContainer]);

  return <div ref={hostRef} className="min-w-fit select-text" />;
}

export interface MermaidDiagramProps {
  code: string;
  isUserBubble?: boolean;
}

export const MermaidDiagram = memo(function MermaidDiagram({
  code,
  isUserBubble = false,
}: MermaidDiagramProps) {
  const { resolvedTheme } = useTheme();
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const trimmedCode = useMemo(() => code.trim(), [code]);
  const cacheKey = `${resolvedTheme}::${trimmedCode}`;
  const diagramLabel = useMemo(() => detectMermaidDiagramLabel(trimmedCode), [trimmedCode]);

  const [viewMode, setViewMode] = useState<"diagram" | "code">("diagram");
  const [rendered, setRendered] = useState<CachedDiagram | null>(
    () => getCachedDiagram(cacheKey) ?? null,
  );
  const [renderError, setRenderError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(() => !getCachedDiagram(cacheKey));
  const [retryTick, setRetryTick] = useState(0);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [modalZoom, setModalZoom] = useState(1);

  useEffect(() => {
    const cached = getCachedDiagram(cacheKey);
    if (cached && retryTick === 0) {
      setRendered(cached);
      setRenderError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    // Slight debounce prevents parser thrashing while an agent streams a diagram line by line
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const mermaid = await getMermaidInstance();
          renderCounter += 1;
          const svgId = `td-mmd-${instanceId}-${renderCounter}`;
          const result = await mermaid.render(svgId, trimmedCode, {
            config: buildMermaidConfig(resolvedTheme),
          });
          if (cancelled) return;
          const entry: CachedDiagram = {
            svg: result.svg,
            width: Number.isFinite(result.width) ? result.width : 0,
            height: Number.isFinite(result.height) ? result.height : 0,
            diagramType: result.diagramType || "mermaid",
          };
          setCachedDiagram(cacheKey, entry);
          setRendered(entry);
          setRenderError(null);
        } catch (err) {
          if (cancelled) return;
          const msg =
            err instanceof Error ? err.message.split("\n")[0]?.trim() : "Invalid Mermaid syntax";
          setRenderError(msg || "Unable to render diagram");
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cacheKey, trimmedCode, resolvedTheme, instanceId, retryTick]);

  const handleCopy = useCallback(() => {
    void navigator.clipboard?.writeText(trimmedCode).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  }, [trimmedCode]);

  const handleDownloadSvg = useCallback(() => {
    if (!rendered?.svg) return;
    const blob = new Blob([rendered.svg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `trackerdo-${diagramLabel.toLowerCase().replace(/\s+/g, "-")}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, [rendered?.svg, diagramLabel]);

  const openExpanded = () => {
    setModalZoom(1);
    setExpanded(true);
  };

  const showingDiagram = viewMode === "diagram" && !renderError;

  return (
    <>
      <div
        data-mermaid-diagram=""
        data-mermaid-state={
          renderError ? "error" : loading && !rendered ? "loading" : showingDiagram ? "svg" : "code"
        }
        className={`my-2 overflow-hidden rounded-[10px] border text-left ${
          isUserBubble
            ? "border-white/25 bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
            : "border-transparent bg-[var(--surface-subtle)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
        }`}
      >
        {/* Header toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <Workflow
              className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand)]"
              strokeWidth={1.85}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            <span className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--text-muted)] truncate">
              {diagramLabel}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {/* Diagram / Code view switch */}
            <fieldset
              aria-label="Diagram view mode"
              className="m-0 inline-flex items-center rounded-[7px] border-0 bg-[var(--surface-muted)] p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewMode === "diagram"}
                onClick={() => setViewMode("diagram")}
                className={`inline-flex items-center gap-1 rounded-[5px] px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                  viewMode === "diagram"
                    ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>Diagram</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === "code"}
                onClick={() => setViewMode("code")}
                className={`inline-flex items-center gap-1 rounded-[5px] px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                  viewMode === "code"
                    ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--shadow-border)]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Code2
                  className="h-3 w-3 shrink-0"
                  strokeWidth={1.75}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span>Code</span>
              </button>
            </fieldset>

            {rendered && (
              <button
                type="button"
                onClick={openExpanded}
                title="Expand diagram fullscreen"
                aria-label="Expand diagram fullscreen"
                className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <Maximize2
                  className="h-3 w-3"
                  strokeWidth={1.85}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
              </button>
            )}

            <button
              type="button"
              onClick={handleCopy}
              title="Copy Mermaid source"
              aria-label={copied ? "Copied Mermaid source" : "Copy Mermaid source"}
              className="inline-flex h-6 items-center gap-1 rounded-[6px] ps-1.5 pe-2 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check
                    className="h-3 w-3 text-emerald-500"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy
                    className="h-3 w-3"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <span>Copy</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Diagram / Fallback / Code body */}
        {viewMode === "code" ? (
          <pre className="overflow-x-auto overscroll-x-contain p-3 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)]">
            <code>{trimmedCode}</code>
          </pre>
        ) : renderError ? (
          <div className="space-y-2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] text-amber-800 dark:text-amber-200">
              <div className="flex items-center gap-1.5 min-w-0">
                <AlertCircle
                  className="h-3.5 w-3.5 shrink-0"
                  strokeWidth={1.85}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <span className="truncate">Could not render diagram — showing source</span>
              </div>
              <button
                type="button"
                onClick={() => setRetryTick((t) => t + 1)}
                className="inline-flex shrink-0 items-center gap-1 rounded-[6px] bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold hover:bg-amber-500/25 transition-colors cursor-pointer"
              >
                <RefreshCw
                  className="h-3 w-3"
                  strokeWidth={1.85}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                Retry
              </button>
            </div>
            <pre className="overflow-x-auto overscroll-x-contain rounded-[8px] border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2.5 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)]">
              <code>{trimmedCode}</code>
            </pre>
          </div>
        ) : rendered ? (
          <div className="relative overflow-auto overscroll-contain max-h-[460px] bg-[var(--surface-card)] p-3 sm:p-4">
            <SvgCanvas svg={rendered.svg} naturalWidth={rendered.width} zoom={1} fitToContainer />
          </div>
        ) : (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center justify-center gap-2 bg-[var(--surface-card)] px-4 py-8 text-xs text-[var(--text-muted)]"
          >
            <Workflow
              className="h-4 w-4 animate-pulse text-[var(--accent-brand)] motion-reduce:animate-none"
              strokeWidth={1.75}
              absoluteStrokeWidth
              aria-hidden="true"
            />
            <span>Rendering {diagramLabel.toLowerCase()}…</span>
          </div>
        )}
      </div>

      {/* Fullscreen interactive zoom modal */}
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogBackdrop className="fixed inset-0 m-0 h-dvh w-full max-w-none max-h-none border-0 bg-black/75 backdrop-blur-sm transition-opacity duration-200 ease-out data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none" />
        <DialogContent
          data-drawer-no-drag
          className="fixed inset-0 m-0 flex h-dvh w-full max-w-none max-h-none flex-col border-0 bg-transparent p-3 sm:p-6 outline-none overscroll-contain pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-[opacity,transform] duration-200 ease-out data-starting-style:opacity-0 data-starting-style:scale-[0.985] data-ending-style:opacity-0 data-ending-style:scale-[0.985] motion-reduce:transition-none"
        >
          <div className="flex flex-1 min-h-0 flex-col overflow-hidden rounded-[16px] border border-transparent bg-[var(--surface-card)] text-[var(--text-primary)] shadow-[var(--toast-shadow)]">
            <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-default)] bg-[var(--surface-subtle)] px-4 py-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <Workflow
                  className="h-4 w-4 shrink-0 text-[var(--accent-brand)]"
                  strokeWidth={1.85}
                  absoluteStrokeWidth
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <DialogTitle className="truncate text-sm font-semibold text-[var(--text-primary)]">
                    {diagramLabel} Diagram
                  </DialogTitle>
                  <DialogDescription className="sr-only">
                    Expanded Mermaid diagram viewer with zoom, download, and copy controls.
                  </DialogDescription>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <div className="inline-flex items-center rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] p-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setModalZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))
                    }
                    disabled={modalZoom <= 0.5}
                    aria-label="Zoom out"
                    title="Zoom out"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
                  >
                    <ZoomOut
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setModalZoom(1)}
                    title="Reset zoom to 100%"
                    className="px-2 font-mono text-[11px] font-semibold tabular-nums text-[var(--text-primary)] hover:text-[var(--accent-brand-text)] cursor-pointer"
                  >
                    {Math.round(modalZoom * 100)}%
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setModalZoom((z) => Math.min(2.5, Number((z + 0.25).toFixed(2))))
                    }
                    disabled={modalZoom >= 2.5}
                    aria-label="Zoom in"
                    title="Zoom in"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
                  >
                    <ZoomIn
                      className="h-3.5 w-3.5"
                      strokeWidth={1.75}
                      absoluteStrokeWidth
                      aria-hidden="true"
                    />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleDownloadSvg}
                  disabled={!rendered?.svg}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] ps-2.5 pe-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-40 transition-colors cursor-pointer"
                >
                  <Download
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <span className="hidden sm:inline">SVG</span>
                </button>

                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] ps-2.5 pe-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check
                        className="h-3.5 w-3.5 text-emerald-500"
                        strokeWidth={2}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy
                        className="h-3.5 w-3.5"
                        strokeWidth={1.75}
                        absoluteStrokeWidth
                        aria-hidden="true"
                      />
                      <span>Copy</span>
                    </>
                  )}
                </button>

                <DialogClose
                  aria-label="Close expanded diagram"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <X
                    className="h-4 w-4"
                    strokeWidth={1.85}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                </DialogClose>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto overscroll-contain p-5 sm:p-8 flex items-start justify-center bg-[var(--surface-card)]">
              {rendered && (
                <SvgCanvas
                  svg={rendered.svg}
                  naturalWidth={rendered.width}
                  zoom={modalZoom}
                  fitToContainer={modalZoom === 1}
                />
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
});
