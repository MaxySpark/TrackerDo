import type { JSONContent } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  Bold,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Code,
  FileCode2,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  MessageSquare,
  Quote,
  Send,
  Strikethrough,
  Upload,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { CommentImageNode } from "./nodes.js";
import { parseInitialContent, serializeDocToMarkdown } from "./serialize.js";

export interface RichCommentPayload {
  contentJson: string;
  contentMarkdown: string;
  contentText: string;
}

export interface RichCommentEditorProps {
  placeholder?: string;
  submitLabel?: string;
  submitting?: boolean;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  onSubmit: (payload: RichCommentPayload) => void | Promise<void>;
  onUploadImage?: (file: File) => Promise<string>;
}

function isSafeUrl(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    trimmed.startsWith("https://") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("/api/v1/uploads/")
  );
}

const DIRECT_VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|ogv|ogg)(?:[?#].*)?$/i;

export type ResolvedVideoSource =
  | { kind: "native"; src: string; originalUrl: string; label: string }
  | { kind: "embed"; src: string; originalUrl: string; provider: string; label: string };

export function resolveVideoSource(rawUrl: string): ResolvedVideoSource | null {
  const trimmed = rawUrl.trim().replace(/[.,;:!?)}\]]+$/, "");
  if (!isSafeUrl(trimmed)) return null;

  if (DIRECT_VIDEO_EXT_RE.test(trimmed)) {
    const seg = trimmed.split(/[?#]/)[0]?.split("/").filter(Boolean).pop() ?? "video";
    let label = seg;
    try {
      label = decodeURIComponent(seg);
    } catch {
      // keep raw
    }
    return { kind: "native", src: trimmed, originalUrl: trimmed, label };
  }

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();

    // Loom share / embed links
    if (host === "loom.com" || host === "useloom.com") {
      const m = /^\/(?:share|embed)\/([a-zA-Z0-9]+)/.exec(parsed.pathname);
      if (m?.[1]) {
        return {
          kind: "embed",
          src: `https://www.loom.com/embed/${m[1]}`,
          originalUrl: trimmed,
          provider: "Loom",
          label: "Loom recording",
        };
      }
    }

    // YouTube watch / short / youtu.be links
    if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
      let videoId: string | null = null;
      if (host === "youtu.be") {
        videoId = parsed.pathname.split("/").filter(Boolean)[0] ?? null;
      } else if (parsed.pathname === "/watch") {
        videoId = parsed.searchParams.get("v");
      } else {
        const m = /^\/(?:shorts|embed)\/([a-zA-Z0-9_-]{6,})/.exec(parsed.pathname);
        videoId = m?.[1] ?? null;
      }
      if (videoId && /^[a-zA-Z0-9_-]{6,}$/.test(videoId)) {
        return {
          kind: "embed",
          src: `https://www.youtube-nocookie.com/embed/${videoId}`,
          originalUrl: trimmed,
          provider: "YouTube",
          label: "YouTube video",
        };
      }
    }

    // Vimeo links
    if (host === "vimeo.com" || host === "player.vimeo.com") {
      const m = /^\/(?:video\/)?(\d{5,})/.exec(parsed.pathname);
      if (m?.[1]) {
        return {
          kind: "embed",
          src: `https://player.vimeo.com/video/${m[1]}`,
          originalUrl: trimmed,
          provider: "Vimeo",
          label: "Vimeo video",
        };
      }
    }
  } catch {
    // Ignore non-URL relative strings
  }

  return null;
}

