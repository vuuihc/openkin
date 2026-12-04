import { describe, expect, it, vi } from "vitest";
import { ApiError, type QueuedPrompt } from "../api/client";
import {
  canRefillComposer,
  EDIT_IN_FLIGHT_MS,
  editStillRunning,
  isMessageQueued,
  moveQueuedId,
  queuedMessageSeqs,
  queueOrderAfterMove,
  queuePositions,
  startEdit,
  startWithdrawal,
  withoutWithdrawn,
} from "./queuedPrompts";

const prompt = (user_seq: number, text = "waiting"): QueuedPrompt => ({ id: user_seq, prompt: text, user_seq, queued_at: 1 });
const entry = (id: number, position?: number): QueuedPrompt => ({ id, prompt: `#${id}`, user_seq: id + 100, queued_at: 1, ...(position === undefined ? {} : { position }) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("queuedMessageSeqs, withoutWithdrawn & composer guards", () => {
  it("tracks queued seqs, drops withdrawn rows by id, and checks refill/in-flight guards", () => {
    const waiting = queuedMessageSeqs([prompt(0), prompt(7), prompt(9)]);
    expect([...waiting].sort((a, b) => a - b)).toEqual([7, 9]);
    expect([isMessageQueued(7, waiting), isMessageQueued(8, waiting), isMessageQueued(0, waiting), isMessageQueued(undefined, waiting)]).toEqual([true, false, false, false]);

    const queue = [{ id: 41, prompt: "a", user_seq: 7, queued_at: 1 }];
    expect(withoutWithdrawn(queue, new Set())).toBe(queue);
    expect(withoutWithdrawn(queue, new Set([7]))).toEqual(queue);
    expect(withoutWithdrawn(queue, new Set([41]))).toEqual([]);

    expect([
      canRefillComposer({ prompt: "", attachments: [] }),
      canRefillComposer({ prompt: "  \n ", attachments: [] }),
      canRefillComposer({ prompt: "draft", attachments: [] }),
      canRefillComposer({ prompt: "", attachments: [{}] }),
    ]).toEqual([true, true, false, false]);

    expect([
      editStillRunning(0, 1_000_000),
      editStillRunning(1_000_000, 1_000_500),
      editStillRunning(1_000_000, 1_000_000 + EDIT_IN_FLIGHT_MS - 1),
      editStillRunning(1_000_000, 1_000_000 + EDIT_IN_FLIGHT_MS),
    ]).toEqual([false, true, true, false]);
  });
});

describe("startWithdrawal & startEdit", () => {
  it("withdraws optimistically, skips unqueued seqs, ignores 404, and rolls back 500", async () => {
    const queue = [prompt(7), prompt(9)];
    const noopReq = vi.fn();
    expect(startWithdrawal({ queue, seq: 8, withdrawn: new Set(), request: noopReq, onError: vi.fn() })).toBeNull();
    expect(noopReq).not.toHaveBeenCalled();

    const wOk = new Set<number>();
    const reqOk = vi.fn().mockResolvedValue(undefined);
    expect(startWithdrawal({ queue, seq: 9, withdrawn: wOk, request: reqOk, onError: vi.fn() })).toMatchObject({ id: 9 });
    expect(reqOk).toHaveBeenCalledWith(9);
    expect([...wOk]).toEqual([9]);

    for (const [err, wantWithdrawn, wantErrCalls] of [
      [new ApiError(404, "gone"), true, 0],
      [new ApiError(500, "boom"), false, 1],
    ] as const) {
      const w = new Set<number>();
      const onError = vi.fn();
      startWithdrawal({ queue, seq: 7, withdrawn: w, request: vi.fn().mockRejectedValue(err), onError });
      await settle();
      expect([w.has(7), onError.mock.calls.length]).toEqual([wantWithdrawn, wantErrCalls]);
    }
  });

  it.each([
    ["success -> withdrawn", async (): Promise<void> => undefined, undefined, { kind: "withdrawn" }, true, false],
    ["404 -> gone", async (): Promise<void> => { throw new ApiError(404, "not queued"); }, undefined, { kind: "gone" }, true, false],
    ["500 + relist has row -> stillQueued", async (): Promise<void> => { throw new ApiError(500, "boom"); }, async () => [prompt(7, "hold"), prompt(9)], { kind: "stillQueued", queue: [prompt(7, "hold"), prompt(9)] }, false, true],
    ["502 + relist missing row -> gone", async (): Promise<void> => { throw new ApiError(502, "bad"); }, async () => [prompt(9)], { kind: "gone" }, true, true],
    ["500 + relist fails -> unknown", async (): Promise<void> => { throw new ApiError(500, "boom"); }, async () => { throw new ApiError(500, "nope"); }, { kind: "unknown" }, false, true],
  ] as const)("startEdit: %s", async (_label, reqFn, relistFn, wantOutcome, wantWithdrawn, wantRelistCalled) => {
    const row = prompt(7, "hold");
    const withdrawn = new Set<number>();
    const onSettled = vi.fn();
    let markedWhenRelisted: boolean | null = null;
    const relist = vi.fn(async () => {
      markedWhenRelisted = withdrawn.has(row.id);
      return relistFn ? await relistFn() : [];
    });

    startEdit({ row, withdrawn, request: vi.fn(reqFn), relist, onSettled });
    expect(withdrawn.has(row.id)).toBe(true);
    expect(onSettled).not.toHaveBeenCalled();
    await settle();
    expect(onSettled).toHaveBeenCalledWith(wantOutcome);
    expect(withdrawn.has(row.id)).toBe(wantWithdrawn);
    expect(relist).toHaveBeenCalledTimes(wantRelistCalled ? 1 : 0);
    if (wantOutcome.kind === "stillQueued") expect(markedWhenRelisted).toBe(false);
  });
});

describe("queuePositions, moveQueuedId & queueOrderAfterMove", () => {
  it("numbers positions 1..N and reorders without mutating input", () => {
    const pos = queuePositions([entry(9, 1), entry(4, 2)]);
    expect([pos.get(9), pos.get(4), pos.size, queuePositions([]).size]).toEqual([1, 2, 2, 0]);

    const ids = [1, 2, 3];
    expect(moveQueuedId(ids, 3, -1)).toEqual([1, 3, 2]);
    expect(moveQueuedId(ids, 1, 1)).toEqual([2, 1, 3]);
    expect(ids).toEqual([1, 2, 3]);
    for (const [arr, id, delta] of [[[1, 2, 3], 1, -1], [[1, 2, 3], 3, 1], [[1, 2, 3], 99, -1], [[], 1, 1]] as const) {
      expect(moveQueuedId([...arr], id, delta)).toBeNull();
    }
    expect(queueOrderAfterMove([entry(12, 5), entry(7, 2)], 12, 1)).toEqual([7, 12]);
    expect(queueOrderAfterMove([entry(12, 5), entry(7, 2)], 12, -1)).toBeNull();
    expect(queueOrderAfterMove([entry(12)], 7, -1)).toBeNull();
  });
});
