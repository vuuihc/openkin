import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const HTML = readFileSync(new URL("../index.html", import.meta.url), "utf8");

function block(text: string, opening: string): string {
  const start = text.indexOf(opening);
  expect(start).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}" && (depth -= 1) === 0) return text.slice(start, i + 1);
  }
  throw new Error(`unclosed block: ${opening}`);
}

function root(): { body: string; end: number } {
  const open = HTML.indexOf('<div id="root">');
  expect(open).toBeGreaterThanOrEqual(0);
  const start = open + '<div id="root">'.length;
  for (let i = start, depth = 1; i < HTML.length; i += 1) {
    if (HTML.startsWith("<div", i)) depth += 1;
    else if (HTML.startsWith("</div>", i) && (depth -= 1) === 0) {
      return { body: HTML.slice(start, i), end: i + "</div>".length };
    }
  }
  throw new Error("unclosed #root");
}

describe("the console splash", () => {
  it("draws the 12-spoke iOS spinner with discrete steps", () => {
    const wheel = [...HTML.matchAll(/<span\b[^>]*\bclass="kin-ios-spoke"[^>]*>/g)].map((m) => ({
      rotation: Number(m[0].match(/rotate\((-?[\d.]+)deg\)/)?.[1]),
      opacity: Number(m[0].match(/opacity:\s*([\d.]+)/)?.[1]),
    }));
    expect(wheel).toHaveLength(12);
    wheel.forEach((spoke, i) => {
      expect(spoke.rotation).toBe(i * 30);
      expect(spoke.opacity).toBeCloseTo(1 - (0.85 * i) / 11, 2);
    });

    const wrapper = block(HTML, ".kin-ios-spinner {");
    expect(wrapper).toMatch(/width:\s*32px/);
    expect(wrapper).toMatch(/height:\s*32px/);
    const spoke = block(HTML, ".kin-ios-spoke {");
    expect(spoke).toMatch(/width:\s*2\.56px/);
    expect(spoke).toMatch(/height:\s*8px/);
    expect(spoke).toMatch(/border-radius:\s*9999px/);
    expect(spoke).toMatch(/background:\s*rgb\(152 152 157\)/);
    expect(block(HTML, "html.light .kin-ios-spoke")).toMatch(/background:\s*rgb\(92 92 97\)/);
    expect(HTML).toMatch(/animation:\s*kin-ios-spin\s+1s\s+steps\(12,\s*end\)\s+infinite/);
    expect(block(HTML, "@keyframes kin-ios-spin")).toMatch(/rotate\(1turn\)/);
  });

  it("keeps no brand tile and stops animation cleanly under reduced motion", () => {
    for (const gone of ["kin-boot-mark", "kin-boot-ring", "kin-boot-pulse", "M116 116H219"]) {
      expect(HTML).not.toContain(gone);
    }
    expect(HTML).not.toMatch(/<svg\b/);
    const reduced = block(HTML, "@media (prefers-reduced-motion: reduce)");
    expect(reduced).toMatch(/\.kin-ios-spinner\s*\{[^}]*animation:\s*none/);
    expect(reduced).not.toMatch(/display:\s*none|visibility:\s*hidden|opacity:\s*0\b/);
  });

  it("stays self-contained inside #root before the module script", () => {
    const splash = root();
    expect(splash.body).toContain('class="kin-ios-spinner"');
    expect(splash.body).not.toMatch(/https?:\/\//);
    expect(splash.body).not.toMatch(/<link\b|<script\b|<img\b/i);
    for (const m of splash.body.matchAll(/url\(([^)]*)\)/g)) expect(m[1].trim()).toMatch(/^["']?data:/);
    expect(HTML.indexOf('<script type="module"')).toBeGreaterThan(splash.end);
  });
});
