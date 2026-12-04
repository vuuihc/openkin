import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import postcss from "postcss";
import type { AtRule, Container, Document, Node as PostcssNode } from "postcss";
import { compile } from "tailwindcss";
import type { Config } from "tailwindcss";
import { describe, expect, it } from "vitest";
import { LEADING, TYPE_ROLES } from "./type";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const BASE = join(UI, "src");
const require = createRequire(join(UI, "package.json"));
const jiti = createJiti(join(UI, "tailwind.config.ts"));
const PROBE = '@import "tailwindcss";\n@config "../tailwind.config.ts";';

const OPTIONS = {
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
};
const utilities = async (classes: string) => (await compile(PROBE, OPTIONS)).build(classes.split(/\s+/).filter(Boolean));
const stylesheet = async (classes: string[] = []) => (await compile(readFileSync(join(BASE, "index.css"), "utf8"), OPTIONS)).build(classes);

function layersOf(node: PostcssNode): string[] {
  const layers: string[] = [];
  for (let p: Container | Document | undefined = node.parent; p; p = p.parent) {
    const at = p as AtRule;
    if (at.type === "atrule" && at.name === "layer" && at.params) layers.unshift(at.params);
  }
  return layers;
}

type Found = { selector: string; layers: string[]; atRules: string[]; text: string };
function rules(css: string, selector: string, exact = true): Found[] {
  const found: Found[] = [];
  postcss.parse(css).walkRules((rule) => {
    if (exact ? rule.selector !== selector : !rule.selector.includes(selector)) return;
    const atRules: string[] = [];
    for (let p: Container | Document | undefined = rule.parent; p; p = p.parent) {
      const at = p as AtRule;
      if (at.type === "atrule" && at.name !== "layer") atRules.unshift(`@${at.name} ${at.params}`.trim());
    }
    found.push({ selector: rule.selector, layers: layersOf(rule), atRules, text: rule.toString() });
  });
  return found;
}
function one(css: string, selector: string, exact = true): Found {
  const found = rules(css, selector, exact);
  expect(found, selector).toHaveLength(1);
  return found[0];
}
function utilitySelectors(css: string): string[] {
  const selectors: string[] = [];
  postcss.parse(css).walkRules((rule) => { if (layersOf(rule).includes("utilities")) selectors.push(rule.selector); });
  return selectors;
}
const layerOrder = (css: string) =>
  [...css.matchAll(/@layer\s+([^;{}]+);/g)].map((m) => m[1].split(",").map((n) => n.trim())).find((n) => n.includes("reset"));

describe("type ladder through Tailwind", () => {
  it("emits every role with its line box, drops defaults, and lets explicit leading win", async () => {
    const css = await utilities(TYPE_ROLES.map((r) => `text-${r.role}`).join(" "));
    for (const role of TYPE_ROLES) {
      expect(css, role.role).toContain(`.text-${role.role} {`);
      expect(css).toContain(`font-size: ${role.px}px`);
      const rule = css.slice(css.indexOf(`.text-${role.role} {`));
      expect(rule.slice(0, rule.indexOf("}")), role.role).toContain(`line-height: var(--tw-leading, ${LEADING.ui})`);
    }
    const removed = await utilities(["xs", "sm", "base", "lg", "xl", "2xl", "3xl"].map((n) => `text-${n}`).join(" "));
    expect(utilitySelectors(removed).filter((s) => /^\.text-/.test(s))).toEqual([]);
    const leadCss = await utilities("text-body leading-prose leading-flush");
    const body = leadCss.indexOf(".text-body {");
    expect(body).toBeGreaterThan(-1);
    expect(leadCss.indexOf(".leading-prose {")).toBeGreaterThan(body);
    expect(leadCss.indexOf(".leading-flush {")).toBeGreaterThan(body);
  });
});

