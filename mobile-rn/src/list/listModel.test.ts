import { afterEach, describe, expect, it } from "@jest/globals";
import { createElement } from "react";
import { render } from "@testing-library/react-native";
import ConversationList from "../screens/ConversationList";
import type { Approval, Task, UserQuestion } from "../../../ui/src/api/contract";
import type { Machine } from "../../../ui/src/lib/devices";
import { pendingApprovalsPath, pendingQuestionsPath } from "../approvals/approvalsModel";
import { listProjectsPath, listTasksPath } from "../api/transport";
import { setLocale, t as realT } from "../i18n";
import {
  applyFolds,
  buildListGroups,
  createListController,
  createListMemory,
  createMemoryFoldStore,
  defaultOpenKeys,
  foldStateKey,
  LIST_TIMEOUT_MS,
  type DeviceGroup,
  type ListViewState,
} from "./listModel";

const ORIGIN = "http://kin.example.com";
const t = (key: string): string => key;
const formatTime = (at: number): string => `t${at}`;

const task = (partial: Partial<Task> & Pick<Task, "id" | "cwd" | "created_at">): Task => ({
  title: partial.title ?? partial.id,
  agent: "kin",
  prompt: "",
  status: "succeeded",
  tokens_in: 0,
  tokens_out: 0,
  event_epoch: 0,
  ...partial,
});

const MACHINES: Machine[] = [
  { id: "dev-a", label: "Laptop", isSelf: true, online: true, roots: [], agents: [] },
  { id: "dev-b", label: "Studio", isSelf: false, online: true, roots: [], agents: [] },
  { id: "dev-c", label: "Tablet", isSelf: false, online: false, roots: [], agents: [] },
];

const FIXTURE_SPEC: Array<[string, string, number, string]> = [
  ["a1", "/work/alpha", 1000, "dev-a"], ["a2", "/work/alpha", 900, "dev-a"], ["a3", "/work/alpha", 800, "dev-a"],
  ["b1", "/work/beta", 700, "dev-a"], ["b2", "/work/beta", 600, "dev-a"],
  ["g1", "/work/gamma", 500, "dev-b"], ["g2", "/work/gamma", 450, "dev-b"], ["g3", "/work/gamma", 400, "dev-b"], ["g4", "/work/gamma", 350, "dev-b"],
  ["d1", "/work/delta", 300, "dev-b"], ["d2", "/work/delta", 250, "dev-b"],
  ["e1", "/work/epsilon", 200, "dev-c"], ["e2", "/work/epsilon", 150, "dev-c"], ["e3", "/work/epsilon", 100, "dev-c"],
];

const fixture = (): Task[] =>
  FIXTURE_SPEC.map(([id, cwd, at, device]) =>
    task({ id, cwd, created_at: at, started_at: at, finished_at: at, title: `${id} title`, executing_device_id: device }),
  );

const pageTask = (id: string, at: number, cwd = "/work/alpha"): Task =>
  task({ id, cwd, created_at: at, executing_device_id: "dev-a" });

const pageOf = (from: number, count: number): Task[] =>
  Array.from({ length: count }, (_, i) => pageTask(`r${String(from + i).padStart(2, "0")}`, 20_000 + from + i));

const newestFirst = (page: Task[]): string[] => page.map((item) => item.id).reverse();

const groupsOf = (tasks: Task[] = fixture()): DeviceGroup[] =>
  buildListGroups(tasks, { selfDeviceId: "dev-a", machines: MACHINES, t, formatTime, pendingByTask: new Map([["a1", 2]]) });

const response = (value: unknown, status = 200): Response =>
  ({ ok: status >= 200 && status < 300, status, json: async () => value }) as unknown as Response;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const serverApproval = (taskId: string, id = `approval-${taskId}`) => ({ id, task_id: taskId }) as unknown as Approval;
const serverQuestion = (taskId: string, id = `question-${taskId}`) => ({ id, task_id: taskId }) as unknown as UserQuestion;

