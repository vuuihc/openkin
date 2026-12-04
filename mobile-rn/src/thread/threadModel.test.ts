import { describe, expect, it, jest } from "@jest/globals";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import {
  buildChatItems,
  groupIntoTurns,
  mergeProcessRuns,
  type Turn,
} from "../../../ui/src/components/chat/transcriptProjection";
import { createQueueMemory } from "./queueMemory";
import {
  createThread,
  loadThread,
  projectThread,
  type ThreadOptions,
  type ThreadState,
} from "./threadModel";
import type { StreamConnection, StreamRequest, StreamSource } from "./stream";

/**
 * KIN-MOBILE-001 R4 — the headless conversation model.
 *
 * The history row compares against the shared projection itself, not a
 * hand-written expectation: R4's contract is that the phone groups the
 * transcript exactly as the web console does. The live round (streamed
 * appends, send queue, stop row) drives the same model through the stream
 * seam the R4a transport exposes.
 */

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: TASK_ID,
    title: "A conversation",
    agent: "kin",
    cwd: "/work",
    prompt: "hello",
    model: "model-x",
    status: "running",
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

// A transcript with the two things the shared projection reads differently on
// either side of the terminal status: an intermediate reasoning note and a
// tool call. Running, the note is body text and the tool is its own card;
// settled, both fold into one process card.
const HISTORY: TaskEvent[] = [
  event(1, "message", {
    speaker: "user",
    role: "user",
    content: "run the tests",
    visibility: { user: true, task: true },
  }),
  event(2, "task_started"),
  event(3, "message", {
    speaker: "kin",
    role: "reasoning",
    content: [{ type: "text", text: "checking the failing suite" }],
    partial: true,
    phase: "progress",
  }),
  event(4, "tool_use", {
    speaker: "kin",
    tool_use_id: "call-1",
    name: "bash",
    input: { command: "npm test" },
    visibility: { user: true, task: true },
  }),
  event(5, "tool_result", {
    speaker: "kin",
    tool_use_id: "call-1",
    name: "bash",
    output: "ok",
    ok: true,
    visibility: { user: true, task: true },
  }),
  event(6, "message", {
    speaker: "kin",
    content: "all green",
    visibility: { user: true, task: true },
  }),
  event(7, "result", { is_error: false }),
];

/** A round that is still open: what the queue and stop rows act on. */
const RUNNING: TaskEvent[] = [
  event(1, "message", {
    speaker: "user",
    role: "user",
    content: "do it",
    visibility: { user: true, task: true },
  }),
  event(2, "task_started"),
  event(3, "message", {
    speaker: "kin",
    content: "working",
    visibility: { user: true, task: true },
  }),
];

function frame(value: TaskEvent): string {
  return `event: event\ndata: ${JSON.stringify({ kind: "event", data: value })}\n\n`;
}

/** The daemon's `task_update` frame: the row, republished after each usage event. */
function taskFrame(value: Task): string {
  return `event: task_update\ndata: ${JSON.stringify({ kind: "task_update", data: value })}\n\n`;
}

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

type Reply = { status?: number; body: unknown };
type Router = (url: string, init?: RequestInit) => Reply | Promise<Reply>;

function routedFetch(route: Router): typeof fetch {
  return jest.fn(async (input: string, init?: RequestInit) => {
    const reply = await route(input, init);
    return ok(reply.body, reply.status ?? 200);
  }) as unknown as typeof fetch;
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

type ChunkQueue = { iterable: AsyncIterable<string>; push(chunk: string): void; end(): void };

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
  connections: Array<{ push(chunk: string): void; end(): void }>;
  failOpen(): void;
  allowOpen(): void;
  /** Make every later open hang, so only the REST answer can settle a resume. */
  holdOpen(): void;
};

