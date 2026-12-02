/**
 * KIN-START-002 — the phone's 新建 conversation story, asserted from its signature.
 *
 * No `mobile-rn/` behaviour test exists yet: this story is `draft` and must be signed
 * before product code is written. So this file pins the half that is true now:
 *
 * - the contract and its registry row agree on a state (the set survives `approved` /
 *   `covered`, so the sign and the delivery do not have to edit this guard first);
 * - every path the registry claims as an owner exists, and every registered test exists
 *   and names the story;
 * - the acceptance table's planned RN tests are still planned (or, once `covered`, real);
 * - the review page is a local Figma-first page whose every referenced frame is on disk;
 * - the page's state meta cannot drift from the contract's `状态：` line;
 * - the two facts the 现在 section rests on still resolve at the cited line
 *   (the pre-delivery citation is read from `origin/main`, because delivery
 *   rewrote that comment and moved its line on the branch).
 *
 * DOM-free: `node:fs`, one `git show`, plus this file's own location, no cwd,
 * no React.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = new URL("../../../", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

const story = read("docs/product/stories/KIN-START-002.md");
const review = read("docs/product/stories/KIN-START-002.review.html");
const registry = JSON.parse(read("docs/product/stories/registry.json")) as {
  stories: { id: string; state: string; ownerPaths?: string[]; tests?: string[] }[];
};
const row = registry.stories.find((s) => s.id === "KIN-START-002");
const state = story.match(/^状态：(.+)$/m)?.[1]?.trim();

/** The planned test files the acceptance table names, whatever the runner. */
function acceptanceTests(text: string): string[] {
  const table = text.slice(text.indexOf("## 验收"), text.indexOf("## 证据"));
  const paths = [...table.matchAll(/`((?:ui\/src|mobile-rn)\/[^`]+)`/g)].map((m) => m[1]);
  return [...new Set(paths.filter((p) => /\.(test|dom\.test)\.(ts|tsx)$/.test(p)))].sort();
}

describe("KIN-START-002 signature", () => {
  it("records one state in both the contract and the registry", () => {
    expect(state, "the contract records no 状态 line").toBeDefined();
    expect(["draft", "approved", "covered", "failing"], `contract state ${state}`).toContain(state);
    expect(row?.state, "no registry row for KIN-START-002").toBeDefined();
    expect(row?.state, "the contract and the registry disagree").toBe(state);
  });

  it("registers its guard and keeps every claimed path real", () => {
    const guard = "ui/src/lib/surfacesContract.KIN-START-002.test.ts";
    expect(row?.tests, "the guard is not registered").toContain(guard);
    for (const test of row?.tests ?? []) {
      expect(existsSync(new URL(test, root)), `${test} is missing`).toBe(true);
    }
    for (const owner of row?.ownerPaths ?? []) {
      expect(existsSync(new URL(owner, root)), `${owner} is missing`).toBe(true);
    }
  });

  it("keeps the acceptance tests planned until the story is covered", () => {
    const planned = acceptanceTests(story).filter((p) => p.startsWith("mobile-rn/"));
    expect(planned).toEqual([
      "mobile-rn/src/screens/Start.entry.test.tsx",
      "mobile-rn/src/screens/Start.failure.test.tsx",
      "mobile-rn/src/screens/Start.send.test.tsx",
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
        [...review.matchAll(/KIN-START-002\.figma\/frames\/[^"'\s>]+\.svg/g)].map((m) => m[0]),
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

  it("keeps the target and run-settings editors out of this story", () => {
    // CEO cut 2026-12-01: this story is the default-target end-to-end create only.
    expect(story).toContain("默认目标");
    expect(story).toContain("目标与运行设置编辑"); // names where the editors went
    expect(story).not.toContain("底部选择面"); // no picker sheet in this story

    const scoped = story.slice(
      story.indexOf("### 2. 定位：默认目标（只读）"),
      story.indexOf("### 5. 执行：发送"),
    );
    expect(scoped).toContain("它不可点");
    expect(scoped).toContain("本条没有选择面");
    expect(scoped).toContain("不能逐项改值");
    expect(scoped).toContain("只展开同一份只读摘要");
    expect(scoped).not.toContain("选设备与项目");
    expect(scoped).not.toContain("修改：选");
    expect(scoped).not.toContain("点一行再选一个值");
    expect(scoped).not.toContain("已选设备与项目");
    expect(scoped).not.toContain("选择面打开后焦点");
  });

  it("rests the 现在 section on two facts that still resolve where cited", () => {
    expect(story).toContain("docs/product/IA.md:46");
    const iaLine = read("docs/product/IA.md").split("\n")[45];
    expect(iaLine, "IA.md:46 no longer signs the per-device 新建").toContain(
      "每台设备标题旁可新建",
    );
    expect(story).toContain("mobile-rn/src/screens/ConversationList.tsx:836");
    // The 现在 section is the pre-delivery record, and delivery rewrote that
    // comment and moved its line, so the cited line is read from origin/main.
    const mainList = execFileSync(
      "git",
      ["show", "origin/main:mobile-rn/src/screens/ConversationList.tsx"],
      { cwd: fileURLToPath(root), encoding: "utf8" },
    );
    const listLine = mainList.split("\n")[835];
    expect(
      listLine,
      "origin/main's ConversationList.tsx:836 no longer says the list draws no entry",
    ).toContain("draws no 新建");
    if (state === "covered") {
      // The 现在 section is the pre-delivery record; delivery turned its "no
      // entry" comment into the entry itself, so the covered branch proves it.
      const list = read("mobile-rn/src/screens/ConversationList.tsx");
      expect(list, "the delivered list draws no 新建 entry").toContain('t("start.entry")');
      for (const test of acceptanceTests(story).filter((p) => p.startsWith("mobile-rn/")))
        expect(read(test), `${test} does not name the story`).toContain("KIN-START-002");
    }
  });
});
