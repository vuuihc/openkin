// @vitest-environment jsdom
import { useSyncExternalStore } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n";
import { readSessionTabs } from "../lib/sessionTabs";
import TaskSessionHost from "./TaskSessionHost";

type Deferred = { resolve: (task: unknown) => void; reject: (error: unknown) => void };
type DetailState = { task: unknown; events: unknown[]; deleted: boolean };

const remoteApi = vi.hoisted(() => {
  const entries = new Map<string, Deferred>();
  const calls: Array<{ device: string; id: string }> = [];
  const key = (device: string, id: string) => `${device}:${id}`;
  return {
    calls,
    reset() {
      entries.clear();
      calls.length = 0;
    },
    request(device: string, id: string): Promise<unknown> {
      calls.push({ device, id });
      return new Promise((resolve, reject) => entries.set(key(device, id), { resolve, reject }));
    },
    settle(device: string, id: string, task: unknown) {
      const entry = entries.get(key(device, id));
      if (!entry) throw new Error(`no pending remote request for ${key(device, id)}`);
      entry.resolve(task);
    },
  };
});

const live = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const wsListeners = new Set<(msg: { kind: string; data: { id: string } }) => void>();
  const state = { version: 0, list: [] as unknown[], details: {} as Record<string, unknown> };
  const notify = () => {
    state.version += 1;
    for (const l of listeners) l();
  };
  return {
    state,
    wsListeners,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    version: () => state.version,
    detail: (id: string) =>
      state.details[id] ?? { loaded: false, error: null, data: { task: null, events: [], deleted: false } },
    setLoaded(id: string, loaded: boolean) {
      state.details[id] = { loaded, error: null, data: { task: { id, status: "running" }, events: [], deleted: false } };
      notify();
    },
    resolve(id: string, detail: DetailState) {
      state.details[id] = { loaded: true, error: null, data: detail };
      notify();
    },
    deleteTask: (id: string) => {
      for (const l of wsListeners) l({ kind: "task_deleted", data: { id } });
    },
    reset(list: unknown[] = []) {
      state.version = 0;
      state.list = list;
      state.details = {};
    },
  };
});

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    isTerminal: (status: string) => ["succeeded", "failed", "canceled"].includes(status),
    getMachineTask: (device: string, id: string) => remoteApi.request(device, id),
    listMachineTaskEvents: async () => [],
  };
});
vi.mock("../api/useLiveResources", () => ({
  useTaskList: () => {
    useSyncExternalStore(live.subscribe, live.version, live.version);
    return { data: live.state.list, loading: false, error: null, loaded: true };
  },
  usePendingResources: () => ({ data: { approvals: [], questions: [] } }),
  useTaskResource: (id: string, enabled = true) => {
    useSyncExternalStore(live.subscribe, live.version, live.version);
    return enabled
      ? live.detail(id)
      : { loaded: false, error: null, data: { task: null, events: [], deleted: false } };
  },
}));
vi.mock("../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: [
      { id: "hub-1", label: "This Hub", isSelf: true, online: true, roots: [], agents: [] },
      { id: "dev-a", label: "Machine A", isSelf: false, online: true, roots: [], agents: [] },
    ],
    agents: [],
    loading: false,
    failed: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("../hooks/useAgentRoles", () => ({ useAgentRoles: () => [] }));
vi.mock("../store/appStore", () => ({
  subscribeWS: (l: (msg: { kind: string; data: { id: string } }) => void) => {
    live.wsListeners.add(l);
    return () => live.wsListeners.delete(l);
  },
}));
vi.mock("./TaskDetailPage", () => ({
  default: ({
    taskId,
    active,
    onOpenSessionSwitcher,
  }: {
    taskId: string;
    active: boolean;
    onOpenSessionSwitcher?: unknown;
  }) => (
    <div data-testid={`pane-${taskId}`} data-active={String(active)}>
      conversation {taskId}
      {onOpenSessionSwitcher ? <button type="button">Switch session</button> : null}
    </div>
  ),
}));

const taskFixture = (id: string, title: string, device = "") => ({
  id,
  title,
  status: "succeeded",
  agent: "kin",
  cwd: "/work",
  prompt: title,
  tokens_in: 0,
  tokens_out: 0,
  event_epoch: 0,
  created_at: 1,
  finished_at: 2,
  executing_device_id: device,
});

function Nav() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate("/tasks/b")}>go to b</button>
      <button type="button" onClick={() => navigate("/tasks/run-2?device=dev-a")}>go run 2</button>
    </>
  );
}

const open = (path: string) =>
  render(<MemoryRouter initialEntries={[path]}><Nav /><TaskSessionHost /></MemoryRouter>);
const paneBox = (taskId: string) => screen.getByTestId(`pane-${taskId}`).closest("[aria-hidden]") as HTMLElement;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLocale("en");
  localStorage.clear();
  live.reset();
  remoteApi.reset();
});

