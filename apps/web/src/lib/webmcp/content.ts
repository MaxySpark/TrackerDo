interface TipTapNode {
  type: string;
  attrs?: Record<string, unknown>;
  text?: string;
  content?: TipTapNode[];
}

export function markdownToTipTapJson(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const nodes: TipTapNode[] = [];
  let bulletItems: TipTapNode[] = [];

  const flushBullets = () => {
    if (bulletItems.length > 0) {
      nodes.push({ type: "bulletList", content: bulletItems });
      bulletItems = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushBullets();
      continue;
    }

    const headingMatch = /^(#{2,3})\s+(.+)$/.exec(line);
    if (headingMatch) {
      flushBullets();
      nodes.push({
        type: "heading",
        attrs: { level: headingMatch[1]?.length === 3 ? 3 : 2 },
        content: [{ type: "text", text: headingMatch[2] ?? "" }],
      });
      continue;
    }

    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      bulletItems.push({
        type: "listItem",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: bulletMatch[1] ?? "" }],
          },
        ],
      });
      continue;
    }

    flushBullets();
    nodes.push({
      type: "paragraph",
      content: [{ type: "text", text: line }],
    });
  }

  flushBullets();
  if (nodes.length === 0) {
    nodes.push({ type: "paragraph" });
  }
  return JSON.stringify({ type: "doc", content: nodes });
}

export function markdownToPlainText(markdown: string): string {
  return markdown
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^[-*•]\s+/, "")
        .trim(),
    )
    .filter(Boolean)
    .join("\n");
}
