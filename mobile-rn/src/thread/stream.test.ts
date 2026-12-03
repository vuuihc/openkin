import { describe, expect, it, jest } from "@jest/globals";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import {
  createFetchStreamSource,
  eventFromFrame,
  eventsStreamUrl,
  SSE_MAX_BARREN_ATTEMPTS,
  startTaskStream,
  type StreamConnection,
  type StreamRequest,
  type StreamSource,
} from "./stream";

/**
 * KIN-MOBILE-001 R4 — the stream's identity and bounds.
 *
 * These are the R4 acceptance rows that are protocol, not screen: a chunk is
 * applied once, a reconnect resumes after the last seq, a closed stream's late
 * chunk is dropped, and a stalled stream reports offline instead of hanging.
 */

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";

function event(seq: number, type = "message", payload: TaskEvent["payload"] = {}): TaskEvent {
  return {
    task_id: TASK_ID,
    event_epoch: 0,
    seq,
    ts: 1_000 + seq,
    type,
    payload,
  };
}

function frame(value: TaskEvent): string {
  return `event: event\ndata: ${JSON.stringify({ kind: "event", data: value })}\n\n`;
}

type ChunkQueue = {
  iterable: AsyncIterable<string>;
  push(chunk: string): void;
  end(): void;
};

function chunkQueue(): ChunkQueue {
  const pending: string[] = [];
  let waiting: ((result: IteratorResult<string>) => void) | null = null;
  let ended = false;
  return {
    iterable: {
      [Symbol.asyncIterator](): AsyncIterator<string> {
        return {
          next(): Promise<IteratorResult<string>> {
            if (pending.length > 0) {
              return Promise.resolve({ done: false, value: pending.shift() as string });
            }
            if (ended) return Promise.resolve({ done: true, value: undefined });
            return new Promise((resolve) => {
              waiting = resolve;
            });
          },
        };
      },
    },
    push(chunk) {
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ done: false, value: chunk });
        return;
      }
      pending.push(chunk);
    },
    end() {
      ended = true;
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve({ done: true, value: undefined });
      }
    },
  };
}

type FakeStream = {
  source: StreamSource;
  requests: StreamRequest[];
  connections: Array<{ push(chunk: string): void; end(): void }>;
  failOpen(): void;
};

function fakeStream(): FakeStream {
  const requests: StreamRequest[] = [];
  const connections: Array<{ push(chunk: string): void; end(): void }> = [];
  let failing = false;
  return {
    requests,
    connections,
    failOpen() {
      failing = true;
    },
    source: {
      async open(request): Promise<StreamConnection> {
        requests.push(request);
        if (failing) throw new Error("unreachable");
        const queue = chunkQueue();
        connections.push({ push: queue.push, end: queue.end });
        return { status: 200, chunks: queue.iterable };
      },
    },
  };
}

/** Retries run on the microtask queue so a test never waits on wall clock. */
const immediate = (run: () => void): (() => void) => {
  queueMicrotask(run);
  return () => undefined;
};

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

