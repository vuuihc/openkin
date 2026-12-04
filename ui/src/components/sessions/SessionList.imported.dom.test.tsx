// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import SessionList from "./SessionList";
import { setLocale } from "../../i18n";
import { setSessionFold } from "../../lib/sessionFolds";
import { IMPORTED_BUCKET_PREFIX } from "../../lib/phoneSessionBuckets";
import { resetPhoneNavigation } from "../../lib/phoneNavigation";
import { useAppStore } from "../../store/appStore";
import {
  attachAgentSession,
  getAgentSession,
  getAgentSessionHistory,
  listAgentSessionsPage,
  listProjects,
  listTasks,
  type AgentSession,
  type AgentSessionListPage,
  type Task,
} from "../../api/client";

const fixtures = vi.hoisted(() => ({
  tasks: [] as Task[],
  sessions: [] as AgentSession[],
}));

vi.mock("../../api/useLiveResources", () => ({
  useTaskList: () => ({
    data: fixtures.tasks,
    loaded: true,
    error: null,
    pageFull: false,
    loading: false,
  }),
  usePendingResources: () => ({
    data: { approvals: [], questions: [] },
    loaded: true,
    error: null,
  }),
}));

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return {
    ...actual,
    isAuthenticated: () => true,
    listProjects: vi.fn(async () => []),
    listTasks: vi.fn(async () => []),
    listAgentSessionsPage: vi.fn(async (): Promise<AgentSessionListPage> => ({
      items: fixtures.sessions,
      next_cursor: undefined,
    })),
    getAgentSession: vi.fn(async (id: string) =>
      fixtures.sessions.find((s) => s.id === id) ?? {
        id,
        agent_id: "claude",
        external_ref: id,
        title: `Session ${id}`,
        cwd: "/work/alpha",
        status: "idle",
        capabilities: ["session_attach"],
        first_seen_at: 1,
        last_seen_at: 1,
        updated_at: 1,
        linked: false,
      },
    ),
    getAgentSessionHistory: vi.fn(async () => ({ items: [] })),
    attachAgentSession: vi.fn(),
  };
});

vi.mock("../../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: [
      { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
    ],
    loading: false,
    failed: false,
  }),
}));

vi.mock("../../hooks/useAgentRoles", () => ({
  useAgentRoles: () => [],
}));

function viewport(pointer: "fine" | "coarse", wide = pointer === "fine") {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("pointer: coarse")
      ? pointer === "coarse"
      : query.includes("pointer: fine")
        ? pointer === "fine"
        : query.includes("min-width: 768px")
          ? wide
          : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function makeTask(id: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    cwd: "/work/alpha",
    agent: "kin",
    prompt: "",
    status: "succeeded",
    tokens_in: 0,
    tokens_out: 0,
    event_epoch: 0,
    created_at: 1,
    ...extra,
  } as Task;
}

function makeSession(id: string, extra: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    agent_id: "claude",
    external_ref: id,
    title: id,
    cwd: "/work/alpha",
    status: "idle",
    capabilities: ["session_attach"],
    first_seen_at: 1,
    last_seen_at: 1,
    updated_at: 1,
    linked: false,
    ...extra,
  };
}

function Probe() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as { idx?: number } | null;
  return (
    <div>
      <output data-testid="location">{`${location.pathname}${location.search}`}</output>
      <output data-testid="history-idx">{String(state?.idx ?? "none")}</output>
      <button type="button" onClick={() => navigate("/sessions?agent=b")}>
        GoB
      </button>
    </div>
  );
}

function mount(path = "/sessions", shell: "sidebar" | "page" = "page") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/sessions"
          element={
            <>
              <SessionList shell={shell} />
              <Probe />
            </>
          }
        />
        <Route path="/tasks/:id" element={<Probe />} />
      </Routes>
    </MemoryRouter>,
  );
}

