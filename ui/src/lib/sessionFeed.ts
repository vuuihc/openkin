import type { Task } from "../api/client";

export type SessionFeedScope = "active" | "archived";

export function sessionFeedTasks(
  /** The live page merged with any older pages already fetched. */
  live: readonly Task[],
  /** The archive view's own feed; ignored in the active scope. */
  archivedFeed: readonly Task[],
  scope: SessionFeedScope,
  status?: string,
  /** One routine's runs; a chat (`routine_id` absent) never matches. */
  routineId?: string,
): readonly Task[] {
  const matchesStatus = (task: Task) => !status || task.status === status;
  const matchesRoutine = (task: Task) => !routineId || task.routine_id === routineId;
  const matches = (task: Task) => matchesStatus(task) && matchesRoutine(task);
  const narrowed = status || routineId ? live.filter(matches) : live;
  if (scope !== "archived") {
    return narrowed.filter((task) => !task.archived_at);
  }
  const seen = new Set(narrowed.map((task) => task.id));
  return [
    ...narrowed,
    ...archivedFeed.filter(
      (task) => Boolean(task.archived_at) && !seen.has(task.id) && matches(task),
    ),
  ];
}
