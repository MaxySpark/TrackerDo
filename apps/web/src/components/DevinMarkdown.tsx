import { Check, Copy, ExternalLink, FileCode2, Image as ImageIcon, Workflow } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { detectMermaidDiagramLabel, isMermaidCodeBlock, MermaidDiagram } from "./MermaidDiagram.js";

/**
 * Strips raw ATTACHMENT:{...} JSON lines, ATTACHMENT:"..." lines, standalone ![alt](url)
 * images, and redundant **Name (TrackerDo):** prefixes from Devin bubble text.
 */
export function cleanDevinBubbleText(text: string, isUser: boolean): string {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (/^\s*\[TrackerDo Fetch Screenshots Request\]/i.test(normalized)) {
    return "Requested verification screenshots from T3 Code (30-day private R2).";
  }

  let out = normalized
    .replace(/\n*\[TrackerDo Screenshot Upload\][\s\S]*$/i, "")
    .replace(/\n*\[TrackerDo Fetch Screenshots Request\][\s\S]*$/i, "")
    .replace(/^\s*ATTACHMENT:\s*\{[^\n]+\}\s*$/gm, "")
    .replace(/^\s*ATTACHMENT:\s*"[^"]+"\s*$/gm, "")
    .replace(/\[OFFER_TEST_APP\][\s\S]*?\[\/OFFER_TEST_APP\]/g, "")
    .replace(/!\[[^\]]*\]\((?:https?:\/\/|\/api\/v1\/uploads\/)[^)\s]+\)/g, "");

  if (isUser) {
    out = out.replace(/^\*\*[^*\n]+\(TrackerDo\):\*\*\s*/i, "");
  }

  return out.replace(/\n{3,}/g, "\n\n").trim();
}

function parseXmlAttrs(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null = attrRe.exec(rawAttrs);
  while (match !== null) {
    const key = match[1]?.toLowerCase();
    const val = match[2] ?? match[3] ?? "";
    if (key) attrs[key] = val;
    match = attrRe.exec(rawAttrs);
  }
  return attrs;
}

function formatDevinRefLabel(
  tag: string,
  attrs: Record<string, string>,
): {
  label: string;
  tooltip: string;
  href?: string;
} {
  const filePath = attrs.file || attrs.path || "";
  const lines =
    attrs.lines ||
    attrs.line ||
    (attrs.start_line && attrs.end_line
      ? `${attrs.start_line}-${attrs.end_line}`
      : attrs.start_line || "");

  if (tag === "ref_file" || tag === "ref_snippet") {
    const baseName = filePath.split("/").pop() || filePath || tag;
    const label = lines ? `${baseName}:${lines}` : baseName;
    const tooltip = lines && filePath ? `${filePath} (lines ${lines})` : filePath || label;
    return { label, tooltip };
  }

  if (tag === "ref_url" || tag === "ref_pr") {
    const url = attrs.url || attrs.href || "";
    const safeHref = /^https?:\/\//i.test(url) ? url : undefined;
    const label = attrs.title || attrs.label || (attrs.number ? `PR #${attrs.number}` : url || tag);
    return { label, tooltip: url || label, href: safeHref };
  }

  const label = attrs.name || attrs.symbol || attrs.sha?.slice(0, 8) || filePath || tag;
  return { label, tooltip: attrs.sha || filePath || label };
}

const DEVIN_REF_TAG_RE =
  /<(ref_file|ref_snippet|ref_symbol|ref_commit|ref_pr|ref_url)\b([^>]*?)(?:\/>|>(?:[\s\S]*?)<\/\1>)/gi;

/**
 * Plain-text preview helper for single-line banners (strips Devin XML tags & markdown tokens).
 */
export function formatDevinPlainPreview(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/\n*\[TrackerDo Screenshot Upload\][\s\S]*$/i, "")
    .replace(
      /^\s*\[TrackerDo Fetch Screenshots Request\][\s\S]*$/i,
      "Requested verification screenshots",
    )
    .replace(/\n*\[TrackerDo Fetch Screenshots Request\][\s\S]*$/i, "")
    .replace(/^\s*ATTACHMENT:\s*\{[^\n]+\}\s*$/gm, "")
    .replace(/^\s*ATTACHMENT:\s*"[^"]+"\s*$/gm, "")
    .replace(/\[OFFER_TEST_APP\][\s\S]*?\[\/OFFER_TEST_APP\]/g, "")
    .replace(
      /(?:`{3,}|~{3,})\s*(?:mermaid|mmd)\b[^\n]*\n([\s\S]*?)(?:`{3,}|~{3,})/gi,
      (_m, body: string) => `[${detectMermaidDiagramLabel(body)} Diagram]`,
    )
    .replace(DEVIN_REF_TAG_RE, (_m, tag: string, rawAttrs: string) => {
      return formatDevinRefLabel(tag.toLowerCase(), parseXmlAttrs(rawAttrs)).label;
    })
    .replace(/!\[([^\]]*)\]\((?:<[^>\n]+>|[^)\s]+)\)/g, (_m, alt: string) =>
      alt.trim() ? `[Image: ${alt.trim()}]` : "",
    )
    .replace(/\[([^\]]+)\]\((?:<[^>\n]+>|[^)\s]+)\)/g, "$1")
    .replace(/[`*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isSafeHref(url: string): boolean {
  return /^(https?:|mailto:)/i.test(url.trim());
}

interface GithubPrContext {
  prUrl: string;
  owner: string;
  repo: string;
  prNumber: string;
}

function parseGithubPrUrl(raw: string | null | undefined): GithubPrContext | null {
  if (!raw) return null;
  const match = /https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)/i.exec(
    raw,
  );
  if (!match?.[1] || !match[2] || !match[3]) return null;
  return {
    prUrl: `https://github.com/${match[1]}/${match[2]}/pull/${match[3]}`,
    owner: match[1],
    repo: match[2],
    prNumber: match[3],
  };
}

interface ParsedLocalFile {
  relPath: string;
  fullPath: string;
  baseName: string;
  lineSuffix: string | null;
  isRepoRelative: boolean;
  isImage: boolean;
}

