// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "../../i18n";
import PermissionModePicker from "./PermissionModePicker";

function setMedia(wide: boolean) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: wide ? 1280 : 390 });
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === "(min-width: 768px)" ? wide : false,
    media: q,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function setup(wide: boolean, value: "default" | "accept_edits" | "yolo" = "default") {
  setMedia(wide);
  const onChange = vi.fn();
  const utils = render(<PermissionModePicker value={value} compact onChange={onChange} />);
  return { onChange, chip: screen.getByRole("button", { name: /^Permission/ }), ...utils };
}

const row = (name: RegExp) => screen.getByRole("menuitemradio", { name });

beforeEach(() => {
  setLocale("en");
});

describe("PermissionModePicker", () => {
  it("opens anchored Mac menu with bounds/consequences/focus, picks once, and closes on Escape", async () => {
    const { chip, onChange } = setup(true);
    expect(chip.classList.contains("[&>span]:min-w-0")).toBe(true);
    expect(chip.classList.contains("[&>span>span]:min-w-0")).toBe(true);
    const inner = chip.querySelector<HTMLElement>("span.inline-flex.min-w-0.items-center")!;
    expect(inner.querySelector<HTMLElement>("span.truncate")!.nextElementSibling).toBe(inner.querySelector("svg"));

    await userEvent.click(chip);
    const menu = screen.getByRole("menu", { name: "Permissions" });
    const layer = menu.closest<HTMLElement>('[role="dialog"]')!;
    expect(layer.className).toContain("fixed");
    expect(layer.parentElement).toBe(document.body);
    expect(document.querySelector("[data-kin-sheet]")).toBeNull();
    const left = Number.parseFloat(layer.style.left);
    const width = Number.parseFloat(layer.style.width);
    expect(width).toBe(288);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + width).toBeLessThanOrEqual(1280 - 8);
    expect(Boolean(layer.style.top) !== Boolean(layer.style.bottom)).toBe(true);
    expect(row(/^Ask.*Ask before risky tools/)).toBeTruthy();
    expect(row(/^Auto-edit.*Auto-accept file edits/)).toBeTruthy();
    expect(row(/^YOLO.*trusted/i)).toBeTruthy();
    expect(document.activeElement?.getAttribute("aria-checked")).toBe("true");

    await userEvent.keyboard("{Escape}");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(chip);

    await userEvent.click(chip);
    await userEvent.click(row(/YOLO/));
    expect(onChange).toHaveBeenCalledWith("yolo");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(chip);
  });

  it("opens on current mode and navigates with arrows, Home/End, and typeahead", async () => {
    const yolo = setup(true, "yolo");
    await userEvent.click(yolo.chip);
    await waitFor(() => expect(document.activeElement).toBe(row(/^YOLO/)));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row(/^Ask/));
    yolo.unmount();

    const { onChange, chip } = setup(true);
    await userEvent.click(chip);
    expect(document.activeElement).toBe(row(/^Ask/));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row(/^Auto-edit/));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row(/^YOLO/));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row(/^Ask/));
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(row(/^YOLO/));
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(row(/^YOLO/));
    await userEvent.keyboard("{Home}");
    expect(document.activeElement).toBe(row(/^Ask/));
    await userEvent.keyboard("y");
    expect(document.activeElement).toBe(row(/^YOLO/));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("uses bottom sheet on phone, stays closed when locked, and closes when pane deactivates", async () => {
    const phone = setup(false);
    await userEvent.click(phone.chip);
    expect(phone.chip.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Permissions" })).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
    phone.unmount();

    setMedia(true);
    const onChange = vi.fn();
    const locked = render(<PermissionModePicker value="default" compact locked onChange={onChange} />);
    const lockedChip = screen.getByRole("button", { name: /^Permission/ });
    expect(lockedChip.hasAttribute("disabled")).toBe(true);
    await userEvent.click(lockedChip);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    locked.unmount();

    const { rerender } = render(<PermissionModePicker value="default" compact active onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: /^Permission/ }));
    expect(screen.getByRole("menu", { name: "Permissions" })).toBeTruthy();
    rerender(<PermissionModePicker value="default" compact active={false} onChange={onChange} />);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
