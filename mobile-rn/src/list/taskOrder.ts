
export type TaskOrder = Record<string, string[]>;

export function applyTaskOrder<T extends { key: string; at: number }>(
  rows: readonly T[],
  stored: readonly string[] | undefined,
): T[] {
  if (!stored) return [...rows];
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const placed = new Set(stored);
  const seen = new Set<string>();
  const known: T[] = [];
  for (const id of stored) {
    if (seen.has(id)) continue;
    seen.add(id);
    const row = byKey.get(id);
    if (row) known.push(row);
  }
  let newestKnown = -Infinity;
  for (const row of known) if (row.at > newestKnown) newestKnown = row.at;
  const fresh: T[] = [];
  const trailing: T[] = [];
  for (const row of rows) {
    if (placed.has(row.key)) continue;
    if (row.at > newestKnown) fresh.push(row);
    else trailing.push(row);
  }
  return [...fresh, ...known, ...trailing];
}
