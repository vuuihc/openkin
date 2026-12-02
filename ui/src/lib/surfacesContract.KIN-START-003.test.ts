/**
 * KIN-START-003 — the phone draft's 目标 and run-settings sheets, asserted from
 * its signature.
 *
 * The story is `draft` and must be signed before `mobile-rn/` product code is
 * written, so this guard pins only what must be true of the signed design:
 *
 * - the contract and its registry row agree on one reachable state (the set
 *   survives `approved` / `covered`, so the sign and the delivery do not have
 *   to edit this guard first);
 * - its 范围 owns both sheets, and the neighbouring entry, defaults and web
 *   surfaces each name their own story;
 * - every path the registry claims exists, and every registered test names the
 *   story;
 * - the review page is a local Figma-first page whose every referenced frame
 *   is on disk, and its state meta cannot drift from the contract's `状态：`;
 * - the acceptance table's planned `mobile-rn/` tests stay planned until the
 *   story is `covered`.
 *
 * DOM-free: `node:fs` plus this file's own location, no cwd, no React.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../../", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

const story = read("docs/product/stories/KIN-START-003.md");
const review = read("docs/product/stories/KIN-START-003.review.html");
const registry = JSON.parse(read("docs/product/stories/registry.json")) as {
  stories: { id: string; state: string; ownerPaths?: string[]; tests?: string[] }[];
};
const row = registry.stories.find((s) => s.id === "KIN-START-003");
const state = story.match(/^状态：(.+)$/m)?.[1]?.trim();

/** One contract section, from its heading to the next `## ` heading. */
function section(text: string, heading: string): string {
  const start = text.indexOf(heading);
  if (start < 0) return "";
  const rest = text.slice(start + heading.length);
  const end = rest.search(/^## /m);
  return end < 0 ? rest : rest.slice(0, end);
}

/** The planned test files the acceptance table names, whatever the runner. */
function acceptanceTests(text: string): string[] {
  const table = text.slice(text.indexOf("## 验收"), text.indexOf("## 证据"));
  const paths = [...table.matchAll(/`((?:ui\/src|mobile-rn)\/[^`]+)`/g)].map((m) => m[1]);
  return [...new Set(paths.filter((p) => /\.(test|dom\.test)\.(ts|tsx)$/.test(p)))].sort();
}

describe("KIN-START-003 signature", () => {
  it("records one state in both the contract and the registry", () => {
    expect(state, "the contract records no 状态 line").toBeDefined();
    expect(["draft", "approved", "covered", "failing"], `contract state ${state}`).toContain(state);
    expect(row?.state, "no registry row for KIN-START-003").toBeDefined();
    expect(row?.state, "the contract and the registry disagree").toBe(state);
  });

  it("registers its guard and keeps every claimed path real", () => {
    const guard = "ui/src/lib/surfacesContract.KIN-START-003.test.ts";
    expect(row?.tests, "the guard is not registered").toContain(guard);
    for (const test of row?.tests ?? []) {
      expect(existsSync(new URL(test, root)), `${test} is missing`).toBe(true);
    }
    for (const owner of row?.ownerPaths ?? []) {
      expect(existsSync(new URL(owner, root)), `${owner} is missing`).toBe(true);
    }
  });

  it("owns the target sheet and the run-settings editing", () => {
    const scope = section(story, "## 范围");
    const doing = scope.slice(scope.indexOf("做："), scope.indexOf("不做"));

    // The two controls this story exists for, pinned by the design's own
    // wording: a bare 目标/底部/Agent substring would survive deleting the
    // sheet bullets or falling back to a native ActionSheet or a read-only row.
    expect(doing, "范围 做 does not open the 目标 bottom sheet").toContain(
      "打开「目标」底部 sheet",
    );
    expect(doing, "范围 做 does not apply the target through its one primary button").toContain(
      "点唯一的实心按钮「用这个目标」",
    );
    expect(doing, "范围 做 does not open the run-settings bottom sheet").toContain(
      "「Agent · 模型 · 权限」入口可点，打开同名底部 sheet",
    );
    expect(doing, "范围 做 does not open a row's options as a second layer").toContain(
      "盖出该行的选项层（第二层），同时只盖一层",
    );

    // Every cut-out names the story that now owns it.
    const notDoing = scope.slice(scope.indexOf("不做"));
    for (const id of ["KIN-START-002", "KIN-SETTINGS-001", "KIN-START-001"]) {
      expect(notDoing, `范围 不做 does not hand ${id} its destination`).toMatch(
        new RegExp(`^\\s*- .*${id}`, "m"),
      );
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
        [...review.matchAll(/KIN-START-003\.figma\/frames\/[^"'\s>]+\.svg/g)].map((m) => m[0]),
      ),
    ].sort();
    expect(frames.length, "fewer than two frames").toBeGreaterThanOrEqual(2);
    for (const frame of frames) {
      expect(existsSync(new URL(`docs/product/stories/${frame}`, root)), frame).toBe(true);
    }
  });

  it("cannot update the page's state without the contract's", () => {
    const pageState = review.match(/<meta name="kin-story-state" content="([^"]+)">/)?.[1];
    expect(pageState, "the page has no kin-story-state meta").toBeDefined();
    expect(pageState, "the page and the contract disagree").toBe(state);
  });

  it("keeps the acceptance tests planned until the story is covered", () => {
    const planned = acceptanceTests(story).filter((p) => p.startsWith("mobile-rn/"));
    expect(planned).toEqual([
      "mobile-rn/src/screens/Start.runSettings.test.tsx",
      "mobile-rn/src/screens/Start.targetSheet.test.tsx",
    ]);
    for (const test of planned) {
      if (state === "covered") {
        // Delivery: the file is written and registered; the guard now proves the claim.
        expect(row?.tests, `${test} is not registered`).toContain(test);
        expect(existsSync(new URL(test, root)), `${test} is missing`).toBe(true);
      } else {
        // No `mobile-rn/` product code before the signature.
        expect(row?.tests, `${test} is registered before delivery`).not.toContain(test);
        expect(existsSync(new URL(test, root)), `${test} exists before delivery`).toBe(false);
      }
    }
  });
});