function controllerFetch(handlers: {
  tasks: (call: number) => Response | Promise<Response>;
  search?: (term: string, call: number) => Response | Promise<Response>;
  approvals?: (call: number) => Response | Promise<Response>;
  questions?: (call: number) => Response | Promise<Response>;
  projects?: (call: number) => Response | Promise<Response>;
  urls?: string[];
}): typeof fetch {
  let taskCalls = 0, searchCalls = 0, approvalCalls = 0, questionCalls = 0, projectCalls = 0;
  return ((input: string) => {
    const url = String(input);
    handlers.urls?.push(url);
    if (url.includes("/api/tasks?") && url.includes("&q=")) {
      if (!handlers.search) throw new Error(`unexpected search: ${url}`);
      return Promise.resolve(handlers.search(decodeURIComponent(url.slice(url.indexOf("&q=") + 3)), ++searchCalls));
    }
    if (url.includes("/api/tasks")) return Promise.resolve(handlers.tasks(++taskCalls));
    if (url.endsWith(pendingApprovalsPath)) return Promise.resolve((handlers.approvals ?? (() => response([])))(++approvalCalls));
    if (url.endsWith(pendingQuestionsPath)) return Promise.resolve((handlers.questions ?? (() => response([])))(++questionCalls));
    if (url.endsWith(listProjectsPath)) return Promise.resolve((handlers.projects ?? (() => response([])))(++projectCalls));
    throw new Error(`unexpected request: ${url}`);
  }) as unknown as typeof fetch;
}

const makeController = (
  fetchImpl: typeof fetch,
  extra: Partial<Parameters<typeof createListController>[0]> = {},
) => createListController({ origin: ORIGIN, selfDeviceId: "dev-a", t, formatTime, fetchImpl, ...extra });

const groupRowIds = (groups: readonly DeviceGroup[]): string[] =>
  groups.flatMap((g) => g.projects.flatMap((p) => p.rows.map((r) => r.id)));
const rowIds = (state: ListViewState): string[] => groupRowIds(state.groups);
const pendingRows = (state: ListViewState): [string, number][] =>
  state.groups.flatMap((g) => g.projects.flatMap((p) => p.rows.map((r) => [r.id, r.pending] as [string, number])));

describe("KIN-MOBILE-001 R3 list model — grouping", () => {
  it("KIN-MOBILE-001 R3: groups device -> project -> conversation and carries row fields", () => {
    const groups = groupsOf();
    expect(groups.map((g) => g.label)).toEqual(["Laptop", "Studio", "Tablet"]);
    const laptop = groups[0]!;
    expect(laptop).toMatchObject({ isSelf: true, count: 5 });
    expect(laptop.projects.map((p) => p.label)).toEqual(["alpha", "beta"]);
    expect(laptop.projects[0]!.rows.map((r) => r.id)).toEqual(["a1", "a2", "a3"]);
    expect(laptop.projects[0]!.rows[0]!).toMatchObject({
      title: "a1 title", timeLabel: "t1000", statusKey: "sessions.statusSucceeded", pending: 2,
    });
    expect(groups[1]!.projects.map((p) => p.label)).toEqual(["gamma", "delta"]);
    expect(groups[2]!.online).toBe(false);
    expect(groups[2]!.projects[0]!.rows).toHaveLength(3);

    const unnamed = buildListGroups([task({ id: "u1", cwd: "/work/alpha", created_at: 1 })], { selfDeviceId: "", t: realT, formatTime });
    expect(realT("nav.thisMachine")).not.toBe("nav.thisMachine");
    expect(unnamed[0]!.label).toBe(realT("nav.thisMachine"));
  });

  it("KIN-MOBILE-001 R3: opens only newest conversation's project by default and respects stored folds", () => {
    const defaultGroups = applyFolds(groupsOf(), createMemoryFoldStore());
    expect(defaultGroups.flatMap((g) => g.projects.filter((p) => p.open).map((p) => `${g.id}:${p.key}`))).toEqual(["dev-a:/work/alpha"]);
    expect(defaultOpenKeys(defaultGroups)).toEqual(new Set([foldStateKey("dev-a", "/work/alpha")]));

    const stored = applyFolds(groupsOf(), createMemoryFoldStore({
      [foldStateKey("dev-a", "/work/alpha")]: false,
      [foldStateKey("dev-a", "/work/beta")]: true,
    }));
    expect(stored[0]!.projects[0]!.open).toBe(false);
    expect(stored[0]!.projects[1]!.open).toBe(true);
  });
});

