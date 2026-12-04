import { describe, expect, it } from "@jest/globals";
import { rowMark } from "./rowMark";

describe("KIN-MOBILE-002 R3 row mark", () => {
  it.each([
    ["running", 2, "triangle", "orange"],
    ["failed", 1, "triangle", "orange"],
    ["waiting_approval", 3, "triangle", "orange"],
    [null, 1, "triangle", "orange"],
    ["running", 0, "dot", "blue"],
    ["failed", 0, "square", "red"],
    ["canceled", 0, "square", "grey"],
    ["succeeded", 0, "dot", "grey"],
    [null, 0, "none", "grey"],
    ["waiting_approval", 0, "none", "grey"],
    ["waiting_input", 0, "none", "grey"],
  ] as const)("KIN-MOBILE-002 R3: (%s, %i) -> %s/%s", (status, pending, shape, tone) => {
    expect(rowMark({ status, pending })).toEqual({ shape, tone });
  });
});
