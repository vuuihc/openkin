// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import SessionList from "./SessionList";
import SessionsHeader from "../mobile/SessionsHeader";
import { setLocale } from "../../i18n";
import { clearDraftPrompt, getDraftCwd, getDraftMachine, setDraftPrompt } from "../../lib/draftChat";
import { listUrlFor, resetPhoneNavigation } from "../../lib/phoneNavigation";
import { forgetDeviceNewReturn, forgetPlaceReturn } from "../../lib/placeReturn";
import { setSessionFold } from "../../lib/sessionFolds";
import { IMPORTED_BUCKET_PREFIX } from "../../lib/phoneSessionBuckets";
import { type Machine } from "../../lib/devices";
import {
  listAgentSessionsPage,
  listProjects,
  listTasks,
  type AgentSession,
  type OnePager,
  type Project,
  type Task,
} from "../../api/client";

const fixtures = vi.hoisted(() => ({
  tasks: [] as Task[],
  error: null as Error | null,
  pageFull: false,
  projects: [] as Project[],
  sessions: [] as AgentSession[],
  sessionsReject: false,
  taskListCalls: [] as Array<{ limit?: number; routineId?: string }>,
  listTasksImpl: async () => [] as Task[],
  machines: [
    { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
  ] as Machine[],
  machinesFailed: false,
  onePagers: {} as Record<string, OnePager>,
}));

vi.mock("../../api/useLiveResources", () => ({
  useTaskList: (params?: { limit?: number; routineId?: string }) => {
    fixtures.taskListCalls.push(params ?? {});
    return {
      data: fixtures.tasks,
      loaded: true,
      error: fixtures.error,
      pageFull: fixtures.pageFull,
      loading: false,
    };
  },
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
    listAgentSessionsPage: vi.fn(async () => {
      if (fixtures.sessionsReject) throw new Error("agent sessions unavailable");
      return { items: fixtures.sessions, next_cursor: undefined };
    }),
    listTasks: vi.fn(() => fixtures.listTasksImpl()),
    listProjects: vi.fn(async () => fixtures.projects),
    ensureProject: vi.fn(async () => ({ id: "p", name: "alpha" })),
    getOnePager: vi.fn(async (id: string) =>
      fixtures.onePagers[id] ?? { project_id: id, markdown: "", updated_at: 1 },
    ),
  };
});

vi.mock("../../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: fixtures.machines,
    loading: false,
    failed: fixtures.machinesFailed,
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

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function mount(shell: "sidebar" | "page" = "sidebar", path = "/sessions", withHeader = false) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/sessions"
          element={
            <>
              {withHeader ? <SessionsHeader /> : null}
              <SessionList shell={shell} />
              <LocationProbe />
            </>
          }
        />
        <Route path="/new" element={<LocationProbe />} />
        <Route path="/tasks/:id" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

const loc = () => screen.getByTestId("location").textContent ?? "";

/** Read the built source: every raw button must carry its one-line reason. */
function rawButtonsWithoutReason(sourceText: string): number[] {
  const lines = sourceText.split("\n");
  const bad: number[] = [];
  lines.forEach((line, index) => {
    if (!line.includes("<button")) return;
    const above = lines.slice(Math.max(0, index - 8), index).join("\n");
    if (!above.includes("eslint-disable-next-line kin/no-raw-button")) bad.push(index + 1);
  });
  return bad;
}

const source = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  clearDraftPrompt();
  forgetPlaceReturn();
  forgetDeviceNewReturn();
  resetPhoneNavigation();
  viewport("fine");
  vi.clearAllMocks();
  fixtures.tasks = [];
  fixtures.error = null;
  fixtures.pageFull = false;
  fixtures.projects = [];
  fixtures.sessions = [];
  fixtures.sessionsReject = false;
  fixtures.taskListCalls = [];
  fixtures.listTasksImpl = async () => [];
  fixtures.machines = [
    { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
  ];
  fixtures.machinesFailed = false;
  fixtures.onePagers = {};
  vi.mocked(listProjects).mockImplementation(async () => fixtures.projects);
  vi.mocked(listAgentSessionsPage).mockImplementation(async () => {
    if (fixtures.sessionsReject) throw new Error("agent sessions unavailable");
    return { items: fixtures.sessions, next_cursor: undefined };
  });
  vi.mocked(listTasks).mockImplementation(() => fixtures.listTasksImpl());
});

afterEach(() => {
  clearDraftPrompt();
});

describe("SessionList controls, retries, source guard, and URL persistence", () => {
  it("puts Load older chats and both error retries on the shared Button", async () => {
    fixtures.tasks = [makeTask("alpha-1")];
    fixtures.pageFull = true;
    let resolvePage: (page: Task[]) => void = () => {};
    fixtures.listTasksImpl = () => new Promise<Task[]>((resolve) => { resolvePage = resolve; });

    const paged = mount("sidebar");
    const control = screen.getByRole("button", { name: "Load older chats" });
    expect(control.className).toContain("kin-btn");
    expect(control.className).not.toContain("kin-btn-primary");
    expect(control.className).toContain("text-kin-muted!");

    await userEvent.click(control);
    await waitFor(() => expect(listTasks).toHaveBeenCalledTimes(1));
    const busy = screen.getByRole<HTMLButtonElement>("button", { name: "Loading older chats…" });
    expect(busy.disabled).toBe(true);
    expect(busy.className).toContain("kin-btn");
    resolvePage([]);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Loading older chats…" })).toBeNull());
    paged.unmount();

    fixtures.pageFull = false;
    fixtures.tasks = [];
    fixtures.error = new Error("list unavailable");
    const first = mount("sidebar");
    const emptyRetry = screen.getByRole("button", { name: "Retry" });
    expect(emptyRetry.className).toContain("kin-btn");
    expect(emptyRetry.className).toContain("kin-btn-primary");
    const beforeEmpty = vi.mocked(listAgentSessionsPage).mock.calls.length;
    await userEvent.click(emptyRetry);
    await waitFor(() => expect(vi.mocked(listAgentSessionsPage).mock.calls.length).toBe(beforeEmpty + 1));
    first.unmount();

    fixtures.error = null;
    fixtures.tasks = [makeTask("alpha-1")];
    fixtures.sessionsReject = true;
    mount("sidebar");
    const noticeRetry = await screen.findByRole("button", { name: "Retry" });
    expect(noticeRetry.className).toContain("kin-btn");
    expect(noticeRetry.className).not.toContain("kin-btn-primary");
    const beforeNotice = vi.mocked(listAgentSessionsPage).mock.calls.length;
    await userEvent.click(noticeRetry);
    await waitFor(() => expect(vi.mocked(listAgentSessionsPage).mock.calls.length).toBe(beforeNotice + 1));
  });

  it("shares Button weights for project controls, guards raw buttons, and persists URL filters across remount", async () => {
    fixtures.tasks = [makeTask("alpha-1", "/work/alpha", { archived_at: 99 })];
    localStorage.setItem("kin_archived_projects", JSON.stringify(["/work/alpha"]));
    const archived = mount("sidebar", "/sessions?scope=archived");
    const restore = screen.getByRole("button", { name: "Restore alpha" });
    expect(restore.className).toContain("kin-btn");
    expect(restore.className).toContain("kin-btn-secondary");
    archived.unmount();
    localStorage.clear();

    fixtures.tasks = Array.from({ length: 11 }, (_, i) => makeTask(`alpha-${i + 1}`));
    const tall = mount("sidebar");
    const showAll = screen.getByRole("button", { name: "Show all (11)" });
    expect(showAll.className).toContain("kin-btn");
    expect(showAll.className).not.toContain("kin-btn-primary");
    expect(showAll.className).toContain("text-kin-muted!");
    expect(showAll.getAttribute("aria-expanded")).toBe("false");
    const chevron = screen.getByRole("button", { name: "Collapse project alpha" });
    expect(chevron.className).toContain("kin-btn");
    expect(chevron.className).toContain("text-kin-muted!");
    await userEvent.click(showAll);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
    tall.unmount();

    viewport("coarse");
    fixtures.tasks = [makeTask("alpha-1")];
    const page = mount("page");
    const more = screen.getByRole("button", { name: "Project actions" });
    expect(more.className).toContain("kin-btn");
    expect(more.getAttribute("aria-haspopup")).toBe("dialog");
    await userEvent.click(more);
    expect(await screen.findByRole("button", { name: "New conversation in alpha" })).toBeTruthy();
    page.unmount();

    viewport("fine");
    setDraftPrompt("hello");
    const rows = mount("sidebar");
    for (const row of [
      screen.getByRole("button", { name: /New chat/ }),
      screen.getByRole("button", { name: /alpha-1/ }),
    ]) {
      expect(row.className).toContain("kin-row-press");
      expect(row.className).not.toContain("kin-btn");
    }
    expect(rawButtonsWithoutReason(source("./SessionList.tsx"))).toEqual([]);
    expect(rawButtonsWithoutReason(source("../mobile/MobileList.tsx"))).toEqual([]);
    rows.unmount();

    const first = mount("sidebar");
    await userEvent.type(screen.getByRole("searchbox"), "alpha");
    await userEvent.click(screen.getByRole("button", { name: "Filter" }));
    await userEvent.click(screen.getByRole("button", { name: "Running" }));
    await waitFor(() => expect(loc()).toContain("search=alpha"));
    expect(loc()).toContain("status=running");
    const savedUrl = loc();
    first.unmount();

    mount("sidebar", savedUrl);
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("alpha");
    expect(screen.getByRole("button", { name: /Running/ })).toBeTruthy();
    expect(loc()).toContain("search=alpha");
    expect(loc()).toContain("status=running");
  });
});

describe("SessionList density, 820 list scan, and heading yield", () => {
  it.each([
    { pointer: "fine" as const, shell: "sidebar" as const, rowClass: "min-h-9", headGap: "pt-2", indentClass: "pl-3" },
    { pointer: "coarse" as const, shell: "sidebar" as const, rowClass: "min-h-11", headGap: "pt-4", indentClass: "pl-4" },
    { pointer: "fine" as const, shell: "page" as const, rowClass: "min-h-11", headGap: "pt-4", indentClass: null },
  ])("adapts row density and indent for $pointer $shell", ({ pointer, shell, rowClass, headGap, indentClass }) => {
    viewport(pointer);
    fixtures.tasks = [makeTask("alpha-1")];
    const { container } = mount(shell);

    const row = container.querySelector<HTMLElement>("[data-session-row='alpha-1']")!;
    expect(row.className).toContain(rowClass);
    const projectHeading = screen.getByRole("button", { name: /^alpha$/ });
    expect(projectHeading.parentElement?.className).toContain(headGap);

    const projIndent = container.querySelector("[data-sidebar-indent='project']");
    const sessIndent = container.querySelector("[data-sidebar-indent='session']");
    if (indentClass) {
      expect(projIndent?.className).toContain("pl-4");
      expect(sessIndent?.className).toContain(indentClass);
      expect(projIndent?.contains(sessIndent!)).toBe(true);
    } else {
      expect(projIndent).toBeNull();
      expect(sessIndent).toBeNull();
    }
  });

  it("keeps 820 scan minimal, hides remote device labels from rows, caps default rows at 10, and toggles instructions with keys", async () => {
    fixtures.machines = [
      { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
      { id: "studio-1", label: "Studio", isSelf: false, online: true, roots: [], agents: [] },
    ];
    fixtures.projects = [
      makeProject("p-alpha", "Project Alpha", ["/work/alpha"]),
      makeProject("p-beta", "Project Beta", ["/work/beta"]),
    ];
    fixtures.onePagers = {
      "p-alpha": {
        project_id: "p-alpha",
        markdown: "## How to work here\nAlways keep scan clean.\n",
        updated_at: 10,
      },
    };
    const manyAlpha = Array.from({ length: 12 }, (_, i) =>
      makeTask(`a-${i + 1}`, "/work/alpha", {
        title: i === 0 ? "Very long conversation title that truncates cleanly without wrapping meta" : `a-${i + 1}`,
        created_at: 200 - i,
      }),
    );
    fixtures.tasks = [
      ...manyAlpha,
      makeTask("b-1", "/work/beta", { created_at: 50 }),
      makeTask("studio-task", "/work/remote", { executing_device_id: "studio-1", created_at: 40 }),
    ];

    const { container } = mount("sidebar");
    await screen.findByRole("button", { name: "Project Alpha" });

    // Only newest project expanded by default when unconfigured
    expect(screen.getAllByText(/a-\d+|Very long conversation title/).length).toBe(10);
    expect(screen.queryByText("b-1")).toBeNull();

    const firstRow = container.querySelector<HTMLElement>("[data-session-row='a-1']")!;
    expect(firstRow.getAttribute("aria-label")).toContain("Kin");
    expect(firstRow.getAttribute("aria-label")).toContain("Done");
    expect(firstRow.querySelector("[data-session-meta]")?.textContent).toMatch(/Kin · .* · Done/);

    // How to work here opens via Enter/Space and survives project collapse/expand
    const instrBtn = await screen.findByRole("button", { name: /How to work here/ });
    instrBtn.focus();
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("Always keep scan clean.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Collapse project Project Alpha" }));
    await userEvent.click(screen.getByRole("button", { name: "Expand project Project Alpha" }));
    expect(screen.getByText("Always keep scan clean.")).toBeTruthy();
    const reopenedToggle = screen.getByRole("button", { name: /How to work here/ });
    reopenedToggle.focus();
    await userEvent.keyboard(" ");
    await waitFor(() => expect(reopenedToggle.getAttribute("aria-expanded")).toBe("false"));

    await userEvent.click(screen.getByRole("button", { name: /^remote$/ }));
    const remoteRow = container.querySelector<HTMLElement>("[data-session-row='studio-task']")!;
    expect(remoteRow.getAttribute("aria-label")).not.toContain("Studio");
    expect(remoteRow.getAttribute("aria-label")).not.toContain("Remote");
    expect(remoteRow.textContent).not.toContain("Studio");
  });

  it("uses shared hit-row surface on project and imported headings without navigating", async () => {
    fixtures.projects = [makeProject("p-alpha", "Project Alpha", ["/work/alpha"])];
    fixtures.tasks = [makeTask("alpha-1", "/work/alpha")];
    fixtures.sessions = [makeSession("s1", { cwd: "/work/imported" })];
    setSessionFold(`mac-1::${IMPORTED_BUCKET_PREFIX}mac-1`, false);

    mount("page");
    const alphaHeading = await screen.findByRole("button", { name: "Project Alpha" });
    expect(alphaHeading.getAttribute("data-kin-hit-row")).toBe("");
    expect(alphaHeading.hasAttribute("data-session-row")).toBe(false);

    const impHeading = await screen.findByRole("button", { name: /^Imported sessions \(\d+\)$/ });
    expect(impHeading.getAttribute("data-kin-hit-row")).toBe("");
    expect(impHeading.hasAttribute("data-session-row")).toBe(false);
    expect(impHeading.getAttribute("aria-expanded")).toBe("false");

    await userEvent.click(impHeading);
    expect(impHeading.getAttribute("aria-expanded")).toBe("true");
    expect(loc()).toBe("/sessions");
  });
});

