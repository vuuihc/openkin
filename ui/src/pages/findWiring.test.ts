import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = readFileSync(join(UI, "src/pages/TaskDetailPage.tsx"), "utf8");
const ACTION_SHEET = readFileSync(join(UI, "src/components/ui/ActionSheet.tsx"), "utf8");

describe("the phone's way into find-in-conversation", () => {
  it("offers the row in the session sheet", () => {
    expect(SOURCE).toContain('tr("chat.find.menu")');
  });

  it("opens the bar after the action sheet has released its history entry", () => {
    expect(SOURCE).toContain("onSelect: () => setFindOpen(true)");
    expect(ACTION_SHEET).toContain("pending.current = row.onSelect");
    expect(ACTION_SHEET).toContain("onCloseComplete");
  });

  it("lets only an uncovered active pane claim the shortcut", () => {
    expect(SOURCE).toContain("findShortcut={active && panel === null && !fileFinderOpen}");
    expect(SOURCE).toContain("overlayOwnsKeyboard()");
  });

  it("opens on the words a chat search sent, in the pane in front only", () => {
    expect(SOURCE).toContain("const findSeed = useFindSeed(active && !loading);");
    expect(SOURCE).toContain("findSeed={findSeed}");
  });
});