const KNOWN_REPO_ROOT_RE =
  /(?:^|\/)((?:apps|packages|src|docs|scripts|infra|prototype|tests?|lib|components|pages|api|web|server|client|public|config|migrations|\.github|\.agents)\/.+)$/i;

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i;

function isLikelyLocalFileHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return false;
  if (/^file:\/\//i.test(trimmed)) return true;
  if (/^[a-zA-Z]:[\\/]/.test(trimmed)) return true;
  // Reject any other URI scheme (javascript:, data:, mailto:, https:, ftp:, etc.)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  if (
    /^\/(?:Users|home|tmp|var|opt|root|workspace|workspaces|mnt|private|srv|app|etc|usr|Volumes|[a-zA-Z]:)\//i.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (KNOWN_REPO_ROOT_RE.test(trimmed)) return true;
  return false;
}

function parseLocalFileHref(rawHref: string, repoHint?: string | null): ParsedLocalFile | null {
  if (!isLikelyLocalFileHref(rawHref)) return null;
  let cleaned = rawHref.trim();

  // Extract #L10 or #L10-L20 fragment
  let lineSuffix: string | null = null;
  const hashIdx = cleaned.indexOf("#");
  if (hashIdx !== -1) {
    const hash = cleaned.slice(hashIdx + 1);
    cleaned = cleaned.slice(0, hashIdx);
    const lineMatch = /^L?(\d+)(?:-L?(\d+))?$/i.exec(hash);
    if (lineMatch?.[1]) {
      lineSuffix = lineMatch[2] ? `${lineMatch[1]}-${lineMatch[2]}` : lineMatch[1];
    }
  }

  // Strip query string if present
  const qIdx = cleaned.indexOf("?");
  if (qIdx !== -1) {
    cleaned = cleaned.slice(0, qIdx);
  }

  // Strip file:// / file://localhost prefix
  cleaned = cleaned.replace(/^file:\/\/(?:localhost)?/i, "");

  // Decode URI percent-encoding safely
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // Keep raw path if malformed encoding
  }

  // Normalize slashes and leading /C:/ on Windows file URLs
  cleaned = cleaned.replace(/\\/g, "/").replace(/^\/([a-zA-Z]:\/)/, "$1");

  // Extract trailing :42 or :42-50 or :42:10 line suffix (preserving Windows drive C:/)
  if (!lineSuffix) {
    const colonLineMatch = /:(\d+(?:-\d+)?)(?::\d+)?$/.exec(cleaned);
    if (colonLineMatch?.[1] && colonLineMatch.index > 2) {
      lineSuffix = colonLineMatch[1];
      cleaned = cleaned.slice(0, colonLineMatch.index);
    }
  }

  const fullPath = cleaned.replace(/\/+$/, "");
  if (!fullPath) return null;

  let relPath = fullPath;
  let isRepoRelative = false;

  // 1. T3 Code worktree path: .../.t3/worktrees/<repo>/<worktree-id>/<relPath>
  const t3Worktree = /\/\.t3\/worktrees\/[^/]+\/[^/]+\/(.+)$/i.exec(fullPath);
  if (t3Worktree?.[1]) {
    relPath = t3Worktree[1];
    isRepoRelative = true;
  }

  // 2. Generic git worktree path: .../.worktrees/<id>/<relPath>
  if (!isRepoRelative) {
    const genericWorktree = /\/\.?worktrees\/[^/]+\/(.+)$/i.exec(fullPath);
    if (genericWorktree?.[1]) {
      relPath = genericWorktree[1];
      isRepoRelative = true;
    }
  }

  // 3. Match repo name from PR context if available
  if (!isRepoRelative && repoHint) {
    const escapedRepo = repoHint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const repoRe = new RegExp(`/${escapedRepo}/(.+)$`, "i");
    const repoMatch = repoRe.exec(fullPath);
    if (repoMatch?.[1]) {
      relPath = repoMatch[1];
      isRepoRelative = true;
    }
  }

  // 4. Match well-known repo root segments
  if (!isRepoRelative) {
    const rootMatch = KNOWN_REPO_ROOT_RE.exec(fullPath);
    if (rootMatch?.[1]) {
      relPath = rootMatch[1];
      isRepoRelative = true;
    }
  }

  relPath = relPath.replace(/^\.\/+/, "");
  const segments = relPath.split("/").filter(Boolean);
  const baseName = segments[segments.length - 1] || relPath;
  if (!isRepoRelative && segments.length > 3) {
    relPath = segments.slice(-3).join("/");
  }

  return {
    relPath,
    fullPath,
    baseName,
    lineSuffix,
    isRepoRelative,
    isImage: IMAGE_EXT_RE.test(baseName),
  };
}

const sha256HexCache = new Map<string, string>();

async function computeSha256Hex(value: string): Promise<string | null> {
  const cached = sha256HexCache.get(value);
  if (cached) return cached;
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  try {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    sha256HexCache.set(value, hex);
    return hex;
  } catch {
    return null;
  }
}

