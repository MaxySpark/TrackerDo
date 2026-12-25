import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Button } from "@ui-sdk/react/button";
import {
  Bold,
  Check,
  CheckSquare,
  Code,
  FileCode2,
  GitPullRequest,
  Heading2,
  Italic,
  List,
  ListOrdered,
  Quote,
  Save,
  Search,
  Strikethrough,
  Tag,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  type MentionChipAttrs,
  MentionChipNode,
  type PrEmbedAttrs,
  PrEmbedNode,
  type TaskChipAttrs,
  TaskChipNode,
} from "./nodes.js";
import { parseInitialContent, serializeDocToMarkdown } from "./serialize.js";

export interface EditorPayload {
  contentJson: string;
  contentMarkdown: string;
  contentText: string;
  wordCount: number;
}

export interface SlackWorklogEditorProps {
  entryKey: string;
  initialJson: string;
  initialText: string;
  saveStatus: "idle" | "dirty" | "saving" | "saved" | "error";
  onChange: (payload: EditorPayload) => void;
  onSaveNow: () => void;
  quickTasks?: TaskChipAttrs[];
  linkedTaskIds?: string[];
  onInsertTask?: (task: TaskChipAttrs) => void;
  quickPrs?: PrEmbedAttrs[];
  onInsertPr?: (pr: PrEmbedAttrs) => void;
  mentionOptions?: MentionChipAttrs[];
}

const DEFAULT_MENTIONS: MentionChipAttrs[] = [
  { handle: "engineering", label: "Engineering Team" },
  { handle: "design", label: "Product Design" },
  { handle: "release", label: "Release Ops" },
  { handle: "oncall", label: "On-Call Rotation" },
];

const DEFAULT_QUICK_TASK: TaskChipAttrs = {
  provider: "jira",
  externalId: "TRK-104",
  title: "Ship Slack-style worklog editor",
  status: "In Progress",
};

const DEFAULT_PR: PrEmbedAttrs = {
  repo: "MaxySpark/TrackerDo",
  number: "5",
  title: "Add TipTap Slack editor & interactive leave calendar",
  state: "open",
};

