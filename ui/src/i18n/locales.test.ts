import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DEFAULT_LANG_TAG, DEFAULT_LOCALE, en, zh } from "./index";
import { AUTH_ERROR_CODES } from "../lib/accountGate";

const paths = (tree: unknown, prefix = ""): string[] =>
  tree === null || typeof tree !== "object"
    ? [prefix]
    : Object.entries(tree as Record<string, unknown>).flatMap(([k, v]) => paths(v, prefix ? `${prefix}.${k}` : k));

const leaves = (tree: unknown, prefix = ""): Array<[string, string]> =>
  typeof tree === "string"
    ? [[prefix, tree]]
    : tree === null || typeof tree !== "object"
      ? []
      : Object.entries(tree as Record<string, unknown>).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));

describe("locale catalogs", () => {
  it("have matching keys, non-blank strings, matching placeholders, and every auth error", () => {
    const zhPaths = paths(zh).sort(), enPaths = paths(en).sort();
    expect(enPaths.filter((p) => !zhPaths.includes(p))).toEqual([]);
    expect(zhPaths.filter((p) => !enPaths.includes(p))).toEqual([]);

    for (const [name, catalog] of [["zh", zh], ["en", en]] as const) {
      const blank = paths(catalog).filter((path) => {
        let cur: unknown = catalog;
        for (const part of path.split(".")) cur = (cur as Record<string, unknown>)[part];
        return typeof cur !== "string" || cur.trim() === "";
      });
      expect(blank, name).toEqual([]);
    }

    const tokens = (v: string) => [...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    const zhMap = new Map(leaves(zh));
    expect(leaves(en).filter(([p, v]) => zhMap.has(p) && tokens(v) !== tokens(zhMap.get(p)!)).map(([p]) => p)).toEqual([]);

    for (const code of AUTH_ERROR_CODES) {
      expect(typeof en.account.errors[code], `en ${code}`).toBe("string");
      expect(typeof zh.account.errors[code], `zh ${code}`).toBe("string");
    }
  });
});

describe("vocabulary & typography", () => {
  it("preserves conversation vs routine terminology, ellipsis rule, separators, and index.html lang", () => {
    const drifted = [
      ["nav.newSessionIn", zh.nav.newSessionIn, en.nav.newSessionIn],
      ["task.notFound", zh.task.notFound, en.task.notFound],
      ["usage.taskSummary", zh.usage.taskSummary, en.usage.taskSummary],
      ["usage.cacheUnknown", zh.usage.cacheUnknown, en.usage.cacheUnknown],
      ["usage.tasks", zh.usage.tasks, en.usage.tasks],
      ["usage.taskCount", zh.usage.taskCount, en.usage.taskCount],
      ["agents.tasksCount", zh.agents.tasksCount, en.agents.tasksCount],
    ] as const;
    for (const [path, zhVal, enVal] of drifted) {
      expect(zhVal, path).toContain("对话");
      expect(zhVal, path).not.toMatch(/会话|任务/);
      expect(enVal, path).toMatch(/conversation/i);
      expect(enVal, path).not.toMatch(/session|task/i);
    }

    expect(zh.nav.routines).toBe("例行任务");
    expect(en.nav.routines).toBe("Routines");
    expect(zh.routines.searchPlaceholder).toBe("搜索例行任务");
    expect(zh.routines.loadMore).toBe("加载更多例行任务");
    expect(leaves(zh.routines, "routines").filter(([, v]) => /Routine|例程/.test(v)).map(([p]) => p)).toEqual([]);

    for (const [name, catalog] of [["zh", zh], ["en", en]] as const) {
      expect(leaves(catalog).filter(([, v]) => v.includes("...")).map(([p]) => p), name).toEqual([]);
    }
    expect(zh.common.labelSeparator).toBe("：");
    expect(en.common.labelSeparator).toBe(": ");
    const html = readFileSync(fileURLToPath(new URL("../../index.html", import.meta.url)), "utf8");
    expect(html).toContain(`<html lang="${DEFAULT_LANG_TAG}"`);
    expect(DEFAULT_LOCALE).toBe("zh");
  });
});
