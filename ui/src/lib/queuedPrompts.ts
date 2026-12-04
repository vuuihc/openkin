import { ApiError, type QueuedPrompt } from "../api/client";

export function queuedMessageSeqs(prompts: QueuedPrompt[]): Set<number> {
  const waiting = new Set<number>();
  for (const prompt of prompts) {
    if (typeof prompt.user_seq === "number" && prompt.user_seq > 0) {
      waiting.add(prompt.user_seq);
    }
  }
  return waiting;
}

/** True when this transcript message is one of the ones still waiting. */
export function isMessageQueued(seq: number | undefined, waiting: Set<number>): boolean {
  return typeof seq === "number" && waiting.has(seq);
}

export function withoutWithdrawn(
  prompts: QueuedPrompt[],
  withdrawn: ReadonlySet<number>,
): QueuedPrompt[] {
  if (withdrawn.size === 0) return prompts;
  return prompts.filter((prompt) => !withdrawn.has(prompt.id));
}

export function queuePositions(prompts: QueuedPrompt[]): Map<number, number> {
  const positions = new Map<number, number>();
  prompts.forEach((prompt, index) => positions.set(prompt.id, index + 1));
  return positions;
}

export function moveQueuedId(ids: number[], id: number, delta: -1 | 1): number[] | null {
  const from = ids.indexOf(id);
  if (from === -1) return null;
  const to = from + delta;
  if (to < 0 || to >= ids.length) return null;
  const moved = ids.slice();
  [moved[from], moved[to]] = [moved[to], moved[from]];
  return moved;
}

export function queueOrderAfterMove(
  prompts: QueuedPrompt[],
  id: number,
  delta: -1 | 1,
): number[] | null {
  return moveQueuedId(
    prompts.map((prompt) => prompt.id),
    id,
    delta,
  );
}

export function startWithdrawal(args: {
  queue: QueuedPrompt[];
  seq: number;
  withdrawn: Set<number>;
  request: (promptID: number) => Promise<void>;
  onError: (err: unknown) => void;
}): QueuedPrompt | null {
  const queued = args.queue.find((prompt) => prompt.user_seq === args.seq);
  if (!queued) return null;
  args.withdrawn.add(queued.id);
  args.request(queued.id).catch((err: unknown) => {
    if (err instanceof ApiError && err.status === 404) return;
    args.withdrawn.delete(queued.id);
    args.onError(err);
  });
  return queued;
}

export function canRefillComposer(draft: { prompt: string; attachments: unknown[] }): boolean {
  return draft.prompt.trim() === "" && draft.attachments.length === 0;
}

/** How an edit ended, for the page that has to say something about it. */
export type EditOutcome =
  /** The daemon deleted the row: its text can go back into the composer. */
  | { kind: "withdrawn" }
  /** The row was gone before the delete reached it, so it may be running. */
  | { kind: "gone" }
  /** It is still queued; `queue` is the daemon's list, row included. */
  | { kind: "stillQueued"; queue: QueuedPrompt[] }
  /** The request failed, and the queue could not be asked either. */
  | { kind: "unknown" };

/** How long an edit request is worth waiting for before another tap is allowed. */
export const EDIT_IN_FLIGHT_MS = 20_000;

export function editStillRunning(startedAt: number, now: number): boolean {
  return startedAt !== 0 && now - startedAt < EDIT_IN_FLIGHT_MS;
}

export function startEdit(args: {
  row: QueuedPrompt;
  withdrawn: Set<number>;
  request: (promptID: number) => Promise<void>;
  /** The queue as the daemon has it now. */
  relist: () => Promise<QueuedPrompt[]>;
  onSettled: (outcome: EditOutcome) => void;
}): void {
  const { row, withdrawn } = args;
  withdrawn.add(row.id);
  args.request(row.id).then(
    () => args.onSettled({ kind: "withdrawn" }),
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 404) {
        args.onSettled({ kind: "gone" });
        return;
      }
      withdrawn.delete(row.id);
      void args.relist().then(
        (queue) => {
          if (queue.some((prompt) => prompt.id === row.id)) {
            args.onSettled({ kind: "stillQueued", queue });
            return;
          }
          withdrawn.add(row.id);
          args.onSettled({ kind: "gone" });
        },
        () => args.onSettled({ kind: "unknown" }),
      );
    },
  );
}
