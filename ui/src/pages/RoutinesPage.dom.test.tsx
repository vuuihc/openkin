// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoutine, getRoutine, listRoutineRuns, listRoutines, patchRoutine, type Routine } from "../api/client";
import type { WSMessage } from "../api/contract";
import { setLocale } from "../i18n";
import { routineForm, routinePatch } from "../lib/routineEdit";
import { getKeyedScroll, setKeyedScroll } from "../lib/sessionScroll";
import RoutinesPage from "./RoutinesPage";

const mocks = vi.hoisted(() => ({
  pushToast: vi.fn(),
  reconnectGen: 0,
  machines: [] as Array<{ isSelf: boolean; id: string; label: string; online: boolean; roots: unknown[] }>,
  loading: false,
  failed: false,
  wsListeners: new Set<(message: WSMessage) => void>(),
}));

vi.mock("../hooks/useMachines", () => ({
  useMachines: () => ({ machines: mocks.machines, agents: [], loading: mocks.loading, failed: mocks.failed, refresh: vi.fn() }),
}));
vi.mock("../hooks/useRoutinePreview", () => ({ useRoutinePreview: () => null }));
vi.mock("../hooks/useSlowHint", () => ({ useSlowHint: () => false }));
vi.mock("../api/client", () => ({
  ApiError: class ApiError extends Error {
    constructor(public status: number, message: string) { super(message); }
  },
  createRoutine: vi.fn(),
  deleteRoutine: vi.fn(),
  getRoutine: vi.fn(),
  isAuthenticated: () => true,
  isTerminal: () => true,
  listRoutineRuns: vi.fn(async () => ({ routines: [], runs: [], has_more: false })),
  listRoutines: vi.fn(async () => ({ routines: [], next_cursor: "", has_more: false })),
  listTasks: vi.fn(async () => []),
  markAllRoutineRunsRead: vi.fn(),
  markRoutineRunRead: vi.fn(),
  patchRoutine: vi.fn(),
  runRoutineNow: vi.fn(),
}));
vi.mock("../store/appStore", () => ({
  subscribeWS: (listener: (m: WSMessage) => void) => {
    mocks.wsListeners.add(listener);
    return () => mocks.wsListeners.delete(listener);
  },
  useAppStore: (selector: (s: unknown) => unknown) => selector({ pushToast: mocks.pushToast, reconnectGen: mocks.reconnectGen, auth: { status: "ok" } }),
}));
const tr = (key: string) => key;
const emptyList: never[] = [];
vi.mock("../i18n/react", () => ({ useT: () => tr }));
vi.mock("../lib/devices", () => ({ catalogFor: () => emptyList, isRemoteDevice: (id: string) => id !== "self" && !!id, pathWithin: () => false }));
vi.mock("../lib/routineRecurrence", () => ({
  describeRoutineRule: () => "", localTimeZone: () => "UTC", parseRoutineRule: () => null, serializeRoutineRule: () => null,
}));
vi.mock("../components/Skeleton", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/Skeleton")>()),
  SlowConnectHint: () => null,
}));
vi.mock("../lib/routineEdit", () => ({ routineForm: vi.fn(), routinePatch: vi.fn(), routineTitle: () => "" }));
vi.mock("../lib/routineStatus", () => ({ routineStatusLabel: () => "" }));
vi.mock("../lib/agentModels", () => ({ modelsForAgent: () => emptyList }));
vi.mock("../lib/permissionMode", () => ({ getDraftPermissionMode: () => "default", normalizePermissionMode: (m: string) => m }));
vi.mock("../lib/sessionScroll", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/sessionScroll")>();
  return { ...actual, getKeyedScroll: vi.fn(actual.getKeyedScroll) };
});
vi.mock("../components/chat/CwdPicker", () => ({
  default: (p: { cwd: string; onChange: (v: string) => void }) => <input aria-label="cwd" value={p.cwd} onChange={(e) => p.onChange(e.target.value)} />,
}));
vi.mock("../components/chat/ModelPicker", () => ({ default: () => null }));
vi.mock("../components/chat/PermissionModePicker", () => ({
  default: (p: { value: string; disabled?: boolean; onChange: (m: "default" | "accept_edits" | "yolo") => void }) => (
    <div data-testid="permission-mode" data-value={p.value}>
      <button type="button" disabled={p.disabled} onClick={() => p.onChange("yolo")}>choose-yolo</button>
    </div>
  ),
}));
vi.mock("../components/routine/RoutineScheduleFields", () => ({
  default: (p: { intervalSecs: number; disabled?: boolean; onIntervalChange: (v: number) => void }) => (
    <div data-testid="routine-interval" data-value={String(p.intervalSecs)}>
      <button type="button" disabled={p.disabled} onClick={() => p.onIntervalChange(3600)}>choose-hourly</button>
    </div>
  ),
  defaultNextRunLocal: () => "", parseLocalDateTime: () => null, toLocalInputValue: () => "",
}));
vi.mock("../components/ui/SheetSelect", () => ({
  default: (p: { label: string; value: string; options: Array<{ id: string; label: string }>; display?: string; onChange: (id: string) => void }) => (
    <div data-testid={`select-${p.label}`} data-value={p.value}>
      <span data-testid={`select-${p.label}-current`}>{p.display ?? p.options.find((o) => o.id === p.value)?.label ?? p.value}</span>
      {p.options.map((o) => (
        <button key={o.id} type="button" data-testid={`select-${p.label}-option-${o.id}`} onClick={() => p.onChange(o.id)}>{o.label}</button>
      ))}
    </div>
  ),
}));

