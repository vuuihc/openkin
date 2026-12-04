// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError, createProvider, getSettings, getUsageLimits, getUsageSummary, importAgentSessions,
  listAgentManagement, listAgentProviders, listAgents, listProviders, updateSettings,
  type AgentInfo, type AgentProvider, type AgentSessionImportResult, type ProviderEntry, type Settings,
} from "../api/client";
import AppShell from "../components/layout/AppShell";
import { useAgentSessionImport } from "../hooks/useAgentSessionImport";
import { resetMachinesCache } from "../hooks/useMachines";
import { setLocale, t } from "../i18n";
import { AGENT_ROLES_CHANGED_EVENT } from "../lib/agentRoles";
import type { Machine } from "../lib/devices";
import { isLeaveGuardArmed, resetLeaveGuard } from "../lib/leaveGuard";
import { parseNotificationRoute } from "../lib/notificationRoute";
import { applyTheme, setThemeMode } from "../lib/theme";
import { useAppStore } from "../store/appStore";
import NewChatPage from "./NewChatPage";
import SettingsPage from "./SettingsPage";

type AgentFixture = { id: string; name: string; installed?: boolean; available?: boolean; reason?: string };

const baseSettings = {
  price_table: "{}", agent_limits: "{}", agent_roles: "[]", "agent.default": "",
  limit_policy: "wait", "limit_policy.fallback_agents": "[]", "provider.active_id": "",
} as unknown as Settings;

const CLAUDE = { id: "claude-code", name: "Claude Code" };
const CODEX = { id: "codex-cli", name: "Codex CLI" };
const anthropic: ProviderEntry = {
  id: "prov-1", name: "Anthropic", kind: "openai", base_url: "https://api.example.com/v1", model: "example-model", active: true,
};

const fixtures = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  providers: [] as ProviderEntry[],
  saveError: null as Error | null,
  stubMachinesHook: true,
  machines: [] as Machine[],
  refreshCalls: 0,
  agents: [] as AgentFixture[],
  agentRead: "ok" as "ok" | "hold" | "reject",
  releaseAgentRead: null as null | (() => void),
  agentReadCalls: 0,
}));

vi.mock("../lib/theme", () => ({ getThemeMode: () => "dark", setThemeMode: vi.fn(), applyTheme: vi.fn() }));
vi.mock("../api/useLiveResources", () => ({
  useTaskList: () => ({ data: [], loaded: true, error: null, pageFull: false, loading: false }),
  useTaskResource: () => ({ data: { task: undefined }, loaded: true, error: null }),
  usePendingResources: () => ({ data: { approvals: [], questions: [] }, loaded: true, error: null }),
}));
vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    getSettings: vi.fn(), updateSettings: vi.fn(), listAgents: vi.fn(), listProviders: vi.fn(),
    listAgentProviders: vi.fn(), listProviderModels: vi.fn(async () => ({ models: [] })),
    createProvider: vi.fn(), updateProvider: vi.fn(), activateProvider: vi.fn(), deleteProvider: vi.fn(),
    importAgentSessions: vi.fn(),
    getRoutingDefaults: vi.fn(async () => ({
      enabled: false, default_team: "", objective: "balanced", max_attempts_per_step: 3,
      terminal_limit_policy: "ask", manual_fallback: false, quality_floor: "", force_phases: [],
    })),
    getRoutingOptions: vi.fn(async () => ({ teams: [] })),
    getRoutingProfiles: vi.fn(async () => ({ profiles: [] })),
    updateRoutingDefaults: vi.fn(), updateRoutingProfiles: vi.fn(),
    isAuthenticated: vi.fn(() => true),
    serverVersion: vi.fn().mockResolvedValue({ desktop_id: "desktop-self", desktop_name: "This Mac" }),
    listMachines: vi.fn(async () => []), listAgentManagement: vi.fn(async () => []),
    getUsageSummary: vi.fn(async () => []), getUsageLimits: vi.fn(async () => []),
    recentCwds: vi.fn(async () => []),
    findProjectByRoot: vi.fn().mockRejectedValue(new actual.ApiError(404, "not found")),
    createTask: vi.fn(),
  };
});
vi.mock("../hooks/useMachines", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../hooks/useMachines")>();
  return {
    ...actual,
    useMachines: (...args: Parameters<typeof actual.useMachines>) =>
      fixtures.stubMachinesHook ? { machines: fixtures.machines, agents: [], loading: false, failed: false, refresh: () => {} } : actual.useMachines(...args),
    refreshMachines: vi.fn((...args: Parameters<typeof actual.refreshMachines>) => {
      fixtures.refreshCalls += 1;
      return fixtures.stubMachinesHook ? Promise.resolve(fixtures.machines) : actual.refreshMachines(...args);
    }),
  };
});
vi.mock("../hooks/useMinWidth", () => ({ useMinWidth: () => false }));
vi.mock("../lib/desktop", () => ({ isKinDesktop: () => false }));
vi.mock("../components/terminal/TerminalPanel", () => ({ default: () => null }));

