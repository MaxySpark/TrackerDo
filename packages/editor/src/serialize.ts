import type { JSONContent } from "@tiptap/core";

function renderInline(nodes: JSONContent[] | undefined): string {
  if (!nodes) return "";
  return nodes
    .map((node) => {
      if (node.type === "text") {
        let out = node.text ?? "";
        for (const mark of node.marks ?? []) {
          if (mark.type === "code") out = `\`${out}\``;
          else if (mark.type === "bold") out = `**${out}**`;
          else if (mark.type === "italic") out = `*${out}*`;
          else if (mark.type === "strike") out = `~~${out}~~`;
          else if (mark.type === "link" && mark.attrs?.href) {
            out = `[${out}](${String(mark.attrs.href)})`;
          }
        }
        return out;
      }
      if (node.type === "hardBreak") return "\n";
      if (node.type === "taskChip") {
        const provider = String(node.attrs?.provider ?? "task").toUpperCase();
        const externalId = String(node.attrs?.externalId ?? "");
        const title = String(node.attrs?.title ?? "");
        return `[${provider}:${externalId}] ${title}`.trim();
      }
      if (node.type === "mentionChip") {
        return `@${String(node.attrs?.handle ?? "team")}`;
      }
      return renderInline(node.content);
    })
    .join("");
}

function renderBlock(node: JSONContent, orderedIndex?: number): string {
  switch (node.type) {
    case "heading": {
      const level = Math.max(1, Math.min(6, Number(node.attrs?.level ?? 2)));
      return `${"#".repeat(level)} ${renderInline(node.content)}`;
    }
    case "paragraph":
      return renderInline(node.content);
    case "blockquote":
      return (node.content ?? []).map((child) => `> ${renderBlock(child)}`).join("\n");
    case "codeBlock": {
      const lang = String(node.attrs?.language ?? "");
      const body = renderInline(node.content);
      return `\`\`\`${lang}\n${body}\n\`\`\``;
    }
    case "bulletList":
      return (node.content ?? [])
        .map((item) => `- ${(item.content ?? []).map((c) => renderBlock(c)).join("\n  ")}`)
        .join("\n");
    case "orderedList":
      return (node.content ?? [])
        .map(
          (item, idx) =>
            `${idx + 1}. ${(item.content ?? []).map((c) => renderBlock(c)).join("\n   ")}`,
        )
        .join("\n");
    case "taskList":
      return (node.content ?? [])
        .map((item) => {
          const checked = item.attrs?.checked ? "x" : " ";
          const text = (item.content ?? []).map((c) => renderBlock(c)).join(" ");
          return `- [${checked}] ${text}`;
        })
        .join("\n");
    case "prEmbed": {
      const number = String(node.attrs?.number ?? "");
      const title = String(node.attrs?.title ?? "");
      const repo = String(node.attrs?.repo ?? "");
      const state = String(node.attrs?.state ?? "open");
      return `> PR #${number}: ${title} (${repo}) [${state}]`;
    }
    case "image": {
      const src = String(node.attrs?.src ?? "").trim();
      if (!src) return "";
      const alt = String(node.attrs?.alt ?? "image").trim() || "image";
      return `![${alt}](${src})`;
    }
    case "listItem":
    case "taskItem":
      return (node.content ?? []).map((c) => renderBlock(c, orderedIndex)).join("\n");
    default:
      return (node.content ?? []).map((c) => renderBlock(c)).join("\n");
  }
}

export function serializeDocToMarkdown(doc: JSONContent): string {
  return (doc.content ?? [])
    .map((block) => renderBlock(block))
    .filter((line) => line.length > 0)
    .join("\n\n");
}

export function parseInitialContent(contentJson: string, fallbackText: string): JSONContent {
  try {
    const parsed = JSON.parse(contentJson) as JSONContent;
    if (parsed && parsed.type === "doc" && Array.isArray(parsed.content)) {
      return parsed;
    }
  } catch {
    // Fall back to plain-text paragraphs for legacy entries saved before TipTap.
  }

  const lines = (fallbackText || "").split(/\r?\n/);
  const content: JSONContent[] = lines
    .filter((line, idx) => line.length > 0 || idx === 0)
    .map((line) =>
      line.length > 0
        ? { type: "paragraph", content: [{ type: "text", text: line }] }
        : { type: "paragraph" },
    );

  return {
    type: "doc",
    content: content.length > 0 ? content : [{ type: "paragraph" }],
  };
}