function fakeStream(): FakeStream {
  const connections: Array<{ push(chunk: string): void; end(): void }> = [];
  let failing = false;
  let held = false;
  return {
    connections,
    failOpen() {
      failing = true;
    },
    allowOpen() {
      failing = false;
    },
    holdOpen() {
      held = true;
    },
    source: {
      async open(): Promise<StreamConnection> {
        if (held) return new Promise<StreamConnection>(() => undefined);
        if (failing) throw new Error("unreachable");
        const queue = chunkQueue();
        connections.push({ push: queue.push, end: queue.end });
        return { status: 200, chunks: queue.iterable };
      },
    },
  };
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

/** The live-round model: the one task, the one fake stream, immediate retries. */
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

/**
 * The catch-up route a reconnect calls; RUNNING's high-water mark is seq 3.
 * `extra` may answer any URL first (a dynamic log, a persona); null falls
 * through to the quiet default.
 */
function reconnectFetch(
  extra: (url: string) => Reply | Promise<Reply> | null = () => null,
): typeof fetch {
  return routedFetch((url) => {
    const reply = extra(url);
    if (reply) return reply;
    if (url.includes("since_seq=")) return { body: [] };
    return url.includes("/events") ? { body: RUNNING } : { body: task() };
  });
}

/** The user bubbles' words, in transcript order. */
function userTexts(turns: readonly Turn[]): string[] {
  return turns.flatMap((turn) => (turn.kind === "user" ? [turn.item.text] : []));
}

/** The local copies of sends whose server message has not landed yet. */
function pendingTurns(turns: readonly Turn[]): Turn[] {
  return turns.filter((turn) => turn.kind === "user" && turn.item.key.startsWith("pending-"));
}

/** Meta keys anywhere in the turns (agent turns hold them in `items`). */
function metaKeys(turns: readonly Turn[]): string[] {
  const keys: string[] = [];
  for (const turn of turns) {
    const items = turn.kind === "agent" ? turn.items : [turn.item];
    for (const item of items) {
      if (item.kind === "meta") keys.push(item.key);
    }
  }
  return keys;
}

describe("KIN-MOBILE-001 R4 thread model", () => {
  it("KIN-MOBILE-001 R4: a running history is split exactly as the web transcript splits it", async () => {
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/events") ? { body: HISTORY } : { body: task() },
    );

    const snapshot = await loadThread(ORIGIN, TOKEN, TASK_ID, { fetchImpl });
    const expected = groupIntoTurns(
      mergeProcessRuns(
        buildChatItems(HISTORY, "kin", "model-x", false, "running"),
        true,
      ),
      "kin",
      "model-x",
    );

    expect(snapshot.status).toBe("ready");
    expect(snapshot.turns).toEqual(expected);
    expect(snapshot.running).toBe(true);

    // The live split, not one collapsed card: the reasoning note is body text
    // and the tool keeps its own card. Without `mergeProcessRuns(..., true)`
    // the note folds into the tool card and this shape fails.
    const agent = snapshot.turns[1];
    if (agent?.kind !== "agent") throw new Error("expected an agent turn");
    const progress = agent.items.filter((item) => item.kind === "progress");
    expect(progress).toHaveLength(2);
    expect(progress[0]).toMatchObject({
      prose: true,
      steps: [{ kind: "note", text: "checking the failing suite" }],
    });
    expect(progress[1]).toMatchObject({
      steps: [{ kind: "tool", name: "bash", status: "done" }],
    });
  });

  it("KIN-MOBILE-001 R4: a settled history collapses exactly as the web transcript collapses it", async () => {
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/events")
        ? { body: HISTORY }
        : { body: task({ status: "succeeded" }) },
    );

    const snapshot = await loadThread(ORIGIN, TOKEN, TASK_ID, { fetchImpl });
    const expected = groupIntoTurns(
      mergeProcessRuns(
        buildChatItems(HISTORY, "kin", "model-x", true, "succeeded"),
        false,
      ),
      "kin",
      "model-x",
    );

    expect(snapshot.status).toBe("ready");
    expect(snapshot.turns).toEqual(expected);
    expect(snapshot.running).toBe(false);

    const agent = snapshot.turns[1];
    if (agent?.kind !== "agent") throw new Error("expected an agent turn");
    const progress = agent.items.filter((item) => item.kind === "progress");
    expect(progress).toHaveLength(1);
    expect(progress[0]).toMatchObject({
      steps: [
        { kind: "note", text: "checking the failing suite" },
        { kind: "tool", name: "bash", status: "done" },
      ],
    });
  });

  it("KIN-MOBILE-001 §3: the read carries the task's title into the view state", async () => {
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/events")
        ? { body: HISTORY }
        : { body: task({ title: "Release notes", status: "succeeded" }) },
    );
    const model = liveThread(fetchImpl, fakeStream().source);

    await model.load();

    expect(model.getState().status).toBe("ready");
    expect(model.getState().title).toBe("Release notes");
  });

  it("KIN-MOBILE-001 §3: a task with no title carries the empty string, not the id", async () => {
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/events")
        ? { body: HISTORY }
        : { body: task({ title: "", status: "succeeded" }) },
    );
    const model = liveThread(fetchImpl, fakeStream().source);

    await model.load();

    expect(model.getState().title).toBe("");
    expect(model.getState().title).not.toBe(TASK_ID);
  });

  it("KIN-MOBILE-001 R4: a late load answer does not repaint a newer one", async () => {
    type Pending = { url: string; resolve: (response: Response) => void };
    const pending: Pending[] = [];
    const fetchImpl = jest.fn(
      (url: string) =>
        new Promise<Response>((resolve) => {
          pending.push({ url, resolve });
        }),
    ) as unknown as typeof fetch;
    const model = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl,
    });

    const first = model.load();
    const second = model.load();
    expect(pending).toHaveLength(4);

    const secondEvents = [
      event(1, "message", {
        speaker: "user",
        role: "user",
        content: "second answer",
        visibility: { user: true, task: true },
      }),
    ];
    pending[2].resolve(ok(task({ title: "newer" })));
    pending[3].resolve(ok(secondEvents));
    await second;
    expect(JSON.stringify(model.getState().turns)).toContain("second");

    pending[0].resolve(ok(task({ title: "older" })));
    pending[1].resolve(
      ok([
        event(1, "message", {
          speaker: "user",
          role: "user",
          content: "first answer",
          visibility: { user: true, task: true },
        }),
      ]),
    );
    await first;

    const rendered = JSON.stringify(model.getState().turns);
    expect(rendered).toContain("second");
    expect(rendered).not.toContain("first answer");
    model.close();
  });

  it("KIN-MOBILE-001 R4: an unchanged turn keeps the previous object", () => {
    const first = projectThread(HISTORY, task());
    const again = projectThread(HISTORY, task(), first);
    expect(again).toHaveLength(first.length);
    again.forEach((turn, index) => {
      expect(turn).toBe(first[index]);
    });

    // A late event changes the agent turn and only that turn: the user turn
    // above it is reused, so a memoized row can skip the repaint.
    const changed = projectThread(
      [
        ...HISTORY,
        event(8, "message", {
          speaker: "kin",
          content: "one more thing",
          visibility: { user: true, task: true },
        }),
      ],
      task(),
      first,
    );
    expect(changed[0]).toBe(first[0]);
    expect(changed[1]).not.toBe(first[1]);
  });

  it("KIN-MOBILE-001 R4: a failed read is one error state with the transport's reason", async () => {
    const cases = [
      { status: 401, reason: "expired", banner: null },
      { status: 404, reason: "rejected", banner: null },
      { status: 500, reason: "unreachable", banner: "unreachable" },
    ] as const;
    for (const expected of cases) {
      const snapshot = await loadThread(ORIGIN, TOKEN, TASK_ID, {
        fetchImpl: routedFetch(() => ({ status: expected.status, body: {} })),
      });
      expect(snapshot).toMatchObject({
        taskId: TASK_ID,
        status: "error",
        turns: [],
        running: false,
        banner: expected.banner,
        reason: expected.reason,
        task: null,
        events: [],
      });
    }

    const network = await loadThread(ORIGIN, TOKEN, TASK_ID, {
      fetchImpl: (() =>
        Promise.reject(new TypeError("network down"))) as unknown as typeof fetch,
    });
    expect(network).toMatchObject({
      status: "error",
      banner: "unreachable",
      reason: "unreachable",
      turns: [],
      task: null,
      events: [],
    });
  });

  it("KIN-MOBILE-001 R4: an offline refresh keeps the turns already read", async () => {
    let call = 0;
    const fetchImpl = routedFetch((url) => {
      call += 1;
      if (call > 2) return { status: 500, body: {} };
      return url.endsWith("/events") ? { body: HISTORY } : { body: task() };
    });
    const model = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl,
    });

    const read = await model.load();
    expect(read.status).toBe("ready");
    const priorTurns = read.turns;
    expect(priorTurns.length).toBeGreaterThan(0);

    const refresh = await model.load();
    expect(refresh.status).toBe("error");
    expect(refresh.reason).toBe("unreachable");
    expect(refresh.banner).toBe("unreachable");
    expect(refresh.turns).toBe(priorTurns);
    model.close();
  });

  it("KIN-MOBILE-001 R4: close drops a read still in flight", async () => {
    const gate = deferred<void>();
    const fetchImpl = jest.fn(async (url: string) => {
      await gate.promise;
      return url.endsWith("/events") ? ok([]) : ok(task());
    }) as unknown as typeof fetch;
    const model = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl,
    });
    const seen: ThreadState[] = [];
    model.subscribe((state) => seen.push(state));

    const inFlight = model.load();
    expect(model.getState().status).toBe("loading");
    model.close();
    const atClose = seen.length;

    gate.resolve();
    await inFlight;

    expect(seen).toHaveLength(atClose);
    expect(model.getState().status).toBe("loading");
    expect(model.getState().turns).toEqual([]);
  });

  it("KIN-MOBILE-001 R4: a streamed chunk appends without redrawing earlier turns", async () => {
    const fake = fakeStream();
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/events") ? { body: RUNNING } : { body: task() },
    );
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    const earlier = model.getState().turns[0];

    fake.connections[0].push(
      frame(
        event(4, "message", {
          speaker: "kin",
          content: "more",
          visibility: { user: true, task: true },
        }),
      ),
    );
    await settle();

    const after = model.getState().turns;
    expect(after[0]).toBe(earlier);
    expect(JSON.stringify(after)).toContain("more");
    model.close();
  });

  it("KIN-MOBILE-001 R4: a duplicate seq leaves the turns untouched", async () => {
    const fake = fakeStream();
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/events") ? { body: RUNNING } : { body: task() },
    );
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    const applied = model.getState().turns;

    fake.connections[0].push(frame(event(4, "message", { speaker: "kin", content: "once" })));
    await settle();
    fake.connections[0].push(frame(event(4, "message", { speaker: "kin", content: "once" })));
    await settle();

    const once = model.getState().turns;
    fake.connections[0].push(frame(event(4, "message", { speaker: "kin", content: "once" })));
    await settle();

    expect(model.getState().turns).toBe(once);
    expect(once).not.toBe(applied);
    model.close();
  });

  it("KIN-MOBILE-001 R4: send while running queues, then flushes one item per round in order", async () => {
    const fake = fakeStream();
    const prompts: string[] = [];
    const fetchImpl = routedFetch((url, init) => {
      if (url.endsWith("/prompt")) {
        const body = JSON.parse(String(init?.body)) as { prompt: string };
        prompts.push(body.prompt);
        return { body: task() };
      }
      return url.endsWith("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    expect(model.getState().running).toBe(true);

    expect(await model.send("first")).toEqual({ ok: true, queued: true });
    expect(await model.send("second")).toEqual({ ok: true, queued: true });
    expect(await model.send("third")).toEqual({ ok: true, queued: true });
    expect(prompts).toEqual([]);
    expect(model.getState().sendQueue.map((item) => item.text)).toEqual([
      "first",
      "second",
      "third",
    ]);

    // A queued item is cancellable while the round runs.
    const queued = model.getState().sendQueue[2];
    model.cancelQueued(queued.id);
    expect(model.getState().sendQueue.map((item) => item.text)).toEqual(["first", "second"]);

    // One round ends: exactly one queued prompt opens the next round; the
    // rest wait for that new round's own `result`.
    fake.connections[0].push(frame(event(4, "result", { is_error: false })));
    await settle();
    expect(prompts).toEqual(["first"]);
    expect(model.getState().sendQueue.map((item) => item.text)).toEqual(["second"]);
    expect(model.getState().running).toBe(true);

    fake.connections[0].push(frame(event(5, "result", { is_error: false })));
    await settle();
    expect(prompts).toEqual(["first", "second"]);
    expect(model.getState().sendQueue).toEqual([]);
    model.close();
  });

  it("KIN-MOBILE-001 R4: a send during a flush joins the queue instead of racing it", async () => {
    const fake = fakeStream();
    const prompts: string[] = [];
    const firstPrompt = deferred<Reply>();
    const fetchImpl = routedFetch((url, init) => {
      if (url.endsWith("/prompt")) {
        const body = JSON.parse(String(init?.body)) as { prompt: string };
        prompts.push(body.prompt);
        return prompts.length === 1 ? firstPrompt.promise : { body: task() };
      }
      return url.endsWith("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    expect(await model.send("first")).toEqual({ ok: true, queued: true });

    // The round's result starts the flush; its POST is still in flight when
    // the person sends again, which must land behind the item being sent.
    fake.connections[0].push(frame(event(4, "result", { is_error: false })));
    await settle();
    expect(prompts).toEqual(["first"]);
    expect(await model.send("second")).toEqual({ ok: true, queued: true });
    // The item being posted stays visible (and cancellable) until its POST
    // answers; the new send lands behind it.
    expect(model.getState().sendQueue.map((item) => item.text)).toEqual(["first", "second"]);

    firstPrompt.resolve({ body: task() });
    await settle();
    expect(prompts).toEqual(["first"]);
    expect(model.getState().sendQueue.map((item) => item.text)).toEqual(["second"]);
    expect(model.getState().running).toBe(true);

    fake.connections[0].push(frame(event(5, "result", { is_error: false })));
    await settle();
    expect(prompts).toEqual(["first", "second"]);
    expect(model.getState().sendQueue).toEqual([]);
    model.close();
  });

  it("KIN-MOBILE-001 R4: a failed flush keeps the item queued and the next result retries it", async () => {
    const fake = fakeStream();
    const prompts: string[] = [];
    let promptCalls = 0;
    const fetchImpl = routedFetch((url, init) => {
      if (url.endsWith("/prompt")) {
        const body = JSON.parse(String(init?.body)) as { prompt: string };
        prompts.push(body.prompt);
        promptCalls += 1;
        return promptCalls === 1 ? { status: 404, body: {} } : { body: task() };
      }
      return url.endsWith("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    expect(await model.send("keep")).toEqual({ ok: true, queued: true });

    // A rejected prompt is the person's text, not a lost send: it stays in
    // the queue (cancellable) and the round is not retried in a tight loop.
    fake.connections[0].push(frame(event(4, "result", { is_error: false })));
    await settle();
    expect(prompts).toEqual(["keep"]);
    expect(model.getState().sendQueue.map((item) => item.text)).toEqual(["keep"]);
    expect(model.getState().banner).toBeNull();

    // A new send behind a retained item keeps the queue's order instead of
    // posting past it.
    expect(await model.send("later")).toEqual({ ok: true, queued: true });
    expect(model.getState().sendQueue.map((item) => item.text)).toEqual(["keep", "later"]);
    const later = model.getState().sendQueue[1];
    model.cancelQueued(later.id);

    // The next round's end retries the retained item.
    fake.connections[0].push(frame(event(5, "result", { is_error: false })));
    await settle();
    expect(prompts).toEqual(["keep", "keep"]);
    expect(model.getState().sendQueue).toEqual([]);
    model.close();
  });

  it("KIN-MOBILE-001 §5 离开再回来: a queued message is still queued when the conversation is closed and reopened", async () => {
    const memory = createQueueMemory();
    const prompts: string[] = [];
    const fetchImpl = routedFetch((url, init) => {
      if (url.endsWith("/prompt")) {
        const body = JSON.parse(String(init?.body)) as { prompt: string };
        prompts.push(body.prompt);
        return { body: task() };
      }
      return url.endsWith("/events") ? { body: RUNNING } : { body: task() };
    });

    const firstFake = fakeStream();
    const first = liveThread(fetchImpl, firstFake.source, { queueMemory: memory });
    await first.start();
    await settle();
    expect(await first.send("first")).toEqual({ ok: true, queued: true });
    expect(await first.send("second")).toEqual({ ok: true, queued: true });
    const second = first.getState().sendQueue[1];
    first.cancelQueued(second.id);
    expect(first.getState().sendQueue.map((item) => item.text)).toEqual(["first"]);
    expect(memory.read(TASK_ID).map((item) => item.text)).toEqual(["first"]);

    // Back to the list: the whole route and its model go away.
    first.close();

    // The same conversation opened again lands on the same queue, with the
    // row still addressed by the id the withdraw control knows.
    const reopenedFake = fakeStream();
    const reopened = liveThread(fetchImpl, reopenedFake.source, { queueMemory: memory });
    await reopened.start();
    await settle();
    expect(reopened.getState().sendQueue.map((item) => item.text)).toEqual(["first"]);
    expect(reopened.getState().sendQueue[0]?.id).toBe(first.getState().sendQueue[0]?.id);
    // The round that was running is still running: reopening reads it, and
    // must not post the queued words a second time.
    expect(reopened.getState().running).toBe(true);
    expect(prompts).toEqual([]);

    // The reopened round ends: now the restored item is sent, exactly once.
    reopenedFake.connections[0].push(frame(event(4, "result", { is_error: false })));
    await settle();
    expect(prompts).toEqual(["first"]);
    expect(reopened.getState().sendQueue).toEqual([]);
    reopened.close();
  });

  it("KIN-MOBILE-001 §5 离开再回来: a restored queue on an idle conversation sends its first item once", async () => {
    const memory = createQueueMemory();
    memory.write(TASK_ID, [
      { id: "q1", text: "first" },
      { id: "q2", text: "second" },
    ]);
    const fake = fakeStream();
    const prompts: string[] = [];
    const fetchImpl = routedFetch((url, init) => {
      if (url.endsWith("/prompt")) {
        const body = JSON.parse(String(init?.body)) as { prompt: string };
        prompts.push(body.prompt);
        return { body: task() };
      }
      // The conversation was left after its round finished; nothing is running
      // to carry the queue, so the reopen itself is what has to send it.
      return url.endsWith("/events")
        ? { body: HISTORY }
        : { body: task({ status: "succeeded" }) };
    });
    const model = liveThread(fetchImpl, fake.source, { queueMemory: memory });

    await model.start();
    await settle();
    // One prompt opens one round; the rest waits for that round's `result`.
    expect(prompts).toEqual(["first"]);
    expect(model.getState().sendQueue.map((item) => item.text)).toEqual(["second"]);
    expect(memory.read(TASK_ID).map((item) => item.text)).toEqual(["second"]);

    fake.connections[0].push(frame(event(8, "result", { is_error: false })));
    await settle();
    expect(prompts).toEqual(["first", "second"]);
    expect(model.getState().sendQueue).toEqual([]);
    expect(memory.read(TASK_ID)).toEqual([]);
    model.close();
  });

  it("KIN-MOBILE-001 §5 离开再回来: a prompt the node accepted before the screen closed is not sent again on reopen", async () => {
    const memory = createQueueMemory();
    const prompts: string[] = [];
    const accepted = deferred<Reply>();
    let didAccept = false;
    const fetchImpl = routedFetch((url, init) => {
      if (url.endsWith("/prompt")) {
        const body = JSON.parse(String(init?.body)) as { prompt: string };
        prompts.push(body.prompt);
        return accepted.promise;
      }
      // Before the answer the round the accepted prompt opened is running;
      // after it the conversation is idle and the history is the durable log.
      return url.endsWith("/events")
        ? { body: didAccept ? HISTORY : RUNNING }
        : { body: didAccept ? task({ status: "succeeded" }) : task() };
    });

    const firstFake = fakeStream();
    const first = liveThread(fetchImpl, firstFake.source, { queueMemory: memory });
    await first.start();
    await settle();
    expect(await first.send("first")).toEqual({ ok: true, queued: true });
    // The queue is owed in the shared memory before the round ends, so the
    // empty memory after the close is a settlement, not a store that never
    // held anything.
    expect(memory.read(TASK_ID).map((item) => item.text)).toEqual(["first"]);

    // The round ends and the queued prompt is dispatched; its POST is still
    // unanswered, so the row is still drawn.
    firstFake.connections[0].push(frame(event(4, "result", { is_error: false })));
    await settle();
    expect(prompts).toEqual(["first"]);
    expect(first.getState().sendQueue.map((item) => item.text)).toEqual(["first"]);

    // Back while that answer is in flight: the node may have accepted it, and
    // the answer cannot land on this closed model to settle the row.
    first.close();
    didAccept = true;
    accepted.resolve({ body: task({ status: "running" }) });
    await settle();
    expect(memory.read(TASK_ID)).toEqual([]);

    // The conversation opened again is idle (the accepted prompt's round is
    // over): a memory that still owed the words would post them a second time.
    const reopened = liveThread(fetchImpl, fakeStream().source, { queueMemory: memory });
    await reopened.start();
    await settle();
    expect(reopened.getState().sendQueue).toEqual([]);
    expect(prompts).toEqual(["first"]);
    reopened.close();
  });

  it("KIN-MOBILE-001 §5 离开再回来: a stop the node accepted after the screen closed still drops the queue", async () => {
    const memory = createQueueMemory();
    const cancel = deferred<Reply>();
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/cancel")
        ? cancel.promise
        : url.endsWith("/events")
          ? { body: RUNNING }
          : { body: task() },
    );
    const fake = fakeStream();
    const model = liveThread(fetchImpl, fake.source, { queueMemory: memory });
    await model.start();
    await settle();
    expect(await model.send("first")).toEqual({ ok: true, queued: true });
    expect(memory.read(TASK_ID).map((item) => item.text)).toEqual(["first"]);

    // Stop is tapped and Back follows before the node answers.
    const stopping = model.stop();
    model.close();
    cancel.resolve({ body: task({ status: "canceled" }) });
    expect(await stopping).toEqual({ ok: false, reason: "stale" });
    await settle();

    // The stop was accepted, so the reopen must not send what was stopped.
    expect(memory.read(TASK_ID)).toEqual([]);
  });

  it("KIN-MOBILE-001 R4: a streamed result settles the task row the projection folds on", async () => {
    const openRound = HISTORY.slice(0, 6); // the same transcript, no `result` yet
    for (const expected of [
      { isError: false, status: "succeeded" as const },
      { isError: true, status: "failed" as const },
    ]) {
      const fake = fakeStream();
      const fetchImpl = routedFetch((url) =>
        url.endsWith("/events") ? { body: openRound } : { body: task() },
      );
      const model = liveThread(fetchImpl, fake.source);

      await model.start();
      await settle();

      const tail = event(7, "result", { is_error: expected.isError });
      fake.connections[0].push(frame(tail));
      await settle();

      expect(model.getState().running).toBe(false);
      // Without updating the task row first, the projection still sees a
      // running task and keeps the two process cards of the live split.
      expect(model.getState().turns).toEqual(
        projectThread([...openRound, tail], task({ status: expected.status })),
      );
      model.close();
    }
  });

  it("KIN-MOBILE-001 R4: a reconnect fills an empty epoch-0 history from the durable log", async () => {
    const fake = fakeStream();
    let eventReads = 0;
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/events")) {
        eventReads += 1;
        return {
          body:
            eventReads === 1
              ? []
              : [
                  event(1, "message", {
                    speaker: "kin",
                    content: "recovered",
                    visibility: { user: true, task: true },
                  }),
                ],
        };
      }
      return { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    expect(model.getState().turns).toEqual([]);

    // The first connection carried nothing and dropped. The retry's durable
    // catch-up is the only source of the missed event, and it is epoch 0:
    // an epoch seeded at -1 from the empty list would filter it out.
    // A heartbeat is the daemon's opening byte; only bytes make the stream
    // "connected", and only a connected stream reconnects with a catch-up.
    fake.connections[0].push(": ping\n\n");
    await settle();
    fake.connections[0].end();
    await settle();

    expect(eventReads).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(model.getState().turns)).toContain("recovered");
    model.close();
  });

  it("KIN-MOBILE-001 R4: a skipped seq is filled from the durable log", async () => {
    const fake = fakeStream();
    const fetchImpl = routedFetch((url) => {
      if (url.includes("since_seq=3")) {
        return {
          body: [
            event(4, "message", {
              speaker: "kin",
              content: "four",
              visibility: { user: true, task: true },
            }),
          ],
        };
      }
      return url.endsWith("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();

    fake.connections[0].push(
      frame(
        event(5, "message", {
          speaker: "kin",
          content: "five",
          visibility: { user: true, task: true },
        }),
      ),
    );
    await settle();

    const rendered = JSON.stringify(model.getState().turns);
    expect(rendered).toContain("four");
    expect(rendered).toContain("five");
    model.close();
  });

  it("KIN-MOBILE-001 R4: an epoch bump rewrites the tail and drops a repair for the old epoch", async () => {
    const fake = fakeStream();
    const catchUps: Array<{ url: string; reply: (body: TaskEvent[]) => void }> = [];
    const fetchImpl = jest.fn((input: string) => {
      const url = String(input);
      if (url.includes("since_seq=")) {
        return new Promise<Response>((resolve) => {
          catchUps.push({ url, reply: (body) => resolve(ok(body)) });
        });
      }
      return Promise.resolve(url.endsWith("/events") ? ok(RUNNING) : ok(task()));
    }) as unknown as typeof fetch;
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();

    // A hole starts a durable repair for epoch 0 and leaves it in flight.
    fake.connections[0].push(frame(event(6, "message", { speaker: "kin", content: "six" })));
    await settle();
    expect(catchUps).toHaveLength(1);

    // The daemon rewrote the tail: the transcript restarts at epoch 1.
    fake.connections[0].push(
      frame({
        ...event(1, "message", {
          speaker: "kin",
          content: "rewritten",
          visibility: { user: true, task: true },
        }),
        event_epoch: 1,
      }),
    );
    await settle();
    const rewritten = JSON.stringify(model.getState().turns);
    expect(rewritten).toContain("rewritten");
    expect(rewritten).not.toContain("do it");

    // A hole in the new epoch must start its own repair: the old-epoch one is
    // no longer the answer this model is waiting for.
    fake.connections[0].push(
      frame({ ...event(4, "message", { speaker: "kin", content: "four" }), event_epoch: 1 }),
    );
    await settle();
    expect(catchUps).toHaveLength(2);
    expect(catchUps[1].url).toContain("since_seq=1");

    // The old-epoch repair answering late cannot repaint the new tail, and it
    // must not clear the newer repair still in flight: another hole in the new
    // epoch has to reuse that repair, not open a third fetch.
    catchUps[0].reply([event(5, "message", { speaker: "kin", content: "stale" })]);
    await settle();
    fake.connections[0].push(
      frame({ ...event(6, "message", { speaker: "kin", content: "six" }), event_epoch: 1 }),
    );
    await settle();
    expect(catchUps).toHaveLength(2);

    // A late epoch-0 event from the stream is a downgrade and is dropped.
    fake.connections[0].push(frame(event(8, "message", { speaker: "kin", content: "downgrade" })));
    await settle();
    const after = JSON.stringify(model.getState().turns);
    expect(after).not.toContain("stale");
    expect(after).not.toContain("downgrade");
    expect(after).toContain("rewritten");
    model.close();
  });

  it("KIN-MOBILE-001 R4: a reconcile that recovers a result ends the round and flushes the queue", async () => {
    const fake = fakeStream();
    const prompts: string[] = [];
    const fetchImpl = routedFetch((url, init) => {
      if (url.endsWith("/prompt")) {
        const body = JSON.parse(String(init?.body)) as { prompt: string };
        prompts.push(body.prompt);
        return { body: task() };
      }
      if (url.includes("since_seq=")) {
        return { body: [event(4, "result", { is_error: false })] };
      }
      return url.endsWith("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    expect(await model.send("after")).toEqual({ ok: true, queued: true });

    // The stream drops, so the round's `result` arrives only through the
    // reconnect's durable catch-up; the model must still end the round and
    // send the queued prompt. The opening heartbeat makes the stream
    // connected (headers alone are not), which is what arms the reconnect.
    fake.connections[0].push(": ping\n\n");
    await settle();
    fake.connections[0].end();
    await settle();

    expect(prompts).toEqual(["after"]);
    expect(model.getState().sendQueue).toEqual([]);
    expect(model.getState().running).toBe(true);
    model.close();
  });

  it("KIN-MOBILE-001 R4: stop posts the interrupt and leaves a meta row that survives reload", async () => {
    const fake = fakeStream();
    const canceled = task({ status: "canceled" });
    let stopped = false;
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/cancel")) {
        stopped = true;
        return { body: canceled };
      }
      if (url.endsWith("/events")) return { body: RUNNING };
      // The task row carries the cancel after the POST, which is exactly what
      // makes the stopped meta row survive a reload.
      return { body: stopped ? canceled : task() };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    expect(await model.stop()).toEqual({ ok: true });

    expect(stopped).toBe(true);
    expect(model.getState().running).toBe(false);
    const stoppedKeys = metaKeys(model.getState().turns).filter((key) =>
      key.startsWith("stopped-"),
    );
    expect(stoppedKeys).toHaveLength(1);

    // The row is derived from the task's persisted status, so a fresh read
    // shows it without any local memory of the tap.
    const reloaded = await loadThread(ORIGIN, TOKEN, TASK_ID, { fetchImpl });
    const reloadKeys = metaKeys(reloaded.turns).filter((key) => key.startsWith("stopped-"));
    expect(reloadKeys).toEqual(stoppedKeys);
    model.close();
  });

  it("KIN-MOBILE-001 R4: offline keeps the turns, blocks the send, and keeps the text", async () => {
    const fake = fakeStream();
    const prompts: string[] = [];
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) {
        prompts.push(String(url));
        return { body: task() };
      }
      // The reconnect's durable catch-up carries `?since_seq=`, so match the
      // path rather than the suffix: both answers are the same event list.
      return url.includes("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source, {
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 1 },
    });

    await model.start();
    await settle();
    const before = model.getState().turns;

    fake.failOpen();
    fake.connections[0].end();
    await settle();

    expect(model.getState().banner).toBe("unreachable");
    expect(model.getState().turns).toBe(before);
    expect(await model.send("keep me")).toEqual({
      ok: false,
      reason: "unreachable",
      status: null,
    });
    expect(prompts).toEqual([]);
    expect(model.getState().sendQueue).toEqual([]);
    model.close();
  });

  it("KIN-MOBILE-001 R4: a retried start reopens the stream after it went offline", async () => {
    const fake = fakeStream();
    const fetchImpl = routedFetch((url) =>
      url.includes("/events") ? { body: RUNNING } : { body: task() },
    );
    const model = liveThread(fetchImpl, fake.source, {
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 1 },
    });

    await model.start();
    await settle();
    expect(fake.connections).toHaveLength(1);

    // The stream gives up for good: the model says offline and keeps the turns.
    fake.failOpen();
    fake.connections[0].end();
    await settle();
    expect(model.getState().banner).toBe("unreachable");

    // A retried start is a fresh subscription: the dead stream is replaced, a
    // second connection opens and the banner clears. Without the replacement,
    // `startStream` returns early and the model reports ready with no stream.
    fake.allowOpen();
    await model.start();
    await settle();
    expect(fake.connections).toHaveLength(2);
    expect(model.getState().banner).toBeNull();

    fake.connections[1].push(
      frame(
        event(4, "message", {
          speaker: "kin",
          content: "live again",
          visibility: { user: true, task: true },
        }),
      ),
    );
    await settle();
    expect(JSON.stringify(model.getState().turns)).toContain("live again");
    model.close();
  });

  it("KIN-MOBILE-001 R4: a chunk from a closed stream is dropped", async () => {
    const fake = fakeStream();
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/events") ? { body: RUNNING } : { body: task() },
    );
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    const before = model.getState().turns;

    model.close();
    fake.connections[0].push(frame(event(4, "message", { speaker: "kin", content: "late" })));
    await settle();

    expect(model.getState().turns).toBe(before);
  });

  it("KIN-MOBILE-001 §5 立刻看到: the sent words are drawn while the prompt request is still unanswered", async () => {
    const answer = deferred<Reply>();
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return answer.promise;
      return url.endsWith("/events") ? { body: HISTORY } : { body: task({ status: "succeeded" }) };
    });
    const model = liveThread(fetchImpl, fakeStream().source);
    await model.load();

    // The composer already cleared at tap; until the POST answers, this local
    // copy is the only thing the transcript can draw.
    const sending = model.send("ship it");

    const turns = model.getState().turns;
    const last = turns[turns.length - 1];
    expect(last).toMatchObject({
      kind: "user",
      item: { speaker: "user", text: "ship it", partial: false },
    });
    expect(userTexts(turns)).toEqual(["run the tests", "ship it"]);

    answer.resolve({ body: task() });
    await sending;
    model.close();
  });

  it("KIN-MOBILE-001 §5 立刻看到: the server's own message settles the local copy and the words are drawn once", async () => {
    const fake = fakeStream();
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return { body: task() };
      return url.endsWith("/events") ? { body: HISTORY } : { body: task({ status: "succeeded" }) };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    await model.send("ship it");
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);

    // The daemon writes the visible user event at accept time; when it lands,
    // the local copy hands over: one bubble, the server's.
    const landed = event(8, "message", {
      speaker: "user",
      role: "user",
      content: "ship it",
      visibility: { user: true, task: true },
    });
    fake.connections[0].push(frame(landed));
    await settle();
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    expect(userTexts(model.getState().turns)).toEqual(["run the tests", "ship it"]);

    // A replayed event cannot settle a second time (there is nothing left to
    // settle) nor duplicate the bubble.
    fake.connections[0].push(frame(landed));
    await settle();
    expect(userTexts(model.getState().turns)).toEqual(["run the tests", "ship it"]);
    model.close();
  });

  it("KIN-MOBILE-001 §5 失败: a refused prompt drops the local copy so the restored draft is the only copy", async () => {
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return { status: 500, body: {} };
      return url.endsWith("/events") ? { body: HISTORY } : { body: task({ status: "succeeded" }) };
    });
    const model = liveThread(fetchImpl, fakeStream().source);
    await model.load();
    const before = model.getState().turns;

    // The screen puts the words back in the composer on failure; a lingering
    // bubble would show them twice.
    expect(await model.send("ship it")).toEqual({
      ok: false,
      reason: "unreachable",
      status: 500,
    });
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    expect(model.getState().turns).toEqual(before);
    model.close();
  });

  it("KIN-MOBILE-001 §5: an older message with the same words cannot settle a later send", async () => {
    const fake = fakeStream();
    const sameWords: TaskEvent[] = [
      event(1, "message", {
        speaker: "user",
        role: "user",
        content: "ok",
        visibility: { user: true, task: true },
      }),
      event(2, "result", { is_error: false }),
    ];
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return { body: task() };
      return url.endsWith("/events") ? { body: sameWords } : { body: task({ status: "succeeded" }) };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    await model.send("ok");
    expect(userTexts(model.getState().turns)).toEqual(["ok", "ok"]);
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);

    // History already holds "ok"; an event after the send but about something
    // else must not let that older copy settle the new bubble.
    fake.connections[0].push(
      frame(
        event(3, "message", {
          speaker: "kin",
          content: "working",
          visibility: { user: true, task: true },
        }),
      ),
    );
    await settle();
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);

    // The send's own copy carries a seq after the send began: now it settles.
    fake.connections[0].push(
      frame(
        event(4, "message", {
          speaker: "user",
          role: "user",
          content: "ok",
          visibility: { user: true, task: true },
        }),
      ),
    );
    await settle();
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    expect(userTexts(model.getState().turns)).toEqual(["ok", "ok"]);
    model.close();
  });

  it("KIN-MOBILE-001 §5: an epoch bump drops a local copy from the rewritten timeline", async () => {
    const fake = fakeStream();
    const answer = deferred<Reply>();
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return answer.promise;
      return url.endsWith("/events") ? { body: HISTORY } : { body: task({ status: "succeeded" }) };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    const sending = model.send("ship it");
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);

    // A retry rewrites the tail at a new epoch; the old seqs no longer mean
    // what they did, so a copy whose send began in the old timeline could
    // never be settled by anything in the new one.
    fake.connections[0].push(
      frame({
        ...event(1, "message", {
          speaker: "kin",
          content: "rewritten",
          visibility: { user: true, task: true },
        }),
        event_epoch: 1,
      }),
    );
    await settle();
    expect(pendingTurns(model.getState().turns)).toEqual([]);

    answer.resolve({ body: task() });
    await sending;
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    model.close();
  });

  it("KIN-MOBILE-001 §5: a reload that finds a new epoch drops the local copy too", async () => {
    const answer = deferred<Reply>();
    let rewritten = false;
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return answer.promise;
      if (url.endsWith("/events")) {
        return {
          body: rewritten
            ? [
                {
                  ...event(1, "message", {
                    speaker: "kin",
                    content: "rewritten",
                    visibility: { user: true, task: true },
                  }),
                  event_epoch: 1,
                },
              ]
            : HISTORY,
        };
      }
      return { body: task({ status: "succeeded", event_epoch: rewritten ? 1 : 0 }) };
    });
    const model = liveThread(fetchImpl, fakeStream().source);

    await model.load();
    const sending = model.send("ship it");
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);

    // The read finds the rewritten timeline: the copy from the old one goes
    // with it, rather than sitting at the end of the new transcript forever.
    rewritten = true;
    await model.load();
    expect(pendingTurns(model.getState().turns)).toEqual([]);

    answer.resolve({ body: task() });
    await sending;
    model.close();
  });

  it("KIN-MOBILE-001 §5: a send during the first read stays drawn when that read lands", async () => {
    const firstTask = deferred<Reply>();
    const firstEvents = deferred<Reply>();
    let reads = 0;
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return { body: task({ status: "succeeded" }) };
      reads += 1;
      // The first load's two GETs stay open until after the send.
      if (reads <= 2) {
        return url.endsWith("/events") ? firstEvents.promise : firstTask.promise;
      }
      return url.endsWith("/events") ? { body: HISTORY } : { body: task({ status: "succeeded" }) };
    });
    const model = liveThread(fetchImpl, fakeStream().source);

    // The composer is live while the shell's first read is in flight (signed
    // §3), and that read was served before the daemon accepted the prompt, so
    // the history it brings cannot carry the echo.
    const loading = model.load();
    await model.send("ship it");
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);

    firstTask.resolve({ body: task({ status: "succeeded" }) });
    firstEvents.resolve({ body: HISTORY });
    await loading;

    // The first timeline lands under the copy, not over it: `startSeq 0` means
    // the copy's own echo can still settle it once the stream delivers it.
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);
    expect(userTexts(model.getState().turns)).toEqual(["run the tests", "ship it"]);
    model.close();
  });

  it("KIN-MOBILE-001 §5: a flush whose echo lands before the POST answers still draws the words once", async () => {
    const fake = fakeStream();
    const answer = deferred<Reply>();
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return answer.promise;
      return url.endsWith("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    await model.send("flushed");

    fake.connections[0].push(frame(event(4, "result", { is_error: false })));
    await settle();
    // The daemon writes the visible user event at accept time, so the echo can
    // reach the stream while the flush's POST is still unanswered.
    fake.connections[0].push(
      frame(
        event(5, "message", {
          speaker: "user",
          role: "user",
          content: "flushed",
          visibility: { user: true, task: true },
        }),
      ),
    );
    await settle();
    expect(userTexts(model.getState().turns)).toEqual(["do it", "flushed"]);

    answer.resolve({ body: task() });
    await settle();

    expect(model.getState().sendQueue).toEqual([]);
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    expect(userTexts(model.getState().turns)).toEqual(["do it", "flushed"]);
    model.close();
  });

  it("KIN-MOBILE-001 §5 离开再回来: closing the conversation drops the local copy", async () => {
    const answer = deferred<Reply>();
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return answer.promise;
      return url.endsWith("/events") ? { body: HISTORY } : { body: task({ status: "succeeded" }) };
    });
    const model = liveThread(fetchImpl, fakeStream().source);
    await model.load();

    const sending = model.send("ship it");
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);

    // Closing owns nothing: the bubble goes with the screen, and the late POST
    // answer cannot put it back (AGENTS.md §11).
    model.close();
    expect(pendingTurns(model.getState().turns)).toEqual([]);

    // A reopened conversation reads the durable log and draws no local copy.
    const reopened = liveThread(fetchImpl, fakeStream().source);
    await reopened.load();
    expect(userTexts(reopened.getState().turns)).toEqual(["run the tests"]);

    answer.resolve({ body: task() });
    await sending;
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    reopened.close();
  });

  it("KIN-MOBILE-001 §5: a queued send draws only its queue row, not a transcript bubble", async () => {
    const fake = fakeStream();
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/events") ? { body: RUNNING } : { body: task() },
    );
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    expect(await model.send("later")).toEqual({ ok: true, queued: true });

    expect(model.getState().sendQueue.map((item) => item.text)).toEqual(["later"]);
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    expect(userTexts(model.getState().turns)).toEqual(["do it"]);
    model.close();
  });

  it("KIN-MOBILE-001 §5: a flushed queue item hands its words to the transcript in the same update that removes its queue row", async () => {
    const fake = fakeStream();
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) return { body: task() };
      return url.endsWith("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source);

    await model.start();
    await settle();
    await model.send("flushed");
    expect(pendingTurns(model.getState().turns)).toEqual([]);

    // The round ends and the flush POST succeeds: the queue row it stood in
    // for goes away and the transcript takes the words in that same update.
    fake.connections[0].push(frame(event(4, "result", { is_error: false })));
    await settle();

    expect(model.getState().sendQueue).toEqual([]);
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);
    expect(userTexts(model.getState().turns)).toEqual(["do it", "flushed"]);

    // The server's copy lands and settles the local one: still drawn once.
    fake.connections[0].push(
      frame(
        event(5, "message", {
          speaker: "user",
          role: "user",
          content: "flushed",
          visibility: { user: true, task: true },
        }),
      ),
    );
    await settle();
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    expect(userTexts(model.getState().turns)).toEqual(["do it", "flushed"]);
    model.close();
  });
});

