// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { getPinnedTaskIds, setTaskPinned } from "./taskPins";

describe("taskPins", () => {
  beforeEach(() => localStorage.clear());

  it("pins/unpins in insertion order without duplicates and tolerates corrupt storage", () => {
    expect(getPinnedTaskIds()).toEqual([]);
    expect(setTaskPinned("t1", true)).toEqual(["t1"]);
    expect(setTaskPinned("t2", true)).toEqual(["t1", "t2"]);
    expect(setTaskPinned("t1", true)).toEqual(["t1", "t2"]);
    expect(setTaskPinned("t1", false)).toEqual(["t2"]);
    expect(setTaskPinned("t2", false)).toEqual([]);

    for (const bad of ["not json", JSON.stringify({ id: "x" })]) {
      localStorage.setItem("kin_pinned_tasks", bad);
      expect(getPinnedTaskIds()).toEqual([]);
    }
  });
});