const makeProvider = (over: Partial<AgentProvider> & { id: string }): AgentProvider => ({
  name: over.id, kind: "cli", state: "available", installed: true, available: true,
  last_scanned_at: "2026-10-26T09:07:00", capabilities: [{ capability: "session_list", state: "available" }], ...over,
});
const codexProvider = makeProvider({ id: "codex", name: "Codex" });
const machine = (id: string, label: string, isSelf: boolean): Machine => ({ id, label, isSelf, online: true, roots: [], agents: [] });

const defaultListAgents = (): Promise<AgentInfo[]> => {
  fixtures.agentReadCalls += 1;
  const answer = (): AgentInfo[] => {
    const chosen = String(fixtures.settings["agent.default"] ?? "");
    return fixtures.agents.map((a) => ({
      installed: true, available: true, ...a, default: a.id === chosen,
      model_list_source: "recommended" as const, model_list_status: "available" as const,
      permission_modes: ["default", "accept_edits", "yolo"],
    }));
  };
  if (fixtures.agentRead === "reject") return Promise.reject(new Error("agent catalog unreadable"));
  if (fixtures.agentRead === "hold") return new Promise<AgentInfo[]>((res) => { fixtures.releaseAgentRead = () => res(answer()); });
  return Promise.resolve(answer());
};

const pageOnly = (url = "/settings") => {
  window.history.replaceState({}, "", url);
  return render(<MemoryRouter initialEntries={[url]}><Routes><Route path="/settings" element={<SettingsPage />} /></Routes></MemoryRouter>);
};
const shell = (url = "/settings") => {
  window.history.replaceState({}, "", url);
  return render(
    <MemoryRouter initialEntries={["/sessions", url]}>
      <AppShell pendingApprovals={[]}>
        <Routes>
          <Route path="/sessions" element={<div>chats page</div>} />
          <Route path="/agents" element={<div>agents page</div>} />
          <Route path="/routines" element={<div>routines page</div>} />
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
      </AppShell>
    </MemoryRouter>,
  );
};
const newChatOnly = () => {
  window.history.replaceState({}, "", "/new");
  return render(<MemoryRouter initialEntries={["/new"]}><Routes><Route path="/new" element={<NewChatPage />} /></Routes></MemoryRouter>);
};

const panel = (id: string) => document.getElementById(`settings-panel-${id}`) as HTMLElement;
const group = (title: string) => screen.getByRole("heading", { name: title, level: 2 }).closest("section") as HTMLElement;
const findGroup = async (title: string) => (await screen.findByRole("heading", { name: title, level: 2 })).closest("section") as HTMLElement;
const agentTrigger = () => document.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]') as HTMLButtonElement;
const classes = (el: HTMLElement) => el.className.split(/\s+/).filter(Boolean);
const openTab = async (name: string) => fireEvent.click(await screen.findByRole("tab", { name }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  resetLeaveGuard();
  cleanup();
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  setLocale("en");
  resetMachinesCache();
  window.history.replaceState({}, "", "/");
  fixtures.settings = { ...baseSettings } as unknown as Record<string, unknown>;
  fixtures.providers = [];
  fixtures.saveError = null;
  fixtures.stubMachinesHook = true;
  fixtures.machines = [];
  fixtures.refreshCalls = 0;
  fixtures.agents = [CLAUDE, CODEX];
  fixtures.agentRead = "ok";
  fixtures.releaseAgentRead = null;
  fixtures.agentReadCalls = 0;

  vi.mocked(getSettings).mockReset().mockImplementation(async () => fixtures.settings as unknown as Settings);
  vi.mocked(updateSettings).mockReset().mockImplementation(async (body: Record<string, string>) => {
    if (fixtures.saveError) throw fixtures.saveError;
    fixtures.settings = { ...fixtures.settings, ...body };
    return fixtures.settings as unknown as Settings;
  });
  vi.mocked(listAgents).mockReset().mockImplementation(defaultListAgents);
  vi.mocked(listProviders).mockReset().mockImplementation(async () => ({
    active_id: fixtures.providers.find((p) => p.active)?.id ?? String(fixtures.settings["provider.active_id"] ?? ""),
    providers: fixtures.providers,
  }));
  vi.mocked(listAgentProviders).mockReset().mockResolvedValue([codexProvider]);
  vi.mocked(importAgentSessions).mockReset().mockResolvedValue({ imported: 0, providers: {} });
  vi.mocked(listAgentManagement).mockReset().mockResolvedValue([]);
  vi.mocked(getUsageSummary).mockReset().mockResolvedValue([]);
  vi.mocked(getUsageLimits).mockReset().mockResolvedValue([]);

  useAppStore.setState({ wsStatus: "connected", reconnectGen: 0, toasts: [] });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false, media, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetMachinesCache();
});

