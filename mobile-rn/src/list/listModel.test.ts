import { afterEach, describe, expect, it } from "@jest/globals";
import { createElement } from "react";
import { render } from "@testing-library/react-native";
import ConversationList from "../screens/ConversationList";
import type {
  Approval,
  Task,
  UserQuestion,
} from "../../../ui/src/api/contract";
import type { Machine } from "../../../ui/src/lib/devices";
import {
  pendingApprovalsPath,
  pendingQuestionsPath,
} from "../approvals/approvalsModel";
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

/**
 * KIN-MOBILE-001 R3 — the conversation list's headless model.
 *
 * The fixture is the signed three-level shape: three machines, two projects on
 * two of them, twelve-plus conversations. No real hostnames, ids or tokens.
 */

function task(
  partial: Partial<Task> & Pick<Task, "id" | "cwd" | "created_at">,
): Task {
  return {
    title: partial.title ?? partial.id,
    agent: "kin",
    prompt: "",
    status: "succeeded",
    tokens_in: 0,
    tokens_out: 0,
    event_epoch: 0,
    ...partial,
  };
}

const MACHINES: Machine[] = [
  { id: "dev-a", label: "Laptop", isSelf: true, online: true, roots: [], agents: [] },
  { id: "dev-b", label: "Studio", isSelf: false, online: true, roots: [], agents: [] },
  { id: "dev-c", label: "Tablet", isSelf: false, online: false, roots: [], agents: [] },
];

/** 14 conversations: alpha is the newest, so its project is the open one. */
function fixture(): Task[] {
  const tasks: Task[] = [];
  const push = (
    id: string,
    cwd: string,
    at: number,
    device: string,
  ): void => {
    tasks.push(
      task({
        id,
        cwd,
        created_at: at,
        started_at: at,
        finished_at: at,
        title: `${id} title`,
        executing_device_id: device,
      }),
    );
  };
  push("a1", "/work/alpha", 1000, "dev-a");
  push("a2", "/work/alpha", 900, "dev-a");
  push("a3", "/work/alpha", 800, "dev-a");
  push("b1", "/work/beta", 700, "dev-a");
  push("b2", "/work/beta", 600, "dev-a");
  push("g1", "/work/gamma", 500, "dev-b");
  push("g2", "/work/gamma", 450, "dev-b");
  push("g3", "/work/gamma", 400, "dev-b");
  push("g4", "/work/gamma", 350, "dev-b");
  push("d1", "/work/delta", 300, "dev-b");
  push("d2", "/work/delta", 250, "dev-b");
  push("e1", "/work/epsilon", 200, "dev-c");
  push("e2", "/work/epsilon", 150, "dev-c");
  push("e3", "/work/epsilon", 100, "dev-c");
  return tasks;
}

const t = (key: string): string => key;
const formatTime = (at: number): string => `t${at}`;

function groupsOf(tasks: Task[] = fixture()): DeviceGroup[] {
  return buildListGroups(tasks, {
    selfDeviceId: "dev-a",
    machines: MACHINES,
    t,
    formatTime,
    pendingByTask: new Map([["a1", 2]]),
  });
}

function response(value: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => value,
  } as unknown as Response;
}

describe("KIN-MOBILE-001 R3 list model — grouping", () => {
  it("KIN-MOBILE-001 R3: groups device → project → conversation", () => {
    const groups = groupsOf();
    expect(groups.map((group) => group.label)).toEqual([
      "Laptop",
      "Studio",
      "Tablet",
    ]);
    const laptop = groups[0]!;
    expect(laptop.isSelf).toBe(true);
    expect(laptop.projects.map((project) => project.label)).toEqual([
      "alpha",
      "beta",
    ]);
    expect(laptop.projects[0]!.rows.map((row) => row.id)).toEqual([
      "a1",
      "a2",
      "a3",
    ]);
    expect(laptop.count).toBe(5);
    expect(groups[1]!.projects.map((project) => project.label)).toEqual([
      "gamma",
      "delta",
    ]);
    expect(groups[2]!.online).toBe(false);
    expect(groups[2]!.projects[0]!.rows).toHaveLength(3);
  });

  it("KIN-MOBILE-001 R3: an unnamed device heads with the catalogue's own word", () => {
    // A device whose list has not loaded yet has neither a machine label nor
    // an id to fall back to. The heading must be a real catalogue word, not a
    // key path the reader would see as literal text.
    const groups = buildListGroups(
      [task({ id: "u1", cwd: "/work/alpha", created_at: 1 })],
      { selfDeviceId: "", t: realT, formatTime },
    );
    expect(groups).toHaveLength(1);
    expect(realT("nav.thisMachine")).not.toBe("nav.thisMachine");
    expect(groups[0]!.label).toBe(realT("nav.thisMachine"));
  });

  it("KIN-MOBILE-001 R3: carries title, relative time, status and pending count", () => {
    const row = groupsOf()[0]!.projects[0]!.rows[0]!;
    expect(row.title).toBe("a1 title");
    expect(row.timeLabel).toBe("t1000");
    expect(row.statusKey).toBe("sessions.statusSucceeded");
    expect(row.pending).toBe(2);
  });

  it("KIN-MOBILE-001 R3: opens only the newest conversation's project by default", () => {
    const groups = applyFolds(groupsOf(), createMemoryFoldStore());
    const open = groups.flatMap((group) =>
      group.projects
        .filter((project) => project.open)
        .map((project) => `${group.id}:${project.key}`),
    );
    expect(open).toEqual(["dev-a:/work/alpha"]);
    expect(defaultOpenKeys(groups)).toEqual(
      new Set([foldStateKey("dev-a", "/work/alpha")]),
    );
  });

  it("KIN-MOBILE-001 R3: a stored fold wins over the default", () => {
    const store = createMemoryFoldStore({
      [foldStateKey("dev-a", "/work/alpha")]: false,
      [foldStateKey("dev-a", "/work/beta")]: true,
    });
    const groups = applyFolds(groupsOf(), store);
    const laptop = groups[0]!;
    // The default opened alpha; a stored close beats it. Beta was folded by
    // default; a stored open beats that.
    expect(laptop.projects[0]!.open).toBe(false);
    expect(laptop.projects[1]!.open).toBe(true);
  });
});

