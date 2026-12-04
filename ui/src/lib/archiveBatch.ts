import type { Task } from "../api/client";

export type ArchiveBatchOutcome = {
  /** The rows the daemon answered, in the order they were selected. */
  moved: Task[];
  /** The ids that did not move, in the same order — still selected for a retry. */
  failed: string[];
};

export function settleArchiveBatch(
  ids: readonly string[],
  results: readonly PromiseSettledResult<Task>[],
): ArchiveBatchOutcome {
  const moved: Task[] = [];
  const failed: string[] = [];
  ids.forEach((id, index) => {
    const result = results[index];
    if (result?.status === "fulfilled") moved.push(result.value);
    else failed.push(id);
  });
  return { moved, failed };
}
