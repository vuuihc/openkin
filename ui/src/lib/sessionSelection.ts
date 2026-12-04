import type { PhoneProjectBucket, PhoneSessionRow } from "./phoneSessionBuckets";

export type SessionSelectionScope = "active" | "archived";

export function rowSelectable(row: PhoneSessionRow, scope: SessionSelectionScope): boolean {
  if (!row.task) return false;
  return scope !== "archived" || Boolean(row.task.archived_at);
}

/** Every selectable row's task id, in list order. */
export function selectableTaskIds(
  buckets: readonly PhoneProjectBucket[],
  scope: SessionSelectionScope,
): string[] {
  return buckets.flatMap((bucket) =>
    bucket.rows.filter((row) => rowSelectable(row, scope)).map((row) => row.task!.id),
  );
}
