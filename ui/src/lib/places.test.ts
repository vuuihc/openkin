import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { en, zh } from "../i18n";
import { PLACE_IDS, placeById, placePath, PLACES, sidebarNavSections } from "./places";

function hasKey(catalog: unknown, path: string): boolean {
  const value = path.split(".").reduce<unknown>((cur, part) => (cur && typeof cur === "object" ? (cur as Record<string, unknown>)[part] : undefined), catalog);
  return typeof value === "string" && value.trim() !== "";
}

const NOT_A_PLACE = new Set(["/"]);

function appRoutes(): Map<string, boolean> {
  const file = fileURLToPath(new URL("../App.tsx", import.meta.url));
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = new Map<string, boolean>();
  const visit = (node: ts.Node) => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(source) === "Route") {
      let path: string | null = null;
      let redirects = false;
      for (const prop of node.attributes.properties) {
        if (!ts.isJsxAttribute(prop) || !prop.initializer) continue;
        const name = prop.name.getText(source);
        if (name === "path" && ts.isStringLiteral(prop.initializer)) path = prop.initializer.text;
        if (name === "element") redirects = /<Navigate/.test(prop.initializer.getText(source));
      }
      if (path !== null) out.set(path, redirects);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

describe("PLACES & sidebarNavSections", () => {
  it("defines unique rooted paths, matching PLACE_IDS, and en/zh labels", () => {
    expect(new Set(PLACES.map((p) => p.id)).size).toBe(PLACES.length);
    expect(PLACES.map((p) => p.id).sort()).toEqual([...PLACE_IDS].sort());
    expect(new Set(PLACES.map((p) => p.path)).size).toBe(PLACES.length);
    for (const place of PLACES) {
      expect(placeById(place.id).id).toBe(place.id);
      expect(placePath(place.id)).toBe(place.path);
      expect(place.path.startsWith("/")).toBe(true);
      expect(hasKey(en, place.labelKey)).toBe(true);
      expect(hasKey(zh, place.labelKey)).toBe(true);
    }
  });

  it("matches App.tsx routes (every non-redirect static page is listed, with no stale exemptions)", () => {
    const served = appRoutes();
    expect(served.size).toBeGreaterThan(5);
    const base = (p: string) => p.split("?")[0]!;
    expect(PLACES.filter((p) => !served.has(base(p.path)) || served.get(base(p.path)))).toEqual([]);

    const rows = new Set(PLACES.map((p) => p.path));
    const uncovered = [...served]
      .filter(([path, redirects]) => !path.includes(":") && path !== "*" && !redirects)
      .map(([path]) => path)
      .filter((path) => !rows.has(path) && !NOT_A_PLACE.has(path));
    expect(uncovered).toEqual([]);

    const stale = [...NOT_A_PLACE].filter((path) => !served.has(path) || served.get(path) === true || rows.has(path));
    expect(stale).toEqual([]);
  });

  it("renders sidebarNavSections in order with localized section labels", () => {
    const sections = sidebarNavSections();
    expect(sections.map((s) => s.id)).toEqual(["library", "operations"]);
    expect(sections[0]!.items.map((i) => i.id)).toEqual(["routines"]);
    expect(sections[1]!.items.map((i) => i.id)).toEqual(["agents", "settings"]);
    expect(sections.flatMap((s) => s.items.map((i) => i.id))).not.toContain("sessions");
    for (const s of sections) expect(hasKey(en, s.labelKey)).toBe(true);
  });
});
