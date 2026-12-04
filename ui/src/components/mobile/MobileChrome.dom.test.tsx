// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { setLocale, t } from "../../i18n";
import { MobileHeaderButton } from "./MobileHeader";
import SessionRowActions, { SESSION_ROW_ACTION_CHIP_WIDTH, SESSION_ROW_ACTIONS_WIDTH, SESSION_ROW_RESTORE_ACTIONS_WIDTH, sessionRowActionsWidth } from "./SessionRowActions";
import SessionsHeader from "./SessionsHeader";
import SessionsSearch from "./SessionsSearch";

function LocationProbe() {
  return <output data-testid="location">{useLocation().search}</output>;
}

beforeEach(() => setLocale("en"));

describe("SessionRowActions", () => {
  it("renders active, pinned, and archived actions using kin-btn chips with exact slice widths", () => {
    const onPin = vi.fn();
    const onArchive = vi.fn();
    const onRestore = vi.fn();
    const onDelete = vi.fn();
    const { container, rerender } = render(<SessionRowActions onPin={onPin} onArchive={onArchive} onDelete={onDelete} />);
    for (const btn of container.querySelectorAll("button")) {
      expect(btn.className).toContain("kin-btn");
      expect(btn.style.width).toBe(`${SESSION_ROW_ACTION_CHIP_WIDTH}px`);
    }
    const del = screen.getByRole("button", { name: t("sessions.delete") });
    expect(del.className).toContain("text-kin-red-ink");
    fireEvent.click(screen.getByRole("button", { name: t("sessions.pin") }));
    fireEvent.click(screen.getByRole("button", { name: t("sessions.archive") }));
    fireEvent.click(del);
    expect(onPin).toHaveBeenCalledTimes(1);
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);

    rerender(<SessionRowActions pinned onPin={onPin} onArchive={onArchive} onDelete={onDelete} />);
    expect(screen.queryByRole("button", { name: t("sessions.pin") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("sessions.unpin") }));
    expect(onPin).toHaveBeenCalledTimes(2);

    rerender(<SessionRowActions mode="archived" onPin={onPin} onArchive={onArchive} onRestore={onRestore} onDelete={onDelete} />);
    expect(container.querySelectorAll("button")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: t("sessions.pin") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("sessions.restore") }));
    expect(onRestore).toHaveBeenCalledTimes(1);

    expect(SESSION_ROW_ACTIONS_WIDTH).toBe(3 * SESSION_ROW_ACTION_CHIP_WIDTH);
    expect(SESSION_ROW_RESTORE_ACTIONS_WIDTH).toBe(2 * SESSION_ROW_ACTION_CHIP_WIDTH);
    expect(sessionRowActionsWidth("active")).toBe(SESSION_ROW_ACTIONS_WIDTH);
    expect(sessionRowActionsWidth("archived")).toBe(SESSION_ROW_RESTORE_ACTIONS_WIDTH);
  });
});

describe("SessionsHeader & SessionsSearch", () => {
  it("expands magnifier on demand, preserves sibling URL params, clears before closing on Escape, and sizes Clear for touch", async () => {
    render(<MemoryRouter initialEntries={["/sessions?q=draft&find=seed"]}><SessionsSearch /><LocationProbe /></MemoryRouter>);
    await userEvent.type(screen.getByRole("searchbox"), "alpha");
    await waitFor(() => expect(screen.getByTestId("location").textContent).toContain("search=alpha"));
    expect(screen.getByTestId("location").textContent).toContain("q=draft");
    expect(screen.getByTestId("location").textContent).toContain("find=seed");
    const clear = screen.getByRole("button", { name: "Clear" });
    expect(clear.className).toContain("kin-btn");
    expect(clear.className).toContain("h-11 w-11");
    expect(clear.className).toContain("md:h-7 md:w-7");
    expect(clear.hasAttribute("data-touch-mini")).toBe(false);
    await userEvent.click(clear);
    await waitFor(() => expect(screen.getByTestId("location").textContent).not.toContain("search="));
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));

    cleanup();
    render(<MemoryRouter initialEntries={["/sessions"]}><SessionsHeader /><LocationProbe /></MemoryRouter>);
    const magnifier = () => screen.getByRole("button", { name: "Search chats" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(magnifier().className).toContain("h-11");
    expect(magnifier().getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(magnifier());
    const box = screen.getByRole("searchbox");
    expect(document.getElementById(magnifier().getAttribute("aria-controls") ?? "")?.contains(box)).toBe(true);
    expect(document.activeElement).toBe(box);

    cleanup();
    render(<MemoryRouter initialEntries={["/sessions?search=week"]}><SessionsHeader /><LocationProbe /></MemoryRouter>);
    await userEvent.click(screen.getByRole("searchbox"));
    await userEvent.keyboard("{Escape}");
    expect(screen.getByTestId("location").textContent).not.toContain("search=");
    expect(screen.getByRole("searchbox")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(document.activeElement).toBe(magnifier());
  });
});

describe("MobileHeaderButton", () => {
  it.each([
    [undefined, null],
    ["waiting", "bg-kin-orange"],
    ["unread", "bg-kin-green"],
  ] as const)("renders dot=%s without altering button accessible name", (dot, cls) => {
    render(<MobileHeaderButton label="Sessions" dot={dot}><span /></MobileHeaderButton>);
    const el = screen.getByRole("button", { name: "Sessions" }).querySelector('[aria-hidden="true"]');
    if (cls === null) expect(el).toBeNull();
    else expect(el?.className).toContain(cls);
  });
});
