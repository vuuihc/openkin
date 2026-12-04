// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BrowserRouter, MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentInfo, MachineInfo, Task } from "../api/client";
import { ApiError } from "../api/client";
import { resetMachinesCache } from "../hooks/useMachines";
import { setLocale } from "../i18n";
import { useAppStore } from "../store/appStore";

const client = vi.hoisted(() => ({
  serverVersion: vi.fn(), listMachines: vi.fn(), listAgents: vi.fn(), recentCwds: vi.fn(),
  getRoutingOptions: vi.fn(), getSettings: vi.fn(), findProjectByRoot: vi.fn(), createTask: vi.fn(),
}));
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  isAuthenticated: () => true,
  ...client,
}));

import NewChatPage from "./NewChatPage";

const AGENT: AgentInfo = {
  id: "claude-code", name: "Claude Code", kind: "native", installed: true, available: true, default: true,
  models: [{ id: "sonnet", label: "Sonnet" }, { id: "opus", label: "Opus" }],
  model_list_source: "recommended", model_list_status: "available", permission_modes: ["default", "accept_edits", "yolo"],
};
const KIN_AGENT: AgentInfo = {
  ...AGENT, id: "kin", name: "Kin", model_list_source: "configured",
  models: [{ id: "model-a", label: "Model A" }, { id: "model-b", label: "Model B" }],
};
const STUDIO: MachineInfo = { id: "device-studio", label: "Studio", reachability: "offline", agents: [], workspace_roots: ["/srv/gamma"] };
const STUDIO_LIVE: MachineInfo = {
  ...STUDIO, reachability: "online",
  agents: [{ id: "claude-code", installed: true, available: true, is_default: true, models: ["sonnet", "opus"], permission_modes: ["default", "accept_edits"] }],
};

let jump: ((to: string) => void) | null = null;
function Jump() { const n = useNavigate(); jump = (to: string) => n(to); return null; }

const renderPage = () => render(
  <MemoryRouter initialEntries={["/new"]}>
    <Routes><Route path="/new" element={<NewChatPage />} /><Route path="/tasks/:id" element={<div>conversation</div>} /></Routes>
  </MemoryRouter>,
);
function renderBrowserAt(url: string) {
  function LocationState() { return <output aria-label="entry state">{JSON.stringify(useLocation().state)}</output>; }
  window.history.replaceState({ idx: 0 }, "", url);
  return render(
    <BrowserRouter>
      <Jump />
      <Routes>
        <Route path="/new" element={<><NewChatPage /><LocationState /></>} />
        <Route path="/agents" element={<><div>agent management</div><LocationState /></>} />
        <Route path="/sessions" element={<div>list page</div>} />
      </Routes>
    </BrowserRouter>,
  );
}
function setWideScreen(wide: boolean, coarse = false) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("pointer: coarse") ? coarse : wide && q.includes("min-width: 768px"),
    media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }));
}

const startButton = () => screen.getByRole("button", { name: "Start" }) as HTMLButtonElement;
const promptBox = () => screen.getByRole("textbox") as HTMLTextAreaElement;
const placeRow = () => screen.getByRole("button", { name: /^Device & project/ });
const setPrompt = (value: string) => fireEvent.change(promptBox(), { target: { value } });
const expectLinkWeight = (btn: HTMLElement) => {
  for (const cls of ["kin-btn", "font-normal", "text-kin-blue-ink!", "hover:underline", "hover:bg-transparent!"]) {
    expect(btn.classList.contains(cls)).toBe(true);
  }
};

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  resetMachinesCache();
  setWideScreen(true);
  jump = null;
  window.history.replaceState({ idx: 0 }, "", "/");
  useAppStore.setState({ wsStatus: "connected", reconnectGen: 0, toasts: [] });
  for (const fn of Object.values(client)) fn.mockReset();
  client.serverVersion.mockResolvedValue({ desktop_id: "desktop-self", desktop_name: "This Mac" });
  client.listMachines.mockResolvedValue([]);
  client.listAgents.mockResolvedValue([AGENT]);
  client.recentCwds.mockResolvedValue(["/work/alpha", "/work/beta"]);
  client.getRoutingOptions.mockResolvedValue({ defaults: { enabled: false } });
  client.getSettings.mockResolvedValue({});
  client.findProjectByRoot.mockRejectedValue(new ApiError(404, "not found"));
  client.createTask.mockResolvedValue({
    id: "task-1", title: "tidy", agent: "claude-code", cwd: "/work/alpha", prompt: "tidy the notes", status: "queued", created_at: Date.now(),
  } as Task);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetMachinesCache();
});

