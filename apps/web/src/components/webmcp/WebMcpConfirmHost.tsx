import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { ShieldAlert, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import {
  resolveCurrentWebMcpConfirm,
  subscribeWebMcpConfirm,
  type WebMcpConfirmationRequest,
} from "../../lib/webmcp/index.js";

export function WebMcpConfirmHost() {
  const [request, setRequest] = useState<WebMcpConfirmationRequest | null>(null);

  useEffect(() => subscribeWebMcpConfirm(setRequest), []);

  return (
    <div data-agent-hidden>
      <AlertDialog
        open={Boolean(request)}
        onOpenChange={(open) => {
          if (!open && request) {
            resolveCurrentWebMcpConfirm(false);
          }
        }}
      >
        <AlertDialogBackdrop className="fixed inset-0 z-[100] bg-black/55 backdrop-blur-[2px] transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0" />
        <AlertDialogContent className="fixed left-1/2 top-1/2 z-[101] w-[min(460px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 rounded-[14px] border border-transparent bg-[var(--surface-card)] p-5 text-[var(--text-body)] shadow-[var(--shadow-border),0_20px_50px_-12px_rgba(9,12,29,0.35)] outline-none transition-[opacity,transform] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0">
          {request && (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <span
                  className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] ${
                    request.destructive
                      ? "bg-red-500/12 text-red-600 dark:text-red-400"
                      : "bg-[var(--accent-brand-soft)] text-[var(--accent-brand)]"
                  }`}
                >
                  {request.destructive ? (
                    <ShieldAlert className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <Sparkles className="h-5 w-5" aria-hidden="true" />
                  )}
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="mono-label">WEBMCP AGENT REQUEST</span>
                    <code className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                      {request.toolName}
                    </code>
                  </div>
                  <AlertDialogTitle className="text-base font-bold text-[var(--text-primary)] tracking-[-0.02em]">
                    {request.title}
                  </AlertDialogTitle>
                  <AlertDialogDescription className="text-sm text-[var(--text-secondary)] leading-relaxed">
                    {request.description}
                  </AlertDialogDescription>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <AlertDialogClose
                  onClick={() => resolveCurrentWebMcpConfirm(false)}
                  className="inline-flex h-9 items-center justify-center rounded-[8px] bg-[var(--surface-card)] px-4 text-[13px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-border)] hover:bg-[var(--surface-hover)] cursor-pointer transition-colors"
                >
                  Cancel
                </AlertDialogClose>
                <AlertDialogClose
                  value="confirm"
                  onClick={() => resolveCurrentWebMcpConfirm(true)}
                  className={`inline-flex h-9 items-center justify-center rounded-[8px] px-4 text-[13px] font-semibold cursor-pointer transition-colors ${
                    request.destructive
                      ? "bg-red-600 text-white hover:bg-red-700"
                      : "bg-[var(--accent-brand)] text-white hover:bg-[var(--accent-brand-hover)]"
                  }`}
                >
                  {request.confirmLabel ?? "Approve Action"}
                </AlertDialogClose>
              </div>
            </div>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
