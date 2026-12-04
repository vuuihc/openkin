import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { SectionList, StyleSheet } from "react-native";
import type { Task } from "../../../ui/src/api/contract";
import type { Machine } from "../../../ui/src/lib/devices";
import { focusNode } from "../a11y/focus";
import { listTasksPath } from "../api/transport";
import { pendingApprovalsPath, pendingQuestionsPath } from "../approvals/approvalsModel";
import type { Session } from "../auth/tokenStore";
import { t } from "../i18n";
import { MAX_RESUME_ATTEMPTS, RESUME_THRESHOLD_MS, RETRY_CAP_MS, type AppStateLike, type AppStateStatus } from "../lifecycle/resume";
import { createListMemory, createMemoryFoldStore, type ConversationRow, type DeviceGroup, type ListMemory, type ListViewState } from "../list/listModel";
import { palette } from "../theme/tokens";
import ConversationList, { FOCUS_RING } from "./ConversationList";
import ListScreen from "./ListScreen";

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));
const focusMock = jest.mocked(focusNode);

const ORIGIN = "https://kin.example.com";
const TOKEN = "test-token";
const DEBOUNCE_MS = 200;
const MACHINES: Machine[] = [{ id: "dev-a", label: "Laptop", isSelf: true, online: true, roots: [], agents: [] }];

const idT = (key: string): string => key;
const storedSession = (): Promise<Session | null> => Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });
const formatTime = (at: number) => `t${at}`;

const task = (overrides: Partial<Task> = {}): Task => ({
  id: "task-1",
  title: "First conversation",
  agent: "kin",
  cwd: "/work/alpha",
  prompt: "hello",
  model: "model-x",
  status: "succeeded",
  tokens_in: 0,
  tokens_out: 0,
  created_at: 1000,
  started_at: 1000,
  finished_at: 1000,
  executing_device_id: "dev-a",
  event_epoch: 0,
  ...overrides,
});

const ok = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

type Reply = { status?: number; body: unknown };
type Router = (url: string, init?: RequestInit) => Reply | Promise<Reply>;

function routedFetch(route: Router): typeof fetch {
  return jest.fn(async (input: string, init?: RequestInit) => {
    const reply = await route(input, init);
    return ok(reply.body, reply.status ?? 200);
  }) as unknown as typeof fetch;
}