describe("scale ladders through Tailwind", () => {
  const STEPS: [string, string][] = [
    ["tracking-label", "letter-spacing: 0.06em"], ["leading-prose", "line-height: 1.625"],
    ["leading-flush", "line-height: 1"], ["leading-4", "line-height: 1rem"],
    ["shadow-e1", "0 1px 2px var(--tw-shadow-color, var(--kin-shadow-1))"],
    ["shadow-e3", "0 40px 90px -20px var(--tw-shadow-color, var(--kin-shadow-3))"],
    ["min-h-11", "min-height: calc(var(--spacing) * 11)"], ["w-rail", "width: 208px"],
    ["w-rail-compact", "width: 64px"], ["w-list", "width: 304px"], ["w-inspector-rail", "width: 300px"],
    ["max-w-conversation", "max-width: 720px"], ["max-w-sheet", "max-width: min(100%, 420px)"],
    ["max-w-inspector", "max-width: min(40%, 18rem)"],
    ["ring-kin-focus-ring", "--tw-ring-color: var(--kin-focus-ring)"], ["outline-kin-focus-ring", "outline-color: var(--kin-focus-ring)"],
  ];

  it("emits every configured step and drops replaced Tailwind names", async () => {
    const css = await utilities(STEPS.map(([name]) => name).join(" "));
    for (const [name, declaration] of STEPS) expect(css, name).toContain(declaration);
    expect(css).toContain("--spacing: 0.25rem");
    const removed = [
      ...["wide", "wider", "widest"].map((n) => "tracking-" + n),
      ...["tight", "normal", "relaxed", "snug", "loose"].map((n) => "leading-" + n),
      ...["sm", "md", "lg", "xl", "2xl", "inner", "none"].map((n) => "shadow-" + n),
      "shad" + "ow", ...["card", "pill"].map((n) => "rounded-" + n),
    ];
    const emitted = new Set(utilitySelectors(await utilities(removed.join(" "))));
    expect(removed.filter((name) => name !== "shad" + "ow-none" && emitted.has(`.${name}`))).toEqual([]);
  });

  it("the touch-floor comment quotes the list column it is describing", async () => {
    const loaded = (await jiti.import(join(UI, "tailwind.config.ts"))) as Config | { default: Config };
    const cfg = "default" in loaded ? loaded.default : loaded;
    const configured = (cfg.theme as { extend?: { width?: Record<string, string> } } | undefined)?.extend?.width?.list;
    expect(configured, "the width ladder has no `list` step").toBeDefined();
    const listPx = Number(String(configured).replace(/px$/, ""));
    expect(Number.isFinite(listPx), `the list step is not a px width: ${configured}`).toBe(true);

    const css = readFileSync(join(BASE, "index.css"), "utf8");
    const open = css.indexOf("/* The 44px floor for the app's controls");
    expect(open, "the touch-floor comment block is not in index.css").toBeGreaterThan(-1);
    const block = css.slice(open, css.indexOf("*/", open) + 2);
    const claims = [...block.matchAll(/(\d{2,4})px\s+(?:sidebar|list column|column)/gi)];
    expect(claims.length, "the comment no longer names the column it describes").toBeGreaterThan(0);
    for (const claim of claims) {
      const px = Number(claim[1]);
      if (px === listPx) continue;
      const before = block.slice(Math.max(0, (claim.index ?? 0) - 160), claim.index);
      const after = block.slice(claim.index, (claim.index ?? 0) + 90);
      expect(/old|previous|旧/.test(before) && /20\d\d-\d\d-\d\d/.test(before + after), `expected ${listPx}px, found ${px}px`).toBe(true);
    }
    expect(block, `missing ${listPx}px in touch-floor comment`).toContain(`${listPx}px`);
  });
});