export function InlineVideoPlayer({
  source,
  caption,
}: {
  source: ResolvedVideoSource;
  caption?: string;
}) {
  const [videoFailed, setVideoFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const isPrivateApiUpload =
    source.src.startsWith("/api/v1/uploads/") ||
    /^https?:\/\/[^/]+\/api\/v1\/uploads\//i.test(source.src);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.setAttribute("webkit-playsinline", "true");
    v.setAttribute("x5-playsinline", "true");
  }, []);

  return (
    <div
      data-video-player=""
      className="my-2 overflow-hidden rounded-[10px] border border-[var(--border-default)] bg-[var(--surface-subtle)] shadow-[var(--shadow-border)]"
    >
      {source.kind === "native" ? (
        videoFailed ? (
          <div className="flex flex-col items-center justify-center gap-2 bg-[#0c0f18] px-4 py-6 text-center text-xs text-white/85">
            <span>Unable to play this video inline on this device.</span>
            <a
              href={source.originalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center rounded-full bg-white/15 px-3 py-1.5 font-semibold text-white hover:bg-white/25"
            >
              Open video
            </a>
          </div>
        ) : (
          <div className="bg-black">
            <video
              ref={videoRef}
              src={source.src}
              crossOrigin={isPrivateApiUpload ? "use-credentials" : undefined}
              controls
              playsInline
              preload="metadata"
              onError={() => setVideoFailed(true)}
              className="max-h-[320px] w-full bg-black object-contain"
            >
              <track kind="captions" />
            </video>
          </div>
        )
      ) : (
        <div className="relative w-full overflow-hidden bg-black pt-[56.25%]">
          <iframe
            src={source.src}
            title={caption || source.label}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            loading="lazy"
            className="absolute inset-0 h-full w-full border-0"
          />
        </div>
      )}
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] text-[var(--text-secondary)]">
        <span className="truncate font-medium">
          {caption || source.label}
          {source.kind === "embed" ? ` · ${source.provider}` : ""}
        </span>
        <a
          href={source.originalUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 font-mono text-[11px] font-semibold text-[var(--accent-blue)] hover:underline"
        >
          Open
        </a>
      </div>
    </div>
  );
}

function normalizeUrlInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/api/v1/uploads/")) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

function docHasImage(doc: JSONContent): boolean {
  if (doc.type === "image" && typeof doc.attrs?.src === "string" && doc.attrs.src.trim()) {
    return true;
  }
  if (!Array.isArray(doc.content)) return false;
  return doc.content.some((child) => docHasImage(child));
}

