import { describe, expect, it } from "vitest";
import { appendProjectRoot, makeProjectRootDefault, normalizeProjectRoots, removeProjectRoot } from "./projectRoots";

describe("projectRoots", () => {
  it("normalizes, deduplicates, reorders default without mutating, appends, and removes cleanly", () => {
    expect(normalizeProjectRoots(["  /work/a  ", "", "   ", "/work/b", "/work/a", "/work/b "])).toEqual([
      "/work/a",
      "/work/b",
    ]);

    const roots = ["/work/a", "/work/b", "/work/c"];
    expect(makeProjectRootDefault(roots, "/work/c")).toEqual(["/work/c", "/work/a", "/work/b"]);
    expect(makeProjectRootDefault(roots, "/work/a")).toEqual(roots);
    expect(makeProjectRootDefault(roots, "/work/ghost")).toEqual(roots);
    expect(roots).toEqual(["/work/a", "/work/b", "/work/c"]);

    expect(removeProjectRoot(["/work/a"], "/work/a")).toEqual([]);
    expect(removeProjectRoot([], "/work/a")).toEqual([]);
    expect(removeProjectRoot(["/work/a", "/work/b"], "/work/ghost")).toEqual(["/work/a", "/work/b"]);

    expect(appendProjectRoot(["/work/a", "/work/b"], "/work/c")).toEqual({ roots: ["/work/a", "/work/b", "/work/c"], duplicate: false });
    expect(appendProjectRoot(["/work/a", "/work/b"], "  /work/a  ")).toEqual({ roots: ["/work/a", "/work/b"], duplicate: true });
    expect(appendProjectRoot(["/work/a", "/work/b"], "   ")).toEqual({ roots: ["/work/a", "/work/b"], duplicate: false });
  });
});
