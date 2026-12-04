// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n";
import type { ChangedFile } from "../../lib/changedFiles";
import ChangedFilesBar from "./ChangedFilesBar";
import ChangedFilesList from "./ChangedFilesList";

Element.prototype.scrollIntoView = vi.fn();

const changed = (path: string, seq: number, additions = 3, deletions = 1): ChangedFile => ({
  path,
  action: "write",
  tool: "claude-code",
  seq,
  additions,
  deletions,
});
const twoFiles = [changed("src/a.ts", 1), changed("src/b.ts", 2)];
const threeFiles = [...twoFiles, changed("src/c.ts", 3)];
const reviewRe = (count = 2) => new RegExp(t("workspace.changed.reviewTitle", { count }));
const listRows = () => Array.from(document.querySelectorAll<HTMLButtonElement>("[data-workspace-row]"));
const focusRow = (row: HTMLElement) => act(async () => { row.focus(); });

beforeEach(() => setLocale("en"));
afterEach(() => setLocale(DEFAULT_LOCALE));

describe("ChangedFilesBar", () => {
  it.each(["bar", "card"] as const)("%s variant uses shared summary Button, opens panel, and dismisses card", async (variant) => {
    const user = userEvent.setup();
    const onOpenPath = vi.fn();
    const onOpenPanel = vi.fn();
    render(<ChangedFilesBar files={twoFiles} onOpenPath={onOpenPath} onOpenPanel={onOpenPanel} variant={variant} />);

    const summary = screen.getByRole("button", { name: reviewRe() });
    expect(summary.className).toContain("kin-btn");
    expect(summary.className).toContain("justify-start");
    expect(summary.getAttribute("aria-label")).toContain(t("workspace.changed.expand"));
    if (variant === "bar") {
      expect(summary.querySelector("svg")?.getAttribute("class")).not.toContain("rotate-90");
    }

    await user.click(summary);
    expect(onOpenPanel).toHaveBeenCalledTimes(1);
    expect(onOpenPath).toHaveBeenCalledTimes(1);

    if (variant === "card") {
      const dismiss = screen.getByRole("button", { name: t("workspace.changed.dismiss") });
      expect(dismiss.className).toContain("kin-btn");
      await user.click(dismiss);
      expect(screen.queryByRole("button", { name: reviewRe() })).toBeNull();
    }
  });

  it("opens individual file rows, enforces raw-button justification, and keeps bulk actions inline", async () => {
    const user = userEvent.setup();
    const onOpenPath = vi.fn();
    const onOpenPanel = vi.fn();
    const v1 = render(<ChangedFilesBar files={twoFiles} onOpenPath={onOpenPath} onOpenPanel={onOpenPanel} variant="card" />);
    const row = screen.getByTitle("src/a.ts");
    expect(row.tagName).toBe("BUTTON");
    expect(row.className).not.toContain("kin-btn");
    await user.click(row);
    expect(onOpenPath).toHaveBeenCalledWith("src/a.ts");
    expect(onOpenPanel).toHaveBeenCalledTimes(1);
    v1.unmount();

    const lines = readFileSync(resolve(process.cwd(), "src/components/workspace/ChangedFilesBar.tsx"), "utf8").split("\n");
    const rawRows = lines.map((line, i) => ({ line, i })).filter(({ line }) => line.includes("<button"));
    expect(rawRows).toHaveLength(1);
    expect(lines[rawRows[0]!.i - 1]).toContain("eslint-disable-next-line kin/no-raw-button");

    render(
      <ChangedFilesBar
        files={twoFiles}
        onOpenPath={vi.fn()}
        onOpenPanel={vi.fn()}
        reviewActions
        onKeepAll={vi.fn()}
        onDiscardAll={vi.fn()}
      />,
    );
    for (const label of [t("workspace.changed.discardAll"), t("workspace.changed.keepAll")]) {
      const button = screen.getByRole("button", { name: label });
      const icon = button.querySelector("svg")!;
      expect(icon.parentElement!.className).toContain("inline-flex");
      expect(icon.parentElement!.className).toContain("items-center");
      expect(icon.parentElement!.textContent?.trim()).not.toBe("");
    }
  });

  it("keeps outside-workspace rows non-clickable and skips unopenable paths in summary", async () => {
    const user = userEvent.setup();
    const outside = "/elsewhere/b.ts";
    const inside = "/work/a.ts";
    const files: ChangedFile[] = [
      { ...changed(inside, 1, 3, 1) },
      { ...changed(outside, 2, 40, 2) },
    ];
    const canOpenPath = (p: string) => p.startsWith("/work/");
    const onOpenPath = vi.fn();
    const onOpenPanel = vi.fn();

    const v1 = render(<ChangedFilesBar files={files} onOpenPath={onOpenPath} onOpenPanel={onOpenPanel} variant="card" canOpenPath={canOpenPath} />);
    const outsideRow = screen.getByText("b.ts").closest("li")!;
    expect(outsideRow.textContent).toContain("+40");
    expect(outsideRow.textContent).toContain("−2");
    expect(outsideRow.querySelector("button")).toBeNull();
    expect(screen.getByText(t("workspace.outsideWorkspace"))).toBeTruthy();
    for (const node of screen.getAllByTitle(outside)) expect(node.tagName).not.toBe("BUTTON");
    await user.click(screen.getByRole("button", { name: reviewRe(2) }));
    expect(onOpenPath).toHaveBeenCalledWith(inside);
    expect(onOpenPath).not.toHaveBeenCalledWith(outside);
    v1.unmount();

    const onOpenPath2 = vi.fn();
    const onOpenPanel2 = vi.fn();
    render(<ChangedFilesBar files={[files[1]!]} onOpenPath={onOpenPath2} onOpenPanel={onOpenPanel2} canOpenPath={canOpenPath} />);
    await user.click(screen.getByRole("button", { name: reviewRe(1) }));
    expect(onOpenPanel2).toHaveBeenCalledTimes(1);
    expect(onOpenPath2).not.toHaveBeenCalled();
  });
});

describe("ChangedFilesList keyboard navigation", () => {
  it("exposes a single tab stop, arrows without wrapping, Home/End, Enter select, and selected tabIndex", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const v1 = render(
      <>
        <button type="button">before</button>
        <ChangedFilesList files={threeFiles} selectedPath={null} onSelect={onSelect} />
        <button type="button">after</button>
      </>,
    );
    expect(listRows().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    await focusRow(listRows()[0]!);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "after" }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(listRows()[0]);

    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"]) {
      await focusRow(listRows()[0]!);
      expect(fireEvent.keyDown(listRows()[0]!, { key })).toBe(false);
    }
    expect(fireEvent.keyDown(listRows()[0]!, { key: "a" })).toBe(true);

    await focusRow(listRows()[0]!);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(listRows()[1]);
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement).toBe(listRows()[0]);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(listRows()[2]);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(listRows()[2]);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(listRows()[0]);
    await focusRow(listRows()[1]!);
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("src/b.ts");
    v1.unmount();

    render(<ChangedFilesList files={threeFiles} selectedPath="src/b.ts" onSelect={vi.fn()} />);
    expect(listRows().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
  });
});
