import { describe, expect, it } from "@jest/globals";
import { isRowKey, moveRow, openRow } from "./listKeys";

describe("KIN-MOBILE-001 §2 list keys", () => {
  it.each([
    [["a1", "a2", "a3"], "a1", "ArrowDown", "a2"],
    [["a1", "a2", "a3"], "a2", "ArrowUp", "a1"],
    [["a1", "a2"], "a2", "ArrowDown", "a2"],
    [["a1", "a2"], "a1", "ArrowUp", "a1"],
    [["a1", "a2", "a3"], "", "ArrowDown", "a1"],
    [["a1", "a2", "a3"], "", "ArrowUp", "a1"],
    [["a1", "a2", "a3"], "gone", "ArrowDown", "a1"],
    [["a1", "a2", "a3"], "gone", "ArrowUp", "a3"],
    [[], "gone", "ArrowDown", "gone"],
    [[], "gone", "ArrowUp", "gone"],
  ] as const)("KIN-MOBILE-001 §2: moveRow(%j, %j, %s) -> %j", (ids, current, key, expected) => {
    expect(moveRow([...ids], current, key)).toBe(expected);
  });

  it("KIN-MOBILE-001 §2: Enter opens only a present row and isRowKey guards supported keys", () => {
    expect(openRow(["a1", "a2", "a3"], "a2")).toBe("a2");
    expect(openRow(["a1", "a2", "a3"], "")).toBeNull();
    expect(openRow(["a1", "a2", "a3"], "gone")).toBeNull();
    expect([isRowKey("ArrowUp"), isRowKey("ArrowDown"), isRowKey("Enter")]).toEqual([true, true, true]);
    expect([isRowKey("Tab"), isRowKey("a"), isRowKey("Enter ")]).toEqual([false, false, false]);
  });
});
