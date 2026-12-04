// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, Project, Task } from "../api/client";
import { liveResources } from "../api/liveResources";
import AppShell from "../components/layout/AppShell";
import { setLocale } from "../i18n";
import { archiveProject } from "../lib/projectSidebar";
import SessionsPage from "./SessionsPage";
import SessionsRoute from "./SessionsRoute";

vi.mock("./NewChatPage", () => ({ default: () => <div>draft page</div> }));

const fixtures = vi.hoisted(() => ({
  tasks: [] as Task[],
  sessions: [] as AgentSession[],
  projects: [] as Project[],
  loaded: true,
  error: null as string | null,
  machinesLoading: false,
}));

vi.mock("../api/useLiveResources", () => ({
  useTaskList: () => ({
    data: fixtures.tasks,
    loaded: fixtures.loaded,
    error: fixtures.error,
    pageFull: false,
    loading: false,
  }),
  useTaskResource: () => ({ data: { task: undefined }, loaded: true, error: null }),
  usePendingResources: () => ({ data: { approvals: [], questions: [] }, loaded: true, error: null }),
}));

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    listAgentSessionsPage: vi.fn(async () => ({ items: fixtures.sessions, next_cursor: undefined })),
    listProjects: vi.fn(async () => fixtures.projects),
    ensureProject: vi.fn(async () => ({ id: "project-1", name: "alpha" })),
    serverVersion: vi.fn().mockResolvedValue({ desktop_id: "desktop-hub", desktop_name: "hub" }),
    listMachines: vi.fn().mockResolvedValue([]),
    listAgents: vi.fn().mockResolvedValue([]),
  };
});

vi.mock("../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: [{ id: "mac-1", label: "Test node", isSelf: true, online: true, roots: [], agents: [] }],
    loading: fixtures.machinesLoading,
    failed: false,
  }),
}));

function viewport(wide: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 768px)" ? wide : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

const task = (id: string, title: string): Task =>
  ({ id, title, cwd: "/work/alpha", agent: "kin", prompt: "", status: "succeeded", tokens_in: 0, tokens_out: 0, event_epoch: 0, created_at: 1 }) as Task;

const phonePage = (path = "/sessions") => (
  <MemoryRouter initialEntries={[path]}>
    <AppShell pendingApprovals={[]}><SessionsPage /></AppShell>
  </MemoryRouter>
);

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  fixtures.tasks = [];
  fixtures.sessions = [];
  fixtures.projects = [];
  fixtures.loaded = true;
  fixtures.error = null;
  fixtures.machinesLoading = false;
  viewport(false);
});

describe("the /sessions route", () => {
  it.each(["/sessions", "/sessions?scope=archived"])("shows the draft on a Mac at %s", (entry) => {
    viewport(true);
    render(<MemoryRouter initialEntries={[entry]}><SessionsRoute /></MemoryRouter>);
    expect(screen.getByText("draft page")).toBeTruthy();
    expect(document.querySelector("[data-phone-footer]")).toBeNull();
  });

  it("shows the list page on a phone inside its real shell", () => {
    render(phonePage());
    expect(document.querySelector("[data-phone-footer]")).toBeTruthy();
    expect(screen.queryByText("draft page")).toBeNull();
  });
});

