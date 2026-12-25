import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  DevinAttachment,
  DevinMessage,
  DevinSessionFeed,
  DevinSessionItem,
} from "@trackerdo/api-contract";
import { ActionSpinner, MarbleButton, StatusPill } from "@trackerdo/ui";
import { Textarea } from "@ui-sdk/react/textarea";
import { toast } from "@ui-sdk/react/toast";
import {
  AlertCircle,
  Archive,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  ExternalLink,
  FileText,
  GitMerge,
  GitPullRequest,
  Image as ImageIcon,
  Images,
  Maximize2,
  MessageCircleQuestion,
  Moon,
  Paperclip,
  Play,
  Radio,
  RefreshCw,
  Send,
  User,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { runApi } from "../lib/api-client.js";
import { API_BASE_URL, useSession } from "../lib/auth-client.js";
import {
  clearDevinReplyDraft,
  readDevinReplyDraft,
  writeDevinReplyDraft,
} from "../lib/draft-storage.js";
import { subscribeKeyboardViewport } from "../lib/keyboard-viewport.js";
import { type DevinGalleryItem, DevinImageGallery } from "./DevinImageGallery.js";
import { cleanDevinBubbleText, DevinMarkdown } from "./DevinMarkdown.js";
import { DevinVideoPlayer } from "./DevinVideoPlayer.js";

export type DevinPhase = "working" | "awaiting_input" | "sleeping" | "done" | "stopped" | "failed";

export function getDevinPhase(status: string): DevinPhase {
  const s = status.trim().toLowerCase();
  if (
    s === "blocked" ||
    s === "waiting" ||
    s === "waiting_for_user" ||
    s === "awaiting_input" ||
    s === "needs_input"
  ) {
    return "awaiting_input";
  }
  if (s === "finished" || s === "completed" || s === "archived") {
    return "done";
  }
  if (s === "error" || s === "failed") {
    return "failed";
  }
  if (s === "stopped" || s === "cancelled" || s === "canceled" || s === "expired") {
    return "stopped";
  }
  if (s === "sleeping" || s === "suspended" || s === "paused" || s === "idle") {
    return "sleeping";
  }
  return "working";
}

function isTerminalStatus(status: string): boolean {
  const phase = getDevinPhase(status);
  return phase === "done" || phase === "stopped" || phase === "failed";
}

export function formatDevinStatus(
  status: string,
  agentName = "Devin",
): {
  label: string;
  shortLabel: string;
  phase: DevinPhase;
  tone: "mint" | "amber" | "blue" | "violet" | "neutral";
  tooltip: string;
} {
  const s = status.trim().toLowerCase();
  const phase = getDevinPhase(s);
  if (phase === "awaiting_input") {
    return {
      label: "WAITING FOR INPUT",
      shortLabel: "needs input",
      phase,
      tone: "violet",
      tooltip: `${agentName} paused this step and is waiting for your reply or review (${s || "blocked"})`,
    };
  }
  if (phase === "done") {
    return {
      label: "DONE",
      shortLabel: "done",
      phase,
      tone: "mint",
      tooltip: `${agentName} completed this session`,
    };
  }
  if (phase === "failed") {
    return {
      label: s.toUpperCase() || "FAILED",
      shortLabel: s || "failed",
      phase,
      tone: "amber",
      tooltip: `${agentName} reported status: ${s || "failed"}`,
    };
  }
  if (phase === "stopped") {
    return {
      label: "STOPPED",
      shortLabel: "stopped",
      phase,
      tone: "neutral",
      tooltip: `${agentName} session was stopped`,
    };
  }
  if (phase === "sleeping") {
    return {
      label: "SLEEPING",
      shortLabel: "sleeping",
      phase,
      tone: "neutral",
      tooltip: `${agentName} session is sleeping — send a reply to wake it up`,
    };
  }
  const isStarting = s === "new" || s === "creating" || s === "initializing" || s === "queued";
  return {
    label: isStarting ? "STARTING" : "WORKING",
    shortLabel: isStarting ? "starting" : "working",
    phase,
    tone: "blue",
    tooltip: `${agentName} is actively running (${s || "working"})`,
  };
}

function formatMsgTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function formatFileSize(bytes?: number | null): string | null {
  if (!bytes || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function buildDisplayMediaUrl(sessionRowId: string, rawUrl: string): string {
  if (rawUrl.includes("/api/v1/uploads/")) {
    return rawUrl.startsWith("/") ? `${API_BASE_URL}${rawUrl}` : rawUrl;
  }
  if (/devin\.ai/i.test(rawUrl) || /127\.0\.0\.1|localhost/i.test(rawUrl)) {
    return `${API_BASE_URL}/api/v1/devin/sessions/${encodeURIComponent(sessionRowId)}/attachment?url=${encodeURIComponent(rawUrl)}`;
  }
  return rawUrl;
}

const SCREENSHOT_PROMPT_HINT_RE =
  /\b(screenshots?|screen\s*shots?|screen\s*captures?|visual\s+(?:proof|check|verification|diff|evidence)|capture\s+(?:a\s+|the\s+)?(?:screenshot|image|ui|screen|view)|give\s+(?:me\s+)?(?:a\s+)?(?:screenshot|image|pic)|show\s+(?:me\s+)?(?:a\s+)?(?:screenshot|visual)|attach\s+(?:a\s+)?(?:screenshot|image|video|recording))\b/i;

function formatAuthorLabel(
  msg: DevinMessage,
  isUser: boolean,
  currentUserName: string | null,
  agentLabel = "Devin",
): string {
  if (!isUser) return agentLabel;
  const raw = msg.username?.trim() ?? "";
  const isGenericApiUser = !raw || /^api[\s_-]*user$/i.test(raw) || raw.toLowerCase() === "you";
  if (isGenericApiUser) {
    return currentUserName || "You";
  }
  return raw;
}

function ImageAttachmentCard({
  att,
  mediaSrc,
  isUser,
  onZoom,
}: {
  att: DevinAttachment;
  mediaSrc: string;
  isUser: boolean;
  onZoom: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const sizeLabel = formatFileSize(att.fileSize);
  const dimsLabel = att.width && att.height ? `${att.width}×${att.height}` : null;
  const metaCaption = [dimsLabel, sizeLabel].filter(Boolean).join(" · ");

  if (failed) {
    return (
      <a
        href={att.url}
        target="_blank"
        rel="noreferrer"
        className={`inline-flex items-center gap-1.5 rounded-[10px] border px-2.5 py-2 text-[11px] font-medium hover:underline ${
          isUser
            ? "border-white/25 bg-white/15 text-white"
            : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-primary)]"
        }`}
      >
        <ImageIcon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="truncate max-w-[180px]">{att.name}</span>
        <ExternalLink className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
      </a>
    );
  }

  return (
    <button
      type="button"
      onClick={onZoom}
      className={`group relative overflow-hidden rounded-[10px] border text-left transition cursor-pointer ${
        isUser
          ? "border-white/25 bg-black/20"
          : "border-[var(--border-default)] bg-[var(--surface-subtle)] hover:border-[var(--accent-brand)]"
      }`}
      title={`Click to open ${att.name} in gallery`}
    >
      <div className="relative overflow-hidden bg-black/5">
        <img
          src={mediaSrc}
          alt={att.name}
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-36 w-full object-cover outline outline-1 -outline-offset-1 outline-[var(--image-outline)] transition duration-200 group-hover:scale-[1.02]"
        />
        <span className="absolute right-1.5 top-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/55 text-white opacity-90 sm:opacity-0 transition sm:group-hover:opacity-100">
          <Maximize2 className="h-3 w-3" aria-hidden="true" />
        </span>
      </div>
      <div
        className={`flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] ${
          isUser ? "text-white/90" : "text-[var(--text-secondary)]"
        }`}
      >
        <span className="truncate font-medium">{att.name}</span>
        {metaCaption && <span className="font-mono shrink-0 opacity-80">{metaCaption}</span>}
      </div>
    </button>
  );
}

const VIDEO_URL_RE = /\.(mp4|webm|mov|m4v|ogv|ogg)(?:[?#].*)?$/i;
const DEVIN_RECORDING_RE = /(?:^|[/_-])rec-[0-9a-f]{6,}/i;
const VIDEO_PATH_HINT_RE = /\/attachments\/.*(recording|screencast|screen[-_]?record|video)/i;

function isVideoAttachment(att: {
  url?: string;
  name?: string;
  contentType?: string | null;
}): boolean {
  if (att.contentType?.toLowerCase().startsWith("video/")) return true;
  if (att.url && VIDEO_URL_RE.test(att.url)) return true;
  if (att.name && VIDEO_URL_RE.test(att.name)) return true;
  if (att.url && (DEVIN_RECORDING_RE.test(att.url) || VIDEO_PATH_HINT_RE.test(att.url))) {
    return true;
  }
  if (att.name && DEVIN_RECORDING_RE.test(att.name)) return true;
  return false;
}

function VideoAttachmentCard({
  att,
  mediaSrc,
  isUser,
  onExpand,
}: {
  att: DevinAttachment;
  mediaSrc: string;
  isUser: boolean;
  onExpand: () => void;
}) {
  const sizeLabel = formatFileSize(att.fileSize);
  const dimsLabel = att.width && att.height ? `${att.width}×${att.height}` : null;
  const metaCaption = [dimsLabel, sizeLabel].filter(Boolean).join(" · ");

  return (
    <DevinVideoPlayer
      src={mediaSrc}
      originalUrl={att.url}
      name={att.name}
      metaCaption={metaCaption || null}
      variant="inline"
      isUserBubble={isUser}
      onExpand={onExpand}
    />
  );
}

interface UploadedDraftAttachment {
  url: string;
  name: string;
  isImage: boolean;
  isVideo?: boolean;
}

export interface DevinSessionPanelProps {
  session: DevinSessionItem;
}

export const DevinSessionPanel = memo(
  function DevinSessionPanel({ session: initialSession }: DevinSessionPanelProps) {
    const queryClient = useQueryClient();
    const authSession = useSession();
    const currentUserName = authSession.data?.user?.name?.trim() || null;

    const [liveEnabled, setLiveEnabled] = useState(!isTerminalStatus(initialSession.status));
    const [streamConnected, setStreamConnected] = useState(false);
    const [liveFeed, setLiveFeed] = useState<DevinSessionFeed | null>(null);
    const initialReplyDraft = readDevinReplyDraft(initialSession.id);
    const [replyText, setReplyText] = useState(() => initialReplyDraft?.text ?? "");
    const [t3SendMode, setT3SendMode] = useState<"auto" | "steer" | "queue" | "restart">("auto");
    const [t3CaptureScreenshots, setT3CaptureScreenshots] = useState(false);
    const [draftAttachments, setDraftAttachments] = useState<UploadedDraftAttachment[]>(
      () => initialReplyDraft?.attachments ?? [],
    );
    const [uploading, setUploading] = useState(false);
    const [pendingOutgoing, setPendingOutgoing] = useState<{
      text: string;
      attachments: UploadedDraftAttachment[];
    } | null>(null);
    const [awaitingDevinResume, setAwaitingDevinResume] = useState<{
      submittedAt: number;
      baselineDevinMsgCount: number;
    } | null>(null);
    const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
    const [failedThumbIds, setFailedThumbIds] = useState<Record<string, boolean>>({});
    const [mediaStripExpanded, setMediaStripExpanded] = useState(() =>
      typeof window === "undefined" ? true : window.innerWidth >= 640,
    );

    const feedScrollRef = useRef<HTMLDivElement>(null);
    const feedContentRef = useRef<HTMLDivElement>(null);
    const isPinnedToBottomRef = useRef(true);
    const hasInitialScrollRef = useRef(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const loadedDraftSessionRef = useRef(initialSession.id);
    const replyTextRef = useRef(replyText);
    replyTextRef.current = replyText;
    const draftAttachmentsRef = useRef(draftAttachments);
    draftAttachmentsRef.current = draftAttachments;

    useEffect(() => {
      if (loadedDraftSessionRef.current === initialSession.id) return;
      loadedDraftSessionRef.current = initialSession.id;
      const saved = readDevinReplyDraft(initialSession.id);
      setReplyText(saved?.text ?? "");
      setDraftAttachments(saved?.attachments ?? []);
    }, [initialSession.id]);

    const updateReplyText = (next: string) => {
      replyTextRef.current = next;
      setReplyText(next);
      writeDevinReplyDraft(initialSession.id, {
        text: next,
        attachments: draftAttachmentsRef.current,
      });
    };

    const updateDraftAttachments = (
      updater: (prev: UploadedDraftAttachment[]) => UploadedDraftAttachment[],
    ) => {
      setDraftAttachments((prev) => {
        const next = updater(prev);
        draftAttachmentsRef.current = next;
        writeDevinReplyDraft(initialSession.id, { text: replyTextRef.current, attachments: next });
        return next;
      });
    };

    const feedQuery = useQuery({
      queryKey: ["devin", "feed", initialSession.id],
      queryFn: () => runApi((api) => api.devin.getFeed({ params: { id: initialSession.id } })),
    });

    const activeFeed: DevinSessionFeed | null = liveFeed ?? feedQuery.data ?? null;
    const session = activeFeed?.session ?? initialSession;
    const messages: readonly DevinMessage[] = activeFeed?.messages ?? [];
    const sessionAttachments: readonly DevinAttachment[] = activeFeed?.attachments ?? [];
    const terminal = isTerminalStatus(session.status);

    // Deduplicated gallery list combining all session + message images & videos for seamless browsing
    const galleryImages = useMemo<DevinGalleryItem[]>(() => {
      const items: DevinGalleryItem[] = [];
      const seen = new Set<string>();

      const addAtt = (att: DevinAttachment) => {
        const isVideo = isVideoAttachment(att);
        if (!att.isImage && !isVideo) return;
        const key = att.url || att.id;
        if (seen.has(key)) return;
        seen.add(key);
        items.push({
          id: att.id,
          src: buildDisplayMediaUrl(session.id, att.url),
          originalUrl: att.url,
          name: att.name,
          kind: isVideo ? "video" : "image",
          contentType: att.contentType ?? null,
          width: att.width,
          height: att.height,
          fileSize: att.fileSize,
        });
      };

      for (const att of sessionAttachments) addAtt(att);
      for (const msg of messages) {
        for (const att of msg.attachments) addAtt(att);
      }
      return items;
    }, [session.id, sessionAttachments, messages]);

    const openGalleryForAttachment = (att: DevinAttachment) => {
      const idx = galleryImages.findIndex(
        (img) => img.originalUrl === att.url || img.id === att.id,
      );
      setGalleryIndex(Math.max(idx, 0));
    };

    useEffect(() => {
      if (feedQuery.data && !liveFeed) {
        setLiveFeed(feedQuery.data);
        if (feedQuery.data.session.pullRequests.length > 0) {
          void queryClient.invalidateQueries({ queryKey: ["tasks"] });
        }
      }
    }, [feedQuery.data, liveFeed, queryClient]);

    // Real-time Server-Sent Events (SSE) push subscription
    useEffect(() => {
      if (!liveEnabled || terminal) {
        setStreamConnected(false);
        return;
      }

      let closed = false;
      let es: EventSource | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

      const connect = () => {
        if (closed) return;
        const streamUrl = `${API_BASE_URL}/api/v1/devin/sessions/${encodeURIComponent(initialSession.id)}/stream`;
        es = new EventSource(streamUrl, { withCredentials: true });

        es.addEventListener("open", () => {
          if (!closed) setStreamConnected(true);
        });

        const handlePayload = (ev: MessageEvent) => {
          if (closed) return;
          try {
            const parsed = JSON.parse(ev.data) as DevinSessionFeed;
            setLiveFeed(parsed);
            queryClient.setQueryData(["devin", "feed", initialSession.id], parsed);
            void queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] });
            void queryClient.invalidateQueries({ queryKey: ["notifications"] });
            if (parsed.session.pullRequests.length > 0) {
              void queryClient.invalidateQueries({ queryKey: ["tasks"] });
            }
          } catch {
            // ignore malformed SSE frame
          }
        };

        es.addEventListener("snapshot", handlePayload);
        es.addEventListener("update", handlePayload);

        es.addEventListener("done", () => {
          if (!closed) {
            setStreamConnected(false);
            setLiveEnabled(false);
          }
          es?.close();
        });

        es.onerror = () => {
          setStreamConnected(false);
          es?.close();
          if (!closed) {
            reconnectTimer = setTimeout(connect, 2500);
          }
        };
      };

      connect();

      return () => {
        closed = true;
        setStreamConnected(false);
        if (reconnectTimer) clearTimeout(reconnectTimer);
        es?.close();
      };
    }, [liveEnabled, terminal, initialSession.id, queryClient]);

    const msgCount = messages.length;
    const devinMsgCount = useMemo(
      () => messages.filter((m) => m.source === "devin").length,
      [messages],
    );
    const rawPhase = getDevinPhase(session.status);

    // Clear optimistic "resuming after submit" indicator once Devin replies, transitions to working/terminal, or 25s elapse
    useEffect(() => {
      if (!awaitingDevinResume) return;
      if (
        devinMsgCount > awaitingDevinResume.baselineDevinMsgCount ||
        rawPhase === "working" ||
        rawPhase === "done" ||
        rawPhase === "failed"
      ) {
        setAwaitingDevinResume(null);
        return;
      }
      const remaining = Math.max(0, 25_000 - (Date.now() - awaitingDevinResume.submittedAt));
      const timer = setTimeout(() => setAwaitingDevinResume(null), remaining);
      return () => clearTimeout(timer);
    }, [awaitingDevinResume, devinMsgCount, rawPhase]);

    const scrollFeedToBottom = useCallback((behavior: "auto" | "smooth" = "auto") => {
      const el = feedScrollRef.current;
      if (!el) return;
      if (behavior === "smooth") {
        el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
      } else {
        el.scrollTop = el.scrollHeight;
      }
    }, []);

    const handleFeedScroll = () => {
      const el = feedScrollRef.current;
      if (!el) return;
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      isPinnedToBottomRef.current = distanceFromBottom <= 96;
    };

    // Reset pin state when switching sessions
    useEffect(() => {
      if (!initialSession.id) return;
      isPinnedToBottomRef.current = true;
      hasInitialScrollRef.current = false;
    }, [initialSession.id]);

    // Pin to bottom on initial load (instant) and on new incoming/outgoing messages when near bottom
    useEffect(() => {
      if (msgCount === 0 && !pendingOutgoing) return;
      if (pendingOutgoing) {
        isPinnedToBottomRef.current = true;
      }
      if (!hasInitialScrollRef.current) {
        hasInitialScrollRef.current = true;
        isPinnedToBottomRef.current = true;
        const raf1 = window.requestAnimationFrame(() => {
          scrollFeedToBottom("auto");
          window.requestAnimationFrame(() => scrollFeedToBottom("auto"));
        });
        return () => window.cancelAnimationFrame(raf1);
      }
      if (isPinnedToBottomRef.current) {
        scrollFeedToBottom("smooth");
      }
    }, [msgCount, pendingOutgoing, scrollFeedToBottom]);

    // Keep pinned to bottom as async images, videos, or markdown expand height
    useEffect(() => {
      const content = feedContentRef.current;
      if (!content || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(() => {
        if (isPinnedToBottomRef.current) {
          scrollFeedToBottom("auto");
        }
      });
      observer.observe(content);
      return () => observer.disconnect();
    }, [scrollFeedToBottom]);

    useEffect(() => {
      return subscribeKeyboardViewport((detail) => {
        if (detail.open) {
          window.setTimeout(() => {
            if (isPinnedToBottomRef.current) {
              scrollFeedToBottom("auto");
            }
          }, 120);
        }
      });
    }, [scrollFeedToBottom]);

    const isT3Code = session.provider === "t3code";
    const t3Meta = session.metadata ?? null;
    const providerDisplayName = isT3Code ? "T3 Code" : "Devin";
    const agentAuthorName = isT3Code ? t3Meta?.agentHarness || "T3 Code" : "Devin";

    const manualRefreshMutation = useMutation({
      mutationFn: () => runApi((api) => api.devin.getFeed({ params: { id: initialSession.id } })),
      onSuccess: async (fresh) => {
        setLiveFeed(fresh);
        queryClient.setQueryData(["devin", "feed", initialSession.id], fresh);
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
          queryClient.invalidateQueries({ queryKey: ["notifications"] }),
          queryClient.invalidateQueries({ queryKey: ["tasks"] }),
        ]);
        toast.info(
          `${agentAuthorName}: ${formatDevinStatus(fresh.session.status, agentAuthorName).label} (${fresh.messages.length} msgs)`,
        );
      },
      onError: (err) => {
        toast.error(
          err instanceof Error ? err.message : `Could not refresh ${providerDisplayName} session`,
        );
      },
    });

    const fetchScreenshotsMutation = useMutation({
      mutationFn: () =>
        runApi((api) => api.devin.fetchScreenshots({ params: { id: initialSession.id } })),
      onSuccess: async (res) => {
        setLiveEnabled(true);
        setAwaitingDevinResume({
          submittedAt: Date.now(),
          baselineDevinMsgCount: devinMsgCount,
        });
        setLiveFeed((prev) =>
          prev
            ? { ...prev, session: res.session }
            : { session: res.session, messages: [], attachments: [] },
        );
        await queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] });
        toast.success(
          res.localPathsDetected > 0
            ? `Asked ${agentAuthorName} to upload ${res.localPathsDetected} detected screenshot(s) to TrackerDo`
            : `Asked ${agentAuthorName} to upload any captured screenshots to TrackerDo`,
        );
      },
      onError: (err) => {
        toast.error(
          err instanceof Error
            ? err.message
            : `Could not request screenshots from ${agentAuthorName}`,
        );
      },
    });

    const closeSessionMutation = useMutation({
      mutationFn: () =>
        runApi((api) => api.devin.closeSession({ params: { id: initialSession.id } })),
      onSuccess: async (closedSession) => {
        setLiveEnabled(false);
        setStreamConnected(false);
        setLiveFeed((prev) =>
          prev
            ? { ...prev, session: closedSession }
            : { session: closedSession, messages: [], attachments: [] },
        );
        queryClient.setQueryData<DevinSessionFeed | undefined>(
          ["devin", "feed", initialSession.id],
          (prev) => (prev ? { ...prev, session: closedSession } : prev),
        );
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] }),
          queryClient.invalidateQueries({ queryKey: ["devin", "feed", initialSession.id] }),
        ]);
        toast.success(`${providerDisplayName} session closed and archived`);
      },
      onError: (err) => {
        toast.error(
          err instanceof Error ? err.message : `Could not close ${providerDisplayName} session`,
        );
      },
    });

    const sendMessageMutation = useMutation({
      mutationFn: async (vars: { text: string; attachments: UploadedDraftAttachment[] }) => {
        const text = vars.text.trim();
        const urls = vars.attachments.map((a) => a.url);
        if (!text && urls.length === 0) throw new Error("Type a message or attach a file");
        return runApi((api) =>
          api.devin.sendMessage({
            params: { id: initialSession.id },
            payload: {
              message: text || "See attached file(s).",
              attachmentUrls: urls.length > 0 ? urls : undefined,
              ...(isT3Code
                ? {
                    t3SendMode,
                    ...(t3CaptureScreenshots ? { captureScreenshots: true } : {}),
                  }
                : {}),
            },
          }),
        );
      },
      onMutate: (vars) => {
        setPendingOutgoing({
          text: vars.text.trim() || "See attached file(s).",
          attachments: vars.attachments,
        });
      },
      onSuccess: async (updatedSession) => {
        clearDevinReplyDraft(initialSession.id);
        setReplyText("");
        setDraftAttachments([]);
        setT3CaptureScreenshots(false);
        setPendingOutgoing(null);
        setLiveEnabled(true);
        setAwaitingDevinResume({
          submittedAt: Date.now(),
          baselineDevinMsgCount: devinMsgCount,
        });
        setLiveFeed((prev) =>
          prev
            ? { ...prev, session: updatedSession }
            : { session: updatedSession, messages: [], attachments: [] },
        );
        const fresh = await runApi((api) =>
          api.devin.getFeed({ params: { id: initialSession.id } }),
        ).catch(() => null);
        if (fresh) {
          setLiveFeed(fresh);
          queryClient.setQueryData(["devin", "feed", initialSession.id], fresh);
        }
        await queryClient.invalidateQueries({ queryKey: ["devin", "sessions"] });
        toast.success(`Sent to ${agentAuthorName}`);
      },
      onError: (err) => {
        setPendingOutgoing(null);
        toast.error(
          err instanceof Error ? err.message : `Failed to send message to ${agentAuthorName}`,
        );
      },
    });

    const handleFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      setUploading(true);
      try {
        const form = new FormData();
        form.append("file", file);
        const res = await fetch(
          `${API_BASE_URL}/api/v1/devin/sessions/${encodeURIComponent(initialSession.id)}/attachments`,
          {
            method: "POST",
            credentials: "include",
            body: form,
          },
        );
        const data = (await res.json()) as {
          url?: string;
          name?: string;
          isImage?: boolean;
          error?: string;
        };
        if (!res.ok || !data.url) {
          throw new Error(data.error || `Failed to upload file to ${providerDisplayName}`);
        }
        updateDraftAttachments((prev) => [
          ...prev,
          { url: data.url as string, name: data.name || file.name, isImage: Boolean(data.isImage) },
        ]);
        toast.success(`Attached "${file.name}" for ${agentAuthorName}`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Upload failed");
      } finally {
        setUploading(false);
      }
    };

    const triggerSend = () => {
      if ((!replyText.trim() && draftAttachments.length === 0) || sendMessageMutation.isPending) {
        return;
      }
      sendMessageMutation.mutate({
        text: replyText,
        attachments: [...draftAttachments],
      });
    };

    const handleSendSubmit = (e: FormEvent) => {
      e.preventDefault();
      triggerSend();
    };

    const isMobileComposer = () =>
      typeof window !== "undefined" &&
      (window.matchMedia("(pointer: coarse)").matches ||
        window.matchMedia("(max-width: 639px)").matches);

    const handleReplyKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Enter" && !e.shiftKey) {
        if (isMobileComposer() && !e.metaKey && !e.ctrlKey) {
          return;
        }
        e.preventDefault();
        triggerSend();
      }
    };

    const statusInfo = formatDevinStatus(session.status, agentAuthorName);
    const providerBadgeLabel = isT3Code
      ? ["T3 Code", t3Meta?.agentHarness || null, t3Meta?.environmentLabel || null]
          .filter(Boolean)
          .join(" · ")
      : null;
    const isSubmitting = sendMessageMutation.isPending;
    const isResumingAfterSubmit = !isSubmitting && Boolean(awaitingDevinResume);
    const effectivePhase: DevinPhase =
      isSubmitting || isResumingAfterSubmit ? "working" : statusInfo.phase;
    const isStartingStatus = ["new", "creating", "initializing", "queued"].includes(
      session.status.trim().toLowerCase(),
    );

    return (
      <div className="flex flex-1 min-h-0 flex-col bg-[var(--surface-canvas)]">
        {/* Compact Session Status & Controls Strip */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-[var(--border-default)] bg-[var(--surface-card)] px-3 @[580px]/sheet:px-4 py-1.5 @[580px]/sheet:py-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span title={statusInfo.tooltip} className="shrink-0">
              <StatusPill tone={statusInfo.tone}>{statusInfo.label}</StatusPill>
            </span>
            {providerBadgeLabel && (
              <span
                title={t3Meta?.model ? `Model: ${t3Meta.model}` : providerBadgeLabel}
                className="inline-flex max-w-full truncate shrink-0 items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-indigo-700 dark:text-indigo-300"
              >
                {providerBadgeLabel}
                {t3Meta?.model ? ` (${t3Meta.model})` : ""}
              </span>
            )}
            {isT3Code && (t3Meta?.tokensUsed || t3Meta?.estimatedCostUsd) && (
              <span className="inline-flex shrink-0 items-center rounded-full bg-[var(--surface-muted)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)] tabular-nums">
                {t3Meta.tokensUsed ? `${t3Meta.tokensUsed.toLocaleString()} tok` : ""}
                {t3Meta.tokensUsed && t3Meta.estimatedCostUsd ? " · " : ""}
                {typeof t3Meta.estimatedCostUsd === "number"
                  ? `$${t3Meta.estimatedCostUsd.toFixed(3)}`
                  : ""}
              </span>
            )}
            {session.pullRequests.map((pr) => {
              const state = pr.prState.toLowerCase();
              const isMerged = state === "merged";
              const isClosed = state === "closed";
              return (
                <a
                  key={pr.prUrl}
                  href={pr.prUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold hover:underline ${
                    isMerged
                      ? "border-[var(--accent-brand)]/40 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                      : isClosed
                        ? "border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300"
                        : "border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                  }`}
                >
                  {isMerged ? (
                    <GitMerge className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <GitPullRequest className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>PR ({state})</span>
                  <ExternalLink className="h-2.5 w-2.5 rtl:-scale-x-100" aria-hidden="true" />
                </a>
              );
            })}
            {session.statusDetail && (
              <span
                title={session.statusDetail}
                className="hidden @[740px]/sheet:inline text-xs text-[var(--text-muted)] truncate max-w-[220px]"
              >
                {session.statusDetail}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {!terminal && (
              <button
                type="button"
                onClick={() => setLiveEnabled((v) => !v)}
                title={
                  liveEnabled
                    ? `Real-time updates are streaming into TrackerDo. Click to mute auto-refresh (does not pause ${agentAuthorName}).`
                    : "Live auto-refresh is muted in TrackerDo. Click to resume streaming updates."
                }
                className={`inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold cursor-pointer ${
                  liveEnabled
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]"
                }`}
              >
                {liveEnabled ? (
                  <>
                    <span
                      className={`h-1.5 w-1.5 rounded-full bg-emerald-500 ${streamConnected ? "animate-pulse" : "opacity-60"}`}
                    />
                    Live
                  </>
                ) : (
                  <>
                    <Radio className="h-3 w-3" aria-hidden="true" />
                    Paused
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              disabled={manualRefreshMutation.isPending}
              onClick={() => manualRefreshMutation.mutate()}
              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <RefreshCw
                className={`h-3 w-3 ${manualRefreshMutation.isPending ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Sync
            </button>
            {isT3Code && (
              <button
                type="button"
                disabled={fetchScreenshotsMutation.isPending}
                onClick={() => fetchScreenshotsMutation.mutate()}
                title={`Ask ${agentAuthorName} to upload any local test screenshots from this thread into TrackerDo (stored privately for 30 days)`}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent-brand)]/50 hover:text-[var(--accent-brand-text)] cursor-pointer disabled:opacity-50"
              >
                {fetchScreenshotsMutation.isPending ? (
                  <ActionSpinner size="xs" />
                ) : (
                  <Camera className="h-3 w-3" aria-hidden="true" />
                )}
                <span className="hidden sm:inline">
                  {fetchScreenshotsMutation.isPending ? "Requesting…" : "Fetch Screenshots"}
                </span>
                <span className="sm:hidden">
                  {fetchScreenshotsMutation.isPending ? "…" : "Shots"}
                </span>
              </button>
            )}
            {!terminal && (
              <button
                type="button"
                disabled={closeSessionMutation.isPending}
                onClick={() => closeSessionMutation.mutate()}
                title={`Archive and close this ${providerDisplayName} session`}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 cursor-pointer disabled:opacity-50"
              >
                {closeSessionMutation.isPending ? (
                  <ActionSpinner size="xs" />
                ) : (
                  <Archive className="h-3 w-3" aria-hidden="true" />
                )}
                <span className="hidden @[640px]/sheet:inline">
                  {closeSessionMutation.isPending ? "Closing…" : "Close Session"}
                </span>
                <span className="@[640px]/sheet:hidden">
                  {closeSessionMutation.isPending ? "…" : "Close"}
                </span>
              </button>
            )}
            {session.url && (
              <a
                href={session.url}
                {...(/^https?:\/\//i.test(session.url)
                  ? { target: "_blank", rel: "noreferrer" }
                  : {})}
                className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full bg-[var(--accent-brand-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:underline"
              >
                <span className="hidden @[640px]/sheet:inline">Open in {providerDisplayName}</span>
                <span className="@[640px]/sheet:hidden">{providerDisplayName}</span>
                <ExternalLink className="h-3 w-3 rtl:-scale-x-100" aria-hidden="true" />
              </a>
            )}
          </div>
        </div>

        {/* Full-Height Single-Scroll Conversation Feed (Full-width bubbles on phones for crisp reading) */}
        <div
          ref={feedScrollRef}
          onScroll={handleFeedScroll}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 @[560px]/sheet:px-4 py-3 @[560px]/sheet:py-4"
        >
          <div ref={feedContentRef} className="space-y-3 sm:space-y-4">
            {feedQuery.isLoading && messages.length === 0 ? (
              <div className="py-12 text-center text-xs text-[var(--text-muted)]">
                Connecting to {providerDisplayName} live session stream…
              </div>
            ) : messages.length === 0 ? (
              <div className="py-12 text-center text-xs text-[var(--text-muted)]">
                Waiting for {agentAuthorName}&apos;s first update…
              </div>
            ) : (
              messages.map((msg) => {
                if (msg.source === "system") {
                  return (
                    <div key={msg.eventId} className="flex justify-center">
                      <span className="rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-1 text-[11px] text-[var(--text-muted)]">
                        {msg.message}
                      </span>
                    </div>
                  );
                }

                const isUser = msg.source === "user";
                const cleanBody = cleanDevinBubbleText(msg.message, isUser);
                const authorLabel = formatAuthorLabel(
                  msg,
                  isUser,
                  currentUserName,
                  agentAuthorName,
                );
                const videoAtts = msg.attachments.filter((a) => isVideoAttachment(a));
                const imageAtts = msg.attachments.filter((a) => a.isImage && !isVideoAttachment(a));
                const fileAtts = msg.attachments.filter((a) => !a.isImage && !isVideoAttachment(a));

                return (
                  <div
                    key={msg.eventId}
                    className={`flex items-end gap-2.5 ${isUser ? "justify-end" : "justify-start"}`}
                  >
                    {!isUser && (
                      <div
                        aria-hidden="true"
                        className="hidden sm:flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-brand-soft)] text-[var(--accent-brand)] border border-[var(--accent-brand)]/25"
                      >
                        <Cpu className="h-3.5 w-3.5" />
                      </div>
                    )}

                    <div
                      className={`min-w-0 space-y-1 flex flex-col ${
                        isUser
                          ? "max-w-[90%] sm:max-w-[82%] items-end"
                          : "w-full sm:flex-1 sm:max-w-[94%] items-start"
                      }`}
                    >
                      <div
                        className={`flex items-center gap-1.5 px-1 text-[11px] font-medium text-[var(--text-muted)] ${
                          isUser ? "flex-row-reverse" : ""
                        }`}
                      >
                        {!isUser ? (
                          <span
                            aria-hidden="true"
                            className="inline-flex sm:hidden h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--accent-brand-soft)] text-[var(--accent-brand)] border border-[var(--accent-brand)]/25"
                          >
                            <Cpu className="h-2.5 w-2.5" />
                          </span>
                        ) : (
                          <span
                            aria-hidden="true"
                            className="inline-flex sm:hidden h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                          >
                            <User className="h-2.5 w-2.5" />
                          </span>
                        )}
                        <span className="text-[var(--text-secondary)] font-semibold">
                          {authorLabel}
                        </span>
                        {msg.createdAt && (
                          <span className="font-mono text-[11px] tabular-nums">
                            {formatMsgTime(msg.createdAt)}
                          </span>
                        )}
                      </div>

                      <div
                        className={`max-w-full overflow-hidden rounded-[14px] px-3 py-2.5 sm:px-4 sm:py-3 text-[13px] leading-relaxed shadow-[var(--shadow-border)] ${
                          isUser
                            ? "rounded-br-[4px] bg-[var(--accent-brand)] text-white"
                            : "w-full rounded-bl-[4px] border border-transparent bg-[var(--surface-card)] text-[var(--text-primary)]"
                        }`}
                      >
                        {cleanBody && (
                          <DevinMarkdown
                            content={cleanBody}
                            isUserBubble={isUser}
                            githubPrUrl={session.pullRequests[0]?.prUrl ?? null}
                          />
                        )}

                        {/* Inline Screenshot Grid */}
                        {imageAtts.length > 0 && (
                          <div
                            className={`grid gap-2 ${
                              imageAtts.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1"
                            } ${cleanBody ? "mt-3 pt-2.5 border-t border-current/15" : ""}`}
                          >
                            {imageAtts.map((att) => {
                              const mediaSrc = buildDisplayMediaUrl(session.id, att.url);
                              return (
                                <ImageAttachmentCard
                                  key={att.id}
                                  att={att}
                                  mediaSrc={mediaSrc}
                                  isUser={isUser}
                                  onZoom={() => openGalleryForAttachment(att)}
                                />
                              );
                            })}
                          </div>
                        )}

                        {/* Inline Video Players */}
                        {videoAtts.length > 0 && (
                          <div
                            className={`space-y-2 ${
                              cleanBody || imageAtts.length > 0
                                ? "mt-3 pt-2.5 border-t border-current/15"
                                : ""
                            }`}
                          >
                            {videoAtts.map((att) => {
                              const mediaSrc = buildDisplayMediaUrl(session.id, att.url);
                              return (
                                <VideoAttachmentCard
                                  key={att.id}
                                  att={att}
                                  mediaSrc={mediaSrc}
                                  isUser={isUser}
                                  onExpand={() => openGalleryForAttachment(att)}
                                />
                              );
                            })}
                          </div>
                        )}

                        {/* Non-Image / Non-Video File Chips */}
                        {fileAtts.length > 0 && (
                          <div
                            className={`flex flex-wrap gap-1.5 ${
                              cleanBody || imageAtts.length > 0 || videoAtts.length > 0
                                ? "mt-2.5"
                                : ""
                            }`}
                          >
                            {fileAtts.map((att) => {
                              const mediaSrc = buildDisplayMediaUrl(session.id, att.url);
                              return (
                                <a
                                  key={att.id}
                                  href={mediaSrc}
                                  target="_blank"
                                  rel="noreferrer"
                                  className={`inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1 text-[11px] font-medium hover:underline ${
                                    isUser
                                      ? "border-white/25 bg-white/15 text-white"
                                      : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-primary)]"
                                  }`}
                                >
                                  <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  <span className="truncate max-w-[180px]">{att.name}</span>
                                </a>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>

                    {isUser && (
                      <div
                        aria-hidden="true"
                        className="hidden sm:flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                      >
                        <User className="h-3.5 w-3.5" />
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {/* Optimistic outgoing user message bubble while sending */}
            {pendingOutgoing && (
              <div className="flex items-end gap-2.5 justify-end opacity-85">
                <div className="min-w-0 space-y-1 flex flex-col max-w-[90%] sm:max-w-[82%] items-end">
                  <div className="flex items-center gap-1.5 px-1 text-[11px] font-medium text-[var(--text-muted)] flex-row-reverse">
                    <span className="text-[var(--text-secondary)] font-semibold">
                      {currentUserName || "You"}
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--accent-brand-text)]">
                      <ActionSpinner size="xs" />
                      Sending…
                    </span>
                  </div>
                  <div className="max-w-full overflow-hidden rounded-[14px] rounded-br-[4px] bg-[var(--accent-brand)]/85 px-3 py-2.5 sm:px-4 sm:py-3 text-[13px] leading-relaxed text-white shadow-[var(--shadow-border)]">
                    <DevinMarkdown content={pendingOutgoing.text} isUserBubble />
                    {pendingOutgoing.attachments.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5 border-t border-white/20 pt-2">
                        {pendingOutgoing.attachments.map((att) => (
                          <span
                            key={att.url}
                            className="inline-flex items-center gap-1 rounded-[6px] bg-white/15 px-2 py-0.5 text-[11px]"
                          >
                            <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate max-w-[160px]">{att.name}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <div
                  aria-hidden="true"
                  className="hidden sm:flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                >
                  <User className="h-3.5 w-3.5" />
                </div>
              </div>
            )}

            {/* Live Inline Devin Activity / Turn Indicator */}
            {!feedQuery.isLoading && (
              <div role="status" aria-live="polite" className="pt-1">
                {isSubmitting ? (
                  <div className="flex items-center gap-2.5">
                    <div
                      aria-hidden="true"
                      className="hidden sm:flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-blue-soft)] text-[var(--accent-blue)] border border-[var(--accent-blue)]/30"
                    >
                      <Cpu className="h-3.5 w-3.5" />
                    </div>
                    <div className="inline-flex items-center gap-2 rounded-[14px] rounded-bl-[4px] border border-[var(--accent-blue)]/30 bg-[var(--surface-card)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)] shadow-[var(--shadow-border)]">
                      <ActionSpinner size="xs" />
                      <span className="font-semibold text-[var(--text-primary)]">
                        Sending reply to {agentAuthorName}…
                      </span>
                    </div>
                  </div>
                ) : effectivePhase === "working" ? (
                  <div className="flex items-end gap-2.5">
                    <div
                      aria-hidden="true"
                      className="hidden sm:flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-blue-soft)] text-[var(--accent-blue)] border border-[var(--accent-blue)]/35"
                    >
                      <Cpu className="h-3.5 w-3.5 animate-pulse" />
                    </div>
                    <div className="flex flex-col gap-0.5 rounded-[14px] rounded-bl-[4px] border border-[var(--accent-blue)]/30 bg-[var(--surface-card)] px-3.5 py-2.5 shadow-[var(--shadow-border)] max-w-[92%] sm:max-w-[85%]">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                        <span className="inline-flex items-center gap-1" aria-hidden="true">
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-blue)] animate-bounce [animation-delay:0ms]" />
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-blue)] animate-bounce [animation-delay:150ms]" />
                          <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent-blue)] animate-bounce [animation-delay:300ms]" />
                        </span>
                        <span>
                          {isResumingAfterSubmit
                            ? `${agentAuthorName} received your message and is working…`
                            : isStartingStatus
                              ? `${agentAuthorName} is starting up…`
                              : `${agentAuthorName} is working…`}
                        </span>
                      </div>
                      {session.statusDetail && (
                        <span className="text-[11px] text-[var(--text-muted)] truncate">
                          {session.statusDetail}
                        </span>
                      )}
                    </div>
                  </div>
                ) : effectivePhase === "awaiting_input" ? (
                  <div className="flex items-end gap-2.5">
                    <div
                      aria-hidden="true"
                      className="hidden sm:flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-brand-soft)] text-[var(--accent-brand)] border border-[var(--accent-brand)]/35"
                    >
                      <MessageCircleQuestion className="h-3.5 w-3.5" />
                    </div>
                    <div className="flex flex-col gap-1.5 rounded-[14px] rounded-bl-[4px] border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)]/55 px-3.5 py-2.5 shadow-[var(--shadow-border)] max-w-[92%] sm:max-w-[85%]">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[var(--accent-brand-text)]">
                        <span className="h-2 w-2 rounded-full bg-[var(--accent-brand)] animate-pulse shrink-0" />
                        <span>
                          {isT3Code &&
                          session.statusDetail?.toLowerCase().includes("command approval")
                            ? "Command approval required in T3 Code"
                            : "Waiting for your input"}
                        </span>
                      </div>
                      <span className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                        {isT3Code
                          ? session.statusDetail &&
                            !session.statusDetail
                              .toLowerCase()
                              .includes("waiting for your input") &&
                            !session.statusDetail.toLowerCase().includes("command approval")
                            ? session.statusDetail
                            : "T3 Code requires approving shell commands directly inside T3 Code (Desktop or Mobile) for security. To skip command prompts on future runs, launch with Full access runtime mode."
                          : session.statusDetail ||
                            `${agentAuthorName} paused and is waiting for your reply or confirmation below to continue.`}
                      </span>
                      {isT3Code && session.url && (
                        <div className="pt-0.5 flex flex-wrap items-center gap-2">
                          <a
                            href={session.url}
                            {...(/^https?:\/\//i.test(session.url)
                              ? { target: "_blank", rel: "noreferrer" }
                              : {})}
                            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-brand)] px-3 py-1 text-[11px] font-semibold text-white hover:opacity-90 transition-opacity"
                          >
                            <span>Open in T3 Code to Approve</span>
                            <ExternalLink className="h-3 w-3 rtl:-scale-x-100" aria-hidden="true" />
                          </a>
                        </div>
                      )}
                    </div>
                  </div>
                ) : effectivePhase === "sleeping" ? (
                  <div className="flex justify-center">
                    <div className="inline-flex items-center gap-2 rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-3.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] shadow-[var(--shadow-border)]">
                      <Moon className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
                      <span>{agentAuthorName} is sleeping — send a reply below to wake it up</span>
                    </div>
                  </div>
                ) : effectivePhase === "done" ? (
                  <div className="flex justify-center">
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {agentAuthorName} finished this session
                        {session.statusDetail ? ` · ${session.statusDetail}` : ""}
                      </span>
                    </div>
                  </div>
                ) : effectivePhase === "failed" ? (
                  <div className="flex justify-center">
                    <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/12 px-3.5 py-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                      <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        Session ended with an error
                        {session.statusDetail ? ` · ${session.statusDetail}` : ""}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex justify-center">
                    <span className="rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-1 text-[11px] text-[var(--text-muted)]">
                      Session stopped{session.statusDetail ? ` · ${session.statusDetail}` : ""}
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Collapsible Session-Level Media & Artifacts Bar with 1-Tap Gallery Trigger */}
        {sessionAttachments.length > 0 && (
          <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-card)]/90 px-3 sm:px-5 py-1.5 sm:py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setMediaStripExpanded((v) => !v)}
                aria-expanded={mediaStripExpanded}
                className="inline-flex min-w-0 items-center gap-1.5 text-left cursor-pointer group"
              >
                <ImageIcon
                  className="h-3.5 w-3.5 shrink-0 text-[var(--accent-brand)]"
                  aria-hidden="true"
                />
                <span className="mono-label truncate group-hover:text-[var(--text-primary)] transition">
                  <span className="hidden sm:inline">SESSION MEDIA &amp; ARTIFACTS</span>
                  <span className="sm:hidden">MEDIA</span> ({sessionAttachments.length})
                </span>
                {!mediaStripExpanded && galleryImages.length > 0 && (
                  <span className="flex items-center -space-x-1.5 pl-1" aria-hidden="true">
                    {galleryImages.slice(0, 3).map((item) =>
                      item.kind === "video" ? (
                        <span
                          key={item.id}
                          className="inline-flex h-5 w-7 items-center justify-center rounded-[4px] bg-zinc-900 text-white ring-1 ring-[var(--surface-card)]"
                        >
                          <Play className="size-2.5 translate-x-[0.5px] fill-current" />
                        </span>
                      ) : (
                        <img
                          key={item.id}
                          src={item.src}
                          alt=""
                          className="h-5 w-7 rounded-[4px] object-cover ring-1 ring-[var(--surface-card)] outline outline-1 -outline-offset-1 outline-[var(--image-outline)]"
                        />
                      ),
                    )}
                  </span>
                )}
                {mediaStripExpanded ? (
                  <ChevronDown
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                    aria-hidden="true"
                  />
                ) : (
                  <ChevronUp
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                    aria-hidden="true"
                  />
                )}
              </button>

              {galleryImages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setGalleryIndex(0)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] ps-2 pe-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:opacity-90 transition cursor-pointer"
                >
                  <Images
                    className="h-3 w-3"
                    strokeWidth={2}
                    absoluteStrokeWidth
                    aria-hidden="true"
                  />
                  <span>Gallery ({galleryImages.length})</span>
                </button>
              )}
            </div>

            {mediaStripExpanded && (
              <div className="flex items-center gap-2 overflow-x-auto overscroll-x-contain pb-0.5">
                {sessionAttachments.map((att) => {
                  const mediaSrc = buildDisplayMediaUrl(session.id, att.url);
                  const isVideo = isVideoAttachment(att);
                  const isImage = att.isImage && !isVideo;
                  const imgIdx =
                    isImage || isVideo
                      ? galleryImages.findIndex((g) => g.originalUrl === att.url || g.id === att.id)
                      : -1;
                  return isImage ? (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => openGalleryForAttachment(att)}
                      className="group relative shrink-0 overflow-hidden rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] cursor-pointer hover:border-[var(--accent-brand)] transition"
                      title={`${imgIdx >= 0 ? `#${imgIdx + 1} · ` : ""}${att.name}`}
                    >
                      {failedThumbIds[att.id] ? (
                        <div className="flex h-12 w-24 items-center gap-1.5 px-2 text-[11px] font-medium text-[var(--text-secondary)]">
                          <ImageIcon
                            className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                            strokeWidth={1.75}
                            absoluteStrokeWidth
                            aria-hidden="true"
                          />
                          <span className="truncate">{att.name}</span>
                        </div>
                      ) : (
                        <img
                          src={mediaSrc}
                          alt={att.name}
                          loading="lazy"
                          onError={() => setFailedThumbIds((prev) => ({ ...prev, [att.id]: true }))}
                          className="h-12 w-18 object-cover outline outline-1 -outline-offset-1 outline-[var(--image-outline)] transition group-hover:scale-[1.03]"
                        />
                      )}
                      {imgIdx >= 0 && (
                        <span className="absolute bottom-0.5 right-0.5 rounded-[6px] bg-black/65 px-1 font-mono text-[11px] text-white tabular-nums">
                          {imgIdx + 1}
                        </span>
                      )}
                    </button>
                  ) : isVideo ? (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => openGalleryForAttachment(att)}
                      className="group relative shrink-0 inline-flex h-12 items-center gap-2 overflow-hidden rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] ps-2 pe-3 text-[11px] font-semibold text-[var(--text-primary)] cursor-pointer hover:border-[var(--accent-brand)] transition"
                      title={`${imgIdx >= 0 ? `#${imgIdx + 1} · ` : ""}Play video: ${att.name}`}
                    >
                      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-[6px] bg-zinc-900 text-white shadow-[var(--shadow-border)] group-hover:bg-[var(--accent-brand)] transition-colors">
                        <Play
                          className="size-3.5 translate-x-[1px] fill-current"
                          aria-hidden="true"
                        />
                      </span>
                      <div className="min-w-0 text-left">
                        <div className="truncate max-w-[118px] leading-tight">{att.name}</div>
                        <div className="font-mono text-[11px] font-semibold uppercase tracking-wide text-[var(--accent-brand-text)]">
                          Video {imgIdx >= 0 ? `#${imgIdx + 1}` : ""}
                        </div>
                      </div>
                    </button>
                  ) : (
                    <a
                      key={att.id}
                      href={mediaSrc}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      <FileText className="h-3 w-3" aria-hidden="true" />
                      <span className="truncate max-w-[140px]">{att.name}</span>
                    </a>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Pinned Bottom Chat Composer */}
        <form
          data-keyboard-composer=""
          onSubmit={handleSendSubmit}
          className="shrink-0 border-t border-[var(--border-default)] bg-[var(--surface-card)] px-3 @[560px]/sheet:px-4 pt-2 @[560px]/sheet:pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] space-y-2"
        >
          {/* Pinned Live Turn Status Strip right above the input (visible even when scrolled up) */}
          {(isSubmitting ||
            effectivePhase === "working" ||
            effectivePhase === "awaiting_input") && (
            <div
              className={`flex items-center justify-between gap-2 rounded-[8px] border px-2.5 py-1 text-[11px] font-medium ${
                effectivePhase === "awaiting_input"
                  ? "border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)]/55 text-[var(--accent-brand-text)]"
                  : "border-[var(--accent-blue)]/30 bg-[var(--accent-blue-soft)]/55 text-[var(--accent-blue)]"
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {isSubmitting ? (
                  <ActionSpinner size="xs" />
                ) : effectivePhase === "awaiting_input" ? (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-brand)] animate-pulse" />
                ) : (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-blue)] animate-pulse" />
                )}
                <span className="truncate font-semibold">
                  {isSubmitting
                    ? `Sending your message to ${agentAuthorName}…`
                    : effectivePhase === "awaiting_input"
                      ? `${agentAuthorName} is awaiting your input`
                      : isResumingAfterSubmit
                        ? `${agentAuthorName} received your message — working…`
                        : isStartingStatus
                          ? `${agentAuthorName} is starting up…`
                          : `${agentAuthorName} is working…`}
                </span>
                {!isSubmitting && session.statusDetail && (
                  <span className="hidden @[620px]/sheet:inline truncate opacity-80">
                    · {session.statusDetail}
                  </span>
                )}
              </div>
              {effectivePhase === "awaiting_input" && (
                <span className="shrink-0 font-mono text-[10px] uppercase tracking-wide opacity-80">
                  Your turn
                </span>
              )}
            </div>
          )}

          {draftAttachments.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {draftAttachments.map((att) => (
                <span
                  key={att.url}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--accent-brand)]/35 bg-[var(--accent-brand-soft)] pl-2.5 pr-1 py-0.5 text-[11px] font-semibold text-[var(--accent-brand-text)]"
                >
                  {att.isImage ? (
                    <ImageIcon className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <FileText className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span className="truncate max-w-[160px]">{att.name}</span>
                  <button
                    type="button"
                    onClick={() =>
                      updateDraftAttachments((prev) => prev.filter((x) => x.url !== att.url))
                    }
                    aria-label={`Remove ${att.name}`}
                    className="inline-flex h-4 w-4 items-center justify-center rounded-full hover:bg-rose-500/20 hover:text-rose-600 cursor-pointer"
                  >
                    <X className="h-2.5 w-2.5" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*,.pdf,.txt,.log,.json,.md"
              onChange={(e) => void handleFileSelected(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              title={`Attach screenshot or file for ${agentAuthorName}`}
              aria-label={`Attach screenshot or file for ${agentAuthorName}`}
              className="inline-flex h-10 w-10 sm:h-9 sm:w-9 shrink-0 items-center justify-center rounded-[9px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent-brand)] hover:text-[var(--text-primary)] cursor-pointer disabled:opacity-50"
            >
              <Paperclip className="h-4 w-4" aria-hidden="true" />
            </button>
            <Textarea
              autoResize
              rows={1}
              enterKeyHint={isMobileComposer() ? "enter" : "send"}
              aria-label={`Reply to ${agentAuthorName}`}
              placeholder={
                uploading
                  ? "Uploading attachment…"
                  : effectivePhase === "awaiting_input"
                    ? `Reply to ${agentAuthorName}…`
                    : effectivePhase === "working"
                      ? "Send follow-up…"
                      : `Message ${agentAuthorName}…`
              }
              value={replyText}
              onValueChange={updateReplyText}
              onKeyDown={handleReplyKeyDown}
              className={`flex-1 min-w-0 min-h-10 sm:min-h-9 max-h-40 resize-none rounded-[9px] border bg-[var(--surface-subtle)] px-3 py-[7px] sm:py-[6px] text-sm sm:text-xs leading-[20px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-brand)] ${
                replyText.length === 0 ? "h-10 sm:h-9 overflow-y-hidden" : "overflow-y-auto"
              } ${
                effectivePhase === "awaiting_input"
                  ? "border-[var(--accent-brand)]/60 ring-1 ring-[var(--accent-brand)]/20"
                  : "border-[var(--border-strong)]"
              }`}
            />
            <MarbleButton
              type="submit"
              variant="primary"
              size="sm"
              loading={sendMessageMutation.isPending}
              disabled={uploading || (!replyText.trim() && draftAttachments.length === 0)}
              className="shrink-0 h-10 sm:h-9"
            >
              <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
              Send
            </MarbleButton>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <div className="flex items-center gap-2">
              <span className="hidden sm:inline">Enter to send · Shift+Enter for a new line</span>
              {isT3Code && (
                <div className="inline-flex items-center gap-1 rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-subtle)] p-0.5">
                  {(
                    [
                      { id: "auto", label: "Auto" },
                      { id: "steer", label: "Steer" },
                      { id: "queue", label: "Queue" },
                      { id: "restart", label: "Restart" },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setT3SendMode(opt.id)}
                      className={`rounded-[5px] px-1.5 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                        t3SendMode === opt.id
                          ? "bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
              {isT3Code && (
                <button
                  type="button"
                  onClick={() => setT3CaptureScreenshots((v) => !v)}
                  title={
                    t3CaptureScreenshots
                      ? "Screenshot upload enabled for this turn (agent receives a 2-hour signed upload URL; stored privately for 30 days)"
                      : SCREENSHOT_PROMPT_HINT_RE.test(replyText)
                        ? "Auto-detected screenshot request in your message — agent will receive a signed upload URL"
                        : "Request screenshots on this turn (gives the agent a short-lived TrackerDo upload URL)"
                  }
                  className={`inline-flex items-center gap-1 rounded-[7px] border px-2 py-0.5 text-[10px] font-semibold transition cursor-pointer ${
                    t3CaptureScreenshots || SCREENSHOT_PROMPT_HINT_RE.test(replyText)
                      ? "border-[var(--accent-brand)]/45 bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)]"
                      : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <Camera className="h-3 w-3" aria-hidden="true" />
                  <span>
                    {t3CaptureScreenshots
                      ? "Screenshots: On"
                      : SCREENSHOT_PROMPT_HINT_RE.test(replyText)
                        ? "Screenshots: Auto"
                        : "Screenshots"}
                  </span>
                </button>
              )}
            </div>
            {(replyText.length > 0 || draftAttachments.length > 0) && (
              <span className="ml-auto inline-flex items-center gap-1.5 font-medium text-[var(--accent-brand-text)]">
                <span>Draft saved</span>
                <button
                  type="button"
                  onClick={() => {
                    clearDevinReplyDraft(initialSession.id);
                    setReplyText("");
                    setDraftAttachments([]);
                  }}
                  className="text-[var(--text-muted)] hover:text-rose-600 cursor-pointer"
                >
                  Clear
                </button>
              </span>
            )}
          </div>
        </form>

        <DevinImageGallery
          open={galleryIndex !== null && galleryImages.length > 0}
          images={galleryImages}
          activeIndex={galleryIndex ?? 0}
          onSelectIndex={setGalleryIndex}
          onClose={() => setGalleryIndex(null)}
        />
      </div>
    );
  },
  (prev, next) =>
    prev.session.id === next.session.id &&
    prev.session.status === next.session.status &&
    prev.session.updatedAt === next.session.updatedAt &&
    prev.session.title === next.session.title &&
    prev.session.statusDetail === next.session.statusDetail &&
    prev.session.lastMessage === next.session.lastMessage &&
    prev.session.pullRequests.length === next.session.pullRequests.length,
);
