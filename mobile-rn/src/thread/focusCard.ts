import type { PendingEntry } from "../approvals/approvalsModel";

/**
 * KIN-MOBILE-001 §6 离开再回来 / §8 — a push or deep link names one waiting
 * card, and the conversation must land on that card.
 *
 * A notification carries the record's bare id in `/thread/<id>?focus=<id>`
 * (`src/push/route.ts:170`, the same query the web console reads), while the
 * dock addresses entries by `approval:<id>` / `question:<id>`
 * (`approvalsModel.ts:154,166`). This module owns the translation between the
 * two and the once-per-visit claim; the screen owns the reader move. Nothing
 * here touches React, the router or the network: the reveal is a pure
 * arrangement of the list the model already read.
 */

/** The dock's order after a reveal, and the card it leads with. */
export type FocusReveal = {
  /** The named card first, every other entry in the order it arrived. */
  items: PendingEntry[];
  /** Where the named card sat before the reveal. */
  index: number;
  /** The entry key (`approval:<id>` / `question:<id>`) the dock moves the reader to. */
  key: string;
};

/**
 * The dock's order with one entry first. A key that is absent, or already
 * first, returns the list unchanged, so a repaint after the named card was
 * decided cannot reorder (or duplicate) anything.
 */
export function leadWith(items: PendingEntry[], key: string): PendingEntry[] {
  const index = items.findIndex((item) => item.key === key);
  if (index <= 0) return items;
  const named = items[index]!;
  return [named, ...items.slice(0, index), ...items.slice(index + 1)];
}

/**
 * The arrangement a focus id asks for, or null when it names no waiting card.
 *
 * The match is on the record id, not the dock key, because the link carries
 * the bare id. Both kinds are eligible; when a question and an approval share
 * an id, the one already first in `items` wins (`findIndex` never looks past
 * it). A handled entry stays in the list for its own result line, but it is no
 * longer waiting: naming it must reveal nothing.
 */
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

/**
 * A claim per `(taskId, focusId)`. One visit to one conversation reveals a
 * named card once: a repaint, a streamed event and a later pending read all
 * arrive as new state, and none of them may move the reader again
 * (AGENTS.md §11). A different conversation or a different id is a new claim.
 *
 * The NUL separator cannot appear in either id, so two different pairs can
 * never share a key. The store is created per mount, not shared: the route
 * drops the parameter once the claim is spent, so a fresh visit with the same
 * id is the person opening the link again.
 */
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
