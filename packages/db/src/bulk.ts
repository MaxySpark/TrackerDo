// D1 enforces a strict 100 bound-parameter limit per SQL statement.
const D1_SAFE_MAX_PARAMS = 96;

export function chunkRowsForD1<T>(rows: readonly T[], columnsPerRow: number): T[][] {
  if (rows.length === 0) {
    return [];
  }
  const safeCols = Math.max(1, Math.floor(columnsPerRow));
  const batchSize = Math.max(1, Math.floor(D1_SAFE_MAX_PARAMS / safeCols));
  const chunks: T[][] = [];
  for (let i = 0; i < rows.length; i += batchSize) {
    chunks.push(rows.slice(i, i + batchSize));
  }
  return chunks;
}
