
import { readStringList, writeStorage } from "./safeStorage";

const STORAGE_KEY = "kin_pinned_tasks";

/** Read the pinned task ids, newest pin last. */
export function getPinnedTaskIds(): string[] {
  return readStringList("local", STORAGE_KEY);
}

/** Set a task's pin state; returns the new list for the caller's state. */
export function setTaskPinned(taskId: string, pinned: boolean): string[] {
  const current = getPinnedTaskIds();
  const next = pinned
    ? current.includes(taskId)
      ? current
      : [...current, taskId]
    : current.filter((id) => id !== taskId);
  // A pin must never break the list; the in-memory copy still answers.
  writeStorage("local", STORAGE_KEY, JSON.stringify(next));
  return next;
}
