import { describe, expect, it } from "vitest";
import { previewFromTexts, type PreviewLine } from "./diffPreview";

const shape = (lines: PreviewLine[]) => lines.map((l) => `${l.type}:${l.text}`);

describe("previewFromTexts", () => {
  it("returns null when texts match (ignoring trailing newline)", () => {
    expect(previewFromTexts("", "")).toBeNull();
    expect(previewFromTexts("same\nlines\n", "same\nlines\n")).toBeNull();
    expect(previewFromTexts("same\nlines", "same\nlines\n")).toBeNull();
  });

  it.each([
    ["const a = 1;\nconst b = 2;", "const a = 1;\nconst b = 3;", undefined, ["ctx:const a = 1;", "del:const b = 2;", "add:const b = 3;"]],
    ["1\n2\n3\n4\n5\n6\n7\n8\n9", "1\n2\n3\n4\n5\n6\n7\n8\nnine", { context: 2 }, ["ctx:7", "ctx:8", "del:9", "add:nine"]],
    ["start\nkeep me\nold\ndone", "start\nkeep me\nnew\ndone", { context: 0 }, ["del:old", "add:new"]],
    ["a\nx\nb", "a\ny\nb\nc", { context: 0 }, ["del:x", "add:y", "ctx:b", "add:c"]],
    ["a\nx\nb", "a\ny\nb\nc", { context: 1 }, ["ctx:a", "del:x", "add:y", "ctx:b", "add:c"]],
    ["", "# Title\n\nbody\n", undefined, ["add:# Title", "add:", "add:body"]],
    ["a\n\nb", "a\n\nb\nc", undefined, ["ctx:a", "ctx:", "ctx:b", "add:c"]],
  ])("shapes diff preview", (before, after, opts, want) => {
    const p = previewFromTexts(before, after, opts)!;
    expect(shape(p.lines)).toEqual(want);
    expect(p.hidden).toBe(0);
  });

  it("caps lines at maxLines and reports hidden count accurately", () => {
    const before = Array.from({ length: 60 }, (_, i) => `old ${i}`).join("\n");
    const after = Array.from({ length: 60 }, (_, i) => `new ${i}`).join("\n");
    const capped = previewFromTexts(before, after, { maxLines: 10 })!;
    expect(capped.lines).toHaveLength(10);
    expect(capped.hidden).toBe(110);

    const exact = previewFromTexts("only line", "other line", { maxLines: 2 })!;
    expect(shape(exact.lines)).toEqual(["del:only line", "add:other line"]);
    expect(exact.hidden).toBe(0);
  });
});
