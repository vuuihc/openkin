import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionChangePage, Task, WSMessage } from "./client";
import { LiveResourceStore, taskListKey, type LiveResourceAPI } from "./liveResources";
import { SessionSync } from "./sessionSync";
import { useAppStore } from "../store/appStore";

const client = vi.hoisted(() => ({ getSessionCursor: vi.fn(), listSessions: vi.fn(), waitSessions: vi.fn(), streamEvents: vi.fn() }));
vi.mock("./client", async (importOriginal) => ({ ...(await importOriginal<typeof import("./client")>()), ...client }));

type StreamOptions = { onMessage: (m: WSMessage) => void; onOpen?: () => void; onStatus?: (s: string) => void; onUnavailable?: () => void };
const task = (over: Partial<Task> = {}): Task => ({
  id: "task-1", title: "Task", agent: "kin", cwd: "/tmp", prompt: "work", status: "running", tokens_in: 0, tokens_out: 0, created_at: 1, event_epoch: 0, ...over,
});
const page = (over: Partial<SessionChangePage> = {}): SessionChangePage => ({ sessions: [], deleted: [], next_cursor: 1, has_more: false, ...over });
const deferred = <T>() => { let resolve!: (v: T) => void; return { promise: new Promise<T>((r) => { resolve = r; }), resolve }; };

let stream: StreamOptions | null = null;
beforeEach(() => {
  stream = null;
  client.getSessionCursor.mockReset().mockResolvedValue(10);
  client.listSessions.mockReset().mockResolvedValue(page({ next_cursor: 10 }));
  client.waitSessions.mockReset().mockImplementation(() => new Promise(() => {}));
  client.streamEvents.mockReset().mockImplementation((opts: StreamOptions) => { stream = opts; return () => { stream = null; }; });
});
afterEach(() => useAppStore.setState({ wsStatus: "connecting" }));

async function setup() {
  const api: LiveResourceAPI = {
    listTasks: vi.fn(async () => []), getTask: vi.fn(async (id: string) => task({ id })),
    listEvents: vi.fn(async () => []), listApprovals: vi.fn(async () => []), listUserQuestions: vi.fn(async () => []),
  };
  const store = new LiveResourceStore(api), messages: WSMessage[] = [];
  const sync = new SessionSync(store, { onMessage: (m) => messages.push(m) });
  const params = { limit: 50 }, release = store.acquireTaskList(params);
  await store.refreshTaskList(params);
  return { store, sync, messages, key: taskListKey(params), cleanup: () => { sync.stop(); release(); } };
}

describe("SessionSync", () => {
  it("reads cursor first, drains pages, and advances next_cursor", async () => {
    const { store, sync, messages, key, cleanup } = await setup();
    client.listSessions
      .mockResolvedValueOnce(page({ sessions: [task({ title: "renamed" })], next_cursor: 11, has_more: true }))
      .mockResolvedValueOnce(page({ sessions: [task({ id: "task-2" })], next_cursor: 13 }));
    sync.start();
    await vi.waitFor(() => expect(stream).not.toBeNull());
    stream?.onOpen?.();

    await vi.waitFor(() => expect(store.getTaskList(key).data.map((t) => [t.id, t.title])).toEqual([["task-1", "renamed"], ["task-2", "Task"]]));
    expect(client.getSessionCursor).toHaveBeenCalled();
    expect(client.listSessions).toHaveBeenNthCalledWith(1, { updatedSince: 10, limit: 200 });
    expect(client.listSessions).toHaveBeenNthCalledWith(2, { updatedSince: 11, limit: 200 });
    expect(messages.map((m) => m.kind)).toEqual(["task_update", "task_update"]);

    client.listSessions.mockClear();
    stream?.onOpen?.();
    await vi.waitFor(() => expect(client.listSessions).toHaveBeenCalledWith({ updatedSince: 13, limit: 200 }));
    cleanup();
  });

  it("applies missed deletions and preserves cursor across live frames", async () => {
    const { store, sync, messages, key, cleanup } = await setup();
    client.listSessions.mockResolvedValueOnce(page({ deleted: ["task-9"], next_cursor: 20 }));
    sync.start();
    await vi.waitFor(() => expect(stream).not.toBeNull());
    stream?.onOpen?.();
    await vi.waitFor(() => expect(messages).toEqual([{ kind: "task_deleted", data: { id: "task-9" } }]));

    stream?.onMessage({ kind: "task_update", data: task({ status: "succeeded" }) });
    expect(store.getTaskList(key).data[0]?.status).toBe("succeeded");
    stream?.onOpen?.();
    await vi.waitFor(() => expect(client.listSessions).toHaveBeenCalledTimes(2));
    expect(client.listSessions).toHaveBeenLastCalledWith({ updatedSince: 20, limit: 200 });
    cleanup();
  });

  it("long-polls when stream is unavailable and stops all requests on stop", async () => {
    const { store, sync, key, cleanup } = await setup();
    const pending = deferred<SessionChangePage>();
    client.waitSessions.mockReturnValueOnce(pending.promise);
    sync.start();
    await vi.waitFor(() => expect(stream).not.toBeNull());
    stream?.onUnavailable?.();

    pending.resolve(page({ sessions: [task({ title: "from the poll" })], next_cursor: 30 }));
    await vi.waitFor(() => expect(store.getTaskList(key).data[0]?.title).toBe("from the poll"));
    expect(useAppStore.getState().wsStatus).toBe("connected");
    expect(client.waitSessions).toHaveBeenCalledWith(expect.objectContaining({ updatedSince: 10, timeoutSeconds: 25 }));

    cleanup();
    client.listSessions.mockClear();
    client.waitSessions.mockClear();
    stream?.onOpen?.();
    await new Promise((r) => setTimeout(r, 10));
    expect(client.listSessions).not.toHaveBeenCalled();
    expect(client.waitSessions).not.toHaveBeenCalled();
  });
});
