
import type { Task } from "../api/client";
import { displayUserPrompt } from "./attachments";
import { getLocalTaskTitles, localTaskTitle } from "./taskTitles";

export function taskDisplayTitle(
  task: (Partial<Pick<Task, "id">> & Pick<Task, "title" | "prompt">) | null | undefined,
  localTitles: Record<string, string> = getLocalTaskTitles(),
): string {
  if (!task) return "";
  const renamed = localTaskTitle(task.id, localTitles);
  return (renamed || (task.title ?? "").trim() || displayUserPrompt(task.prompt || "")).trim();
}