type Entry = string | { pathname: string; search?: string; state?: unknown };
type Page = { routines: Routine[]; next_cursor?: string; has_more: boolean };
type Router = ReturnType<typeof createMemoryRouter>;

function renderApp(initial: Entry) {
  const router = createMemoryRouter(
    [
      { path: "/routines", element: <RoutinesPage /> },
      { path: "/sessions", element: <div data-testid="runs-destination">sessions</div> },
      { path: "/other", element: <p>elsewhere</p> },
    ],
    { initialEntries: [initial] },
  );
  return { router, ...render(<RouterProvider router={router} />) };
}

const locationOf = (router: Router) => router.state.location.pathname + router.state.location.search;
const paramsOf = (router: Router) => new URLSearchParams(router.state.location.search);
const machineValue = () => screen.getByTestId("select-machine.title").getAttribute("data-value");
const machineOption = (id: string) => screen.getByTestId(`select-machine.title-option-${id}`);
const statusOption = (id: string) => screen.getByTestId(`select-routines.filterStatus-option-${id}`);
const directoryOption = (id: string) => screen.getByTestId(`select-routines.filterDirectory-option-${id}`);
const scrollerOf = (view: ReturnType<typeof renderApp>) => view.container.firstElementChild as HTMLElement;
const rowOf = (title: string) => screen.getByText(title).closest("li")!;
const standardMachines = () => [
  { isSelf: true, id: "self-1", label: "Local node", online: true, roots: [] },
  { isSelf: false, id: "dev-a", label: "Test node A", online: true, roots: [] },
  { isSelf: false, id: "dev-b", label: "Test node B", online: true, roots: [] },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const routine = (id: string, title: string, overrides: Partial<Routine> = {}): Routine => ({
  id, cwd: "/tmp/kin", agent: "codex", model: "", permission_mode: "default", prompt: "check things",
  interval_secs: 86400, enabled: true, next_due_at: Date.now() + 60_000, consec_failures: 0,
  created_at: Date.now(), title, missed_run_policy: "skip", lane: "default", recurrence: "", ...overrides,
});
const page = (routines: Routine[], next_cursor = "", has_more = false): Page => ({ routines, next_cursor, has_more });
const rows = (count: number) => Array.from({ length: count }, (_, i) => routine(`r${i}`, `Routine ${i}`));
const navigate = (router: Router, to: string | number) => act(async () => { await (typeof to === "number" ? router.navigate(to) : router.navigate(to)); });
const openCreateForm = () => fireEvent.click(screen.getAllByRole("button", { name: "routines.createEntry" })[0]);
const fillCreateDraft = (prompt: string, cwd = "/work/alpha") => {
  fireEvent.change(screen.getByLabelText("routines.promptLabel"), { target: { value: prompt } });
  fireEvent.change(screen.getByLabelText("cwd"), { target: { value: cwd } });
};

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  mocks.machines = standardMachines();
  mocks.loading = false;
  mocks.failed = false;
  mocks.wsListeners.clear();
  mocks.pushToast.mockClear();
  mocks.reconnectGen = 0;
  vi.mocked(listRoutines).mockReset().mockResolvedValue(page([]));
  vi.mocked(listRoutineRuns).mockReset().mockResolvedValue({ routines: [], runs: [], has_more: false });
  vi.mocked(createRoutine).mockReset();
  vi.mocked(patchRoutine).mockReset().mockReturnValue(Promise.resolve(routine("r1", "updated")));
  vi.mocked(getRoutine).mockReset().mockImplementation(async (id) => routine(id, "Full original", { prompt: "The whole stored prompt" }));
  vi.mocked(routineForm).mockImplementation((v) => ({
    title: v.title, prompt: v.prompt, cwd: v.cwd, agent: v.agent, model: v.model ?? "",
    permissionMode: v.permission_mode, intervalSecs: v.interval_secs,
    conversationMode: v.conversation_mode === "fresh" ? "fresh" : "continue",
    rule: null, nextRunMs: v.next_due_at, ruleZone: null,
  }));
  vi.mocked(routinePatch).mockReturnValue({ title: "stale edit" });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RoutinesPage machine selection and history", () => {
  it("handles cold/warm/offline taps, switches, missing device fallback, history back/forward, and clears draft across machines", async () => {
    mocks.machines = [];
    mocks.loading = true;
    const { router } = renderApp("/routines");
    await navigate(router, "/routines?device=dev-b");
    await waitFor(() => expect(machineValue()).toBe("dev-b"));

    mocks.machines = standardMachines();
    mocks.loading = false;
    await navigate(router, "/routines?device=dev-a");
    await waitFor(() => expect(machineValue()).toBe("dev-a"));

    openCreateForm();
    fireEvent.change(screen.getByLabelText("routines.titleLabel"), { target: { value: "old machine draft" } });
    await navigate(router, "/routines?device=dev-b");
    await waitFor(() => expect(machineValue()).toBe("dev-b"));
    openCreateForm();
    expect((screen.getByLabelText("routines.titleLabel") as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getAllByRole("button", { name: "routines.cancel" })[0]);

    fireEvent.click(machineOption("dev-a"));
    await waitFor(() => expect(machineValue()).toBe("dev-a"));
    await navigate(router, -1);
    await waitFor(() => expect(locationOf(router)).toBe("/routines?device=dev-b"));
    await navigate(router, 1);
    await waitFor(() => expect(locationOf(router)).toBe("/routines?device=dev-a"));
    cleanup();

    const missing = renderApp("/routines?device=missing");
    await waitFor(() => expect(locationOf(missing.router)).toBe("/routines?device=dev-a"));
    expect(machineValue()).toBe("dev-a");
  });
});

