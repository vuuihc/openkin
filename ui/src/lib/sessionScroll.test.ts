import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSessionScroll, getSessionScroll, setSessionScroll } from "./sessionScroll";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
});
afterEach(() => store.clear());

describe("sessionScroll", () => {
  it("stores, clears per task, and ignores invalid task ids or negative offsets", () => {
    expect(getSessionScroll("t1")).toBeNull();
    setSessionScroll("t1", 420);
    setSessionScroll("t2", 12);
    expect([getSessionScroll("t1"), getSessionScroll("t2")]).toEqual([420, 12]);

    clearSessionScroll("t1");
    expect(getSessionScroll("t1")).toBeNull();
    setSessionScroll("t1", -1);
    setSessionScroll("", 10);
    expect([getSessionScroll("t1"), getSessionScroll("")]).toEqual([null, null]);
  });
});