describe("KIN-MOBILE-001 R3 list model — request state", () => {
  it("KIN-MOBILE-001 R3: a late answer from an older generation is ignored", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    const controller = makeController(controllerFetch({ tasks: (c) => (c === 1 ? first.promise : second.promise) }));

    const older = controller.load();
    const newer = controller.load();
    second.resolve(response([pageTask("newer", 2000)]));
    await newer;
    first.resolve(response([pageTask("older", 1000)]));
    await older;

    expect(controller.state().status).toBe("ready");
    expect(rowIds(controller.state())).toEqual(["newer"]);
  });

  it("KIN-MOBILE-001 R3: failed or device-offline refresh keeps prior rows with distinct error causes", async () => {
    for (const [probe, expectedError] of [
      [undefined, "unreachable"],
      [async () => ({ isConnected: false }), "offline"],
    ] as const) {
      let call = 0;
      const controller = makeController(
        (() => (++call === 1 ? Promise.resolve(response(fixture())) : Promise.reject(new TypeError("Network request failed")))) as unknown as typeof fetch,
        probe ? { networkProbe: probe } : {},
      );
      await controller.load();
      const before = controller.state().groups;
      const state = await controller.load();
      expect(state.groups).toBe(before);
      expect(state.groups).toHaveLength(3);
      expect(state).toMatchObject({ status: "offline", error: expectedError });
    }
  });

  it("KIN-MOBILE-001 R3: empty page is empty; 401 expires without retry; stalled read times out", async () => {
    const empty = await makeController((() => Promise.resolve(response([]))) as unknown as typeof fetch).load();
    expect(empty).toMatchObject({ status: "empty", groups: [], error: null });

    let calls = 0;
    let taskCalls = 0;
    const expired = await makeController(((input: string) => {
      calls += 1;
      if (String(input).endsWith(listTasksPath())) taskCalls += 1;
      return Promise.resolve(response(null, 401));
    }) as unknown as typeof fetch).load();
    expect(expired).toMatchObject({ status: "failed", error: "expired" });
    expect(calls).toBe(4);
    expect(taskCalls).toBe(1);

    expect(LIST_TIMEOUT_MS).toBeGreaterThan(0);
    const stalled = await makeController(
      ((_u: string, init?: RequestInit) =>
        new Promise<Response>((_r, reject) => { init?.signal?.addEventListener("abort", () => reject(new TypeError("aborted"))); })) as unknown as typeof fetch,
      { timeoutMs: 10 },
    ).load();
    expect(stalled).toMatchObject({ status: "failed", error: "unreachable" });
  });

  it("KIN-MOBILE-001 R3: toggling a project persists in the injected store", async () => {
    const store = createMemoryFoldStore();
    const fetchImpl = (() => Promise.resolve(response(fixture()))) as unknown as typeof fetch;
    const c1 = makeController(fetchImpl, { store });
    await c1.load();
    expect(store.read()[foldStateKey("dev-a", "/work/alpha")]).toBeUndefined();
    expect(c1.toggleProject("dev-a", "/work/alpha").groups[0]!.projects[0]!.open).toBe(false);
    expect(store.read()[foldStateKey("dev-a", "/work/alpha")]).toBe(false);

    const c2 = makeController(fetchImpl, { store });
    await c2.load();
    expect(c2.state().groups[0]!.projects[0]!.open).toBe(false);
  });
});

