import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const SOURCE = readFileSync(join(UI, "src/components/sessions/SessionList.tsx"), "utf8");
const TOOLBAR = readFileSync(join(UI, "src/components/sessions/SessionToolbar.tsx"), "utf8");
const ROW = readFileSync(join(UI, "src/components/sessions/SessionRow.tsx"), "utf8");
const TASK_DETAIL = readFileSync(join(UI, "src/pages/TaskDetailPage.tsx"), "utf8");

describe("the phone list's archive wiring", () => {
  it("archives the conversation, not its project", () => {
    expect(SOURCE).toContain("const archived = await archiveTask(id);");
    const rowArchive = SOURCE.slice(
      SOURCE.indexOf("async function archiveRow"),
      SOURCE.indexOf("async function restoreRow"),
    );
    expect(rowArchive).toContain("archiveTask(id)");
    expect(rowArchive).not.toContain("archiveProject(");
    expect(SOURCE).toContain("unarchiveProject(cwd);");
  });

  it("asks for the archive's own feed only while that view is open", () => {
    expect(SOURCE).toContain("sessionListParams(searchTerm, status, true, routineId)");
    expect(SOURCE).toContain('scope === "archived",');
  });

  it("applies the daemon's answer as a normal live update", () => {
    expect(SOURCE).toContain('liveResources.applyMessage({ kind: "task_update", data: archived })');
    expect(SOURCE).toContain('liveResources.applyMessage({ kind: "task_update", data: live })');
  });

  it("offers a project Restore only on a heading that stands for one", () => {
    expect(SOURCE).toContain('scope === "archived" &&');
    expect(SOURCE).toContain("bucketIsLocal(bucket) &&");
    expect(SOURCE).toContain("archivedCwdFor(bucket.key, archivedCwds)");
  });

  it("gives an archived conversation its restore strip, not the list's", () => {
    const archivedFlag = ROW.indexOf("row.task.archived_at");
    const scopeFallback = ROW.indexOf('scope === "archived"');
    expect(archivedFlag).toBeGreaterThan(-1);
    expect(scopeFallback).toBeGreaterThan(archivedFlag);
    // The scope branch is the "no actions" answer, not the list's.
    expect(ROW).toMatch(/scope === "archived"\s*\?\s*null/);
  });

  it("pages each feed from its own tail", () => {
    expect(SOURCE).toContain("const oldest = liveRows[liveRows.length - 1]?.id;");
    expect(SOURCE).toContain("const oldest = archivedRows[archivedRows.length - 1]?.id;");
    expect(SOURCE).toContain("...sessionListParams(searchTerm, status, true, routineId),");
  });

  it("waits for the archive feed before calling it empty, and says when it failed", () => {
    expect(SOURCE).toContain('scope === "archived" &&');
    expect(SOURCE).toContain("!archivedList.loaded &&");
    expect(SOURCE).toContain("lastLoadedArchivedTasks.current.length === 0;");
    expect(SOURCE).toContain("|| archiveWaiting;");
    expect(SOURCE).toContain(
      "const loadFailed = (Boolean(taskList.error) || archiveFailed) && listed.length === 0;",
    );
    expect(SOURCE).toContain("(archiveFailed || archiveProjectsFailed) && listed.length > 0");
    expect(SOURCE).toContain('? "sessions.archiveLoadFailed"');
    expect(SOURCE).toContain(': "sessions.archiveProjectsLoadFailed"');
  });

  it("keeps the previous archive on screen while a settled search answers", () => {
    expect(SOURCE).toContain("const lastLoadedArchivedTasks = useRef<readonly Task[]>([]);");
    expect(SOURCE).toContain("if (archivedList.loaded && !archivedList.error) {");
    expect(SOURCE).toContain(
      "archivedList.loaded && !archivedList.error\n      ? archivedList.data\n      : lastLoadedArchivedTasks.current;",
    );
  });

  it("asks the feed's own answer whether the page was full, not the shrinking list", () => {
    expect(SOURCE).toContain(
      "const hasMoreTasks = taskMore ?? (taskList.pageFull || liveTasks.length >= taskLimit);",
    );
    expect(SOURCE).toContain(
      'scope === "archived" &&\n    (archiveMore ?? (archivedList.pageFull || archivedTasks.length >= archiveLimit));',
    );
    expect(SOURCE).not.toContain("liveRows.length >= taskLimit");
    expect(SOURCE).not.toContain("taskList.data.length >= taskLimit");
  });

  it("re-acquires the archive's tail when the view is entered again", () => {
    expect(SOURCE).toContain('if (scope !== "archived") return;');
    expect(SOURCE).toContain("setArchiveMore(null);");
    expect(SOURCE).toContain("setOlderArchivedTasks([]);");
  });

  it("lets an archived conversation start a selection, and only one", () => {
    expect(SOURCE).toContain("if (!rowSelectable(row, scope)) return;");
    expect(TOOLBAR).toContain("onClick={onArchiveOrRestore}");
    expect(SOURCE).toContain(
      'onArchiveOrRestore={scope === "archived" ? restoreSelected : archiveSelected}',
    );
    expect(ROW).toContain("selectionMode && rowSelectable(row, scope) ? (");
    expect(SOURCE).toContain("new Set(selectableTaskIds(listed, scope))");
    expect(SOURCE).toContain("const present = new Set(selectableTaskIds(listed, scope));");
    expect(SOURCE).toContain("const selectableCount = selectableTaskIds(listed, scope).length;");
    expect(TOOLBAR).toContain(
      '{scope !== "archived" && (\n          <Button\n            variant="secondary"\n            onClick={onPin}',
    );
  });

  it("offers Restore, not Archive, on a batch selected in the archive", () => {
    expect(TOOLBAR).toContain("onClick={onArchiveOrRestore}");
    expect(SOURCE).toContain(
      'onArchiveOrRestore={scope === "archived" ? restoreSelected : archiveSelected}',
    );
    expect(SOURCE).toContain("settleArchiveBatch(ids, results)");
    expect(SOURCE).toContain(
      'tr(archived ? "sessions.archiveFailedCount" : "sessions.restoreFailedCount", {',
    );
  });

  it("refuses a second batch and ignores one that answered a list nobody sees", () => {
    expect(SOURCE).toContain("if (archivingSelectionRef.current) return;");
    expect(SOURCE).toContain("if (selectionEpoch.current !== epoch) return;");
  });

  it("leaves the session page only while that row is still the one on screen", () => {
    expect(TASK_DETAIL).toContain("if (!wasArchived && taskInFront(task.id)) leaveConversation();");
    expect(TASK_DETAIL).toContain("if (isPhoneLayout()) goBackToList(navigate);");
    expect(TASK_DETAIL).toContain('else navigate("/");');
  });
});
