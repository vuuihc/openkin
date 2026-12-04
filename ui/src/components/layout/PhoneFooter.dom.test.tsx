// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import PhoneFooter from "./PhoneFooter";
import AppShell from "./AppShell";
import { SettingsLayout } from "../settings/SettingsPrimitives";
import { setLocale, t } from "../../i18n";
import { useAppStore } from "../../store/appStore";
import type { Approval, UserQuestion } from "../../api/client";

const UI = resolve(process.cwd());
const readSrc = (path: string) => readFileSync(join(UI, path), "utf8");

const fixtures = vi.hoisted(() => ({
  pending: { approvals: [] as Approval[], questions: [] as UserQuestion[] },
  viewport: { width: 1100 },
}));

vi.mock("../../api/useLiveResources", () => ({
  usePendingResources: () => ({ data: fixtures.pending, loaded: true, error: null }),
  useTaskList: () => ({ data: [], loaded: true, error: null, pageFull: false, loading: false }),
  useTaskResource: () => ({ data: { task: undefined }, loaded: true, error: null }),
}));
vi.mock("../../hooks/useMinWidth", () => ({
  useMinWidth: (px: number) => fixtures.viewport.width >= px,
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
    machines: [{ id: "node-1", label: "workstation", isSelf: true, online: true, roots: [], agents: [] }],
    loading: false,
    failed: false,
  }),
}));
vi.mock("../../hooks/useApprovalDecision", () => ({
  useApprovalDecision: () => ({ busy: {}, decide: vi.fn() }),
}));
vi.mock("../../lib/desktop", () => ({ isKinDesktop: vi.fn(() => false) }));
vi.mock("../terminal/TerminalPanel", () => ({ default: () => null }));

const approval = (id: string, taskId: string): Approval => ({
  id,
  task_id: taskId,
  kind: "tool",
  payload: {},
  decision: "pending",
  created_at: 1,
});

const renderFooter = (initialEntry = "/sessions") =>
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <PhoneFooter />
    </MemoryRouter>,
  );

beforeEach(() => {
  setLocale("en");
  fixtures.pending = { approvals: [], questions: [] };
  fixtures.viewport.width = 1100;
  useAppStore.getState().setWSStatus("connected");
  useAppStore.setState({ shownPanel: null });
});

