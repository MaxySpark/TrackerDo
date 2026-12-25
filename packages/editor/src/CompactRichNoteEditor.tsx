import type { JSONContent } from "@tiptap/core";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Button } from "@ui-sdk/react/button";
import { Bold, CheckSquare, Code, Italic, List, Strikethrough } from "lucide-react";
import { useEffect, useRef } from "react";
import { serializeDocToMarkdown } from "./serialize.js";

export interface CompactRichNoteEditorProps {
  entryKey: string;
  initialMarkdown: string;
  placeholder?: string;
  ariaLabel?: string;
  onChange: (markdown: string) => void;
}

const COMPACT_BTN =
  "inline-flex size-8 sm:size-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] data-[active=true]:bg-[var(--btn-primary-bg)] data-[active=true]:text-[var(--btn-primary-fg)]";

function parseInlineMarks(raw: string): JSONContent[] {
  const nodes: JSONContent[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|~~[^~]+~~|\*[^*]+\*)/g;
  let lastIdx = 0;
  for (const match of raw.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      nodes.push({ type: "text", text: raw.slice(lastIdx, idx) });
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push({ type: "text", text: token.slice(2, -2), marks: [{ type: "bold" }] });
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push({ type: "text", text: token.slice(1, -1), marks: [{ type: "code" }] });
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push({ type: "text", text: token.slice(2, -2), marks: [{ type: "strike" }] });
    } else if (token.startsWith("*") && token.endsWith("*")) {
      nodes.push({ type: "text", text: token.slice(1, -1), marks: [{ type: "italic" }] });
    }
    lastIdx = idx + token.length;
  }
  if (lastIdx < raw.length) {
    nodes.push({ type: "text", text: raw.slice(lastIdx) });
  }
  return nodes;
}

function parseMarkdownToDoc(md: string): JSONContent {
  const trimmed = md.trim();
  if (!trimmed) return { type: "doc", content: [{ type: "paragraph" }] };

  const lines = trimmed.split(/\r?\n/);
  const content: JSONContent[] = [];
  let taskItems: JSONContent[] = [];
  let bulletItems: JSONContent[] = [];

  const flushLists = () => {
    if (taskItems.length > 0) {
      content.push({ type: "taskList", content: taskItems });
      taskItems = [];
    }
    if (bulletItems.length > 0) {
      content.push({ type: "bulletList", content: bulletItems });
      bulletItems = [];
    }
  };

  for (const line of lines) {
    const taskMatch = /^-\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (taskMatch) {
      if (bulletItems.length > 0) {
        content.push({ type: "bulletList", content: bulletItems });
        bulletItems = [];
      }
      const checked = taskMatch[1]?.toLowerCase() === "x";
      const body = parseInlineMarks(taskMatch[2] ?? "");
      taskItems.push({
        type: "taskItem",
        attrs: { checked },
        content: [{ type: "paragraph", content: body.length > 0 ? body : undefined }],
      });
      continue;
    }

    const bulletMatch = /^[-*]\s+(.*)$/.exec(line);
    if (bulletMatch) {
      if (taskItems.length > 0) {
        content.push({ type: "taskList", content: taskItems });
        taskItems = [];
      }
      const body = parseInlineMarks(bulletMatch[1] ?? "");
      bulletItems.push({
        type: "listItem",
        content: [{ type: "paragraph", content: body.length > 0 ? body : undefined }],
      });
      continue;
    }

    flushLists();
    if (line.trim().length > 0) {
      const body = parseInlineMarks(line);
      content.push({ type: "paragraph", content: body.length > 0 ? body : undefined });
    }
  }

  flushLists();
  return {
    type: "doc",
    content: content.length > 0 ? content : [{ type: "paragraph" }],
  };
}

export function CompactRichNoteEditor({
  entryKey,
  initialMarkdown,
  placeholder = "First thing tomorrow: merge PR, verify staging metrics, reply to design…",
  ariaLabel = "Private rich-text note for tomorrow",
  onChange,
}: CompactRichNoteEditorProps) {
  const lastKeyRef = useRef(entryKey);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: false,
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Link.configure({
        openOnClick: false,
        autolink: true,
      }),
      Placeholder.configure({ placeholder }),
    ],
    content: parseMarkdownToDoc(initialMarkdown),
    editorProps: {
      attributes: {
        "aria-label": ariaLabel,
        role: "textbox",
        "aria-multiline": "true",
      },
    },
    onUpdate({ editor: ed }) {
      const md = serializeDocToMarkdown(ed.getJSON());
      onChangeRef.current(md);
    },
  });

  useEffect(() => {
    if (!editor) return;
    if (lastKeyRef.current !== entryKey) {
      lastKeyRef.current = entryKey;
      editor.commands.setContent(parseMarkdownToDoc(initialMarkdown), false);
    }
  }, [editor, entryKey, initialMarkdown]);

  return (
    <div className="trackerdo-editor trackerdo-editor-compact rounded-[10px] border border-[var(--border-strong)] bg-[var(--surface-card)] overflow-hidden focus-within:border-[var(--accent-brand)] focus-within:ring-2 focus-within:ring-[var(--accent-brand)]/20 transition-colors">
      <div className="px-3.5 pt-2.5 pb-2">
        <EditorContent editor={editor} />
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5">
        <div className="flex items-center gap-0.5 overflow-x-auto no-scrollbar">
          <Button
            aria-label="Note bold"
            data-active={editor?.isActive("bold") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleBold().run()}
            className={COMPACT_BTN}
          >
            <Bold className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Note italic"
            data-active={editor?.isActive("italic") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
            className={COMPACT_BTN}
          >
            <Italic className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Note strikethrough"
            data-active={editor?.isActive("strike") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
            className={COMPACT_BTN}
          >
            <Strikethrough className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Note inline code"
            data-active={editor?.isActive("code") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleCode().run()}
            className={COMPACT_BTN}
          >
            <Code className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
          <span className="mx-1 h-3.5 w-px shrink-0 bg-[var(--border-strong)]" aria-hidden="true" />
          <Button
            aria-label="Note bullet list"
            data-active={editor?.isActive("bulletList") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
            className={COMPACT_BTN}
          >
            <List className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Note checklist"
            data-active={editor?.isActive("taskList") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleTaskList().run()}
            className={COMPACT_BTN}
          >
            <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        </div>
        <span className="text-[11px] text-[var(--text-muted)]">Markdown</span>
      </div>
    </div>
  );
}