describe("the draft (KIN-START-001)", () => {
  it("pins composer in the bottom band, gates Start, restores prompt on error, and creates session", async () => {
    const { container } = renderPage();
    const heading = await screen.findByRole("heading", { name: "What should Kin do?" });
    expect(screen.getAllByRole("button", { name: "Start" })).toHaveLength(1);
    const place = await screen.findByRole("button", { name: "Device & project: This machine · alpha" });
    expect(screen.getByRole("button", { name: /^Run settings/ }).textContent).toContain("Default");

    const band = container.querySelector<HTMLElement>('[data-kin-bottom-chrome=""]')!;
    const scroll = heading.closest(".overflow-y-auto")!;
    expect(scroll.contains(band)).toBe(false);
    expect(scroll.nextElementSibling).toBe(band);
    expect(band.parentElement!.lastElementChild).toBe(band);
    expect(band.contains(promptBox())).toBe(true);
    expect(band.contains(place)).toBe(false);
    expect(place.compareDocumentPosition(band) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(startButton().disabled).toBe(true);
    expect(document.querySelectorAll(".kin-btn-primary")).toHaveLength(0);
    setPrompt("tidy the notes");
    expect(startButton().disabled).toBe(false);
    await waitFor(() => expect(startButton().classList.contains("kin-btn-primary")).toBe(true));
    expect(document.querySelectorAll(".kin-btn-primary")).toHaveLength(1);

    client.createTask.mockRejectedValueOnce(new ApiError(500, "boom"));
    fireEvent.click(startButton());
    await waitFor(() => expect(promptBox().value).toBe("tidy the notes"));
    expect(localStorage.getItem("kin_draft_prompt")).toBe("tidy the notes");
    await waitFor(() => expect(useAppStore.getState().toasts.some((t) => t.message.includes("boom"))).toBe(true));

    fireEvent.click(startButton());
    await waitFor(() => expect(client.createTask).toHaveBeenCalledTimes(2));
    expect(client.createTask.mock.calls[1][0]).toMatchObject({ agent: "claude-code", cwd: "/work/alpha", prompt: "tidy the notes", permission_mode: "default" });
    expect(await screen.findByText("conversation")).toBeTruthy();
  });

  it("blocks Start with no agents and routes Manage agents to /agents keeping the draft", async () => {
    setWideScreen(false);
    client.listAgents.mockResolvedValue([]);
    renderBrowserAt("/new");
    expect(await screen.findByText(/No agents available/)).toBeTruthy();
    await waitFor(() => expect(startButton().disabled).toBe(true));
    setPrompt("Keep the draft");
    fireEvent.click(screen.getByRole("button", { name: /Manage agents/ }));
    await screen.findByText("agent management");
    expect(window.location.pathname).toBe("/agents");
    expect(window.history.state.idx).toBe(0);
    expect(window.history.state.usr).toBeNull();
    expect(localStorage.getItem("kin_draft_prompt")).toBe("Keep the draft");
  });

  it("keeps prompt when remembered machine is offline and unblocks on this machine", async () => {
    localStorage.setItem("kin_draft_machine", "device-studio");
    client.listMachines.mockResolvedValue([STUDIO]);
    renderPage();
    expect(await screen.findByRole("button", { name: /^Device & project: Studio · gamma/ })).toBeTruthy();
    await waitFor(() => expect(startButton().disabled).toBe(true));
    expect(screen.getByText("Studio is offline; work cannot be sent there.")).toBeTruthy();

    setPrompt("keep this");
    fireEvent.keyDown(promptBox(), { key: "Enter", metaKey: true });
    expect(client.createTask).not.toHaveBeenCalled();

    fireEvent.click(placeRow());
    fireEvent.click(within(screen.getByRole("dialog", { name: "Device & project" })).getByRole("option", { name: /alpha/ }));
    await waitFor(() => expect(startButton().disabled).toBe(false));
    expect(promptBox().value).toBe("keep this");
  });

  it("falls back home, drops vanished/cross-machine models, and converges offline remote model", async () => {
    localStorage.setItem("kin_draft_machine", "device-old");
    localStorage.setItem("kin_draft_model", "opus");
    localStorage.setItem("kin_draft_prompt", "keep me");
    renderPage();
    expect(await screen.findByText(/machine you last used is gone/)).toBeTruthy();
    expect(promptBox().value).toBe("keep me");
    await waitFor(() => expect(placeRow().getAttribute("aria-label")).toBe("Device & project: This machine · alpha"));
    await waitFor(() => expect(localStorage.getItem("kin_draft_model")).toBeNull());
    cleanup();

    localStorage.clear();
    resetMachinesCache();
    client.listMachines.mockResolvedValue([STUDIO_LIVE]);
    localStorage.setItem("kin_draft_machine", "device-studio");
    localStorage.setItem("kin_draft_cwd", "/srv/gone");
    localStorage.setItem("kin_draft_model", "opus");
    localStorage.setItem("kin_place_projects", JSON.stringify({ "device-studio": "/srv/gone" }));
    renderPage();
    expect(await screen.findByText("The project you last used is gone; back on this machine.")).toBeTruthy();
    await waitFor(() => expect(placeRow().getAttribute("aria-label")).toBe("Device & project: This machine · alpha"));
    expect(localStorage.getItem("kin_draft_model")).toBeNull();
    cleanup();

    resetMachinesCache();
    localStorage.clear();
    client.listMachines.mockResolvedValue([STUDIO_LIVE]);
    renderPage();
    await screen.findByRole("button", { name: "Device & project: This machine · alpha" });
    fireEvent.click(screen.getByRole("button", { name: /^Run settings/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Model/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Opus/ }));
    fireEvent.click(placeRow());
    fireEvent.click(within(screen.getByRole("dialog", { name: "Device & project" })).getByRole("option", { name: /gamma/ }));
    await waitFor(() => expect(localStorage.getItem("kin_draft_model")).toBeNull());
    cleanup();

    resetMachinesCache();
    localStorage.clear();
    client.listMachines.mockRejectedValue(new Error("offline"));
    localStorage.setItem("kin_draft_machine", "device-studio");
    localStorage.setItem("kin_draft_cwd", "/srv/gamma");
    localStorage.setItem("kin_draft_model", "studio-ultra");
    localStorage.setItem("kin_draft_prompt", "keep me");
    renderPage();
    const statuses = await screen.findAllByRole("status");
    expect(statuses.some((n) => /machine list could not be read, so only this machine can run work/i.test(n.textContent ?? ""))).toBe(true);
    await waitFor(() => expect(startButton().disabled).toBe(true));
    expect(localStorage.getItem("kin_draft_model")).toBe("studio-ultra");
    client.listMachines.mockResolvedValue([STUDIO_LIVE]);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(localStorage.getItem("kin_draft_model")).toBeNull());
  });

  it("starts a remote run, prefers remembered project, and blocks empty cwd or disconnected ws", async () => {
    client.listMachines.mockResolvedValue([{ ...STUDIO_LIVE, workspace_roots: ["/srv/gamma", "/srv/delta"] }]);
    localStorage.setItem("kin_draft_machine", "device-studio");
    localStorage.setItem("kin_draft_cwd", "/elsewhere");
    localStorage.setItem("kin_place_projects", JSON.stringify({ "device-studio": "/srv/delta" }));
    renderPage();
    expect(await screen.findByRole("button", { name: "Device & project: Studio · delta" })).toBeTruthy();
    setPrompt("ship it");
    await waitFor(() => expect(startButton().disabled).toBe(false));
    fireEvent.click(startButton());
    await waitFor(() => expect(client.createTask).toHaveBeenCalledTimes(1));
    expect(client.createTask.mock.calls[0][0]).toMatchObject({ executing_device_id: "device-studio", cwd: "/srv/delta" });
    expect((client.createTask.mock.calls[0][0] as Record<string, unknown>).project_id).toBeUndefined();
    cleanup();

    localStorage.clear();
    resetMachinesCache();
    client.listMachines.mockResolvedValue([]);
    client.recentCwds.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("Choose a working directory first")).toBeTruthy();
    await waitFor(() => expect(startButton().disabled).toBe(true));
    cleanup();

    resetMachinesCache();
    client.recentCwds.mockResolvedValue(["/work/alpha"]);
    useAppStore.setState({ wsStatus: "disconnected" });
    renderPage();
    expect(await screen.findByText(/you can start when the connection returns/)).toBeTruthy();
    await waitFor(() => expect(startButton().disabled).toBe(true));
  });

  it("keeps draft values when phone run settings open/close and persists chosen model & agent across remount", async () => {
    setWideScreen(false);
    const phone = renderPage();
    await screen.findByRole("button", { name: "Device & project: This machine · alpha" });
    setPrompt("keep the draft");
    fireEvent.click(screen.getByRole("button", { name: /^Run settings/ }));
    const sheet = await screen.findByRole("dialog", { name: "Run settings" });
    fireEvent.click(within(sheet).getByRole("button", { name: /^Model/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Opus/ }));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Run settings" })).toBeNull());
    expect(promptBox().value).toBe("keep the draft");
    expect(screen.getByRole("button", { name: /^Run settings/ }).textContent).toContain("Opus");
    phone.unmount();

    resetMachinesCache();
    localStorage.clear();
    localStorage.setItem("kin_draft_cwd", "/work/alpha");
    client.listAgents.mockResolvedValue([KIN_AGENT, { ...AGENT, default: false }]);
    const first = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Run settings/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Run settings" })).getByRole("button", { name: /^Model/ }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Model B/ }));
    first.unmount();

    const second = renderPage();
    expect((await screen.findByRole("button", { name: /^Run settings/ })).textContent).toContain("Model B");
    setPrompt("go");
    fireEvent.click(startButton());
    await waitFor(() => expect(client.createTask).toHaveBeenCalledTimes(1));
    expect(client.createTask.mock.calls[0][0]).toMatchObject({ agent: "kin", model: "model-b", cwd: "/work/alpha" });
    second.unmount();

    const third = renderPage();
    fireEvent.click(await screen.findByRole("button", { name: /^Run settings/ }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Run settings" })).getByRole("button", { name: /^Agent/ }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Claude Code/ }));
    third.unmount();

    renderPage();
    expect((await screen.findByRole("button", { name: /^Run settings/ })).textContent).toContain("Claude Code");
    setPrompt("go2");
    fireEvent.click(startButton());
    await waitFor(() => expect(client.createTask).toHaveBeenCalledTimes(2));
    expect(client.createTask.mock.calls[1][0]).toMatchObject({ agent: "claude-code" });
    expect(client.createTask.mock.calls[1][0]).not.toHaveProperty("model");
  });

  it.each([
    { coarse: true, wide: false, has: ["h-11", "w-11", "min-h-11!", "min-w-11"], lacks: ["sm:h-[26px]", "sm:w-[26px]"] },
    { coarse: false, wide: true, has: ["h-[26px]", "w-[26px]", "min-h-0!", "min-w-0", "rounded-full"], lacks: ["h-11"] },
  ])("sizes routine toggle on coarse=$coarse without hand-built buttons", async ({ coarse, wide, has, lacks }) => {
    setWideScreen(wide, coarse);
    client.createTask.mockImplementation(() => new Promise<Task>(() => {}));
    renderPage();
    await screen.findByRole("button", { name: "Device & project: This machine · alpha" });
    expect(document.querySelectorAll("button.text-kin-blue-ink:not(.kin-btn)")).toHaveLength(0);
    expect(document.querySelectorAll("button[aria-pressed]:not(.kin-btn)")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: /^Run settings/ }));
    const toggle = await screen.findByRole<HTMLButtonElement>("button", { name: "Save as routine" });
    expect(toggle.classList.contains("kin-btn")).toBe(true);
    for (const c of has) expect(toggle.classList.contains(c)).toBe(true);
    for (const c of lacks) expect(toggle.classList.contains(c)).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    if (coarse) return;

    setPrompt("hold it");
    fireEvent.click(toggle);
    await act(async () => { fireEvent.keyDown(promptBox(), { key: "Enter", metaKey: true }); });
    await waitFor(() => expect(client.createTask).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save as routine" }).disabled).toBe(true));
  });

  it("keeps Retry, Refresh, and Manage agents on link weight and functional", async () => {
    client.listAgents.mockResolvedValue([]);
    client.findProjectByRoot.mockRejectedValue(new ApiError(500, "lookup failed"));
    const local = renderBrowserAt("/new");
    const retry = await screen.findByRole("button", { name: "Retry" });
    const manage = await screen.findByRole("button", { name: /Manage agents/ });
    expectLinkWeight(retry);
    expectLinkWeight(manage);

    const lookups = client.findProjectByRoot.mock.calls.length;
    fireEvent.click(retry);
    await waitFor(() => expect(client.findProjectByRoot.mock.calls.length).toBeGreaterThan(lookups));
    fireEvent.click(manage);
    await screen.findByText("agent management");
    local.unmount();

    resetMachinesCache();
    client.listMachines.mockResolvedValue([STUDIO_LIVE]);
    localStorage.setItem("kin_draft_machine", "device-studio");
    localStorage.setItem("kin_draft_cwd", "/srv/gamma");
    localStorage.setItem("kin_draft_prompt", "keep me");
    renderPage();
    const refresh = await screen.findByRole("button", { name: "Check again" });
    expectLinkWeight(refresh);
    const reads = client.listMachines.mock.calls.length;
    fireEvent.click(refresh);
    await waitFor(() => expect(client.listMachines.mock.calls.length).toBeGreaterThan(reads));
  });
});