/**
 * KIN-MOBILE-001 §8 慢 — the resume's waiting state belongs to the model.
 *
 * `resume()` is the one path a retry press and a foreground return both take.
 * The band must appear the moment it starts (before the first await, so the
 * press repaints at once), no second press may open a second catch-up, and
 * every exit settles the banner — a successful catch-up that publishes nothing
 * of its own must still clear it, or the sentence sticks forever.
 */
/**
 * KIN-MOBILE-002 §3 慢 — the count on the running round's activity line.
 *
 * The number is the task row's own cumulative `tokens_in + tokens_out`, never
 * a client estimate and never a sum of the frames seen: a later row replaces
 * the earlier one. A failed read keeps the last known count, because the
 * activity line must not blank while the transcript it belongs to stays up.
 */
describe("KIN-MOBILE-002 §3 慢 activity token count", () => {
  it("KIN-MOBILE-002 §3 慢: a task_update frame grows the running conversation's token count", async () => {
    const fetchImpl = routedFetch((url) =>
      url.endsWith("/events") ? { body: RUNNING } : { body: task() },
    );
    const fake = fakeStream();
    const model = liveThread(fetchImpl, fake.source);
    await model.start();
    expect(model.getState().tokensUsed).toBe(0);

    fake.connections[0].push(taskFrame(task({ tokens_in: 1200, tokens_out: 345 })));
    await settle();
    expect(model.getState().tokensUsed).toBe(1545);

    // The row is cumulative: the second frame is the whole total, not a delta.
    fake.connections[0].push(taskFrame(task({ tokens_in: 2000, tokens_out: 500 })));
    await settle();
    expect(model.getState().tokensUsed).toBe(2500);

    model.close();
  });

  it("KIN-MOBILE-002 §3 慢: a failed read keeps the last token count", async () => {
    let eventsFail = false;
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/events")) {
        return eventsFail ? { status: 500, body: {} } : { body: RUNNING };
      }
      return { body: task({ tokens_in: 1200, tokens_out: 345 }) };
    });
    const fake = fakeStream();
    const model = liveThread(fetchImpl, fake.source);
    await model.start();
    expect(model.getState().tokensUsed).toBe(1545);

    eventsFail = true;
    await model.start();
    expect(model.getState().status).toBe("error");
    expect(model.getState().tokensUsed).toBe(1545);

    model.close();
  });
});

