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

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";

const event = (seq: number, type = "message", payload: TaskEvent["payload"] = {}): TaskEvent => ({
  task_id: TASK_ID,
  event_epoch: 0,
  seq,
  ts: 1_000 + seq,
  type,
  payload,
});
const frame = (v: TaskEvent): string => `event: event\ndata: ${JSON.stringify({ kind: "event", data: v })}\n\n`;
const task = (overrides: Partial<Task> = {}): Task => ({
  id: TASK_ID, title: "A conversation", agent: "kin", cwd: "/work", prompt: "hello", model: "model-x",
  status: "running", tokens_in: 1200, tokens_out: 345, created_at: 1, event_epoch: 0, ...overrides,
});
const taskFrame = (v: Task): string => `event: task_update\ndata: ${JSON.stringify({ kind: "task_update", data: v })}\n\n`;

function chunkQueue() {
  const pending: string[] = [];
  let waiting: ((r: IteratorResult<string>) => void) | null = null;
  let ended = false;
  return {
    iterable: {
      [Symbol.asyncIterator]: (): AsyncIterator<string> => ({
        next: () => {
          if (pending.length > 0) return Promise.resolve({ done: false, value: pending.shift()! });
          if (ended) return Promise.resolve({ done: true, value: undefined });
          return new Promise((r) => { waiting = r; });
        },
      }),
    },
    push(c: string) {
      if (waiting) { const r = waiting; waiting = null; r({ done: false, value: c }); }
      else pending.push(c);
    },
    end() {
      ended = true;
      if (waiting) { const r = waiting; waiting = null; r({ done: true, value: undefined }); }
    },
  };
}

function fakeStream(mode: "normal" | "empty" | "reject" = "normal") {
  const requests: StreamRequest[] = [];
  const connections: Array<{ push(chunk: string): void; end(): void }> = [];
  let failing = mode === "reject";
  return {
    requests,
    connections,
    failOpen() { failing = true; },
    source: {
      async open(request): Promise<StreamConnection> {
        requests.push(request);
        if (failing) throw new Error("unreachable");
        if (mode === "empty") return { status: 200, chunks: (async function* () {})() };
        const q = chunkQueue();
        connections.push({ push: q.push, end: q.end });
        return { status: 200, chunks: q.iterable };
      },
    } satisfies StreamSource,
  };
}

const immediate = (run: () => void): (() => void) => (queueMicrotask(run), () => undefined);
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0));
}
async function waitUntil(pred: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!pred() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
}

describe("KIN-MOBILE-001 R4 stream", () => {
  it("KIN-MOBILE-001 R4: reads only this task's event frames", () => {
    const mine = event(3);
    expect(eventFromFrame(frame(mine), TASK_ID)).toEqual(mine);
    expect(eventFromFrame(frame({ ...event(4), task_id: "task-2" }), TASK_ID)).toBeNull();
    expect(eventFromFrame(": ping\n\n", TASK_ID)).toBeNull();
  });

  it("KIN-MOBILE-001 R4: duplicate seq applied once; reconnect resumes after last seq; snapshot resume drops replayed seq", async () => {
    const f1 = fakeStream();
    const seen1: TaskEvent[] = [];
    const s1 = startTaskStream({ origin: ORIGIN, token: "token", taskId: TASK_ID, source: f1.source, onEvent: (v) => seen1.push(v), schedule: immediate });
    await settle();
    f1.connections[0].push(frame(event(1)));
    f1.connections[0].push(frame(event(1)));
    f1.connections[0].push(frame(event(2)));
    await settle();
    f1.connections[0].end();
    await settle();
    expect(seen1.map((v) => v.seq)).toEqual([1, 2]);
    expect(f1.requests[1].afterSeq).toBe(2);
    expect(f1.requests[1].url).toBe(`${eventsStreamUrl(ORIGIN)}?after_seq=2`);
    f1.connections[1].push(frame(event(2)));
    f1.connections[1].push(frame(event(3)));
    await settle();
    expect(seen1.map((v) => v.seq)).toEqual([1, 2, 3]);
    s1.stop();

    const f2 = fakeStream();
    const seen2: TaskEvent[] = [];
    const s2 = startTaskStream({ origin: ORIGIN, token: "token", taskId: TASK_ID, source: f2.source, afterSeq: 2, onEvent: (v) => seen2.push(v) });
    await settle();
    expect(f2.requests[0].afterSeq).toBe(2);
    expect(s2.lastSeq()).toBe(2);
    f2.connections[0].push(frame(event(2)));
    f2.connections[0].push(frame(event(3)));
    await settle();
    expect(seen2.map((v) => v.seq)).toEqual([3]);
    expect(s2.lastSeq()).toBe(3);
    s2.stop();
  });

  it("KIN-MOBILE-001 R4: chunk from closed generation is dropped", async () => {
    const fake = fakeStream();
    const seen: TaskEvent[] = [];
    const stream = startTaskStream({ origin: ORIGIN, token: "token", taskId: TASK_ID, source: fake.source, onEvent: (v) => seen.push(v) });
    await settle();
    const conn = fake.connections[0];
    stream.stop();
    conn.push(frame(event(9)));
    await settle();
    expect(seen).toEqual([]);
  });

  it("KIN-MOBILE-001 R4: gives up after reconnect cap or stalled open and reports offline", async () => {
    const rej = fakeStream("reject");
    const statuses1: string[] = [];
    const onReconnect = jest.fn();
    const s1 = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID, source: rej.source,
      onEvent: () => undefined, onStatus: (s) => statuses1.push(s), onReconnect, schedule: immediate,
    });
    await settle();
    s1.stop();
    expect(rej.requests).toHaveLength(6);
    expect(onReconnect).not.toHaveBeenCalled();
    expect(statuses1[statuses1.length - 1]).toBe("offline");

    const hangingFetch = jest.fn((_u: string, init?: RequestInit) =>
      new Promise<Response>((_r, reject) => { init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))); }),
    );
    const statuses2: string[] = [];
    const s2 = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID,
      source: createFetchStreamSource({ fetchImpl: hangingFetch as unknown as typeof fetch, firstByteTimeoutMs: 20 }),
      onEvent: () => undefined, onStatus: (s) => statuses2.push(s),
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 1 }, schedule: immediate,
    });
    await waitUntil(() => statuses2.includes("offline"));
    s2.stop();
    expect(statuses2).toContain("offline");
  });
});

