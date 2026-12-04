// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentSession, Task } from "../../api/client";
import { FONT_SIZE, LEADING } from "../../design/type";
import { setLocale } from "../../i18n";
import type { PhoneSessionRow } from "../../lib/phoneSessionBuckets";
import SessionRow, { type SessionRowProps } from "./SessionRow";

const NOW = new Date("2026-11-15T12:00:00Z").getTime();

const task = (id: string, archivedAt?: number, status = "succeeded", extra: Partial<Task> = {}): Task =>
  ({
    id,
    title: id,
    cwd: "/work/alpha",
    agent: "kin",
    prompt: "",
    status,
    tokens_in: 0,
    tokens_out: 0,
    event_epoch: 0,
    created_at: 1,
    ...(archivedAt ? { archived_at: archivedAt } : {}),
    ...extra,
  }) as Task;

const taskRow = (overrides: Partial<PhoneSessionRow> = {}): PhoneSessionRow => ({
  key: "task:row-1",
  at: NOW - 2 * 60 * 1000,
  title: "Fix the build",
  agentId: "claude-code",
  status: "succeeded",
  remote: true,
  task: task("row-1"),
  ...overrides,
});

const importedRow = (): PhoneSessionRow => ({
  key: "session:session-1",
  at: NOW - 60_000,
  title: "Imported chat",
  agentId: "claude-code",
  remote: false,
  session: {
    id: "session-1",
    agent_id: "claude-code",
    external_ref: "session-1",
    title: "Imported chat",
    cwd: "/work/alpha",
    status: "idle",
    first_seen_at: 0,
    last_seen_at: 0,
    updated_at: 1,
    linked: false,
  } as AgentSession,
});

const props = (overrides: Partial<SessionRowProps> = {}): SessionRowProps => ({
  row: taskRow(),
  deviceLabel: "",
  query: "",
  now: NOW,
  viewedIds: new Set(),
  pending: { approvals: 0, questions: 0, total: 0 },
  active: false,
  onOpen: vi.fn(),
  shell: "page",
  coarse: false,
  selectionMode: false,
  selectionLocked: false,
  selected: false,
  onToggleSelect: vi.fn(),
  onStartSelection: vi.fn(),
  onExitSelection: vi.fn(),
  swipeOpen: false,
  onSwipeOpenChange: vi.fn(),
  pinned: false,
  onPin: vi.fn(),
  onRename: vi.fn(),
  onArchive: vi.fn(),
  onDelete: vi.fn(),
  onRestore: vi.fn(),
  scope: "active",
  ...overrides,
});

const rowButton = () => document.querySelector<HTMLElement>("[data-session-row]")!;
const rowActionsTrigger = (c: HTMLElement) => {
  const triggers = c.querySelectorAll<HTMLElement>("[data-row-actions]");
  expect(triggers).toHaveLength(1);
  return triggers[0]!;
};
const pointer = (node: Element, type: string, clientX: number, clientY = 20) =>
  fireEvent(node, new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 }));

async function chooseRename(c: HTMLElement, surface: "menu" | "sheet"): Promise<HTMLInputElement> {
  await userEvent.click(rowActionsTrigger(c));
  const opened = surface === "menu" ? screen.getByRole("menu") : screen.getByRole("dialog", { name: "Fix the build" });
  await userEvent.click(within(opened).getByRole(surface === "menu" ? "menuitem" : "button", { name: "Rename" }));
  return waitFor(() => screen.getByRole("textbox", { name: "Chat title" }) as HTMLInputElement);
}

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({ idx: 0 }, "", "/sessions");
});

