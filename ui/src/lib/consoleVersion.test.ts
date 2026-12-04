import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkConsoleVersion, parseEntryChunk, type ConsoleVersionDeps } from "./consoleVersion";

type TestStorage = ConsoleVersionDeps["storage"];

function memoryStorage(backing = new Map<string, string>()): TestStorage {
  return {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => {
      backing.set(key, value);
    },
  };
}

const brokenStorage: TestStorage = {
  getItem: () => {
    throw new Error("storage unavailable");
  },
  setItem: () => {
    throw new Error("storage unavailable");
  },
};

const index = (entry: string) => `<script type="module" src="${entry}"></script>`;

function setup(
  over: { current?: string | null; html?: string; ok?: boolean; reject?: boolean; storage?: TestStorage } = {},
) {
  const fetchImpl = vi.fn(async () => {
    if (over.reject) throw new TypeError("network error");
    return { ok: over.ok ?? true, text: async () => over.html ?? index("/assets/index-new.js") };
  });
  const reload = vi.fn<() => void>();
  const deps: ConsoleVersionDeps = {
    fetchImpl,
    currentEntry: over.current === undefined ? "/assets/index-old.js" : over.current,
    reload,
    storage: over.storage ?? memoryStorage(),
  };
  return { deps, fetchImpl, reload };
}

describe("parseEntryChunk", () => {
  it.each([
    [
      '<link href="/assets/index-CmDM6QBr.css" /><script type="module" crossorigin src="/assets/index-hlv2Xdq0.js?v=3"></script>',
      "/assets/index-hlv2Xdq0.js",
    ],
    ['<script type="module" src="/src/main.tsx"></script>', null],
    ["<!doctype html><html></html>", null],
    ['<script src="/assets/other.js"></script>', null],
    ['<script src="/assets/index-hlv2Xdq0.js"></script>', null],
  ])("extracts %s -> %s", (html, expected) => {
    expect(parseEntryChunk(html)).toBe(expected);
  });
});

describe("checkConsoleVersion", () => {
  it("reloads once with cache no-store when served entry differs", async () => {
    const { deps, fetchImpl, reload } = setup();
    await expect(checkConsoleVersion(deps)).resolves.toBe("stale");
    expect(fetchImpl).toHaveBeenCalledWith("/", expect.objectContaining({ cache: "no-store" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["matching entry", { current: "/assets/index-same.js", html: index("/assets/index-same.js") }, "current"],
    ["rejected fetch", { reject: true }, "skipped"],
    ["non-ok response", { ok: false }, "skipped"],
    ["missing entry chunk", { html: "<!doctype html><p>portal</p>" }, "skipped"],
    ["dev server entry", { current: "/src/main.tsx" }, "skipped"],
  ] as const)("returns %s without reloading (%s)", async (_label, over, expected) => {
    const { deps, reload, fetchImpl } = setup(over);
    await expect(checkConsoleVersion(deps)).resolves.toBe(expected);
    expect(reload).not.toHaveBeenCalled();
    if ("current" in over && over.current === "/src/main.tsx") expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reloads at most once per stale entry across broken or shared storage", async () => {
    const broken = setup({ storage: brokenStorage });
    await checkConsoleVersion(broken.deps);
    await checkConsoleVersion(broken.deps);
    expect(broken.reload).toHaveBeenCalledTimes(1);

    const backing = new Map<string, string>();
    const first = setup({ storage: memoryStorage(backing) });
    const second = setup({ storage: memoryStorage(backing) });
    await checkConsoleVersion(first.deps);
    await checkConsoleVersion(second.deps);
    expect(first.reload.mock.calls.length + second.reload.mock.calls.length).toBe(1);
  });

  it("wires watchConsoleVersion after first paint in main.tsx", () => {
    const ui = existsSync(join(process.cwd(), "src/main.tsx")) ? process.cwd() : join(process.cwd(), "ui");
    const main = readFileSync(join(ui, "src/main.tsx"), "utf8");
    const call = main.indexOf("watchConsoleVersion();");
    expect(call).toBeGreaterThan(main.indexOf("createRoot(root).render"));
    for (const token of [
      'script[type="module"][src*="/assets/index-"]',
      'document.addEventListener("visibilitychange"',
      'document.visibilityState === "visible"',
      'window.addEventListener("pageshow"',
      "if (event.persisted)",
    ]) {
      expect(main).toContain(token);
    }
    expect(main).not.toContain("querySelector<HTMLScriptElement>('script[type=\"module\"][src]')");
  });
});
