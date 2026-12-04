// @vitest-environment jsdom
import { StrictMode } from "react";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { render } from "@testing-library/react";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { panelColumnCount, panelOpenCount } from "../../lib/panelPresence";
import PanelSurface from "./PanelSurface";

const UI = resolve(process.cwd());
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const ALLOWED = new Map([["src/components/layout/PanelSurface.tsx", "the one session surface"]]);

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

function spells(source: string, fileName: string, shape: (classes: string) => boolean): boolean {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const literal = (node: ts.Node): string | null =>
    ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node)
      ? node.text
      : null;
  const strings: string[] = [];
  const classLists: string[] = [];
  const lists = (node: ts.Node): string[] => {
    const text = literal(node);
    if (text !== null) return [text];
    if (ts.isTemplateExpression(node)) {
      return [node.head.text + node.templateSpans.map((s) => (literal(s.expression) ?? "") + s.literal.text).join("")];
    }
    if (ts.isArrayLiteralExpression(node)) {
      const items = node.elements.map(literal);
      if (items.every((el) => el !== null)) return [items.join(" ")];
    }
    return node.getChildren(file).flatMap(lists);
  };
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) strings.push(node.text);
    if (ts.isJsxAttribute(node) && node.name.getText(file) === "className" && node.initializer) {
      classLists.push(...lists(node.initializer));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return strings.some(shape) || classLists.some(shape);
}

const isSurface = (c: string) => /(^|\s)inset-0(\s|$)/.test(c) && /(^|\s)z-40(\s|$)/.test(c);
const isColumn = (c: string) => /(^|\s)([a-z0-9-]+:)?w-\[380px\](\s|$)/.test(c);

describe("PanelSurface boundaries & presence", () => {
  it("is the only file spelling full-bleed surface or 380px panel column", () => {
    const files = sourceFiles();
    const surfaceOffenders = files
      .filter((f) => !ALLOWED.has(relative(UI, f)) && spells(readFileSync(f, "utf8"), f, isSurface))
      .map((f) => relative(UI, f));
    const colOffenders = files
      .filter((f) => !ALLOWED.has(relative(UI, f)) && spells(readFileSync(f, "utf8"), f, isColumn))
      .map((f) => relative(UI, f));
    expect(surfaceOffenders).toEqual([]);
    expect(colOffenders).toEqual([]);

    for (const rel of ALLOWED.keys()) {
      const src = readFileSync(join(UI, rel), "utf8");
      expect(spells(src, rel, isSurface)).toBe(true);
      expect(spells(src, rel, isColumn)).toBe(true);
    }

    expect(spells('<div className={["absolute","inset-0","z-40"].join(" ")} />', "a.tsx", isSurface)).toBe(true);
    expect(spells('<div className={`absolute inset-0 z-${40}`} />', "a.tsx", isSurface)).toBe(true);
    expect(spells('<div className={on ? "inset-0" : "z-40"} />', "a.tsx", isSurface)).toBe(false);
    expect(spells('<div className="lg:w-[380px]" />', "a.tsx", isColumn)).toBe(true);
    expect(spells('<div className="w-64 lg:w-96" />', "a.tsx", isColumn)).toBe(false);
  });

  it("tracks open and column presence across mount, hidden toggle, and StrictMode", () => {
    const { rerender, unmount } = render(<PanelSurface label="Files" shape="column">body</PanelSurface>);
    expect(panelOpenCount()).toBe(1);
    expect(panelColumnCount()).toBe(1);

    rerender(<PanelSurface label="Files" shape="column" hidden>body</PanelSurface>);
    expect(panelOpenCount()).toBe(0);
    expect(panelColumnCount()).toBe(0);

    rerender(<PanelSurface label="Files" hidden={false}>body</PanelSurface>);
    expect(panelOpenCount()).toBe(1);
    expect(panelColumnCount()).toBe(0);
    unmount();
    expect(panelOpenCount()).toBe(0);

    const strict = render(<StrictMode><PanelSurface label="Files">body</PanelSurface></StrictMode>);
    expect(panelOpenCount()).toBe(1);
    strict.unmount();
    expect(panelOpenCount()).toBe(0);
  });
});
