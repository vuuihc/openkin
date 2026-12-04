// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError } from "../../api/client";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n";
import FileQuickOpen, { QUICK_OPEN_DEBOUNCE_MS, queryTooLong, splitFilePath } from "./FileQuickOpen";

const searchTaskSourceFiles = vi.fn();

vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return { ...actual, searchTaskSourceFiles: (...args: unknown[]) => searchTaskSourceFiles(...args) };
});

Element.prototype.scrollIntoView = vi.fn();

const answer = (files: string[], truncated = false) => Promise.resolve({ view: "source", files, truncated });
const renderFinder = (onOpenPath = vi.fn(), onClose = vi.fn()) => ({
  ...render(<FileQuickOpen taskId="task-1" open onClose={onClose} onOpenPath={onOpenPath} />),
  onOpenPath,
  onClose,
});
const input = () => screen.getByPlaceholderText(t("workspace.find.placeholder")) as HTMLInputElement;

describe("FileQuickOpen", () => {
  beforeEach(() => {
    setLocale("en");
    searchTaskSourceFiles.mockReset().mockImplementation(() => answer([]));
  });
  afterEach(() => setLocale(DEFAULT_LOCALE));

  it("coalesces debounced bursts and ignores empty or over-byte queries", async () => {
    renderFinder();
    await act(async () => { await new Promise((r) => setTimeout(r, QUICK_OPEN_DEBOUNCE_MS + 80)); });
    expect(searchTaskSourceFiles).not.toHaveBeenCalled();

    fireEvent.change(input(), { target: { value: "a" } });
    fireEvent.change(input(), { target: { value: "ap" } });
    await waitFor(() => expect(searchTaskSourceFiles).toHaveBeenCalledTimes(1));
    expect(searchTaskSourceFiles).toHaveBeenCalledWith("task-1", "ap");

    fireEvent.change(input(), { target: { value: "文".repeat(100) } });
    await act(async () => { await new Promise((r) => setTimeout(r, QUICK_OPEN_DEBOUNCE_MS + 80)); });
    expect(searchTaskSourceFiles).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText(t("workspace.find.tooLong")).length).toBeGreaterThan(0);
  });

  it("navigates with keyboard (even between paint and effect) and opens clicked rows", async () => {
    searchTaskSourceFiles.mockImplementation(() => answer(["src/a.ts", "docs/b.md"]));
    const { onOpenPath, onClose, unmount } = renderFinder();
    const obs = new MutationObserver(() => {
      if (!document.getElementById("kin-file-quick-open-list-0")) return;
      obs.disconnect();
      fireEvent.keyDown(input(), { key: "ArrowDown" });
    });
    obs.observe(document.querySelector("[data-file-quick-open]")!, { childList: true, subtree: true, characterData: true });
    fireEvent.change(input(), { target: { value: "b" } });
    await screen.findByText("b.md");
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    obs.disconnect();
    expect(input().getAttribute("aria-activedescendant")).toBe("kin-file-quick-open-list-1");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onOpenPath).toHaveBeenCalledWith("docs/b.md");
    expect(onClose).toHaveBeenCalled();
    unmount();

    const clickView = renderFinder();
    fireEvent.change(input(), { target: { value: "a" } });
    fireEvent.click(await screen.findByText("a.ts"));
    expect(clickView.onOpenPath).toHaveBeenCalledWith("src/a.ts");
  });

  it("respects topmost Escape layers/preventDefault and traps Tab focus", async () => {
    searchTaskSourceFiles.mockReset().mockRejectedValue(new ApiError(400, "not a git repository"));
    const { onClose } = renderFinder();

    const sheet = document.createElement("div");
    sheet.setAttribute("role", "dialog");
    sheet.tabIndex = -1;
    document.body.appendChild(sheet);
    sheet.focus();
    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    sheet.remove();

    const claimed = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    claimed.preventDefault();
    input().dispatchEvent(claimed);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.change(input(), { target: { value: "a" } });
    const retry = await screen.findByRole("button", { name: t("workspace.find.retry") });
    (document.activeElement as HTMLElement | null)?.blur?.();
    fireEvent.keyDown(document.body, { key: "Tab" });
    expect(document.activeElement).toBe(input());
    retry.focus();
    fireEvent.keyDown(retry, { key: "Tab" });
    expect(document.activeElement).toBe(input());
    fireEvent.keyDown(input(), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(retry);

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders empty, truncated, error retry status, and drops stale responses", async () => {
    searchTaskSourceFiles.mockImplementation(() => answer([]));
    const empty = renderFinder();
    fireEvent.change(input(), { target: { value: "zzz" } });
    await screen.findByText(t("workspace.find.noMatches"));
    empty.unmount();

    searchTaskSourceFiles.mockImplementation(() => answer(["src/a.ts"], true));
    const trunc = renderFinder();
    fireEvent.change(input(), { target: { value: "a" } });
    await screen.findByText(t("workspace.find.truncated"));
    expect(screen.getByText(t("workspace.find.resultCount", { count: 1 }))).toBeTruthy();
    trunc.unmount();

    searchTaskSourceFiles.mockReset().mockRejectedValue(new ApiError(400, "not a git repository"));
    const err = renderFinder();
    fireEvent.change(input(), { target: { value: "a" } });
    await waitFor(() => expect(screen.getAllByText("not a git repository").length).toBe(2), { timeout: 2000 });
    expect(screen.getAllByRole("status").some((el) => el.textContent?.includes("not a git repository"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: t("workspace.find.retry") }));
    await waitFor(() => expect(searchTaskSourceFiles).toHaveBeenCalledTimes(2), { timeout: 2000 });
    err.unmount();

    let res1: (v: { view: string; files: string[] }) => void = () => {};
    let res2: (v: { view: string; files: string[] }) => void = () => {};
    searchTaskSourceFiles.mockReset().mockImplementation((_id: string, q: string) =>
      new Promise((r) => (q === "a" ? (res1 = r) : (res2 = r))),
    );
    renderFinder();
    fireEvent.change(input(), { target: { value: "a" } });
    await waitFor(() => expect(searchTaskSourceFiles).toHaveBeenCalledTimes(1));
    fireEvent.change(input(), { target: { value: "ab" } });
    await waitFor(() => expect(searchTaskSourceFiles).toHaveBeenCalledTimes(2));
    await act(async () => res2({ view: "source", files: ["src/ab.ts"] }));
    await screen.findByText("ab.ts");
    await act(async () => res1({ view: "source", files: ["src/a.ts"] }));
    await waitFor(() => expect(screen.queryByText("a.ts")).toBeNull());
  });

  it("resets query on reopen and restores opener focus on close", async () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    searchTaskSourceFiles.mockImplementation(() => answer(["src/a.ts"]));
    const props = { taskId: "task-1", onClose: vi.fn(), onOpenPath: vi.fn() };
    const view = render(<FileQuickOpen {...props} open={false} />);
    view.rerender(<FileQuickOpen {...props} open />);
    await waitFor(() => expect(document.activeElement).toBe(input()));
    fireEvent.change(input(), { target: { value: "a" } });
    await screen.findByText("a.ts");

    view.rerender(<FileQuickOpen {...props} open={false} />);
    expect(document.activeElement).toBe(opener);
    view.rerender(<FileQuickOpen {...props} open />);
    expect(input().value).toBe("");
    expect(screen.queryByText("a.ts")).toBeNull();
    opener.remove();
  });

  it("enforces UTF-8 byte cap and splits paths", () => {
    expect(queryTooLong("a".repeat(200))).toBe(false);
    expect(queryTooLong("a".repeat(201))).toBe(true);
    expect(queryTooLong("文".repeat(67))).toBe(true);
    expect(splitFilePath("src/components/a.tsx")).toEqual({ dir: "src/components", name: "a.tsx" });
    expect(splitFilePath("a.ts")).toEqual({ dir: "", name: "a.ts" });
  });
});
