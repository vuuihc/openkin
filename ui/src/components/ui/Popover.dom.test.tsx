// @vitest-environment jsdom
import { useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Menu, { type MenuItem } from "./Menu";
import Popover, { type PopoverProps } from "./Popover";

const PANEL_ID = "q3a-panel";

function Host({
  onOpenChange = vi.fn(),
  startOpen = false,
  children,
  ...placement
}: {
  onOpenChange?: (open: boolean) => void;
  startOpen?: boolean;
  children?: ReactNode;
} & Pick<PopoverProps, "placement" | "align" | "width" | "maxWidth" | "maxHeight">) {
  const [open, setOpen] = useState(startOpen);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const change = (next: boolean) => { onOpenChange(next); setOpen(next); };
  return (
    <div>
      <div data-testid="toolbar">
        <button ref={triggerRef} type="button" aria-expanded={open} aria-controls={PANEL_ID} onClick={() => change(!open)}>
          Filters
        </button>
      </div>
      <button type="button">Outside</button>
      <Popover id={PANEL_ID} open={open} onOpenChange={change} triggerRef={triggerRef} label="Filters" {...placement}>
        {children ?? <button type="button">Apply</button>}
      </Popover>
    </div>
  );
}

function NestedHost() {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  const outerRef = useRef<HTMLButtonElement>(null);
  const innerRef = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button ref={outerRef} type="button" onClick={() => setOuter((v) => !v)}>Outer trigger</button>
      <button type="button">Outside</button>
      <Popover open={outer} onOpenChange={setOuter} triggerRef={outerRef} label="Outer">
        <button ref={innerRef} type="button" onClick={() => setInner(true)}>Inner trigger</button>
        <Popover open={inner} onOpenChange={setInner} triggerRef={innerRef} label="Inner">
          <button type="button">Inner action</button>
        </Popover>
      </Popover>
    </div>
  );
}

function RowMenuHost({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(true);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button ref={triggerRef} type="button" aria-expanded={open} onClick={() => setOpen(true)}>Row actions</button>
      <Menu open={open} onOpenChange={setOpen} triggerRef={triggerRef} label="Row actions" items={items} />
    </div>
  );
}

const setViewport = (width: number, height: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
};
const rect = (x: number, y: number, width = 100, height = 40) => ({
  x, y, top: y, bottom: y + height, left: x, right: x + width, width, height, toJSON: () => ({}),
});
const trigger = () => screen.getByRole("button", { name: "Filters" });

beforeEach(() => setViewport(1280, 800));
afterEach(() => vi.restoreAllMocks());

