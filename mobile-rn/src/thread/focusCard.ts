import type { PendingEntry } from "../approvals/approvalsModel";

/** The dock's order after a reveal, and the card it leads with. */
export type FocusReveal = {
  /** The named card first, every other entry in the order it arrived. */
  items: PendingEntry[];
  /** Where the named card sat before the reveal. */
  index: number;
  /** The entry key (`approval:<id>` / `question:<id>`) the dock moves the reader to. */
  key: string;
};

export function leadWith(items: PendingEntry[], key: string): PendingEntry[] {
  const index = items.findIndex((item) => item.key === key);
  if (index <= 0) return items;
  const named = items[index]!;
  return [named, ...items.slice(0, index), ...items.slice(index + 1)];
}

export function revealFor(
  items: PendingEntry[],
  focusId: string,
): FocusReveal | null {
  if (focusId === "") return null;
  const index = items.findIndex(
    (item) => item.id === focusId && item.pending,
  );
  if (index < 0) return null;
  const key = items[index]!.key;
  return { items: leadWith(items, key), index, key };
}

/** The once-per-visit record of which `?focus=` ids already did their job. */
export type FocusClaims = {
  /** True the first time this visit sees the pair, false after that. */
  claim(taskId: string, focusId: string): boolean;
};

export function createFocusClaims(): FocusClaims {
  const seen = new Set<string>();
  return {
    claim(taskId, focusId) {
      const key = `${taskId}\u0000${focusId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    },
  };
}
