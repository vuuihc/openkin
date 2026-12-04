import { describe, expect, it, jest } from "@jest/globals";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import { buildChatItems, groupIntoTurns, mergeProcessRuns, type Turn } from "../../../ui/src/components/chat/transcriptProjection";
import { createQueueMemory } from "./queueMemory";
import { createThread, loadThread, projectThread, type ThreadOptions, type ThreadState } from "./threadModel";
import type { StreamConnection, StreamRequest, StreamSource } from "./stream";

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";
const VIS = { user: true, task: true } as const;

const task = (overrides: Partial<Task> = {}): Task => ({
  id: TASK_ID, title: "A conversation", agent: "kin", cwd: "/work", prompt: "hello", model: "model-x",
  status: "running", tokens_in: 0, tokens_out: 0, created_at: 1, event_epoch: 0, ...overrides,
});
const event = (seq: number, type = "message", payload: TaskEvent["payload"] = {}): TaskEvent => ({
  task_id: TASK_ID, event_epoch: 0, seq, ts: 1_000 + seq, type, payload,
});
const userEv = (seq: number, content: string): TaskEvent =>
  event(seq, "message", { speaker: "user", role: "user", content, visibility: VIS });
const kinEv = (seq: number, content: string): TaskEvent =>
  event(seq, "message", { speaker: "kin", content, visibility: VIS });
const resEv = (seq: number, is_error = false): TaskEvent => event(seq, "result", { is_error });

const HISTORY: TaskEvent[] = [
  userEv(1, "run the tests"),
  event(2, "task_started"),
  event(3, "message", { speaker: "kin", role: "reasoning", content: [{ type: "text", text: "checking the failing suite" }], partial: true, phase: "progress" }),
  event(4, "tool_use", { speaker: "kin", tool_use_id: "call-1", name: "bash", input: { command: "npm test" }, visibility: VIS }),
  event(5, "tool_result", { speaker: "kin", tool_use_id: "call-1", name: "bash", output: "ok", ok: true, visibility: VIS }),
  kinEv(6, "all green"),
  resEv(7),
];
const RUNNING: TaskEvent[] = [userEv(1, "do it"), event(2, "task_started"), kinEv(3, "working")];

const frame = (v: TaskEvent) => `event: event\ndata: ${JSON.stringify({ kind: "event", data: v })}\n\n`;
const taskFrame = (v: Task) => `event: task_update\ndata: ${JSON.stringify({ kind: "task_update", data: v })}\n\n`;
const ok = (body: unknown, status = 200): Response =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

type Reply = { status?: number; body: unknown };
type Router = (url: string, init?: RequestInit) => Reply | Promise<Reply>;
const routedFetch = (route: Router): typeof fetch =>
  jest.fn(async (input: string, init?: RequestInit) => { const r = await route(input, init); return ok(r.body, r.status ?? 200); }) as unknown as typeof fetch;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (r?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function chunkQueue() {
  const pending: string[] = [];
  let waiting: ((r: IteratorResult<string>) => void) | null = null;
  let ended = false;
  return {
    iterable: {
      [Symbol.asyncIterator]: (): AsyncIterator<string> => ({
        next: () => pending.length > 0 ? Promise.resolve({ done: false, value: pending.shift()! })
          : ended ? Promise.resolve({ done: true, value: undefined }) : new Promise((r) => { waiting = r; }),
      }),
    },
    push: (c: string) => { if (waiting) { const r = waiting; waiting = null; r({ done: false, value: c }); } else pending.push(c); },
    end: () => { ended = true; if (waiting) { const r = waiting; waiting = null; r({ done: true, value: undefined }); } },
  };
}

const immediate = (run: () => void): (() => void) => (queueMicrotask(run), () => undefined);
async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0));
}

function fakeStream(options: { barren?: boolean } = {}) {
  const requests: StreamRequest[] = [];
  const connections: Array<{ push(chunk: string): void; end(): void }> = [];
  let failing = false;
  let held = false;
  const conn = (idx = connections.length - 1) => {
    const c = connections[idx];
    if (!c) throw new Error(`missing connection ${idx}`);
    return c;
  };
  return {
    requests, connections, conn,
    failOpen() { failing = true; },
    allowOpen() { failing = false; },
    holdOpen() { held = true; },
    async emit(ev: TaskEvent, idx?: number) { conn(idx).push(frame(ev)); await settle(); },
    async emitTask(t: Task, idx?: number) { conn(idx).push(taskFrame(t)); await settle(); },
    async ping(idx?: number) { conn(idx).push(": ping\n\n"); await settle(); },
    async drop(idx?: number) { conn(idx).end(); await settle(); },
    source: {
      async open(request): Promise<StreamConnection> {
        requests.push(request);
        if (options.barren) return { status: 200, chunks: (async function* () {})() };
        if (held) return new Promise<StreamConnection>(() => undefined);
        if (failing) throw new Error("unreachable");
        const q = chunkQueue();
        connections.push({ push: q.push, end: q.end });
        return { status: 200, chunks: q.iterable };
      },
    } satisfies StreamSource,
  };
}

const liveThread = (fetchImpl: typeof fetch, source: StreamSource = fakeStream().source, extra: Partial<ThreadOptions> = {}) =>
  createThread({ origin: ORIGIN, token: TOKEN, taskId: TASK_ID, fetchImpl, source, schedule: immediate, ...extra });

async function startedThread(fetchImpl: typeof fetch, extra: Partial<ThreadOptions> = {}, streamOpts: { barren?: boolean } = {}) {
  const fake = fakeStream(streamOpts);
  const model = liveThread(fetchImpl, fake.source, extra);
  await model.start();
  await settle();
  return { model, fake };
}

const reconnectFetch = (extra: (url: string, init?: RequestInit) => Reply | Promise<Reply> | null = () => null): typeof fetch =>
  routedFetch((url, init) => extra(url, init) ?? (url.includes("since_seq=") ? { body: [] } : url.includes("/events") ? { body: RUNNING } : { body: task() }));

const eventsFetch = (events: TaskEvent[], taskOverrides: Partial<Task> = {}): typeof fetch =>
  routedFetch((url) => (url.endsWith("/events") ? { body: events } : { body: task(taskOverrides) }));

const promptFetch = (
  onPrompt: (text: string) => Reply | Promise<Reply>,
  events: TaskEvent[] = RUNNING,
  taskOverrides: Partial<Task> = {},
): typeof fetch =>
  routedFetch((url, init) =>
    url.endsWith("/prompt")
      ? onPrompt((JSON.parse(String(init?.body)) as { prompt: string }).prompt)
      : url.endsWith("/events") ? { body: events } : { body: task(taskOverrides) },
  );