function LocalFileChip({
  label,
  file,
  githubPr,
  isUserBubble,
  disableLinks,
  isInlineImage = false,
}: {
  label: string;
  file: ParsedLocalFile;
  githubPr: GithubPrContext | null;
  isUserBubble: boolean;
  disableLinks: boolean;
  isInlineImage?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [diffHash, setDiffHash] = useState<string | null>(() =>
    githubPr && file.isRepoRelative && !isInlineImage
      ? (sha256HexCache.get(file.relPath) ?? null)
      : null,
  );

  const canLinkToPr = Boolean(
    githubPr && file.isRepoRelative && !isInlineImage && !file.isImage && !disableLinks,
  );

  useEffect(() => {
    if (!canLinkToPr) return;
    const cached = sha256HexCache.get(file.relPath);
    if (cached) {
      setDiffHash(cached);
      return;
    }
    let active = true;
    void computeSha256Hex(file.relPath).then((hex) => {
      if (active && hex) setDiffHash(hex);
    });
    return () => {
      active = false;
    };
  }, [canLinkToPr, file.relPath]);

  // Avoid showing raw machine paths like /Users/name/... or C:\... as the visible chip label
  const trimmedLabel = label.trim();
  const labelIsRawLocalPath =
    !trimmedLabel ||
    /^file:\/\//i.test(trimmedLabel) ||
    /^\/(?:Users|home|tmp|var|opt|root|workspace|workspaces|mnt|private)\//i.test(trimmedLabel) ||
    /^[a-zA-Z]:[\\/]/.test(trimmedLabel);
  const baseLabel = labelIsRawLocalPath ? file.baseName : trimmedLabel;
  const displayLabel =
    file.lineSuffix && !baseLabel.includes(`:${file.lineSuffix}`) && !/#L\d+/i.test(baseLabel)
      ? `${baseLabel}:${file.lineSuffix}`
      : baseLabel;

  const copyTarget = file.lineSuffix ? `${file.relPath}:${file.lineSuffix}` : file.relPath;
  const pillClasses = `inline-flex max-w-full items-center gap-1 rounded-[5px] px-1.5 py-[1px] font-mono text-[11px] font-medium align-baseline transition [overflow-wrap:anywhere] ${
    isUserBubble
      ? "bg-white/18 text-white"
      : "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] border border-[var(--accent-brand)]/20"
  }`;

  if (canLinkToPr && githubPr) {
    const prFileHref = diffHash
      ? `${githubPr.prUrl}/files#diff-${diffHash}`
      : `${githubPr.prUrl}/files`;
    return (
      <a
        href={prFileHref}
        target="_blank"
        rel="noreferrer"
        title={`${copyTarget} — Open in PR #${githubPr.prNumber} on GitHub`}
        className={`${pillClasses} hover:underline`}
      >
        <FileCode2 className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
        <span>{displayLabel}</span>
        <ExternalLink className="h-2.5 w-2.5 shrink-0 opacity-75" aria-hidden="true" />
      </a>
    );
  }

  if (disableLinks) {
    return (
      <code title={copyTarget} className={pillClasses}>
        {isInlineImage || file.isImage ? (
          <ImageIcon className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
        ) : (
          <FileCode2 className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
        )}
        <span>{displayLabel}</span>
      </code>
    );
  }

  const handleCopy = () => {
    void navigator.clipboard?.writeText(copyTarget).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const tooltip =
    isInlineImage || file.isImage
      ? `${copyTarget} — Local image on agent machine (open in T3 Code to view; click to copy path)`
      : `${copyTarget} — Click to copy relative path`;

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={tooltip}
      className={`${pillClasses} cursor-pointer ${
        isUserBubble ? "hover:bg-white/25" : "hover:border-[var(--accent-brand)]/45"
      }`}
    >
      {copied ? (
        <Check className="h-3 w-3 shrink-0 text-emerald-500" aria-hidden="true" />
      ) : isInlineImage || file.isImage ? (
        <ImageIcon className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
      ) : (
        <FileCode2 className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
      )}
      <span>{copied ? "Copied path" : displayLabel}</span>
    </button>
  );
}

/**
 * Splits a Markdown table row into cell strings while respecting inline backticks and escaped `\|`.
 */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = "";
  let inCode = false;
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 2;
      continue;
    }
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      i += 1;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  cells.push(current.trim());
  return cells;
}

type ColumnAlign = "left" | "center" | "right";

function parseTableSeparator(line: string): ColumnAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return null;
  if (!trimmed.includes("|") && !/^:?-{3,}:?$/.test(trimmed)) return null;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  const alignments: ColumnAlign[] = [];
  for (const cell of cells) {
    const c = cell.trim();
    if (!/^:?-{3,}:?$/.test(c)) return null;
    if (c.startsWith(":") && c.endsWith(":")) {
      alignments.push("center");
    } else if (c.endsWith(":")) {
      alignments.push("right");
    } else {
      alignments.push("left");
    }
  }
  return alignments;
}

function isTableStart(lines: string[], idx: number): boolean {
  const header = lines[idx];
  const sep = lines[idx + 1];
  if (!header || !sep) return false;
  if (!header.includes("|")) return false;
  const aligns = parseTableSeparator(sep);
  if (!aligns) return false;
  const headerCells = splitTableRow(header);
  return headerCells.length >= 2 || (headerCells.length === 1 && header.trim().startsWith("|"));
}

function isHorizontalRule(line: string): boolean {
  return /^\s{0,3}(?:([-*_])\s*){3,}$/.test(line);
}

function isHeadingLine(line: string): boolean {
  return /^\s{0,3}#{1,6}\s+/.test(line);
}

