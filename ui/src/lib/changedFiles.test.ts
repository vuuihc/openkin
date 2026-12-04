import { describe, expect, it } from "vitest";
import type { TaskEvent, WorkspaceChange } from "../api/client";
import {
  changedFilesFromDiff,
  countLines,
  extractChangedFiles,
  extractFileDiff,
  lineDeltaFromTool,
  sourceChangesFor,
  summarizeChangedFiles,
} from "./changedFiles";

const toolUse = (seq: number, name: string, input: Record<string, unknown>): TaskEvent => ({
  task_id: "t1",
  event_epoch: 0,
  seq,
  type: "tool_use",
  ts: seq,
  payload: { name, tool_name: name, input },
});

describe("countLines & lineDeltaFromTool", () => {
  it.each([
    ["", 0],
    ["a", 1],
    ["a\n", 1],
    ["a\nb", 2],
    ["a\nb\n", 2],
  ])("countLines(%j) -> %d", (s, want) => {
    expect(countLines(s)).toBe(want);
  });

  it.each([
    ["write_file", { path: "a.ts", content: "1\n2\n3\n" }, { additions: 3, deletions: 0 }],
    ["str_replace", { path: "a.ts", old_string: "a\nb\n", new_string: "a\nb\nc\nd\n" }, { additions: 4, deletions: 2 }],
    ["edit_file", { path: "a.ts", old_string: "old\n", new_string: "new\nline\n" }, { additions: 2, deletions: 1 }],
    ["delete_file", { path: "gone.ts" }, null],
    ["delete_file", { path: "gone.ts", content: "a\nb\n" }, { additions: 0, deletions: 2 }],
    ["apply_patch", { path: "f", patch: "--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n ctx\n-old\n+new1\n+new2" }, { additions: 2, deletions: 1 }],
  ])("lineDeltaFromTool(%s)", (name, input, want) => {
    expect(lineDeltaFromTool(name, input)).toEqual(want);
  });
});

describe("extractChangedFiles & summarizeChangedFiles", () => {
  it("accumulates stats across tools/files, sums repeated edits, and ignores pure reads", () => {
    const files = extractChangedFiles([
      toolUse(1, "read_file", { path: "src/ignored.ts" }),
      toolUse(2, "write_file", { path: "src/a.ts", content: "1\n2\n3\n" }),
      toolUse(3, "str_replace", { path: "src/b.ts", old_string: "x\n", new_string: "x\ny\nz\n" }),
      toolUse(4, "str_replace", { path: "src/b.ts", old_string: "x", new_string: "xy" }),
    ]);
    expect(files.find((f) => f.path.includes("ignored"))).toBeUndefined();
    expect(files.find((f) => f.path.includes("a.ts"))).toMatchObject({ additions: 3, deletions: 0, action: "write" });
    expect(files.find((f) => f.path.includes("b.ts"))).toMatchObject({ additions: 4, deletions: 2, action: "edit" });
    expect(summarizeChangedFiles(files)).toMatchObject({ files: 2, hasStats: true, additions: 7, deletions: 2 });
    expect(extractChangedFiles([toolUse(1, "read_file", { path: "a.ts" })])).toEqual([]);
  });

  it.each([
    ...["Edit", "edit_file", "str_replace", "str_replace_editor", "apply_patch", "notebook_edit", "file_change"].map((n) => [n, "edit"] as const),
    ...["Write", "write_file", "create_file"].map((n) => [n, "write"] as const),
    ["delete_file", "delete"] as const,
  ])("classifies %s as %s", (name, action) => {
    expect(extractChangedFiles([toolUse(1, name, { path: "src/a.ts", old_string: "a", new_string: "b" })])[0]?.action).toBe(action);
  });
});

describe("changedFilesFromDiff, sourceChangesFor & extractFileDiff", () => {
  const changes: WorkspaceChange[] = [
    { path: "src/a.ts", status: "modified", additions: 3, deletions: 1 },
    { path: "src/b.ts", status: "added" },
    { path: "old/name.ts", old_path: "new/name.ts", status: "renamed" },
    { path: "gone.ts", status: "deleted" },
    { path: "logo.png", status: "binary", binary: true },
  ];

  it("maps workspace changes with or without workspaceId/generation and filters sourceChangesFor", () => {
    const ws = changedFilesFromDiff("ws-1", 7, changes);
    expect(ws[0]).toMatchObject({ path: "src/a.ts", action: "write", status: "modified", additions: 3, deletions: 1, workspaceId: "ws-1", generation: 7 });
    expect(ws[2]!.oldPath).toBe("new/name.ts");
    expect(ws[3]!.action).toBe("delete");
    expect(ws[4]!.binary).toBe(true);

    const shared = changedFilesFromDiff(null, null, changes);
    expect(shared[0]!.workspaceId).toBeUndefined();
    expect(shared[0]!.generation).toBeUndefined();
    expect(shared[0]!.status).toBe("modified");

    const answer = { taskId: "t2", files: [], truncated: true };
    expect(sourceChangesFor(answer, "t2")).toBe(answer);
    expect(sourceChangesFor(answer, "t1")).toBeNull();
    expect(sourceChangesFor(null, "t1")).toBeNull();
  });

  it("extracts latest file diff and ignores read-only tools", () => {
    expect(
      extractFileDiff([toolUse(1, "write_file", { path: "src/a.ts", content: "v1" }), toolUse(2, "write_file", { path: "src/a.ts", content: "v2" })], "src/a.ts"),
    ).toMatchObject({ source: "write", original: "", modified: "v2" });
    for (const tool of ["str_replace", "edit_file"] as const) {
      expect(extractFileDiff([toolUse(1, tool, { path: "README.md", old_string: "a", new_string: "b" })], "README.md")).toMatchObject({
        source: "str_replace",
        original: "a",
        modified: "b",
      });
    }
    expect(extractFileDiff([toolUse(1, "read_file", { path: "f.txt" })], "f.txt")).toBeNull();
  });
});