function manualSchedule() {
  const entries: Array<{ run: () => void; delayMs: number; cancelled: boolean }> = [];
  const schedule = (run: () => void, delayMs = 0): (() => void) => {
    const entry = { run, delayMs, cancelled: false };
    entries.push(entry);
    return () => { entry.cancelled = true; };
  };
  const fire = async (idx: number) => { entries[idx]?.run(); await settle(); };
  return { schedule, entries, runs: () => entries.map((e) => e.run), fire };
}

const sinceSeqOf = (url: string) => Number(/since_seq=(\d+)/.exec(url)?.[1] ?? 0);
const userTexts = (turns: readonly Turn[]) => turns.flatMap((t) => (t.kind === "user" ? [t.item.text] : []));
const pendingTurns = (turns: readonly Turn[]) => turns.filter((t) => t.kind === "user" && t.item.key.startsWith("pending-"));
const metaKeys = (turns: readonly Turn[]) =>
  turns.flatMap((t) => (t.kind === "agent" ? t.items : [t.item]).filter((i) => i.kind === "meta").map((i) => i.key));
const rendered = (model: ReturnType<typeof liveThread>) => JSON.stringify(model.getState().turns);

describe("KIN-MOBILE-001 R4 thread model", () => {
  it.each([
    { status: "running" as const, settled: false, count: 2 },
    { status: "succeeded" as const, settled: true, count: 1 },
  ])("KIN-MOBILE-001 R4: a $status history projects identically to the web transcript", async ({ status, settled, count }) => {
    const snapshot = await loadThread(ORIGIN, TOKEN, TASK_ID, { fetchImpl: eventsFetch(HISTORY, { status }) });
    const expected = groupIntoTurns(mergeProcessRuns(buildChatItems(HISTORY, "kin", "model-x", settled, status), !settled), "kin", "model-x");
    expect(snapshot).toMatchObject({ status: "ready", turns: expected, running: !settled });
    const agent = snapshot.turns[1];
    if (agent?.kind !== "agent") throw new Error("expected an agent turn");
    const progress = agent.items.filter((i) => i.kind === "progress");
    expect(progress).toHaveLength(count);
    if (settled) {
      expect(progress[0]).toMatchObject({ steps: [{ kind: "note", text: "checking the failing suite" }, { kind: "tool", name: "bash", status: "done" }] });
    } else {
      expect(progress[0]).toMatchObject({ prose: true, steps: [{ kind: "note", text: "checking the failing suite" }] });
      expect(progress[1]).toMatchObject({ steps: [{ kind: "tool", name: "bash", status: "done" }] });
    }
  });

  it.each([["Release notes", "Release notes"], ["", ""]])("KIN-MOBILE-001 §3: read carries task title %j", async (title, expected) => {
    const model = liveThread(eventsFetch(HISTORY, { title, status: "succeeded" }));
    await model.load();
    expect(model.getState()).toMatchObject({ status: "ready", title: expected });
    if (title === "") expect(model.getState().title).not.toBe(TASK_ID);
  });

  it("KIN-MOBILE-001 R4: late load dropped; unchanged turn keeps identity; close drops in-flight read", async () => {
    const first = projectThread(HISTORY, task());
    const again = projectThread(HISTORY, task(), first);
    again.forEach((turn, i) => expect(turn).toBe(first[i]));
    const changed = projectThread([...HISTORY, kinEv(8, "one more thing")], task(), first);
    expect(changed[0]).toBe(first[0]);
    expect(changed[1]).not.toBe(first[1]);

    const pending: Array<(res: Response) => void> = [];
    const m1 = createThread({ origin: ORIGIN, token: TOKEN, taskId: TASK_ID, fetchImpl: jest.fn(() => new Promise<Response>((r) => { pending.push(r); })) as unknown as typeof fetch });
    const p1 = m1.load();
    const p2 = m1.load();
    pending[2](ok(task({ title: "newer" }))); pending[3](ok([userEv(1, "second answer")]));
    await p2;
    pending[0](ok(task({ title: "older" }))); pending[1](ok([userEv(1, "first answer")]));
    await p1;
    expect(rendered(m1)).toContain("second");
    expect(rendered(m1)).not.toContain("first answer");
    m1.close();

    const gate = deferred<void>();
    const m2 = createThread({
      origin: ORIGIN, token: TOKEN, taskId: TASK_ID,
      fetchImpl: jest.fn(async (url: string) => { await gate.promise; return url.endsWith("/events") ? ok([]) : ok(task()); }) as unknown as typeof fetch,
    });
    const seen: ThreadState[] = [];
    m2.subscribe((s) => seen.push(s));
    const inFlight = m2.load();
    expect(m2.getState().status).toBe("loading");
    m2.close();
    const atClose = seen.length;
    gate.resolve();
    await inFlight;
    expect(seen).toHaveLength(atClose);
    expect(m2.getState()).toMatchObject({ status: "loading", turns: [] });
  });

  it.each([
    { status: 401, reason: "expired", banner: null },
    { status: 404, reason: "rejected", banner: null },
    { status: 500, reason: "unreachable", banner: "unreachable" },
  ] as const)("KIN-MOBILE-001 R4: failed read HTTP $status -> $reason", async (expected) => {
    const snapshot = await loadThread(ORIGIN, TOKEN, TASK_ID, { fetchImpl: routedFetch(() => ({ status: expected.status, body: {} })) });
    expect(snapshot).toMatchObject({
      taskId: TASK_ID, status: "error", turns: [], running: false, banner: expected.banner, reason: expected.reason, task: null, events: [],
    });
  });

  it("KIN-MOBILE-001 R4: network reject read -> unreachable; offline refresh keeps prior turns", async () => {
    expect(await loadThread(ORIGIN, TOKEN, TASK_ID, { fetchImpl: (() => Promise.reject(new TypeError("network down"))) as unknown as typeof fetch }))
      .toMatchObject({ status: "error", banner: "unreachable", reason: "unreachable", turns: [], task: null, events: [] });

    let call = 0;
    const model = createThread({
      origin: ORIGIN, token: TOKEN, taskId: TASK_ID,
      fetchImpl: routedFetch((url) => (++call > 2 ? { status: 500, body: {} } : url.endsWith("/events") ? { body: HISTORY } : { body: task() })),
    });
    const read = await model.load();
    const refresh = await model.load();
    expect(refresh).toMatchObject({ status: "error", reason: "unreachable", banner: "unreachable" });
    expect(refresh.turns).toBe(read.turns);
    model.close();
  });

  it("KIN-MOBILE-001 R4: streamed chunk appends without redrawing earlier turns; duplicate seq is ignored", async () => {
    const { model, fake } = await startedThread(eventsFetch(RUNNING));
    const earlier = model.getState().turns[0];
    await fake.emit(kinEv(4, "more"));
    expect(model.getState().turns[0]).toBe(earlier);
    expect(rendered(model)).toContain("more");
    const settled = model.getState().turns;
    await fake.emit(kinEv(4, "more"));
    expect(model.getState().turns).toBe(settled);
    model.close();
  });

  it("KIN-MOBILE-001 R4: send while running queues, cancels, and flushes one per round in order", async () => {
    const prompts: string[] = [];
    const { model, fake } = await startedThread(promptFetch((p) => (prompts.push(p), { body: task() })));
    for (const text of ["first", "second", "third"]) expect(await model.send(text)).toEqual({ ok: true, queued: true });
    expect(prompts).toEqual([]);
    model.cancelQueued(model.getState().sendQueue[2].id);
    expect(model.getState().sendQueue.map((i) => i.text)).toEqual(["first", "second"]);

    await fake.emit(resEv(4));
    expect(prompts).toEqual(["first"]);
    expect(model.getState().sendQueue.map((i) => i.text)).toEqual(["second"]);
    expect(model.getState().running).toBe(true);

    await fake.emit(resEv(5));
    expect(prompts).toEqual(["first", "second"]);
    expect(model.getState().sendQueue).toEqual([]);
    model.close();
  });

  it("KIN-MOBILE-001 R4: send during flush joins queue; failed flush retries on next result", async () => {
    const p1: string[] = [];
    const firstPrompt = deferred<Reply>();
    const { model: m1, fake: f1 } = await startedThread(
      promptFetch((p) => (p1.push(p), p1.length === 1 ? firstPrompt.promise : { body: task() })),
    );
    await m1.send("first");
    await f1.emit(resEv(4));
    await m1.send("second");
    expect(m1.getState().sendQueue.map((i) => i.text)).toEqual(["first", "second"]);
    firstPrompt.resolve({ body: task() });
    await settle();
    expect(m1.getState().sendQueue.map((i) => i.text)).toEqual(["second"]);
    await f1.emit(resEv(5));
    expect(p1).toEqual(["first", "second"]);
    expect(m1.getState().sendQueue).toEqual([]);
    m1.close();

    const p2: string[] = [];
    const { model: m2, fake: f2 } = await startedThread(
      promptFetch((p) => (p2.push(p), p2.length === 1 ? { status: 404, body: {} } : { body: task() })),
    );
    await m2.send("keep");
    await f2.emit(resEv(4));
    expect(m2.getState().sendQueue.map((i) => i.text)).toEqual(["keep"]);
    expect(m2.getState().banner).toBeNull();
    await m2.send("later");
    m2.cancelQueued(m2.getState().sendQueue[1].id);
    await f2.emit(resEv(5));
    expect(p2).toEqual(["keep", "keep"]);
    expect(m2.getState().sendQueue).toEqual([]);
    m2.close();
  });

  it("KIN-MOBILE-001 §5 离开再回来: queued message persists across reopen; idle restored queue sends first item once", async () => {
    const memory = createQueueMemory();
    const prompts: string[] = [];
    const fetchImpl = promptFetch((p) => (prompts.push(p), { body: task() }));
    const { model: first } = await startedThread(fetchImpl, { queueMemory: memory });
    await first.send("first");
    await first.send("second");
    first.cancelQueued(first.getState().sendQueue[1].id);
    expect(memory.read(TASK_ID).map((i) => i.text)).toEqual(["first"]);
    first.close();

    const { model: reopened, fake: reopenedFake } = await startedThread(fetchImpl, { queueMemory: memory });
    expect(reopened.getState().sendQueue.map((i) => i.text)).toEqual(["first"]);
    expect(reopened.getState().sendQueue[0]?.id).toBe(first.getState().sendQueue[0]?.id);
    expect(prompts).toEqual([]);
    await reopenedFake.emit(resEv(4));
    expect(prompts).toEqual(["first"]);
    expect(reopened.getState().sendQueue).toEqual([]);
    reopened.close();

    const idleMem = createQueueMemory();
    idleMem.write(TASK_ID, [{ id: "q1", text: "first" }, { id: "q2", text: "second" }]);
    const idlePrompts: string[] = [];
    const { model: idle, fake: idleFake } = await startedThread(
      promptFetch((p) => (idlePrompts.push(p), { body: task() }), HISTORY, { status: "succeeded" }),
      { queueMemory: idleMem },
    );
    expect(idlePrompts).toEqual(["first"]);
    expect(idle.getState().sendQueue.map((i) => i.text)).toEqual(["second"]);
    await idleFake.emit(resEv(8));
    expect(idlePrompts).toEqual(["first", "second"]);
    expect(idle.getState().sendQueue).toEqual([]);
    expect(idleMem.read(TASK_ID)).toEqual([]);
    idle.close();
  });

  it("KIN-MOBILE-001 §5 离开再回来: prompt accepted before close is not re-sent; stop accepted after close drops queue", async () => {
    const memory = createQueueMemory();
    const prompts: string[] = [];
    const accepted = deferred<Reply>();
    let didAccept = false;
    const fetchImpl = routedFetch((url, init) => {
      if (url.endsWith("/prompt")) { prompts.push((JSON.parse(String(init?.body)) as { prompt: string }).prompt); return accepted.promise; }
      return url.endsWith("/events") ? { body: didAccept ? HISTORY : RUNNING } : { body: didAccept ? task({ status: "succeeded" }) : task() };
    });
    const { model: first, fake: firstFake } = await startedThread(fetchImpl, { queueMemory: memory });
    await first.send("first");
    await firstFake.emit(resEv(4));
    first.close();
    didAccept = true;
    accepted.resolve({ body: task({ status: "running" }) });
    await settle();
    expect(memory.read(TASK_ID)).toEqual([]);
    const { model: reopened } = await startedThread(fetchImpl, { queueMemory: memory });
    expect(reopened.getState().sendQueue).toEqual([]);
    expect(prompts).toEqual(["first"]);
    reopened.close();

    const mem2 = createQueueMemory();
    const cancel = deferred<Reply>();
    const { model: m2 } = await startedThread(
      routedFetch((u) => (u.endsWith("/cancel") ? cancel.promise : u.endsWith("/events") ? { body: RUNNING } : { body: task() })),
      { queueMemory: mem2 },
    );
    await m2.send("first");
    const stopping = m2.stop();
    m2.close();
    cancel.resolve({ body: task({ status: "canceled" }) });
    expect(await stopping).toEqual({ ok: false, reason: "stale" });
    await settle();
    expect(mem2.read(TASK_ID)).toEqual([]);
  });

  it.each([
    { isError: false, status: "succeeded" as const },
    { isError: true, status: "failed" as const },
  ])("KIN-MOBILE-001 R4: a streamed result settles task status to $status", async ({ isError, status }) => {
    const openRound = HISTORY.slice(0, 6);
    const { model, fake } = await startedThread(eventsFetch(openRound));
    const tail = resEv(7, isError);
    await fake.emit(tail);
    expect(model.getState().running).toBe(false);
    expect(model.getState().turns).toEqual(projectThread([...openRound, tail], task({ status })));
    model.close();
  });

  it("KIN-MOBILE-001 R4: reconnect fills empty epoch-0 history; skipped seq fills from durable log", async () => {
    let eventReads = 0;
    const { model: emptyModel, fake: emptyFake } = await startedThread(
      routedFetch((u) => (u.endsWith("/events") ? { body: ++eventReads === 1 ? [] : [kinEv(1, "recovered")] } : { body: task() })),
    );
    expect(emptyModel.getState().turns).toEqual([]);
    await emptyFake.ping();
    await emptyFake.drop();
    expect(eventReads).toBeGreaterThanOrEqual(2);
    expect(rendered(emptyModel)).toContain("recovered");
    emptyModel.close();

    const { model, fake } = await startedThread(
      routedFetch((u) => (u.includes("since_seq=3") ? { body: [kinEv(4, "four")] } : u.endsWith("/events") ? { body: RUNNING } : { body: task() })),
    );
    await fake.emit(kinEv(5, "five"));
    expect(rendered(model)).toContain("four");
    expect(rendered(model)).toContain("five");
    model.close();
  });

  it("KIN-MOBILE-001 R4: an epoch bump rewrites the tail and drops a repair for the old epoch", async () => {
    const catchUps: Array<{ url: string; reply: (body: TaskEvent[]) => void }> = [];
    const { model, fake } = await startedThread(
      jest.fn((input: string) => {
        const url = String(input);
        if (url.includes("since_seq=")) return new Promise<Response>((r) => { catchUps.push({ url, reply: (b) => r(ok(b)) }); });
        return Promise.resolve(url.endsWith("/events") ? ok(RUNNING) : ok(task()));
      }) as unknown as typeof fetch,
    );
    await fake.emit(event(6, "message", { speaker: "kin", content: "six" }));
    expect(catchUps).toHaveLength(1);

    await fake.emit({ ...kinEv(1, "rewritten"), event_epoch: 1 });
    expect(rendered(model)).toContain("rewritten");
    expect(rendered(model)).not.toContain("do it");

    await fake.emit({ ...event(4, "message", { speaker: "kin", content: "four" }), event_epoch: 1 });
    expect(catchUps).toHaveLength(2);
    expect(catchUps[1].url).toContain("since_seq=1");

    catchUps[0].reply([event(5, "message", { speaker: "kin", content: "stale" })]);
    await settle();
    await fake.emit({ ...event(6, "message", { speaker: "kin", content: "six" }), event_epoch: 1 });
    expect(catchUps).toHaveLength(2);

    await fake.emit(event(8, "message", { speaker: "kin", content: "downgrade" }));
    expect(rendered(model)).not.toContain("stale");
    expect(rendered(model)).not.toContain("downgrade");
    expect(rendered(model)).toContain("rewritten");
    model.close();
  });

  it("KIN-MOBILE-001 R4: reconcile recovering result flushes queue; stop leaves persistent meta row", async () => {
    const prompts: string[] = [];
    const { model: m1, fake: f1 } = await startedThread(
      routedFetch((u, init) =>
        u.endsWith("/prompt") ? (prompts.push((JSON.parse(String(init?.body)) as { prompt: string }).prompt), { body: task() })
          : u.includes("since_seq=") ? { body: [resEv(4)] } : u.endsWith("/events") ? { body: RUNNING } : { body: task() },
      ),
    );
    await m1.send("after");
    await f1.ping();
    await f1.drop();
    expect(prompts).toEqual(["after"]);
    expect(m1.getState()).toMatchObject({ sendQueue: [], running: true });
    m1.close();

    const canceled = task({ status: "canceled" });
    let stopped = false;
    const stopFetch = routedFetch((u) =>
      u.endsWith("/cancel") ? ((stopped = true), { body: canceled }) : u.endsWith("/events") ? { body: RUNNING } : { body: stopped ? canceled : task() },
    );
    const { model: m2 } = await startedThread(stopFetch);
    expect(await m2.stop()).toEqual({ ok: true });
    expect(stopped).toBe(true);
    expect(m2.getState().running).toBe(false);
    const stoppedKeys = metaKeys(m2.getState().turns).filter((k) => k.startsWith("stopped-"));
    expect(stoppedKeys).toHaveLength(1);
    const reloaded = await loadThread(ORIGIN, TOKEN, TASK_ID, { fetchImpl: stopFetch });
    expect(metaKeys(reloaded.turns).filter((k) => k.startsWith("stopped-"))).toEqual(stoppedKeys);
    m2.close();
  });

  it("KIN-MOBILE-001 R4: offline blocks send and keeps turns; retried start reopens stream; closed chunk dropped", async () => {
    const prompts: string[] = [];
    const { model, fake } = await startedThread(
      reconnectFetch((u) => (u.endsWith("/prompt") ? (prompts.push(u), { body: task() }) : null)),
      { backoff: { baseMs: 1, maxMs: 1, maxAttempts: 1 } },
    );
    const before = model.getState().turns;
    fake.failOpen();
    await fake.drop();
    expect(model.getState().banner).toBe("unreachable");
    expect(model.getState().turns).toBe(before);
    expect(await model.send("keep me")).toEqual({ ok: false, reason: "unreachable" });
    expect(prompts).toEqual([]);
    expect(model.getState().sendQueue).toEqual([]);

    fake.allowOpen();
    await model.start();
    await settle();
    expect(fake.connections).toHaveLength(2);
    expect(model.getState().banner).toBeNull();
    await fake.emit(kinEv(4, "live again"), 1);
    expect(rendered(model)).toContain("live again");

    const settled = model.getState().turns;
    model.close();
    await fake.emit(event(5, "message", { speaker: "kin", content: "late" }), 1);
    expect(model.getState().turns).toBe(settled);
  });

  it("KIN-MOBILE-001 §5 立刻看到: optimistic bubble settles once; refused prompt drops it; stale copy ignored", async () => {
    const answer = deferred<Reply>();
    const { model, fake } = await startedThread(promptFetch(() => answer.promise, HISTORY, { status: "succeeded" }));
    const sending = model.send("ship it");
    expect(model.getState().turns[model.getState().turns.length - 1]).toMatchObject({ kind: "user", item: { speaker: "user", text: "ship it", partial: false } });
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);
    answer.resolve({ body: task() });
    await sending;
    await fake.emit(userEv(8, "ship it"));
    await fake.emit(userEv(8, "ship it"));
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    expect(userTexts(model.getState().turns)).toEqual(["run the tests", "ship it"]);
    model.close();

    const refused = liveThread(promptFetch(() => ({ status: 500, body: {} }), HISTORY, { status: "succeeded" }));
    await refused.load();
    const before = refused.getState().turns;
    expect(await refused.send("ship it")).toEqual({ ok: false, reason: "unreachable" });
    expect(pendingTurns(refused.getState().turns)).toEqual([]);
    expect(refused.getState().turns).toEqual(before);
    refused.close();

    const { model: dup, fake: dupFake } = await startedThread(promptFetch(() => ({ body: task() }), [userEv(1, "ok"), resEv(2)], { status: "succeeded" }));
    await dup.send("ok");
    await dupFake.emit(kinEv(3, "working"));
    expect(pendingTurns(dup.getState().turns)).toHaveLength(1);
    await dupFake.emit(userEv(4, "ok"));
    expect(pendingTurns(dup.getState().turns)).toEqual([]);
    expect(userTexts(dup.getState().turns)).toEqual(["ok", "ok"]);
    dup.close();
  });

  it("KIN-MOBILE-001 §5: epoch bump on stream or reload drops local copy", async () => {
    const answer = deferred<Reply>();
    const { model, fake } = await startedThread(promptFetch(() => answer.promise, HISTORY, { status: "succeeded" }));
    const s1 = model.send("ship it");
    expect(pendingTurns(model.getState().turns)).toHaveLength(1);
    await fake.emit({ ...kinEv(1, "rewritten"), event_epoch: 1 });
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    answer.resolve({ body: task() });
    await s1;
    expect(pendingTurns(model.getState().turns)).toEqual([]);
    model.close();

    const answer2 = deferred<Reply>();
    let rewritten = false;
    const m2 = liveThread(
      routedFetch((u) => {
        if (u.endsWith("/prompt")) return answer2.promise;
        if (u.endsWith("/events")) return { body: rewritten ? [{ ...kinEv(1, "rewritten"), event_epoch: 1 }] : HISTORY };
        return { body: task({ status: "succeeded", event_epoch: rewritten ? 1 : 0 }) };
      }),
    );
    await m2.load();
    const s2 = m2.send("ship it");
    rewritten = true;
    await m2.load();
    expect(pendingTurns(m2.getState().turns)).toEqual([]);
    answer2.resolve({ body: task() });
    await s2;
    m2.close();
  });

  it("KIN-MOBILE-001 §5: send during first read stays drawn; echo before POST resolves deduplicates", async () => {
    const firstTask = deferred<Reply>();
    const firstEvents = deferred<Reply>();
    let reads = 0;
    const m1 = liveThread(
      routedFetch((u) =>
        u.endsWith("/prompt") ? { body: task({ status: "succeeded" }) }
          : ++reads <= 2 ? (u.endsWith("/events") ? firstEvents.promise : firstTask.promise)
            : u.endsWith("/events") ? { body: HISTORY } : { body: task({ status: "succeeded" }) },
      ),
    );
    const loading = m1.load();
    await m1.send("ship it");
    firstTask.resolve({ body: task({ status: "succeeded" }) });
    firstEvents.resolve({ body: HISTORY });
    await loading;
    expect(pendingTurns(m1.getState().turns)).toHaveLength(1);
    expect(userTexts(m1.getState().turns)).toEqual(["run the tests", "ship it"]);
    m1.close();

    const answer = deferred<Reply>();
    const { model: m2, fake } = await startedThread(promptFetch(() => answer.promise));
    await m2.send("flushed");
    await fake.emit(resEv(4));
    await fake.emit(userEv(5, "flushed"));
    expect(userTexts(m2.getState().turns)).toEqual(["do it", "flushed"]);
    answer.resolve({ body: task() });
    await settle();
    expect(m2.getState().sendQueue).toEqual([]);
    expect(pendingTurns(m2.getState().turns)).toEqual([]);
    expect(userTexts(m2.getState().turns)).toEqual(["do it", "flushed"]);
    m2.close();
  });

  it("KIN-MOBILE-001 §5 离开再回来: close drops local copy; queued send hands words on flush", async () => {
    const answer = deferred<Reply>();
    const fetchImpl = promptFetch(() => answer.promise, HISTORY, { status: "succeeded" });
    const m1 = liveThread(fetchImpl);
    await m1.load();
    const sending = m1.send("ship it");
    expect(pendingTurns(m1.getState().turns)).toHaveLength(1);
    m1.close();
    expect(pendingTurns(m1.getState().turns)).toEqual([]);
    const reopened = liveThread(fetchImpl);
    await reopened.load();
    expect(userTexts(reopened.getState().turns)).toEqual(["run the tests"]);
    answer.resolve({ body: task() });
    await sending;
    expect(pendingTurns(m1.getState().turns)).toEqual([]);
    reopened.close();

    const { model: m2, fake } = await startedThread(promptFetch(() => ({ body: task() })));
    expect(await m2.send("flushed")).toEqual({ ok: true, queued: true });
    expect(m2.getState().sendQueue.map((i) => i.text)).toEqual(["flushed"]);
    expect(pendingTurns(m2.getState().turns)).toEqual([]);
    await fake.emit(resEv(4));
    expect(m2.getState().sendQueue).toEqual([]);
    expect(pendingTurns(m2.getState().turns)).toHaveLength(1);
    await fake.emit(userEv(5, "flushed"));
    expect(pendingTurns(m2.getState().turns)).toEqual([]);
    expect(userTexts(m2.getState().turns)).toEqual(["do it", "flushed"]);
    m2.close();
  });
});

