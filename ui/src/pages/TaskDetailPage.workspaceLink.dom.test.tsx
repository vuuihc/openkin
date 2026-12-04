// @vitest-environment jsdom
import { useSyncExternalStore, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Approval, Task, TaskEvent, TaskUsage, UserQuestion } from "../api/client";
import type { Machine } from "../lib/devices";
import { liveResources } from "../api/liveResources";
import { setLocale, t } from "../i18n";
import { useAppStore } from "../store/appStore";
import Markdown from "../components/Markdown";
import TaskDetailPage from "./TaskDetailPage";

const ANSWER_WITH_TABLE = "Here is the summary:\n\n| Metric | Detail | Source |\n| --- | --- | --- |\n| Latency | 12ms | bench-run-01-super-long-identifier |";

type PendingSnap = { loaded: boolean; error: unknown; loading: boolean; data: { approvals: Approval[]; questions: UserQuestion[] } };

const store = vi.hoisted(() => {
  const defaultUsage: TaskUsage = {
    task_id: "task-1", tokens_in: 1200, tokens_out: 400, cost_usd: 0.012, request_count: 2,
    reasoning_output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cache_eligible_input_tokens: 0,
    cache_status: "reported", cache_coverage: 1, model_subtotals: [], cost_source_subtotals: [],
  };
  const listeners = new Set<() => void>();
  const state = {
    version: 0, loaded: true, task: null as Task | null, events: [] as TaskEvent[], error: null as unknown, deleted: false,
    pendingLoaded: true, approvals: [] as Approval[], questions: [] as UserQuestion[],
    pendingSnap: { loaded: true, error: null, loading: false, data: { approvals: [], questions: [] } } as PendingSnap,
    wide: true, machines: [] as Machine[], markdown: "", usage: defaultUsage as TaskUsage | null, panelPickPath: "src/picked.ts",
  };
  const notify = () => {
    state.pendingSnap = { loaded: state.pendingLoaded, error: null, loading: false, data: { approvals: state.approvals, questions: state.questions } };
    state.version += 1;
    for (const l of listeners) l();
  };
  return {
    state,
    subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    version: () => state.version,
    setDetail(next: { loaded?: boolean; task?: Task | null; events?: TaskEvent[]; error?: unknown; deleted?: boolean }) {
      if (next.loaded !== undefined) state.loaded = next.loaded;
      if ("task" in next) state.task = next.task ?? null;
      if (next.events !== undefined) state.events = next.events;
      if ("error" in next) state.error = next.error;
      if (next.deleted !== undefined) state.deleted = next.deleted;
      notify();
    },
    setPending(next: { loaded?: boolean; approvals?: Approval[]; questions?: UserQuestion[] }) {
      if (next.loaded !== undefined) state.pendingLoaded = next.loaded;
      if (next.approvals !== undefined) state.approvals = next.approvals;
      if (next.questions !== undefined) state.questions = next.questions;
      notify();
    },
    reset() {
      Object.assign(state, {
        loaded: true, task: null, events: [], error: null, deleted: false, pendingLoaded: true,
        approvals: [], questions: [], wide: true, machines: [], markdown: "", usage: defaultUsage, panelPickPath: "src/picked.ts",
      });
      notify();
    },
  };
});

const baseTask = {
  id: "task-1", title: "Fix the login bug", status: "succeeded", agent: "kin", cwd: "/work/alpha",
  prompt: "fix it", tokens_in: 0, tokens_out: 0, event_epoch: 0, created_at: 1,
} as unknown as Task;

const api = vi.hoisted(() => ({
  getTaskUsage: vi.fn(async () => store.state.usage), approveToolCall: vi.fn(async () => ({})),
  denyToolCall: vi.fn(async () => ({})), answerUserQuestion: vi.fn(async () => ({})),
}));

