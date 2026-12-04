import { describe, expect, it } from "vitest";
import { projectLabel, shortPath, toAbsoluteWorkspacePath, toWorkspaceRelativePath } from "./paths";

describe("paths", () => {
  it.each([
    ["/Users/me/proj", "src/main.ts", "/Users/me/proj/src/main.ts"],
    ["/Users/me/proj/", "a/b", "/Users/me/proj/a/b"],
    ["/Users/me/proj", ".", "/Users/me/proj"],
    ["/Users/me/proj", null, "/Users/me/proj"],
    ["/Users/me/proj", "../etc/passwd", null],
    ["/Users/me/proj", "/etc/passwd", null],
  ])("toAbsoluteWorkspacePath(%s, %s) -> %s", (root, rel, want) => {
    expect(toAbsoluteWorkspacePath(root, rel)).toBe(want);
  });

  it("computes relative path, project label, and shortened path", () => {
    expect(toWorkspaceRelativePath("/Users/me/proj", "/Users/me/proj/src/a.ts")).toBe("src/a.ts");
    expect(projectLabel("/Users/me/my-app")).toBe("my-app");
    expect(shortPath("/a/b/c/d/e/f/g", 12).length).toBeLessThanOrEqual(14);
  });
});
