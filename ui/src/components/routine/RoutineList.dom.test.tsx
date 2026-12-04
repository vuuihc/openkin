// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Routine } from "../../api/client";
import { t } from "../../i18n";
import RoutineList, { type RoutineListProps } from "./RoutineList";

const routine = (id: string, title: string, overrides: Partial<Routine> = {}): Routine => ({
  id, cwd: "/tmp/kin", agent: "codex", model: "", permission_mode: "default", prompt: "check things",
  interval_secs: 86400, enabled: true, next_due_at: Date.now() + 60_000, consec_failures: 0, created_at: Date.now(),
  title, missed_run_policy: "skip", lane: "default", recurrence: "", ...overrides,
});
const morning = routine("routine-1", "Morning review");
const evening = routine("routine-2", "Evening review");

function setup(props: Partial<RoutineListProps> = {}) {
  const handlers = {
    onQueryChange: vi.fn(), onSelect: vi.fn(), onCreate: vi.fn(), onRunNow: vi.fn(), onEdit: vi.fn(),
    onToggle: vi.fn(), onDelete: vi.fn(), onLoadMore: vi.fn(), onStatusChange: vi.fn(), onCwdChange: vi.fn(), onClearFilters: vi.fn(),
  };
  const utils = render(
    <RoutineList
      routines={[morning, evening]}
      query="" status="" cwd="" directories={[]} selectedId={null} busy={{}} creating={false} machineOffline={false}
      hasMore={false} loadingMore={false} renderRowExtra={() => null} tr={t} {...handlers} {...props}
    />,
  );
  return { ...utils, ...handlers };
}

const trigger = (label: string) => screen.getByRole("button", { name: new RegExp(`^${label}`) });
const rowButton = (title: string) => screen.getByText(title).closest("button") as HTMLButtonElement;

describe("RoutineList", () => {
  it("handles row selection, row actions, row extra, search input, loadMore, and facade button styles", () => {
    const s = setup({
      routines: [morning, evening],
      selectedId: morning.id,
      query: "morn",
      hasMore: true,
      renderRowExtra: (r) => (r.id === morning.id ? <p>history for {r.title}</p> : null),
    });
    expect(rowButton("Morning review").getAttribute("aria-pressed")).toBe("true");
    expect(rowButton("Evening review").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(rowButton("Evening review"));
    expect(s.onSelect).toHaveBeenCalledWith(evening);

    expect(within(rowButton("Morning review").closest("li")!).getByText("history for Morning review")).toBeTruthy();
    expect(within(rowButton("Evening review").closest("li")!).queryByText(/history for/)).toBeNull();

    const search = screen.getByLabelText(t("routines.searchPlaceholder")) as HTMLInputElement;
    expect(search.value).toBe("morn");
    fireEvent.change(search, { target: { value: "evening" } });
    expect(s.onQueryChange).toHaveBeenCalledWith("evening");

    const openBtns = screen.getAllByRole("button", { name: t("routines.runNow") });
    fireEvent.click(openBtns[0]!);
    expect(s.onRunNow).toHaveBeenCalledWith(morning);
    fireEvent.click(screen.getByRole("button", { name: t("routines.editRoutine", { title: morning.title }) }));
    expect(s.onEdit).toHaveBeenCalledWith(morning);
    fireEvent.click(screen.getAllByRole("button", { name: t("routines.pause") })[0]!);
    expect(s.onToggle).toHaveBeenCalledWith(morning);
    const delBtns = screen.getAllByRole("button", { name: t("routines.delete") });
    fireEvent.click(delBtns[0]!);
    expect(s.onDelete).toHaveBeenCalledWith(morning);
    expect(delBtns[0]!.classList.contains("kin-btn")).toBe(true);
    expect(delBtns[0]!.classList.contains("text-kin-red-ink")).toBe(true);
    expect(delBtns[0]!.classList.contains("kin-btn-primary")).toBe(false);
    expect(openBtns[0]!.classList.contains("kin-btn-secondary")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: t("routines.loadMore") }));
    expect(s.onLoadMore).toHaveBeenCalledTimes(1);
    s.unmount();

    const noMore = setup({ hasMore: false });
    expect(screen.queryByRole("button", { name: t("routines.loadMore") })).toBeNull();
    noMore.unmount();
  });

  it.each([
    ["idle", {}, false, false],
    ["busy", { busy: { [morning.id]: true } }, true, false],
    ["creating", { creating: true }, true, false],
    ["offline", { machineOffline: true }, true, false],
    ["loadingMore", { loadingMore: true }, false, true],
  ] as const)("disables row/loadMore controls accurately when %s", (_name, extra, rowDis, moreDis) => {
    setup({ routines: [morning], hasMore: true, ...extra });
    const select = screen.getByRole("button", { name: t("routines.openRoutine", { title: morning.title }) }) as HTMLButtonElement;
    expect(select.disabled).toBe(false);
    for (const label of [t("routines.runNow"), t("routines.editRoutine", { title: morning.title }), t("routines.pause"), t("routines.delete")]) {
      expect((screen.getByRole("button", { name: label }) as HTMLButtonElement).disabled).toBe(rowDis);
    }
    expect((screen.getByRole("button", { name: (extra as { loadingMore?: boolean }).loadingMore ? t("tree.loadingMore") : t("routines.loadMore") }) as HTMLButtonElement).disabled).toBe(moreDis);
  });

  it("handles status/directory filters, fallback missing directory label, and empty states (filtered vs plain/offline)", async () => {
    const bare = setup();
    expect(trigger(t("routines.filterStatus")).textContent).toBe(t("routines.filterAll"));
    expect(trigger(t("routines.filterDirectory")).textContent).toBe(t("routines.filterAllDirs"));
    expect(screen.queryByRole("button", { name: t("routines.filterClear") })).toBeNull();
    bare.unmount();

    const f = setup({ cwd: "/work/alpha", directories: [{ id: "/work/alpha", label: "alpha" }, { id: "/work/beta", label: "beta" }] });
    expect(trigger(t("routines.filterDirectory")).textContent).toBe("alpha");
    await userEvent.click(trigger(t("routines.filterStatus")));
    await userEvent.click(screen.getByRole("menuitemradio", { name: t("routines.paused") }));
    expect(f.onStatusChange).toHaveBeenCalledWith("paused");
    await userEvent.click(trigger(t("routines.filterDirectory")));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "beta" }));
    expect(f.onCwdChange).toHaveBeenCalledWith("/work/beta");
    f.unmount();

    const filteredEmpty = setup({ routines: [], status: "failed", cwd: "/gone/missing" });
    expect(trigger(t("routines.filterDirectory")).textContent).toBe("missing");
    expect(screen.getByText(t("routines.filterEmpty"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("routines.createEntry") })).toBeNull();
    await userEvent.click(screen.getAllByRole("button", { name: t("routines.filterClear") })[0]!);
    expect(filteredEmpty.onClearFilters).toHaveBeenCalledTimes(1);
    filteredEmpty.unmount();

    const plainEmpty = setup({ routines: [] });
    const create = screen.getByRole("button", { name: t("routines.createEntry") });
    expect(create.className).toContain("kin-btn-primary");
    fireEvent.click(create);
    expect(plainEmpty.onCreate).toHaveBeenCalledTimes(1);
    plainEmpty.unmount();

    setup({ routines: [], machineOffline: true });
    expect((screen.getByRole("button", { name: t("routines.createEntry") }) as HTMLButtonElement).disabled).toBe(true);
  });
});