describe("KIN-MOBILE-001 R5 list model — server pending counts", () => {
  it("KIN-MOBILE-001 R5: counts pending approvals and questions per row, ignores ghosts, and keeps counts on failure", async () => {
    let approvalsFail = false;
    const controller = makeController(
      controllerFetch({
        tasks: () => response([pageTask("a1", 1000), pageTask("a2", 900)]),
        approvals: () =>
          approvalsFail
            ? response({ error: "boom" }, 500)
            : response([serverApproval("a1", "ap-1"), serverApproval("a1", "ap-2"), serverApproval("ghost")]),
        questions: () => response([serverQuestion("a1", "q-1"), serverQuestion("a2", "q-2"), serverQuestion("ghost", "q-ghost")]),
      }),
    );
    expect(pendingRows(await controller.load())).toEqual([["a1", 3], ["a2", 1]]);

    approvalsFail = true;
    const after = await controller.load();
    expect(after).toMatchObject({ status: "ready", error: null });
    expect(pendingRows(after)).toEqual([["a1", 3], ["a2", 1]]);
  });

  it("KIN-MOBILE-001 R5: a late older page's counts are dropped with its tasks answer", async () => {
    const olderPage = deferred<Response>();
    const newerPage = deferred<Response>();
    const controller = makeController(
      controllerFetch({
        tasks: (c) => (c === 1 ? olderPage.promise : newerPage.promise),
        approvals: (c) => response(c === 1 ? [serverApproval("older", "ap-1"), serverApproval("older", "ap-2")] : [serverApproval("newer")]),
      }),
    );
    const older = controller.load();
    const newer = controller.load();
    newerPage.resolve(response([pageTask("newer", 2000)]));
    await newer;
    olderPage.resolve(response([pageTask("older", 1000)]));
    await older;
    expect(pendingRows(controller.state())).toEqual([["newer", 1]]);
  });
});

describe("KIN-MOBILE-001 R3 list model — older pages", () => {
  it("KIN-MOBILE-001 R3: loadOlder pages via cursor, dedupes, ends on short page, and dedupes concurrent calls", async () => {
    const urls: string[] = [];
    const older = deferred<Response>();
    let calls = 0;
    const controller = makeController(
      controllerFetch({
        urls,
        tasks: (c) => {
          calls = c;
          if (c === 1) return response(pageOf(5, 20));
          if (c === 2) return response([pageTask("r05", 20_005), ...pageOf(3, 2)]);
          return older.promise;
        },
      }),
    );
    const loaded = await controller.load();
    expect(loaded.hasMore).toBe(true);
    expect(rowIds(loaded)).toHaveLength(20);

    const ended = await controller.loadOlder();
    const taskUrls = urls.filter((u) => u.includes("/api/tasks"));
    expect(taskUrls[1]).toBe(`${ORIGIN}/api/tasks?page=1&limit=20&before=r05`);
    expect(rowIds(ended)).toEqual([...newestFirst(pageOf(5, 20)), "r04", "r03"]);
    expect(new Set(rowIds(ended)).size).toBe(rowIds(ended).length);
    expect(ended.hasMore).toBe(false);
    expect(await controller.loadOlder()).toBe(ended);
    expect(calls).toBe(2);

    // Separate controller checks concurrent loadOlder deduplication.
    let calls2 = 0;
    const c2 = makeController(
      controllerFetch({
        tasks: (c) => {
          calls2 = c;
          return c === 1 ? response(pageOf(5, 20)) : older.promise;
        },
      }),
    );
    await c2.load();
    const p1 = c2.loadOlder();
    const p2 = c2.loadOlder();
    expect(c2.state().loadingOlder).toBe(true);
    older.resolve(response(pageOf(1, 1)));
    await Promise.all([p1, p2]);
    expect(calls2).toBe(2);
    expect(c2.state().loadingOlder).toBe(false);
    expect(rowIds(c2.state())).toHaveLength(21);
  });

  it("KIN-MOBILE-001 R3: failed older page keeps rows and retries; refresh supersedes in-flight older page", async () => {
    const urls: string[] = [];
    let fail = true;
    const c1 = makeController(
      controllerFetch({
        urls,
        tasks: (c) => (c === 1 ? response(pageOf(5, 20)) : fail ? response({ error: "boom" }, 500) : response(pageOf(1, 2))),
      }),
    );
    await c1.load();
    const failed = await c1.loadOlder();
    expect(failed).toMatchObject({ hasMore: true, olderError: "unreachable", error: null, status: "ready" });
    expect(rowIds(failed)).toHaveLength(20);
    fail = false;
    const retried = await c1.loadOlder();
    expect(rowIds(retried)).toHaveLength(22);
    expect(retried.olderError).toBeNull();
    const olderUrls = urls.filter((u) => u.includes("before="));
    expect(olderUrls).toHaveLength(2);
    expect(olderUrls[0]).toBe(olderUrls[1]);

    const older = deferred<Response>();
    const c2 = makeController(
      controllerFetch({
        tasks: (c) =>
          c === 1 ? response(pageOf(5, 20)) : c === 2 ? older.promise : response([pageTask("r25", 20_025), ...pageOf(6, 19)]),
      }),
    );
    await c2.load();
    const pendingOlder = c2.loadOlder();
    const refreshed = await c2.load();
    expect(refreshed.loadingOlder).toBe(false);
    older.resolve(response(pageOf(1, 3)));
    await pendingOlder;
    expect(rowIds(c2.state())).not.toContain("r01");
    expect(rowIds(c2.state())).toHaveLength(21);
  });

  it("KIN-MOBILE-001 R3: active search skips loadOlder; refresh and restored snapshots preserve older rows", async () => {
    let calls = 0;
    const c1 = makeController(
      controllerFetch({
        tasks: (c) => {
          calls = c;
          return response(c === 1 ? pageOf(5, 20) : c === 2 ? pageOf(1, 4) : pageOf(5, 20));
        },
      }),
    );
    await c1.load();
    const before = c1.state();
    expect(await c1.loadOlder("seed")).toBe(before);
    expect(calls).toBe(1);
    const snapshot = await c1.loadOlder("   ");
    expect(rowIds(snapshot)).toHaveLength(24);
    const refreshed = await c1.load();
    expect(rowIds(refreshed)).toHaveLength(24);
    expect(new Set(rowIds(refreshed)).size).toBe(24);

    let reread = 0;
    const restored = makeController(
      controllerFetch({ tasks: () => { reread += 1; return response(pageOf(5, 20)); } }),
      { initialState: snapshot },
    );
    expect(rowIds(restored.state())).toHaveLength(24);
    expect(rowIds(await restored.load())).toHaveLength(24);
    expect(reread).toBe(1);
  });
});

