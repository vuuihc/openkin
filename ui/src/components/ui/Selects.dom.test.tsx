// @vitest-environment jsdom
import { StrictMode, useEffect, useRef, useState, type RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_LOCALE, setLocale } from "../../i18n";
import SearchSelect, { type SearchSelectOption } from "./SearchSelect";
import SheetSelect from "./SheetSelect";
import RadioGroup, { type RadioOption } from "./RadioGroup";

const stubMedia = (wide: boolean, coarse: boolean) => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 768px)" ? wide : query === "(pointer: coarse)" ? coarse : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
};
const setViewport = (width: number, height = 768) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
};

beforeEach(() => {
  setLocale("en");
  setViewport(1024);
});
afterEach(() => {
  setLocale(DEFAULT_LOCALE);
  vi.unstubAllGlobals();
});

describe("SearchSelect", () => {
  const OPTIONS: SearchSelectOption[] = [
    { id: "", label: "Default" },
    { id: "deepseek-v4-flash[1m]", label: "DeepSeek V4 Flash", detail: "volcengine-gw" },
    { id: "claude-opus-5-5", label: "Opus 5.5" },
  ];
  const desktopBtn = () => document.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
  const phoneBtn = () => document.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!;
  const setup = (value = "", onChange = vi.fn(), extra: Partial<Parameters<typeof SearchSelect>[0]> = {}) => {
    render(<SearchSelect label="Model" value={value} options={OPTIONS} onChange={onChange} searchable searchPlaceholder="Search models" emptyLabel="No matching models" {...extra} />);
    return { onChange };
  };

  it("filters by label/id/detail, renders option groups, and navigates/selects via keyboard", async () => {
    const { onChange } = setup("deepseek-v4-flash[1m]");
    await userEvent.click(desktopBtn());
    const list = screen.getByRole("listbox", { name: "Model" });
    expect(desktopBtn().getAttribute("aria-controls")).toBe(list.id);
    const search = screen.getByRole("combobox");

    await userEvent.type(search, "volcengine");
    expect(within(list).getAllByRole("option").map((r) => r.textContent)).toEqual(["DeepSeek V4 Flash · volcengine-gw"]);
    await userEvent.clear(search);
    await userEvent.type(search, "deepseek-v4");
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    await userEvent.clear(search);
    await userEvent.type(search, "none");
    expect(within(list).queryAllByRole("option")).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("No matching models");
    await userEvent.clear(search);

    await userEvent.keyboard("{ArrowDown}{ArrowDown}{End}{Home}{ArrowUp}");
    expect(document.activeElement).toBe(search);
    await userEvent.keyboard("{ArrowUp}{Home}{Enter}");
    expect(onChange).toHaveBeenCalledWith("");
    expect(document.activeElement).toBe(desktopBtn());

    cleanup();
    setup("", vi.fn(), {
      options: [
        { id: "a", label: "Alpha", group: "Provider A" },
        { id: "b", label: "Beta", group: "Provider A" },
        { id: "c", label: "Gamma", group: "Provider B" },
        { id: "d", label: "Delta" },
      ],
    });
    await userEvent.click(desktopBtn());
    const grp = (n: string) => within(screen.getByRole("listbox")).getByRole("option", { name: n }).closest('[role="group"]');
    expect(grp("Alpha")).toBe(grp("Beta"));
    expect(grp("Alpha")?.getAttribute("aria-label")).toBe("Provider A");
    expect(grp("Delta")?.getAttribute("aria-label")).toBeNull();
  });

  it("handles WebKit blur, Tab close, Esc close, Enter first match, non-searchable, describedBy, placement, phone sheet, and StrictMode", async () => {
    const { onChange } = setup("claude-opus-5-5");
    await userEvent.click(desktopBtn());
    fireEvent.focusOut(screen.getByRole("combobox"), { relatedTarget: null });
    await userEvent.click(screen.getByRole("option", { name: "Opus 5.5" }));
    expect(onChange).toHaveBeenCalledWith("claude-opus-5-5");

    await userEvent.click(desktopBtn());
    await userEvent.tab();
    expect(screen.queryByRole("listbox")).toBeNull();

    await userEvent.click(desktopBtn());
    await userEvent.type(screen.getByRole("combobox"), "opus");
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("claude-opus-5-5");

    for (const width of [390, 1280]) {
      setViewport(width);
      await userEvent.click(desktopBtn());
      const panel = screen.getByRole("dialog", { name: "Model" });
      expect(panel.parentElement).toBe(document.body);
      expect(panel.style.width).toBe("288px");
      const left = Number.parseFloat(panel.style.left);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(left + 288).toBeLessThanOrEqual(width - 8);
      await userEvent.keyboard("{Escape}");
      expect(document.activeElement).toBe(desktopBtn());
    }

    cleanup();
    setup("claude-opus-5-5", onChange, { searchable: false, describedBy: "model-effect" });
    expect(desktopBtn().getAttribute("aria-describedby")).toBe("model-effect");
    expect(phoneBtn().getAttribute("aria-describedby")).toBe("model-effect");
    await userEvent.click(desktopBtn());
    expect(screen.queryByRole("combobox")).toBeNull();
    await userEvent.keyboard("{Escape}");

    cleanup();
    setup("claude-opus-5-5", onChange);
    await userEvent.click(phoneBtn());
    const dlg = screen.getByRole("dialog", { name: "Model" });
    expect(dlg.querySelector('[role="listbox"]')).toBeNull();
    expect(within(dlg).getByRole("button", { name: "Opus 5.5" }).getAttribute("aria-current")).toBe("true");
    await userEvent.type(within(dlg).getByRole("searchbox"), "default");
    await userEvent.click(within(dlg).getByRole("button", { name: "Default" }));
    expect(onChange).toHaveBeenCalledWith("");

    cleanup();
    render(<StrictMode><SearchSelect label="Model" value="" options={OPTIONS} onChange={onChange} searchable searchPlaceholder="Search models" emptyLabel="No matching models" /></StrictMode>);
    await userEvent.click(desktopBtn());
    await userEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: "Opus 5.5" }));
    expect(onChange).toHaveBeenCalledWith("claude-opus-5-5");
  });
});

