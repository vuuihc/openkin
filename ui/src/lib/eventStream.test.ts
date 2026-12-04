import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../api/client";
import { hasSequenceGap, highestContiguousSeq, mergeEventsBySeq } from "./eventStream";

const ev = (seq: number, type = "message"): TaskEvent => ({
  task_id: "t1",
  event_epoch: 0,
  seq,
  type,
  ts: seq,
  payload: {},
});

describe("eventStream", () => {
  it("tracks contiguous prefix without jumping gaps and ignores non-positive seqs", () => {
    expect(highestContiguousSeq([])).toBe(0);
    expect(highestContiguousSeq([ev(1), ev(2), ev(3)])).toBe(3);
    expect(highestContiguousSeq([ev(1), ev(2), ev(4), ev(5)])).toBe(2);
    expect(highestContiguousSeq([ev(5), ev(7)])).toBe(0);
    expect(highestContiguousSeq([{ seq: 0 }, { seq: -1 }, { seq: 1 }])).toBe(1);
  });

  it.each([
    [2, 4, true],
    [2, 3, false],
    [2, 2, false],
    [2, 1, false],
    [0, 1, false],
    [0, 2, true],
  ])("hasSequenceGap(%d, %d) -> %s", (cursor, next, want) => {
    expect(hasSequenceGap(cursor, next)).toBe(want);
  });

  it("merges out-of-order and duplicate events without replacing accepted durable events", () => {
    const deduped = mergeEventsBySeq([ev(1), ev(3)], [ev(2), ev(3, "result")]);
    expect(deduped.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(deduped[2]!.type).toBe("message");

    let local = mergeEventsBySeq([], [ev(1)]);
    local = mergeEventsBySeq(local, [ev(4)]);
    expect(highestContiguousSeq(local)).toBe(1);
    expect(hasSequenceGap(1, 4)).toBe(true);

    local = mergeEventsBySeq(local, [ev(2), ev(3), ev(2), ev(5)]);
    expect(local.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(highestContiguousSeq(local)).toBe(5);
    expect(hasSequenceGap(5, 5)).toBe(false);
  });
});