describe("KIN-MOBILE-001 R3 list memory", () => {
  it("KIN-MOBILE-001 R3: claims supersede older mounts, snapshots isolate by origin, and view fields patch independently", () => {
    const memory = createListMemory({ query: "seed" });
    const first = memory.claim();
    const second = memory.claim();
    expect(memory.isCurrent(second)).toBe(true);
    expect(memory.isCurrent(first)).toBe(false);
    expect(memory.isCurrent(second - 1)).toBe(false);
    expect(memory.isCurrent(second + 1)).toBe(false);

    const pageA: ListViewState = { status: "ready", groups: groupsOf(), error: null };
    const pageB: ListViewState = { status: "empty", groups: [], error: null };
    expect(memory.readSnapshot("https://a.example")).toBeNull();
    memory.writeSnapshot("https://a.example", pageA);
    memory.writeSnapshot("https://b.example", pageB);
    expect(memory.readSnapshot("https://a.example")).toBe(pageA);
    expect(memory.readSnapshot("https://b.example")).toBe(pageB);
    expect(memory.readSnapshot("https://c.example")).toBeNull();

    expect(memory.read()).toEqual({ query: "seed", offset: 0, focusedRowId: "" });
    memory.write({ offset: 180 });
    memory.write({ query: "alpha" });
    memory.write({ focusedRowId: "task-2" });
    memory.write({});
    expect(memory.read()).toEqual({ query: "alpha", offset: 180, focusedRowId: "task-2" });
  });

  it("KIN-MOBILE-001 R3: restored ready/empty pages restore and fold, while failed state reloads", () => {
    const base = { origin: "https://kin.example.com", selfDeviceId: "dev-a", machines: MACHINES, t, formatTime, store: createMemoryFoldStore() };
    expect(createListController({ ...base, initialState: { status: "failed", groups: groupsOf(), error: "unreachable" } }).state()).toEqual({
      status: "loading", groups: [], error: null,
    });
    expect(createListController({ ...base, initialState: { status: "empty", groups: [], error: null } }).state().status).toBe("empty");

    const ready = createListController({ ...base, initialState: { status: "ready", groups: groupsOf(), error: null } });
    expect(pendingRows(ready.state())).toHaveLength(14);
    const folded = ready.toggleProject("dev-a", "/work/beta");
    expect(folded.groups.find((g) => g.id === "dev-a")?.projects.find((p) => p.key === "/work/beta")?.open).toBe(false);
  });
});