vi.mock("../api/useLiveResources", () => ({
  useTaskResource: (id: string) => {
    useSyncExternalStore(store.subscribe, store.version, store.version);
    return {
      loaded: store.state.loaded, error: store.state.error, id,
      data: {
        task: store.state.task ?? (store.state.loaded && !store.state.deleted ? { ...baseTask, id } : null),
        events: store.state.loaded ? store.state.events : [],
        deleted: store.state.deleted,
      },
    };
  },
  usePendingResources: () => {
    useSyncExternalStore(store.subscribe, store.version, store.version);
    return store.state.pendingSnap;
  },
}));
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  const never = () => new Promise<never>(() => {});
  return {
    ...actual, isAuthenticated: () => true, listAgents: async () => [], getTaskUsage: () => api.getTaskUsage(),
    getTaskLimitWait: never, listQueuedPrompts: never, listWorkerSteps: async () => [],
    approveToolCall: api.approveToolCall, denyToolCall: api.denyToolCall, answerUserQuestion: api.answerUserQuestion,
    searchWorkspaceFiles: async () => [],
  };
});
vi.mock("../hooks/useMachines", () => ({
  useMachines: () => {
    useSyncExternalStore(store.subscribe, store.version, store.version);
    return { machines: store.state.machines, loading: false, failed: false };
  },
}));
vi.mock("../hooks/useMinWidth", () => ({ useMinWidth: (px: number) => (px < 1600 ? store.state.wide : false) }));
vi.mock("../hooks/useMediaQuery", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useMediaQuery")>()),
  useCoarsePointer: () => false,
}));
vi.mock("../components/mobile/MobileHeader", () => ({
  default: ({ title, trailing }: { title?: string; trailing?: ReactNode }) => <div data-testid="mobile-header">{title}{trailing}</div>,
  MobileHeaderButton: ({ label, onClick, children }: { label?: string; onClick?: () => void; children?: ReactNode }) => (
    <button type="button" aria-label={label} onClick={onClick}>{children}</button>
  ),
}));
vi.mock("../components/chat/Composer", () => ({
  default: ({ initialValue = "", footer }: { initialValue?: string; footer?: ReactNode }) => (
    <div data-testid="composer" data-draft={initialValue}>{footer}</div>
  ),
}));
vi.mock("../components/chat/ChatStream", () => ({
  default: ({ pendingSlots, trailing }: { pendingSlots?: Record<string, ReactNode>; trailing?: ReactNode }) => (
    <div data-testid="chat-stream">
      {store.state.markdown && <Markdown text={store.state.markdown} />}
      {Object.values(pendingSlots ?? {})}{trailing}
    </div>
  ),
}));
vi.mock("../components/workspace/WorkspacePanel", () => ({
  default: (props: {
    openPath?: string | null; openNonce?: number; showListNonce?: number; selectedWorkspaceId?: string | null;
    surface?: "files" | "pr" | "publish"; prPane?: ReactNode; publishPane?: ReactNode;
    onSelectPath?: (p: string) => void; onSelectWorkspace?: (id: string) => void;
    onOpenPr?: () => void; onShowFiles?: () => void; onOpenPublish?: () => void; onClose?: () => void;
  }) => (
    <div data-testid="workspace-panel" data-surface={props.surface ?? "files"} data-open-path={props.openPath ?? ""}
      data-open-nonce={String(props.openNonce ?? 0)} data-show-list-nonce={String(props.showListNonce ?? 0)}
      data-selected-workspace={props.selectedWorkspaceId ?? ""}>
      <button type="button" onClick={() => props.onSelectPath?.(store.state.panelPickPath)}>pick-file</button>
      <button type="button" onClick={() => props.onSelectPath?.(".")}>pick-root</button>
      <button type="button" onClick={() => props.onSelectWorkspace?.("ws-snap")}>pick-snap</button>
      <button type="button" onClick={() => props.onOpenPr?.()}>tab-pr</button>
      <button type="button" onClick={() => props.onShowFiles?.()}>tab-files</button>
      {props.onOpenPublish && <button type="button" onClick={() => props.onOpenPublish?.()}>tab-publish</button>}
      <button type="button" onClick={() => props.onClose?.()}>close-panel</button>
      {props.surface === "pr" ? props.prPane : props.surface === "publish" ? props.publishPane : null}
    </div>
  ),
}));
vi.mock("../components/pr/PullRequestPanel", () => ({
  default: ({ onClose }: { onClose?: () => void }) => <div data-testid="pr-pane"><button type="button" onClick={onClose}>close-pr</button></div>,
}));
vi.mock("../components/pr/PublishPanel", () => ({
  default: ({ onRowChanged }: { onRowChanged?: () => void }) => <div data-testid="publish-pane"><button type="button" onClick={onRowChanged}>refresh-publish</button></div>,
}));

