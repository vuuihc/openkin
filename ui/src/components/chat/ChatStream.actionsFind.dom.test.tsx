// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { TaskEvent } from "../../api/client";
import { setLocale, t } from "../../i18n";
import ChatStream from "./ChatStream";

const ev = (seq: number, type: string, payload: TaskEvent["payload"]): TaskEvent => ({
  task_id: "task-actions",
  event_epoch: 0,
  seq,
  ts: seq,
  type,
  payload,
});

const userMsg = (seq: number, text: string) =>
  ev(seq, "message", { role: "user", content: [{ type: "text", text }] });

const assistantMsg = (seq: number, text: string, messageId: string) =>
  ev(seq, "message", {
    role: "assistant",
    speaker: "kin",
    content: [{ type: "text", text }],
    partial: false,
    message_id: messageId,
    index: 0,
  });

const events = [
  userMsg(1, "please fix the parser"),
  assistantMsg(2, "the parser is fixed", "m1"),
  userMsg(3, "thanks"),
];

let writeText: ReturnType<typeof vi.fn>;
let createObjectURL: ReturnType<typeof vi.fn>;
let scrollSpy: ReturnType<typeof vi.fn>;

function stubMedia({ phone = false, coarse = false }: { phone?: boolean; coarse?: boolean } = {}) {
  const answer = (q: string) =>
    q.includes("pointer: coarse") ? coarse : q.includes("max-width: 639px") ? phone : false;
  Object.defineProperty(window, "matchMedia", {
    value: vi.fn((q: string) => ({
      matches: answer(q),
      media: q,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
    configurable: true,
  });
}

function renderStream(props: Partial<ComponentProps<typeof ChatStream>> = {}) {
  return render(<ChatStream events={events} hostSpeaker="kin" {...props} />);
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  setLocale("en");
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  createObjectURL = vi.fn(() => "blob:kin-share");
  Object.defineProperty(URL, "createObjectURL", { value: createObjectURL, configurable: true });
  Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
  scrollSpy = vi.fn();
  Element.prototype.scrollIntoView = scrollSpy as unknown as Element["scrollIntoView"];
  stubMedia();
});

describe("message actions and share selection", () => {
  it("retry and fork appear only when offered and pass the message seq", () => {
    const onRetry = vi.fn();
    const onFork = vi.fn();
    const view = renderStream({ showMessageActions: true, onRetry, onFork });

    fireEvent.click(screen.getByRole("button", { name: t("task.retry") }));
    expect(onRetry).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole("button", { name: t("task.fork") }));
    expect(onFork).toHaveBeenCalledWith(2);

    view.unmount();
    renderStream();
    expect(screen.queryByRole("button", { name: t("task.retry") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("task.fork") })).toBeNull();
  });

  it("copies message text and opens share selection bar with copy, download, empty-disable, and cancel", async () => {
    renderStream();

    const copy = screen.getByRole("button", { name: t("chat.message.copyTitle") });
    expect(copy.getAttribute("title")).toBe(t("chat.message.copyTitle"));
    fireEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("the parser is fixed"));

    const share = screen.getByRole("button", { name: t("chat.message.shareTitle") });
    expect(share.getAttribute("title")).toBe(t("chat.message.shareTitle"));
    fireEvent.click(share);

    expect(screen.getByRole("region", { name: t("chat.message.selection") })).toBeTruthy();
    expect(screen.getByText(t("chat.message.selected", { count: 1 }))).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: t("chat.message.copyText") }));
    await waitFor(() => expect(String(writeText.mock.calls.at(-1)?.[0])).toContain("the parser is fixed"));
    fireEvent.click(screen.getByRole("button", { name: t("chat.message.downloadHTML") }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: t("chat.message.selectMessage", { role: t("chat.message.assistant") }),
      }),
    );
    expect(screen.getByText(t("chat.message.selected", { count: 0 }))).toBeTruthy();
    expect((screen.getByRole("button", { name: t("chat.message.copyText") }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: t("chat.message.downloadHTML") }) as HTMLButtonElement).disabled).toBe(true);

    const cancel = screen.getByRole("button", { name: t("chat.message.cancel") }) as HTMLButtonElement;
    expect(cancel.disabled).toBe(false);
    fireEvent.click(cancel);
    expect(screen.queryByRole("region", { name: t("chat.message.selection") })).toBeNull();
  });

  it("toggles coarse-pointer action reveal, inertness, and 44px targets without triggering row buttons", () => {
    const row = () => screen.getByRole("group", { name: t("task.actions") });
    const body = () => screen.getByText("the parser is fixed");
    const actionNames = [
      t("task.retry"),
      t("task.fork"),
      t("chat.message.copyTitle"),
      t("chat.message.shareTitle"),
    ];

    stubMedia({ coarse: true, phone: false });
    const onRetry = vi.fn();
    const onFork = vi.fn();
    const view = renderStream({ showMessageActions: true, onRetry, onFork });

    expect(row().getAttribute("data-actions-state")).toBe("hidden");
    expect(row().getAttribute("data-actions-inert")).toBe("true");
    fireEvent.click(body());
    expect(row().getAttribute("data-actions-state")).toBe("revealed");
    expect(row().getAttribute("data-actions-inert")).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
    expect(onFork).not.toHaveBeenCalled();
    for (const name of actionNames) {
      expect(screen.getByRole("button", { name }).className).toContain("min-w-11");
    }

    fireEvent.click(body());
    expect(row().getAttribute("data-actions-state")).toBe("hidden");
    expect(row().getAttribute("data-actions-inert")).toBe("true");

    view.unmount();
    stubMedia({ coarse: false, phone: false });
    renderStream({ showMessageActions: true });
    for (const name of actionNames) {
      expect(screen.getByRole("button", { name }).className).not.toContain("min-w-11");
    }
    fireEvent.click(body());
    expect(row().getAttribute("data-actions-state")).toBe("hidden");
    expect(row().getAttribute("data-actions-inert")).toBeNull();
  });
});

