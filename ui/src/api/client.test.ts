import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError, FileBytesTimeoutError, adoptRelayURL, createRoutine, deleteRoutine, fetchFileBytes,
  followUpPrompt, getRoutineUnreadCount, isAuthenticated, listRoutineRuns, listRoutines, listTasks,
  markAllRoutineRunsRead, markRoutineRunRead, previewRoutine, reorderQueuedPrompts, runRoutineNow,
  setToken, streamEvents, waitSessions, type QueuedPrompt, type WSMessage,
} from "./client";
import { NO_ACCOUNT, useAppStore } from "../store/appStore";

type Call = { method: string; url: string; init?: RequestInit; body?: unknown };

function stubJsonFetch(status = 200, payload: unknown = {}) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", (input: unknown, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", url: String(input), init, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    return Promise.resolve(new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } }));
  });
  return calls;
}
const urlOf = (u: string) => new URL(u, "http://kin.example.com");

function sseStream(signal: AbortSignal | null | undefined) {
  let push!: (chunk: Uint8Array) => void;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      push = (chunk) => c.enqueue(chunk);
      signal?.addEventListener("abort", () => c.error(new Error("aborted")));
    },
  });
  return { res: { ok: true, status: 200, body } as unknown as Response, push };
}

function stubStorage(token: string | null = null) {
  const store = new Map<string, string>(token ? [["kin_token", token]] : []);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useAppStore.setState({ account: NO_ACCOUNT });
});