let resizeCbs: ResizeObserverCallback[] = [];
class ResizeObserverStub {
  constructor(cb: ResizeObserverCallback) { resizeCbs.push(cb); }
  observe() {} unobserve() {} disconnect() {}
}
const reportColumnWidth = (width: number) => act(() => {
  for (const cb of resizeCbs) cb([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
});

type IoRecord = { root: Element | Document | null; target: Element; cb: IntersectionObserverCallback };
let ioRecords: IoRecord[] = [];
class IntersectionObserverStub {
  cb: IntersectionObserverCallback;
  root: Element | Document | null;
  constructor(cb: IntersectionObserverCallback, init?: IntersectionObserverInit) { this.cb = cb; this.root = init?.root ?? null; }
  observe = (target: Element) => { ioRecords.push({ root: this.root, target, cb: this.cb }); };
  unobserve() {}
  disconnect = () => { ioRecords = ioRecords.filter((r) => r.cb !== this.cb); };
}

function LocationProbe() { const loc = useLocation(); return <div data-testid="loc">{`${loc.pathname}${loc.search}`}</div>; }
const makeApproval = (id: string, path = "a.ts", createdAt = 1): Approval => ({
  id, task_id: "task-1", kind: "tool_use", payload: { tool_name: "write_file", input: { path } },
  decision: "pending", created_at: createdAt,
} as unknown as Approval);

const renderPage = (url = "/tasks/task-1", active = true) => {
  window.history.replaceState({ idx: 0, usr: null, key: "init" }, "", url);
  return render(
    <BrowserRouter>
      <LocationProbe />
      <Routes><Route path="/tasks/:id" element={<TaskDetailPage taskId="task-1" active={active} />} /></Routes>
    </BrowserRouter>,
  );
};

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  resizeCbs = [];
  ioRecords = [];
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("IntersectionObserver", IntersectionObserverStub);
  Element.prototype.scrollIntoView = vi.fn();
  store.reset();
  useAppStore.setState({ shownPanel: null, toasts: [], wsStatus: "connected" });
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("workspace & PR panel URL and history", () => {
  it("opens, closes, pops/forwards history, drops stale file, and keeps inactive panes isolated", async () => {
    const view = renderPage("/tasks/task-1?file=stale.ts");
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1"));
    expect(screen.queryByTestId("workspace-panel")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: t("workspace.title") }));
    expect(screen.getByTestId("workspace-panel").getAttribute("data-surface")).toBe("files");
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?panel=files");

    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1"));
    expect(screen.queryByTestId("workspace-panel")).toBeNull();

    act(() => window.history.forward());
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?panel=files"));
    expect(screen.getByTestId("workspace-panel").getAttribute("data-surface")).toBe("files");

    fireEvent.click(screen.getByText("close-panel"));
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1"));
    expect(screen.queryByTestId("workspace-panel")).toBeNull();

    view.unmount();
    renderPage("/tasks/task-1?panel=files&file=a.ts", false);
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?panel=files&file=a.ts");
    expect(useAppStore.getState().shownPanel).toBeNull();
  });

  it.each(["../etc/passwd", "/etc/passwd", "a\\b", "javascript:alert(1)", "a.ts "])(
    "strips unsafe deep-linked file %s while opening files panel",
    (badFile) => {
      renderPage(`/tasks/task-1?panel=files&file=${encodeURIComponent(badFile)}`);
      expect(screen.getByTestId("workspace-panel").getAttribute("data-open-path")).toBe("");
      expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?panel=files");
    },
  );

  it("switches files / PR / publish surfaces while remembering file path and handling selections", () => {
    const refreshSpy = vi.spyOn(liveResources, "refreshTask").mockResolvedValue(undefined);
    store.state.machines = [{ id: "m-remote", name: "Studio", isSelf: false, online: true, agents: [] } as unknown as Machine];
    store.setDetail({ loaded: true, task: { ...baseTask, executing_device_id: "m-remote" } as Task });
    renderPage("/tasks/task-1?panel=pr&file=a.ts");

    const panel = () => screen.getByTestId("workspace-panel");
    expect(panel().getAttribute("data-surface")).toBe("pr");
    expect(screen.getByTestId("pr-pane")).toBeTruthy();

    fireEvent.click(screen.getByText("tab-files"));
    expect(panel().getAttribute("data-surface")).toBe("files");
    expect(panel().getAttribute("data-open-path")).toBe("a.ts");
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?panel=files&file=a.ts");

    store.state.panelPickPath = "dir/with spaces.ts";
    fireEvent.click(screen.getByText("pick-file"));
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?panel=files&file=dir/with%20spaces.ts");

    fireEvent.click(screen.getByText("pick-snap"));
    expect(panel().getAttribute("data-selected-workspace")).toBe("ws-snap");
    fireEvent.click(screen.getByText("pick-file"));
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?panel=files");

    fireEvent.click(screen.getByText("pick-root"));
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?panel=files");

    fireEvent.click(screen.getByText("tab-publish"));
    expect(panel().getAttribute("data-surface")).toBe("publish");
    fireEvent.click(screen.getByText("refresh-publish"));
    expect(refreshSpy).toHaveBeenCalledWith("task-1", true);
  });

  it("opens repo-relative approval files cleanly and rejects outside-workspace paths", () => {
    store.setPending({ approvals: [makeApproval("ap-in", "a.ts", 1), makeApproval("ap-out", "/outside/secret.ts", 2)] });
    renderPage("/tasks/task-1");
    expect(screen.getByText(t("workspace.outsideWorkspace"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "a.ts" }));
    expect(screen.getByTestId("workspace-panel").getAttribute("data-open-path")).toBe("a.ts");
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?panel=files&file=a.ts");
  });
});

