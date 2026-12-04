// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import AreaNav, { railCompact } from "./AreaNav";
import AppShell from "./AppShell";
import { setLocale, t } from "../../i18n";
import { AREAS, areaById } from "../../lib/areas";
import { resolveArea } from "../../lib/areaNavigation";
import { useAppStore } from "../../store/appStore";
import { refreshMachines } from "../../hooks/useMachines";
import { isKinDesktop } from "../../lib/desktop";
import { SHELL_VIEW } from "../../lib/panels";

vi.mock("../../api/useLiveResources", () => ({
  useTaskList: () => ({ data: [], loaded: true, error: null, pageFull: false, loading: false }),
  useTaskResource: () => ({ data: { task: undefined }, loaded: true, error: null }),
  usePendingResources: () => ({ data: { approvals: [], questions: [] }, loaded: true, error: null }),
}));
vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return {
    ...actual,
    listAgentSessionsPage: vi.fn(async () => ({ items: [], next_cursor: undefined })),
    listProjects: vi.fn(async () => []),
    ensureProject: vi.fn(async () => ({ id: "project-1", name: "alpha" })),
    getSettings: vi.fn(async () => ({})),
    getUsageSummary: vi.fn(async () => []),
    listAgents: vi.fn(async () => []),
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
vi.mock("../../hooks/useMinWidth", () => ({ useMinWidth: () => true }));
vi.mock("../../hooks/useApprovalDecision", () => ({
  useApprovalDecision: () => ({ busy: {}, decide: vi.fn() }),
}));
vi.mock("../../lib/desktop", () => ({ isKinDesktop: vi.fn(() => false) }));
vi.mock("../terminal/TerminalPanel", () => ({ default: () => null }));

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}{location.search}</output>;
}

const renderNav = (compact = false, pendingCount = 0, initialEntry = "/sessions") =>
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AreaNav compact={compact} pendingCount={pendingCount} onOpenPalette={() => {}} />
    </MemoryRouter>,
  );

const renderShell = (initialEntry = "/sessions") =>
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AppShell pendingApprovals={[]}>
        <LocationProbe />
      </AppShell>
    </MemoryRouter>,
  );

beforeEach(() => {
  setLocale("en");
  sessionStorage.clear();
  localStorage.clear();
  useAppStore.getState().setWSStatus("connected");
  useAppStore.setState({ shownPanel: null });
  vi.mocked(isKinDesktop).mockReturnValue(false);
  vi.mocked(refreshMachines).mockReset().mockResolvedValue([]);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width: 768px"),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

describe("AreaNav & area shortcuts", () => {
  it("lists the three areas in order, highlights active area, and hides labels when compact", () => {
    const pathname = "/projects/p-1";
    const { rerender } = renderNav(false, 3, pathname);

    const rail = screen.getByRole("navigation", { name: t("nav.areas") });
    const links = within(rail).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(AREAS.map((a) => a.root));
    expect(links.map((l) => l.getAttribute("aria-label"))).toEqual([
      t("nav.withCount", { label: t("nav.sessions"), count: "3" }),
      ...AREAS.slice(1).map((a) => t(a.labelKey)),
    ]);
    expect(links).toHaveLength(3);
    const current = links.filter((l) => l.getAttribute("aria-current") === "page");
    expect(current).toHaveLength(1);
    const area = resolveArea({ pathname, search: "" });
    expect(current[0].textContent).toContain(t(areaById(area!).labelKey));
    expect(rail.getAttribute("data-compact")).toBe("false");
    expect(rail.className).toContain("w-rail");

    expect([railCompact(true, true), railCompact(false, false), railCompact(false, true), railCompact(true, false)]).toEqual([
      true,
      true,
      false,
      true,
    ]);

    rerender(
      <MemoryRouter initialEntries={["/sessions"]}>
        <AreaNav compact pendingCount={3} onOpenPalette={() => {}} />
      </MemoryRouter>,
    );
    expect(rail.getAttribute("data-compact")).toBe("true");
    expect(rail.className).toContain("w-rail-compact");
    for (const a of AREAS) {
      expect(within(rail).getByRole("link", { name: new RegExp(t(a.labelKey)) }).querySelector("[data-area-label]")?.className).toContain("hidden");
    }
    expect(within(rail).getByRole("link", { name: /Chats/ }).textContent).toContain("3");
  });

  it("links Chats to stored list URL from non-list pages and preserves active list URL", () => {
    sessionStorage.setItem("kin.listUrl", "/sessions?attention=needs-you&search=alpha");
    const first = renderNav(false, 0, "/projects");
    expect(screen.getByRole("link", { name: t("nav.sessions") }).getAttribute("href")).toBe(
      "/sessions?attention=needs-you&search=alpha",
    );
    first.unmount();

    renderNav(false, 0, "/sessions?scope=archived&search=beta");
    expect(screen.getByRole("link", { name: t("nav.sessions") }).getAttribute("href")).toBe(
      "/sessions?scope=archived&search=beta",
    );
  });

  it("compacts rail for desktop terminal, mounts list only in Chats area, and jumps via Cmd+1..3", () => {
    vi.mocked(isKinDesktop).mockReturnValue(true);
    useAppStore.setState({ shownPanel: { view: SHELL_VIEW, id: "terminal" } });
    const term = renderShell("/tasks/t-1");
    expect(screen.getByRole("navigation", { name: t("nav.areas") }).getAttribute("data-compact")).toBe("true");
    term.unmount();

    const listSearchFields = () =>
      screen.queryAllByRole("complementary").flatMap((c) => within(c).queryAllByRole("searchbox"));
    for (const [path, expectCount] of [
      ["/sessions", 1],
      ["/", 1],
      ["/new", 1],
      ["/tasks/t-1", 1],
      ["/inbox", 1],
      ["/projects", 1],
      ["/routines", 0],
      ["/settings", 0],
    ] as const) {
      const { unmount } = renderShell(path);
      expect(listSearchFields()).toHaveLength(expectCount);
      unmount();
    }

    renderShell();
    const here = () => screen.getByTestId("location").textContent;
    const press = (init: KeyboardEventInit) =>
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
      });
    press({ key: "2", metaKey: true });
    expect(here()).toBe("/routines");
    press({ key: "3", metaKey: true });
    expect(here()).toBe("/settings");
    press({ key: "1", metaKey: true });
    expect(here()).toBe("/sessions");
    press({ key: "2", metaKey: true, shiftKey: true });
    press({ key: "3", metaKey: true, isComposing: true });
    expect(here()).toBe("/sessions");
  });
});