describe("KIN-MOBILE-001 §8 resume band", () => {
  type OfflineModelOptions = {
    /** Live-thread options; a `networkProbe` here makes the failed link 设备离线. */
    thread?: Partial<ThreadOptions>;
  };

  async function offlineModel(options: OfflineModelOptions = {}) {
    const { thread = {} } = options;
    const fake = fakeStream();
    const catchUp = deferred<Reply>();
    const prompts: string[] = [];
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/prompt")) {
        prompts.push(url);
        return { body: task() };
      }
      if (url.includes("since_seq=")) return catchUp.promise;
      return url.includes("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source, {
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 1 },
      ...thread,
    });
    await model.start();
    await settle();
    fake.failOpen();
    fake.connections[0].end();
    await settle();
    expect(model.getState().banner).toBe("unreachable");
    return { model, fake, catchUp, prompts };
  }

  it("KIN-MOBILE-001 §8: resume publishes the pending banner once, refuses a second flight, and clears it on success", async () => {
    const { model, fake, catchUp } = await offlineModel();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));

    // The reconnect is slow: the new stream's open hangs, so the catch-up is
    // the only answer that can settle the band.
    fake.holdOpen();
    const first = model.resume();
    // Published before the first await: the press repaints immediately rather
    // than after the round trip.
    expect(model.getState().banner).toBe("resuming");

    // A second press while the first flight is open is a no-op, not a second
    // catch-up. The held open never reaches `connections`, so the one
    // connection is the original stream.
    expect(await model.resume()).toBe(model.getState());
    await settle();
    expect(fake.connections).toHaveLength(1);
    expect(painted.filter((banner) => banner === "resuming")).toHaveLength(1);

    // A successful catch-up with nothing missed publishes no update of its
    // own, so `resume()` itself must take the sentence down.
    catchUp.resolve({ body: [] });
    await first;
    await settle();
    expect(model.getState().banner).toBeNull();
    expect(painted[painted.length - 1]).toBeNull();
    model.close();
  });

  it("KIN-MOBILE-001 §8: a stream that connects first clears the pending line before the catch-up answers", async () => {
    const { model, fake, catchUp } = await offlineModel();
    // The replacement connection opens at once while the catch-up is still
    // held: the sentence belongs to the network, so the network clears it.
    fake.allowOpen();
    const first = model.resume();
    expect(model.getState().banner).toBe("resuming");

    await settle();
    expect(fake.connections).toHaveLength(2);
    // Headers are not the network being back: the opening byte is. Only then
    // may the pending sentence come down.
    expect(model.getState().banner).toBe("resuming");
    fake.connections[1].push(": ping\n\n");
    await settle();
    expect(model.getState().banner).toBeNull();

    // The late catch-up answer does not bring the pending line back.
    catchUp.resolve({ body: [] });
    await first;
    await settle();
    expect(model.getState().banner).toBeNull();
    model.close();
  });

  it("KIN-MOBILE-001 §8 慢: an unreachable catch-up leaves the reconnect band up while the stream still retries", async () => {
    const { model, fake, catchUp } = await offlineModel();
    fake.holdOpen();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));
    const first = model.resume();
    expect(model.getState().banner).toBe("resuming");

    catchUp.resolve({ status: 500, body: {} });
    await first;
    await settle();

    // The catch-up failed, but that failure is the same outage the retry
    // series is already naming — not a newer fact. 「正在重连…」 stays the one
    // sentence on screen until the stream gives up or bytes arrive, instead
    // of turning into 「网络不可达」 under a live retry series.
    expect(model.getState().banner).toBe("resuming");
    expect(painted.filter((banner) => banner === "unreachable")).toEqual([]);
    model.close();
  });

  it("KIN-MOBILE-001 §8 慢: a give-up after a failed catch-up ends the band on unreachable", async () => {
    const fake = fakeStream();
    const retries: Array<() => void> = [];
    const manual = (run: () => void): (() => void) => {
      retries.push(run);
      return () => undefined;
    };
    const catchUp = deferred<Reply>();
    const fetchImpl = routedFetch((url) => {
      if (url.includes("since_seq=")) return catchUp.promise;
      return url.includes("/events") ? { body: RUNNING } : { body: task() };
    });
    const model = liveThread(fetchImpl, fake.source, {
      schedule: manual,
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 2 },
    });
    await model.start();
    await settle();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));

    // The reading stream spends its own retry budget first, so the press
    // starts from the failure sentence exactly like the other resume tests.
    fake.failOpen();
    fake.connections[0].end();
    await settle();
    retries[0]();
    await settle();
    retries[1]();
    await settle();
    expect(model.getState().banner).toBe("unreachable");

    // The press paints the pending sentence; the replacement stream's first
    // open fails and parks its own retry on the manual schedule.
    const first = model.resume();
    expect(model.getState().banner).toBe("resuming");
    await settle();
    expect(retries).toHaveLength(3);

    // The catch-up fails unreachable. The band stays: the retry series is
    // still live, and only its give-up is the newer, stronger fact.
    catchUp.resolve({ status: 500, body: {} });
    await first;
    await settle();
    expect(model.getState().banner).toBe("resuming");

    // Spend the replacement stream's retries to `maxAttempts`: the give-up
    // is the last word, and nothing repaints the pending sentence over it.
    retries[2]();
    await settle();
    retries[3]();
    await settle();
    expect(model.getState().banner).toBe("unreachable");
    expect(painted.lastIndexOf("resuming")).toBeLessThan(
      painted.lastIndexOf("unreachable"),
    );
    model.close();
  });

  it("KIN-MOBILE-001 §8: a phone-offline catch-up still ends the band on 设备离线", async () => {
    const { model, fake, catchUp } = await offlineModel({
      thread: { networkProbe: async () => ({ isConnected: false }) },
    });
    fake.holdOpen();
    const first = model.resume();
    expect(model.getState().banner).toBe("resuming");

    // The catch-up fails at the network layer and the phone itself reports no
    // network: that answer is precise, so it outranks the pending sentence.
    catchUp.reject(new Error("network down"));
    await first;
    await settle();

    expect(model.getState().banner).toBe("offline");
    model.close();
  });

  it("KIN-MOBILE-001 §8: a refused catch-up that is not a lost network never leaves resuming", async () => {
    const { model, fake, catchUp } = await offlineModel();
    fake.holdOpen();
    const first = model.resume();
    expect(model.getState().banner).toBe("resuming");

    // 404 -> rejected: the node answered, so the offline sentence would lie.
    catchUp.resolve({ status: 404, body: {} });
    await first;
    await settle();

    expect(model.getState().banner).toBeNull();
    model.close();
  });

  it("KIN-MOBILE-001 §8: a send during the resume is refused without a POST", async () => {
    const { model, fake, catchUp, prompts } = await offlineModel();
    fake.holdOpen();
    const first = model.resume();
    expect(model.getState().banner).toBe("resuming");

    expect(await model.send("pointless")).toEqual({
      ok: false,
      reason: "offline",
      status: null,
    });
    expect(prompts).toEqual([]);

    catchUp.resolve({ body: [] });
    await first;
    await settle();
    model.close();
  });

  it("KIN-MOBILE-001 §8: a healthy stream's resume paints no banner at all", async () => {
    const fake = fakeStream();
    const fetchImpl = routedFetch((url) =>
      url.includes("/events") ? { body: RUNNING } : { body: task() },
    );
    const model = liveThread(fetchImpl, fake.source);
    await model.start();
    await settle();
    expect(model.getState().banner).toBeNull();

    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));
    expect(await model.resume()).toBe(model.getState());
    await settle();

    expect(painted).toEqual([]);
    expect(fake.connections).toHaveLength(1);
    model.close();
  });
});