describe("KIN-MOBILE-001 §6 decided approvals in the thread model", () => {
  const ASK: TaskEvent[] = [event(1, "approval_requested", { approval_id: "ap-1", kind: "tool_use", payload: { tool_name: "Bash", input: { command: "npm test" } } })];
  const DECIDED: TaskEvent[] = [...ASK, event(2, "approval_decided", { approval_id: "ap-1", decision: "approved", decided_at: 2_000 })];

  it("KIN-MOBILE-001 §6: load reflects decided vs pending; live decision and epoch bump update state", async () => {
    const decided = liveThread(eventsFetch(DECIDED, { status: "succeeded" }));
    await decided.load();
    expect(decided.getState().decidedApprovals).toMatchObject([{ id: "ap-1", decision: "approved" }]);
    const pending = liveThread(eventsFetch(ASK, { status: "succeeded" }));
    await pending.load();
    expect(pending.getState().decidedApprovals).toEqual([]);

    const { model, fake } = await startedThread(eventsFetch(ASK, { status: "succeeded" }));
    await fake.emit(event(2, "approval_decided", { approval_id: "ap-1", decision: "denied", decided_at: 2_000 }));
    expect(model.getState().decidedApprovals).toMatchObject([{ id: "ap-1", decision: "denied" }]);
    await fake.emit({ ...event(1, "task_started"), event_epoch: 1 });
    expect(model.getState().decidedApprovals).toEqual([]);
    model.close();
  });
});

