import type { Routine, Task } from "../api/client";

export type ConversationMode = "continue" | "fresh";

/** The signed default: runs keep one session going unless asked otherwise. */
export const DEFAULT_CONVERSATION_MODE: ConversationMode = "continue";

export function conversationModeOf(
  routine: Pick<Routine, "conversation_mode"> | null | undefined,
): ConversationMode {
  return routine?.conversation_mode === "fresh" ? "fresh" : "continue";
}

/** Statuses a session may be resumed from; a live run still owns its session. */
const FINISHED_RUN_STATUSES = new Set(["succeeded", "failed", "canceled"]);

export function previousConversation(
  runs: Task[],
  routine:
    | (Pick<Routine, "id"> & Partial<Pick<Routine, "agent" | "cwd" | "model">>)
    | null
    | undefined,
): Task | undefined {
  if (!routine?.id) return undefined;
  const newest = runs.find((run) => run.routine_id === routine.id);
  if (!newest) return undefined;
  if ((routine.agent ?? "") !== newest.agent) return undefined;
  if (routine.cwd !== undefined && (newest.cwd ?? "") !== routine.cwd) return undefined;
  if (routine.model !== undefined && routine.model.trim() !== (newest.model ?? "").trim()) {
    return undefined;
  }
  if (!FINISHED_RUN_STATUSES.has(newest.status)) return undefined;
  if (newest.session_ref_device_id) return undefined;
  const ref = newest.session_ref?.trim();
  return ref ? newest : undefined;
}

export type NextRunConversation = {
  /** The agent session the next run resumes; null means it starts a new one. */
  sessionRef: string | null;
  /** The directory the run starts in — the routine's project directory. */
  cwd: string;
};

export function nextRunConversation(
  mode: ConversationMode,
  previous: Pick<Task, "session_ref"> | null | undefined,
  cwd: string,
): NextRunConversation {
  if (mode === "fresh") return { sessionRef: null, cwd };
  const ref = previous?.session_ref?.trim();
  return { sessionRef: ref ? ref : null, cwd };
}
