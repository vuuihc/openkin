import type { TaskEvent } from "../api/client";

export function highestContiguousSeq(events: readonly { seq: number }[]): number {
  if (events.length === 0) return 0;
  const seqs = new Set<number>();
  for (const e of events) {
    if (Number.isFinite(e.seq) && e.seq > 0) seqs.add(e.seq);
  }
  let cursor = 0;
  while (seqs.has(cursor + 1)) cursor += 1;
  return cursor;
}

export function hasSequenceGap(contiguousSeq: number, incomingSeq: number): boolean {
  if (!Number.isFinite(incomingSeq) || incomingSeq <= 0) return false;
  // Duplicate or already-covered seq is not a gap.
  if (incomingSeq <= contiguousSeq) return false;
  // Contiguous next is fine; anything further means at least one missing seq.
  return incomingSeq > contiguousSeq + 1;
}

/** Merge immutable durable events by seq (first write wins), sorted ascending. */
export function mergeEventsBySeq(
  prev: readonly TaskEvent[],
  incoming: readonly TaskEvent[],
): TaskEvent[] {
  const map = new Map<number, TaskEvent>();
  for (const e of prev) map.set(e.seq, e);
  for (const e of incoming) {
    if (!map.has(e.seq)) map.set(e.seq, e);
  }
  return Array.from(map.values()).sort((a, b) => a.seq - b.seq);
}