describe("?focus= pending card targeting", () => {
  it("focuses named pending card, retries refused focus, and preserves sibling params", async () => {
    const origFocus = HTMLElement.prototype.focus;
    let attempts = 0;
    HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) {
      if (this.getAttribute("data-pending-id") === "ap-named") {
        attempts += 1;
        if (attempts < 2) return;
      }
      origFocus.call(this, options);
    };
    try {
      store.setPending({ approvals: [makeApproval("ap-old", "a.ts", 1), makeApproval("ap-named", "b.ts", 2)] });
      renderPage("/tasks/task-1?keep=1&focus=ap-named");
      const card = document.querySelector('[data-pending-id="ap-named"]') as HTMLElement;
      await waitFor(() => expect(document.activeElement).toBe(card));
      expect(attempts).toBeGreaterThanOrEqual(2);
      expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1?keep=1");
    } finally {
      HTMLElement.prototype.focus = origFocus;
    }
  });

  it("waits for loaded feeds, calls refreshPending once for gone targets, and yields when inactive", async () => {
    const refreshPending = vi.spyOn(liveResources, "refreshPending").mockResolvedValue(undefined);
    store.setPending({ loaded: false, approvals: [] });
    const view = renderPage("/tasks/task-1?focus=ap-gone", false);
    expect(refreshPending).not.toHaveBeenCalled();

    view.rerender(
      <BrowserRouter>
        <LocationProbe />
        <Routes><Route path="/tasks/:id" element={<TaskDetailPage taskId="task-1" active={true} />} /></Routes>
      </BrowserRouter>,
    );
    expect(refreshPending).not.toHaveBeenCalled();

    act(() => store.setPending({ loaded: true }));
    await waitFor(() => expect(refreshPending).toHaveBeenCalledWith(true));
    expect(refreshPending).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId("loc").textContent).toBe("/tasks/task-1"));
  });
});