export function RichCommentEditor({
  placeholder = "Add a personal note, paste a link, or drop a screenshot…",
  submitLabel = "Add Comment",
  submitting = false,
  collapsible = false,
  defaultCollapsed = true,
  collapsed,
  onCollapsedChange,
  onSubmit,
  onUploadImage,
}: RichCommentEditorProps) {
  const editorRegionId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [activePopover, setActivePopover] = useState<"link" | "image-url" | null>(null);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [imageAlt, setImageAlt] = useState("");
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [hasContent, setHasContent] = useState(false);
  const [draftPreview, setDraftPreview] = useState("");
  const [internalCollapsed, setInternalCollapsed] = useState(
    collapsible ? defaultCollapsed : false,
  );
  const isCollapsed = collapsible ? (collapsed ?? internalCollapsed) : false;

  const setCollapsedState = useCallback(
    (next: boolean) => {
      if (collapsed === undefined) {
        setInternalCollapsed(next);
      }
      onCollapsedChange?.(next);
    },
    [collapsed, onCollapsedChange],
  );

  const uploadAndInsertRef = useRef<(file: File) => Promise<void>>(async () => {});
  const submitRef = useRef<() => Promise<void>>(async () => {});

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
      }),
      Link.configure({
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: {
          rel: "noopener noreferrer",
          target: "_blank",
        },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({ placeholder }),
      CommentImageNode,
    ],
    content: { type: "doc", content: [{ type: "paragraph" }] },
    editorProps: {
      attributes: {
        class: "focus:outline-none",
        "aria-label": "Task personal comment editor",
      },
      handleKeyDown: (_view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          void submitRef.current();
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        const items = event.clipboardData?.items;
        if (!items) return false;
        for (const item of Array.from(items)) {
          if (item.type.startsWith("image/")) {
            const file = item.getAsFile();
            if (file) {
              event.preventDefault();
              void uploadAndInsertRef.current(file);
              return true;
            }
          }
        }
        return false;
      },
      handleDrop: (_view, event) => {
        const files = event.dataTransfer?.files;
        if (!files || files.length === 0) return false;
        const mediaFile = Array.from(files).find(
          (f) => f.type.startsWith("image/") || f.type.startsWith("video/"),
        );
        if (!mediaFile) return false;
        event.preventDefault();
        void uploadAndInsertRef.current(mediaFile);
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const json = ed.getJSON();
      const plain = ed.getText().replace(/\s+/g, " ").trim();
      const hasImg = docHasImage(json);
      setHasContent(plain.length > 0 || hasImg);
      setDraftPreview(plain || (hasImg ? "Image attached" : ""));
    },
  });

  const expandEditor = useCallback(() => {
    setCollapsedState(false);
    requestAnimationFrame(() => {
      editor?.commands.focus("end");
    });
  }, [editor, setCollapsedState]);

  const handleUploadFile = useCallback(
    async (file: File) => {
      if (!editor) return;
      if (!onUploadImage) {
        setErrorMsg("Media upload handler is not configured.");
        return;
      }
      const isImage = file.type.startsWith("image/");
      const isVideo = file.type.startsWith("video/");
      if (!isImage && !isVideo) {
        setErrorMsg("Please choose an image (PNG, JPEG, WebP, GIF) or video (MP4, WebM, MOV).");
        return;
      }
      const maxBytes = isVideo ? 25 * 1024 * 1024 : 5 * 1024 * 1024;
      if (file.size > maxBytes) {
        setErrorMsg(isVideo ? "Video must be 25 MB or smaller." : "Image must be 5 MB or smaller.");
        return;
      }
      setErrorMsg(null);
      setUploading(true);
      try {
        const uploadedUrl = await onUploadImage(file);
        if (isVideo) {
          editor
            .chain()
            .focus()
            .insertContent([
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: file.name || "video",
                    marks: [{ type: "link", attrs: { href: uploadedUrl } }],
                  },
                ],
              },
              { type: "paragraph" },
            ])
            .run();
        } else {
          editor
            .chain()
            .focus()
            .insertContent([
              {
                type: "image",
                attrs: {
                  src: uploadedUrl,
                  alt: file.name.replace(/\.[^.]+$/, "") || "screenshot",
                },
              },
              { type: "paragraph" },
            ])
            .run();
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed to upload file.");
      } finally {
        setUploading(false);
      }
    },
    [editor, onUploadImage],
  );
  uploadAndInsertRef.current = handleUploadFile;

  const handleSubmit = useCallback(async () => {
    if (!editor || submitting || uploading) return;
    const json = editor.getJSON();
    const text = editor.getText().trim();
    const markdown = serializeDocToMarkdown(json).trim();
    if (!text && !markdown && !docHasImage(json)) {
      return;
    }
    setErrorMsg(null);
    try {
      await onSubmit({
        contentJson: JSON.stringify(json),
        contentMarkdown: markdown,
        contentText: text,
      });
      editor.commands.clearContent(true);
      setHasContent(false);
      setDraftPreview("");
      setActivePopover(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to save comment.");
    }
  }, [editor, onSubmit, submitting, uploading]);
  submitRef.current = handleSubmit;

  const openLinkPopover = () => {
    if (!editor) return;
    setErrorMsg(null);
    const existingHref = String(editor.getAttributes("link").href ?? "");
    const { from, to } = editor.state.selection;
    const selectedText = from !== to ? editor.state.doc.textBetween(from, to, " ") : "";
    setLinkUrl(existingHref);
    setLinkLabel(selectedText);
    setActivePopover((prev) => (prev === "link" ? null : "link"));
  };

  const applyLink = () => {
    if (!editor) return;
    const normalized = normalizeUrlInput(linkUrl);
    if (!normalized) {
      setErrorMsg("Enter a valid http:// or https:// URL.");
      return;
    }
    setErrorMsg(null);
    const { from, to } = editor.state.selection;
    if (from === to) {
      const label = linkLabel.trim() || normalized;
      editor
        .chain()
        .focus()
        .insertContent({
          type: "text",
          text: label,
          marks: [{ type: "link", attrs: { href: normalized } }],
        })
        .insertContent(" ")
        .run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href: normalized }).run();
    }
    setLinkUrl("");
    setLinkLabel("");
    setActivePopover(null);
  };

  const removeLink = () => {
    if (!editor) return;
    editor.chain().focus().extendMarkRange("link").unsetLink().run();
    setLinkUrl("");
    setLinkLabel("");
    setActivePopover(null);
  };

  const applyImageUrl = () => {
    if (!editor) return;
    const normalized = normalizeUrlInput(imageUrl);
    if (!normalized) {
      setErrorMsg("Enter a valid image URL (https://...).");
      return;
    }
    setErrorMsg(null);
    editor
      .chain()
      .focus()
      .insertContent([
        {
          type: "image",
          attrs: {
            src: normalized,
            alt: imageAlt.trim() || "image",
          },
        },
        { type: "paragraph" },
      ])
      .run();
    setImageUrl("");
    setImageAlt("");
    setActivePopover(null);
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      void handleUploadFile(file);
    }
  };

  const toolBtn = (
    active: boolean,
    label: string,
    icon: ReactNode,
    onClick: () => void,
    disabled?: boolean,
  ) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex size-8 sm:size-7 shrink-0 items-center justify-center rounded-[7px] transition disabled:opacity-40 ${
        active
          ? "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
          : "text-[var(--text-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--text-primary)]"
      }`}
    >
      {icon}
    </button>
  );

  return (
    <div
      className={`trackerdo-editor trackerdo-editor-compact rounded-[12px] border border-[var(--border-default)] bg-[var(--surface-card)] ${
        isCollapsed ? "overflow-hidden" : ""
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime,video/ogg"
        onChange={handleFileChange}
        className="hidden"
      />

      {isCollapsed && (
        <button
          type="button"
          onClick={expandEditor}
          onDragEnter={(e) => {
            if (e.dataTransfer?.types?.includes("Files")) {
              expandEditor();
            }
          }}
          aria-expanded={false}
          aria-controls={editorRegionId}
          className="group flex w-full items-center justify-between gap-3 rounded-[11px] bg-[var(--surface-subtle)] px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--surface-muted)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-brand)]"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <MessageSquare
              className="size-4 shrink-0 text-[var(--accent-brand)]"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            {hasContent ? (
              <div className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 rounded-full bg-[var(--accent-brand-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-[var(--accent-brand-text)]">
                  Draft
                </span>
                <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                  {draftPreview || "Unsaved personal note"}
                </span>
              </div>
            ) : (
              <span className="truncate text-xs text-[var(--text-muted)] transition-colors group-hover:text-[var(--text-secondary)]">
                {placeholder}
              </span>
            )}
          </div>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] ps-2.5 pe-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition-colors group-hover:border-[var(--accent-brand)]/50 group-hover:text-[var(--text-primary)]">
            <span>{hasContent ? "Resume" : "Add note"}</span>
            <ChevronUp className="size-3.5" strokeWidth={2} aria-hidden="true" />
          </span>
        </button>
      )}

      <div id={editorRegionId} className={isCollapsed ? "hidden" : undefined}>
        {/* Formatting & media toolbar (horizontally swipeable on narrow screens) */}
        <div className="flex items-center gap-1 border-b border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1.5 rounded-t-[11px]">
          <div className="flex min-w-0 flex-1 flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap sm:overflow-visible items-center gap-0.5">
            {toolBtn(
              Boolean(editor?.isActive("bold")),
              "Bold",
              <Bold className="h-3.5 w-3.5" />,
              () => editor?.chain().focus().toggleBold().run(),
            )}
            {toolBtn(
              Boolean(editor?.isActive("italic")),
              "Italic",
              <Italic className="h-3.5 w-3.5" />,
              () => editor?.chain().focus().toggleItalic().run(),
            )}
            {toolBtn(
              Boolean(editor?.isActive("strike")),
              "Strikethrough",
              <Strikethrough className="h-3.5 w-3.5" />,
              () => editor?.chain().focus().toggleStrike().run(),
            )}
            {toolBtn(
              Boolean(editor?.isActive("code")),
              "Inline code",
              <Code className="h-3.5 w-3.5" />,
              () => editor?.chain().focus().toggleCode().run(),
            )}
            <span className="mx-1 h-4 w-px shrink-0 bg-[var(--border-default)]" />
            {toolBtn(
              Boolean(editor?.isActive("bulletList")),
              "Bullet list",
              <List className="h-3.5 w-3.5 rtl:-scale-x-100" />,
              () => editor?.chain().focus().toggleBulletList().run(),
            )}
            {toolBtn(
              Boolean(editor?.isActive("orderedList")),
              "Numbered list",
              <ListOrdered className="h-3.5 w-3.5 rtl:-scale-x-100" />,
              () => editor?.chain().focus().toggleOrderedList().run(),
            )}
            {toolBtn(
              Boolean(editor?.isActive("taskList")),
              "Checklist",
              <CheckSquare className="h-3.5 w-3.5" />,
              () => editor?.chain().focus().toggleTaskList().run(),
            )}
            {toolBtn(
              Boolean(editor?.isActive("blockquote")),
              "Quote",
              <Quote className="h-3.5 w-3.5" />,
              () => editor?.chain().focus().toggleBlockquote().run(),
            )}
            {toolBtn(
              Boolean(editor?.isActive("codeBlock")),
              "Code block",
              <FileCode2 className="h-3.5 w-3.5" />,
              () => editor?.chain().focus().toggleCodeBlock().run(),
            )}
            <span className="mx-1 h-4 w-px shrink-0 bg-[var(--border-default)]" />
            {toolBtn(
              activePopover === "link" || Boolean(editor?.isActive("link")),
              "Insert link",
              <Link2 className="h-3.5 w-3.5" />,
              openLinkPopover,
            )}
            {onUploadImage &&
              toolBtn(
                uploading,
                "Upload image or video (or paste / drop)",
                uploading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Upload className="h-3.5 w-3.5" />
                ),
                () => fileInputRef.current?.click(),
                uploading,
              )}
            {toolBtn(
              activePopover === "image-url",
              "Insert image from URL",
              <ImagePlus className="h-3.5 w-3.5" />,
              () => {
                setErrorMsg(null);
                setActivePopover((prev) => (prev === "image-url" ? null : "image-url"));
              },
            )}
          </div>
          {collapsible && (
            <button
              type="button"
              onClick={() => {
                setActivePopover(null);
                setCollapsedState(true);
              }}
              aria-expanded={true}
              aria-controls={editorRegionId}
              aria-label="Collapse personal note editor"
              title="Collapse"
              className="inline-flex h-8 sm:h-7 shrink-0 items-center gap-1 rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-card)] ps-2 pe-1.5 text-[11px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <span className="hidden sm:inline">Collapse</span>
              <ChevronDown className="size-3.5" strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Inline Link Popover */}
        {activePopover === "link" && (
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 text-xs">
            <input
              type="url"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyLink();
                }
              }}
              placeholder="https://example.com/doc"
              className="h-10 sm:h-8 min-w-[180px] flex-1 rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent-brand)]"
            />
            <input
              type="text"
              value={linkLabel}
              onChange={(e) => setLinkLabel(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyLink();
                }
              }}
              placeholder="Label (optional)"
              className="h-10 sm:h-8 w-full sm:w-36 rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent-brand)]"
            />
            <button
              type="button"
              onClick={applyLink}
              className="h-9 sm:h-8 rounded-[8px] bg-[var(--btn-primary-bg)] px-3 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] transition-colors cursor-pointer"
            >
              Insert
            </button>
            {editor?.isActive("link") && (
              <button
                type="button"
                onClick={removeLink}
                className="h-9 sm:h-8 rounded-[8px] border border-[var(--border-default)] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:text-rose-600 cursor-pointer"
              >
                Remove
              </button>
            )}
            <button
              type="button"
              onClick={() => setActivePopover(null)}
              aria-label="Close link form"
              className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Inline Image URL Popover */}
        {activePopover === "image-url" && (
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 text-xs">
            <input
              type="url"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyImageUrl();
                }
              }}
              placeholder="https://.../screenshot.png"
              className="h-10 sm:h-8 min-w-[180px] flex-1 rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent-brand)]"
            />
            <input
              type="text"
              value={imageAlt}
              onChange={(e) => setImageAlt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyImageUrl();
                }
              }}
              placeholder="Caption (optional)"
              className="h-10 sm:h-8 w-full sm:w-36 rounded-[7px] border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 text-sm sm:text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent-brand)]"
            />
            <button
              type="button"
              onClick={applyImageUrl}
              className="h-9 sm:h-8 rounded-[8px] bg-[var(--btn-primary-bg)] px-3 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] transition-colors cursor-pointer"
            >
              Embed
            </button>
            <button
              type="button"
              onClick={() => setActivePopover(null)}
              aria-label="Close image URL form"
              className="inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Editor Body */}
        <div className="max-h-[220px] overflow-y-auto overscroll-contain px-3.5 py-2.5">
          <EditorContent editor={editor} />
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--surface-subtle)] px-3 py-2 rounded-b-[11px]">
          <div className="text-[11px] text-[var(--text-muted)]">
            {errorMsg ? (
              <span className="font-medium text-rose-600 dark:text-rose-400">{errorMsg}</span>
            ) : uploading ? (
              <span className="font-medium text-[var(--accent-brand-text)]">Uploading media…</span>
            ) : (
              <span className="hidden sm:inline">
                Paste or drop screenshots &amp; videos · Ctrl+Enter to post
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={!hasContent || submitting || uploading}
            onClick={() => void handleSubmit()}
            className="inline-flex h-9 sm:h-8 items-center gap-1.5 rounded-[8px] bg-[var(--btn-primary-bg)] ps-3 pe-3.5 text-xs font-semibold text-[var(--btn-primary-fg)] transition hover:bg-[var(--btn-primary-hover)] cursor-pointer disabled:cursor-not-allowed disabled:opacity-45"
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="h-3 w-3 rtl:-scale-x-100" aria-hidden="true" />
            )}
            {submitLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function renderInlineNodes(nodes: JSONContent[] | undefined, keyPrefix: string): ReactNode {
  if (!nodes || nodes.length === 0) return null;
  const out: ReactNode[] = [];
  let seq = 0;
  for (const node of nodes) {
    seq += 1;
    const key = `${keyPrefix}-${node.type ?? "n"}-${seq}`;
    if (node.type === "hardBreak") {
      out.push(<br key={key} />);
      continue;
    }
    if (node.type === "text") {
      let content: ReactNode = node.text ?? "";
      for (const mark of node.marks ?? []) {
        if (mark.type === "bold") {
          content = <strong key={`${key}-b`}>{content}</strong>;
        } else if (mark.type === "italic") {
          content = <em key={`${key}-i`}>{content}</em>;
        } else if (mark.type === "strike") {
          content = <s key={`${key}-s`}>{content}</s>;
        } else if (mark.type === "code") {
          content = (
            <code
              key={`${key}-c`}
              className="rounded-[5px] border border-[var(--border-default)] bg-[var(--surface-muted)] px-1 py-0.5 font-mono text-[12px] text-[var(--text-primary)]"
            >
              {content}
            </code>
          );
        } else if (mark.type === "link" && typeof mark.attrs?.href === "string") {
          const href = mark.attrs.href;
          if (isSafeUrl(href)) {
            content = (
              <a
                key={`${key}-a`}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--accent-blue)] underline underline-offset-2 hover:opacity-80 break-all"
              >
                {content}
              </a>
            );
          }
        }
      }
      out.push(<span key={key}>{content}</span>);
      continue;
    }
    out.push(<span key={key}>{renderInlineNodes(node.content, key)}</span>);
  }
  return out;
}

