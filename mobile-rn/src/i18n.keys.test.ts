import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "@jest/globals";
import { en, zh } from "./i18n";

const MOBILE_ROOT = path.resolve(__dirname, "..");
const LITERAL_T = /(?<![\w.])t\(\s*"([^"]+)"/g;

export type Asked = { line: number; key: string };
export type Missing = Asked & { file: string };

export const keysIn = (text: string): Asked[] =>
  [...text.matchAll(LITERAL_T)].map((match) => ({
    line: text.slice(0, match.index ?? 0).split("\n").length,
    key: match[1]!,
  }));

export function resolves(tree: unknown, key: string): string | undefined {
  let current: unknown = tree;
  for (const part of key.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return typeof current === "string" ? current : undefined;
}

export function scanned(relativePath: string): boolean {
  const normal = relativePath.split(path.sep).join("/");
  return /\.(ts|tsx)$/.test(normal) && !/\.(test|spec|mutants)\./.test(normal) && !normal.split("/").includes("node_modules");
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

export function missingKeys(root: string = MOBILE_ROOT): Missing[] {
  return [...walk(path.join(root, "src")), ...walk(path.join(root, "app"))].flatMap((full) => {
    const relative = path.relative(root, full).split(path.sep).join("/");
    if (!scanned(relative)) return [];
    return keysIn(fs.readFileSync(full, "utf8"))
      .filter((ask) => resolves(zh, ask.key) === undefined || resolves(en, ask.key) === undefined)
      .map((ask) => ({ file: relative, ...ask }));
  });
}

describe("KIN-MOBILE-002 R6 phone i18n key contract", () => {
  it("KIN-MOBILE-002 R6: every t() key the phone source asks for exists in both catalogs", () => {
    const missing = missingKeys();
    expect({ count: missing.length, hits: missing.map((h) => `${h.file}:${h.line} ${h.key}`).join("\n") }).toEqual({ count: 0, hits: "" });
  });

  it("KIN-MOBILE-002 R6: the scanner extracts literal keys and resolves them in both catalogs", () => {
    expect(keysIn('const label = t("chat.progress.input");')).toEqual([{ line: 1, key: "chat.progress.input" }]);
    expect(keysIn('t(\n  "chat.progress.output",\n)')).toEqual([{ line: 1, key: "chat.progress.output" }]);
    expect(resolves(zh, "chat.progress.input")).toBe("输入");
    expect(resolves(en, "chat.progress.input")).toBe("Input");
    expect(resolves(zh, "progress.input")).toBeUndefined();
    expect(resolves(en, "progress.input")).toBeUndefined();
  });

  it.each([
    ["const label = t(WINDOW_LABEL_KEYS[days]);"],
    ['const label = realT("chat.progress.input");'],
    ['const label = screen.t("chat.progress.input");'],
  ])("KIN-MOBILE-002 R6: non-literal and lookalike call %s yields no keys", (snippet) => {
    expect(keysIn(snippet)).toEqual([]);
  });

  it.each([
    ["src/screens/ProviderUsage.tsx", true],
    ["app/index.tsx", true],
    ["src/screens/ProviderUsage.test.tsx", false],
    ["src/screens/ProviderUsage.visual.test.tsx", false],
    ["src/screens/ProviderUsage.visual.mutants.json", false],
    ["src/i18n.keys.test.ts", false],
    ["node_modules/expo/index.ts", false],
  ] as const)("KIN-MOBILE-002 R6: scanned(%s) === %s", (rel, expected) => {
    expect(scanned(rel)).toBe(expected);
  });
});