describe("KIN-MOBILE-001 R3 list model — request state", () => {
  it("KIN-MOBILE-001 R3: a late answer from an older generation is ignored", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    let taskCalls = 0;
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      // The pending lists answer at once; the task page is what arrives late.
      fetchImpl: ((input: string) => {
        const url = String(input);
        if (!url.endsWith(listTasksPath())) {
          return Promise.resolve(response([]));
        }
        taskCalls += 1;
        return taskCalls === 1 ? first.promise : second.promise;
      }) as unknown as typeof fetch,
    });

    const older = controller.load();
    const newer = controller.load();
    second.resolve(
      response([
        task({
          id: "newer",
          cwd: "/work/alpha",
          created_at: 2000,
          executing_device_id: "dev-a",
        }),
      ]),
    );
    await newer;
    first.resolve(
      response([
        task({
          id: "older",
          cwd: "/work/alpha",
          created_at: 1000,
          executing_device_id: "dev-a",
        }),
      ]),
    );
    await older;

    const state = controller.state();
    expect(state.status).toBe("ready");
    const ids = state.groups.flatMap((group) =>
      group.projects.flatMap((project) => project.rows.map((row) => row.id)),
    );
    expect(ids).toEqual(["newer"]);
  });

  it("KIN-MOBILE-001 R3: a failed refresh keeps the rows and flags the error", async () => {
    let call = 0;
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl: (() => {
        call += 1;
        return call === 1
          ? Promise.resolve(response(fixture()))
          : Promise.reject(new TypeError("offline"));
      }) as unknown as typeof fetch,
    });

    await controller.load();
    const before = controller.state().groups;
    expect(controller.state().status).toBe("ready");

    const state = await controller.load();
    expect(state.groups).toBe(before);
    expect(state.groups.length).toBe(3);
    expect(state.status).toBe("offline");
    expect(state.error).toBe("unreachable");
  });

  it("R-rn-offline-cause: a device-offline refresh keeps the rows and reads offline, not failed", async () => {
    let call = 0;
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      networkProbe: async () => ({ isConnected: false }),
      fetchImpl: (() => {
        call += 1;
        return call === 1
          ? Promise.resolve(response(fixture()))
          : Promise.reject(new TypeError("Network request failed"));
      }) as unknown as typeof fetch,
    });

    await controller.load();
    const before = controller.state().groups;

    const state = await controller.load();
    // No network on the phone is not the node refusing: the cached rows stay
    // and the surface says 离线 rather than blaming the read.
    expect(state.groups).toBe(before);
    expect(state.status).toBe("offline");
    expect(state.error).toBe("offline");
  });

  it("KIN-MOBILE-001 R3: an empty page is the empty state, not a failure", async () => {
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl: (() => Promise.resolve(response([]))) as unknown as typeof fetch,
    });
    const state = await controller.load();
    expect(state.status).toBe("empty");
    expect(state.groups).toEqual([]);
    expect(state.error).toBeNull();
  });

  it("KIN-MOBILE-001 R3: an expired token fails with a reason and no silent retry", async () => {
    let taskCalls = 0;
    let calls = 0;
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl: ((input: string) => {
        calls += 1;
        if (String(input).endsWith(listTasksPath())) taskCalls += 1;
        return Promise.resolve(response(null, 401));
      }) as unknown as typeof fetch,
    });
    const state = await controller.load();
    expect(state.status).toBe("failed");
    expect(state.error).toBe("expired");
    // One read per endpoint (the page, the two pending lists and the project
    // records), and not a single retry of the dead token.
    expect(calls).toBe(4);
    expect(taskCalls).toBe(1);
  });

  it("KIN-MOBILE-001 R3: a wait that never answers is bounded", async () => {
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      timeoutMs: 10,
      fetchImpl: ((_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new TypeError("aborted")),
          );
        })) as unknown as typeof fetch,
    });
    expect(LIST_TIMEOUT_MS).toBeGreaterThan(0);
    const state = await controller.load();
    expect(state.status).toBe("failed");
    expect(state.error).toBe("unreachable");
  });

  it("KIN-MOBILE-001 R3: toggling a project persists in the injected store", async () => {
    const store = createMemoryFoldStore();
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      store,
      fetchImpl: (() => Promise.resolve(response(fixture()))) as unknown as typeof fetch,
    });
    await controller.load();
    expect(store.read()[foldStateKey("dev-a", "/work/alpha")]).toBeUndefined();

    const state = controller.toggleProject("dev-a", "/work/alpha");
    expect(state.groups[0]!.projects[0]!.open).toBe(false);
    expect(store.read()[foldStateKey("dev-a", "/work/alpha")]).toBe(false);

    const again = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      store,
      fetchImpl: (() => Promise.resolve(response(fixture()))) as unknown as typeof fetch,
    });
    await again.load();
    expect(again.state().groups[0]!.projects[0]!.open).toBe(false);
  });
});

function serverApproval(taskId: string, id = `approval-${taskId}`): Approval {
  return { id, task_id: taskId } as unknown as Approval;
}