describe("default agent & catalog states (KIN-SETTINGS-001)", () => {
  beforeEach(() => {
    fixtures.settings = { ...baseSettings, "agent.default": CLAUDE.id } as unknown as Record<string, unknown>;
  });

  it("saves default agent, reloads machine snapshot only on success, and sets NewChat host agent", async () => {
    pageOnly();
    await openTab(t("settings.tabs.providers"));
    fireEvent.click(screen.getByRole("button", { name: t("settings.provider.save") }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ "agent.default": CLAUDE.id })));
    await waitFor(() => expect(fixtures.refreshCalls).toBe(1));
    cleanup();

    fixtures.refreshCalls = 0;
    fixtures.saveError = new ApiError(500, "settings write failed");
    pageOnly();
    await openTab(t("settings.tabs.providers"));
    fireEvent.click(screen.getByRole("button", { name: t("settings.provider.save") }));
    expect(await screen.findByText("settings write failed")).toBeTruthy();
    expect(fixtures.refreshCalls).toBe(0);
    cleanup();

    fixtures.saveError = null;
    fixtures.stubMachinesHook = false;
    newChatOnly();
    expect(await screen.findByText("Host agent · Claude Code")).toBeTruthy();
    cleanup();

    pageOnly();
    await openTab(t("settings.tabs.providers"));
    await waitFor(() => expect(agentTrigger().disabled).toBe(false));
    fireEvent.click(agentTrigger());
    const list = await screen.findByRole("listbox", { name: t("settings.provider.defaultAgent") });
    fireEvent.click(within(list).getByRole("option", { name: /codex-cli/ }));
    fireEvent.click(screen.getByRole("button", { name: t("settings.provider.save") }));
    await waitFor(() => expect(String(fixtures.settings["agent.default"])).toBe(CODEX.id));
    cleanup();

    newChatOnly();
    expect(await screen.findByText("Host agent · Codex CLI")).toBeTruthy();
    expect(screen.queryByText("Host agent · Claude Code")).toBeNull();
  });

  it("explains what default agent affects in en + zh and invents no other default controls", async () => {
    pageOnly();
    await openTab(t("settings.tabs.providers"));
    const enEffect = "A new chat starts with this agent until you pick another one in the composer.";
    const zhEffect = "新建对话默认用它，除非你在输入框里另选。";
    expect(await screen.findByText(enEffect)).toBeTruthy();
    expect(document.getElementById("default-agent-desc")?.textContent).toContain(t("settings.provider.defaultAgentHint"));
    expect(agentTrigger().getAttribute("aria-describedby")).toBe("default-agent-desc");

    setLocale("zh");
    expect(await screen.findByText(zhEffect)).toBeTruthy();
    expect(screen.queryByText(enEffect)).toBeNull();
    for (const name of [/default model/i, /default (device|machine)/i, /default (permission|mode)/i]) {
      expect(screen.queryByRole("button", { name, hidden: true })).toBeNull();
      expect(screen.queryByRole("combobox", { name, hidden: true })).toBeNull();
    }
  });

  it("locks picker while in flight, recovers on retry, preserves shown agents, and keeps unavailable product name", async () => {
    fixtures.agentRead = "hold";
    pageOnly();
    await openTab(t("settings.tabs.providers"));
    expect(await screen.findByText(t("settings.provider.agentListLoading"))).toBeTruthy();
    expect(agentTrigger().disabled).toBe(true);
    fireEvent.click(agentTrigger());
    expect(screen.queryByRole("listbox", { name: t("settings.provider.defaultAgent") })).toBeNull();
    await act(async () => fixtures.releaseAgentRead?.());
    await waitFor(() => expect(agentTrigger().disabled).toBe(false));
    cleanup();

    fixtures.agentRead = "reject";
    pageOnly();
    await openTab(t("settings.tabs.providers"));
    expect(await screen.findByText(t("settings.provider.agentListFailed"))).toBeTruthy();
    expect(agentTrigger().disabled).toBe(true);

    fixtures.agentRead = "ok";
    const readsBefore = fixtures.agentReadCalls;
    fireEvent.click(screen.getByRole("button", { name: t("common.retry") }));
    await waitFor(() => expect(fixtures.agentReadCalls).toBe(readsBefore + 1));
    await waitFor(() => expect(agentTrigger().disabled).toBe(false));

    fixtures.agentRead = "reject";
    fireEvent.click(screen.getByRole("button", { name: t("settings.provider.save") }));
    expect(await screen.findByText(t("settings.provider.agentListFailed"))).toBeTruthy();
    fireEvent.click(agentTrigger());
    const list = await screen.findByRole("listbox", { name: t("settings.provider.defaultAgent") });
    expect(within(list).getByRole("option", { name: /Claude Code/ })).toBeTruthy();
    cleanup();

    fixtures.agentRead = "ok";
    fixtures.agents = [{ ...CLAUDE, installed: true, available: false, reason: "verifying" }, CODEX];
    pageOnly();
    await openTab(t("settings.tabs.providers"));
    await waitFor(() => expect(agentTrigger().disabled).toBe(false));
    expect(agentTrigger().textContent).toContain("Claude Code");
    expect(agentTrigger().textContent?.trim()).not.toBe(CLAUDE.id);
    fireEvent.click(agentTrigger());
    const list2 = await screen.findByRole("listbox", { name: t("settings.provider.defaultAgent") });
    expect(within(list2).getByRole("option", { name: /Claude Code/ }).textContent).toContain(t("settings.provider.unavailable").trim());
  });
});