describe("switching conversations in TaskSessionHost", () => {
  it("keeps the loaded conversation visible with progressbar until the next arrives", async () => {
    live.setLoaded("a", true);
    open("/tasks/a");
    await waitFor(() => expect(screen.getByTestId("pane-a")).toBeTruthy());
    expect(screen.getByText("Session")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Switch session" })).toBeNull();
    const shell = paneBox("a").parentElement;
    expect(paneBox("a").getAttribute("aria-hidden")).toBe("false");
    expect(screen.queryByRole("progressbar")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "go to b" }));
    await waitFor(() => expect(screen.getByTestId("pane-b")).toBeTruthy());
    expect(paneBox("a").getAttribute("aria-hidden")).toBe("false");
    expect(paneBox("b").getAttribute("aria-hidden")).toBe("true");
    expect(paneBox("b").className).toContain("hidden");
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.getByTestId("pane-a").getAttribute("data-active")).toBe("true");
    expect(screen.getByTestId("pane-b").getAttribute("data-active")).toBe("false");
    expect(paneBox("a").parentElement).toBe(shell);

    await act(async () => live.setLoaded("b", true));
    await waitFor(() => expect(paneBox("b").getAttribute("aria-hidden")).toBe("false"));
    expect(paneBox("a").getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByTestId("pane-b").getAttribute("data-active")).toBe("true");
    expect(paneBox("a").parentElement).toBe(shell);
  });

  it("does not go blank when the kept pane is deleted mid-switch, and draws no bar on cold first entry", async () => {
    live.setLoaded("a", true);
    const view = open("/tasks/a");
    await waitFor(() => expect(screen.getByTestId("pane-a")).toBeTruthy());
    await userEvent.click(screen.getByRole("button", { name: "go to b" }));
    await waitFor(() => expect(screen.getByTestId("pane-b")).toBeTruthy());
    act(() => live.deleteTask("a"));
    await waitFor(() => expect(screen.queryByTestId("pane-a")).toBeNull());
    expect(paneBox("b").getAttribute("aria-hidden")).toBe("false");
    view.unmount();

    live.reset();
    open("/tasks/cold");
    await waitFor(() => expect(screen.getByTestId("pane-cold")).toBeTruthy());
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(paneBox("cold").getAttribute("aria-hidden")).toBe("false");
  });
});

describe("the keep-alive host and a run on another machine", () => {
  it("?device= renders the read-only remote run and excludes it from conversation tabs", async () => {
    open("/tasks/run-1?device=dev-a");
    expect(remoteApi.calls).toEqual([{ device: "dev-a", id: "run-1" }]);
    expect(screen.queryByTestId("pane-run-1")).toBeNull();

    await act(async () => remoteApi.settle("dev-a", "run-1", taskFixture("run-1", "Remote report", "dev-a")));
    expect(screen.getByRole("heading", { name: "Remote report" })).toBeTruthy();
    expect(screen.getByText(/Read-only · this run lives on Machine A/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Routines/ }).getAttribute("href")).toBe("/routines");
    expect(readSessionTabs()).toEqual([]);
    expect(screen.queryByRole("tab", { name: /Remote report/ })).toBeNull();
  });

  it("opens local tasks in detail tabs and held remote tasks remotely", () => {
    live.reset([taskFixture("task-1", "Local conversation", "")]);
    live.resolve("task-1", { task: taskFixture("task-1", "Local conversation", ""), events: [], deleted: false });
    const localView = open("/tasks/task-1");
    expect(screen.getByTestId("pane-task-1")).toBeTruthy();
    expect(remoteApi.calls).toEqual([]);
    expect(readSessionTabs()).toEqual(["task-1"]);
    localView.unmount();

    localStorage.clear();
    live.reset([taskFixture("run-held", "Held remote run", "dev-a")]);
    open("/tasks/run-held");
    expect(remoteApi.calls).toEqual([{ device: "dev-a", id: "run-held" }]);
    expect(screen.queryByTestId("pane-run-held")).toBeNull();
    expect(readSessionTabs()).toEqual([]);
  });

  it("ignores a late remote answer for a previous run id", async () => {
    open("/tasks/run-1?device=dev-a");
    act(() => screen.getByText("go run 2").click());
    expect(remoteApi.calls).toEqual([{ device: "dev-a", id: "run-1" }, { device: "dev-a", id: "run-2" }]);

    await act(async () => remoteApi.settle("dev-a", "run-2", taskFixture("run-2", "Second run", "dev-a")));
    expect(screen.getByRole("heading", { name: "Second run" })).toBeTruthy();
    await act(async () => {
      remoteApi.settle("dev-a", "run-1", taskFixture("run-1", "First run", "dev-a"));
      await Promise.resolve();
    });
    expect(screen.getByRole("heading", { name: "Second run" })).toBeTruthy();
    expect(screen.queryByText("First run")).toBeNull();
  });
});