describe("KIN-MOBILE-001 R4 stream", () => {
  it("KIN-MOBILE-001 R4: reads only this task's event frames", () => {
    const mine = event(3);
    const other = { ...event(4), task_id: "task-2" };

    expect(eventFromFrame(frame(mine), TASK_ID)).toEqual(mine);
    expect(eventFromFrame(frame(other), TASK_ID)).toBeNull();
    expect(eventFromFrame(": ping\n\n", TASK_ID)).toBeNull();
  });

  it("KIN-MOBILE-001 R4: a duplicate seq is applied once", async () => {
    const fake = fakeStream();
    const seen: TaskEvent[] = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: (value) => seen.push(value),
    });
    await settle();

    fake.connections[0].push(frame(event(3)));
    fake.connections[0].push(frame(event(3)));
    await settle();

    expect(seen.map((value) => value.seq)).toEqual([3]);
    stream.stop();
  });

  it("KIN-MOBILE-001 R4: a reconnect resumes after the last applied seq", async () => {
    const fake = fakeStream();
    const seen: TaskEvent[] = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: (value) => seen.push(value),
      schedule: immediate,
    });
    await settle();

    fake.connections[0].push(frame(event(1)));
    fake.connections[0].push(frame(event(2)));
    await settle();
    fake.connections[0].end();
    await settle();

    expect(seen.map((value) => value.seq)).toEqual([1, 2]);
    expect(fake.requests.length).toBeGreaterThanOrEqual(2);
    expect(fake.requests[1].afterSeq).toBe(2);
    expect(fake.requests[1].url).toBe(`${eventsStreamUrl(ORIGIN)}?after_seq=2`);

    // The resumed connection replays an applied seq; it must not redraw it.
    fake.connections[1].push(frame(event(2)));
    fake.connections[1].push(frame(event(3)));
    await settle();
    expect(seen.map((value) => value.seq)).toEqual([1, 2, 3]);
    stream.stop();
  });

  it("KIN-MOBILE-001 R4: a snapshot resume drops a replayed seq at epoch 0", async () => {
    // A caller holding a snapshot starts at `afterSeq: 2`. The first live
    // event carries `event_epoch: 0`, the contract's first epoch; it must not
    // be mistaken for a rewritten tail that resets the cursor to 0.
    const fake = fakeStream();
    const seen: TaskEvent[] = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      afterSeq: 2,
      onEvent: (value) => seen.push(value),
    });
    await settle();

    expect(fake.requests[0].afterSeq).toBe(2);
    expect(stream.lastSeq()).toBe(2);
    fake.connections[0].push(frame(event(2)));
    fake.connections[0].push(frame(event(3)));
    await settle();

    expect(seen.map((value) => value.seq)).toEqual([3]);
    expect(stream.lastSeq()).toBe(3);
    stream.stop();
  });

  it("KIN-MOBILE-001 R4: a chunk from a closed stream's generation is dropped", async () => {
    const fake = fakeStream();
    const seen: TaskEvent[] = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: (value) => seen.push(value),
    });
    await settle();
    const connection = fake.connections[0];

    stream.stop();
    connection.push(frame(event(9)));
    await settle();

    expect(seen).toEqual([]);
  });

  it("KIN-MOBILE-001 R4: gives up after the reconnect cap and reports offline", async () => {
    // Every open rejects, so the cap is the only thing that ends the loop.
    // The count is pinned literally, not from RECONNECT_MAX_ATTEMPTS: the
    // contract is the number the caller experiences (1 initial open + 5
    // retries), so weakening the constant must turn this red.
    const opens: StreamRequest[] = [];
    const source: StreamSource = {
      async open(request): Promise<StreamConnection> {
        opens.push(request);
        throw new Error("unreachable");
      },
    };
    const statuses: string[] = [];
    const onReconnect = jest.fn();
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source,
      onEvent: () => undefined,
      onStatus: (status) => statuses.push(status),
      onReconnect,
      schedule: immediate,
    });
    await settle();
    stream.stop();

    expect(opens).toHaveLength(6);
    expect(onReconnect).not.toHaveBeenCalled();
    expect(statuses[statuses.length - 1]).toBe("offline");
  });

  it("KIN-MOBILE-001 R4: a stalled stream hits its bound and reports offline", async () => {
    // Accepts the connection and never writes a byte.
    const hangingFetch = jest.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const statuses: string[] = [];
    const source = createFetchStreamSource({
      fetchImpl: hangingFetch as unknown as typeof fetch,
      firstByteTimeoutMs: 20,
    });

    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source,
      onEvent: () => undefined,
      onStatus: (status) => statuses.push(status),
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 1 },
      schedule: immediate,
    });

    const deadline = Date.now() + 2_000;
    while (!statuses.includes("offline") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    stream.stop();

    expect(statuses).toContain("offline");
  });
});

/**
 * KIN-MOBILE-002 §3 慢 — the running round's activity line reads the task row
 * the daemon republishes after every usage event. The stream is where that
 * frame enters the phone, so the identity filter lives here, beside the event
 * filter: only this task's row may move this conversation's count.
 */