describe("agents tab probes, imports, and roles (KIN-AGENTS-002)", () => {
  const importHeading = () => t("settings.localAgents.importHeading");
  const rolesHeading = () => t("settings.roles.heading");

  it("lazy-reads providers on agents tab, caches across tabs, drops stale reconnect reads, and saves roles cleanly", async () => {
    pageOnly();
    expect(await screen.findByText(t("settings.appearance.heading"))).toBeTruthy();
    await waitFor(() => expect(listAgents).toHaveBeenCalled());
    expect(listAgentProviders).not.toHaveBeenCalled();

    await openTab(t("settings.tabs.agents"));
    await waitFor(() => expect(listAgentProviders).toHaveBeenCalledTimes(1));
    expect(within(panel("agents")).getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([importHeading(), rolesHeading()]);
    expect(within(group(importHeading())).getByText("Codex")).toBeTruthy();

    await openTab(t("settings.tabs.general"));
    await openTab(t("settings.tabs.agents"));
    expect(listAgentProviders).toHaveBeenCalledTimes(1);

    const changed = vi.fn();
    window.addEventListener(AGENT_ROLES_CHANGED_EVENT, changed);
    try {
      const roles = group(rolesHeading());
      fireEvent.click(within(roles).getByRole("button", { name: t("settings.roles.add") }));
      fireEvent.change(screen.getByLabelText(t("settings.roles.name", { index: 1 })), { target: { value: "Reviewer" } });
      fireEvent.change(screen.getByLabelText(t("settings.roles.prompt", { index: 1 })), { target: { value: "Review this diff." } });
      fireEvent.click(within(roles).getByRole("button", { name: t("settings.localAgents.save") }));
      await waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
      expect(JSON.parse(vi.mocked(updateSettings).mock.calls[0][0].agent_roles ?? "[]")).toEqual([
        { id: expect.any(String), name: "Reviewer", prompt: "Review this diff." },
      ]);
      expect(changed).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(AGENT_ROLES_CHANGED_EVENT, changed);
    }
    cleanup();
    vi.mocked(listAgentProviders).mockClear();

    const first = deferred<AgentProvider[]>();
    vi.mocked(listAgentProviders).mockResolvedValue([makeProvider({ id: "fresh", name: "Fresh Agent" })]).mockReturnValueOnce(first.promise);
    pageOnly("/settings?tab=agents");
    await waitFor(() => expect(listAgentProviders).toHaveBeenCalledTimes(1));
    act(() => useAppStore.setState({ reconnectGen: 1 }));
    await waitFor(() => expect(listAgentProviders).toHaveBeenCalledTimes(2));
    expect(await screen.findAllByText("Fresh Agent")).not.toHaveLength(0);
    await act(async () => first.resolve([makeProvider({ id: "stale", name: "Stale Agent" })]));
    expect(screen.queryByText("Stale Agent")).toBeNull();
  });

  it("handles failed provider import with retry, multi-machine bottom import, and cross-surface lock", async () => {
    vi.mocked(importAgentSessions).mockRejectedValueOnce(new Error("daemon went away"));
    pageOnly("/settings?tab=agents");
    const rowImport = await screen.findByRole("button", { name: t("settings.localAgents.importProviderLabel", { name: "Codex" }) });
    fireEvent.click(rowImport);
    await waitFor(() => expect(useAppStore.getState().toasts).toEqual([
      expect.objectContaining({
        tone: "error",
        message: t("settings.localAgents.importPartialSource", { imported: 0, source: t("machine.thisMachine"), reason: "daemon went away" }),
      }),
    ]));
    await waitFor(() => expect((rowImport as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(rowImport);
    await waitFor(() => expect(vi.mocked(importAgentSessions).mock.calls).toEqual([[["codex"], ""], [["codex"], ""]]));
    cleanup();

    const pending = deferred<AgentSessionImportResult>();
    vi.mocked(importAgentSessions).mockReset().mockReturnValueOnce(pending.promise).mockResolvedValue({ imported: 1, providers: { codex: 1 } });
    fixtures.machines = [machine("self-1", "This Mac", true), machine("node-a", "Laptop", false), machine("node-b", "Studio", false)];
    function OtherSurface() {
      const { importing, importEveryMachine } = useAgentSessionImport();
      return <button type="button" disabled={importing} onClick={() => void importEveryMachine()}>sidebar import</button>;
    }
    window.history.replaceState({}, "", "/settings?tab=agents");
    render(<MemoryRouter initialEntries={["/settings?tab=agents"]}><OtherSurface /><Routes><Route path="/settings" element={<SettingsPage />} /></Routes></MemoryRouter>);
    const rowBtn = await screen.findByRole("button", { name: t("settings.localAgents.importProviderLabel", { name: "Codex" }) });
    fireEvent.click(screen.getByRole("button", { name: "sidebar import" }));
    await waitFor(() => expect((rowBtn as HTMLButtonElement).disabled).toBe(true));
    await act(async () => pending.resolve({ imported: 0, providers: {} }));
    await waitFor(() => expect((rowBtn as HTMLButtonElement).disabled).toBe(false));

    vi.mocked(importAgentSessions).mockClear();
    fireEvent.click(within(await findGroup(importHeading())).getByRole("button", { name: t("settings.localAgents.import") }));
    await waitFor(() => expect(importAgentSessions).toHaveBeenCalledTimes(3));
    expect(vi.mocked(importAgentSessions).mock.calls.map(([, d]) => d)).toEqual(["", "node-a", "node-b"]);
    expect(vi.mocked(importAgentSessions).mock.calls.every(([agents]) => agents === undefined)).toBe(true);
  });
});

describe("leave guard, drafts across reconnect, and facade controls", () => {
  beforeEach(() => { fixtures.machines = [machine("mac-1", "MacBook", true)]; });

  it("clips scroll root and asks on root departures until Advanced saves", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    shell("/settings?tab=advanced");
    expect(document.querySelector("main > .overflow-y-auto")?.className).toContain("overflow-x-hidden");

    const price = (await screen.findAllByDisplayValue("{}"))[0];
    fireEvent.change(price, { target: { value: '{"model":{"in":1}}' } });
    fireEvent.click(screen.getByRole("link", { name: "Routines" }));
    expect(confirm).toHaveBeenCalledWith("Discard unsaved settings changes?");
    fireEvent.click(screen.getByRole("link", { name: "Agent Ops" }));
    expect(confirm).toHaveBeenCalledTimes(2);

    fireEvent.click(within(price.closest("section") as HTMLElement).getByRole("button", { name: "Save price table" }));
    await waitFor(() => expect((price as HTMLTextAreaElement).value).toBe('{\n  "model": {\n    "in": 1\n  }\n}'));
    fireEvent.click(screen.getByRole("link", { name: "Chats" }));
    await waitFor(() => expect(screen.getByText("chats page")).toBeTruthy());
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it.each([
    { tab: "providers", button: "Add provider", fill: () => fireEvent.change(screen.getByPlaceholderText(/OpenAI · Ollama/), { target: { value: "Local" } }), keptValue: "Local" },
    { tab: "agents", button: "Add role", fill: () => fireEvent.change(screen.getByLabelText("Role 1 name"), { target: { value: "Reviewer" } }), keptValue: "Reviewer" },
  ])("asks before discarding an unsaved $tab draft", async ({ tab, button, fill, keptValue }) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    shell(`/settings?tab=${tab}`);
    fireEvent.click(await screen.findByRole("button", { name: button }));
    fill();
    fireEvent.click(screen.getByRole("link", { name: "Chats" }));
    expect(confirm).toHaveBeenCalledWith("Discard unsaved settings changes?");
    expect(screen.getByDisplayValue(keptValue)).toBeTruthy();
  });

  it("keeps in-flight provider edits and reconnect drafts, and validates facade controls", async () => {
    const created = deferred<{ active_id: string; providers: ProviderEntry[] }>();
    vi.mocked(createProvider).mockReturnValueOnce(created.promise);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    shell("/settings?tab=providers");
    fireEvent.click(await screen.findByRole("button", { name: "Add provider" }));
    fireEvent.change(screen.getByPlaceholderText(/OpenAI · Ollama/), { target: { value: "Local" } });
    fireEvent.change(screen.getByPlaceholderText(/api\.openai\.com/), { target: { value: "https://api.example.com/v1" } });
    const modelInput = screen.getByPlaceholderText(/gpt-4\.1-mini/);
    fireEvent.change(modelInput, { target: { value: "model-a" } });
    fireEvent.click(screen.getByRole("button", { name: "Save provider" }));
    await waitFor(() => expect(createProvider).toHaveBeenCalledTimes(1));

    fireEvent.change(modelInput, { target: { value: "model-b" } });
    await act(async () => {
      const saved = { id: "provider-1", name: "Local", kind: "openai-compatible", base_url: "https://api.example.com/v1", model: "model-a", stream: false, active: true } as ProviderEntry;
      fixtures.providers = [saved];
      created.resolve({ active_id: saved.id, providers: [saved] });
      await created.promise;
    });
    expect((screen.getByPlaceholderText(/gpt-4\.1-mini/) as HTMLInputElement).value).toBe("model-b");
    fireEvent.click(screen.getByRole("link", { name: "Chats" }));
    expect(confirm).toHaveBeenCalledWith("Discard unsaved settings changes?");
    cleanup();
    vi.mocked(getSettings).mockClear();

    shell("/settings?tab=advanced");
    const price = (await screen.findAllByDisplayValue("{}"))[0];
    fireEvent.change(price, { target: { value: '{"mine":true}' } });
    fixtures.settings = { ...fixtures.settings, price_table: '{"server":true}', agent_limits: '{"server":true}' };
    act(() => useAppStore.setState({ reconnectGen: 1 }));
    await waitFor(() => expect(getSettings).toHaveBeenCalledTimes(2));
    expect(await screen.findByDisplayValue('{"mine":true}')).toBeTruthy();
    expect(screen.getAllByRole("textbox").map((el) => (el as HTMLTextAreaElement).value)).toContain('{\n  "server": true\n}');
    cleanup();

    fixtures.settings = { ...baseSettings };
    fixtures.agents = [{ id: "claude-code", name: "Claude Code", available: false, reason: "verifying" }];
    pageOnly();
    await screen.findByRole("tab", { name: "General" });
    const dark = within(panel("general")).getByRole("button", { name: "Dark" });
    expect(classes(dark)).toContain("kin-btn-secondary");
    expect(dark.getAttribute("aria-pressed")).toBe("true");
    await openTab("Providers");
    const manage = await screen.findByRole("link", { name: t("agents.manageLink") });

    await openTab("Advanced");
    for (const h of ["Price table", "Agent usage limits", "Rate-limit policy"]) expect(group(h).querySelectorAll(".kin-btn-primary")).toHaveLength(1);
    const litellm = document.querySelector<HTMLElement>('#settings-panel-advanced a[href="https://github.com/BerriAI/litellm"]')!;
    expect(litellm.getAttribute("target")).toBe("_blank");
    for (const link of [manage, litellm]) expect(classes(link)).toEqual(expect.arrayContaining(["inline-flex", "min-h-11", "sm:min-h-0", "touch-floor"]));

    const priceBox = screen.getByRole("textbox", { name: "Price table" });
    const limitsBox = screen.getByRole("textbox", { name: "Agent usage limits" });
    fireEvent.change(priceBox, { target: { value: "{not json" } });
    fireEvent.click(screen.getByRole("button", { name: "Save price table" }));
    await waitFor(() => expect(group("Price table").textContent).toContain("price_table must be valid JSON"));
    expect(priceBox.getAttribute("aria-describedby")).toContain("settings-price-error");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(updateSettings).not.toHaveBeenCalled();

    fireEvent.change(priceBox, { target: { value: '{"mine":true}' } });
    fireEvent.change(limitsBox, { target: { value: "{not json" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    await waitFor(() => expect(limitsBox.getAttribute("aria-describedby")).toContain("settings-agent-limits-error"));

    fireEvent.change(limitsBox, { target: { value: "{}" } });
    vi.mocked(updateSettings).mockRejectedValueOnce(new Error("boom"));
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));
    await waitFor(() => expect(group("Agent usage limits").textContent).toContain("boom"));
    expect(group("Price table").textContent).not.toContain("boom");

    fireEvent.click(screen.getByRole("radio", { name: "Auto-switch to another agent" }));
    expect(document.getElementById(screen.getByRole("textbox", { name: "Switch preference (JSON array)" }).getAttribute("aria-describedby")!)?.textContent).toContain('e.g. ["codex","kin"]');
    vi.mocked(updateSettings).mockRejectedValueOnce(new Error("policy boom"));
    fireEvent.click(screen.getByRole("button", { name: "Save rate-limit policy" }));
    await waitFor(() => expect(document.getElementById("settings-limit-policy-error")?.textContent).toContain("policy boom"));

    fireEvent.click(screen.getByRole("button", { name: "Save price table" }));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({ price_table: '{"mine":true}' })));
    await waitFor(() => expect((screen.getByRole("button", { name: "Reset to LiteLLM defaults" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Reset to LiteLLM defaults" }));
    await waitFor(() => expect(updateSettings).toHaveBeenLastCalledWith({ price_table: "" }));

    await openTab("General");
    fireEvent.click(within(panel("general")).getByRole("button", { name: "Light" }));
    expect(setThemeMode).toHaveBeenCalledWith("light");
    expect(applyTheme).toHaveBeenCalledWith("light");
  });
});

describe("operations tab, directory values, read failures, and tab deep links", () => {
  beforeEach(() => { fixtures.agents = []; });

  it("lazy-loads operations, owns wide layout, preserves drafts across tabs, and renders directory values", async () => {
    vi.mocked(listAgentManagement).mockImplementationOnce(() => new Promise(() => {}));
    shell("/settings?tab=operations");
    await screen.findByRole("tab", { name: "Operations" });
    const opPanel = panel("operations");
    expect(opPanel.closest(".max-w-page-wide")).not.toBeNull();
    expect(within(opPanel).queryAllByRole("heading", { level: 1 })).toHaveLength(0);
    await waitFor(() => expect(getUsageSummary).toHaveBeenCalled());
    expect(within(opPanel).getByText("Reading this machine's agents and usage…")).toBeTruthy();
    expect(within(opPanel).queryByText("No usage in this range")).toBeNull();
    cleanup();
    vi.mocked(listAgentManagement).mockClear();

    fixtures.settings = { ...baseSettings, limit_policy: "ask", "provider.active_id": "prov-1" } as unknown as Record<string, unknown>;
    fixtures.providers = [anthropic];
    pageOnly("/settings?tab=general");
    await screen.findByRole("tab", { name: "General" });
    expect(listAgentManagement).not.toHaveBeenCalled();

    const macTab = (id: string) => screen.getByRole("tab", { name: t(`settings.tabs.${id}`) });
    const phoneRow = (id: string) =>
      within(screen.getByText(t("settings.moreSections")).nextElementSibling as HTMLElement).getByText(t(`settings.tabs.${id}`)).closest("button") as HTMLElement;
    await waitFor(() => expect(within(macTab("providers")).getByText("Anthropic")).toBeTruthy());
    expect(within(macTab("general")).getByText("Dark")).toBeTruthy();
    expect(within(macTab("advanced")).getByText("Ask")).toBeTruthy();
    expect(within(phoneRow("providers")).getByText("Anthropic")).toBeTruthy();
    expect(within(phoneRow("advanced")).getByText("Ask")).toBeTruthy();
    for (const id of ["agents", "operations"]) {
      expect(macTab(id).textContent).toBe(t(`settings.tabs.${id}`));
      expect(phoneRow(id).textContent).toBe(`${t(`settings.tabs.${id}`)}${t(`settings.tabs.${id}Desc`)}`);
    }

    const price = (await screen.findAllByDisplayValue("{}"))[0];
    fireEvent.change(price, { target: { value: '{"mine":true}' } });
    await openTab("Operations");
    await waitFor(() => expect(within(panel("operations")).getByText("No usage in this range")).toBeTruthy());
    expect(within(panel("operations")).queryByText("Cache hit rate")).toBeNull();
    expect(within(panel("operations")).queryByText("—")).toBeNull();
    await openTab("General");
    expect(screen.getAllByDisplayValue('{"mine":true}')[0]).toBeTruthy();
  });

  it("handles initial read failure, retry loading, double failure, 401, stale failures, and failed reconnects", async () => {
    vi.mocked(getSettings).mockRejectedValueOnce(new ApiError(500, "provider registry unreadable"));
    pageOnly();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't read settings");
    expect(alert.textContent).toContain("provider registry unreadable");
    expect(screen.queryByRole("tab")).toBeNull();

    const retryPending = deferred<Settings>();
    vi.mocked(getSettings).mockReturnValueOnce(retryPending.promise);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await act(async () => retryPending.resolve(baseSettings));
    expect(await screen.findByRole("tab", { name: "General" })).toBeTruthy();
    cleanup();

    vi.mocked(getSettings).mockRejectedValueOnce(new ApiError(500, "first")).mockRejectedValueOnce(new ApiError(500, "still unreadable"));
    pageOnly();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("still unreadable"));
    cleanup();

    vi.mocked(getSettings).mockClear();
    vi.mocked(getSettings).mockRejectedValueOnce(new ApiError(401, "unauthorized"));
    pageOnly();
    await waitFor(() => expect(getSettings).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();

    let rejectFirst!: (reason: unknown) => void;
    vi.mocked(getSettings).mockReturnValueOnce(new Promise<Settings>((_, r) => { rejectFirst = r; })).mockResolvedValueOnce(baseSettings);
    pageOnly();
    act(() => useAppStore.setState({ reconnectGen: 1 }));
    expect(await screen.findByRole("tab", { name: "General" })).toBeTruthy();
    await act(async () => rejectFirst(new Error("late failure")));
    expect(screen.queryByRole("alert")).toBeNull();
    cleanup();

    vi.mocked(getSettings).mockClear();
    useAppStore.setState({ reconnectGen: 3 });
    fixtures.settings = { ...baseSettings, limit_policy: "ask", "provider.active_id": "prov-1" } as unknown as Record<string, unknown>;
    fixtures.providers = [anthropic];
    pageOnly("/settings?tab=advanced");
    await screen.findByRole("tab", { name: "General" });
    await waitFor(() => expect(within(screen.getByRole("tab", { name: "Providers" })).getByText("Anthropic")).toBeTruthy());
    fireEvent.change((await screen.findAllByDisplayValue("{}"))[0], { target: { value: '{"mine":true}' } });

    vi.mocked(getSettings).mockRejectedValueOnce(new ApiError(500, "socket closed"));
    act(() => useAppStore.setState({ reconnectGen: 4 }));
    const disconnectAlert = await screen.findByRole("alert");
    expect(disconnectAlert.textContent).toContain("Disconnected — showing the last values");
    expect(screen.getByDisplayValue('{"mine":true}')).toBeTruthy();
    act(() => useAppStore.setState({ reconnectGen: 5 }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("syncs notification taps, hand-picked tabs, and reaches /sessions after one approved Back following dirty tab switches", async () => {
    expect(parseNotificationRoute("https://console.example/settings?tab=general", "https://console.example").path).toBe("/settings");
    function TapAndURL({ to }: { to: string }) {
      const navigate = useNavigate();
      const location = useLocation();
      return (
        <>
          <button type="button" onClick={() => navigate(to)}>tap notification</button>
          <output data-testid="url">{location.pathname + location.search}</output>
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={["/settings"]}>
        <Routes><Route path="/settings" element={<SettingsPage />} /></Routes>
        <TapAndURL to="/settings?tab=advanced" />
      </MemoryRouter>,
    );
    await screen.findByRole("tablist");
    fireEvent.click(screen.getByRole("button", { name: "tap notification" }));
    await waitFor(() => expect(panel("advanced").hidden).toBe(false));
    expect(screen.getByTestId("url").textContent).toBe("/settings?tab=advanced");

    fireEvent.change((await screen.findAllByDisplayValue("{}"))[0], { target: { value: '{"mine":true}' } });
    await openTab("Providers");
    expect(screen.getByTestId("url").textContent).toBe("/settings?tab=providers");
    expect(screen.getByDisplayValue('{"mine":true}')).toBeTruthy();
    await openTab("General");
    expect(screen.getByTestId("url").textContent).toBe("/settings");
    cleanup();

    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    window.history.replaceState(null, "", "/sessions");
    window.history.pushState(null, "", "/settings?tab=advanced");
    function URLOut() {
      const l = useLocation();
      return <output data-testid="url">{l.pathname + l.search}</output>;
    }
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/sessions" element={<div data-testid="sessions">sessions</div>} />
          <Route path="/settings" element={<SettingsPage />} />
        </Routes>
        <URLOut />
      </BrowserRouter>,
    );
    fireEvent.change((await screen.findAllByDisplayValue("{}"))[0], { target: { value: '{"mine":true}' } });
    await waitFor(() => expect(isLeaveGuardArmed()).toBe(true));

    await openTab("General");
    await waitFor(() => expect(screen.getByTestId("url").textContent).toBe("/settings"));
    await openTab("Providers");
    await waitFor(() => expect(screen.getByTestId("url").textContent).toBe("/settings?tab=providers"));
    expect(isLeaveGuardArmed()).toBe(true);

    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId("sessions")).toBeTruthy());
    expect(screen.getByTestId("url").textContent).toBe("/sessions");
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });
});