interface SlashCommandItem {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

const TOOLBAR_BTN =
  "inline-flex size-9 sm:size-8 shrink-0 items-center justify-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent-brand)] data-[active=true]:bg-[var(--btn-primary-bg)] data-[active=true]:text-[var(--btn-primary-fg)]";

export function SlackWorklogEditor({
  entryKey,
  initialJson,
  initialText,
  saveStatus,
  onChange,
  onSaveNow,
  quickTasks,
  linkedTaskIds,
  onInsertTask,
  quickPrs,
  onInsertPr,
  mentionOptions = DEFAULT_MENTIONS,
}: SlackWorklogEditorProps) {
  const [wordCount, setWordCount] = useState(() => {
    const trimmed = initialText.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  });
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [taskPickerOpen, setTaskPickerOpen] = useState(false);
  const [taskSearch, setTaskSearch] = useState("");
  const [taskActiveIndex, setTaskActiveIndex] = useState(0);
  const [prPickerOpen, setPrPickerOpen] = useState(false);
  const [prSearch, setPrSearch] = useState("");
  const [prActiveIndex, setPrActiveIndex] = useState(0);
  const taskSearchInputRef = useRef<HTMLInputElement | null>(null);
  const prSearchInputRef = useRef<HTMLInputElement | null>(null);
  const lastEntryKeyRef = useRef(entryKey);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Link.configure({
        openOnClick: false,
        autolink: true,
      }),
      Placeholder.configure({
        placeholder:
          "Write today's wins, blockers, or decisions… Type / for commands, @ for mentions, or Markdown shortcuts.",
      }),
      TaskChipNode,
      PrEmbedNode,
      MentionChipNode,
    ],
    content: parseInitialContent(initialJson, initialText),
    editorProps: {
      attributes: {
        "aria-label": "Daily worklog editor",
        role: "textbox",
        "aria-multiline": "true",
      },
    },
    onUpdate({ editor: ed }) {
      const json = ed.getJSON();
      const text = ed.getText({ blockSeparator: "\n" });
      const md = serializeDocToMarkdown(json);
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      setWordCount(words);
      onChangeRef.current({
        contentJson: JSON.stringify(json),
        contentMarkdown: md,
        contentText: text,
        wordCount: words,
      });

      const { from } = ed.state.selection;
      const before = ed.state.doc.textBetween(Math.max(0, from - 30), from, "\n", " ");
      const slashMatch = /(?:^|\s)\/([a-z0-9-]*)$/i.exec(before);
      const mentionMatch = /(?:^|\s)@([a-z0-9_-]*)$/i.exec(before);

      if (slashMatch) {
        setSlashQuery(slashMatch[1] ?? "");
        setMentionQuery(null);
      } else if (mentionMatch) {
        setMentionQuery(mentionMatch[1] ?? "");
        setSlashQuery(null);
      } else {
        setSlashQuery(null);
        setMentionQuery(null);
      }
    },
  });

  useEffect(() => {
    if (!editor) return;
    if (lastEntryKeyRef.current !== entryKey) {
      lastEntryKeyRef.current = entryKey;
      const doc = parseInitialContent(initialJson, initialText);
      editor.commands.setContent(doc, false);
      const trimmed = initialText.trim();
      setWordCount(trimmed ? trimmed.split(/\s+/).length : 0);
      setSlashQuery(null);
      setMentionQuery(null);
    }
  }, [editor, entryKey, initialJson, initialText]);

  useEffect(() => {
    if (taskPickerOpen) {
      setTaskActiveIndex(0);
      requestAnimationFrame(() => taskSearchInputRef.current?.focus());
    } else {
      setTaskSearch("");
    }
  }, [taskPickerOpen]);

  useEffect(() => {
    if (prPickerOpen) {
      setPrActiveIndex(0);
      requestAnimationFrame(() => prSearchInputRef.current?.focus());
    } else {
      setPrSearch("");
    }
  }, [prPickerOpen]);

  const clearTriggerToken = (prefix: "/" | "@", query: string) => {
    if (!editor) return;
    const { from } = editor.state.selection;
    const deleteLen = prefix.length + query.length;
    editor
      .chain()
      .focus()
      .deleteRange({ from: Math.max(0, from - deleteLen), to: from })
      .run();
  };

  const insertTask = (task: TaskChipAttrs) => {
    if (!editor) return;
    const { taskId: _taskId, searchText: _searchText, ...nodeAttrs } = task;
    editor
      .chain()
      .focus()
      .insertContent([
        { type: "taskChip", attrs: nodeAttrs },
        { type: "text", text: " " },
      ])
      .run();
    onInsertTask?.(task);
  };

  const insertPr = (pr: PrEmbedAttrs) => {
    if (!editor) return;
    editor
      .chain()
      .focus()
      .insertContent([{ type: "prEmbed", attrs: pr }, { type: "paragraph" }])
      .run();
    onInsertPr?.(pr);
  };

  const insertMention = (mention: MentionChipAttrs) => {
    if (!editor) return;
    if (mentionQuery !== null) {
      clearTriggerToken("@", mentionQuery);
    }
    editor
      .chain()
      .focus()
      .insertContent([
        { type: "mentionChip", attrs: mention },
        { type: "text", text: " " },
      ])
      .run();
    setMentionQuery(null);
  };

  const primaryQuickTask = quickTasks?.[0] ?? DEFAULT_QUICK_TASK;
  const primaryQuickPr = quickPrs?.[0] ?? DEFAULT_PR;

  const slashCommands: SlashCommandItem[] = [
    {
      id: "checklist",
      label: "Task checklist",
      hint: "Interactive checkboxes",
      run: () => editor?.chain().focus().toggleTaskList().run(),
    },
    {
      id: "heading",
      label: "Section heading",
      hint: "H2 worklog section",
      run: () => editor?.chain().focus().toggleHeading({ level: 2 }).run(),
    },
    {
      id: "code",
      label: "Code block",
      hint: "Fenced dark code block",
      run: () => editor?.chain().focus().toggleCodeBlock().run(),
    },
    {
      id: "quote",
      label: "Blockquote",
      hint: "Callout or decision note",
      run: () => editor?.chain().focus().toggleBlockquote().run(),
    },
    {
      id: "bullet",
      label: "Bullet list",
      hint: "Unordered wins list",
      run: () => editor?.chain().focus().toggleBulletList().run(),
    },
    {
      id: "task",
      label: "Insert task chip",
      hint:
        quickTasks && quickTasks.length > 1
          ? `Search ${quickTasks.length} tasks`
          : `${primaryQuickTask.provider.toUpperCase()} · ${primaryQuickTask.externalId}`,
      run: () => {
        if (quickTasks && quickTasks.length > 1) {
          setTaskPickerOpen(true);
        } else {
          insertTask(primaryQuickTask);
        }
      },
    },
    {
      id: "pr",
      label: "Insert GitHub PR card",
      hint:
        quickPrs && quickPrs.length > 1
          ? `Search ${quickPrs.length} PRs`
          : `${primaryQuickPr.repo.split("/").pop() ?? "PR"}#${primaryQuickPr.number}`,
      run: () => {
        if (quickPrs && quickPrs.length > 1) {
          setPrPickerOpen(true);
        } else {
          insertPr(primaryQuickPr);
        }
      },
    },
  ];

  const filteredSlash =
    slashQuery === null
      ? []
      : slashCommands.filter(
          (cmd) =>
            cmd.id.includes(slashQuery.toLowerCase()) ||
            cmd.label.toLowerCase().includes(slashQuery.toLowerCase()),
        );

  const filteredMentions =
    mentionQuery === null
      ? []
      : mentionOptions.filter(
          (m) =>
            m.handle.toLowerCase().includes(mentionQuery.toLowerCase()) ||
            m.label.toLowerCase().includes(mentionQuery.toLowerCase()),
        );

  const linkedTaskIdSet = new Set(linkedTaskIds ?? []);
  const sourceTasks = quickTasks && quickTasks.length > 0 ? quickTasks : [DEFAULT_QUICK_TASK];
  const taskSearchTerms = taskSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filteredQuickTasks =
    taskSearchTerms.length === 0
      ? sourceTasks
      : sourceTasks.filter((task) => {
          const haystack =
            `${task.provider} ${task.externalId} ${task.title} ${task.status} ${task.searchText ?? ""}`.toLowerCase();
          return taskSearchTerms.every((term) => haystack.includes(term));
        });
  const safeTaskActiveIndex =
    filteredQuickTasks.length === 0 ? 0 : Math.min(taskActiveIndex, filteredQuickTasks.length - 1);

  const sourcePrs = quickPrs && quickPrs.length > 0 ? quickPrs : [DEFAULT_PR];
  const prSearchTerms = prSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const filteredQuickPrs =
    prSearchTerms.length === 0
      ? sourcePrs
      : sourcePrs.filter((pr) => {
          const haystack =
            `${pr.repo} #${pr.number} ${pr.title} ${pr.state} ${pr.headRef ?? ""}`.toLowerCase();
          return prSearchTerms.every((term) => haystack.includes(term));
        });
  const safePrActiveIndex =
    filteredQuickPrs.length === 0 ? 0 : Math.min(prActiveIndex, filteredQuickPrs.length - 1);

  const statusLabel =
    saveStatus === "saving"
      ? "SAVING…"
      : saveStatus === "dirty"
        ? "UNSAVED"
        : saveStatus === "error"
          ? "SAVE ERROR"
          : "SAVED";

  return (
    <div className="trackerdo-editor rounded-[12px] border border-[var(--border-strong)] bg-[var(--surface-card)] shadow-[var(--shadow-border)] overflow-hidden focus-within:border-[var(--accent-brand)] transition-colors">
      <div className="relative px-3.5 sm:px-5 pt-3.5 sm:pt-4 pb-3">
        <EditorContent editor={editor} />

        {slashQuery !== null && filteredSlash.length > 0 && (
          <div className="mt-2 max-h-60 overflow-y-auto overscroll-contain rounded-[12px] border border-transparent bg-[var(--surface-card)] p-1 shadow-[var(--shadow-border),0_8px_20px_-4px_rgba(9,12,29,0.12)] max-w-xs space-y-0.5">
            <div className="mono-label px-2 py-1">SLASH COMMANDS</div>
            {filteredSlash.map((cmd) => (
              <Button
                key={cmd.id}
                onClick={() => {
                  clearTriggerToken("/", slashQuery);
                  cmd.run();
                  setSlashQuery(null);
                }}
                className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-1.5 text-left text-xs hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <span className="font-semibold text-[var(--text-primary)]">{cmd.label}</span>
                <span className="text-[11px] text-[var(--text-muted)]">{cmd.hint}</span>
              </Button>
            ))}
          </div>
        )}

        {mentionQuery !== null && filteredMentions.length > 0 && (
          <div className="mt-2 max-h-60 overflow-y-auto overscroll-contain rounded-[12px] border border-transparent bg-[var(--surface-card)] p-1 shadow-[var(--shadow-border),0_8px_20px_-4px_rgba(9,12,29,0.12)] max-w-xs space-y-0.5">
            <div className="mono-label px-2 py-1">MENTION</div>
            {filteredMentions.map((m) => (
              <Button
                key={m.handle}
                onClick={() => insertMention(m)}
                className="flex w-full items-center justify-between rounded-[7px] px-2.5 py-1.5 text-left text-xs hover:bg-[var(--surface-hover)] cursor-pointer"
              >
                <span className="font-semibold text-[var(--accent-brand-text)]">@{m.handle}</span>
                <span className="text-[11px] text-[var(--text-muted)]">{m.label}</span>
              </Button>
            ))}
          </div>
        )}

        {taskPickerOpen && (
          /* Concentric radius: 7px inner input & rows + 4px padding + 1px border = 12px */
          <div
            role="dialog"
            aria-label="Insert and link task chip"
            className="mt-2 w-full max-w-md rounded-[12px] border border-transparent bg-[var(--surface-card)] p-1 shadow-[var(--shadow-border),0_12px_28px_-6px_rgba(9,12,29,0.16)] dark:shadow-[var(--shadow-border),0_14px_34px_-6px_rgba(0,0,0,0.56)] space-y-1"
          >
            <div className="flex items-center justify-between gap-2 px-2 pt-1">
              <div className="flex items-center gap-1.5">
                <span className="mono-label">INSERT TASK CHIP</span>
                <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                  {taskSearchTerms.length > 0
                    ? `${filteredQuickTasks.length}/${sourceTasks.length}`
                    : `${sourceTasks.length}`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setTaskPickerOpen(false)}
                className="rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <input
                ref={taskSearchInputRef}
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-label="Search tasks to insert and link"
                value={taskSearch}
                onChange={(e) => {
                  setTaskSearch(e.target.value);
                  setTaskActiveIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setTaskPickerOpen(false);
                    editor?.commands.focus();
                    return;
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    if (filteredQuickTasks.length > 0) {
                      setTaskActiveIndex((idx) => (idx + 1) % filteredQuickTasks.length);
                    }
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    if (filteredQuickTasks.length > 0) {
                      setTaskActiveIndex(
                        (idx) => (idx - 1 + filteredQuickTasks.length) % filteredQuickTasks.length,
                      );
                    }
                    return;
                  }
                  if (e.key === "Enter") {
                    const selected = filteredQuickTasks[safeTaskActiveIndex];
                    if (selected) {
                      e.preventDefault();
                      insertTask(selected);
                      setTaskPickerOpen(false);
                    }
                  }
                }}
                placeholder="Search by title, ID, or source…"
                className="h-9 sm:h-8 w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] pl-8 pr-8 text-base sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent-brand)] focus:bg-[var(--surface-card)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brand)]/20"
              />
              {taskSearch && (
                <button
                  type="button"
                  aria-label="Clear task search"
                  onClick={() => {
                    setTaskSearch("");
                    setTaskActiveIndex(0);
                    taskSearchInputRef.current?.focus();
                  }}
                  className="absolute right-1 top-1/2 inline-flex size-7 sm:size-6 -translate-y-1/2 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="max-h-56 overflow-y-auto overscroll-contain space-y-0.5">
              {filteredQuickTasks.length > 0 ? (
                filteredQuickTasks.map((task, idx) => {
                  const isLinked = Boolean(task.taskId && linkedTaskIdSet.has(task.taskId));
                  const isActive = idx === safeTaskActiveIndex;
                  return (
                    <Button
                      key={task.taskId ?? `${task.provider}-${task.externalId}`}
                      onMouseEnter={() => setTaskActiveIndex(idx)}
                      onClick={() => {
                        insertTask(task);
                        setTaskPickerOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                        isActive ? "bg-[var(--surface-hover)]" : "hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      <span className="font-mono text-[11px] font-bold text-[var(--accent-brand-text)] shrink-0">
                        {task.provider.toUpperCase()} · {task.externalId}
                      </span>
                      <span className="truncate text-[var(--text-primary)] font-medium flex-1">
                        {task.title}
                      </span>
                      {isLinked && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/12 ps-1.5 pe-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                          <Check className="h-2.5 w-2.5" strokeWidth={2} aria-hidden="true" />
                          Linked
                        </span>
                      )}
                    </Button>
                  );
                })
              ) : (
                <div className="flex flex-col items-center justify-center gap-1.5 rounded-[7px] px-3 py-5 text-center">
                  <p className="text-xs text-[var(--text-secondary)]">
                    No tasks match{" "}
                    <span className="font-semibold text-[var(--text-primary)]">
                      “{taskSearch.trim()}”
                    </span>
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setTaskSearch("");
                      setTaskActiveIndex(0);
                      taskSearchInputRef.current?.focus();
                    }}
                    className="rounded-[6px] px-2 py-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:bg-[var(--accent-brand-soft)] transition-colors cursor-pointer"
                  >
                    Clear search
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {prPickerOpen && (
          /* Concentric radius: 7px inner input & rows + 4px padding + 1px border = 12px */
          <div
            role="dialog"
            aria-label="Insert GitHub PR card"
            className="mt-2 w-full max-w-lg rounded-[12px] border border-transparent bg-[var(--surface-card)] p-1 shadow-[var(--shadow-border),0_12px_28px_-6px_rgba(9,12,29,0.16)] dark:shadow-[var(--shadow-border),0_14px_34px_-6px_rgba(0,0,0,0.56)] space-y-1"
          >
            <div className="flex items-center justify-between gap-2 px-2 pt-1">
              <div className="flex items-center gap-1.5">
                <span className="mono-label">INSERT GITHUB PR CARD</span>
                <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                  {prSearchTerms.length > 0
                    ? `${filteredQuickPrs.length}/${sourcePrs.length}`
                    : `${sourcePrs.length}`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPrPickerOpen(false)}
                className="rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <input
                ref={prSearchInputRef}
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-label="Search GitHub PRs to insert"
                value={prSearch}
                onChange={(e) => {
                  setPrSearch(e.target.value);
                  setPrActiveIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setPrPickerOpen(false);
                    editor?.commands.focus();
                    return;
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    if (filteredQuickPrs.length > 0) {
                      setPrActiveIndex((idx) => (idx + 1) % filteredQuickPrs.length);
                    }
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    if (filteredQuickPrs.length > 0) {
                      setPrActiveIndex(
                        (idx) => (idx - 1 + filteredQuickPrs.length) % filteredQuickPrs.length,
                      );
                    }
                    return;
                  }
                  if (e.key === "Enter") {
                    const selected = filteredQuickPrs[safePrActiveIndex];
                    if (selected) {
                      e.preventDefault();
                      insertPr(selected);
                      setPrPickerOpen(false);
                    }
                  }
                }}
                placeholder="Search PRs by title, repo, or #number…"
                className="h-9 sm:h-8 w-full rounded-[7px] border border-[var(--border-strong)] bg-[var(--surface-subtle)] pl-8 pr-8 text-base sm:text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent-brand)] focus:bg-[var(--surface-card)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-brand)]/20"
              />
              {prSearch && (
                <button
                  type="button"
                  aria-label="Clear PR search"
                  onClick={() => {
                    setPrSearch("");
                    setPrActiveIndex(0);
                    prSearchInputRef.current?.focus();
                  }}
                  className="absolute right-1 top-1/2 inline-flex size-7 sm:size-6 -translate-y-1/2 items-center justify-center rounded-[5px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="max-h-56 overflow-y-auto overscroll-contain space-y-0.5">
              {filteredQuickPrs.length > 0 ? (
                filteredQuickPrs.map((pr, idx) => {
                  const isActive = idx === safePrActiveIndex;
                  return (
                    <Button
                      key={pr.taskId ?? `${pr.repo}#${pr.number}`}
                      onMouseEnter={() => setPrActiveIndex(idx)}
                      onClick={() => {
                        insertPr(pr);
                        setPrPickerOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                        isActive ? "bg-[var(--surface-hover)]" : "hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      <span className="font-mono text-[11px] font-bold text-[var(--accent-brand-text)] shrink-0">
                        {pr.repo.split("/").pop()}#{pr.number}
                      </span>
                      <span className="truncate text-[var(--text-primary)] font-medium flex-1">
                        {pr.title}
                      </span>
                      <span className="text-[11px] font-mono uppercase text-[var(--text-muted)] shrink-0">
                        {pr.state}
                        {(pr.additions ?? 0) > 0 || (pr.deletions ?? 0) > 0
                          ? ` +${pr.additions ?? 0}/-${pr.deletions ?? 0}`
                          : ""}
                      </span>
                    </Button>
                  );
                })
              ) : (
                <div className="flex flex-col items-center justify-center gap-1.5 rounded-[7px] px-3 py-5 text-center">
                  <p className="text-xs text-[var(--text-secondary)]">
                    No PRs match{" "}
                    <span className="font-semibold text-[var(--text-primary)]">
                      “{prSearch.trim()}”
                    </span>
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setPrSearch("");
                      setPrActiveIndex(0);
                      prSearchInputRef.current?.focus();
                    }}
                    className="rounded-[6px] px-2 py-1 text-[11px] font-semibold text-[var(--accent-brand-text)] hover:bg-[var(--accent-brand-soft)] transition-colors cursor-pointer"
                  >
                    Clear search
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-2 border-t border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 sm:px-3 py-2">
        <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap sm:overflow-visible items-center gap-0.5">
          <Button
            aria-label="Toggle bold"
            data-active={editor?.isActive("bold") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleBold().run()}
            className={TOOLBAR_BTN}
          >
            <Bold className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Toggle italic"
            data-active={editor?.isActive("italic") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
            className={TOOLBAR_BTN}
          >
            <Italic className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Toggle strikethrough"
            data-active={editor?.isActive("strike") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
            className={TOOLBAR_BTN}
          >
            <Strikethrough className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Toggle inline code"
            data-active={editor?.isActive("code") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleCode().run()}
            className={TOOLBAR_BTN}
          >
            <Code className="h-4 w-4" aria-hidden="true" />
          </Button>

          <span className="mx-1 h-4 w-px shrink-0 bg-[var(--border-strong)]" aria-hidden="true" />

          <Button
            aria-label="Toggle heading"
            data-active={editor?.isActive("heading", { level: 2 }) ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            className={TOOLBAR_BTN}
          >
            <Heading2 className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Toggle bullet list"
            data-active={editor?.isActive("bulletList") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
            className={TOOLBAR_BTN}
          >
            <List className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Toggle numbered list"
            data-active={editor?.isActive("orderedList") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            className={TOOLBAR_BTN}
          >
            <ListOrdered className="h-4 w-4 rtl:-scale-x-100" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Toggle checklist"
            data-active={editor?.isActive("taskList") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleTaskList().run()}
            className={TOOLBAR_BTN}
          >
            <CheckSquare className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Toggle blockquote"
            data-active={editor?.isActive("blockquote") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
            className={TOOLBAR_BTN}
          >
            <Quote className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            aria-label="Toggle code block"
            data-active={editor?.isActive("codeBlock") ? "true" : "false"}
            onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
            className={TOOLBAR_BTN}
          >
            <FileCode2 className="h-4 w-4" aria-hidden="true" />
          </Button>

          <span className="mx-1 h-4 w-px shrink-0 bg-[var(--border-strong)]" aria-hidden="true" />

          <Button
            aria-label="Open slash commands"
            onClick={() => {
              setTaskPickerOpen(false);
              setPrPickerOpen(false);
              setSlashQuery((cur) => (cur === null ? "" : null));
            }}
            className="inline-flex h-9 sm:h-8 shrink-0 whitespace-nowrap items-center rounded-[7px] px-2.5 sm:px-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            / Slash
          </Button>
          <Button
            aria-label="Insert task chip"
            onClick={() => {
              setSlashQuery(null);
              setPrPickerOpen(false);
              setTaskPickerOpen((open) => !open);
            }}
            className="inline-flex h-9 sm:h-8 shrink-0 whitespace-nowrap items-center gap-1 rounded-[7px] ps-2 pe-2.5 sm:ps-1.5 sm:pe-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <Tag className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>@ Task</span>
          </Button>
          <Button
            aria-label="Insert GitHub PR embed"
            onClick={() => {
              setSlashQuery(null);
              setTaskPickerOpen(false);
              if (quickPrs && quickPrs.length > 0) {
                setPrPickerOpen((open) => !open);
              } else {
                insertPr(DEFAULT_PR);
              }
            }}
            className={TOOLBAR_BTN}
          >
            <GitPullRequest className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-3 pt-1.5 border-t border-[var(--border-subtle)] sm:border-t-0 sm:pt-0 sm:ml-auto">
          <span className="mono-label tabular-nums">
            {wordCount} {wordCount === 1 ? "WORD" : "WORDS"} · {statusLabel}
          </span>
          <Button
            onClick={onSaveNow}
            disabled={saveStatus === "saving"}
            className="inline-flex h-9 sm:h-8 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-[8px] bg-[var(--btn-primary-bg)] ps-3 pe-3.5 text-xs font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] transition-colors cursor-pointer disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            Save worklog
          </Button>
        </div>
      </div>
    </div>
  );
}