describe("approval dock & intersection", () => {
  it("hides pinned bottom Approve button only while the oldest pending approval card intersects", () => {
    store.setPending({ approvals: [makeApproval("ap-1", "a.ts", 1), makeApproval("ap-2", "b.ts", 2)] });
    renderPage("/tasks/task-1");
    const dockApprove = () => screen.getAllByRole("button", { name: t("chat.approve") }).find((b) => !b.closest("[data-pending-id]"));
    expect(dockApprove()).toBeTruthy();

    const record = ioRecords.find((r) => r.target.getAttribute("data-pending-id") === "ap-1")!;
    act(() => record.cb([{ target: record.target, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(dockApprove()).toBeUndefined();
    act(() => record.cb([{ target: record.target, isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver));
    expect(dockApprove()).toBeTruthy();
  });
});

describe("layout density, quality contracts & transient errors", () => {
  it("renders usage footer, file count header, responsive ActionSheet widths, markdown overflow, and zero passive leaks", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("unexpected fetch")));
    vi.stubGlobal("fetch", fetchSpy);
    const lsSpy = vi.spyOn(Storage.prototype, "getItem");
    const events: TaskEvent[] = [
      { task_id: "task-1", event_epoch: 0, seq: 1, ts: 1, type: "tool_use", payload: { name: "write_file", input: { file_path: "src/a.ts" } } },
      { task_id: "task-1", event_epoch: 0, seq: 2, ts: 2, type: "tool_use", payload: { name: "edit_file", input: { file_path: "src/b.ts" } } },
    ] as unknown as TaskEvent[];
    store.state.markdown = ANSWER_WITH_TABLE;
    store.setDetail({ loaded: true, task: baseTask, events });

    renderPage("/tasks/task-1");
    await waitFor(() => expect(screen.getByRole("button", { name: new RegExp(t("usage.taskSummary")) })).toBeTruthy());
    expect(screen.getAllByTestId("composer")).toHaveLength(1);
    expect(screen.getByRole("button", { name: t("workspace.title") }).textContent).toContain("2");
    const table = screen.getByRole("table");
    expect(table.className).toContain("min-w-max");
    expect(table.closest(".overflow-x-auto")).not.toBeNull();

    reportColumnWidth(520);
    expect(screen.queryByRole("button", { name: t("task.share") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("task.sessionActions") }));
    const dialog = screen.getByRole("dialog", { name: t("task.sessionActions") });
    for (const label of [t("task.share"), t("workspace.title"), t("pr.title"), t("task.archiveSession"), t("task.deleteSession"), "alpha"]) {
      expect(within(dialog).getByText(new RegExp(label))).toBeTruthy();
    }
    reportColumnWidth(727);
    expect(screen.getByRole("button", { name: t("task.share") })).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(lsSpy.mock.calls.some(([k]) => /token|secret|password|key/i.test(String(k)))).toBe(false);
  });

  it("shows and clears transient detail errors, and offline hides duplicate alert while preserving draft & approval card", () => {
    localStorage.setItem("kin_followup_draft:task-1", JSON.stringify({ prompt: "unsent draft", attachments: [] }));
    store.setPending({ approvals: [makeApproval("ap-only", "a.ts", 1)] });
    store.setDetail({ loaded: false, task: baseTask, error: new Error("detail hiccup") });
    renderPage("/tasks/task-1");
    expect(screen.getByRole("alert").textContent).toContain("detail hiccup");
    act(() => store.setDetail({ loaded: true, error: null }));
    expect(screen.queryByRole("alert")).toBeNull();

    act(() => useAppStore.setState({ wsStatus: "disconnected" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByTestId("composer")[0].getAttribute("data-draft")).toBe("unsent draft");
    expect(document.querySelector('[data-pending-id="ap-only"]')).not.toBeNull();
    expect(screen.getByTestId("chat-stream")).toBeTruthy();
  });
});
