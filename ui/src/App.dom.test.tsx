// @vitest-environment jsdom
import { StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import App from "./App";
import { beginUnansweredAccountProbe, endUnansweredAccountProbe } from "./api/account";
import { setLocale } from "./i18n";
import { NO_ACCOUNT, useAppStore } from "./store/appStore";

const client = vi.hoisted(() => ({ getToken: vi.fn<() => string | null>(() => "test-token") }));
vi.mock("./api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api/client")>()),
  getToken: client.getToken, hasStoredToken: vi.fn(() => true), getRoutineUnreadCount: vi.fn(async () => ({ count: 0 })),
}));
vi.mock("./api/useLiveResources", () => ({
  usePendingResources: () => ({ data: { approvals: [], questions: [] }, loaded: true, error: null }),
  useTaskList: () => ({ data: [], loaded: true, error: null, pageFull: false, loading: false }),
}));
vi.mock("./api/sessionSync", () => ({ SessionSync: class { start() {} stop() {} } }));
vi.mock("./hooks/useMachines", () => ({ useMachines: () => ({ machines: [], loading: false, failed: false }) }));
vi.mock("./components/layout/AppShell", () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));
vi.mock("./components/NotificationTaps", () => ({ default: () => null }));
vi.mock("./components/ToastHost", () => ({ default: () => null }));
vi.mock("./pages/NewChatPage", () => ({ default: () => null }));
vi.mock("./pages/RoutinesPage", () => ({ default: () => <div>routines page</div> }));
vi.mock("./pages/SettingsPage", async () => {
  const { useLocation: useLoc } = await import("react-router-dom");
  return { default: function SettingsPageMock() { const loc = useLoc(); return <div>{`settings page ${loc.pathname}${loc.search}`}</div>; } };
});
vi.mock("./pages/TaskSessionHost", () => ({
  default: function HostProbe() {
    const loc = useLocation(), navigate = useNavigate();
    return <div><span data-testid="here">{loc.pathname + loc.search}</span><button type="button" onClick={() => navigate(-1)}>back</button></div>;
  },
}));

const renderAt = (entries: string[]) => render(<MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}><App /></MemoryRouter>);

beforeEach(() => {
  setLocale("en");
  endUnansweredAccountProbe();
  client.getToken.mockReturnValue("test-token");
  useAppStore.setState({ auth: { status: "ok" }, account: NO_ACCOUNT });
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false, media, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
});
afterEach(() => endUnansweredAccountProbe());

describe("App routes & mount gate", () => {
  it("routes retired area URLs and replaces browser history entries", async () => {
    const p = renderAt(["/projects"]);
    expect(await screen.findByText("No chats yet")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Projects" })).toBeNull();
    p.unmount();

    for (const [path, gone] of [["/agents", "agents page"], ["/usage", null]] as const) {
      const v = renderAt([path]);
      expect(await screen.findByText("settings page /settings?tab=operations")).toBeTruthy();
      if (gone) expect(screen.queryByText(gone)).toBeNull();
      v.unmount();
    }

    window.history.replaceState({ idx: 0 }, "", "/projects/p%201");
    const first = render(<BrowserRouter><App /></BrowserRouter>);
    await waitFor(() => expect(window.location.pathname).toBe("/sessions"));
    expect([window.location.search, window.history.state.idx]).toEqual(["?project=p%201", 0]);
    expect(await screen.findByText("No chats match this filter")).toBeTruthy();
    expect(screen.queryByText("project detail page")).toBeNull();
    first.unmount();

    window.history.replaceState({ idx: 0 }, "", "/agent-sessions/s%201");
    render(<BrowserRouter><App /></BrowserRouter>);
    await waitFor(() => expect(window.location.pathname).toBe("/sessions"));
    expect([window.location.search, window.history.state.idx]).toEqual(["?agent=s%201", 0]);
    expect(screen.queryByText("Back to chats")).toBeNull();
  });

  it("redirects /machines/:device/tasks/:id preserving query and replacing history", async () => {
    const a = renderAt(["/machines/dev-a/tasks/run-1"]);
    expect((await screen.findByTestId("here")).textContent).toBe("/tasks/run-1?device=dev-a");
    a.unmount();

    const b = renderAt(["/machines/dev-a/tasks/run-1?focus=appr-1&keep=1"]);
    expect((await screen.findByTestId("here")).textContent).toBe("/tasks/run-1?device=dev-a&focus=appr-1&keep=1");
    b.unmount();

    renderAt(["/routines", "/machines/dev-a/tasks/run-1"]);
    expect((await screen.findByTestId("here")).textContent).toBe("/tasks/run-1?device=dev-a");
    fireEvent.click(screen.getByText("back"));
    expect(screen.getByTestId("here").textContent).toBe("/routines");
  });

  it("handles unanswered probe and missing-account fallback under StrictMode", () => {
    client.getToken.mockReturnValue(null);
    beginUnansweredAccountProbe();
    useAppStore.getState().setAuthOk();
    const first = render(<StrictMode><MemoryRouter initialEntries={["/new"]}><App /></MemoryRouter></StrictMode>);
    expect(useAppStore.getState().account.enabled).toBe(false);
    expect(useAppStore.getState().auth).toEqual({ status: "ok" });
    first.unmount();

    endUnansweredAccountProbe();
    useAppStore.getState().setAccount(NO_ACCOUNT);
    useAppStore.getState().setAuthOk();
    render(<StrictMode><MemoryRouter initialEntries={["/new"]}><App /></MemoryRouter></StrictMode>);
    expect(useAppStore.getState().auth).toEqual({ status: "need_token", reason: "missing" });
  });
});