function serverQuestion(taskId: string, id = `question-${taskId}`): UserQuestion {
  return { id, task_id: taskId } as unknown as UserQuestion;
}

/**
 * One fake node for the controller's four parallel reads, routed by path.
 * Handlers receive their own call number, so a test can make the second
 * pending read fail while the first stays good.
 *
 * A server search is its own route: the page's exact URL keeps matching
 * `listTasksPath()` byte for byte, and only a URL carrying `&q=` reaches
 * `search`, which is told the decoded term. `urls` records every request.
 */
function controllerFetch(handlers: {
  tasks: (call: number) => Response | Promise<Response>;
  search?: (term: string, call: number) => Response | Promise<Response>;
  approvals?: (call: number) => Response | Promise<Response>;
  questions?: (call: number) => Response | Promise<Response>;
  projects?: (call: number) => Response | Promise<Response>;
  urls?: string[];
}): typeof fetch {
  let taskCalls = 0;
  let searchCalls = 0;
  let approvalCalls = 0;
  let questionCalls = 0;
  let projectCalls = 0;
  return ((input: string) => {
    const url = String(input);
    handlers.urls?.push(url);
    if (url.includes("/api/tasks?") && url.includes("&q=")) {
      if (!handlers.search) throw new Error(`unexpected search: ${url}`);
      searchCalls += 1;
      const term = decodeURIComponent(url.slice(url.indexOf("&q=") + 3));
      return Promise.resolve(handlers.search(term, searchCalls));
    }
    if (url.endsWith(listTasksPath())) {
      taskCalls += 1;
      return Promise.resolve(handlers.tasks(taskCalls));
    }
    if (url.endsWith(pendingApprovalsPath)) {
      approvalCalls += 1;
      const answer = handlers.approvals ?? (() => response([]));
      return Promise.resolve(answer(approvalCalls));
    }
    if (url.endsWith(pendingQuestionsPath)) {
      questionCalls += 1;
      const answer = handlers.questions ?? (() => response([]));
      return Promise.resolve(answer(questionCalls));
    }
    if (url.endsWith(listProjectsPath)) {
      projectCalls += 1;
      const answer = handlers.projects ?? (() => response([]));
      return Promise.resolve(answer(projectCalls));
    }
    throw new Error(`unexpected request: ${url}`);
  }) as unknown as typeof fetch;
}

/** One group list's row ids, in draw order. */
function groupRowIds(groups: readonly DeviceGroup[]): string[] {
  return groups.flatMap((group) =>
    group.projects.flatMap((project) => project.rows.map((row) => row.id)),
  );
}

/** The loaded page's row ids, in draw order. */
function rowIds(state: ListViewState): string[] {
  return groupRowIds(state.groups);
}

/** The loaded page as `[taskId, pending]`, in draw order. */
function pendingRows(state: ListViewState): [string, number][] {
  return state.groups.flatMap((group) =>
    group.projects.flatMap((project) =>
      project.rows.map((row) => [row.id, row.pending] as [string, number]),
    ),
  );
}

function pageTask(id: string, at: number, device = "dev-a"): Task {
  return task({
    id,
    cwd: "/work/alpha",
    created_at: at,
    executing_device_id: device,
  });
}

describe("KIN-MOBILE-001 R5 list model — server pending counts", () => {
  it("KIN-MOBILE-001 R5: the controller counts the server's pending approvals and questions per row", async () => {
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl: controllerFetch({
        tasks: () => response([pageTask("a1", 1000), pageTask("a2", 900)]),
        approvals: () =>
          response([
            serverApproval("a1", "ap-1"),
            serverApproval("a1", "ap-2"),
          ]),
        questions: () =>
          response([
            serverQuestion("a1", "q-1"),
            serverQuestion("a2", "q-2"),
          ]),
      }),
    });

    const state = await controller.load();

    expect(state.status).toBe("ready");
    expect(pendingRows(state)).toEqual([
      ["a1", 3],
      ["a2", 1],
    ]);
  });

  it("KIN-MOBILE-001 R5: a failed pending read keeps the last counts and does not fail the list", async () => {
    let approvalsFail = false;
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl: controllerFetch({
        tasks: () => response([pageTask("a1", 1000)]),
        approvals: () =>
          approvalsFail
            ? response({ error: "boom" }, 500)
            : response([serverApproval("a1")]),
        questions: () => response([]),
      }),
    });

    await controller.load();
    expect(pendingRows(controller.state())).toEqual([["a1", 1]]);

    // The tasks read still works; only one of the two pending lists is down.
    // The rows and their counts stay exactly as they were, and the list is not
    // blamed for a read the reader never asked to be authoritative.
    approvalsFail = true;
    const state = await controller.load();

    expect(state.status).toBe("ready");
    expect(state.error).toBeNull();
    expect(pendingRows(state)).toEqual([["a1", 1]]);
  });

  it("KIN-MOBILE-001 R5: a pending count for a task outside the page adds no row", async () => {
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl: controllerFetch({
        tasks: () => response([pageTask("a1", 1000)]),
        approvals: () =>
          response([serverApproval("a1"), serverApproval("ghost")]),
        questions: () => response([serverQuestion("ghost", "q-ghost")]),
      }),
    });

    const state = await controller.load();

    expect(pendingRows(state)).toEqual([["a1", 1]]);
    expect(state.groups.flatMap((group) =>
      group.projects.flatMap((project) => project.rows),
    )).toHaveLength(1);
  });

  it("KIN-MOBILE-001 R5: a late older page's counts are dropped with its tasks answer", async () => {
    const olderPage = deferred<Response>();
    const newerPage = deferred<Response>();
    let taskCalls = 0;
    let approvalCalls = 0;
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      // The first tasks and approvals reads belong to the older load; the
      // second pair describes the page the reader is looking at now.
      fetchImpl: ((input: string) => {
        const url = String(input);
        if (url.endsWith(listTasksPath())) {
          taskCalls += 1;
          return taskCalls === 1 ? olderPage.promise : newerPage.promise;
        }
        if (url.endsWith(pendingApprovalsPath)) {
          approvalCalls += 1;
          return Promise.resolve(
            response(
              approvalCalls === 1
                ? [serverApproval("older", "ap-1"), serverApproval("older", "ap-2")]
                : [serverApproval("newer")],
            ),
          );
        }
        return Promise.resolve(response([]));
      }) as unknown as typeof fetch,
    });

    const older = controller.load();
    const newer = controller.load();
    newerPage.resolve(response([pageTask("newer", 2000)]));
    await newer;
    expect(pendingRows(controller.state())).toEqual([["newer", 1]]);

    // The older page's counts arrive with its tasks, long after the newer
    // answer landed. Both are dropped whole: no older row, and no older count
    // leaking onto the newer row either.
    olderPage.resolve(response([pageTask("older", 1000)]));
    await older;

    expect(pendingRows(controller.state())).toEqual([["newer", 1]]);
  });
});

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * KIN-MOBILE-001 R3 — older pages (`before` paging).
 *
 * The node pages by task id: `GET /api/tasks?page=1&limit=20&before=<oldest
 * loaded id>`. The web list has scrolled this way since the list shipped
 * (`ui/src/components/sessions/SessionList.tsx` `loadOlder()`); these cases
 * pin the phone's cursor rule, its stop rule and the two answers it must
 * refuse (a duplicate request and a page a refresh has superseded).
 */