function isFenceLine(line: string): boolean {
  return /^\s{0,3}(`{3,}|~{3,})/.test(line);
}

function isBlockquoteLine(line: string): boolean {
  return /^\s{0,3}>/.test(line);
}

interface ListMatch {
  indent: number;
  ordered: boolean;
  startNumber: number;
  content: string;
  checked: boolean | null;
}

function matchListItem(line: string): ListMatch | null {
  const unordered = /^(\s*)([-*+])\s+(.*)$/.exec(line);
  if (unordered) {
    const rawContent = unordered[3] ?? "";
    const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(rawContent);
    return {
      indent: (unordered[1] ?? "").replace(/\t/g, "  ").length,
      ordered: false,
      startNumber: 1,
      content: taskMatch ? (taskMatch[2] ?? "") : rawContent,
      checked: taskMatch ? taskMatch[1]?.toLowerCase() === "x" : null,
    };
  }
  const ordered = /^(\s*)(\d{1,4})[.)]\s+(.*)$/.exec(line);
  if (ordered) {
    return {
      indent: (ordered[1] ?? "").replace(/\t/g, "  ").length,
      ordered: true,
      startNumber: Number.parseInt(ordered[2] ?? "1", 10) || 1,
      content: ordered[3] ?? "",
      checked: null,
    };
  }
  return null;
}

function isBlockBoundary(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (line === undefined) return true;
  if (!line.trim()) return true;
  if (isFenceLine(line)) return true;
  if (isHeadingLine(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (isBlockquoteLine(line)) return true;
  if (isTableStart(lines, idx)) return true;
  if (matchListItem(line) !== null) return true;
  return false;
}

function CodeBlock({
  code,
  language,
  isUserBubble,
}: {
  code: string;
  language: string;
  isUserBubble: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div
      className={`my-2 overflow-hidden rounded-[9px] border ${
        isUserBubble
          ? "border-white/20 bg-black/25 text-white"
          : "border-[var(--border-default)] bg-[var(--surface-subtle)] text-[var(--text-primary)]"
      }`}
    >
      <div
        className={`flex items-center justify-between gap-2 border-b px-2.5 py-1 text-[11px] font-mono ${
          isUserBubble
            ? "border-white/15 bg-black/15 text-white/75"
            : "border-[var(--border-subtle)] bg-[var(--surface-card)]/70 text-[var(--text-muted)]"
        }`}
      >
        <span className="uppercase tracking-wider">{language || "code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-sans font-medium transition cursor-pointer ${
            isUserBubble
              ? "hover:bg-white/15 text-white/85"
              : "hover:bg-[var(--surface-muted)] text-[var(--text-secondary)]"
          }`}
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" aria-hidden="true" />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-2.5 font-mono text-[11.5px] leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

interface RenderOptions {
  isUserBubble: boolean;
  compact: boolean;
  disableLinks: boolean;
  githubPr?: GithubPrContext | null;
}

function formatShortUrlLabel(rawUrl: string): string {
  const ghPr = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(rawUrl);
  if (ghPr?.[2] && ghPr[3]) return `${ghPr[2]}#${ghPr[3]}`;

  const ghIssue = /github\.com\/([^/\s]+)\/([^/\s]+)\/issues\/(\d+)/i.exec(rawUrl);
  if (ghIssue?.[2] && ghIssue[3]) return `${ghIssue[2]}#${ghIssue[3]}`;

  const ghRun = /github\.com\/([^/\s]+)\/([^/\s]+)\/actions\/runs\/(\d+)/i.exec(rawUrl);
  if (ghRun?.[3]) return `Run #${ghRun[3]}`;

  const ghCommit = /github\.com\/([^/\s]+)\/([^/\s]+)\/commit\/([0-9a-f]{7,40})/i.exec(rawUrl);
  if (ghCommit?.[2] && ghCommit[3]) return `${ghCommit[2]}@${ghCommit[3].slice(0, 7)}`;

  if (/app\.devin\.ai\/sessions\//i.test(rawUrl)) {
    return "Devin session";
  }

  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname.replace(/\/+$/, "");
    if (!path || path === "/") return host;
    const compactPath = path.length > 26 ? `${path.slice(0, 25)}…` : path;
    return `${host}${compactPath}`;
  } catch {
    return rawUrl.length > 36 ? `${rawUrl.slice(0, 35)}…` : rawUrl;
  }
}

/**
 * Recursive inline renderer supporting:
 * - inline code (`...`)
 * - Devin <ref_file .../>, <ref_snippet .../>, <ref_pr .../>, <ref_url .../>, etc.
 * - Markdown links [label](url) with nested inline formatting
 * - **bold**, ~~strikethrough~~, *italic*
 * - bare https:// URLs with clean trailing punctuation trimming
 */
