import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));

const read = (rel: string) => readFileSync(join(UI, rel), "utf8");

/** The class list of the last `<tag className="…">` before `needle`. */
function classesBefore(source: string, needle: string, tag: string): string {
  const at = source.indexOf(needle);
  if (at === -1) return "";
  const re = new RegExp(`<${tag} className="([^"]*)"`, "g");
  const all = [...source.slice(0, at).matchAll(re)];
  return all[all.length - 1]?.[1] ?? "";
}

/** Both halves of the gate, in either order. */
function gated(classes: string): { hidden: boolean; restored: boolean } {
  const tokens = classes.split(/\s+/);
  return {
    hidden: tokens.includes("hidden"),
    restored: tokens.some((t) => /^sm:(block|inline|inline-flex|flex)$/.test(t)),
  };
}

describe("keyboard legends on a phone", () => {
  it("hides the session view's A/D legend below sm, and keeps it above", () => {
    const source = read("src/pages/TaskDetailPage.tsx");
    const classes = classesBefore(source, "question.hintKeys", "p");
    expect(classes).not.toBe("");
    expect(gated(classes)).toEqual({ hidden: true, restored: true });
  });

  it("hides the key letters inside the approval buttons below sm", () => {
    const source = read("src/components/cards/ApprovalCard.tsx");
    const spans = [...source.matchAll(/<span className="([^"]*)">([AD])<\/span>/g)].map((m) => ({
      classes: m[1] ?? "",
      letter: m[2] ?? "",
    }));
    // Both buttons, or this guard is watching half of the pair.
    expect(spans.map((s) => s.letter).sort()).toEqual(["A", "D"]);
    for (const span of spans) {
      expect({ letter: span.letter, ...gated(span.classes) }).toEqual({
        letter: span.letter,
        hidden: true,
        restored: true,
      });
    }
  });

  it("keeps the composer's legends on the card's width, not the viewport", () => {
    const composer = read("src/components/chat/Composer.tsx");
    expect(composer).toMatch(/hidden @xl:inline-flex/);
    expect(composer).not.toMatch(/hidden sm:inline-flex/);
    const atLegend = composer.slice(
      Math.max(0, composer.indexOf('"composer.agent"') - 480),
      composer.indexOf('"composer.agent"'),
    );
    expect(atLegend).toMatch(/@xl:inline-flex/);
    expect(atLegend).not.toMatch(/sm:(block|inline|inline-flex|flex)/);
  });
});
