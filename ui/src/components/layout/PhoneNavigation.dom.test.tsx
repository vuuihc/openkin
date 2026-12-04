// @vitest-environment jsdom
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter, MemoryRouter, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import AppShell from "./AppShell";
import Sheet from "../mobile/Sheet";
import SessionsPage from "../../pages/SessionsPage";
import SessionsRoute from "../../pages/SessionsRoute";
import NewChatPage from "../../pages/NewChatPage";
import AgentsPage from "../../pages/AgentsPage";
import RoutinesPage from "../../pages/RoutinesPage";
import { AgentSessionEntryRedirect } from "../../App";
import { setLocale } from "../../i18n";
import { useLeaveGuard } from "../../hooks/useLeaveGuard";
import { resetLeaveGuard } from "../../lib/leaveGuard";
import { synthesizePhoneParent } from "../../lib/phoneDeepLinkParent";
import { phonePush } from "../../lib/phoneNavigation";
import { forgetPlaceReturn, rememberDeviceNewReturn, rememberPlaceReturn, takeDeviceNewReturn, takePlaceReturn } from "../../lib/placeReturn";
import type { AgentSession, Approval, Project, Task, UserQuestion } from "../../api/client";

const guard = vi.hoisted(() => ({ current: (() => true) as () => boolean }));
const fixtures = vi.hoisted(() => ({
  wide: false,
  mediaWide: false,
  tasks: [] as Task[],
  sessions: [] as AgentSession[],
  projects: [] as Project[],
  pending: { approvals: [] as Approval[], questions: [] as UserQuestion[] },
}));
const api = vi.hoisted(() => ({
  attach: vi.fn(async () => ({ task: { id: "task-1" } })),
  createTask: vi.fn(async () => ({
    id: "task-2", title: "keep going", status: "queued", agent: "kin", cwd: "/work", prompt: "keep going",
    tokens_in: 0, tokens_out: 0, event_epoch: 0, created_at: 1,
  })),
}));

vi.mock("../../api/useLiveResources", () => ({
  useTaskList: () => ({ data: fixtures.tasks, loaded: true, error: null, pageFull: false, loading: false }),
  useTaskResource: () => ({ data: { task: undefined }, loaded: true, error: null }),
  usePendingResources: () => ({ data: fixtures.pending, loaded: true, error: null }),
}));

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  const pending = () => new Promise<never>(() => {});
  return {
    ...actual,
    isAuthenticated: vi.fn(() => true),
    listAgentSessionsPage: vi.fn(async () => ({ items: fixtures.sessions, next_cursor: undefined })),
    listAgentSessions: vi.fn(async () => fixtures.sessions),
    listProjects: vi.fn(async () => fixtures.projects),
    getProject: vi.fn(async (id: string) => ({ id, name: "alpha", mode: "ship", status: "active", roots: ["/work/alpha"], created_at: 1, updated_at: 2, last_active_at: 3 })),
    listProjectTasks: vi.fn(async () => []),
    getOnePager: vi.fn(async (id: string) => ({ project_id: id, markdown: "Summary", updated_at: 1 })),
    listProjectArtifacts: vi.fn(async () => []),
    getProjectPulse: vi.fn(async () => null),
    listRoutines: vi.fn(async () => ({ routines: [], has_more: false })),
    listRoutineRuns: vi.fn(async () => ({ routines: [], runs: [], has_more: false })),
    listTasks: vi.fn(async () => []),
    ensureProject: vi.fn(async () => ({ id: "project-1", name: "alpha" })),
    getSettings: vi.fn(async () => null),
    getUsageSummary: vi.fn(async () => []),
    getUsageLimits: vi.fn(async () => []),
    listAgents: vi.fn(async () => [{ id: "claude-code", name: "Claude Code", installed: false, available: false, default: false, models: [], model_list_source: "none", model_list_status: "available", permission_modes: ["default"] }]),
    listAgentManagement: vi.fn(async () => [{ id: "claude-code", install_cmd: "npm i -g @anthropic-ai/claude-code", update_cmd: "" }]),
    getAgentSession: vi.fn(async () => ({
      id: "s1", agent_id: "claude-code", external_ref: "ref-1", title: "Yesterday session", cwd: "/work",
      status: "idle", first_seen_at: 1, last_seen_at: 2, updated_at: 2, linked: false, capabilities: ["session_attach"],
    })),
    getAgentSessionHistory: vi.fn(async () => ({ items: [], prev_cursor: "" })),
    attachAgentSession: api.attach,
    createTask: api.createTask,
    recentCwds: pending,
    getRoutingOptions: pending,
    findProjectByRoot: pending,
    serverVersion: vi.fn().mockResolvedValue({ desktop_id: "desktop-hub", desktop_name: "hub" }),
    listMachines: vi.fn().mockResolvedValue([]),
  };
});

