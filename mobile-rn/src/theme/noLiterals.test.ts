import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "@jest/globals";

const MOBILE_ROOT = path.resolve(__dirname, "../..");
const COLOUR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$|^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/;
const QUOTED_COLOUR = /(["'`])([^"'`]*)\1/g;

export type Hit = { file: string; line: number; value: string };

export function scanned(relativePath: string): boolean {
  const normal = relativePath.split(path.sep).join("/");
  return /\.(ts|tsx)$/.test(normal) && !normal.startsWith("src/theme/") && !/\.test\./.test(normal);
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

export function scanText(file: string, text: string): Hit[] {
  return [...text.matchAll(QUOTED_COLOUR)].flatMap((match) =>
    COLOUR.test(match[2]!)
      ? [{ file, line: text.slice(0, match.index ?? 0).split("\n").length, value: match[2]! }]
      : [],
  );
}

export function scan(root: string = MOBILE_ROOT): Hit[] {
  return [...walk(path.join(root, "src")), ...walk(path.join(root, "app"))].flatMap((full) => {
    const relative = path.relative(root, full);
    return scanned(relative) ? scanText(relative, fs.readFileSync(full, "utf8")) : [];
  });
}

describe("KIN-MOBILE-002 R1b colour literal guard", () => {
  it("KIN-MOBILE-002 R1b: no screen or app file spells a colour", () => {
    const hits = scan();
    expect({ count: hits.length, hits: hits.map((h) => `${h.file}:${h.line} ${h.value}`).join("\n") }).toEqual({ count: 0, hits: "" });
  });

  it("KIN-MOBILE-002 R1b: catches a colour in a style object and ignores issue numbers in comments", () => {
    expect(scanText("src/screens/fixture.tsx", 'const styles = StyleSheet.create({\n  row: { backgroundColor: "#1d1d1d" },\n});')).toEqual([
      { file: "src/screens/fixture.tsx", line: 2, value: "#1d1d1d" },
    ]);
    expect(scanText("src/screens/fixture.tsx", " * an open round belongs to the thinking row (#779, TASTE 15), and")).toEqual([]);
  });

  it("KIN-MOBILE-002 R1b: the token module is the one file allowed to spell the palette", () => {
    expect(scanned("src/theme/tokens.ts")).toBe(false);
    expect(scanned("src/screens/ConversationList.tsx")).toBe(true);
  });
});