function fakeNode(route: (url: string) => Reply | Promise<Reply>) {
  const urls: string[] = [];
  const fetchImpl = jest.fn(async (input: string) => {
    const url = String(input);
    urls.push(url);
    const reply = await route(url);
    return ok(reply.body, reply.status ?? 200);
  }) as unknown as typeof fetch;
  return { fetchImpl, urls, searchUrls: () => urls.filter((u) => u.includes("&q=")) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function listProps(overrides: Partial<Parameters<typeof ListScreen>[0]> = {}) {
  return {
    fetchImpl: routedFetch(() => ({ body: [task()] })),
    formatTime,
    machines: MACHINES,
    memory: createListMemory(),
    onNeedsPairing: jest.fn(),
    onOpen: jest.fn(),
    readSessionImpl: storedSession,
    selfDeviceId: "dev-a",
    ...overrides,
  };
}

const renderList = (overrides: Partial<Parameters<typeof ListScreen>[0]> = {}) => render(<ListScreen {...listProps(overrides)} />);

function fakeAppState(): { port: AppStateLike; emit: (status: AppStateStatus) => void } {
  const listeners = new Set<(status: AppStateStatus) => void>();
  return {
    port: { addEventListener: (_t, l) => (listeners.add(l), { remove: () => { listeners.delete(l); } }) },
    emit: (status) => { for (const l of [...listeners]) l(status); },
  };
}

async function triggerResume(app: { emit: (s: AppStateStatus) => void }, advanceClock: () => void) {
  await act(async () => { app.emit("background"); });
  advanceClock();
  await act(async () => { app.emit("active"); });
}

function threeTasksFetch(): typeof fetch {
  return routedFetch((url) =>
    !url.endsWith(listTasksPath())
      ? { body: [] }
      : {
          body: [
            { id: "a1", title: "Alpha one", at: 1000 },
            { id: "a2", title: "Alpha two", at: 900 },
            { id: "a3", title: "Alpha three", at: 800 },
          ].map(({ id, title, at }) => task({ id, title, cwd: "/work/alpha", created_at: at, started_at: at, finished_at: at })),
        },
  );
}

function rowState(ids: readonly string[]): ListViewState {
  const rows: ConversationRow[] = ids.map((id, i) => ({
    id,
    title: `${id} title`,
    agentId: "kin",
    at: 1000 - i,
    timeLabel: `t${1000 - i}`,
    statusKey: "sessions.statusSucceeded",
    status: "succeeded",
    pending: 0,
    remote: false,
  }));
  const groups: DeviceGroup[] = [
    { id: "dev-a", label: "Laptop", isSelf: true, online: true, count: rows.length, projects: [{ key: "/work/alpha", label: "Alpha", open: true, lastActivityAt: 1000, rows }] },
  ];
  return { status: "ready", groups, error: null };
}

const focusedTestID = () => {
  const call = focusMock.mock.calls[focusMock.mock.calls.length - 1];
  return (call?.[0] as { current?: { props?: { testID?: string } } } | undefined)?.current?.props?.testID;
};

describe("KIN-MOBILE-001 R7 resume on the list route", () => {
  it("KIN-MOBILE-001 R7: long absence re-reads keeping rows; 20 s glance does not", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const fetchImpl = jest.fn(async (input: string) => {
      if (!input.endsWith(listTasksPath())) return ok([]);
      calls += 1;
      if (calls === 2) await gate;
      return ok([task()]);
    }) as unknown as typeof fetch;
    const app = fakeAppState();
    let clock = 1_000;
    const screen = await renderList({ fetchImpl, appState: app.port, now: () => clock });
    await waitFor(() => expect(screen.getByText("First conversation")).toBeTruthy());

    await triggerResume(app, () => { clock += 20_000; });
    await act(async () => {});
    expect(calls).toBe(1);
    expect(screen.queryByText(t("app.reconnecting"))).toBeNull();

    await triggerResume(app, () => { clock += RESUME_THRESHOLD_MS; });
    await waitFor(() => expect(calls).toBe(2));
    expect(screen.getByText("First conversation")).toBeTruthy();
    expect(screen.getByText(t("app.reconnecting"))).toBeTruthy();

    release();
    await waitFor(() => expect(screen.queryByText(t("app.reconnecting"))).toBeNull());
    expect(screen.getByText("First conversation")).toBeTruthy();
  });

  it("KIN-MOBILE-001 R7: failed resume shows 44pt retry and clears band via retry or pull-to-refresh", async () => {
    jest.useFakeTimers();
    try {
      for (const mode of ["retry", "refresh"] as const) {
        let calls = 0;
        let failing = false;
        const fetchImpl = routedFetch((url) => {
          if (!url.endsWith(listTasksPath())) return { body: [] };
          calls += 1;
          return failing ? { status: 500, body: {} } : { body: [task()] };
        });
        const app = fakeAppState();
        let clock = 1_000;
        const screen = await renderList({ fetchImpl, appState: app.port, now: () => clock });
        await waitFor(() => expect(screen.getByText("First conversation")).toBeTruthy());

        failing = true;
        await triggerResume(app, () => { clock += RESUME_THRESHOLD_MS; });
        for (let i = 0; i < MAX_RESUME_ATTEMPTS; i += 1) {
          await act(async () => { await jest.advanceTimersByTimeAsync(RETRY_CAP_MS); });
        }
        expect(screen.getByText(t("pairing.unreachable"))).toBeTruthy();
        expect(StyleSheet.flatten(screen.getByTestId("list-resume-retry").props.style).minHeight).toBeGreaterThanOrEqual(44);
        expect(calls).toBe(MAX_RESUME_ATTEMPTS + 1);

        if (mode === "retry") {
          failing = false;
          await act(async () => { fireEvent.press(screen.getByTestId("list-resume-retry")); });
          await act(async () => { await jest.advanceTimersByTimeAsync(0); });
          await waitFor(() => expect(screen.queryByText(t("pairing.unreachable"))).toBeNull());
          expect(calls).toBe(MAX_RESUME_ATTEMPTS + 2);
        } else {
          const root = screen.root!;
          await act(async () => { fireEvent(root, "refresh"); await jest.advanceTimersByTimeAsync(0); });
          expect(screen.getByText(t("pairing.unreachable"))).toBeTruthy();
          expect(calls).toBe(MAX_RESUME_ATTEMPTS + 2);
          failing = false;
          await act(async () => { fireEvent(root, "refresh"); await jest.advanceTimersByTimeAsync(0); });
          await waitFor(() => expect(screen.queryByText(t("pairing.unreachable"))).toBeNull());
          expect(screen.queryByTestId("list-resume-retry")).toBeNull();
          expect(calls).toBe(MAX_RESUME_ATTEMPTS + 3);
        }
        await screen.unmount();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  it("KIN-MOBILE-001 R7: expired resume asks for pairing without retry; unmount drops late 401", async () => {
    let calls = 0;
    const onNeedsPairing = jest.fn();
    const app = fakeAppState();
    let clock = 1_000;
    const expiredScreen = await renderList({
      fetchImpl: routedFetch((u) => (!u.endsWith(listTasksPath()) ? { body: [] } : (calls += 1) === 1 ? { body: [task()] } : { status: 401, body: {} })),
      onNeedsPairing,
      appState: app.port,
      now: () => clock,
    });
    await waitFor(() => expect(expiredScreen.getByText("First conversation")).toBeTruthy());
    await triggerResume(app, () => { clock += RESUME_THRESHOLD_MS; });
    await waitFor(() => expect(onNeedsPairing).toHaveBeenCalledTimes(1));
    expect(expiredScreen.queryByText(t("app.reconnecting"))).toBeNull();
    expect(expiredScreen.queryByTestId("list-resume-retry")).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(2);

    let unmountedCalls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const onLatePairing = jest.fn();
    const app2 = fakeAppState();
    const late = await renderList({
      fetchImpl: jest.fn(async (input: string) => {
        if (!input.endsWith(listTasksPath())) return ok([]);
        if (++unmountedCalls === 1) return ok([task()]);
        await gate;
        return ok({}, 401);
      }) as unknown as typeof fetch,
      onNeedsPairing: onLatePairing,
      appState: app2.port,
      now: () => clock,
    });
    await waitFor(() => expect(late.getByText("First conversation")).toBeTruthy());
    await triggerResume(app2, () => { clock += RESUME_THRESHOLD_MS; });
    await waitFor(() => expect(unmountedCalls).toBe(2));
    await late.unmount();
    release();
    await Promise.resolve();
    await Promise.resolve();
    expect(onLatePairing).not.toHaveBeenCalled();
  });
});

describe("KIN-MOBILE-001 R3/R5 list route, pending, boot, and memory", () => {
  it("KIN-MOBILE-001 R5: focusEpoch bump updates pending badge without extra mount read", async () => {
    let mountReads = 0;
    await renderList({
      fetchImpl: routedFetch((u) => (u.endsWith(listTasksPath()) ? ((mountReads += 1), { body: [task()] }) : { body: [] })),
      focusEpoch: 1,
    });
    await act(async () => {});
    expect(mountReads).toBe(1);

    let approved = false;
    let taskReads = 0;
    let approvalReads = 0;
    const props = listProps({
      fetchImpl: routedFetch((u) => {
        if (u.endsWith(listTasksPath())) return ((taskReads += 1), { body: [task()] });
        if (u.endsWith(pendingApprovalsPath)) return ((approvalReads += 1), { body: approved ? [] : [{ id: "ap-1", task_id: "task-1" }] });
        if (u.endsWith(pendingQuestionsPath)) return { body: [] };
        throw new Error(`unexpected: ${u}`);
      }),
    });
    const screen = await render(<ListScreen {...props} focusEpoch={0} />);
    const badge = t("sessions.pendingApprovals", { count: 1 });
    await waitFor(() => expect(screen.getByLabelText(badge)).toBeTruthy());
    approved = true;
    await screen.rerender(<ListScreen {...props} focusEpoch={1} />);
    await waitFor(() => expect(screen.queryByLabelText(badge)).toBeNull());
    expect(taskReads).toBe(2);
    expect(approvalReads).toBe(2);
  });

  it("KIN-MOBILE-001 R3/R2: renders grouped rows, Hub insecure marker, open tap, no-session pairing, and failed refresh retry", async () => {
    const onOpen = jest.fn();
    const insecure = await renderList({
      onOpen,
      readSessionImpl: () => Promise.resolve({ kind: "hub", origin: "http://192.168.1.42:7777", insecure: true }),
    });
    await waitFor(() => expect(insecure.getByText("First conversation")).toBeTruthy());
    expect(insecure.getByText("Laptop")).toBeTruthy();
    expect(insecure.getByText("▾ alpha")).toBeTruthy();
    expect(insecure.getByText(`kin · t1000 · ${t("sessions.statusSucceeded")}`)).toBeTruthy();
    expect(insecure.getByTestId("list-insecure-marker")).toBeTruthy();
    await fireEvent.press(insecure.getByTestId("row:task-1"));
    expect(onOpen).toHaveBeenCalledWith("task-1");

    const secure = await renderList({ readSessionImpl: () => Promise.resolve({ kind: "hub", origin: ORIGIN }) });
    await waitFor(() => expect(secure.getByText("First conversation")).toBeTruthy());
    expect(secure.queryByTestId("list-insecure-marker")).toBeNull();

    const onNeedsPairing = jest.fn();
    const unpaired = await renderList({ onNeedsPairing, readSessionImpl: () => Promise.resolve(null) });
    await waitFor(() => expect(onNeedsPairing).toHaveBeenCalledTimes(1));
    expect(unpaired.getByTestId("list-skeleton").props.accessibilityLabel).toBe(t("sessions.loading"));
    expect(unpaired.queryByText(t("sessions.empty"))).toBeNull();
    expect(unpaired.queryByTestId("row:task-1")).toBeNull();

    let calls = 0;
    const failed = await renderList({
      fetchImpl: routedFetch((u) => (!u.endsWith(listTasksPath()) ? { body: [] } : ++calls === 1 ? { body: [task()] } : { status: 500, body: {} })),
    });
    await waitFor(() => expect(failed.getByText("First conversation")).toBeTruthy());
    await fireEvent(failed.root!, "refresh");
    await waitFor(() => expect(failed.getByText(t("pairing.unreachable"))).toBeTruthy());
    await fireEvent.press(failed.getByText(t("pairing.retry")));
    await waitFor(() => expect(calls).toBe(3));
    expect(failed.getByText("First conversation")).toBeTruthy();
  });

  it("KIN-MOBILE-001 R3/§2: boot skeleton, older page loading, project fold, and local search without fold writes", async () => {
    let releaseSession!: () => void;
    const sessionGate = new Promise<Session | null>((r) => { releaseSession = () => r({ kind: "node", origin: ORIGIN, token: TOKEN }); });
    const boot = await renderList({ readSessionImpl: jest.fn(() => sessionGate) });
    expect(boot.getByTestId("list-skeleton-heading")).toBeTruthy();
    expect(boot.getAllByTestId("list-skeleton-row")).toHaveLength(3);
    expect(boot.root?.queryAll((n) => /activityindicator/i.test(n.type)) ?? []).toHaveLength(0);
    expect(boot.queryByLabelText(t("common.loading"))).toBeNull();
    releaseSession();
    await waitFor(() => expect(boot.getByTestId("row:task-1")).toBeTruthy());
    expect(boot.queryByTestId("list-skeleton")).toBeNull();

    const firstPage = Array.from({ length: 20 }, (_, i) => {
      const n = String(i + 1).padStart(2, "0");
      return task({ id: `task-${n}`, title: `Newest ${n}`, created_at: 2000 + i, started_at: 2000 + i, finished_at: 2000 + i });
    });
    let releaseOlder!: () => void;
    const olderGate = new Promise<void>((r) => { releaseOlder = r; });
    const memory = createListMemory();
    const older = await renderList({
      fetchImpl: routedFetch(async (u) => {
        if (u.includes("/api/tasks") && u.includes("&before=")) {
          await olderGate;
          return { body: [task({ id: "task-00", title: "Oldest conversation", created_at: 900 })] };
        }
        return u.includes("/api/tasks") ? { body: firstPage } : { body: [] };
      }),
      memory,
    });
    await waitFor(() => expect(older.getByTestId("list-older")).toBeTruthy());
    await fireEvent.press(older.getByTestId("list-older"));
    await waitFor(() => expect(older.getByTestId("list-older-loading")).toBeTruthy());
    expect(older.queryByTestId("list-older")).toBeNull();
    releaseOlder();
    await waitFor(() => expect(JSON.stringify(memory.readSnapshot(ORIGIN)?.tasks)).toContain("Oldest conversation"));
    expect(older.queryByTestId("list-older-loading")).toBeNull();

    const store = createMemoryFoldStore();
    const write = jest.spyOn(store, "write");
    const foldProps = listProps({
      fetchImpl: routedFetch((u) =>
        !u.endsWith(listTasksPath())
          ? { body: [] }
          : { body: [task({ id: "task-1", title: "First conversation", cwd: "/work/alpha", created_at: 1000 }), task({ id: "task-2", title: "Second conversation", cwd: "/work/beta", created_at: 900 })] },
      ),
      store,
    });
    const fold = await render(<ListScreen {...foldProps} />);
    await waitFor(() => expect(fold.getByText("First conversation")).toBeTruthy());
    expect(fold.queryByText("Second conversation")).toBeNull();
    await fireEvent.changeText(fold.getByTestId("list-search"), "SECOND");
    expect(fold.getByText("Second conversation")).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    await fireEvent.press(fold.getByTestId("list-search-clear"));
    expect(fold.queryByText("Second conversation")).toBeNull();

    await fireEvent.press(fold.getByTestId("project:/work/alpha"));
    await fold.rerender(<ListScreen {...foldProps} />);
    expect(fold.queryByText("First conversation")).toBeNull();
    expect(fold.getByText("▸ alpha")).toBeTruthy();
  });

  it("KIN-MOBILE-001 R3/§2: remount restores query/offset/fold/ring, ignores negative scroll and failed snapshot, and isolates stale mounts", async () => {
    let taskReads = 0;
    const fetchImpl = routedFetch((u) => (!u.endsWith(listTasksPath()) ? { body: [] } : ((taskReads += 1), { body: [task(), task({ id: "task-2", title: "Second conversation", cwd: "/work/beta", created_at: 900 })] })));
    const memory = createListMemory();
    const scrollTo = jest.fn();
    const spy = jest.spyOn(SectionList.prototype, "getScrollResponder").mockReturnValue({ scrollTo } as unknown as ReturnType<SectionList<never, never>["getScrollResponder"]>);
    try {
      const first = await renderList({ fetchImpl, memory });
      await waitFor(() => expect(first.getByText("First conversation")).toBeTruthy());
      await fireEvent.changeText(first.getByTestId("list-search"), "first");
      memory.write({ offset: 180 });
      await first.unmount();

      const second = await renderList({ fetchImpl, memory });
      await waitFor(() => expect(second.getByTestId("list-search").props.value).toBe("first"));
      expect(second.queryByTestId("list-skeleton")).toBeNull();
      expect(taskReads).toBe(1);
      expect(second.getByTestId("list-scroller").props.contentOffset).toEqual({ x: 0, y: 180 });
      await fireEvent(second.getByTestId("list-scroller"), "contentSizeChange", 390, 4000);
      expect(scrollTo).toHaveBeenCalledWith({ x: 0, y: 180, animated: false });

      await fireEvent.press(second.getByTestId("list-search-clear"));
      await fireEvent.press(second.getByTestId("project:/work/beta"));
      expect(second.getByText("Second conversation")).toBeTruthy();
      await second.rerender(<ListScreen {...listProps({ fetchImpl, memory })} focusEpoch={1} />);
      await waitFor(() => expect(taskReads).toBe(2));
      expect(second.getByTestId("list-scroller").props.contentOffset).toEqual({ x: 0, y: 180 });
      await second.unmount();
    } finally {
      spy.mockRestore();
    }

    let release!: (s: Session | null) => void;
    const heldSession = new Promise<Session | null>((r) => { release = r; });
    const neg = await renderList({ fetchImpl, memory, readSessionImpl: () => heldSession });
    await fireEvent.scroll(neg.getByTestId("list-scroller"), { nativeEvent: { contentOffset: { x: 0, y: -60 }, contentSize: { width: 390, height: 4000 }, layoutMeasurement: { width: 390, height: 800 } } });
    expect(memory.read().offset).toBe(180);
    await act(async () => { release({ kind: "node", origin: ORIGIN, token: TOKEN }); });
    await waitFor(() => expect(neg.getByText("First conversation")).toBeTruthy());
    expect(neg.getByTestId("list-scroller").props.contentOffset).toEqual({ x: 0, y: 180 });

    const ringMem = createListMemory();
    const ringFetch = threeTasksFetch();
    const ring1 = await renderList({ fetchImpl: ringFetch, memory: ringMem });
    await waitFor(() => expect(ring1.getByTestId("row:a1")).toBeTruthy());
    await fireEvent(ring1.getByTestId("list-scroller"), "keyDown", { nativeEvent: { key: "ArrowDown" } });
    await fireEvent(ring1.getByTestId("list-scroller"), "keyDown", { nativeEvent: { key: "ArrowDown" } });
    expect(FOCUS_RING).toBe(palette.light.focusRing);
    expect(StyleSheet.flatten(ring1.getByTestId("row:a2").props.style).borderColor).toBe(FOCUS_RING);
    expect(ringMem.read().focusedRowId).toBe("a2");
    await ring1.unmount();
    const ring2 = await renderList({ fetchImpl: ringFetch, memory: ringMem });
    await waitFor(() => expect(ring2.getByTestId("row:a2")).toBeTruthy());
    expect(StyleSheet.flatten(ring2.getByTestId("row:a2").props.style).borderColor).toBe(FOCUS_RING);
    await fireEvent(ring2.getByTestId("list-scroller"), "keyDown", { nativeEvent: { key: "ArrowDown" } });
    expect(StyleSheet.flatten(ring2.getByTestId("row:a3").props.style).borderColor).toBe(FOCUS_RING);

    let replaceCalls = 0;
    let releaseOld!: () => void;
    const oldGate = new Promise<void>((r) => { releaseOld = r; });
    const replaceFetch = jest.fn(async (input: string) => {
      if (!String(input).endsWith(listTasksPath())) return ok([]);
      replaceCalls += 1;
      if (replaceCalls === 2) {
        await oldGate;
        return ok([task({ id: "late", title: "alpha late", created_at: 500 })]);
      }
      return ok([task({ id: "new", title: "alpha page", created_at: 1000 })]);
    }) as unknown as typeof fetch;
    const repMem = createListMemory();
    const m1 = await renderList({ fetchImpl: replaceFetch, memory: repMem });
    await waitFor(() => expect(m1.getByText("alpha page")).toBeTruthy());
    await fireEvent(m1.root!, "refresh");
    await waitFor(() => expect(replaceCalls).toBe(2));
    const m2 = await renderList({ fetchImpl: replaceFetch, memory: repMem });
    await waitFor(() => expect(m2.getByText("alpha page")).toBeTruthy());
    await act(async () => { releaseOld(); });
    expect(m2.queryByText("alpha late")).toBeNull();
    expect(JSON.stringify(repMem.readSnapshot(ORIGIN)?.groups)).not.toContain("alpha late");

    let failSnapCalls = 0;
    const failMem = createListMemory();
    failMem.writeSnapshot(ORIGIN, { status: "failed", groups: [], error: "unreachable" });
    const recovered = await renderList({
      fetchImpl: routedFetch((u) => (!u.endsWith(listTasksPath()) ? { body: [] } : ((failSnapCalls += 1), { body: [task()] }))),
      memory: failMem,
    });
    await waitFor(() => expect(recovered.getByText("First conversation")).toBeTruthy());
    expect(failSnapCalls).toBe(1);
  });
});

describe("KIN-MOBILE-001 §2 list search — node queries", () => {
  const settle = async () => { await act(async () => { await jest.advanceTimersByTimeAsync(DEBOUNCE_MS + 20); }); };

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("KIN-MOBILE-001 §2: debounces, queries node, shows empty match, clears back to full page, and remembers term", async () => {
    const fullPage = Array.from({ length: 20 }, (_, i) => task({ id: `p${String(i).padStart(2, "0")}`, title: i === 0 ? "First conversation" : `Conversation ${i}`, created_at: 1000 - i }));
    const node = fakeNode((u) => {
      if (u.includes("&q=zzz")) return { body: [] };
      if (u.includes("&q=")) return { body: [task({ id: "z9", title: "Sunrise plan", created_at: 50 })] };
      return u.includes("/api/tasks?") ? { body: fullPage } : { body: [] };
    });
    const memory = createListMemory();
    const screen = await renderList({ fetchImpl: node.fetchImpl, memory });
    await waitFor(() => expect(screen.getByTestId("list-older")).toBeTruthy());
    expect(screen.queryByText("Sunrise plan")).toBeNull();

    const field = screen.getByTestId("list-search");
    await fireEvent.changeText(field, "s");
    await act(async () => { await jest.advanceTimersByTimeAsync(50); });
    await fireEvent.changeText(field, "su");
    await act(async () => { await jest.advanceTimersByTimeAsync(50); });
    await fireEvent.changeText(field, "sun");
    expect(node.searchUrls()).toHaveLength(0);
    await settle();
    expect(node.searchUrls()).toEqual([`${ORIGIN}/api/tasks?page=1&limit=20&q=sun`]);
    expect(screen.getByText("Sunrise plan")).toBeTruthy();
    expect(screen.queryByTestId("list-older")).toBeNull();

    await fireEvent.changeText(field, "zzz");
    await settle();
    expect(screen.getByText(t("sessions.searchEmpty", { query: "zzz" }))).toBeTruthy();
    expect(screen.queryByText(t("sessions.empty"))).toBeNull();

    const sentBeforeClear = node.searchUrls().length;
    await fireEvent.press(screen.getByTestId("list-search-clear"));
    await settle();
    expect(node.searchUrls()).toHaveLength(sentBeforeClear);
    expect(screen.getByTestId("list-older")).toBeTruthy();

    await fireEvent.changeText(field, "sunrise");
    await settle();
    await screen.unmount();

    const reopened = await renderList({ fetchImpl: node.fetchImpl, memory });
    expect(reopened.getByTestId("list-search").props.value).toBe("sunrise");
    expect(reopened.queryByText("First conversation")).toBeNull();
    await settle();
    expect(reopened.getByText("Sunrise plan")).toBeTruthy();
  });

  it("KIN-MOBILE-001 §2: handles failed/unreachable search retry and drops stale out-of-order response", async () => {
    for (const mode of ["refused", "unreachable"] as const) {
      let betaAttempts = 0;
      const node = fakeNode((u) => {
        if (u.includes("&q=alpha")) return { body: [task({ id: "m1", title: "Alpha match", created_at: 500 })] };
        if (u.includes("&q=beta")) {
          betaAttempts += 1;
          if (mode === "unreachable") throw new TypeError("Network request failed");
          return betaAttempts === 1 ? { status: 422, body: { error: "bad" } } : { body: [task({ id: "m2", title: "Beta match", created_at: 400 })] };
        }
        return u.includes("/api/tasks?") ? { body: [task()] } : { body: [] };
      });
      const screen = await renderList({ fetchImpl: node.fetchImpl });
      await waitFor(() => expect(screen.getByText("First conversation")).toBeTruthy());
      await fireEvent.changeText(screen.getByTestId("list-search"), "alpha");
      await settle();
      await fireEvent.changeText(screen.getByTestId("list-search"), "beta");
      await settle();
      expect(screen.getByText("Alpha match")).toBeTruthy();
      expect(screen.getAllByTestId("list-search-retry")).toHaveLength(1);
      expect(screen.getByText(t(mode === "unreachable" ? "pairing.nodeUnreachable" : "sessions.loadError"))).toBeTruthy();
      await fireEvent.press(screen.getByTestId("list-search-retry"));
      await settle();
      expect(betaAttempts).toBe(2);
      if (mode === "refused") expect(screen.getByText("Beta match")).toBeTruthy();
      await screen.unmount();
    }

    const oldAnswer = deferred<Reply>();
    const raceNode = fakeNode((u) => {
      if (u.includes("&q=alpha")) return oldAnswer.promise;
      if (u.includes("&q=beta")) return { body: [task({ id: "m2", title: "Beta match", created_at: 400 })] };
      return u.includes("/api/tasks?") ? { body: [task()] } : { body: [] };
    });
    const race = await renderList({ fetchImpl: raceNode.fetchImpl });
    await waitFor(() => expect(race.getByText("First conversation")).toBeTruthy());
    await fireEvent.changeText(race.getByTestId("list-search"), "alpha");
    await settle();
    await fireEvent.changeText(race.getByTestId("list-search"), "beta");
    await act(async () => {
      oldAnswer.resolve({ body: [task({ id: "m1", title: "Alpha match", created_at: 500 })] });
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(race.queryByText("Alpha match")).toBeNull();
    await settle();
    expect(race.getByText("Beta match")).toBeTruthy();
  });
});

describe("KIN-MOBILE-001 §2 reader focus returns to the row", () => {
  beforeEach(() => {
    focusMock.mockClear();
  });

  it("KIN-MOBILE-001 §2: Back focuses remembered row once; refresh/fresh/mount/missing-row stay silent", async () => {
    const props = listProps({ fetchImpl: threeTasksFetch() });
    const noRow = await render(<ListScreen {...props} focusEpoch={0} returnFocusEpoch={0} />);
    await waitFor(() => expect(noRow.getByTestId("row:a1")).toBeTruthy());
    await noRow.rerender(<ListScreen {...props} focusEpoch={1} returnFocusEpoch={1} />);
    expect(focusMock).not.toHaveBeenCalled();

    const screen = await render(<ListScreen {...props} focusEpoch={0} returnFocusEpoch={0} />);
    await waitFor(() => expect(screen.getByTestId("row:a1")).toBeTruthy());
    await fireEvent.press(screen.getByTestId("row:a2"));
    expect(props.onOpen).toHaveBeenCalledWith("a2");
    await screen.rerender(<ListScreen {...props} focusEpoch={1} returnFocusEpoch={0} />);
    expect(focusMock).not.toHaveBeenCalled();

    await screen.rerender(<ListScreen {...props} focusEpoch={2} returnFocusEpoch={1} />);
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedTestID()).toBe("row:a2");

    await fireEvent(screen.getByTestId("list-scroller"), "keyDown", { nativeEvent: { key: "ArrowDown" } });
    expect(StyleSheet.flatten(screen.getByTestId("row:a3").props.style).borderColor).toBe(FOCUS_RING);
    expect(focusMock).toHaveBeenCalledTimes(1);

    focusMock.mockClear();
    const memory = createListMemory();
    memory.write({ focusedRowId: "a3" });
    const memProps = listProps({ fetchImpl: threeTasksFetch(), memory });
    const mem = await render(<ListScreen {...memProps} focusEpoch={0} returnFocusEpoch={0} />);
    await waitFor(() => expect(mem.getByTestId("row:a3")).toBeTruthy());
    expect(focusMock).not.toHaveBeenCalled();
    await mem.rerender(<ListScreen {...memProps} focusEpoch={1} returnFocusEpoch={1} />);
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedTestID()).toBe("row:a3");
  });

  it("KIN-MOBILE-001 §2: delayed row arrival focuses when mounted, unless user moves to search", async () => {
    const renderPure = (state: ListViewState, epoch: number) => (
      <ConversationList initialFocusId="a3" onOpen={() => {}} onQueryChange={() => {}} onRefresh={() => {}} query="" returnFocusEpoch={epoch} state={state} t={idT} />
    );
    const delayed = await render(renderPure(rowState(["a1", "a2"]), 0));
    await delayed.rerender(renderPure(rowState(["a1", "a2"]), 1));
    expect(focusMock).not.toHaveBeenCalled();
    await delayed.rerender(renderPure(rowState(["a1", "a2", "a3"]), 1));
    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusedTestID()).toBe("row:a3");

    for (const action of ["focus", "type"] as const) {
      focusMock.mockClear();
      const s = await render(renderPure(rowState(["a1", "a2"]), 0));
      await s.rerender(renderPure(rowState(["a1", "a2"]), 1));
      if (action === "focus") await fireEvent(s.getByTestId("list-search"), "focus");
      else await fireEvent.changeText(s.getByTestId("list-search"), "al");
      await s.rerender(renderPure(rowState(["a1", "a2", "a3"]), 1));
      expect(focusMock).not.toHaveBeenCalled();
      await s.unmount();
    }
  });
});
