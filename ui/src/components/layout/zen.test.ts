import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../../..", import.meta.url));
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const CHROME = [
  "src/components/layout/AreaNav.tsx",
  "src/components/layout/Sidebar.tsx",
  "src/components/layout/AppShell.tsx",
  "src/components/mobile/MobileHeader.tsx",
  "src/components/mobile/SessionsHeader.tsx",
  "src/components/layout/PanelSurface.tsx",
  "src/components/layout/SessionTabs.tsx",
  "src/components/layout/PhoneFooter.tsx",
].sort();

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (!SKIP_DIRS.has(entry)) walk(full);
      } else if (/\.(ts|tsx|js|jsx)$/.test(entry) && !/\.test\./.test(entry)) {
        out.push(full);
      }
    }
  };
  walk(join(UI, "src"));
  return out;
}

function stringsIn(source: string, fileName: string): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) out.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return out;
}

const sources = sourceFiles().map((file) => {
  const rel = relative(UI, file);
  const source = readFileSync(file, "utf8");
  const strings = stringsIn(source, rel);
  return { rel, source, classes: strings.flatMap((s) => s.split(/\s+/)) };
});

describe("zen", () => {
  it("hides exactly the chrome surfaces, keeps transient root state, and keeps top-level CSS rule", () => {
    expect(sources.filter((s) => s.classes.includes("kin-zen-hide")).map((s) => s.rel).sort()).toEqual(CHROME);
    expect(sources.filter((s) => s.classes.includes("kin-zen")).map((s) => s.rel)).toEqual(["src/components/layout/AppShell.tsx"]);
    expect(
      sources.flatMap(({ rel, classes }) =>
        classes.filter((w) => /zen/i.test(w) && w !== "kin-zen-hide" && w !== "kin-zen").map((w) => `${rel}: ${w}`),
      ),
    ).toEqual([]);

    const css = readFileSync(join(UI, "src/index.css"), "utf8");
    expect(css).toMatch(/\.kin-zen\s+\.kin-zen-hide\s*\{[^}]*display:\s*none/);
    const before = css.slice(0, css.search(/\.kin-zen\s+\.kin-zen-hide/));
    expect((before.match(/\{/g) ?? []).length).toBe((before.match(/\}/g) ?? []).length);

    const shell = sources.find((s) => s.rel === "src/components/layout/AppShell.tsx")?.source ?? "";
    expect(/setZen\s*\(\s*\(?v/.test(shell)).toBe(true);
    expect(/e\.key\s*===\s*"\."/.test(shell)).toBe(true);
    expect(/zen\s*\?\s*"kin-zen"/.test(shell)).toBe(true);
  });
});