vi.mock("../../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: [{ id: "mac-1", label: "Test node", isSelf: true, online: true, roots: ["/work"], agents: [] }],
    agents: [
      { id: "kin", name: "Kin", installed: true, available: true, default: true, models: [] },
      { id: "claude-code", name: "Claude Code", installed: false, available: false, default: false, models: [] },
    ],
    loading: false,
    failed: false,
    refresh: () => {},
  }),
}));
vi.mock("../../hooks/useMinWidth", () => ({ useMinWidth: () => fixtures.wide }));
vi.mock("../../hooks/useAgentRoles", () => ({ useAgentRoles: () => [] }));
vi.mock("../../hooks/useAgentSessionImport", () => ({
  useAgentSessionImport: () => ({ importing: false, importEveryMachine: vi.fn(async () => ({ imported: 0, providers: {} })) }),
  importsInFlight: () => false,
}));
vi.mock("../../hooks/useApprovalDecision", () => ({ useApprovalDecision: () => ({ busy: {}, decide: vi.fn() }) }));
vi.mock("../../lib/desktop", () => ({ isKinDesktop: () => false }));
vi.mock("../terminal/TerminalPanel", () => ({ default: () => null }));
vi.mock("../chat/ChatStream", () => ({ default: () => <div data-testid="chat" /> }));
vi.mock("../chat/Composer", () => ({
  default: ({ initialValue, onSubmit, busy }: { initialValue?: string; onSubmit: (text: string) => Promise<void> | void; busy?: boolean }) => (
    <div>
      <span data-testid="composer-value">{initialValue}</span>
      <button type="button" data-testid="composer-send" disabled={busy} onClick={() => void Promise.resolve(onSubmit("keep going")).catch(() => {})}>
        continue
      </button>
    </div>
  ),
}));

const viewport = (mediaWide = fixtures.mediaWide) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 768px)" ? mediaWide : false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));

const task = (id: string, title = id): Task =>
  ({ id, title, cwd: "/work/alpha", agent: "kin", prompt: "", status: "succeeded", tokens_in: 0, tokens_out: 0, event_epoch: 0, created_at: 1 }) as Task;

const importedSession = (): AgentSession =>
  ({
    id: "s1", agent_id: "claude-code", external_ref: "ref-1", title: "Yesterday session", cwd: "/work",
    status: "idle", first_seen_at: 1, last_seen_at: 2, updated_at: 2, linked: false, capabilities: ["session_attach"],
  }) as AgentSession;

const approval = (id: string, taskId: string): Approval =>
  ({ id, task_id: taskId, kind: "tool", payload: {}, decision: "pending", created_at: 1 });

const question = (id: string, taskId: string): UserQuestion =>
  ({ id, task_id: taskId, payload: { question: "Which way?", options: [{ label: "A" }] }, status: "pending", created_at: 1 }) as UserQuestion;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function GuardedPage({ label = "guarded page" }: { label?: string }) {
  useLeaveGuard(() => guard.current(), true);
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>Open tab modal</button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Tab modal">sheet content</Sheet>
      {label}
    </div>
  );
}

function DetailPageFixture() {
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const dirty = editing && draft !== "";
  const canLeave = () => !dirty || window.confirm("Your summary is unsaved. Leave anyway?");
  useLeaveGuard(canLeave, dirty);
  return (
    <div>
      <h1>alpha</h1>
      {editing && <textarea aria-label="One-line summary" value={draft} onChange={(e) => setDraft(e.target.value)} />}
      <button type="button" onClick={() => setEditing(true)}>Edit</button>
      <button type="button" onClick={() => { if (canLeave()) navigate(-1); }}>Back</button>
    </div>
  );
}

