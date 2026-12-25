import type { WorklogStats } from "@trackerdo/api-contract";

const CACHE_TTL_SECONDS = 120;

function getDefaultCache(): Cache | null {
  try {
    const storage = caches as unknown as { default?: Cache };
    return storage.default ?? null;
  } catch {
    return null;
  }
}

function normalizeScopeKey(projectId?: string | null): string {
  const trimmed = projectId?.trim();
  if (!trimmed || trimmed === "all" || trimmed === "inbox") return "all";
  return trimmed;
}

function statsCacheKey(userId: string, month: string, projectId?: string | null): Request {
  const scope = normalizeScopeKey(projectId);
  return new Request(
    `https://cache.trackerdo.internal/v1/users/${encodeURIComponent(userId)}/stats/${encodeURIComponent(month)}/${encodeURIComponent(scope)}`,
    { method: "GET" },
  );
}

export async function getCachedStats(
  userId: string,
  month: string,
  projectId?: string | null,
): Promise<WorklogStats | null> {
  const cache = getDefaultCache();
  if (!cache) return null;
  const matched = await cache.match(statsCacheKey(userId, month, projectId));
  if (!matched) return null;
  try {
    return (await matched.json()) as WorklogStats;
  } catch {
    return null;
  }
}

export async function putCachedStats(
  userId: string,
  month: string,
  stats: WorklogStats,
  projectId?: string | null,
): Promise<void> {
  const cache = getDefaultCache();
  if (!cache) return;
  const response = new Response(JSON.stringify(stats), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
    },
  });
  await cache.put(statsCacheKey(userId, month, projectId), response);
}

export async function invalidateStatsCache(
  userId: string,
  month: string,
  projectId?: string | null,
): Promise<void> {
  const cache = getDefaultCache();
  if (!cache) return;
  const tasks: Promise<boolean>[] = [cache.delete(statsCacheKey(userId, month, "all"))];
  const scope = normalizeScopeKey(projectId);
  if (scope !== "all") {
    tasks.push(cache.delete(statsCacheKey(userId, month, scope)));
  }
  await Promise.all(tasks);
}