describe("SessionList routine runs", () => {
  it("labels routine tasks and handles ?routine= filtering, empty state, and URL helper", async () => {
    fixtures.tasks = [
      makeTask("run-1", "/work/alpha", { routine_id: "r1", status: "succeeded", created_at: 20 }),
      makeTask("chat-1", "/work/alpha", { status: "succeeded", created_at: 10 }),
    ];
    fixtures.sessions = [makeSession("imp-1")];
    vi.mocked(listAgentSessionsPage).mockResolvedValue({
      items: fixtures.sessions,
      next_cursor: "cursor-1",
    });
    setSessionFold(`mac-1::${IMPORTED_BUCKET_PREFIX}mac-1`, true);

    const unfiltered = mount("sidebar");
    const row = await screen.findByRole("button", { name: /run-1/ });
    expect(row.getAttribute("aria-label")).toContain("Routine");
    expect(row.getAttribute("aria-label")).not.toContain("Done");
    expect(within(row).getByText(/Routine/)).toBeTruthy();
    unfiltered.unmount();

    fixtures.taskListCalls = [];
    const filtered = mount("sidebar", "/sessions?routine=r1");
    expect(fixtures.taskListCalls).toContainEqual({ limit: 100, routineId: "r1" });
    expect(screen.queryByRole("button", { name: /^Imported sessions/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Load older chats" })).toBeNull();
    expect(listUrlFor("?routine=r1")).toContain("routine=r1");
    filtered.unmount();

    fixtures.tasks = [];
    mount("sidebar", "/sessions?routine=r9");
    expect(await screen.findByText("No chats match this filter")).toBeTruthy();
    expect(screen.getByText("Routine runs")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear routine filter" }));
    await waitFor(() => expect(loc()).toBe("/sessions"));
  });
});

describe("SessionList dual device and phone device headings", () => {
  it("isolates local vs remote project actions, archive restore, unknown self, offline hint, and phone header return focus", async () => {
    fixtures.machines = [
      { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
      { id: "studio-1", label: "Studio", isSelf: false, online: true, roots: [], agents: [] },
      { id: "mini-1", label: "Mac mini", isSelf: false, online: false, roots: [], agents: [] },
    ];
    fixtures.tasks = [
      makeTask("local-1", "/work/shared", { created_at: 20 }),
      makeTask("remote-1", "/work/shared", { executing_device_id: "studio-1", created_at: 10 }),
    ];

    viewport("fine");
    const first = mount("page");
    const sections = screen.getAllByRole("button", { name: /^shared$/ });
    expect(sections.length).toBe(2);

    // Pin/Remove offered on local only, New chat aims machine & cwd
    expect(screen.getAllByRole("button", { name: "Remove from sidebar" }).length).toBe(1);
    expect(screen.getAllByRole("button", { name: "Pin project" }).length).toBe(1);
    expect(screen.getByText("No chats on this machine yet")).toBeTruthy();

    const offlineBtn = screen.getByRole("button", { name: "New chat on Mac mini" });
    expect(offlineBtn.getAttribute("aria-disabled")).toBe("true");
    const descId = offlineBtn.getAttribute("aria-describedby")!;
    expect(document.getElementById(descId)?.textContent).toContain(
      "Offline — connect this machine to start a chat here.",
    );

    await userEvent.click(screen.getByRole("button", { name: "New chat on Studio" }));
    await waitFor(() => expect(loc()).toContain("/new"));
    expect(getDraftMachine()).toBe("studio-1");
    expect(getDraftCwd()).toBe("/work/shared");
    first.unmount();

    // Archived: local Restore does not affect remote bucket
    localStorage.setItem("kin_archived_projects", JSON.stringify(["/work/shared"]));
    fixtures.tasks = [
      makeTask("local-1", "/work/shared", { created_at: 20, archived_at: 99 }),
      makeTask("remote-1", "/work/shared", { executing_device_id: "studio-1", created_at: 10, archived_at: 99 }),
    ];
    const archived = mount("page", "/sessions?scope=archived");
    expect(screen.getAllByRole("button", { name: "Restore shared" }).length).toBe(1);
    archived.unmount();
    localStorage.clear();

    // Unknown self (`machinesFailed: true`, `machines: []`) treats nas-1 as remote without local actions
    fixtures.machinesFailed = true;
    fixtures.machines = [];
    fixtures.tasks = [makeTask("nas-task", "/work/nas", { executing_device_id: "nas-1" })];
    const failedDevices = mount("page");
    expect(screen.queryByRole("button", { name: "Pin project" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove from sidebar" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /New conversation/ }));
    expect(getDraftMachine()).toBe("nas-1");
    failedDevices.unmount();

    // Error shows loadError, not empty message
    fixtures.machinesFailed = false;
    fixtures.tasks = [];
    fixtures.error = new Error("daemon offline");
    const errored = mount("page");
    expect(await screen.findByText("Could not load chats")).toBeTruthy();
    expect(screen.queryByText("No chats on this machine yet")).toBeNull();
    errored.unmount();

    // Return focus vs forgetPlaceReturn() with SessionsHeader on phone layout
    viewport("coarse", false);
    fixtures.error = null;
    fixtures.machines = [
      { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
      { id: "studio-1", label: "Studio", isSelf: false, online: true, roots: [], agents: [] },
    ];
    fixtures.tasks = [makeTask("local-1", "/work/alpha")];
    const onPhone = mount("page", "/sessions", true);
    expect(screen.getByRole("button", { name: "New chat" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "New chat on Studio" }));
    onPhone.unmount();

    const returned = mount("page", "/sessions", true);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "New chat on Studio" })),
    );
    returned.unmount();

    // If forgetPlaceReturn() runs before returning, focus stays clear
    const onPhone2 = mount("page", "/sessions", true);
    await userEvent.click(screen.getByRole("button", { name: "New chat on Studio" }));
    onPhone2.unmount();
    forgetPlaceReturn();
    forgetDeviceNewReturn();
    mount("page", "/sessions", true);
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "New chat on Studio" }));
  });
});
