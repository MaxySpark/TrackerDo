export interface TextChunk {
  index: number;
  text: string;
}

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "have",
  "were",
  "been",
  "into",
  "what",
  "when",
  "where",
  "which",
  "about",
  "today",
  "yesterday",
  "worklog",
]);

/**
 * Splits Markdown or plain text into overlapping semantic chunks suitable for
 * Cloudflare Vectorize or local cosine retrieval.
 */
export function chunkMarkdownText(rawText: string, maxChars = 480, overlap = 80): TextChunk[] {
  const cleaned = rawText
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!cleaned) return [];
  if (cleaned.length <= maxChars) {
    return [{ index: 0, text: cleaned }];
  }

  const paragraphs = cleaned
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: TextChunk[] = [];
  let buffer = "";

  const flush = () => {
    const trimmed = buffer.trim();
    if (!trimmed) return;
    chunks.push({ index: chunks.length, text: trimmed });
    if (overlap > 0 && trimmed.length > overlap) {
      buffer = trimmed.slice(-overlap);
    } else {
      buffer = "";
    }
  };

  for (const para of paragraphs) {
    if (buffer.length + para.length + 2 <= maxChars) {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
      continue;
    }

    if (buffer) {
      flush();
    }

    if (para.length <= maxChars) {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    } else {
      let offset = 0;
      const step = Math.max(64, maxChars - overlap);
      while (offset < para.length) {
        const slice = para.slice(offset, offset + maxChars).trim();
        if (slice) {
          chunks.push({ index: chunks.length, text: slice });
        }
        offset += step;
      }
      buffer = "";
    }
  }

  if (buffer.trim()) {
    chunks.push({ index: chunks.length, text: buffer.trim() });
  }

  return chunks;
}

function fnv1aHash(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministic L2-normalized feature-hashing embedding combining token stems and
 * character trigrams. Provides fast, 100%-offline local semantic similarity when
 * Workers AI bindings are not available in local Miniflare.
 */
export function computeLocalEmbedding(text: string, dimensions = 128): number[] {
  const vec = new Float64Array(dimensions);
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9#/_-]+/g, " ")
    .trim();

  if (!normalized) {
    return Array.from(vec);
  }

  const tokens = normalized.split(/\s+/).filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  for (const token of tokens) {
    // Full token feature (weight 2.0)
    const tokenHash = fnv1aHash(`w:${token}`);
    const tokenIdx = tokenHash % dimensions;
    const tokenSign = (tokenHash & 1) === 0 ? 1 : -1;
    vec[tokenIdx] = (vec[tokenIdx] ?? 0) + 2.0 * tokenSign;

    // Prefix stem (first 4 chars) for morphological recall (e.g. deploy / deployed / deployment)
    if (token.length >= 5) {
      const stem = token.slice(0, 4);
      const stemHash = fnv1aHash(`s:${stem}`);
      const stemIdx = stemHash % dimensions;
      const stemSign = (stemHash & 1) === 0 ? 1 : -1;
      vec[stemIdx] = (vec[stemIdx] ?? 0) + 1.2 * stemSign;
    }

    // Character trigrams for fuzzy / subword similarity
    const padded = `^${token}$`;
    for (let i = 0; i <= padded.length - 3; i++) {
      const tri = padded.slice(i, i + 3);
      const triHash = fnv1aHash(`t:${tri}`);
      const triIdx = triHash % dimensions;
      const triSign = (triHash & 1) === 0 ? 1 : -1;
      vec[triIdx] = (vec[triIdx] ?? 0) + 0.5 * triSign;
    }
  }

  let normSq = 0;
  for (let i = 0; i < dimensions; i++) {
    const val = vec[i] ?? 0;
    normSq += val * val;
  }

  if (normSq === 0) {
    return Array.from(vec);
  }

  const invNorm = 1 / Math.sqrt(normSq);
  return Array.from(vec, (v) => Math.round(v * invNorm * 10000) / 10000);
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

export interface RetrievalHit {
  worklogId: string;
  date: string;
  snippet: string;
  score: number;
  source: "fts5" | "vector" | "hybrid";
  hoursLogged: number;
}

/**
 * Reciprocal Rank Fusion (RRF) merging lexical D1 FTS5 results with semantic
 * vector search hits. Entries present in both lists receive `source: "hybrid"`.
 */
export function fuseHybridHits(
  ftsHits: readonly RetrievalHit[],
  vectorHits: readonly RetrievalHit[],
  limit = 20,
): RetrievalHit[] {
  const k = 60;
  const merged = new Map<
    string,
    {
      hit: RetrievalHit;
      rrf: number;
      inFts: boolean;
      inVec: boolean;
    }
  >();

  ftsHits.forEach((hit, rank) => {
    const contribution = 1 / (k + rank + 1);
    merged.set(hit.worklogId, {
      hit,
      rrf: contribution,
      inFts: true,
      inVec: false,
    });
  });

  vectorHits.forEach((hit, rank) => {
    const contribution = 1 / (k + rank + 1);
    const existing = merged.get(hit.worklogId);
    if (existing) {
      existing.rrf += contribution;
      existing.inVec = true;
      if (!existing.hit.snippet && hit.snippet) {
        existing.hit = { ...existing.hit, snippet: hit.snippet };
      }
    } else {
      merged.set(hit.worklogId, {
        hit,
        rrf: contribution,
        inFts: false,
        inVec: true,
      });
    }
  });

  const sorted = Array.from(merged.values()).sort((a, b) => b.rrf - a.rrf);
  const maxRrf = sorted[0]?.rrf || 1;

  return sorted.slice(0, limit).map((entry) => ({
    ...entry.hit,
    source: entry.inFts && entry.inVec ? "hybrid" : entry.inFts ? "fts5" : "vector",
    score: Math.round((entry.rrf / maxRrf) * 1000) / 1000,
  }));
}

/**
 * Synthesizes a grounded, citation-backed answer from top hybrid retrieval hits.
 */
export function synthesizeGroundedAnswer(
  question: string,
  hits: readonly RetrievalHit[],
): { answer: string; mode: "hybrid" | "fts5" | "vector" } {
  const hasHybrid = hits.some((h) => h.source === "hybrid");
  const hasFts = hits.some((h) => h.source === "fts5");
  const hasVector = hits.some((h) => h.source === "vector");
  const mode: "hybrid" | "fts5" | "vector" =
    hasHybrid || (hasFts && hasVector) ? "hybrid" : hasVector ? "vector" : "fts5";

  if (hits.length === 0) {
    return {
      mode,
      answer: `No worklog entries matched "${question}". Try saving a worklog or searching with another term.`,
    };
  }

  const top = hits.slice(0, 3);
  const totalHours = Math.round(top.reduce((sum, h) => sum + (h.hoursLogged || 0), 0) * 100) / 100;
  const bullets = top.map((hit) => {
    const cleanSnippet = hit.snippet.replace(/\[|\]/g, "").replace(/\s+/g, " ").trim();
    const clipped = cleanSnippet.length > 150 ? `${cleanSnippet.slice(0, 147)}…` : cleanSnippet;
    return `• ${hit.date} (${hit.hoursLogged}h · ${hit.source.toUpperCase()}): ${clipped}`;
  });

  const summaryHeader = `Found ${hits.length} matching worklog${hits.length === 1 ? "" : "s"} (${totalHours}h across top ${top.length} cited ${top.length === 1 ? "day" : "days"}) for "${question}":`;

  return {
    mode,
    answer: `${summaryHeader}\n${bullets.join("\n")}`,
  };
}
