import type { TaskEvent } from "../api/client";

function isWorkerEvent(p: Record<string, unknown>): boolean {
  const v = p.visibility as { user?: unknown } | undefined;
  return !!v && typeof v === "object" && v.user === false;
}

export function runningSubagentCount(events: TaskEvent[]): number {
  const running = new Set<string>();
  const done = new Set<string>();

  for (const ev of events) {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (ev.type === "task_started" && !isWorkerEvent(p)) {
      running.clear();
      done.clear();
      continue;
    }
    const id = typeof p.tool_use_id === "string" ? p.tool_use_id : "";
    if (!id) continue;
    if (ev.type === "tool_use" && p.sidechain === true) {
      running.add(id);
    } else if (ev.type === "tool_result") {
      done.add(id);
    }
  }

  let count = 0;
  for (const id of running) {
    if (!done.has(id)) count += 1;
  }
  return count;
}