describe("Popover", () => {
  it("renders portal without changing layout footprint, manages focus/Escape/closed-ignore/outside pointer & touch", async () => {
    setViewport(390, 844);
    vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue(rect(20, 300));
    const onOpenChange = vi.fn();
    const { unmount } = render(<Host width={240} onOpenChange={onOpenChange} />);
    const toolbar = screen.getByTestId("toolbar");
    const before = trigger().getBoundingClientRect();
    await userEvent.click(trigger());
    const dialog = screen.getByRole("dialog", { name: "Filters" });
    expect(dialog.parentElement).toBe(document.body);
    expect(toolbar.childElementCount).toBe(1);
    expect(trigger().getBoundingClientRect()).toEqual(before);
    expect(trigger().getAttribute("aria-controls")).toBe(PANEL_ID);
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(document.activeElement).toBe(apply));

    await userEvent.click(apply);
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(trigger());
    unmount();

    const outsideSpy = vi.fn();
    render(<Host startOpen onOpenChange={outsideSpy} />);
    const apply2 = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect(document.activeElement).toBe(apply2));
    fireEvent.pointerDown(apply2, { pointerType: "touch" });
    expect(outsideSpy).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }), { pointerType: "touch" });
    expect(outsideSpy).toHaveBeenCalledWith(false);
  });

  it("clamps/flips near viewport edges and switches Menu side only when preferred side clips", async () => {
    setViewport(390, 600);
    vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue(rect(20, 500));
    const clamped = render(<Host width={240} align="right" placement="below" />);
    await userEvent.click(trigger());
    const d = screen.getByRole("dialog", { name: "Filters" });
    expect(d.style.left).toBe("8px");
    expect(d.style.top).toBe("");
    expect(d.style.bottom).toBe("106px");
    expect(d.style.maxHeight).toBe("360px");
    clamped.unmount();

    setViewport(1100, 760);
    vi.spyOn(HTMLButtonElement.prototype, "getBoundingClientRect").mockReturnValue(rect(800, 560, 76, 40));
    const scrollSpy = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(320);
    const tallItems: MenuItem[] = [
      { id: "running", label: "Running", description: "The agent is still working", disabled: true, onSelect: vi.fn() },
      ...Array.from({ length: 7 }, (_, i) => ({ id: `a-${i}`, label: `Action ${i + 1}`, onSelect: vi.fn() })),
    ];
    const tall = render(<RowMenuHost items={tallItems} />);
    const tallDlg = await screen.findByRole("dialog", { name: "Row actions" });
    expect(tallDlg.style.bottom).toBe("206px");
    expect(tallDlg.style.top).toBe("");
    expect(screen.getByRole("menuitem", { name: /Running/ }).getAttribute("aria-disabled")).toBe("true");
    tall.unmount();

    scrollSpy.mockReturnValue(120);
    render(<RowMenuHost items={tallItems.slice(1, 4)} />);
    const shortDlg = await screen.findByRole("dialog", { name: "Row actions" });
    expect(shortDlg.style.top).toBe("606px");
    expect(shortDlg.style.bottom).toBe("");
    expect(shortDlg.style.maxHeight).toBe("146px");
  });

  it("contains Tab while skipping hidden controls, respects autoFocus, guards IME Escapes, and unwinds nested layers", async () => {
    const trap = render(
      <Host startOpen>
        <button type="button" hidden>Hidden first</button>
        <button type="button">Visible first</button>
        <button type="button">Visible last</button>
        <button type="button" style={{ display: "none" }}>Hidden last</button>
      </Host>,
    );
    const vFirst = screen.getByRole("button", { name: "Visible first" });
    const vLast = screen.getByRole("button", { name: "Visible last" });
    await waitFor(() => expect(document.activeElement).toBe(vFirst));
    await userEvent.tab();
    expect(document.activeElement).toBe(vLast);
    await userEvent.tab();
    expect(document.activeElement).toBe(vFirst);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(vLast);
    trap.unmount();

    const auto = render(
      <Host startOpen>
        <button type="button">First</button>
        <button type="button" autoFocus>Chosen</button>
      </Host>,
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Chosen" })));
    auto.unmount();

    const imeSpy = vi.fn();
    const ime = render(<Host startOpen onOpenChange={imeSpy}><input aria-label="Compose" /></Host>);
    const input = screen.getByRole("textbox", { name: "Compose" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 });
    expect(imeSpy).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(imeSpy).toHaveBeenCalledWith(false);
    ime.unmount();

    const nested = render(<NestedHost />);
    const names = () => screen.queryAllByRole("dialog").map((e) => e.getAttribute("aria-label"));
    await userEvent.click(screen.getByRole("button", { name: "Outer trigger" }));
    await userEvent.click(screen.getByRole("button", { name: "Inner trigger" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Inner action" })));
    expect(names()).toEqual(["Outer", "Inner"]);

    await userEvent.click(screen.getByRole("button", { name: "Inner action" }));
    expect(names()).toEqual(["Outer", "Inner"]);

    screen.getByRole("button", { name: "Inner trigger" }).focus();
    await userEvent.keyboard("{Escape}");
    expect(names()).toEqual(["Outer"]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Inner trigger" }));
    await userEvent.keyboard("{Escape}");
    expect(names()).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Outer trigger" }));

    await userEvent.click(screen.getByRole("button", { name: "Outer trigger" }));
    await userEvent.click(screen.getByRole("button", { name: "Inner trigger" }));
    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    expect(names()).toEqual([]);
    nested.unmount();
  });
});