describe("KIN-MOBILE-002 §3 慢 activity token count", () => {
  it("KIN-MOBILE-002 §3 慢: task_update grows token count cumulatively and failed read preserves it", async () => {
    let eventsFail = false;
    const { model, fake } = await startedThread(routedFetch((u) => (u.endsWith("/events") ? (eventsFail ? { status: 500, body: {} } : { body: RUNNING }) : { body: task() })));
    expect(model.getState().tokensUsed).toBe(0);
    await fake.emitTask(task({ tokens_in: 1200, tokens_out: 345 }));
    expect(model.getState().tokensUsed).toBe(1545);
    await fake.emitTask(task({ tokens_in: 2000, tokens_out: 500 }));
    expect(model.getState().tokensUsed).toBe(2500);
    eventsFail = true;
    await model.start();
    expect(model.getState()).toMatchObject({ status: "error", tokensUsed: 2500 });
    model.close();
  });
});

describe("KIN-MOBILE-001 §8 resume band", () => {
  async function offlineModel(thread: Partial<ThreadOptions> = {}) {
    const catchUp = deferred<Reply>();
    const prompts: string[] = [];
    const { model, fake } = await startedThread(
      reconnectFetch((u) => (u.endsWith("/prompt") ? (prompts.push(u), { body: task() }) : u.includes("since_seq=") ? catchUp.promise : null)),
      { backoff: { baseMs: 1, maxMs: 1, maxAttempts: 1 }, ...thread },
    );
    fake.failOpen();
    await fake.drop();
    expect(model.getState().banner).toBe("unreachable");
    return { model, fake, catchUp, prompts };
  }

  it("KIN-MOBILE-001 §8: resume publishes pending banner once, dedupes, blocks send, and clears on success", async () => {
    const { model, fake, catchUp, prompts } = await offlineModel();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((n) => painted.push(n.banner));
    fake.holdOpen();
    const first = model.resume();
    expect(model.getState().banner).toBe("resuming");
    expect(await model.resume()).toBe(model.getState());
    expect(await model.send("pointless")).toEqual({ ok: false, reason: "offline" });
    expect(prompts).toEqual([]);
    await settle();
    expect(fake.connections).toHaveLength(1);
    expect(painted.filter((b) => b === "resuming")).toHaveLength(1);
    catchUp.resolve({ body: [] });
    await first;
    await settle();
    expect(model.getState().banner).toBeNull();
    expect(painted[painted.length - 1]).toBeNull();
    model.close();
  });

  it("KIN-MOBILE-001 §8: stream byte clears resuming before catch-up; healthy resume paints no banner", async () => {
    const { model, fake, catchUp } = await offlineModel();
    fake.allowOpen();
    const first = model.resume();
    await settle();
    await fake.ping(1);
    expect(model.getState().banner).toBeNull();
    catchUp.resolve({ body: [] });
    await first;
    await settle();
    expect(model.getState().banner).toBeNull();
    model.close();

    const { model: healthy, fake: healthyFake } = await startedThread(eventsFetch(RUNNING));
    const painted: Array<ThreadState["banner"]> = [];
    healthy.subscribe((n) => painted.push(n.banner));
    expect(await healthy.resume()).toBe(healthy.getState());
    await settle();
    expect(painted).toEqual([]);
    expect(healthyFake.connections).toHaveLength(1);
    healthy.close();
  });

  it("KIN-MOBILE-001 §8 慢: unreachable catch-up keeps resuming until retries give up", async () => {
    const sched = manualSchedule();
    const catchUp = deferred<Reply>();
    const { model, fake } = await startedThread(
      reconnectFetch((u) => (u.includes("since_seq=") ? catchUp.promise : null)),
      { schedule: sched.schedule, backoff: { baseMs: 1, maxMs: 1, maxAttempts: 2 } },
    );
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((n) => painted.push(n.banner));
    fake.failOpen();
    await fake.drop();
    await sched.fire(0);
    await sched.fire(1);
    expect(model.getState().banner).toBe("unreachable");

    const first = model.resume();
    expect(model.getState().banner).toBe("resuming");
    await settle();
    catchUp.resolve({ status: 500, body: {} });
    await first;
    await settle();
    expect(model.getState().banner).toBe("resuming");
    await sched.fire(2);
    await sched.fire(3);
    expect(model.getState().banner).toBe("unreachable");
    expect(painted.lastIndexOf("resuming")).toBeLessThan(painted.lastIndexOf("unreachable"));
    model.close();
  });

  it.each([
    { label: "phone-offline catch-up ends on offline", probe: async () => ({ isConnected: false }), reply: null, banner: "offline" },
    { label: "refused 404 catch-up clears resuming", probe: undefined, reply: { status: 404, body: {} }, banner: null },
  ] as const)("KIN-MOBILE-001 §8: $label", async ({ probe, reply, banner }) => {
    const { model, fake, catchUp } = await offlineModel(probe ? { networkProbe: probe } : {});
    fake.holdOpen();
    const first = model.resume();
    if (reply) catchUp.resolve(reply); else catchUp.reject(new Error("network down"));
    await first;
    await settle();
    expect(model.getState().banner).toBe(banner);
    model.close();
  });
});

