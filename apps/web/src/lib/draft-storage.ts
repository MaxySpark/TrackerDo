import type { DevinRunMode } from "@trackerdo/api-contract";

const DEVIN_HANDOFF_PREFIX = "trackerdo:draft:devin-handoff:";
const DEVIN_REPLY_PREFIX = "trackerdo:draft:devin-reply:";
const DEVIN_LAUNCHER_PREFIX = "trackerdo:draft:devin-launcher:";
const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_DRAFTS_PER_PREFIX = 80;

export interface DevinHandoffDraft {
  repos: string[];
  instructions: string;
  includeContext: boolean;
  creatingSession?: boolean;
  updatedAt: number;
}

export interface DevinReplyAttachmentDraft {
  url: string;
  name: string;
  isImage: boolean;
  isVideo?: boolean;
}

export interface DevinReplyDraft {
  text: string;
  attachments: DevinReplyAttachmentDraft[];
  updatedAt: number;
}

export interface DevinLauncherDraft {
  title: string;
  prompt: string;
  repos: string[];
  playbookId: string;
  mode: DevinRunMode;
  bypassApproval: boolean;
  updatedAt: number;
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function pruneOldDrafts(storage: Storage, prefix: string): void {
  try {
    const entries: Array<{ key: string; updatedAt: number }> = [];
    const now = Date.now();
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const raw = storage.getItem(key);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as { updatedAt?: number };
        const ts = typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0;
        if (now - ts > DRAFT_TTL_MS) {
          storage.removeItem(key);
        } else {
          entries.push({ key, updatedAt: ts });
        }
      } catch {
        storage.removeItem(key);
      }
    }
    if (entries.length > MAX_DRAFTS_PER_PREFIX) {
      entries.sort((a, b) => a.updatedAt - b.updatedAt);
      const excess = entries.length - MAX_DRAFTS_PER_PREFIX;
      for (let i = 0; i < excess; i++) {
        const item = entries[i];
        if (item) storage.removeItem(item.key);
      }
    }
  } catch {
    // ignore storage quota/access errors
  }
}

function readJsonDraft<T extends { updatedAt?: number }>(key: string): T | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.updatedAt === "number" && Date.now() - parsed.updatedAt > DRAFT_TTL_MS) {
      storage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeJsonDraft<T extends { updatedAt: number }>(
  prefix: string,
  key: string,
  value: T,
): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
    pruneOldDrafts(storage, prefix);
  } catch {
    // ignore quota errors in private browsing
  }
}

function removeDraft(key: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // ignore
  }
}

export function readDevinHandoffDraft(taskId: string): DevinHandoffDraft | null {
  if (!taskId) return null;
  const raw = readJsonDraft<Partial<DevinHandoffDraft>>(`${DEVIN_HANDOFF_PREFIX}${taskId}`);
  if (!raw) return null;
  return {
    repos: Array.isArray(raw.repos)
      ? raw.repos.filter((r): r is string => typeof r === "string" && r.trim().length > 0)
      : [],
    instructions: typeof raw.instructions === "string" ? raw.instructions : "",
    includeContext: typeof raw.includeContext === "boolean" ? raw.includeContext : true,
    creatingSession: typeof raw.creatingSession === "boolean" ? raw.creatingSession : undefined,
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
  };
}

export function writeDevinHandoffDraft(
  taskId: string,
  draft: Omit<DevinHandoffDraft, "updatedAt">,
): void {
  if (!taskId) return;
  const key = `${DEVIN_HANDOFF_PREFIX}${taskId}`;
  writeJsonDraft(DEVIN_HANDOFF_PREFIX, key, {
    ...draft,
    updatedAt: Date.now(),
  });
}

export function clearDevinHandoffDraft(taskId: string): void {
  if (!taskId) return;
  removeDraft(`${DEVIN_HANDOFF_PREFIX}${taskId}`);
}

export function readDevinReplyDraft(sessionId: string): DevinReplyDraft | null {
  if (!sessionId) return null;
  const raw = readJsonDraft<Partial<DevinReplyDraft>>(`${DEVIN_REPLY_PREFIX}${sessionId}`);
  if (!raw) return null;
  const text = typeof raw.text === "string" ? raw.text : "";
  const attachments = Array.isArray(raw.attachments)
    ? raw.attachments.filter(
        (a): a is DevinReplyAttachmentDraft =>
          Boolean(a) &&
          typeof a === "object" &&
          typeof a.url === "string" &&
          typeof a.name === "string",
      )
    : [];
  if (!text && attachments.length === 0) return null;
  return {
    text,
    attachments,
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
  };
}

export function writeDevinReplyDraft(
  sessionId: string,
  draft: Omit<DevinReplyDraft, "updatedAt">,
): void {
  if (!sessionId) return;
  const key = `${DEVIN_REPLY_PREFIX}${sessionId}`;
  if (!draft.text && draft.attachments.length === 0) {
    removeDraft(key);
    return;
  }
  writeJsonDraft(DEVIN_REPLY_PREFIX, key, {
    ...draft,
    updatedAt: Date.now(),
  });
}

export function clearDevinReplyDraft(sessionId: string): void {
  if (!sessionId) return;
  removeDraft(`${DEVIN_REPLY_PREFIX}${sessionId}`);
}

export function readDevinLauncherDraft(scopeKey: string): DevinLauncherDraft | null {
  const raw = readJsonDraft<Partial<DevinLauncherDraft>>(
    `${DEVIN_LAUNCHER_PREFIX}${scopeKey || "all"}`,
  );
  if (!raw) return null;
  const mode: DevinRunMode =
    raw.mode === "fast" || raw.mode === "lite" || raw.mode === "normal" ? raw.mode : "normal";
  return {
    title: typeof raw.title === "string" ? raw.title : "",
    prompt: typeof raw.prompt === "string" ? raw.prompt : "",
    repos: Array.isArray(raw.repos)
      ? raw.repos.filter((r): r is string => typeof r === "string" && r.trim().length > 0)
      : [],
    playbookId: typeof raw.playbookId === "string" ? raw.playbookId : "",
    mode,
    bypassApproval: Boolean(raw.bypassApproval),
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : Date.now(),
  };
}

export function writeDevinLauncherDraft(
  scopeKey: string,
  draft: Omit<DevinLauncherDraft, "updatedAt">,
): void {
  const key = `${DEVIN_LAUNCHER_PREFIX}${scopeKey || "all"}`;
  if (!draft.title && !draft.prompt && draft.repos.length === 0 && !draft.playbookId) {
    removeDraft(key);
    return;
  }
  writeJsonDraft(DEVIN_LAUNCHER_PREFIX, key, {
    ...draft,
    updatedAt: Date.now(),
  });
}

export function clearDevinLauncherDraft(scopeKey: string): void {
  removeDraft(`${DEVIN_LAUNCHER_PREFIX}${scopeKey || "all"}`);
}
