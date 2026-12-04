// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement, type ReactNode } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { generateThemeCSS, useLocale as useAstryxLocale, useTranslator } from "@astryxdesign/core";
import {
  borderDefaults, colorDefaults, durationDefaults, easeDefaults, focusDefaults,
  fontWeightDefaults, radiusDefaults, shadowDefaults, sizeDefaults, spacingDefaults,
  textSizeDefaults, typeScaleDefaults, typographyDefaults,
} from "@astryxdesign/core/theme/tokens.stylex";
import { getLocale, setLocale } from "../i18n";
import { AstryxProvider } from "./AstryxProvider";
import {
  COARSE_POINTER_CONTROL_FLOOR, KIN_TOKEN_BINDINGS, astryxLocaleFor,
  astryxTokenValues, kinAstryxTheme, kinExtensionTokens,
} from "./astryxTheme";
import { PRESENTED_TOKENS, cssValue } from "./colors";

const uiFile = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");
const ASTRYX_TOKEN_NAMES = new Set(
  [colorDefaults, spacingDefaults, sizeDefaults, borderDefaults, focusDefaults, radiusDefaults,
    shadowDefaults, durationDefaults, easeDefaults, typographyDefaults, textSizeDefaults, fontWeightDefaults, typeScaleDefaults]
    .flatMap((d) => Object.keys(d)),
);
const coarseRule = () =>
  [...(kinAstryxTheme.__adaptationRules ?? [])].reverse().find((r) => r.when.pointer === "coarse" && "--size-element-sm" in r.tokens);

describe("Kin token map", () => {
  it("maps every Kin token once with valid extensions and custom-property values", () => {
    expect(PRESENTED_TOKENS.filter((n) => KIN_TOKEN_BINDINGS[n] === undefined), "unmapped tokens").toEqual([]);
    const inventory = new Set(PRESENTED_TOKENS);
    expect(Object.keys(KIN_TOKEN_BINDINGS).filter((n) => !inventory.has(n)), "stale bindings").toEqual([]);
    expect(Object.entries(KIN_TOKEN_BINDINGS).filter(([, b]) => "extension" in b && b.extension.trim().length < 20).map(([n]) => n)).toEqual([]);

    const seen = new Map<string, string>(), unknown: string[] = [], duplicated: string[] = [];
    const values = astryxTokenValues();
    expect(Object.keys(values).length).toBeGreaterThan(0);
    for (const [kinToken, binding] of Object.entries(KIN_TOKEN_BINDINGS)) {
      if (!("astryx" in binding)) continue;
      expect(binding.astryx.length, kinToken).toBeGreaterThan(0);
      for (const astryxToken of binding.astryx) {
        if (!ASTRYX_TOKEN_NAMES.has(astryxToken)) unknown.push(`${kinToken} -> ${astryxToken}`);
        const prev = seen.get(astryxToken);
        if (prev) duplicated.push(`${astryxToken} (${prev} and ${kinToken})`);
        seen.set(astryxToken, kinToken);
        expect(values[astryxToken], `${astryxToken} value`).toBe(cssValue(kinToken));
      }
    }
    expect(unknown, "not an Astryx core token").toEqual([]);
    expect(duplicated, "Astryx token written by two Kin tokens").toEqual([]);
    expect(kinExtensionTokens().sort()).toEqual([
      "--kin-agent-claude", "--kin-agent-codex", "--kin-agent-doubao", "--kin-agent-droid",
      "--kin-agent-trae", "--kin-agent-workbuddy", "--kin-agent-zcode", "--kin-bubble-user",
      "--kin-fill-strong", "--kin-inspector", "--kin-muted-rgb", "--kin-shadow-1",
      "--kin-shadow-2", "--kin-shadow-3", "--kin-sidebar",
    ].sort());
  });
});