describe("SheetSelect", () => {
  const OPTIONS = [
    { id: "", label: "No role" },
    { id: "reviewer", label: "Reviewer" },
    { id: "writer", label: "Writer", destructive: true },
  ];

  it("renders anchored Menu on wide viewport, keyboard-cycles empty id, switches to sheet on phone, forwards buttonRef, and applies touch floor", async () => {
    const onChange = vi.fn();
    const captured: { ref: RefObject<HTMLButtonElement | null> | null } = { ref: null };
    function Harness() {
      const ref = useRef<HTMLButtonElement | null>(null);
      useEffect(() => { captured.ref = ref; }, []);
      return <SheetSelect label="Role" value="" options={OPTIONS} onChange={onChange} buttonRef={ref} />;
    }
    stubMedia(true, true);
    render(<Harness />);
    const chip = screen.getByRole("button", { name: /^Role/ });
    expect(captured.ref?.current).toBe(chip);
    expect(chip.className).toContain("min-h-11");
    expect(chip.className).toContain("min-w-11");

    await userEvent.click(chip);
    expect(screen.getByRole("dialog", { name: "Role" }).parentElement).toBe(document.body);
    const noRole = screen.getByRole("menuitemradio", { name: "No role" });
    expect(noRole.getAttribute("aria-checked")).toBe("true");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Reviewer" }));
    await userEvent.keyboard("{End}{ArrowDown}");
    expect(document.activeElement).toBe(noRole);
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Reviewer" }));
    expect(onChange).toHaveBeenCalledWith("reviewer");
    expect(document.activeElement).toBe(chip);

    await userEvent.click(chip);
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(chip);

    cleanup();
    stubMedia(false, true);
    const phoneSpy = vi.fn();
    render(<SheetSelect label="Role" value="" options={OPTIONS} display="目录：全部目录" onChange={phoneSpy} />);
    const pChip = screen.getByRole("button", { name: /^Role/ });
    expect((pChip.querySelector("svg")?.getAttribute("class") ?? "").split(/\s+/)).toContain("flex-none");
    await userEvent.click(pChip);
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reviewer" }));
    expect(phoneSpy).toHaveBeenCalledWith("reviewer");
    expect(document.activeElement).toBe(pChip);
  });
});

describe("RadioGroup", () => {
  const BASE: readonly RadioOption<string>[] = [
    { value: "week", label: "This week" },
    { value: "month", label: "30 days" },
    { value: "quarter", label: "90 days" },
  ];
  function Host({ initialValue = "week", options = BASE, onChange }: { initialValue?: string; options?: readonly RadioOption<string>[]; onChange?: (v: string) => void }) {
    const [value, setValue] = useState(initialValue);
    return <RadioGroup value={value} options={options} ariaLabel="Usage range" onChange={(v) => { setValue(v); onChange?.(v); }} />;
  }
  const radio = (name: string) => within(screen.getByRole("radiogroup", { name: "Usage range" })).getByRole("radio", { name }) as HTMLButtonElement;

  it("wraps arrows, Home/End, prevents nav default, skips disabled options, and falls back unknown/disabled values to first enabled", async () => {
    const user = userEvent.setup();
    render(<Host />);
    expect(screen.getByRole("radiogroup").className).toContain("flex min-h-11 items-stretch rounded-xl bg-kin-elevated p-1");
    expect(radio("This week").className).toContain("bg-kin-elevated font-semibold text-kin-text shadow-e1");
    expect(radio("30 days").className).toContain("text-kin-muted hover:text-kin-text");
    expect(radio("30 days").className).toContain("min-h-11");

    radio("This week").focus();
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(document.activeElement).toBe(radio("90 days")));
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(document.activeElement).toBe(radio("This week")));
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(document.activeElement).toBe(radio("30 days")));
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(document.activeElement).toBe(radio("This week")));

    let prevented: boolean | null = null;
    const obs = (e: KeyboardEvent) => { prevented = e.defaultPrevented; };
    document.addEventListener("keydown", obs);
    try {
      await user.keyboard("{ArrowRight}");
      expect(prevented).toBe(true);
      await user.keyboard("b");
      expect(prevented).toBe(false);
    } finally {
      document.removeEventListener("keydown", obs);
    }

    cleanup();
    const disSpy = vi.fn();
    render(
      <Host
        initialValue="month"
        options={[{ value: "week", label: "This week", disabled: true }, BASE[1]!, BASE[2]!, { value: "year", label: "365 days", disabled: true }]}
        onChange={disSpy}
      />,
    );
    expect(radio("This week").disabled).toBe(true);
    radio("30 days").focus();
    await user.keyboard("{End}");
    await waitFor(() => expect(document.activeElement).toBe(radio("90 days")));
    await user.keyboard("{Home}");
    await waitFor(() => expect(document.activeElement).toBe(radio("30 days")));
    await user.click(radio("This week"));
    expect(disSpy).not.toHaveBeenCalledWith("week");

    cleanup();
    render(<Host initialValue="60" />);
    expect(screen.getAllByRole("radio").map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    await user.click(radio("90 days"));
    await waitFor(() => expect(radio("90 days").getAttribute("aria-checked")).toBe("true"));
  });
});
