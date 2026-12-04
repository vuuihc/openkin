// @vitest-environment jsdom
import { useSyncExternalStore, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Approval, Task, UserQuestion } from "../api/client";
import NotificationTaps from "../components/NotificationTaps";
import AppShell from "../components/layout/AppShell";
import { setLocale, t } from "../i18n";
import { NOTIFICATION_EVENT } from "../lib/notificationRoute";
import { phonePush, resetPhoneNavigation } from "../lib/phoneNavigation";
import { resetSheetExits } from "../lib/sheetExit";
import { useAppStore } from "../store/appStore";
import TaskDetailPage from "./TaskDetailPage";

const { baseTask, store } = vi.hoisted(() => {
  const mkTask = (id: string): Task =>
    ({
      id,
      title: `Task ${id}`,
      status: "succeeded",
      agent: "kin",
      cwd: "/work/alpha",
      prompt: "fix it",
      tokens_in: 0,
      tokens_out: 0,
      event_epoch: 0,
      created_at: 1,
    }) as unknown as Task;
  const listeners = new Set<() => void>();
  const state = {
    version: 0,
    missing: false,
    loaded: true,
    tasks: [mkTask("task-1"), mkTask("task-2")],
  };
  const pendingSnap = {
    loaded: true,
    error: null,
    loading: false,
    data: { approvals: [] as Approval[], questions: [] as UserQuestion[] },
  };
  return {
    baseTask: mkTask,
    store: {
      state,
      pendingSnap,
      subscribe: (l: () => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      version: () => state.version,
      notify() {
        state.version += 1;
        for (const l of listeners) l();
      },
      listSnap: () => ({
        loaded: true,
        error: null,
        loading: false,
        data: state.tasks,
      }),
    },
  };
});

const api = vi.hoisted(() => ({
  forkTask: vi.fn<(id: string, body: { from_seq: number }) => Promise<Task>>(),
}));

vi.mock("../api/useLiveResources", () => ({
  useTaskList: () => {
    useSyncExternalStore(store.subscribe, store.version, store.version);
    return { loaded: true, error: null, loading: false, data: store.state.tasks };
  },
  usePendingResources: () => store.pendingSnap,
  useTaskResource: (id: string) => {
    useSyncExternalStore(store.subscribe, store.version, store.version);
    const task = store.state.missing ? null : (store.state.tasks.find((item) => item.id === id) ?? baseTask(id));
    return {
      loaded: store.state.loaded,
      error: store.state.missing ? new Error("not found") : null,
      data: { task, events: [], deleted: false },
      id,
    };
  },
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
    listQueuedPrompts: never,
    listWorkerSteps: async () => [],
    forkTask: (id: string, body: { from_seq: number }) => api.forkTask(id, body),
    getSessionShare: async () => ({ active: false }),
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
vi.mock("../components/chat/ChatStream", () => ({
  default: ({ onFork, findOpen }: { onFork?: (seq: number) => void; findOpen?: boolean }) => (
    <div data-testid="chat-stream" data-find-open={String(Boolean(findOpen))}>
      <button type="button" onClick={() => onFork?.(1)}>fork-turn</button>
    </div>
  ),
}));
vi.mock("../components/workspace/WorkspacePanel", () => ({
  default: ({ onOpenPr, onClose }: { onOpenPr?: () => void; onClose?: () => void }) => (
    <div data-testid="workspace-panel">
      <button type="button" onClick={onOpenPr}>tab-pr</button>
      <button type="button" onClick={onClose}>close-panel</button>
    </div>
  ),
}));
vi.mock("../components/pr/PullRequestPanel", () => ({
  default: ({ onClose }: { onClose?: () => void }) => (
    <div data-testid="pr-pane"><button type="button" onClick={onClose}>close-pr</button></div>
  ),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function Harness({ active = true }: { active?: boolean }) {
  const nav = useNavigate();
  const loc = useLocation();
  const showTask1 = loc.pathname === "/tasks/task-1";
  return (
    <AppShell pendingApprovals={[]}>
      <NotificationTaps source={null} />
      <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>
      <button type="button" onClick={() => phonePush(nav, loc, "/tasks/task-1")}>push-t1</button>
      <button type="button" onClick={() => phonePush(nav, loc, "/tasks/task-2")}>push-t2</button>
      <button type="button" onClick={() => phonePush(nav, loc, "/sessions")}>push-sessions</button>
      <button type="button" onClick={() => phonePush(nav, loc, "/inbox")}>push-inbox</button>
      <TaskDetailPage taskId="task-1" active={active && showTask1} />
      <Routes>
        <Route path="/" element={<div data-testid="root-route" />} />
        <Route path="/sessions" element={<div data-testid="sessions-route" />} />
        <Route path="/inbox" element={<div data-testid="inbox-route" />} />
        <Route path="/tasks/:id" element={null} />
      </Routes>
    </AppShell>
  );
}

const mountShell = (url: string, active = true) => {
  window.history.replaceState({ idx: 0, usr: null, key: "init" }, "", url);
  return render(
    <BrowserRouter>
      <Harness active={active} />
    </BrowserRouter>,
  );
};

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  resetPhoneNavigation();
  resetSheetExits();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  store.state.missing = false;
  store.state.loaded = true;
  store.notify();
  useAppStore.setState({ shownPanel: null, toasts: [], wsStatus: "connected", auth: { status: "ok", mode: "local" } as never });
  api.forkTask.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("phone push navigation & home link contract", () => {
  it("replaces current conversation on fork while preserving parent list, and intercepts plain Home click on missing task", async () => {
    api.forkTask.mockResolvedValueOnce(baseTask("fork-99"));
    mountShell("/sessions");
    fireEvent.click(screen.getByText("push-t1"));
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1");

    fireEvent.click(screen.getByText("fork-turn"));
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/tasks/fork-99"));

    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/sessions"));
    cleanup();

    store.state.missing = true;
    store.notify();
    mountShell("/sessions");
    fireEvent.click(screen.getByText("push-t1"));
    fireEvent.click(screen.getByRole("link", { name: t("task.home") }));
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/sessions"));
  });

  it.each([
    { label: "meta", init: { metaKey: true } },
    { label: "ctrl", init: { ctrlKey: true } },
    { label: "shift", init: { shiftKey: true } },
    { label: "middle", init: { button: 1 } },
  ])("preserves native anchor behavior on $label click for missing-task Home link", ({ init }) => {
    store.state.missing = true;
    store.notify();
    mountShell("/tasks/task-1");
    const link = screen.getByRole("link", { name: t("task.home") });
    let prevented = false;
    link.addEventListener("click", (e) => {
      prevented = e.defaultPrevented;
      e.preventDefault();
    });
    fireEvent.click(link, init);
    expect(prevented).toBe(false);
  });

  it.each([
    "left for sessions",
    "navigated to inbox",
    "switched to task-2",
    "left and re-entered task-1",
    "pane deactivated",
  ])("ignores late fork answer when user %s before resolution", async (mode) => {
    const pending = deferred<Task>();
    api.forkTask.mockReturnValueOnce(pending.promise);
    const view = mountShell("/sessions");
    fireEvent.click(screen.getByText("push-t1"));
    fireEvent.click(screen.getByText("fork-turn"));

    if (mode === "left for sessions") {
      fireEvent.click(screen.getByText("push-sessions"));
      await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/sessions"));
    } else if (mode === "navigated to inbox") {
      fireEvent.click(screen.getByText("push-inbox"));
    } else if (mode === "switched to task-2") {
      fireEvent.click(screen.getByText("push-t2"));
    } else if (mode === "left and re-entered task-1") {
      fireEvent.click(screen.getByText("push-sessions"));
      await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/sessions"));
      fireEvent.click(screen.getByText("push-t1"));
    } else {
      view.rerender(<BrowserRouter><Harness active={false} /></BrowserRouter>);
    }

    await act(async () => {
      pending.resolve(baseTask("fork-99"));
      await Promise.resolve();
    });
    expect(window.location.pathname).not.toBe("/tasks/fork-99");
  });
});

describe("close-panel history pop & action sheet contracts", () => {
  it.each([
    { start: "/tasks/task-1", openUrl: "/tasks/task-1?panel=files", closeBtn: "close-panel" },
    { start: "/tasks/task-1", openUrl: "/tasks/task-1?panel=files&file=a.ts", closeBtn: "close-panel" },
    { start: "/tasks/task-1", openUrl: "/tasks/task-1?panel=pr", closeBtn: "close-panel" },
    { start: "/tasks/task-1", openUrl: "/tasks/task-1?panel=files", switchPr: true, closeBtn: "close-panel" },
    { start: "/tasks/task-1?panel=files", closeBtn: "close-panel" },
  ])("closes panel cleanly from $openUrl $start", async ({ start, openUrl, switchPr, closeBtn }) => {
    mountShell(start);
    if (openUrl?.includes("panel=pr")) {
      fireEvent.click(screen.getByRole("button", { name: t("task.sessionActions") }));
      fireEvent.click(screen.getByRole("button", { name: t("pr.title") }));
      await waitFor(() => expect(screen.getByTestId("workspace-panel")).toBeTruthy());
    } else if (openUrl) {
      fireEvent.click(screen.getByRole("button", { name: t("workspace.title") }));
    }
    if (switchPr) fireEvent.click(screen.getByText("tab-pr"));
    fireEvent.click(screen.getByText(closeBtn));
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1"));
    expect(useAppStore.getState().shownPanel).toBeNull();
  });

  it.each(["/inbox", "/tasks/task-2?focus=ap-1"])("closes open ActionSheet when tapping notification %s", async (targetUrl) => {
    mountShell("/tasks/task-1");
    fireEvent.click(screen.getByRole("button", { name: t("task.sessionActions") }));
    expect(screen.getByRole("dialog", { name: t("task.sessionActions") })).toBeTruthy();

    act(() => {
      window.dispatchEvent(new CustomEvent(NOTIFICATION_EVENT, { detail: { url: targetUrl } }));
    });
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe(targetUrl));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: t("task.sessionActions") })).toBeNull());
  });

  it.each(["find", "share"] as const)("closes ActionSheet before opening nested %s surface", async (surface) => {
    mountShell("/tasks/task-1");
    fireEvent.click(screen.getByRole("button", { name: t("task.sessionActions") }));
    const label = surface === "find" ? t("chat.find.menu") : t("task.share");
    fireEvent.click(screen.getByRole("button", { name: label }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: t("task.sessionActions") })).toBeNull());
    if (surface === "find") {
      await waitFor(() => expect(screen.getByTestId("chat-stream").getAttribute("data-find-open")).toBe("true"));
    } else {
      await waitFor(() => expect(screen.getByRole("dialog", { name: t("task.shareTitle") })).toBeTruthy());
    }
  });
});
