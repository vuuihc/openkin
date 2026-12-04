import { describe, expect, it, vi } from "vitest";
import type { Approval, Task, TaskEvent, UserQuestion } from "./client";
import { LiveResourceStore, taskListKey, type LiveResourceAPI, type TaskListParams } from "./liveResources";

const task = (over: Partial<Task> = {}): Task => ({
  id: "task-1", title: "Task", agent: "kin", cwd: "/tmp", prompt: "work",
  status: "running", tokens_in: 0, tokens_out: 0, created_at: 1, event_epoch: 0, ...over,
});
const approval = (over: Partial<Approval> = {}): Approval => ({
  id: "approval-1", task_id: "task-1", kind: "tool", payload: {}, decision: "pending", created_at: 1, ...over,
});
const question = (over: Partial<UserQuestion> = {}): UserQuestion => ({
  id: "question-1", task_id: "task-1", payload: { question: "Choose", options: [{ label: "A" }, { label: "B" }] }, status: "pending", created_at: 1, ...over,
});
const event = (seq: number, type = "message", event_epoch = 0): TaskEvent => ({
  task_id: "task-1", event_epoch, seq, ts: seq, type, payload: {},
});
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}
const api = (over: Partial<LiveResourceAPI> = {}): LiveResourceAPI => ({
  listTasks: vi.fn(async () => []),
  getTask: vi.fn(async (id: string) => task({ id })),
  listEvents: vi.fn(async () => []),
  listApprovals: vi.fn(async () => []),
  listUserQuestions: vi.fn(async () => []),
  ...over,
});
async function openList(store: LiveResourceStore, params: TaskListParams = { limit: 20 }) {
  const release = store.acquireTaskList(params);
  await store.refreshTaskList(params);
  return { key: taskListKey(params), release };
}
async function openTask(store: LiveResourceStore, id = "task-1") {
  const release = store.acquireTask(id);
  await store.refreshTask(id);
  return release;
}
const listIds = (store: LiveResourceStore, key: string) => store.getTaskList(key).data.map((t) => t.id);
const evTypes = (store: LiveResourceStore) => store.getTaskDetail("task-1").data.events.map((e) => e.type);