function ConversationProbe() {
  const navigate = useNavigate();
  const location = useLocation();
  return <><div>conversation page</div><button type="button" onClick={() => phonePush(navigate, location, "/routines")}>Open routines</button></>;
}

function LocationProbe() {
  const l = useLocation();
  return <div data-testid="phone-location">{`${l.pathname}${l.search}`}</div>;
}

function DirtySettings() {
  const [text, setText] = useState("");
  useLeaveGuard(() => (typeof window.confirm === "function" ? window.confirm("Discard settings draft?") : true), text.trim() !== "");
  return <input aria-label="settings draft" value={text} onChange={(e) => setText(e.target.value)} />;
}

function SettingsAtTab() {
  const [params] = useSearchParams();
  return params.get("tab") === "operations" ? <AgentsPage /> : <DirtySettings />;
}

let jump: ((to: string) => void) | null = null;
function Jump() {
  const navigate = useNavigate();
  jump = (to: string) => navigate(to);
  return null;
}

const shell = (initialEntries: string[], pendingApprovals: Approval[] = []) =>
  render(
    <MemoryRouter initialEntries={initialEntries}>
      <AppShell pendingApprovals={pendingApprovals}>
        <Routes>
          <Route path="/sessions" element={<SessionsPage />} />
          <Route path="/new" element={<div>draft page</div>} />
          <Route path="/routines" element={<GuardedPage label="routines page" />} />
          <Route path="/agents" element={<div>agents page</div>} />
          <Route path="/settings" element={<div>settings page</div>} />
          <Route path="/inbox" element={<div>inbox page</div>} />
          <Route path="/tasks/:id" element={<div>conversation page</div>} />
          <Route path="/agent-sessions/:id" element={<DetailPageFixture />} />
          <Route path="/guarded" element={<GuardedPage />} />
        </Routes>
        <LocationProbe />
      </AppShell>
    </MemoryRouter>,
  );

function browser(entries: string[], options?: { realSessions?: boolean; synthesize?: boolean }) {
  window.history.replaceState({ idx: 0 }, "", entries[0]);
  entries.slice(1).forEach((url, index) => window.history.pushState({ idx: index + 1 }, "", url));
  if (options?.synthesize) synthesizePhoneParent();
  return render(
    <BrowserRouter>
      <Jump />
      <AppShell pendingApprovals={[]}>
        <Routes>
          <Route path="/sessions" element={options?.realSessions ? <SessionsRoute /> : <SessionsPage />} />
          <Route path="/new" element={<NewChatPage />} />
          <Route path="/routines" element={<RoutinesPage />} />
          <Route path="/agents" element={<Navigate to="/settings?tab=operations" replace />} />
          <Route path="/agent-sessions/:id" element={<AgentSessionEntryRedirect />} />
          <Route path="/settings" element={<SettingsAtTab />} />
          <Route path="/tasks/:id" element={<ConversationProbe />} />
        </Routes>
      </AppShell>
    </BrowserRouter>,
  );
}

const pointer = (node: Element, type: string, clientX: number, clientY = 20) => {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 });
  Object.assign(event, { pointerId: 1, pointerType: "touch", isPrimary: true });
  fireEvent(node, event);
};
const drag = (target: Element, start = 200, end = 90) => { pointer(target, "pointerdown", start); pointer(target, "pointermove", end); pointer(target, "pointerup", end); };
const edgeBack = () => { const edge = document.querySelector("[data-kin-edge-back]"); expect(edge).toBeTruthy(); drag(edge as Element, 5, 90); };
const onOperationsTab = () => window.location.pathname === "/settings" && new URLSearchParams(window.location.search).get("tab") === "operations";
const histIdx = () => (window.history.state as { idx: number }).idx;
const atPath = (path: string) => waitFor(() => expect(window.location.pathname).toBe(path));
const backTo = (path: string) => { act(() => window.history.back()); return atPath(path); };

