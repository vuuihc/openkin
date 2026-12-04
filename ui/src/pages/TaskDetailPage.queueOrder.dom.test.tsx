// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { useSyncExternalStore, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type QueuedPrompt, type Task, type TaskEvent } from "../api/client";
import { setLocale, t } from "../i18n";
import { EDIT_IN_FLIGHT_MS } from "../lib/queuedPrompts";
import { useAppStore } from "../store/appStore";
import TaskDetailPage from "./TaskDetailPage";

const baseTask = {
  id: "task-1",
  title: "Fix queue order",
  status: "running",
  agent: "kin",
  cwd: "/work/alpha",
  prompt: "start",
  tokens_in: 0,
  tokens_out: 0,
  event_epoch: 0,
  created_at: 1,
} as unknown as Task;

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    version: 0,
    task: null as Task | null,
    events: [] as TaskEvent[],
  };
  const pendingSnap = {
    loaded: true,
    error: null,
    loading: false,
    data: { approvals: [], questions: [] },
  };
  return {
    pendingSnap,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    version: () => state.version,
    get: () => state,
    reset(events: TaskEvent[] = [], task: Task = baseTask) {
      state.task = task;
      state.events = events;
      state.version += 1;
      for (const l of listeners) l();
    },
  };
});

const api = vi.hoisted(() => ({
  listQueuedPrompts: vi.fn<(id: string) => Promise<QueuedPrompt[]>>(),
  reorderQueuedPrompts: vi.fn<(id: string, ids: number[]) => Promise<QueuedPrompt[]>>(),
}));

vi.mock("../api/useLiveResources", () => ({
  useTaskResource: (id: string) => {
    useSyncExternalStore(store.subscribe, store.version, store.version);
    const { task, events } = store.get();
    return {
      loaded: true,
      error: null,
      data: { task: { ...(task ?? baseTask), id }, events, deleted: false },
      id,
    };
  },
  usePendingResources: () => store.pendingSnap,
}));

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  const never = () => new Promise<never>(() => {});
  return {
    ...actual,
    isAuthenticated: () => true,
    listAgents: async () => [],
    getTaskUsage: never,
    getTaskLimitWait: never,
    listQueuedPrompts: (id: string) => api.listQueuedPrompts(id),
    reorderQueuedPrompts: (id: string, ids: number[]) => api.reorderQueuedPrompts(id, ids),
    listWorkerSteps: async () => [],
  };
});