/**
 * KIN-MOBILE-001 §8 慢 — an *automatic* reconnect is quiet the first time.
 *
 * A Wi-Fi flap used to paint 「正在重连…」 the instant the stream dropped, even
 * when the retry healed within a second, so ordinary phone-network jitter read
 * as an app that keeps disconnecting. `stream.ts` now reports `connected` only
 * when a byte arrives and tells `onReconnect` how many retries have already
 * failed; the model keeps the first retry silent and paints the band only when
 * a retry follows a failed one. The band is a sentence, not a reload: the
 * turns already read stay exactly as they were, and the queue a band held back
 * is sent the moment the connection is back.
 */
describe("KIN-MOBILE-001 §8 慢 auto reconnect band", () => {
  it("KIN-MOBILE-001 §8 慢: the first connect paints no reconnecting band", async () => {
    const fake = fakeStream();
    const model = liveThread(reconnectFetch(), fake.source);
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));

    await model.start();
    await settle();

    expect(fake.connections).toHaveLength(1);
    expect(model.getState().banner).toBeNull();
    // A first connect is not a reconnect: the stream's first `connecting`
    // (never connected, no accepted-but-silent attempt) must never paint the
    // retry sentence.
    expect(painted).not.toContain("resuming");
    model.close();
  });

  it("KIN-MOBILE-001 §8 慢: a single transient reconnect paints no reconnecting band", async () => {
    const fake = fakeStream();
    const model = liveThread(reconnectFetch(), fake.source);

    await model.start();
    await settle();
    // The daemon's opening frame: only bytes make the stream connected.
    fake.connections[0].push(": ping\n\n");
    await settle();
    const before = model.getState().turns;
    expect(userTexts(before)).toEqual(["do it"]);

    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));

    // One flap: the stream drops and the first retry opens a new connection.
    fake.connections[0].end();
    await settle();
    expect(fake.connections).toHaveLength(2);

    // The retry is the first one of this outage, so nothing is painted while
    // it is in flight — a one-second reconnect must not flash a sentence.
    expect(painted).not.toContain("resuming");
    expect(model.getState().banner).toBeNull();
    // A sentence-free reconnect is not a reload either: the same rows.
    expect(model.getState().turns).toBe(before);

    // The retry delivers its opening byte: still no band, before or after.
    fake.connections[1].push(": ping\n\n");
    await settle();
    expect(painted).not.toContain("resuming");
    expect(model.getState().banner).toBeNull();
    model.close();
  });

  it("KIN-MOBILE-001 §8 慢: a retry that follows a failed one paints the band, and its first byte drops it", async () => {
    const fake = fakeStream();
    const retries: Array<() => void> = [];
    const manual = (run: () => void): (() => void) => {
      retries.push(run);
      return () => undefined;
    };
    const model = liveThread(reconnectFetch(), fake.source, { schedule: manual });

    await model.start();
    await settle();
    fake.connections[0].push(": ping\n\n");
    await settle();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));

    fake.failOpen();
    fake.connections[0].end();
    await settle();
    expect(retries).toHaveLength(1);

    // The first retry of the outage is the transient one: it is quiet even
    // though its own open fails and schedules another attempt.
    retries[0]();
    await settle();
    expect(retries).toHaveLength(2);
    expect(painted).not.toContain("resuming");
    expect(model.getState().banner).toBeNull();

    // The next attempt follows a failed one: that is the repeated failure the
    // person needs to read. It opens, but headers are not bytes — the band
    // stays up until the opening byte arrives.
    fake.allowOpen();
    retries[1]();
    await settle();
    expect(fake.connections).toHaveLength(2);
    expect(painted).toContain("resuming");
    expect(model.getState().banner).toBe("resuming");

    fake.connections[1].push(": ping\n\n");
    await settle();
    expect(model.getState().banner).toBeNull();
    expect(painted.filter((banner) => banner === "resuming")).toHaveLength(1);
    model.close();
  });

  it("KIN-MOBILE-001 §8 慢: a reconnect that gives up goes offline, not stuck on resuming", async () => {
    const fake = fakeStream();
    const retries: Array<() => void> = [];
    const manual = (run: () => void): (() => void) => {
      retries.push(run);
      return () => undefined;
    };
    const model = liveThread(reconnectFetch(), fake.source, {
      schedule: manual,
      backoff: { baseMs: 1, maxMs: 1, maxAttempts: 2 },
    });

    await model.start();
    await settle();
    fake.connections[0].push(": ping\n\n");
    await settle();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));

    fake.failOpen();
    fake.connections[0].end();
    await settle();
    retries[0]();
    await settle();
    // The second attempt follows a failed retry, so it paints the pending
    // line before its own open fails.
    retries[1]();
    await settle();

    // The give-up is the newer, stronger fact and must be the last word
    // rather than leaving `resuming` up on a dead connection.
    expect(painted).toContain("resuming");
    expect(model.getState().banner).toBe("unreachable");
    model.close();
  });

  it("KIN-MOBILE-001 §8 慢: a quiet reconnect whose catch-up ends the round flushes the queue", async () => {
    const fake = fakeStream();
    // A retry this test fires by hand, so the reconnect and its catch-up can
    // be observed between attempts instead of racing the immediate scheduler.
    const retries: Array<() => void> = [];
    const manual = (run: () => void): (() => void) => {
      retries.push(run);
      return () => undefined;
    };
    const prompts: string[] = [];
    const fetchImpl = reconnectFetch((url) => {
      if (url.endsWith("/prompt")) {
        prompts.push(url);
        return { body: task({ status: "running" }) };
      }
      if (url.includes("since_seq=")) {
        // The daemon finished the round while the stream was dead: only the
        // reconnect's catch-up can deliver its `result`.
        return { body: [event(4, "result", { is_error: false })] };
      }
      return null;
    });
    const model = liveThread(fetchImpl, fake.source, { schedule: manual });

    await model.start();
    await settle();
    fake.connections[0].push(": ping\n\n");
    await settle();
    expect(model.getState().running).toBe(true);
    // One prompt per round: a send during the open round waits in the queue.
    expect(await model.send("held while offline")).toEqual({ ok: true, queued: true });
    expect(prompts).toEqual([]);

    fake.failOpen();
    fake.connections[0].end();
    await settle();
    expect(retries).toHaveLength(1);

    // The first retry is quiet: no band holds the queue back, and the
    // catch-up's recovered result ends the round, so the held row goes out
    // without waiting for the stream to deliver a byte.
    retries[0]();
    await settle();

    expect(model.getState().banner).toBeNull();
    // The recovered result ended the old round; the flushed prompt opened
    // the next one, exactly as a stream-delivered result would.
    expect(model.getState().running).toBe(true);
    expect(prompts).toHaveLength(1);
    expect(model.getState().sendQueue).toEqual([]);
    expect(userTexts(model.getState().turns)).toContain("held while offline");
    model.close();
  });
});