function renderInline(text: string, opts: RenderOptions, keyPrefix: string): ReactNode[] {
  const { isUserBubble, compact, disableLinks } = opts;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let tokenIdx = 0;

  const pushText = (str: string) => {
    if (!str) return;
    nodes.push(<Fragment key={`${keyPrefix}-tx-${tokenIdx++}`}>{str}</Fragment>);
  };

  while (cursor < text.length) {
    const rest = text.slice(cursor);

    // 1. Inline code: `...` or ``...``
    if (rest.startsWith("`")) {
      const tickMatch = /^(`+)/.exec(rest);
      const ticks = tickMatch?.[1] ?? "`";
      const closeIdx = rest.indexOf(ticks, ticks.length);
      if (closeIdx !== -1) {
        const inner = rest.slice(ticks.length, closeIdx);
        nodes.push(
          <code
            key={`${keyPrefix}-cd-${tokenIdx++}`}
            className={`${compact ? "rounded-[4px] px-1 py-[0.5px] text-[11px]" : "rounded-[5px] px-1.5 py-[1px] text-[11.5px]"} font-mono [overflow-wrap:anywhere] ${
              isUserBubble
                ? "bg-white/18 text-white"
                : "bg-[var(--surface-muted)] text-[var(--text-primary)]"
            }`}
          >
            {inner}
          </code>,
        );
        cursor += closeIdx + ticks.length;
        continue;
      }
    }

    // 2. Devin XML reference tags: <ref_file .../>, <ref_snippet .../>, etc.
    if (rest.startsWith("<ref_")) {
      const refMatch =
        /^<(ref_file|ref_snippet|ref_symbol|ref_commit|ref_pr|ref_url)\b([^>]*?)(?:\/>|>(?:[\s\S]*?)<\/\1>)/i.exec(
          rest,
        );
      if (refMatch) {
        const tag = (refMatch[1] ?? "ref_file").toLowerCase();
        const attrs = parseXmlAttrs(refMatch[2] ?? "");
        const info = formatDevinRefLabel(tag, attrs);
        const pillClasses = `inline-flex max-w-full items-center gap-1 rounded-[5px] px-1.5 py-[1px] font-mono text-[11px] font-medium align-baseline [overflow-wrap:anywhere] ${
          isUserBubble
            ? "bg-white/18 text-white"
            : "bg-[var(--accent-brand-soft)] text-[var(--accent-brand-text)] border border-[var(--accent-brand)]/20"
        }`;
        if (info.href && !disableLinks) {
          nodes.push(
            <a
              key={`${keyPrefix}-ref-${tokenIdx++}`}
              href={info.href}
              target="_blank"
              rel="noreferrer"
              title={info.tooltip}
              className={`${pillClasses} hover:underline`}
            >
              <span>{info.label}</span>
              <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
            </a>,
          );
        } else {
          nodes.push(
            <code
              key={`${keyPrefix}-ref-${tokenIdx++}`}
              title={info.tooltip}
              className={pillClasses}
            >
              <FileCode2 className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
              <span>{info.label}</span>
            </code>,
          );
        }
        cursor += refMatch[0].length;
        continue;
      }
    }

    // 2.5. Inline local image markdown: ![alt](/abs/path.png) or ![alt](file:///...)
    if (rest.startsWith("![")) {
      const imgMatch =
        /^!\[((?:[^\]\\]|\\.)*)\]\((?:<([^>\n]+)>|([^)\s]+(?:\([^)\s]*\)[^)\s]*)*))\)/.exec(rest);
      const rawImgHref = (imgMatch?.[2] ?? imgMatch?.[3] ?? "").trim();
      if (imgMatch && rawImgHref) {
        const parsedLocal = parseLocalFileHref(rawImgHref, opts.githubPr?.repo);
        if (parsedLocal) {
          const k = `${keyPrefix}-limg-${tokenIdx++}`;
          nodes.push(
            <LocalFileChip
              key={k}
              label={imgMatch[1] || parsedLocal.baseName}
              file={parsedLocal}
              githubPr={opts.githubPr ?? null}
              isUserBubble={isUserBubble}
              disableLinks={disableLinks}
              isInlineImage
            />,
          );
          cursor += imgMatch[0].length;
          continue;
        }
      }
    }

    // 3. Markdown link: [label](url) (supports balanced parens and <...> wrapped URLs)
    if (rest.startsWith("[")) {
      const linkMatch =
        /^\[((?:[^\]\\]|\\.|\[[^\]]*\])+)\]\((?:<([^>\n]+)>|([^)\s]+(?:\([^)\s]*\)[^)\s]*)*))\)/.exec(
          rest,
        );
      const rawHref = (linkMatch?.[2] ?? linkMatch?.[3] ?? "").trim();
      if (linkMatch?.[1] && rawHref && isSafeHref(rawHref)) {
        const label = linkMatch[1];
        const href = rawHref;
        const k = `${keyPrefix}-ln-${tokenIdx++}`;
        if (disableLinks) {
          nodes.push(
            <span
              key={k}
              className="font-medium text-[var(--accent-brand-text)] [overflow-wrap:anywhere]"
            >
              {renderInline(label, opts, k)}
            </span>,
          );
        } else {
          nodes.push(
            <a
              key={k}
              href={href}
              target="_blank"
              rel="noreferrer"
              className={`font-semibold underline underline-offset-2 [overflow-wrap:anywhere] ${
                isUserBubble
                  ? "text-white hover:text-white/85"
                  : "text-[var(--accent-brand-text)] hover:opacity-80"
              }`}
            >
              {renderInline(label, opts, k)}
            </a>,
          );
        }
        cursor += linkMatch[0].length;
        continue;
      }

      // 3b. Local machine file link: [AgentsPage.tsx](file:///Users/.../AgentsPage.tsx) or (/abs/path)
      if (linkMatch?.[1] && rawHref) {
        const parsedLocal = parseLocalFileHref(rawHref, opts.githubPr?.repo);
        if (parsedLocal) {
          const k = `${keyPrefix}-lf-${tokenIdx++}`;
          nodes.push(
            <LocalFileChip
              key={k}
              label={linkMatch[1]}
              file={parsedLocal}
              githubPr={opts.githubPr ?? null}
              isUserBubble={isUserBubble}
              disableLinks={disableLinks}
            />,
          );
          cursor += linkMatch[0].length;
          continue;
        }
      }

      // Gracefully format truncated markdown links at the end of sliced previews: [label](https://... or file://...
      if (disableLinks) {
        const truncatedLink =
          /^\[((?:[^\]\\]|\\.)+)\]\((?:https?:\/\/|file:\/\/|\/(?:Users|home|tmp|var)\/)[^\s)]*$/i.exec(
            rest,
          );
        if (truncatedLink?.[1]) {
          const k = `${keyPrefix}-tln-${tokenIdx++}`;
          nodes.push(
            <span
              key={k}
              className="font-medium text-[var(--accent-brand-text)] [overflow-wrap:anywhere]"
            >
              {renderInline(truncatedLink[1], opts, k)}
            </span>,
          );
          cursor += truncatedLink[0].length;
          continue;
        }
      }
    }

    // 4. Bold: **...**
    if (rest.startsWith("**")) {
      const boldMatch = /^\*\*([\s\S]+?)\*\*/.exec(rest);
      if (boldMatch?.[1]) {
        const k = `${keyPrefix}-b-${tokenIdx++}`;
        nodes.push(
          <strong
            key={k}
            className={`font-semibold ${compact && !isUserBubble ? "text-[var(--text-primary)]" : "text-inherit"}`}
          >
            {renderInline(boldMatch[1], opts, k)}
          </strong>,
        );
        cursor += boldMatch[0].length;
        continue;
      }
    }

    // 5. Strikethrough: ~~...~~
    if (rest.startsWith("~~")) {
      const delMatch = /^~~([\s\S]+?)~~/.exec(rest);
      if (delMatch?.[1]) {
        const k = `${keyPrefix}-s-${tokenIdx++}`;
        nodes.push(
          <del key={k} className="opacity-75">
            {renderInline(delMatch[1], opts, k)}
          </del>,
        );
        cursor += delMatch[0].length;
        continue;
      }
    }

    // 6. Italic: *...* (must not start with space or double asterisk)
    if (rest.startsWith("*") && !rest.startsWith("**") && !/^\*\s/.test(rest)) {
      const italicMatch = /^\*([^\s*](?:[^*]*[^\s*])?)\*/.exec(rest);
      if (italicMatch?.[1]) {
        const k = `${keyPrefix}-i-${tokenIdx++}`;
        nodes.push(
          <em key={k} className="italic">
            {renderInline(italicMatch[1], opts, k)}
          </em>,
        );
        cursor += italicMatch[0].length;
        continue;
      }
    }

    // 7. Bare URL: https://... or http://...
    if (rest.startsWith("http://") || rest.startsWith("https://")) {
      const urlMatch = /^https?:\/\/[^\s<>]+/i.exec(rest);
      if (urlMatch?.[0]) {
        let rawUrl = urlMatch[0];
        // Trim trailing punctuation that usually belongs to surrounding prose
        while (/[.,;:!?]$/.test(rawUrl)) {
          rawUrl = rawUrl.slice(0, -1);
        }
        while (rawUrl.endsWith(")")) {
          const opens = (rawUrl.match(/\(/g) ?? []).length;
          const closes = (rawUrl.match(/\)/g) ?? []).length;
          if (closes > opens) {
            rawUrl = rawUrl.slice(0, -1);
          } else {
            break;
          }
        }
        if (disableLinks) {
          nodes.push(
            <span
              key={`${keyPrefix}-u-${tokenIdx++}`}
              className="inline-flex items-center rounded-[4px] bg-[var(--surface-muted)] px-1.5 py-[0.5px] font-mono text-[11px] font-medium text-[var(--accent-brand-text)] [overflow-wrap:anywhere]"
            >
              {formatShortUrlLabel(rawUrl)}
            </span>,
          );
        } else {
          nodes.push(
            <a
              key={`${keyPrefix}-u-${tokenIdx++}`}
              href={rawUrl}
              target="_blank"
              rel="noreferrer"
              className={`underline underline-offset-2 [overflow-wrap:anywhere] ${
                isUserBubble
                  ? "text-white/95 hover:text-white"
                  : "text-[var(--accent-blue)] hover:opacity-80"
              }`}
            >
              {rawUrl}
            </a>,
          );
        }
        cursor += rawUrl.length;
        continue;
      }
    }

    // Advance cleanly to the next potential syntax trigger character
    const nextSpecial = rest.slice(1).search(/[`<[*~!]|https?:\/\//);
    if (nextSpecial === -1) {
      pushText(rest);
      break;
    }
    pushText(rest.slice(0, nextSpecial + 1));
    cursor += nextSpecial + 1;
  }

  return nodes;
}

function renderBlocks(text: string, opts: RenderOptions, keyPrefix: string): ReactNode[] {
  const { isUserBubble, compact } = opts;
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";

    // Blank lines
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 1. Fenced code block
    const fenceOpen = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceOpen) {
      const fenceChar = fenceOpen[1]?.[0] ?? "`";
      const fenceLen = fenceOpen[1]?.length ?? 3;
      const lang = (fenceOpen[2] ?? "").trim().split(/\s+/)[0] ?? "";
      const codeLines: string[] = [];
      i += 1;
      const closeRe = new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i] ?? "")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      const codeText = codeLines.join("\n");
      if (isMermaidCodeBlock(lang, codeText)) {
        if (compact) {
          blocks.push(
            <div
              key={`${keyPrefix}-mmd-${blockIdx++}`}
              className="my-1 inline-flex items-center gap-1.5 rounded-[6px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2 py-1 font-mono text-[11px] font-medium text-[var(--text-secondary)]"
            >
              <Workflow
                className="h-3 w-3 shrink-0 text-[var(--accent-brand)]"
                strokeWidth={1.85}
                absoluteStrokeWidth
                aria-hidden="true"
              />
              <span>{detectMermaidDiagramLabel(codeText)} Diagram</span>
            </div>,
          );
        } else {
          blocks.push(
            <MermaidDiagram
              key={`${keyPrefix}-mmd-${blockIdx++}`}
              code={codeText}
              isUserBubble={isUserBubble}
            />,
          );
        }
        continue;
      }
      blocks.push(
        compact ? (
          <pre
            key={`${keyPrefix}-cb-${blockIdx++}`}
            className="my-1.5 overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--surface-subtle)] px-2.5 py-1.5 font-mono text-[11px] leading-snug text-[var(--text-primary)] whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            <code>{codeText}</code>
          </pre>
        ) : (
          <CodeBlock
            key={`${keyPrefix}-cb-${blockIdx++}`}
            code={codeText}
            language={lang}
            isUserBubble={isUserBubble}
          />
        ),
      );
      continue;
    }

    // 2. GFM Table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i] ?? "");
      const alignments = parseTableSeparator(lines[i + 1] ?? "") ?? [];
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i] ?? "";
        if (!rowLine.trim() || !rowLine.includes("|")) break;
        if (isFenceLine(rowLine) || isHeadingLine(rowLine)) break;
        rows.push(splitTableRow(rowLine));
        i += 1;
      }

      const colCount = Math.max(headers.length, alignments.length, ...rows.map((r) => r.length));
      const tKey = `${keyPrefix}-tbl-${blockIdx++}`;
      const colIds = Array.from({ length: colCount }, (_, colPos) => ({
        colPos,
        id: `${tKey}-c-${colPos}-${(headers[colPos] ?? "").slice(0, 12)}`,
      }));
      const keyedRows = rows.map((row, rowPos) => ({
        id: `${tKey}-r-${rowPos}-${(row[0] ?? "").slice(0, 16)}`,
        cells: row,
      }));

      blocks.push(
        <div
          key={tKey}
          className={`${compact ? "my-1.5 rounded-[7px]" : "my-2.5 rounded-[9px]"} max-w-full overflow-x-auto overscroll-x-contain border ${
            isUserBubble
              ? "border-white/20 bg-black/20"
              : "border-[var(--border-default)] bg-[var(--surface-canvas)]/55"
          }`}
        >
          <table
            className={`w-full border-collapse text-left ${compact ? "text-[11px] leading-[1.4]" : "text-[12px] leading-[1.45]"}`}
          >
            <thead>
              <tr
                className={`border-b ${
                  isUserBubble
                    ? "border-white/20 bg-white/10"
                    : "border-[var(--border-default)] bg-[var(--surface-subtle)]"
                }`}
              >
                {colIds.map((col) => {
                  const align = alignments[col.colPos] ?? "left";
                  const alignClass =
                    align === "center"
                      ? "text-center"
                      : align === "right"
                        ? "text-right"
                        : "text-left";
                  return (
                    <th
                      key={col.id}
                      className={`${compact ? "px-2 py-1" : "px-2.5 py-2"} font-semibold whitespace-nowrap ${alignClass} ${
                        isUserBubble ? "text-white" : "text-[var(--text-primary)]"
                      }`}
                    >
                      {renderInline(headers[col.colPos] ?? "", opts, `${col.id}-h`)}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody
              className={`divide-y ${
                isUserBubble ? "divide-white/15" : "divide-[var(--border-subtle)]"
              }`}
            >
              {keyedRows.map((rowEntry) => (
                <tr
                  key={rowEntry.id}
                  className={
                    isUserBubble ? "hover:bg-white/5" : "hover:bg-[var(--surface-subtle)]/60"
                  }
                >
                  {colIds.map((col) => {
                    const align = alignments[col.colPos] ?? "left";
                    const alignClass =
                      align === "center"
                        ? "text-center"
                        : align === "right"
                          ? "text-right"
                          : "text-left";
                    const rawCell = rowEntry.cells[col.colPos] ?? "";
                    const widthClass = compact
                      ? ""
                      : rawCell.length > 50
                        ? "min-w-[200px] max-w-[340px]"
                        : rawCell.length > 22
                          ? "min-w-[130px] max-w-[280px]"
                          : "min-w-[68px] whitespace-nowrap";
                    return (
                      <td
                        key={`${rowEntry.id}-${col.id}`}
                        className={`${compact ? "px-2 py-1" : "px-2.5 py-2"} align-top ${widthClass} [overflow-wrap:anywhere] ${alignClass} ${
                          isUserBubble ? "text-white/95" : "text-[var(--text-body)]"
                        }`}
                      >
                        {renderInline(rawCell, opts, `${rowEntry.id}-${col.id}-in`)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // 3. Heading
    const headingMatch = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = headingMatch[1].length;
      const content = headingMatch[2];
      const hKey = `${keyPrefix}-h-${blockIdx++}`;
      const sizeClass = compact
        ? "text-[12px] font-semibold mt-1.5 first:mt-0 mb-0.5"
        : level === 1
          ? "text-[15px] font-bold mt-3 first:mt-0 mb-1.5"
          : level === 2
            ? "text-[14px] font-bold mt-2.5 first:mt-0 mb-1"
            : "text-[13px] font-semibold mt-2 first:mt-0 mb-1";
      const headingClass = `${sizeClass} tracking-[-0.015em] ${
        isUserBubble ? "text-white" : "text-[var(--text-primary)]"
      }`;
      const headingChildren = renderInline(content, opts, hKey);
      blocks.push(
        level === 1 ? (
          <h3 key={hKey} className={headingClass}>
            {headingChildren}
          </h3>
        ) : level === 2 ? (
          <h4 key={hKey} className={headingClass}>
            {headingChildren}
          </h4>
        ) : level === 3 ? (
          <h5 key={hKey} className={headingClass}>
            {headingChildren}
          </h5>
        ) : (
          <h6 key={hKey} className={headingClass}>
            {headingChildren}
          </h6>
        ),
      );
      i += 1;
      continue;
    }

    // 4. Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push(
        <hr
          key={`${keyPrefix}-hr-${blockIdx++}`}
          className={`${compact ? "my-1.5" : "my-2.5"} border-0 border-t ${
            isUserBubble ? "border-white/25" : "border-[var(--border-default)]"
          }`}
        />,
      );
      i += 1;
      continue;
    }

    // 5. Blockquote
    if (isBlockquoteLine(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && isBlockquoteLine(lines[i] ?? "")) {
        quoteLines.push((lines[i] ?? "").replace(/^\s{0,3}>\s?/, ""));
        i += 1;
      }
      const qKey = `${keyPrefix}-bq-${blockIdx++}`;
      blocks.push(
        <blockquote
          key={qKey}
          className={`${compact ? "my-1 pl-2.5 text-[11.5px]" : "my-2 pl-3 text-[12.5px]"} border-l-2 ${
            isUserBubble
              ? "border-white/45 text-white/90"
              : "border-[var(--accent-brand)]/55 text-[var(--text-secondary)]"
          }`}
        >
          {renderBlocks(quoteLines.join("\n"), opts, qKey)}
        </blockquote>,
      );
      continue;
    }

    // 6. Lists (ordered or unordered, supporting multi-line continuation & nested indent)
    const firstList = matchListItem(line);
    if (firstList) {
      const baseOrdered = firstList.ordered;
      const baseIndent = firstList.indent;
      const startNum = firstList.startNumber;
      const items: Array<{ lines: string[]; checked: boolean | null; nested: string[] }> = [];

      while (i < lines.length) {
        const cur = lines[i] ?? "";
        if (!cur.trim()) {
          // Check if next non-empty line continues the same list
          const next = lines[i + 1];
          const nextItem = next ? matchListItem(next) : null;
          if (nextItem && nextItem.ordered === baseOrdered && nextItem.indent <= baseIndent + 1) {
            i += 1;
            continue;
          }
          break;
        }

        const matched = matchListItem(cur);
        if (matched && matched.indent <= baseIndent + 1 && matched.ordered === baseOrdered) {
          items.push({ lines: [matched.content], checked: matched.checked, nested: [] });
          i += 1;
          continue;
        }

        const lastItem = items[items.length - 1];
        if (lastItem && matched && matched.indent > baseIndent + 1) {
          // Nested sub-list line
          lastItem.nested.push(cur.slice(Math.min(baseIndent + 2, cur.length)));
          i += 1;
          continue;
        }

        if (
          lastItem &&
          !isFenceLine(cur) &&
          !isHeadingLine(cur) &&
          !isHorizontalRule(cur) &&
          !isTableStart(lines, i) &&
          !matched
        ) {
          // Continuation line of current bullet
          if (lastItem.nested.length > 0) {
            lastItem.nested.push(cur.trimStart());
          } else {
            lastItem.lines.push(cur.trim());
          }
          i += 1;
          continue;
        }

        break;
      }

      const lKey = `${keyPrefix}-ls-${blockIdx++}`;
      const listClasses = baseOrdered
        ? compact
          ? "my-1 list-decimal pl-4 space-y-1 marker:font-mono marker:text-[11px] marker:opacity-75"
          : "my-1.5 list-decimal pl-5 space-y-1.5 marker:font-mono marker:text-[11px] marker:opacity-75"
        : compact
          ? "my-1 list-disc pl-4 space-y-1 marker:opacity-65"
          : "my-1.5 list-disc pl-4 space-y-1.5 marker:opacity-70";

      const listBody = items.map((item, itemIdx) => {
        const itemKey = `${lKey}-it-${itemIdx}`;
        const hasCheckbox = item.checked !== null;
        return (
          <li
            key={itemKey}
            className={`${hasCheckbox ? "list-none -ml-4 flex items-start gap-2" : ""} [overflow-wrap:anywhere]`}
          >
            {hasCheckbox && (
              <span
                aria-hidden="true"
                className={`mt-1 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border text-[11px] font-bold ${
                  item.checked
                    ? isUserBubble
                      ? "border-white/50 bg-white/25 text-white"
                      : "border-emerald-500/50 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                    : isUserBubble
                      ? "border-white/40"
                      : "border-[var(--border-strong)]"
                }`}
              >
                {item.checked ? "✓" : ""}
              </span>
            )}
            <div className="min-w-0 flex-1">
              {item.lines
                .map((ln, pos) => ({ id: `${itemKey}-ln-${pos}-${ln.slice(0, 12)}`, ln, pos }))
                .map((entry) => (
                  <Fragment key={entry.id}>
                    {entry.pos > 0 && " "}
                    {renderInline(entry.ln, opts, `${entry.id}-in`)}
                  </Fragment>
                ))}
              {item.nested.length > 0 && (
                <div className="mt-1">
                  {renderBlocks(item.nested.join("\n"), opts, `${itemKey}-nest`)}
                </div>
              )}
            </div>
          </li>
        );
      });

      blocks.push(
        baseOrdered ? (
          <ol key={lKey} start={startNum} className={listClasses}>
            {listBody}
          </ol>
        ) : (
          <ul key={lKey} className={listClasses}>
            {listBody}
          </ul>
        ),
      );
      continue;
    }

    // 7. Paragraph
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      paraLines.push(lines[i] ?? "");
      i += 1;
    }
    const pKey = `${keyPrefix}-p-${blockIdx++}`;
    const keyedParaLines = paraLines.map((pl, pos) => ({
      id: `${pKey}-l-${pos}-${pl.slice(0, 12)}`,
      pl,
      pos,
    }));
    blocks.push(
      <p
        key={pKey}
        className={`${compact ? "my-1 leading-[1.55]" : "my-1.5 leading-relaxed"} first:mt-0 last:mb-0 [overflow-wrap:anywhere]`}
      >
        {keyedParaLines.map((entry) => (
          <Fragment key={entry.id}>
            {entry.pos > 0 && <br />}
            {renderInline(entry.pl, opts, `${entry.id}-in`)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return blocks;
}

export function DevinMarkdown({
  content,
  isUserBubble = false,
  githubPrUrl = null,
}: {
  content: string;
  isUserBubble?: boolean;
  githubPrUrl?: string | null;
}) {
  const githubPr = parseGithubPrUrl(githubPrUrl) ?? parseGithubPrUrl(content);
  return (
    <div className="min-w-0 max-w-full space-y-1 text-[13px] leading-relaxed">
      {renderBlocks(content, { isUserBubble, compact: false, disableLinks: false, githubPr }, "dm")}
    </div>
  );
}

/**
 * Normalizes mixed Markdown + Slack mrkdwn (e.g. `• ` bullets, `<url|label>` links,
 * Slack `*bold*` headings/labels, and `• [Tag] Label — https://...` work-link lines)
 * into clean GFM Markdown so `DevinMarkdown` renders a rich formatted view with zero raw `**`/`#` artifacts.
 */
function normalizeRichPreviewMarkdown(raw: string): string {
  const fencedBlocks: string[] = [];
  const withPlaceholders = raw
    .replace(/\r\n?/g, "\n")
    .replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (match) => {
      const idx = fencedBlocks.length;
      fencedBlocks.push(match);
      return `\n@@TRACKERDO_FENCE_${idx}@@\n`;
    });

  const normalized = withPlaceholders
    .replace(/<(https?:\/\/[^|>\s]+)\|([^>]+)>/g, (_m, url: string, label: string) => {
      const safeLabel = label
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&#124;/g, "|")
        .trim();
      return `[${safeLabel || url}](${url})`;
    })
    .replace(/<(https?:\/\/[^>\s]+)>/g, (_m, url: string) => `[${url}](${url})`)
    .replace(/^\s*•\s+/gm, "- ")
    .replace(
      /^(\s*-\s+)(\[[^\]]+\])\s+([^[\n]+?)\s+[—–-]\s+(https?:\/\/[^\s<>]+)\s*$/gm,
      (_m, bullet: string, tag: string, label: string, url: string) =>
        `${bullet}**${tag}** [${label.trim()}](${url})`,
    )
    .replace(
      /^(\s*-\s+)([^[\n]+?)\s+[—–-]\s+(https?:\/\/[^\s<>]+)\s*$/gm,
      (_m, bullet: string, label: string, url: string) => `${bullet}[${label.trim()}](${url})`,
    )
    .replace(/^\*([^*\n]+):\*\s*/gm, "**$1:** ")
    .replace(/^\*([^*\n]+)\*$/gm, "### $1")
    .replace(/^Work Links:\s*$/gm, "### Work Links")
    .replace(/^\s*Daily Standup\s*\(([^)]+)\)\s*$/gm, "### Daily Standup ($1)");

  return normalized
    .replace(/\n?@@TRACKERDO_FENCE_(\d+)@@\n?/g, (_m, idxStr: string) => {
      const block = fencedBlocks[Number.parseInt(idxStr, 10)];
      return block ?? "";
    })
    .trim();
}

/**
 * Rich formatted preview for AI standup drafts and Slack message previews.
 * Renders headings, bold labels, lists, and clickable links without raw `**` or `#` markup.
 */
export function RichMessageMarkdown({
  content,
  compact = false,
}: {
  content: string;
  compact?: boolean;
}) {
  const normalized = normalizeRichPreviewMarkdown(content);
  return (
    <div
      className={`min-w-0 max-w-full space-y-1.5 text-[var(--text-body)] ${
        compact ? "text-xs leading-[1.55]" : "text-sm leading-relaxed"
      }`}
    >
      {renderBlocks(normalized, { isUserBubble: false, compact, disableLinks: false }, "rm")}
    </div>
  );
}

/**
 * Compact, non-navigating Markdown renderer for Notification Center cards.
 * Formats bold, inline code, lists, headings, and link labels cleanly without
 * rendering nested interactive elements or opening external URLs.
 */
export function NotificationMarkdown({ content }: { content: string }) {
  const cleaned = cleanDevinBubbleText(content, false);
  return (
    <div className="min-w-0 max-w-full space-y-1 text-[12px] leading-[1.55] text-[var(--text-secondary)]">
      {renderBlocks(cleaned, { isUserBubble: false, compact: true, disableLinks: true }, "nm")}
    </div>
  );
}
