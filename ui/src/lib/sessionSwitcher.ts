import { isTerminal, type Task } from "../api/client";

export type SwitcherStatus = "waiting" | "running" | "failed" | "unread" | "idle";

export function switcherStatus(task: Task, viewed: boolean, waiting: boolean): SwitcherStatus {
  if (waiting || task.status === "waiting_approval" || task.status === "waiting_input") {
    return "waiting";
  }
  if (!isTerminal(task.status)) return "running";
  if (task.status === "failed") return "failed";
  if (task.status === "succeeded" && !viewed) return "unread";
  return "idle";
}

/** The states a tab has room to show: one dot, no words. */
export type TabMark = "waiting" | "failed" | "unread";

export function tabMark(task: Task | undefined, viewed: boolean, waiting: boolean): TabMark | null {
  if (!task) return waiting ? "waiting" : null;
  const status = switcherStatus(task, viewed, waiting);
  return status === "waiting" || status === "failed" || status === "unread" ? status : null;
}

/** Task ids with something to answer: one approval or one question is enough. */
export function waitingTaskIds(
  approvals: readonly { task_id: string }[],
  questions: readonly { task_id: string }[],
): Set<string> {
  const ids = new Set<string>();
  for (const approval of approvals) if (approval.task_id) ids.add(approval.task_id);
  for (const question of questions) if (question.task_id) ids.add(question.task_id);
  return ids;
}
