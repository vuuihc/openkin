// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { Task } from "../../api/client";
import { t } from "../../i18n";
import { setLocalTaskTitle } from "../../lib/taskTitles";
import TaskHeader, { type TaskHeaderProps } from "./TaskHeader";

const baseTask: Task = {
  id: "task-1",
  title: "Fix the header",
  agent: "kin",
  cwd: "/tmp/example",
  prompt: "Fix the header",
  status: "running",
  tokens_in: 0,
  tokens_out: 0,
  created_at: 1_700_000_000_000,
  event_epoch: 0,
};

function setup(overrides: Partial<TaskHeaderProps> = {}) {
  const props: TaskHeaderProps = {
    task: baseTask,
    hostAgentName: "Kin",
    hostAgentAvatar: { initials: "K", className: "bg-kin-blue text-kin-on-brand" },
    project: "openkin",
    terminal: false,
    degraded: false,
    filesOpen: false,
    panelOpen: false,
    prOpen: false,
    archiving: false,
    deleting: false,
    stopping: false,
    onToggleWorkspace: vi.fn(),
    onTogglePr: vi.fn(),
    onShare: vi.fn(),
    onToggleArchive: vi.fn(),
    onDelete: vi.fn(),
    onStop: vi.fn(),
    onBack: vi.fn(),
    onOpenActions: vi.fn(),
    onShowList: vi.fn(),
    ...overrides,
  };
  const utils = render(<MemoryRouter><TaskHeader {...props} /></MemoryRouter>);
  return { props, utils };
}

const phoneBarEl = (c: HTMLElement) => c.querySelector("header") as HTMLElement;
const desktopBarEl = (c: HTMLElement) => c.querySelector('[data-task-header="desktop"]') as HTMLElement;
const statusPill = (bar: HTMLElement) => bar.querySelector("[data-task-status]") as HTMLElement | null;