describe("KIN-MOBILE-001 R3 list model — project names", () => {
  const alphaRecord = { id: "p1", name: "[seed] Project Alpha", roots: ["/work/alpha"] };

  it("KIN-MOBILE-001 R3: project records group roots under heading and survive failed refreshes", async () => {
    const groups = buildListGroups(
      [task({ id: "pa1", cwd: "/work/alpha", created_at: 300 }), task({ id: "pa2", cwd: "/work/alpha2", created_at: 200 }), task({ id: "pb1", cwd: "/work/beta", created_at: 100 })],
      { selfDeviceId: "dev-a", t, formatTime, projects: [{ id: "p1", name: "[seed] Project Alpha", roots: ["/work/alpha", "/work/alpha2"] }] },
    );
    expect(groups[0]!.projects.map((p) => [p.label, p.key, p.rows.map((r) => r.id)])).toEqual([
      ["[seed] Project Alpha", "/work/alpha", ["pa1", "pa2"]],
      ["beta", "/work/beta", ["pb1"]],
    ]);

    const urls: string[] = [];
    let projectsFail = false;
    const c = makeController(
      controllerFetch({
        urls,
        tasks: () => response([pageTask("a1", 1000)]),
        projects: () => (projectsFail ? response({ error: "boom" }, 500) : response([alphaRecord])),
      }),
    );
    expect((await c.load()).groups[0]!.projects[0]!.label).toBe("[seed] Project Alpha");
    expect(urls.some((u) => u.endsWith(listProjectsPath))).toBe(true);

    projectsFail = true;
    const after = await c.load();
    expect(after.groups[0]!.projects[0]!.label).toBe("[seed] Project Alpha");
    expect(rowIds(after)).toEqual(["a1"]);

    const fresh = await makeController(
      controllerFetch({ tasks: () => response([pageTask("a1", 1000)]), projects: () => response({ error: "boom" }, 500) }),
    ).load();
    expect(fresh.groups[0]!.projects[0]!.label).toBe("alpha");
  });
});

describe("KIN-MOBILE-001 row time production wiring", () => {
  afterEach(() => { setLocale("zh"); });

  it("KIN-MOBILE-001 row time: with no injected formatter the row carries relative time", async () => {
    setLocale("zh");
    const at = Date.now() - 2 * 60_000;
    const controller = createListController({
      origin: ORIGIN,
      selfDeviceId: "dev-a",
      t: realT,
      fetchImpl: controllerFetch({ tasks: () => response([task({ id: "recent", cwd: "/work/alpha", created_at: at })]) }),
    });
    await controller.load();
    const row = controller.state().groups[0]!.projects[0]!.rows[0]!;
    expect(row.timeLabel).toBe(realT("time.minutesAgo", { count: 2 }));
    expect(row.timeLabel).toBe("2 分钟前");
    const screen = await render(
      createElement(ConversationList, {
        state: controller.state(), t: realT, query: "",
        onOpen: () => {}, onQueryChange: () => {}, onRefresh: () => {},
      }),
    );
    const meta = `kin · 2 分钟前 · ${realT("sessions.statusSucceeded")}`;
    expect(screen.getByText(meta)).toBeOnTheScreen();
    expect(screen.getByRole("button", { name: `recent · ${meta}` })).toBeOnTheScreen();
  });
});