describe("PhoneFooter & floating glass surface", () => {
  it("renders four 48px icon-only links, marks current capsule, and floats over column", () => {
    renderFooter("/settings");
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(4);
    for (const name of ["Chats", "Routines", "Agent Ops", "Settings"]) {
      expect(screen.getByRole("link", { name })).toBeTruthy();
    }
    const settings = screen.getByRole("link", { name: "Settings" });
    expect(within(settings).getByText("Settings").className).toContain("sr-only");
    for (const link of links) expect(link.className.split(/\s+/)).toContain("min-h-12");

    const current = document.querySelector("[data-phone-footer] a[aria-current='page']") as HTMLElement;
    expect(current.getAttribute("href")).toBe("/settings");
    const capsule = current.querySelector("[data-phone-tab-icon]") as HTMLElement;
    expect(capsule.className).toContain("bg-kin-blue");
    expect(capsule.className).toContain("text-kin-on-brand");
    expect(capsule.className).toContain("rounded-full");
    for (const link of links) {
      if (link === current) continue;
      expect((link.querySelector("[data-phone-tab-icon]") as HTMLElement).className).not.toContain("bg-kin-blue");
    }

    const bar = document.querySelector("[data-phone-footer]") as HTMLElement;
    expect(bar.className).toContain("kin-glass");
    expect(bar.className).toContain("absolute");
    expect(bar.className).not.toContain("bg-kin-sidebar");
    expect(bar.querySelectorAll("button")).toHaveLength(0);
    cleanup();

    fixtures.viewport.width = 390;
    render(
      <MemoryRouter initialEntries={["/sessions"]}>
        <AppShell pendingApprovals={[]}><div /></AppShell>
      </MemoryRouter>,
    );
    const col = document.querySelector("[data-phone-footer]")!.parentElement as HTMLElement;
    for (const cls of ["relative", "flex", "flex-1", "flex-col", "min-w-0", "min-h-0"]) {
      expect(col.className.split(/\s+/)).toContain(cls);
    }
    cleanup();

    fixtures.viewport.width = 1100;
    render(
      <MemoryRouter initialEntries={["/sessions"]}>
        <AppShell pendingApprovals={[]}><div /></AppShell>
      </MemoryRouter>,
    );
    expect(screen.getByRole("navigation", { name: t("nav.areas") })).toBeTruthy();
    expect(document.querySelector("[data-phone-footer]")).toBeNull();
  });

  it("caps waiting count at 9+, shows exact small count, and hides at 0", () => {
    fixtures.pending = {
      approvals: [approval("a1", "t1"), approval("a2", "t2"), approval("a3", "t3")],
      questions: [],
    };
    renderFooter();
    let chats = screen.getByRole("link", { name: /Chats/ });
    expect(within(chats).getByText("3")).toBeTruthy();
    expect(within(chats).getByText("3 waiting for you")).toBeTruthy();
    expect(chats.textContent).not.toContain("9+");
    cleanup();

    fixtures.pending = {
      approvals: Array.from({ length: 9 }, (_, i) => approval(`a${i}`, `t${i}`)),
      questions: Array.from({ length: 3 }, (_, i) => ({
        id: `q${i}`,
        task_id: `t${i}`,
        payload: { question: "Which way?" },
        status: "pending",
        created_at: 1,
      }) as UserQuestion),
    };
    renderFooter();
    chats = screen.getByRole("link", { name: /Chats/ });
    expect(chats.textContent).toContain("9+");
    expect(within(chats).getByText("12 waiting for you")).toBeTruthy();
    cleanup();

    fixtures.pending = { approvals: [], questions: [] };
    renderFooter();
    expect(screen.getByRole("link", { name: "Chats" }).textContent).not.toContain("waiting for you");
  });

  it("applies phone-footer-clearance in SettingsLayout and CSS glass rules", () => {
    Element.prototype.scrollIntoView = vi.fn();
    render(
      <SettingsLayout
        title="Settings"
        tabs={[
          { id: "general", label: "General", description: "General settings" },
          { id: "advanced", label: "Advanced", description: "Advanced settings" },
        ]}
        activeTab="general"
        onTabChange={() => undefined}
      >
        <p>General body</p>
      </SettingsLayout>,
    );
    const scroller = screen.getByRole("button", { name: /Advanced/ }).closest(".overflow-y-auto");
    expect(scroller?.classList.contains("phone-footer-clearance")).toBe(true);
    expect(document.querySelectorAll(".phone-footer-clearance")).toHaveLength(1);

    const css = readSrc("src/index.css");
    expect(css).toMatch(/--phone-footer-gap:\s*8px;/);
    expect(css).toMatch(/--phone-footer-bar:\s*54px;/);
    expect(css).toMatch(/--phone-footer-clearance:\s*calc\(\s*var\(--phone-footer-bar\)\s*\+\s*var\(--phone-footer-gap\)\s*\+\s*12px\s*\)/);
    expect(css).toMatch(/\[data-phone-footer\][^{]*\{[^}]*background:\s*rgb\(var\(--kin-panel-rgb\)\s*\/\s*0\.94\)/);
    expect(css).toMatch(/\[data-phone-footer\][^{]*\{[^}]*border:\s*1px solid/);
    expect(css).toMatch(/\[data-phone-footer\][^{]*\{[^}]*border-radius:\s*22px/);
    expect(css).toMatch(/\.kin-glass\s*\{[^}]*0\.74/);
    expect(css).toMatch(/@media \(max-width: 767\.98px\)[\s\S]*?\.phone-footer-clearance\s*\{[^}]*padding-bottom:\s*var\(--phone-footer-clearance\)/);
    expect(css).toMatch(/@media \(max-width: 767\.98px\)\s*\{\s*\.phone-footer-clearance\s*\{[^}]*\}\s*(?:\/\*[\s\S]*?\*\/\s*)?\.kin-zen\s+\.phone-footer-clearance\s*\{[^}]*padding-bottom:\s*0(?:px)?\s*;\s*\}\s*\}/);

    const shellSrc = readSrc("src/components/layout/AppShell.tsx");
    const banner = shellSrc.match(/<div\b[^>]*role="status"[^>]*>/)?.[0] ?? "";
    expect(banner).not.toBe("");
    expect(banner).not.toContain("kin-zen-hide");
    for (const file of [
      "src/components/mobile/MobileList.tsx",
      "src/pages/RoutinesPage.tsx",
      "src/components/settings/SettingsPrimitives.tsx",
    ]) {
      expect(readSrc(file)).toContain("phone-footer-clearance");
    }
  });
});