describe("KIN-CONTRACT-001: /routines points at the one run list", () => {
  it("links to /sessions without reading a run feed and keeps the inline runs link until lg two-column width", async () => {
    vi.mocked(listRoutines).mockResolvedValue(page([routine("r1", "Morning review")]));
    const { router } = renderApp("/routines?device=dev-a");
    fireEvent.click(await screen.findByRole("button", { name: "routines.openRoutine" }));
    const links = await screen.findAllByRole("link", { name: "routines.viewRunsFor" });
    for (const link of links) expect(link.getAttribute("href")).toBe("/sessions?routine=r1");
    expect(links.filter((l) => l.closest("aside") === null)[0].parentElement?.className).toContain("lg:hidden");
    expect(links.filter((l) => l.closest("aside") !== null)[0].closest("aside")?.className).toContain("lg:block");

    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(listRoutineRuns).not.toHaveBeenCalled();
    for (const absent of ["routines.runsPanelTitle", "routines.feedSection", "routines.emptyFeed"]) expect(screen.queryByText(absent)).toBeNull();

    await userEvent.click(links[0]);
    await waitFor(() => expect(locationOf(router)).toBe("/sessions?routine=r1"));
  });
});

describe("KIN-ROUTINE-001 bounded reads and complete editing", () => {
  it("clips root scroller and opens/saves full stored routine without reading run feed", async () => {
    const full = routine("r1", "Complete original", { prompt: "Do not truncate this prompt", next_due_at: 60000 });
    vi.mocked(listRoutines).mockResolvedValue(page([{ ...full, prompt: "" }]));
    vi.mocked(getRoutine).mockResolvedValue(full);
    vi.mocked(routinePatch).mockReturnValue(null);
    const { container } = renderApp("/routines?device=dev-a");
    expect(container.firstElementChild?.className).toContain("overflow-x-hidden");
    await screen.findByText("Complete original");
    fireEvent.click(screen.getByRole("button", { name: /routines.editRoutine/ }));
    expect(await screen.findByDisplayValue("Do not truncate this prompt")).toBeTruthy();
    expect(getRoutine).toHaveBeenCalledWith("r1", "dev-a");
    expect(listRoutineRuns).not.toHaveBeenCalledWith(10, "dev-a", "", "r1");
    fireEvent.click(screen.getByRole("button", { name: "routines.save" }));
    await waitFor(() => expect(routinePatch).toHaveBeenCalledWith(full, expect.objectContaining({ prompt: "Do not truncate this prompt" })));
  });

  it("does not combine an old cursor with a pending refresh query", async () => {
    const refreshed = deferred<Page>();
    vi.mocked(listRoutines).mockImplementation(async (o) =>
      o?.q === "refresh" ? refreshed.promise : page([routine("r1", "Original routine")], "old", true),
    );
    renderApp("/routines?device=dev-a");
    await screen.findByText("Original routine");
    fireEvent.change(screen.getByRole("textbox", { name: "routines.searchPlaceholder" }), { target: { value: "refresh" } });
    await waitFor(() => expect(listRoutines).toHaveBeenCalledWith({ limit: 100, q: "refresh" }, "dev-a"));
    fireEvent.click(screen.getByRole("button", { name: "routines.loadMore" }));
    expect(vi.mocked(listRoutines).mock.calls.some(([o]) => o?.cursor === "old" && o?.q === "refresh")).toBe(false);
    await act(async () => { refreshed.resolve(page([routine("r2", "Refreshed routine")], "new", true)); await refreshed.promise; });
    await screen.findByText("Refreshed routine");
    expect(screen.queryByText("Original routine")).toBeNull();
  });

  it.each(["reject", "resolve"] as const)("drops a stale older routine page %s after a first-page refresh", async (outcome) => {
    const older = deferred<Page>();
    const refreshed = deferred<Page>();
    vi.mocked(listRoutines).mockImplementation(async (o) =>
      o?.cursor === "old" ? older.promise : o?.q === "refresh" ? refreshed.promise : page([routine("r1", "Original routine")], "old", true),
    );
    renderApp("/routines?device=dev-a");
    await screen.findByText("Original routine");
    fireEvent.click(screen.getByRole("button", { name: "routines.loadMore" }));
    expect(screen.getByRole("button", { name: "tree.loadingMore" })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "routines.searchPlaceholder" }), { target: { value: "refresh" } });
    await act(async () => { refreshed.resolve(page([routine("r2", "Refreshed routine")], "new", true)); await refreshed.promise; });
    await screen.findByText("Refreshed routine");

    await act(async () => {
      if (outcome === "reject") { older.reject(new Error("stale routine failure")); await expect(older.promise).rejects.toThrow("stale routine failure"); }
      else { older.resolve(page([routine("r0", "Stale older routine")], "stale", true)); await older.promise; }
    });
    expect(screen.queryByText("Stale older routine")).toBeNull();
    expect(mocks.pushToast).not.toHaveBeenCalledWith("stale routine failure", "error");
    fireEvent.click(await screen.findByRole("button", { name: "routines.loadMore" }));
    await waitFor(() => expect(listRoutines).toHaveBeenLastCalledWith({ limit: 100, cursor: "new", q: "refresh" }, "dev-a"));
  });

  it("never lets late detail replace a newer create draft or invent a prompt on failure", async () => {
    const detail = deferred<Routine>();
    vi.mocked(getRoutine).mockReturnValueOnce(detail.promise);
    vi.mocked(listRoutines).mockResolvedValue(page([routine("r1", "Original")]));
    renderApp("/routines?device=dev-a");
    fireEvent.click(await screen.findByRole("button", { name: /routines.editRoutine/ }));
    openCreateForm();
    fireEvent.change(await screen.findByLabelText("routines.promptLabel"), { target: { value: "Keep this newer draft" } });
    await screen.findByRole("button", { name: "routines.createAndOpen" });
    await act(async () => detail.resolve(routine("r1", "Old", { prompt: "Old original" })));
    expect(screen.getByDisplayValue("Keep this newer draft")).toBeTruthy();
    expect(screen.queryByDisplayValue("Old original")).toBeNull();
    cleanup();

    vi.mocked(getRoutine).mockRejectedValueOnce(new Error("detail unavailable"));
    vi.mocked(listRoutines).mockResolvedValue(page([{ ...routine("r1", "Original"), prompt: "" }]));
    renderApp("/routines?device=dev-a");
    fireEvent.click(await screen.findByRole("button", { name: /routines.editRoutine/ }));
    await waitFor(() => expect(getRoutine).toHaveBeenCalledWith("r1", "dev-a"));
    expect(screen.queryByLabelText("routines.promptLabel")).toBeNull();
    expect(screen.getByText("Original")).toBeTruthy();
  });

  it("drops stale A create, detail, and edit after A -> B -> A and resets per-machine permission/cadence drafts", async () => {
    const firstCreate = deferred<Routine>();
    const secondCreate = deferred<Routine>();
    vi.mocked(createRoutine).mockReturnValueOnce(firstCreate.promise).mockReturnValueOnce(secondCreate.promise);
    const { router } = renderApp("/routines?device=dev-a");
    await waitFor(() => expect(machineValue()).toBe("dev-a"));

    openCreateForm();
    fireEvent.click(screen.getByRole("button", { name: "choose-yolo" }));
    fireEvent.click(screen.getByRole("button", { name: "choose-hourly" }));
    fillCreateDraft("old view prompt", "/tmp/old");
    fireEvent.click(screen.getByRole("button", { name: "routines.createAndOpen" }));
    await waitFor(() => expect(createRoutine).toHaveBeenCalledTimes(1));

    await navigate(router, "/routines?device=dev-b");
    await waitFor(() => expect(machineValue()).toBe("dev-b"));
    await navigate(router, "/routines?device=dev-a");
    await waitFor(() => expect(machineValue()).toBe("dev-a"));

    openCreateForm();
    expect(screen.getByTestId("permission-mode").getAttribute("data-value")).toBe("default");
    expect(screen.getByTestId("routine-interval").getAttribute("data-value")).toBe("86400");
    fillCreateDraft("current view prompt", "/tmp/current");
    fireEvent.click(screen.getByRole("button", { name: "routines.createAndOpen" }));
    await waitFor(() => expect(createRoutine).toHaveBeenCalledTimes(2));

    await act(async () => { firstCreate.resolve(routine("old-routine", "stale create", { cwd: "/tmp/old" })); await firstCreate.promise; });
    expect(screen.queryByText("stale create")).toBeNull();
    expect((screen.getByRole("button", { name: "routines.createAndOpen" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { secondCreate.resolve(routine("current-routine", "current create", { cwd: "/tmp/current" })); await secondCreate.promise; });
    await screen.findByText("current create");
    cleanup();

    const firstDetail = deferred<Routine>();
    const edit = deferred<Routine>();
    vi.mocked(getRoutine).mockReturnValueOnce(firstDetail.promise).mockImplementation(async (id, d = "") =>
      d === "dev-a" ? routine(id, "Full A", { prompt: "Full A prompt", cwd: "/work/a" }) : routine(id, "Full B", { prompt: "Full B prompt", cwd: "/work/b" }),
    );
    vi.mocked(listRoutines).mockImplementation(async (_o, d = "dev-a") => page([routine(`routine-${d}`, `${d.toUpperCase()} title`)]));
    vi.mocked(patchRoutine).mockReturnValueOnce(edit.promise);

    const view2 = renderApp("/routines?device=dev-a");
    fireEvent.click(await screen.findByRole("button", { name: /routines.editRoutine/ }));
    await waitFor(() => expect(getRoutine).toHaveBeenCalledWith("routine-dev-a", "dev-a"));
    await navigate(view2.router, "/routines?device=dev-b");
    await screen.findByText("DEV-B title");
    fireEvent.click(screen.getByRole("button", { name: /routines.editRoutine/ }));
    await screen.findByDisplayValue("Full B prompt");
    await navigate(view2.router, "/routines?device=dev-a");
    await screen.findByText("DEV-A title");
    fireEvent.click(screen.getByRole("button", { name: /routines.editRoutine/ }));
    await screen.findByDisplayValue("Full A prompt");

    await act(async () => firstDetail.resolve(routine("routine-a", "Stale A", { prompt: "Stale A prompt", cwd: "/work/stale" })));
    expect(screen.getByDisplayValue("Full A prompt")).toBeTruthy();
    expect(screen.queryByDisplayValue("Stale A prompt")).toBeNull();
    expect((screen.getByLabelText("cwd") as HTMLInputElement).value).toBe("/work/a");

    fireEvent.click(screen.getByRole("button", { name: "routines.save" }));
    await waitFor(() => expect(patchRoutine).toHaveBeenCalledTimes(1));
    await navigate(view2.router, "/routines?device=dev-b");
    await waitFor(() => expect(machineValue()).toBe("dev-b"));
    await navigate(view2.router, "/routines?device=dev-a");
    await screen.findByText("DEV-A title");
    await act(async () => { edit.resolve(routine("routine-dev-a", "stale edit")); await edit.promise; });
    expect(screen.getByText("DEV-A title")).toBeTruthy();
    expect(screen.queryByText("stale edit")).toBeNull();
  });

  it.each([
    { mode: "create" as const, label: "routines.promptLabel", value: "unfinished draft" },
    { mode: "edit" as const, label: "routines.titleLabel", value: "Changed title" },
  ])("asks before a $mode draft is dropped by a machine switch", async ({ mode, label, value }) => {
    if (mode === "edit") vi.mocked(listRoutines).mockResolvedValue(page([routine("routine-1", "Morning review")]));
    renderApp("/routines?device=dev-a");
    await waitFor(() => expect(machineValue()).toBe("dev-a"));
    if (mode === "create") openCreateForm();
    else { await screen.findByText("Morning review"); fireEvent.click(screen.getByRole("button", { name: /routines.editRoutine/ })); }
    fireEvent.change(await screen.findByLabelText(label), { target: { value } });

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(machineOption("dev-b"));
    expect(confirm).toHaveBeenCalledWith("routines.discardConfirm");
    expect(machineValue()).toBe("dev-a");
    expect(screen.getByDisplayValue(value)).toBeTruthy();

    confirm.mockReturnValue(true);
    fireEvent.click(machineOption("dev-b"));
    await waitFor(() => expect(machineValue()).toBe("dev-b"));
    expect(screen.queryByDisplayValue(value)).toBeNull();
  });
});

describe("RoutinesPage own-machine hint and shared facade", () => {
  it("points at this machine's routines when empty remote, and stays quiet when empty or already on self", async () => {
    vi.mocked(listRoutines).mockImplementation(async (_p, d) =>
      d === "self" ? page([routine("own-1", "Own one")]) : page([]),
    );
    const { router } = renderApp("/routines?device=dev-b");
    expect(await screen.findByText("routines.ownMachineHasRoutines")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "routines.ownMachineView" }));
    await waitFor(() => expect(locationOf(router)).toBe("/routines?device=self"));
    await screen.findByText("Own one");
    expect(screen.queryByText("routines.ownMachineHasRoutines")).toBeNull();
    cleanup();

    vi.mocked(listRoutines).mockResolvedValue(page([]));
    renderApp("/routines?device=dev-b");
    await waitFor(() => expect(listRoutines).toHaveBeenCalledWith({ limit: 100 }, "self"));
    expect(screen.queryByText("routines.ownMachineHasRoutines")).toBeNull();
    cleanup();

    vi.mocked(listRoutines).mockClear();
    renderApp("/routines?device=self");
    await waitFor(() => expect(listRoutines).toHaveBeenCalled());
    expect(vi.mocked(listRoutines).mock.calls.filter(([p, d]) => d === "self" && !("q" in (p ?? {})))).toHaveLength(0);
  });

  it("keeps one filled primary on the empty-state create and retry on the facade", async () => {
    vi.mocked(listRoutines).mockResolvedValueOnce(page([routine("r1", "Only routine")]));
    const withRoutines = renderApp("/routines?device=dev-a");
    await screen.findByText("Only routine");
    expect(withRoutines.container.querySelectorAll(".kin-btn-primary")).toHaveLength(0);
    cleanup();

    let failing = true;
    vi.mocked(listRoutines).mockImplementation(async (_p, d) => {
      if (d === "dev-a" && failing) { failing = false; throw new Error("boom"); }
      return page([]);
    });
    const empty = renderApp("/routines?device=dev-a");
    const retry = await screen.findByRole("button", { name: "routines.retry" });
    expect(retry.classList.contains("kin-btn")).toBe(true);
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("button", { name: "routines.retry" })).toBeNull());
    await screen.findByText("routines.emptyList");
    const primaries = empty.container.querySelectorAll(".kin-btn-primary");
    expect(primaries).toHaveLength(1);
    expect(primaries[0].textContent).toBe("routines.createEntry");
    fireEvent.click(primaries[0]);
    expect(await screen.findByRole("button", { name: "routines.createAndOpen" })).toBeTruthy();
  });
});

