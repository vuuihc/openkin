// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import SessionList from "./SessionList";
import { setLocale } from "../../i18n";
import { getTaskOrder, setBucketOrder } from "../../lib/taskOrder";
import { setTaskPinned } from "../../lib/taskPins";
import { setSessionFold } from "../../lib/sessionFolds";
import { IMPORTED_BUCKET_PREFIX } from "../../lib/phoneSessionBuckets";
import { resetPhoneNavigation } from "../../lib/phoneNavigation";
import { type Machine } from "../../lib/devices";
import {
  listAgentSessionsPage,
  listProjects,
  listTasks,
  type AgentSession,
  type Project,
  type Task,
} from "../../api/client";

const fixtures = vi.hoisted(() => ({
  tasks: [] as Task[],
  projects: [] as Project[],
  sessions: [] as AgentSession[],
  machines: [
    { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
  ] as Machine[],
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
    listAgentSessionsPage: vi.fn(async () => ({ items: fixtures.sessions, next_cursor: undefined })),
    listProjects: vi.fn(async () => fixtures.projects),
    listTasks: vi.fn(async () => []),
  };
});

vi.mock("../../hooks/useMachines", () => ({
  useMachines: () => ({ machines: fixtures.machines, loading: false, failed: false }),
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

function makeTask(id: string, cwd = "/work/alpha", extra: Partial<Task> = {}): Task {
  return {
    id,
    title: id,
    cwd,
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

function makeProject(id: string, name: string, roots: string[]): Project {
  return {
    id,
    name,
    mode: "ship",
    status: "active",
    created_at: 1,
    updated_at: 1,
    last_active_at: 1,
    roots,
  };
}

function makeSession(id: string, extra: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    agent_id: "claude",
    external_ref: id,
    title: id,
    cwd: "/work/alpha",
    status: "idle",
    first_seen_at: 1,
    last_seen_at: 1,
    updated_at: 1,
    linked: false,
    ...extra,
  };
}

function mount(shell: "sidebar" | "page" = "page", path = "/sessions") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SessionList shell={shell} />
    </MemoryRouter>,
  );
}

const rowEl = (id: string) => document.querySelector<HTMLElement>(`[data-session-row="${id}"]`)!;
const rowIds = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-session-row]")).map(
    (el) => el.dataset.sessionRow ?? "",
  );

function mockRowRects(heights = 48) {
  const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const id = this.dataset?.sessionRow;
    if (id) {
      const idx = rowIds().indexOf(id);
      const top = Math.max(0, idx) * heights;
      return { top, bottom: top + heights, height: heights, left: 0, right: 320, width: 320, x: 0, y: top, toJSON: () => ({}) };
    }
    return { top: 0, bottom: 0, height: 0, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON: () => ({}) };
  });
  return spy;
}

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  resetPhoneNavigation();
  viewport("fine");
  vi.clearAllMocks();
  fixtures.tasks = [];
  fixtures.projects = [];
  fixtures.sessions = [];
  fixtures.machines = [
    { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
  ];
  vi.mocked(listProjects).mockImplementation(async () => fixtures.projects);
  vi.mocked(listAgentSessionsPage).mockImplementation(async () => ({ items: fixtures.sessions, next_cursor: undefined }));
  vi.mocked(listTasks).mockImplementation(async () => []);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("SessionList keyboard & pointer drag reordering", () => {
  it("moves rows via Alt+ArrowDown/Up keeping focus, handles 10-row slice boundary, and disables reorder when searching or archived", async () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      makeTask(`a-${i + 1}`, "/work/alpha", { created_at: 100 - i }),
    );
    fixtures.tasks = many;

    const first = mount("page");
    expect(rowIds().slice(0, 10)).toHaveLength(10);
    rowEl("a-1").focus();
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(rowIds()[0]).toBe("a-2");
    expect(rowIds()[1]).toBe("a-1");
    expect(document.activeElement).toBe(rowEl("a-1"));
    expect(getTaskOrder()["/work/alpha"]?.slice(0, 3)).toEqual(["a-2", "a-1", "a-3"]);

    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(rowIds()[0]).toBe("a-1");
    expect(document.activeElement).toBe(rowEl("a-1"));

    // Move across the 10-row visible slice boundary via Show all (12) -> move a-10 down past a-11
    await userEvent.click(screen.getByRole("button", { name: "Show all (12)" }));
    rowEl("a-10").focus();
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(getTaskOrder()["/work/alpha"]?.indexOf("a-10")).toBe(10);
    first.unmount();

    // Disabled under ?search=alpha or ?scope=archived, and tooltip/aria-label match state
    for (const path of ["/sessions?search=a", "/sessions?scope=archived"]) {
      fixtures.tasks = [
        makeTask("a-1", "/work/alpha", { archived_at: path.includes("archived") ? 9 : undefined, created_at: 2 }),
        makeTask("a-2", "/work/alpha", { archived_at: path.includes("archived") ? 9 : undefined, created_at: 1 }),
      ];
      const view = mount("page", path);
      const r1 = rowEl("a-1");
      expect(r1.getAttribute("title") ?? "").not.toContain("Alt+");
      expect(r1.getAttribute("aria-label") ?? "").not.toContain("Alt+");
      r1.focus();
      await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
      expect(rowIds()).toEqual(["a-1", "a-2"]);
      view.unmount();
    }

    // Active imported row has no reorder hint, whereas active task does
    fixtures.tasks = [makeTask("a-1", "/work/alpha", { created_at: 10 })];
    fixtures.sessions = [makeSession("imp-1", { cwd: "/work/imp", updated_at: 5 })];
    setSessionFold(`mac-1::${IMPORTED_BUCKET_PREFIX}mac-1`, true);
    mount("page");
    expect(rowEl("a-1").getAttribute("title")).toContain("Alt+");
    expect((await screen.findByRole("button", { name: /imp-1/ })).getAttribute("title") ?? "").not.toContain("Alt+");
  });

  it("long-presses 600ms to drag, prevents touchmove, blocks cross-project drop, persists drop, and reverts on pointercancel", async () => {
    viewport("coarse", false);
    fixtures.tasks = [
      makeTask("a-1", "/work/alpha", { created_at: 40 }),
      makeTask("a-2", "/work/alpha", { created_at: 30 }),
      makeTask("b-1", "/work/beta", { created_at: 20 }),
    ];
    fixtures.sessions = [
      makeSession("imp-1", {
        external_ref: "ext-imp-1",
        title: "Imported chat",
        cwd: "/work/imp",
        updated_at: 10,
      }),
    ];
    setSessionFold("mac-1::/work/alpha", true);
    setSessionFold("mac-1::/work/beta", true);
    setSessionFold(`mac-1::${IMPORTED_BUCKET_PREFIX}mac-1`, true);

    mount("page");
    await screen.findByText("Imported chat");
    mockRowRects(48);
    vi.useFakeTimers();

    // 1. Long-press 600ms starts [data-dragging] (not sheet), blocks touchmove, and pointercancel reverts
    const r1 = rowEl("a-1");
    fireEvent.pointerDown(r1, { pointerType: "touch", pointerId: 1, clientX: 20, clientY: 10 });
    act(() => { vi.advanceTimersByTime(600); });
    expect(r1.closest("[data-dragging]")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();

    const tm = new Event("touchmove", { cancelable: true, bubbles: true });
    r1.dispatchEvent(tm);
    expect(tm.defaultPrevented).toBe(true);

    fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 75 });
    expect(rowIds().slice(0, 2)).toEqual(["a-2", "a-1"]);
    fireEvent.pointerCancel(window, { pointerId: 1 });
    expect(rowIds().slice(0, 3)).toEqual(["a-1", "a-2", "b-1"]);
    expect(getTaskOrder()["/work/alpha"]).toBeUndefined();

    // 2. Drag past beta doesn't cross buckets, and pointerup persists order within /work/alpha
    fireEvent.pointerDown(rowEl("a-1"), { pointerType: "touch", pointerId: 2, clientX: 20, clientY: 10 });
    act(() => { vi.advanceTimersByTime(600); });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 20, clientY: 160 });
    expect(rowIds()).toEqual(["a-2", "a-1", "b-1", "imp-1"]);
    fireEvent.pointerUp(window, { pointerId: 2 });
    expect(getTaskOrder()["/work/alpha"]).toEqual(["a-2", "a-1"]);

    // 3. Imported row cannot start drag on long-press
    const imp = document.querySelector<HTMLElement>('[data-session-row="imp-1"]') ??
      screen.getByRole("button", { name: /imp-1/ });
    fireEvent.pointerDown(imp, { pointerType: "touch", pointerId: 3, clientX: 20, clientY: 170 });
    act(() => { vi.advanceTimersByTime(600); });
    expect(imp.closest("[data-dragging]")).toBeNull();
  });
});

