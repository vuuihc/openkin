
import type { Approval, UserQuestion } from "../api/client";

/** What one conversation waits on, split by kind so its row can name it. */
export type PendingCounts = {
  approvals: number;
  questions: number;
  total: number;
};

export type PendingByTask = ReadonlyMap<string, PendingCounts>;

export const EMPTY_PENDING: PendingCounts = Object.freeze({
  approvals: 0,
  questions: 0,
  total: 0,
});

export function pendingCountsByTask(pending: {
  approvals: Approval[];
  questions: UserQuestion[];
}): PendingByTask {
  const counts = new Map<string, PendingCounts>();
  const add = (taskId: string, kind: "approvals" | "questions") => {
    const current = counts.get(taskId) ?? EMPTY_PENDING;
    counts.set(taskId, {
      approvals: current.approvals + (kind === "approvals" ? 1 : 0),
      questions: current.questions + (kind === "questions" ? 1 : 0),
      total: current.total + 1,
    });
  };
  for (const item of pending.approvals) {
    if (item.task_id) add(item.task_id, "approvals");
  }
  for (const item of pending.questions) {
    if (item.task_id) add(item.task_id, "questions");
  }
  return counts;
}