/**
 * R-rn-reconnect-band-starvation — a network that takes the connection and
 * then starves it.
 *
 * A buffering proxy or a captive portal answers the stream request with
 * headers and then delivers no byte. The stream is not live and nothing
 * dropped, so the report must come from the accepted-but-silent attempts
 * themselves: by the second one, the person has waited through a real stall
 * and the band is the one cue for it (TASTE 15). A one-drop blip keeps its
 * quiet first retry (#971/#983), and the band comes down on the first byte.
 */
describe("R-rn-reconnect-band-starvation starved stream", () => {
  /** The stream seam, recording the resume cursor of every attempt. */
  function recordingStream(): {
    source: StreamSource;
    requests: StreamRequest[];
    connections: Array<{ push(chunk: string): void; end(): void }>;
  } {
    const requests: StreamRequest[] = [];
    const connections: Array<{ push(chunk: string): void; end(): void }> = [];
    return {
      requests,
      connections,
      source: {
        async open(request): Promise<StreamConnection> {
          requests.push(request);
          const queue = chunkQueue();
          connections.push({ push: queue.push, end: queue.end });
          return { status: 200, chunks: queue.iterable };
        },
      },
    };
  }

  it("R-rn-reconnect-band-starvation: a starved stream paints the reconnect band on its second attempt", async () => {
    const fake = recordingStream();
    const model = liveThread(reconnectFetch(), fake.source);
    await model.start();
    await settle();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));

    // The first connection is accepted and delivers nothing, then closes the
    // way a buffering proxy's response eventually does.
    fake.connections[0].end();
    await settle();

    // The retry is open and silent: that is the state the reader must be able
    // to name instead of watching a transcript that never moves.
    expect(fake.connections).toHaveLength(2);
    expect(model.getState().banner).toBe("resuming");
    expect(painted).toContain("resuming");
    model.close();
  });

  it("R-rn-reconnect-band-starvation: a stream that connected before the starvation paints on the retry after its silent attempt", async () => {
    // #986: the reading stream was live before the network starved it, so the
    // first retry after the drop is the quiet blip and the retry after that
    // first silence is the second retry -- the one that must paint.
    const fake = recordingStream();
    const model = liveThread(reconnectFetch(), fake.source);
    await model.start();
    await settle();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));

    fake.connections[0].push(frame(event(3)));
    await settle();
    fake.connections[0].end();
    await settle();
    expect(fake.connections).toHaveLength(2);
    expect(model.getState().banner).toBeNull();

    // The first retry was accepted and delivered nothing. The retry that
    // follows it carries the proof, so the band is up as it opens.
    fake.connections[1].end();
    await settle();
    expect(fake.connections).toHaveLength(3);
    expect(model.getState().banner).toBe("resuming");
    expect(painted).toContain("resuming");
    model.close();
  });

  it("R-rn-reconnect-band-starvation: a short blip still paints nothing", async () => {
    const fake = recordingStream();
    const model = liveThread(reconnectFetch(), fake.source);
    await model.start();
    await settle();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((next) => painted.push(next.banner));

    // A live stream, one drop, one quiet retry: the transient case #971/#983
    // keep sentence-free, even though the stream was silent before the drop
    // for as long as the opening byte took.
    fake.connections[0].push(": ping\n\n");
    await settle();
    fake.connections[0].end();
    await settle();
    expect(fake.connections).toHaveLength(2);
    expect(painted).not.toContain("resuming");
    expect(model.getState().banner).toBeNull();

    fake.connections[1].push(": ping\n\n");
    await settle();
    expect(painted).not.toContain("resuming");
    expect(model.getState().banner).toBeNull();
    model.close();
  });

  it("R-rn-reconnect-band-starvation: a restored stream clears the band and resumes after the applied seq", async () => {
    const fake = recordingStream();
    const model = liveThread(reconnectFetch(), fake.source);
    await model.start();
    await settle();

    // The first attempt is accepted and silent; the second paints the band.
    fake.connections[0].end();
    await settle();
    expect(model.getState().banner).toBe("resuming");
    expect(fake.connections).toHaveLength(2);

    // The first byte is the connection being back: the band comes down.
    fake.connections[1].push(frame(event(4)));
    await settle();
    expect(model.getState().banner).toBeNull();

    // Its close is an ordinary drop now, and the next request resumes after
    // the event that byte delivered, not from zero.
    fake.connections[1].end();
    await settle();
    expect(fake.connections).toHaveLength(3);
    expect(fake.requests[2].afterSeq).toBe(4);
    model.close();
  });
});

/**
 * R-rn-stream-stability — SSE accepted but unable to deliver bytes.
 *
 * A proxy in front of the node can buffer the response: the headers arrive,
 * the opening frame never does, and retrying cannot fix it. The model then
 * uses the durable log itself as the live channel — one read in flight at the
 * contiguous cursor, stopped on close — and the same merge owns order and
 * `(event_epoch, seq)` identity.
 */