describe("RoutinesPage filters", () => {
  it.each([
    { name: "paused sends enabled=false", rows: [routine("alpha", "Alpha", { enabled: false })], pick: () => fireEvent.click(statusOption("paused")), param: ["status", "paused"] as const, expected: { enabled: false }, absent: ["cwd", "outcome"] },
    { name: "failed sends outcome=failed", rows: [routine("broken", "Broken", { last_outcome: "failed" })], pick: () => fireEvent.click(statusOption("failed")), param: ["status", "failed"] as const, expected: { outcome: "failed" }, absent: ["enabled"] },
    { name: "directory sends cwd", rows: [routine("alpha", "Alpha", { cwd: "/work/alpha" }), routine("beta", "Beta", { cwd: "/work/beta" })], pick: () => fireEvent.click(directoryOption("/work/alpha")), param: ["cwd", "/work/alpha"] as const, expected: { cwd: "/work/alpha" }, absent: ["enabled", "outcome"] },
  ])("$name without unrelated filter params", async ({ rows: initial, pick, param, expected, absent }) => {
    vi.mocked(listRoutines).mockResolvedValue(page(initial));
    const { router } = renderApp("/routines?device=dev-a");
    await screen.findByText(initial[0].title!);
    pick();
    await waitFor(() => expect(paramsOf(router).get(param[0])).toBe(param[1]));
    expect(paramsOf(router).get("device")).toBe("dev-a");
    await waitFor(() => {
      const call = vi.mocked(listRoutines).mock.calls.find(([o]) => Object.entries(expected).every(([k, v]) => (o as Record<string, unknown>)?.[k] === v));
      expect(call?.[1]).toBe("dev-a");
      for (const key of absent) expect(call?.[0]).not.toHaveProperty(key);
    });
  });

  it("paginates inside active filters, drops stale pages on filter change, applies URL filters, and clears filtered empty", async () => {
    vi.mocked(listRoutines).mockImplementation(async (o) =>
      o?.cursor === "p1" ? page([routine("older", "Older paused", { enabled: false })])
        : o?.cwd === "/work/alpha" && o?.enabled === false ? page([routine("first", "First paused", { enabled: false })], "p1", true)
        : o?.enabled === false ? page([routine("paused", "Paused only", { enabled: false })])
        : o?.cursor === "a1" ? page([routine("old", "Old all row")])
        : page([routine("alpha", "Alpha", { cwd: "/work/alpha" })], "a1", true),
    );
    renderApp("/routines?device=dev-a&status=paused&cwd=/work/alpha");
    await screen.findByText("First paused");
    fireEvent.click(screen.getByRole("button", { name: "routines.loadMore" }));
    await screen.findByText("Older paused");
    const call = vi.mocked(listRoutines).mock.calls.find(([o]) => o?.cursor === "p1");
    expect(call?.[0]).toMatchObject({ enabled: false, cwd: "/work/alpha" });
    expect(call?.[0]).not.toHaveProperty("outcome");
    cleanup();

    const { router } = renderApp("/routines?device=dev-a");
    await screen.findByText("Alpha");
    fireEvent.click(screen.getByRole("button", { name: "routines.loadMore" }));
    await screen.findByText("Old all row");
    fireEvent.click(statusOption("paused"));
    await waitFor(() => expect(paramsOf(router).get("status")).toBe("paused"));
    await screen.findByText("Paused only");
    expect(screen.queryByText("Old all row")).toBeNull();
    cleanup();
    vi.mocked(listRoutines).mockClear();

    renderApp("/routines?device=dev-a&status=weird");
    await screen.findByText("Alpha");
    expect(vi.mocked(listRoutines).mock.calls.some(([o]) => o?.enabled != null || o?.outcome != null)).toBe(false);
    cleanup();

    let paused = false;
    vi.mocked(listRoutines).mockImplementation(async (o) =>
      o?.enabled === true ? page(paused ? [] : [routine("alpha", "Alpha")]) : page([]),
    );
    vi.mocked(patchRoutine).mockImplementation(async () => { paused = true; return routine("alpha", "Alpha", { enabled: false }); });
    const filtered = renderApp("/routines?device=dev-a&status=enabled&cwd=/work/alpha");
    await screen.findByText("Alpha");
    fireEvent.click(within(rowOf("Alpha")).getByRole("button", { name: "routines.pause" }));
    await waitFor(() => expect(screen.queryByText("Alpha")).toBeNull());
    const block = screen.getByText("routines.filterEmpty").parentElement as HTMLElement;
    expect(within(block).queryByRole("button", { name: "routines.createEntry" })).toBeNull();
    fireEvent.click(within(block).getByRole("button", { name: "routines.filterClear" }));
    await waitFor(() => expect(paramsOf(filtered.router).get("status")).toBeNull());
    fireEvent.click(statusOption("paused"));
    fireEvent.click(machineOption("dev-b"));
    await waitFor(() => expect(paramsOf(filtered.router).get("device")).toBe("dev-b"));
    expect(paramsOf(filtered.router).get("cwd")).toBeNull();
  });
});

