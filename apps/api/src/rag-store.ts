import {
  chunkMarkdownText,
  computeLocalEmbedding,
  cosineSimilarity,
  type RetrievalHit,
} from "@trackerdo/domain";

export interface StoredWorklogVectorRecord {
  worklogId: string;
  userId: string;
  organizationId: string | null;
  visibility: "private" | "team";
  date: string;
  hoursLogged: number;
  contentHash: string;
  indexedAt: string;
  chunks: Array<{
    index: number;
    text: string;
    vector: number[];
  }>;
}

interface PackedUserVectorIndex {
  version: 2;
  updatedAt: string;
  records: Record<string, StoredWorklogVectorRecord>;
}

const MAX_PACKED_WORKLOGS = 150;

export function ragHashKey(worklogId: string): string {
  return `rag:hash:${worklogId}`;
}

export function ragVectorKey(userId: string, worklogId: string): string {
  return `rag:vec:${userId}:${worklogId}`;
}

export function ragVectorPrefix(userId: string): string {
  return `rag:vec:${userId}:`;
}

export function ragPackedIndexKey(userId: string): string {
  return `rag:index:${userId}`;
}

async function loadPackedIndex(
  kv: KVNamespace,
  userId: string,
): Promise<PackedUserVectorIndex | null> {
  const raw = await kv.get(ragPackedIndexKey(userId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as PackedUserVectorIndex;
    if (parsed && parsed.version === 2 && parsed.records && typeof parsed.records === "object") {
      return parsed;
    }
  } catch {
    // Malformed index — treat as empty
  }
  return null;
}

function prunePackedRecords(
  records: Record<string, StoredWorklogVectorRecord>,
): Record<string, StoredWorklogVectorRecord> {
  const entries = Object.values(records);
  if (entries.length <= MAX_PACKED_WORKLOGS) return records;
  entries.sort((a, b) => b.date.localeCompare(a.date));
  const kept: Record<string, StoredWorklogVectorRecord> = {};
  for (const item of entries.slice(0, MAX_PACKED_WORKLOGS)) {
    kept[item.worklogId] = item;
  }
  return kept;
}

async function migrateLegacyRecordsIfAny(
  kv: KVNamespace,
  userId: string,
): Promise<PackedUserVectorIndex> {
  const listed = await kv.list({ prefix: ragVectorPrefix(userId), limit: MAX_PACKED_WORKLOGS });
  const records: Record<string, StoredWorklogVectorRecord> = {};

  for (const key of listed.keys) {
    const raw = await kv.get(key.name);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as StoredWorklogVectorRecord;
      if (parsed?.worklogId && parsed.userId === userId) {
        records[parsed.worklogId] = parsed;
      }
    } catch {
      // Skip malformed legacy record
    }
  }

  const packed: PackedUserVectorIndex = {
    version: 2,
    updatedAt: new Date().toISOString(),
    records: prunePackedRecords(records),
  };

  // Persist once (even if empty) so future reads cost 1 KV get instead of kv.list + N gets
  await kv.put(ragPackedIndexKey(userId), JSON.stringify(packed)).catch(() => undefined);
  return packed;
}

export async function indexWorklogRecord(
  kv: KVNamespace,
  input: {
    worklogId: string;
    userId: string;
    organizationId: string | null;
    visibility: "private" | "team";
    date: string;
    hoursLogged: number;
    contentHash: string;
    contentText: string;
    contentMarkdown: string;
  },
): Promise<{ skipped: boolean; chunksIndexed: number }> {
  const existingHash = await kv.get(ragHashKey(input.worklogId));
  if (existingHash && existingHash === input.contentHash) {
    return { skipped: true, chunksIndexed: 0 };
  }

  const rawText = (input.contentText || input.contentMarkdown || "").trim();
  const chunks = chunkMarkdownText(rawText);

  const index = (await loadPackedIndex(kv, input.userId)) ?? {
    version: 2 as const,
    updatedAt: new Date().toISOString(),
    records: {},
  };

  if (chunks.length === 0) {
    delete index.records[input.worklogId];
    index.updatedAt = new Date().toISOString();
    await Promise.all([
      kv.put(ragPackedIndexKey(input.userId), JSON.stringify(index)),
      kv.put(ragHashKey(input.worklogId), input.contentHash),
    ]);
    return { skipped: false, chunksIndexed: 0 };
  }

  const record: StoredWorklogVectorRecord = {
    worklogId: input.worklogId,
    userId: input.userId,
    organizationId: input.organizationId,
    visibility: input.visibility,
    date: input.date,
    hoursLogged: input.hoursLogged,
    contentHash: input.contentHash,
    indexedAt: new Date().toISOString(),
    chunks: chunks.map((chunk) => ({
      index: chunk.index,
      text: chunk.text,
      vector: computeLocalEmbedding(chunk.text),
    })),
  };

  index.records[input.worklogId] = record;
  index.records = prunePackedRecords(index.records);
  index.updatedAt = record.indexedAt;

  await Promise.all([
    kv.put(ragPackedIndexKey(input.userId), JSON.stringify(index)),
    kv.put(ragHashKey(input.worklogId), input.contentHash),
  ]);

  return { skipped: false, chunksIndexed: record.chunks.length };
}

/**
 * Searches the user's semantic worklog vector index in a single KV read (`rag:index:{userId}`),
 * replacing the legacy `kv.list` + up to 150 sequential `kv.get` calls.
 */
export async function searchUserVectors(
  kv: KVNamespace,
  userId: string,
  queryText: string,
  limit = 20,
): Promise<RetrievalHit[]> {
  const queryVec = computeLocalEmbedding(queryText);
  const queryHasSignal = queryVec.some((v) => v !== 0);
  if (!queryHasSignal) return [];

  const index =
    (await loadPackedIndex(kv, userId)) ?? (await migrateLegacyRecordsIfAny(kv, userId));
  const records = Object.values(index.records);
  if (records.length === 0) return [];

  const scored: RetrievalHit[] = [];

  for (const record of records) {
    if (record.userId !== userId) continue;

    let bestScore = 0;
    let bestSnippet = "";

    for (const chunk of record.chunks) {
      const sim = cosineSimilarity(queryVec, chunk.vector);
      if (sim > bestScore) {
        bestScore = sim;
        bestSnippet = chunk.text;
      }
    }

    if (bestScore >= 0.14 && bestSnippet) {
      const clipped = bestSnippet.length > 220 ? `${bestSnippet.slice(0, 217)}…` : bestSnippet;
      scored.push({
        worklogId: record.worklogId,
        date: record.date,
        snippet: clipped,
        score: Math.round(bestScore * 1000) / 1000,
        source: "vector",
        hoursLogged: record.hoursLogged,
      });
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}
