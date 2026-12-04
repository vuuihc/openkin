// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n";
import type { ExternalApp } from "../../lib/desktop";
import OpenInMenu from "./OpenInMenu";

const desktop = vi.hoisted(() => ({
  isKinDesktop: vi.fn(() => true),
  listExternalApps: vi.fn(),
  openInExternalApp: vi.fn(),
}));

vi.mock("../../lib/desktop", async () => {
  const actual = await vi.importActual<typeof import("../../lib/desktop")>("../../lib/desktop");
  return { ...actual, ...desktop };
});

const ROOT = "/tmp/ws";
const trigger = () => screen.getByRole("button", { name: t("workspace.openWith.button") });
const FINDER: ExternalApp = { id: "finder", label: "Finder", labelKey: "finder" };

beforeEach(() => {
  setLocale("en");
  desktop.isKinDesktop.mockReset().mockReturnValue(true);
  desktop.listExternalApps.mockReset().mockResolvedValue([]);
  desktop.openInExternalApp.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => setLocale(DEFAULT_LOCALE));

describe("OpenInMenu", () => {
  it("opens shared menu via keyboard, triggers app, restores trigger focus, and retries after error", async () => {
    desktop.listExternalApps.mockResolvedValue([FINDER]);
    desktop.openInExternalApp
      .mockResolvedValueOnce({ ok: false, error: "bridge-unavailable" })
      .mockResolvedValueOnce({ ok: true });

    render(<OpenInMenu root={ROOT} relativePath="src/a.ts" />);
    await userEvent.click(trigger());
    expect(screen.getByRole("menu", { name: t("workspace.openWith.button") })).toBeTruthy();
    const finder = await screen.findByRole("menuitem", { name: "Finder" });
    await waitFor(() => expect(document.activeElement).toBe(finder));
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(desktop.openInExternalApp).toHaveBeenCalledWith("/tmp/ws/src/a.ts", "finder");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(trigger());

    await userEvent.click(trigger());
    const errorItem = await screen.findByRole("menuitem", { name: "bridge-unavailable" });
    expect(errorItem.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(screen.getByRole("menuitem", { name: "Finder" }));
    await waitFor(() => expect(desktop.openInExternalApp).toHaveBeenCalledTimes(2));
  });

  it("shows disabled detecting state then disabled empty state and closes on Escape", async () => {
    let resolveApps: (apps: ExternalApp[]) => void = () => {};
    desktop.listExternalApps.mockImplementation(() => new Promise<ExternalApp[]>((r) => (resolveApps = r)));
    render(<OpenInMenu root={ROOT} relativePath="src/a.ts" />);

    await userEvent.click(trigger());
    const detecting = await screen.findByRole("menuitem", { name: t("workspace.openWith.detecting") });
    expect(detecting.getAttribute("aria-disabled")).toBe("true");

    await act(async () => resolveApps([]));
    const none = await screen.findByRole("menuitem", { name: t("workspace.openWith.none") });
    expect(none.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("menuitem", { name: t("workspace.openWith.detecting") })).toBeNull();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });
});
