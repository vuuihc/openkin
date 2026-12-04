import { describe, expect, it } from "vitest";
import { dropSearchParam, parseWorkspaceLink, patchWorkspaceLink } from "./workspaceDeepLink";

describe("parseWorkspaceLink", () => {
  it.each([
    ["", null],
    ["?focus=ap-1", null],
    ["?panel=publish", null],
    ["?panel=junk&file=src/a.ts", null],
    ["?panel=", null],
    ["?panel=files", { panel: "files", file: null, explicit: true }],
    ["?panel=files&file=src/a.ts", { panel: "files", file: "src/a.ts", explicit: true }],
    ["?file=src/a.ts", { panel: "files", file: null, explicit: false }],
    ["?panel=pr", { panel: "pr", file: null, explicit: true }],
    ["?panel=pr&file=src/a.ts", { panel: "pr", file: "src/a.ts", explicit: true }],
    ["?panel=pr&file=..%2F..%2Fetc%2Fpasswd", { panel: "pr", file: null, explicit: true }],
  ])("parseWorkspaceLink(%s)", (search, want) => {
    expect(parseWorkspaceLink(search)).toEqual(want);
  });

  it("validates repo-relative file paths strictly", () => {
    const badDecoded = [
      "/etc/passwd", "//host/x", "\\\\host\\share", "C:\\x", "C:/x", "https://x/y",
      "../x", "a/../../x", "a\\..\\b", "a//b", "./x", "src/", "a\u0000b", "a\nb", " leading.ts", "", ".", "..",
    ];
    for (const p of badDecoded) {
      const s = `?panel=files&file=${encodeURIComponent(p)}`;
      expect(parseWorkspaceLink(s), p).toEqual({ panel: "files", file: null, explicit: true });
      expect(patchWorkspaceLink(s, { panel: "files", file: null }), p).toBe("?panel=files");
    }
    for (const raw of ["%2e%2e%2fx", "..%2Fx", "%zz", "src%2F..%2Fb"]) {
      expect(parseWorkspaceLink(`?panel=files&file=${raw}`), raw).toEqual({ panel: "files", file: null, explicit: true });
    }
    for (const p of ["src/a.ts", "docs/x.md", "a/b/c.ts", "src/a b.ts", "src/ünïcode.ts"]) {
      expect(parseWorkspaceLink(`?panel=files&file=${encodeURIComponent(p)}`), p).toEqual({
        panel: "files",
        file: p,
        explicit: true,
      });
    }
  });
});

describe("patchWorkspaceLink & dropSearchParam", () => {
  it.each([
    ["?focus=ap-1&panel=files&file=src/a%20b.ts&z=1", { panel: "files", file: "src/c.ts" }, "?focus=ap-1&panel=files&file=src/c.ts&z=1"],
    ["?focus=ap-1&panel=files&file=src/a%20b.ts&z=1", { panel: "files", file: "src/a b.ts" }, "?focus=ap-1&panel=files&file=src/a%20b.ts&z=1"],
    ["?panel=files&file=src%2Fa%20b.ts", { panel: "files", file: "src/a b.ts" }, "?panel=files&file=src%2Fa%20b.ts"],
    ["?focus=ap-1&panel=files&file=src/a%20b.ts&z=1", null, "?focus=ap-1&z=1"],
    ["?a=1+2&panel=files&file=src/a.ts", { panel: "files", file: "src/b.ts" }, "?a=1+2&panel=files&file=src/b.ts"],
    ["?z=1", { panel: "files", file: "src/a b.ts" }, "?z=1&panel=files&file=src/a%20b.ts"],
    ["?panel=files&file=../../etc/passwd&z=1", { panel: "files", file: null }, "?panel=files&z=1"],
    ["?z=1&panel=pr", null, "?z=1"],
    ["?panel=pr", null, ""],
    ["?z=1&panel=pr&file=notes.md", null, "?z=1"],
    ["?panel=pr&file=src/a%20b.ts", null, ""],
    ["?focus=ap-1&panel=files&file=src/a%20b.ts&z=1", { panel: "pr", file: null }, "?focus=ap-1&panel=pr&file=src/a%20b.ts&z=1"],
    ["?focus=ap-1", { panel: "pr", file: null }, "?focus=ap-1&panel=pr"],
    ["?panel=publish&z=1", { panel: "pr", file: null }, "?panel=publish&z=1"],
    ["?panel=publish&z=1", null, "?panel=publish&z=1"],
    ["?panel=publish&z=1", { panel: "files", file: null }, "?panel=publish&z=1"],
  ] as const)("patchWorkspaceLink(%s)", (search, next, want) => {
    expect(patchWorkspaceLink(search, next)).toBe(want);
  });

  it.each([
    ["?file=src/a.ts", "file", ""],
    ["?focus=ap-1&file=src/a.ts", "file", "?focus=ap-1"],
    ["?focus=ap-1&panel=files&file=src/a%20b.ts&z=1", "focus", "?panel=files&file=src/a%20b.ts&z=1"],
    ["?focus=ap-1", "focus", ""],
    ["?z=1+2&focus=x", "focus", "?z=1+2"],
    ["?z=1+2", "focus", "?z=1+2"],
    ["", "focus", ""],
  ])("dropSearchParam(%s, %s) -> %s", (search, key, want) => {
    expect(dropSearchParam(search, key)).toBe(want);
  });
});
