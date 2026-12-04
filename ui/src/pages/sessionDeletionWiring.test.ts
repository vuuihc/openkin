import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = readFileSync(join(UI, "src/components/sessions/SessionList.tsx"), "utf8");
const TOOLBAR = readFileSync(join(UI, "src/components/sessions/SessionToolbar.tsx"), "utf8");
const ROW = readFileSync(join(UI, "src/components/sessions/SessionRow.tsx"), "utf8");

describe("the phone list's delete wiring", () => {
  it("delegates the confirmation and the requests to the shared hook", () => {
    expect(SOURCE).toContain("useSessionDeletion()");
    const deletePaths =
      SOURCE.slice(
        SOURCE.indexOf("async function deleteRow"),
        SOURCE.indexOf("function forgetPins"),
      ) +
      SOURCE.slice(
        SOURCE.indexOf("async function deleteSelected"),
        SOURCE.indexOf("async function loadOlder"),
      );
    expect(deletePaths).toContain("deleteOne(");
    expect(deletePaths).toContain("deleteMany(");
    expect(deletePaths).not.toContain("window.confirm");
    expect(SOURCE).not.toContain("deleteTask(");
  });

  it("keeps the rows the daemon refused selected", () => {
    expect(SOURCE).toContain("setSelectedIds(new Set(outcome.failed))");
  });

  it("leaves the selection alone when the confirmation is declined", () => {
    expect(SOURCE).toContain("if (outcome === null) return;");
  });

  it("refuses a second batch while one is in flight", () => {
    expect(SOURCE).toContain("if (deletingSelectionRef.current) return;");
    expect(TOOLBAR).toContain(
      "onClick={onDelete}\n          disabled={selectedCount === 0 || selectionBusy}",
    );
    expect(TOOLBAR).toContain(
      "onClick={onArchiveOrRestore}\n          disabled={selectedCount === 0 || selectionBusy}",
    );
    // Row taps would change the selection the batch captured while it runs.
    expect(SOURCE).toContain("selectionLocked={selectionBusy}");
    expect(ROW).toContain("if (rowSelectable(row, scope) && !selectionLocked) onToggleSelect();");
  });

  it("clears a selection the visible list no longer shows", () => {
    expect(SOURCE).toContain("}, [query, status, scope, routineId]);");
  });

  it("drops a selected id whose row has left the list", () => {
    expect(SOURCE).toContain(
      "if (next.length !== selectedIds.size) setSelectedIds(new Set(next));",
    );
  });

  it("drops a deleted conversation from the pin preference", () => {
    expect(SOURCE).toContain("const current = new Set(getPinnedTaskIds());");
    expect(SOURCE).toContain("setTaskPinned(id, false)");
  });
});
