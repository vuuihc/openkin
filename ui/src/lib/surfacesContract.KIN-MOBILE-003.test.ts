/**
 * KIN-MOBILE-003 — the TestFlight cutover story, asserted from its signature.
 *
 * No `mobile-rn/` cutover test exists yet: this story is `draft` and the owner
 * signs it before any product code moves. So this file pins the half that is
 * true now:
 *
 * - the contract and its registry row agree on a state (the set survives
 *   `approved` / `covered`, so the sign and the delivery do not edit it);
 * - every path the registry claims as an owner exists, and every registered
 *   test exists and names the story;
 * - the acceptance table's planned RN tests are still planned, under
 *   `mobile-rn/src/`, and not registered until the delivery lands;
 * - the review page is a local Figma-first page whose every frame is on disk;
 * - the page's state meta cannot drift from the contract's `状态：` line;
 * - the 现在 section's three facts still resolve at the cited line.
 *
 * DOM-free: `node:fs` plus this file's own location, no cwd, no React.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../../", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

const story = read("docs/product/stories/KIN-MOBILE-003.md");
const review = read("docs/product/stories/KIN-MOBILE-003.review.html");
const registry = JSON.parse(read("docs/product/stories/registry.json")) as {
  stories: { id: string; state: string; ownerPaths?: string[]; tests?: string[] }[];
};
const row = registry.stories.find((s) => s.id === "KIN-MOBILE-003");
const state = story.match(/^状态：(.+)$/m)?.[1]?.trim();

/** The planned test files the acceptance table names, whatever the runner. */
function acceptanceTests(text: string): string[] {
  const table = text.slice(text.indexOf("## 验收"), text.indexOf("## 证据"));
  const paths = [...table.matchAll(/`((?:ui\/src|mobile-rn)\/[^`]+)`/g)].map((m) => m[1]);
  return [...new Set(paths.filter((p) => /\.(test|dom\.test)\.(ts|tsx)$/.test(p)))].sort();
}

describe("KIN-MOBILE-003 signature", () => {
  it("records one state in both the contract and the registry", () => {
    expect(state, "the contract records no 状态 line").toBeDefined();
    expect(
      ["draft", "approved", "covered", "blocked", "failing"],
      `contract state ${state}`,
    ).toContain(state);
    expect(row?.state, "no registry row for KIN-MOBILE-003").toBeDefined();
    expect(row?.state, "the contract and the registry disagree").toBe(state);
  });

  it("registers its guard and keeps every claimed path real", () => {
    const guard = "ui/src/lib/surfacesContract.KIN-MOBILE-003.test.ts";
    expect(row?.tests, "the guard is not registered").toContain(guard);
    for (const test of row?.tests ?? []) {
      expect(existsSync(new URL(test, root)), `${test} is missing`).toBe(true);
      expect(read(test), `${test} does not name the story`).toContain("KIN-MOBILE-003");
    }
    for (const owner of row?.ownerPaths ?? []) {
      expect(existsSync(new URL(owner, root)), `${owner} is missing`).toBe(true);
    }
  });

  it("keeps the acceptance tests planned under mobile-rn/src until delivery", () => {
    const planned = acceptanceTests(story).filter((p) => p.startsWith("mobile-rn/"));
    expect(planned.length, "no planned mobile-rn acceptance test").toBeGreaterThanOrEqual(2);
    for (const test of planned) {
      expect(test.startsWith("mobile-rn/src/"), `${test} is outside mobile-rn/src`).toBe(true);
      // Planned means not delivered: the signature registers only this guard.
      expect(row?.tests, `${test} is registered before delivery`).not.toContain(test);
    }
  });

  it("ships a local Figma-first page whose frames all exist", () => {
    expect(review).toContain('<meta name="kin-review-format" content="figma-flow-v1">');
    expect(review).toContain("用户流程");
    expect(review).toContain("width=device-width");
    expect(review).toContain("<h2>MECE");
    expect(review).not.toContain("（填）");
    const localOnly = review.replace(/xmlns=['"]http:\/\/www\.w3\.org\/2000\/svg['"]/g, "");
    expect(localOnly).not.toMatch(/<(?:script|img|link)[^>]+(?:src|href)=["']https?:\/\//i);

    const frames = [
      ...new Set(
        [...review.matchAll(/KIN-MOBILE-003\.figma\/frames\/[^"'\s>]+\.svg/g)].map((m) => m[0]),
      ),
    ].sort();
    expect(frames.length, "fewer than four frames").toBeGreaterThanOrEqual(4);
    for (const frame of frames) {
      expect(existsSync(new URL(`docs/product/stories/${frame}`, root)), frame).toBe(true);
    }
  });

  it("cannot update the page's state without the contract's", () => {
    const pageState = review.match(/<meta name="kin-story-state" content="([^"]+)">/)?.[1];
    expect(pageState, "the page has no kin-story-state meta").toBeDefined();
    expect(pageState, "the page and the contract disagree").toBe(state);
  });

  it("rests the 现在 section on three facts that still resolve where cited", () => {
    expect(story).toContain("docs/product/stories/KIN-MOBILE-001.md:42");
    expect(story).toContain("mobile-rn/scripts/release-ios.sh:39");
    expect(story).toContain("mobile-rn/README.md:104");
    const deferral = read("docs/product/stories/KIN-MOBILE-001.md").split("\n")[41];
    expect(deferral, "KIN-MOBILE-001.md:42 no longer defers the cutover").toContain(
      "独立 cutover 故事",
    );
    const source = read("mobile-rn/scripts/release-ios.sh").split("\n")[38];
    expect(source, "release-ios.sh:39 no longer sources the Capacitor library").toContain(
      "mobile/scripts/lib/export-args.sh",
    );
    const stillExists = read("mobile-rn/README.md").split("\n")[103];
    expect(stillExists, "README.md:104 no longer says mobile/ still exists").toContain(
      "still exists and is not deleted",
    );
  });
});
