// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_LOCALE, setLocale } from "../../i18n";
import type { Machine } from "../../lib/devices";
import PlacePicker, { type Place } from "./PlacePicker";

const SELF: Machine = { id: "desktop-self", label: "This Mac", isSelf: true, online: true, roots: [], agents: [] };
const STUDIO: Machine = { id: "device-studio", label: "Studio", isSelf: false, online: true, roots: ["/srv/gamma", "/srv/delta"], agents: [] };
const NAS: Machine = { id: "device-nas", label: "NAS", isSelf: false, online: false, roots: ["/volume/work"], agents: [] };

const setWideScreen = (wide: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: wide && q.includes("min-width: 768px"), media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }));

function Harness(props: { initial?: Place; machines?: Machine[]; loading?: boolean; failed?: boolean; onRefresh?: () => void; onChange?: (place: Place) => void }) {
  const [place, setPlace] = useState<Place>(props.initial ?? { machineId: "", cwd: "/work/alpha" });
  return (
    <PlacePicker
      machines={props.machines ?? [SELF, STUDIO, NAS]}
      value={place}
      dirs={["/work/alpha", "/work/beta"]}
      loading={props.loading}
      failed={props.failed}
      onRefresh={props.onRefresh}
      onChange={(next) => { props.onChange?.(next); setPlace(next); }}
    />
  );
}

const trigger = () => screen.getByRole("button", { name: /^Device & project/ });
const open = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(trigger());
  return screen.findByRole("dialog", { name: "Device & project" });
};

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  setWideScreen(true);
});
afterEach(() => {
  setLocale(DEFAULT_LOCALE);
  vi.unstubAllGlobals();
});

describe("PlacePicker", () => {
  it("groups online/offline machines, filters options, accepts typed/Enter directory, navigates arrows, and returns focus", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const row = trigger();
    expect(row.getAttribute("aria-label")).toBe("Device & project: This machine · alpha");
    expect(row.className).toContain("kin-btn-secondary");

    let panel = await open(user);
    expect(row.parentElement!.contains(panel)).toBe(false);
    expect(panel.parentElement).toBe(document.body);
    expect(panel.className).toContain("rounded-2xl");
    expect(within(panel).getByRole("group", { name: "This machine · online" })).toBeTruthy();
    expect(within(panel).getByRole("group", { name: "Studio · online" })).toBeTruthy();
    expect(within(panel).getByRole("group", { name: "NAS · offline" })).toBeTruthy();
    expect(within(panel).getByRole("option", { name: /alpha/ }).getAttribute("aria-selected")).toBe("true");

    const search = () => within(panel).getByRole("searchbox", { name: "Search machines or projects…" });
    await waitFor(() => expect(document.activeElement).toBe(search()));
    await user.keyboard("{Enter}");
    expect(onChange).not.toHaveBeenCalled();

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(within(panel).getAllByRole("option")[1]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Device & project" })).toBeNull();
    expect(document.activeElement).toBe(row);

    panel = await open(user);
    await user.type(search(), "beta");
    expect(within(panel).queryByRole("option", { name: /alpha/ })).toBeNull();
    expect(within(panel).getByRole("option", { name: /beta/ })).toBeTruthy();
    await user.clear(search());
    await user.type(search(), "zzz");
    expect(within(panel).getByText("Nothing matches that.")).toBeTruthy();
    await user.clear(search());
    await user.type(search(), "/work/new{Enter}");
    expect(onChange).toHaveBeenLastCalledWith({ machineId: "", cwd: "/work/new" });

    panel = await open(user);
    await user.click(within(panel).getByRole("option", { name: /gamma/ }));
    expect(onChange).toHaveBeenLastCalledWith({ machineId: "device-studio", cwd: "/srv/gamma" });
    await waitFor(() => expect(trigger().getAttribute("aria-label")).toBe("Device & project: Studio · gamma"));

    panel = await open(user);
    await user.click(within(panel).getByRole("option", { name: /volume\/work/ }));
    expect(onChange).toHaveBeenLastCalledWith({ machineId: "device-nas", cwd: "/volume/work" });

    panel = await open(user);
    fireEvent.keyDown(row, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it("handles loading, failed refresh CTA, and phone Sheet rendering without key legend", async () => {
    render(<Harness machines={[]} loading />);
    expect((trigger() as HTMLButtonElement).disabled).toBe(true);
    expect(trigger().textContent).toContain("Finding machines…");

    cleanup();
    const onRefresh = vi.fn();
    render(<Harness machines={[SELF]} failed onRefresh={onRefresh} />);
    expect(screen.getByText(/machine list could not be read/i)).toBeTruthy();
    const refresh = screen.getByRole("button", { name: "Check again" });
    expect(refresh.className).toContain("text-kin-blue-ink");
    expect(refresh.className).not.toContain("kin-btn-primary");
    await userEvent.click(refresh);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    cleanup();
    setWideScreen(false);
    const user = userEvent.setup();
    render(<Harness />);
    const panel = await open(user);
    expect(panel.parentElement?.hasAttribute("data-kin-sheet")).toBe(true);
    expect(panel.parentElement).not.toBe(document.body);
    await waitFor(() => expect(document.activeElement).toBe(within(panel).getByRole("searchbox", { name: "Search machines or projects…" })));
    expect(within(panel).queryByText(/Esc close/)).toBeNull();
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Device & project" })).toBeNull();
  });
});
