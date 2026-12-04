import { describe, expect, it } from "vitest";
import { directoryLabel, directoryOptions } from "./routineDirectories";

describe("routineDirectories", () => {
  it("labels directories by tail segment and disambiguates collisions with minimal suffix", () => {
    expect([directoryLabel("/work/alpha"), directoryLabel("/work/alpha/"), directoryLabel("/"), directoryLabel("   ")]).toEqual([
      "alpha",
      "alpha",
      "/",
      "",
    ]);
    expect(directoryOptions(["/work/beta", " /work/alpha ", "/work/alpha", ""])).toEqual([
      { id: "/work/alpha", label: "alpha" },
      { id: "/work/beta", label: "beta" },
    ]);
    expect(directoryOptions(["alpha/one", "beta/one"])).toEqual([
      { id: "alpha/one", label: "alpha/one" },
      { id: "beta/one", label: "beta/one" },
    ]);
    expect(directoryOptions(["/a/x/one", "/b/x/one", "/c/two"])).toEqual([
      { id: "/a/x/one", label: "a/x/one" },
      { id: "/b/x/one", label: "b/x/one" },
      { id: "/c/two", label: "two" },
    ]);
    expect(directoryOptions(["/z/alpha", "/a/beta"]).map((o) => o.label)).toEqual(["alpha", "beta"]);
  });
});
