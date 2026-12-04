import { afterEach, describe, expect, it, vi } from "vitest";
import { hasFinePointer } from "./pointer";

afterEach(() => vi.unstubAllGlobals());

describe("hasFinePointer", () => {
  it("queries (pointer: fine) and defaults to true when unavailable", () => {
    const queries: string[] = [];
    vi.stubGlobal("window", {
      matchMedia: (q: string) => {
        queries.push(q);
        return { matches: false };
      },
    });
    expect(hasFinePointer()).toBe(false);
    expect(queries).toEqual(["(pointer: fine)"]);

    vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
    expect(hasFinePointer()).toBe(true);
    vi.stubGlobal("window", {});
    expect(hasFinePointer()).toBe(true);
    vi.stubGlobal("window", undefined);
    expect(hasFinePointer()).toBe(true);
  });
});
