// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { listAgentSessionsPage, type AgentInfo, type AgentSession, type Project, type Task } from "../../api/client";
import Sidebar from "./Sidebar";
import { setLocale } from "../../i18n";

const fixtures = vi.hoisted(() => ({ tasks: [] as Task[], sessions: [] as AgentSession[], projects: [] as Project[], pending: [] as { task_id: string }[], error: null as string | null }));

vi.mock("../../api/useLiveResources", () => ({
  useTaskList: () => ({ data: fixtures.tasks, loaded: true, error: fixtures.error, pageFull: false, loading: false }),
  usePendingResources: () => ({ data: { approvals: fixtures.pending, questions: [] }, loaded: true, error: null }),
}));

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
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

vi.mock("../../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: [
      { id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] },
      { id: "nas-1", label: "Studio", isSelf: false, online: true, roots: [], agents: [] },
    ],
    loading: false,
    failed: false,
  }),
}));

const viewport = (pointer: "fine" | "coarse" = "fine") =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 768px)" ? true : query === "(pointer: coarse)" ? pointer === "coarse" : false,
    media: query, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));

const task = (id: string, cwd: string, device?: string): Task =>
  ({ id, title: id, cwd, agent: "kin", prompt: "", status: "succeeded", tokens_in: 0, tokens_out: 0, event_epoch: 0, created_at: 1, ...(device ? { executing_device_id: device } : {}) }) as Task;
const session = (id: string, title: string): AgentSession =>
  ({ id, agent_id: "claude-code", external_ref: id, title, cwd: "/work/alpha", status: "idle", first_seen_at: 0, last_seen_at: 0, updated_at: 1, linked: false }) as AgentSession;
const project = (id: string, name: string, root: string): Project =>
  ({ id, name, status: "active", created_at: 1, updated_at: 1, last_active_at: 0, roots: [root] }) as unknown as Project;
const provider = (id: string, name: string, capabilities: string[] = ["session_list"]): AgentInfo => ({ id, name, capabilities }) as AgentInfo;

function LocationProbe() {
  const l = useLocation();
  return <output data-testid="location">{l.pathname}{l.search}</output>;
}

const sidebarElement = (opts: { onNewChat?: () => void; pendingCount?: number; catalog?: AgentInfo[]; importing?: boolean; onImport?: (agents?: string[]) => void } = {}) => (
  <>
    <LocationProbe />
    <Sidebar
      pendingCount={opts.pendingCount ?? 0}
      onNewChat={opts.onNewChat ?? (() => {})}
      agentCatalog={opts.catalog ?? [provider("codex", "Codex")]}
      importingExternalSessions={opts.importing ?? false}
      onImportExternalSessions={opts.onImport ?? vi.fn()}
    />
  </>
);

const renderSidebar = (opts: Parameters<typeof sidebarElement>[0] & { entries?: string[] } = {}) =>
  render(<MemoryRouter initialEntries={opts.entries ?? ["/"]}>{sidebarElement(opts)}</MemoryRouter>);

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  Object.assign(fixtures, { tasks: [], sessions: [], projects: [], pending: [], error: null });
  viewport();
});

