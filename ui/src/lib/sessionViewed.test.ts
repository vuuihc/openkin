import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearSessionViewed,
  getViewedSessionIds,
  isSessionViewed,
  markSessionViewed,
  sessionStatusDotClass,
} from "./sessionViewed";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
});
afterEach(() => store.clear());

describe("sessionStatusDotClass", () => {
  it.each([
    ["running", false, "bg-kin-blue animate-pulse"],
    ["queued", false, "bg-kin-blue animate-pulse"],
    ["waiting_approval", false, "bg-kin-orange"],
    ["waiting_approval", true, "bg-kin-orange"],
    ["succeeded", false, "bg-kin-green"],
    ["succeeded", true, null],
    ["failed", false, "bg-kin-red"],
    ["failed", true, "bg-kin-red"],
    ["canceled", false, null],
  ] as const)("status=%s viewed=%s -> %s", (status, viewed, want) => {
    expect(sessionStatusDotClass(status, viewed)).toBe(want);
  });
});

describe("viewed session tracking", () => {
  it("marks idempotently and clears cleanly", () => {
    expect(isSessionViewed("t1")).toBe(false);
    markSessionViewed("t1", 1000);
    markSessionViewed("t1", 2000);
    expect(isSessionViewed("t1")).toBe(true);
    expect(getViewedSessionIds()).toEqual(["t1"]);

    clearSessionViewed("t1");
    clearSessionViewed("t1");
    expect(isSessionViewed("t1")).toBe(false);
    expect(getViewedSessionIds()).toEqual([]);
  });
});
