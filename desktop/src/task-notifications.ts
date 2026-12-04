const TERMINAL = new Set(["succeeded", "failed", "canceled"]);

export const isTerminalStatus = (status: string): boolean => TERMINAL.has(status);

export function taskIdFromURL(url: string): string | null {
  try {
    const match = /^\/tasks\/([^/]+)\/?$/.exec(new URL(url).pathname);
    return match ? decodeURIComponent(match[1] ?? "") : null;
  } catch {
    return null;
  }
}

export function shouldAnnounceTask(
  task: { id: string; status: string },
  view: { focused: boolean; viewingTaskId: string | null },
): boolean {
  return isTerminalStatus(task.status) && !(view.focused && view.viewingTaskId === task.id);
}