describe("KIN-MOBILE-002 §3 慢 stream task rows", () => {
  function task(overrides: Partial<Task> = {}): Task {
    return {
      id: TASK_ID,
      title: "A conversation",
      agent: "kin",
      cwd: "/work",
      prompt: "hello",
      model: "model-x",
      status: "running",
      tokens_in: 1200,
      tokens_out: 345,
      created_at: 1,
      event_epoch: 0,
      ...overrides,
    };
  }

  function taskFrame(value: Task): string {
    return `event: task_update\ndata: ${JSON.stringify({ kind: "task_update", data: value })}\n\n`;
  }

  it("KIN-MOBILE-002 §3 慢: a task_update frame for this task reaches onTask", async () => {
    const fake = fakeStream();
    const seen: Task[] = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: () => undefined,
      onTask: (value) => seen.push(value),
    });
    await settle();

    fake.connections[0].push(taskFrame(task({ tokens_in: 1200, tokens_out: 345 })));
    await settle();

    expect(seen).toHaveLength(1);
    expect(seen[0]?.tokens_in).toBe(1200);
    expect(seen[0]?.tokens_out).toBe(345);
    stream.stop();
  });

  it("KIN-MOBILE-002 §3 慢: a task_update frame for another task is dropped", async () => {
    const fake = fakeStream();
    const seen: Task[] = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: () => undefined,
      onTask: (value) => seen.push(value),
    });
    await settle();

    fake.connections[0].push(taskFrame(task({ tokens_in: 1200, tokens_out: 345 })));
    fake.connections[0].push(
      taskFrame(task({ id: "task-2", tokens_in: 9000, tokens_out: 9000 })),
    );
    await settle();

    // The positive half reddens on the missing wiring; the assertion on the
    // id is what a filter that accepts every row fails.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.id).toBe(TASK_ID);
    expect(seen[0]?.tokens_in).toBe(1200);
    stream.stop();
  });
});

describe("R-rn-stream-stability stream health", () => {
  /**
   * A buffering proxy: the response headers arrive, the body read never
   * resolves, and only the stream's own first-byte bound ends the attempt.
   */
  function bufferedFetch() {
    const opens: RequestInit[] = [];
    const impl = jest.fn((_url: string, init?: RequestInit) => {
      opens.push(init ?? {});
      return Promise.resolve({
        status: 200,
        body: {
          getReader() {
            return {
              read: () =>
                new Promise((_resolve, reject) => {
                  init?.signal?.addEventListener("abort", () =>
                    reject(new Error("aborted")),
                  );
                }),
              cancel: async () => undefined,
            };
          },
        },
      } as unknown as Response);
    });
    return { impl: impl as unknown as typeof fetch, opens };
  }

  it("R-rn-stream-stability: headers without bytes never report connected and hand over after two attempts", async () => {
    const { impl, opens } = bufferedFetch();
    const statuses: string[] = [];
    const unavailable = jest.fn();
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: createFetchStreamSource({
        fetchImpl: impl,
        firstByteTimeoutMs: 20,
      }),
      onEvent: () => undefined,
      onStatus: (status) => statuses.push(status),
      onUnavailable: unavailable,
      schedule: immediate,
      backoff: { baseMs: 1, maxMs: 1 },
    });

    const deadline = Date.now() + 2_000;
    while (unavailable.mock.calls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    stream.stop();

    // Accepted is not connected: no byte ever arrived, so the stream must
    // never claim it is live (`connected` would clear the offline sentence in
    // the model and hide a dead transport).
    expect(statuses).not.toContain("connected");
    // The fallback owns the network state now; the stream does not also
    // declare itself offline and paint a second, competing banner.
    expect(statuses).not.toContain("offline");
    // Two accepted-but-barren attempts are the evidence; a third retry would
    // be retrying a buffering proxy that cannot heal.
    expect(opens).toHaveLength(2);
    expect(unavailable).toHaveBeenCalledTimes(1);
  });

  it("R-rn-stream-stability: connected is published only when the first byte arrives", async () => {
    const fake = fakeStream();
    const statuses: string[] = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: () => undefined,
      onStatus: (status) => statuses.push(status),
    });
    await settle();

    expect(fake.requests).toHaveLength(1);
    expect(statuses).toEqual(["connecting"]);

    fake.connections[0].push(": ping\n\n");
    await settle();

    expect(statuses).toEqual(["connecting", "connected"]);
    stream.stop();
  });

  it("R-rn-stream-stability: an accepted stream that delivers no bytes twice is non-viable", async () => {
    // No fetch source here: the attempt itself is the evidence. A 200 that
    // ends without a byte (or hangs until the reader's own bound) is barren.
    const opens: StreamRequest[] = [];
    const source: StreamSource = {
      async open(request): Promise<StreamConnection> {
        opens.push(request);
        return { status: 200, chunks: (async function* empty() {})() };
      },
    };
    const statuses: string[] = [];
    const unavailable = jest.fn();
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source,
      onEvent: () => undefined,
      onStatus: (status) => statuses.push(status),
      onUnavailable: unavailable,
      schedule: immediate,
      backoff: { baseMs: 1, maxMs: 1 },
    });
    await settle();
    stream.stop();

    expect(opens).toHaveLength(2);
    expect(unavailable).toHaveBeenCalledTimes(1);
    expect(statuses).toEqual(["connecting", "connecting"]);
  });

  it("R-rn-stream-stability: a silent reconnect after bytes stays a retry, not a barren stream", async () => {
    const fake = fakeStream();
    const retries: Array<() => void> = [];
    const schedule = (run: () => void): (() => void) => {
      retries.push(run);
      return () => undefined;
    };
    const unavailable = jest.fn();
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: () => undefined,
      onUnavailable: unavailable,
      schedule,
      backoff: { baseMs: 1, maxMs: 1 },
    });
    await settle();

    fake.connections[0].push(frame(event(1)));
    await settle();
    fake.connections[0].end();
    await settle();
    expect(retries).toHaveLength(1);

    // Two accepted reconnects then close without a byte. A slow network can
    // do exactly this; because this stream already delivered bytes, neither
    // one is evidence of a buffering proxy.
    retries.shift()?.();
    await settle();
    fake.connections[1].end();
    await settle();
    expect(retries).toHaveLength(1);

    retries.shift()?.();
    await settle();
    fake.connections[2].end();
    await settle();

    expect(unavailable).not.toHaveBeenCalled();
    expect(retries).toHaveLength(1);
    stream.stop();
  });

  it("R-rn-stream-stability: a retry reports how many attempts already failed", async () => {
    const fake = fakeStream();
    const reconnects: Array<[number, number]> = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: () => undefined,
      onReconnect: (afterSeq, failedAttempts) =>
        reconnects.push([afterSeq, failedAttempts]),
      schedule: immediate,
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 3 },
    });
    await settle();
    fake.connections[0].push(frame(event(2)));
    await settle();

    fake.failOpen();
    fake.connections[0].end();
    await settle();

    // The first retry after a delivered byte is the transient case the model
    // keeps quiet (0); the next one follows a failed attempt (1) and may say
    // so. The stream reports the fact; the model owns the sentence.
    expect(reconnects[0]).toEqual([2, 0]);
    expect(reconnects[1]?.[1]).toBe(1);
    stream.stop();
  });
});

