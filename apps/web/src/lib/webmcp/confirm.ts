export interface WebMcpConfirmationRequest {
  id: string;
  toolName: string;
  title: string;
  description: string;
  destructive?: boolean;
  confirmLabel?: string;
}

interface QueuedConfirmation {
  request: WebMcpConfirmationRequest;
  resolve: (approved: boolean) => void;
  cleanupAbort?: () => void;
}

type ConfirmListener = (current: WebMcpConfirmationRequest | null) => void;

const queue: QueuedConfirmation[] = [];
const listeners = new Set<ConfirmListener>();
let nextId = 1;

function emit() {
  const current = queue[0]?.request ?? null;
  for (const listener of listeners) {
    listener(current);
  }
}

export function subscribeWebMcpConfirm(listener: ConfirmListener): () => void {
  listeners.add(listener);
  listener(queue[0]?.request ?? null);
  return () => {
    listeners.delete(listener);
  };
}

export function resolveCurrentWebMcpConfirm(approved: boolean): void {
  const head = queue.shift();
  if (!head) return;
  head.cleanupAbort?.();
  head.resolve(approved);
  emit();
}

export function requestWebMcpConfirmation(options: {
  toolName: string;
  title?: string;
  description: string;
  destructive?: boolean;
  confirmLabel?: string;
  signal?: AbortSignal;
}): Promise<boolean> {
  if (typeof window === "undefined") {
    return Promise.resolve(false);
  }
  if (options.signal?.aborted) {
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    const id = `webmcp-confirm-${nextId++}`;
    const item: QueuedConfirmation = {
      request: {
        id,
        toolName: options.toolName,
        title: options.title ?? "Approve Agent Action",
        description: options.description,
        destructive: options.destructive ?? false,
        confirmLabel: options.confirmLabel ?? "Approve Action",
      },
      resolve,
    };

    if (options.signal) {
      const onAbort = () => {
        const idx = queue.indexOf(item);
        if (idx !== -1) {
          queue.splice(idx, 1);
          resolve(false);
          emit();
        }
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
      item.cleanupAbort = () => {
        options.signal?.removeEventListener("abort", onAbort);
      };
    }

    queue.push(item);
    if (queue.length === 1) {
      emit();
    }
  });
}