describe("RoutinesPage created routine arrival", () => {
  it("marks location.state.createdId once after scroll restore, marks inline create, and clears unknown ids", async () => {
    const pending = deferred<Page>();
    vi.mocked(listRoutines).mockReturnValue(pending.promise);
    setKeyedScroll("routines:self", 600);
    const { router } = renderApp({ pathname: "/routines", search: "?device=self", state: { createdId: "r-2" } });
    const scroller = document.querySelector<HTMLElement>(".kin-scroll")!;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 2000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 400 });
    const revealAt: number[] = [];
    vi.mocked(Element.prototype.scrollIntoView).mockImplementation(function (this: Element) {
      revealAt.push((this.closest(".kin-scroll") as HTMLElement | null)?.scrollTop ?? -1);
    });

    await waitFor(() => expect(router.state.location.state).toBeNull());
    await act(async () => { pending.resolve(page([routine("r-1", "One"), routine("r-2", "Two")])); await pending.promise; });
    await waitFor(() => expect(rowOf("Two").getAttribute("data-just-created")).toBe("true"));
    expect(rowOf("One").hasAttribute("data-just-created")).toBe(false);
    expect(revealAt).toEqual([600]);
    expect(vi.mocked(getKeyedScroll).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(Element.prototype.scrollIntoView).mock.invocationCallOrder[0]);

    await navigate(router, "/other");
    await screen.findByText("elsewhere");
    await navigate(router, -1);
    await screen.findByText("Two");
    expect(document.querySelector('[data-just-created="true"]')).toBeNull();
    cleanup();

    vi.mocked(listRoutines).mockResolvedValue(page([routine("r-1", "One")]));
    vi.mocked(createRoutine).mockResolvedValue(routine("r-new", "Fresh"));
    renderApp("/routines");
    await screen.findByText("One");
    openCreateForm();
    fillCreateDraft("fresh prompt");
    fireEvent.click(screen.getByRole("button", { name: "routines.createAndOpen" }));
    await screen.findByText("Fresh");
    expect(rowOf("Fresh").getAttribute("data-just-created")).toBe("true");
  });

  it.each([undefined, "r-gone"])("marks nothing when createdId is %s", async (createdId) => {
    vi.mocked(listRoutines).mockResolvedValue(page([routine("r-1", "One")]));
    const { router } = renderApp(createdId ? { pathname: "/routines", state: { createdId } } : "/routines");
    await screen.findByText("One");
    await waitFor(() => expect(router.state.location.state ?? null).toBeNull());
    expect(document.querySelector('[data-just-created="true"]')).toBeNull();
    expect(vi.mocked(Element.prototype.scrollIntoView)).not.toHaveBeenCalled();
  });
});

