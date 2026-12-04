// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import AppShell, {
  CONVERSATION_MIN,
  LIST_COLUMN,
  PANEL_COLUMN,
  conversationWidth,
} from "./AppShell";
import { setLocale } from "../../i18n";
import { getSettings, importAgentSessions, listAgents, type Settings } from "../../api/client";
import { useAppStore } from "../../store/appStore";
import { refreshMachines } from "../../hooks/useMachines";
import { isKinDesktop } from "../../lib/desktop";
import { SHELL_VIEW } from "../../lib/panels";

const { viewport, taskHolder } = vi.hoisted(() => ({
  viewport: { width: 1280 },
  taskHolder: { task: undefined as { id: string } | undefined },
}));

vi.mock("../../api/useLiveResources", () => ({
  useTaskList: () => ({ data: [], loaded: true, error: null, pageFull: false, loading: false }),
  useTaskResource: () => ({ data: { task: taskHolder.task }, loaded: true, error: null }),
  usePendingResources: () => ({ data: { approvals: [], questions: [] }, loaded: true, error: null }),
}));

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return {
    ...actual,
    listAgentSessionsPage: vi.fn(async () => ({ items: [], next_cursor: undefined })),
    listProjects: vi.fn(async () => []),
    ensureProject: vi.fn(async () => ({ id: "project-1", name: "alpha" })),
    getSettings: vi.fn(),
    getUsageSummary: vi.fn(async () => []),
    listAgents: vi.fn(async () => []),
    importAgentSessions: vi.fn(async () => ({ imported: 1, providers: { codex: 1 } })),
    serverVersion: vi.fn().mockResolvedValue({ desktop_id: "desktop-hub", desktop_name: "hub" }),
    listMachines: vi.fn().mockResolvedValue([]),
  };
});

vi.mock("../../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: [{ id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] }],
    loading: false,
    failed: false,
  }),
  refreshMachines: vi.fn(async () => []),
}));

vi.mock("../../hooks/useMinWidth", () => ({ useMinWidth: (px: number) => viewport.width >= px }));
vi.mock("../../hooks/useApprovalDecision", () => ({
  useApprovalDecision: () => ({ busy: {}, decide: vi.fn() }),
}));
vi.mock("../../lib/desktop", () => ({ isKinDesktop: vi.fn(() => false) }));
vi.mock("../terminal/TerminalPanel", () => ({ default: () => null }));

const TONES = ["bg-[var(--kin-page)]", "bg-[var(--kin-bg)]", "bg-[var(--kin-inspector)]"] as const;
const toneOf = (el: HTMLElement) => TONES.filter((tone) => el.classList.contains(tone));
const listColumn = (container: HTMLElement) => container.querySelector("[data-kin-list-column]");

const shell = (initialEntry: string) =>
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AppShell pendingApprovals={[]}>
        <Routes>
          <Route path="/sessions" element={<div>list page</div>} />
          <Route path="*" element={<div />} />
        </Routes>
      </AppShell>
    </MemoryRouter>,
  );

beforeEach(() => {
  setLocale("en");
  sessionStorage.clear();
  localStorage.clear();
  useAppStore.getState().setWSStatus("connected");
  useAppStore.setState({ shownPanel: null });
  taskHolder.task = undefined;
  vi.mocked(isKinDesktop).mockReturnValue(false);
  vi.mocked(refreshMachines)
    .mockReset()
    .mockResolvedValue([{ id: "mac-1", label: "MacBook", isSelf: true, online: true, roots: [], agents: [] }]);
  vi.mocked(listAgents).mockReset().mockResolvedValue([]);
  vi.mocked(importAgentSessions).mockReset().mockResolvedValue({ imported: 1, providers: { codex: 1 } });
  vi.mocked(getSettings)
    .mockReset()
    .mockResolvedValue({ "agent_sessions.auto_import_mode": "enabled" } as unknown as Settings);
  viewport.width = 1280;
});