beforeEach(() => {
  cleanup();
  resetLeaveGuard();
  guard.current = () => true;
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  forgetPlaceReturn();
  api.attach.mockClear();
  api.createTask.mockClear();
  Object.assign(fixtures, { wide: false, mediaWide: false, tasks: [], sessions: [], projects: [], pending: { approvals: [], questions: [] } });
  localStorage.setItem("kin_draft_cwd", "/work");
  window.history.replaceState({ idx: 0 }, "", "/");
  jump = null;
  viewport();
});

describe("phone tabs, touch pan, waiting badge & memory", () => {
  it("ignores horizontal drags on root pages and keeps touchAction pan-y pinch-zoom", () => {
    shell(["/sessions"]);
    const main = document.querySelector("main") as HTMLElement;
    expect(main.style.touchAction).toContain("pan-y");
    expect(main.style.touchAction).toContain("pinch-zoom");
    expect(main.style.touchAction).not.toContain("pan-x");
    drag(main, 200, 90);
    expect(screen.getByRole("heading", { name: "Chats" })).toBeTruthy();
    cleanup();

    shell(["/routines"]);
    const routinesMain = document.querySelector("main") as HTMLElement;
    drag(routinesMain, 200, 90);
    drag(routinesMain, 90, 200);
    expect(screen.getByText("routines page")).toBeTruthy();
    expect(screen.queryByText("agents page")).toBeNull();
  });

  it("shows waiting badge inside Chats link, hides at 0, and keeps tab bar only on roots", () => {
    fixtures.pending = { approvals: [approval("a1", "t1"), approval("a2", "t2")], questions: [question("q1", "t1")] };
    shell(["/sessions"]);
    const chats = screen.getByRole("link", { name: /Chats/ });
    expect(within(chats).getByText("3 waiting for you")).toBeTruthy();
    expect(chats.querySelectorAll("button")).toHaveLength(0);
    cleanup();

    fixtures.pending = { approvals: [], questions: [] };
    shell(["/sessions"]);
    expect(screen.getByRole("link", { name: "Chats" }).textContent).not.toContain("waiting for you");
    cleanup();

    shell(["/sessions", "/tasks/x"]);
    expect(screen.getByText("conversation page")).toBeTruthy();
    expect(document.querySelector("[data-phone-footer]")).toBeNull();
  });

  it.each([["/routines", "routines page", "Routines"], ["/settings?tab=operations", "settings page", "Agent Ops"], ["/settings", "settings page", "Settings"]])("shows 4 equal tabs with active mark on %s", (path, text, current) => {
    shell([path]);
    expect(screen.getByText(text)).toBeTruthy();
    expect(document.querySelector("[data-phone-footer]")?.querySelectorAll("a")).toHaveLength(4);
    const marked = document.querySelectorAll("[data-phone-footer] a[aria-current='page']");
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain(current);
    expect(screen.queryByRole("link", { name: "Archived" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(document.querySelector("[data-kin-edge-back]")).toBeNull();
  });

  it("remembers each tab's last URL and draws one level-1 heading per root", async () => {
    const user = userEvent.setup();
    shell(["/settings?tab=operations"]);
    await user.click(screen.getByRole("link", { name: "Routines" }));
    await waitFor(() => expect(screen.getByText("routines page")).toBeTruthy());
    await user.click(screen.getByRole("link", { name: "Settings" }));
    await waitFor(() => expect(screen.getByTestId("phone-location").textContent).toBe("/settings"));
    await user.click(screen.getByRole("link", { name: "Agent Ops" }));
    await waitFor(() => expect(screen.getByTestId("phone-location").textContent).toBe("/settings?tab=operations"));
    cleanup();

    sessionStorage.clear();
    shell(["/routines?device=m2"]);
    await user.click(screen.getByRole("link", { name: "Settings" }));
    await user.click(screen.getByRole("link", { name: "Routines" }));
    await waitFor(() => expect(screen.getByTestId("phone-location").textContent).toBe("/routines?device=m2"));

    for (const [path, name] of [["/sessions", "Chats"], ["/routines", "Routines"], ["/agents", "Agent Ops"], ["/settings", "Settings"]] as const) {
      cleanup();
      shell([path]);
      expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([name]);
    }
  });

  it("keeps New chat secondary in header, treats archive/search as scopes, and drops stale returns", () => {
    shell(["/sessions"]);
    const btn = screen.getByRole("button", { name: "New chat" });
    expect(btn.closest("header")).toBeTruthy();
    expect(btn.getAttribute("data-phone-return")).toBe("new");
    expect(btn.className).toContain("kin-btn-secondary");
    expect(btn.className).not.toContain("kin-btn-primary");
    expect(document.querySelectorAll("[data-phone-return='new']")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Search chats" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open menu" })).toBeNull();
    expect(document.querySelector("[data-phone-dock]")).toBeNull();
    cleanup();

    shell(["/sessions?scope=archived&search=alpha"]);
    const chats = screen.getByRole("link", { name: "Chats" });
    expect(chats.getAttribute("aria-current")).toBe("page");
    expect(chats.getAttribute("href")).toContain("scope=archived");
    expect(chats.getAttribute("href")).toContain("search=alpha");
    expect(screen.getByRole("button", { name: "Search chats" })).toBeTruthy();
    cleanup();

    rememberDeviceNewReturn("__self__");
    rememberPlaceReturn("settings");
    shell(["/sessions"]);
    expect(takePlaceReturn()).toBeNull();
    expect(takeDeviceNewReturn()).toBeNull();
  });
});

describe("destinations, back focus, and leave guards", () => {
  it.each([["Routines", "routines page"], ["Agent Ops", "settings page"], ["Settings", "settings page"]])("returns from %s to Chats with focus on its tab", async (label, text) => {
    const user = userEvent.setup();
    shell(["/sessions"]);
    await user.click(screen.getByRole("link", { name: label }));
    expect(screen.getByText(text)).toBeTruthy();
    await user.click(screen.getByRole("link", { name: "Chats" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("link", { name: label })));
  });

  it("returns from conversation via edgeBack with row focused, and synthesizes list for cold task", async () => {
    const user = userEvent.setup();
    fixtures.tasks = [task("only", "Yesterday chat")];
    shell(["/sessions"]);
    await user.click(await screen.findByRole("button", { name: /Yesterday chat/ }));
    expect(screen.getByText("conversation page")).toBeTruthy();
    edgeBack();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: /Yesterday chat/ })));
    cleanup();

    shell(["/tasks/x"]);
    edgeBack();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Chats" })).toBeTruthy());
  });

  it("closes draft onto list (even over conversation or cold /new), restoring search/scope and focus", async () => {
    const user = userEvent.setup();
    shell(["/tasks/x", "/new"]);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "Chats" })).toBeTruthy());
    expect(screen.queryByText("conversation page")).toBeNull();
    cleanup();

    shell(["/new"]);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Search chats" })).toBeTruthy());
    cleanup();

    browser(["/sessions?search=alpha&scope=archived"]);
    expect(((await screen.findByRole("searchbox")) as HTMLInputElement).value).toBe("alpha");
    await user.click(screen.getByRole("button", { name: "New chat" }));
    await atPath("/new");
    const draftIdx = histIdx();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await atPath("/sessions");
    expect(window.location.search).toBe("?search=alpha&scope=archived");
    expect(histIdx()).toBeLessThan(draftIdx);
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector("[data-phone-return='new']")));
  });

  it("guards detail Back, edgeBack, Cmd+N, and Cmd+K palette", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      shell(["/sessions", "/agent-sessions/a1"]);
      await screen.findByRole("heading", { name: "alpha" });
      expect(screen.getAllByRole("button", { name: "Back" })).toHaveLength(1);
      await user.click(screen.getByRole("button", { name: "Edit" }));
      await user.type(screen.getByRole("textbox"), "Changed");
      await user.click(screen.getByRole("button", { name: "Back" }));
      expect(confirm).toHaveBeenCalledWith("Your summary is unsaved. Leave anyway?");
      edgeBack();
      fireEvent.keyDown(window, { key: "n", metaKey: true });
      expect(confirm.mock.calls.length).toBeGreaterThanOrEqual(3);
      expect(screen.getByRole("heading", { name: "alpha" })).toBeTruthy();

      confirm.mockReturnValue(true);
      await user.click(screen.getByRole("button", { name: "Back" }));
      await waitFor(() => expect(screen.getByRole("heading", { name: "Chats" })).toBeTruthy());
      cleanup();
    } finally {
      confirm.mockRestore();
    }

    const canLeave = vi.fn(() => false);
    guard.current = canLeave;
    shell(["/sessions", "/guarded"]);
    await user.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.keyDown(window, { key: "n", metaKey: true });
    edgeBack();
    expect(canLeave).toHaveBeenCalledTimes(3);
    expect(screen.getByText("guarded page")).toBeTruthy();

    canLeave.mockClear().mockReturnValue(true);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await user.click(await screen.findByRole("button", { name: /New chat/ }));
    expect(canLeave).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText("draft page")).toBeTruthy());
  });

  it("hides floating approval on /inbox and keeps it on /settings", () => {
    const first = shell(["/inbox"], [approval("a1", "task-1")]);
    expect(screen.queryByLabelText("Waiting")).toBeNull();
    first.unmount();
    shell(["/settings"], [approval("a1", "task-1")]);
    expect(screen.getByLabelText("Waiting")).toBeTruthy();
  });
});