describe("KIN-MOBILE-001 §8 慢 auto reconnect band", () => {
  it("KIN-MOBILE-001 §8 慢: single flap stays quiet; retry after failure paints resuming; give-up ends unreachable", async () => {
    const { model: quiet, fake: qf } = await startedThread(reconnectFetch());
    await qf.ping();
    const before = quiet.getState().turns;
    const qp: Array<ThreadState["banner"]> = [];
    quiet.subscribe((n) => qp.push(n.banner));
    await qf.drop();
    expect(qf.connections).toHaveLength(2);
    expect(quiet.getState().turns).toBe(before);
    await qf.ping(1);
    expect(qp).not.toContain("resuming");
    quiet.close();

    const sched = manualSchedule();
    const { model, fake } = await startedThread(reconnectFetch(), { schedule: sched.schedule, backoff: { baseMs: 1, maxMs: 1, maxAttempts: 2 } });
    await fake.ping();
    const painted: Array<ThreadState["banner"]> = [];
    model.subscribe((n) => painted.push(n.banner));

    fake.failOpen();
    await fake.drop();
    await sched.fire(0);
    expect(painted).not.toContain("resuming");
    fake.allowOpen();
    await sched.fire(1);
    expect(model.getState().banner).toBe("resuming");
    await fake.ping(1);
    expect(model.getState().banner).toBeNull();
    expect(painted.filter((b) => b === "resuming")).toHaveLength(1);

    fake.failOpen();
    await fake.drop(1);
    await sched.fire(2);
    await sched.fire(3);
    expect(model.getState().banner).toBe("unreachable");
    model.close();
  });

  it("KIN-MOBILE-001 §8 慢: quiet reconnect whose catch-up ends the round flushes the queue", async () => {
    const sched = manualSchedule();
    const prompts: string[] = [];
    const { model, fake } = await startedThread(
      reconnectFetch((u) => (u.endsWith("/prompt") ? (prompts.push(u), { body: task({ status: "running" }) }) : u.includes("since_seq=") ? { body: [resEv(4)] } : null)),
      { schedule: sched.schedule },
    );
    await fake.ping();
    await model.send("held while offline");
    fake.failOpen();
    await fake.drop();
    await sched.fire(0);
    expect(model.getState()).toMatchObject({ banner: null, sendQueue: [] });
    expect(prompts).toHaveLength(1);
    expect(userTexts(model.getState().turns)).toContain("held while offline");
    model.close();
  });
});