describe("KIN-MOBILE-001 R3 list model — older pages", () => {
  /**
   * rNN..rMM. Task ids are ULIDs, so a higher number is a newer row: the
   * server's `id DESC` page runs newest to oldest, and the smallest id on it
   * is the `before` cursor.
   */
  function pageOf(from: number, count: number): Task[] {
    return Array.from({ length: count }, (_, i) => {
      const n = from + i;
      return pageTask(`r${String(n).padStart(2, "0")}`, 20_000 + n);
    });
  }

  /** One page's ids in draw order: newest first. */
  function newestFirst(page: Task[]): string[] {
    return page.map((item) => item.id).reverse();
  }

  /** One fake node: `/api/tasks` answers through `answer`, the rest is empty. */
  function pagedFetch(
    urls: string[],
    answer: (taskCall: number) => Response | Promise<Response>,
  ): typeof fetch {
    let taskCalls = 0;
    return ((input: string) => {
      const url = String(input);
      urls.push(url);
      if (!url.includes("/api/tasks")) return Promise.resolve(response([]));
      taskCalls += 1;
      return Promise.resolve(answer(taskCalls));
    }) as unknown as typeof fetch;
  }

  function controllerWith(fetchImpl: typeof fetch) {
    return createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl,
    });
  }

  it("KIN-MOBILE-001 R3: reaching the end loads the page before the oldest row and appends it", async () => {
    const urls: string[] = [];
    const controller = controllerWith(
      pagedFetch(urls, (call) =>
        call === 1
          ? response(pageOf(5, 20))
          : // The page repeats r20 on purpose: the cursor row must never double.
            response([pageTask("r05", 20_005), ...pageOf(3, 2)]),
      ),
    );

    const loaded = await controller.load();
    expect(loaded.hasMore).toBe(true);
    expect(rowIds(loaded)).toHaveLength(20);

    const state = await controller.loadOlder();

    const taskUrls = urls.filter((url) => url.includes("/api/tasks"));
    expect(taskUrls).toHaveLength(2);
    expect(taskUrls[1]).toBe(
      "http://kin.example.com/api/tasks?page=1&limit=20&before=r05",
    );
    expect(rowIds(state)).toEqual([
      ...newestFirst(pageOf(5, 20)),
      "r04",
      "r03",
    ]);
    expect(new Set(rowIds(state)).size).toBe(rowIds(state).length);
    // The older page held three rows, short of a full page: the list ends.
    expect(state.hasMore).toBe(false);
  });

  it("KIN-MOBILE-001 R3: a short older page ends the list", async () => {
    let calls = 0;
    const controller = controllerWith(
      pagedFetch([], () => {
        calls += 1;
        return response(calls === 1 ? pageOf(5, 20) : pageOf(1, 4));
      }),
    );
    const first = await controller.load();
    expect(first.hasMore).toBe(true);

    const ended = await controller.loadOlder();
    expect(ended.hasMore).toBe(false);
    expect(rowIds(ended)).toHaveLength(24);

    // A further end reach must not send a request, let alone read the same
    // cursor again.
    const again = await controller.loadOlder();
    expect(again).toBe(ended);
    expect(calls).toBe(2);
  });

  it("KIN-MOBILE-001 R3: a second end reach while the older page is in flight does not fetch twice", async () => {
    const older = deferred<Response>();
    let calls = 0;
    const controller = controllerWith(
      pagedFetch([], () => {
        calls += 1;
        return calls === 1 ? response(pageOf(5, 20)) : older.promise;
      }),
    );
    await controller.load();

    const first = controller.loadOlder();
    const second = controller.loadOlder();
    expect(controller.state().loadingOlder).toBe(true);

    older.resolve(response(pageOf(1, 1)));
    await Promise.all([first, second]);

    expect(calls).toBe(2);
    expect(controller.state().loadingOlder).toBe(false);
    expect(rowIds(controller.state())).toHaveLength(21);
  });

  it("KIN-MOBILE-001 R3: a failed older page keeps the rows and can be retried", async () => {
    const urls: string[] = [];
    let fail = true;
    const controller = controllerWith(
      pagedFetch(urls, (call) => {
        if (call === 1) return response(pageOf(5, 20));
        return fail
          ? response({ error: "boom" }, 500)
          : response(pageOf(1, 2));
      }),
    );
    await controller.load();

    const failed = await controller.loadOlder();
    expect(rowIds(failed)).toHaveLength(20);
    expect(failed.hasMore).toBe(true);
    expect(failed.olderError).toBe("unreachable");
    // The page itself is still the good one; the failure belongs to the
    // footer, not to the list's own status.
    expect(failed.error).toBeNull();
    expect(failed.status).toBe("ready");

    fail = false;
    const retried = await controller.loadOlder();
    expect(rowIds(retried)).toHaveLength(22);
    expect(retried.olderError).toBeNull();

    const olderUrls = urls.filter((url) => url.includes("before="));
    expect(olderUrls).toHaveLength(2);
    expect(olderUrls[0]).toBe(olderUrls[1]);
  });

  it("KIN-MOBILE-001 R3: an older page answered after a refresh is dropped", async () => {
    const older = deferred<Response>();
    let calls = 0;
    const controller = controllerWith(
      pagedFetch([], () => {
        calls += 1;
        if (calls === 1) return response(pageOf(5, 20));
        if (calls === 2) return older.promise;
        // The refresh's first page: one new row, then the old newest 19.
        return response([pageTask("r25", 20_025), ...pageOf(6, 19)]);
      }),
    );
    await controller.load();

    const pendingOlder = controller.loadOlder();
    const refreshed = await controller.load();
    // The refresh superseded the older page; its spinner must not survive it.
    expect(refreshed.loadingOlder).toBe(false);

    older.resolve(response(pageOf(1, 3)));
    await pendingOlder;

    const state = controller.state();
    expect(rowIds(state)).not.toContain("r01");
    // The refresh merged into the page it replaced instead of truncating it.
    expect(rowIds(state)).toHaveLength(21);
  });

  it("KIN-MOBILE-001 R3: no older page is requested while a query is active", async () => {
    let calls = 0;
    const controller = controllerWith(
      pagedFetch([], () => {
        calls += 1;
        return response(calls === 1 ? pageOf(5, 20) : pageOf(1, 1));
      }),
    );
    await controller.load();
    const before = controller.state();

    const searched = await controller.loadOlder("seed");
    expect(searched).toBe(before);
    expect(calls).toBe(1);

    // A blank query is not a search: it may page.
    const blank = await controller.loadOlder("   ");
    expect(rowIds(blank)).toHaveLength(21);
    expect(calls).toBe(2);
  });

  it("KIN-MOBILE-001 R3: a refresh keeps the rows loaded past the first page", async () => {
    let calls = 0;
    const controller = controllerWith(
      pagedFetch([], () => {
        calls += 1;
        if (calls === 1) return response(pageOf(5, 20));
        if (calls === 2) return response(pageOf(1, 4));
        return response(pageOf(5, 20));
      }),
    );
    await controller.load();
    expect(rowIds(await controller.loadOlder())).toHaveLength(24);

    const refreshed = await controller.load();
    expect(rowIds(refreshed)).toHaveLength(24);
    expect(new Set(rowIds(refreshed)).size).toBe(24);
  });

  it("KIN-MOBILE-001 R3: a restored page with older rows keeps them when the first page is re-read", async () => {
    let calls = 0;
    const source = controllerWith(
      pagedFetch([], () => {
        calls += 1;
        return response(calls === 1 ? pageOf(5, 20) : pageOf(1, 4));
      }),
    );
    await source.load();
    const snapshot = await source.loadOlder();
    // The snapshot carries the raw rows, so the restore has something to
    // merge the re-read first page into.
    expect(snapshot.tasks).toHaveLength(24);

    let reread = 0;
    const restored = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      initialState: snapshot,
      fetchImpl: pagedFetch([], () => {
        reread += 1;
        return response(pageOf(5, 20));
      }),
    });
    expect(rowIds(restored.state())).toHaveLength(24);

    const refreshed = await restored.load();
    expect(rowIds(refreshed)).toHaveLength(24);
    expect(reread).toBe(1);
  });
});

