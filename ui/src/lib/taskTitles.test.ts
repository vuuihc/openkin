// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getLocalTaskTitles, setLocalTaskTitle, subscribeTaskTitles } from "./taskTitles";

describe("taskTitles", () => {
  beforeEach(() => localStorage.clear());

  it("stores trimmed titles, deletes blank titles, and tolerates malformed storage", () => {
    expect(setLocalTaskTitle("t1", "  Ship the build  ")).toEqual({ t1: "Ship the build" });
    expect(getLocalTaskTitles()).toEqual({ t1: "Ship the build" });
    setLocalTaskTitle("t1", "Ship it");
    setLocalTaskTitle("t2", "Fix test");
    expect(getLocalTaskTitles()).toEqual({ t1: "Ship it", t2: "Fix test" });

    expect(setLocalTaskTitle("t1", "   ")).toEqual({ t2: "Fix test" });
    expect(setLocalTaskTitle("t2", "")).toEqual({});
    expect(setLocalTaskTitle("missing", "")).toEqual({});

    for (const [raw, want] of [
      ["not json", {}],
      [JSON.stringify(["t1"]), {}],
      [JSON.stringify({ t1: 42, t2: "Kept" }), { t2: "Kept" }],
    ] as const) {
      localStorage.setItem("kin_task_titles", raw);
      expect(getLocalTaskTitles()).toEqual(want);
    }
  });

  it("notifies listeners on writes and matching storage events until unsubscribed", () => {
    const seen = vi.fn();
    const leave = subscribeTaskTitles(seen);
    try {
      setLocalTaskTitle("t1", "Ship it");
      expect(seen).toHaveBeenCalledTimes(1);
      expect(getLocalTaskTitles()).toEqual({ t1: "Ship it" });
      window.dispatchEvent(new StorageEvent("storage", { key: "kin_task_titles" }));
      window.dispatchEvent(new StorageEvent("storage", { key: "kin_other" }));
      expect(seen).toHaveBeenCalledTimes(2);
    } finally {
      leave();
    }
    setLocalTaskTitle("t2", "Ship that");
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("returns the updated map even if localStorage write throws", () => {
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    try {
      expect(setLocalTaskTitle("t1", "Ship it")).toEqual({ t1: "Ship it" });
      expect(getLocalTaskTitles()).toEqual({});
    } finally {
      refuse.mockRestore();
    }
  });
});