describe("R-rn-reconnect-band-starvation starved stream", () => {
  it("R-rn-reconnect-band-starvation: starved stream paints on 2nd attempt; connected blip stays quiet", async () => {
    const { model: m1, fake: f1 } = await startedThread(reconnectFetch());
    const p1: Array<ThreadState["banner"]> = [];
    m1.subscribe((n) => p1.push(n.banner));
    await f1.drop();
    expect(f1.connections).toHaveLength(2);
    expect(m1.getState().banner).toBe("resuming");
    await f1.emit(event(4), 1);
    expect(m1.getState().banner).toBeNull();
    await f1.drop(1);
    expect(f1.requests[2].afterSeq).toBe(4);
    m1.close();

    const { model: m2, fake: f2 } = await startedThread(reconnectFetch());
    const p2: Array<ThreadState["banner"]> = [];
    m2.subscribe((n) => p2.push(n.banner));
    await f2.emit(event(3));
    await f2.drop();
    expect(p2).not.toContain("resuming");
    await f2.ping(1);
    await f2.drop(1);
    expect(m2.getState().banner).toBeNull();
    await f2.drop(2);
    expect(f2.connections).toHaveLength(4);
    expect(m2.getState().banner).toBe("resuming");
    m2.close();
  });
});

describe("R-rn-stream-stability durable fallback", () => {
  it("R-rn-stream-stability: falls back to durable log without gaps or duplicates", async () => {
    const poll = manualSchedule();
    const since: number[] = [];
    const batches = [[kinEv(5, "five")], [kinEv(4, "four"), kinEv(5, "five"), kinEv(6, "six")]];
    const { model } = await startedThread(
      routedFetch((u) => (u.includes("since_seq=") ? (since.push(sinceSeqOf(u)), { body: batches.shift() ?? [] }) : u.endsWith("/events") ? { body: RUNNING } : { body: task() })),
      { pollSchedule: poll.schedule }, { barren: true },
    );
    expect(since).toEqual([3]);
    expect(rendered(model)).toContain("five");
    expect(rendered(model)).not.toContain("four");
    await poll.fire(0);
    expect(since).toEqual([3, 3]);
    expect(rendered(model)).toContain("four");
    expect(rendered(model)).toContain("six");
    expect(rendered(model).split('"five"')).toHaveLength(2);
    model.close();
  });

  it("R-rn-stream-stability: close drops late fallback answer and cancels scheduled poll", async () => {
    const poll = manualSchedule();
    const pending: Array<(b: TaskEvent[]) => void> = [];
    const { model } = await startedThread(
      jest.fn((input: string) => {
        const u = String(input);
        if (u.includes("since_seq=")) return new Promise<Response>((r) => { pending.push((b) => r(ok(b))); });
        return Promise.resolve(u.endsWith("/events") ? ok(RUNNING) : ok(task()));
      }) as unknown as typeof fetch,
      { pollSchedule: poll.schedule }, { barren: true },
    );
    pending.shift()?.([kinEv(4, "four")]);
    await settle();
    await poll.fire(0);
    const before = model.getState().turns;
    model.close();
    pending[0]([kinEv(5, "late")]);
    await settle();
    expect(model.getState().turns).toBe(before);
    expect(rendered(model)).not.toContain("late");

    const poll2 = manualSchedule();
    let reads2 = 0;
    const { model: m2 } = await startedThread(
      routedFetch((u) => (u.includes("since_seq=") ? (++reads2, { body: [kinEv(4, "four")] }) : u.endsWith("/events") ? { body: RUNNING } : { body: task() })),
      { pollSchedule: poll2.schedule }, { barren: true },
    );
    m2.close();
    expect(poll2.entries[0]?.cancelled).toBe(true);
    await poll2.fire(0);
    expect(reads2).toBe(1);
  });

  it("R-rn-stream-stability: failed fallback keeps loop alive; resume reads immediately; epoch bump adopts rewritten tail", async () => {
    const poll = manualSchedule();
    const pendingRead = deferred<Reply>();
    let sinceReads = 0, inFlight = 0, maxInFlight = 0;
    const { model, fake } = await startedThread(
      routedFetch(async (u) => {
        if (u.includes("since_seq=")) {
          if (++sinceReads === 1) return { status: 500, body: { code: "boom" } };
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try { return await pendingRead.promise; } finally { inFlight -= 1; }
        }
        return u.endsWith("/events") ? { body: RUNNING } : { body: task() };
      }),
      { pollSchedule: poll.schedule }, { barren: true },
    );
    const banners: Array<string | null> = [];
    model.subscribe((n) => banners.push(n.banner));
    expect(model.getState().banner).toBe("unreachable");
    const opensBefore = fake.requests.length;

    await model.resume();
    await model.resume();
    await settle();
    expect(sinceReads).toBe(2);
    expect(maxInFlight).toBe(1);
    expect(fake.requests.length).toBe(opensBefore);
    expect(banners).not.toContain("resuming");

    pendingRead.resolve({ body: [kinEv(4, "four")] });
    await settle();
    expect(model.getState().banner).toBeNull();
    expect(rendered(model)).toContain("four");
    expect(poll.entries.filter((e) => !e.cancelled)).toHaveLength(1);
    await poll.fire(poll.entries.length - 1);
    expect(sinceReads).toBe(3);
    model.close();

    // Working fallback resume keeps poll alive; rewritten tail re-reads from start.
    const poll2 = manualSchedule();
    let reads2 = 0;
    const { model: m2, fake: f2 } = await startedThread(
      routedFetch((u) => (u.includes("since_seq=") ? (++reads2, { body: [kinEv(4, "four")] }) : u.endsWith("/events") ? { body: RUNNING } : { body: task() })),
      { pollSchedule: poll2.schedule }, { barren: true },
    );
    const opens2 = f2.requests.length;
    expect(await m2.resume()).toBe(m2.getState());
    await settle();
    expect(f2.requests.length).toBe(opens2);
    await poll2.fire(0);
    expect(reads2).toBe(2);
    m2.close();

    let evReads = 0;
    const since: number[] = [];
    const { model: m3 } = await startedThread(
      routedFetch((u) => {
        if (u.includes("since_seq=")) { since.push(sinceSeqOf(u)); return { body: [{ ...kinEv(2, "rewritten"), event_epoch: 1 }] }; }
        if (u.endsWith("/events")) return { body: ++evReads === 1 ? RUNNING : [{ ...kinEv(1, "rewritten"), event_epoch: 1 }] };
        return { body: task() };
      }),
      { pollSchedule: manualSchedule().schedule }, { barren: true },
    );
    expect(rendered(m3)).toContain("rewritten");
    expect(rendered(m3)).not.toContain("do it");
    expect(since).toEqual([3]);
    expect(evReads).toBe(2);
    m3.close();
  });
});