describe("the draft's one-time ?q= prefill", () => {
  const installPrompt =
    "Please install Claude Code on this Mac.\n\nInstallation command (ask for my confirmation before running it):\nnpm i -g @anthropic-ai/claude-code";

  it("fills empty draft, strips ?q=, preserves edits across remount/Agent Ops, and checks same-page jump confirm", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const view = renderBrowserAt(`/new?q=${encodeURIComponent(installPrompt)}`);
    await waitFor(() => expect(promptBox().value).toBe(installPrompt));
    expect(confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(window.location.search).toBe(""));
    view.unmount();

    const agentsView = renderBrowserAt("/agents");
    expect(screen.getByText("agent management")).toBeTruthy();
    agentsView.unmount();

    const reopened = renderBrowserAt("/new");
    await waitFor(() => expect(promptBox().value).toBe(installPrompt));
    setPrompt("words typed after the prefill");
    reopened.unmount();

    renderBrowserAt("/new");
    await waitFor(() => expect(promptBox().value).toBe("words typed after the prefill"));
    cleanup();

    localStorage.setItem("kin_draft_prompt", installPrompt);
    const view2 = renderBrowserAt(`/new?q=${encodeURIComponent(installPrompt)}`);
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(confirm).not.toHaveBeenCalled();

    setPrompt("words I typed later");
    confirm.mockReturnValue(true);
    await act(async () => jump!(`/new?q=${encodeURIComponent(installPrompt)}`));
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(promptBox().value).toBe(installPrompt);
    view2.unmount();

    confirm.mockReset().mockReturnValue(false);
    renderBrowserAt("/new");
    await screen.findByRole("textbox");
    setPrompt("words only in memory");
    localStorage.removeItem("kin_draft_prompt");
    await act(async () => jump!(`/new?q=${encodeURIComponent(installPrompt)}`));
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(promptBox().value).toBe("words only in memory");
  });

  it.each([false, true])("asks before replacing a distinct saved draft (accept=%s)", async (accept) => {
    localStorage.setItem("kin_draft_prompt", "my own unsent words");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(accept);
    renderBrowserAt(`/new?q=${encodeURIComponent(installPrompt)}`);
    await waitFor(() => expect(window.location.search).toBe(""));
    const expected = accept ? installPrompt : "my own unsent words";
    await waitFor(() => expect(promptBox().value).toBe(expected));
    expect(localStorage.getItem("kin_draft_prompt")).toBe(expected);
    expect(confirm).toHaveBeenCalledWith("You have an unsent draft. Replace it with the request that just opened this page?");
  });
});
