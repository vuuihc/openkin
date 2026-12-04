import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeSessionTab,
  MAX_SESSION_TABS,
  moveSessionTab,
  neighbourTab,
  openSessionTab,
  readSessionTabs,
  tabStopId,
  writeSessionTabs,
} from "./sessionTabs";

const store = new Map<string, string>();
const localStorageMock = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
};
vi.stubGlobal("localStorage", localStorageMock);
afterEach(() => store.clear());

describe("sessionTabs operations", () => {
  it("opens, caps at MAX_SESSION_TABS, and closes without redundant array copies", () => {
    const order = ["a", "b"];
    expect(openSessionTab(order, "c")).toEqual(["a", "b", "c"]);
    expect(openSessionTab(order, "b")).toBe(order);
    expect(openSessionTab(order, "")).toBe(order);

    const full = Array.from({ length: MAX_SESSION_TABS }, (_, i) => `t${i}`);
    const next = openSessionTab(full, "new");
    expect(next).toHaveLength(MAX_SESSION_TABS);
    expect([next[0], next[next.length - 1]]).toEqual(["t1", "new"]);

    expect(closeSessionTab(["a", "b"], "a")).toEqual(["b"]);
    expect(closeSessionTab(order, "z")).toBe(order);
    expect(closeSessionTab(order, "")).toBe(order);
  });

  it("moves, wraps, preserves identity on no-op, and picks neighbours/tab stops", () => {
    expect(moveSessionTab(["a", "b", "c"], "b", 1)).toEqual(["a", "c", "b"]);
    expect(moveSessionTab(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveSessionTab(["a", "b", "c"], "c", 1)).toEqual(["c", "a", "b"]);
    expect(moveSessionTab(["a", "b", "c"], "a", -1)).toEqual(["b", "c", "a"]);

    const one = ["a"];
    const three = ["a", "b", "c"];
    expect(moveSessionTab(one, "a", 1)).toBe(one);
    expect(moveSessionTab(three, "z", 1)).toBe(three);
    expect(moveSessionTab(three, "b", 0)).toBe(three);

    let rolling = ["a", "b", "c", "d"];
    for (const delta of [1, 1, -1, 1]) {
      rolling = moveSessionTab(rolling, "b", delta);
      expect([...rolling].sort()).toEqual(["a", "b", "c", "d"]);
    }

    expect([neighbourTab(["a", "b", "c"], "a"), neighbourTab(["a", "b", "c"], "c"), neighbourTab(["a"], "a"), neighbourTab([], "a"), neighbourTab(["a", "b"], "z")]).toEqual([
      "b", "b", null, null, "a",
    ]);
    expect([tabStopId(["a", "b", "c"], "b"), tabStopId(["a", "b", "c"], null), tabStopId(["a", "b"], "gone"), tabStopId([], null), tabStopId([], "a")]).toEqual([
      "b", "a", "a", null, null,
    ]);
  });

  it("persists, deduplicates, caps, and survives malformed or throwing storage", () => {
    writeSessionTabs(["a", "b"]);
    expect(readSessionTabs()).toEqual(["a", "b"]);

    for (const raw of ["not json", '"a string"', "{}", "null"]) {
      store.set("kin.sessionTabs.v1", raw);
      expect(readSessionTabs()).toEqual([]);
    }
    store.set("kin.sessionTabs.v1", JSON.stringify(["a", "", "a", 7, null, "b"]));
    expect(readSessionTabs()).toEqual(["a", "b"]);

    store.set("kin.sessionTabs.v1", JSON.stringify(Array.from({ length: MAX_SESSION_TABS + 4 }, (_, i) => `t${i}`)));
    const capped = readSessionTabs();
    expect(capped).toHaveLength(MAX_SESSION_TABS);
    expect(capped[0]).toBe("t4");

    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    });
    expect(readSessionTabs()).toEqual([]);
    expect(() => writeSessionTabs(["a"])).not.toThrow();
    vi.stubGlobal("localStorage", localStorageMock);
  });
});
