// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import type { AgentInfo, AgentLimitStatus, AgentManagement, AgentSessionImportResult, UsageRow } from "../../api/client";
import { setLocale, t } from "../../i18n";
import { useAppStore } from "../../store/appStore";
import { readConnectedFamilies, readQuotaWaitSince, writeConnectedFamilies, writeQuotaWaitSince } from "../../lib/agentPageState";

const client = vi.hoisted(() => ({
  listAgents: vi.fn(),
  listAgentManagement: vi.fn(),
  getUsageSummary: vi.fn(),
  getUsageLimits: vi.fn(),
  updateSettings: vi.fn(),
  importAgentSessions: vi.fn(),
}));
const machines = vi.hoisted(() => ({ refreshMachines: vi.fn() }));

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return { ...actual, isAuthenticated: () => true, ...client };
});
vi.mock("../../hooks/useMachines", () => ({ refreshMachines: machines.refreshMachines }));

import AgentsPage from "./AgentOperationsSection";

const product = (partial: Partial<AgentInfo> & Pick<AgentInfo, "id" | "name">): AgentInfo => ({
  installed: true, available: true, default: false, model_list_source: "none", model_list_status: "available", permission_modes: ["default"], ...partial,
});
const management = (partial: Partial<AgentManagement> & Pick<AgentManagement, "id">): AgentManagement => ({ auth_status: "signed_in", version: "1.0.0", ...partial });
const usageRow = (partial: Partial<UsageRow> = {}): UsageRow => ({
  date: "2026-11-10", agent: "claude-code", tasks: 4, tokens_in: 1200, tokens_out: 800, cost_usd: 12.4, request_count: 6,
  reasoning_output_tokens: 0, cache_read_tokens: 400, cache_write_tokens: 0, cache_eligible_input_tokens: 1000, cache_hit_rate: 0.4, cache_coverage: 1, cache_status: "reported",
  ...partial,
});
const localMidnightISO = () => { const at = new Date(); at.setHours(0, 0, 0, 0); return at.toISOString(); };

const claude = product({ id: "claude-code", name: "Claude Code", default: true });
const codex = product({ id: "codex", name: "Codex" });
const cursor = product({ id: "cursor", name: "Cursor", available: false, reason: "detected; awaiting Kin maintainer smoke test before enabling" });

const renderPage = () => render(<MemoryRouter initialEntries={["/agents"]}><AgentsPage /></MemoryRouter>);
const renderLoaded = async () => { const view = renderPage(); expect((await screen.findAllByText("Claude Code")).length).toBeGreaterThan(0); return view; };
const rowFor = (name: string) => within(screen.getByRole("table")).getAllByRole("row").find((c) => within(c).queryByText(name))!;
const rowTrigger = (name: string) => within(screen.getByRole("table")).getByRole("button", { name: `Actions — ${name}` }) as HTMLButtonElement;
const phoneTrigger = (name: string) => screen.getAllByRole("button", { name: `Actions — ${name}` }).find((b) => b.getAttribute("aria-haspopup") === "dialog") as HTMLButtonElement;
const menuItem = (name: RegExp) => within(screen.getByRole("menu")).getByRole("menuitem", { name });

function expectFacade(el: HTMLElement, variant: "secondary" | "quiet" = "quiet") {
  expect(el.tagName).toBe("BUTTON");
  expect(el.className).toContain("kin-btn");
  expect(el.className).toContain(variant === "secondary" ? "kin-btn-secondary" : "bg-transparent");
  expect(el.className).toContain("focus-visible:outline-kin-focus-ring");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  vi.spyOn(window.history, "back").mockImplementation(() => {});
  useAppStore.setState({ wsStatus: "connected", reconnectGen: 0, toasts: [] });
  for (const fn of Object.values(client)) fn.mockReset();
  machines.refreshMachines.mockReset().mockResolvedValue([]);
  client.listAgents.mockResolvedValue([claude, codex]);
  client.listAgentManagement.mockResolvedValue([management({ id: "claude-code" }), management({ id: "codex" })]);
  client.getUsageSummary.mockResolvedValue([usageRow()]);
  client.getUsageLimits.mockResolvedValue([]);
  client.updateSettings.mockResolvedValue({});
  client.importAgentSessions.mockResolvedValue({ imported: 0, providers: {} });
});