describe("SessionList Restore time order controls", () => {
  it("shows reset only when a bucket has stored order, clears only target bucket across fine/coarse/remote/Pinned/No-project, and focuses heading on Enter", async () => {
    fixtures.machines = [
      { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
      { id: "studio-1", label: "Studio", isSelf: false, online: true, roots: [], agents: [] },
    ];
    fixtures.projects = [makeProject("p-alpha", "Project Alpha", ["/work/alpha"])];
    fixtures.tasks = [
      makeTask("pin-1", "/work/other", { created_at: 50 }),
      makeTask("a-1", "/work/alpha", { created_at: 40 }),
      makeTask("u-1", "", { created_at: 30 }),
      makeTask("r-1", "/work/remote", { executing_device_id: "studio-1", created_at: 20 }),
    ];
    setTaskPinned("pin-1", true);

    // Unordered: no Restore time order button rendered
    const noneView = mount("page");
    await screen.findByRole("button", { name: "Project Alpha" });
    expect(screen.queryByRole("button", { name: "Restore time order" })).toBeNull();
    noneView.unmount();

    // Fine pointer: stored orders for __pinned__, __unassigned__, /work/alpha, /work/remote
    setBucketOrder("__pinned__", ["pin-1"]);
    setBucketOrder("__unassigned__", ["u-1"]);
    setBucketOrder("/work/alpha", ["a-1"]);
    setBucketOrder("/work/remote", ["r-1"]);

    const fineView = mount("page");
    await screen.findByRole("button", { name: "Project Alpha" });
    const resetBtns = screen.getAllByRole("button", { name: "Restore time order" });
    expect(resetBtns.length).toBe(4);
    for (const b of resetBtns) {
      expect(b.className).toContain("h-6");
      expect(b.className).toContain("w-6");
      expect(b.getAttribute("title")).toBe("Restore time order");
    }

    // Pressing Enter on Pinned reset clears ONLY __pinned__ and focuses Pinned heading
    const pinnedReset = resetBtns[0]!;
    pinnedReset.focus();
    await userEvent.keyboard("{Enter}");
    expect(getTaskOrder().__pinned__).toBeUndefined();
    expect(getTaskOrder().__unassigned__).toEqual(["u-1"]);
    expect(getTaskOrder()["/work/alpha"]).toEqual(["a-1"]);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Pinned$/ })),
    );

    // Clear /work/remote does not clear __unassigned__ or /work/alpha
    await userEvent.click(screen.getAllByRole("button", { name: "Restore time order" }).at(-1)!);
    expect(getTaskOrder()["/work/remote"]).toBeUndefined();
    expect(getTaskOrder().__unassigned__).toEqual(["u-1"]);
    fineView.unmount();

    // Coarse pointer: Project Alpha offers Restore time order inside Project actions sheet; non-project shows inline "Restore" button h-11
    viewport("coarse", false);
    const coarseView = mount("page");
    const coarseResets = await screen.findAllByRole("button", { name: "Restore time order" });
    expect(coarseResets[0]!.className).toContain("h-11");
    expect(coarseResets[0]!.textContent).toContain("Restore");
    expect(coarseResets[0]!.querySelector("svg")).toBeTruthy();

    await userEvent.click(screen.getAllByRole("button", { name: "Project actions" })[0]!);
    const actionsDialog = await screen.findByRole("dialog");
    await userEvent.click(within(actionsDialog).getByRole("button", { name: "Restore time order" }));
    expect(getTaskOrder()["/work/alpha"]).toBeUndefined();
    expect(getTaskOrder().__unassigned__).toEqual(["u-1"]);
    coarseView.unmount();
  });
});