const loc = () => screen.getByTestId("location").textContent ?? "";

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  resetPhoneNavigation();
  viewport("fine");
  vi.clearAllMocks();
  useAppStore.setState({ reconnectGen: 0 });
  fixtures.tasks = [];
  fixtures.sessions = [];
  vi.mocked(listProjects).mockImplementation(async () => []);
  vi.mocked(listTasks).mockImplementation(async () => []);
  vi.mocked(listAgentSessionsPage).mockImplementation(async () => ({
    items: fixtures.sessions,
    next_cursor: undefined,
  }));
  vi.mocked(getAgentSession).mockImplementation(async (id: string) =>
    fixtures.sessions.find((s) => s.id === id) ?? makeSession(id, { title: `Session ${id}` }),
  );
  vi.mocked(getAgentSessionHistory).mockImplementation(async () => ({ items: [] }));
  vi.mocked(attachAgentSession).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SessionList ?agent= deep link entry", () => {
  it("opens from ?agent=s1, drops param & idx=0 on Close, and attaches on Send to /tasks/task-42", async () => {
    vi.mocked(attachAgentSession).mockResolvedValue({
      task: makeTask("task-42"),
      binding: {
        id: "bind-1",
        task_id: "task-42",
        agent_session_id: "s1",
        role: "attached",
        state: "attached",
        first_turn_seq: 1,
        last_turn_seq: 1,
        attached_at: 10,
      },
    });

    const first = mount("/sessions?agent=s1");
    expect(await screen.findByRole("dialog", { name: "Session s1" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(loc()).toBe("/sessions"));
    expect(screen.getByTestId("history-idx").textContent).toBe("none");
    first.unmount();

    mount("/sessions?agent=s1");
    const dialog = await screen.findByRole("dialog", { name: "Session s1" });
    await userEvent.type(within(dialog).getByRole("textbox"), "Continue here");
    await userEvent.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(attachAgentSession).toHaveBeenCalledWith("s1", { prompt: "Continue here" }));
    await waitFor(() => expect(loc()).toBe("/tasks/task-42"));
  });

  it("shows failed read alert with Try again recovery and drops stale ?agent=a answer after navigating to b", async () => {
    vi.mocked(getAgentSession)
      .mockRejectedValueOnce(new Error("read failed"))
      .mockResolvedValueOnce(makeSession("s1", { title: "Recovered s1" }));

    const first = mount("/sessions?agent=s1");
    expect(await screen.findByRole("alert")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("dialog", { name: "Recovered s1" })).toBeTruthy();
    first.unmount();

    let resolveA: (s: AgentSession) => void = () => {};
    vi.mocked(getAgentSession).mockImplementation((id: string) => {
      if (id === "a") return new Promise((r) => { resolveA = r; });
      return Promise.resolve(makeSession("b", { title: "Session B" }));
    });
    mount("/sessions?agent=a");
    await waitFor(() => expect(getAgentSession).toHaveBeenCalledWith("a"));
    await userEvent.click(screen.getByRole("button", { name: "GoB" }));
    expect(await screen.findByRole("dialog", { name: "Session B" })).toBeTruthy();

    await act(async () => {
      resolveA(makeSession("a", { title: "Stale A" }));
    });
    expect(screen.queryByRole("dialog", { name: "Stale A" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Session B" })).toBeTruthy();
  });
});

describe("SessionList imported session sheet interactions", () => {
  it("opens sheet on imported row without navigating, restores focus on Escape and Back, and navigates for real tasks", async () => {
    fixtures.tasks = [makeTask("real-task", { created_at: 20 })];
    fixtures.sessions = [makeSession("imp-1", { title: "Imported One", updated_at: 10 })];
    setSessionFold(`mac-1::${IMPORTED_BUCKET_PREFIX}mac-1`, true);

    mount("/sessions");
    const impRow = await screen.findByRole("button", { name: /Imported One/ });
    await userEvent.click(impRow);
    expect(await screen.findByRole("dialog", { name: "Imported One" })).toBeTruthy();
    expect(loc()).toBe("/sessions");

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Imported One" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(impRow));

    await userEvent.click(impRow);
    expect(await screen.findByRole("dialog", { name: "Imported One" })).toBeTruthy();
    await act(async () => {
      window.history.back();
    });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Imported One" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(impRow));

    await userEvent.click(screen.getByRole("button", { name: /real-task/ }));
    await waitFor(() => expect(loc()).toBe("/tasks/real-task"));
  });
});

describe("SessionList imported sessions feed paging and sync races", () => {
  it("handles sync invalidating cursor-1, dropping stale older pages, preserving rows during in-flight sync, and failing sync safely", async () => {
    setSessionFold(`mac-1::${IMPORTED_BUCKET_PREFIX}mac-1`, true);

    // 1. Sync resets cursor & drops stale older page resolved afterwards
    let resolveOlder: (page: AgentSessionListPage) => void = () => {};
    let resolveSync: (page: AgentSessionListPage) => void = () => {};
    let pageCalls = 0;
    vi.mocked(listAgentSessionsPage).mockImplementation(({ before } = {}) => {
      pageCalls += 1;
      if (!before && pageCalls === 1) {
        return Promise.resolve({
          items: [makeSession("old-1", { title: "Old 1" })],
          next_cursor: "cursor-1",
        });
      }
      if (before === "cursor-1") {
        return new Promise((r) => { resolveOlder = r; });
      }
      return new Promise((r) => { resolveSync = r; });
    });

    const first = mount("/sessions");
    expect(await screen.findByText("Old 1")).toBeTruthy();
    const loadOlderBtn = screen.getByRole<HTMLButtonElement>("button", { name: "Load older chats" });
    await userEvent.click(loadOlderBtn);

    // Trigger sync while older page is still in-flight: old rows & cursor stay until sync resolves, button disabled
    await act(async () => {
      window.dispatchEvent(new Event("kin:agent-sessions-sync"));
    });
    expect(screen.getByText("Old 1")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /Load older chats|Loading older chats/ }).disabled).toBe(true);

    await act(async () => {
      resolveSync({ items: [makeSession("fresh-1", { title: "Fresh 1" })], next_cursor: "cursor-2" });
    });
    expect(await screen.findByText("Fresh 1")).toBeTruthy();
    expect(screen.queryByText("Old 1")).toBeNull();

    await act(async () => {
      resolveOlder({ items: [makeSession("stale-older", { title: "Stale Older" })], next_cursor: undefined });
    });
    expect(screen.queryByText("Stale Older")).toBeNull();

    // Failed sync keeps current rows + cursor and shows local-session warning notice
    vi.mocked(listAgentSessionsPage).mockRejectedValueOnce(new Error("sync fail"));
    await act(async () => {
      window.dispatchEvent(new Event("kin:agent-sessions-sync"));
    });
    expect(await screen.findByText(/Could not refresh|imported sessions/i)).toBeTruthy();
    expect(screen.getByText("Fresh 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load older chats" })).toBeTruthy();
    first.unmount();

    // 2. Failed-only feed Retry recovers, and reconnectGen triggers recovery too
    vi.mocked(listAgentSessionsPage)
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce({ items: [makeSession("retried-1", { title: "Retried 1" })], next_cursor: undefined })
      .mockRejectedValueOnce(new Error("down again"))
      .mockResolvedValueOnce({ items: [makeSession("reconnected-1", { title: "Reconnected 1" })], next_cursor: undefined });

    const second = mount("/sessions");
    await userEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Retried 1")).toBeTruthy();
    second.unmount();

    mount("/sessions");
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    await act(async () => {
      useAppStore.getState().noteReconnect();
    });
    expect(await screen.findByText("Reconnected 1")).toBeTruthy();
  });
});
