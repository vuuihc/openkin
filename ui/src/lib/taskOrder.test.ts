// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { applyTaskOrder, clearBucketOrder, getTaskOrder, setBucketOrder } from "./taskOrder";

const rows = (...keys: string[]) => keys.map((key, at) => ({ key, at }));
const row = (key: string, at: number) => ({ key, at });

beforeEach(() => localStorage.clear());

describe("taskOrder", () => {
  it("applies stored order, keeps unseen newer rows ahead and older behind, and drops stale ids", () => {
    expect(applyTaskOrder(rows("a", "b", "c", "new"), ["c", "a", "b"])).toEqual([
      row("new", 3), row("c", 2), row("a", 0), row("b", 1),
    ]);
    expect(applyTaskOrder([row("a", 30), row("old", 5), row("new", 40), row("b", 20)], ["b", "a"])).toEqual([
      row("new", 40), row("b", 20), row("a", 30), row("old", 5),
    ]);
    expect(applyTaskOrder(rows("a", "c"), ["c", "gone", "a"])).toEqual([row("c", 1), row("a", 0)]);
    expect(applyTaskOrder(rows("a", "b"), undefined)).toEqual(rows("a", "b"));
  });

  it("persists, clears per bucket, and tolerates corrupt storage", () => {
    for (const [raw, want] of [
      ["not json", {}],
      [JSON.stringify(["a"]), {}],
      [JSON.stringify({ "/work/a": "nope" }), {}],
      [JSON.stringify({ "/work/a": [1, "a", null, "b"] }), { "/work/a": ["a", "b"] }],
    ] as const) {
      localStorage.setItem("kin_task_order", raw);
      expect(getTaskOrder()).toEqual(want);
    }
    setBucketOrder("/work/a", ["a1", "a2"]);
    setBucketOrder("/work/b", ["b1"]);
    clearBucketOrder("/work/a");
    expect(getTaskOrder()).toEqual({ "/work/b": ["b1"] });
  });
});
