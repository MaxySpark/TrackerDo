import { MarbleButton, StatusPill } from "@trackerdo/ui";
import { Button } from "@ui-sdk/react/button";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { Input } from "@ui-sdk/react/input";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Textarea } from "@ui-sdk/react/textarea";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  History,
  Layers,
  Play,
  RefreshCw,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { trackerAgent } from "../../lib/agent.js";
import {
  type WebMcpCallLogEntry,
  type WebMcpPageContext,
  type WebMcpToolSummary,
  webMcpRegistry,
} from "../../lib/webmcp/index.js";

function buildDefaultArgsJson(tool: WebMcpToolSummary): string {
  const sample: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(tool.inputSchema.properties ?? {})) {
    if (prop.default !== undefined) {
      sample[key] = prop.default;
    } else if (prop.enum && prop.enum.length > 0) {
      sample[key] = prop.enum[0];
    } else if (tool.inputSchema.required?.includes(key)) {
      if (prop.type === "number" || prop.type === "integer") sample[key] = 1;
      else if (prop.type === "boolean") sample[key] = true;
      else if (prop.type === "array") sample[key] = [];
      else sample[key] = "";
    }
  }
  return JSON.stringify(sample, null, 2);
}

export function WebMcpStatusTrigger({ compact = false }: { compact?: boolean }) {
  const [count, setCount] = useState(() => webMcpRegistry.listTools().length);

  useEffect(() => {
    setCount(webMcpRegistry.listTools().length);
    return webMcpRegistry.subscribe(() => {
      setCount(webMcpRegistry.listTools().length);
    });
  }, []);

  return (
    <div data-agent-hidden>
      <Button
        type="button"
        onClick={() => webMcpRegistry.toggleInspector()}
        aria-label={`Open WebMCP Tools Inspector (${count} tools active)`}
        title="WebMCP Tools Inspector (Ctrl+Shift+M)"
        className={
          compact
            ? "inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2 text-[11px] font-mono font-semibold text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
            : "w-full flex items-center justify-between rounded-[8px] border border-transparent bg-[var(--surface-card)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] px-3 py-2 text-xs transition-colors cursor-pointer"
        }
      >
        <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] font-medium">
          <Cpu className="h-3.5 w-3.5 text-[var(--accent-brand)]" aria-hidden="true" />
          <span>WebMCP</span>
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="rounded-full bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-brand-text)] tabular-nums">
            {count + 3} tools
          </span>
        </span>
      </Button>
    </div>
  );
}