afterEach(() => vi.restoreAllMocks());

describe("AgentOperationsSection catalog & discovery", () => {
  it("clips root x-overflow, distinguishes signed-out vs available, and marks default", async () => {
    client.listAgentManagement.mockResolvedValue([
      management({ id: "claude-code" }),
      management({ id: "codex", auth_status: "not_signed_in", auth_detail: "/home/owner/.codex/auth.json" }),
    ]);
    const { container } = renderPage();
    expect(container.firstElementChild?.className).toContain("overflow-x-hidden");
    expect((await screen.findAllByText("Claude Code")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Available").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Sign-in required").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Default").length).toBeGreaterThan(0);
    expect(screen.getByText("2 / 10 in catalog")).toBeTruthy();
  });

  it("handles empty catalog, install suggestions, and does not persist empty initial read", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    client.listAgents.mockResolvedValue([]);
    const empty = renderPage();
    expect(await screen.findByText("No agents yet")).toBeTruthy();
    expect(readConnectedFamilies()).toBeNull();
    empty.unmount();

    writeConnectedFamilies([]);
    const installCursor = product({ id: "cursor", name: "Cursor", installed: false, install_url: "https://install.example.com/cursor" });
    client.listAgents.mockResolvedValue([installCursor]);
    const suggestView = renderPage();
    expect(await screen.findByText("No agents yet")).toBeTruthy();
    const suggestion = screen.getByRole("button", { name: "Install Cursor" });
    expectFacade(suggestion, "secondary");
    fireEvent.click(suggestion);
    expect(open).toHaveBeenCalledWith("https://install.example.com/cursor", "_blank", "noopener,noreferrer");
    suggestView.unmount();

    localStorage.clear();
    writeConnectedFamilies([]);
    client.listAgents.mockResolvedValue([codex, installCursor]);
    renderPage();
    expect(await screen.findByText("No agents yet")).toBeTruthy();
    const install = screen.getByRole("button", { name: "Install an agent" });
    expectFacade(install, "secondary");
    fireEvent.click(install);
    expect(await screen.findByText("Discovered on this machine")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add Codex to catalog" })).toBeTruthy();
  });

  it("shows discovered agents cleanly, confirms before adding, and handles Escape/confirm", async () => {
    writeConnectedFamilies(["claude", "codex"]);
    client.listAgents.mockResolvedValue([claude, codex, cursor, product({ id: "gemini-cli", name: "Gemini CLI" })]);
    const first = await renderLoaded();

    expect(screen.queryAllByText("Cursor")).toHaveLength(0);
    expect(screen.getByText("2 discovered, not in the catalog")).toBeTruthy();
    const view = screen.getByRole("button", { name: "View" });
    expectFacade(view);
    expect(view.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(view);
    expect(view.getAttribute("aria-expanded")).toBe("true");
    const discovery = screen.getByText("Discovered on this machine").closest("section")!;
    expectFacade(within(discovery).getByRole("button", { name: "Hide" }));
    expect(screen.getByText("Available — not in your catalog")).toBeTruthy();
    expect(screen.queryByText("Not connected")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add Cursor to catalog" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Add Cursor to the catalog?")).toBeTruthy();
    expect(within(dialog).getByText(/does not import Cursor's history sessions/i)).toBeTruthy();
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(readConnectedFamilies()).not.toContain("cursor");

    fireEvent.click(screen.getByRole("button", { name: "Add Cursor to catalog" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Add Cursor to catalog" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Cursor", { selector: "span.font-medium" })).toBeTruthy();
    expect(client.importAgentSessions).not.toHaveBeenCalled();
    expect(readConnectedFamilies()).toContain("cursor");
    first.unmount();
  });

  it.each([
    ["daemon error", () => Promise.reject(new Error("daemon went away")), /Couldn't add Cursor.*daemon went away/],
    ["vanished product", () => Promise.resolve([claude, codex]), /this machine no longer reports it/],
  ])("keeps failed add out of catalog (%s)", async (_label, nextRead, message) => {
    writeConnectedFamilies(["claude", "codex"]);
    let reads = 0;
    client.listAgents.mockImplementation(async () => (++reads === 1 ? [claude, codex, cursor] : nextRead()));
    await renderLoaded();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Cursor to catalog" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Add Cursor to catalog" }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(readConnectedFamilies()).not.toContain("cursor");
  });

  it("ignores canceled or stale connect responses", async () => {
    writeConnectedFamilies(["claude", "codex"]);
    const d1 = deferred<AgentInfo[]>();
    let reads = 0;
    client.listAgents.mockImplementation(async () => (++reads === 1 ? [claude, codex, cursor] : reads === 2 ? d1.promise : [{ ...claude, default: false }, { ...codex, default: true }, cursor]));
    const first = await renderLoaded();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Cursor to catalog" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Cursor to catalog" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => d1.resolve([claude, codex, cursor]));
    expect(readConnectedFamilies()).not.toContain("cursor");
    expect(useAppStore.getState().toasts).toHaveLength(0);
    first.unmount();

    const d2 = deferred<AgentInfo[]>();
    reads = 0;
    client.listAgents.mockImplementation(async () => (++reads === 1 ? [claude, codex, cursor] : reads === 2 ? d2.promise : [{ ...claude, default: false }, { ...codex, default: true }, cursor]));
    await renderLoaded();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    fireEvent.click(screen.getByRole("button", { name: "Add Cursor to catalog" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Add Cursor to catalog" }));
    await act(async () => useAppStore.setState({ reconnectGen: 1 }));
    await waitFor(() => expect(within(rowFor("Codex")).getByText("Default")).toBeTruthy());
    await act(async () => d2.resolve([claude, codex, cursor]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(rowFor("Codex")).getByText("Default")).toBeTruthy();
    expect(within(rowFor("Claude Code")).queryByText("Default")).toBeNull();
  });

  it("enforces 10-product cap, counts vanished stored families, and skips warning while loading", async () => {
    writeConnectedFamilies(["claude", "codex"]);
    client.listAgents.mockImplementation(() => new Promise<AgentInfo[]>(() => {}));
    const loading = renderPage();
    expect(screen.queryByText(/no longer reports/)).toBeNull();
    loading.unmount();

    const nine = Array.from({ length: 9 }, (_, i) => product({ id: `agent-${i}`, name: `Agent ${i}` }));
    writeConnectedFamilies([...nine.map((a) => a.id), "vanished"]);
    client.listAgents.mockResolvedValue([...nine, cursor]);
    renderPage();

    expect(await screen.findByText("1 product(s) in the catalog this machine no longer reports")).toBeTruthy();
    expect(screen.getByText("10 / 10 in catalog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View" }));
    const addBtn = screen.getByRole("button", { name: "Add Cursor to catalog" }) as HTMLButtonElement;
    expectFacade(addBtn, "secondary");
    expect(addBtn.disabled).toBe(true);
    expect(addBtn.getAttribute("title")).toBe("The catalog is full. Remove one before adding another.");

    fireEvent.click(screen.getByRole("button", { name: "Remove vanished" }));
    await waitFor(() => expect(addBtn.disabled).toBe(false));
    expect(readConnectedFamilies()).not.toContain("vanished");
    expect(screen.queryByText("1 product(s) in the catalog this machine no longer reports")).toBeNull();
  });
});

describe("AgentOperationsSection row actions, default, recheck & auth", () => {
  it("navigates desktop row menu via keyboard, returns focus on Escape, and handles outside press", async () => {
    const user = userEvent.setup();
    await renderLoaded();
    const trigger = rowTrigger("Codex");
    trigger.focus();

    await user.keyboard("{ArrowDown}");
    const menu = await screen.findByRole("menu");
    expect(menu.getAttribute("aria-label")).toContain("Codex");
    expect(document.querySelectorAll('[role="menu"] [role="menu"]')).toHaveLength(0);
    await waitFor(() => expect(document.activeElement).toBe(menuItem(/^Recheck/)));

    for (const [key, pattern] of [
      ["{ArrowDown}", /^Set as default/],
      ["{End}", /^Remove from catalog/],
      ["{Home}", /^Recheck/],
      ["{ArrowUp}", /^Remove from catalog/],
    ] as const) {
      await user.keyboard(key);
      expect(document.activeElement).toBe(menuItem(pattern));
    }

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(menuItem(/^Recheck/)));
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps phone trigger 44px, opens shared ActionSheet with disabled remove reason, and closes on popstate/Cancel", async () => {
    await renderLoaded();
    const trigger = phoneTrigger("Claude Code");
    expect(trigger.className).toContain("h-11");
    expect(trigger.className).toContain("w-11");

    fireEvent.click(trigger);
    const sheet = await screen.findByRole("dialog", { name: "Claude Code" });
    const remove = within(sheet).getByRole("button", { name: /^Remove from catalog/ }) as HTMLButtonElement;
    expect(remove.disabled).toBe(true);
    expect(remove.className).toContain("min-h-11");
    expect(within(sheet).getByText("The default agent stays in the catalog. Set another agent as default first.").className).toContain("whitespace-normal");

    fireEvent.click(within(sheet).getByRole("button", { name: /^Recheck/ }));
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Claude Code" })).toBeNull());

    fireEvent.click(trigger);
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Claude Code" })).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Claude Code" })).toBeNull());
    expect(screen.getAllByText("Claude Code").length).toBeGreaterThan(0);
  });

  it("sets default (refreshing machines only on success) and removes non-default product", async () => {
    await renderLoaded();
    fireEvent.click(rowTrigger("Codex"));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Set as default/ }));
    await waitFor(() => expect(client.updateSettings).toHaveBeenCalledWith({ "agent.default": "codex" }));
    await waitFor(() => expect(machines.refreshMachines).toHaveBeenCalledTimes(1));

    machines.refreshMachines.mockClear();
    client.updateSettings.mockRejectedValueOnce(new Error("daemon went away"));
    fireEvent.click(rowTrigger("Codex"));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Set as default/ }));
    await waitFor(() => expect(useAppStore.getState().toasts.some((t) => t.message.includes("daemon went away"))).toBe(true));
    expect(machines.refreshMachines).not.toHaveBeenCalled();

    fireEvent.click(rowTrigger("Codex"));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Remove from catalog/ }));
    await waitFor(() => expect(screen.queryAllByText("Codex")).toHaveLength(0));
    expect(readConnectedFamilies()).not.toContain("codex");
    expect(screen.getByText("1 discovered, not in the catalog")).toBeTruthy();
  });

  it("marks default sibling variant, tracks per-agent rechecks, and ignores stale recheck", async () => {
    client.listAgents.mockResolvedValue([product({ id: "claude-code", name: "Claude Code" }), product({ id: "claude-acp", name: "Claude Code (ACP)", default: true })]);
    client.listAgentManagement.mockResolvedValue([management({ id: "claude-code" }), management({ id: "claude-acp" })]);
    const sibling = await renderLoaded();
    expect(screen.queryAllByText("Claude Code (ACP)")).toHaveLength(0);
    expect(within(rowFor("Claude Code")).getByText("Default")).toBeTruthy();
    fireEvent.click(rowTrigger("Claude Code"));
    expect(screen.getByRole("menuitem", { name: /^Remove from catalog/ }).getAttribute("aria-disabled")).toBe("true");
    sibling.unmount();
    localStorage.clear();

    const resolvers: Array<(list: AgentInfo[]) => void> = [];
    let reads = 0;
    client.listAgents.mockImplementation(async () => (++reads === 1 ? [claude, codex] : new Promise<AgentInfo[]>((r) => resolvers.push(r))));
    await renderLoaded();
    fireEvent.click(rowTrigger("Claude Code"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Recheck" }));
    fireEvent.click(rowTrigger("Codex"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Recheck" }));
    expect(within(rowFor("Codex")).getByText("Checking…")).toBeTruthy();
    await act(async () => resolvers[0]([claude, codex]));
    expect(within(rowFor("Codex")).getByText("Checking…")).toBeTruthy();
    await act(async () => resolvers[1]([claude, codex]));
    expect(within(rowFor("Codex")).queryByText("Checking…")).toBeNull();
  });

  it("drops stale recheck-all and clears stale auth state when probe fails", async () => {
    const stale = deferred<AgentInfo[]>();
    let reads = 0;
    client.listAgents.mockImplementation(async () => (++reads === 1 ? [claude, codex] : reads === 2 ? stale.promise : [{ ...claude, default: false }, { ...codex, default: true }]));
    let probes = 0;
    client.listAgentManagement.mockImplementation(async () => {
      if (++probes === 1) return [management({ id: "claude-code" }), management({ id: "codex" })];
      throw new Error("probe timed out");
    });

    await renderLoaded();
    expect(screen.getAllByText("Signed in").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Recheck all" }));
    await act(async () => useAppStore.setState({ reconnectGen: 1 }));
    await waitFor(() => expect(within(rowFor("Codex")).getByText("Default")).toBeTruthy());
    await waitFor(() => expect(screen.getAllByText("Auth unknown").length).toBeGreaterThan(0));
    expect(screen.queryAllByText("Signed in")).toHaveLength(0);
    await act(async () => stale.resolve([claude, codex]));
    expect(within(rowFor("Codex")).getByText("Default")).toBeTruthy();
  });
});

describe("AgentOperationsSection usage, quota waits & manual import", () => {
  it("keeps old numbers while loading, reverts on error, retries or switches to recover, and remembers sort/range", async () => {
    let calls = 0;
    let rejectNinety: (reason: Error) => void = () => {};
    client.getUsageSummary.mockImplementation(async (days: number) => {
      if (++calls === 1) throw new Error("offline");
      if (days === 90) return new Promise((_, rej) => { rejectNinety = rej; });
      return [usageRow({ agent: "claude-acp", cost_usd: 12.4 })];
    });
    const first = renderPage();
    const retry = await screen.findByRole("button", { name: "Retry" });
    expectFacade(retry);
    fireEvent.click(retry);
    expect((await screen.findAllByText("$12.400")).length).toBeGreaterThan(0);
    expect(within(rowFor("Claude Code")).getByText("$12.400")).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "90 days" }));
    expect(await screen.findByText("Updating…")).toBeTruthy();
    expect(screen.getAllByText("$12.400").length).toBeGreaterThan(0);
    await act(async () => rejectNinety(new Error("offline")));
    expect(await screen.findByText("Couldn't load that range; showing the last one.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "This week" }).getAttribute("aria-checked")).toBe("true");

    const tokensHeader = screen.getByRole("columnheader", { name: /Tokens/ });
    expectFacade(within(tokensHeader).getByRole("button"));
    fireEvent.click(within(tokensHeader).getByRole("button"));
    expect(tokensHeader.getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(screen.getByRole("radio", { name: "30 days" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "30 days" }).getAttribute("aria-checked")).toBe("true"));
    first.unmount();

    const second = renderPage();
    expect((await screen.findByRole("radio", { name: "30 days" })).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("columnheader", { name: /Tokens/ }).getAttribute("aria-sort")).toBe("descending");
    second.unmount();

    localStorage.clear();
    calls = 0;
    client.getUsageSummary.mockImplementation(async () => (++calls === 1 ? Promise.reject(new Error("offline")) : [usageRow()]));
    renderPage();
    expect(await screen.findByText("Couldn't load that range; showing the last one.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "30 days" }));
    expect((await screen.findAllByText("$12.400")).length).toBeGreaterThan(0);
    client.getUsageSummary.mockClear();
    await act(async () => useAppStore.setState({ reconnectGen: 1 }));
    await waitFor(() => expect(client.getUsageSummary.mock.calls).toEqual([[30]]));
  });

  it("handles empty usage, zh conversation copy, offline disabled state, single mount read, and range arrow keys", async () => {
    const user = userEvent.setup();
    client.getUsageSummary.mockResolvedValue([]);
    useAppStore.setState({ reconnectGen: 3 });
    const empty = renderPage();
    expect(await screen.findByText("No usage in this range")).toBeTruthy();
    expect(screen.queryByText("$0.000")).toBeNull();
    expect(client.listAgents).toHaveBeenCalledTimes(1);
    expect(client.getUsageSummary).toHaveBeenCalledTimes(1);
    empty.unmount();

    setLocale("zh");
    client.getUsageSummary.mockResolvedValue([usageRow()]);
    const zh = await renderLoaded();
    expect(screen.getAllByText(t("usage.tasks")).length).toBeGreaterThan(0);
    expect(screen.queryByText("任务")).toBeNull();
    expect(screen.getByText(new RegExp(t("agents.tasksCount", { count: 4 })))).toBeTruthy();
    zh.unmount();

    setLocale("en");
    useAppStore.setState({ wsStatus: "disconnected" });
    const off = renderPage();
    expect(await screen.findByText(/Offline · showing the last result/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Recheck all" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Import sessions" }) as HTMLButtonElement).disabled).toBe(true);
    off.unmount();

    useAppStore.setState({ wsStatus: "connected" });
    await renderLoaded();
    const group = screen.getByRole("radiogroup", { name: "Usage range" });
    const week = within(group).getByRole("radio", { name: "This week" }) as HTMLButtonElement;
    const thirty = within(group).getByRole("radio", { name: "30 days" }) as HTMLButtonElement;
    expect(within(group).getAllByRole("radio").filter((r) => r.tabIndex === 0)).toEqual([week]);
    week.focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(thirty.getAttribute("aria-checked")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(thirty));
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(document.activeElement).toBe(week));
  });

  it("tracks and rechecks quota wait timestamps", async () => {
    const limit: AgentLimitStatus = { agent: "codex", status: "over", period_start: localMidnightISO(), used_spend_usd: 10, limit_spend_usd: 10, used_tokens: 0 };
    writeQuotaWaitSince("codex", localMidnightISO(), Date.now() - 12 * 60_000);
    client.getUsageLimits.mockResolvedValueOnce([]).mockResolvedValue([limit]);
    await renderLoaded();
    expect(screen.queryByText(/Waiting/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Recheck all" }));
    expect(await screen.findByText("Waiting · 12 min")).toBeTruthy();
    expect(screen.getByText(/Waited 12 min · Back at /)).toBeTruthy();
    expect(readQuotaWaitSince("codex", localMidnightISO())).not.toBeNull();
  });

  it("imports only on click, shows busy state, reports machine read errors, and never auto-imports", async () => {
    vi.useFakeTimers();
    try {
      const idle = renderPage();
      await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
      expect(client.importAgentSessions).not.toHaveBeenCalled();
      idle.unmount();
    } finally {
      vi.useRealTimers();
    }

    const user = userEvent.setup();
    const pending = deferred<AgentSessionImportResult>();
    const changed = vi.fn();
    window.addEventListener("kin:agent-sessions-changed", changed);
    machines.refreshMachines.mockResolvedValue([{ id: "desktop-hub", label: "hub", isSelf: true, online: true, roots: [], agents: [] }]);
    client.importAgentSessions.mockReturnValueOnce(pending.promise);

    try {
      await renderLoaded();
      const readsBefore = client.listAgents.mock.calls.length;
      const btn = screen.getByRole("button", { name: "Import sessions" }) as HTMLButtonElement;
      await user.click(btn);
      await waitFor(() => { expect(btn.disabled).toBe(true); expect(btn.getAttribute("aria-busy")).toBe("true"); });
      await act(async () => pending.resolve({ imported: 2, providers: { codex: 2 } }));
      await waitFor(() => expect(client.listAgents.mock.calls.length).toBeGreaterThan(readsBefore));
      expect(changed).toHaveBeenCalledTimes(1);

      machines.refreshMachines.mockRejectedValueOnce(new Error("hub offline"));
      await user.click(btn);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Failed to import Agent sessions");
      expect(alert.textContent).toContain("hub offline");
      expect(client.importAgentSessions).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("kin:agent-sessions-changed", changed);
    }
  });

  it("keeps AgentOperationsSection free of raw buttons and E4c breadcrumbs", () => {
    const source = readFileSync(resolve(process.cwd(), "src/components/settings/AgentOperationsSection.tsx"), "utf8");
    expect(source).not.toContain("/* eslint-disable kin/no-raw-button");
    expect(source).not.toContain("E4c");
    expect(source).not.toContain("no-raw-button");
    expect(source).not.toContain('role="radio"');
    expect(source).not.toContain("<button");
  });
});