describe("KIN-MOBILE-001 R3 list memory", () => {
  it("KIN-MOBILE-001 R3: a claim supersedes the earlier one and only the newest mount is current", () => {
    const memory = createListMemory();
    const first = memory.claim();
    expect(memory.isCurrent(first)).toBe(true);

    // A remount claims the same memory while the old one is still alive.
    const second = memory.claim();
    expect(second).not.toBe(first);
    expect(memory.isCurrent(second)).toBe(true);
    expect(memory.isCurrent(first)).toBe(false);
    // An older generation never becomes current again.
    expect(memory.isCurrent(second - 1)).toBe(false);
    expect(memory.isCurrent(second + 1)).toBe(false);
  });

  it("KIN-MOBILE-001 R3: stored pages are keyed by origin, so another node's rows never restore", () => {
    const memory = createListMemory();
    const pageA: ListViewState = {
      status: "ready",
      groups: groupsOf(),
      error: null,
    };
    const pageB: ListViewState = { status: "empty", groups: [], error: null };

    expect(memory.readSnapshot("https://a.example")).toBeNull();
    memory.writeSnapshot("https://a.example", pageA);
    memory.writeSnapshot("https://b.example", pageB);

    expect(memory.readSnapshot("https://a.example")).toBe(pageA);
    expect(memory.readSnapshot("https://b.example")).toBe(pageB);
    // A re-pairing to a third node restores nothing.
    expect(memory.readSnapshot("https://c.example")).toBeNull();
  });

  it("KIN-MOBILE-001 R3: the query, the offset and the focused row survive the route and patch independently", () => {
    const memory = createListMemory({ query: "seed" });
    expect(memory.read()).toEqual({
      query: "seed",
      offset: 0,
      focusedRowId: "",
    });

    memory.write({ offset: 180 });
    memory.write({ query: "alpha" });
    memory.write({ focusedRowId: "task-2" });
    expect(memory.read()).toEqual({
      query: "alpha",
      offset: 180,
      focusedRowId: "task-2",
    });

    // A patch that names one field leaves the others alone.
    memory.write({});
    expect(memory.read()).toEqual({
      query: "alpha",
      offset: 180,
      focusedRowId: "task-2",
    });
  });

  it("KIN-MOBILE-001 R3: a controller handed a restored page keeps its rows when a project folds", () => {
    const restored: ListViewState = {
      status: "ready",
      groups: groupsOf(),
      error: null,
    };
    const controller = createListController({
      origin: "https://kin.example.com",
      selfDeviceId: "dev-a",
      machines: MACHINES,
      t,
      formatTime,
      store: createMemoryFoldStore(),
      initialState: restored,
    });
    expect(pendingRows(controller.state())).toHaveLength(14);

    const folded = controller.toggleProject("dev-a", "/work/beta");
    // The page behind the fold is the restored one, not a fresh loading
    // state: every row is still there and only the fold moved.
    expect(folded.status).toBe("ready");
    expect(pendingRows(folded)).toHaveLength(14);
    const beta = folded.groups
      .find((group) => group.id === "dev-a")
      ?.projects.find((project) => project.key === "/work/beta");
    expect(beta?.open).toBe(false);
  });

  it("KIN-MOBILE-001 R3: a stored failure is not a page and the mount reads again", () => {
    const options = {
      origin: "https://kin.example.com",
      selfDeviceId: "dev-a",
      machines: MACHINES,
      t,
      formatTime,
      store: createMemoryFoldStore(),
    };
    // A failure is a network fact about the moment. Restoring it would trap
    // the mount on an error it never retries, so the controller starts on
    // loading and the mount reads.
    const failed = createListController({
      ...options,
      initialState: {
        status: "failed",
        groups: groupsOf(),
        error: "unreachable",
      },
    });
    expect(failed.state()).toEqual({
      status: "loading",
      groups: [],
      error: null,
    });

    // Ready and empty pages are pages, so both restore.
    const ready = createListController({
      ...options,
      initialState: {
        status: "ready",
        groups: groupsOf(),
        error: null,
      },
    });
    expect(ready.state().status).toBe("ready");
    expect(pendingRows(ready.state())).toHaveLength(14);

    const empty = createListController({
      ...options,
      initialState: { status: "empty", groups: [], error: null },
    });
    expect(empty.state().status).toBe("empty");
  });
});