describe("TaskHeader", () => {
  beforeEach(() => localStorage.clear());

  it("renders one bar per width: phone bar with single-line title, Back, More, and no pill/project/branch", () => {
    const { props, utils } = setup({
      phone: true,
      panelOpen: true,
      degraded: true,
      subagentsRunning: 2,
      task: { ...baseTask, workspace_branch: "rsi/header-pill" },
    });
    expect(utils.container.querySelector('[data-task-header="desktop"]')).toBeNull();
    const phone = phoneBarEl(utils.container);
    expect(phone.className.split(/\s+/)).toContain("md:hidden");
    expect(phone.textContent).not.toContain("openkin");
    expect(phone.textContent).not.toContain("rsi/header-pill");
    expect(statusPill(phone)).toBeNull();
    expect(within(phone).queryByText(t("task.running"))).toBeNull();
    expect(within(phone).queryByText(t("task.reconnect"))).toBeNull();
    expect(within(phone).queryByRole("button", { name: t("nav.showList") })).toBeNull();
    expect(within(phone).queryByText(t("task.subagentCount", { count: 2 }))).toBeNull();
    const h1 = phone.querySelector("h1")!;
    expect(h1.textContent).toBe("Fix the header");
    expect(h1.className.split(/\s+/)).toContain("truncate");
    expect(h1.parentElement?.parentElement?.className.split(/\s+/)).toContain("grid");

    fireEvent.click(within(phone).getByRole("button", { name: t("app.back") }));
    fireEvent.click(within(phone).getByRole("button", { name: t("task.sessionActions") }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
    expect(props.onOpenActions).toHaveBeenCalledTimes(1);
  });

  it("desktop renders host, callbacks, responsive compaction, single-line controls, stop/terminal, subagents, Show list, PR & project link", () => {
    const { props, utils } = setup({
      panelOpen: true,
      prOpen: true,
      subagentsRunning: 2,
      task: { ...baseTask, project_id: "project 1/2" },
    });
    expect(utils.container.querySelector("header")).toBeNull();
    const bar = desktopBarEl(utils.container);
    expect(bar.className.split(/\s+/)).toEqual(expect.arrayContaining(["hidden", "md:flex"]));
    const desktop = within(bar);

    expect(desktop.getByText("Fix the header").parentElement!.className.split(/\s+/)).toContain("min-w-cell");
    for (const label of [desktop.getByText(t("workspace.title")), desktop.getByText(t("task.share")), desktop.getByText(t("newChat.hostAgent", { name: "Kin" }))]) {
      expect(label.className.split(/\s+/)).toEqual(expect.arrayContaining(["hidden", "@min-[1140px]:inline"]));
    }
    for (const label of [t("workspace.title"), t("pr.title"), t("task.share")]) {
      expect(desktop.getByText(label).parentElement!.className.split(/\s+/)).toEqual(expect.arrayContaining(["inline-flex", "items-center", "whitespace-nowrap"]));
    }
    for (const label of [t("workspace.title"), t("pr.title"), t("task.share"), t("task.archiveSession"), t("task.deleteSession")]) {
      expect(desktop.getByRole("button", { name: label }).className.split(/\s+/)).toContain("flex-none");
    }

    const link = desktop.getByRole("link", { name: "openkin" });
    expect(link.getAttribute("href")).toBe(`/sessions?project=${encodeURIComponent("project 1/2")}`);
    expect(link.className.split(/\s+/)).toEqual(expect.arrayContaining(["min-h-11", "min-w-11", "inline-flex"]));

    const subCount = desktop.getByText(t("task.subagentCount", { count: 2 }));
    expect(subCount.closest("button")).toBeNull();
    expect(subCount.nextElementSibling).toBe(statusPill(bar));
    expect(statusPill(bar)?.textContent).toBe(t("task.running"));

    expect(desktop.getByRole("button", { name: t("pr.title") }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(desktop.getByRole("button", { name: t("workspace.title") }));
    fireEvent.click(desktop.getByRole("button", { name: t("pr.title") }));
    fireEvent.click(desktop.getByRole("button", { name: t("task.share") }));
    fireEvent.click(desktop.getByRole("button", { name: t("task.archiveSession") }));
    fireEvent.click(desktop.getByRole("button", { name: t("task.deleteSession") }));
    fireEvent.click(desktop.getByRole("button", { name: t("composer.stop") }));
    fireEvent.click(desktop.getByRole("button", { name: t("nav.showList") }));
    expect(props.onToggleWorkspace).toHaveBeenCalledTimes(1);
    expect(props.onTogglePr).toHaveBeenCalledTimes(1);
    expect(props.onShare).toHaveBeenCalledTimes(1);
    expect(props.onToggleArchive).toHaveBeenCalledTimes(1);
    expect(props.onDelete).toHaveBeenCalledTimes(1);
    expect(props.onStop).toHaveBeenCalledTimes(1);
    expect(props.onShowList).toHaveBeenCalledTimes(1);
    utils.unmount();

    const settled = setup({ terminal: true, archiving: true, deleting: true, subagentsRunning: 3 });
    expect(screen.queryByRole("button", { name: t("composer.stop") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("nav.showList") })).toBeNull();
    expect(screen.queryByRole("link", { name: "openkin" })).toBeNull();
    expect(screen.queryByText(t("task.subagentCount", { count: 3 }))).toBeNull();
    expect((screen.getByRole("button", { name: t("task.archiveSession") }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: t("task.deleteSession") }) as HTMLButtonElement).disabled).toBe(true);
    settled.utils.unmount();
  });

  it("compact 820 touch header shows title, plain project text, files count, and 44px actions trigger only", () => {
    const { props, utils } = setup({ compact: true, changedFileCount: 2 });
    const bar = desktopBarEl(utils.container);
    const view = within(bar);
    expect(bar.querySelectorAll("a")).toHaveLength(0);
    expect(view.getByText("openkin")).toBeTruthy();
    expect(view.getAllByRole("button")).toHaveLength(2);
    expect(view.getByRole("button", { name: t("workspace.title") }).textContent).toContain("2");
    for (const control of bar.querySelectorAll<HTMLElement>("button, a[href]")) {
      expect(control.className.split(/\s+/)).toEqual(expect.arrayContaining(["h-11", "min-w-11"]));
    }
    fireEvent.click(view.getByRole("button", { name: t("task.sessionActions") }));
    expect(props.onOpenActions).toHaveBeenCalledTimes(1);
    expect(utils.container.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each([false, true])("reflects local task renames at phone=%s", (phone) => {
    setLocalTaskTitle("task-1", "New name");
    const v1 = setup({ phone });
    expect(screen.queryByText("Fix the header")).toBeNull();
    expect(screen.getAllByText("New name")).toHaveLength(1);
    act(() => setLocalTaskTitle("task-1", "Renamed elsewhere"));
    expect(screen.getAllByText("Renamed elsewhere")).toHaveLength(1);
    v1.utils.unmount();
    setLocalTaskTitle("task-1", "");
  });
});
