
export type DraftMemory = {
  /** The words last left in this conversation's composer; "" when none. */
  read(taskId: string): string;
  /** Remember the box's current words; "" forgets them. */
  write(taskId: string, text: string): void;
};

/** A fresh memory; tests inject one per case, the app uses `sharedDraftMemory`. */
export function createDraftMemory(): DraftMemory {
  const drafts = new Map<string, string>();
  return {
    read: (taskId) => drafts.get(taskId) ?? "",
    write: (taskId, text) => {
      if (text === "") {
        drafts.delete(taskId);
      } else {
        drafts.set(taskId, text);
      }
    },
  };
}

/** The app's one memory: the conversation route remounts onto it. */
export const sharedDraftMemory: DraftMemory = createDraftMemory();
