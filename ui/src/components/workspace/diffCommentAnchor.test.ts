import { describe, expect, it } from "vitest";
import {
  anchorForLine,
  commentsStorageKey,
  formatDiffCommentsMessage,
  reanchorComments,
  readDiffComments,
  writeDiffComments,
  type CommentStorage,
  type DiffComment,
  type LineChange,
} from "./diffCommentAnchor";

const block = (os: number, oe: number, ms: number, me: number): LineChange => ({
  originalStartLineNumber: os,
  originalEndLineNumber: oe,
  modifiedStartLineNumber: ms,
  modifiedEndLineNumber: me,
});

const CHANGES = [block(10, 12, 10, 13), block(20, 0, 21, 22)];

const comment = (over: Partial<DiffComment> = {}): DiffComment => ({
  id: "dc_1",
  path: "src/settings.ts",
  hunkHeader: "@@ -10,3 +10,4 @@",
  quote: "const title = settings.title;",
  line: 11,
  text: "This should fall back to the default title.",
  createdAt: 1,
  ...over,
});

const linesWith = (entries: Record<number, string>, count: number): string[] => {
  const lines = Array.from({ length: count }, () => "");
  for (const [line, text] of Object.entries(entries)) lines[Number(line) - 1] = text;
  return lines;
};

describe("diffCommentAnchor", () => {
  it("captures replaced, inserted (,0), and unanchored lines", () => {
    expect(
      anchorForLine({ path: "src/settings.ts", line: 11, lineContent: "const title = settings.title;   ", lineChanges: CHANGES }),
    ).toEqual({ path: "src/settings.ts", hunkHeader: "@@ -10,3 +10,4 @@", quote: "const title = settings.title;", line: 11 });
    expect(anchorForLine({ path: "src/settings.ts", line: 21, lineContent: "  // new", lineChanges: CHANGES })?.hunkHeader).toBe("@@ -20,0 +21,2 @@");
    expect(anchorForLine({ path: "src/settings.ts", line: 14, lineContent: "x", lineChanges: CHANGES })).toBeNull();
  });

  it("formats single, multi-comment verbatim, and blank-line messages", () => {
    expect(formatDiffCommentsMessage([comment()], "Two notes:", "(blank line)")).toBe(
      "Two notes:\n\nsrc/settings.ts:11\n@@ -10,3 +10,4 @@\n> const title = settings.title;\n\nThis should fall back to the default title.",
    );

    const multi = formatDiffCommentsMessage(
      [
        comment({ text: 'Trim "  both ends  "?\nNo — keep the text as typed.' }),
        comment({ id: "dc_2", path: "src/other.ts", hunkHeader: "@@ -1,2 +1,2 @@", quote: "return a + b;", line: 3, text: "a + b can overflow here." }),
      ],
      "Two notes:",
      "(blank line)",
    );
    expect(multi).toContain('Trim "  both ends  "?\nNo — keep the text as typed.');
    expect(multi).toContain("src/other.ts:3\n@@ -1,2 +1,2 @@\n> return a + b;\n\na + b can overflow here.");
    expect(multi.match(/^Two notes:$/gm)).toHaveLength(1);
    expect(multi.match(/^src\/[a-z]+\.ts:\d+$/gm)).toHaveLength(2);

    const blankMsg = formatDiffCommentsMessage([comment({ quote: "", line: 6, hunkHeader: "@@ -1,1 +1,6 @@" })], "Two notes:", "(blank line)");
    expect(blankMsg).toContain("> (blank line)\n");
    expect(blankMsg).not.toContain("> \n");
  });

  it("persists per-task storage and tolerates malformed/null stores", () => {
    const values = new Map<string, string>();
    const storage: CommentStorage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
    const saved = [comment(), comment({ id: "dc_2", line: 21 })];
    writeDiffComments("task-1", saved, storage);
    expect(readDiffComments("task-1", storage)).toEqual(saved);
    expect(readDiffComments("task-2", storage)).toEqual([]);

    storage.setItem(commentsStorageKey("broken"), "{not json");
    storage.setItem(commentsStorageKey("obj"), '{"id":"dc_1"}');
    storage.setItem(commentsStorageKey("partial"), JSON.stringify([{ nope: true }, comment({ id: "dc_3" })]));
    expect(readDiffComments("broken", storage)).toEqual([]);
    expect(readDiffComments("obj", storage)).toEqual([]);
    expect(readDiffComments("partial", storage)).toEqual([comment({ id: "dc_3" })]);
    expect(readDiffComments("task-1", null)).toEqual([]);
  });

  it.each([
    ["moved hunk", [comment()], { path: "src/settings.ts", lineChanges: [block(30, 32, 40, 42)], lines: linesWith({ 41: "const title = settings.title;   " }, 60) }, [{ id: "dc_1", line: 41, stale: false }]],
    ["missing quote stale", [comment()], { path: "src/settings.ts", lineChanges: [block(10, 12, 10, 13)], lines: linesWith({ 11: "const title = settings.fallbackTitle;" }, 30) }, [{ id: "dc_1", line: 11, stale: true }]],
    ["neighbor ignored", [comment()], { path: "src/settings.ts", lineChanges: [block(10, 12, 10, 13), block(20, 20, 21, 22)], lines: linesWith({ 10: "const title = settings.title + '!';", 12: "const title = settings.title; // moved?", 21: "const title = settings.title + suffix;" }, 30) }, [{ id: "dc_1", line: 11, stale: true }]],
    ["prefers saved hunk header", [comment({ line: 13 })], { path: "src/settings.ts", lineChanges: [block(10, 12, 10, 13), block(20, 21, 14, 15)], lines: linesWith({ 10: "const title = settings.title;", 14: "const title = settings.title;" }, 30) }, [{ id: "dc_1", line: 10, stale: false }]],
    ["blank line in saved hunk", [comment({ quote: "", line: 6, hunkHeader: "@@ -1,1 +1,6 @@" })], { path: "src/settings.ts", lineChanges: [block(1, 1, 1, 6)], lines: linesWith({ 1: "notes", 3: "second paragraph" }, 6) }, [{ id: "dc_1", line: 6, stale: false }]],
    ["other file", [comment()], { path: "src/other.ts", lineChanges: [block(10, 12, 10, 13)], lines: linesWith({ 11: "const title = settings.title;" }, 30) }, []],
    ["null diff", [comment()], { path: "src/settings.ts", lineChanges: null, lines: [] }, []],
    ["empty diff", [comment()], { path: "src/settings.ts", lineChanges: [], lines: [] }, []],
  ])("re-anchoring: %s", (_name, saved, diff, expected) => {
    expect(reanchorComments(saved, diff)).toEqual(expected);
  });
});
