// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createJiti } from "jiti";
import { useState } from "react";
import { compile } from "tailwindcss";
import type { Config } from "tailwindcss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { t } from "../../i18n";
import type { ChangedFile } from "../../lib/changedFiles";
import WorkspacePanel from "./WorkspacePanel";

/**
 * KIN-RESULT-004: a media row opens one player instead of a text read; leaving
 * releases it, and the tablet's coarse pointer gives the pane a 44×44 floor.
 */

vi.mock("./CodeViewer", () => ({
  default: ({ path }: { path: string }) => <div data-testid="code-viewer">{path}</div>,
}));

const readTaskSourceFile = vi.fn();
const readWorkspaceFile = vi.fn();
const fetchFileBytes = vi.fn();

vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return {
    ...actual,
    fetchFileBytes: (...args: unknown[]) => fetchFileBytes(...args),
    readTaskSourceFile: (...args: unknown[]) => readTaskSourceFile(...args),
    readWorkspaceFile: (...args: unknown[]) => readWorkspaceFile(...args),
    listTaskSourceTree: () => Promise.resolve({ path: ".", entries: [] }),
    listWorkspaceTree: () => Promise.resolve({ path: ".", entries: [] }),
    listTaskWorkspaces: () => Promise.resolve([]),
    getTaskSourceChanges: () => Promise.resolve({ changes: [] }),
    getWorkspaceDiff: () => Promise.resolve({ files: [] }),
  };
});

const CWD = "/Users/owner/project";

Element.prototype.scrollIntoView = vi.fn();

const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
const loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

function changedFile(name: string): ChangedFile {
  return { path: `${CWD}/${name}`, action: "write", tool: "claude-code", seq: 1 };
}

function mediaBytes(size = 4): Blob {
  return new Blob([new Uint8Array(size)]);
}

// jsdom has no layout, and the panel asks its own container how wide it is.
function stubContainerWidth(width: number) {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => width,
  });
}

function restoreContainerWidth() {
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
}