describe("the phone page's states", () => {
  it("clips horizontal scroll, keeps New chat in header, and keeps four footer links", () => {
    render(phonePage());
    expect(document.querySelector("[data-phone-scroll]")?.className).toContain("overflow-x-hidden");
    const buttons = document.querySelectorAll("[data-phone-return='new']");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].closest("header")).toBeTruthy();
    expect(document.querySelector("[data-phone-scroll]")?.querySelector("[data-phone-return='new']")).toBeNull();

    const links = document.querySelector("[data-phone-footer]")?.querySelectorAll("a") ?? [];
    expect(Array.from(links).map((l) => l.textContent)).toEqual(["Chats", "Routines", "Agent Ops", "Settings"]);
    expect(screen.queryByText("Import Agent sessions")).toBeNull();
  });

  it.each([
    { path: "/sessions", archived: false },
    { path: "/sessions?scope=archived", archived: true },
  ])("keeps footer on load failure and retries (%s)", async ({ path, archived }) => {
    fixtures.error = "boom";
    const refresh = vi.spyOn(liveResources, "refreshTaskList").mockResolvedValue();
    try {
      render(phonePage(path));
      expect(await screen.findByText("Could not load chats")).toBeTruthy();
      expect(document.querySelector("[data-phone-footer]")).toBeTruthy();
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      expect(refresh).toHaveBeenCalledTimes(archived ? 2 : 1);
      if (archived) {
        const calls = refresh.mock.calls as unknown as [{ archived?: boolean }][];
        expect(calls.some(([p]) => p.archived === true)).toBe(true);
      }
    } finally {
      refresh.mockRestore();
    }
  });

  it("reopens at stored scroll and records scroll position on unmount", () => {
    sessionStorage.setItem("kin.listScroll", "180");
    const first = render(phonePage());
    expect((document.querySelector("[data-phone-scroll]") as HTMLElement).scrollTop).toBe(180);
    first.unmount();

    sessionStorage.clear();
    const second = render(phonePage());
    const scroller = document.querySelector("[data-phone-scroll]") as HTMLElement;
    scroller.scrollTop = 240;
    fireEvent.scroll(scroller);
    second.unmount();
    expect(sessionStorage.getItem("kin.listScroll")).toBe("240");
  });

  it.each(["rows", "archived", "machines"] as const)("restores scroll after clamping once %s arrive", (mode) => {
    sessionStorage.setItem("kin.listScroll", "180");
    const path = mode === "archived" ? "/sessions?scope=archived" : "/sessions";
    if (mode === "archived") archiveProject("/work/alpha");
    if (mode === "rows") fixtures.loaded = false;
    if (mode === "machines") {
      fixtures.tasks = [task("only", "Yesterday chat")];
      fixtures.machinesLoading = true;
    }

    const view = render(phonePage(path));
    const scroller = document.querySelector("[data-phone-scroll]") as HTMLElement;
    scroller.scrollTop = 0;

    if (mode === "rows") fixtures.loaded = true;
    if (mode === "machines") fixtures.machinesLoading = false;
    fixtures.tasks = [task(mode === "archived" ? "archived-only" : "only", "Chat")];
    view.rerender(phonePage(path));
    expect(scroller.scrollTop).toBe(180);
  });

  it("waits before calling empty, draws rows, and keeps empty hint aligned in en/zh and Mac sidebar", async () => {
    fixtures.loaded = false;
    const loadingView = render(phonePage());
    expect(screen.queryByText("No chats yet")).toBeNull();
    loadingView.unmount();

    fixtures.loaded = true;
    fixtures.tasks = [task("only", "Yesterday chat")];
    const listView = render(phonePage());
    expect(await screen.findByRole("button", { name: /Yesterday chat/ })).toBeTruthy();
    await waitFor(() => expect(document.querySelector("[data-session-row='only']")).toBeTruthy());
    listView.unmount();

    fixtures.tasks = [];
    const controlName = (btn: HTMLElement) =>
      (btn.getAttribute("aria-label") ?? btn.textContent ?? "").replace(/⌘N/g, "").replace(/\s+/g, " ").trim();

    for (const c of [
      { locale: "en", title: "No chats yet", button: "New chat" },
      { locale: "zh", title: "还没有对话", button: "新建对话" },
    ] as const) {
      cleanup();
      setLocale(c.locale);
      render(phonePage());
      const title = await screen.findByText(c.title);
      expect(controlName(screen.getByRole("button", { name: c.button }))).toBe(c.button);
      const hint = title.nextElementSibling as HTMLElement;
      expect(hint.tagName).toBe("P");
      expect(hint.textContent).toContain(c.button);
      expect(hint.textContent).not.toMatch(/bottom right|右下角/i);
    }

    cleanup();
    setLocale("en");
    viewport(true);
    render(<MemoryRouter initialEntries={["/"]}><AppShell pendingApprovals={[]}><div /></AppShell></MemoryRouter>);
    const macTitle = await screen.findByText("No chats yet");
    const macLabel = controlName(screen.getByRole("button", { name: /New chat/ }));
    expect(macLabel).toBe("New chat");
    expect((macTitle.nextElementSibling as HTMLElement).textContent).toContain(macLabel);
  });
});
