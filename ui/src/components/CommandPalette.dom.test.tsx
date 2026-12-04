// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { DEFAULT_LOCALE, setLocale, t } from "../i18n";
import { resetLeaveGuard, setLeaveGuard } from "../lib/leaveGuard";
import CommandPalette from "./CommandPalette";

const api = vi.hoisted(() => ({ listTasks: vi.fn(), searchTranscript: vi.fn(), listProjects: vi.fn() }));

vi.mock("../api/client", async () => {
  const actual = await vi.importActual<typeof import("../api/client")>("../api/client");
  return { ...actual, isAuthenticated: () => true, ...api };
});

function Probe({ onNewChat = vi.fn() }: { onNewChat?: () => void } = {}) {
  const loc = useLocation();
  const navigate = useNavigate();
  const action = useNavigationType();
  return (
    <>
      <span data-testid="path">{loc.pathname}</span>
      <span data-testid="action">{action}</span>
      <button type="button" onClick={() => navigate(-1)}>back</button>
      <CommandPalette open onClose={vi.fn()} onNewChat={onNewChat} onTogglePanel={vi.fn()} panelCtx={{ taskId: null, remote: false, desktop: false }} />
    </>
  );
}

const setViewport = (wide: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: wide && q === "(min-width: 768px)", media: q, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));

beforeEach(() => {
  resetLeaveGuard();
  vi.unstubAllGlobals();
  setLocale("en");
  api.listTasks.mockReset().mockResolvedValue([]);
  api.listProjects.mockReset().mockResolvedValue([]);
  api.searchTranscript.mockReset().mockResolvedValue({ matches: [], truncated: false });
});
afterEach(() => setLocale(DEFAULT_LOCALE));

describe("CommandPalette", () => {
  it("lists actions without chats/messages queries, navigates with phone replace vs desktop push, and checks leaveGuard once", async () => {
    setViewport(false);
    const vPhone = render(<MemoryRouter initialEntries={["/sessions", "/routines"]}><Probe /></MemoryRouter>);
    expect(screen.getByText(t("palette.actions"))).toBeTruthy();
    expect(screen.queryByText("Messages")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(t("palette.search")), { target: { value: "release token" } });
    await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
    expect(api.listTasks).not.toHaveBeenCalled();
    expect(api.searchTranscript).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText(t("palette.search")), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByTestId("path").textContent).toBe("/settings");
    fireEvent.click(screen.getByRole("button", { name: "back" }));
    expect(screen.getByTestId("path").textContent).toBe("/sessions");
    vPhone.unmount();

    setViewport(true);
    const vMac = render(<MemoryRouter initialEntries={["/sessions", "/routines"]}><Probe /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "back" }));
    expect(screen.getByTestId("path").textContent).toBe("/routines");
    vMac.unmount();

    setViewport(false);
    window.history.replaceState({ idx: 0 }, "", "/routines");
    const vCold = render(<BrowserRouter><Probe /></BrowserRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(screen.getByTestId("path").textContent).toBe("/settings"));
    expect(screen.getByTestId("action").textContent).toBe("REPLACE");
    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).not.toBe("/sessions"));
    vCold.unmount();

    setLeaveGuard(() => false);
    const onNewDenied = vi.fn();
    const vDeny = render(<MemoryRouter initialEntries={["/routines"]}><Probe onNewChat={onNewDenied} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByTestId("path").textContent).toBe("/routines");
    fireEvent.click(screen.getByRole("button", { name: /New chat/ }));
    expect(onNewDenied).not.toHaveBeenCalled();
    vDeny.unmount();

    const canLeave = vi.fn(() => true);
    setLeaveGuard(canLeave);
    const onNewAllowed = vi.fn();
    const vAllow = render(<MemoryRouter initialEntries={["/routines"]}><Probe onNewChat={onNewAllowed} /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: /New chat/ }));
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(canLeave).toHaveBeenCalledTimes(2);
    expect(onNewAllowed).toHaveBeenCalledWith(true);
    vAllow.unmount();
  });
});