describe("R-rn-stream-stability durable fallback", () => {
  /** Every open is accepted and produces no byte: the buffering signature. */
  function barrenSource(): StreamSource {
    return {
      async open(): Promise<StreamConnection> {
        return { status: 200, chunks: (async function* empty() {})() };
      },
    };
  }

  function message(seq: number, content: string): TaskEvent {
    return event(seq, "message", {
      speaker: "kin",
      content,
      visibility: { user: true, task: true },
    });
  }

  function sinceOf(url: string): number {
    const match = /since_seq=(\d+)/.exec(url);
    return match ? Number(match[1]) : 0;
  }

  it("R-rn-stream-stability: falls back to the durable log without gaps or duplicates", async () => {
    const ticks: Array<() => void> = [];
    const pollSchedule = (run: () => void): (() => void) => {
      ticks.push(run);
      return () => undefined;
    };
    const since: number[] = [];
    // The first catch-up sees a hole (seq 4 is not written yet), so the
    // cursor stays at 3; the next read re-asks from 3 and the log now has
    // 4, 5 and 6 — the merge fills the hole and drops the replayed 5.
    const batches: TaskEvent[][] = [
      [message(5, "five")],
      [message(4, "four"), message(5, "five"), message(6, "six")],
    ];
    const fetchImpl = routedFetch((url) => {
      if (url.includes("since_seq=") || url.endsWith("/events")) {
        // The first `/events` read is the initial load; the poll is the one
        // carrying since_seq.
        if (!url.includes("since_seq=")) return { body: RUNNING };
        since.push(sinceOf(url));
        return { body: batches.shift() ?? [] };
      }
      return { body: task() };
    });
    const model = liveThread(fetchImpl, barrenSource(), { pollSchedule });
    await model.start();
    await settle();

    // The stream was accepted twice and said nothing; the first durable read
    // starts from the contiguous cursor (RUNNING ends at seq 3).
    expect(since).toEqual([3]);
    const first = JSON.stringify(model.getState().turns);
    expect(first).toContain("five");
    expect(first).not.toContain("four");

    // The next tick only exists after the read settled: no overlap.
    expect(ticks).toHaveLength(1);
    await ticks[0]();
    await settle();

    // The hole kept the cursor at 3, so the next read asks again from there.
    expect(since).toEqual([3, 3]);
    const second = JSON.stringify(model.getState().turns);
    expect(second).toContain("four");
    expect(second).toContain("six");
    // The replayed seq 5 is one row, not two.
    expect(second.split('"five"')).toHaveLength(2);
    model.close();
  });

  it("R-rn-stream-stability: close drops a late fallback answer", async () => {
    const ticks: Array<() => void> = [];
    const pollSchedule = (run: () => void): (() => void) => {
      ticks.push(run);
      return () => undefined;
    };
    const pending: Array<(body: TaskEvent[]) => void> = [];
    const fetchImpl = jest.fn((input: string) => {
      const url = String(input);
      if (url.includes("since_seq=")) {
        return new Promise<Response>((resolve) => {
          pending.push((body) => resolve(ok(body)));
        });
      }
      return Promise.resolve(url.endsWith("/events") ? ok(RUNNING) : ok(task()));
    }) as unknown as typeof fetch;
    const model = liveThread(fetchImpl, barrenSource(), { pollSchedule });
    await model.start();
    await settle();

    // One read in flight, and the next tick is not scheduled until it lands.
    expect(pending).toHaveLength(1);
    expect(ticks).toHaveLength(0);

    pending.shift()?.([message(4, "four")]);
    await settle();
    expect(JSON.stringify(model.getState().turns)).toContain("four");
    // The loop — not a retry's side effect — is what asks again.
    expect(ticks).toHaveLength(1);

    ticks[0]();
    await settle();
    expect(pending).toHaveLength(1);

    const before = model.getState();
    model.close();
    pending[0]([message(5, "late")]);
    await settle();

    // The answer arrived after the screen closed: it must not repaint the
    // transcript, and the closed poll must not schedule another read.
    expect(model.getState().turns).toBe(before.turns);
    expect(JSON.stringify(model.getState().turns)).not.toContain("late");
    expect(ticks).toHaveLength(1);
  });

  it("R-rn-stream-stability: close cancels the scheduled poll and the captured tick cannot read again", async () => {
    const ticks: Array<() => void> = [];
    let cancels = 0;
    const pollSchedule = (run: () => void): (() => void) => {
      ticks.push(run);
      return () => {
        cancels += 1;
      };
    };
    let sinceReads = 0;
    const fetchImpl = routedFetch((url) => {
      if (url.includes("since_seq=")) {
        sinceReads += 1;
        return { body: [message(4, "four")] };
      }
      if (url.endsWith("/events")) return { body: RUNNING };
      return { body: task() };
    });
    const model = liveThread(fetchImpl, barrenSource(), { pollSchedule });
    await model.start();
    await settle();

    // The first fallback read has settled, so the next tick is parked in the
    // scheduler and close has a real cancellation to own.
    expect(sinceReads).toBe(1);
    expect(ticks).toHaveLength(1);

    model.close();
    expect(cancels).toBe(1);

    ticks[0]();
    await settle();
    expect(sinceReads).toBe(1);
  });

  it("R-rn-stream-stability: a failed fallback poll keeps the loop alive and a later read reopens the composer", async () => {
    const ticks: Array<() => void> = [];
    const pollSchedule = (run: () => void): (() => void) => {
      ticks.push(run);
      return () => undefined;
    };
    let sinceReads = 0;
    const fetchImpl = routedFetch((url) => {
      if (url.includes("since_seq=")) {
        sinceReads += 1;
        if (sinceReads === 1) return { status: 500, body: { code: "boom" } };
        return { body: [message(4, "four")] };
      }
      if (url.endsWith("/events")) return { body: RUNNING };
      return { body: task() };
    });
    const model = liveThread(fetchImpl, barrenSource(), { pollSchedule });
    await model.start();
    await settle();

    expect(sinceReads).toBe(1);
    expect(model.getState().banner).toBe("unreachable");
    expect(ticks).toHaveLength(1);

    ticks[0]();
    await settle();

    expect(sinceReads).toBe(2);
    expect(JSON.stringify(model.getState().turns)).toContain("four");
    expect(model.getState().banner).toBeNull();
    model.close();
  });

  it("KIN-MOBILE-001 §8 失败: the retry during a failed fallback poll reads at once instead of on the next tick", async () => {
    const ticks: Array<() => void> = [];
    const pollSchedule = (run: () => void): (() => void) => {
      ticks.push(run);
      return () => undefined;
    };
    let sinceReads = 0;
    const fetchImpl = routedFetch((url) => {
      if (url.includes("since_seq=")) {
        sinceReads += 1;
        if (sinceReads === 1) return { status: 500, body: { code: "boom" } };
        return { body: [message(4, "four")] };
      }
      if (url.endsWith("/events")) return { body: RUNNING };
      return { body: task() };
    });
    const model = liveThread(fetchImpl, barrenSource(), { pollSchedule });
    const banners: Array<string | null> = [];
    model.subscribe((next) => banners.push(next.banner));
    await model.start();
    await settle();

    // The first fallback read failed: the sentence is up, the 重试 is drawn,
    // and the next read is parked on the armed tick.
    expect(sinceReads).toBe(1);
    expect(model.getState().banner).toBe("unreachable");
    expect(ticks).toHaveLength(1);

    // The press, with the armed tick never advanced: it must read now.
    // Only the press window is recorded: a starved stream that has never
    // connected paints its own band on its second silent attempt before it
    // hands over (`R-rn-reconnect-band-starvation`), which belongs to the
    // network, not to this durable retry.
    banners.length = 0;
    await model.resume();
    await settle();

    expect(sinceReads).toBe(2);
    expect(JSON.stringify(model.getState().turns)).toContain("four");
    expect(model.getState().banner).toBeNull();
    // The immediate read is a durable read, not a reconnect: no band.
    expect(banners).not.toContain("resuming");
    model.close();
  });

  it("KIN-MOBILE-001 §8 失败: a retry while a fallback read is in flight adds no second read and no stream", async () => {
    type Armed = { run: () => void; cancelled: boolean };
    const armed: Armed[] = [];
    const pollSchedule = (run: () => void): (() => void) => {
      const entry: Armed = { run, cancelled: false };
      armed.push(entry);
      return () => {
        if (entry.cancelled) return;
        entry.cancelled = true;
      };
    };
    const pendingRead = deferred<Reply>();
    let sinceReads = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchImpl = routedFetch(async (url) => {
      if (url.includes("since_seq=")) {
        sinceReads += 1;
        if (sinceReads === 1) return { status: 500, body: { code: "boom" } };
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          return await pendingRead.promise;
        } finally {
          inFlight -= 1;
        }
      }
      if (url.endsWith("/events")) return { body: RUNNING };
      return { body: task() };
    });
    let streamOpens = 0;
    const countingBarrenSource: StreamSource = {
      async open(): Promise<StreamConnection> {
        streamOpens += 1;
        return { status: 200, chunks: (async function* empty() {})() };
      },
    };
    const model = liveThread(fetchImpl, countingBarrenSource, { pollSchedule });
    await model.start();
    await settle();

    expect(sinceReads).toBe(1);
    expect(model.getState().banner).toBe("unreachable");
    const opensBeforeRetry = streamOpens;

    // Two presses while the retry's read is still unanswered: the in-flight
    // read already is the retry, so neither may add another.
    await model.resume();
    await model.resume();
    await settle();

    expect(sinceReads).toBe(2);
    expect(maxInFlight).toBe(1);
    expect(streamOpens).toBe(opensBeforeRetry);

    pendingRead.resolve({ body: [message(4, "four")] });
    await settle();

    expect(model.getState().banner).toBeNull();
    // The cancelled tick never runs: exactly one loop continues.
    expect(armed.filter((entry) => !entry.cancelled)).toHaveLength(1);
    expect(sinceReads).toBe(2);
    expect(streamOpens).toBe(opensBeforeRetry);
    model.close();
  });

  it("R-rn-stream-stability: resume during a working fallback keeps the poll alive", async () => {
    const ticks: Array<() => void> = [];
    const pollSchedule = (run: () => void): (() => void) => {
      ticks.push(run);
      return () => undefined;
    };
    let sinceReads = 0;
    let streamOpens = 0;
    const countingBarrenSource: StreamSource = {
      async open(): Promise<StreamConnection> {
        streamOpens += 1;
        return { status: 200, chunks: (async function* empty() {})() };
      },
    };
    const fetchImpl = routedFetch((url) => {
      if (url.includes("since_seq=")) {
        sinceReads += 1;
        return { body: [message(4, "four")] };
      }
      if (url.endsWith("/events")) return { body: RUNNING };
      return { body: task() };
    });
    const model = liveThread(fetchImpl, countingBarrenSource, { pollSchedule });
    await model.start();
    await settle();

    // The fallback is working: the first read succeeded, so no sentence is up
    // and the next tick is armed.
    expect(sinceReads).toBe(1);
    expect(model.getState().banner).toBeNull();
    expect(ticks).toHaveLength(1);

    const opensBeforeResume = streamOpens;
    const stateBeforeResume = model.getState();
    expect(await model.resume()).toBe(stateBeforeResume);
    await settle();
    expect(streamOpens).toBe(opensBeforeResume);
    expect(sinceReads).toBe(1);
    expect(model.getState().banner).toBeNull();

    ticks[0]();
    await settle();

    expect(sinceReads).toBe(2);
    expect(JSON.stringify(model.getState().turns)).toContain("four");
    expect(model.getState().banner).toBeNull();
    expect(streamOpens).toBe(opensBeforeResume);
    model.close();
  });

  it("R-rn-stream-stability: a rewritten tail during the fallback is adopted and re-read from its start", async () => {
    const ticks: Array<() => void> = [];
    const pollSchedule = (run: () => void): (() => void) => {
      ticks.push(run);
      return () => undefined;
    };
    let eventsReads = 0;
    const since: number[] = [];
    const fetchImpl = routedFetch((url) => {
      if (url.includes("since_seq=")) {
        since.push(sinceOf(url));
        return { body: [{ ...message(2, "rewritten"), event_epoch: 1 }] };
      }
      if (url.endsWith("/events")) {
        eventsReads += 1;
        // The initial load is epoch 0; the fallback's refetch from the start
        // of the rewritten tail answers the new epoch in full.
        return {
          body:
            eventsReads === 1
              ? RUNNING
              : [{ ...message(1, "rewritten"), event_epoch: 1 }],
        };
      }
      return { body: task() };
    });
    const model = liveThread(fetchImpl, barrenSource(), { pollSchedule });
    await model.start();
    await settle();

    // The old epoch's rows are gone, and the cursor restarted at the new
    // tail (no `since_seq` means 0): a cursor from the old epoch cannot
    // address the rewritten log.
    const rendered = JSON.stringify(model.getState().turns);
    expect(rendered).toContain("rewritten");
    expect(rendered).not.toContain("do it");
    expect(since).toEqual([3]);
    expect(eventsReads).toBe(2);
    model.close();
  });
});

/**
 * R-rn-stream-soak — ten simulated minutes on a flaky phone network.
 *
 * #971 (`1e9b056f`) made an automatic reconnect quiet the first time and the
 * transcript merge idempotent, and unit-tested single cycles. The parity
 * inventory's `R-rn-stream-stability` row asks for the soak proof: ten minutes
 * without a band that flaps, and without a lost or duplicated event. This
 * drives the production model through fourteen reconnect cycles — flaps, deep
 * outages, two give-ups, and a buffering proxy that hands over to the durable
 * fallback — on a hand-fired clock. No simulator and no real time: every retry
 * delay the stream asks for is recorded and summed with the scripted uptime
 * between drops.
 */
