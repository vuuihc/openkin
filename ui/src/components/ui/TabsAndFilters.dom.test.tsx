// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AstryxProvider } from "../../design/AstryxProvider";
import { DEFAULT_LOCALE, setLocale } from "../../i18n";
import SessionFilters, { normalizeScopeFilter, normalizeStatusFilter, type SessionScopeFilter, type SessionStatusFilter } from "./SessionFilters";
import Tabs, { type TabItem } from "./Tabs";

beforeEach(() => setLocale("en"));
afterEach(() => {
  setLocale(DEFAULT_LOCALE);
  vi.unstubAllGlobals();
});

describe("Tabs", () => {
  const BASE: TabItem[] = [{ id: "one", label: "One" }, { id: "two", label: "Two" }, { id: "three", label: "Three" }];
  const renderUI = (ui: ReactNode) => render(<AstryxProvider>{ui}</AstryxProvider>);
  const tab = (name: string) => screen.getByRole("tab", { name: new RegExp(name) });

  function Host({ initialValue = "one", initialItems = BASE, variant, onSelect, onClose, onMove }: {
    initialValue?: string; initialItems?: TabItem[]; variant?: "tabs" | "segmented";
    onSelect?: (id: string) => void; onClose?: (id: string) => void; onMove?: (id: string, delta: -1 | 1) => void;
  }) {
    const [items, setItems] = useState(initialItems);
    const [value, setValue] = useState(initialValue);
    return (
      <Tabs
        items={items}
        value={value}
        variant={variant}
        ariaLabel="Open sessions"
        onChange={(id) => { setValue(id); onSelect?.(id); }}
        onClose={onClose ? (id) => { onClose(id); setItems((c) => c.filter((i) => i.id !== id)); } : undefined}
        onMove={onMove ? (id, delta) => {
          onMove(id, delta);
          setItems((c) => {
            const idx = c.findIndex((i) => i.id === id);
            const moved = c[idx];
            if (idx < 0 || !moved) return c;
            const next = c.filter((i) => i.id !== id);
            next.splice((((idx + delta) % next.length) + next.length) % next.length, 0, moved);
            return next;
          });
        } : undefined}
      />
    );
  }

  it("enforces single tab stop, arrow/Home/End navigation, Delete close, Alt+Arrow reorder, marks, segmented, and disabled skip", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onMove = vi.fn();
    renderUI(
      <Host
        initialItems={BASE.map((i, idx) => ({
          ...i,
          closeable: true,
          mark: idx === 0 ? <span role="img" aria-label="waiting" /> : undefined,
        }))}
        onClose={onClose}
        onMove={onMove}
      />,
    );
    expect(tab("One")).toBe(tab("waiting"));
    const stops = screen.getByRole("tablist", { name: "Open sessions" }).querySelectorAll<HTMLElement>('[tabindex="0"]');
    expect(stops).toHaveLength(1);
    expect(stops[0]?.getAttribute("role")).toBe("tab");

    tab("One").focus();
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(document.activeElement).toBe(tab("Three")));
    await user.keyboard("{ArrowRight}{End}");
    await waitFor(() => expect(document.activeElement).toBe(tab("Three")));
    await user.keyboard("{Home}");
    await waitFor(() => expect(document.activeElement).toBe(tab("One")));

    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(onMove).toHaveBeenCalledWith("one", 1);
    await waitFor(() => expect(document.activeElement).toBe(tab("One")));

    tab("Two").focus();
    await user.keyboard("{Delete}");
    expect(onClose).toHaveBeenCalledWith("two");
    await waitFor(() => expect(screen.queryByRole("tab", { name: "Two" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(tab("One")));

    cleanup();
    const onSelect = vi.fn();
    renderUI(<Host variant="segmented" initialValue="one" initialItems={[BASE[0]!, { ...BASE[1]!, disabled: true }, BASE[2]!]} onSelect={onSelect} />);
    expect(tab("Two").getAttribute("aria-disabled")).toBe("true");
    tab("One").focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(document.activeElement).toBe(tab("Three")));
    onSelect.mockClear();
    fireEvent.click(tab("Two"));
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("SessionFilters", () => {
  const pointer = (kind: "fine" | "coarse") =>
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q === "(pointer: coarse)" ? kind === "coarse" : false, media: q, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
    }));
  const trigger = () => screen.getByRole("button", { expanded: false });
  const setup = (status: SessionStatusFilter = "", scope: SessionScopeFilter = "active") => {
    const onChange = vi.fn();
    render(<SessionFilters status={status} scope={scope} onChange={onChange} />);
    return { onChange };
  };

  it("renders closed summary, picks/toggles/clears filters, sets aria-controls & Escape focus, and normalizes filters", () => {
    pointer("fine");
    const s1 = setup();
    expect(trigger().textContent).toContain("Filter");
    expect(trigger().getAttribute("aria-controls")).toBeNull();
    fireEvent.click(trigger());
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    for (const label of ["All", "Running", "Awaiting approval", "Awaiting you", "Done", "Failed", "Canceled", "Active", "Archived"]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }

    cleanup();
    const s2 = setup("running", "archived");
    const btn = trigger();
    expect(btn.textContent).toContain("Running");
    expect(btn.textContent).toContain("Archived");
    expect(btn.textContent).toContain("Filters applied: 2");
    fireEvent.click(btn);
    expect(document.getElementById(btn.getAttribute("aria-controls")!)?.textContent).toContain("Status");
    fireEvent.click(screen.getByRole("button", { name: "Failed" }));
    expect(s2.onChange).toHaveBeenCalledWith({ status: "failed", scope: "archived" });
    fireEvent.click(screen.getByRole("button", { name: "Running" }));
    expect(s2.onChange).toHaveBeenCalledWith({ status: "", scope: "archived" });
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(s2.onChange).toHaveBeenCalledWith({ status: "", scope: "active" });

    fireEvent.keyDown(screen.getByRole("group", { name: "Status" }), { key: "Escape" });
    expect(document.activeElement).toBe(btn);
    expect(screen.queryByRole("button", { name: "Running" })).toBeNull();
    void s1;

    expect(["running", "waiting_approval", "waiting_input", "succeeded", "failed", "canceled"].map(normalizeStatusFilter)).toEqual([
      "running", "waiting_approval", "waiting_input", "succeeded", "failed", "canceled",
    ]);
    expect([null, "queued", ""].map(normalizeStatusFilter)).toEqual(["", "", ""]);
    expect(["archived", "active", null, "everything"].map(normalizeScopeFilter)).toEqual(["archived", "active", "active", "active"]);
  });

  it.each([
    ["coarse", "min-h-11", "min-h-9"],
    ["fine", "min-h-9", "min-h-11"],
  ] as const)("renders %s pointer target density", (kind, has, lacks) => {
    pointer(kind);
    setup("failed", "archived");
    const btn = trigger();
    expect(btn.className).toContain(has);
    expect(btn.className).not.toContain(lacks);
    fireEvent.click(btn);
    for (const name of ["All", "Running", "Active", "Archived", "Clear filters"]) {
      const chip = screen.getByRole("button", { name });
      expect(chip.className).toContain(has);
      expect(chip.className).not.toContain(lacks);
    }
  });
});
