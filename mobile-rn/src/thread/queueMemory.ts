
import type { QueuedSend } from "./threadModel";

export type QueueMemory = {
  /** The sends this conversation still owes; empty when none. */
  read(taskId: string): QueuedSend[];
  /** Remember the queue as it stands; an empty list forgets it. */
  write(taskId: string, items: readonly QueuedSend[]): void;
};

/** A fresh memory; tests inject one per case, the app uses `sharedQueueMemory`. */
export function createQueueMemory(): QueueMemory {
  const queues = new Map<string, QueuedSend[]>();
  return {
    read: (taskId) => (queues.get(taskId) ?? []).map((item) => ({ ...item })),
    write: (taskId, items) => {
      if (items.length === 0) {
        queues.delete(taskId);
      } else {
        queues.set(
          taskId,
          items.map((item) => ({ ...item })),
        );
      }
    },
  };
}

/** The app's one memory: the conversation route remounts onto it. */
export const sharedQueueMemory: QueueMemory = createQueueMemory();