describe("R-rn-stream-soak — ten simulated minutes", () => {
  /** How long each connection carried events between two drops. */
  const CYCLE_UPTIME_MS = 45_000;

  function sinceSeqOf(url: string): number {
    const match = /since_seq=(\d+)/.exec(url);
    return match ? Number(match[1]) : 0;
  }

  it("R-rn-stream-soak: ten simulated minutes of flaky network paint the band only for outages that survive a retry", async () => {
    const fake = fakeStream();
    // Every wait the stream asks for is recorded with its delay and fired by
    // hand. The virtual clock is what the test owns; nothing sleeps.
    type Wait = { run: () => void; delayMs: number; cancelled: boolean };
    const waits: Wait[] = [];
    const delays: number[] = [];
    let virtualMs = 0;
    const manual = (run: () => void, delayMs: number): (() => void) => {
      const wait: Wait = { run, delayMs, cancelled: false };
      waits.push(wait);
      return () => {
        wait.cancelled = true;
      };
    };
    // The fallback poll is armed, never fired: this soak proves the handover,
    // not the poll's cadence (the durable-fallback suite owns that).
    const pollWaits: Array<() => void> = [];
    const pollSchedule = (run: () => void): (() => void) => {
      pollWaits.push(run);
      return () => undefined;
    };

    // The server's authoritative log: the initial read's RUNNING prefix, then
    // every event this soak's daemon writes. A stream delivers what it can; any
    // reconnect catches up from its own cursor through `since_seq`.
    const log: TaskEvent[] = [...RUNNING];
    let nextSeq = 4;
    let written = 0;
    const catchUps: number[] = [];
    const fetchImpl = reconnectFetch((url) => {
      if (url.includes("since_seq=")) {
        const since = sinceSeqOf(url);
        catchUps.push(since);
        return { body: log.filter((entry) => entry.seq > since) };
      }
      if (url.endsWith("/events")) return { body: [...log] };
      return null;
    });

    const model = liveThread(fetchImpl, fake.source, {
      schedule: manual,
      pollSchedule,
      backoff: { baseMs: 500, maxMs: 15_000, maxAttempts: 5 },
    });

    // The banner as the screen repaints it: a value change is one appearance,
    // while the model may publish the same sentence on every retry. A paint
    // caused by the person's own 重试 is tagged so an automatic flap can never
    // hide in it.
    let lastBanner: ThreadState["banner"] = null;
    const paints: Array<{ banner: ThreadState["banner"]; manual: boolean }> = [];
    let manualResume = false;
    model.subscribe((next) => {
      if (next.banner === lastBanner) return;
      lastBanner = next.banner;
      paints.push({ banner: next.banner, manual: manualResume });
    });

    const connection = () => {
      const current = fake.connections[fake.connections.length - 1];
      if (!current) throw new Error("the soak expected an open stream connection");
      return current;
    };
    const pendingWaits = () => waits.filter((wait) => !wait.cancelled);

    function writeMessage(label: string): TaskEvent {
      written += 1;
      const next = event(nextSeq, "message", {
        speaker: "kin",
        // A fixed-width counter keeps every server message a distinct string,
        // so one occurrence can be counted without a prefix matching another.
        content: `soak ${label} ${String(written).padStart(3, "0")}`,
        visibility: { user: true, task: true },
      });
      nextSeq += 1;
      log.push(next);
      return next;
    }

    function writeResult(): TaskEvent {
      const next = event(nextSeq, "result", { is_error: false });
      nextSeq += 1;
      log.push(next);
      return next;
    }

    /** Fire the next armed retry, charging its delay to the virtual clock. */
    async function fireWait(): Promise<void> {
      const index = waits.findIndex((wait) => !wait.cancelled);
      if (index < 0) throw new Error("the soak expected a scheduled retry");
      const [wait] = waits.splice(index, 1);
      delays.push(wait.delayMs);
      virtualMs += wait.delayMs;
      wait.run();
      await settle();
    }

    /** The server's whole log, projected once: no missing and no duplicate. */
    function expectTranscript(status: Task["status"] = "running"): void {
      expect(model.getState().turns).toEqual(projectThread(log, task({ status })));
      const rendered = JSON.stringify(model.getState().turns);
      for (const entry of log) {
        const content = entry.payload.content;
        if (typeof content !== "string") continue;
        expect(rendered.split(content)).toHaveLength(2);
      }
    }

    async function drop(): Promise<void> {
      connection().end();
      await settle();
    }

    // The soak opens on a healthy, already-connected stream (the first connect
    // is not a reconnect and has its own case above).
    await model.start();
    await settle();
    expect(model.getState().status).toBe("ready");
    connection().push(": ping\n\n");
    await settle();
    expect(model.getState().banner).toBeNull();
    expectTranscript();

    /**
     * A one-second Wi-Fi flap: the connection drops and the first retry heals
     * it. Nothing may appear on screen.
     */
    async function flap(label: string): Promise<void> {
      const paintMark = paints.length;
      await drop();
      expect(pendingWaits()).toHaveLength(1);
      const opensBefore = fake.connections.length;
      await fireWait();
      expect(fake.connections).toHaveLength(opensBefore + 1);
      connection().push(frame(writeMessage(`${label} live`)));
      connection().push(frame(writeMessage(`${label} again`)));
      await settle();
      expect(
        paints.slice(paintMark).filter((paint) => paint.banner === "resuming"),
      ).toHaveLength(0);
      expect(model.getState().banner).toBeNull();
      expectTranscript();
      virtualMs += CYCLE_UPTIME_MS;
    }

    /**
     * A real outage: at least two consecutive opens fail before one lands.
     * The band appears once, and the durable catch-up is the only way the
     * events the daemon wrote meanwhile reach the transcript.
     */
    async function deep(failedOpens: number, label: string): Promise<void> {
      const paintMark = paints.length;
      // Written while the phone is off the air: no stream can deliver these.
      const missed = [
        writeMessage(`${label} missed`),
        writeMessage(`${label} late`),
      ];
      fake.failOpen();
      await drop();
      for (let attempt = 0; attempt < failedOpens; attempt += 1) {
        await fireWait();
      }
      fake.allowOpen();
      const opensBefore = fake.connections.length;
      await fireWait();
      expect(fake.connections).toHaveLength(opensBefore + 1);
      // The daemon replays past the cursor, and the merge drops the seq the
      // catch-up already applied: one row, not two.
      connection().push(frame(missed[1]));
      connection().push(frame(writeMessage(`${label} live`)));
      await settle();
      const resuming = paints
        .slice(paintMark)
        .filter((paint) => paint.banner === "resuming");
      expect(resuming).toHaveLength(1);
      expect(resuming[0].manual).toBe(false);
      expect(model.getState().banner).toBeNull();
      expectTranscript();
      virtualMs += CYCLE_UPTIME_MS;
    }

    /**
     * The outage that outlives the retry budget: five failed opens reach
     * `offline`. The give-up sentence is the last word — no late retry may
     * repaint the pending band over it.
     */
    async function giveUp(): Promise<void> {
      const paintMark = paints.length;
      fake.failOpen();
      await drop();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await fireWait();
      }
      expect(pendingWaits()).toHaveLength(0);
      expect(paints.slice(paintMark).map((paint) => paint.banner)).toEqual([
        "resuming",
        "unreachable",
      ]);
      expect(paints.slice(paintMark).every((paint) => !paint.manual)).toBe(true);
      expect(model.getState().banner).toBe("unreachable");
      // Nothing late arrives to overwrite the stronger fact.
      await settle();
      expect(paints.slice(paintMark).map((paint) => paint.banner)).toEqual([
        "resuming",
        "unreachable",
      ]);
    }

    /** The person's own 重试 after a give-up: a fresh stream and a real recovery. */
    async function recover(label: string): Promise<void> {
      const opensBefore = fake.connections.length;
      fake.allowOpen();
      manualResume = true;
      try {
        await model.resume();
      } finally {
        manualResume = false;
      }
      await settle();
      expect(fake.connections).toHaveLength(opensBefore + 1);
      connection().push(frame(writeMessage(`${label} recovered`)));
      await settle();
      expect(model.getState().banner).toBeNull();
      expectTranscript();
      virtualMs += CYCLE_UPTIME_MS;
    }

    /**
     * A give-up whose manual retry lands on a buffering proxy: the response is
     * accepted, no byte arrives, twice — the stream stops retrying and the
     * durable log becomes the live channel. The person then reopens a real
     * stream, which is what the soak continues on.
     */
    async function proxyHandover(label: string): Promise<void> {
      const paintMark = paints.length;
      await giveUp();

      fake.allowOpen();
      manualResume = true;
      try {
        const resumed = model.resume();
        // The press's own pending line is published synchronously; the
        // starved retry the new stream reports afterwards is the network's
        // paint, not the person's (`R-rn-reconnect-band-starvation`).
        manualResume = false;
        await settle();
        // First accepted, empty response.
        connection().end();
        await settle();
        expect(pendingWaits()).toHaveLength(1);
        // Second: enough evidence, hand over to the durable fallback.
        await fireWait();
        connection().end();
        await settle();
        await resumed;
      } finally {
        manualResume = false;
      }
      await settle();

      expect(
        paints
          .slice(paintMark)
          .some((paint) => paint.banner === "resuming" && paint.manual),
      ).toBe(true);
      expect(model.getState().banner).toBeNull();
      expect(pollWaits.length).toBeGreaterThanOrEqual(1);
      const opens = fake.connections.length;
      await settle();
      expect(fake.connections).toHaveLength(opens);
      expectTranscript();

      // The person reopens the conversation: a real stream takes the channel
      // back from the poll.
      await model.start();
      await settle();
      connection().push(frame(writeMessage(`${label} reopened`)));
      await settle();
      expect(model.getState().banner).toBeNull();
      expectTranscript();
      virtualMs += CYCLE_UPTIME_MS;
    }

    /**
     * The last flap carries the round's own `result`: the retry recovers and
     * the conversation settles, still without a band.
     */
    async function finalFlap(): Promise<void> {
      const paintMark = paints.length;
      await drop();
      await fireWait();
      connection().push(frame(writeResult()));
      await settle();
      expect(
        paints.slice(paintMark).filter((paint) => paint.banner === "resuming"),
      ).toHaveLength(0);
      expect(model.getState().banner).toBeNull();
      expect(model.getState().running).toBe(false);
      expectTranscript("succeeded");
    }

    // Fourteen reconnect cycles: seven flaps, four deep outages, two
    // give-ups (one recovered by a stream, one by the fallback). A flap is
    // what Ethan's one-second Wi-Fi walk produced; the deep ones and the two
    // give-ups are the outages a person must be able to read.
    await flap("flap-01");
    await deep(2, "deep-02");
    await flap("flap-03");
    await deep(3, "deep-04");
    await flap("flap-05");
    await giveUp();
    await recover("recover-06");
    await flap("flap-07");
    await deep(2, "deep-08");
    await flap("flap-09");
    await proxyHandover("proxy-10");
    await flap("flap-11");
    await deep(2, "deep-12");
    await flap("flap-13");
    await finalFlap();

    const automaticResuming = paints.filter(
      (paint) => paint.banner === "resuming" && !paint.manual,
    );
    // Four deep outages and two give-ups, plus the starved retry inside the
    // proxy handover: a network that accepts the connection and delivers no
    // byte paints on the retry that follows, then the fallback owns the
    // channel (R-rn-reconnect-band-starvation). The seven flaps painted
    // nothing.
    expect(automaticResuming).toHaveLength(7);
    expect(
      paints.filter((paint) => paint.banner === "resuming" && paint.manual),
    ).toHaveLength(2);
    // Every cycle ended in a readable state, never on the pending sentence.
    expect(paints[paints.length - 1].banner).toBeNull();
    // Ten simulated minutes: 13 full cycles of 45 s uptime between drops plus
    // every retry delay the stream actually asked to wait (8 flap drops at
    // 0.5 s, including the final one; three 2-open outages at 3.5 s; one
    // 3-open outage at 7.5 s; two give-ups at 15.5 s; one barren retry at
    // 0.5 s). Pinned so the simulated clock cannot silently shrink.
    expect(virtualMs).toBe(638_500);
    expect(delays.length).toBe(32);
    expect(catchUps.length).toBeGreaterThanOrEqual(12);
    // Final recovery: the banner is down and the last thing the stream did was
    // carry the round's result into the transcript.
    expect(model.getState().banner).toBeNull();
    expect(model.getState().running).toBe(false);
    expect(model.getState().status).toBe("ready");
    expectTranscript("succeeded");
    model.close();
  });
});