vi.mock("../hooks/useMachines", () => ({ useMachines: () => ({ machines: [], loading: false, failed: false }) }));
vi.mock("../hooks/useMinWidth", () => ({ useMinWidth: () => false }));
vi.mock("../hooks/useMediaQuery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useMediaQuery")>();
  return { ...actual, useCoarsePointer: () => false };
});
vi.mock("../components/mobile/MobileHeader", () => ({
  default: ({ title, trailing }: { title?: string; trailing?: ReactNode }) => (
    <div data-testid="mobile-header">{title}{trailing}</div>
  ),
  MobileHeaderButton: ({ label, onClick, children }: { label?: string; onClick?: () => void; children?: ReactNode }) => (
    <button type="button" aria-label={label} onClick={onClick}>{children}</button>
  ),
}));
vi.mock("../components/chat/Composer", () => ({
  default: () => <div data-testid="composer" />,
}));
vi.mock("../components/workspace/WorkspacePanel", () => ({
  default: ({ openPath }: { openPath?: string | null }) => (
    <div data-testid="workspace-panel" data-open-path={openPath ?? ""} />
  ),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const queuedRow = (id: number, prompt: string, seq: number): QueuedPrompt => ({
  id,
  prompt,
  user_seq: seq,
} as QueuedPrompt);

const userMsg = (seq: number, text: string): TaskEvent => ({
  task_id: "task-1",
  event_epoch: 0,
  seq,
  ts: seq,
  type: "message",
  payload: { role: "user", speaker: "user", content: [{ type: "text", text }] },
} as unknown as TaskEvent);

const one = queuedRow(101, "first", 2);
const two = queuedRow(102, "second", 3);
const three = queuedRow(103, "third", 4);

const mountQueue = async (active = true, taskId = "task-1") => {
  store.reset([userMsg(2, "first"), userMsg(3, "second"), userMsg(4, "third")]);
  const view = render(
    <MemoryRouter initialEntries={[`/tasks/${taskId}`]}>
      <Routes>
        <Route path="/tasks/:id" element={<TaskDetailPage taskId={taskId} active={active} />} />
      </Routes>
    </MemoryRouter>,
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  return view;
};

const moveUpThird = () =>
  screen.getByRole("button", { name: t("chat.moveQueuedUpNamed", { text: "third" }) });
const moveUpTwo = () =>
  screen.getByRole("button", { name: t("chat.moveQueuedUpNamed", { text: "second" }) });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  setLocale("en");
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useAppStore.setState({ shownPanel: null, toasts: [], wsStatus: "connected" });
  api.listQueuedPrompts.mockReset().mockResolvedValue([one, two, three]);
  api.reorderQueuedPrompts.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("queued prompt reordering races & polling", () => {
  it("reorders with full permutation, deduplicates double-tap, defers mid-move polls, and expires after EDIT_IN_FLIGHT_MS", async () => {
    const move1 = deferred<QueuedPrompt[]>();
    const move2 = deferred<QueuedPrompt[]>();
    const move3 = deferred<QueuedPrompt[]>();
    api.reorderQueuedPrompts
      .mockReturnValueOnce(move1.promise)
      .mockReturnValueOnce(move2.promise)
      .mockReturnValueOnce(move3.promise);

    await mountQueue();
    expect(api.listQueuedPrompts).toHaveBeenCalledTimes(1);

    fireEvent.click(moveUpThird());
    fireEvent.click(moveUpThird());
    expect(api.reorderQueuedPrompts).toHaveBeenCalledTimes(1);
    expect(api.reorderQueuedPrompts).toHaveBeenCalledWith("task-1", [101, 103, 102]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(api.listQueuedPrompts).toHaveBeenCalledTimes(1);

    await act(async () => {
      move1.resolve([one, three, two]);
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(api.listQueuedPrompts).toHaveBeenCalledTimes(2);

    fireEvent.click(moveUpTwo());
    expect(api.reorderQueuedPrompts).toHaveBeenCalledTimes(2);
    expect(api.reorderQueuedPrompts).toHaveBeenNthCalledWith(2, "task-1", [102, 101, 103]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(EDIT_IN_FLIGHT_MS + 1);
    });
    fireEvent.click(moveUpTwo());
    expect(api.reorderQueuedPrompts).toHaveBeenCalledTimes(3);

    await act(async () => {
      move2.resolve([three, two, one]);
      await Promise.resolve();
    });
    await act(async () => {
      move3.resolve([three, one, two]);
      await Promise.resolve();
    });
  });

  it("handles 409 conflicts by toasting & re-reading, ignores stale moves on hide/leave, and keeps approval-clearance CSS", async () => {
    const view = await mountQueue();
    const scroller = screen.getByRole("region", { name: t("task.transcript") });
    expect(scroller.className.split(/\s+/)).toContain("phone-approval-clearance");
    const css = fs.readFileSync(path.resolve(process.cwd(), "src/index.css"), "utf8");
    expect(css).toMatch(/@media \(max-width: 767\.98px\)\s*\{\s*\.phone-approval-clearance\s*\{/);

    api.reorderQueuedPrompts.mockRejectedValueOnce(new ApiError(409, "queue changed"));
    await act(async () => {
      fireEvent.click(moveUpThird());
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(useAppStore.getState().toasts.some((toast) => toast.message === t("chat.queueOrderChanged"))).toBe(true);
    expect(api.listQueuedPrompts).toHaveBeenCalledTimes(2);

    const lateMove = deferred<QueuedPrompt[]>();
    api.reorderQueuedPrompts.mockReturnValueOnce(lateMove.promise);
    useAppStore.setState({ toasts: [] });
    fireEvent.click(moveUpThird());
    view.rerender(
      <MemoryRouter initialEntries={["/tasks/task-1"]}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskDetailPage taskId="task-1" active={false} />} />
        </Routes>
      </MemoryRouter>,
    );
    const readsWhileActive = api.listQueuedPrompts.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(api.listQueuedPrompts).toHaveBeenCalledTimes(readsWhileActive);

    await act(async () => {
      lateMove.reject(new ApiError(409, "late"));
      await Promise.resolve();
    });
    expect(useAppStore.getState().toasts).toHaveLength(0);
  });
});

describe("outside-workspace paths in real ChatStream", () => {
  it("marks outside-workspace tool paths without a button or error toast while opening repo paths", () => {
    store.reset([
      {
        task_id: "task-1",
        event_epoch: 0,
        seq: 1,
        ts: 1,
        type: "tool_use",
        payload: { name: "read_file", input: { file_path: "/outside/secret.ts" } },
      },
      {
        task_id: "task-1",
        event_epoch: 0,
        seq: 2,
        ts: 2,
        type: "tool_use",
        payload: { name: "read_file", input: { file_path: "a.ts" } },
      },
    ] as unknown as TaskEvent[]);

    render(
      <MemoryRouter initialEntries={["/tasks/task-1"]}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskDetailPage taskId="task-1" active={true} />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /read/i }));
    expect(screen.getByText(t("workspace.outsideWorkspace"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: /secret\.ts/ })).toBeNull();
    expect(useAppStore.getState().toasts).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "a.ts" }));
    expect(screen.getByTestId("workspace-panel").getAttribute("data-open-path")).toBe("a.ts");
  });
});