/**
 * KIN-MOBILE-001 R3 — the heading's name comes from the project record.
 *
 * `/api/projects` is the authority for a project's identity and name; a cwd is
 * only one of its addresses. The web list already adapts those records in
 * `ui/src/components/sessions/SessionList.tsx:670-692`; the phone reads the
 * same endpoint through the same shared bucketing rule.
 */
describe("KIN-MOBILE-001 R3 list model — project names", () => {
  const alphaRecord = {
    id: "p1",
    name: "[seed] Project Alpha",
    roots: ["/work/alpha"],
  };

  it("KIN-MOBILE-001 R3: a project record names the heading and all its roots file under it", () => {
    const tasks = [
      task({ id: "pa1", cwd: "/work/alpha", created_at: 300 }),
      task({ id: "pa2", cwd: "/work/alpha2", created_at: 200 }),
      task({ id: "pb1", cwd: "/work/beta", created_at: 100 }),
    ];
    const groups = buildListGroups(tasks, {
      selfDeviceId: "dev-a",
      t,
      formatTime,
      projects: [
        {
          id: "p1",
          name: "[seed] Project Alpha",
          roots: ["/work/alpha", "/work/alpha2"],
        },
      ],
    });

    expect(groups).toHaveLength(1);
    const projects = groups[0]!.projects;
    expect(projects.map((project) => project.label)).toEqual([
      "[seed] Project Alpha",
      "beta",
    ]);
    // The heading keeps the record's first root as its key, so folds, search
    // and the stored order keep answering to the same bucket; both roots' rows
    // file under it.
    expect(projects[0]!.key).toBe("/work/alpha");
    expect(projects[0]!.rows.map((row) => row.id)).toEqual(["pa1", "pa2"]);
    // A folder no record claims keeps its own heading and the folder's name.
    expect(projects[1]!.key).toBe("/work/beta");
    expect(projects[1]!.rows.map((row) => row.id)).toEqual(["pb1"]);
  });

  it("KIN-MOBILE-001 R3: the list controller reads /api/projects and names the heading", async () => {
    const urls: string[] = [];
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl: ((input: string) => {
        const url = String(input);
        urls.push(url);
        if (url.endsWith(listProjectsPath)) {
          return Promise.resolve(response([alphaRecord]));
        }
        if (url.endsWith(listTasksPath())) {
          return Promise.resolve(response([pageTask("a1", 1000)]));
        }
        return Promise.resolve(response([]));
      }) as unknown as typeof fetch,
    });

    const state = await controller.load();

    expect(state.groups[0]!.projects[0]!.label).toBe("[seed] Project Alpha");
    expect(urls.some((url) => url.endsWith(listProjectsPath))).toBe(true);
  });

  it("KIN-MOBILE-001 R3: a failed projects read keeps the rows and the last names", async () => {
    let projectsFail = false;
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl: controllerFetch({
        tasks: () => response([pageTask("a1", 1000)]),
        projects: () =>
          projectsFail
            ? response({ error: "boom" }, 500)
            : response([alphaRecord]),
      }),
    });

    await controller.load();
    expect(controller.state().groups[0]!.projects[0]!.label).toBe(
      "[seed] Project Alpha",
    );

    // The task page keeps answering; only the names' read is down. The list
    // keeps its rows and the names it already learned — a failed name read is
    // not a failed page.
    projectsFail = true;
    const state = await controller.load();
    expect(state.status).toBe("ready");
    expect(state.groups[0]!.projects[0]!.label).toBe("[seed] Project Alpha");
    expect(state.groups[0]!.projects[0]!.rows.map((row) => row.id)).toEqual([
      "a1",
    ]);

    // A controller that never read the records is not failed either: with no
    // record, the folder's own name is the honest heading.
    const fresh = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t,
      formatTime,
      fetchImpl: controllerFetch({
        tasks: () => response([pageTask("a1", 1000)]),
        projects: () => response({ error: "boom" }, 500),
      }),
    });
    const first = await fresh.load();
    expect(first.status).toBe("ready");
    expect(first.groups[0]!.projects[0]!.label).toBe("alpha");
  });
});