describe("R-rn-reconnect-band-starvation starved attempts", () => {
  it("R-rn-reconnect-band-starvation: a connection starved of bytes counts toward the reported failed attempts", async () => {
    const fake = fakeStream();
    const reconnects: Array<[number, number]> = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: () => undefined,
      onReconnect: (afterSeq, failedAttempts) =>
        reconnects.push([afterSeq, failedAttempts]),
      schedule: immediate,
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 5 },
    });
    await settle();
    fake.connections[0].push(frame(event(2)));
    await settle();

    // One drop, then two attempts that are accepted (2xx) and deliver no
    // byte: a proxy buffering the response, not a stream that closed.
    fake.connections[0].end();
    await settle();
    expect(reconnects[0]).toEqual([2, 0]);
    fake.connections[1].end();
    await settle();

    // The attachment: the starved attempt before this retry is a failure the
    // person already waited through, so the retry reports it instead of
    // passing for another transient first retry.
    expect(reconnects[1]?.[1]).toBeGreaterThanOrEqual(1);

    // A real byte resets the streak: the next retry is transient again.
    fake.connections[2].push(frame(event(3)));
    await settle();
    fake.connections[2].end();
    await settle();
    expect(reconnects[2]).toEqual([3, 0]);
    stream.stop();
  });

  it("R-rn-reconnect-band-starvation: a connected stream reports the retry after its first silent attempt", async () => {
    // #986's stall shape: the stream was connected and applying bytes, then
    // the network starved it. The first retry after the drop is the transient
    // blip #971/#983 keep quiet; the retry after that first silent attempt is
    // the second retry, and the stream reports the failure it proves.
    const fake = fakeStream();
    const reconnects: Array<[number, number]> = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: fake.source,
      onEvent: () => undefined,
      onReconnect: (afterSeq, failedAttempts) =>
        reconnects.push([afterSeq, failedAttempts]),
      schedule: immediate,
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 5 },
    });
    await settle();
    fake.connections[0].push(frame(event(2)));
    await settle();
    fake.connections[0].end();
    await settle();
    expect(reconnects[0]).toEqual([2, 0]);

    // Accepted, then starved: this attempt is the evidence the model was
    // missing, so the retry that follows it must not pass for a first retry.
    fake.connections[1].end();
    await settle();
    expect(reconnects[1]).toEqual([2, 1]);
    stream.stop();
  });

  it("R-rn-reconnect-band-starvation: a starved attempt still stops at the stream's own bounds", async () => {
    // Every attempt is accepted and silent: the stream still hands over to
    // the caller's fallback after SSE_MAX_BARREN_ATTEMPTS, exactly as before.
    const opens: StreamRequest[] = [];
    const source: StreamSource = {
      async open(request): Promise<StreamConnection> {
        opens.push(request);
        return { status: 200, chunks: (async function* empty() {})() };
      },
    };
    const unavailable = jest.fn();
    const reported: number[] = [];
    const stream = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source,
      onEvent: () => undefined,
      onUnavailable: unavailable,
      onReconnect: (_afterSeq, failedAttempts) => reported.push(failedAttempts),
      schedule: immediate,
      backoff: { baseMs: 1, maxMs: 1 },
    });
    await settle();
    stream.stop();
    expect(opens).toHaveLength(SSE_MAX_BARREN_ATTEMPTS);
    expect(unavailable).toHaveBeenCalledTimes(1);
    // A stream that never connected still reports the accepted-but-silent
    // attempt before its one retry: that retry is a real failure, not a
    // transient first one, so the model has a fact to paint.
    expect(reported).toEqual([1]);

    // An opens-never-answer stream keeps its reconnect cap and its give-up.
    const rejecting: StreamSource = {
      async open(): Promise<StreamConnection> {
        throw new Error("unreachable");
      },
    };
    const statuses: string[] = [];
    const reconnects: number[] = [];
    const capped = startTaskStream({
      origin: ORIGIN,
      token: "token",
      taskId: TASK_ID,
      source: rejecting,
      onEvent: () => undefined,
      onStatus: (status) => statuses.push(status),
      onReconnect: (_afterSeq, failedAttempts) => reconnects.push(failedAttempts),
      schedule: immediate,
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 3 },
    });
    await settle();
    capped.stop();
    expect(statuses[statuses.length - 1]).toBe("offline");
    // A stream that never got a response has nothing to resume, so it never
    // reports a reconnect; only the accepted-but-silent shape counts.
    expect(reconnects).toEqual([]);
  });
});