describe("SessionRow", () => {
  it("renders title, metadata line, contrast ink, status dot, accessible label, and reorder tooltip", () => {
    const { container, rerender } = render(<SessionRow {...props({ deviceLabel: "Studio", active: true, reorderHint: true })} />);
    expect(screen.getByText("Fix the build")).toBeTruthy();
    const meta = container.querySelector("[data-session-meta]")!;
    expect(meta.textContent).toBe("Claude Code · 2 minutes ago · Done · Studio");
    expect(meta.className.split(/\s+/)).toContain("text-kin-secondary");
    expect(meta.className.split(/\s+/)).not.toContain("text-kin-muted");
    expect(container.querySelector(".bg-kin-green")).not.toBeNull();
    expect(rowButton().className).toContain("bg-[var(--kin-fill-strong)]");
    expect(screen.getByRole("button", { name: "Fix the build · Claude Code · 2 minutes ago · Done · Studio" })).toBeTruthy();
    expect(rowButton().getAttribute("title")).toBe("Alt+↑/↓ moves this chat");
    expect(rowButton().getAttribute("aria-label")).not.toContain("Alt");

    rerender(<SessionRow {...props({ active: false })} />);
    expect(rowButton().hasAttribute("title")).toBe(false);
    expect(container.querySelector("[data-session-meta]")!.className.split(/\s+/)).toContain("text-kin-secondary");
  });

  it("keeps 44px touch targets when coarse and >=44px compact pointer density when fine", () => {
    const coarse = render(<SessionRow {...props({ shell: "sidebar", coarse: true })} />);
    expect(rowButton().className).toContain("min-h-11");
    expect(rowButton().className).toContain("py-2.5");
    expect(rowButton().className).not.toContain("min-h-9");
    expect(rowActionsTrigger(coarse.container).className).toContain("h-11");
    expect(rowActionsTrigger(coarse.container).className).toContain("w-11");
    expect(rowButton().querySelector("[data-session-title]")).not.toBeNull();
    expect(rowButton().querySelector("[data-session-meta]")).not.toBeNull();
    coarse.unmount();

    render(<SessionRow {...props({ shell: "sidebar", coarse: false })} />);
    expect(rowButton().className).toContain("min-h-9");
    expect(rowButton().className).toContain("py-1.5");
    expect(rowButton().querySelector<HTMLElement>("[data-session-title]")!.className).toContain("text-body");
    expect(rowButton().querySelector<HTMLElement>("[data-session-meta]")!.className).toContain("text-caption");
    const roleLine = (role: string) => parseFloat(FONT_SIZE[role][0]) * parseFloat(LEADING.ui);
    expect(roleLine("body") + roleLine("caption") + 12).toBeGreaterThanOrEqual(44);
  });

  it.each([
    ["failed", task("row-1", undefined, "failed"), "bg-kin-red", "Failed"],
    ["failed routine", task("row-1", undefined, "failed", { routine_id: "r1" }), "bg-kin-red", "Failed"],
    ["waiting_approval", task("row-1", undefined, "waiting_approval"), "bg-kin-orange", "Awaiting approval"],
    ["waiting_input", task("row-1", undefined, "waiting_input"), "bg-kin-blue", "Awaiting you"],
    ["canceled", task("row-1", undefined, "canceled"), undefined, "Canceled"],
  ])("pairs status %s with accessible word (%s)", (label, t, dot, word) => {
    const { container } = render(<SessionRow {...props({ row: taskRow({ task: t }) })} />);
    const painted = rowButton().querySelector<HTMLElement>(":scope > span > span[aria-hidden]");
    if (dot) expect(painted?.className, label).toContain(dot);
    else expect(painted, label).toBeNull();
    expect(container.querySelector("[data-session-status]")?.textContent).toContain(word);
    expect(rowButton().getAttribute("aria-label")).toContain(word);
  });

  it.each<[string, "en" | "zh", SessionRowProps["pending"], string, string, string | null]>([
    ["zh approvals", "zh", { approvals: 2, questions: 0, total: 2 }, "succeeded", "待批准 2", "待回答"],
    ["zh questions", "zh", { approvals: 0, questions: 2, total: 2 }, "succeeded", "待回答 2", "待批准"],
    ["zh mixed", "zh", { approvals: 1, questions: 2, total: 3 }, "succeeded", "3 项待你处理", null],
    ["en questions", "en", { approvals: 0, questions: 2, total: 2 }, "succeeded", "2 awaiting your answer", null],
    ["zh fallback", "zh", { approvals: 0, questions: 0, total: 0 }, "waiting_approval", "待审批", null],
  ])("formats pending status for %s", (_label, locale, pending, status, expected, absent) => {
    setLocale(locale);
    const { container } = render(
      <SessionRow {...props({ row: taskRow({ task: task("row-1", undefined, status) }), pending })} />,
    );
    expect(container.querySelector("[data-session-status]")?.textContent).toContain(expected);
    if (absent) expect(rowButton().getAttribute("aria-label")).not.toContain(absent);
  });

  it("handles click, swipe-close tap, selection mode toggling, and Shift+Enter shortcut", async () => {
    const onOpen = vi.fn();
    const onSwipeOpenChange = vi.fn();
    const onToggleSelect = vi.fn();
    const onStartSelection = vi.fn();
    const base = props({ onOpen, onSwipeOpenChange, onToggleSelect, onStartSelection, coarse: true, shell: "page" });
    const { rerender } = render(<SessionRow {...base} />);

    await userEvent.click(rowButton());
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onSwipeOpenChange).not.toHaveBeenCalled();

    rerender(<SessionRow {...base} swipeOpen />);
    await userEvent.click(rowButton());
    expect(onSwipeOpenChange).toHaveBeenCalledWith(false);
    expect(onOpen).toHaveBeenCalledTimes(1);

    rerender(<SessionRow {...base} />);
    fireEvent.keyDown(rowButton(), { key: "Enter", shiftKey: true });
    expect(onStartSelection).toHaveBeenCalledTimes(1);
    expect(onToggleSelect).not.toHaveBeenCalled();

    rerender(<SessionRow {...base} selectionMode />);
    expect(rowButton().getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(rowButton());
    fireEvent.keyDown(rowButton(), { key: "Enter", shiftKey: true });
    expect(onToggleSelect).toHaveBeenCalledTimes(2);
    expect(onOpen).toHaveBeenCalledTimes(1);

    rerender(<SessionRow {...base} selectionMode selected />);
    expect(rowButton().getAttribute("aria-pressed")).toBe("true");

    rerender(<SessionRow {...base} selectionMode selectionLocked />);
    expect(rowButton().getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(rowButton());
    fireEvent.keyDown(rowButton(), { key: "Enter", shiftKey: true });
    expect(onToggleSelect).toHaveBeenCalledTimes(2);

    rerender(<SessionRow {...base} selectionMode row={importedRow()} />);
    await userEvent.click(rowButton());
    expect(onToggleSelect).toHaveBeenCalledTimes(2);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("opens Mac sidebar menu, forwards all actions, closes on Escape with focus return, and omits actions in archived/imported/selection transitions", async () => {
    const onPin = vi.fn();
    const onArchive = vi.fn();
    const onDelete = vi.fn();
    const onRestore = vi.fn();
    const onStartSelection = vi.fn();
    const onExitSelection = vi.fn();

    const base = props({ shell: "sidebar", coarse: false, onPin, onArchive, onDelete, onRestore, onStartSelection, onExitSelection });
    const { container, rerender } = render(<SessionRow {...base} />);
    const trigger = rowActionsTrigger(container);
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(trigger.getAttribute("aria-label")).toBe("More");
    expect(document.getElementById(trigger.getAttribute("aria-describedby")!)?.textContent).toBe("Fix the build");

    await userEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Rename",
      "Select",
      "Pin",
      "Archive",
      "Delete",
    ]);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    for (const [label, spy] of [["Pin", onPin], ["Archive", onArchive], ["Delete", onDelete], ["Select", onStartSelection]] as const) {
      await userEvent.click(trigger);
      await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: label }));
      expect(spy).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("menu")).toBeNull();
    }

    // Losing actions closes open menu and keeps it closed on restore; selectionMode also closes it.
    await userEvent.click(trigger);
    expect(screen.getByRole("menu")).toBeTruthy();
    rerender(<SessionRow {...base} row={importedRow()} />);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(container.querySelector("[data-row-actions]")).toBeNull();
    rerender(<SessionRow {...base} />);
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.click(rowActionsTrigger(container));
    rerender(<SessionRow {...base} selectionMode />);
    expect(screen.queryByRole("menu")).toBeNull();

    // Selection mode offers only Exit selection, even while locked.
    rerender(<SessionRow {...base} selectionMode selectionLocked selected />);
    await userEvent.click(rowActionsTrigger(container));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Exit selection"]);
    const exit = screen.getByRole("menuitem", { name: "Exit selection" });
    expect(exit.getAttribute("aria-disabled")).not.toBe("true");
    await userEvent.click(exit);
    expect(onExitSelection).toHaveBeenCalledTimes(1);

    // Non-selectable rows in selectionMode hide trigger.
    rerender(<SessionRow {...base} selectionMode row={importedRow()} />);
    expect(container.querySelector("[data-row-actions]")).toBeNull();
    rerender(<SessionRow {...base} selectionMode scope="archived" />);
    expect(container.querySelector("[data-row-actions]")).toBeNull();

    // Archived menu offers Select, Restore, Delete (no Rename/Pin/Archive).
    rerender(<SessionRow {...base} row={taskRow({ task: task("row-1", 99) })} scope="archived" />);
    await userEvent.click(rowActionsTrigger(container));
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Select", "Restore", "Delete"]);
    await userEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: "Restore" }));
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["running", "active" as const, true, ["Running", "Rename", "Select", "Pin", "Archive", "Delete"]],
    ["queued", "active" as const, true, ["Running", "Rename", "Select", "Pin", "Archive", "Delete"]],
    ["retrying", "active" as const, true, ["Running", "Rename", "Select", "Pin", "Archive", "Delete"]],
    ["running", "archived" as const, true, ["Running", "Select", "Restore", "Delete"]],
    ["waiting_approval", "active" as const, false, ["Rename", "Select", "Pin", "Archive", "Delete"]],
    ["waiting_input", "active" as const, false, ["Rename", "Select", "Pin", "Archive", "Delete"]],
  ])("shows Running indicator accurately for %s (%s)", async (status, scope, hasRunning, labels) => {
    const onArchive = vi.fn();
    const row = taskRow({ task: task("row-1", scope === "archived" ? 99 : undefined, status) });
    const mac = render(<SessionRow {...props({ shell: "sidebar", coarse: false, row, scope, onArchive })} />);
    await userEvent.click(rowActionsTrigger(mac.container));
    const menu = screen.getByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(labels);
    if (hasRunning) {
      const running = within(menu).getByRole("menuitem", { name: "Running" });
      expect(running.getAttribute("aria-disabled")).toBe("true");
      await userEvent.click(running);
      expect(screen.getByRole("menu")).toBeTruthy();
      expect(onArchive).not.toHaveBeenCalled();
    }
    mac.unmount();

    if (scope === "active") {
      render(<SessionRow {...props({ shell: "page", coarse: true, row, onArchive })} />);
      await userEvent.click(document.querySelector<HTMLElement>("[data-row-actions]")!);
      const sheet = screen.getByRole("dialog", { name: "Fix the build" });
      expect(within(sheet).getAllByRole("button").map((i) => i.textContent)).toEqual([...labels, "Cancel"]);
      if (hasRunning) {
        expect((within(sheet).getByRole("button", { name: "Running" }) as HTMLButtonElement).disabled).toBe(true);
      }
      await userEvent.click(within(sheet).getByRole("button", { name: "Archive" }));
      expect(onArchive).toHaveBeenCalledTimes(1);
    }
  });

  it("handles touch sheet actions, swipe strip widths, drag lift, and long press without entering selection", async () => {
    const onArchive = vi.fn();
    const onStartSelection = vi.fn();
    const onOpenChange = vi.fn();
    const { container, rerender } = render(
      <SessionRow
        {...props({
          shell: "page",
          coarse: true,
          swipeOpen: true,
          onArchive,
          onStartSelection,
          onSwipeOpenChange: onOpenChange,
          reorder: { onStart: vi.fn(), onMove: vi.fn(), onEnd: vi.fn() },
          dragging: true,
          dragOffsetY: 36,
        })}
      />,
    );

    const lifted = container.querySelector<HTMLElement>("[data-dragging]")!;
    expect(lifted.style.transform).toBe("translateY(36px)");
    expect(lifted.className).toContain("shadow-e2");
    expect(lifted.contains(rowButton())).toBe(true);
    expect(screen.getByRole("button", { name: "Pin" }).parentElement!.style.width).toBe("228px");
    expect(document.querySelector("[data-row-actions]")!.className).toContain("invisible");

    const trigger = rowActionsTrigger(container);
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    await userEvent.click(trigger);
    const sheet = screen.getByRole("dialog", { name: "Fix the build" });
    await userEvent.click(within(sheet).getByRole("button", { name: "Select" }));
    await waitFor(() => expect(onStartSelection).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    rerender(<SessionRow {...props({ shell: "page", coarse: true, swipeOpen: true, row: taskRow({ task: task("row-1", 99) }), scope: "archived" })} />);
    expect(screen.getByRole("button", { name: "Restore" }).parentElement!.style.width).toBe("152px");

    rerender(<SessionRow {...props({ shell: "page", coarse: true, selectionMode: true, swipeOpen: true })} />);
    expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();

    vi.useFakeTimers();
    try {
      rerender(<SessionRow {...props({ shell: "page", coarse: true, onSwipeOpenChange: onOpenChange })} swipeOpen={false} />);
      const row = rowButton();
      pointer(row, "pointerdown", 200);
      pointer(row, "pointermove", 40);
      pointer(row, "pointerup", 40);
      expect(onOpenChange).toHaveBeenCalledWith(true);

      row.focus();
      pointer(row, "pointerdown", 200);
      act(() => { vi.advanceTimersByTime(600); });
      expect(screen.getByRole("dialog", { name: "Fix the build" })).toBeTruthy();
      expect(document.querySelector("[data-selection-toolbar]")).toBeNull();
      expect(rowButton().getAttribute("aria-pressed")).toBeNull();
      pointer(document.querySelector("[data-kin-sheet] .kin-scrim-enter")!, "pointerup", 200);
      expect(screen.getByRole("dialog", { name: "Fix the build" })).toBeTruthy();

      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect((document.activeElement as HTMLElement | null)?.getAttribute("data-session-row")).toBe("row-1");

      // Long press on trigger does not open sheet.
      pointer(rowActionsTrigger(container), "pointerdown", 200);
      act(() => { vi.advanceTimersByTime(600); });
      pointer(rowActionsTrigger(container), "pointerup", 200);
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("edits title in place on Mac and phone, validates blank titles, and keeps input outside the row button", async () => {
    const onRename = vi.fn();
    const onOpen = vi.fn();
    const mac = render(<SessionRow {...props({ shell: "sidebar", coarse: false, deviceLabel: "Studio", onRename, onOpen })} />);
    const field = await chooseRename(mac.container, "menu");
    expect(field.value).toBe("Fix the build");
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe("Fix the build".length);
    expect(field.className).toContain("px-1.5");
    expect(field.closest("button")).toBeNull();
    expect(rowButton().tagName).toBe("DIV");
    expect(rowButton().hasAttribute("aria-label")).toBe(false);
    expect(mac.container.querySelector("[data-session-meta]")).toBeNull();
    expect(mac.container.querySelector("[data-row-actions]")).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();

    // Blank refused with validation error that clears on typing.
    fireEvent.change(field, { target: { value: "   " } });
    await userEvent.keyboard("{Enter}");
    expect(onRename).not.toHaveBeenCalled();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Enter a title to save")).toBeTruthy();
    fireEvent.change(field, { target: { value: "  Ship the build  " } });
    expect(screen.queryByText("Enter a title to save")).toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(onRename).toHaveBeenCalledWith("Ship the build");
    expect(document.activeElement).toBe(rowButton());

    const second = await chooseRename(mac.container, "menu");
    fireEvent.change(second, { target: { value: "Discard" } });
    await userEvent.keyboard("{Escape}");
    expect(onRename).toHaveBeenCalledTimes(1);
    expect(rowButton().textContent).toContain("Fix the build");
    expect(document.activeElement).toBe(rowButton());
    mac.unmount();

    const phone = render(<SessionRow {...props({ shell: "page", coarse: true, onRename })} />);
    const pField = await chooseRename(phone.container, "sheet");
    const save = within(rowButton()).getByRole("button", { name: "Save" });
    const cancel = within(rowButton()).getByRole("button", { name: "Cancel" });
    for (const c of [save, cancel]) {
      expect(c.className).toContain("h-11");
      expect(c.className).toContain("w-11");
    }
    fireEvent.change(pField, { target: { value: "  Ship it  " } });
    await userEvent.click(save);
    expect(onRename).toHaveBeenLastCalledWith("Ship it");
    expect(document.activeElement).toBe(rowButton());

    const pField2 = await chooseRename(phone.container, "sheet");
    fireEvent.change(pField2, { target: { value: "Ship via Tab" } });
    await userEvent.tab();
    expect(document.activeElement).toBe(within(rowButton()).getByRole("button", { name: "Save" }));
    await userEvent.keyboard("{Enter}");
    expect(onRename).toHaveBeenLastCalledWith("Ship via Tab");

    const pField3 = await chooseRename(phone.container, "sheet");
    fireEvent.change(pField3, { target: { value: "Never mind" } });
    await userEvent.click(within(rowButton()).getByRole("button", { name: "Cancel" }));
    expect(onRename).toHaveBeenCalledTimes(3);
  });
});