describe("find in conversation", () => {
  const findInput = () => screen.getByRole("textbox", { name: t("chat.find.label") }) as HTMLInputElement;
  const nextBtn = () => screen.getByRole("button", { name: t("chat.find.next") }) as HTMLButtonElement;
  const prevBtn = () => screen.getByRole("button", { name: t("chat.find.prev") }) as HTMLButtonElement;
  const activeRow = (c: HTMLElement) =>
    c.querySelector<HTMLElement>('[data-message-key][data-find-active="true"]');

  it.each([
    ["Meta+F", { metaKey: true }],
    ["Ctrl+F", { ctrlKey: true }],
  ])("opens on %s, preserves query across Escape close/reopen, and clears active mark", async (_label, mod) => {
    const { container } = renderStream();
    expect(screen.queryByRole("search")).toBeNull();

    fireEvent.keyDown(window, { key: "f", ...mod });
    expect(screen.getByRole("search")).toBeTruthy();
    fireEvent.change(findInput(), { target: { value: "parser" } });
    expect(activeRow(container)).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("search")).toBeNull();
    expect(activeRow(container)).toBeNull();

    fireEvent.keyDown(window, { key: "f", ...mod });
    expect(findInput().value).toBe("parser");
    expect(screen.getByText(t("chat.find.count", { index: 1, total: 2 }))).toBeTruthy();
  });

  it("ignores find shortcuts and Escape when claimed, hidden, or covered by a floating menu", async () => {
    renderStream({ findShortcut: false });
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(screen.queryByRole("search")).toBeNull();

    const onFindOpenChange = vi.fn();
    const view = renderStream({ findOpen: true, onFindOpenChange, findShortcut: false });
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(onFindOpenChange).not.toHaveBeenCalled();
    view.unmount();

    renderStream();
    const claim = (e: KeyboardEvent) => e.preventDefault();
    document.body.addEventListener("keydown", claim);
    try {
      fireEvent.keyDown(document.body, { key: "f", metaKey: true });
      expect(screen.queryByRole("search")).toBeNull();
    } finally {
      document.body.removeEventListener("keydown", claim);
    }

    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    try {
      fireEvent.keyDown(window, { key: "f", metaKey: true });
      expect(screen.queryByRole("search")).toBeNull();
    } finally {
      menu.remove();
    }

    fireEvent.keyDown(window, { key: "f", metaKey: true });
    document.body.addEventListener("keydown", claim);
    fireEvent.keyDown(document.body, { key: "Escape" });
    await settle();
    document.body.removeEventListener("keydown", claim);
    expect(screen.getByRole("search")).toBeTruthy();
  });

  it("steps, wraps, centers single matches, ignores IME Enter, resets on query change, and disables controls on 0 matches", () => {
    const { container } = renderStream({ findSeed: "parser" });
    expect(prevBtn().getAttribute("title")).toBe(t("chat.find.prev"));
    expect(nextBtn().getAttribute("title")).toBe(t("chat.find.next"));
    expect(screen.getByText(t("chat.find.count", { index: 1, total: 2 }))).toBeTruthy();
    expect(activeRow(container)?.textContent).toContain("please fix the parser");

    fireEvent.click(nextBtn());
    expect(screen.getByText(t("chat.find.count", { index: 2, total: 2 }))).toBeTruthy();
    expect(activeRow(container)?.textContent).toContain("the parser is fixed");
    expect(scrollSpy).toHaveBeenLastCalledWith({ block: "center", behavior: "smooth" });
    expect(scrollSpy.mock.instances.at(-1)).toBe(activeRow(container));

    fireEvent.click(nextBtn());
    expect(screen.getByText(t("chat.find.count", { index: 1, total: 2 }))).toBeTruthy();
    fireEvent.click(prevBtn());
    expect(screen.getByText(t("chat.find.count", { index: 2, total: 2 }))).toBeTruthy();

    fireEvent.keyDown(findInput(), { key: "Enter", isComposing: true });
    expect(screen.getByText(t("chat.find.count", { index: 2, total: 2 }))).toBeTruthy();
    fireEvent.keyDown(findInput(), { key: "Enter", shiftKey: true });
    expect(screen.getByText(t("chat.find.count", { index: 1, total: 2 }))).toBeTruthy();
    fireEvent.keyDown(findInput(), { key: "Enter" });
    expect(screen.getByText(t("chat.find.count", { index: 2, total: 2 }))).toBeTruthy();

    // Changing query restarts at match #1.
    fireEvent.change(findInput(), { target: { value: "fi" } });
    expect(screen.getByText(t("chat.find.count", { index: 1, total: 2 }))).toBeTruthy();

    // Single match still re-centers on next.
    fireEvent.change(findInput(), { target: { value: "thanks" } });
    const callsBefore = scrollSpy.mock.calls.length;
    fireEvent.click(nextBtn());
    expect(scrollSpy.mock.calls.length).toBe(callsBefore + 1);

    fireEvent.change(findInput(), { target: { value: "zzz" } });
    expect(screen.getByText(t("chat.find.noMatches"))).toBeTruthy();
    expect(activeRow(container)).toBeNull();
    expect(prevBtn().disabled).toBe(true);
    expect(nextBtn().disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: t("chat.find.close") }));
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("supports controlled findOpen/findSeed and stays closed across rerenders once dismissed", async () => {
    const onFindOpenChange = vi.fn();
    const controlled = renderStream({ findOpen: true, onFindOpenChange });
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(onFindOpenChange).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: t("chat.find.close") }));
    expect(onFindOpenChange).toHaveBeenCalledWith(false);
    controlled.unmount();

    const onSeedOpen = vi.fn();
    const seeded = renderStream({ findSeed: "parser", onFindOpenChange: onSeedOpen });
    expect(onSeedOpen).toHaveBeenCalledWith(true);
    seeded.unmount();

    const view = renderStream({ findSeed: "parser" });
    expect(findInput().value).toBe("parser");
    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("search")).toBeNull();
    view.rerender(<ChatStream events={[...events]} hostSpeaker="kin" findSeed="parser" />);
    expect(screen.queryByRole("search")).toBeNull();
  });

  it("unfolds a process card for a match, scrolls to it, and lets the reader re-fold it", async () => {
    const cardEvents = [
      userMsg(1, "please look at the parser"),
      ev(2, "tool_use", { speaker: "kin", name: "bash", input: { command: "ls" } }),
      ev(3, "message", {
        role: "assistant",
        speaker: "kin",
        phase: "progress",
        partial: true,
        content: [{ type: "text", text: "the needle is in this note" }],
      }),
    ];
    const { container } = render(<ChatStream events={cardEvents} hostSpeaker="kin" />);
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(container.querySelector('[data-message-key="note-s-3"]')).toBeNull();

    fireEvent.change(findInput(), { target: { value: "needle" } });
    expect(screen.getByText(t("chat.find.count", { index: 1, total: 1 }))).toBeTruthy();
    const active = activeRow(container);
    expect(active?.getAttribute("data-message-key")).toBe("note-s-3");
    expect(scrollSpy.mock.instances.at(-1)).toBe(active);

    const toggle = container.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
    expect(toggle).not.toBeNull();
    fireEvent.click(toggle!);
    expect(container.querySelector('[data-message-key="note-s-3"]')).toBeNull();
    expect(activeRow(container)).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    await settle();
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    expect(container.querySelector('[data-message-key="note-s-3"]')).not.toBeNull();
  });
});