/** Whether the primary pointer is a finger, the way a tablet answers. */
function stubPointer(coarse: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: coarse && query.includes("pointer: coarse"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

/**
 * The shipped stylesheet, compiled the way the build compiles it.
 *
 * `design/tailwind.test.ts` owns this pipeline for the type ladder; this suite
 * asks it for the class names one rendered panel uses, so the browser
 * measurement below reads the same CSS a reader downloads rather than a
 * hand-written rule.
 */
function consoleRoot(): string {
  // The suite runs from `ui/` under the repo's own commands, but a `--root
  // ui` run starts elsewhere; find the console either way instead of trusting
  // a relative path that would silently point at the wrong tree.
  let dir = process.cwd();
  for (let step = 0; step < 4; step += 1) {
    if (existsSync(join(dir, "src/index.css")) && existsSync(join(dir, "package.json"))) {
      return dir;
    }
    if (existsSync(join(dir, "ui/src/index.css"))) return join(dir, "ui");
    dir = dirname(dir);
  }
  throw new Error(`cannot find the console root from ${process.cwd()}`);
}
const UI_ROOT = consoleRoot();
const requireFromUi = createRequire(join(UI_ROOT, "package.json"));
const stylesheetJiti = createJiti(join(UI_ROOT, "tailwind.config.ts"));

async function builtStylesheet(candidates: string[]): Promise<string> {
  const compiler = await compile(readFileSync(join(UI_ROOT, "src/index.css"), "utf8"), {
    base: join(UI_ROOT, "src"),
    loadStylesheet: async (id: string, base: string) => {
      const file =
        id === "tailwindcss"
          ? requireFromUi.resolve("tailwindcss/index.css")
          : id.startsWith(".")
            ? resolve(base, id)
            : requireFromUi.resolve(id);
      return { path: file, base: dirname(file), content: readFileSync(file, "utf8") };
    },
    loadModule: async (id: string, base: string) => {
      const file = id.startsWith(".") ? resolve(base, id) : requireFromUi.resolve(id);
      const loaded = (await stylesheetJiti.import(file)) as Config | { default: Config };
      return {
        path: file,
        base: dirname(file),
        module: "default" in loaded ? loaded.default : loaded,
      };
    },
  });
  return compiler.build(candidates);
}

type BrowserBox = { width: number; height: number };
type BrowserPage = {
  setContent: (html: string, options?: { waitUntil?: string }) => Promise<void>;
  getByRole: (
    role: string,
    options: { name: string },
  ) => { first: () => { boundingBox: () => Promise<BrowserBox | null> } };
  locator: (selector: string) => { count: () => Promise<number> };
};
type ChromiumApi = {
  launch: (options: { channel: string; headless: boolean }) => Promise<{
    newPage: (options: {
      viewport: { width: number; height: number };
      hasTouch: boolean;
    }) => Promise<BrowserPage>;
    close: () => Promise<void>;
  }>;
};

/**
 * The repo's browser tools are machine-local (see `measure-list-shell.mjs`):
 * playwright-core comes from `$PW_CORE` or the UX tool directory, and CI never
 * launches a browser. Missing means the check cannot run here, which the test
 * says out loud instead of passing a class-token assertion off as a measurement.
 */
function loadChromium(): ChromiumApi | null {
  const requireFromHere = createRequire(import.meta.url);
  const candidates = [
    process.env.PW_CORE,
    join(homedir(), ".kin/ux-proto-tools/node_modules/playwright-core"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    try {
      return (requireFromHere(candidate) as { chromium: ChromiumApi }).chromium;
    } catch {
      // Try the next location; the caller reports one reason.
    }
  }
  return null;
}

const chromium = loadChromium();
// A missing browser is a skipped case, never a green one: a class-token
// assertion must not be reported as a measurement it did not take.
const browserIt = chromium ? it : it.skip;
if (!chromium) {
  console.warn(
    "KIN-RESULT-004: browser measurement needs playwright-core " +
      "(set PW_CORE or install ~/.kin/ux-proto-tools); the case is skipped here",
  );
}

const panes = (container: HTMLElement) => container.querySelector("[data-panes]");
const hasToken = (el: Element | null | undefined, token: string) =>
  (el?.className ?? "").split(/\s+/).includes(token);

function openMedia(name: string) {
  const view = render(
    <WorkspacePanel taskId="task-1" cwd={CWD} changedFiles={[changedFile(name)]} events={[]} />,
  );
  fireEvent.click(screen.getByTitle(`${CWD}/${name}`));
  return view;
}

async function findVideo(container: HTMLElement): Promise<HTMLVideoElement> {
  return waitFor(() => {
    const el = container.querySelector("video");
    expect(el).toBeTruthy();
    return el as HTMLVideoElement;
  });
}

beforeEach(() => {
  readTaskSourceFile.mockReset();
  readWorkspaceFile.mockReset();
  fetchFileBytes.mockReset();
  fetchFileBytes.mockResolvedValue(mediaBytes());
  let made = 0;
  createObjectURL.mockReset().mockImplementation(() => `blob:media-${(made += 1)}`);
  revokeObjectURL.mockReset();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  pauseSpy.mockClear();
  loadSpy.mockClear();
});

afterEach(() => {
  restoreContainerWidth();
  vi.unstubAllGlobals();
});

describe("opening a media file", () => {
  it("KIN-RESULT-004: opening a media row draws one player instead of reading text", async () => {
    const { container } = openMedia("clip.mp4");

    const video = await findVideo(container);
    expect(container.querySelectorAll("video")).toHaveLength(1);
    expect(video.paused).toBe(true);
    expect(video.currentTime).toBe(0);
    // The daemon refuses these bytes as text; the raw route is the image one.
    expect(fetchFileBytes).toHaveBeenCalledWith(
      "/api/tasks/task-1/source/file?path=clip.mp4&raw=1",
      { timeoutMs: 15000 },
    );
    expect(readTaskSourceFile).not.toHaveBeenCalled();
  });

  it("KIN-RESULT-004: switching files pauses and releases the previous player", async () => {
    const { container } = render(
      <WorkspacePanel
        taskId="task-1"
        cwd={CWD}
        changedFiles={[changedFile("clip.mp4"), changedFile("track.mp3")]}
        events={[]}
      />,
    );
    fireEvent.click(screen.getByTitle(`${CWD}/clip.mp4`));
    const first = await findVideo(container);
    const firstURL = first.getAttribute("src");

    fireEvent.click(screen.getByTitle(`${CWD}/track.mp3`));

    const audio = await waitFor(() => {
      const el = container.querySelector("audio");
      expect(el).toBeTruthy();
      return el as HTMLAudioElement;
    });
    expect(audio.paused).toBe(true);
    expect(pauseSpy).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith(firstURL);
    expect(container.querySelectorAll("video")).toHaveLength(0);
    expect(container.querySelectorAll("audio")).toHaveLength(1);
  });

  it("KIN-RESULT-004: leaving the conversation pauses and releases the player", async () => {
    // The host hides a visited conversation instead of unmounting it, so the
    // panel is told when its pane is off screen; a mounted player would keep
    // playing with nothing visible to pause it.
    const props = {
      taskId: "task-1",
      cwd: CWD,
      changedFiles: [changedFile("clip.mp4")],
      events: [],
    };
    const view = render(<WorkspacePanel {...props} active />);
    fireEvent.click(screen.getByTitle(`${CWD}/clip.mp4`));
    const video = await findVideo(view.container);
    const url = video.getAttribute("src");
    expect(url).toBeTruthy();

    view.rerender(<WorkspacePanel {...props} active={false} />);

    await waitFor(() => expect(view.container.querySelector("video")).toBeNull());
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
    expect(video.getAttribute("src")).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith(url);
  });

  it("KIN-RESULT-004: returning to the list restores the row and its focus", async () => {
    stubContainerWidth(620);
    const { container } = openMedia("clip.mp4");
    await findVideo(container);

    fireEvent.click(screen.getByRole("button", { name: t("workspace.backToFiles") }));

    await waitFor(() => expect(panes(container)?.getAttribute("data-phone-view")).toBe("list"));
    // The viewer stays mounted but hidden; the row is the one inside the aside.
    const aside = container.querySelector("aside") as HTMLElement;
    const row = within(aside).getByTitle(`${CWD}/clip.mp4`);
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it("KIN-RESULT-004: back to the list returns focus to the row after the page writes the list address", async () => {
    stubContainerWidth(620);
    function PageHarness() {
      const [showListNonce, setShowListNonce] = useState(0);
      return (
        <WorkspacePanel
          taskId="task-1"
          cwd={CWD}
          changedFiles={[changedFile("clip.mp4")]}
          events={[]}
          showListNonce={showListNonce}
          onSelectPath={(path) => {
            // Model the page's applied-link effect before the next frame.
            if (path === CWD) setShowListNonce((nonce) => nonce + 1);
          }}
        />
      );
    }
    const { container } = render(<PageHarness />);
    const aside = container.querySelector("aside") as HTMLElement;
    const row = aside.querySelector<HTMLElement>("[data-workspace-row]")!;
    fireEvent.click(row);
    await findVideo(container);

    fireEvent.click(screen.getByRole("button", { name: t("workspace.backToFiles") }));

    await waitFor(() => expect(row.hasAttribute("data-selected")).toBe(false));
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(panes(container)?.getAttribute("data-phone-view")).toBe("list");
  });

  it("KIN-RESULT-004: back to the list still focuses the row without a following address write", async () => {
    stubContainerWidth(620);
    const onSelectPath = vi.fn();
    const { container } = render(
      <WorkspacePanel
        taskId="task-1"
        cwd={CWD}
        changedFiles={[changedFile("clip.mp4")]}
        events={[]}
        onSelectPath={onSelectPath}
      />,
    );
    const aside = container.querySelector("aside") as HTMLElement;
    const row = aside.querySelector<HTMLElement>("[data-workspace-row]")!;
    fireEvent.click(row);
    await findVideo(container);

    fireEvent.click(screen.getByRole("button", { name: t("workspace.backToFiles") }));

    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(onSelectPath).toHaveBeenLastCalledWith(CWD);
    expect(panes(container)?.getAttribute("data-phone-view")).toBe("list");
  });

  it("KIN-RESULT-004: focus falls to the lens tab only when the row left the list", async () => {
    stubContainerWidth(620);
    function PageHarness() {
      const [showListNonce, setShowListNonce] = useState(0);
      return (
        <WorkspacePanel
          taskId="task-1"
          cwd={CWD}
          changedFiles={showListNonce ? [] : [changedFile("clip.mp4")]}
          events={[]}
          showListNonce={showListNonce}
          onSelectPath={(path) => {
            // The address arrival also removes the file from this list.
            if (path === CWD) setShowListNonce((nonce) => nonce + 1);
          }}
        />
      );
    }
    const { container } = render(<PageHarness />);
    const aside = container.querySelector("aside") as HTMLElement;
    const row = aside.querySelector<HTMLElement>("[data-workspace-row]")!;
    fireEvent.click(row);
    await findVideo(container);

    fireEvent.click(screen.getByRole("button", { name: t("workspace.backToFiles") }));

    await waitFor(() => expect(row.isConnected).toBe(false));
    const tab = aside.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    expect(tab).not.toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(tab));
    expect(panes(container)?.getAttribute("data-phone-view")).toBe("list");
  });

  it("KIN-RESULT-004: a deep link reopens the same media paused at zero", async () => {
    const { container } = render(
      <WorkspacePanel
        taskId="task-1"
        cwd={CWD}
        changedFiles={[changedFile("clip.mp4")]}
        events={[]}
        openPath="clip.mp4"
        openNonce={1}
        showListNonce={0}
      />,
    );

    const video = await findVideo(container);
    expect(video.paused).toBe(true);
    expect(video.currentTime).toBe(0);
  });

  it("KIN-RESULT-004: at 820 coarse the panel controls carry the touch floor classes", async () => {
    // An iPad in portrait gets the 756px full-bleed split; the pointer, not a
    // width breakpoint, decides which class the pane asks for. That the class
    // reaches the layout is the browser case below.
    stubContainerWidth(756);
    stubPointer(true);
    const { container } = openMedia("clip.mp4");
    await findVideo(container);

    expect(panes(container)?.getAttribute("data-panes")).toBe("split");
    const download = screen.getByRole("button", { name: t("workspace.viewer.download") });
    expect(hasToken(download, "min-h-11!")).toBe(true);
    expect(hasToken(download, "min-w-11!")).toBe(true);
  });

  browserIt(
    "KIN-RESULT-004: built CSS gives the 820 coarse media controls a measured 44 by 44 box",
    async () => {
      // The class-token case above cannot tell a working utility from one the
      // stylesheet stopped emitting. This one renders the real panel's markup in
      // Chrome at the tablet's finger viewport, with the shipped stylesheet, and
      // reads the box the reader actually taps.
      if (!chromium) return;
      stubContainerWidth(756);
      stubPointer(true);
      const { container } = openMedia("clip.mp4");
      await findVideo(container);

      const candidates = new Set<string>();
      for (const el of container.querySelectorAll<HTMLElement>("*")) {
        for (const token of (el.getAttribute("class") ?? "").split(/\s+/)) {
          if (token) candidates.add(token);
        }
      }
      const css = await builtStylesheet([...candidates]);

      const browser = await chromium.launch({ channel: "chrome", headless: true });
      try {
        const page = await browser.newPage({
          viewport: { width: 820, height: 1180 },
          hasTouch: true,
        });
        await page.setContent(
          `<!doctype html><html><head><style>${css}</style></head><body>${container.innerHTML}</body></html>`,
          { waitUntil: "domcontentloaded" },
        );
        // The player is what proves the measured tree is the media pane.
        expect(await page.locator("video").count()).toBe(1);
        const download = page.getByRole("button", { name: t("workspace.viewer.download") }).first();
        const box = await download.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
      } finally {
        await browser.close();
      }
    },
    120_000,
  );
});
