// @vitest-environment jsdom
import { useSyncExternalStore, type ReactNode } from "react";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Task } from "../api/client";
import { setLocale } from "../i18n";
import { forgetPendingSend, handOffPendingSend, pendingSend } from "../lib/pendingSend";
import { setLocalTaskTitle } from "../lib/taskTitles";
import TaskSessionHost from "./TaskSessionHost";

type DetailState = { task: Task | null; events: unknown[]; deleted: boolean };

const live = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = { version: 0, list: [] as unknown[], details: {} as Record<string, unknown> };
  const notify = () => {
    state.version += 1;
    for (const l of listeners) l();
  };
  return {
    state,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    version: () => state.version,
    detail: (id: string) =>
      state.details[id] ?? { loaded: false, error: null, data: { task: null, events: [], deleted: false } },
    seed: (id: string, task: Task) => {
      state.details[id] = { loaded: false, error: null, data: { task, events: [], deleted: false } };
      notify();
    },
    resolve: (id: string, detail: DetailState) => {
      state.details[id] = { loaded: true, error: null, data: detail };
      notify();
    },
    fail: (id: string, error: unknown) => {
      state.details[id] = { loaded: true, error, data: { task: null, events: [], deleted: false } };
      notify();
    },
    reset: (list: unknown[]) => {
      state.version = 0;
      state.list = list;
      state.details = {};
    },
  };
});

vi.mock("../api/useLiveResources", () => ({
  useTaskList: () => {
    useSyncExternalStore(live.subscribe, live.version, live.version);
    return { data: live.state.list, loading: false, error: null, loaded: true };
  },
  usePendingResources: () => ({ data: { approvals: [], questions: [] } }),
  useTaskResource: (id: string) => {
    useSyncExternalStore(live.subscribe, live.version, live.version);
    return live.detail(id);
  },
}));
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  const pending = () => new Promise<never>(() => {});
  return {
    ...actual,
    isAuthenticated: () => true,
    listAgents: pending,
    getTaskUsage: pending,
    getTaskLimitWait: pending,
    listQueuedPrompts: pending,
    listWorkerSteps: pending,
  };
});
vi.mock("../hooks/useMachines", () => ({ useMachines: () => ({ machines: [], loading: false, failed: false }) }));
vi.mock("../hooks/useMinWidth", () => ({ useMinWidth: () => false }));
vi.mock("../hooks/useAgentRoles", () => ({ useAgentRoles: () => [] }));
vi.mock("../components/mobile/MobileHeader", () => ({
  default: ({ title, trailing }: { title?: string; trailing?: ReactNode }) => (
    <div data-testid="mobile-header">{title}{trailing}</div>
  ),
  MobileHeaderButton: ({ label, children }: { label?: string; children?: ReactNode }) => (
    <button type="button" aria-label={label}>{children}</button>
  ),
}));
vi.mock("../components/chat/Composer", () => ({
  default: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="composer" data-disabled={String(Boolean(disabled))} />
  ),
}));
vi.mock("../components/chat/ChatStream", () => ({
  default: ({ loading, pendingUserMessages }: { loading?: boolean; pendingUserMessages?: readonly { key: string; text: string }[] }) => (
    <div data-testid="chat-stream" data-loading={String(Boolean(loading))}>
      {(pendingUserMessages ?? []).map((m) => (
        <span key={m.key} data-testid="pending-handoff">{m.text}</span>
      ))}
    </div>
  ),
}));

const makeTask = (id: string, title: string, status = "succeeded", prompt = "old prompt") =>
  ({ id, title, status, agent: "kin", cwd: "/work", prompt, tokens_in: 0, tokens_out: 0, event_epoch: 0, created_at: 1 }) as unknown as Task;
const oldTask = makeTask("task-old", "Old conversation");
const newTask = makeTask("task-new", "New conversation", "queued", "hello");
const goneTask = makeTask("task-gone", "Stale title");

function Nav() {
  const navigate = useNavigate();
  return (
    <button type="button" data-testid="go-new" onClick={() => navigate("/tasks/task-new")}>new</button>
  );
}

const open = (initial: string) =>
  render(<MemoryRouter initialEntries={[initial]}><TaskSessionHost /><Nav /></MemoryRouter>);

const visiblePane = (text: string) =>
  screen
    .getAllByTestId("mobile-header")
    .find((el) => el.textContent?.includes(text) && el.closest('[aria-hidden="true"]') === null);

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLocale("en");
  localStorage.clear();
  for (const id of ["task-old", "task-new", "task-gone"]) forgetPendingSend(id);
  live.reset([]);
});

describe("the keep-alive host and a just-created conversation", () => {
  it("shows a newly created snapshot and handoff without a page-load spinner", () => {
    live.reset([newTask]);
    live.seed("task-new", newTask);
    handOffPendingSend("task-new", pendingSend("hello", []));
    open("/tasks/task-new");

    expect(visiblePane("New conversation")).toBeTruthy();
    expect(screen.getByTestId("pending-handoff").textContent).toBe("hello");
    expect(screen.getByTestId("chat-stream").getAttribute("data-loading")).toBe("true");
    expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull();
  });

  it("hides the outgoing conversation immediately once the new conversation has a snapshot", async () => {
    live.reset([oldTask, newTask]);
    live.resolve("task-old", { task: oldTask, events: [], deleted: false });
    live.seed("task-new", newTask);
    handOffPendingSend("task-new", pendingSend("hello", []));

    open("/tasks/task-old");
    expect(visiblePane("Old conversation")).toBeTruthy();
    await act(async () => screen.getByTestId("go-new").click());
    expect(visiblePane("New conversation")).toBeTruthy();
    expect(visiblePane("Old conversation")).toBeUndefined();
    expect(screen.getByTestId("pending-handoff").textContent).toBe("hello");
  });

  it("keeps cold entry without snapshot on the iOS wheel waiting state", () => {
    open("/tasks/task-cold");
    expect(document.querySelectorAll(".animate-pulse")).toHaveLength(0);
    expect(screen.queryByTestId("mobile-header")).toBeNull();
    expect(screen.queryByTestId("composer")).toBeNull();
    const status = screen.getByRole("status", { name: /Loading/ });
    const wheel = status.querySelector(".kin-ios-spinner");
    expect(wheel?.getAttribute("aria-hidden")).toBe("true");
    expect(wheel?.querySelectorAll("span")).toHaveLength(12);
    expect(status.querySelector("svg")).toBeNull();
  });

  it("repaints the open tab on external rename and refuses cached row on known 404", () => {
    live.reset([oldTask]);
    live.resolve("task-old", { task: oldTask, events: [], deleted: false });
    const first = open("/tasks/task-old");
    expect(screen.getByRole("tab", { name: /Old conversation/ })).toBeTruthy();
    act(() => setLocalTaskTitle("task-old", "Renamed in the sidebar"));
    expect(screen.getByRole("tab", { name: /Renamed in the sidebar/ })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /Old conversation/ })).toBeNull();
    first.unmount();

    live.reset([goneTask]);
    live.fail("task-gone", new ApiError(404, "Task not found"));
    open("/tasks/task-gone");
    expect(screen.getByRole("alert").textContent).toContain("Conversation not found");
    expect(screen.queryByTestId("mobile-header")).toBeNull();
  });
});