describe("kinAstryxTheme", () => {
  it("pins theme identity, font stacks, coarse pointer floor, motion, reduced-motion, and color-scheme reset", () => {
    expect(kinAstryxTheme.name).toBe("kin");
    expect(kinAstryxTheme.tokens["--color-text-primary"]).toBe(cssValue("--kin-text"));
    expect(kinAstryxTheme.tokens["--font-family-body"]).toBe("var(--console-font-sans)");
    expect(kinAstryxTheme.tokens["--font-family-heading"]).toBe("var(--console-font-sans)");

    const coarse = coarseRule();
    expect(coarse, "no coarse-pointer rule writing the control floor").toBeDefined();
    expect(coarse?.tokens["--font-family-body"]).toBe("var(--console-font-sans)");
    expect(coarse?.tokens["--font-family-heading"]).toBe("var(--console-font-sans)");
    expect(coarse?.when).toEqual({ pointer: "coarse" });
    expect(coarse?.query).toBe("(pointer: coarse)");
    expect(COARSE_POINTER_CONTROL_FLOOR).toBe("44px");
    for (const token of ["--size-element-sm", "--size-element-md", "--size-element-lg"]) {
      expect(coarse?.tokens[token], token).toBe(COARSE_POINTER_CONTROL_FLOOR);
    }

    expect(kinAstryxTheme.__axes?.motion).toMatchObject({ fast: 125, medium: 300, slow: 700 });
    expect((uiFile("node_modules/@astryxdesign/core/dist/astryx.css").match(/@media \(prefers-reduced-motion: reduce\)/g) ?? []).length).toBeGreaterThan(0);
    const resetCss = uiFile("node_modules/@astryxdesign/core/src/reset.css");
    expect(resetCss).toMatch(/:where\(html\[data-theme="light"\]\)\s*\{\s*color-scheme: light;/);
    expect(resetCss).toMatch(/:where\(html\[data-theme="dark"\]\)\s*\{\s*color-scheme: dark;/);
  });
});

function parseRules(css: string) {
  const rules: { selector: string; declarations: Map<string, string> }[] = [];
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = new Map<string, string>();
    for (const part of body.split(";")) {
      const colon = part.indexOf(":");
      if (colon >= 0) declarations.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
    }
    if (declarations.size > 0) rules.push({ selector: sel.replace(/\s+/g, " ").trim(), declarations });
  }
  return rules;
}

function layerBodies(css: string, layer: string): string {
  const needle = `@layer ${layer}`;
  const bodies: string[] = [];
  for (let from = 0; ; ) {
    const at = css.indexOf(needle, from);
    const open = at >= 0 ? css.indexOf("{", at) : -1;
    if (at < 0 || open < 0) break;
    if (css.slice(at + needle.length, open).trim() !== "") { from = open + 1; continue; }
    let depth = 0, end = open;
    for (; end < css.length; end++) { if (css[end] === "{") depth += 1; else if (css[end] === "}" && --depth === 0) break; }
    bodies.push(css.slice(open + 1, end));
    from = end + 1;
  }
  return bodies.join("\n");
}

const PROSE_INERT: Record<string, { properties: string[]; reason: string }> = {
  ":where(hr)": { properties: ["border", "border-top"], reason: "Preflight's `hr` rule sets border-top-width and its universal rule sets the other border longhands, both in `base` above Astryx's `reset`." },
  ":where(code, pre)": { properties: ["font-family", "font-size"], reason: "Preflight's element-specific mono rule is in `base` above Astryx's reset-layer `:where` rule." },
};
const expandSelector = (sel: string) => (/^:where\((.*)\)$/.exec(sel)?.[1].split(",").map((p) => p.trim())) ?? [sel];

describe("Astryx prose defaults", () => {
  const neutralisers = new Map<string, Map<string, string>>();
  for (const rule of parseRules(layerBodies(uiFile("src/index.css"), "base"))) {
    for (const sel of expandSelector(rule.selector)) neutralisers.set(sel, rule.declarations);
  }
  const prose = parseRules(generateThemeCSS(kinAstryxTheme).prose);

  it("neutralises Astryx prose defaults in index.css while keeping allowlist honest", () => {
    expect(prose.length).toBeGreaterThan(0);
    expect(prose.map((r) => r.selector)).toContain(":where(p)");
    const uncovered: string[] = [];
    for (const rule of prose) {
      const inert = PROSE_INERT[rule.selector]?.properties ?? [];
      const live = [...rule.declarations.keys()].filter((p) => !inert.includes(p));
      for (const sel of expandSelector(rule.selector)) {
        const neutraliser = neutralisers.get(sel);
        if (!neutraliser) { if (live.length > 0) uncovered.push(`${rule.selector}: no \`${sel}\` rule`); continue; }
        for (const prop of live) if (neutraliser.get(prop) !== "inherit") uncovered.push(`${rule.selector} { ${prop} }`);
      }
    }
    expect(uncovered, "Astryx prose defaults that would repaint Kin's markup").toEqual([]);
    const selectors = new Set(prose.map((r) => r.selector));
    for (const [sel, entry] of Object.entries(PROSE_INERT)) {
      expect(selectors.has(sel), `${sel} is no longer an Astryx prose selector`).toBe(true);
      expect(entry.reason.length, `${sel} has no reason`).toBeGreaterThan(20);
    }
    for (const prop of ["color", "font-size", "font-family", "line-height"]) expect(neutralisers.get("p")?.get(prop), prop).toBe("inherit");
  });
});

function LocaleProbe(): ReactNode {
  const locale = useAstryxLocale();
  const translate = useTranslator();
  return createElement("span", { "data-testid": "astryx-locale" }, `${locale}|${translate("@astryx.pagination.next")}`);
}
const probeText = () => document.querySelector('[data-testid="astryx-locale"]')?.textContent ?? "";

describe("AstryxProvider & astryxLocaleFor", () => {
  const originalLocale = getLocale();
  afterEach(() => act(() => setLocale(originalLocale)));

  it("follows live scheme and locale changes", async () => {
    document.documentElement.setAttribute("data-theme", "dark");
    const { container, unmount } = render(createElement(AstryxProvider, null, createElement("span", null, "child")));
    const wrapper = container.querySelector('[data-astryx-theme="kin"]');
    expect(wrapper?.getAttribute("data-theme")).toBe("dark");
    await act(async () => { document.documentElement.setAttribute("data-theme", "light"); await Promise.resolve(); });
    await waitFor(() => expect(wrapper?.getAttribute("data-theme")).toBe("light"));
    unmount();

    act(() => setLocale("zh"));
    render(createElement(AstryxProvider, null, createElement(LocaleProbe)));
    expect(probeText()).toBe("zh-CN|转到下一页");
    act(() => setLocale("en"));
    await waitFor(() => expect(probeText()).toMatch(/^en\|/));
    expect(probeText()).not.toContain("转到下一页");
  });

  it("maps Kin locales and falls back to English", () => {
    expect([astryxLocaleFor("zh"), astryxLocaleFor("en"), astryxLocaleFor("fr"), astryxLocaleFor("")]).toEqual(["zh-CN", "en", "en", "en"]);
  });
});
