// @vitest-environment jsdom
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

  it("KIN-RESULT-004: at 820 coarse the panel controls measure at least 44 by 44", async () => {
    // An iPad in portrait gets the 756px full-bleed split; the pointer, not a
    // width breakpoint, decides the floor.
    stubContainerWidth(756);
    stubPointer(true);
    const { container } = openMedia("clip.mp4");
    await findVideo(container);

    expect(panes(container)?.getAttribute("data-panes")).toBe("split");
    const download = screen.getByRole("button", { name: t("workspace.viewer.download") });
    expect(hasToken(download, "min-h-11!")).toBe(true);
    expect(hasToken(download, "min-w-11!")).toBe(true);
  });
});
