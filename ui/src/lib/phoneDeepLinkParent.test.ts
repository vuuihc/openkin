// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { synthesizePhoneParent } from "./phoneDeepLinkParent";

type ListMarker = { token: string; parentIdx: number | null };
const markerAtCurrent = () =>
  (window.history.state as { usr?: { kinListParent?: ListMarker } } | null)?.usr?.kinListParent;
const recordedLists = (): Record<string, { idx: number | null; url: string }> =>
  JSON.parse(window.sessionStorage.getItem("kin.listParents") ?? "{}");
const here = () => window.location.pathname + window.location.search;

async function backTo(url: string, idx: number): Promise<void> {
  window.history.back();
  await waitFor(() => expect(here()).toBe(url));
  expect((window.history.state as { idx?: number }).idx).toBe(idx);
}

function viewport(wide: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 768px)" ? wide : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

beforeEach(() => {
  viewport(false);
  window.history.replaceState({ idx: 0, key: "seed" }, "", "/routines");
});

afterEach(() => {
  window.history.replaceState({ idx: 0 }, "", "/");
  vi.unstubAllGlobals();
});

describe("synthesizePhoneParent", () => {
  it.each([
    ["/routines", { idx: 0, key: "seed" }, false],
    ["/agents", { idx: 0, key: "seed" }, false],
    ["/settings", { idx: 0, key: "seed" }, false],
    ["/sessions?scope=archived", { idx: 0, key: "seed" }, false],
    ["/sessions?search=alpha", { idx: 0 }, false],
    ["/", { idx: 0 }, false],
    ["/routines", { idx: 1, key: "from-app" }, false],
    ["/tasks/example?panel=files&file=notes.md", { idx: 2, key: "from-app" }, false],
  ])("leaves %s (%o) untouched -> false", (url, state, wide) => {
    viewport(wide);
    window.history.replaceState(state, "", url);
    expect(synthesizePhoneParent()).toBe(false);
    expect(here()).toBe(url);
    expect((window.history.state as { idx?: number }).idx).toBe(state.idx);
  });

  it("ignores desktop wide layout or missing matchMedia", () => {
    viewport(true);
    window.history.replaceState({ idx: 0, key: "seed" }, "", "/tasks/example?panel=files&file=notes.md");
    expect(synthesizePhoneParent()).toBe(false);
    expect((window.history.state as { idx?: number }).idx).toBe(0);

    vi.stubGlobal("matchMedia", undefined);
    expect(synthesizePhoneParent()).toBe(false);
  });

  it("preserves hash and synthesizes expected parent stack depth per cold route", async () => {
    window.history.replaceState({ idx: 0, key: "seed" }, "", "/tasks/example#run-now");
    expect(synthesizePhoneParent()).toBe(true);
    expect(window.location.hash).toBe("#run-now");
    expect(window.history.state.idx).toBe(1);

    for (const [url, expectedBack] of [
      ["/tasks/example?focus=appr-1", ["/sessions"]],
      ["/projects/p1?panel=files&file=notes.md", ["/sessions"]],
      ["/tasks/example?panel=files", ["/tasks/example", "/sessions"]],
      ["/tasks/example?panel=pr", ["/tasks/example", "/sessions"]],
      ["/tasks/example?panel=pr&file=notes.md", ["/tasks/example", "/sessions"]],
      ["/tasks/example?panel=files&file=notes.md", ["/tasks/example?panel=files", "/tasks/example", "/sessions"]],
    ] as const) {
      window.history.replaceState({ idx: 0, key: "seed" }, "", url);
      expect(synthesizePhoneParent()).toBe(true);
      expect(here()).toBe(url);
      expect((window.history.state as { idx?: number }).idx).toBe(expectedBack.length);
      for (let i = 0; i < expectedBack.length; i++) {
        await backTo(expectedBack[i]!, expectedBack.length - 1 - i);
      }
    }

    // Verify marker linkage on cold file deep link after stepping back to task.
    window.history.replaceState({ idx: 0, key: "seed" }, "", "/tasks/example?panel=files&file=notes.md");
    synthesizePhoneParent();
    await backTo("/tasks/example?panel=files", 2);
    await backTo("/tasks/example", 1);
    const m = markerAtCurrent();
    expect(m?.parentIdx).toBe(0);
    expect(recordedLists()[m!.token]).toEqual({ idx: 0, url: "/sessions" });
  });

  it("is called before createRoot(root).render in main.tsx", () => {
    const ui = existsSync(join(process.cwd(), "src/pages")) ? process.cwd() : join(process.cwd(), "ui");
    const main = readFileSync(join(ui, "src/main.tsx"), "utf8");
    const call = main.indexOf("synthesizePhoneParent()");
    expect(call).toBeGreaterThan(-1);
    expect(call).toBeLessThan(main.indexOf("createRoot(root).render"));
  });
});
