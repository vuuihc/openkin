import { describe, expect, it } from "vitest";
import { fenceLines, isTableDivider, isTableRow, parseTable, splitTableRow } from "./markdownTable";

describe("markdownTable", () => {
  it("recognizes dividers, table rows, and strips cell padding", () => {
    for (const line of ["| --- | --- |", "| :---: | ---: |", "|:--|--:|", "---|---", "| --- | :---: | ---: |"]) {
      expect(isTableDivider(line), line).toBe(true);
    }
    expect(isTableDivider("| a | b |")).toBe(false);
    expect(isTableDivider("plain text")).toBe(false);

    expect([isTableRow("| a | b |"), isTableRow("a | b"), isTableRow("| --- | --- |"), isTableRow("no pipe")]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect([splitTableRow("| a | b |"), splitTableRow("|a|b|"), splitTableRow("  a | b  ")]).toEqual([
      ["a", "b"],
      ["a", "b"],
      ["a", "b"],
    ]);
  });

  it("parses header/divider/rows, pads/trims rows, and returns next index", () => {
    expect(parseTable(["| a | b |", "plain"], 0)).toBeNull();
    expect(parseTable(["plain", "| a | b |"], 1)).toBeNull();
    expect(parseTable(["| a | b |", "| --- | --- |"], 0)).toEqual({ header: ["a", "b"], rows: [], next: 2 });

    const lines = ["before", "| a | b |", "| :---: | ---: |", "| one |", "| x | y | z |", "after"];
    const table = parseTable(lines, 1);
    expect(table).toEqual({
      header: ["a", "b"],
      rows: [["one", ""], ["x", "y"]],
      next: 5,
    });
    expect(lines[table!.next]).toBe("after");
  });

  it("marks fenced code regions including unterminated fences", () => {
    expect(fenceLines(["before", "```", "| a | b |", "| --- | --- |"])).toEqual([false, true, true, true]);
    expect(fenceLines(["```js", "code", "```", "| a | b |", "| --- | --- |"])).toEqual([true, true, true, false, false]);
    expect(fenceLines(["a", "", "b"])).toEqual([false, false, false]);
    expect(fenceLines([])).toEqual([]);
  });
});
