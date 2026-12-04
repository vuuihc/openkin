// @vitest-environment jsdom
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter, Route, Routes, useNavigate } from "react-router-dom";
import AppShell from "./AppShell";
import Sheet from "../mobile/Sheet";
import SettingsPage from "../../pages/SettingsPage";
import { setLocale } from "../../i18n";
import { isLeaveGuardArmed, resetLeaveGuard, runGuardedNavigation } from "../../lib/leaveGuard";
import { useAppStore } from "../../store/appStore";
import type { Settings } from "../../api/client";

const baseSettings = {
  "notify.quota_wait_after_secs": "900",
  "ui.base_url": "http://127.0.0.1:7777",
  "relay.url": "",
  price_table: "{}",
  agent_limits: "{}",
  agent_roles: "[]",
  "agent.default": "",
  limit_policy: "wait",
  "limit_policy.fallback_agents": "[]",
  "provider.active_id": "",
  "cloudflare.authenticated": "false",
} as unknown as Settings;

const fixtures = vi.hoisted(() => ({ settings: {} as Record<string, string> }));

vi.mock("../../api/useLiveResources", () => ({
  useTaskList: () => ({ data: [], loaded: true, error: null, pageFull: false, loading: false }),
  useTaskResource: () => ({ data: { task: undefined }, loaded: true, error: null }),
  usePendingResources: () => ({ data: { approvals: [], questions: [] }, loaded: true, error: null }),
}));

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return {
    ...actual,
    getSettings: vi.fn(async () => fixtures.settings as unknown as Settings),
    updateSettings: vi.fn(async (body: Record<string, string>) => {
      fixtures.settings = { ...fixtures.settings, ...body };
      return fixtures.settings as unknown as Settings;
    }),
    listProviders: vi.fn(async () => ({ active_id: "", providers: [] })),
    listAgents: vi.fn(async () => []),
    listAgentProviders: vi.fn(async () => []),
    listPushDevices: vi.fn(async () => ({ devices: [], apns_configured: false })),
    listAgentSessionsPage: vi.fn(async () => ({ items: [], next_cursor: undefined })),
    listProjects: vi.fn(async () => []),
    listMachines: vi.fn(async () => []),
    isAuthenticated: vi.fn(() => true),
    serverVersion: vi.fn().mockResolvedValue({ desktop_id: "desktop-hub", desktop_name: "hub" }),
  };
});

vi.mock("../../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: [{ id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] }],
    loading: false,
    failed: false,
  }),
}));
vi.mock("../../hooks/useMinWidth", () => ({ useMinWidth: () => false }));
vi.mock("../../hooks/useAgentSessionImport", () => ({
  useAgentSessionImport: () => ({ importing: false, importEveryMachine: vi.fn(async () => ({ imported: 0, providers: {} })) }),
  importsInFlight: () => false,
}));
vi.mock("../../lib/desktop", () => ({ isKinDesktop: () => false }));
vi.mock("../terminal/TerminalPanel", () => ({ default: () => null }));

async function seedStack(...entries: Array<{ url: string; state?: Record<string, unknown> }>) {
  for (let i = 0; i < 20 && (window.history.state?.idx ?? 0) > 0; i += 1) {
    const before = (window.history.state?.idx as number | undefined) ?? 0;
    act(() => window.history.back());
    await waitFor(() => expect(window.history.state?.idx ?? 0).toBeLessThan(before));
  }
  window.history.replaceState({ idx: 0, ...entries[0]?.state }, "", entries[0]!.url);
  entries.slice(1).forEach((entry, index) => {
    window.history.pushState({ idx: index + 1, ...entry.state }, "", entry.url);
  });
}

function SameRouteControl() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => runGuardedNavigation(() => navigate("/settings"))}>
        go to settings
      </button>
      <button type="button" onClick={() => runGuardedNavigation(() => navigate("/settings", { replace: true }))}>
        replace with settings
      </button>
    </>
  );
}

function SheetProbe() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open test sheet</button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Test sheet">Test sheet body</Sheet>
    </>
  );
}

async function renderBrowser(
  mode: "shell" | "settingsOnly",
  ...entries: Array<{ url: string; state?: Record<string, unknown> }>
) {
  await seedStack(...entries);
  return render(
    <BrowserRouter>
      {mode === "shell" ? (
        <AppShell pendingApprovals={[]}>
          <SheetProbe />
          <Routes>
            <Route path="/sessions" element={<div>chats page</div>} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/new" element={<div>draft page</div>} />
          </Routes>
        </AppShell>
      ) : (
        <>
          <Routes>
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
          <SameRouteControl />
        </>
      )}
    </BrowserRouter>,
  );
}

async function editAdvancedPolicy(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole("tablist");
  await user.click(screen.getByRole("tab", { name: "Advanced" }));
  await user.click(screen.getByRole("radio", { name: /Ask every time/ }));
}