describe("KIN-MOBILE-001 row time production wiring", () => {
  afterEach(() => setLocale("zh"));

  it("KIN-MOBILE-001 row time: with no injected formatter the row still carries a relative time", async () => {
    setLocale("zh");
    const at = Date.now() - 2 * 60_000;
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      t: realT,
      fetchImpl: ((input: string) =>
        Promise.resolve(
          response(
            String(input).endsWith(listTasksPath())
              ? [task({ id: "recent", cwd: "/work/alpha", created_at: at })]
              : [],
          ),
        )) as unknown as typeof fetch,
    });

    await controller.load();

    const row = controller.state().groups[0]!.projects[0]!.rows[0]!;
    expect(row.timeLabel).toBe(realT("time.minutesAgo", { count: 2 }));
    expect(row.timeLabel).toBe("2 分钟前");
    const screen = await render(
      createElement(ConversationList, {
        state: controller.state(),
        t: realT,
        query: "",
        onOpen: () => {},
        onQueryChange: () => {},
        onRefresh: () => {},
      }),
    );
    const meta = `kin · 2 分钟前 · ${realT("sessions.statusSucceeded")}`;
    expect(screen.getByText(meta)).toBeOnTheScreen();
    expect(
      screen.getByRole("button", { name: `recent · ${meta}` }),
    ).toBeOnTheScreen();
  });
});

/**
 * KIN-MOBILE-001 §2 — the list search asks the node, not only the loaded page.
 *
 * The signed cell reads 「展开项目、滚动、搜索、点一条对话」 with
 * 「…搜索词保留」. `filterGroups` narrows only the ~20 rows the first page
 * holds, so a conversation older than the page is invisible to it. The node
 * already answers `GET /api/tasks?q=` (`internal/api/api.go`,
 * `internal/store/store.go`): title / prompt / cwd / agent / id, case
 * insensitive, LIKE-escaped, term capped at 200 characters. These cases pin
 * the model half — the transport path and the controller's second flow. The
 * screen wiring is R-rn-list-search-server-b.
 */