describe("LiveResourceStore", () => {
  it("applies a change-feed page to lists and details, dropping rows already replaced by live frames", async () => {
    const store = new LiveResourceStore(api({ listTasks: vi.fn(async () => [task(), task({ id: "task-2" })]) }));
    const { key, release } = await openList(store, { limit: 50 });
    const releaseTask = await openTask(store);

    const applied = store.applyChangesSince(store.currentRevision(), [task({ status: "succeeded" })], ["task-2"]);
    expect(applied.map((m) => m.kind)).toEqual(["task_update", "task_deleted"]);
    expect(listIds(store, key)).toEqual(["task-1"]);
    expect(store.getTaskList(key).data[0]?.status).toBe("succeeded");
    expect(store.getTaskDetail("task-1").data.task?.status).toBe("succeeded");

    const startedAt = store.currentRevision();
    store.applyMessage({ kind: "task_update", data: task({ status: "failed" }) });
    expect(store.applyChangesSince(startedAt, [task({ status: "queued" })], ["task-3"])).toEqual([{ kind: "task_deleted", data: { id: "task-3" } }]);
    expect(store.getTaskList(key).data[0]?.status).toBe("failed");
    release();
    releaseTask();
  });

  it("renews transcripts from cursor and resets sequences on epoch advance (live, reconnect, mid-read retry)", async () => {
    let events = [event(1)];
    const renewStore = new LiveResourceStore(api({ listEvents: vi.fn(async (_id, since) => events.filter((e) => e.seq > since)) }));
    const r0 = await openTask(renewStore);
    events = [event(1), event(2, "result")];
    await renewStore.refreshOpenDetails();
    expect(renewStore.getTaskDetail("task-1").data.events.map((e) => e.seq)).toEqual([1, 2]);
    r0();

    let epoch = 0;
    const listEvents = vi.fn<LiveResourceAPI["listEvents"]>()
      .mockResolvedValueOnce([event(1, "old-message"), event(2, "old-result")])
      .mockResolvedValueOnce([event(1, "retained-message")])
      .mockResolvedValueOnce([event(1, "new-message")]);
    const store = new LiveResourceStore(api({ getTask: vi.fn(async () => task({ event_epoch: epoch })), listEvents }));
    const r1 = await openTask(store);
    epoch = 1;
    store.applyMessage({ kind: "task_update", data: task({ event_epoch: 1, status: "queued" }) });
    await vi.waitFor(() => expect(listEvents).toHaveBeenLastCalledWith("task-1", 0));
    await vi.waitFor(() => expect(evTypes(store)).toEqual(["retained-message"]));
    epoch = 2;
    await store.refreshTask("task-1", true);
    expect(listEvents).toHaveBeenLastCalledWith("task-1", 0);
    expect(evTypes(store)).toEqual(["new-message"]);
    r1();

    let reads = 0;
    const retryEvents = vi.fn<LiveResourceAPI["listEvents"]>().mockResolvedValueOnce([event(1, "old")]).mockResolvedValueOnce([]).mockResolvedValueOnce([event(1, "retried", 1)]);
    const retryStore = new LiveResourceStore(api({ getTask: vi.fn(async () => task({ event_epoch: ++reads >= 4 ? 1 : 0, status: "succeeded" })), listEvents: retryEvents }));
    const r2 = await openTask(retryStore);
    await retryStore.refreshTask("task-1", true);
    expect(retryEvents).toHaveBeenLastCalledWith("task-1", 0);
    expect(evTypes(retryStore)).toEqual(["retried"]);
    r2();
  });

  it("issues a fresh list snapshot after an in-flight request on reconnect", async () => {
    const oldTasks = deferred<Task[]>(), freshTasks = deferred<Task[]>();
    const listTasks = vi.fn<LiveResourceAPI["listTasks"]>().mockImplementationOnce(() => oldTasks.promise).mockImplementationOnce(() => freshTasks.promise);
    const store = new LiveResourceStore(api({ listTasks }));
    const params = { limit: 20 };
    const release = store.acquireTaskList(params);
    const refresh = store.refreshTaskList(params, true);
    expect(listTasks).toHaveBeenCalledTimes(1);
    oldTasks.resolve([task({ title: "stale" })]);
    await vi.waitFor(() => expect(listTasks).toHaveBeenCalledTimes(2));
    freshTasks.resolve([task({ title: "fresh" })]);
    await refresh;
    expect(store.getTaskList(taskListKey(params)).data[0]?.title).toBe("fresh");
    release();
  });

  it("keeps partial pending snapshot on peer error and deduplicates updates", async () => {
    const store = new LiveResourceStore(api({
      listApprovals: vi.fn(async () => [approval()]),
      listUserQuestions: vi.fn(async () => { throw new Error("questions unavailable"); }),
    }));
    await store.refreshPending();
    expect(store.getSnapshot().pending.data).toEqual({ approvals: [approval()], questions: [] });
    expect(store.getSnapshot().pending.error).toEqual(new Error("questions unavailable"));

    const s2 = new LiveResourceStore(api());
    const { key, release } = await openList(s2);
    const releasePending = s2.acquirePending();
    await s2.refreshPending();
    const updatedTask = task({ title: "Newest" }), pendingApproval = approval();
    s2.applyMessage({ kind: "task_update", data: updatedTask });
    s2.applyMessage({ kind: "task_update", data: updatedTask });
    s2.applyMessage({ kind: "approval_update", data: pendingApproval });
    s2.applyMessage({ kind: "approval_update", data: pendingApproval });
    expect(s2.getTaskList(key).data).toEqual([updatedTask]);
    expect(s2.getSnapshot().pending.data.approvals).toEqual([pendingApproval]);
    release();
    releasePending();
  });

  it("routes archive and routine task lists separately and respects paginated cursors", async () => {
    const row = task();
    const store = new LiveResourceStore(api({ listTasks: vi.fn(async (p?: { archived?: boolean }) => (p?.archived ? [] : [row])) }));
    const live = await openList(store, { limit: 50 });
    const archive = await openList(store, { limit: 50, archived: true });
    expect(live.key).not.toBe(archive.key);
    expect(listIds(store, live.key)).toEqual(["task-1"]);
    store.applyMessage({ kind: "task_update", data: { ...row, archived_at: 99 } });
    expect(listIds(store, live.key)).toEqual([]);
    expect(listIds(store, archive.key)).toEqual(["task-1"]);
    store.applyMessage({ kind: "task_update", data: row });
    expect(listIds(store, live.key)).toEqual(["task-1"]);
    live.release();
    archive.release();

    const rStore = new LiveResourceStore(api({ listTasks: vi.fn(async () => [task({ id: "run-1", routine_id: "r1", status: "succeeded" })]) }));
    const rList = await openList(rStore, { limit: 50, routineId: "r1" });
    expect(rList.key).not.toBe(taskListKey({ limit: 50, routineId: "r2" }));
    rStore.applyMessage({ kind: "task_update", data: task({ id: "late-chat" }) });
    rStore.applyMessage({ kind: "task_update", data: task({ id: "late-other", routine_id: "r2" }) });
    rStore.applyMessage({ kind: "task_update", data: task({ id: "late-run", routine_id: "r1", status: "running" }) });
    expect(listIds(rStore, rList.key)).toEqual(["run-1", "late-run"]);
    rList.release();

    const pStore = new LiveResourceStore(api());
    const paged = await openList(pStore, { limit: 20, before: "task-5" });
    pStore.applyMessage({ kind: "task_update", data: task({ id: "task-6" }) });
    pStore.applyMessage({ kind: "task_update", data: task({ id: "task-4" }) });
    expect(listIds(pStore, paged.key)).toEqual(["task-4"]);
    paged.release();
  });

  it.each([
    { label: "full page", params: { limit: 2 }, count: 2, full: true },
    { label: "short page", params: { limit: 2 }, count: 1, full: false },
    { label: "default limit 50 (full)", params: {}, count: 50, full: true },
    { label: "default limit 50 (short)", params: {}, count: 49, full: false },
    { label: "capped at 200", params: { limit: 250 }, count: 201, full: true },
    { label: "non-positive limit", params: { limit: 0 }, count: 1, full: false },
  ])("computes pageFull ($label) and keeps pageFull after live shrink", async ({ params, count, full }) => {
    const rows = Array.from({ length: count }, (_, i) => task({ id: `task-${i}` }));
    const store = new LiveResourceStore(api({ listTasks: vi.fn(async () => rows) }));
    const { key, release } = await openList(store, params);
    expect(store.getTaskList(key).pageFull).toBe(full);
    if (params.limit === 2 && count === 2) {
      store.applyMessage({ kind: "task_update", data: task({ id: "task-0", archived_at: 9 }) });
      expect(listIds(store, key)).toEqual(["task-1"]);
      expect(store.getTaskList(key).pageFull).toBe(true);
    }
    release();
  });

  it("prevents stale snapshots from resurrecting deleted/resolved items and recovers event gaps", async () => {
    const tasksRes = deferred<Task[]>(), approvalsRes = deferred<Approval[]>(), questionsRes = deferred<UserQuestion[]>();
    const store = new LiveResourceStore(api({
      listTasks: vi.fn(() => tasksRes.promise),
      listApprovals: vi.fn(() => approvalsRes.promise),
      listUserQuestions: vi.fn(() => questionsRes.promise),
    }));
    const params = { limit: 20 };
    const releaseList = store.acquireTaskList(params), releasePending = store.acquirePending();
    const listRefresh = store.refreshTaskList(params), pendingRefresh = store.refreshPending();
    store.applyMessage({ kind: "task_update", data: task() });
    store.applyMessage({ kind: "task_deleted", data: { id: "task-1" } });
    store.applyMessage({ kind: "approval_update", data: approval({ decision: "approved" }) });
    store.applyMessage({ kind: "user_question_update", data: question({ status: "answered" }) });
    tasksRes.resolve([task({ title: "stale" })]);
    approvalsRes.resolve([approval()]);
    questionsRes.resolve([question()]);
    await Promise.all([listRefresh, pendingRefresh]);
    expect(store.getTaskList(taskListKey(params)).data).toEqual([]);
    expect(store.getSnapshot().pending.data).toEqual({ approvals: [], questions: [] });
    releaseList();
    releasePending();

    const recovered = deferred<TaskEvent[]>();
    const listEvents = vi.fn<LiveResourceAPI["listEvents"]>().mockResolvedValueOnce([event(1)]).mockImplementationOnce(() => recovered.promise);
    const evStore = new LiveResourceStore(api({ listEvents }));
    const releaseTask = await openTask(evStore);
    evStore.applyMessage({ kind: "event", data: event(1, "stale-duplicate") });
    evStore.applyMessage({ kind: "event", data: event(3, "result") });
    recovered.resolve([event(2), event(3, "stale-result")]);
    await vi.waitFor(() => expect(evStore.getTaskDetail("task-1").data.events.map((e) => [e.seq, e.type])).toEqual([[1, "message"], [2, "message"], [3, "result"]]));
    expect(listEvents).toHaveBeenLastCalledWith("task-1", 1);
    releaseTask();
  });

  it("handles taskSnapshot, create seeding, and HTTP mutation ordering", async () => {
    const store = new LiveResourceStore(api({ listEvents: vi.fn(async () => [event(1)]) }));
    expect(store.taskSnapshot("task-1")).toBeUndefined();
    const rev0 = store.currentRevision();
    store.applyTaskSnapshot(task({ status: "queued" }), rev0);
    expect(store.getTaskDetail("task-1")).toMatchObject({ loaded: false, loading: false, error: null });
    store.applyMessage({ kind: "task_update", data: task({ status: "succeeded" }) });
    expect(store.taskSnapshot("task-1")?.status).toBe("succeeded");
    store.applyTaskSnapshot(task({ status: "queued", title: "stale" }), rev0);
    expect(store.getTaskDetail("task-1").data.task).toMatchObject({ status: "succeeded", title: "Task" });

    const { key, release } = await openList(store);
    const releaseDetail = await openTask(store);
    store.applyMessage({ kind: "event", data: event(2) });
    store.applyTaskSnapshot(task({ status: "running", title: "fresh title" }), store.currentRevision());
    expect(store.getTaskList(key).data[0]?.title).toBe("fresh title");
    expect(store.getTaskDetail("task-1").data.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(store.getTaskDetail("task-1").loaded).toBe(true);
    store.applyMessage({ kind: "task_deleted", data: { id: "task-1" } });
    expect(store.taskSnapshot("task-1")).toBeNull();
    release();
    releaseDetail();
  });

  it("manages retry transcript replace, restore, authoritative refusal, and epoch rollback guards", async () => {
    const s1 = new LiveResourceStore(api({ listEvents: vi.fn(async () => [event(1), event(2, "old-result")]) }));
    const r1 = await openTask(s1);
    const barrier = s1.resetTaskEvents("task-1");
    expect(s1.getTaskDetail("task-1").data.events).toEqual([]);
    s1.applyMessage({ kind: "event", data: event(2, "new-result", 1) });
    s1.replaceTaskEvents("task-1", [event(1, "new-message", 1), event(2, "stale-result", 1)], barrier.revision);
    expect(evTypes(s1)).toEqual(["new-message", "new-result"]);
    r1();

    const s2 = new LiveResourceStore(api({ listEvents: vi.fn(async () => [event(1), event(2, "result")]) }));
    const r2 = await openTask(s2);
    const resetOk = s2.resetTaskEvents("task-1");
    expect(s2.restoreTaskEvents(resetOk)).toBe(true);
    expect(s2.getTaskDetail("task-1").data.events.map((e) => e.seq)).toEqual([1, 2]);
    const resetBlocked = s2.resetTaskEvents("task-1");
    s2.applyMessage({ kind: "task_update", data: task({ event_epoch: 1, status: "queued" }) });
    s2.applyMessage({ kind: "event", data: event(1, "authoritative", 1) });
    expect(s2.restoreTaskEvents(resetBlocked)).toBe(false);
    expect(s2.getTaskDetail("task-1").data.events).toEqual([event(1, "authoritative", 1)]);
    r2();

    const s3 = new LiveResourceStore(api({ getTask: vi.fn(async () => task({ event_epoch: 0, status: "succeeded" })), listEvents: vi.fn(async () => [event(1, "old")]) }));
    const r3 = await openTask(s3);
    s3.resetTaskEvents("task-1");
    await s3.refreshTask("task-1", true);
    expect(s3.getTaskDetail("task-1")).toMatchObject({ loading: false, error: null });
    expect(evTypes(s3)).toEqual(["old"]);
    r3();

    const oldTask = deferred<Task>();
    const getTask = vi.fn<LiveResourceAPI["getTask"]>()
      .mockResolvedValueOnce(task({ event_epoch: 0, status: "succeeded" })).mockResolvedValueOnce(task({ event_epoch: 0, status: "succeeded" }))
      .mockImplementationOnce(() => oldTask.promise).mockResolvedValueOnce(task({ event_epoch: 1, status: "queued" }))
      .mockResolvedValueOnce(task({ event_epoch: 1, status: "queued" })).mockResolvedValueOnce(task({ event_epoch: 0, status: "succeeded" }));
    const listEvents = vi.fn<LiveResourceAPI["listEvents"]>()
      .mockResolvedValueOnce([event(1, "old")]).mockResolvedValueOnce([event(1, "new", 1)]).mockResolvedValueOnce([event(1, "stale")]);
    const s4 = new LiveResourceStore(api({ getTask, listEvents }));
    const r4 = await openTask(s4);
    const oldRefresh = s4.refreshTask("task-1");
    await vi.waitFor(() => expect(getTask).toHaveBeenCalledTimes(3));
    s4.resetTaskEvents("task-1");
    await s4.refreshTask("task-1");
    oldTask.resolve(task({ event_epoch: 0, status: "succeeded" }));
    await oldRefresh;
    expect(s4.getTaskDetail("task-1").data.task).toMatchObject({ event_epoch: 1, status: "queued" });
    expect(evTypes(s4)).toEqual(["new"]);
    r4();

    const oldEvents = deferred<TaskEvent[]>();
    const s5 = new LiveResourceStore(api({ listEvents: vi.fn(() => oldEvents.promise) }));
    const r5 = s5.acquireTask("task-1"), refresh5 = s5.refreshTask("task-1");
    s5.resetTaskEvents("task-1");
    s5.applyMessage({ kind: "event", data: event(1, "new-gen", 1) });
    oldEvents.resolve([event(1, "old-gen")]);
    await refresh5;
    expect(evTypes(s5)).toEqual(["new-gen"]);
    r5();
  });

  it("ignores released lease responses after reacquire and evicts unregistered entries", async () => {
    const oldConf = deferred<Task>(), freshEv = deferred<TaskEvent[]>();
    const getTask = vi.fn<LiveResourceAPI["getTask"]>().mockResolvedValueOnce(task({ title: "stale" })).mockImplementationOnce(() => oldConf.promise).mockResolvedValue(task({ title: "fresh" }));
    const listEvents = vi.fn<LiveResourceAPI["listEvents"]>().mockResolvedValueOnce([]).mockImplementationOnce(() => freshEv.promise);
    const store = new LiveResourceStore(api({ getTask, listEvents }));
    const rOld = store.acquireTask("task-1"), oldRef = store.refreshTask("task-1");
    await vi.waitFor(() => expect(getTask).toHaveBeenCalledTimes(2));
    rOld();
    const rFresh = store.acquireTask("task-1"), freshRef = store.refreshTask("task-1");
    await vi.waitFor(() => expect(listEvents).toHaveBeenCalledTimes(2));
    store.applyMessage({ kind: "event", data: event(1, "live-after-reacquire") });
    freshEv.resolve([]);
    await freshRef;
    oldConf.resolve(task({ title: "stale" }));
    await oldRef;
    expect(store.getTaskDetail("task-1").data.task?.title).toBe("fresh");
    expect(evTypes(store)).toEqual(["live-after-reacquire"]);
    rFresh();

    const oldRec = deferred<TaskEvent[]>();
    const recEvents = vi.fn<LiveResourceAPI["listEvents"]>().mockResolvedValueOnce([]).mockImplementationOnce(() => oldRec.promise).mockResolvedValueOnce([]);
    const recStore = new LiveResourceStore(api({ listEvents: recEvents }));
    const rel1 = await openTask(recStore);
    recStore.applyMessage({ kind: "event", data: event(2, "old-gap") });
    await vi.waitFor(() => expect(recEvents).toHaveBeenCalledTimes(2));
    rel1();
    const rel2 = await openTask(recStore);
    recStore.applyMessage({ kind: "event", data: event(1, "fresh-after-reacquire") });
    oldRec.resolve([event(1, "stale-rec"), event(2, "stale-rec")]);
    await oldRec.promise;
    await Promise.resolve();
    expect(evTypes(recStore)).toEqual(["fresh-after-reacquire"]);
    rel2();

    const { key, release } = await openList(recStore, { q: "temp", limit: 20 });
    release();
    expect(recStore.getSnapshot().taskLists[key]).toBeUndefined();
    const relEv = await openTask(recStore);
    relEv();
    recStore.applyMessage({ kind: "event", data: event(2) });
    expect(recStore.getTaskDetail("task-1").loaded).toBe(false);
    expect(recStore.getTaskDetail("task-1").data.events).toEqual([]);
  });
});