const isAskLimitSelected = () =>
  (screen.getByRole("radio", { name: /Ask every time/, hidden: true }) as HTMLInputElement).checked;

beforeEach(() => {
  resetLeaveGuard();
  vi.restoreAllMocks();
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, "", "/");
  fixtures.settings = { ...baseSettings } as unknown as Record<string, string>;
  useAppStore.setState({
    reconnectGen: 0,
    account: {
      enabled: true,
      authenticated: true,
      needsBootstrap: false,
      claimable: false,
      providers: [],
      identities: [],
      linked: [],
      email: "owner@example.com",
      displayName: "Owner",
    },
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.spyOn(window, "confirm").mockReturnValue(false);
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

describe("Settings leave guard & history stack", () => {
  it("keeps React Router stack on OAuth callback cleanup and arms Back when dirty", async () => {
    const user = userEvent.setup();
    const confirm = vi.mocked(window.confirm);
    await renderBrowser(
      "shell",
      { url: "/sessions" },
      { url: "/settings?auth_notice=linked", state: { usr: { scenario: "oauth" } } },
    );
    await screen.findByRole("tablist");
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(window.history.state.idx).toBe(1);
    expect(window.history.state.usr).toEqual({ scenario: "oauth" });

    await editAdvancedPolicy(user);
    await waitFor(() => expect(isLeaveGuardArmed()).toBe(true));

    act(() => window.history.back());
    await waitFor(() => expect(confirm).toHaveBeenCalledWith("Discard unsaved settings changes?"));
    expect(window.location.pathname).toBe("/settings");
  });

  it("re-arms leave entry after same-route click and asks again on subsequent system Back", async () => {
    const user = userEvent.setup();
    const confirm = vi.mocked(window.confirm);
    await renderBrowser("settingsOnly", { url: "/sessions" }, { url: "/settings" });
    await editAdvancedPolicy(user);

    await user.click(screen.getByRole("button", { name: "go to settings" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/settings");

    confirm.mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "go to settings" }));
    expect(window.location.pathname).toBe("/settings");
    expect(isAskLimitSelected()).toBe(true);

    await waitFor(() => expect(isLeaveGuardArmed()).toBe(true));
    const asked = confirm.mock.calls.length;
    act(() => window.history.back());
    await waitFor(() => expect(confirm.mock.calls.length).toBe(asked + 1));
    expect(window.location.pathname).toBe("/settings");
    await waitFor(() => expect(isLeaveGuardArmed()).toBe(true));

    act(() => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/sessions"));
    expect(confirm.mock.calls.length).toBe(asked + 2);
  });

  it.each(["go to settings", "replace with settings"] as const)(
    "re-arms after same-pathname navigation with different query via %s",
    async (buttonName) => {
      const user = userEvent.setup();
      const confirm = vi.mocked(window.confirm);
      await renderBrowser("settingsOnly", { url: "/sessions" }, { url: "/settings?tab=remote" });
      await screen.findByRole("tablist");

      await editAdvancedPolicy(user);
      confirm.mockReturnValue(true);
      await user.click(screen.getByRole("button", { name: buttonName }));
      expect(window.location.pathname).toBe("/settings");
      expect(window.location.search).toBe("");
      expect(isAskLimitSelected()).toBe(true);

      await waitFor(() => expect(isLeaveGuardArmed()).toBe(true));
      confirm.mockReturnValue(false);
      const asked = confirm.mock.calls.length;
      act(() => window.history.back());
      await waitFor(() => expect(confirm.mock.calls.length).toBe(asked + 1));
      expect(window.location.pathname).toBe("/settings");
      expect(isAskLimitSelected()).toBe(true);
    },
  );

  it("does not adopt sheet history marker over dirty Settings", async () => {
    const user = userEvent.setup();
    const confirm = vi.mocked(window.confirm);
    await renderBrowser("shell", { url: "/sessions" }, { url: "/settings" });
    await editAdvancedPolicy(user);
    await waitFor(() => expect(isLeaveGuardArmed()).toBe(true));

    await user.click(screen.getByRole("button", { name: "Open test sheet" }));
    await waitFor(() => expect(document.querySelector("[data-kin-sheet]")).toBeTruthy());
    expect(window.history.state.kinSheet).toBeTruthy();
    expect(window.history.state.kinLeaveGuard).toBeUndefined();

    confirm.mockReturnValue(true);
    fireEvent.keyDown(window, { key: "n", metaKey: true });
    await waitFor(() => expect(window.location.pathname).toBe("/new"));
    expect(window.history.state.kinLeaveGuard).toBeUndefined();
    expect(window.history.state.kinSheet).toBeUndefined();

    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(window.location.pathname).toBe("/sessions"));
    expect(window.history.state.idx).toBe(1);
    act(() => window.history.back());
    await waitFor(() => expect(window.history.state.idx).toBe(0));
  });
});
