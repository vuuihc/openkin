// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "../../i18n";
import { useAppStore } from "../../store/appStore";
import CwdPicker from "./CwdPicker";

const api = vi.hoisted(() => ({
  recentCwds: vi.fn(),
  machineDirs: vi.fn(),
  machineRepoBranches: vi.fn(),
  prepareMachineRepo: vi.fn(),
}));
const desktop = vi.hoisted(() => ({ isDesktop: false, pickDirectory: vi.fn() }));

vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  ...api,
}));

vi.mock("../../lib/desktop", () => ({
  isKinDesktop: () => desktop.isDesktop,
  pickDirectory: desktop.pickDirectory,
}));

function setup(props: Partial<ComponentProps<typeof CwdPicker>> = {}, wide = false, coarse = false) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === "(min-width: 768px)" ? wide : q === "(pointer: coarse)" ? coarse : false,
    media: q,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  const onChange = vi.fn();
  const view = render(<CwdPicker cwd="/Users/me/proj" onChange={onChange} {...props} />);
  return { onChange, ...view };
}

const copyTag = () => screen.getByRole("button", { name: "Working directory: /Users/me/proj. Copy" });

beforeEach(() => {
  setLocale("en");
  api.recentCwds.mockReset().mockResolvedValue(["/Users/me/other"]);
  api.machineDirs.mockReset().mockResolvedValue({ path: "", roots: ["/Users/me"], parent: "", entries: [], truncated: false });
  desktop.isDesktop = false;
  desktop.pickDirectory.mockReset();
});

describe("CwdPicker", () => {
  it("opens browser from the cwd chip, hangs on Mac widths with Escape focus return, and labels empty state", async () => {
    const empty = setup({ cwd: "" });
    expect(document.querySelector("button[aria-label='Set working directory']")).toBeTruthy();
    empty.unmount();

    const narrow = setup({ device: "macbook" });
    const narrowChip = screen.getByRole("button", { name: "Working directory: /Users/me/proj" });
    expect(narrowChip.className).toContain("kin-btn");
    expect(narrowChip.className).not.toContain("kin-btn-primary");
    expect(narrowChip.querySelector("svg")).not.toBeNull();
    expect(narrowChip.textContent).toContain("proj");
    await userEvent.click(narrowChip);
    expect(await screen.findByRole("dialog", { name: "Where to work" })).toBeTruthy();
    narrow.unmount();

    setup({ device: "macbook" }, true);
    const chip = screen.getByRole("button", { name: "Working directory: /Users/me/proj" });
    expect(chip.getAttribute("aria-haspopup")).toBe("dialog");
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(chip);
    const panel = await screen.findByRole("dialog", { name: "Where to work" });
    expect(panel.tagName).toBe("DIV");
    expect(panel.className).toContain("fixed");
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Where to work" })).toBeNull());
    expect(document.activeElement).toBe(chip);
  });

  it("supports inline edit commit/Escape and native desktop folder dialog", async () => {
    const { onChange, rerender, unmount } = setup({ device: "macbook" });
    expect(screen.getByRole("button", { name: "Browse" }).className).toContain("kin-btn");
    expect(screen.getByRole("button", { name: "Edit" }).className).toContain("kin-btn");

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const input = screen.getByRole("combobox");
    await userEvent.clear(input);
    await userEvent.type(input, "/typed/path{Enter}");
    expect(onChange).toHaveBeenCalledWith("/typed/path");

    rerender(<CwdPicker cwd="/typed/path" onChange={onChange} device="macbook" />);
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    const again = screen.getByRole("combobox") as HTMLInputElement;
    expect(again.value).toBe("/typed/path");
    await userEvent.clear(again);
    await userEvent.type(again, "/discarded{Escape}");
    expect(onChange).not.toHaveBeenCalledWith("/discarded");
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("/typed/path");
    unmount();

    desktop.isDesktop = true;
    desktop.pickDirectory.mockResolvedValue("/picked/dir");
    const native = setup();
    await userEvent.click(screen.getByRole("button", { name: "Browse" }));
    await waitFor(() => expect(native.onChange).toHaveBeenCalledWith("/picked/dir"));
    expect(desktop.pickDirectory).toHaveBeenCalled();
  });

  it("copies full path on hover card and coarse tap, keeping pointer-appropriate floor", async () => {
    const pushToast = vi.fn();
    useAppStore.setState({ pushToast });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const fineNarrow = setup({ device: "macbook" });
    const tag = copyTag();
    expect(tag.className).toContain("min-h-11");
    expect(tag.className).toContain("sm:min-h-0");
    await userEvent.hover(tag);
    const copy = await screen.findByRole("button", { name: "Copy" });
    expect(copy.className).toContain("kin-btn");
    await userEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("/Users/me/proj");
    expect(pushToast).toHaveBeenCalledWith("Path copied", "info");
    fireEvent.keyDown(tag, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Copy" })).toBeNull());
    fineNarrow.unmount();

    const fineWide = setup({ device: "macbook" }, true, false);
    expect(copyTag().className).toContain("sm:min-h-0");
    fineWide.unmount();

    setup({ device: "macbook" }, true, true);
    const coarseTag = copyTag();
    expect(coarseTag.className).toContain("min-h-11");
    expect(coarseTag.className).not.toContain("sm:min-h-0");
    const href = window.location.href;
    await userEvent.click(coarseTag);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(window.location.href).toBe(href);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
