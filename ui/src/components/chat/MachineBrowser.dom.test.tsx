// @vitest-environment jsdom
import { useRef, useState, type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError } from "../../api/client";
import { setLocale } from "../../i18n";
import MachineBrowser from "./MachineBrowser";

const api = vi.hoisted(() => ({
  machineDirs: vi.fn(),
  machineRepoBranches: vi.fn(),
  prepareMachineRepo: vi.fn(),
}));

vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  ...api,
}));

type Listing = { path: string; roots: string[]; parent: string; entries: string[]; truncated: boolean };
const listing = (path: string): Listing =>
  path === ""
    ? { path: "", roots: ["/work", "/other"], parent: "", entries: [], truncated: false }
    : { path, roots: ["/work", "/other"], parent: "/", entries: ["alpha"], truncated: false };

function setup(wide: boolean, props: Partial<ComponentProps<typeof MachineBrowser>> = {}) {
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
  const onPick = vi.fn();
  const onClose = vi.fn();
  function Host() {
    const [open, setOpen] = useState(false);
    const anchorRef = useRef<HTMLButtonElement>(null);
    return (
      <>
        <button ref={anchorRef} type="button" onClick={() => setOpen(true)}>
          Open browser
        </button>
        <MachineBrowser
          open={open}
          anchorRef={anchorRef}
          onPick={onPick}
          onClose={() => {
            onClose();
            setOpen(false);
          }}
          {...props}
        />
      </>
    );
  }
  return { onPick, onClose, ...render(<Host />) };
}

const openBrowser = () => userEvent.click(screen.getByRole("button", { name: "Open browser" }));

beforeEach(() => {
  setLocale("en");
  api.machineDirs.mockReset().mockImplementation((_d: string | undefined, path: string) => Promise.resolve(listing(path)));
  api.machineRepoBranches.mockReset();
  api.prepareMachineRepo.mockReset();
});

describe("MachineBrowser", () => {
  it("opens anchored on Mac widths, sheet on phone, handles Escape once, and focuses opener", async () => {
    const wide = setup(true, { initialPath: "/start" });
    const opener = screen.getByRole("button", { name: "Open browser" });
    await userEvent.click(opener);
    const panel = screen.getByRole("dialog", { name: "Where to work" });
    expect(panel.tagName).toBe("DIV");
    expect(document.querySelector("dialog")).toBeNull();
    expect(panel.className).toContain("fixed");
    expect(panel.style.width).toBe("420px");
    await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true));
    expect(await within(panel).findByText("alpha")).toBeTruthy();

    wide.onClose.mockClear();
    await userEvent.keyboard("{Escape}");
    expect(wide.onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(opener));

    await userEvent.click(opener);
    await userEvent.click(document.body);
    expect(wide.onClose).toHaveBeenCalledTimes(2);
    wide.unmount();

    setup(false, { initialPath: "/start" });
    await openBrowser();
    const modal = screen.getByRole("dialog", { name: "Where to work" });
    expect(within(modal).getByRole("button", { name: "Folder" })).toBeTruthy();
    expect(within(modal).getByRole("button", { name: "Repository" })).toBeTruthy();
    expect(await within(modal).findByText("alpha")).toBeTruthy();
  });

  it("keeps Use this folder disabled while loading or errored, and enables once resolved", async () => {
    let resolve!: (v: Listing) => void;
    const pending = new Promise<Listing>((r) => { resolve = r; });
    api.machineDirs.mockImplementation((_d: string | undefined, p: string) =>
      p === "" ? Promise.resolve(listing("")) : pending,
    );
    const first = setup(true, { initialPath: "/start" });
    await openBrowser();
    const use = screen.getByRole("button", { name: "Use this folder" }) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    resolve({ ...listing("/walked"), entries: ["alpha"] });
    await waitFor(() => expect(use.disabled).toBe(false));
    await userEvent.click(use);
    expect(first.onPick).toHaveBeenCalledWith("/walked");
    first.unmount();

    api.machineDirs.mockImplementation((_d: string | undefined, p: string) =>
      p === "" ? Promise.resolve(listing("")) : Promise.reject(new ApiError(404, "no such directory")),
    );
    setup(true, { initialPath: "/start" });
    await openBrowser();
    const failed = screen.getByRole("button", { name: "Use this folder" }) as HTMLButtonElement;
    await waitFor(() => expect(failed.disabled).toBe(true));
    expect(screen.getByText("Could not read that folder")).toBeTruthy();
  });

  it("fetches repository branches, prepares repo, renders facade rows, and notes empty/truncated dirs", async () => {
    api.machineRepoBranches.mockResolvedValue({
      clone_url: "https://example.com/owner/repo.git",
      default_branch: "main",
      branches: ["main", "dev"],
      truncated: false,
    });
    api.prepareMachineRepo.mockResolvedValue({ path: "/work/repo" });

    const repoView = setup(true, { initialPath: "/work" });
    await openBrowser();
    for (const name of ["Folder", "Repository"]) expect(screen.getByRole("button", { name }).className).toContain("kin-btn");
    const row = await screen.findByRole("button", { name: "alpha" });
    expect(row.className).toContain("kin-btn");
    expect(row.className).toContain("min-h-11");
    expect(row.className).toContain("sm:min-h-0");
    expect(screen.getByRole("button", { name: "/work, This machine works in" }).className).toContain("bg-kin-blue/15");
    expect(screen.getByRole("button", { name: ".., Up one level" }).textContent).toContain("Up one level");

    await userEvent.click(screen.getByRole("button", { name: "Repository" }));
    await userEvent.type(screen.getByPlaceholderText("owner/repo"), "owner/repo");
    await userEvent.click(screen.getByRole("button", { name: "Find branches" }));
    expect(api.machineRepoBranches).toHaveBeenCalledWith(undefined, "owner/repo");
    await waitFor(() => expect(screen.getAllByText("main · default").length).toBeGreaterThan(0));
    await userEvent.click(screen.getByRole("button", { name: "Fetch onto this machine" }));
    await waitFor(() => expect(repoView.onPick).toHaveBeenCalledWith("/work/repo"));
    repoView.unmount();

    api.machineDirs.mockImplementation((_d: string | undefined, p: string) =>
      Promise.resolve({ path: p, roots: [], parent: "", entries: [], truncated: p !== "" }),
    );
    setup(true, { initialPath: "/empty" });
    await openBrowser();
    expect(await screen.findByText("No folders inside")).toBeTruthy();
    expect(screen.getByText("Showing the first 0")).toBeTruthy();
  });
});
