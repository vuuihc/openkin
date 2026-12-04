import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import postcss from "postcss";
import type { AtRule, Container, Document } from "postcss";
import { compile } from "tailwindcss";
import type { Config } from "tailwindcss";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../../..", import.meta.url));
const BASE = join(UI, "src");
const require = createRequire(join(UI, "package.json"));
const jiti = createJiti(join(UI, "tailwind.config.ts"));
const source = (path: string) => readFileSync(`${UI}/${path}`, "utf8");

function stringsIn(path: string): string[] {
  const out: string[] = [];
  const file = ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) out.push(node.text);
    else if (ts.isTemplateExpression(node)) {
      out.push(node.head.text);
      for (const span of node.templateSpans) out.push(span.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

const classTokens = (path: string) => stringsIn(path).flatMap((v) => v.split(/\s+/)).filter(Boolean);
const SAFE_CONSUMERS = [
  "src/components/layout/AppShell.tsx",
  "src/pages/TaskDetailPage.tsx",
  "src/components/mobile/MobileHeader.tsx",
  "src/components/mobile/SessionsHeader.tsx",
];
const usedSafeTokens = () => [
  ...new Set(SAFE_CONSUMERS.flatMap(classTokens).filter((t) => /^(?:[a-z0-9-]+:)*pt-safe$/.test(t))),
];
const selectorFor = (token: string) => `.${token.replace(/:/g, "\\:")}`;

let generated: Promise<string> | undefined;
const generatedCss = () =>
  (generated ??= (async () => {
    const compiler = await compile(readFileSync(join(BASE, "index.css"), "utf8"), {
      base: BASE,
      loadStylesheet: async (id: string, base: string) => {
        const file = id === "tailwindcss" ? require.resolve("tailwindcss/index.css") : id.startsWith(".") ? resolve(base, id) : require.resolve(id);
        return { path: file, base: dirname(file), content: readFileSync(file, "utf8") };
      },
      loadModule: async (id: string, base: string) => {
        const file = id.startsWith(".") ? resolve(base, id) : require.resolve(id);
        const loaded = (await jiti.import(file)) as Config | { default: Config };
        return { path: file, base: dirname(file), module: "default" in loaded ? loaded.default : loaded };
      },
    });
    return compiler.build([...new Set(["pt-safe", "md:pt-safe", "max-md:pt-safe", ...usedSafeTokens()])]);
  })());

function rules(css: string, selector: string) {
  const found: Array<{ atRules: string[]; text: string }> = [];
  postcss.parse(css).walkRules((rule) => {
    if (rule.selector !== selector) return;
    const atRules: string[] = [];
    for (let p: Container | Document | undefined = rule.parent; p; p = p.parent) {
      const atRule = p as AtRule;
      if (atRule.type === "atrule" && atRule.name !== "layer") atRules.unshift(`@${atRule.name} ${atRule.params}`.trim());
    }
    found.push({ atRules, text: rule.toString() });
  });
  return found;
}

describe("top safe-area inset ownership & CSS", () => {
  it("keeps desktop, phone bar, TaskDetailPage, and PanelSurface inset ownership consistent", () => {
    expect(classTokens("src/components/layout/AppShell.tsx")).toContain("md:pt-safe");
    expect(classTokens("src/components/layout/AppShell.tsx")).toContain("max-md:pt-safe");
    const bare = stringsIn("src/components/layout/AppShell.tsx").filter((v) => v.split(/\s+/).includes("pt-safe"));
    expect(bare.length).toBeGreaterThan(0);
    for (const v of bare) expect(v.split(/\s+/)).toContain("md:hidden");

    const pageTokens = classTokens("src/pages/TaskDetailPage.tsx");
    expect(pageTokens).not.toContain("pt-safe");
    expect(pageTokens.filter((t) => t === "max-md:pt-safe").length).toBeGreaterThanOrEqual(3);

    const pagePath = "src/pages/TaskDetailPage.tsx";
    const file = ts.createSourceFile(pagePath, source(pagePath), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const yielded: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isConditionalExpression(node) && node.whenFalse.getText(file).replace(/\s+/g, "") === '"max-md:pt-safe"') {
        yielded.push(node.condition.getText(file).replace(/\s+/g, " "));
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    expect(yielded).toEqual(['wsStatus === "disconnected"', 'wsStatus === "disconnected"', 'wsStatus === "disconnected"']);
    expect(source(pagePath).match(/topInset=\{wsStatus !== "disconnected"\}/g)).toHaveLength(2);
    expect(source("src/components/task/TaskHeader.tsx")).toMatch(/topInset=\{topInset\}/);
    expect(source("src/components/task/TaskPanels.tsx")).toMatch(/topInset=\{topInset\}/);
    expect(source("src/components/layout/PanelSurface.tsx")).toMatch(/topInset = true/);
    expect(source("src/components/layout/PanelSurface.tsx")).toMatch(/topInset \? "panel-top-inset" : ""/);
    expect(source("src/components/mobile/MobileHeader.tsx")).toMatch(/topInset\?: boolean/);
    expect(classTokens("src/components/mobile/MobileHeader.tsx")).toEqual(expect.arrayContaining(["md:hidden", "pt-safe"]));

    expect(classTokens("src/components/layout/PanelSurface.tsx")).toContain("panel-top-inset");
    expect(classTokens("src/components/layout/PanelSurface.tsx").filter((t) => /(^|:)pt-safe$/.test(t))).toEqual([]);
    expect(source("src/index.css")).toMatch(/@media \(max-width: 767\.98px\) \{\s*\.panel-top-inset\s*\{\s*padding-top: env\(safe-area-inset-top\);/);
  });

  it.each([
    ["pt-safe", null],
    ["md:pt-safe", "@media (width >= 48rem)"],
    ["max-md:pt-safe", "@media (width < 48rem)"],
  ])("emits %s CSS rule", async (token, expectedAtRule) => {
    const found = rules(await generatedCss(), selectorFor(token));
    expect(found).toHaveLength(1);
    expect(found[0].text).toContain("padding-top: env(safe-area-inset-top)");
    if (expectedAtRule) expect(found[0].atRules).toContain(expectedAtRule);
  });

  it("emits every pt-safe variant applied by consumers", async () => {
    const tokens = usedSafeTokens();
    expect(tokens).toEqual(expect.arrayContaining(["pt-safe", "md:pt-safe", "max-md:pt-safe"]));
    const css = await generatedCss();
    for (const token of tokens) {
      const found = rules(css, selectorFor(token));
      expect(found.length).toBeGreaterThan(0);
      expect(found[0].text).toContain("padding-top: env(safe-area-inset-top)");
    }
  });
});
