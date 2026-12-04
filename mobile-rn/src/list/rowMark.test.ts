import { describe, expect, it } from "@jest/globals";
import { rowMark } from "./rowMark";

describe("KIN-MOBILE-002 R3 row mark", () => {
  it("KIN-MOBILE-002 R3: a pending approval outranks every status and marks a triangle", () => {
    expect(rowMark({ status: "running", pending: 2 })).toEqual({
      shape: "triangle",
      tone: "orange",
    });
    expect(rowMark({ status: "failed", pending: 1 })).toEqual({
      shape: "triangle",
      tone: "orange",
    });
    expect(rowMark({ status: "waiting_approval", pending: 3 })).toEqual({
      shape: "triangle",
      tone: "orange",
    });
    expect(rowMark({ status: null, pending: 1 })).toEqual({
      shape: "triangle",
      tone: "orange",
    });
  });

  it("KIN-MOBILE-002 R3: running is a blue dot, failed a red square, canceled a grey square, succeeded a grey dot", () => {
    expect(rowMark({ status: "running", pending: 0 })).toEqual({
      shape: "dot",
      tone: "blue",
    });
    expect(rowMark({ status: "failed", pending: 0 })).toEqual({
      shape: "square",
      tone: "red",
    });
    expect(rowMark({ status: "canceled", pending: 0 })).toEqual({
      shape: "square",
      tone: "grey",
    });
    expect(rowMark({ status: "succeeded", pending: 0 })).toEqual({
      shape: "dot",
      tone: "grey",
    });
  });

  it("KIN-MOBILE-002 R3: a null status draws no mark", () => {
    expect(rowMark({ status: null, pending: 0 })).toEqual({
      shape: "none",
      tone: "grey",
    });
    expect(rowMark({ status: "waiting_approval", pending: 0 })).toEqual({
      shape: "none",
      tone: "grey",
    });
    expect(rowMark({ status: "waiting_input", pending: 0 })).toEqual({
      shape: "none",
      tone: "grey",
    });
  });
});