describe("R-rn-hub-signin stream auth", () => {
  function recording() {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const impl = jest.fn(async (input: string, init?: RequestInit) => {
      calls.push({ url: input, init: init ?? {} });
      return {
        status: 200,
        body: {
          getReader() {
            return {
              read: async () => ({ done: true, value: undefined }),
              cancel: async () => undefined,
            };
          },
        },
      } as unknown as Response;
    });
    return { impl: impl as unknown as typeof fetch, calls };
  }

  async function open(
    impl: typeof fetch,
    request: Pick<StreamRequest, "session">,
  ): Promise<void> {
    const source = createFetchStreamSource({ fetchImpl: impl });
    const connection = await source.open({
      url: eventsStreamUrl(ORIGIN),
      afterSeq: 0,
      signal: new AbortController().signal,
      ...request,
    });
    // Drain the empty body so the stream's cleanup runs before the assertion.
    for await (const _chunk of connection.chunks) {
      // no chunks in the fixture
    }
  }

  it("R-rn-hub-signin: a node session streams with the bearer header", async () => {
    const { impl, calls } = recording();

    await open(impl, {
      session: { kind: "node", origin: ORIGIN, token: "fixture-token-not-real" },
    });

    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer fixture-token-not-real");
    expect(calls[0].init.credentials).toBeUndefined();
  });

  it("R-rn-hub-signin: a hub session streams with the cookie and no bearer", async () => {
    const { impl, calls } = recording();

    await open(impl, { session: { kind: "hub", origin: ORIGIN } });

    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
    expect(calls[0].init.credentials).toBe("include");
  });
});
