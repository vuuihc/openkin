
const STORAGE_KEY = "kin_task_order";

export type TaskOrder = Record<string, string[]>;

/** Read every bucket's stored order; anything malformed is treated as absent. */
export function getTaskOrder(): TaskOrder {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: TaskOrder = {};
    for (const [bucketKey, ids] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(ids)) continue;
      const clean = ids.filter((id): id is string => typeof id === "string");
      if (clean.length > 0) out[bucketKey] = clean;
    }
    return out;
  } catch {
    return {};
  }
}

function write(order: TaskOrder): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(order));
  } catch {
  }
}

/** Replace one bucket's order, leaving the other buckets alone. */
export function setBucketOrder(bucketKey: string, ids: readonly string[]): void {
  write({ ...getTaskOrder(), [bucketKey]: [...ids] });
}

/** Forget one bucket's order; the bucket returns to attention + recency. */
export function clearBucketOrder(bucketKey: string): void {
  const order = getTaskOrder();
  if (!(bucketKey in order)) return;
  delete order[bucketKey];
  write(order);
}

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
