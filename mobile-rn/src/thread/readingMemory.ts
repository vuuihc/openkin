
export type ReadingPlace = {
  /** The scroll offset the reader was last seen at. */
  offset: number;
  /** True when they were within the follow band of the end. */
  pinned: boolean;
};

export type ReadingMemory = {
  /** Where this conversation was left; null when it was never left. */
  read(taskId: string): ReadingPlace | null;
  /** Remember the place the reader was last seen at. */
  write(taskId: string, place: ReadingPlace): void;
};

/** A fresh memory; tests inject one per case, the app uses `sharedReadingMemory`. */
export function createReadingMemory(): ReadingMemory {
  const places = new Map<string, ReadingPlace>();
  return {
    read: (taskId) => {
      const place = places.get(taskId);
      return place === undefined ? null : { ...place };
    },
    write: (taskId, place) => {
      places.set(taskId, { ...place });
    },
  };
}

/** The app's one memory: the conversation route remounts onto it. */
export const sharedReadingMemory: ReadingMemory = createReadingMemory();