describe("AppShell Mac list column & geometry", () => {
  it("hides list column only when active session panel is open, and restores on hidePanel", () => {
    useAppStore.setState({ shownPanel: { view: "task-1", id: "files" } });
    for (const width of [1100, 1280]) {
      viewport.width = width;
      const view = shell("/tasks/task-1");
      expect(listColumn(view.container)).toBeNull();
      act(() => useAppStore.getState().hidePanel("task-1"));
      expect(listColumn(view.container)).not.toBeNull();
      view.unmount();
      useAppStore.setState({ shownPanel: { view: "task-1", id: "files" } });
    }

    for (const shownPanel of [
      null,
      { view: "task-2", id: "files" as const },
      { view: SHELL_VIEW, id: "terminal" as const },
      { view: "task-1", id: "publish" as const },
    ]) {
      useAppStore.setState({ shownPanel });
      const { container, unmount } = shell("/tasks/task-1");
      expect(listColumn(container)).not.toBeNull();
      unmount();
    }
  });

  it("conversationWidth reserves CONVERSATION_MIN beside open panel", () => {
    for (const width of [1100, 1280, 1440]) {
      expect(
        conversationWidth({ window: width, rail: 64, listShown: false, panel: PANEL_COLUMN }),
      ).toBeGreaterThanOrEqual(CONVERSATION_MIN);
    }
    expect(
      conversationWidth({ window: 1100, rail: 64, listShown: true, panel: PANEL_COLUMN }),
    ).toBeLessThan(CONVERSATION_MIN);
    expect(conversationWidth({ window: 1100, rail: 64, listShown: true, panel: null })).toBe(
      1100 - 64 - LIST_COLUMN,
    );
    expect(conversationWidth({ window: 1100, rail: 64, listShown: false, panel: null })).toBe(1100 - 64);
  });
});

describe("AppShell root surface tone & reconnect strip", () => {
  it.each([
    ["/tasks/t1", false, "bg-[var(--kin-bg)]"],
    ["/tasks/t1", true, "bg-[var(--kin-inspector)]"],
    ["/new", false, "bg-[var(--kin-bg)]"],
    ["/sessions", false, "bg-[var(--kin-page)]"],
    ["/settings", false, "bg-[var(--kin-page)]"],
    ["/routines", false, "bg-[var(--kin-page)]"],
  ])("paints %s (panel=%s) with %s and safe-pad", (route, withPanel, expectedTone) => {
    viewport.width = 390;
    if (withPanel) {
      taskHolder.task = { id: "t1" };
      useAppStore.setState({ shownPanel: { view: "t1", id: "files" } });
    }
    const { container } = shell(route);
    const root = container.firstElementChild as HTMLElement;
    expect(toneOf(root)).toEqual([expectedTone]);
    expect(root.classList.contains("safe-pad")).toBe(true);
    expect(root.classList.contains("h-[100dvh]")).toBe(true);
  });

  it("shows reconnect strip only when disconnected", () => {
    const source = readFileSync(resolve(process.cwd(), "src/components/layout/AppShell.tsx"), "utf8");
    expect(source).toContain('wsStatus === "disconnected" && (');
    expect(source).not.toContain('wsStatus !== "connected" && (');
  });
});

describe("AppShell manual agent session import", () => {
  it("never auto-imports on mount or timer, and imports once from sidebar menu", async () => {
    vi.useFakeTimers();
    try {
      const idle = shell("/sessions");
      await act(async () => {
        await Promise.resolve();
      });
      expect(vi.mocked(listAgents)).toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(vi.mocked(importAgentSessions)).not.toHaveBeenCalled();
      expect(vi.mocked(getSettings)).not.toHaveBeenCalled();
      idle.unmount();
    } finally {
      vi.useRealTimers();
    }

    const user = userEvent.setup();
    shell("/sessions");
    await screen.findByText("list page");
    await user.click(screen.getByRole("button", { name: "Import Agent sessions" }));
    await user.click(screen.getByRole("button", { name: "Import all available Agents" }));
    await waitFor(() => expect(vi.mocked(importAgentSessions)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(importAgentSessions)).toHaveBeenCalledWith(undefined, "");
  });
});