describe("KIN-MOBILE-001 §2 list model — server search", () => {
  /** A controller over the fixture machines, wired to the recording fake node. */
  function searchController(
    handlers: Parameters<typeof controllerFetch>[0],
  ) {
    return createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      machines: MACHINES,
      t,
      formatTime,
      fetchImpl: controllerFetch(handlers),
    });
  }

  it("KIN-MOBILE-001 §2: a search asks the server for the term and draws a match outside the loaded page", async () => {
    const urls: string[] = [];
    const controller = searchController({
      urls,
      tasks: () => response([pageTask("a1", 1000), pageTask("a2", 900)]),
      // z9 is yesterday's conversation: it is not on the loaded page, so only
      // a server read can draw it.
      search: () => response([pageTask("z9", 50)]),
    });
    await controller.load();

    const view = await controller.search("sunrise");

    expect(
      urls.filter((url) => url.includes("/api/tasks?") && url.includes("&q=")),
    ).toEqual([
      "http://kin.example.com/api/tasks?page=1&limit=20&q=sunrise",
    ]);
    expect(view.status).toBe("ready");
    expect(view.query).toBe("sunrise");
    expect(view.error).toBeNull();
    expect(groupRowIds(view.groups)).toEqual(["z9"]);
    // The page the reader was reading never moved.
    expect(rowIds(controller.state())).toEqual(["a1", "a2"]);
    expect(controller.state().status).toBe("ready");
  });

  it("KIN-MOBILE-001 §2: a blank search clears the view and sends no request", async () => {
    const urls: string[] = [];
    const controller = searchController({
      urls,
      tasks: () => response([pageTask("a1", 1000)]),
      search: () => response([pageTask("z9", 50)]),
    });
    await controller.load();
    await controller.search("sunrise");
    const sent = urls.length;

    const view = await controller.search("   ");

    expect(view).toEqual({ query: "", status: "idle", groups: [], error: null });
    expect(controller.searchState()).toBe(view);
    expect(urls).toHaveLength(sent);
  });

  it("KIN-MOBILE-001 §2: the newest term wins and a late answer for the old term is dropped", async () => {
    const oldAnswer = deferred<Response>();
    const newAnswer = deferred<Response>();
    const controller = searchController({
      tasks: () => response([]),
      search: (term) => (term === "old" ? oldAnswer.promise : newAnswer.promise),
    });

    const older = controller.search("old");
    const newer = controller.search("new");
    // The view answers the term the reader is on now, not the one still out.
    expect(controller.searchState().query).toBe("new");

    newAnswer.resolve(response([pageTask("n1", 900)]));
    await newer;
    // The old term answers last. Its rows belong to a question the reader has
    // already replaced, so the answer is dropped whole (AGENTS.md rule 11).
    oldAnswer.resolve(response([pageTask("o1", 100)]));
    const late = await older;

    expect(late).toBe(controller.searchState());
    expect(late.query).toBe("new");
    expect(late.status).toBe("ready");
    expect(groupRowIds(late.groups)).toEqual(["n1"]);
  });

  it("KIN-MOBILE-001 §2: a failed search keeps the rows it already had and never fails the page", async () => {
    let answer: "ok" | "offline" | "failed" = "ok";
    const controller = searchController({
      tasks: () => response([pageTask("a1", 1000)]),
      search: () => {
        if (answer === "ok") return response([pageTask("m1", 500)]);
        // A 5xx is the node unreachable; a 4xx is a refusal.
        if (answer === "offline") return response({ error: "boom" }, 502);
        return response({ error: "bad request" }, 422);
      },
    });
    await controller.load();
    const ready = await controller.search("alpha");
    expect(groupRowIds(ready.groups)).toEqual(["m1"]);

    answer = "offline";
    const offline = await controller.search("alpha");
    expect(offline.status).toBe("offline");
    expect(offline.error).toBe("unreachable");
    // A retry of the same term keeps the rows that term already produced.
    expect(groupRowIds(offline.groups)).toEqual(["m1"]);

    answer = "failed";
    const failed = await controller.search("alpha");
    expect(failed.status).toBe("failed");
    expect(failed.error).toBe("rejected");
    expect(groupRowIds(failed.groups)).toEqual(["m1"]);

    // None of it touched the page: the list is still the good page it was.
    const page = controller.state();
    expect(page.status).toBe("ready");
    expect(page.error).toBeNull();
    expect(rowIds(page)).toEqual(["a1"]);
  });

  it("KIN-MOBILE-001 §2: a page refresh does not cancel a search in flight", async () => {
    const searchAnswer = deferred<Response>();
    const controller = searchController({
      tasks: () => response([pageTask("a1", 1000)]),
      search: () => searchAnswer.promise,
    });

    const pending = controller.search("sunrise");
    // A full page read completes while the search is still out; the two are
    // separate flows, so neither supersedes the other's answer.
    const page = await controller.load();
    expect(page.status).toBe("ready");

    searchAnswer.resolve(response([pageTask("z9", 50)]));
    const view = await pending;

    expect(view.query).toBe("sunrise");
    expect(view.status).toBe("ready");
    expect(groupRowIds(view.groups)).toEqual(["z9"]);
    expect(rowIds(controller.state())).toEqual(["a1"]);
  });

  it("KIN-MOBILE-001 §2: a search opens the projects its matches live in and writes no fold", async () => {
    const store = createMemoryFoldStore({});
    const controller = createListController({
      origin: "http://kin.example.com",
      selfDeviceId: "dev-a",
      machines: MACHINES,
      t,
      formatTime,
      store,
      fetchImpl: controllerFetch({
        tasks: () =>
          response([
            pageTask("a1", 1000),
            task({
              id: "b1",
              cwd: "/work/beta",
              created_at: 700,
              executing_device_id: "dev-a",
            }),
          ]),
        search: () =>
          response([
            task({
              id: "b9",
              cwd: "/work/beta",
              created_at: 600,
              executing_device_id: "dev-a",
            }),
          ]),
      }),
    });
    await controller.load();
    // The default opens only the newest project, alpha. Beta is folded, so a
    // search that did not open its matches would hide its own row.
    expect(
      controller.state().groups[0]!.projects.map((project) => [
        project.key,
        project.open,
      ]),
    ).toEqual([
      ["/work/alpha", true],
      ["/work/beta", false],
    ]);

    const view = await controller.search("beta");

    const beta = view.groups
      .find((group) => group.id === "dev-a")
      ?.projects.find((project) => project.key === "/work/beta");
    expect(beta?.open).toBe(true);
    expect(groupRowIds(view.groups)).toEqual(["b9"]);
    // A search never writes the reader's folds: clearing the term hands them
    // back exactly as they were.
    expect(store.read()).toEqual({});

    // The fold the reader flips afterwards is still the page's own.
    const toggled = controller.toggleProject("dev-a", "/work/alpha");
    expect(toggled.groups[0]!.projects[0]!.open).toBe(false);
    expect(store.read()).toEqual({
      [foldStateKey("dev-a", "/work/alpha")]: false,
    });
  });

  it("KIN-MOBILE-001 §2: an empty answer is ready with no groups, not the empty list", async () => {
    const controller = searchController({
      tasks: () => response([pageTask("a1", 1000)]),
      search: () => response([]),
    });
    await controller.load();

    const view = await controller.search("nothing");

    // "No matches" is a ready answer with nothing in it; an empty device
    // heading would be a list that says the machines have no conversations.
    expect(view).toEqual({
      query: "nothing",
      status: "ready",
      groups: [],
      error: null,
    });
    expect(controller.state().status).toBe("ready");
    expect(rowIds(controller.state())).toEqual(["a1"]);
  });
});
