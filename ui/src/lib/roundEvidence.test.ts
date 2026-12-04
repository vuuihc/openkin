import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../api/client";
import { evidenceFilePreview, recordedRoundEvidence, recordedRounds, ROUND_EVIDENCE_MAX_FILES, roundEvidence } from "./roundEvidence";

const ev = (type: string, seq: number, payload: Record<string, unknown>): TaskEvent =>
  ({ task_id: "t1", event_epoch: 1, seq, type, ts: seq, payload }) as TaskEvent;
const toolUse = (seq: number, name: string, input: Record<string, unknown>) => ev("tool_use", seq, { name, tool_name: name, input });
const msg = (seq: number, role: string, text: string) => ev("message", seq, { role, text });

describe("roundEvidence & evidenceFilePreview", () => {
  it("extracts round file stats, skips reads/bash/incomplete ranges, separates rounds, and caps list", () => {
    const events = [
      msg(1, "user", "add helper"),
      toolUse(2, "read_file", { path: "src/a.ts" }),
      toolUse(3, "write_file", { path: "src/b.ts", content: "export const b = 1;\n" }),
      toolUse(4, "edit_file", { path: "src/a.ts", old_string: "const a = 1;", new_string: "const a = 2;" }),
      toolUse(5, "bash", { command: "sed -i '' 's/a/b/' src/c.ts" }),
      msg(6, "assistant", "done"),
    ];
    const r = roundEvidence(events, { fromSeq: 1, toSeq: 6 })!;
    expect(r.files.map((f) => f.path).sort()).toEqual(["src/a.ts", "src/b.ts"]);
    expect(r).toMatchObject({ totalFiles: 2, hasStats: true, additions: 2, deletions: 1 });
    expect([roundEvidence(events, {}), roundEvidence(events, { fromSeq: 1 }), roundEvidence(events, { toSeq: 6 }), roundEvidence([msg(1, "user", "q"), msg(2, "assistant", "a")], { fromSeq: 1, toSeq: 2 }), roundEvidence([toolUse(1, "bash", { command: "rm x" }), msg(2, "assistant", "ok")], { fromSeq: 1, toSeq: 2 })]).toEqual([null, null, null, null, null]);

    const two = [toolUse(1, "write_file", { path: "a.ts", content: "1\n" }), msg(2, "user", "again"), toolUse(3, "write_file", { path: "b.ts", content: "2\n" })];
    expect(roundEvidence(two, { fromSeq: 1, toSeq: 2 })!.files.map((f) => f.path)).toEqual(["a.ts"]);
    expect(roundEvidence(two, { fromSeq: 2, toSeq: 3 })!.files.map((f) => f.path)).toEqual(["b.ts"]);

    const cappedEvs = Array.from({ length: ROUND_EVIDENCE_MAX_FILES + 2 }, (_, i) => toolUse(i + 1, "write_file", { path: `src/f${i}.ts`, content: `// ${i}\n` }));
    const capped = roundEvidence(cappedEvs, { fromSeq: 1, toSeq: cappedEvs.length })!;
    expect([capped.files.length, capped.totalFiles, capped.additions]).toEqual([ROUND_EVIDENCE_MAX_FILES, ROUND_EVIDENCE_MAX_FILES + 2, ROUND_EVIDENCE_MAX_FILES + 2]);
  });

  it("builds previews from latest edit or apply_patch and returns null when unavailable", () => {
    const edits = [
      toolUse(1, "edit_file", { path: "src/a.ts", old_string: "const a = 1;", new_string: "const a = 2;" }),
      toolUse(2, "edit_file", { path: "src/a.ts", old_string: "const a = 2;", new_string: "const a = 3;" }),
      toolUse(3, "delete_file", { path: "src/gone.ts" }),
    ];
    const parsed = roundEvidence(edits, { fromSeq: 1, toSeq: 3 })!;
    expect(evidenceFilePreview(parsed, "src/a.ts")!.lines.map((l) => `${l.type}:${l.text}`)).toEqual(["del:const a = 2;", "add:const a = 3;"]);
    expect([evidenceFilePreview(parsed, "src/gone.ts"), evidenceFilePreview(parsed, "src/missing.ts")]).toEqual([null, null]);

    const patchEv = roundEvidence([toolUse(1, "apply_patch", { patch: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,3 @@\n keep\n-old\n+new\n tail" })], { fromSeq: 1, toSeq: 1 })!;
    expect(evidenceFilePreview(patchEv, "src/a.ts", { context: 1 })!.lines.map((l) => `${l.type}:${l.text}`)).toEqual(["ctx:keep", "del:old", "add:new", "ctx:tail"]);
  });
});

describe("recordedRounds & recordedRoundEvidence", () => {
  it("parses newest round_changed records and pairs workspace evidence with payload previews", () => {
    const rec = recordedRounds([
      msg(1, "user", "rename"),
      ev("round_changed", 2, { files: [] }),
      ev("round_changed", 3, { from_seq: 1, files: [{ path: "old.go", status: "modified" }] }),
      ev("round_changed", 4, { from_seq: 2, files: [{ status: "modified" }] }),
      ev("round_changed", 6, { from_seq: 1, to_seq: 5, files: [{ path: "internal/parse.go", status: "modified", additions: 3, deletions: 1 }, { path: "internal/renamed.go", status: "added", additions: 9 }] }),
    ]);
    expect([...rec.keys()]).toEqual([1, 2]);
    expect(rec.get(1)).toEqual([{ path: "internal/parse.go", status: "modified", additions: 3, deletions: 1 }, { path: "internal/renamed.go", status: "added", additions: 9 }]);
    expect(rec.get(2)).toEqual([]);

    expect([recordedRoundEvidence([], []), recordedRoundEvidence(undefined, [])]).toEqual([null, null]);
    const ws = recordedRoundEvidence(
      [{ path: "src/b.ts", status: "added", additions: 1 }, { path: "src/sed.ts", status: "modified", additions: 1, deletions: 1 }],
      [toolUse(2, "write_file", { path: "src/b.ts", content: "export const b = 1;\n" })],
    )!;
    expect(ws).toMatchObject({ source: "workspace", totalFiles: 2, additions: 2, deletions: 1, hasStats: true });
    expect(evidenceFilePreview(ws, "src/b.ts")).not.toBeNull();
    expect(evidenceFilePreview(ws, "src/sed.ts")).toBeNull();
  });
});