describe("RoutinesPage scroll preservation and approval clearance", () => {
  const VIEWPORT = 600;
  let contentHeight = 2000;
  const tops = new WeakMap<Element, number>();

  beforeEach(() => {
    contentHeight = 2000;
    Object.defineProperties(HTMLElement.prototype, {
      scrollHeight: { configurable: true, get: () => contentHeight },
      clientHeight: { configurable: true, get: () => VIEWPORT },
      scrollTop: {
        configurable: true,
        get(this: HTMLElement) { return tops.get(this) ?? 0; },
        set(this: HTMLElement, value: number) { tops.set(this, Number(value) || 0); },
      },
    });
    vi.mocked(listRoutines).mockResolvedValue(page(rows(20)));
  });

  afterEach(() => {
    for (const key of ["scrollHeight", "clientHeight", "scrollTop"]) Reflect.deleteProperty(HTMLElement.prototype, key);
  });

  it("restores per-machine scroll across remounts, in-place switches, retries, and clamps short lists", async () => {
    setKeyedScroll("routines:dev-b", 300);
    const view = renderApp("/routines?device=dev-a");
    await screen.findByText("Routine 0");
    scrollerOf(view).scrollTop = 480;
    fireEvent.scroll(scrollerOf(view));

    const pendingB = deferred<Page>();
    vi.mocked(listRoutines).mockReturnValueOnce(pendingB.promise);
    await navigate(view.router, "/routines?device=dev-b");
    scrollerOf(view).scrollTop = 0;
    fireEvent.scroll(scrollerOf(view));
    expect(getKeyedScroll("routines:dev-b")).toBe(300);
    await act(async () => { pendingB.resolve(page(rows(20))); await pendingB.promise; });
    await waitFor(() => expect(scrollerOf(view).scrollTop).toBe(300));

    await navigate(view.router, "/routines?device=dev-a");
    await waitFor(() => expect(scrollerOf(view).scrollTop).toBe(480));
    view.unmount();

    const remount = renderApp("/routines?device=dev-a");
    await screen.findByText("Routine 0");
    await waitFor(() => expect(scrollerOf(remount).scrollTop).toBe(480));
    remount.unmount();

    contentHeight = 120;
    vi.mocked(listRoutines).mockResolvedValue(page(rows(3)));
    setKeyedScroll("routines:dev-a", 99999);
    const short = renderApp("/routines?device=dev-a");
    await screen.findByText("Routine 0");
    expect(scrollerOf(short).scrollTop).toBe(0);
    cleanup();

    contentHeight = 2000;
    vi.useFakeTimers();
    try {
      vi.mocked(listRoutines).mockResolvedValue(page(rows(20))).mockRejectedValueOnce(new Error("machine asleep"));
      setKeyedScroll("routines:dev-a", 480);
      const retry = renderApp("/routines?device=dev-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByText("machine asleep")).toBeTruthy();
      expect(scrollerOf(retry).scrollTop).toBe(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
      expect(scrollerOf(retry).scrollTop).toBe(480);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["back", "tab"] as const)("restores via %s from the runs destination without touching another machine's place", async (way) => {
    setKeyedScroll("routines:dev-b", 300);
    const view = renderApp("/routines?device=dev-a");
    await screen.findByText("Routine 0");
    scrollerOf(view).scrollTop = 480;
    fireEvent.scroll(scrollerOf(view));

    fireEvent.click(screen.getAllByRole("button", { name: "routines.openRoutine" })[0]);
    fireEvent.click((await screen.findAllByRole("link", { name: "routines.viewRunsFor" }))[0]);
    await screen.findByTestId("runs-destination");

    await navigate(view.router, way === "back" ? -1 : "/routines?device=dev-a");
    await screen.findByText("Routine 0");
    await waitFor(() => expect(scrollerOf(view).scrollTop).toBe(480));
    expect(getKeyedScroll("routines:dev-b")).toBe(300);
  });

  it("reserves the phone approval strip clearance on the scroller and in CSS", async () => {
    const view = renderApp("/routines?device=dev-a");
    await screen.findByText("Routine 0");
    const list = scrollerOf(view);
    expect(list.classList.contains("phone-footer-clearance")).toBe(true);
    expect(list.classList.contains("phone-approval-clearance")).toBe(true);
    const css = readFileSync(join(process.cwd(), "src/index.css"), "utf8");
    const rule = css.match(/@media \(max-width: 767\.98px\)\s*\{\s*\.phone-approval-clearance\s*\{([^}]*)\}/);
    expect(rule?.[1]).toMatch(/padding-bottom:\s*max\(\s*var\(--phone-footer-clearance\)[\s\S]*var\(--approval-strip-height,\s*0px\)[\s\S]*var\(--approval-strip-bottom,\s*0px\)\s*\+\s*8px/);
  });
});
