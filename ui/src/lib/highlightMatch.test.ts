import { describe, expect, it } from "vitest";
import { splitMatches } from "./highlightMatch";

const joinText = (parts: ReturnType<typeof splitMatches>) => parts.map((p) => p.text).join("");

describe("splitMatches", () => {
  it.each([
    ["fix the parser", "parser", [{ text: "fix the ", match: false }, { text: "parser", match: true }]],
    ["Fix The Parser", "  the parser  ", [{ text: "Fix ", match: false }, { text: "The Parser", match: true }]],
    ["parser fix", "parser", [{ text: "parser", match: true }, { text: " fix", match: false }]],
    ["fix parser", "parser", [{ text: "fix ", match: false }, { text: "parser", match: true }]],
    ["call f(x) now", "f(x)", [{ text: "call ", match: false }, { text: "f(x)", match: true }, { text: " now", match: false }]],
    ["a.b", ".", [{ text: "a", match: false }, { text: ".", match: true }, { text: "b", match: false }]],
    ["anything", "", [{ text: "anything", match: false }]],
    ["anything", "   ", [{ text: "anything", match: false }]],
    ["anything", "zzz", [{ text: "anything", match: false }]],
    ["İstanbul", "stan", [{ text: "İstanbul", match: false }]],
    ["İabc", "bc", [{ text: "İabc", match: false }]],
  ])("splitMatches(%j, %j)", (haystack, needle, want) => {
    expect(splitMatches(haystack, needle)).toEqual(want);
  });

  it("marks every occurrence and never invents or drops characters", () => {
    const parts = splitMatches("note the note in the notebook", "note");
    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual(["note", "note", "note"]);
    for (const [h, n] of [["note the note in the notebook", "note"], ["abcabc", "abc"], ["aaa", "aa"], ["", "x"], ["Ünïcode text", "ünï"]] as const) {
      expect(joinText(splitMatches(h, n))).toBe(h);
    }
  });
});