export function WebMcpInspectorModal() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState("tools");
  const [tools, setTools] = useState<WebMcpToolSummary[]>(() => webMcpRegistry.listTools());
  const [pageCtx, setPageCtx] = useState<WebMcpPageContext>(() => webMcpRegistry.getPageContext());
  const [callLog, setCallLog] = useState<WebMcpCallLogEntry[]>(() => webMcpRegistry.getCallLog());
  const [search, setSearch] = useState("");
  const [selectedToolName, setSelectedToolName] = useState<string | null>(null);
  const [argsJson, setArgsJson] = useState("{}");
  const [running, setRunning] = useState(false);
  const [lastOutput, setLastOutput] = useState<string | null>(null);
  const [snapshotTick, setSnapshotTick] = useState(0);

  useEffect(() => {
    const unsubOpen = webMcpRegistry.subscribeInspector(setOpen);
    const unsubReg = webMcpRegistry.subscribe(() => {
      setTools(webMcpRegistry.listTools());
      setPageCtx(webMcpRegistry.getPageContext());
      setCallLog(webMcpRegistry.getCallLog());
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "m") {
        event.preventDefault();
        webMcpRegistry.toggleInspector();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unsubOpen();
      unsubReg();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const support = webMcpRegistry.getBrowserSupport();

  const filteredTools = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q),
    );
  }, [tools, search]);

  const pageTools = filteredTools.filter((t) => t.category !== "global");
  const globalTools = filteredTools.filter((t) => t.category === "global");

  const uiSnapshot = useMemo(() => {
    if (!open || tab !== "snapshot") return [];
    void snapshotTick;
    return trackerAgent.snapshot().filter((c) => !c.offPage);
  }, [open, tab, snapshotTick]);

  const unnamedControls = useMemo(
    () => uiSnapshot.filter((c) => c.component !== "more" && c.component !== "closed" && !c.label),
    [uiSnapshot],
  );

  const selectTool = (tool: WebMcpToolSummary) => {
    if (selectedToolName === tool.name) {
      setSelectedToolName(null);
      return;
    }
    setSelectedToolName(tool.name);
    setArgsJson(buildDefaultArgsJson(tool));
    setLastOutput(null);
  };

  const runSelectedTool = async (toolName: string) => {
    setRunning(true);
    setLastOutput(null);
    try {
      const parsed = argsJson.trim() ? (JSON.parse(argsJson) as Record<string, unknown>) : {};
      const res = await webMcpRegistry.invoke(toolName, parsed, { source: "inspector" });
      setLastOutput(JSON.stringify(res, null, 2));
    } catch (err) {
      setLastOutput(
        JSON.stringify(
          { ok: false, error: err instanceof Error ? err.message : "Invalid JSON arguments" },
          null,
          2,
        ),
      );
    } finally {
      setRunning(false);
    }
  };

  const renderToolCard = (tool: WebMcpToolSummary) => {
    const expanded = selectedToolName === tool.name;
    return (
      <div
        key={tool.name}
        className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] overflow-hidden"
      >
        <button
          type="button"
          onClick={() => selectTool(tool)}
          className="w-full flex items-start justify-between gap-2 px-3 py-2.5 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {expanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
              )}
              <code className="font-mono text-xs font-semibold text-[var(--text-primary)] break-all">
                {tool.name}
              </code>
              {tool.annotations.readOnlyHint && <StatusPill tone="mint">READ</StatusPill>}
              {tool.requiresConfirm && <StatusPill tone="amber">CONFIRM</StatusPill>}
              {!tool.annotations.readOnlyHint && !tool.requiresConfirm && (
                <StatusPill tone="blue">WRITE</StatusPill>
              )}
            </div>
            <p className="text-xs text-[var(--text-secondary)] pl-5 leading-relaxed">
              {tool.description}
            </p>
          </div>
          <span className="mono-label shrink-0 uppercase">{tool.category}</span>
        </button>

        {expanded && (
          <div className="border-t border-[var(--border-default)] bg-[var(--surface-card)] p-3 space-y-3">
            <div className="space-y-1">
              <div className="mono-label">INPUT SCHEMA</div>
              <pre className="max-h-36 overflow-auto rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-2 font-mono text-[11px] text-[var(--text-secondary)]">
                {JSON.stringify(tool.inputSchema, null, 2)}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="mono-label">TEST ARGUMENTS (JSON)</span>
                <MarbleButton
                  variant="primary"
                  size="sm"
                  loading={running}
                  onClick={() => void runSelectedTool(tool.name)}
                >
                  <Play className="h-3 w-3" aria-hidden="true" />
                  Run Tool
                </MarbleButton>
              </div>
              <Textarea
                aria-label={`JSON arguments for ${tool.name}`}
                rows={4}
                value={argsJson}
                onValueChange={setArgsJson}
                className="w-full rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] p-2 font-mono text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent-brand)]"
              />
            </div>

            {lastOutput && (
              <div className="space-y-1">
                <div className="mono-label">RESULT</div>
                <pre className="max-h-48 overflow-auto rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-2 font-mono text-[11px] text-[var(--text-primary)] whitespace-pre-wrap break-words">
                  {lastOutput}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div data-agent-hidden>
      <Dialog open={open} onOpenChange={(next) => webMcpRegistry.setInspectorOpen(next)}>
        <DialogBackdrop className="fixed inset-0 z-[90] bg-black/50 backdrop-blur-[2px]" />
        <DialogContent className="fixed left-1/2 top-1/2 z-[91] flex max-h-[86dvh] w-[min(780px,calc(100vw-20px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[14px] border border-transparent bg-[var(--surface-card)] text-[var(--text-body)] shadow-[var(--shadow-border),0_24px_60px_-14px_rgba(9,12,29,0.4)] outline-none">
          <div className="flex items-start justify-between gap-3 border-b border-[var(--border-default)] px-4 py-3.5 sm:px-5">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <DialogTitle className="text-base font-bold text-[var(--text-primary)] tracking-[-0.02em]">
                  WebMCP Tools Inspector
                </DialogTitle>
                <StatusPill tone={support.activeApi === "console-bridge" ? "neutral" : "mint"}>
                  {support.activeApi}
                </StatusPill>
                <StatusPill tone="violet">{pageCtx.route}</StatusPill>
              </div>
              <DialogDescription className="text-xs text-[var(--text-secondary)]">
                Live browser tools exposed for ChatGPT Site Tools, Gemini in Chrome, and WebMCP
                extensions. Shortcut: <kbd className="font-mono">Ctrl/Cmd+Shift+M</kbd>
              </DialogDescription>
            </div>
            <DialogClose
              aria-label="Close WebMCP Inspector"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </DialogClose>
          </div>

          <Tabs
            value={tab}
            onValueChange={(next) => {
              if (next) setTab(next);
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-4 py-2 sm:px-5">
              <TabsList className="inline-flex gap-1 rounded-[10px] bg-[var(--surface-muted)] p-1 border border-[var(--border-default)]">
                <TabsTab
                  value="tools"
                  className="inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs font-semibold text-[var(--text-secondary)] data-[selected]:bg-[var(--surface-card)] data-[selected]:text-[var(--text-primary)] data-[selected]:shadow-[var(--shadow-border)] cursor-pointer"
                >
                  <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                  Tools ({tools.length})
                </TabsTab>
                <TabsTab
                  value="snapshot"
                  className="inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs font-semibold text-[var(--text-secondary)] data-[selected]:bg-[var(--surface-card)] data-[selected]:text-[var(--text-primary)] data-[selected]:shadow-[var(--shadow-border)] cursor-pointer"
                >
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  UI-SDK Snapshot
                </TabsTab>
                <TabsTab
                  value="log"
                  className="inline-flex items-center gap-1.5 rounded-[6px] px-2.5 py-1 text-xs font-semibold text-[var(--text-secondary)] data-[selected]:bg-[var(--surface-card)] data-[selected]:text-[var(--text-primary)] data-[selected]:shadow-[var(--shadow-border)] cursor-pointer"
                >
                  <History className="h-3.5 w-3.5" aria-hidden="true" />
                  Activity ({callLog.length})
                </TabsTab>
              </TabsList>

              {tab === "tools" && (
                <Input
                  type="search"
                  aria-label="Filter WebMCP tools"
                  placeholder="Filter tools…"
                  value={search}
                  onValueChange={setSearch}
                  className="h-8 w-full sm:w-52 rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-card)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)]"
                />
              )}

              {tab === "snapshot" && (
                <div className="flex items-center gap-2">
                  <StatusPill tone={unnamedControls.length === 0 ? "mint" : "amber"}>
                    {unnamedControls.length} unnamed
                  </StatusPill>
                  <MarbleButton
                    variant="outline"
                    size="sm"
                    onClick={() => setSnapshotTick((n) => n + 1)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    Refresh
                  </MarbleButton>
                </div>
              )}

              {tab === "log" && callLog.length > 0 && (
                <MarbleButton
                  variant="ghost"
                  size="sm"
                  onClick={() => webMcpRegistry.clearCallLog()}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Clear
                </MarbleButton>
              )}
            </div>

            <TabsPanel
              value="tools"
              className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5 space-y-4"
            >
              <div className="rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="mono-label">BUILT-IN @UI-SDK/REACT BRIDGE</span>
                  <StatusPill tone="violet">snapshot · query · act</StatusPill>
                </div>
                <p className="text-[var(--text-secondary)]">
                  Always available on <code className="font-mono">document.modelContext</code> (plus{" "}
                  <code className="font-mono">window.agent</code>) to read and drive every mounted
                  ui-sdk control directly.
                </p>
              </div>

              {pageTools.length > 0 && (
                <section className="space-y-2">
                  <div className="mono-label">
                    CURRENT PAGE TOOLS ({pageCtx.title.toUpperCase()} · {pageTools.length})
                  </div>
                  <div className="space-y-2">{pageTools.map(renderToolCard)}</div>
                </section>
              )}

              {globalTools.length > 0 && (
                <section className="space-y-2">
                  <div className="mono-label">GLOBAL WORKSPACE TOOLS ({globalTools.length})</div>
                  <div className="space-y-2">{globalTools.map(renderToolCard)}</div>
                </section>
              )}

              {filteredTools.length === 0 && (
                <p className="text-center text-xs text-[var(--text-muted)] py-6">
                  No tools match "{search}".
                </p>
              )}
            </TabsPanel>

            <TabsPanel
              value="snapshot"
              className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5 space-y-3"
            >
              <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>
                  Showing <strong>{uiSnapshot.length}</strong> active ui-sdk components on{" "}
                  <code className="font-mono">{pageCtx.route}</code>.
                </span>
              </div>
              <div className="space-y-1.5">
                {uiSnapshot.map((entry) => (
                  <div
                    key={entry.ref}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <code className="font-mono text-[11px] font-semibold text-[var(--accent-brand-text)]">
                        {entry.ref}
                      </code>
                      <StatusPill tone="neutral">{entry.component}</StatusPill>
                      <span className="font-medium text-[var(--text-primary)] truncate">
                        {entry.label || (
                          <span className="text-amber-600 dark:text-amber-400">
                            (unnamed control)
                          </span>
                        )}
                      </span>
                      {entry.confirm && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-600 dark:text-amber-400">
                          <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                          confirm
                        </span>
                      )}
                    </div>
                    <code className="font-mono text-[11px] text-[var(--text-muted)]">
                      {entry.actions.join(", ") || "read-only"}
                    </code>
                  </div>
                ))}
              </div>
            </TabsPanel>

            <TabsPanel value="log" className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5 space-y-2">
              {callLog.length === 0 ? (
                <p className="text-center text-xs text-[var(--text-muted)] py-8">
                  No WebMCP tool calls recorded yet in this session.
                </p>
              ) : (
                callLog.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded-[9px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-3 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {entry.ok ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 text-red-500" />
                        )}
                        <code className="font-mono font-semibold text-[var(--text-primary)]">
                          {entry.tool}
                        </code>
                        <StatusPill tone="neutral">{entry.source}</StatusPill>
                      </div>
                      <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
                        {entry.durationMs}ms
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-[var(--text-muted)] break-all">
                      args: {entry.argsPreview}
                    </div>
                    {entry.error ? (
                      <div className="text-[11px] text-red-600 dark:text-red-400 break-words">
                        {entry.error}
                      </div>
                    ) : (
                      entry.resultPreview && (
                        <div className="font-mono text-[11px] text-[var(--text-secondary)] break-all">
                          result: {entry.resultPreview}
                        </div>
                      )
                    )}
                  </div>
                ))
              )}
            </TabsPanel>
          </Tabs>
        </DialogContent>
      </Dialog>
    </div>
  );
}