describe("KIN-MOBILE-002 §3 慢 stream task rows", () => {
  it("KIN-MOBILE-002 §3 慢: task_update delivers only this task's rows to onTask", async () => {
    const fake = fakeStream();
    const seen: Task[] = [];
    const stream = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID, source: fake.source,
      onEvent: () => undefined, onTask: (v) => seen.push(v),
    });
    await settle();
    fake.connections[0].push(taskFrame(task()));
    fake.connections[0].push(taskFrame(task({ id: "task-2", tokens_in: 9000, tokens_out: 9000 })));
    await settle();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ id: TASK_ID, tokens_in: 1200, tokens_out: 345 });
    stream.stop();
  });
});

describe("R-rn-stream-stability stream health", () => {
  it("R-rn-stream-stability: headers without bytes never report connected and hand over after two attempts", async () => {
    const opens: RequestInit[] = [];
    const impl = jest.fn((_u: string, init?: RequestInit) => {
      opens.push(init ?? {});
      return Promise.resolve({
        status: 200,
        body: {
          getReader: () => ({
            read: () => new Promise((_r, reject) => { init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))); }),
            cancel: async () => undefined,
          }),
        },
      } as unknown as Response);
    });
    const statuses: string[] = [];
    const unavailable = jest.fn();
    const stream = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID,
      source: createFetchStreamSource({ fetchImpl: impl as unknown as typeof fetch, firstByteTimeoutMs: 20 }),
      onEvent: () => undefined, onStatus: (s) => statuses.push(s), onUnavailable: unavailable,
      schedule: immediate, backoff: { baseMs: 1, maxMs: 1 },
    });
    await waitUntil(() => unavailable.mock.calls.length > 0);
    stream.stop();
    expect(statuses).not.toContain("connected");
    expect(statuses).not.toContain("offline");
    expect(opens).toHaveLength(2);
    expect(unavailable).toHaveBeenCalledTimes(1);
  });

  it("R-rn-stream-stability: connected requires first byte; two empty opens trigger unavailable", async () => {
    const fake = fakeStream();
    const statuses: string[] = [];
    const s1 = startTaskStream({ origin: ORIGIN, token: "token", taskId: TASK_ID, source: fake.source, onEvent: () => undefined, onStatus: (s) => statuses.push(s) });
    await settle();
    expect(statuses).toEqual(["connecting"]);
    fake.connections[0].push(": ping\n\n");
    await settle();
    expect(statuses).toEqual(["connecting", "connected"]);
    s1.stop();

    const empty = fakeStream("empty");
    const s2Statuses: string[] = [];
    const unavailable = jest.fn();
    const s2 = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID, source: empty.source,
      onEvent: () => undefined, onStatus: (s) => s2Statuses.push(s), onUnavailable: unavailable,
      schedule: immediate, backoff: { baseMs: 1, maxMs: 1 },
    });
    await settle();
    s2.stop();
    expect(empty.requests).toHaveLength(2);
    expect(unavailable).toHaveBeenCalledTimes(1);
    expect(s2Statuses).toEqual(["connecting", "connecting"]);
  });

  it("R-rn-stream-stability: silent reconnect after bytes stays a retry; failed retry reports count", async () => {
    const fake = fakeStream();
    const retries: Array<() => void> = [];
    const unavailable = jest.fn();
    const s1 = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID, source: fake.source,
      onEvent: () => undefined, onUnavailable: unavailable,
      schedule: (r) => (retries.push(r), () => undefined), backoff: { baseMs: 1, maxMs: 1 },
    });
    await settle();
    fake.connections[0].push(frame(event(1)));
    await settle();
    fake.connections[0].end();
    await settle();
    retries.shift()?.(); await settle();
    fake.connections[1].end(); await settle();
    retries.shift()?.(); await settle();
    fake.connections[2].end(); await settle();
    expect(unavailable).not.toHaveBeenCalled();
    expect(retries).toHaveLength(1);
    s1.stop();

    const fake2 = fakeStream();
    const reconnects: Array<[number, number]> = [];
    const s2 = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID, source: fake2.source,
      onEvent: () => undefined, onReconnect: (seq, failed) => reconnects.push([seq, failed]),
      schedule: immediate, backoff: { baseMs: 1, maxMs: 1, maxAttempts: 3 },
    });
    await settle();
    fake2.connections[0].push(frame(event(2)));
    await settle();
    fake2.failOpen();
    fake2.connections[0].end();
    await settle();
    expect(reconnects[0]).toEqual([2, 0]);
    expect(reconnects[1]?.[1]).toBe(1);
    s2.stop();
  });
});

