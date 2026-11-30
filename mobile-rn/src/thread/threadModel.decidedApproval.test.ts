import { describe, expect, it, jest } from "@jest/globals";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import {
  createThread,
  type ThreadOptions,
} from "./threadModel";
import type { StreamConnection, StreamSource } from "./stream";

/**
 * KIN-MOBILE-001 §6 离开再回来 — a decided approval is a fact of the transcript,
 * not of this screen's memory.
 *
 * The signed cell says the handled state is re-read from the server, never
 * remembered locally. The pending list only carries what still waits, so after
 * a decision it says nothing about the ask; the events do. This suite pins the
 * model half: the decided set is joined from the timeline the model holds, it
 * lands from the live stream without a reload, and a replaced timeline drops
 * the old answers with the old events.
 */

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "{{SECRET_yg7ehw2p}}";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: TASK_ID,
    title: "A conversation",
    agent: "kin",
    cwd: "/work",
    prompt: "hello",
    model: "model-x",
    status: "succeeded",
    tokens_in: 0,
    tokens_out: 0,
    created_at: 1,
    event_epoch: 0,
    ...overrides,
  };
}

function event(
  seq: number,
  type = "message",
  payload: TaskEvent["payload"] = {},
): TaskEvent {
  return {
    task_id: TASK_ID,
    event_epoch: 0,
    seq,
    ts: 1_000 + seq,
    type,
    payload,
  };
}

const ASK: TaskEvent[] = [
  event(1, "approval_requested", {
    approval_id: "ap-1",
    kind: "tool_use",
    payload: { tool_name: "Bash", input: { command: "npm test" } },
  }),
];

const DECIDED: TaskEvent[] = [
  ...ASK,
  event(2, "approval_decided", {
    approval_id: "ap-1",
    decision: "approved",
    decided_at: 2_000,
  }),
];

type FakeStream = {
  source: StreamSource;
  connections: Array<{ push(chunk: string): void; end(): void }>;
};

/** The stream seam from `threadModel.test.ts`, trimmed to what this suite uses. */
function fakeStream(): FakeStream {
  const connections: Array<{ push(chunk: string): void; end(): void }> = [];
  const queues: Array<{
    push(chunk: string): void;
    end(): void;
    iterable: AsyncIterable<string>;
  }> = [];
  return {
    connections,
    source: {
      async open(): Promise<StreamConnection> {
        const queue = chunkQueue();
        queues.push(queue);
        connections.push({ push: queue.push, end: queue.end });
        return { status: 200, chunks: queue.iterable };
      },
    },
  };
}

function chunkQueue(): {
  push(chunk: string): void;
  end(): void;
  iterable: AsyncIterable<string>;
} {
  const pending: string[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  return {
    push(chunk) {
      pending.push(chunk);
      wake?.();
      wake = null;
    },
    end() {
      done = true;
      wake?.();
      wake = null;
    },
    iterable: {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<string>> {
            while (pending.length === 0 && !done) {
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
            if (pending.length > 0) return { value: pending.shift()!, done: false };
            return { value: undefined, done: true };
          },
        };
      },
    },
  };
}

function frame(value: TaskEvent): string {
  return `event: event\ndata: ${JSON.stringify({ kind: "event", data: value })}\n\n`;
}

const immediate = (run: () => void): (() => void) => {
  queueMicrotask(run);
  return () => undefined;
};

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

type Reply = { status?: number; body: unknown };
type Router = (url: string) => Reply | Promise<Reply>;

function routedFetch(route: Router): typeof fetch {
  return jest.fn(async (input: string) => {
    const reply = await route(input);
    return ok(reply.body, reply.status ?? 200);
  }) as unknown as typeof fetch;
}

function liveThread(
  fetchImpl: typeof fetch,
  source: StreamSource,
  extra: Partial<ThreadOptions> = {},
) {
  return createThread({
    origin: ORIGIN,
    token: TOKEN,
    taskId: TASK_ID,
    fetchImpl,
    source,
    schedule: immediate,
    ...extra,
  });
}

function eventsFetch(events: TaskEvent[]): typeof fetch {
  return routedFetch((url) =>
    url.includes("/events") ? { body: events } : { body: task() },
  );
}

describe("KIN-MOBILE-001 §6 decided approvals in the thread model", () => {
  it("KIN-MOBILE-001 §6: a read after a decision carries the decided approval", async () => {
    const model = liveThread(eventsFetch(DECIDED), fakeStream().source);

    await model.load();

    const decided = model.getState().decidedApprovals;
    expect(decided).toHaveLength(1);
    expect(decided?.[0]?.id).toBe("ap-1");
    expect(decided?.[0]?.decision).toBe("approved");
  });

  it("KIN-MOBILE-001 §6: a request with no decision is not decided", async () => {
    const model = liveThread(eventsFetch(ASK), fakeStream().source);

    await model.load();

    expect(model.getState().decidedApprovals).toEqual([]);
  });

  it("KIN-MOBILE-001 §6: a decision on the live stream lands without a reload", async () => {
    const fake = fakeStream();
    const model = liveThread(eventsFetch(ASK), fake.source);
    await model.start();
    expect(model.getState().decidedApprovals).toEqual([]);

    fake.connections[0]!.push(
      frame(
        event(2, "approval_decided", {
          approval_id: "ap-1",
          decision: "denied",
          decided_at: 2_000,
        }),
      ),
    );
    await settle();

    const decided = model.getState().decidedApprovals;
    expect(decided).toHaveLength(1);
    expect(decided?.[0]?.id).toBe("ap-1");
    expect(decided?.[0]?.decision).toBe("denied");
  });

  it("KIN-MOBILE-001 §6: a replaced timeline drops the decided set", async () => {
    const fake = fakeStream();
    const model = liveThread(eventsFetch(DECIDED), fake.source);
    await model.start();
    expect(model.getState().decidedApprovals).toHaveLength(1);

    // A retry rewrote the tail at a new epoch: the old events, and the
    // decisions they carried, no longer belong to this timeline.
    fake.connections[0]!.push(
      frame({ ...event(1, "task_started"), event_epoch: 1 }),
    );
    await settle();

    expect(model.getState().decidedApprovals).toEqual([]);
  });
});
