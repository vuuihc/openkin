import type { Task } from "../api/client";

export type TaskSnapshot = (id: string) => Task | null | undefined;

export function mergeTaskTail(
  live: readonly Task[],
  tail: readonly Task[],
  snapshot: TaskSnapshot,
): readonly Task[] {
  if (tail.length === 0) return live;
  const seen = new Set(live.map((task) => task.id));
  const merged = [...live];
  for (const task of tail) {
    if (seen.has(task.id)) continue;
    const current = snapshot(task.id);
    // Deleted while it sat in the tail: the store is the authority.
    if (current === null) continue;
    seen.add(task.id);
    merged.push(current ?? task);
  }
  return merged;
}
