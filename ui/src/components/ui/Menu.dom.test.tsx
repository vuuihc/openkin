// @vitest-environment jsdom
import { useRef, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { overlayOwnsKeyboard } from "../../lib/overlayOwnsKeyboard";
import Popover from "./Popover";
import Menu, { type MenuItem } from "./Menu";

const setPointer = (coarse: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(pointer: coarse)" ? coarse : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));

const classes = (el: HTMLElement) => el.className.split(/\s+/).filter(Boolean);
const trigger = () => screen.getByRole("button", { name: "Actions" });

const makeSpies = () => ({ rename: vi.fn(), duplicate: vi.fn(), archive: vi.fn(), delete: vi.fn() });
const itemsFor = (spies: ReturnType<typeof makeSpies>): MenuItem[] => [
  { id: "rename", label: "Rename", onSelect: spies.rename },
  { id: "duplicate", label: "Duplicate", onSelect: spies.duplicate },
  { id: "archive", label: "Archive", disabled: true, onSelect: spies.archive },
  { id: "delete", label: "Delete", onSelect: spies.delete },
];

function Host({
  items,
  onOpenChange = vi.fn(),
  startOpen = false,
  width,
  searchable = false,
  onChange = vi.fn(),
  footer,
  initialFocusId,
  insidePopover = false,
}: {
  items: MenuItem[];
  onOpenChange?: (open: boolean) => void;
  startOpen?: boolean;
  width?: number;
  searchable?: boolean;
  onChange?: (v: string) => void;
  footer?: ReactNode;
  initialFocusId?: string;
  insidePopover?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const [outerOpen, setOuterOpen] = useState(false);
  const [value, setValue] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const outerRef = useRef<HTMLButtonElement>(null);

  const menuBlock = (
    <div>
      <button ref={triggerRef} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        Actions
      </button>
      <button type="button">Outside</button>
      <Menu
        open={open}
        onOpenChange={(next) => { onOpenChange(next); setOpen(next); }}
        triggerRef={triggerRef}
        label="Actions"
        items={items}
        width={width}
        initialFocusId={initialFocusId}
        search={searchable ? {
          value,
          onChange: (next) => { onChange(next); setValue(next); },
          label: "Search actions",
          placeholder: "Search actions",
          clearLabel: "Clear",
        } : undefined}
        footer={footer}
      />
    </div>
  );

  if (!insidePopover) return menuBlock;
  return (
    <div>
      <button ref={outerRef} type="button" onClick={() => setOuterOpen(true)}>Container trigger</button>
      <Popover open={outerOpen} onOpenChange={setOuterOpen} triggerRef={outerRef} label="Container">
        {menuBlock}
      </Popover>
    </div>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Menu", () => {
  it("renders descriptions, custom widths, checked radio roles, and empty-id focus", async () => {
    const choose = vi.fn();
    const described = render(
      <Host
        startOpen
        width={288}
        items={[
          { id: "yolo", label: "YOLO", description: "Skip permission prompts", checked: true, onSelect: choose },
          { id: "never", label: "Never ask", checked: false, onSelect: choose },
          { id: "plain", label: "Something else", onSelect: choose },
        ]}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Actions" }).style.width).toBe("288px");
    const yolo = screen.getByRole("menuitemradio", { name: /YOLO.*Skip permission prompts/ });
    expect(yolo.getAttribute("aria-describedby")).toBeNull();
    expect(yolo.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "Never ask" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("menuitem", { name: "Something else" })).toBeTruthy();
    expect(screen.queryByRole("menuitemradio", { name: "Something else" })).toBeNull();
    expect(screen.getByText("Skip permission prompts").className).toContain("text-kin-muted");
    described.unmount();

    const emptyIdSelect = vi.fn();
    render(
      <Host
        startOpen
        items={[
          { id: "reviewer", label: "Reviewer", onSelect: vi.fn() },
          { id: "", label: "No role", onSelect: emptyIdSelect },
          { id: "writer", label: "Writer", onSelect: vi.fn() },
        ]}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Actions" }).style.width).toBe("240px");
    const reviewer = screen.getByRole("menuitem", { name: "Reviewer" });
    const noRole = screen.getByRole("menuitem", { name: "No role" });
    await waitFor(() => expect(document.activeElement).toBe(reviewer));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(noRole);
    expect(noRole.tabIndex).toBe(0);
    await userEvent.keyboard("{ArrowDown}{ArrowUp}{Enter}");
    expect(emptyIdSelect).toHaveBeenCalledTimes(1);
  });

  it("navigates with arrows skipping disabled rows, supports typeahead, Enter, disabled rows, IME guard, and Escape", async () => {
    const spies = makeSpies();
    const onOpenChange = vi.fn();
    const v1 = render(<Host items={itemsFor(spies)} onOpenChange={onOpenChange} insidePopover />);
    expect(overlayOwnsKeyboard()).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "Container trigger" }));
    await userEvent.click(trigger());
    expect(overlayOwnsKeyboard()).toBe(true);
    const rename = screen.getByRole("menuitem", { name: "Rename" });
    await waitFor(() => expect(document.activeElement).toBe(rename));

    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Duplicate");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Delete");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.textContent).toBe("Rename");
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement?.textContent).toBe("Delete");
    await userEvent.keyboard("du");
    expect(document.activeElement?.textContent).toBe("Duplicate");

    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole("menu", { name: "Actions" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Container" })).toBeTruthy();
    expect(document.activeElement).toBe(trigger());
    v1.unmount();

    const spies2 = makeSpies();
    render(<Host items={itemsFor(spies2)} onOpenChange={onOpenChange} startOpen />);
    const r2 = screen.getByRole("menuitem", { name: "Rename" });
    await waitFor(() => expect(document.activeElement).toBe(r2));
    const archive = screen.getByRole("menuitem", { name: "Archive" });
    expect(archive.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(archive);
    expect(spies2.archive).not.toHaveBeenCalled();

    fireEvent.keyDown(r2, { key: "Enter", isComposing: true });
    fireEvent.keyDown(r2, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(r2, { key: "Escape", isComposing: true });
    expect(spies2.rename).not.toHaveBeenCalled();
    expect(screen.getByRole("menu", { name: "Actions" })).toBeTruthy();

    await userEvent.keyboard("{Enter}");
    expect(spies2.rename).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu", { name: "Actions" })).toBeNull();
  });

  it("supports search slot, arrow transition to/from search, Enter picks first enabled, IME guard, footer, and nested Esc", async () => {
    const spies = makeSpies();
    const onChange = vi.fn();
    const onMenuOpen = vi.fn();
    const v1 = render(
      <Host
        items={itemsFor(spies)}
        searchable
        onChange={onChange}
        onOpenChange={onMenuOpen}
        initialFocusId="duplicate"
        footer={<div>Footer content</div>}
        insidePopover
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Container trigger" }));
    await userEvent.click(trigger());
    const search = screen.getByLabelText("Search actions");
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(search.closest("[data-menu-search]")).toBeTruthy();
    const footer = screen.getByText("Footer content");
    expect(screen.getByRole("menu", { name: "Actions" }).contains(footer)).toBe(false);

    await userEvent.keyboard("d");
    expect(onChange).toHaveBeenCalledWith("d");
    expect(document.activeElement).toBe(search);

    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Duplicate" }));
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement).toBe(search);

    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    fireEvent.keyDown(search, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(search, { key: "ArrowDown", isComposing: true });
    expect(document.activeElement).toBe(search);

    await userEvent.keyboard("{Escape}");
    expect(onMenuOpen).toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog", { name: "Container" })).toBeTruthy();
    expect(document.activeElement).toBe(trigger());
    v1.unmount();

    const spies2 = makeSpies();
    render(
      <Host
        items={[{ id: "archive", label: "Archive", disabled: true, onSelect: spies2.archive }, { id: "delete", label: "Delete", onSelect: spies2.delete }]}
        searchable
        startOpen
      />,
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Search actions")));
    await userEvent.keyboard("{Enter}");
    expect(spies2.archive).not.toHaveBeenCalled();
    expect(spies2.delete).toHaveBeenCalledTimes(1);
  });

  it.each([
    [true, "h-11", "w-11", "min-h-11", "min-h-9"],
    [false, "h-7", "w-7", "min-h-9", "min-h-11"],
  ] as const)("applies coarse=%s touch floor to search clear and menu rows", async (coarse, ch, cw, rowHas, rowLacks) => {
    setPointer(coarse);
    render(<Host items={itemsFor(makeSpies())} searchable startOpen />);
    await userEvent.type(screen.getByLabelText("Search actions"), "ren");
    const clearCls = classes(screen.getByRole("button", { name: "Clear" }));
    expect(clearCls).toContain(ch);
    expect(clearCls).toContain(cw);
    for (const row of screen.getAllByRole("menuitem")) {
      expect(classes(row)).toContain(rowHas);
      expect(classes(row)).not.toContain(rowLacks);
    }
  });
});
