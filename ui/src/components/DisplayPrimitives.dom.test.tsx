// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import DeltaInline, { FileSize } from "./changedFileFace";
import HighlightedText from "./HighlightedText";
import IosSpinner from "./IosSpinner";
import { PageListSkeleton, SessionListSkeleton } from "./Skeleton";

describe("IosSpinner", () => {
  const cssBlock = (css: string, opening: string) => {
    const start = css.indexOf(opening);
    let depth = 0;
    for (let i = start; i < css.length; i += 1) {
      if (css[i] === "{") depth += 1;
      if (css[i] === "}" && (depth -= 1) === 0) return css.slice(start, i + 1);
    }
    throw new Error(`unclosed block: ${opening}`);
  };

  it("renders 12 hidden spokes with CSS steps(12, end) and reduced-motion pause", () => {
    const { container, rerender } = render(<IosSpinner />);
    const wheel = container.querySelector(".kin-ios-spinner") as HTMLElement;
    expect(wheel.getAttribute("aria-hidden")).toBe("true");
    const spokes = wheel.querySelectorAll("span");
    expect(spokes).toHaveLength(12);
    expect(Number(spokes[0]!.style.opacity)).toBe(1);
    expect(Number(spokes[11]!.style.opacity)).toBeCloseTo(0.15);
    expect(container.querySelector("svg")).toBeNull();
    expect(wheel.style.width).toBe("28px");
    expect(container.innerHTML).not.toContain("animation");
    rerender(<IosSpinner size={40} />);
    expect((container.querySelector(".kin-ios-spinner") as HTMLElement).style.width).toBe("40px");

    const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
    expect(css).toMatch(/@keyframes\s+kin-ios-spin\b/);
    expect(cssBlock(css, ".kin-ios-spinner {")).toMatch(/animation:\s*kin-ios-spin\s+1s\s+steps\(12,\s*end\)\s+infinite/);
    expect(cssBlock(css, "@media (prefers-reduced-motion: reduce)")).toMatch(/\.kin-ios-spinner\s*\{[^}]*animation:\s*none/);
  });
});

describe("FileSize & DeltaInline", () => {
  const textOf = (node: unknown): string => {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join("");
    const el = node as ReactElement<{ children?: unknown }> & { type?: unknown };
    return typeof el.type === "function" ? textOf((el.type as (p: unknown) => unknown)(el.props)) : textOf(el.props.children);
  };

  it.each([
    [null, null, "size unknown"],
    [undefined, undefined, "size unknown"],
    [null, 0, "size unknown"],
    [0, null, "size unknown"],
    [null, 5, "−5"],
    [3, null, "+3"],
    [0, 0, "±0"],
    [3, 5, "+3 −5"],
  ] as const)("FileSize(%s, %s) -> %s", (additions, deletions, expected) => {
    expect(textOf(FileSize({ additions, deletions, label: "size unknown" }))).toBe(expected);
  });

  it("matches DeltaInline output", () => {
    expect(textOf(DeltaInline({ additions: 3, deletions: 5 }))).toBe("+3 −5");
    expect(textOf(DeltaInline({ additions: 0, deletions: 0 }))).toBe("±0");
  });
});

describe("Skeleton", () => {
  it("renders accessible status shells for page/sidebar SessionListSkeleton and card/rows PageListSkeleton", () => {
    const sPage = render(<SessionListSkeleton shell="page" label="Loading sessions…" />);
    const sp = screen.getByRole("status", { name: "Loading sessions…" });
    expect(sp.hasAttribute("aria-busy")).toBe(false);
    expect(sp.querySelectorAll(".kin-skeleton").length).toBeGreaterThanOrEqual(6);
    expect(sp.querySelector(".px-4")).toBeTruthy();
    sPage.unmount();

    const sSide = render(<SessionListSkeleton shell="sidebar" label="Loading sessions…" />);
    expect(screen.getByRole("status").querySelector(".px-2")).toBeTruthy();
    expect(screen.getByRole("status").querySelector(".pl-4")).toBeTruthy();
    sSide.unmount();

    const pCard = render(<PageListSkeleton rows={3} label="Loading routines…" />);
    expect(screen.getByRole("status", { name: "Loading routines…" }).querySelectorAll(".kin-skeleton-card")).toHaveLength(3);
    pCard.unmount();

    render(<PageListSkeleton variant="rows" rows={4} label="Loading projects…" />);
    const pr = screen.getByRole("status", { name: "Loading projects…" });
    expect(pr.querySelectorAll(".kin-skeleton-card")).toHaveLength(0);
    expect(pr.querySelectorAll(".min-h-11")).toHaveLength(4);
  });
});

describe("HighlightedText", () => {
  it.each([
    ["note the note", "note", 2, "note"],
    ["Fix The Parser", "the parser", 1, "The Parser"],
    ["parser fix", "parser", 1, "parser"],
    ["anything", "  ", 0, undefined],
    ["anything", "zzz", 0, undefined],
  ] as const)("highlights %j with query %j", (text, query, count, firstMark) => {
    const { container } = render(<HighlightedText text={text} query={query} />);
    const marks = container.querySelectorAll("mark");
    expect(marks).toHaveLength(count);
    expect(container.textContent).toBe(text);
    if (firstMark !== undefined) expect(marks[0]!.textContent).toBe(firstMark);
  });
});