function renderListItems(
  items: JSONContent[] | undefined,
  keyPrefix: string,
  tag: "li" | "task",
): ReactNode {
  if (!items || items.length === 0) return null;
  const out: ReactNode[] = [];
  let seq = 0;
  for (const item of items) {
    seq += 1;
    const itemKey = `${keyPrefix}-${tag}-${seq}`;
    if (tag === "task") {
      const checked = Boolean(item.attrs?.checked);
      out.push(
        <li key={itemKey} className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={checked}
            readOnly
            className="mt-1 h-3.5 w-3.5 accent-[var(--accent-brand)]"
          />
          <div className={checked ? "line-through text-[var(--text-muted)]" : ""}>
            {renderBlockNodes(item.content, itemKey)}
          </div>
        </li>,
      );
    } else {
      out.push(<li key={itemKey}>{renderBlockNodes(item.content, itemKey)}</li>);
    }
  }
  return out;
}

function extractVideoLinksFromNodes(nodes: JSONContent[] | undefined): Array<{
  source: ResolvedVideoSource;
  caption?: string;
}> {
  if (!nodes || nodes.length === 0) return [];
  const found: Array<{ source: ResolvedVideoSource; caption?: string }> = [];
  const seen = new Set<string>();
  const addUrl = (url: string, caption?: string) => {
    const resolved = resolveVideoSource(url);
    if (!resolved || seen.has(resolved.originalUrl)) return;
    seen.add(resolved.originalUrl);
    found.push({ source: resolved, caption });
  };
  for (const node of nodes) {
    if (node.type === "text") {
      for (const mark of node.marks ?? []) {
        if (mark.type === "link" && typeof mark.attrs?.href === "string") {
          const textLabel = node.text?.trim();
          const caption = textLabel && textLabel !== mark.attrs.href ? textLabel : undefined;
          addUrl(mark.attrs.href, caption);
        }
      }
      if (node.text) {
        for (const m of node.text.matchAll(
          /(?:https?:\/\/[^\s<>()[\]"']+|\/api\/v1\/uploads\/[^\s<>()[\]"']+)/gi,
        )) {
          if (m[0]) addUrl(m[0]);
        }
      }
    }
    if (Array.isArray(node.content)) {
      for (const child of extractVideoLinksFromNodes(node.content)) {
        if (!seen.has(child.source.originalUrl)) {
          seen.add(child.source.originalUrl);
          found.push(child);
        }
      }
    }
  }
  return found;
}

function renderBlockNodes(nodes: JSONContent[] | undefined, keyPrefix: string): ReactNode {
  if (!nodes || nodes.length === 0) return null;
  const out: ReactNode[] = [];
  let seq = 0;
  for (const node of nodes) {
    seq += 1;
    const key = `${keyPrefix}-${node.type ?? "b"}-${seq}`;
    switch (node.type) {
      case "heading": {
        const level = Number(node.attrs?.level ?? 2);
        out.push(
          level <= 2 ? (
            <h3 key={key} className="mt-2 mb-1 text-sm font-bold text-[var(--text-primary)]">
              {renderInlineNodes(node.content, key)}
            </h3>
          ) : (
            <h4 key={key} className="mt-1.5 mb-1 text-xs font-bold text-[var(--text-primary)]">
              {renderInlineNodes(node.content, key)}
            </h4>
          ),
        );
        break;
      }
      case "paragraph": {
        const videos = extractVideoLinksFromNodes(node.content);
        out.push(
          <div key={key}>
            <p className="my-1 text-[13.5px] leading-relaxed text-[var(--text-body)]">
              {node.content && node.content.length > 0
                ? renderInlineNodes(node.content, key)
                : null}
            </p>
            {videos.map((v) => (
              <InlineVideoPlayer
                key={`${key}-vid-${v.source.originalUrl}`}
                source={v.source}
                caption={v.caption}
              />
            ))}
          </div>,
        );
        break;
      }
      case "bulletList":
        out.push(
          <ul key={key} className="my-1.5 list-disc space-y-0.5 pl-5 text-[13.5px]">
            {renderListItems(node.content, key, "li")}
          </ul>,
        );
        break;
      case "orderedList":
        out.push(
          <ol key={key} className="my-1.5 list-decimal space-y-0.5 pl-5 text-[13.5px]">
            {renderListItems(node.content, key, "li")}
          </ol>,
        );
        break;
      case "taskList":
        out.push(
          <ul key={key} className="my-1.5 space-y-1 text-[13.5px]">
            {renderListItems(node.content, key, "task")}
          </ul>,
        );
        break;
      case "blockquote":
        out.push(
          <blockquote
            key={key}
            className="my-1.5 rounded-r-[8px] border-l-2 border-[var(--accent-brand)] bg-[var(--surface-subtle)] py-1 pl-3 pr-2 text-[13px] text-[var(--text-secondary)]"
          >
            {renderBlockNodes(node.content, key)}
          </blockquote>,
        );
        break;
      case "codeBlock":
        out.push(
          <pre
            key={key}
            className="my-1.5 overflow-x-auto rounded-[8px] border border-[var(--border-default)] bg-[#0d101b] p-2.5 font-mono text-xs text-[#f3f5fa]"
          >
            <code>{renderInlineNodes(node.content, key)}</code>
          </pre>,
        );
        break;
      case "image": {
        const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
        const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : "attachment";
        const videoSource = src ? resolveVideoSource(src) : null;
        if (videoSource) {
          out.push(<InlineVideoPlayer key={key} source={videoSource} caption={alt} />);
        } else if (src && isSafeUrl(src)) {
          out.push(
            <a
              key={key}
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              className="my-2 inline-block max-w-full overflow-hidden rounded-[10px] bg-[var(--surface-subtle)]"
            >
              <img
                src={src}
                alt={alt}
                loading="lazy"
                className="max-h-[280px] w-auto max-w-full rounded-[10px] object-contain outline outline-1 -outline-offset-1 outline-[var(--image-outline)]"
              />
            </a>,
          );
        }
        break;
      }
      default:
        out.push(<div key={key}>{renderBlockNodes(node.content, key)}</div>);
        break;
    }
  }
  return out;
}

export function RichCommentViewer({
  contentJson,
  fallbackText,
}: {
  contentJson: string;
  fallbackText?: string;
}) {
  const doc = parseInitialContent(contentJson, fallbackText ?? "");
  return <div className="space-y-0.5 break-words">{renderBlockNodes(doc.content, "c")}</div>;
}