describe("R-rn-reconnect-band-starvation starved attempts", () => {
  it("R-rn-reconnect-band-starvation: starved attempt increments failed count and real byte resets streak", async () => {
    const fake = fakeStream();
    const reconnects: Array<[number, number]> = [];
    const stream = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID, source: fake.source,
      onEvent: () => undefined, onReconnect: (seq, failed) => reconnects.push([seq, failed]),
      schedule: immediate, backoff: { baseMs: 1, maxMs: 1, maxAttempts: 5 },
    });
    await settle();
    fake.connections[0].push(frame(event(2)));
    await settle();
    fake.connections[0].end();
    await settle();
    expect(reconnects[0]).toEqual([2, 0]);
    fake.connections[1].end();
    await settle();
    expect(reconnects[1]).toEqual([2, 1]);

    fake.connections[2].push(frame(event(3)));
    await settle();
    fake.connections[2].end();
    await settle();
    expect(reconnects[2]).toEqual([3, 0]);
    stream.stop();
  });

  it("R-rn-reconnect-band-starvation: barren attempts stop at SSE_MAX_BARREN_ATTEMPTS; rejecting opens stop at maxAttempts", async () => {
    const empty = fakeStream("empty");
    const unavailable = jest.fn();
    const reported: number[] = [];
    const s1 = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID, source: empty.source,
      onEvent: () => undefined, onUnavailable: unavailable,
      onReconnect: (_seq, failed) => reported.push(failed),
      schedule: immediate, backoff: { baseMs: 1, maxMs: 1 },
    });
    await settle();
    s1.stop();
    expect(empty.requests).toHaveLength(SSE_MAX_BARREN_ATTEMPTS);
    expect(unavailable).toHaveBeenCalledTimes(1);
    expect(reported).toEqual([1]);

    const rej = fakeStream("reject");
    const statuses: string[] = [];
    const reconnects: number[] = [];
    const s2 = startTaskStream({
      origin: ORIGIN, token: "token", taskId: TASK_ID, source: rej.source,
      onEvent: () => undefined, onStatus: (s) => statuses.push(s),
      onReconnect: (_seq, failed) => reconnects.push(failed),
      schedule: immediate, backoff: { baseMs: 1, maxMs: 1, maxAttempts: 3 },
    });
    await settle();
    s2.stop();
    expect(statuses[statuses.length - 1]).toBe("offline");
    expect(reconnects).toEqual([]);
  });
});

describe("R-rn-hub-signin stream auth", () => {
  it.each([
    {
      label: "node session uses bearer header",
      session: { kind: "node", origin: ORIGIN, token: "fixture-token-not-real" } as const,
      auth: "Bearer fixture-token-not-real",
      credentials: undefined,
    },
    {
      label: "hub session uses cookie and no bearer",
      session: { kind: "hub", origin: ORIGIN } as const,
      auth: undefined,
      credentials: "include",
    },
  ])("R-rn-hub-signin: $label", async ({ session, auth, credentials }) => {
    const calls: Array<{ init: RequestInit }> = [];
    const impl = jest.fn(async (_input: string, init?: RequestInit) => {
      calls.push({ init: init ?? {} });
      return {
        status: 200,
        body: { getReader: () => ({ read: async () => ({ done: true, value: undefined }), cancel: async () => undefined }) },
      } as unknown as Response;
    }) as unknown as typeof fetch;
    const conn = await createFetchStreamSource({ fetchImpl: impl }).open({
      url: eventsStreamUrl(ORIGIN), afterSeq: 0, signal: new AbortController().signal, session,
    });
    for await (const _ of conn.chunks) { /* empty fixture */ }
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(auth);
    expect(calls[0].init.credentials).toBe(credentials);
  });
});