describe("Sidebar list, hierarchy & navigation", () => {
  it("renders machine -> project -> conversation hierarchy, typography scale, and no phone chrome", async () => {
    fixtures.tasks = [{ ...task("local-work", "/work/alpha"), created_at: 2 }, { ...task("remote-work", "/srv/beta", "nas-1"), created_at: 1 }];
    renderSidebar({ pendingCount: 3 });

    expect(screen.getAllByRole("searchbox")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /New chat on|Search chats|Open menu/ })).toBeNull();
    expect(document.querySelector("[data-phone-footer], [data-kin-edge-back]")).toBeNull();

    const heading = screen.getByRole("heading", { name: "Chats" });
    const newChat = screen.getByRole("button", { name: /New chat/ });
    expect(heading.parentElement).toBe(newChat.parentElement);
    expect(newChat.textContent).toContain("⌘N");

    const headings = screen.getAllByRole("heading", { level: 2, name: /This machine|Studio/ }).map((n) => n.textContent);
    expect(headings[0]).toContain("This machine");
    expect(headings[1]).toContain("Studio");

    const self = screen.getByRole("heading", { name: /This machine/ }).closest("section")!;
    const remote = screen.getByRole("heading", { name: /Studio/ }).closest("section")!;
    expect(self.textContent).toContain("local-work");
    expect(remote.textContent).not.toContain("remote-work");
    await userEvent.click(within(remote).getByRole("button", { name: /Expand project/ }));
    expect(remote.textContent).toContain("remote-work");

    expect(screen.getByRole("heading", { name: /This machine/ }).className).toContain("text-body");
    expect(document.querySelector('[data-sidebar-indent="project"]')?.className).toContain("pl-4");
    expect(document.querySelector('[data-sidebar-indent="session"]')?.className).toContain("pl-3");

    const inbox = screen.getByRole("link", { name: "Inbox (3)" });
    const archived = screen.getByRole("link", { name: "Archived" });
    const importBtn = screen.getByRole("button", { name: /Import Agent sessions/i });
    expect(inbox.getAttribute("href")).toBe("/inbox");
    expect(archived.getAttribute("href")).toBe("/sessions?scope=archived");
    expect(archived.closest("[data-sidebar-footer]")).toBe(importBtn.closest("[data-sidebar-footer]"));
  });

  it("handles empty projects, archived node exclusions, status filter & load error seeding", async () => {
    fixtures.projects = [project("p-live", "Live project", "/work/live"), project("p-gone", "Gone project", "/work/gone")];
    localStorage.setItem("kin_archived_projects", JSON.stringify(["/work/gone"]));
    const first = renderSidebar();
    expect((await screen.findByRole("button", { name: "Live project" })).textContent).toContain("0");
    expect(screen.queryByRole("button", { name: "Gone project" })).toBeNull();
    first.unmount();

    fixtures.projects = [project("p-empty", "Empty project", "/work/empty")];
    const filtered = renderSidebar({ entries: ["/sessions?status=failed"] });
    expect(screen.getByRole("button", { name: /Failed/ })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Empty project" })).toBeNull());
    filtered.unmount();

    fixtures.error = "boom";
    renderSidebar();
    expect(await screen.findByText("Could not load chats")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Empty project" })).toBeNull();
  });

  it("preserves query params on search, project narrow, and conversation open", async () => {
    const user = userEvent.setup();
    fixtures.projects = [project("p-cover", "Cover project", "/work/cover")];
    fixtures.tasks = [task("cov-chat", "/work/cover")];
    const searchView = renderSidebar({ entries: ["/new?q=draft&find=seed"] });
    await user.type(screen.getByRole("searchbox"), "cov");
    await waitFor(() => expect(screen.getByTestId("location").textContent).toContain("search=cov"));
    expect(screen.getByTestId("location").textContent).toContain("q=draft");
    expect(screen.getByTestId("location").textContent).toContain("find=seed");
    searchView.unmount();

    const narrowView = renderSidebar({ entries: ["/sessions?search=cov"] });
    await user.click(await screen.findByRole("button", { name: "cover" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toContain("project=p-cover"));
    expect(screen.getByTestId("location").textContent).toContain("search=cov");
    narrowView.unmount();

    renderSidebar({ entries: ["/sessions?search=cov&status=succeeded&scope=active&find=seed&q=draft"] });
    await user.click(screen.getByRole("button", { name: /^cov-chat ·/ }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toContain("/tasks/cov-chat"));
    const loc = screen.getByTestId("location").textContent ?? "";
    expect(loc).toContain("search=cov");
    expect(loc).toContain("status=succeeded");
    expect(loc).toContain("scope=active");
    expect(loc).not.toContain("find=");
    expect(loc).not.toContain("q=");
  });

  it("re-reads imported sessions safely, drops stale reads, folds imported sessions, and persists project fold", async () => {
    const pending: Array<(page: { items: AgentSession[]; next_cursor?: string }) => void> = [];
    vi.mocked(listAgentSessionsPage).mockImplementation(() => new Promise((r) => pending.push(r)));
    try {
      const raceView = renderSidebar();
      await waitFor(() => expect(pending).toHaveLength(1));
      window.dispatchEvent(new Event("kin:agent-sessions-changed"));
      await waitFor(() => expect(pending).toHaveLength(2));
      await act(async () => pending[1]!({ items: [session("new-1", "New one"), session("new-2", "New two")] }));
      expect(await screen.findAllByRole("button", { name: /Imported sessions \(2\)/ })).toHaveLength(2);
      await act(async () => pending[0]!({ items: [session("old", "Old")] }));
      expect(screen.getAllByRole("button", { name: /Imported sessions \(2\)/ })).toHaveLength(2);
      raceView.unmount();
    } finally {
      vi.mocked(listAgentSessionsPage).mockReset().mockImplementation(async () => ({ items: fixtures.sessions, next_cursor: undefined }));
    }

    fixtures.tasks = [task("only", "/work/alpha")];
    fixtures.sessions = [session("imp-1", "Old Claude chat"), session("imp-2", "Another chat")];
    fixtures.pending = [{ task_id: "only" }, { task_id: "only" }, { task_id: "only" }];
    const { unmount } = renderSidebar();
    expect(screen.getByRole("button", { name: /only · .*3 awaiting approval/ })).toBeTruthy();

    const trigger = await screen.findByRole("button", { name: "Imported sessions (2)" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(trigger);
    expect(await screen.findByRole("button", { name: /Old Claude chat/ })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Collapse project alpha" }));
    expect(screen.queryByRole("button", { name: /only ·/ })).toBeNull();
    expect(localStorage.getItem("kin_session_folds")).toContain('"mac-1::/work/alpha":false');
    unmount();

    renderSidebar();
    expect(screen.getByRole("button", { name: /Expand project/ })).toBeTruthy();
  });

  it("isolates same path across two machines and pins local-only controls", async () => {
    const user = userEvent.setup();
    fixtures.projects = [project("p-shared", "shared", "/work/shared")];
    fixtures.tasks = [task("local-work", "/work/shared"), task("remote-work", "/work/shared", "nas-1")];
    renderSidebar();

    expect(screen.getAllByRole("button", { name: "shared" })).toHaveLength(2);
    const self = screen.getByRole("heading", { name: /This machine/ }).closest("section")!;
    const remote = screen.getByRole("heading", { name: /Studio/ }).closest("section")!;
    expect(await within(self).findByRole("button", { name: "Show only this project" })).toBeTruthy();
    expect(within(self).getByRole("button", { name: "Pin project" })).toBeTruthy();
    expect(within(remote).queryByRole("button", { name: "Show only this project" })).toBeNull();
    expect((within(remote).getByRole("button", { name: "Show only this project (this machine only)" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(within(remote).getByRole("button", { name: "shared" }));
    expect(screen.getByTestId("location").textContent).toBe("/");
    await user.click(within(remote).getByRole("button", { name: "New conversation in shared" }));
    expect(localStorage.getItem("kin_draft_machine")).toBe("nas-1");
    await user.click(within(self).getByRole("button", { name: "New conversation in shared" }));
    expect(localStorage.getItem("kin_draft_machine")).toBeNull();
    expect(localStorage.getItem("kin_draft_cwd")).toBe("/work/shared");
  });
});

describe("Sidebar pointer modes & import menu", () => {
  it("switches project actions and 44px vs 32px targets between coarse and fine pointers", async () => {
    viewport("coarse");
    fixtures.projects = [project("p-alpha", "alpha", "/work/alpha")];
    fixtures.tasks = [task("one", "/work/alpha")];
    const coarseView = renderSidebar();
    expect(screen.queryByRole("button", { name: "Pin project" })).toBeNull();
    expect(screen.getByRole("button", { name: "Project actions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Collapse project alpha" }).className).toContain("min-h-11 w-11");
    for (const control of [
      screen.getByRole("button", { name: /New chat/ }),
      screen.getByRole("button", { name: "Import Agent sessions" }),
      screen.getByRole("link", { name: "Inbox" }),
      screen.getByRole("link", { name: "Archived" }),
    ]) expect(control.className).toContain("min-h-11");
    coarseView.unmount();

    viewport("fine");
    const onNewChat = vi.fn();
    renderSidebar({ onNewChat });
    const pin = await screen.findByRole("button", { name: "Pin project" });
    expect(pin.parentElement?.className).toContain("group-hover/proj:opacity-100");
    expect(pin.className).not.toContain("opacity-0");
    expect(screen.queryByRole("button", { name: "Project actions" })).toBeNull();
    expect(screen.getByRole("button", { name: /New chat/ }).className).toContain("h-8");
    await userEvent.click(screen.getByRole("button", { name: /New chat/ }));
    expect(onNewChat.mock.calls).toEqual([[]]);
  });

  it("handles provider selection, import-all, busy disabling, and empty capability message in import menu", async () => {
    const user = userEvent.setup();
    const onImport = vi.fn();
    const { rerender } = renderSidebar({ onImport, catalog: [provider("codex", "Codex"), provider("claude-code", "Claude Code"), provider("grok", "Grok", [])] });
    await user.click(screen.getByRole("button", { name: /import agent sessions/i }));
    expect(screen.queryByRole("menuitem", { name: /grok/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: /claude code/i }));
    expect(onImport).toHaveBeenCalledWith(["claude-code"]);

    await user.click(screen.getByRole("button", { name: /import agent sessions/i }));
    await user.click(screen.getByRole("button", { name: /import all available agents/i }));
    expect(onImport).toHaveBeenCalledWith();

    onImport.mockClear();
    await user.click(screen.getByRole("button", { name: /import agent sessions/i }));
    rerender(<MemoryRouter>{sidebarElement({ catalog: [provider("codex", "Codex")], importing: true, onImport })}</MemoryRouter>);
    for (const pat of [/codex/i, /import all available agents/i, /importing agent sessions/i]) {
      expect((screen.getByRole("button", { name: pat }) as HTMLButtonElement).disabled).toBe(true);
    }
    await user.click(screen.getByRole("button", { name: /codex/i }));
    expect(onImport).not.toHaveBeenCalled();

    rerender(<MemoryRouter>{sidebarElement({ catalog: [provider("grok", "Grok", [])], importing: false, onImport })}</MemoryRouter>);
    expect(screen.getByText("No local Agent session providers detected")).toBeTruthy();
  });
});