describe("KIN-MOBILE-001 §2 list model — server search", () => {
  const searchController = (handlers: Parameters<typeof controllerFetch>[0], store?: ReturnType<typeof createMemoryFoldStore>) =>
    makeController(controllerFetch(handlers), { machines: MACHINES, ...(store ? { store } : {}) });

  it("KIN-MOBILE-001 §2: search queries server, leaves page untouched, and blank search clears without request", async () => {
    const urls: string[] = [];
    const controller = searchController({
      urls,
      tasks: () => response([pageTask("a1", 1000), pageTask("a2", 900)]),
      search: () => response([pageTask("z9", 50)]),
    });
    await controller.load();
    const view = await controller.search("sunrise");
    expect(urls.filter((u) => u.includes("&q="))).toEqual([`${ORIGIN}/api/tasks?page=1&limit=20&q=sunrise`]);
    expect(view).toMatchObject({ status: "ready", query: "sunrise", error: null });
    expect(groupRowIds(view.groups)).toEqual(["z9"]);
    expect(rowIds(controller.state())).toEqual(["a1", "a2"]);

    const sent = urls.length;
    const cleared = await controller.search("   ");
    expect(cleared).toEqual({ query: "", status: "idle", groups: [], error: null });
    expect(controller.searchState()).toBe(cleared);
    expect(urls).toHaveLength(sent);
  });

  it("KIN-MOBILE-001 §2: newest term wins; page refresh does not cancel in-flight search", async () => {
    const oldAnswer = deferred<Response>();
    const newAnswer = deferred<Response>();
    const c1 = searchController({
      tasks: () => response([]),
      search: (term) => (term === "old" ? oldAnswer.promise : newAnswer.promise),
    });
    const older = c1.search("old");
    const newer = c1.search("new");
    expect(c1.searchState().query).toBe("new");
    newAnswer.resolve(response([pageTask("n1", 900)]));
    await newer;
    oldAnswer.resolve(response([pageTask("o1", 100)]));
    const late = await older;
    expect(late).toBe(c1.searchState());
    expect(groupRowIds(late.groups)).toEqual(["n1"]);

    const searchAnswer = deferred<Response>();
    const c2 = searchController({ tasks: () => response([pageTask("a1", 1000)]), search: () => searchAnswer.promise });
    const pending = c2.search("sunrise");
    expect((await c2.load()).status).toBe("ready");
    searchAnswer.resolve(response([pageTask("z9", 50)]));
    const view = await pending;
    expect(view).toMatchObject({ query: "sunrise", status: "ready" });
    expect(groupRowIds(view.groups)).toEqual(["z9"]);
  });

  it("KIN-MOBILE-001 §2: failed search keeps prior search rows; empty search is ready", async () => {
    let answer: "ok" | "offline" | "failed" | "empty" = "ok";
    const controller = searchController({
      tasks: () => response([pageTask("a1", 1000)]),
      search: () =>
        answer === "ok" ? response([pageTask("m1", 500)])
          : answer === "offline" ? response({ error: "boom" }, 502)
            : answer === "failed" ? response({ error: "bad" }, 422) : response([]),
    });
    await controller.load();
    expect(groupRowIds((await controller.search("alpha")).groups)).toEqual(["m1"]);

    answer = "offline";
    const off = await controller.search("alpha");
    expect(off).toMatchObject({ status: "offline", error: "unreachable" });
    expect(groupRowIds(off.groups)).toEqual(["m1"]);

    answer = "failed";
    const fail = await controller.search("alpha");
    expect(fail).toMatchObject({ status: "failed", error: "rejected" });
    expect(groupRowIds(fail.groups)).toEqual(["m1"]);
    expect(rowIds(controller.state())).toEqual(["a1"]);

    answer = "empty";
    expect(await controller.search("nothing")).toEqual({ query: "nothing", status: "ready", groups: [], error: null });
  });

  it("KIN-MOBILE-001 §2: search opens matching projects without writing fold store", async () => {
    const store = createMemoryFoldStore({});
    const controller = searchController(
      {
        tasks: () => response([pageTask("a1", 1000), pageTask("b1", 700, "/work/beta")]),
        search: () => response([pageTask("b9", 600, "/work/beta")]),
      },
      store,
    );
    await controller.load();
    expect(controller.state().groups[0]!.projects.map((p) => [p.key, p.open])).toEqual([["/work/alpha", true], ["/work/beta", false]]);

    const view = await controller.search("beta");
    expect(view.groups.find((g) => g.id === "dev-a")?.projects.find((p) => p.key === "/work/beta")?.open).toBe(true);
    expect(groupRowIds(view.groups)).toEqual(["b9"]);
    expect(store.read()).toEqual({});

    controller.toggleProject("dev-a", "/work/alpha");
    expect(store.read()).toEqual({ [foldStateKey("dev-a", "/work/alpha")]: false });
  });
});