describe("real history stack, push targets & deep links", () => {
  it("rewrites archive scope, narrows project without push, and handles peer root & palette draft", async () => {
    const user = userEvent.setup();
    fixtures.tasks = [task("listed-chat")];
    browser(["/sessions"]);
    await screen.findByRole("heading", { name: "Chats" });
    await user.click(screen.getByRole("button", { name: "Filter" }));
    await user.click(screen.getByRole("button", { name: "Archived" }));
    await waitFor(() => expect(window.location.search).toContain("scope=archived"));
    expect(histIdx()).toBe(0);
    cleanup();

    browser(["/sessions?search=alpha&scope=archived"]);
    await user.click(await screen.findByRole("link", { name: "Routines" }));
    await atPath("/routines");
    expect(histIdx()).toBe(0);
    await user.click(screen.getByRole("link", { name: "Chats" }));
    await atPath("/sessions");
    expect(window.location.search).toContain("search=alpha");
    expect(window.location.search).toContain("scope=archived");
    cleanup();

    browser(["/tasks/listed-chat?panel=files"], { synthesize: true });
    expect(histIdx()).toBe(2);
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(window.location.pathname).toBe("/tasks/listed-chat");
    await backTo("/sessions");
    cleanup();

    browser(["/routines"]);
    expect((await screen.findAllByRole("heading", { name: "Routines" })).length).toBeGreaterThan(0);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    await user.click(await screen.findByRole("button", { name: /New chat/ }));
    await atPath("/new");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await atPath("/sessions");
    cleanup();

    browser(["/sessions"]);
    await user.click(await screen.findByRole("button", { name: /listed-chat/ }));
    await atPath("/tasks/listed-chat");
    await user.click(screen.getByRole("button", { name: "Open routines" }));
    await atPath("/routines");
    await user.click(screen.getByRole("link", { name: "Chats" }));
    await atPath("/sessions");
    expect(histIdx()).toBe(0);
  });

  it("manages Agent Ops / draft replacement on phone and nested push on Mac", async () => {
    const user = userEvent.setup();
    browser(["/sessions"]);
    await screen.findByRole("heading", { name: "Chats" });
    await user.click(screen.getByRole("link", { name: "Agent Ops" }));
    await waitFor(() => expect(onOperationsTab()).toBe(true));

    const actions = (await screen.findAllByRole("button", { name: /^Actions — Claude Code$/ })).find((b) => b.getAttribute("aria-haspopup") === "dialog")!;
    await user.click(actions);
    await user.click(within(await screen.findByRole("dialog", { name: "Claude Code" })).getByRole("button", { name: /^Ask default Agent to install/ }));
    await atPath("/new");
    expect(screen.getByTestId("composer-value").textContent).toContain("Please install Claude Code");
    expect(histIdx()).toBe(1);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await atPath("/sessions");
    cleanup();

    localStorage.setItem("kin_draft_prompt", "unsent words");
    browser(["/sessions"]);
    await screen.findByRole("heading", { name: "Chats", level: 1 });
    await user.click(document.querySelector("[data-phone-return='new']") as HTMLElement);
    await atPath("/new");
    await user.click(screen.getByRole("button", { name: "Manage agents →" }));
    await waitFor(() => expect(onOperationsTab()).toBe(true));
    expect(histIdx()).toBe(1);
    await user.click(screen.getByRole("link", { name: "Chats" }));
    await atPath("/sessions");
    await user.click(document.querySelector("[data-phone-return='new']") as HTMLElement);
    expect(screen.getByTestId("composer-value").textContent).toBe("unsent words");
    cleanup();

    fixtures.wide = true;
    viewport(true);
    browser(["/sessions"]);
    await screen.findByRole("heading", { name: "Chats", level: 1 });
    await user.click(document.querySelector("[data-phone-return='new']") as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Manage agents →" }));
    await waitFor(() => expect(onOperationsTab()).toBe(true));
    expect(histIdx()).toBe(2);
    await backTo("/new");
  });

  it("replaces draft on send and pushes or replaces when continuing an imported session", async () => {
    const user = userEvent.setup();
    browser(["/sessions"]);
    await screen.findByRole("heading", { name: "Chats", level: 1 });
    await user.click(document.querySelector("[data-phone-return='new']") as HTMLElement);
    await user.click(screen.getByTestId("composer-send"));
    await atPath("/tasks/task-2");
    expect(histIdx()).toBe(1);
    await backTo("/sessions");
    cleanup();

    fixtures.sessions = [importedSession()];
    browser(["/sessions"]);
    await user.click(await screen.findByRole("button", { name: "Search chats" }));
    await user.type(screen.getByRole("searchbox"), "Yesterday");
    await user.click(await screen.findByRole("button", { name: /Yesterday session/ }));
    await screen.findByRole("dialog", { name: /Yesterday session/ });
    await user.click(await screen.findByTestId("composer-send"));
    await atPath("/tasks/task-1");
    expect(api.attach).toHaveBeenCalledWith("s1", { prompt: "keep going" });
    expect(histIdx()).toBe(1);
    await backTo("/sessions");
    cleanup();

    fixtures.wide = true;
    fixtures.mediaWide = true;
    viewport(true);
    browser(["/sessions", "/agent-sessions/s1"], { realSessions: true });
    await user.click(within(await screen.findByRole("dialog", { name: /Yesterday session/ })).getByTestId("composer-send"));
    await atPath("/tasks/task-1");
    expect(histIdx()).toBe(2);
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe("?agent=s1"));
    await screen.findByRole("dialog", { name: /Yesterday session/ });
    cleanup();

    const attach = deferred<{ task: { id: string } }>();
    api.attach.mockImplementationOnce(() => attach.promise);
    browser(["/sessions", "/agent-sessions/s1"], { realSessions: true });
    await user.click(within(await screen.findByRole("dialog", { name: /Yesterday session/ })).getByTestId("composer-send"));
    act(() => jump!("/settings"));
    fireEvent.change(await screen.findByLabelText("settings draft"), { target: { value: "settings words" } });
    await act(async () => { attach.resolve({ task: { id: "task-1" } }); await attach.promise; });
    expect(window.location.pathname).toBe("/settings");
    expect((screen.getByLabelText("settings draft") as HTMLInputElement).value).toBe("settings words");
    cleanup();

    const attachWide = deferred<{ task: { id: string } }>();
    fixtures.wide = false;
    fixtures.mediaWide = false;
    viewport(false);
    api.attach.mockImplementationOnce(() => attachWide.promise);
    browser(["/sessions", "/agent-sessions/s1"], { realSessions: true });
    await user.click(within(await screen.findByRole("dialog", { name: /Yesterday session/ })).getByTestId("composer-send"));
    fixtures.mediaWide = true;
    viewport(true);
    await act(async () => { attachWide.resolve({ task: { id: "task-1" } }); await attachWide.promise; });
    await atPath("/tasks/task-1");
    expect(histIdx()).toBe(2);
  });
});