describe("client HTTP & SSE methods", () => {
  it("sends interrupt only when requested and preserves model/permission on followUpPrompt", async () => {
    const calls = stubJsonFetch(200, { id: "task-1", status: "running" });
    await followUpPrompt("task-1", "and then?");
    expect(calls[0].body).toEqual({ prompt: "and then?" });
    expect("interrupt" in (calls[0].body as object)).toBe(false);

    await followUpPrompt("task-1", "stop", { interrupt: true });
    expect(calls[1].body).toEqual({ prompt: "stop", interrupt: true });

    await followUpPrompt("task-1", "carry on", { model: "gpt-5.5-codex", permission_mode: "acceptEdits", interrupt: true });
    expect(calls[2].body).toEqual({ prompt: "carry on", model: "gpt-5.5-codex", permission_mode: "acceptEdits", interrupt: true });
  });

  it("handles routine filtering, preview, and device query propagation", async () => {
    const calls = stubJsonFetch(200, { next_due_at: 1800000000000, routines: [], runs: [], count: 3 });
    await listTasks({ routineId: "r1", limit: 10 });
    expect([urlOf(calls[0].url).searchParams.get("routine_id"), urlOf(calls[0].url).searchParams.get("limit")]).toEqual(["r1", "10"]);
    await listTasks({ limit: 5 });
    expect(urlOf(calls[1].url).searchParams.has("routine_id")).toBe(false);

    const preview = await previewRoutine('{"kind":"daily","hour":9,"minute":30}');
    expect(preview.next_due_at).toBe(1800000000000);
    expect(urlOf(calls[2].url).pathname).toBe("/api/routines/preview");
    expect(urlOf(calls[2].url).searchParams.has("device")).toBe(false);
    expect([calls[2].method, calls[2].init?.body]).toEqual(["POST", '{"recurrence":"{\\"kind\\":\\"daily\\",\\"hour\\":9,\\"minute\\":30}"}']);

    calls.length = 0;
    await listRoutines({ limit: 100, q: "pr", runs: true }, "device-laptop");
    expect([urlOf(calls[0].url).searchParams.get("q"), urlOf(calls[0].url).searchParams.get("runs")]).toEqual(["pr", "1"]);
    await createRoutine({ title: "t", cwd: "/code", prompt: "p" } as never, "device-laptop");
    await deleteRoutine("r-1", "device-laptop");
    await runRoutineNow("r-1", "device-laptop");
    await markRoutineRunRead("t-1", "device-laptop");
    await markAllRoutineRunsRead("device-laptop");
    await listRoutineRuns(50, "device-laptop");
    await listRoutineRuns(20, "device-laptop", "old-run", "routine-1");
    const history = urlOf(calls.at(-1)!.url).searchParams;
    expect([history.get("page"), history.get("limit"), history.get("runs_cursor"), history.get("routine_id")]).toEqual(["1", "1", "old-run", "routine-1"]);
    const { count } = await getRoutineUnreadCount("device-laptop");
    expect(count).toBe(3);
    expect(urlOf(calls.at(-1)!.url).pathname).toBe("/api/routines/unread-count");
    for (const c of calls) expect(urlOf(c.url).searchParams.get("device")).toBe("device-laptop");

    calls.length = 0;
    await listRoutines({ limit: 100 });
    expect(urlOf(calls[0].url).searchParams.has("device")).toBe(false);
  });

  it("retries streamEvents while unreachable, reconnects, and gives up on silent streams", async () => {
    vi.useFakeTimers();
    const deleted: WSMessage = { kind: "task_deleted", data: { id: "task-1" } };
    let failing = 2;
    const streams: ReturnType<typeof sseStream>[] = [];
    const fetchMock = vi.fn((_u: string, init?: RequestInit) => {
      if (failing-- > 0) return Promise.reject(new TypeError("offline"));
      const s = sseStream(init?.signal);
      streams.push(s);
      return Promise.resolve(s.res);
    });
    vi.stubGlobal("fetch", fetchMock);
    const onMessage = vi.fn(), onOpen = vi.fn(), onUnavailable = vi.fn(), onStatus = vi.fn();

    const stop1 = streamEvents({ onMessage, onOpen, onUnavailable });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(onUnavailable).not.toHaveBeenCalled();
    streams[0].push(new TextEncoder().encode(`data: ${JSON.stringify(deleted)}\n\n`));
    await vi.advanceTimersByTimeAsync(0);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onMessage).toHaveBeenCalledWith(deleted);
    stop1();

    const offlineFetch = vi.fn(() => Promise.reject(new TypeError("offline")));
    vi.stubGlobal("fetch", offlineFetch);
    const stop2 = streamEvents({ onMessage: vi.fn(), onUnavailable });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(offlineFetch.mock.calls.length).toBeGreaterThan(3);
    expect(onUnavailable).not.toHaveBeenCalled();
    stop2();

    const silentFetch = vi.fn((_u: string, init?: RequestInit) => Promise.resolve(sseStream(init?.signal).res));
    vi.stubGlobal("fetch", silentFetch);
    const stop3 = streamEvents({ onMessage: vi.fn(), onUnavailable, onStatus });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledWith("disconnected");
    const attempts = silentFetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(silentFetch.mock.calls.length).toBe(attempts);
    stop3();
  });

  it("cancels waitSessions via AbortSignal, clears relay cookie, and reorders prompt queue", async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal("fetch", (_u: string, init: RequestInit = {}) => {
      const signal = init.signal as AbortSignal;
      signals.push(signal);
      return new Promise((_r, rej) => signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    });
    const ac = new AbortController();
    const pending = waitSessions({ signal: ac.signal });
    expect(signals[0]).toBe(ac.signal);
    ac.abort();
    await expect(pending).rejects.toThrow(/abort/i);
    expect(signals[0].aborted).toBe(true);

    const cookies: string[] = [];
    stubStorage();
    vi.stubGlobal("document", { set cookie(v: string) { cookies.push(v); }, get cookie() { return ""; } });
    vi.stubGlobal("window", { location: { href: "https://relay.example.test/" } });
    adoptRelayURL("https://relay.example.test/?room=r&key=k&token=t");
    expect(cookies).toEqual([]);
    adoptRelayURL("");
    expect(cookies[0]).toMatch(/^kin_relay=;.*Max-Age=0/);
    expect(cookies[0]).toMatch(/Path=\//);

    const queue: QueuedPrompt[] = [{ id: 3, prompt: "third", user_seq: 3, queued_at: 1, position: 1 }, { id: 1, prompt: "first", user_seq: 1, queued_at: 2, position: 2 }];
    const calls = stubJsonFetch(200, queue);
    await expect(reorderQueuedPrompts("task-1", [3, 1])).resolves.toEqual(queue);
    expect([calls[0].method, calls[0].url, calls[0].body]).toEqual(["PUT", "/api/tasks/task-1/prompts/order", { ids: [3, 1] }]);

    stubJsonFetch(409, { error: "not the current queue" });
    const err = await reorderQueuedPrompts("task-1", [3, 1]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
  });

  it.each([
    { label: "no token, no account", token: null, account: NO_ACCOUNT, expected: false },
    { label: "device token", token: "kin_dev_token", account: NO_ACCOUNT, expected: true },
    { label: "Hub cookie session", token: null, account: { ...NO_ACCOUNT, enabled: true, authenticated: true }, expected: true },
    { label: "Hub account without login", token: null, account: { ...NO_ACCOUNT, enabled: true }, expected: false },
  ])("isAuthenticated: $label", ({ token, account, expected }) => {
    stubStorage(token);
    useAppStore.setState({ account });
    expect(isAuthenticated()).toBe(expected);
  });

  it("fetches file bytes with bearer auth, refuses non-binary 200s, and enforces timeoutMs", async () => {
    stubStorage();
    setToken("tok-1");
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    fetchMock.mockResolvedValueOnce(new Response(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }), { status: 200 }));
    const blob = await fetchFileBytes("/api/tasks/t/source/file?path=shot.png&raw=1");
    expect(blob.size).toBe(4);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/tasks/t/source/file?path=shot.png&raw=1");
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("Authorization")).toBe("Bearer tok-1");
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("Accept")).toBeNull();

    for (const type of ["text/html; charset=utf-8", "text/plain", "application/json"]) {
      fetchMock.mockResolvedValueOnce(new Response("<html>sign in</html>", { status: 200, headers: { "Content-Type": type } }));
      await expect(fetchFileBytes("/x")).rejects.toBeInstanceOf(ApiError);
    }

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "file exceeds 4194304 bytes" }), { status: 400, headers: { "Content-Type": "application/json" } }));
    await expect(fetchFileBytes("/x")).rejects.toMatchObject({ status: 400, message: "file exceeds 4194304 bytes" });

    vi.useFakeTimers();
    fetchMock.mockImplementationOnce((_u, i) => new Promise((_, rej) => i?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")))));
    const pending = fetchFileBytes("/x", { timeoutMs: 15_000 });
    const refused = expect(pending).rejects.toBeInstanceOf(FileBytesTimeoutError);
    await vi.advanceTimersByTimeAsync(15_000);
    await refused;
    expect(fetchMock.mock.calls.at(-1)?.[1]?.signal).toBeInstanceOf(AbortSignal);

    fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    void fetchFileBytes("/x");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock.mock.calls.at(-1)?.[1]?.signal ?? null).toBeNull();
  });
});
