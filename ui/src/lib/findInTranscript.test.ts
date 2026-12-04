import { describe, expect, it } from "vitest";
import { findMatches, stepMatch } from "./findInTranscript";

const items = [
  { key: "a", text: "The parser rejects empty input" },
  { key: "b", text: "Unrelated message" },
  { key: "c", text: "Fix the PARSER tests" },
];

describe("findInTranscript", () => {
  it("matches case-insensitively and literally, ignoring blank queries", () => {
    expect(findMatches(items, "parser")).toEqual(["a", "c"]);
    expect(findMatches(items, "PARSER")).toEqual(["a", "c"]);
    expect(findMatches(items, "")).toEqual([]);
    expect(findMatches(items, "   ")).toEqual([]);
    expect(findMatches(items, "zzz")).toEqual([]);
    expect(findMatches([{ key: "a", text: "call f(x) now" }], "f(x)")).toEqual(["a"]);
    expect(findMatches([{ key: "a", text: "call f(x) now" }], "f.")).toEqual([]);
  });

  it.each([
    [0, 1, 3, 1],
    [2, 1, 3, 0],
    [0, -1, 3, 2],
    [0, 1, 0, -1],
    [-1, 1, 0, -1],
    [-1, 1, 3, 0],
    [9, 0, 3, 0],
  ])("stepMatch(%d, %d, %d) -> %d", (cur, delta, total, want) => {
    expect(stepMatch(cur, delta, total)).toBe(want);
  });
});