describe("SessionList multi-select toolbar, entry, exit focus, and keyboard navigation", () => {
  it("enters selection via Select or Shift+Enter, uses wrap icon toolbar, avoids focus steal on batch actions, and restores focus once on Exit", async () => {
    fixtures.tasks = [
      makeTask("t1", "/work/alpha", { created_at: 30 }),
      makeTask("t2", "/work/alpha", { created_at: 20 }),
      makeTask("t3", "/work/alpha", { created_at: 10 }),
    ];

    viewport("coarse", false);
    const first = mount("page");
    const r1 = rowEl("t1");

    // Row menu "Select" enters selection toolbar with flex-wrap & h-11 w-11 icon-only actions
    await userEvent.click(within(r1.parentElement!.parentElement!).getByRole("button", { name: "More" }));
    await userEvent.click(await screen.findByRole("button", { name: "Select" }));

    const toolbar = document.querySelector<HTMLElement>("[data-selection-toolbar]")!;
    expect(toolbar).toBeTruthy();
    expect(toolbar.className).toContain("flex-wrap");
    expect(within(toolbar).getByText("1 selected")).toBeTruthy();
    expect(within(toolbar).getByRole("checkbox", { name: "Select all" })).toBeTruthy();
    for (const label of ["Pin", "Archive", "Delete"]) {
      const btn = within(toolbar).getByRole("button", { name: label });
      expect(btn.className).toContain("h-11");
      expect(btn.className).toContain("w-11");
      expect(btn.textContent).toBe("");
    }
    const cancel = within(toolbar).getByRole("button", { name: "Cancel" });
    expect(cancel.className).toContain("h-11");
    expect(cancel.getAttribute("title")).toBe("Cancel");

    // Holding inside selection mode toggles selection instead of dragging
    vi.useFakeTimers();
    fireEvent.pointerDown(rowEl("t2"), { pointerType: "touch", pointerId: 4, clientX: 20, clientY: 60 });
    act(() => { vi.advanceTimersByTime(600); });
    expect(rowEl("t2").closest("[data-dragging]")).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 4 });
    vi.useRealTimers();

    // Keyboard: Enter toggles, ArrowDown/Up move focus, Cancel exits restoring focus one-shot
    rowEl("t2").focus();
    await userEvent.keyboard("{Enter}");
    expect(within(toolbar).getByText("2 selected")).toBeTruthy();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(rowEl("t3"));
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(rowEl("t2"));

    await userEvent.click(cancel);
    await waitFor(() => expect(document.querySelector("[data-selection-toolbar]")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(rowEl("t1")));

    // Shift+Enter enters selection, Escape exits returning focus, Exit selection from row-menu returns focus
    rowEl("t1").focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(document.querySelector("[data-selection-toolbar]")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(rowEl("t1")));

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await userEvent.click(within(rowEl("t1").parentElement!.parentElement!).getByRole("button", { name: "More" }));
    await userEvent.click(await screen.findByRole("button", { name: "Exit selection" }));
    await waitFor(() => expect(document.activeElement).toBe(rowEl("t1")));

    // Rerendering after exit does not steal focus away from another control
    const filterBtn = screen.getByRole("button", { name: "Filter" });
    filterBtn.focus();
    fixtures.tasks = [...fixtures.tasks, makeTask("t4", "/work/alpha", { created_at: 5 })];
    first.rerender(
      <MemoryRouter initialEntries={["/sessions"]}>
        <SessionList shell="page" />
      </MemoryRouter>,
    );
    expect(document.activeElement).toBe(filterBtn);

    // Long press on a fresh row starts drag, NOT selection mode
    vi.useFakeTimers();
    fireEvent.pointerDown(rowEl("t4"), { pointerType: "touch", pointerId: 1, clientX: 20, clientY: 10 });
    act(() => { vi.advanceTimersByTime(600); });
    expect(rowEl("t4").closest("[data-dragging]")).toBeTruthy();
    expect(document.querySelector("[data-selection-toolbar]")).toBeNull();
    fireEvent.pointerCancel(window, { pointerId: 1 });
    vi.useRealTimers();

    // Select all + Pin clears selection without stealing focus to rows
    rowEl("t1").focus();
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    const tb2 = document.querySelector<HTMLElement>("[data-selection-toolbar]")!;
    const selectAllBox = within(tb2).getByRole("checkbox", { name: "Select all" });
    await userEvent.click(selectAllBox);
    expect(within(tb2).getByText("4 selected")).toBeTruthy();
    await userEvent.click(within(tb2).getByRole("button", { name: "Pin" }));
    await waitFor(() => expect(document.querySelector("[data-selection-toolbar]")).toBeNull());
    expect(document.activeElement?.hasAttribute("data-session-row")).toBe(false);
  });
});
