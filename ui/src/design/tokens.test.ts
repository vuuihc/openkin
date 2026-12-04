import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { __unstable__loadDesignSystem, compile } from "tailwindcss";
import type { Config } from "tailwindcss";
import { describe, expect, it } from "vitest";
import config from "../../tailwind.config.ts";
import {
  ELEVATION_CLASS, FILL_INK, FILL_TOKENS, ON_FILL_INKS, PRESENTED_TOKENS,
  SURFACE_TOKENS, TINTED_FILLS, TINT_CEILING, TINT_SOLID, TOKEN_GROUPS, isTriplet,
} from "./colors";
import { ROLE_PREVIEW, TYPE_ROLES, WEIGHT_CLASS } from "./type";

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
const design = await __unstable__loadDesignSystem(PROBE, OPTIONS);

const ns = (prefix: string) =>
  Object.fromEntries([...design.theme.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v.value]));
const scale = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, k]));
// prettier-ignore
const SPACING = ["0","0.5","1","1.5","2","2.5","3","3.5","4","5","6","7","8","9","10","11","12","14","16","20","24","28","32","36","40","44","48","52","56","60","64","72","80","96"];
const CONTAINERS = Object.keys(ns("--container-"));
const RADIUS = ["sm", "md", "lg", "xl", "2xl", "full"];

const theme = {
  colors: config.theme.colors,
  boxShadow: config.theme.boxShadow,
  lineHeight: config.theme.lineHeight,
  letterSpacing: config.theme.letterSpacing,
  width: scale([...SPACING, ...Object.keys(ns("--width-")), ...CONTAINERS, ..."auto px full screen min max fit svw lvw dvw".split(" ")]),
  maxWidth: scale([...CONTAINERS, ...Object.keys(ns("--max-width-")), ..."0 none full min max fit prose screen px".split(" ")]),
  minWidth: scale([...SPACING, ...Object.keys(ns("--min-width-")), ...CONTAINERS, ..."0 full min max fit px auto".split(" ")]),
  minHeight: scale([...SPACING, ...Object.keys(ns("--min-height-")), ..."0 full screen svh lvh dvh min max fit auto".split(" ")]),
} as unknown as Record<string, Record<string, string>>;

function walkSources(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walkSources(full, out);
    else if (/\.(ts|tsx|js|jsx|css)$/.test(entry)) out.push(full);
  }
}

const sourceList = [join(UI, "index.html")];
walkSources(BASE, sourceList);
const SOURCES = sourceList.map((file) => ({ file, rel: relative(UI, file), text: readFileSync(file, "utf8") }));
const ALL_WITH_CONFIG = [...SOURCES, { file: join(UI, "tailwind.config.ts"), rel: "tailwind.config.ts", text: readFileSync(join(UI, "tailwind.config.ts"), "utf8") }];

const BLOCKS = (() => {
  const css = readFileSync(join(BASE, "design/theme.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const out: { scheme: "shared" | "dark" | "light"; tokens: Record<string, string>; duplicates: string[] }[] = [];
  for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const tokens: Record<string, string> = {};
    const duplicates: string[] = [];
    for (const [, name, val] of body.matchAll(/(--kin-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      if (name in tokens) duplicates.push(name);
      tokens[name] = val.trim();
    }
    if (!Object.keys(tokens).length) continue;
    const parts = sel.split(",").map((s) => s.trim());
    const light = parts.some((s) => s.includes("light"));
    out.push({ scheme: light && parts.includes(":root") ? "shared" : light ? "light" : "dark", tokens, duplicates });
  }
  return out;
})();

const SHARED = BLOCKS.find((b) => b.scheme === "shared")?.tokens ?? {};
const DARK = { ...SHARED, ...(BLOCKS.find((b) => b.scheme === "dark")?.tokens ?? {}) };
const LIGHT = { ...SHARED, ...(BLOCKS.find((b) => b.scheme === "light")?.tokens ?? {}) };
const SCHEMES = [["dark", DARK], ["light", LIGHT]] as const;

type RGB = [number, number, number];

function colour(tokens: Record<string, string>, name: string, scheme: string): RGB {
  const value = tokens[name];
  if (value === undefined) throw new Error(`${scheme} ${name} is not declared`);
  if (!isTriplet(name)) {
    const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
    if (!hex) throw new Error(`${scheme} ${name} is ${value}, needs opaque #rrggbb`);
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const parts = value.split(/\s+/);
  if (parts.length !== 3 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) {
    throw new Error(`${scheme} ${name} is ${value}, triplet must be three channels 0-255`);
  }
  return parts.map(Number) as RGB;
}

const over = (top: RGB, bottom: RGB, alpha: number): RGB =>
  top.map((c, i) => Math.round(c * alpha + bottom[i] * (1 - alpha))) as RGB;

function translucent(name: string, value: string | undefined, scheme: string) {
  const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/.exec((value ?? "").trim());
  if (!m) throw new Error(`${scheme} ${name} is ${value}, expected rgba()`);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])] as RGB, alpha: Number(m[4]) };
}

