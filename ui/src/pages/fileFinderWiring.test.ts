import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const PAGE = readFileSync(join(UI, "src/pages/TaskDetailPage.tsx"), "utf8");
const ACTION_SHEET = readFileSync(join(UI, "src/components/ui/ActionSheet.tsx"), "utf8");
const FINDER = readFileSync(join(UI, "src/components/workspace/FileQuickOpen.tsx"), "utf8");
const PANEL = readFileSync(join(UI, "src/components/workspace/WorkspacePanel.tsx"), "utf8");

describe("the file finder's ways in", () => {
  it("claims ⌘P / Ctrl+P on the page itself, and only in the pane in front", () => {
    expect(PAGE).toContain("const canFindFile = active && Boolean(task);");
    expect(PAGE).toContain('event.key.toLowerCase() !== "p"');
    expect(PAGE).toContain("setFileFinderOpen(true)");
    expect(PAGE).toContain("event.preventDefault()");
    // Switching away closes it rather than saving a modal for the return.
    expect(PAGE).toContain("if (!active) setFileFinderOpen(false);");
  });

  it("leaves the key to a dialog that is in front", () => {
    expect(PAGE).toContain('target.closest(\'[role="dialog"], [role="alertdialog"]\')');
    expect(PAGE).toContain('dialog.hasAttribute("data-file-quick-open")');
    expect(FINDER).toContain('data-file-quick-open=""');
  });

  it("opens from the phone's action sheet after the sheet is gone", () => {
    expect(PAGE).toContain('tr("workspace.find.action")');
    expect(PAGE).toContain("onSelect: () => setFileFinderOpen(true)");
    expect(ACTION_SHEET).toContain("pending.current = row.onSelect");
    expect(ACTION_SHEET).toContain("onCloseComplete");
  });

  it("spends the open-file pulse when the panel closes, not when a sibling tab is visited", () => {
    expect(PAGE).toContain(
      'const filesPanelOpen = shownPanel?.view === id && shownPanel.id === "files";',
    );
    expect(PAGE).toContain(
      'const prSurfaceOpen = shownPanel?.view === id && shownPanel.id === "pr";',
    );
    expect(PAGE).toContain(
      'const publishSurfaceOpen = shownPanel?.view === id && shownPanel.id === "publish";',
    );
    expect(PAGE).toContain(
      "if (!filesPanelOpen && !prSurfaceOpen && !publishSurfaceOpen) setWorkspaceOpenPath(null);",
    );
  });

  it("offers the panel's own trigger beside the surface tabs", () => {
    expect(PANEL).toContain("onFindFile?: () => void;");
    expect(PANEL).toContain('aria-label={tr("workspace.find.action")}');
    expect(PAGE).toContain("onFindFile={() => setFileFinderOpen(true)}");
  });

  it("opens a found file in the checkout the search covers", () => {
    expect(FINDER).toContain("searchTaskSourceFiles(taskId, trimmed)");
    expect(PAGE).toContain("function onQuickOpenPath(filePath: string) {");
    expect(PAGE).toContain("onOpenPath={onQuickOpenPath}");
    expect(PAGE).toContain(
      "if (!onOpenWorkspacePath(filePath)) return;\n    setSelectedWorkspaceId(null);",
    );
  });

  it("keeps the page's single-letter shortcuts out of a dialog", () => {
    expect(PAGE).toContain("overlayOwnsKeyboard()");
  });
});
