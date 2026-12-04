// @vitest-environment jsdom
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "../../i18n";
import SessionToolbar, {
  SessionSelectionBar,
  type SessionSelectionBarProps,
  type SessionToolbarProps,
} from "./SessionToolbar";

const toolbarProps = (overrides: Partial<SessionToolbarProps> = {}): SessionToolbarProps => ({
  query: "",
  pendingQuery: false,
  searchRef: createRef<HTMLInputElement>(),
  onQueryChange: vi.fn(),
  onSearchKeyDown: vi.fn(),
  status: "",
  scope: "active",
  sortMode: "active",
  onFilterChange: vi.fn(),
  onSortChange: vi.fn(),
  ...overrides,
});

const selectionProps = (overrides: Partial<SessionSelectionBarProps> = {}): SessionSelectionBarProps => ({
  selectedCount: 0,
  selectableCount: 0,
  selectionBusy: false,
  deletingSelection: false,
  scope: "active",
  allPinned: false,
  onSelectAll: vi.fn(),
  onPin: vi.fn(),
  onArchiveOrRestore: vi.fn(),
  onDelete: vi.fn(),
  onExit: vi.fn(),
  ...overrides,
});

const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

function pointer(kind: "fine" | "coarse") {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(pointer: coarse)" ? kind === "coarse" : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

beforeEach(() => {
  setLocale("en");
  pointer("fine");
  localStorage.clear();
  sessionStorage.clear();
});

describe("SessionToolbar", () => {
  it("renders search, filters, and omits search on phone when search=false", () => {
    const { rerender } = render(<SessionToolbar {...toolbarProps({ query: "build" })} />);
    expect((screen.getByRole("searchbox", { name: /Search chats/ }) as HTMLInputElement).value).toBe("build");
    expect(button(/Filter/)).toBeTruthy();

    rerender(<SessionToolbar {...toolbarProps({ search: false })} />);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(button(/Filter/)).toBeTruthy();
  });

  it("keys search and routine clear sizing to pointer type", () => {
    pointer("coarse");
    const { unmount } = render(<SessionToolbar {...toolbarProps({ routineFilter: true, onClearRoutine: vi.fn() })} />);
    expect(screen.getByRole("searchbox", { name: /Search chats/ }).className).toContain("h-11");
    expect(button("Clear routine filter").className).toContain("h-11");
    expect(button("Clear routine filter").className).toContain("w-11");
    unmount();

    pointer("fine");
    render(<SessionToolbar {...toolbarProps({ routineFilter: true, onClearRoutine: vi.fn() })} />);
    const search = screen.getByRole("searchbox", { name: /Search chats/ });
    expect(search.className).toContain("h-8");
    expect(search.className).not.toContain("h-11");
    expect(button("Clear routine filter").className).toContain("h-9");
    expect(button("Clear routine filter").className).toContain("w-9");
  });
});

describe("SessionSelectionBar", () => {
  it("uses shared non-primary 44px Buttons, runs handlers, and disables actions at 0 or busy", async () => {
    const props = selectionProps({ selectedCount: 2, selectableCount: 5 });
    const { rerender } = render(<SessionSelectionBar {...props} />);
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Select all" })).toBeTruthy();

    for (const name of ["Pin", "Archive", "Delete", "Cancel"]) {
      const btn = button(name);
      expect(btn.className).toContain("kin-btn");
      expect(btn.className).toContain("min-h-11");
      expect(btn.className).not.toContain("kin-btn-primary");
      await userEvent.click(btn);
    }
    expect(props.onPin).toHaveBeenCalledTimes(1);
    expect(props.onArchiveOrRestore).toHaveBeenCalledTimes(1);
    expect(props.onDelete).toHaveBeenCalledTimes(1);
    expect(props.onExit).toHaveBeenCalledTimes(1);

    for (const disabledProps of [{ selectedCount: 0 }, { selectionBusy: true }]) {
      rerender(<SessionSelectionBar {...props} {...disabledProps} />);
      for (const name of ["Pin", "Archive", "Delete"]) expect(button(name).disabled).toBe(true);
      expect(button("Cancel").disabled).toBe(false);
    }

    rerender(<SessionSelectionBar {...props} deletingSelection selectionBusy />);
    const deleting = button("Deleting…");
    expect(deleting.className).toContain("kin-btn");
    expect(deleting.getAttribute("aria-busy")).toBe("true");
    expect(deleting.disabled).toBe(true);
  });

  it("toggles Unpin label and shows Restore in archived scope", async () => {
    const props = selectionProps({ selectedCount: 2, selectableCount: 2, allPinned: true });
    const { rerender } = render(<SessionSelectionBar {...props} />);
    expect(button("Unpin")).toBeTruthy();

    rerender(<SessionSelectionBar {...props} allPinned={false} />);
    expect(button("Pin")).toBeTruthy();

    rerender(<SessionSelectionBar {...props} scope="archived" />);
    expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
    await userEvent.click(button("Restore"));
    expect(props.onArchiveOrRestore).toHaveBeenCalledTimes(1);
  });
});