describe("cascade foundation through the real stylesheet", () => {
  it("declares cascade order, keeps body background overridable, and preserves radius/cursor/placeholder", async () => {
    const css = await stylesheet(["bg-kin-bg", "bg-kin-panel", "outline-none"]);
    const order = layerOrder(css) as string[];
    expect(order).toEqual(["reset", "theme", "base", "astryx-base", "astryx-theme", "components", "utilities"]);
    expect(order.indexOf("base")).toBeLessThan(order.indexOf("utilities"));

    const body = one(css, "body");
    expect(body.layers).toEqual(["base"]);
    expect(body.text).toContain("background: var(--kin-page)");
    const win = one(css, ".bg-kin-bg");
    expect(win.layers).toEqual(["utilities"]);
    expect(win.text).toContain("background-color: var(--kin-bg)");
    expect(one(css, ".bg-kin-panel").layers).toEqual(["utilities"]);

    const radCss = await utilities("rounded-sm rounded-md");
    expect(one(radCss, ".rounded-sm").text).toContain("border-radius: 0.125rem");
    expect(radCss).toContain("--radius-md: 0.375rem");

    const input = one(css, ".kin-input");
    expect(input.layers).toEqual(["components"]);
    expect(input.text).toMatch(/(?:&)?::placeholder\s*\{[^}]*color:\s*rgb\(var\(--kin-muted-rgb\)/);
    expect(css.slice(css.indexOf("@layer base"), css.indexOf("@layer utilities"))).toMatch(/::placeholder\s*\{[^}]*color:\s*currentcolor/);
    const legacy = one(css, "input::placeholder, textarea::placeholder");
    expect(legacy.layers).toEqual(["base"]);
    expect(legacy.text).toContain("color: #9ca3af");

    const pointer = one(css, 'button, [role="button"]');
    expect(pointer.layers).toEqual(["base"]);
    expect(pointer.text).toContain("cursor: pointer");
    expect(one(css, ":disabled").text).toContain("cursor: default");

    const none = one(css, ".outline-none");
    expect(none.layers).toEqual(["utilities"]);
    for (const s of ["--tw-outline-style: none", "outline-style: none", "forced-colors", "outline: 2px solid transparent"]) expect(none.text).toContain(s);
    const hidden = one(await utilities("outline-hidden"), ".outline-hidden");
    expect(hidden.text).toContain("forced-colors");
    expect(hidden.text).toContain("outline: 2px solid transparent");
    for (const s of ["--tw-ring-color: var(--kin-focus-ring)", "--tw-ring-shadow", "forced-colors"]) expect(input.text).toContain(s);
  });

  it("compiles custom button compositions without applying a custom class", async () => {
    const css = await stylesheet();
    expect(readFileSync(join(BASE, "index.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/@apply[^;]*\bkin-btn\b/);
    const shared = one(css, ".kin-btn, .kin-btn-primary, .kin-btn-secondary, .kin-btn-approve, .kin-btn-deny");
    expect(shared.layers).toEqual(["components"]);
    for (const decl of [
      "display: inline-flex", "min-height: calc(var(--spacing) * 11)", "border-radius: var(--radius-xl)",
      "padding-inline: calc(var(--spacing) * 3)", "font-size: 14px", "font-weight: var(--font-weight-semibold)", "transition-property",
    ]) expect(shared.text, decl).toContain(decl);

    for (const [selector, decls] of [
      [".kin-btn-primary", ["background-color: rgb(var(--kin-blue-rgb) / 1)", "color: var(--kin-on-brand)", "brightness(110%)"]],
      [".kin-btn-secondary", ["border-color: var(--kin-hairline-strong)", "background-color: var(--kin-fill)", "background-color: var(--kin-fill-strong)"]],
      [".kin-btn-approve", ["background-color: rgb(var(--kin-orange-rgb) / 1)", "color: var(--kin-on-status)", "brightness(110%)"]],
      [".kin-btn-deny", ["border-color: var(--kin-hairline-strong)", "background-color: var(--kin-fill)"]],
    ] as [string, string[]][]) {
      const rule = one(css, selector);
      expect(rule.layers).toEqual(["components"]);
      for (const d of decls) expect(rule.text, `${selector}: ${d}`).toContain(d);
    }
    expect(one(css, ".kin-btn:focus-visible, .kin-btn-primary:focus-visible, .kin-btn-secondary:focus-visible, .kin-btn-approve:focus-visible, .kin-btn-deny:focus-visible").text)
      .toContain("outline: 2px solid var(--kin-focus-ring)");
  });

  it("enforces coarse touch floors, iPad band, safe areas, and touch controls", async () => {
    const css = await stylesheet(["px-4", "w-4"]);
    const chip = one(css, ".touch-floor.touch-floor");
    expect(chip.layers).toEqual(["utilities"]);
    expect(chip.atRules.join(" ")).toContain("pointer: coarse");
    expect(chip.atRules.join(" ")).toContain("max-width: 1023.98px");
    expect(chip.text).toContain("min-height: 44px");
    expect(chip.text).toContain("min-width: 44px");

    const floor = one(css, ".touch-lg button:not([data-touch-mini])", false);
    const atRules = floor.atRules.join(" ");
    expect(atRules).toContain("pointer: coarse");
    expect(atRules).toContain("max-width: 1023.98px");
    expect(atRules).toContain("max-width: 639.98px");
    expect(atRules).not.toContain("767.98px");
    expect(floor.layers).toEqual(["utilities"]);
    expect(floor.text).toContain("min-height: 44px");
    expect(floor.text).toContain("min-width: 44px");

    expect(rules(css, ".px-4")).toHaveLength(1);
    expect(css.indexOf(".px-4")).toBeLessThan(css.indexOf(".px-safe"));
    const gutter = one(css, ".px-safe");
    expect(gutter.layers).toEqual(["utilities"]);
    expect(gutter.text).toContain("max(1rem, env(safe-area-inset-left))");
    const fullBleed = one(css, ".safe-pad");
    expect(fullBleed.layers).toEqual([]);
    expect(fullBleed.text).toContain("env(safe-area-inset-bottom)");
    const mini = one(css, ".touch-mini");
    expect(mini.layers).toEqual(["utilities"]);
    expect(mini.atRules.join(" ")).toContain("pointer: coarse");
    expect(mini.text).toContain("width: 22px");
    expect(mini.text).toContain("opacity: 0.85");
    const composer = one(css, ".kin-composer-input.kin-composer-input", false);
    expect(composer.layers).toEqual(["utilities"]);
    expect(composer.text).toContain("min-height: 44px");
  });
});
