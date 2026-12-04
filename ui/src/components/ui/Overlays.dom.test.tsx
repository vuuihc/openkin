// @vitest-environment jsdom
import { useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AstryxProvider } from "../../design/AstryxProvider";
import { DEFAULT_LOCALE, setLocale } from "../../i18n";
import ActionSheet, { actionSheetLabelClass, actionSheetRowClass } from "./ActionSheet";
import Dialog from "./Dialog";
import Toast from "./Toast";
import Tooltip from "./Tooltip";

if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
}
if (!HTMLDialogElement.prototype.close) {
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
    this.dispatchEvent(new Event("close"));
  };
}
if (typeof globalThis.CSS === "undefined") {
  (globalThis as { CSS?: Pick<typeof CSS, "escape"> }).CSS = { escape: (v: string) => v.replace(/[^a-zA-Z0-9_-]/g, "\\$&") };
}

beforeEach(() => {
  setLocale("en");
  window.history.replaceState({ idx: 0 }, "", "/sessions");
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: false, media: q, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
});
afterEach(() => {
  setLocale(DEFAULT_LOCALE);
  vi.unstubAllGlobals();
});

describe("Dialog", () => {
  const LABEL = "Session settings";
  function Host({
    purpose = "info",
    footer,
    children,
    onOpenChange = vi.fn(),
  }: {
    purpose?: "info" | "form" | "required";
    footer?: ReactNode;
    children?: ReactNode;
    onOpenChange?: (open: boolean) => void;
  }) {
    const [open, setOpen] = useState(true);
    return (
      <div>
        <button type="button">Outside</button>
        <Dialog open={open} onOpenChange={(next) => { onOpenChange(next); setOpen(next); }} label={LABEL} purpose={purpose} footer={footer}>
          {children ?? <p>Body copy</p>}
        </Dialog>
      </div>
    );
  }
  const pressBackdrop = (modal: HTMLElement) => {
    fireEvent.pointerDown(modal);
    fireEvent.pointerUp(modal);
    fireEvent.click(modal);
  };

  it("handles info/form/required dismissal rules, IME Escape, finalFocusRef, Tab trap, footer, and unmount", async () => {
    const onInfo = vi.fn();
    const { unmount } = render(<Host purpose="info" onOpenChange={onInfo} footer={<button type="button">Save</button>} />);
    const modal = screen.getByRole("dialog", { name: LABEL });
    expect(modal.tagName).toBe("DIALOG");
    expect(modal.getAttribute("aria-modal")).toBe("true");
    expect(within(modal).getByRole("button", { name: "Save" })).toBeTruthy();
    expect(within(modal).getByRole("button", { name: /close/i }).innerHTML).toContain("x1fjtqre");
    fireEvent.keyDown(modal, { key: "Escape", isComposing: true });
    fireEvent.keyDown(modal, { key: "Escape", keyCode: 229 });
    expect(onInfo).not.toHaveBeenCalled();
    pressBackdrop(modal);
    expect(onInfo).toHaveBeenCalledWith(false);
    unmount();
    expect(document.querySelector("dialog")).toBeNull();

    cleanup();
    const onForm = vi.fn();
    render(<Host purpose="form" onOpenChange={onForm} />);
    pressBackdrop(screen.getByRole("dialog", { name: LABEL }));
    expect(onForm).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(onForm).toHaveBeenCalledWith(false);

    cleanup();
    const onReq = vi.fn();
    render(
      <Host purpose="required" onOpenChange={onReq}>
        <button type="button">First action</button>
        <button type="button">Last action</button>
      </Host>,
    );
    const alertDlg = screen.getByRole("alertdialog", { name: LABEL });
    pressBackdrop(alertDlg);
    await userEvent.keyboard("{Escape}");
    expect(onReq).not.toHaveBeenCalled();
    const first = within(alertDlg).getByRole("button", { name: "First action" });
    const last = within(alertDlg).getByRole("button", { name: "Last action" });
    last.focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(first);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(last);

    cleanup();
    function ClosingHost() {
      const [open, setOpen] = useState(false);
      const afterRef = useRef<HTMLButtonElement>(null);
      return (
        <div>
          <button type="button" onClick={() => setOpen(true)}>Open settings</button>
          <button type="button" ref={afterRef}>After close</button>
          <Dialog open={open} onOpenChange={setOpen} label={LABEL} finalFocusRef={afterRef}>
            <button type="button">Body action</button>
          </Dialog>
        </div>
      );
    }
    render(<ClosingHost />);
    await userEvent.click(screen.getByRole("button", { name: "Open settings" }));
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "After close" })));
  });
});

