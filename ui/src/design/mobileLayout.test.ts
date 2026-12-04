import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import type { AtRule } from "postcss";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const css = readFileSync(`${UI}/src/index.css`, "utf8");

function typeFloorBlock(): AtRule {
  const blocks: AtRule[] = [];
  postcss.parse(css).walkAtRules("media", (r) => {
    if (r.params.replace(/\s+/g, " ").trim() === "(pointer: coarse)") blocks.push(r);
  });
  const block = blocks.find((media) => {
    let found = false;
    media.walkDecls("font-size", (d) => { if (d.value.trim() === "16px") found = true; });
    return found;
  });
  if (!block) throw new Error("index.css has no coarse-pointer 16px type floor");
  return block;
}

function declarations(selector: string): Map<string, string> {
  const out = new Map<string, string>();
  postcss.parse(css).walkRules((rule) => {
    if (rule.selector.split(",").map((p) => p.trim()).includes(selector)) {
      rule.walkDecls((decl) => { out.set(decl.prop.trim(), decl.value.trim()); });
    }
  });
  return out;
}

function typeFloorSelectors(): string {
  const selectors: string[] = [];
  typeFloorBlock().walkRules((rule) => { selectors.push(rule.selector.replace(/\s+/g, " ")); });
  return selectors.join("\n");
}

describe("touch type floor & layout backstop", () => {
  it("raises text controls to 16px on coarse pointers without touching non-text controls or .touch-lg", () => {
    const joined = typeFloorSelectors();
    const parts = joined.split(",").map((p) => p.trim()).filter(Boolean);
    expect(parts.some((p) => p.startsWith(":root input:not("))).toBe(true);
    for (const sel of [":root select", ":root textarea", ':root [contenteditable="true"]']) expect(parts).toContain(sel);
    for (const type of ["checkbox", "radio", "range", "file", "color"]) expect(joined).toContain(`[type="${type}"]`);
    expect(joined).not.toContain(".touch-lg");
    for (const part of parts) expect(part).toMatch(/^:root /);
    expect(parts.find((p) => p.startsWith(":root input"))?.match(/:not\(/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
  });

  it("clips overflow-x and caps max-width at 100%", () => {
    for (const sel of ["html", "body"]) expect(declarations(sel).get("overflow-x")).toBe("clip");
    for (const sel of ["html", "body", "#root"]) expect(declarations(sel).get("max-width")).toBe("100%");
  });
});

describe("touch-lg wiring, compact controls & login focus", () => {
  it.each([
    ["components/layout/AppShell.tsx", /className=\{`touch-lg /],
    ["components/AccountScreen.tsx", /className="touch-lg /],
    ["components/ConnectScreen.tsx", /className="touch-lg /],
  ] as [string, RegExp][])("keeps touch-lg on %s's root", (file, onRoot) => {
    expect(readFileSync(`${UI}/src/${file}`, "utf8")).toMatch(onRoot);
  });

  it("never outranks the touch floor with an important class", () => {
    const IMPORTANT = /(?:^|[\s"'`])(![\[-]?[a-z][^\s"'`]*)/g;
    const LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
    const NOT_A_CLASS = /[A-Z(){};,=<>|&$]|[a-z]\.[a-z]/;
    const importantIn = (source: string) =>
      [...source.matchAll(LITERAL)].flatMap(([lit]) =>
        [...lit.matchAll(IMPORTANT)].filter((m) => !NOT_A_CLASS.test(m[1].slice(1))).map((m) => m[1]),
      );
    const stripComments = (source: string) => {
      let out = "", quote: '"' | "'" | "`" | null = null;
      for (let i = 0; i < source.length; ) {
        const c = source[i], next = source[i + 1] ?? "";
        if (quote) {
          if (c === "\\") { out += c + next; i += 2; }
          else { if (c === quote || (c === "\n" && quote !== "`")) quote = null; out += c; i++; }
        } else if (c === "/" && next === "/") { while (i < source.length && source[i] !== "\n") i++; }
        else if (c === "/" && next === "*") { i += 2; while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++; i += 2; }
        else { if (c === '"' || c === "'" || c === "`") quote = c; out += c; i++; }
      }
      return out;
    };

    expect(importantIn(stripComments('const c = "!hidden !-mt-4 ![min-height:0px] !min-h-0";'))).toEqual(["!hidden", "!-mt-4", "![min-height:0px]", "!min-h-0"]);
    expect(importantIn(stripComments("// (`taskTitles.ts`) then\nconst live = task.cwd || !terminal ? a : b;"))).toEqual([]);
    expect(importantIn('"block md:min-h-0"')).toEqual([]);
    expect(importantIn("if (!path.trim && a !== b) return;")).toEqual([]);
    expect(importantIn("`x ${!ready && y}`")).toEqual([]);

    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
          for (const hit of importantIn(stripComments(readFileSync(p, "utf8")))) offenders.push(`${p.replace(`${UI}/src/`, "")}: ${hit}`);
        }
      }
    };
    walk(`${UI}/src`);
    expect(offenders).toEqual([]);
  });

  it("never auto-focuses a login field unconditionally", () => {
    const source = readFileSync(`${UI}/src/components/AccountScreen.tsx`, "utf8");
    expect(source.match(/\bautoFocus\b(?!=\{)/g) ?? []).toHaveLength(0);
    const expressions = source.match(/autoFocus=\{[^}]*\}/g) ?? [];
    expect(expressions.length).toBeGreaterThan(0);
    for (const expr of expressions) expect(expr).toContain("focusOnMount");
    expect(source).toContain("hasFinePointer()");
  });
});
