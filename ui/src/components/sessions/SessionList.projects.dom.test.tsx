// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import SessionList from "./SessionList";
import { setLocale } from "../../i18n";
import { clearDraftPrompt, getDraftCwd } from "../../lib/draftChat";
import { onePagerFocus, setOnePagerFocus } from "../../lib/onePagerSummary";
import { resetPhoneNavigation } from "../../lib/phoneNavigation";
import { setSessionFold } from "../../lib/sessionFolds";
import { IMPORTED_BUCKET_PREFIX } from "../../lib/phoneSessionBuckets";
import { type Machine } from "../../lib/devices";
import {
  ApiError,
  getOnePager,
  listAgentSessionsPage,
  listProjects,
  listTasks,
  ensureProject,
  patchProject,
  putOnePager,
  type AgentSession,
  type OnePager,
  type Project,
  type Task,
} from "../../api/client";

if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
}
if (!HTMLDialogElement.prototype.close) {
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
}

const fixtures = vi.hoisted(() => ({
  tasks: [] as Task[],
  projects: [] as Project[],
  sessions: [] as AgentSession[],
  sessionCursor: undefined as string | undefined,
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
    listAgentSessionsPage: vi.fn(async () => ({
      items: fixtures.sessions,
      next_cursor: fixtures.sessionCursor,
    })),
    listProjects: vi.fn(async () => fixtures.projects),
    listTasks: vi.fn(async () => []),
    ensureProject: vi.fn(async (body: { path: string; name?: string }) => ({
      id: "ensured",
      name: body.name ?? "ensured",
      mode: "ship",
      status: "active",
      created_at: 1,
      updated_at: 1,
      last_active_at: 1,
      roots: [body.path],
    })),
    getOnePager: vi.fn(async (id: string): Promise<OnePager> => ({
      project_id: id,
      markdown: "# Project\n\n## How to work here\nAlways run make check first.\n",
      updated_at: 100,
    })),
    putOnePager: vi.fn(async (id: string, markdown: string): Promise<OnePager> => ({
      project_id: id,
      markdown,
      updated_at: 200,
    })),
    patchProject: vi.fn(async (id: string, body: { roots?: string[] }): Promise<Project> => {
      const existing = fixtures.projects.find((p) => p.id === id);
      const updated = {
        ...(existing ?? {
          id,
          name: id,
          mode: "ship",
          status: "active",
          created_at: 1,
          updated_at: 1,
          last_active_at: 1,
        }),
        roots: body.roots ?? existing?.roots,
        updated_at: 200,
      };
      fixtures.projects = fixtures.projects.map((p) => (p.id === id ? updated : p));
      return updated;
    }),
    getAgentSession: vi.fn(async (id: string) => ({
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
    })),
    getAgentSessionHistory: vi.fn(async () => ({ items: [] })),
    attachAgentSession: vi.fn(),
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

function makeProject(id: string, name: string, roots: string[], extra: Partial<Project> = {}): Project {
  return {
    id,
    name,
    mode: "ship",
    status: "active",
    created_at: 1,
    updated_at: 1,
    last_active_at: 1,
    roots,
    ...extra,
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
  const navigate = useNavigate();
  return (
    <div>
      <output data-testid="location">{`${location.pathname}${location.search}`}</output>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
    </div>
  );
}

function mount(shell: "sidebar" | "page" = "sidebar", path = "/sessions") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/sessions"
          element={
            <>
              <SessionList shell={shell} />
              <LocationProbe />
            </>
          }
        />
        <Route path="/new" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

const loc = () => screen.getByTestId("location").textContent ?? "";

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  clearDraftPrompt();
  resetPhoneNavigation();
  viewport("fine");
  vi.clearAllMocks();
  fixtures.tasks = [];
  fixtures.projects = [];
  fixtures.sessions = [];
  fixtures.sessionCursor = undefined;
  fixtures.machines = [
    { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
  ];
  vi.mocked(getOnePager).mockImplementation(async (id: string) => ({
    project_id: id,
    markdown: "# Project\n\n## How to work here\nAlways run make check first.\n",
    updated_at: 100,
  }));
  vi.mocked(putOnePager).mockImplementation(async (id: string, markdown: string) => ({
    project_id: id,
    markdown,
    updated_at: 200,
  }));
  vi.mocked(patchProject).mockImplementation(async (id: string, body) => {
    const existing = fixtures.projects.find((p) => p.id === id);
    const updated = {
      ...(existing ?? makeProject(id, id, [])),
      roots: body.roots ?? existing?.roots,
      updated_at: 200,
    };
    fixtures.projects = fixtures.projects.map((p) => (p.id === id ? updated : p));
    return updated;
  });
  vi.mocked(listProjects).mockImplementation(async () => fixtures.projects);
  vi.mocked(listAgentSessionsPage).mockImplementation(async () => ({
    items: fixtures.sessions,
    next_cursor: fixtures.sessionCursor,
  }));
  vi.mocked(listTasks).mockImplementation(async () => []);
});

afterEach(() => {
  vi.restoreAllMocks();
  clearDraftPrompt();
});

describe("SessionList work instructions disclosure", () => {
  it("lazy-loads How to work here once expanded, renders full text cleanly, and navigates on Ask Kin to edit", async () => {
    fixtures.projects = [makeProject("p-alpha", "Project Alpha", ["/work/alpha"])];
    fixtures.tasks = [makeTask("alpha-1", "/work/alpha")];
    setSessionFold("mac-1::/work/alpha", false);

    mount("sidebar");
    await screen.findByRole("button", { name: "Project Alpha" });
    expect(getOnePager).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Expand project Project Alpha" }));
    await waitFor(() => expect(getOnePager).toHaveBeenCalledWith("p-alpha"));
    expect(getOnePager).toHaveBeenCalledTimes(1);

    const toggle = await screen.findByRole("button", { name: /How to work here/ });
    const labelSpan = toggle.querySelector("span.whitespace-nowrap");
    expect(labelSpan?.className).toContain("inline-flex");
    expect(labelSpan?.className).toContain("items-center");
    expect(toggle.querySelector("svg")?.getAttribute("class")).toContain("shrink-0");

    await userEvent.click(toggle);
    const body = await screen.findByText(/run make check first/);
    const region = body.closest('[role="region"]');
    expect(region).toBeTruthy();
    expect(region!.tagName).not.toBe("SECTION");
    expect(body.className).not.toContain("line-clamp-2");
    expect(region!.querySelectorAll("p").length).toBe(1);
    expect(region!.querySelectorAll("input, textarea, [contenteditable], sup").length).toBe(0);

    await userEvent.click(within(region! as HTMLElement).getByRole("link", { name: /Ask Kin to edit/ }));
    await waitFor(() => expect(loc()).toContain("/new"));
    expect(getDraftCwd()).toBe("/work/alpha");
    expect(loc()).toContain("cwd=");
    expect(loc()).toContain("q=");
  });

  it("handles missing instructions, failed reads with retry, and drops stale cross-project or superseded responses", async () => {
    // Missing section shows guidance + Ask Kin to write prompt
    fixtures.projects = [makeProject("p-beta", "Project Beta", ["/work/beta"])];
    fixtures.tasks = [makeTask("beta-1", "/work/beta", { created_at: 20 })];
    vi.mocked(getOnePager).mockResolvedValue({
      project_id: "p-beta",
      markdown: "# Only title\n",
      updated_at: 10,
    });
    const first = mount("sidebar");
    const betaToggle = await screen.findByRole("button", { name: /How to work here/ });
    await userEvent.click(betaToggle);
    expect(await screen.findByText("No working instructions yet")).toBeTruthy();
    const writeLink = screen.getByRole("link", { name: /Ask Kin to write/ });
    expect(decodeURIComponent(writeLink.getAttribute("href") ?? "")).toContain(
      "Read the “How to work here” section of ONE_PAGER.md",
    );
    expect(writeLink.closest('[role="region"]')?.querySelectorAll("sup").length).toBe(0);
    first.unmount();

    // Failed read keeps conversations visible and Retry inside disclosure recovers
    fixtures.projects = [makeProject("p-alpha", "Project Alpha", ["/work/alpha"])];
    fixtures.tasks = [makeTask("alpha-1", "/work/alpha")];
    vi.mocked(getOnePager)
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce({
        project_id: "p-alpha",
        markdown: "## How to work here\nRecovered rules.\n",
        updated_at: 50,
      });
    const second = mount("sidebar");
    await userEvent.click(await screen.findByRole("button", { name: /How to work here/ }));
    expect(await screen.findByText("The summary is unavailable right now")).toBeTruthy();
    expect(screen.getByText("alpha-1")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Recovered rules.")).toBeTruthy();
    second.unmount();

    // Late p-alpha answer does not overwrite p-beta or a newer p-alpha answer
    let resolveAlpha1: (doc: OnePager) => void = () => {};
    let resolveAlpha2: (doc: OnePager) => void = () => {};
    fixtures.projects = [
      makeProject("p-alpha", "Project Alpha", ["/work/alpha"]),
      makeProject("p-beta", "Project Beta", ["/work/beta"]),
    ];
    fixtures.tasks = [
      makeTask("alpha-1", "/work/alpha", { created_at: 20 }),
      makeTask("beta-1", "/work/beta", { created_at: 10 }),
    ];
    let alphaCalls = 0;
    vi.mocked(getOnePager).mockImplementation((id: string) => {
      if (id === "p-alpha") {
        alphaCalls += 1;
        return new Promise((r) => {
          if (alphaCalls === 1) resolveAlpha1 = r;
          else resolveAlpha2 = r;
        });
      }
      return Promise.resolve({
        project_id: "p-beta",
        markdown: "## How to work here\nBeta fresh rules.\n",
        updated_at: 99,
      });
    });

    const third = mount("sidebar", "/sessions?project=p-alpha");
    await waitFor(() => expect(alphaCalls).toBe(1));
    await userEvent.click(await screen.findByRole("button", { name: "Clear project filter" }));
    await userEvent.click(await screen.findByRole("button", { name: "Project Beta" }));
    await userEvent.click(await screen.findByRole("button", { name: /How to work here/ }));
    expect(await screen.findByText("Beta fresh rules.")).toBeTruthy();

    await act(async () => {
      resolveAlpha1({
        project_id: "p-alpha",
        markdown: "## How to work here\nStale alpha 1.\n",
        updated_at: 1,
      });
    });
    expect(screen.queryByText("Stale alpha 1.")).toBeNull();

    // Re-open p-alpha twice (collapse/re-expand triggers fresh read) and verify stale 1 loses to newer 2
    await userEvent.click(await screen.findByRole("button", { name: "Clear project filter" }));
    await userEvent.click(await screen.findByRole("button", { name: "Project Alpha" }));
    await waitFor(() => expect(alphaCalls).toBe(2));
    await act(async () => {
      resolveAlpha2({
        project_id: "p-alpha",
        markdown: "## How to work here\nFresh alpha 2.\n",
        updated_at: 2,
      });
    });
    await userEvent.click(await screen.findByRole("button", { name: /How to work here/ }));
    expect(await screen.findByText("Fresh alpha 2.")).toBeTruthy();
    third.unmount();
  });

  it("omits How to work here from Pinned, No project, remote Studio, and Imported sessions", async () => {
    fixtures.projects = [makeProject("p-alpha", "Project Alpha", ["/work/alpha"])];
    fixtures.machines = [
      { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
      { id: "studio-1", label: "Studio", isSelf: false, online: true, roots: [], agents: [] },
    ];
    fixtures.tasks = [
      makeTask("pin-1", "/work/pin", { pinned: true, created_at: 40 }),
      makeTask("unassigned-1", "", { created_at: 30 }),
      makeTask("remote-1", "/work/remote", { executing_device_id: "studio-1", created_at: 20 }),
    ];
    fixtures.sessions = [makeSession("imp-1", { cwd: "/work/imp" })];
    setSessionFold(`mac-1::${IMPORTED_BUCKET_PREFIX}mac-1`, true);

    mount("sidebar");
    expect(await screen.findByText("pin-1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /How to work here/ })).toBeNull();
  });
});

describe("SessionList project names, grouping, archive, and ?project= filtering", () => {
  it("uses project record name over basename, merges multi-root tasks, and archives/restores all roots", async () => {
    fixtures.projects = [
      makeProject("p-alpha", "Project Alpha", ["/work/alpha", "/work/aaa-config"]),
      makeProject("p-gamma", "Project Gamma", ["/work/folder-g"]),
    ];
    fixtures.tasks = [
      makeTask("a-main", "/work/alpha", { created_at: 30 }),
      makeTask("a-cfg", "/work/aaa-config", { created_at: 25 }),
      makeTask("g-1", "/work/folder-g", { created_at: 10 }),
    ];

    const first = mount("sidebar");
    expect(await screen.findByRole("button", { name: "Project Alpha" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Project Gamma" })).toBeTruthy();
    expect(screen.queryByText(/aaa-config/)).toBeNull();
    expect(screen.queryByText(/folder-g/)).toBeNull();
    expect(screen.getByText("a-main")).toBeTruthy();
    expect(screen.getByText("a-cfg")).toBeTruthy();

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    await userEvent.click(screen.getAllByRole("button", { name: "Remove from sidebar" })[0]!);
    expect(confirmSpy).toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("kin_archived_projects") ?? "[]")).toEqual(
      expect.arrayContaining(["/work/alpha", "/work/aaa-config"]),
    );
    first.unmount();

    fixtures.tasks = [makeTask("g-arch", "/work/folder-g", { archived_at: 99 })];
    localStorage.setItem(
      "kin_archived_projects",
      JSON.stringify(["/work/alpha", "/work/aaa-config"]),
    );
    fixtures.tasks.push(
      makeTask("a-main", "/work/alpha"),
      makeTask("a-cfg", "/work/aaa-config"),
    );

    mount("sidebar", "/sessions?scope=archived");
    expect(await screen.findByRole("button", { name: "Project Gamma" })).toBeTruthy();
    const restoreBtns = screen.getAllByRole("button", { name: "Restore Project Alpha" });
    expect(restoreBtns.length).toBe(1);
    await userEvent.click(restoreBtns[0]!);
    expect(JSON.parse(localStorage.getItem("kin_archived_projects") ?? "[]")).toEqual([]);
  });

  it("narrows ?project= on heading click/Enter preserving search, folds unrecorded buckets, and clears cleanly", async () => {
    fixtures.projects = [
      makeProject("p-alpha", "Project Alpha", ["/work/alpha"]),
      makeProject("p-beta", "Project Beta", ["/work/beta"]),
      makeProject("p-gamma", "Project Alpha", ["/work/gamma"]),
    ];
    fixtures.tasks = [
      makeTask("alpha-1", "/work/alpha", { title: "Alpha match" }),
      makeTask("beta-1", "/work/beta", { title: "Beta item" }),
      makeTask("gamma-1", "/work/gamma", { title: "Gamma Alpha dupe" }),
    ];

    const first = mount("sidebar", "/sessions?search=Alpha");
    const alphaHeading = (await screen.findAllByRole("button", { name: "Project Alpha" }))[0]!;
    await userEvent.click(alphaHeading);
    await waitFor(() => expect(loc()).toContain("project=p-alpha"));
    expect(loc()).toContain("search=Alpha");
    expect(ensureProject).not.toHaveBeenCalled();

    // Keyboard Enter narrows when starting unfiltered, and collapse/expand preserves ?project=
    first.unmount();
    const second = mount("sidebar", "/sessions");
    const heading = (await screen.findAllByRole("button", { name: "Project Alpha" }))[0]!;
    heading.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(loc()).toContain("project=p-alpha"));
    await userEvent.click(screen.getByRole("button", { name: "Collapse project Project Alpha" }));
    expect(loc()).toContain("project=p-alpha");
    await userEvent.click(screen.getByRole("button", { name: "Expand project Project Alpha" }));
    expect(loc()).toContain("project=p-alpha");
    expect(screen.getByText("Project: Project Alpha")).toBeTruthy();
    expect(screen.getByText("Alpha match")).toBeTruthy();
    expect(screen.queryByText("Beta item")).toBeNull();
    expect(screen.queryByText("Gamma Alpha dupe")).toBeNull();

    // Clearing chip navigates cleanly and stays cleared on Back
    await userEvent.click(screen.getByRole("button", { name: "Clear project filter" }));
    await waitFor(() => expect(loc()).toBe("/sessions"));
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(loc()).not.toContain("project=p-alpha");
    second.unmount();

    // Unrecorded bucket folds instead of narrowing
    fixtures.projects = [];
    fixtures.tasks = [makeTask("raw-1", "/work/raw")];
    const third = mount("sidebar");
    const rawHeading = await screen.findByRole("button", { name: /^raw$/ });
    await userEvent.click(rawHeading);
    expect(loc()).toBe("/sessions");
    expect(screen.queryByText("raw-1")).toBeNull();
    third.unmount();
  });

  it("shows empty or Load older chats states for unmatched ?project= and adapts clear button sizing", async () => {
    fixtures.projects = [makeProject("p-alpha", "Project Alpha", ["/work/alpha"])];
    fixtures.tasks = [makeTask("alpha-1", "/work/alpha")];

    const first = mount("sidebar", "/sessions?project=missing-project");
    expect(await screen.findByText("No chats match this filter")).toBeTruthy();
    const fineClear = screen.getByRole("button", { name: "Clear project filter" });
    expect(fineClear.className).toContain("h-9");
    expect(fineClear.className).toContain("w-9");
    first.unmount();

    viewport("coarse");
    fixtures.sessionCursor = "cursor-1";
    mount("page", "/sessions?project=missing-project");
    const loadOlder = await screen.findByRole("button", { name: "Load older chats" });
    expect(loadOlder).toBeTruthy();
    expect(screen.queryByText("No chats match this filter")).toBeNull();
    const coarseClear = screen.getByRole("button", { name: "Clear project filter" });
    expect(coarseClear.className).toContain("h-11");
    expect(coarseClear.className).toContain("w-11");
  });
});

describe("SessionList ProjectRootsEditor", () => {
  const ALPHA = "/work/alpha";
  const BETA = "/work/beta";
  const GAMMA = "/work/gamma";

  async function openRoots(pointer: "fine" | "coarse", lang: "en" | "zh" = "en") {
    viewport(pointer);
    setLocale(lang);
    const view = mount("page");
    if (pointer === "coarse") {
      const trigger = await screen.findByRole("button", {
        name: lang === "zh" ? "项目操作" : "Project actions",
      });
      await userEvent.click(trigger);
      const item = await screen.findByRole("button", {
        name: lang === "zh" ? "编辑工作目录" : "Edit folders",
      });
      await userEvent.click(item);
      return { view, trigger };
    }
    const trigger = await screen.findByRole("button", { name: "Edit folders" });
    const row = trigger.parentElement;
    expect(row?.tagName).toBe("DIV");
    expect(row?.className).toContain("items-center");
    expect(row?.className).not.toContain("md:hidden");
    await userEvent.click(trigger);
    return { view, trigger };
  }

  it("opens on coarse (en + zh) and fine hover, adds/reorders/removes roots, guards last root, and returns focus", async () => {
    fixtures.projects = [makeProject("p1", "Alpha", [ALPHA, BETA])];
    fixtures.tasks = [makeTask("t1", ALPHA)];

    // Coarse zh quick check
    const { view: zhView } = await openRoots("coarse", "zh");
    expect(await screen.findByRole("dialog", { name: "工作目录" })).toBeTruthy();
    zhView.unmount();

    // Fine pointer full workflow
    const { trigger } = await openRoots("fine", "en");
    const dialog = await screen.findByRole("dialog", { name: "Working folders" });
    expect(within(dialog).getByText(ALPHA)).toBeTruthy();
    expect(within(dialog).getByText("Default")).toBeTruthy();
    expect(within(dialog).getByText(BETA)).toBeTruthy();

    // Add GAMMA
    await userEvent.click(within(dialog).getByRole("button", { name: /Add folder/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Edit" }));
    const editInput = await within(dialog).findByRole("combobox");
    await userEvent.clear(editInput);
    await userEvent.type(editInput, `${GAMMA}{Enter}`);
    await userEvent.click(within(dialog).getByRole("button", { name: "Save folders" }));
    await waitFor(() =>
      expect(patchProject).toHaveBeenCalledWith("p1", { roots: [ALPHA, BETA, GAMMA] }),
    );
    expect(loc()).toBe("/sessions");
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    // Reopen and verify GAMMA persisted, then close
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Working folders" })).toBeNull());
    await userEvent.click(await screen.findByRole("button", { name: "Edit folders" }));
    const reopened = await screen.findByRole("dialog", { name: "Working folders" });
    expect(within(reopened).getByText(GAMMA)).toBeTruthy();
    await userEvent.click(within(reopened).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Working folders" })).toBeNull());

    // Reopen, make BETA default, save [BETA, ALPHA, GAMMA]
    await userEvent.click(await screen.findByRole("button", { name: "Edit folders" }));
    const d2 = await screen.findByRole("dialog", { name: "Working folders" });
    await userEvent.click(within(d2).getAllByRole("button", { name: "Make default" })[0]!);
    await userEvent.click(within(d2).getByRole("button", { name: "Save folders" }));
    await waitFor(() => expect(patchProject).toHaveBeenLastCalledWith("p1", { roots: [BETA, ALPHA, GAMMA] }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Working folders" })).toBeNull());

    // Remove BETA and GAMMA leaving ALPHA alone -> disabled Remove + warning notice
    await userEvent.click(await screen.findByRole("button", { name: "Edit folders" }));
    const d3 = await screen.findByRole("dialog", { name: "Working folders" });
    for (const root of [BETA, GAMMA]) {
      const li = within(d3).getByText(root).closest("li")!;
      await userEvent.click(within(li).getByRole("button", { name: "Remove" }));
      const confirmGroup = within(li).getByRole("group");
      await userEvent.click(within(confirmGroup).getByRole("button", { name: "Remove" }));
    }
    await userEvent.click(within(d3).getByRole("button", { name: "Save folders" }));
    await waitFor(() => expect(patchProject).toHaveBeenLastCalledWith("p1", { roots: [ALPHA] }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Working folders" })).toBeNull());

    await userEvent.click(await screen.findByRole("button", { name: "Edit folders" }));
    const d4 = await screen.findByRole("dialog", { name: "Working folders" });
    const alphaRow = within(d4).getByText(ALPHA).closest("li")!;
    await userEvent.click(within(alphaRow).getByRole("button", { name: "Remove" }));
    const lastConfirm = within(alphaRow).getByRole("group");
    expect(
      within(lastConfirm).getByText("New chats will have nowhere to start (New chat is disabled)."),
    ).toBeTruthy();
    expect((within(lastConfirm).getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("handles save errors, omits Edit folders on unrecorded buckets, and confirms dirty Escape", async () => {
    // Unrecorded bucket omits Edit folders
    fixtures.projects = [];
    fixtures.tasks = [makeTask("t1", ALPHA)];
    viewport("fine");
    const fineUnrecorded = mount("page");
    await screen.findByText("t1");
    expect(screen.queryByRole("button", { name: "Edit folders" })).toBeNull();
    fineUnrecorded.unmount();

    viewport("coarse");
    const coarseUnrecorded = mount("page");
    await userEvent.click(await screen.findByRole("button", { name: "Project actions" }));
    expect(screen.queryByRole("button", { name: "Edit folders" })).toBeNull();
    coarseUnrecorded.unmount();

    // Errors + Escape confirmation
    fixtures.projects = [makeProject("p1", "Alpha", [ALPHA])];
    const { trigger } = await openRoots("fine");
    const dialog = await screen.findByRole("dialog", { name: "Working folders" });

    await userEvent.click(within(dialog).getByRole("button", { name: /Add folder/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Edit" }));
    await userEvent.type(await within(dialog).findByRole("combobox"), `${BETA}{Enter}`);

    vi.mocked(patchProject).mockRejectedValueOnce("non-error failure");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save folders" }));
    expect(await within(dialog).findByText("Could not save the folder list")).toBeTruthy();
    expect(within(dialog).getByText(BETA)).toBeTruthy();

    vi.mocked(patchProject).mockRejectedValueOnce(new ApiError(403, "forbidden"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Save folders" }));
    expect(
      await within(dialog).findByText("You do not have permission to change this project's folders."),
    ).toBeTruthy();

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await userEvent.keyboard("{Escape}");
    expect(confirmSpy).toHaveBeenCalledWith("Folder changes are not saved. Discard them?");
    expect(screen.queryByRole("dialog", { name: "Working folders" })).toBeTruthy();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Working folders" })).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});

describe("SessionList ProjectSummaryEditor", () => {
  const BASE_UPDATED_AT = 100;
  const THEIRS_UPDATED_AT = 200;
  const baseMd = "# Alpha\n\n## Current Focus\nOld line.\n";
  const theirsMd = "# Alpha\n\n## Current Focus\nTheir newer line.\n";

  it("loads only on edit click, saves focused line, resolves 409 conflicts, retries failed read, and omits unrecorded", async () => {
    // Unrecorded project omits summary action on fine & coarse
    fixtures.projects = [];
    fixtures.tasks = [makeTask("t1", "/work/alpha")];
    viewport("fine");
    const unrecFine = mount("page");
    await screen.findByText("t1");
    expect(screen.queryByRole("button", { name: "Edit one-line summary" })).toBeNull();
    unrecFine.unmount();

    viewport("coarse");
    const unrecCoarse = mount("page");
    await userEvent.click(await screen.findByRole("button", { name: "Project actions" }));
    expect(screen.queryByRole("button", { name: "Edit one-line summary" })).toBeNull();
    unrecCoarse.unmount();

    // Recorded project: coarse menu + Save
    setSessionFold("mac-1::/work/alpha", false);
    fixtures.projects = [makeProject("p1", "Alpha", ["/work/alpha"])];
    vi.mocked(getOnePager).mockResolvedValue({
      project_id: "p1",
      markdown: baseMd,
      updated_at: BASE_UPDATED_AT,
    });
    const coarse = mount("page");
    await userEvent.click(await screen.findByRole("button", { name: "Project actions" }));
    expect(getOnePager).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole("button", { name: "Edit one-line summary" }));
    await waitFor(() => expect(getOnePager).toHaveBeenCalledWith("p1"));
    const input = (await screen.findByLabelText("One-line summary")) as HTMLInputElement;
    expect(input.value).toBe(onePagerFocus(baseMd));

    await userEvent.clear(input);
    await userEvent.type(input, "Updated line.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(putOnePager).toHaveBeenCalledWith(
        "p1",
        setOnePagerFocus(baseMd, "Updated line."),
        BASE_UPDATED_AT,
      ),
    );
    await waitFor(() => expect(screen.queryByLabelText("One-line summary")).toBeNull());
    coarse.unmount();

    // Fine hover button stays on /sessions, handles failed read + retry, and resolves 409 conflict
    viewport("fine");
    setSessionFold("mac-1::/work/alpha", false);
    vi.mocked(getOnePager)
      .mockRejectedValueOnce(new Error("read failed"))
      .mockResolvedValueOnce({
        project_id: "p1",
        markdown: baseMd,
        updated_at: BASE_UPDATED_AT,
      })
      .mockResolvedValueOnce({
        project_id: "p1",
        markdown: theirsMd,
        updated_at: THEIRS_UPDATED_AT,
      })
      .mockResolvedValueOnce({
        project_id: "p1",
        markdown: theirsMd,
        updated_at: THEIRS_UPDATED_AT,
      });

    vi.mocked(putOnePager)
      .mockRejectedValueOnce(new ApiError(409, "conflict"))
      .mockRejectedValueOnce(new ApiError(409, "conflict"))
      .mockResolvedValueOnce({
        project_id: "p1",
        markdown: setOnePagerFocus(theirsMd, "Mine, on top of theirs."),
        updated_at: 300,
      });

    mount("page");
    await userEvent.click(await screen.findByRole("button", { name: "Edit one-line summary" }));
    const dialog = await screen.findByRole("dialog");
    expect(loc()).toBe("/sessions");
    expect(await within(dialog).findByText("The summary is unavailable right now")).toBeTruthy();

    await userEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    const fineInput = (await within(dialog).findByLabelText("One-line summary")) as HTMLInputElement;
    await userEvent.clear(fineInput);
    await userEvent.type(fineInput, "First draft.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(await within(dialog).findByText("This cover changed elsewhere. Their version:")).toBeTruthy();
    expect(within(dialog).getByText("Their newer line.")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Use their version" }));
    await waitFor(() =>
      expect((within(dialog).getByLabelText("One-line summary") as HTMLInputElement).value).toBe(
        "Their newer line.",
      ),
    );

    // Edit again and trigger 409 -> Keep mine and overwrite
    await userEvent.clear(within(dialog).getByLabelText("One-line summary"));
    await userEvent.type(within(dialog).getByLabelText("One-line summary"), "Mine, on top of theirs.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByText("This cover changed elsewhere. Their version:")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep mine and overwrite" }));
    await waitFor(() =>
      expect(putOnePager).toHaveBeenLastCalledWith(
        "p1",
        setOnePagerFocus(theirsMd, "Mine, on top of theirs."),
        THEIRS_UPDATED_AT,
      ),
    );
  });
});