describe("R-rn-stream-soak — ten simulated minutes", () => {
  it("R-rn-stream-soak: ten simulated minutes of flaky network paint the band only for outages that survive a retry", async () => {
    const fake = fakeStream();
    const { schedule, entries: waits } = manualSchedule();
    const pollWaits: Array<() => void> = [];
    const delays: number[] = [];
    let virtualMs = 0, nextSeq = 4, written = 0, manualResume = false;
    const log: TaskEvent[] = [...RUNNING];
    const catchUps: number[] = [];
    const model = liveThread(
      reconnectFetch((url) =>
        url.includes("since_seq=") ? (catchUps.push(sinceSeqOf(url)), { body: log.filter((e) => e.seq > sinceSeqOf(url)) })
          : url.endsWith("/events") ? { body: [...log] } : null,
      ),
      fake.source,
      { schedule, pollSchedule: (r) => (pollWaits.push(r), () => undefined), backoff: { baseMs: 500, maxMs: 15_000, maxAttempts: 5 } },
    );

    let lastBanner: ThreadState["banner"] = null;
    const paints: Array<{ banner: ThreadState["banner"]; manual: boolean }> = [];
    model.subscribe((n) => { if (n.banner !== lastBanner) { lastBanner = n.banner; paints.push({ banner: n.banner, manual: manualResume }); } });

    const pendingWaits = () => waits.filter((w) => !w.cancelled);
    const writeMsg = (label: string) => { const next = kinEv(nextSeq++, `soak ${label} ${String(++written).padStart(3, "0")}`); log.push(next); return next; };
    async function fireWait() {
      const [w] = waits.splice(waits.findIndex((x) => !x.cancelled), 1);
      delays.push(w.delayMs);
      virtualMs += w.delayMs;
      w.run();
      await settle();
    }
    function expectTranscript(status: Task["status"] = "running") {
      expect(model.getState().turns).toEqual(projectThread(log, task({ status })));
      const out = rendered(model);
      for (const e of log) if (typeof e.payload.content === "string") expect(out.split(e.payload.content)).toHaveLength(2);
    }

    await model.start();
    await settle();
    await fake.ping();
    expectTranscript();

    async function flap(label: string) {
      const mark = paints.length;
      await fake.drop();
      expect(pendingWaits()).toHaveLength(1);
      await fireWait();
      await fake.emit(writeMsg(`${label} live`));
      await fake.emit(writeMsg(`${label} again`));
      expect(paints.slice(mark).filter((p) => p.banner === "resuming")).toHaveLength(0);
      expect(model.getState().banner).toBeNull();
      expectTranscript();
      virtualMs += 45_000;
    }

    async function deep(failedOpens: number, label: string) {
      const mark = paints.length;
      const missed = [writeMsg(`${label} missed`), writeMsg(`${label} late`)];
      fake.failOpen();
      await fake.drop();
      for (let i = 0; i < failedOpens; i += 1) await fireWait();
      fake.allowOpen();
      await fireWait();
      await fake.emit(missed[1]);
      await fake.emit(writeMsg(`${label} live`));
      expect(paints.slice(mark).filter((p) => p.banner === "resuming")).toMatchObject([{ manual: false }]);
      expect(model.getState().banner).toBeNull();
      expectTranscript();
      virtualMs += 45_000;
    }

    async function giveUp() {
      const mark = paints.length;
      fake.failOpen();
      await fake.drop();
      for (let i = 0; i < 5; i += 1) await fireWait();
      expect(pendingWaits()).toHaveLength(0);
      expect(paints.slice(mark).map((p) => p.banner)).toEqual(["resuming", "unreachable"]);
      expect(paints.slice(mark).every((p) => !p.manual)).toBe(true);
    }

    async function recover(label: string) {
      fake.allowOpen();
      manualResume = true;
      try { await model.resume(); } finally { manualResume = false; }
      await settle();
      await fake.emit(writeMsg(`${label} recovered`));
      expect(model.getState().banner).toBeNull();
      expectTranscript();
      virtualMs += 45_000;
    }

    async function proxyHandover(label: string) {
      const mark = paints.length;
      await giveUp();
      fake.allowOpen();
      manualResume = true;
      try {
        const resumed = model.resume();
        manualResume = false;
        await settle();
        await fake.drop();
        await fireWait();
        await fake.drop();
        await resumed;
      } finally { manualResume = false; }
      await settle();
      expect(paints.slice(mark).some((p) => p.banner === "resuming" && p.manual)).toBe(true);
      expect(pollWaits.length).toBeGreaterThanOrEqual(1);
      expectTranscript();
      await model.start();
      await settle();
      await fake.emit(writeMsg(`${label} reopened`));
      expect(model.getState().banner).toBeNull();
      expectTranscript();
      virtualMs += 45_000;
    }

    for (const step of [
      () => flap("flap-01"), () => deep(2, "deep-02"), () => flap("flap-03"), () => deep(3, "deep-04"),
      () => flap("flap-05"), giveUp, () => recover("recover-06"), () => flap("flap-07"),
      () => deep(2, "deep-08"), () => flap("flap-09"), () => proxyHandover("proxy-10"),
      () => flap("flap-11"), () => deep(2, "deep-12"), () => flap("flap-13"),
    ]) await step();

    const mark = paints.length;
    await fake.drop();
    await fireWait();
    const res = resEv(nextSeq++);
    log.push(res);
    await fake.emit(res);
    expect(paints.slice(mark).filter((p) => p.banner === "resuming")).toHaveLength(0);
    expect(paints.filter((p) => p.banner === "resuming" && !p.manual)).toHaveLength(7);
    expect(paints.filter((p) => p.banner === "resuming" && p.manual)).toHaveLength(2);
    expect(paints[paints.length - 1].banner).toBeNull();
    expect(virtualMs).toBe(638_500);
    expect(delays.length).toBe(32);
    expect(catchUps.length).toBeGreaterThanOrEqual(12);
    expect(model.getState()).toMatchObject({ banner: null, running: false, status: "ready" });
    expectTranscript("succeeded");
    model.close();
  });
});
