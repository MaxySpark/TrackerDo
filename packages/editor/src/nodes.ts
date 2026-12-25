import { mergeAttributes, Node } from "@tiptap/core";

export interface TaskChipAttrs {
  provider: "jira" | "github" | "gtasks" | "mcp" | "devin" | "t3code" | "slack";
  externalId: string;
  title: string;
  status: string;
  url?: string;
  taskId?: string;
  searchText?: string;
}

export interface PrEmbedAttrs {
  repo: string;
  number: string;
  title: string;
  state: "open" | "merged" | "draft" | "closed";
  url?: string;
  additions?: number;
  deletions?: number;
  ciState?: "passing" | "failing" | "pending" | "unknown";
  reviewDecision?: "approved" | "changes_requested" | "review_required" | "none";
  headRef?: string;
  taskId?: string;
}

export interface MentionChipAttrs {
  handle: string;
  label: string;
}

export interface CommentImageAttrs {
  src: string;
  alt?: string;
  title?: string;
}

export const TaskChipNode = Node.create({
  name: "taskChip",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      provider: { default: "jira" },
      externalId: { default: "ENG-104" },
      title: { default: "Linked task" },
      status: { default: "In Progress" },
      url: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-task-chip]" }];
  },

  renderHTML({ HTMLAttributes }) {
    const provider = String(HTMLAttributes.provider ?? "jira");
    const externalId = String(HTMLAttributes.externalId ?? "");
    const title = String(HTMLAttributes.title ?? "");
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-task-chip": "true",
        "data-provider": provider,
      }),
      `${provider.toUpperCase()} · ${externalId}${title ? ` ${title}` : ""}`,
    ];
  },

  renderText({ node }) {
    const provider = String(node.attrs.provider ?? "task").toUpperCase();
    const externalId = String(node.attrs.externalId ?? "");
    const title = String(node.attrs.title ?? "");
    return `[${provider}:${externalId}] ${title}`.trim();
  },
});

export const PrEmbedNode = Node.create({
  name: "prEmbed",
  group: "block",
  atom: true,

  addAttributes() {
    return {
      repo: { default: "MaxySpark/TrackerDo" },
      number: { default: "142" },
      title: { default: "Implement feature" },
      state: { default: "open" },
      url: { default: "" },
      additions: { default: 0 },
      deletions: { default: 0 },
      ciState: { default: "unknown" },
      reviewDecision: { default: "none" },
      headRef: { default: "" },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-pr-embed]" }];
  },

  renderHTML({ HTMLAttributes }) {
    const repo = String(HTMLAttributes.repo ?? "");
    const number = String(HTMLAttributes.number ?? "");
    const title = String(HTMLAttributes.title ?? "");
    const state = String(HTMLAttributes.state ?? "open");
    const additions = Number(HTMLAttributes.additions ?? 0);
    const deletions = Number(HTMLAttributes.deletions ?? 0);
    const ciState = String(HTMLAttributes.ciState ?? "unknown");
    const diffText = additions > 0 || deletions > 0 ? ` · +${additions} -${deletions}` : "";
    const ciText =
      ciState === "passing"
        ? " · ✓ CI passing"
        : ciState === "failing"
          ? " · ✕ CI failing"
          : ciState === "pending"
            ? " · ○ CI pending"
            : "";
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-pr-embed": "true",
        "data-pr-state": state,
        contenteditable: "false",
      }),
      ["span", { class: "pr-meta" }, `PR #${number} · ${title} (${repo})${diffText}${ciText}`],
      ["span", { class: "pr-badge" }, state],
    ];
  },

  renderText({ node }) {
    const additions = Number(node.attrs.additions ?? 0);
    const deletions = Number(node.attrs.deletions ?? 0);
    const diff = additions > 0 || deletions > 0 ? ` (+${additions}/-${deletions})` : "";
    return `PR #${node.attrs.number} ${node.attrs.title} (${node.attrs.repo})${diff} [${node.attrs.state}]`;
  },
});

export const MentionChipNode = Node.create({
  name: "mentionChip",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      handle: { default: "team" },
      label: { default: "Team" },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-mention-chip]" }];
  },

  renderHTML({ HTMLAttributes }) {
    const handle = String(HTMLAttributes.handle ?? "team");
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-mention-chip": "true",
      }),
      `@${handle}`,
    ];
  },

  renderText({ node }) {
    return `@${node.attrs.handle}`;
  },
});

export const CommentImageNode = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      src: { default: "" },
      alt: { default: "" },
      title: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: "img[src]",
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          const src = el.getAttribute("src") ?? "";
          if (!src) return false;
          return {
            src,
            alt: el.getAttribute("alt") ?? "",
            title: el.getAttribute("title") ?? "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "img",
      mergeAttributes(HTMLAttributes, {
        class: "trackerdo-comment-img",
        loading: "lazy",
      }),
    ];
  },

  renderText({ node }) {
    const alt = String(node.attrs.alt ?? "image").trim() || "image";
    const src = String(node.attrs.src ?? "").trim();
    return src ? `![${alt}](${src})` : "";
  },
});