describe("ActionSheet", () => {
  function Host({ rows, onClose }: { rows: Parameters<typeof ActionSheet>[0]["rows"]; onClose: () => void }) {
    const [open, setOpen] = useState(true);
    return <ActionSheet open={open} onClose={() => { onClose(); setOpen(false); }} title="Actions" subtitle="Runs on this Mac" rows={rows} />;
  }

  it("closes before running row, clears history before navigating, marks selected/destructive/disabled/hints, and supports cancel", async () => {
    const calls: string[] = [];
    const disSpy = vi.fn();
    render(
      <Host
        onClose={() => calls.push("close")}
        rows={[
          { id: "open", label: "Open", onSelect: () => { calls.push("row"); window.history.pushState({ idx: 1 }, "", "/tasks/run-1"); } },
          { id: "one", label: "Current", selected: true, onSelect: () => undefined },
          { id: "two", label: "Delete", destructive: true, onSelect: () => undefined },
          { id: "rem", label: "Remove from catalog", hint: "Default agent stays.", disabled: true, onSelect: disSpy },
        ]}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Actions" })).toBeTruthy();
    expect(screen.getByText("Runs on this Mac")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Current" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Delete" }).className).toContain("text-kin-red-ink");
    const disRow = screen.getByRole("button", { name: /^Remove from catalog/ });
    expect(disRow.hasAttribute("disabled")).toBe(true);
    expect(actionSheetRowClass({ disabled: true })).toContain("cursor-default");
    expect(actionSheetRowClass({})).toContain("hover:bg-[var(--kin-fill)]");
    expect(actionSheetLabelClass({ disabled: true })).toContain("text-kin-muted");
    expect(within(disRow).getByText("Default agent stays.").className).toBe("whitespace-normal text-caption text-kin-muted");

    await userEvent.click(disRow);
    expect(disSpy).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => expect(calls).toEqual(["close", "row"]));
    await waitFor(() => expect(window.location.pathname).toBe("/tasks/run-1"));
    expect((window.history.state as { kinSheet?: string }).kinSheet).toBeUndefined();

    cleanup();
    const cancelSpy = vi.fn();
    render(<Host onClose={cancelSpy} rows={[{ id: "w", label: "Work", onSelect: disSpy }]} />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(disSpy).not.toHaveBeenCalled();
  });
});

describe("Tooltip", () => {
  it("opens on hover, keyboard focus, and coarse tap; wires aria-describedby; dismisses on leave/blur/Escape; skips when disabled", async () => {
    const nativeMatches = Element.prototype.matches;
    Element.prototype.matches = function (this: Element, s: string) {
      return s === ":popover-open" ? this.hasAttribute("popover") : nativeMatches.call(this, s);
    };
    try {
      const renderTip = (disabled = false) =>
        render(<AstryxProvider><Tooltip content="Sends the message" delay={10} disabled={disabled}><button type="button">Send</button></Tooltip></AstryxProvider>);
      const btn = () => screen.getByRole("button", { name: "Send" });

      renderTip();
      await userEvent.hover(btn());
      await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeNull(), { timeout: 2000 });
      const described = btn().getAttribute("aria-describedby")!;
      expect(document.getElementById(described)?.textContent).toContain("Sends the message");
      await userEvent.unhover(btn());
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull(), { timeout: 2000 });

      await userEvent.tab();
      await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeNull(), { timeout: 2000 });
      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull(), { timeout: 2000 });
      expect(document.activeElement).toBe(btn());

      cleanup();
      renderTip(true);
      await userEvent.hover(btn());
      expect(screen.queryByRole("tooltip")).toBeNull();
      expect(btn().hasAttribute("aria-describedby")).toBe(false);

      cleanup();
      vi.stubGlobal("matchMedia", (q: string) => ({
        matches: /pointer:\s*coarse/.test(q), media: q, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
      }));
      renderTip();
      fireEvent.pointerDown(btn(), { pointerType: "touch", pointerId: 1, isPrimary: true, bubbles: true });
      fireEvent.pointerUp(btn(), { pointerType: "touch", pointerId: 1, isPrimary: true, bubbles: true });
      fireEvent.click(btn());
      await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeNull(), { timeout: 2000 });
    } finally {
      Element.prototype.matches = nativeMatches;
    }
  });
});

describe("Toast", () => {
  it("renders status tones cleanly, omits empty lists, enforces 44px dismiss touch target, and reports dismissed id", async () => {
    const empty = render(<Toast toasts={[]} onDismiss={vi.fn()} dismissLabel="关闭通知" />);
    expect(empty.container.innerHTML).toBe("");
    empty.unmount();

    const onDismiss = vi.fn();
    render(
      <Toast
        dismissLabel="关闭通知"
        onDismiss={onDismiss}
        toasts={[
          { id: "info", message: "Draft saved", tone: "info" },
          { id: "success", message: "Run finished", tone: "success" },
          { id: "error", message: "Upload failed", tone: "error" },
          { id: "default", message: "Tone omitted" },
        ]}
      />,
    );
    const [info, success, error, defaulted] = screen.getAllByRole("status");
    expect(info!.getAttribute("aria-live")).toBe("polite");
    expect(info!.className).toContain("text-kin-text");
    expect(success!.className).toContain("text-kin-green-ink");
    expect(error!.className).toContain("text-kin-red-ink");
    expect(defaulted!.className).toContain("text-kin-text");
    const dismissBtns = screen.getAllByRole("button", { name: "关闭通知" });
    expect(dismissBtns[0]!.className).toContain("min-h-11");
    expect(dismissBtns[0]!.className).toContain("min-w-11");
    await userEvent.click(dismissBtns[0]!);
    expect(onDismiss).toHaveBeenCalledWith("info");
  });
});