const chan = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const lum = ([r, g, b]: RGB) => 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
const contrast = (a: RGB, b: RGB) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const lightness = (rgb: RGB) => {
  const y = lum(rgb);
  return y > 0.008856 ? 116 * y ** (1 / 3) - 16 : 903.3 * y;
};
const checkContrast = (fg: RGB, bg: RGB, min: number, label: string) =>
  expect(contrast(fg, bg), `${label} (< ${min})`).toBeGreaterThanOrEqual(min);

describe("design tokens", () => {
  it("has one shared block and one block per scheme, with symmetric non-duplicate names", () => {
    expect(BLOCKS.map((b) => b.scheme)).toEqual(["shared", "dark", "light"]);
    const dark = Object.keys(DARK).sort();
    const light = Object.keys(LIGHT).sort();
    expect(light.filter((n) => !dark.includes(n))).toEqual([]);
    expect(dark.filter((n) => !light.includes(n))).toEqual([]);
    expect(BLOCKS.flatMap((b) => b.duplicates.map((n) => `${b.scheme}: ${n}`))).toEqual([]);
    const shared = Object.keys(SHARED);
    expect(shared.filter((n) => n in (BLOCKS[1]?.tokens ?? {}) || n in (BLOCKS[2]?.tokens ?? {}))).toEqual([]);
    expect(shared.length).toBeGreaterThan(0);
  });

  it("writes every channel triplet as three channels, and wraps triplets in rgb()", () => {
    for (const [scheme, tokens] of SCHEMES) {
      for (const [name, value] of Object.entries(tokens)) {
        expect(isTriplet(name), `${scheme} ${name}`).toBe(/^\d{1,3} \d{1,3} \d{1,3}$/.test(value.trim()));
        if (isTriplet(name)) colour(tokens, name, scheme);
      }
    }
    const bare = ALL_WITH_CONFIG.flatMap(({ rel, text }) =>
      [...text.matchAll(/(?<!rgb\()var\(--kin-[a-z0-9-]+-rgb\)/g)].map(([m]) => `${rel}: ${m}`),
    );
    expect(bare).toEqual([]);
  });

  it("pairs the config's alpha-value wrapper with the theme's triplet", () => {
    const kin = (theme as unknown as { colors: Record<string, Record<string, string>> }).colors.kin;
    const wrong: string[] = [];
    const wrapped = new Set<string>();
    for (const [name, value] of Object.entries(kin)) {
      const variable = /var\((--kin-[a-z0-9-]+)\)/.exec(value)?.[1];
      if (!variable || !(variable in DARK)) { wrong.push(`${name}: ${value}`); continue; }
      if (value.includes("<alpha-value>")) {
        wrapped.add(variable);
        if (!isTriplet(variable)) wrong.push(`${name}: ${value}`);
      } else if (isTriplet(variable)) wrong.push(`${name}: ${value}`);
    }
    expect(wrong).toEqual([]);
    const triplets = Object.keys(DARK).filter(isTriplet);
    expect(triplets.filter((n) => !wrapped.has(n))).toEqual([]);
    expect(triplets.length).toBeGreaterThan(8);
    expect(
      ALL_WITH_CONFIG.flatMap(({ rel, text }) =>
        [...text.matchAll(/rgb\(var\((--kin-[a-z0-9-]+)\)/g)].filter(([, n]) => !isTriplet(n)).map(([m]) => `${rel}: ${m}`),
      ),
    ).toEqual([]);
  });

  it("resolves every var(--kin-*) and presents every token on the design page", () => {
    const definedSet = new Set(Object.keys(DARK));
    expect(
      ALL_WITH_CONFIG.flatMap(({ rel, text }) =>
        [...text.matchAll(/var\((--kin-[a-z0-9-]+)/g)].filter(([, n]) => !definedSet.has(n)).map(([, n]) => `${rel}: ${n}`),
      ),
    ).toEqual([]);
    const defined = [...definedSet].sort();
    const presented = [...PRESENTED_TOKENS].sort();
    expect({ missing: defined.filter((n) => !presented.includes(n)), extra: presented.filter((n) => !defined.includes(n)) })
      .toEqual({ missing: [], extra: [] });
    expect(new Set(PRESENTED_TOKENS).size).toBe(PRESENTED_TOKENS.length);
  });

  it("gives every fill exactly one legible foreground", () => {
    const paired = FILL_INK.map((p) => p.fill).sort();
    expect(paired).toEqual([...FILL_TOKENS].sort());
    expect(new Set(paired).size).toBe(paired.length);
    for (const { fill, ink, min } of FILL_INK) {
      expect((ON_FILL_INKS as readonly string[]).includes(ink), `${fill} -> ${ink}`).toBe(true);
      for (const [scheme, tokens] of SCHEMES) {
        checkContrast(colour(tokens, ink, scheme), colour(tokens, fill, scheme), min ?? 4.5, `${scheme} ${ink} on ${fill}`);
      }
    }
  });

  it("declares every surface token and keeps each distinct from --kin-bg", () => {
    for (const [, tokens] of SCHEMES) expect(SURFACE_TOKENS.filter((n) => tokens[n] === undefined)).toEqual([]);
    expect(TOKEN_GROUPS.filter((g) => g.surfaces).flatMap((g) => [...g.tokens]).sort()).toEqual([...SURFACE_TOKENS].sort());
    expect(SURFACE_TOKENS).toContain("--kin-page");
    for (const [scheme, tokens] of SCHEMES) {
      const base = lightness(colour(tokens, "--kin-bg", scheme));
      for (const name of ["--kin-page", "--kin-sidebar", "--kin-inspector", "--kin-elevated-rgb"]) {
        expect(Math.abs(lightness(colour(tokens, name, scheme)) - base), `${scheme} ${name}`).toBeGreaterThanOrEqual(2);
      }
    }
  });

  const SHADOW_LEVELS = Object.keys(DARK).filter((n) => n.startsWith("--kin-shadow-")).sort();
  const shadowAlpha = (tokens: Record<string, string>, name: string, scheme: string) => {
    const m = /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*([0-9.]+)\s*\)$/.exec(tokens[name] ?? "");
    if (!m) throw new Error(`${scheme} ${name} is ${tokens[name]}, expected black rgba()`);
    return Number(m[1]);
  };

  it("maps elevation steps cleanly, ascending in both schemes with matching backdrop drop", () => {
    const referenced = [...new Set(Object.values(theme.boxShadow).flatMap((v) => [...v.matchAll(/var\((--kin-shadow-[0-9]+)\)/g)].map((m) => m[1])))].sort();
    expect(SHADOW_LEVELS.length).toBeGreaterThan(0);
    expect(SHADOW_LEVELS.length).toBe(Object.keys(theme.boxShadow).length);
    expect(referenced).toEqual(SHADOW_LEVELS);
    expect(Object.entries(theme.boxShadow).filter(([, v]) => /#[0-9a-f]{3,8}|\brgba?\(|\bhsla?\(|\b(?:black|white)\b/i.test(v)).map(([n]) => n)).toEqual([]);
    for (const [scheme, tokens] of SCHEMES) {
      const alphas = SHADOW_LEVELS.map((n) => shadowAlpha(tokens, n, scheme));
      expect(alphas.every((a, i) => i === 0 || a > alphas[i - 1]), scheme).toBe(true);
    }
    for (const name of SHADOW_LEVELS) {
      expect(shadowAlpha(LIGHT, name, "light")).toBeLessThan(shadowAlpha(DARK, name, "dark"));
      const drops = SCHEMES.map(([scheme, tokens]) => {
        const bg = colour(tokens, "--kin-bg", scheme);
        return lightness(bg) - lightness(over([0, 0, 0], bg, shadowAlpha(tokens, name, scheme)));
      });
      expect(Math.abs(drops[0] - drops[1]), name).toBeLessThan(0.3);
    }
  });

  it("keeps every ink step legible on surfaces, fill washes, and status tints", () => {
    const inks = TOKEN_GROUPS.filter((g) => g.kind === "ink").flatMap((g) => [...g.tokens]);
    for (const [scheme, tokens] of SCHEMES) {
      for (const name of inks) {
        const fg = colour(tokens, name, scheme);
        for (const s of SURFACE_TOKENS) checkContrast(fg, colour(tokens, s, scheme), 4.5, `${scheme} ${name} on ${s}`);
        if (!/-ink-rgb$/.test(name)) continue;
        const fill = `${name.replace(/-ink-rgb$/, "")}-rgb`;
        for (const s of ["--kin-bg", "--kin-elevated-rgb"]) {
          checkContrast(fg, over(colour(tokens, fill, scheme), colour(tokens, s, scheme), TINT_CEILING / 100), 4.5, `${scheme} ${name} on ${s}`);
        }
      }
      for (const fillName of ["--kin-fill", "--kin-fill-strong"]) {
        const fill = translucent(fillName, tokens[fillName], scheme);
        checkContrast(colour(tokens, "--kin-secondary", scheme), over(fill.rgb, colour(tokens, "--kin-elevated-rgb", scheme), fill.alpha), 4.5, `${scheme} ${fillName}`);
      }
      for (const fill of TINTED_FILLS) {
        const pigment = colour(tokens, `--${fill}-rgb`, scheme);
        const tints = SURFACE_TOKENS.map((s) => [s, over(pigment, colour(tokens, s, scheme), TINT_CEILING / 100)] as const);
        for (const [ink, list] of [["--kin-text", tints], ["--kin-secondary", tints], ["--kin-muted-rgb", tints.filter(([s]) => s === "--kin-bg")]] as const) {
          for (const [s, tint] of list) checkContrast(colour(tokens, ink, scheme), tint, 4.5, `${scheme} ${ink} on ${fill}/${s}`);
        }
      }
    }
  });

  it("keeps type roles distinguishable, previewed, and free of off-ladder font sizes", () => {
    const old = /(?<![\w-])text-(?:\[[0-9.]+(?:px|rem|em|pt)\]|xs|sm|base|lg|xl|[2-9]xl)(?![\w-])/g;
    expect(SOURCES.flatMap(({ rel, text }) => [...text.matchAll(old)].map(([m]) => `${rel}: ${m}`))).toEqual([]);
    const seen = new Map<string, string>();
    for (const role of TYPE_ROLES) {
      const key = `${role.px}/${role.weight}/${role.ink}`;
      expect(seen.get(key) ?? null, role.role).toBeNull();
      seen.set(key, role.role);
    }
    const ascending = [...TYPE_ROLES].sort((a, b) => a.px - b.px);
    for (let i = 1; i < ascending.length; i++) {
      const [lo, hi] = [ascending[i - 1], ascending[i]];
      if (hi.px - lo.px === 1) expect(lo.weight !== hi.weight || lo.ink !== hi.ink, `${lo.role}/${hi.role}`).toBe(true);
    }
    expect(Object.keys(ROLE_PREVIEW).sort()).toEqual(TYPE_ROLES.map((r) => r.role).sort());
    for (const role of TYPE_ROLES) {
      const classes = ROLE_PREVIEW[role.role].split(/\s+/);
      expect(classes).toContain(`text-${role.role}`);
      expect(classes).toContain(WEIGHT_CLASS[role.weight]);
      expect(classes).toContain(`text-kin-${role.ink}`);
      expect((theme.colors.kin as unknown as Record<string, string>)[role.ink]).toBeDefined();
    }
  });

  it("keeps focus ring measurable, enforced everywhere, and syntax colours readable", () => {
    const widths: Record<string, Set<string>> = {
      ring: new Set(["inset", ...["0", "1", "2", "4", "8"].filter((s) => design.candidatesToCss([`ring-${s}`])[0] !== null)]),
      outline: new Set(["none", ...["0", "1", "2", "4", "8"].filter((s) => design.candidatesToCss([`outline-${s}`])[0] !== null)]),
    };
    expect(SOURCES.flatMap(({ rel, text }) =>
      [...text.matchAll(/(?:focus|focus-within|focus-visible):(ring|outline)-(?!offset-)([^"'\s;]+)/g)]
        .filter(([, axis, name]) => name !== "kin-focus-ring" && !widths[axis].has(name))
        .map(([m, axis]) => `${rel}: ${m} → ${axis}-kin-focus-ring`),
    )).toEqual([]);

    const syntax = readFileSync(join(BASE, "design/syntax.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const inks = [...new Set([...syntax.matchAll(/(?<![\w-])color:\s*(?:rgb\()?var\((--kin-[a-z0-9-]+)\)/g)].map((m) => m[1]))].sort();
    expect(inks.length).toBeGreaterThan(3);
    for (const [scheme, tokens] of SCHEMES) {
      const fill = translucent("--kin-fill", tokens["--kin-fill"], scheme);
      for (const s of SURFACE_TOKENS) {
        checkContrast(colour(tokens, "--kin-focus-ring", scheme), colour(tokens, s, scheme), 3, `${scheme} focus-ring on ${s}`);
        const backdrop = over(fill.rgb, colour(tokens, s, scheme), fill.alpha);
        for (const name of inks) checkContrast(colour(tokens, name, scheme), backdrop, 4.5, `${scheme} ${name} on ${s}`);
      }
    }
  });

  describe("scale ladders", () => {
    const AXES: { axis: string; label: string; names: string[] }[] = [
      { axis: "leading", label: "leading", names: Object.keys(theme.lineHeight) },
      { axis: "tracking", label: "tracking", names: Object.keys(theme.letterSpacing) },
      { axis: "shado(?:w)", label: "elevation", names: Object.keys(theme.boxShadow) },
      { axis: "rounded(?:-(?:t|r|b|l|tl|tr|br|bl|s|e))?", label: "rounded", names: [...RADIUS, ..."t r b l tl tr br bl s e".split(" ")] },
      { axis: "min-h", label: "min-h", names: Object.keys(theme.minHeight) },
      { axis: "max-w", label: "max-w", names: Object.keys(theme.maxWidth) },
      { axis: "min-w", label: "min-w", names: Object.keys(theme.minWidth) },
      { axis: "w", label: "w", names: Object.keys(theme.width) },
    ];

    it.each(AXES)("leaves nothing off the $label ladder", ({ axis, names }) => {
      const re = new RegExp(`(?<![\\w-])(?:${axis})-([a-z0-9-]+)(?![\\w-:])`, "g");
      expect(SOURCES.flatMap(({ rel, text }) => [...text.matchAll(re)].filter(([, n]) => !names.includes(n)).map(([m]) => `${rel}: ${m}`))).toEqual([]);
    });

    it("leaves no bare elevation step, keeps radius on scale, and bans redundant arbitrary values", () => {
      expect(SOURCES.flatMap(({ rel, text }) => [...text.matchAll(/(?<![\w-])shado(?:w)(?![\w-:])/g)].map(([m]) => `${rel}: ${m}`))).toEqual([]);
      expect(RADIUS.filter((n) => design.candidatesToCss([`rounded-${n}`])[0] === null)).toEqual([]);
      for (const axis of ["leading", "tracking", "rounded(?:-(?:t|r|b|l|tl|tr|br|bl|s|e))?"]) {
        const re = new RegExp(`(?<![\\w-])(?:${axis})-\\[[^\\]]+\\]`, "g");
        expect(SOURCES.flatMap(({ rel, text }) => [...text.matchAll(re)].map(([m]) => `${rel}: ${m}`))).toEqual([]);
      }
      const expressible = new Set(
        Object.values(theme.minHeight)
          .map((v) => { const m = /^([\d.]+)(px|rem)$/.exec(v); return m ? Math.round(Number(m[1]) * (m[2] === "rem" ? 16 : 1)) : null; })
          .filter((v): v is number => v !== null),
      );
      expect(SOURCES.flatMap(({ rel, text }) =>
        [...text.matchAll(/(?<![\w-])min-h-\[([^\]]+)\]/g)]
          .filter(([, v]) => { const s = /^(\d+)px$/.exec(v)?.[1]; return s !== undefined && expressible.has(Number(s)); })
          .map(([m]) => `${rel}: ${m}`),
      )).toEqual([]);
      const spellings = (v: string) => {
        const s = v.replace(/\s+/g, "");
        const px = /^([\d.]+)px$/.exec(s), rem = /^([\d.]+)rem$/.exec(s);
        return px ? [s, `${Number(px[1]) / 16}rem`] : rem ? [s, `${Number(rem[1]) * 16}px`] : [s];
      };
      const ladder: [string, Record<string, string>][] = [["w", config.theme.extend.width], ["max-w", config.theme.extend.maxWidth], ["min-w", config.theme.extend.minWidth]];
      const bad: string[] = [];
      for (const { rel, text } of SOURCES) {
        for (const [axis, steps] of ladder) {
          for (const [name, value] of Object.entries(steps)) {
            for (const sp of spellings(value)) if (text.includes(`${axis}-[${sp}]`)) bad.push(`${rel}: ${axis}-[${sp}] → ${axis}-${name}`);
          }
        }
      }
      expect(bad).toEqual([]);
    });
  });

  describe("colour classes", () => {
    const AXES = [
      ..."bg text border border-t border-r border-b border-l border-x border-y border-s border-e".split(" "),
      ..."from to via ring ring-offset fill stroke placeholder decoration divide outline accent caret".split(" "),
    ].sort((a, b) => b.length - a.length);
    const COLOUR = /^(?:kin-[a-z0-9-]+|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)(?:-[0-9]{2,3})?|white|black|current|transparent|inherit|\[.*\])$/;

    function strings(source: string): string[] {
      const found: string[] = [];
      for (let i = 0; i < source.length; ) {
        const c = source[i];
        if (c === "/" && source[i + 1] === "/") while (i < source.length && source[i] !== "\n") i++;
        else if (c === "/" && source[i + 1] === "*") { i += 2; while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++; i += 2; }
        else if (c === '"' || c === "'" || c === "`") { const s = ++i; while (i < source.length && source[i] !== c) { if (source[i] === "\\") i++; i++; } found.push(source.slice(s, i++)); }
        else i++;
      }
      return found;
    }

    function walk(seg: string): string[] {
      const found: string[] = [];
      for (let i = 0; i < seg.length; ) {
        const axis = AXES.find((a) => seg.startsWith(`${a}-`, i) && (i === 0 || !/[\w-]/.test(seg[i - 1])));
        if (!axis) { i++; continue; }
        let j = i + axis.length + 1, value: string | null = null;
        if (seg[j] === "[") {
          let depth = 0, k = j;
          for (; k < seg.length; k++) { if (seg[k] === "[") depth++; else if (seg[k] === "]" && --depth === 0) break; }
          if (k >= seg.length) { i++; continue; }
          value = seg.slice(j, k + 1); j = k + 1;
        } else {
          const word = /^[a-z0-9-]+/.exec(seg.slice(j));
          if (word) { value = word[0]; j += word[0].length; }
        }
        if (!value || !COLOUR.test(value)) { i++; continue; }
        const alpha = /^\/(?:\[[^\]]+\]|[0-9.]+)/.exec(seg.slice(j));
        if (alpha) j += alpha[0].length;
        let start = i;
        while (start > 0) {
          const pfx = /([a-z-]+:)$/.exec(seg.slice(0, start));
          if (!pfx || (start > pfx[1].length && /[\w-]/.test(seg[start - pfx[1].length - 1]))) break;
          start -= pfx[1].length;
        }
        found.push(seg.slice(start, i) + axis + "-" + value + (alpha?.[0] ?? ""));
        i = j;
      }
      return found;
    }

    const candidates = (source: string) => strings(source).flatMap(walk);
    const defines = (css: string, name: string) => {
      const sel = "." + name.replace(/[^A-Za-z0-9_-]/g, (c) => (c === "," ? "\\2c " : `\\${c}`));
      return new RegExp(`(?<![\\w\\\\-])${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w\\\\-])`).test(css);
    };

    it("generates CSS for every colour class in the tree", async () => {
      const rendered = SOURCES.filter(({ file }) => /\.(ts|tsx|js|jsx|html)$/.test(file) && !/\.test\./.test(file));
      expect(rendered.length).toBeGreaterThan(100);
      const css = (await compile(PROBE, OPTIONS)).build([...new Set(rendered.flatMap(({ text }) => candidates(text)))]);
      const bad: string[] = [];
      let total = 0;
      for (const { rel, text } of rendered) {
        for (const name of candidates(text)) { total++; if (!defines(css, name)) bad.push(`${rel}: ${name}`); }
      }
      expect(total).toBeGreaterThan(1800);
      expect([...new Set(bad)].sort()).toEqual([]);
    }, 20_000);

    it("enforces status tint ceiling, ink/background separation, elevation, hairlines, foregrounds, and theme-color", () => {
      const family = TINTED_FILLS.join("|");
      const wash = new RegExp(`^(?:[a-z-]+:)*(?:bg|from|to|via)-(?:${family})/([0-9]+)$`);
      const ink = new RegExp(`^(?:[a-z-]+:)*(?:text|placeholder)-(?:kin-(?:text|secondary|muted)|(?:${family})(?:-ink)?)(?:/(?:\\[[^\\]]+\\]|[0-9.]+))?$`);
      const bgInk = new RegExp(`^(?:[a-z-]+:)*bg-(?:${family})-ink$`);
      const elevation = new RegExp(`(?<![\\w-])shadow-(?:${Object.keys(theme.boxShadow).join("|")})(?![\\w-])`);
      const hairline = /border(?:-[trblxy])?(?:-kin-hairline(?:-strong)?|-\[var\(--kin-hairline(?:-strong)?\)\])/;
      const floats = /(?<![\w-])(?:absolute|fixed|sticky)/;
      const assigned = new Map(FILL_INK.map((p) => [p.fill.replace(/^--kin-/, "").replace(/-rgb$/, ""), p.ink.replace(/^--kin-/, "")]));
      const solid = new RegExp(`^(?:[a-z-]+:)*bg-kin-(${[...assigned.keys()].join("|")})$`);
      const fg = /^(?:[a-z-]+:)*text-kin-on-(?:status|brand)$/;

      const outside: string[] = [], wrongBg: string[] = [], both: string[] = [], wrongFg: string[] = [];
      let pairs = 0;
      for (const { rel, text } of SOURCES) {
        const segs = strings(text);
        for (const seg of segs) {
          const classes = walk(seg);
          const hasInk = classes.some((c) => ink.test(c));
          for (const name of classes) {
            const alpha = Number(wash.exec(name)?.[1]);
            if (hasInk && alpha > TINT_CEILING && alpha < TINT_SOLID) outside.push(`${rel}: ${name}`);
            if (bgInk.test(name)) wrongBg.push(`${rel}: ${name}`);
            const f = solid.exec(name)?.[1];
            if (f) {
              const expected = `text-kin-${assigned.get(f)}`;
              for (const other of classes) {
                if (!fg.test(other)) continue;
                pairs++;
                if (other.replace(/^[a-z-]+:/, "") !== expected) wrongFg.push(`${rel}: ${name} + ${other}`);
              }
            }
          }
          if (elevation.test(seg) && hairline.test(seg) && !floats.test(seg)) both.push(`${rel}: ${seg.trim().slice(0, 80)}`);
        }
        for (const [, app] of text.matchAll(/@apply\s+([^;]+);/g)) {
          if (elevation.test(app) && hairline.test(app) && !floats.test(app)) both.push(`${rel}: ${app.trim().slice(0, 80)}`);
        }
      }
      expect(outside).toEqual([]);
      expect(wrongBg).toEqual([]);
      expect(both).toEqual([]);
      expect(wrongFg).toEqual([]);
      expect(pairs).toBeGreaterThan(8);

      const elevTokens = TOKEN_GROUPS.filter((g) => g.kind === "elevation").flatMap((g) => [...g.tokens]);
      expect(elevTokens.length).toBeGreaterThan(0);
      expect(Object.keys(ELEVATION_CLASS).sort()).toEqual([...elevTokens].sort());
      expect(elevTokens.filter((t) => theme.boxShadow[ELEVATION_CLASS[t].replace(/^shadow-/, "")] === undefined)).toEqual([]);

      const html = readFileSync(join(UI, "index.html"), "utf8");
      expect([...html.matchAll(/<meta name="theme-color" content="([^"]+)"/g)].map(([, v]) => v)).toEqual([DARK["--kin-page"]]);
      const apply = /export function applyTheme\b[\s\S]*?\n}/.exec(
        readFileSync(join(BASE, "lib/theme.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, ""),
      )?.[0] ?? "";
      const setAttr = apply.indexOf('setAttribute("data-theme"');
      expect(setAttr).toBeGreaterThanOrEqual(0);
      expect(apply.indexOf("applyThemeColor()")).toBeGreaterThan(setAttr);
    });
  });
});
